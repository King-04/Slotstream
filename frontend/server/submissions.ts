// Minimal submissions API (frontend/API_CONTRACT.md), served by the Vite dev
// and preview servers under /api, so `just frontend` runs the whole product
// with one command. Storage is a JSON file in frontend/.data/ (gitignored).
//
// It holds only off-chain state: links, payout addresses, verified view
// counts. Nothing here can move funds; payouts are computed client-side from
// views × rate and signed by the attestor's wallet. Owner actions are
// authorised with a CIP-8 signature whose key must match the attestor key in
// the campaign's on-chain datum.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkSignature, deserializeAddress, deserializeDatum } from "@meshsdk/core";

type Status = "pending" | "verified" | "approved" | "rejected";
type Sub = {
  id: string;
  campaignId: string;
  link: string;
  payoutAddress: string;
  submittedAt: number;
  views: number | null;
  status: Status;
  allocation?: { amount: string; txHash: string };
};
type Meta = { campaignId: string; title: string; description: string; rateUnit: "per_1000_views" | "per_post" };
type Store = { meta: Record<string, Meta>; subs: Record<string, Sub[]>; nonces: Record<string, number> };

export type SubmissionsOptions = {
  file: string;
  network: "preview" | "preprod" | "mainnet";
  /** Reads the chain (Blockfrost-compatible API with the key applied), for the attestor check. */
  chainGet: (path: string) => Promise<unknown>;
};

const MAX_BODY = 64 * 1024;
const AUTH_MAX_AGE_MS = 5 * 60_000;
const PER_ADDRESS_PENDING = 10;
const RATE: Map<string, number[]> = new Map();

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function load(file: string): Store {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf-8")) as Store;
  } catch {
    /* start fresh */
  }
  return { meta: {}, subs: {}, nonces: {} };
}
function save(file: string, s: Store) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, file);
}

function checkLink(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 2048) throw new HttpError(400, "Link is missing or too long");
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new HttpError(400, "That isn't a valid link");
  }
  if (u.protocol !== "https:") throw new HttpError(400, "Only https:// links are accepted");
  if (u.username || u.password) throw new HttpError(400, "Links can't contain credentials");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) || u.hostname.startsWith("[") || !u.hostname.includes(".")) throw new HttpError(400, "Use the post's public link");
  return u.toString();
}

function checkAddress(raw: unknown, network: string): string {
  if (typeof raw !== "string" || !/^(addr|addr_test)1[02-9ac-hj-np-z]{50,120}$/.test(raw)) throw new HttpError(400, "Not a Cardano address");
  if (raw.startsWith("addr_test1") !== (network !== "mainnet")) throw new HttpError(400, `Use a ${network} address`);
  try {
    if (!deserializeAddress(raw).pubKeyHash) throw new Error();
  } catch {
    throw new HttpError(400, "Use a wallet (key) address");
  }
  return raw;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Request too large");
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

function send(res: ServerResponse, status: number, body?: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const hits = (RATE.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) throw new HttpError(429, "Too many requests; try again shortly");
  hits.push(now);
  RATE.set(key, hits);
}

/** The attestor key hash from the campaign's on-chain datum (never from the request). */
async function attestorOf(opts: SubmissionsOptions, campaignId: string): Promise<string> {
  const holders = (await opts.chainGet(`assets/${campaignId}/addresses`)) as { address: string }[];
  const address = holders?.[0]?.address;
  if (!address) throw new HttpError(404, "Campaign not found on chain");
  const utxos = (await opts.chainGet(`addresses/${address}/utxos/${campaignId}`)) as { inline_datum?: string }[];
  const cbor = utxos?.find((u) => u.inline_datum)?.inline_datum;
  if (!cbor) throw new HttpError(404, "Campaign datum not found");
  const d = deserializeDatum(cbor) as { fields?: { bytes?: string }[] };
  const pkh = d.fields?.[1]?.bytes;
  if (!pkh || pkh.length !== 56) throw new HttpError(502, "Unexpected campaign datum");
  return pkh;
}

/** CIP-8 owner auth: fresh, single-use, for this action and body, signed by the attestor. */
async function authorise(opts: SubmissionsOptions, store: Store, action: string, campaignId: string, body: Record<string, unknown>) {
  const auth = body.auth as { address?: string; payload?: string; signature?: string; key?: string } | undefined;
  if (!auth?.payload || !auth.signature || !auth.key || !auth.address) throw new HttpError(401, "Signed request required");
  let p: { domain?: string; network?: string; action?: string; campaignId?: string; body?: unknown; nonce?: string; issuedAt?: number };
  try {
    p = JSON.parse(auth.payload);
  } catch {
    throw new HttpError(401, "Bad payload");
  }
  const { auth: _drop, ...rest } = body;
  void _drop;
  if (p.domain !== "slotstream" || p.network !== opts.network || p.action !== action || p.campaignId !== campaignId) throw new HttpError(401, "Payload doesn't match the request");
  if (JSON.stringify(p.body) !== JSON.stringify(rest)) throw new HttpError(401, "Payload body doesn't match");
  if (typeof p.issuedAt !== "number" || Math.abs(Date.now() - p.issuedAt) > AUTH_MAX_AGE_MS) throw new HttpError(401, "Signature expired");
  if (typeof p.nonce !== "string" || !/^[0-9a-f]{32}$/.test(p.nonce) || store.nonces[p.nonce]) throw new HttpError(401, "Signature already used");
  const ok = await checkSignature(auth.payload, { signature: auth.signature, key: auth.key }, auth.address).catch(() => false);
  if (!ok) throw new HttpError(401, "Signature check failed");
  const signer = deserializeAddress(auth.address).pubKeyHash;
  if (signer !== (await attestorOf(opts, campaignId))) throw new HttpError(403, "Only the campaign's attestor can do this");
  store.nonces[p.nonce] = Date.now();
  for (const [n, t] of Object.entries(store.nonces)) if (Date.now() - t > AUTH_MAX_AGE_MS * 2) delete store.nonces[n];
}

const ID = /^[0-9a-f]{56,120}$/;

/** Connect-style middleware for Vite's dev and preview servers. */
export function submissionsMiddleware(opts: SubmissionsOptions) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://local");
    const m = /^\/api\/campaigns\/([0-9a-f]+)(\/submissions(?:\/(views|reject|paid))?)?$/.exec(url.pathname);
    if (!m) return next();
    try {
      const [, campaignId, subPath, op] = m;
      if (!ID.test(campaignId!)) throw new HttpError(400, "Invalid campaign id");
      const store = load(opts.file);
      const ip = req.socket.remoteAddress ?? "?";

      if (!subPath) {
        if (req.method === "GET") {
          const meta = store.meta[campaignId!];
          return meta ? send(res, 200, meta) : send(res, 404, { error: "No metadata" });
        }
        if (req.method === "PUT") {
          const body = await readJson(req);
          await authorise(opts, store, "putCampaignMeta", campaignId!, body);
          const title = String(body.title ?? "").slice(0, 120);
          const description = String(body.description ?? "").slice(0, 2000);
          const rateUnit = body.rateUnit === "per_post" ? "per_post" : "per_1000_views";
          store.meta[campaignId!] = { campaignId: campaignId!, title, description, rateUnit };
          save(opts.file, store);
          return send(res, 204);
        }
      } else if (!op) {
        if (req.method === "GET") return send(res, 200, { items: (store.subs[campaignId!] ?? []).slice(-500) });
        if (req.method === "POST") {
          rateLimit(`submit:${ip}`, 20, 60_000);
          const body = await readJson(req);
          const link = checkLink(body.link);
          const payoutAddress = checkAddress(body.payoutAddress, opts.network);
          const list = (store.subs[campaignId!] ??= []);
          if (list.some((x) => x.link === link)) throw new HttpError(409, "This link has already been submitted");
          if (list.filter((x) => x.payoutAddress === payoutAddress && x.status === "pending").length >= PER_ADDRESS_PENDING) {
            throw new HttpError(429, "You have 10 submissions waiting for review");
          }
          const sub: Sub = { id: randomBytes(8).toString("hex"), campaignId: campaignId!, link, payoutAddress, submittedAt: Date.now(), views: null, status: "pending" };
          list.push(sub);
          save(opts.file, store);
          return send(res, 201, sub);
        }
      } else if (req.method === "POST") {
        const body = await readJson(req);
        const action = op === "views" ? "setViews" : op === "reject" ? "reject" : "markPaid";
        await authorise(opts, store, action, campaignId!, body);
        const list = store.subs[campaignId!] ?? [];
        if (op === "views") {
          for (const e of (Array.isArray(body.entries) ? body.entries : []) as { id?: string; views?: number }[]) {
            if (!Number.isSafeInteger(e.views) || (e.views as number) < 0) throw new HttpError(400, "Views must be whole numbers");
            const x = list.find((s) => s.id === e.id);
            if (x && x.status !== "approved") Object.assign(x, { views: e.views, status: "verified" });
          }
        } else if (op === "reject") {
          const ids = new Set((Array.isArray(body.ids) ? body.ids : []).map(String));
          for (const x of list) if (ids.has(x.id) && x.status !== "approved") x.status = "rejected";
        } else {
          const txHash = String(body.txHash ?? "");
          if (!/^[0-9a-f]{64}$/.test(txHash)) throw new HttpError(400, "Bad tx hash");
          for (const p of (Array.isArray(body.paid) ? body.paid : []) as { id?: string; amount?: string }[]) {
            const x = list.find((s) => s.id === p.id);
            if (x && typeof p.amount === "string" && /^\d{1,20}$/.test(p.amount)) Object.assign(x, { status: "approved", allocation: { amount: p.amount, txHash } });
          }
        }
        save(opts.file, store);
        return send(res, 204);
      }
      throw new HttpError(405, "Method not allowed");
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      send(res, status, { error: e instanceof Error ? e.message.slice(0, 200) : "Server error" });
    }
  };
}
