import {
  BlockfrostProvider,
  YaciProvider,
  TxBuilder,
  customNetwork,
  guard,
  metadata,
  mint,
  output,
  pubKeyAddress,
  referenceInput,
  serializeAddressObj,
  spend,
  validity,
  type BuiltTx,
  type NetworkInput,
  type UTxO,
} from "@meshsdk/core";
import { cancelParts, claimParts, lockParts, slotStart, vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { config } from "../../config/env";
import { ADA, isAda, assetUnit, type Asset, type Campaign, type Escrow, type Stream } from "../../domain/types";
import { claimableAt, DAY_MS } from "../../domain/vesting";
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
import { decCampaignDatum, decEscrowDatum, decVestingDatum, encCampaignDatum, encEscrowDatum, Redeemer, stateTokenName, type AssetResolver } from "./abi";

// Chain mode over MeshJS 2 (the version off-chain/ pins) and the
// ContractsLibrary MeshJS package:
//   • streams   → ContractsLibrary linear vesting (lockParts / claimParts / cancelParts)
//   • escrows   → our escrow multivalidator
//   • campaigns → our campaign multivalidator; vested payouts are new
//                 ContractsLibrary vesting positions
// Transactions are built in the browser and signed by the user's CIP-30
// wallet; nothing here sees a key. Each built transaction is checked against
// what the user asked for before the wallet opens.

const VERSION = "V3" as const;
const LOWER_BOUND_LAG_MS = 60_000;
const VALIDITY_WINDOW_MS = 10 * 60_000;
const MIN_FEE_OUTPUT_LOVELACE = 1_000_000n;
/** Must equal `recovery_grace_ms` in on-chain/validators/campaign.ak. */
const RECOVERY_GRACE_MS = 2_592_000_000;
const MSG_LABEL = 674n;

type Provider = BlockfrostProvider | YaciProvider;

const hexToText = (hex: string): string | null => {
  try {
    const s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)));
    return /^[\x20-\x7e]{1,32}$/.test(s) ? s : null;
  } catch {
    return null;
  }
};
const msgChunks = (s: string) => s.match(/.{1,60}/gsu) ?? [];
const pkhOf = (a: string): string => {
  const h = pkhOfAddress(a, config.network);
  if (!h) throw new Error("Expected a wallet (key) address on " + config.network);
  return h;
};
const addrOfPkh = (pkh: string) => serializeAddressObj(pubKeyAddress(pkh), config.networkId);
const streamId = (u: UTxO) => `${u.input.txHash}-${u.input.outputIndex}`;

export class ChainSlotstreamService implements SlotstreamService {
  readonly mode = "chain" as const;
  readonly capabilities: Capabilities;
  private readonly provider: Provider;
  private readonly d: Deployment;
  private networkPromise: Promise<NetworkInput> | null = null;
  private readonly labels = new Map<string, Promise<string[] | null>>();

  constructor(deployment: Deployment, private readonly api: SubmissionsApi) {
    this.d = deployment;
    this.provider = config.indexerUrl ? new YaciProvider(config.indexerUrl) : new BlockfrostProvider(config.chainApiUrl!);
    const f = deployment.features ?? {};
    this.capabilities = { autoRelease: !!f.autoRelease, split: false, topUp: !!f.topUp, escrowCancel: false };
  }

  // ------------------------------------------------------------ plumbing

  private network(): Promise<NetworkInput> {
    if (!config.indexerUrl) return Promise.resolve(config.network);
    this.networkPromise ??= (async () => {
      let slotLengthMs = 1000;
      let epochLength = 432000;
      try {
        const g = await this.provider.get("genesis");
        if (Number(g?.slot_length) > 0) slotLengthMs = Number(g.slot_length) * 1000;
        if (Number(g?.epoch_length) > 0) epochLength = Number(g.epoch_length);
      } catch {
        /* devnet default */
      }
      const tip = await this.provider.get("blocks/latest");
      return customNetwork({ name: "devnet", systemStart: Number(tip.time) * 1000 - Number(tip.slot) * slotLengthMs, slotLengthMs, epochLength } as never);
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

  private async settingsInput() {
    const s = this.d.settings;
    const u = (await this.provider.fetchAddressUTxOs(s.address, s.policyId + s.tokenName)).find((x) => x.output.plutusData);
    if (!u) throw new Error("The protocol's Settings record wasn't found on chain.");
    return referenceInput({ utxo: u, label: "settings" });
  }

  /** The state token on a UTxO: exactly one unit of the script's own policy. */
  private stateToken(u: UTxO, policy: string): string | null {
    const mine = u.output.amount.filter((a) => a.unit.startsWith(policy) && a.unit.length > 56);
    return mine.length === 1 && mine[0]!.quantity === "1" ? mine[0]!.unit : null;
  }

  private cleanValue(u: UTxO, asset: Asset, extra?: string | null): boolean {
    const allowed = new Set(["lovelace", assetUnit(asset), ...(extra ? [extra] : [])]);
    return u.output.amount.every((a) => allowed.has(a.unit));
  }

  private held(u: UTxO, asset: Asset): bigint {
    return u.output.amount.filter((a) => a.unit === assetUnit(asset)).reduce((s, a) => s + BigInt(a.quantity), 0n);
  }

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

  // ------------------------------------------------------------- decoding

  private toStream(u: UTxO): Stream | null {
    if (!u.output.plutusData) return null;
    const v = decVestingDatum(u.output.plutusData, this.resolveAsset);
    if (!v || !this.cleanValue(u, v.asset)) return null;
    const held = this.held(u, v.asset);
    const remaining = held > v.total ? v.total : held;
    return {
      kind: "stream",
      id: streamId(u),
      txHash: u.input.txHash,
      outputIndex: u.input.outputIndex,
      payer: addrOfPkh(v.lockerPkh),
      beneficiary: addrOfPkh(v.beneficiaryPkh),
      asset: v.asset,
      total: v.total,
      start: v.start,
      cliff: null,
      end: v.end,
      claimed: v.total - remaining,
      recovery: v.recovery,
    };
  }

  private async toEscrow(u: UTxO): Promise<Escrow | null> {
    const token = this.stateToken(u, this.d.scripts.escrow.hash);
    if (!token || !u.output.plutusData) return null;
    const f = decEscrowDatum(u.output.plutusData, config.networkId, this.resolveAsset);
    if (!f || !this.cleanValue(u, f.asset, token)) return null;
    const msg = (await this.creationMessage(token)) ?? [];
    return {
      kind: "escrow",
      id: token,
      txHash: u.input.txHash,
      outputIndex: u.input.outputIndex,
      client: f.client,
      payees: [{ address: f.payee, shareBps: 10_000 }],
      asset: f.asset,
      label: msg[0]?.replace(/^slotstream:/, ""),
      milestones: f.milestones.map((m, i) => ({ ...m, title: msg[i + 1] ?? `Milestone ${i + 1}` })),
    };
  }

  private async toCampaign(u: UTxO): Promise<Campaign | null> {
    const token = this.stateToken(u, this.d.scripts.campaign.hash);
    if (!token || !u.output.plutusData) return null;
    const f = decCampaignDatum(u.output.plutusData, config.networkId, this.resolveAsset);
    if (!f || !this.cleanValue(u, f.asset, token)) return null;
    const meta = await this.api.getCampaignMeta(token).catch(() => null);
    const msg = meta ? null : await this.creationMessage(token);
    return {
      kind: "campaign",
      id: token,
      txHash: u.input.txHash,
      outputIndex: u.input.outputIndex,
      owner: f.owner,
      attestor: pkhOf(f.owner) === f.attestorPkh ? f.owner : addrOfPkh(f.attestorPkh),
      asset: f.asset,
      rate: f.rate,
      rateUnit: meta?.rateUnit ?? "per_1000_views",
      cap: f.cap,
      deadline: f.deadline,
      allocated: f.allocated,
      remaining: this.held(u, f.asset),
      vestDays: f.vestDays,
      title: meta?.title ?? msg?.[0]?.replace(/^slotstream:/, "") ?? `Campaign ${token.slice(56, 64)}`,
      description: meta?.description ?? "",
    };
  }

  private async all<T>(address: string, map: (u: UTxO) => Promise<T | null> | T | null): Promise<T[]> {
    const utxos = await this.provider.fetchAddressUTxOs(address);
    const out = await Promise.all(
      utxos.map(async (u) => {
        try {
          return await map(u);
        } catch {
          return null;
        }
      }),
    );
    return out.filter((x): x is Awaited<T> => x !== null) as T[];
  }

  // ---------------------------------------------------------------- reads

  async listMine(address: string): Promise<MyPositions> {
    const me = pkhOf(address);
    const [streams, escrows, campaigns] = await Promise.all([
      this.all(this.d.scripts.vesting.address, (u) => this.toStream(u)),
      this.all(this.d.scripts.escrow.address, (u) => this.toEscrow(u)),
      this.all(this.d.scripts.campaign.address, (u) => this.toCampaign(u)),
    ]);
    return {
      streams: streams.filter((s) => pkhOf(s.payer) === me || pkhOf(s.beneficiary) === me),
      escrows: escrows.filter((e) => pkhOf(e.client) === me || e.payees.some((p) => pkhOf(p.address) === me)),
      campaigns: campaigns.filter((c) => pkhOf(c.owner) === me || pkhOf(c.attestor) === me),
    };
  }

  listCampaigns() {
    return this.all(this.d.scripts.campaign.address, (u) => this.toCampaign(u));
  }

  async getStream(id: string) {
    const m = /^([0-9a-f]{64})-(\d{1,4})$/.exec(id);
    if (!m) return null;
    const u = (await this.provider.fetchUTxOs(m[1]!, Number(m[2]))).find((x) => x.output.address === this.d.scripts.vesting.address);
    return u ? this.toStream(u) : null;
  }

  private async byToken<T>(address: string, unit: string, map: (u: UTxO) => Promise<T | null>) {
    if (!/^[0-9a-f]{120}$/.test(unit)) return null;
    for (const u of await this.provider.fetchAddressUTxOs(address, unit)) {
      const x = await map(u);
      if (x) return x;
    }
    return null;
  }
  getEscrow(id: string) {
    return this.byToken(this.d.scripts.escrow.address, id, (u) => this.toEscrow(u));
  }
  getCampaign(id: string) {
    return this.byToken(this.d.scripts.campaign.address, id, (u) => this.toCampaign(u));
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

  /** Outputs must go where the user asked, carrying at least what the user confirmed. */
  private verify(built: BuiltTx, expect: { address: string; unit: string; atLeast: bigint; what: string }[]): string[] {
    const problems: string[] = [];
    for (const e of expect) {
      const total = built.outputs.filter((o) => o.address === e.address).reduce((s, o) => s + (o.value[e.unit] ?? 0n), 0n);
      if (total < e.atLeast) problems.push(`The ${e.what} output is missing or carries less than expected.`);
    }
    return problems;
  }

  private prepared(title: string, review: ReviewRow[], built: BuiltTx, blockers: string[], positionId?: string): PreparedTx {
    let used = false;
    return {
      title,
      review: [...review, { label: "Network fee", value: amt(BigInt(built.fee), ADA), mono: true }],
      blockers,
      note: NETWORK_FEE_NOTE,
      positionId,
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
    const s = utxos.find((u: { value: Record<string, bigint> }) => Object.keys(u.value).every((k) => k === "lovelace")) ?? utxos[0];
    if (!s) throw new Error("Your wallet has no UTxOs. Fund it with test ADA from the faucet first.");
    return s as { txHash: string; outputIndex: number };
  }

  private async createPosition(w: ConnectedWallet, which: "escrow" | "campaign", asset: Asset, amount: bigint, datum: unknown, messages: string[], review: ReviewRow[]) {
    this.requireWallet(w);
    const s = this.d.scripts[which];
    const b = await this.builder();
    const seed = await this.seed(w, b);
    const name = stateTokenName(seed.txHash, seed.outputIndex);
    const unit = s.hash + name;
    const fee = protocolFee(amount, this.d.feeBps[which]);
    const built = await b.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({ script: this.script(s), redeemer: { data: Redeemer.mint.create(seed.txHash, seed.outputIndex) }, assets: { [name]: 1n } }),
        output({ address: s.address, value: this.value(asset, amount, { [unit]: 1n }), datum: { type: "inline", data: datum as never }, label: "position" }),
        this.feeOutput(asset, fee),
        await this.settingsInput(),
        ...(which === "campaign" ? [validity({ until: Date.now() + VALIDITY_WINDOW_MS })] : []),
        ...(messages.length ? [metadata({ metadataLabel: MSG_LABEL, value: { msg: messages.flatMap(msgChunks).slice(0, 64) } })] : []),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [
      { address: s.address, unit: assetUnit(asset), atLeast: amount, what: which },
      { address: s.address, unit, atLeast: 1n, what: `${which} state token` },
      { address: this.d.feeAddress, unit: assetUnit(asset), atLeast: fee, what: "protocol fee" },
    ]);
    return this.prepared(`Create ${which}`, review, built, blockers, unit);
  }

  // ------------------------------------------------------------- streams

  private vestingDatum(s: Pick<Stream, "beneficiary" | "payer" | "asset" | "total" | "start" | "end" | "recovery">): VestingDatum {
    return {
      beneficiary: { kind: "key", hash: pkhOf(s.beneficiary) },
      locker: { kind: "key", hash: pkhOf(s.payer) },
      vesting: [{ policyId: s.asset.policyId, assetName: s.asset.assetName, total: s.total }],
      startTime: s.start,
      endTime: s.end,
      recoveryTime: s.recovery,
    };
  }

  async createStream(w: ConnectedWallet, i: NewStreamInput) {
    this.requireWallet(w);
    const { rows } = feeRows("stream", i.amount, i.asset);
    const fee = protocolFee(i.amount, this.d.feeBps.stream);
    const datum = this.vestingDatum({ beneficiary: i.beneficiary, payer: w.address, asset: i.asset, total: i.amount, start: i.start, end: i.end, recovery: i.recovery });
    const b = await this.builder();
    const built = await b.build(
      [
        ...lockParts({ datum, networkId: config.networkId }),
        this.feeOutput(i.asset, fee),
        ...(i.label ? [metadata({ metadataLabel: MSG_LABEL, value: { msg: [`slotstream:${i.label.slice(0, 60)}`] } })] : []),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [
      { address: this.d.scripts.vesting.address, unit: assetUnit(i.asset), atLeast: i.amount, what: "stream" },
      { address: this.d.feeAddress, unit: assetUnit(i.asset), atLeast: fee, what: "protocol fee" },
    ]);
    return this.prepared(
      "Create stream",
      [
        { label: "Beneficiary", value: i.beneficiary, mono: true },
        { label: "Streams", value: amt(i.amount, i.asset), mono: true },
        dateRow("Starts", i.start),
        dateRow("Fully vested", i.end),
        dateRow("You can recover unclaimed funds after", i.recovery),
        { label: "Contract", value: "ContractsLibrary linear vesting" },
        ...rows,
      ],
      built,
      blockers,
    );
  }

  private async streamUtxo(s: Stream) {
    const u = (await this.provider.fetchUTxOs(s.txHash, s.outputIndex)).find((x) => x.output.address === this.d.scripts.vesting.address);
    if (!u) throw new Error("This stream's UTxO was already spent. Refresh the page.");
    return u;
  }

  async claim(w: ConnectedWallet, s: Stream, requested: bigint) {
    this.requireWallet(w);
    if (!samePaymentKey(w.address, s.beneficiary)) throw new Error("Only the beneficiary can claim.");
    const validFrom = Date.now() - LOWER_BOUND_LAG_MS;
    const available = claimableAt(s, validFrom);
    if (available <= 0n) throw new Error("Nothing has vested yet as of the transaction's start time. Try again in a minute.");
    const b = await this.builder();
    // ContractsLibrary claims take everything vested at the lower bound; the
    // rest stays locked under the same datum.
    const built = await b.build(claimParts({ vestingUtxo: await this.streamUtxo(s), datum: this.vestingDatum(s), validFrom }) as never, { payer: w.cip30 });
    const remaining = s.total - (s.claimed + available);
    const blockers =
      remaining > 0n ? this.verify(built, [{ address: this.d.scripts.vesting.address, unit: assetUnit(s.asset), atLeast: remaining, what: "remaining stream" }]) : [];
    return this.prepared(
      "Claim",
      [
        { label: "You receive", value: amt(available, s.asset), mono: true, emphasis: "total" },
        ...(available !== requested ? [{ label: "Note", value: "A claim takes everything vested as of the transaction's start", emphasis: "warn" as const }] : []),
        { label: "Still streaming after this", value: amt(remaining > 0n ? remaining : 0n, s.asset), mono: true },
      ],
      built,
      blockers,
    );
  }

  async recoverStream(w: ConnectedWallet, s: Stream) {
    this.requireWallet(w);
    if (!samePaymentKey(w.address, s.payer)) throw new Error("Only the payer can recover.");
    if (Date.now() <= s.recovery) throw new Error("You can recover only after the recovery date.");
    const b = await this.builder();
    const built = await b.build(
      cancelParts({ vestingUtxo: await this.streamUtxo(s), datum: this.vestingDatum(s), validFrom: Math.max(s.recovery + 1, Date.now() - LOWER_BOUND_LAG_MS) }) as never,
      { payer: w.cip30 },
    );
    return this.prepared("Recover unclaimed funds", [{ label: "Returns to you", value: amt(s.total - s.claimed, s.asset), mono: true, emphasis: "total" }], built, []);
  }

  // ------------------------------------------------------------- escrows

  async createEscrow(w: ConnectedWallet, i: NewEscrowInput) {
    if (i.payees.length !== 1) throw new Error("Split payouts aren't in the deployed escrow validator.");
    const total = i.milestones.reduce((a, m) => a + m.amount, 0n);
    const { rows } = feeRows("escrow", total, i.asset);
    const datum = encEscrowDatum({ client: w.address, payee: i.payees[0]!.address, asset: i.asset, milestones: i.milestones.map((m) => ({ ...m, released: false })) });
    return this.createPosition(w, "escrow", i.asset, total, datum, [`slotstream:${i.label ?? "Escrow"}`, ...i.milestones.map((m) => m.title.slice(0, 60))], [
      { label: "Payee", value: i.payees[0]!.address, mono: true },
      ...i.milestones.map((m, k) => ({ label: `${k + 1}. ${m.title}`, value: amt(m.amount, i.asset), mono: true })),
      ...rows,
    ]);
  }

  private async releaseMilestone(w: ConnectedWallet, e: Escrow, index: number, auto: boolean) {
    this.requireWallet(w);
    const s = this.d.scripts.escrow;
    const m = e.milestones[index];
    if (!m || m.released) throw new Error("This milestone has already been released.");
    if (!auto && !samePaymentKey(w.address, e.client)) throw new Error("Only the client can approve milestones.");
    if (auto && (m.autoRelease === null || Date.now() < m.autoRelease)) throw new Error("The auto-release date hasn't passed yet.");
    const payee = e.payees[0]!.address;
    const milestones = e.milestones.map((x, k) => (k === index ? { ...x, released: true } : x));
    const remaining = milestones.filter((x) => !x.released).reduce((a, x) => a + x.amount, 0n);
    const utxo = (await this.provider.fetchAddressUTxOs(s.address, e.id)).find((u) => u.output.plutusData);
    if (!utxo) throw new Error("This escrow's UTxO wasn't found. Refresh the page.");
    const from = auto ? Math.max(m.autoRelease! + 1, Date.now() - LOWER_BOUND_LAG_MS) : undefined;
    const b = await this.builder();
    const built = await b.build(
      [
        spend.plutus({ utxo, script: this.script(s), redeemer: { data: auto ? Redeemer.escrow.autoRelease(index) : Redeemer.escrow.approve(index) }, label: "escrow" }),
        ...(auto ? [validity({ from: from!, until: from! + VALIDITY_WINDOW_MS })] : [guard.pubKey({ address: e.client })]),
        output({ address: payee, value: this.value(e.asset, m.amount), label: "payout" }),
        ...(remaining === 0n
          ? [mint.plutus({ script: this.script(s), redeemer: { data: Redeemer.mint.close() }, assets: { [e.id.slice(56)]: -1n } })]
          : [output({ address: s.address, value: this.value(e.asset, remaining, { [e.id]: 1n }), datum: { type: "inline", data: encEscrowDatum({ client: e.client, payee, asset: e.asset, milestones }) as never }, label: "continuing" })]),
        await this.settingsInput(),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(built, [{ address: payee, unit: assetUnit(e.asset), atLeast: m.amount, what: "payout" }]);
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
    return this.releaseMilestone(w, e, index, true);
  }
  async cancelEscrow(): Promise<PreparedTx> {
    throw new Error("Cancelling an escrow needs both parties' signatures; co-signing isn't available in this release.");
  }

  // ------------------------------------------------------------ campaigns

  async createCampaign(w: ConnectedWallet, i: NewCampaignInput) {
    const at = checkAddress(i.attestor, config.network);
    if (!at.ok) throw new Error(`Attestor: ${at.error}`);
    const { rows } = feeRows("campaign", i.budget, i.asset);
    const datum = encCampaignDatum({ owner: w.address, attestorPkh: at.pubKeyHash, asset: i.asset, rate: i.rate, cap: i.cap, deadline: i.deadline, allocated: 0n, vestDays: i.vestDays });
    return this.createPosition(w, "campaign", i.asset, i.budget, datum, [`slotstream:${i.title.slice(0, 60)}`], [
      { label: "Campaign", value: i.title },
      { label: "Budget", value: amt(i.budget, i.asset), mono: true },
      { label: "Pay rate", value: `${amt(i.rate, i.asset)} ${i.rateUnit === "per_post" ? "per post" : "per 1,000 views"}`, mono: true },
      { label: "Cap per payout", value: amt(i.cap, i.asset), mono: true },
      dateRow("Deadline", i.deadline),
      { label: "Payouts", value: i.vestDays > 0 ? `ContractsLibrary vesting over ${i.vestDays} days` : "Paid directly" },
      ...rows,
    ]);
  }

  private async poolUtxo(c: Campaign) {
    const u = (await this.provider.fetchAddressUTxOs(this.d.scripts.campaign.address, c.id)).find((x) => x.output.plutusData);
    if (!u) throw new Error("The campaign pool wasn't found. Refresh the page.");
    return u;
  }

  async allocate(w: ConnectedWallet, c: Campaign, lines: AllocationLine[]) {
    this.requireWallet(w);
    const s = this.d.scripts.campaign;
    if (Date.now() >= c.deadline) throw new Error("The campaign deadline has passed; allocations are closed.");
    if (lines.length === 0) throw new Error("Select at least one verified submission.");
    if (pkhOf(w.address) !== pkhOf(c.attestor)) throw new Error("Only the campaign's attestor can approve payouts.");
    const recipients = new Set(lines.map((l) => pkhOf(l.submission.payoutAddress)));
    if (recipients.size !== lines.length) throw new Error("Each creator can appear once per batch. Approve repeat submitters in a separate batch.");
    const total = lines.reduce((a, l) => a + l.amount, 0n);
    if (lines.some((l) => l.amount <= 0n || l.amount > c.cap)) throw new Error("Every payout must be above 0 and at most the cap.");
    if (total > c.remaining) throw new Error("The pool doesn't hold enough for this batch.");
    const b = await this.builder();
    // Snap to the start of the enclosing slot. The builder turns the validity
    // bound into a slot, so the validator reads that slot's start as `now`;
    // writing the same value into the vesting datum keeps `start_time >= now`
    // exactly true. Without this the datum can sit a fraction of a slot behind
    // the bound and `is_vesting_payout` rejects the whole batch.
    const now = slotStart(b, Date.now() - LOWER_BOUND_LAG_MS);
    const until = Math.min(c.deadline - 1, now + VALIDITY_WINDOW_MS);
    const vest = c.vestDays > 0;
    const vestingAddress = this.d.scripts.vesting.address;
    const payouts = lines.map((l, k) => {
      if (!vest) return output({ address: l.submission.payoutAddress, value: this.value(c.asset, l.amount), label: `alloc-${k}` });
      const datum: VestingDatum = {
        beneficiary: { kind: "key", hash: pkhOf(l.submission.payoutAddress) },
        locker: { kind: "key", hash: pkhOf(c.owner) },
        vesting: [{ policyId: c.asset.policyId, assetName: c.asset.assetName, total: l.amount }],
        startTime: now,
        endTime: now + c.vestDays * DAY_MS,
        recoveryTime: now + c.vestDays * DAY_MS + RECOVERY_GRACE_MS,
      };
      return output({ address: vestingAddress, value: this.value(c.asset, l.amount), datum: { type: "inline", data: vestingDatumToData(datum) }, label: `alloc-${k}` });
    });
    const built = await b.build(
      [
        spend.plutus({
          utxo: await this.poolUtxo(c),
          script: this.script(s),
          redeemer: { data: Redeemer.campaign.allocate(lines.map((l) => ({ recipient: l.submission.payoutAddress, amount: l.amount }))) },
          label: "pool",
        }),
        guard.pubKey({ address: w.address }),
        validity({ from: now, until }),
        output({
          address: s.address,
          value: this.value(c.asset, c.remaining - total, { [c.id]: 1n }),
          datum: {
            type: "inline",
            data: encCampaignDatum({ owner: c.owner, attestorPkh: pkhOf(c.attestor), asset: c.asset, rate: c.rate, cap: c.cap, deadline: c.deadline, allocated: c.allocated + total, vestDays: c.vestDays }) as never,
          },
          label: "pool-continuing",
        }),
        ...payouts,
        await this.settingsInput(),
      ] as never,
      { payer: w.cip30 },
    );
    const blockers = this.verify(
      built,
      vest
        ? [{ address: vestingAddress, unit: assetUnit(c.asset), atLeast: total, what: "vesting payouts" }]
        : lines.map((l) => ({ address: l.submission.payoutAddress, unit: assetUnit(c.asset), atLeast: l.amount, what: "payout" })),
    );
    return this.prepared(
      `Approve ${lines.length} payout${lines.length === 1 ? "" : "s"}`,
      [
        ...lines.map((l) => ({ label: shortAddress(l.submission.payoutAddress), value: amt(l.amount, c.asset), mono: true })),
        { label: "Total from the pool", value: amt(total, c.asset), mono: true, emphasis: "total" },
        { label: "Paid as", value: vest ? `ContractsLibrary vesting over ${c.vestDays} days` : "Direct payments" },
      ],
      built,
      blockers,
    );
  }

  async reclaim(w: ConnectedWallet, c: Campaign) {
    this.requireWallet(w);
    const s = this.d.scripts.campaign;
    if (!samePaymentKey(w.address, c.owner)) throw new Error("Only the campaign owner can reclaim.");
    if (Date.now() <= c.deadline) throw new Error("You can reclaim after the deadline.");
    const from = Math.max(c.deadline + 1, Date.now() - LOWER_BOUND_LAG_MS);
    const b = await this.builder();
    const built = await b.build(
      [
        spend.plutus({ utxo: await this.poolUtxo(c), script: this.script(s), redeemer: { data: Redeemer.campaign.reclaim() }, label: "pool" }),
        guard.pubKey({ address: c.owner }),
        validity({ from, until: from + VALIDITY_WINDOW_MS }),
        mint.plutus({ script: this.script(s), redeemer: { data: Redeemer.mint.close() }, assets: { [c.id.slice(56)]: -1n } }),
      ] as never,
      { payer: w.cip30 },
    );
    return this.prepared("Reclaim unspent budget", [{ label: "Returns to you", value: amt(c.remaining, c.asset), mono: true, emphasis: "total" }], built, []);
  }

  async topUp(w: ConnectedWallet, c: Campaign, amount: bigint) {
    this.requireWallet(w);
    const s = this.d.scripts.campaign;
    if (!samePaymentKey(w.address, c.owner)) throw new Error("Only the campaign owner can top up.");
    const fee = protocolFee(amount, this.d.feeBps.campaign);
    const b = await this.builder();
    const built = await b.build(
      [
        spend.plutus({ utxo: await this.poolUtxo(c), script: this.script(s), redeemer: { data: Redeemer.campaign.topUp() }, label: "pool" }),
        guard.pubKey({ address: c.owner }),
        validity({ until: Math.min(c.deadline - 1, Date.now() + VALIDITY_WINDOW_MS) }),
        output({
          address: s.address,
          value: this.value(c.asset, c.remaining + amount, { [c.id]: 1n }),
          datum: {
            type: "inline",
            data: encCampaignDatum({ owner: c.owner, attestorPkh: pkhOf(c.attestor), asset: c.asset, rate: c.rate, cap: c.cap, deadline: c.deadline, allocated: c.allocated, vestDays: c.vestDays }) as never,
          },
          label: "pool-continuing",
        }),
        this.feeOutput(c.asset, fee),
        await this.settingsInput(),
      ] as never,
      { payer: w.cip30 },
    );
    const { rows } = feeRows("campaign", amount, c.asset);
    const blockers = this.verify(built, [{ address: this.d.feeAddress, unit: assetUnit(c.asset), atLeast: fee, what: "protocol fee" }]);
    return this.prepared("Top up budget", [{ label: "Adds to the pool", value: amt(amount, c.asset), mono: true }, ...rows], built, blockers);
  }
}
