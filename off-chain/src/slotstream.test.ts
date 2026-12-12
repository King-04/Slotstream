import { describe, expect, it } from "vitest";
import { deserializeDatum, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { vestingDatumToData } from "@contracts-library/meshjs";

import { hasBundledBlueprint } from "./contract.js";
import {
  ADA,
  campaignDatum,
  decodeCampaign,
  decodeEscrow,
  deriveScripts,
  escrowDatum,
  feeFor,
  Redeemers,
  stateTokenName,
} from "./slotstream.js";

const addr = (b: string, s?: string) => serializeAddressObj(pubKeyAddress(b.repeat(28), s?.repeat(28)), 0);
const client = addr("c1", "c2");
const payee = addr("b2");

describe("encodings match on-chain/lib/slotstream", () => {
  it("state token name = 28 bytes of the seed tx ++ u32be(index * 256 + sub)", () => {
    // Same vector as `state_token_name(f.seed(), 0)` in the Aiken fixtures.
    expect(stateTokenName("ab".repeat(32), 3)).toBe("ab".repeat(28) + "00000300");
    expect(stateTokenName("ab".repeat(32), 3, 2)).toBe("ab".repeat(28) + "00000302");
  });

  it("fees round up, like fee_for", () => {
    expect(feeFor(1n, 50)).toBe(1n);
    expect(feeFor(10_000n, 50)).toBe(50n);
    expect(feeFor(10_001n, 50)).toBe(51n);
    expect(feeFor(3_000_000_000n, 50)).toBe(15_000_000n);
  });

  it("escrow datum round-trips", () => {
    const e = {
      client,
      payee,
      asset: ADA,
      milestones: [
        { amount: 1_000_000n, autoRelease: null, released: true },
        { amount: 2_000_000n, autoRelease: 1_900_000_000_000, released: false },
      ],
    };
    expect(decodeEscrow(serializeData(escrowDatum(e)), 0)).toEqual(e);
  });

  it("campaign datum round-trips", () => {
    const c = {
      owner: client,
      attestorPkh: "c1".repeat(28),
      asset: { policyId: "5b".repeat(28), assetName: "4c554d454e" },
      rate: 2_000_000n,
      cap: 250_000_000n,
      deadline: 1_900_000_000_000,
      allocated: 38_000_000n,
      vestDays: 7,
    };
    expect(decodeCampaign(serializeData(campaignDatum(c)), 0)).toEqual(c);
  });

  it("escrow datum layout is Constr0[Address, Address, Asset, List<Milestone>]", () => {
    const j = deserializeDatum(
      serializeData(escrowDatum({ client, payee, asset: ADA, milestones: [{ amount: 5n, autoRelease: null, released: false }] })),
    ) as { constructor: number; fields: { constructor?: number; list?: unknown[] }[] };
    expect(Number(j.constructor)).toBe(0);
    expect(j.fields).toHaveLength(4);
    expect(j.fields[3]!.list).toHaveLength(1);
  });

  it("ContractsLibrary vesting datum has the field order campaign.ak checks", () => {
    const j = deserializeDatum(
      serializeData(
        vestingDatumToData({
          beneficiary: { kind: "key", hash: "e3".repeat(28) },
          locker: { kind: "key", hash: "c1".repeat(28) },
          vesting: [{ policyId: "", assetName: "", total: 96_400_000n }],
          startTime: 1000,
          endTime: 1000 + 7 * 86_400_000,
          recoveryTime: 1000 + 7 * 86_400_000 + 2_592_000_000,
        }),
      ),
    ) as { fields: { constructor?: number; fields?: { bytes?: string }[]; list?: { fields: { int?: bigint }[] }[]; int?: bigint }[] };
    expect(j.fields).toHaveLength(6);
    expect(Number(j.fields[0]!.constructor)).toBe(0); // VerificationKey
    expect(j.fields[0]!.fields![0]!.bytes).toBe("e3".repeat(28));
    expect(BigInt(j.fields[2]!.list![0]!.fields[2]!.int!)).toBe(96_400_000n);
  });

  it("redeemers use the constructor order in the Aiken types", () => {
    const c = (d: unknown) => Number((deserializeDatum(serializeData(d as never)) as { constructor: number }).constructor);
    expect(c(Redeemers.escrow.approve(0))).toBe(0);
    expect(c(Redeemers.escrow.autoRelease(0))).toBe(1);
    expect(c(Redeemers.escrow.cancel())).toBe(2);
    expect(c(Redeemers.campaign.allocate([{ recipient: payee, amount: 1n }]))).toBe(0);
    expect(c(Redeemers.campaign.reclaim())).toBe(1);
    expect(c(Redeemers.campaign.topUp())).toBe(2);
    expect(c(Redeemers.create("ab".repeat(32), 0))).toBe(0);
    expect(c(Redeemers.close())).toBe(1);
  });
});

describe.skipIf(!hasBundledBlueprint())("parameterised scripts", () => {
  const p = { feePkh: "fe".repeat(28), feeBps: 50, settingsPolicy: "11".repeat(28), settingsTokenName: "73657474696e6773" };
  it("derives distinct escrow and campaign scripts, and the ContractsLibrary vesting hash", () => {
    const s = deriveScripts(p, 0);
    expect(s.escrow.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(s.campaign.hash).not.toBe(s.escrow.hash);
    expect(s.escrow.address.startsWith("addr_test1w")).toBe(true);
    expect(s.vesting.hash).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });
  it("changes the policy when the fee changes (fees are bound into the script)", () => {
    expect(deriveScripts({ ...p, feeBps: 100 }, 0).escrow.hash).not.toBe(deriveScripts(p, 0).escrow.hash);
  });
});
