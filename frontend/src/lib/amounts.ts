// Exact decimal <-> bigint conversion. Amounts are never converted through
// JavaScript floats: 0.1 + 0.2 bugs move real money on a payout protocol.

// Total ADA supply is 45e9 ADA = 4.5e16 lovelace; anything above is a typo
// (or an overflow attempt) for any asset we display.
export const MAX_UNITS = 45_000_000_000_000_000n;

export type ParseResult = { ok: true; value: bigint } | { ok: false; error: string };

export function parseAmount(input: string, decimals: number): ParseResult {
  const s = input.trim().replace(/[_\s,]/g, "");
  if (s === "") return { ok: false, error: "Enter an amount" };
  const re = decimals > 0 ? new RegExp(`^\\d{1,20}(\\.\\d{1,${decimals}})?$`) : /^\d{1,20}$/;
  if (!re.test(s)) {
    return {
      ok: false,
      error: decimals > 0 ? `Use a number with at most ${decimals} decimal places` : "Use a whole number",
    };
  }
  const [whole, frac = ""] = s.split(".");
  const value = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  if (value <= 0n) return { ok: false, error: "Amount must be above 0" };
  if (value > MAX_UNITS) return { ok: false, error: "Amount is larger than the asset's supply" };
  return { ok: true, value };
}

export function formatAmount(units: bigint, decimals: number, opts: { maxFraction?: number } = {}): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0") : "";
  const maxF = opts.maxFraction ?? decimals;
  frac = frac.slice(0, maxF).replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? "." + frac : ""}`;
}

/** Plain-decimal string suitable for an input field. */
export const toInputString = (units: bigint, decimals: number) =>
  formatAmount(units, decimals).replace(/,/g, "");
