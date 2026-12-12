import { useState } from "react";
import { Box, IconButton, Tooltip } from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import { shortAddress } from "../lib/address";

/** Shortened address with the full value in a tooltip and a copy button. */
export function AddressText({ address, you, head = 12, tail = 6 }: { address: string; you?: boolean; head?: number; tail?: number }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard blocked */
    }
  };
  return (
    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.25, minWidth: 0 }}>
      <Tooltip title={<span className="ss-mono" style={{ wordBreak: "break-all" }}>{address}</span>}>
        <Box component="span" className="ss-mono" sx={{ fontSize: "0.86em", whiteSpace: "nowrap" }}>
          {shortAddress(address, head, tail)}
        </Box>
      </Tooltip>
      {you && (
        <Box component="span" sx={{ ml: 0.75, fontSize: "0.72rem", fontWeight: 700, color: "primary.main", bgcolor: "#E8ECFB", px: 0.75, borderRadius: 1 }}>
          you
        </Box>
      )}
      <IconButton size="small" onClick={copy} aria-label="Copy address" sx={{ ml: 0.25, p: 0.4 }}>
        {copied ? <CheckRoundedIcon sx={{ fontSize: 14 }} color="success" /> : <ContentCopyRoundedIcon sx={{ fontSize: 14 }} />}
      </IconButton>
    </Box>
  );
}
