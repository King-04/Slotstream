import { describe, expect, it } from "vitest";
import { serializeData } from "@meshsdk/core";
import { vestingDatumToData } from "@contracts-library/meshjs";
import { decCampaignDatum, decEscrowDatum, decVestingDatum, encCampaignDatum, encEscrowDatum, Redeemer, stateTokenName } from "./abi";
import { ADA } from "../../domain/types";
import { DEMO_IDENTITIES } from "../mock/demoIdentities";
import { checkAddress } from "../../lib/address";

const [a, b] = DEMO_IDENTITIES.map((d) => d.address) as [string, string];
const known = (policyId: string, assetName: string) => ({ policyId, assetName, ticker: "T", decimals: 0 });

describe("ABI round trips", () => {
  it("ContractsLibrary vesting datum (streams)", () => {
    const d = {
      beneficiary: { kind: "key" as const, hash: "e3".repeat(28) },
      locker: { kind: "key" as const, hash: "c1".repeat(28) },
      vesting: [{ policyId: "", assetName: "", total: 5_000_000n }],
      startTime: 1_700_000_000_000,
      endTime: 1_800_000_000_000,
      recoveryTime: 1_900_000_000_000,
    };
    expect(decVestingDatum(serializeData(vestingDatumToData(d)), known)).toEqual({
      beneficiaryPkh: "e3".repeat(28), lockerPkh: "c1".repeat(28), asset: ADA, total: 5_000_000n,
      start: 1_700_000_000_000, end: 1_800_000_000_000, recovery: 1_900_000_000_000,
    });
    // recovery must come after the end, and the end after the start
    expect(decVestingDatum(serializeData(vestingDatumToData({ ...d, recoveryTime: d.endTime })), known)).toBeNull();
    expect(decVestingDatum(serializeData(vestingDatumToData({ ...d, endTime: d.startTime })), known)).toBeNull();
  });
  it("create redeemer carries the seed output reference", () => {
    expect(JSON.stringify(Redeemer.mint.create("ab".repeat(32), 3), (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toContain("ab".repeat(32));
  });
  it("escrow datum", () => {
    const f = { client: a, payee: b, asset: ADA, milestones: [{ amount: 10n, autoRelease: null, released: true }, { amount: 20n, autoRelease: 1_900_000_000_000, released: false }] };
    expect(decEscrowDatum(serializeData(encEscrowDatum(f)), 0, known)).toEqual(f);
  });
  it("campaign datum", () => {
    const pkh = (checkAddress(a, "preprod") as { pubKeyHash: string }).pubKeyHash;
    const f = { owner: a, attestorPkh: pkh, asset: ADA, rate: 2n, cap: 3n, deadline: 1_900_000_000_000, allocated: 0n, vestDays: 7 };
    expect(decCampaignDatum(serializeData(encCampaignDatum(f)), 0, known)).toEqual(f);
  });
  it("rejects foreign datums", () => {
    expect(decEscrowDatum("d87980", 0, known)).toBeNull();
    expect(decCampaignDatum("zz", 0, known)).toBeNull();
    expect(decVestingDatum("d87980", known)).toBeNull();
  });
  it("state token names are 32 bytes and unique per seed", () => {
    const h = "cd".repeat(32);
    expect(stateTokenName(h, 0)).toHaveLength(64);
    expect(stateTokenName(h, 0)).not.toBe(stateTokenName(h, 1));
    expect(stateTokenName(h, 0, 1)).not.toBe(stateTokenName(h, 0, 2));
  });
});
