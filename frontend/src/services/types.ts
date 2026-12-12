import type { Asset, Campaign, CampaignMeta, Escrow, Milestone, PayeeShare, RateUnit, Stream, Submission } from "../domain/types";
import type { AllocationLine } from "../domain/campaign";
import type { ReviewRow } from "../lib/alerts";

/**
 * The connected party. In chain mode `cip30` is a Mesh BrowserWallet over the
 * user's CIP-30 extension; in demo mode it is null and the address belongs to
 * a demo identity.
 */
export type ConnectedWallet = {
  name: string;
  icon?: string;
  address: string;
  networkId: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cip30: any | null;
  /** CIP-8 signature over `payload`, for owner actions on the submissions API. */
  signMessage(payload: string): Promise<{ signature: string; key: string }>;
};

/**
 * A transaction built (chain) or simulated (demo), checked against what the
 * user asked for, and waiting for consent. Nothing is signed until
 * `submit()` is called, and `submit()` is only called after the user has
 * confirmed `review`.
 */
export type PreparedTx = {
  title: string;
  review: ReviewRow[];
  /** Problems found when checking the built transaction. Non-empty = do not sign. */
  blockers: string[];
  note?: string;
  /** Id (state token unit) of the position this transaction creates, if any. */
  positionId?: string;
  submit(): Promise<string>;
};

export type NewStreamInput = {
  asset: Asset;
  amount: bigint;
  beneficiary: string;
  start: number;
  end: number;
  /** When the payer may recover unclaimed funds (must be after `end`). */
  recovery: number;
  label?: string;
};

export type NewEscrowInput = {
  asset: Asset;
  payees: PayeeShare[];
  milestones: Pick<Milestone, "title" | "amount" | "autoRelease">[];
  label?: string;
};

export type NewCampaignInput = {
  asset: Asset;
  budget: bigint;
  rate: bigint;
  rateUnit: RateUnit;
  cap: bigint;
  deadline: number;
  vestDays: number;
  attestor: string;
  title: string;
  description: string;
};

export type MyPositions = {
  streams: Stream[];
  escrows: Escrow[];
  campaigns: Campaign[];
};

export type Capabilities = {
  /** P1 features the deployed validators support. */
  autoRelease: boolean;
  split: boolean;
  topUp: boolean;
  /** Can the escrow be cancelled from this UI (needs both signatures). */
  escrowCancel: boolean;
};

export interface SlotstreamService {
  readonly mode: "demo" | "chain";
  readonly capabilities: Capabilities;

  listMine(address: string): Promise<MyPositions>;
  listCampaigns(): Promise<Campaign[]>;
  getStream(id: string): Promise<Stream | null>;
  getEscrow(id: string): Promise<Escrow | null>;
  getCampaign(id: string): Promise<Campaign | null>;

  createStream(w: ConnectedWallet, input: NewStreamInput): Promise<PreparedTx>;
  claim(w: ConnectedWallet, s: Stream, amount: bigint): Promise<PreparedTx>;
  recoverStream(w: ConnectedWallet, s: Stream): Promise<PreparedTx>;

  createEscrow(w: ConnectedWallet, input: NewEscrowInput): Promise<PreparedTx>;
  approveMilestone(w: ConnectedWallet, e: Escrow, index: number): Promise<PreparedTx>;
  autoRelease(w: ConnectedWallet, e: Escrow, index: number): Promise<PreparedTx>;
  cancelEscrow(w: ConnectedWallet, e: Escrow): Promise<PreparedTx>;

  createCampaign(w: ConnectedWallet, input: NewCampaignInput): Promise<PreparedTx>;
  allocate(w: ConnectedWallet, c: Campaign, lines: AllocationLine[]): Promise<PreparedTx>;
  reclaim(w: ConnectedWallet, c: Campaign): Promise<PreparedTx>;
  topUp(w: ConnectedWallet, c: Campaign, amount: bigint): Promise<PreparedTx>;
}

/** Client for the off-chain submissions service (built by the backend team). */
export interface SubmissionsApi {
  readonly remote: boolean;
  getCampaignMeta(campaignId: string): Promise<CampaignMeta | null>;
  putCampaignMeta(w: ConnectedWallet, meta: CampaignMeta): Promise<void>;
  listSubmissions(campaignId: string, viewer?: ConnectedWallet): Promise<Submission[]>;
  submit(campaignId: string, link: string, payoutAddress: string): Promise<Submission>;
  setViews(w: ConnectedWallet, campaignId: string, entries: { id: string; views: number }[]): Promise<void>;
  reject(w: ConnectedWallet, campaignId: string, ids: string[]): Promise<void>;
  markPaid(w: ConnectedWallet, campaignId: string, paid: { id: string; amount: bigint }[], txHash: string): Promise<void>;
}
