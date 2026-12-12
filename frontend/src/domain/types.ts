// Domain model of the Slotstream protocol, taken from the PRD (on-chain
// design, pages 6–8). Every amount is a bigint in the asset's smallest unit
// (lovelace for ADA) and every time is POSIX milliseconds — the validators
// read the validity range as POSIX time, so the frontend does too.

export type Network = "preview" | "preprod" | "mainnet";

/** The asset a stream, escrow or campaign holds. ADA is `{ policyId: "", assetName: "" }`. */
export type Asset = {
  policyId: string; // hex, 56 chars, or "" for ADA
  assetName: string; // hex, or "" for ADA
  /** Display ticker; off-chain only. */
  ticker: string;
  /** Display decimals: 6 for ADA, 0 for most native tokens unless known. */
  decimals: number;
};

export const ADA: Asset = { policyId: "", assetName: "", ticker: "ADA", decimals: 6 };

export const isAda = (a: Asset) => a.policyId === "" && a.assetName === "";
export const assetUnit = (a: Asset) => (isAda(a) ? "lovelace" : a.policyId + a.assetName);

/** Reference to the UTxO holding a position (its state token identifies it). */
export type PositionRef = {
  /** Unique id: the state token unit (policy id + token name), stable across spends. */
  id: string;
  /** Current UTxO; changes after each claim / approval. */
  txHash: string;
  outputIndex: number;
};

// ----------------------------------------------------------------- Stream

/**
 * A ContractsLibrary linear-vesting position (contracts-library/docs/vesting).
 * Its datum is immutable: `claimed` is derived from what is still locked.
 */
export type Stream = PositionRef & {
  kind: "stream";
  payer: string; // bech32 address
  beneficiary: string; // bech32 address
  asset: Asset;
  total: bigint;
  start: number;
  /** ContractsLibrary vesting has no cliff; kept for the meter, always null on chain. */
  cliff: number | null;
  end: number;
  claimed: bigint;
  /** After this time the payer (the vesting "locker") may recover whatever is unclaimed. */
  recovery: number;
  /** Set when a stream was opened by an escrow approval or a campaign allocation. */
  origin?: { kind: "escrow" | "campaign"; id: string };
  /** Off-chain label (transaction metadata); never trusted for logic. */
  label?: string;
};

// ----------------------------------------------------------------- Escrow

export type Milestone = {
  title: string; // off-chain (tx metadata); not part of the datum
  amount: bigint;
  autoRelease: number | null; // POSIX ms; P1
  released: boolean;
};

/** P1 agency mode: one payout split across several payees by share. */
export type PayeeShare = { address: string; shareBps: number };

export type Escrow = PositionRef & {
  kind: "escrow";
  client: string;
  /** One payee in the MVP datum. More than one entry is the P1 split mode. */
  payees: PayeeShare[];
  asset: Asset;
  milestones: Milestone[];
  label?: string;
  /** A both-party cancellation the client has signed and the payee still has to co-sign. */
  pendingCancel?: { by: string; at: number };
};

// ----------------------------------------------------------------- Campaign

export type RateUnit = "per_1000_views" | "per_post";

export type Campaign = PositionRef & {
  kind: "campaign";
  owner: string;
  /** Address whose key approves allocations (the owner in the MVP). */
  attestor: string;
  asset: Asset;
  /** Pay rate, in the asset's smallest unit, per `rateUnit`. */
  rate: bigint;
  rateUnit: RateUnit;
  /** Max per recipient (per allocation transaction in the MVP — see PRD design decisions). */
  cap: bigint;
  deadline: number;
  allocated: bigint;
  /** Value still in the pool. */
  remaining: bigint;
  /** 0 = direct payout; otherwise each allocation opens a stream vesting over this many days. */
  vestDays: number;
  title: string;
  description: string;
};

export type Position = Stream | Escrow | Campaign;

// ----------------------------------------------------------- Submissions

export type SubmissionStatus = "pending" | "verified" | "approved" | "rejected";

/** Off-chain state held by the submissions API. Nothing here can move funds. */
export type Submission = {
  id: string;
  campaignId: string;
  link: string;
  payoutAddress: string;
  submittedAt: number;
  /** Entered by the campaign owner after checking the post. */
  views: number | null;
  status: SubmissionStatus;
  /** Set once an allocation transaction has paid it. */
  allocation?: { amount: bigint; txHash: string };
};

export type CampaignMeta = {
  campaignId: string;
  title: string;
  description: string;
  rateUnit: RateUnit;
};
