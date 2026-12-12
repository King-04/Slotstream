import { config } from "../config/env";
import { protocolFee, bpsToPercent } from "../domain/fees";
import type { Asset } from "../domain/types";
import { formatAmount } from "../lib/amounts";
import type { ReviewRow } from "../lib/alerts";

// Review rows shown before every signature. Both the demo and the chain
// service build them from the same inputs, so what a user confirms in the
// demo is exactly what they will confirm on preprod.

export const amt = (units: bigint, asset: Asset) => `${formatAmount(units, asset.decimals)} ${asset.ticker}`;

export function feeRows(kind: "stream" | "escrow" | "campaign", amount: bigint, asset: Asset): { rows: ReviewRow[]; fee: bigint } {
  const bps = config.fee.bps[kind];
  const fee = protocolFee(amount, bps);
  return {
    fee,
    rows: [
      { label: `Protocol fee (${bpsToPercent(bps)})`, value: amt(fee, asset), mono: true, emphasis: "fee" },
      { label: "You lock in total", value: amt(amount + fee, asset), mono: true, emphasis: "total" },
    ],
  };
}

export const dateRow = (label: string, ms: number): ReviewRow => ({
  label,
  value: new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
});

export const NETWORK_FEE_NOTE =
  "Your wallet will also show the Cardano network fee and the minimum ADA each output carries. Check the recipient and amounts in your wallet before you sign.";
