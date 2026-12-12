import { ADA, type Asset, type Campaign, type Escrow, type Stream } from "../../domain/types";
import { claimableAt, cancelSplit, DAY_MS } from "../../domain/vesting";
import type { AllocationLine } from "../../domain/campaign";
import { config } from "../../config/env";
import { samePaymentKey, shortAddress } from "../../lib/address";
import { randomHex } from "../../lib/hex";
import type {
  Capabilities,
  ConnectedWallet,
  MyPositions,
  NewCampaignInput,
  NewEscrowInput,
  NewStreamInput,
  PreparedTx,
  SlotstreamService,
} from "../types";
import { amt, dateRow, feeRows } from "../review";
import { DEMO_IDENTITIES } from "./demoIdentities";
import { storage } from "../../lib/storage";

// Demo-mode implementation. It enforces the same rules the validators will
// (who must sign, vesting at "now", deadlines, caps, released flags), so the
// UI can't drift from the protocol while the on-chain code is being written.
// State lives in localStorage; it holds no secrets.

type State = { version: 1; streams: Stream[]; escrows: Escrow[]; campaigns: Campaign[]; fees: Record<string, string> };

export type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $big: v.toString() } : v);
const reviver = (_k: string, v: unknown) =>
  v && typeof v === "object" && "$big" in v && typeof (v as { $big: unknown }).$big === "string" ? BigInt((v as { $big: string }).$big) : v;

const LATENCY_MS = 650;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class DemoError extends Error {}

function seed(now: number): State {
  const [ama, kofi, esi, lumen] = DEMO_IDENTITIES.map((d) => d.address) as [string, string, string, string];
  const lmn: Asset = { policyId: "5b".repeat(28), assetName: "4c554d454e", ticker: "LUMEN", decimals: 0 };
  const id = () => randomHex(32);
  const ref = () => ({ id: id(), txHash: randomHex(32), outputIndex: 0 });
  const campaignId = id();
  return {
    version: 1,
    fees: {},
    streams: [
      {
        kind: "stream", ...ref(), payer: ama, beneficiary: kofi, asset: ADA,
        total: 1_200_000_000n, start: now - 10 * DAY_MS, cliff: null, end: now + 20 * DAY_MS,
        claimed: 250_000_000n, cancellable: true, label: "Monthly retainer — design",
      },
      {
        kind: "stream", ...ref(), payer: lumen, beneficiary: kofi, asset: lmn,
        total: 5_000n, start: now - 12 * DAY_MS, cliff: now + 18 * DAY_MS, end: now + 108 * DAY_MS,
        claimed: 0n, cancellable: false, label: "LP rewards, epoch 1",
      },
      {
        kind: "stream", ...ref(), payer: ama, beneficiary: esi, asset: ADA,
        total: 38_000_000n, start: now - 2 * DAY_MS, cliff: null, end: now + 5 * DAY_MS,
        claimed: 0n, cancellable: false, origin: { kind: "campaign", id: campaignId }, label: "Clip payout · 19k views",
      },
    ],
    escrows: [
      {
        kind: "escrow", ...ref(), client: ama, payees: [{ address: kofi, shareBps: 10_000 }], asset: ADA,
        label: "Brand identity for Ama's stream",
        milestones: [
          { title: "Logo and colour system", amount: 1_000_000_000n, autoRelease: null, released: true },
          { title: "Overlay and stream scenes", amount: 1_000_000_000n, autoRelease: now + 6 * DAY_MS, released: false },
          { title: "Merch artwork", amount: 1_000_000_000n, autoRelease: now + 20 * DAY_MS, released: false },
        ],
      },
    ],
    campaigns: [
      {
        kind: "campaign", id: campaignId, txHash: randomHex(32), outputIndex: 0, owner: ama, attestor: ama, asset: ADA,
        rate: 2_000_000n, rateUnit: "per_1000_views", cap: 250_000_000n, deadline: now + 9 * DAY_MS,
        allocated: 38_000_000n, remaining: 4_962_000_000n, vestDays: 7,
        title: "Clip Ama's Friday streams",
        description: "Cut 30–90 second moments from Friday's stream and post them on TikTok, YouTube Shorts or X. Paid 2 ADA per 1,000 views, up to 250 ADA per clipper. Payouts vest over 7 days.",
      },
    ],
  };
}

export class MockSlotstreamService implements SlotstreamService {
  readonly mode = "demo" as const;
  readonly capabilities: Capabilities = { autoRelease: true, split: true, topUp: true, escrowCancel: true };
  private readonly key: string;
  private readonly kv: KV;
  private readonly clock: () => number;
  private readonly latency: number;

  constructor(opts: { kv?: KV; clock?: () => number; latencyMs?: number } = {}) {
    this.kv = opts.kv ?? (storage);
    this.clock = opts.clock ?? (() => Date.now());
    this.latency = opts.latencyMs ?? LATENCY_MS;
    this.key = `slotstream.demo.v1.${config.network}`;
  }

  // -------------------------------------------------------------- storage

  private load(): State {
    const raw = this.kv.getItem(this.key);
    if (raw) {
      try {
        const s = JSON.parse(raw, reviver) as State;
        if (s.version === 1 && Array.isArray(s.streams)) return s;
      } catch {
        /* fall through to a fresh seed */
      }
    }
    const s = seed(this.clock());
    this.save(s);
    return s;
  }

  private save(s: State) {
    this.kv.setItem(this.key, JSON.stringify(s, replacer));
  }

  reset() {
    this.kv.removeItem(this.key);
  }

  private async read<T>(f: (s: State) => T): Promise<T> {
    await sleep(Math.min(this.latency, 200));
    return structuredClone(f(this.load()));
  }

  /** Wrap a state change as a PreparedTx; `check` runs again at submit time. */
  private prepare(title: string, review: PreparedTx["review"], mutate: (s: State, now: number) => void, note?: string, positionId?: string): PreparedTx {
    // Validate now so the user sees blockers before signing.
    const blockers: string[] = [];
    try {
      mutate(structuredClone(this.load()), this.clock());
    } catch (e) {
      blockers.push(e instanceof Error ? e.message : String(e));
    }
    return {
      title,
      review,
      blockers,
      positionId,
      note: note ?? "Demo mode: no wallet signature or real funds. On preprod the same step asks your wallet to sign.",
      submit: async () => {
        await sleep(this.latency);
        const s = this.load();
        mutate(s, this.clock());
        this.save(s);
        return randomHex(32);
      },
    };
  }

  private requireSigner(w: ConnectedWallet, who: string, role: string) {
    if (!samePaymentKey(w.address, who)) throw new DemoError(`Only the ${role} (${shortAddress(who)}) can sign this.`);
  }

  private chargeFee(s: State, asset: Asset, fee: bigint) {
    const unit = asset.policyId + asset.assetName || "lovelace";
    s.fees[unit] = (BigInt(s.fees[unit] ?? "0") + fee).toString();
  }

  // ---------------------------------------------------------------- reads

  listMine(address: string): Promise<MyPositions> {
    return this.read((s) => ({
      streams: s.streams.filter((x) => samePaymentKey(x.payer, address) || samePaymentKey(x.beneficiary, address)),
      escrows: s.escrows.filter((x) => samePaymentKey(x.client, address) || x.payees.some((p) => samePaymentKey(p.address, address))),
      campaigns: s.campaigns.filter((x) => samePaymentKey(x.owner, address) || samePaymentKey(x.attestor, address)),
    }));
  }
  listCampaigns() {
    return this.read((s) => s.campaigns);
  }
  getStream(id: string) {
    return this.read((s) => s.streams.find((x) => x.id === id) ?? null);
  }
  getEscrow(id: string) {
    return this.read((s) => s.escrows.find((x) => x.id === id) ?? null);
  }
  getCampaign(id: string) {
    return this.read((s) => s.campaigns.find((x) => x.id === id) ?? null);
  }

  // -------------------------------------------------------------- streams

  async createStream(w: ConnectedWallet, i: NewStreamInput) {
    const { rows, fee } = feeRows("stream", i.amount, i.asset);
    const stream: Stream = {
      kind: "stream", id: randomHex(32), txHash: randomHex(32), outputIndex: 0,
      payer: w.address, beneficiary: i.beneficiary, asset: i.asset, total: i.amount,
      start: i.start, cliff: i.cliff, end: i.end, claimed: 0n, cancellable: i.cancellable, label: i.label,
    };
    return this.prepare(
      "Create stream",
      [
        { label: "Beneficiary", value: i.beneficiary, mono: true },
        { label: "Streams", value: amt(i.amount, i.asset), mono: true },
        dateRow("Starts", i.start),
        ...(i.cliff ? [dateRow("Cliff", i.cliff)] : []),
        dateRow("Fully vested", i.end),
        { label: "Payer can cancel", value: i.cancellable ? "Yes" : "No" },
        ...rows,
      ],
      (s) => {
        if (!(i.start < i.end)) throw new DemoError("The end must be after the start.");
        if (i.cliff !== null && (i.cliff < i.start || i.cliff > i.end)) throw new DemoError("The cliff must fall between start and end.");
        if (samePaymentKey(i.beneficiary, w.address)) throw new DemoError("You can't stream to your own wallet.");
        this.chargeFee(s, i.asset, fee);
        s.streams.unshift(stream);
      },
      undefined,
      stream.id,
    );
  }

  async claim(w: ConnectedWallet, st: Stream, amount: bigint) {
    return this.prepare(
      "Claim",
      [
        { label: "From stream", value: st.label ?? shortAddress(st.id, 10, 6) },
        { label: "You receive", value: amt(amount, st.asset), mono: true, emphasis: "total" },
        { label: "Still streaming after this", value: amt(st.total - st.claimed - amount, st.asset), mono: true },
      ],
      (s, now) => {
        const cur = s.streams.find((x) => x.id === st.id);
        if (!cur) throw new DemoError("This stream no longer exists.");
        this.requireSigner(w, cur.beneficiary, "beneficiary");
        if (amount <= 0n) throw new DemoError("Nothing to claim yet.");
        if (amount > claimableAt(cur, now)) throw new DemoError("That is more than has vested so far.");
        cur.claimed += amount;
        cur.txHash = randomHex(32);
        if (cur.claimed >= cur.total) s.streams = s.streams.filter((x) => x.id !== cur.id);
      },
    );
  }

  async cancelStream(w: ConnectedWallet, st: Stream) {
    const { toBeneficiary, toPayer } = cancelSplit(st, this.clock());
    return this.prepare(
      "Cancel stream",
      [
        { label: "Beneficiary receives (vested, unclaimed)", value: amt(toBeneficiary, st.asset), mono: true },
        { label: "Returns to you", value: amt(toPayer, st.asset), mono: true, emphasis: "total" },
        { label: "After this", value: "The stream ends and can't be restarted" },
      ],
      (s) => {
        const cur = s.streams.find((x) => x.id === st.id);
        if (!cur) throw new DemoError("This stream no longer exists.");
        this.requireSigner(w, cur.payer, "payer");
        if (!cur.cancellable) throw new DemoError("This stream was created as non-cancellable.");
        s.streams = s.streams.filter((x) => x.id !== cur.id);
      },
      "Amounts are recalculated at the moment the transaction is valid, so the split can shift slightly toward the beneficiary.",
    );
  }

  // -------------------------------------------------------------- escrows

  async createEscrow(w: ConnectedWallet, i: NewEscrowInput) {
    const total = i.milestones.reduce((a, m) => a + m.amount, 0n);
    const { rows, fee } = feeRows("escrow", total, i.asset);
    const escrow: Escrow = {
      kind: "escrow", id: randomHex(32), txHash: randomHex(32), outputIndex: 0, client: w.address,
      payees: i.payees, asset: i.asset, label: i.label,
      milestones: i.milestones.map((m) => ({ ...m, released: false })),
    };
    return this.prepare(
      "Create escrow",
      [
        ...i.payees.map((p) => ({
          label: i.payees.length > 1 ? `Payee · ${(p.shareBps / 100).toFixed(2)}%` : "Payee",
          value: p.address,
          mono: true,
        })),
        ...i.milestones.map((m, k) => ({ label: `${k + 1}. ${m.title}`, value: amt(m.amount, i.asset), mono: true })),
        ...rows,
      ],
      (s) => {
        if (i.milestones.length === 0) throw new DemoError("Add at least one milestone.");
        if (i.payees.reduce((a, p) => a + p.shareBps, 0) !== 10_000) throw new DemoError("Payee shares must add up to 100%.");
        if (i.payees.some((p) => samePaymentKey(p.address, w.address))) throw new DemoError("You can't be your own payee.");
        this.chargeFee(s, i.asset, fee);
        s.escrows.unshift(escrow);
      },
      undefined,
      escrow.id,
    );
  }

  private releaseRows(e: Escrow, index: number) {
    const m = e.milestones[index]!;
    return [
      { label: "Milestone", value: `${index + 1}. ${m.title}` },
      ...splitAmounts(m.amount, e.payees).map(([p, a]) => ({ label: `Pays ${shortAddress(p.address)}`, value: amt(a, e.asset), mono: true })),
    ];
  }

  private release(s: State, e: Escrow, index: number) {
    const cur = s.escrows.find((x) => x.id === e.id);
    if (!cur) throw new DemoError("This escrow no longer exists.");
    const m = cur.milestones[index];
    if (!m) throw new DemoError("No such milestone.");
    if (m.released) throw new DemoError("This milestone has already been released.");
    m.released = true;
    cur.txHash = randomHex(32);
    if (cur.milestones.every((x) => x.released)) s.escrows = s.escrows.filter((x) => x.id !== cur.id);
    return cur;
  }

  async approveMilestone(w: ConnectedWallet, e: Escrow, index: number) {
    return this.prepare("Approve milestone", this.releaseRows(e, index), (s) => {
      const cur = s.escrows.find((x) => x.id === e.id);
      if (cur) this.requireSigner(w, cur.client, "client");
      this.release(s, e, index);
    });
  }

  async autoRelease(_w: ConnectedWallet, e: Escrow, index: number) {
    return this.prepare("Release milestone", this.releaseRows(e, index), (s, now) => {
      const m = s.escrows.find((x) => x.id === e.id)?.milestones[index];
      if (!m?.autoRelease) throw new DemoError("This milestone has no auto-release date.");
      if (now < m.autoRelease) throw new DemoError("The auto-release date hasn't passed yet.");
      this.release(s, e, index);
    });
  }

  async cancelEscrow(w: ConnectedWallet, e: Escrow) {
    const back = e.milestones.filter((m) => !m.released).reduce((a, m) => a + m.amount, 0n);
    const second = !!e.pendingCancel && !samePaymentKey(e.pendingCancel.by, w.address);
    return this.prepare(
      second ? "Co-sign cancellation" : "Propose cancellation",
      [
        { label: "Unreleased funds back to the client", value: amt(back, e.asset), mono: true, emphasis: "total" },
        { label: "Signatures", value: second ? "Both parties (this completes it)" : "Yours now; the other party must co-sign" },
      ],
      (s, now) => {
        const cur = s.escrows.find((x) => x.id === e.id);
        if (!cur) throw new DemoError("This escrow no longer exists.");
        const party = samePaymentKey(w.address, cur.client) || cur.payees.some((p) => samePaymentKey(p.address, w.address));
        if (!party) throw new DemoError("Only the client or the payee can cancel.");
        if (cur.pendingCancel && samePaymentKey(cur.pendingCancel.by, w.address)) throw new DemoError("You've already signed. Waiting for the other party.");
        if (cur.pendingCancel) s.escrows = s.escrows.filter((x) => x.id !== cur.id);
        else cur.pendingCancel = { by: w.address, at: now };
      },
    );
  }

  // ------------------------------------------------------------ campaigns

  async createCampaign(w: ConnectedWallet, i: NewCampaignInput) {
    const { rows, fee } = feeRows("campaign", i.budget, i.asset);
    const c: Campaign = {
      kind: "campaign", id: randomHex(32), txHash: randomHex(32), outputIndex: 0, owner: w.address, attestor: i.attestor,
      asset: i.asset, rate: i.rate, rateUnit: i.rateUnit, cap: i.cap, deadline: i.deadline, allocated: 0n,
      remaining: i.budget, vestDays: i.vestDays, title: i.title, description: i.description,
    };
    return this.prepare(
      "Create campaign",
      [
        { label: "Campaign", value: i.title },
        { label: "Budget", value: amt(i.budget, i.asset), mono: true },
        { label: "Pay rate", value: `${amt(i.rate, i.asset)} ${i.rateUnit === "per_post" ? "per post" : "per 1,000 views"}`, mono: true },
        { label: "Cap per recipient", value: amt(i.cap, i.asset), mono: true },
        dateRow("Deadline", i.deadline),
        { label: "Payouts", value: i.vestDays > 0 ? `Vest over ${i.vestDays} days` : "Paid directly" },
        { label: "Approves payouts", value: i.attestor, mono: true },
        ...rows,
      ],
      (s, now) => {
        if (i.deadline <= now) throw new DemoError("The deadline must be in the future.");
        if (i.cap > i.budget) throw new DemoError("The cap can't exceed the budget.");
        this.chargeFee(s, i.asset, fee);
        s.campaigns.unshift(c);
      },
      undefined,
      c.id,
    );
  }

  async allocate(w: ConnectedWallet, c: Campaign, lines: AllocationLine[]) {
    const total = lines.reduce((a, l) => a + l.amount, 0n);
    return this.prepare(
      `Approve ${lines.length} payout${lines.length === 1 ? "" : "s"}`,
      [
        ...lines.map((l) => ({ label: shortAddress(l.submission.payoutAddress), value: amt(l.amount, c.asset), mono: true })),
        { label: "Total from the pool", value: amt(total, c.asset), mono: true, emphasis: "total" as const },
        { label: "Paid as", value: c.vestDays > 0 ? `Streams vesting over ${c.vestDays} days` : "Direct payments" },
      ],
      (s, now) => {
        const cur = s.campaigns.find((x) => x.id === c.id);
        if (!cur) throw new DemoError("This campaign no longer exists.");
        this.requireSigner(w, cur.attestor, "attestor");
        if (now >= cur.deadline) throw new DemoError("The campaign deadline has passed; allocations are closed.");
        if (lines.length === 0) throw new DemoError("Select at least one verified submission.");
        if (lines.some((l) => l.amount <= 0n || l.amount > cur.cap)) throw new DemoError("Every payout must be above 0 and at most the cap.");
        if (total > cur.remaining) throw new DemoError("The pool doesn't hold enough for this batch.");
        cur.remaining -= total;
        cur.allocated += total;
        cur.txHash = randomHex(32);
        if (cur.vestDays > 0) {
          for (const l of lines) {
            s.streams.unshift({
              kind: "stream", id: randomHex(32), txHash: cur.txHash, outputIndex: 0, payer: cur.owner,
              beneficiary: l.submission.payoutAddress, asset: cur.asset, total: l.amount, start: now, cliff: null,
              end: now + cur.vestDays * DAY_MS, claimed: 0n, cancellable: false,
              origin: { kind: "campaign", id: cur.id }, label: `${cur.title} payout`,
            });
          }
        }
      },
    );
  }

  async reclaim(w: ConnectedWallet, c: Campaign) {
    return this.prepare(
      "Reclaim unspent budget",
      [
        { label: "Returns to you", value: amt(c.remaining, c.asset), mono: true, emphasis: "total" },
        { label: "Streams already opened", value: "Keep vesting to their recipients" },
      ],
      (s, now) => {
        const cur = s.campaigns.find((x) => x.id === c.id);
        if (!cur) throw new DemoError("This campaign no longer exists.");
        this.requireSigner(w, cur.owner, "owner");
        if (now < cur.deadline) throw new DemoError("You can reclaim after the deadline.");
        s.campaigns = s.campaigns.filter((x) => x.id !== cur.id);
      },
    );
  }

  async topUp(w: ConnectedWallet, c: Campaign, amount: bigint) {
    const { rows, fee } = feeRows("campaign", amount, c.asset);
    return this.prepare("Top up budget", [{ label: "Adds to the pool", value: amt(amount, c.asset), mono: true }, ...rows], (s, now) => {
      const cur = s.campaigns.find((x) => x.id === c.id);
      if (!cur) throw new DemoError("This campaign no longer exists.");
      this.requireSigner(w, cur.owner, "owner");
      if (now >= cur.deadline) throw new DemoError("The campaign has ended.");
      this.chargeFee(s, c.asset, fee);
      cur.remaining += amount;
    });
  }
}

/** Split a milestone payout by share; the remainder of the floor division goes to the first payee. */
export function splitAmounts(amount: bigint, payees: { address: string; shareBps: number }[]): [{ address: string; shareBps: number }, bigint][] {
  const parts = payees.map((p) => [p, (amount * BigInt(p.shareBps)) / 10_000n] as [typeof p, bigint]);
  const rest = amount - parts.reduce((a, [, x]) => a + x, 0n);
  if (parts[0]) parts[0][1] += rest;
  return parts;
}
