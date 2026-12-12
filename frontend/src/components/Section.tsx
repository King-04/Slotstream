import { Box, Paper, Typography, type SxProps } from "@mui/material";
import type { ReactNode } from "react";

export function PageHeader({ title, intro, action }: { title: string; intro?: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: { xs: "flex-start", sm: "flex-end" }, justifyContent: "space-between", gap: 2, flexDirection: { xs: "column", sm: "row" }, mb: 3.5 }}>
      <Box sx={{ maxWidth: 720 }}>
        <Typography variant="h2" component="h1">{title}</Typography>
        {intro && <Typography color="text.secondary" sx={{ mt: 1 }}>{intro}</Typography>}
      </Box>
      {action}
    </Box>
  );
}

export function Panel({ children, sx, pad = 3 }: { children: ReactNode; sx?: SxProps; pad?: number }) {
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: pad }, borderRadius: 3, ...sx }}>
      {children}
    </Paper>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ py: 5, px: 3, textAlign: "center", border: "1px dashed", borderColor: "divider", borderRadius: 3 }}>
      <Typography variant="h5">{title}</Typography>
      {children && <Typography color="text.secondary" sx={{ mt: 0.75, maxWidth: 440, mx: "auto" }}>{children}</Typography>}
      {action && <Box sx={{ mt: 2 }}>{action}</Box>}
    </Box>
  );
}

/** Label / value pair for detail pages. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Box sx={{ mt: 0.25, fontWeight: 600 }}>{children}</Box>
    </Box>
  );
}
