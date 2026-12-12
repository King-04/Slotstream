import { Box } from "@mui/material";
import type { Asset } from "../domain/types";
import { formatAmount } from "../lib/amounts";

export function Amount({ value, asset, size = "inherit", weight = 600, maxFraction, muted }: { value: bigint; asset: Asset; size?: string; weight?: number; maxFraction?: number; muted?: boolean }) {
  return (
    <Box component="span" className="ss-mono ss-tabular" sx={{ fontSize: size, fontWeight: weight, color: muted ? "text.secondary" : "inherit", whiteSpace: "nowrap" }}>
      {formatAmount(value, asset.decimals, { maxFraction })}
      <Box component="span" sx={{ fontFamily: "inherit", fontWeight: 500, color: "text.secondary", ml: 0.6, fontSize: "0.82em" }}>
        {asset.ticker}
      </Box>
    </Box>
  );
}
