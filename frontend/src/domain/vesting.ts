import type { Stream } from "./types";

// Mirrors the `stream` validator (PRD p.7): the vested amount is computed at
// the lower bound of the transaction's validity range, so a claim can never
// get ahead of real time. All integer maths, floor division, like Plutus.

type Schedule = Pick<Stream, "total" | "start" | "end"> & { cliff?: number | null };

/** Amount vested at POSIX time `at` (ms). */
export function vestedAt(s: Schedule, at: number): bigint {
  if (s.end <= s.start) return at >= s.end ? s.total : 0n;
  if (at < s.start) return 0n;
  if (s.cliff != null && at < s.cliff) return 0n;
  if (at <= s.start) return 0n;
  if (at >= s.end) return s.total;
  return (s.total * BigInt(at - s.start)) / BigInt(s.end - s.start);
}

/** What the beneficiary can claim at `at`. Never negative. */
export function claimableAt(s: Schedule & Pick<Stream, "claimed">, at: number): bigint {
  const v = vestedAt(s, at) - s.claimed;
  return v > 0n ? v : 0n;
}

/** Split of a cancelled stream: vested-but-unclaimed to the beneficiary, the rest back to the payer. */
export function cancelSplit(s: Schedule & Pick<Stream, "claimed">, at: number) {
  const toBeneficiary = claimableAt(s, at);
  const toPayer = s.total - s.claimed - toBeneficiary;
  return { toBeneficiary, toPayer };
}

export type StreamPhase = "scheduled" | "cliff" | "vesting" | "vested" | "completed";

export function streamPhase(s: Schedule & Pick<Stream, "claimed">, at: number): StreamPhase {
  if (s.claimed >= s.total) return "completed";
  if (at < s.start) return "scheduled";
  if (s.cliff != null && at < s.cliff) return "cliff";
  if (at >= s.end) return "vested";
  return "vesting";
}

/** Fractions (0..1) of the schedule for the slot meter. */
export function meterFractions(s: Schedule & Pick<Stream, "claimed">, at: number) {
  const total = s.total === 0n ? 1n : s.total;
  const frac = (x: bigint) => Number((x * 1_000_000n) / total) / 1_000_000;
  const vested = vestedAt(s, at);
  const span = Math.max(1, s.end - s.start);
  return {
    claimed: frac(s.claimed),
    claimable: frac(vested - s.claimed > 0n ? vested - s.claimed : 0n),
    cliff: s.cliff == null ? null : Math.min(1, Math.max(0, (s.cliff - s.start) / span)),
    time: Math.min(1, Math.max(0, (at - s.start) / span)),
  };
}

export const DAY_MS = 86_400_000;
