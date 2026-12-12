import { describe, expect, it } from "vitest";
import { cancelSplit, claimableAt, vestedAt, streamPhase } from "./vesting";
import { protocolFee } from "./fees";
import { allocationFor, planBatch } from "./campaign";
import type { Submission } from "./types";

const s = { total: 1_000_000n, start: 1_000, cliff: null as number | null, end: 11_000, claimed: 0n };

describe("vesting (mirrors the stream validator)", () => {
  it("is zero before start and total after end", () => {
    expect(vestedAt(s, 999)).toBe(0n);
    expect(vestedAt(s, 11_000)).toBe(1_000_000n);
    expect(vestedAt(s, 99_999)).toBe(1_000_000n);
  });
  it("is linear with floor division", () => {
    expect(vestedAt(s, 6_000)).toBe(500_000n);
    expect(vestedAt({ ...s, total: 10n }, 4_333)).toBe(3n);
  });
  it("respects the cliff, then jumps to the linear amount", () => {
    const c = { ...s, cliff: 6_000 };
    expect(vestedAt(c, 5_999)).toBe(0n);
    expect(vestedAt(c, 6_000)).toBe(500_000n);
    expect(streamPhase({ ...c }, 3_000)).toBe("cliff");
  });
  it("never lets claimable go negative or exceed vested - claimed", () => {
    expect(claimableAt({ ...s, claimed: 600_000n }, 6_000)).toBe(0n);
    expect(claimableAt({ ...s, claimed: 100_000n }, 6_000)).toBe(400_000n);
  });
  it("splits a cancel between beneficiary and payer exactly", () => {
    const st = { ...s, claimed: 100_000n };
    const { toBeneficiary, toPayer } = cancelSplit(st, 6_000);
    expect(toBeneficiary).toBe(400_000n);
    expect(toBeneficiary + toPayer + st.claimed).toBe(st.total);
  });
});

describe("protocol fee", () => {
  it("rounds up so it is always at least the rate", () => {
    expect(protocolFee(1_000_000_000n, 50)).toBe(5_000_000n);
    expect(protocolFee(1n, 50)).toBe(1n);
    expect(protocolFee(199n, 100)).toBe(2n);
    expect(protocolFee(0n, 100)).toBe(0n);
  });
});

describe("campaign allocations", () => {
  const c = { rate: 2_000_000n, rateUnit: "per_1000_views" as const, cap: 250_000_000n, remaining: 300_000_000n };
  const sub = (id: string, views: number | null, at: number): Submission => ({ id, campaignId: "x", link: "https://x.com/a", payoutAddress: "a", submittedAt: at, views, status: "verified" });
  it("pays views × rate / 1000, capped", () => {
    expect(allocationFor(c, 19_000)).toBe(38_000_000n);
    expect(allocationFor(c, 1_000_000)).toBe(250_000_000n);
    expect(allocationFor(c, null)).toBe(0n);
    expect(allocationFor(c, -5)).toBe(0n);
  });
  it("pays a flat rate per post", () => {
    expect(allocationFor({ ...c, rateUnit: "per_post", rate: 5_000_000n }, null)).toBe(5_000_000n);
  });
  it("plans oldest first and defers what the pool can't cover", () => {
    const plan = planBatch(c, [sub("b", 131_000, 2), sub("a", 48_200, 1), sub("c", 10, 3)]);
    expect(plan.lines.map((l) => l.submission.id)).toEqual(["a", "c"]);
    expect(plan.deferred.map((d) => d.id)).toEqual(["b"]);
    expect(plan.total).toBe(96_400_000n + 20_000n);
  });
});
