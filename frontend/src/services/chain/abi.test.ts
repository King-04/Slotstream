import { describe, expect, it } from "vitest";
import { serializeData } from "@meshsdk/core";
import { decCampaignDatum, decEscrowDatum, decStreamDatum, encCampaignDatum, encEscrowDatum, encStreamDatum, stateTokenName } from "./abi";
import { ADA } from "../../domain/types";
import { DEMO_IDENTITIES } from "../mock/demoIdentities";
import { checkAddress } from "../../lib/address";

const [a, b] = DEMO_IDENTITIES.map((d) => d.address) as [string, string];
const known = (policyId: string, assetName: string) => ({ policyId, assetName, ticker: "T", decimals: 0 });

describe("ABI round trips", () => {
  it("stream datum", () => {
    const f = { payer: a, beneficiary: b, asset: ADA, total: 5_000_000n, start: 1_700_000_000_000, cliff: null, end: 1_800_000_000_000, claimed: 1n, cancellable: true };
    expect(decStreamDatum(serializeData(encStreamDatum(f)), 0, known)).toEqual(f);
    const withCliff = { ...f, cliff: 1_750_000_000_000, cancellable: false, asset: { policyId: "ab".repeat(28), assetName: "4c4d", ticker: "T", decimals: 0 } };
    expect(decStreamDatum(serializeData(encStreamDatum(withCliff)), 0, known)).toEqual(withCliff);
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
  it("rejects tampered or foreign datums", () => {
    const f = { payer: a, beneficiary: b, asset: ADA, total: 5n, start: 10, cliff: null, end: 5, claimed: 0n, cancellable: true };
    expect(decStreamDatum(serializeData(encStreamDatum(f)), 0, known)).toBeNull(); // end <= start
    expect(decStreamDatum(serializeData(encStreamDatum({ ...f, end: 20, claimed: 6n })), 0, known)).toBeNull(); // claimed > total
    expect(decStreamDatum("d87980", 0, known)).toBeNull();
    expect(decStreamDatum("zz", 0, known)).toBeNull();
  });
  it("state token names are 32 bytes and unique per seed", () => {
    const h = "cd".repeat(32);
    expect(stateTokenName(h, 0)).toHaveLength(64);
    expect(stateTokenName(h, 0)).not.toBe(stateTokenName(h, 1));
    expect(stateTokenName(h, 0, 1)).not.toBe(stateTokenName(h, 0, 2));
  });
});
