import {
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  metadata,
  mint,
  mNone,
  mPubKeyAddress,
  mSome,
  output,
  pubKeyAddress,
  referenceInput,
  serializeAddressObj,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  TxBuilder,
  validity,
  type BuiltTx,
  type Data,
  type NetworkInput,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  cancelParts,
  claimParts,
  lockParts,
  slotStart,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
  type VestingDatum,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import { findSettingsUtxo, findValidator, LANGUAGE_VERSION, type ChainIO as Provider, type SettingsRef } from "./contract.js";

// ---------------------------------------------------------------------------
// Slotstream off-chain core (browser-safe: no Node-only imports).
//
// Three products, one protocol:
//   • Streams          → ContractsLibrary linear vesting (used as shipped).
//   • Milestone escrow → our `escrow` multivalidator (on-chain/validators).
//   • Campaign pools   → our `campaign` multivalidator; vested payouts are new
//                        ContractsLibrary vesting positions.
// Both of our validators read the ContractsLibrary Settings instance (pause)
// and enforce the protocol fee when a position is created.
//
// Encodings here must match the Aiken types in on-chain/validators/*.ak and
// lib/slotstream/common.ak; spec/ documents them.
// ---------------------------------------------------------------------------

export const DAY_MS = 86_400_000;
/** Must equal `recovery_grace_ms` in campaign.ak. */
export const RECOVERY_GRACE_MS = 2_592_000_000;
/** Lower bound of validity sits this far in the past so nodes behind the tip accept it. */
export const LOWER_BOUND_LAG_MS = 60_000;
const VALIDITY_WINDOW_MS = 10 * 60_000;
const MIN_FEE_LOVELACE = 1_000_000n;
const MSG_LABEL = 674n;

export type Asset = { policyId: string; assetName: string };
export const ADA: Asset = { policyId: "", assetName: "" };
export const unitOf = (a: Asset) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetName);

/** Protocol parameters applied to both validators (`Protocol` in common.ak). */
export type ProtocolParams = {
  feePkh: string;
  feeBps: number;
  settingsPolicy: string;
  settingsTokenName: string;
};

export type DeployedScript = { code: string; hash: string; address?: string };

/**
 * A deployed Slotstream instance. Written to blueprint/deployment.json by
 * `just deploy`; the frontend reads the same file.
 */
export type Deployment = {
  network: string;
  feeAddress: string;
  feeBps: { stream: number; escrow: number; campaign: number };
  settings: SettingsRef;
  scripts: {
    escrow: DeployedScript & { address: string };
    campaign: DeployedScript & { address: string };
    vesting: DeployedScript & { address: string };
  };
  features: { autoRelease: boolean; split: boolean; topUp: boolean; escrowCancel: boolean };
};

// --------------------------------------------------------------- scripts

export function protocolData(p: ProtocolParams): Data {
  return mConStr0([p.feePkh, BigInt(p.feeBps), p.settingsPolicy, p.settingsTokenName]);
}

function compiled(title: string): string {
  if (bundledBlueprint === null) {
    throw new Error("No blueprint bundled: build on-chain first (just build).");
  }
  return findValidator(bundledBlueprint as never, title);
}

function scriptWithAddress(code: string, networkId: number) {
  const hash = resolveScriptHash(code, LANGUAGE_VERSION);
  const { address } = serializePlutusScript({ code, version: LANGUAGE_VERSION }, undefined, networkId);
  return { code, hash, address };
}

/** Apply parameters to both validators. Pure: safe to call anywhere. */
export function deriveScripts(p: ProtocolParams, networkId: number) {
  const vs = vestingScript();
  const vestingHash = resolveScriptHash(vs.code, LANGUAGE_VERSION);
  const escrow = applyParamsToScript(compiled("escrow.escrow.spend"), [protocolData(p)], "Mesh");
  const campaign = applyParamsToScript(compiled("campaign.campaign.spend"), [protocolData(p), vestingHash], "Mesh");
  return {
    escrow: scriptWithAddress(escrow, networkId),
    campaign: scriptWithAddress(campaign, networkId),
    vesting: { code: vs.code, hash: vestingHash, address: vestingScriptAddress(networkId) },
  };
}

// --------------------------------------------------------------- encoding

/** Aiken `Address` for a key (optionally staked) bech32 address. */
export function addressData(bech32: string): Data {
  const a = deserializeAddress(bech32);
  if (!a.pubKeyHash) throw new Error(`${bech32.slice(0, 20)}… is not a key address`);
  return mPubKeyAddress(a.pubKeyHash, a.stakeCredentialHash || undefined);
}

export const pkhOf = (bech32: string) => {
  const { pubKeyHash } = deserializeAddress(bech32);
  if (!pubKeyHash) throw new Error("Expected a key (wallet) address");
  return pubKeyHash;
};

const assetData = (a: Asset): Data => mConStr0([a.policyId, a.assetName]);
const optInt = (v: number | null): Data => (v === null ? mNone() : mSome(BigInt(v)));
const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));
const outRef = (txHash: string, index: number): Data => mConStr0([txHash, BigInt(index)]);

export type Milestone = { amount: bigint; autoRelease: number | null; released: boolean };
export type EscrowFields = { client: string; payee: string; asset: Asset; milestones: Milestone[] };

export const escrowDatum = (e: EscrowFields): Data =>
  mConStr0([
    addressData(e.client),
    addressData(e.payee),
    assetData(e.asset),
    e.milestones.map((m) => mConStr0([m.amount, optInt(m.autoRelease), bool(m.released)])),
  ]);

export type CampaignFields = {
  owner: string;
  attestorPkh: string;
  asset: Asset;
  rate: bigint;
  cap: bigint;
  deadline: number;
  allocated: bigint;
  vestDays: number;
};

export const campaignDatum = (c: CampaignFields): Data =>
  mConStr0([
    addressData(c.owner),
    c.attestorPkh,
    assetData(c.asset),
    c.rate,
    c.cap,
    BigInt(c.deadline),
    c.allocated,
    BigInt(c.vestDays),
  ]);

export const Redeemers = {
  create: (seedTx: string, seedIx: number) => mConStr0([outRef(seedTx, seedIx)]),
  close: () => mConStr1([]),
  escrow: {
    approve: (i: number) => mConStr0([BigInt(i)]),
    autoRelease: (i: number) => mConStr1([BigInt(i)]),
    cancel: () => mConStr2([]),
  },
  campaign: {
    allocate: (lines: { recipient: string; amount: bigint }[]) =>
      mConStr0([lines.map((l) => mConStr0([addressData(l.recipient), l.amount]))]),
    reclaim: () => mConStr1([]),
    topUp: () => mConStr2([]),
  },
};

/** Must match `state_token_name` in common.ak. */
export function stateTokenName(seedTx: string, seedIx: number, sub = 0): string {
  return seedTx.slice(0, 56) + ((seedIx * 256 + sub) >>> 0).toString(16).padStart(8, "0");
}

export const feeFor = (amount: bigint, bps: number) => (amount * BigInt(bps) + 9999n) / 10000n;

// --------------------------------------------------------------- decoding

type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string; list?: J[] };
const fields = (j: J | undefined, ix?: number) =>
  j && Array.isArray(j.fields) && (ix === undefined || Number(j.constructor) === ix) ? j.fields : null;
const int = (j: J | undefined) => (j?.int !== undefined ? BigInt(j.int) : null);
const bytes = (j: J | undefined) => (typeof j?.bytes === "string" ? j.bytes : null);

function decAddress(j: J | undefined, networkId: number): string | null {
  const f = fields(j, 0);
  const pay = fields(f?.[0], 0);
  const pkh = bytes(pay?.[0]);
  if (!pkh || pkh.length !== 56) return null;
  let stake: string | undefined;
  const some = fields(f?.[1], 0);
  if (some) {
    const inline = fields(some[0], 0);
    const cred = fields(inline?.[0], 0);
    stake = bytes(cred?.[0]) ?? undefined;
    if (!stake) return null;
  }
  try {
    return serializeAddressObj(pubKeyAddress(pkh, stake), networkId);
  } catch {
    return null;
  }
}

const parse = (cbor: string): J | null => {
  try {
    return deserializeDatum(cbor) as J;
  } catch {
    return null;
  }
};

export function decodeEscrow(cbor: string, networkId: number): EscrowFields | null {
  const f = fields(parse(cbor) ?? undefined, 0);
  if (!f || f.length !== 4) return null;
  const client = decAddress(f[0], networkId);
  const payee = decAddress(f[1], networkId);
  const af = fields(f[2], 0);
  const list = f[3]?.list;
  if (!client || !payee || !af || !Array.isArray(list)) return null;
  const milestones: Milestone[] = [];
  for (const m of list) {
    const mf = fields(m, 0);
    const amount = int(mf?.[0]);
    const some = fields(mf?.[1], 0);
    const auto = some ? int(some[0]) : null;
    const rel = mf?.[2]?.constructor;
    if (amount === null || rel === undefined) return null;
    milestones.push({ amount, autoRelease: auto === null ? null : Number(auto), released: Number(rel) === 1 });
  }
  return { client, payee, asset: { policyId: bytes(af[0]) ?? "", assetName: bytes(af[1]) ?? "" }, milestones };
}

export function decodeCampaign(cbor: string, networkId: number): CampaignFields | null {
  const f = fields(parse(cbor) ?? undefined, 0);
  if (!f || f.length !== 8) return null;
  const owner = decAddress(f[0], networkId);
  const af = fields(f[2], 0);
  const vals = [3, 4, 5, 6, 7].map((i) => int(f[i]));
  if (!owner || !af || vals.some((v) => v === null)) return null;
  return {
    owner,
    attestorPkh: bytes(f[1]) ?? "",
    asset: { policyId: bytes(af[0]) ?? "", assetName: bytes(af[1]) ?? "" },
    rate: vals[0]!,
    cap: vals[1]!,
    deadline: Number(vals[2]),
    allocated: vals[3]!,
    vestDays: Number(vals[4]),
  };
}

// --------------------------------------------------------------- contract

export type SlotstreamInput = {
  provider: Provider;
  network: NetworkInput;
  wallet: TxWallet;
  deployment: Deployment;
};

const valueOf = (asset: Asset, amount: bigint, extra: Record<string, bigint> = {}) =>
  asset.policyId === "" ? { lovelace: amount, ...extra } : { [unitOf(asset)]: amount, ...extra };

/** CIP-20 messages: strings of at most 64 bytes. */
const msgChunks = (s: string) => s.match(/.{1,60}/gsu) ?? [];

export class SlotstreamContract {
  private readonly builder: TxBuilder;
  constructor(private readonly input: SlotstreamInput) {
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  private get d() {
    return this.input.deployment;
  }
  private script(s: DeployedScript) {
    return { code: s.code, version: LANGUAGE_VERSION };
  }

  private async settingsRef() {
    const u = await findSettingsUtxo(this.input.provider, this.d.settings);
    if (!u) throw new Error(`Settings UTxO not found at ${this.d.settings.address}`);
    return referenceInput({ utxo: u, label: "settings" });
  }

  private feeOutput(asset: Asset, fee: bigint) {
    if (asset.policyId === "") {
      return output({ address: this.d.feeAddress, value: { lovelace: fee > MIN_FEE_LOVELACE ? fee : MIN_FEE_LOVELACE }, label: "fee" });
    }
    return output({ address: this.d.feeAddress, value: { [unitOf(asset)]: fee }, label: "fee" });
  }

  private async seed() {
    const { utxos } = await this.builder.readPayer(this.input.wallet);
    const s =
      utxos.find((u: { value: Record<string, bigint> }) => Object.keys(u.value).every((k) => k === "lovelace")) ??
      utxos[0];
    if (!s) throw new Error("The wallet has no UTxOs. Fund it first.");
    return s as { txHash: string; outputIndex: number };
  }

  private async create(
    which: "escrow" | "campaign",
    asset: Asset,
    amount: bigint,
    datum: Data,
    messages: string[],
  ): Promise<{ built: BuiltTx; id: string }> {
    const s = this.d.scripts[which];
    const seed = await this.seed();
    const name = stateTokenName(seed.txHash, seed.outputIndex);
    const fee = feeFor(amount, this.d.feeBps[which]);
    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({ script: this.script(s), redeemer: { data: Redeemers.create(seed.txHash, seed.outputIndex) }, assets: { [name]: 1n } }),
        output({ address: s.address, value: valueOf(asset, amount, { [s.hash + name]: 1n }), datum: { type: "inline", data: datum }, label: "position" }),
        this.feeOutput(asset, fee),
        await this.settingsRef(),
        ...(which === "campaign" ? [validity({ until: Date.now() + VALIDITY_WINDOW_MS })] : []),
        ...(messages.length ? [metadata({ metadataLabel: MSG_LABEL, value: { msg: messages.flatMap(msgChunks).slice(0, 64) } })] : []),
      ] as never,
      { payer: this.input.wallet },
    );
    return { built, id: s.hash + name };
  }

  // ------------------------------------------------------------- escrow

  createEscrow(p: { client: string; payee: string; asset: Asset; milestones: { title: string; amount: bigint; autoRelease: number | null }[]; label?: string }) {
    const total = p.milestones.reduce((a, m) => a + m.amount, 0n);
    const datum = escrowDatum({ client: p.client, payee: p.payee, asset: p.asset, milestones: p.milestones.map((m) => ({ ...m, released: false })) });
    return this.create("escrow", p.asset, total, datum, [`slotstream:${p.label ?? "Escrow"}`, ...p.milestones.map((m) => m.title.slice(0, 60))]);
  }

  async releaseMilestone(utxo: UTxO, index: number, mode: "approve" | "auto"): Promise<BuiltTx> {
    const s = this.d.scripts.escrow;
    const e = decodeEscrow(utxo.output.plutusData!, this.d.network === "mainnet" ? 1 : 0);
    if (!e) throw new Error("Not an escrow datum");
    const m = e.milestones[index];
    if (!m || m.released) throw new Error("Milestone missing or already released");
    const milestones = e.milestones.map((x, i) => (i === index ? { ...x, released: true } : x));
    const remaining = milestones.filter((x) => !x.released).reduce((a, x) => a + x.amount, 0n);
    const token = utxo.output.amount.find((a) => a.unit.startsWith(s.hash))!.unit;
    const from = mode === "auto" ? Math.max(m.autoRelease! + 1, Date.now() - LOWER_BOUND_LAG_MS) : undefined;
    return this.builder.build(
      [
        spend.plutus({ utxo, script: this.script(s), redeemer: { data: mode === "auto" ? Redeemers.escrow.autoRelease(index) : Redeemers.escrow.approve(index) }, label: "escrow" }),
        ...(mode === "approve" ? [guard.pubKey({ address: e.client })] : [validity({ from: from!, until: from! + VALIDITY_WINDOW_MS })]),
        output({ address: e.payee, value: valueOf(e.asset, m.amount), label: "payout" }),
        ...(remaining === 0n
          ? [mint.plutus({ script: this.script(s), redeemer: { data: Redeemers.close() }, assets: { [token.slice(56)]: -1n } })]
          : [output({ address: s.address, value: valueOf(e.asset, remaining, { [token]: 1n }), datum: { type: "inline", data: escrowDatum({ ...e, milestones }) }, label: "continuing" })]),
        await this.settingsRef(),
      ] as never,
      { payer: this.input.wallet },
    );
  }

  // ------------------------------------------------------------ campaign

  createCampaign(p: { owner: string; attestor: string; asset: Asset; budget: bigint; rate: bigint; cap: bigint; deadline: number; vestDays: number; title: string }) {
    const datum = campaignDatum({ owner: p.owner, attestorPkh: pkhOf(p.attestor), asset: p.asset, rate: p.rate, cap: p.cap, deadline: p.deadline, allocated: 0n, vestDays: p.vestDays });
    return this.create("campaign", p.asset, p.budget, datum, [`slotstream:${p.title.slice(0, 60)}`]);
  }

  async allocate(utxo: UTxO, lines: { recipient: string; amount: bigint }[]): Promise<BuiltTx> {
    const s = this.d.scripts.campaign;
    const net = this.d.network === "mainnet" ? 1 : 0;
    const c = decodeCampaign(utxo.output.plutusData!, net);
    if (!c) throw new Error("Not a campaign datum");
    const total = lines.reduce((a, l) => a + l.amount, 0n);
    const held = BigInt(utxo.output.amount.find((a) => a.unit === unitOf(c.asset))?.quantity ?? "0");
    const token = utxo.output.amount.find((a) => a.unit.startsWith(s.hash))!.unit;
    // Snap to the start of the enclosing slot. The builder turns the validity
    // bound into a slot, so the validator reads the slot's start as `now`;
    // writing that same value into the vesting datum keeps `start_time >= now`
    // exactly true. Without this the datum can sit a fraction of a slot behind
    // the bound and `is_vesting_payout` rejects the payout.
    const now = slotStart(this.builder, Date.now() - LOWER_BOUND_LAG_MS);
    const until = Math.min(c.deadline - 1, now + VALIDITY_WINDOW_MS);
    const vest = c.vestDays > 0;
    const payouts = lines.map((l, k) => {
      if (!vest) return output({ address: l.recipient, value: valueOf(c.asset, l.amount), label: `alloc-${k}` });
      const v: VestingDatum = {
        beneficiary: { kind: "key", hash: pkhOf(l.recipient) },
        locker: { kind: "key", hash: pkhOf(c.owner) },
        vesting: [{ policyId: c.asset.policyId, assetName: c.asset.assetName, total: l.amount }],
        startTime: now,
        endTime: now + c.vestDays * DAY_MS,
        recoveryTime: now + c.vestDays * DAY_MS + RECOVERY_GRACE_MS,
      };
      return output({ address: this.d.scripts.vesting.address, value: valueOf(c.asset, l.amount), datum: { type: "inline", data: vestingDatumToData(v) }, label: `alloc-${k}` });
    });
    return this.builder.build(
      [
        spend.plutus({ utxo, script: this.script(s), redeemer: { data: Redeemers.campaign.allocate(lines) }, label: "pool" }),
        guard.pubKey({ keyHash: c.attestorPkh } as never),
        validity({ from: now, until }),
        output({ address: s.address, value: valueOf(c.asset, held - total, { [token]: 1n }), datum: { type: "inline", data: campaignDatum({ ...c, allocated: c.allocated + total }) }, label: "pool-continuing" }),
        ...payouts,
        await this.settingsRef(),
      ] as never,
      { payer: this.input.wallet },
    );
  }

  async reclaim(utxo: UTxO): Promise<BuiltTx> {
    const s = this.d.scripts.campaign;
    const c = decodeCampaign(utxo.output.plutusData!, this.d.network === "mainnet" ? 1 : 0)!;
    const token = utxo.output.amount.find((a) => a.unit.startsWith(s.hash))!.unit;
    const from = Math.max(c.deadline + 1, Date.now() - LOWER_BOUND_LAG_MS);
    return this.builder.build(
      [
        spend.plutus({ utxo, script: this.script(s), redeemer: { data: Redeemers.campaign.reclaim() }, label: "pool" }),
        guard.pubKey({ address: c.owner }),
        validity({ from, until: from + VALIDITY_WINDOW_MS }),
        mint.plutus({ script: this.script(s), redeemer: { data: Redeemers.close() }, assets: { [token.slice(56)]: -1n } }),
      ] as never,
      { payer: this.input.wallet },
    );
  }

  // ------------------------------------------------------------- streams

  /** Lock a ContractsLibrary linear-vesting stream (no Slotstream script runs). */
  async lockStream(p: { locker: string; beneficiary: string; asset: Asset; amount: bigint; start: number; end: number; recovery: number }): Promise<BuiltTx> {
    const fee = feeFor(p.amount, this.d.feeBps.stream);
    const datum: VestingDatum = {
      beneficiary: { kind: "key", hash: pkhOf(p.beneficiary) },
      locker: { kind: "key", hash: pkhOf(p.locker) },
      vesting: [{ policyId: p.asset.policyId, assetName: p.asset.assetName, total: p.amount }],
      startTime: p.start,
      endTime: p.end,
      recoveryTime: p.recovery,
    };
    return this.builder.build([...lockParts({ datum, networkId: this.d.network === "mainnet" ? 1 : 0 }), this.feeOutput(p.asset, fee)] as never, {
      payer: this.input.wallet,
    });
  }

  claimStream(utxo: UTxO, datum: VestingDatum, validFrom = Date.now() - LOWER_BOUND_LAG_MS) {
    return this.builder.build(claimParts({ vestingUtxo: utxo, datum, validFrom }) as never, { payer: this.input.wallet });
  }

  recoverStream(utxo: UTxO, datum: VestingDatum) {
    return this.builder.build(cancelParts({ vestingUtxo: utxo, datum, validFrom: Math.max(datum.recoveryTime + 1, Date.now() - LOWER_BOUND_LAG_MS) }) as never, {
      payer: this.input.wallet,
    });
  }
}
