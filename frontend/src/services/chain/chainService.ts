import {
  BlockfrostProvider,
  YaciProvider,
  TxBuilder,
  customNetwork,
  guard,
  metadata,
  mint,
  output,
  spend,
  validity,
  type BuiltTx,
  type NetworkInput,
  type UTxO,
} from "@meshsdk/core";
import { config } from "../../config/env";
import { ADA, isAda, assetUnit, type Asset, type Campaign, type Escrow, type Stream } from "../../domain/types";
import { claimableAt, cancelSplit, DAY_MS } from "../../domain/vesting";
import type { AllocationLine } from "../../domain/campaign";
import { protocolFee } from "../../domain/fees";
import { checkAddress, pkhOf as pkhOfAddress, samePaymentKey, shortAddress } from "../../lib/address";
import type { ReviewRow } from "../../lib/alerts";
import type {
  Capabilities,
  ConnectedWallet,
  MyPositions,
  NewCampaignInput,
  NewEscrowInput,
  NewStreamInput,
  PreparedTx,
  SlotstreamService,
  SubmissionsApi,
} from "../types";
import { amt, dateRow, feeRows, NETWORK_FEE_NOTE } from "../review";
import type { Deployment, DeployedScript } from "./blueprint";
import {
  decCampaignDatum,
  decEscrowDatum,
  decStreamDatum,
  encCampaignDatum,
  encEscrowDatum,
  encStreamDatum,
  Redeemer,
  stateTokenName,
  type AssetResolver,
} from "./abi";

// Chain-mode implementation over MeshJS 2 (the version off-chain/ pins).
// Transactions are built in the browser and signed by the user's CIP-30
// wallet; nothing here ever sees a key. Every built transaction is checked
// against what the user asked for before the wallet is opened.

const VERSION = "V3" as const;
/** Lower bound of validity: a little in the past so nodes behind the tip accept it. */
const LOWER_BOUND_LAG_MS = 90_000;
const VALIDITY_WINDOW_MS = 10 * 60_000;
/** Minimum ADA carried by a protocol-fee output when the fee itself is smaller. */
const MIN_FEE_OUTPUT_LOVELACE = 1_000_000n;
/** CIP-20 metadata label. */
const MSG_LABEL = 674n;

type Provider = BlockfrostProvider | YaciProvider;

const toAssets = (u: UTxO): Record<string, bigint> => {
  const v: Record<string, bigint> = {};
  for (const a of u.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  return v;
};

const hexToText = (hex: string): string | null => {
  try {
    const s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)));
    return /^[\x20-\x7e]{1,32}$/.test(s) ? s : null;
  } catch {
    return null;
  }
};

const pkhOf = (addrOrKey: string) => pkhOfAddress(addrOrKey, config.network);

/** CIP-20 messages are limited to 64-byte strings. */
const msgChunks = (s: string) => s.match(/.{1,60}/gsu) ?? [];

export class ChainSlotstreamService implements SlotstreamService {
  readonly mode = "chain" as const;
  readonly capabilities: Capabilities;
  private readonly provider: Provider;
  private readonly d: Deployment;
  private readonly policyId: string;
  private networkPromise: Promise<NetworkInput> | null = null;
  private readonly labels = new Map<string, Promise<string[] | null>>();

  constructor(deployment: Deployment, private readonly api: SubmissionsApi) {
    this.d = deployment;
    this.policyId = deployment.scripts.mint.hash;
    this.provider = config.indexerUrl ? new YaciProvider(config.indexerUrl) : new BlockfrostProvider(config.chainApiUrl!);
    const f = deployment.features ?? {};
    this.capabilities = { autoRelease: !!f.autoRelease, split: !!f.split, topUp: !!f.topUp, escrowCancel: false };
  }

  // ---------------------------------------------------------- plumbing

  /** A public network by name; a local devnet with its own slot clock (as off-chain/src/node.ts does). */
  private network(): Promise<NetworkInput> {
    if (!config.indexerUrl) return Promise.resolve(config.network);
    this.networkPromise ??= (async () => {
      let slotLength = 1000;
      let epochLength = 432000;
      try {
        const g = await this.provider.get("genesis");
        if (Number(g?.slot_length) > 0) slotLength = Number(g.slot_length) * 1000;
        if (Number(g?.epoch_length) > 0) epochLength = Number(g.epoch_length);
      } catch {
        /* defaults */
      }
      const tip = await this.provider.get("blocks/latest");
      const zeroSlot = Number(tip.slot);
      const zeroTime = Number(tip.time) * 1000;
      return customNetwork({ networkId: 0, slotConfig: { zeroTime, zeroSlot, slotLength, startEpoch: 0, epochLength } } as never);
    })();
    return this.networkPromise;
  }

  private async builder() {
    return new TxBuilder({ network: await this.network(), provider: this.provider });
  }

  private script(s: DeployedScript) {
    return { code: s.code, version: VERSION };
  }

  private resolveAsset: AssetResolver = (policyId, assetName) => ({
    policyId,
    assetName,
    ticker: hexToText(assetName) ?? `${policyId.slice(0, 6)}…`,
    decimals: 0,
  });

  /** The state token on a UTxO, if it carries exactly one token of our policy. */
  private stateToken(u: UTxO): string | null {
    const mine = u.output.amount.filter((a) => a.unit.startsWith(this.policyId) && a.unit !== this.policyId + "");
    if (mine.length !== 1 || mine[0]!.quantity !== "1") return null;
    return mine[0]!.unit;
  }

  private async scriptUtxos(address: string): Promise<UTxO[]> {
    const utxos = await this.provider.fetchAddressUTxOs(address);
    // PRD security table: a UTxO counts only if it holds a state token, has an
    // inline datum, and carries no unexpected policies (token-dust defence).
    return utxos.filter((u) => this.stateToken(u) !== null && !!u.output.plutusData);
  }

  /** Value check: only lovelace, the position's asset and its state token. */
  private cleanValue(u: UTxO, asset: Asset): boolean {
    const allowed = new Set(["lovelace", assetUnit(asset), this.stateToken(u)]);
    return u.output.amount.every((a) => allowed.has(a.unit));
  }

  private assetHeld(u: UTxO, asset: Asset): bigint {
    const v = toAssets(u);
    const held = v[assetUnit(asset)] ?? 0n;
    return held;
  }

  /** Milestone titles / labels written as CIP-20 metadata in the creation transaction. Best effort. */
  private creationMessage(unit: string): Promise<string[] | null> {
    if (!/^[0-9a-f]{56,120}$/.test(unit)) return Promise.resolve(null);
    if (!this.labels.has(unit)) {
      this.labels.set(
        unit,
        (async () => {
          try {
            const hist = (await this.provider.get(`assets/${unit}/history?order=asc&count=1`)) as { tx_hash: string }[];
            const tx = hist?.[0]?.tx_hash;
            if (!tx || !/^[0-9a-f]{64}$/.test(tx)) return null;
            const md = (await this.provider.get(`txs/${tx}/metadata`)) as { label: string; json_metadata: { msg?: unknown } }[];
            const msg = md?.find((m) => m.label === "674")?.json_metadata?.msg;
            return Array.isArray(msg) ? msg.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 120)) : null;
          } catch {
            return null;
          }
        })(),
      );
    }
    return this.labels.get(unit)!;
  }

  private async toStream(u: UTxO): Promise<Stream | null> {
    const f = decStreamDatum(u.output.plutusData!, config.networkId, this.resolveAsset);
    if (!f || !this.cleanValue(u, f.asset)) return null;
    const held = this.assetHeld(u, f.asset);
    if (!isAda(f.asset) && held !== f.total - f.claimed) return null;
    if (isAda(f.asset) && held < f.total - f.claimed) return null;
    const id = this.stateToken(u)!;
    const msg = await this.creationMessage(id);
    return { kind: "stream", id, txHash: u.input.txHash, outputIndex: u.input.outputIndex, ...f, label: msg?.[0]?.replace(/^slotstream:/, "") };
  }

  private async toEscrow(u: UTxO): Promise<Escrow | null> {
    const f = decEscrowDatum(u.output.plutusData!, config.networkId, this.resolveAsset);
    if (!f || !this.cleanValue(u, f.asset)) return null;
    const id = this.stateToken(u)!;
    const msg = (await this.creationMessage(id)) ?? [];
    const titles = msg.slice(1);
    return {
      kind: "escrow",
      id,
      txHash: u.input.txHash,
      outputIndex: u.input.outputIndex,
      client: f.client,
      payees: [{ address: f.payee, shareBps: 10_000 }],
      asset: f.asset,
      label: msg[0]?.replace(/^slotstream:/, ""),
      milestones: f.milestones.map((m, i) => ({ ...m, title: titles[i] ?? `Milestone ${i + 1}` })),
    };
  }

  private async toCampaign(u: UTxO): Promise<Campaign | null> {
    const f = decCampaignDatum(u.output.plutusData!, config.networkId, this.resolveAsset);
    if (!f || !this.cleanValue(u, f.asset)) return null;
    const id = this.stateToken(u)!;
    const meta = await this.api.getCampaignMeta(id).catch(() => null);
    const held = this.assetHeld(u, f.asset);
    // The attestor is stored as a key hash; show the owner's address when it's the owner's key.
    const attestor = pkhOf(f.owner) === f.attestorPkh ? f.owner : `key ${f.attestorPkh}`;
    return {
      kind: "campaign",
      id,
      txHash: u.input.txHash,
      outputIndex: u.input.outputIndex,
      owner: f.owner,
      attestor,
      asset: f.asset,
      rate: f.rate,
      rateUnit: meta?.rateUnit ?? "per_1000_views",
      cap: f.cap,
      deadline: f.deadline,
      allocated: f.allocated,
      remaining: held,
      vestDays: f.vestDays,
      title: meta?.title ?? `Campaign ${id.slice(56, 64)}`,
      description: meta?.description ?? "",
    };
  }

  private async all<T>(address: string, map: (u: UTxO) => Promise<T | null>): Promise<T[]> {
    const utxos = await this.scriptUtxos(address);
    const out = await Promise.all(utxos.map((u) => map(u).catch(() => null)));
    return out.filter((x): x is Awaited<T> => x !== null) as T[];
  }

  // -------------------------------------------------------------- reads

  async listMine(address: string): Promise<MyPositions> {
    const [streams, escrows, campaigns] = await Promise.all([
      this.all(this.d.scripts.stream.address!, (u) => this.toStream(u)),
      this.all(this.d.scripts.escrow.address!, (u) => this.toEscrow(u)),
      this.all(this.d.scripts.campaign.address!, (u) => this.toCampaign(u)),
    ]);
    return {
      streams: streams.filter((s) => samePaymentKey(s.payer, address) || samePaymentKey(s.beneficiary, address)),
      escrows: escrows.filter((e) => samePaymentKey(e.client, address) || e.payees.some((p) => samePaymentKey(p.address, address))),
      campaigns: campaigns.filter((c) => samePaymentKey(c.owner, address) || samePaymentKey(c.attestor, address)),
    };
  }

  listCampaigns() {
    return this.all(this.d.scripts.campaign.address!, (u) => this.toCampaign(u));
  }

  private async byId<T extends { id: string }>(address: string, id: string, map: (u: UTxO) => Promise<T | null>) {
    if (!/^[0-9a-f]{56,120}$/.test(id) || !id.startsWith(this.policyId)) return null;
    const utxos = await this.provider.fetchAddressUTxOs(address, id);
    for (const u of utxos) {
      if (this.stateToken(u) === id && u.output.plutusData) {
        const x = await map(u);
        if (x) return x;
      }
    }
    return null;
  }

  getStream(id: string) {
    return this.byId(this.d.scripts.stream.address!, id, (u) => this.toStream(u));
  }
  getEscrow(id: string) {
    return this.byId(this.d.scripts.escrow.address!, id, (u) => this.toEscrow(u));
  }
  getCampaign(id: string) {
    return this.byId(this.d.scripts.campaign.address!, id, (u) => this.toCampaign(u));
  }

  // ------------------------------------------------------- tx preparation

  private requireWallet(w: ConnectedWallet) {
    if (!w.cip30) throw new Error("Connect a Cardano wallet to sign transactions.");
    if (w.networkId !== config.networkId) throw new Error(`Your wallet is on the wrong network. Switch it to ${config.network}.`);
  }

  private value(asset: Asset, amount: bigint, extra: Record<string, bigint> = {}): Record<string, bigint> {
    return isAda(asset) ? { lovelace: amount, ...extra } : { [assetUnit(asset)]: amount, ...extra };
  }

  private feeOutput(asset: Asset, fee: bigint) {
    if (isAda(asset)) return output({ address: this.d.feeAddress, value: { lovelace: fee > MIN_FEE_OUTPUT_LOVELACE ? fee : MIN_FEE_OUTPUT_LOVELACE }, label: "fee" });
    return output({ address: this.d.feeAddress, value: { [assetUnit(asset)]: fee }, label: "fee" });
  }

  /**
   * Check a built transaction before the wallet sees it: the labelled outputs
   * must go where the user asked, with the amounts the user confirmed. A
   * mismatch blocks signing rather than relying on the user to spot it.
   */
  private verify(built: BuiltTx, expect: { label: string; address: string; unit: string; atLeast: bigint }[]): string[] {
    const problems: string[] = [];
    for (const e of expect) {
      const outs = built.outputs.filter((o) => o.label === e.label);
      if (outs.length === 0) {
        problems.push(`The transaction is missing its ${e.label} output.`);
        continue;
      }
      for (const o of outs) {
        if (o.address !== e.address) problems.push(`The ${e.label} output goes to an unexpected address.`);
        if ((o.value[e.unit] ?? 0n) < e.atLeast) problems.push(`The ${e.label} output carries less than expected.`);
      }
    }
    if (built.network && typeof built.network === "object" && "networkId" in built.network && Number((built.network as { networkId: number }).networkId) !== config.networkId) {
      problems.push("The transaction was built for a different network.");
    }
    return problems;
  }

  private prepared(title: string, review: ReviewRow[], built: BuiltTx, blockers: string[], note?: string): PreparedTx {
    const rows: ReviewRow[] = [...review, { label: "Network fee", value: amt(BigInt(built.fee), ADA), mono: true }];
    let used = false;
    return {
      title,
      review: rows,
      blockers,
      note: note ?? NETWORK_FEE_NOTE,
      submit: async () => {
        if (used) throw new Error("This transaction was already submitted.");
        if (blockers.length) throw new Error(blockers.join(" "));
        used = true;
        await built.sign();
        await built.submit();
        return built.txHash;
      },
    };
  }

  private async seed(w: ConnectedWallet, b: TxBuilder) {
    const { utxos } = await b.readPayer(w.cip30);
    // Prefer a pure-ADA UTxO as the seed so the state token name never depends on token selection.
    const seed = utxos.find((u: { value: Record<string, bigint> }) => Object.keys(u.value).every((k) => k === "lovelace" || u.value[k] === 0n)) ?? utxos[0];
    if (!seed) throw new Error("Your wallet has no UTxOs. Fund it with test ADA from the faucet first.");
    return seed as { txHash: string; outputIndex: number };
  }

  private async createPosition(
    w: ConnectedWallet,
    kind: "stream" | "escrow" | "campaign",
    target: DeployedScript,
    asset: Asset,
    amount: bigint,
    datum: unknown,
    messages: string[],
    review: ReviewRow[],
  ): Promise<PreparedTx> {
    this.requireWallet(w);
    const b = await this.builder();
    const seed = await this.seed(w, b);
    const tn = stateTokenName(seed.txHash, seed.outputIndex);
    const unit = this.policyId + tn;
    const fee = protocolFee(amount, this.d.feeBps[kind]);
    const built = await b.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.create() }, assets: { [tn]: 1n } }),
        output({ address: target.address!, value: this.value(asset, amount, { [unit]: 1n }), datum: { type: "inline", data: datum as never }, label: "position" }),
        this.feeOutput(asset, fee),
        ...(messages.length ? [metadata({ metadataLabel: MSG_LABEL, value: { msg: messages.flatMap(msgChunks).slice(0, 64) } })] : []),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [
      { label: "position", address: target.address!, unit: assetUnit(asset), atLeast: amount },
      { label: "position", address: target.address!, unit, atLeast: 1n },
      { label: "fee", address: this.d.feeAddress, unit: assetUnit(asset), atLeast: fee },
    ]);
    return { ...this.prepared(`Create ${kind}`, review, built, blockers), positionId: unit };
  }

  // ------------------------------------------------------------- streams

  async createStream(w: ConnectedWallet, i: NewStreamInput) {
    const { rows } = feeRows("stream", i.amount, i.asset);
    const datum = encStreamDatum({ payer: w.address, beneficiary: i.beneficiary, asset: i.asset, total: i.amount, start: i.start, cliff: i.cliff, end: i.end, claimed: 0n, cancellable: i.cancellable });
    return this.createPosition(w, "stream", this.d.scripts.stream, i.asset, i.amount, datum, i.label ? [`slotstream:${i.label}`] : [], [
      { label: "Beneficiary", value: i.beneficiary, mono: true },
      { label: "Streams", value: amt(i.amount, i.asset), mono: true },
      dateRow("Starts", i.start),
      ...(i.cliff ? [dateRow("Cliff", i.cliff)] : []),
      dateRow("Fully vested", i.end),
      { label: "Payer can cancel", value: i.cancellable ? "Yes" : "No" },
      ...rows,
    ]);
  }

  async claim(w: ConnectedWallet, s: Stream, requested: bigint) {
    this.requireWallet(w);
    if (!samePaymentKey(w.address, s.beneficiary)) throw new Error("Only the beneficiary can claim.");
    const lower = Date.now() - LOWER_BOUND_LAG_MS;
    // Vesting is evaluated at the validity lower bound (PRD design decision),
    // so cap the claim at what has vested by then.
    const max = claimableAt(s, lower);
    const amount = requested > max ? max : requested;
    if (amount <= 0n) throw new Error("Nothing has vested yet as of the transaction's start time. Try again in a minute.");
    const final = s.claimed + amount >= s.total;
    const b = await this.builder();
    const remaining = s.total - s.claimed - amount;
    const parts = [
      spend.plutus({ utxo: { txHash: s.txHash, outputIndex: s.outputIndex }, script: this.script(this.d.scripts.stream), redeemer: { data: Redeemer.stream.claim(amount) }, label: "stream" }),
      guard.pubKey({ address: s.beneficiary }),
      validity({ from: lower, until: lower + VALIDITY_WINDOW_MS }),
      output({ address: s.beneficiary, value: this.value(s.asset, amount), label: "payout" }),
      ...(final
        ? [mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.close() }, assets: { [s.id.slice(56)]: -1n } })]
        : [output({ address: this.d.scripts.stream.address!, value: this.value(s.asset, remaining, { [s.id]: 1n }), datum: { type: "inline", data: encStreamDatum({ ...s, claimed: s.claimed + amount }) as never }, label: "continuing" })]),
    ];
    const built = await b.build(parts as never, { payer: w.cip30 });
    const blockers = this.verify(built, [
      { label: "payout", address: s.beneficiary, unit: assetUnit(s.asset), atLeast: amount },
      ...(final ? [] : [{ label: "continuing", address: this.d.scripts.stream.address!, unit: s.id, atLeast: 1n }]),
    ]);
    return this.prepared(
      "Claim",
      [
        { label: "You receive", value: amt(amount, s.asset), mono: true, emphasis: "total" },
        ...(amount < requested ? [{ label: "Why less than shown", value: "Vesting is counted at the transaction's start time, 90 s ago", emphasis: "warn" as const }] : []),
        { label: "Still streaming after this", value: amt(remaining, s.asset), mono: true },
      ],
      built,
      blockers,
    );
  }

  async cancelStream(w: ConnectedWallet, s: Stream) {
    this.requireWallet(w);
    if (!s.cancellable) throw new Error("This stream was created as non-cancellable.");
    if (!samePaymentKey(w.address, s.payer)) throw new Error("Only the payer can cancel.");
    // For a cancel, a later lower bound favours the beneficiary; use "now".
    const at = Date.now() - 5_000;
    const { toBeneficiary, toPayer } = cancelSplit(s, at);
    const b = await this.builder();
    const built = await b.build(
      [
        spend.plutus({ utxo: { txHash: s.txHash, outputIndex: s.outputIndex }, script: this.script(this.d.scripts.stream), redeemer: { data: Redeemer.stream.cancel() }, label: "stream" }),
        guard.pubKey({ address: s.payer }),
        validity({ from: at, until: at + VALIDITY_WINDOW_MS }),
        mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.close() }, assets: { [s.id.slice(56)]: -1n } }),
        ...(toBeneficiary > 0n ? [output({ address: s.beneficiary, value: this.value(s.asset, toBeneficiary), label: "beneficiary" })] : []),
        ...(toPayer > 0n ? [output({ address: s.payer, value: this.value(s.asset, toPayer), label: "refund" })] : []),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [
      ...(toBeneficiary > 0n ? [{ label: "beneficiary", address: s.beneficiary, unit: assetUnit(s.asset), atLeast: toBeneficiary }] : []),
    ]);
    return this.prepared(
      "Cancel stream",
      [
        { label: "Beneficiary receives (vested, unclaimed)", value: amt(toBeneficiary, s.asset), mono: true },
        { label: "Returns to you", value: amt(toPayer, s.asset), mono: true, emphasis: "total" },
      ],
      built,
      blockers,
    );
  }

  // ------------------------------------------------------------- escrows

  async createEscrow(w: ConnectedWallet, i: NewEscrowInput) {
    if (i.payees.length !== 1) throw new Error("Split payouts need the P1 split validator, which isn't deployed.");
    const total = i.milestones.reduce((a, m) => a + m.amount, 0n);
    const { rows } = feeRows("escrow", total, i.asset);
    const datum = encEscrowDatum({ client: w.address, payee: i.payees[0]!.address, asset: i.asset, milestones: i.milestones.map((m) => ({ ...m, released: false })) });
    return this.createPosition(
      w,
      "escrow",
      this.d.scripts.escrow,
      i.asset,
      total,
      datum,
      [`slotstream:${i.label ?? "Escrow"}`, ...i.milestones.map((m) => m.title.slice(0, 60))],
      [
        { label: "Payee", value: i.payees[0]!.address, mono: true },
        ...i.milestones.map((m, k) => ({ label: `${k + 1}. ${m.title}`, value: amt(m.amount, i.asset), mono: true })),
        ...rows,
      ],
    );
  }

  private async releaseMilestone(w: ConnectedWallet, e: Escrow, index: number, auto: boolean) {
    this.requireWallet(w);
    const m = e.milestones[index];
    if (!m || m.released) throw new Error("This milestone has already been released.");
    if (!auto && !samePaymentKey(w.address, e.client)) throw new Error("Only the client can approve milestones.");
    if (auto && (m.autoRelease === null || Date.now() < m.autoRelease)) throw new Error("The auto-release date hasn't passed yet.");
    const payee = e.payees[0]!.address;
    const milestones = e.milestones.map((x, k) => (k === index ? { ...x, released: true } : x));
    const remaining = milestones.filter((x) => !x.released).reduce((a, x) => a + x.amount, 0n);
    const final = remaining === 0n;
    const b = await this.builder();
    const from = auto ? Math.max(m.autoRelease! + 1, Date.now() - LOWER_BOUND_LAG_MS) : undefined;
    const built = await b.build(
      [
        spend.plutus({
          utxo: { txHash: e.txHash, outputIndex: e.outputIndex },
          script: this.script(this.d.scripts.escrow),
          redeemer: { data: auto ? Redeemer.escrow.autoRelease(index) : Redeemer.escrow.approve(index) },
          label: "escrow",
        }),
        ...(auto ? [validity({ from: from!, until: from! + VALIDITY_WINDOW_MS })] : [guard.pubKey({ address: e.client })]),
        output({ address: payee, value: this.value(e.asset, m.amount), label: "payout" }),
        ...(final
          ? [mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.close() }, assets: { [e.id.slice(56)]: -1n } })]
          : [output({ address: this.d.scripts.escrow.address!, value: this.value(e.asset, remaining, { [e.id]: 1n }), datum: { type: "inline", data: encEscrowDatum({ client: e.client, payee, asset: e.asset, milestones }) as never }, label: "continuing" })]),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [{ label: "payout", address: payee, unit: assetUnit(e.asset), atLeast: m.amount }]);
    return this.prepared(
      auto ? "Release milestone" : "Approve milestone",
      [
        { label: "Milestone", value: `${index + 1}. ${m.title}` },
        { label: `Pays ${shortAddress(payee)}`, value: amt(m.amount, e.asset), mono: true, emphasis: "total" },
      ],
      built,
      blockers,
    );
  }

  approveMilestone(w: ConnectedWallet, e: Escrow, index: number) {
    return this.releaseMilestone(w, e, index, false);
  }
  autoRelease(w: ConnectedWallet, e: Escrow, index: number) {
    if (!this.capabilities.autoRelease) throw new Error("Auto-release (P1) isn't in the deployed escrow validator yet.");
    return this.releaseMilestone(w, e, index, true);
  }
  async cancelEscrow(): Promise<PreparedTx> {
    throw new Error("Cancelling an escrow needs both parties' signatures; co-signing isn't available in this release.");
  }

  // ----------------------------------------------------------- campaigns

  async createCampaign(w: ConnectedWallet, i: NewCampaignInput) {
    const at = checkAddress(i.attestor, config.network);
    if (!at.ok) throw new Error(`Attestor: ${at.error}`);
    const { rows } = feeRows("campaign", i.budget, i.asset);
    const datum = encCampaignDatum({ owner: w.address, attestorPkh: at.pubKeyHash, asset: i.asset, rate: i.rate, cap: i.cap, deadline: i.deadline, allocated: 0n, vestDays: i.vestDays });
    return this.createPosition(w, "campaign", this.d.scripts.campaign, i.asset, i.budget, datum, [`slotstream:${i.title.slice(0, 60)}`], [
      { label: "Campaign", value: i.title },
      { label: "Budget", value: amt(i.budget, i.asset), mono: true },
      { label: "Pay rate", value: `${amt(i.rate, i.asset)} ${i.rateUnit === "per_post" ? "per post" : "per 1,000 views"}`, mono: true },
      { label: "Cap per recipient", value: amt(i.cap, i.asset), mono: true },
      dateRow("Deadline", i.deadline),
      { label: "Payouts", value: i.vestDays > 0 ? `Vest over ${i.vestDays} days` : "Paid directly" },
      ...rows,
    ]);
  }

  async allocate(w: ConnectedWallet, c: Campaign, lines: AllocationLine[]) {
    this.requireWallet(w);
    if (Date.now() >= c.deadline) throw new Error("The campaign deadline has passed; allocations are closed.");
    if (lines.length === 0) throw new Error("Select at least one verified submission.");
    const total = lines.reduce((a, l) => a + l.amount, 0n);
    if (lines.some((l) => l.amount <= 0n || l.amount > c.cap)) throw new Error("Every payout must be above 0 and at most the cap.");
    if (total > c.remaining) throw new Error("The pool doesn't hold enough for this batch.");
    for (const l of lines) {
      const chk = checkAddress(l.submission.payoutAddress, config.network);
      if (!chk.ok) throw new Error(`Submission ${l.submission.id}: ${chk.error}`);
    }
    const now = Date.now() - LOWER_BOUND_LAG_MS;
    const until = Math.min(c.deadline - 1, now + VALIDITY_WINDOW_MS);
    const vest = c.vestDays > 0;
    const streamTokens = lines.map((_, k) => stateTokenName(c.txHash, c.outputIndex, k + 1));
    const b = await this.builder();
    const remaining = c.remaining - total;
    const parts: unknown[] = [
      spend.plutus({
        utxo: { txHash: c.txHash, outputIndex: c.outputIndex },
        script: this.script(this.d.scripts.campaign),
        redeemer: { data: Redeemer.campaign.allocate(lines.map((l) => ({ recipient: l.submission.payoutAddress, amount: l.amount }))) },
        label: "pool",
      }),
      guard.pubKey({ address: w.address }),
      validity({ from: now, until }),
      ...lines.map((l, k) =>
        vest
          ? output({
              address: this.d.scripts.stream.address!,
              value: this.value(c.asset, l.amount, { [this.policyId + streamTokens[k]]: 1n }),
              datum: { type: "inline", data: encStreamDatum({ payer: c.owner, beneficiary: l.submission.payoutAddress, asset: c.asset, total: l.amount, start: now, cliff: null, end: now + c.vestDays * DAY_MS, claimed: 0n, cancellable: false }) as never },
              label: `alloc-${k}`,
            })
          : output({ address: l.submission.payoutAddress, value: this.value(c.asset, l.amount), label: `alloc-${k}` }),
      ),
      ...(vest ? [mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.create() }, assets: Object.fromEntries(streamTokens.map((t) => [t, 1n])) })] : []),
      output({
        address: this.d.scripts.campaign.address!,
        value: this.value(c.asset, remaining, { [c.id]: 1n }),
        datum: { type: "inline", data: encCampaignDatum({ owner: c.owner, attestorPkh: pkhOf(c.attestor)!, asset: c.asset, rate: c.rate, cap: c.cap, deadline: c.deadline, allocated: c.allocated + total, vestDays: c.vestDays }) as never },
        label: "pool-continuing",
      }),
    ];
    const built = await b.build(parts as never, { payer: w.cip30 });
    const blockers = this.verify(
      built,
      lines.map((l, k) => ({ label: `alloc-${k}`, address: vest ? this.d.scripts.stream.address! : l.submission.payoutAddress, unit: assetUnit(c.asset), atLeast: l.amount })),
    );
    if (pkhOf(w.address) !== pkhOf(c.attestor)) {
      blockers.push("Your wallet isn't this campaign's attestor, so the validator will reject the batch.");
    }
    return this.prepared(
      `Approve ${lines.length} payout${lines.length === 1 ? "" : "s"}`,
      [
        ...lines.map((l) => ({ label: shortAddress(l.submission.payoutAddress), value: amt(l.amount, c.asset), mono: true })),
        { label: "Total from the pool", value: amt(total, c.asset), mono: true, emphasis: "total" },
        { label: "Paid as", value: vest ? `Streams vesting over ${c.vestDays} days` : "Direct payments" },
      ],
      built,
      blockers,
    );
  }

  async reclaim(w: ConnectedWallet, c: Campaign) {
    this.requireWallet(w);
    if (!samePaymentKey(w.address, c.owner)) throw new Error("Only the campaign owner can reclaim.");
    if (Date.now() <= c.deadline) throw new Error("You can reclaim after the deadline.");
    const from = Math.max(c.deadline + 1, Date.now() - LOWER_BOUND_LAG_MS);
    const b = await this.builder();
    const built = await b.build(
      [
        spend.plutus({ utxo: { txHash: c.txHash, outputIndex: c.outputIndex }, script: this.script(this.d.scripts.campaign), redeemer: { data: Redeemer.campaign.reclaim() }, label: "pool" }),
        guard.pubKey({ address: c.owner }),
        validity({ from, until: from + VALIDITY_WINDOW_MS }),
        mint.plutus({ script: this.script(this.d.scripts.mint), redeemer: { data: Redeemer.mint.close() }, assets: { [c.id.slice(56)]: -1n } }),
        output({ address: c.owner, value: this.value(c.asset, c.remaining), label: "refund" }),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [{ label: "refund", address: c.owner, unit: assetUnit(c.asset), atLeast: c.remaining }]);
    return this.prepared("Reclaim unspent budget", [{ label: "Returns to you", value: amt(c.remaining, c.asset), mono: true, emphasis: "total" }], built, blockers);
  }

  async topUp(w: ConnectedWallet, c: Campaign, amount: bigint) {
    this.requireWallet(w);
    if (!this.capabilities.topUp) throw new Error("Top-up (P1) isn't in the deployed campaign validator yet.");
    const fee = protocolFee(amount, this.d.feeBps.campaign);
    const b = await this.builder();
    const attestorPkh = pkhOf(c.attestor)!;
    const built = await b.build(
      [
        spend.plutus({ utxo: { txHash: c.txHash, outputIndex: c.outputIndex }, script: this.script(this.d.scripts.campaign), redeemer: { data: Redeemer.campaign.topUp() }, label: "pool" }),
        guard.pubKey({ address: c.owner }),
        output({
          address: this.d.scripts.campaign.address!,
          value: this.value(c.asset, c.remaining + amount, { [c.id]: 1n }),
          datum: { type: "inline", data: encCampaignDatum({ owner: c.owner, attestorPkh, asset: c.asset, rate: c.rate, cap: c.cap, deadline: c.deadline, allocated: c.allocated, vestDays: c.vestDays }) as never },
          label: "pool-continuing",
        }),
        this.feeOutput(c.asset, fee),
      ] as never,
      { payer: w.cip30 },
    );
    const { rows } = feeRows("campaign", amount, c.asset);
    const blockers = this.verify(built, [{ label: "fee", address: this.d.feeAddress, unit: assetUnit(c.asset), atLeast: fee }]);
    return this.prepared("Top up budget", [{ label: "Adds to the pool", value: amt(amount, c.asset), mono: true }, ...rows], built, blockers);
  }
}
