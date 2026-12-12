import { Box, Link, Tooltip } from "@mui/material";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import { checkLink, linkHost, platformOf } from "../lib/links";

/**
 * An untrusted, user-submitted link. Only https links render as anchors;
 * the real hostname is always shown so look-alike domains stand out, and
 * the target can't reach back into this page (noopener) or learn where the
 * click came from (noreferrer).
 */
export function SafeLink({ href }: { href: string }) {
  const ok = checkLink(href).ok;
  const host = linkHost(href);
  const platform = platformOf(href);
  if (!ok) return <Box component="span" sx={{ color: "error.main" }}>Blocked link</Box>;
  return (
    <Tooltip title={<span className="ss-mono" style={{ wordBreak: "break-all" }}>{href}</span>}>
      <Link href={href} target="_blank" rel="noopener noreferrer nofollow ugc" underline="hover" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, fontWeight: 600 }}>
        {platform ?? "Post"}
        <Box component="span" sx={{ color: "text.secondary", fontWeight: 500 }}>{host}</Box>
        <OpenInNewRoundedIcon sx={{ fontSize: 14 }} />
      </Link>
    </Tooltip>
  );
}
