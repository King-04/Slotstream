import type { Campaign, Submission } from "./types";

// Allocation maths for the campaign validator's Allocate redeemer (PRD p.8):
// each amount is at most the cap, and the pool must cover the batch. Amounts
// are always recomputed here from views × rate — never taken from the
// submissions API, which is untrusted off-chain state.

export function allocationFor(c: Pick<Campaign, "rate" | "rateUnit" | "cap">, views: number | null): bigint {
  let raw: bigint;
  if (c.rateUnit === "per_post") raw = c.rate;
  else {
    if (views === null || !Number.isSafeInteger(views) || views < 0) return 0n;
    raw = (BigInt(views) * c.rate) / 1000n;
  }
  return raw > c.cap ? c.cap : raw;
}

export type AllocationLine = { submission: Submission; amount: bigint };

export type BatchPlan = {
  lines: AllocationLine[];
  total: bigint;
  /** Submissions left out because the pool ran out. */
  deferred: Submission[];
};

/**
 * Plan a batch allocation over verified submissions, oldest first, until the
 * pool is exhausted. Zero-amount lines are dropped.
 */
export function planBatch(c: Pick<Campaign, "rate" | "rateUnit" | "cap" | "remaining">, subs: Submission[], maxPerTx = 20): BatchPlan {
  const ordered = [...subs].sort((a, b) => a.submittedAt - b.submittedAt);
  const lines: AllocationLine[] = [];
  const deferred: Submission[] = [];
  let left = c.remaining;
  for (const s of ordered) {
    const amount = allocationFor(c, s.views);
    if (amount <= 0n) continue;
    if (amount > left || lines.length >= maxPerTx) {
      deferred.push(s);
      continue;
    }
    lines.push({ submission: s, amount });
    left -= amount;
  }
  return { lines, total: c.remaining - left, deferred };
}

export const campaignOpen = (c: Pick<Campaign, "deadline">, now: number) => now < c.deadline;
