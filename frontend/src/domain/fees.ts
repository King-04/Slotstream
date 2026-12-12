// Protocol fee (PRD: "an output pays at least amount × fee basis points to the
// fee address"). The minting policy enforces it; the frontend computes the
// same number to show it before signing and to check the built transaction.

export const BPS_DENOMINATOR = 10_000n;

/** Fee owed on `amount` at `bps`, rounded UP so it is always "at least" the rate. */
export function protocolFee(amount: bigint, bps: number): bigint {
  if (amount <= 0n || bps <= 0) return 0n;
  const b = BigInt(bps);
  return (amount * b + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;
}

export const bpsToPercent = (bps: number) => `${(bps / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
