import {
  deserializeAddress,
  deserializeDatum,
  mBool,
  mConStr0,
  mConStr1,
  mConStr2,
  mNone,
  mPubKeyAddress,
  mSome,
  pubKeyAddress,
  serializeAddressObj,
  type Data,
} from "@meshsdk/core";
import type { Asset, Milestone } from "../../domain/types";
import { ADA } from "../../domain/types";

// ---------------------------------------------------------------------------
// Slotstream ABI — the ONE place that knows how datums and redeemers are laid
// out on-chain. It follows the field order in the PRD's validator table
// (pages 6–8). The on-chain code does not exist yet; frontend/CONTRACT_ABI.md
// lists these shapes for the validator author. If the Aiken types end up
// different, change this file (and its tests) — nothing else in the frontend
// depends on the encoding.
// ---------------------------------------------------------------------------

// ----------------------------------------------------------------- encoding

export function encAddress(bech32: string): Data {
  const a = deserializeAddress(bech32);
  if (!a.pubKeyHash) throw new Error("Only key-hash (wallet) addresses can be parties");
  return mPubKeyAddress(a.pubKeyHash, a.stakeCredentialHash || undefined);
}

export const encAsset = (a: Asset): Data => mConStr0([a.policyId, a.assetName]);
const encOptInt = (v: number | null): Data => (v === null ? mNone() : mSome(BigInt(v)));

export type EscrowFields = { client: string; payee: string; asset: Asset; milestones: Pick<Milestone, "amount" | "autoRelease" | "released">[] };

export const encEscrowDatum = (e: EscrowFields): Data =>
  mConStr0([
    encAddress(e.client),
    encAddress(e.payee),
    encAsset(e.asset),
    e.milestones.map((m) => mConStr0([m.amount, encOptInt(m.autoRelease), mBool(m.released)])),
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

export const encCampaignDatum = (c: CampaignFields): Data =>
  mConStr0([
    encAddress(c.owner),
    c.attestorPkh,
    encAsset(c.asset),
    c.rate,
    c.cap,
    BigInt(c.deadline),
    c.allocated,
    BigInt(c.vestDays),
  ]);

/** Redeemers, by validator. Constructor index = position in the PRD's list. */
export const Redeemer = {
  /** Both multivalidators: Create { seed: OutputReference } | Close. */
  mint: {
    create: (seedTx: string, seedIx: number) => mConStr0([mConStr0([seedTx, BigInt(seedIx)])]),
    close: () => mConStr1([]),
  },
  escrow: {
    approve: (i: number) => mConStr0([BigInt(i)]),
    autoRelease: (i: number) => mConStr1([BigInt(i)]),
    cancel: () => mConStr2([]),
  },
  campaign: {
    allocate: (lines: { recipient: string; amount: bigint }[]) =>
      mConStr0([lines.map((l) => mConStr0([encAddress(l.recipient), l.amount]))]),
    reclaim: () => mConStr1([]),
    topUp: () => mConStr2([]),
  },
} as const;

/**
 * State token name: 28 bytes of the seed UTxO's tx hash + its output index as
 * 4 big-endian bytes (32 bytes, the ledger maximum). The minting policy must
 * check the seed is spent, which makes each name unique without parameterising
 * the policy per position.
 */
export function stateTokenName(seedTxHash: string, seedIndex: number, sub = 0): string {
  const idx = (seedIndex * 256 + sub) >>> 0;
  return seedTxHash.slice(0, 56) + idx.toString(16).padStart(8, "0");
}

// ----------------------------------------------------------------- decoding
//
// Datums come from UTxOs anyone can create, so decoding is strict: any
// deviation from the expected shape returns null and the UTxO is ignored.

type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string; list?: J[] };

const int = (j: J | undefined): bigint | null => (j && j.int !== undefined ? BigInt(j.int) : null);
const bytes = (j: J | undefined, len?: number): string | null =>
  j && typeof j.bytes === "string" && /^([0-9a-f]{2})*$/.test(j.bytes) && (len === undefined || j.bytes.length === len * 2) ? j.bytes : null;
const con = (j: J | undefined, idx?: number): J[] | null =>
  j && j.constructor !== undefined && Array.isArray(j.fields) && (idx === undefined || Number(j.constructor) === idx) ? j.fields : null;
const bool = (j: J | undefined): boolean | null => {
  const f = con(j);
  if (!f || f.length !== 0) return null;
  const c = Number(j!.constructor);
  return c === 1 ? true : c === 0 ? false : null;
};
const optInt = (j: J | undefined): number | null | undefined => {
  const none = con(j, 1);
  if (none && none.length === 0) return null;
  const some = con(j, 0);
  const v = some && some.length === 1 ? int(some[0]) : null;
  return v === null || v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(v);
};
const posix = (j: J | undefined): number | null => {
  const v = int(j);
  return v === null || v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(v);
};
const nonNeg = (j: J | undefined) => {
  const v = int(j);
  return v === null || v < 0n ? null : v;
};

export function decAddress(j: J | undefined, networkId: number): string | null {
  const f = con(j, 0);
  if (!f || f.length !== 2) return null;
  const pay = con(f[0], 0);
  const pkh = pay && pay.length === 1 ? bytes(pay[0], 28) : null;
  if (!pkh) return null;
  let stake: string | undefined;
  const some = con(f[1], 0);
  if (some) {
    // Some(Inline(VerificationKey(hash)))
    const inline = some.length === 1 ? con(some[0], 0) : null;
    const cred = inline && inline.length === 1 ? con(inline[0], 0) : null;
    const h = cred && cred.length === 1 ? bytes(cred[0], 28) : null;
    if (!h) return null;
    stake = h;
  } else if (!con(f[1], 1)) return null;
  try {
    return serializeAddressObj(pubKeyAddress(pkh, stake), networkId);
  } catch {
    return null;
  }
}

function decAsset(j: J | undefined, known: (policyId: string, assetName: string) => Asset): Asset | null {
  const f = con(j, 0);
  if (!f || f.length !== 2) return null;
  const policyId = bytes(f[0]);
  const assetName = bytes(f[1]);
  if (policyId === null || assetName === null) return null;
  if (policyId === "" && assetName === "") return ADA;
  if (policyId.length !== 56 || assetName.length > 64) return null;
  return known(policyId, assetName);
}

const parse = (cbor: string): J | null => {
  try {
    return deserializeDatum(cbor) as J;
  } catch {
    return null;
  }
};

export type AssetResolver = (policyId: string, assetName: string) => Asset;

/** A ContractsLibrary vesting datum (contracts-library/docs/vesting/spec.md §3.1). */
export type VestingFields = {
  beneficiaryPkh: string;
  lockerPkh: string;
  asset: Asset;
  total: bigint;
  start: number;
  end: number;
  recovery: number;
};

/** Decodes a single-asset vesting datum with key credentials; anything else is ignored. */
export function decVestingDatum(cbor: string, known: AssetResolver): VestingFields | null {
  const f = con(parse(cbor) ?? undefined, 0);
  if (!f || f.length !== 6) return null;
  const ben = con(f[0], 0);
  const loc = con(f[1], 0);
  const beneficiaryPkh = ben && ben.length === 1 ? bytes(ben[0], 28) : null;
  const lockerPkh = loc && loc.length === 1 ? bytes(loc[0], 28) : null;
  const list = f[2]?.list;
  if (!beneficiaryPkh || !lockerPkh || !Array.isArray(list) || list.length !== 1) return null;
  const va = con(list[0], 0);
  if (!va || va.length !== 3) return null;
  const policyId = bytes(va[0]);
  const assetName = bytes(va[1]);
  const total = nonNeg(va[2]);
  const start = posix(f[3]);
  const end = posix(f[4]);
  const recovery = posix(f[5]);
  if (policyId === null || assetName === null || total === null || total === 0n || start === null || end === null || recovery === null) return null;
  if (end <= start || recovery <= end) return null;
  const asset = policyId === "" && assetName === "" ? ADA : policyId.length === 56 ? known(policyId, assetName) : null;
  if (!asset) return null;
  return { beneficiaryPkh, lockerPkh, asset, total, start, end, recovery };
}

export function decEscrowDatum(cbor: string, networkId: number, known: AssetResolver): EscrowFields | null {
  const root = parse(cbor);
  const f = con(root ?? undefined, 0);
  if (!f || f.length !== 4) return null;
  const client = decAddress(f[0], networkId);
  const payee = decAddress(f[1], networkId);
  const asset = decAsset(f[2], known);
  const list = f[3]?.list;
  if (!client || !payee || !asset || !Array.isArray(list) || list.length === 0 || list.length > 50) return null;
  const milestones: EscrowFields["milestones"] = [];
  for (const m of list) {
    const mf = con(m, 0);
    if (!mf || mf.length !== 3) return null;
    const amount = nonNeg(mf[0]);
    const autoRelease = optInt(mf[1]);
    const released = bool(mf[2]);
    if (amount === null || amount === 0n || autoRelease === undefined || released === null) return null;
    milestones.push({ amount, autoRelease, released });
  }
  return { client, payee, asset, milestones };
}

export function decCampaignDatum(cbor: string, networkId: number, known: AssetResolver): CampaignFields | null {
  const f = con(parse(cbor) ?? undefined, 0);
  if (!f || f.length !== 8) return null;
  const owner = decAddress(f[0], networkId);
  const attestorPkh = bytes(f[1], 28);
  const asset = decAsset(f[2], known);
  const rate = nonNeg(f[3]);
  const cap = nonNeg(f[4]);
  const deadline = posix(f[5]);
  const allocated = nonNeg(f[6]);
  const vest = nonNeg(f[7]);
  if (!owner || !attestorPkh || !asset || rate === null || cap === null || deadline === null || allocated === null || vest === null || vest > 3650n) return null;
  return { owner, attestorPkh, asset, rate, cap, deadline, allocated, vestDays: Number(vest) };
}
