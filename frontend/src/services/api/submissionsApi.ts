import type { CampaignMeta, RateUnit, Submission, SubmissionStatus } from "../../domain/types";
import { config } from "../../config/env";
import { checkAddress, pkhOf, samePaymentKey } from "../../lib/address";
import { checkLink } from "../../lib/links";
import { randomHex } from "../../lib/hex";
import type { ConnectedWallet, SubmissionsApi } from "../types";
import { storage } from "../../lib/storage";

// Client for the off-chain submissions service (frontend/API_CONTRACT.md is
// the spec the backend implements). The service is untrusted from the
// frontend's point of view: every response is validated, and nothing it
// returns can move funds — allocation amounts are recomputed client-side
// from views × rate, and the attestor's wallet signs the transaction.
//
// Owner actions carry a CIP-8 signature over a short-lived, single-use
// payload so the server can check the caller controls the attestor key.

const TIMEOUT_MS = 12_000;
const MAX_LIST = 500;

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// ---------------------------------------------------------- validation

const STATUSES: SubmissionStatus[] = ["pending", "verified", "approved", "rejected"];
const RATE_UNITS: RateUnit[] = ["per_1000_views", "per_post"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);

function parseSubmission(v: unknown, campaignId: string): Submission | null {
  if (!isObj(v)) return null;
  const id = str(v.id, 64);
  const link = str(v.link, 2048);
  const payoutAddress = str(v.payoutAddress, 128);
  const status = STATUSES.includes(v.status as SubmissionStatus) ? (v.status as SubmissionStatus) : null;
  const submittedAt = typeof v.submittedAt === "number" && Number.isFinite(v.submittedAt) ? v.submittedAt : null;
  const views = v.views === null || v.views === undefined ? null : Number.isSafeInteger(v.views) && (v.views as number) >= 0 ? (v.views as number) : NaN;
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || !link || !payoutAddress || !status || submittedAt === null || Number.isNaN(views)) return null;
  if (v.campaignId !== campaignId) return null;
  // Re-validate what the server echoes back: a compromised API must not be
  // able to inject a javascript: link or a mainnet/script payout address.
  if (!checkLink(link).ok || !checkAddress(payoutAddress, config.network).ok) return null;
  let allocation: Submission["allocation"];
  if (isObj(v.allocation)) {
    const amount = typeof v.allocation.amount === "string" && /^\d{1,20}$/.test(v.allocation.amount) ? BigInt(v.allocation.amount) : null;
    const txHash = str(v.allocation.txHash, 64);
    if (amount !== null && txHash && /^[0-9a-f]{64}$/.test(txHash)) allocation = { amount, txHash };
  }
  return { id, campaignId, link, payoutAddress, status, submittedAt, views: views as number | null, allocation };
}

function parseMeta(v: unknown, campaignId: string): CampaignMeta | null {
  if (!isObj(v) || v.campaignId !== campaignId) return null;
  const title = str(v.title, 120);
  const description = str(v.description, 2000);
  const rateUnit = RATE_UNITS.includes(v.rateUnit as RateUnit) ? (v.rateUnit as RateUnit) : null;
  return title !== null && description !== null && rateUnit ? { campaignId, title, description, rateUnit } : null;
}

const validCampaignId = (id: string) => /^[0-9a-f]{56,120}$/.test(id) || /^[0-9a-f]{64}$/.test(id);

// --------------------------------------------------------- owner auth

async function signedAuth(w: ConnectedWallet, action: string, campaignId: string, body: unknown) {
  const payload = JSON.stringify({
    domain: "slotstream",
    network: config.network,
    action,
    campaignId,
    body,
    nonce: randomHex(16),
    issuedAt: Date.now(),
  });
  const { signature, key } = await w.signMessage(payload);
  return { address: w.address, payload, signature, key };
}

// --------------------------------------------------------- HTTP client

export class HttpSubmissionsApi implements SubmissionsApi {
  readonly remote = true;
  constructor(private readonly base: string) {}

  private async req(path: string, init: RequestInit = {}): Promise<unknown> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(this.base + path, {
        ...init,
        signal: ctrl.signal,
        credentials: "omit", // no cookies: auth is the per-request wallet signature
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
      });
      const text = await res.text();
      if (text.length > 2_000_000) throw new ApiError("Response too large", res.status);
      const data = text ? (JSON.parse(text) as unknown) : null;
      if (!res.ok) {
        const msg = isObj(data) && typeof data.error === "string" ? data.error.slice(0, 200) : `Request failed (${res.status})`;
        throw new ApiError(msg, res.status);
      }
      return data;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw new ApiError("The submissions service didn't respond in time.", 0);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  private path(campaignId: string) {
    if (!validCampaignId(campaignId)) throw new ApiError("Invalid campaign id", 400);
    return `/campaigns/${campaignId}`;
  }

  async getCampaignMeta(campaignId: string) {
    try {
      return parseMeta(await this.req(this.path(campaignId)), campaignId);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  async putCampaignMeta(w: ConnectedWallet, meta: CampaignMeta) {
    const body = { title: meta.title, description: meta.description, rateUnit: meta.rateUnit };
    await this.req(this.path(meta.campaignId), { method: "PUT", body: JSON.stringify({ ...body, auth: await signedAuth(w, "putCampaignMeta", meta.campaignId, body) }) });
  }

  async listSubmissions(campaignId: string) {
    const data = await this.req(`${this.path(campaignId)}/submissions`);
    const items = isObj(data) && Array.isArray(data.items) ? data.items.slice(0, MAX_LIST) : [];
    return items.map((x) => parseSubmission(x, campaignId)).filter((x): x is Submission => x !== null);
  }

  async submit(campaignId: string, link: string, payoutAddress: string) {
    const data = await this.req(`${this.path(campaignId)}/submissions`, { method: "POST", body: JSON.stringify({ link, payoutAddress }) });
    const s = parseSubmission(data, campaignId);
    if (!s) throw new ApiError("The service returned an invalid submission.", 502);
    return s;
  }

  async setViews(w: ConnectedWallet, campaignId: string, entries: { id: string; views: number }[]) {
    const body = { entries };
    await this.req(`${this.path(campaignId)}/submissions/views`, { method: "POST", body: JSON.stringify({ ...body, auth: await signedAuth(w, "setViews", campaignId, body) }) });
  }

  async reject(w: ConnectedWallet, campaignId: string, ids: string[]) {
    const body = { ids };
    await this.req(`${this.path(campaignId)}/submissions/reject`, { method: "POST", body: JSON.stringify({ ...body, auth: await signedAuth(w, "reject", campaignId, body) }) });
  }

  async markPaid(w: ConnectedWallet, campaignId: string, paid: { id: string; amount: bigint }[], txHash: string) {
    const body = { txHash, paid: paid.map((p) => ({ id: p.id, amount: p.amount.toString() })) };
    await this.req(`${this.path(campaignId)}/submissions/paid`, { method: "POST", body: JSON.stringify({ ...body, auth: await signedAuth(w, "markPaid", campaignId, body) }) });
  }
}

// ------------------------------------------------------- local store
// Used when VITE_SUBMISSIONS_API_URL is blank (demo / local development).

type LocalState = { meta: Record<string, CampaignMeta>; subs: Record<string, (Omit<Submission, "allocation"> & { allocation?: { amount: string; txHash: string } })[]> };

export class LocalSubmissionsApi implements SubmissionsApi {
  readonly remote = false;
  private readonly key = `slotstream.submissions.v1.${config.network}`;
  constructor(private readonly ownerOf: (campaignId: string) => Promise<string | null>) {}

  private load(): LocalState {
    try {
      const raw = storage.getItem(this.key);
      if (raw) return JSON.parse(raw) as LocalState;
    } catch {
      /* reset */
    }
    return { meta: {}, subs: {} };
  }
  private save(s: LocalState) {
    storage.setItem(this.key, JSON.stringify(s));
  }
  private async assertOwner(w: ConnectedWallet, campaignId: string) {
    const owner = await this.ownerOf(campaignId);
    const ok = !!owner && (samePaymentKey(owner, w.address) || pkhOf(owner, config.network) === pkhOf(w.address, config.network));
    if (!ok) throw new ApiError("Only the campaign's attestor can do this.", 403);
  }

  async getCampaignMeta(campaignId: string) {
    return this.load().meta[campaignId] ?? null;
  }
  async putCampaignMeta(_w: ConnectedWallet, meta: CampaignMeta) {
    const s = this.load();
    s.meta[meta.campaignId] = meta;
    this.save(s);
  }
  async listSubmissions(campaignId: string) {
    return (this.load().subs[campaignId] ?? []).map((x) => ({ ...x, allocation: x.allocation ? { amount: BigInt(x.allocation.amount), txHash: x.allocation.txHash } : undefined }));
  }
  async submit(campaignId: string, link: string, payoutAddress: string) {
    const l = checkLink(link);
    if (!l.ok) throw new ApiError(l.error, 400);
    const a = checkAddress(payoutAddress, config.network);
    if (!a.ok) throw new ApiError(a.error, 400);
    const s = this.load();
    const list = (s.subs[campaignId] ??= []);
    const normalized = l.url.toString();
    if (list.some((x) => x.link === normalized)) throw new ApiError("This link has already been submitted.", 409);
    if (list.filter((x) => samePaymentKey(x.payoutAddress, payoutAddress) && x.status === "pending").length >= 10) {
      throw new ApiError("You have 10 submissions waiting for review. Wait for the owner to review them.", 429);
    }
    const sub: Submission = { id: randomHex(8), campaignId, link: normalized, payoutAddress, submittedAt: Date.now(), views: null, status: "pending" };
    list.push({ ...sub, allocation: undefined });
    this.save(s);
    return sub;
  }
  async setViews(w: ConnectedWallet, campaignId: string, entries: { id: string; views: number }[]) {
    await this.assertOwner(w, campaignId);
    const s = this.load();
    for (const e of entries) {
      if (!Number.isSafeInteger(e.views) || e.views < 0) throw new ApiError("Views must be a whole number.", 400);
      const x = s.subs[campaignId]?.find((y) => y.id === e.id);
      if (x && x.status !== "approved") Object.assign(x, { views: e.views, status: "verified" });
    }
    this.save(s);
  }
  async reject(w: ConnectedWallet, campaignId: string, ids: string[]) {
    await this.assertOwner(w, campaignId);
    const s = this.load();
    for (const x of s.subs[campaignId] ?? []) if (ids.includes(x.id) && x.status !== "approved") x.status = "rejected";
    this.save(s);
  }
  async markPaid(w: ConnectedWallet, campaignId: string, paid: { id: string; amount: bigint }[], txHash: string) {
    await this.assertOwner(w, campaignId);
    const s = this.load();
    for (const p of paid) {
      const x = s.subs[campaignId]?.find((y) => y.id === p.id);
      if (x) Object.assign(x, { status: "approved", allocation: { amount: p.amount.toString(), txHash } });
    }
    this.save(s);
  }
}

/** Demo seed: a few submissions for the seeded campaign so the queue isn't empty. */
export function seedDemoSubmissions(campaignId: string, addresses: string[]) {
  const key = `slotstream.submissions.v1.${config.network}`;
  if (storage.getItem(key)) return;
  const now = Date.now();
  const mk = (i: number, link: string, addr: string, views: number | null, status: SubmissionStatus) => ({
    id: randomHex(8), campaignId, link, payoutAddress: addr, submittedAt: now - (10 - i) * 3_600_000, views, status,
  });
  const state: LocalState = {
    meta: {},
    subs: {
      [campaignId]: [
        { ...mk(1, "https://www.tiktok.com/@esi.clips/video/7449120055", addresses[0]!, 19_000, "approved"), allocation: { amount: "38000000", txHash: randomHex(32) } },
        mk(2, "https://youtube.com/shorts/q8fK2rTq0aM", addresses[0]!, 48_200, "verified"),
        mk(3, "https://x.com/kofi_b/status/1867345521", addresses[1]!, null, "pending"),
        mk(4, "https://www.tiktok.com/@kb.cuts/video/7449133107", addresses[1]!, 131_000, "verified"),
        mk(5, "https://www.youtube.com/shorts/Zx1Lr0dQv3E", addresses[0]!, null, "pending"),
      ],
    },
  };
  storage.setItem(key, JSON.stringify(state));
}
