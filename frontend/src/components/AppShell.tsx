import { useState, type ReactNode } from "react";
import { NavLink, Link as RouterLink, useLocation } from "react-router-dom";
import { Alert, AppBar, Avatar, Box, Button, Container, Menu, MenuItem, Stack, Toolbar, Typography, ListItemIcon, Collapse, Link } from "@mui/material";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import RestartAltRoundedIcon from "@mui/icons-material/RestartAltRounded";
import { useWallet } from "../wallet/WalletContext";
import { ConnectWalletDialog } from "./ConnectWalletDialog";
import { shortAddress } from "../lib/address";
import { config } from "../config/env";
import { runtime } from "../services";
import { palette } from "../theme";

const NAV = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/campaigns", label: "Campaigns" },
  { to: "/new/stream", label: "New stream" },
  { to: "/new/escrow", label: "New escrow" },
  { to: "/new/campaign", label: "New campaign" },
];

function Logo() {
  return (
    <Box component={RouterLink} to="/" sx={{ display: "flex", alignItems: "center", gap: 1.25, color: "inherit", textDecoration: "none" }} aria-label="Slotstream home">
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 4px)", gap: "2.5px", height: 20 }} aria-hidden>
        {[palette.flow, palette.flow, palette.flow, "#3A4A6B"].map((c, i) => (
          <Box key={i} sx={{ bgcolor: c, borderRadius: "2px" }} />
        ))}
      </Box>
      <Typography sx={{ fontWeight: 780, fontSize: "1.12rem", letterSpacing: "-0.02em" }}>Slotstream</Typography>
    </Box>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { wallet, disconnect, wrongNetwork } = useWallet();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [why, setWhy] = useState(false);
  const loc = useLocation();
  const demo = runtime.service.mode === "demo";

  return (
    <Box sx={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <AppBar position="sticky" color="inherit" elevation={0} sx={{ bgcolor: palette.ink, color: "#fff" }}>
        <Toolbar sx={{ gap: 3, minHeight: { xs: 60 } }}>
          <Logo />
          <Stack direction="row" component="nav" aria-label="Main" sx={{ display: { xs: "none", md: "flex" }, gap: 0.5, flex: 1 }}>
            {NAV.map((n) => (
              <Button
                key={n.to}
                component={NavLink}
                to={n.to}
                end={n.end}
                sx={{
                  color: "rgba(255,255,255,.72)",
                  fontWeight: 600,
                  "&.active": { color: "#fff", bgcolor: "rgba(255,255,255,.1)" },
                  "&:hover": { color: "#fff", bgcolor: "rgba(255,255,255,.08)" },
                }}
              >
                {n.label}
              </Button>
            ))}
          </Stack>
          <Box sx={{ flex: { xs: 1, md: 0 } }} />
          <Box component="span" sx={{ display: { xs: "none", sm: "inline-flex" }, alignItems: "center", gap: 0.75, fontSize: ".8rem", fontWeight: 650, color: "rgba(255,255,255,.75)", textTransform: "capitalize" }}>
            <Box component="span" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: wrongNetwork ? palette.danger : palette.flow }} />
            {config.network}
          </Box>
          {wallet ? (
            <>
              <Button onClick={(e) => setMenu(e.currentTarget)} variant="outlined" sx={{ color: "#fff", borderColor: "rgba(255,255,255,.3)", gap: 1 }} aria-haspopup="menu">
                {wallet.icon ? <Avatar src={wallet.icon} sx={{ width: 20, height: 20 }} variant="rounded" alt="" /> : null}
                <span className="ss-mono" style={{ fontSize: ".82rem" }}>{shortAddress(wallet.address, 10, 4)}</span>
              </Button>
              <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)} anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}>
                <MenuItem disabled sx={{ opacity: "1 !important", display: "block", maxWidth: 320 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>{wallet.name}</Typography>
                  <Typography variant="body2" className="ss-mono" sx={{ wordBreak: "break-all", whiteSpace: "normal", fontSize: ".75rem" }}>{wallet.address}</Typography>
                </MenuItem>
                <MenuItem onClick={() => { setMenu(null); setOpen(true); }}>Switch wallet</MenuItem>
                {demo && runtime.resetDemo && (
                  <MenuItem onClick={() => { runtime.resetDemo!(); window.location.reload(); }}>
                    <ListItemIcon><RestartAltRoundedIcon fontSize="small" /></ListItemIcon>Reset demo data
                  </MenuItem>
                )}
                <MenuItem onClick={() => { setMenu(null); disconnect(); }}>
                  <ListItemIcon><LogoutRoundedIcon fontSize="small" /></ListItemIcon>Disconnect
                </MenuItem>
              </Menu>
            </>
          ) : (
            <Button variant="contained" onClick={() => setOpen(true)} sx={{ bgcolor: "#fff", color: palette.ink, "&:hover": { bgcolor: "#E8ECFB" } }}>
              Connect wallet
            </Button>
          )}
        </Toolbar>
        <Stack direction="row" component="nav" aria-label="Main mobile" sx={{ display: { xs: "flex", md: "none" }, overflowX: "auto", px: 1, pb: 1, gap: 0.5, scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" }, maskImage: "linear-gradient(90deg, #000 85%, transparent)" }}>
          {NAV.map((n) => (
            <Button key={n.to} size="small" component={NavLink} to={n.to} end={n.end} sx={{ flexShrink: 0, color: "rgba(255,255,255,.72)", "&.active": { color: "#fff", bgcolor: "rgba(255,255,255,.1)" } }}>
              {n.label}
            </Button>
          ))}
        </Stack>
      </AppBar>

      {demo && (
        <Box sx={{ bgcolor: palette.cliffSoft, borderBottom: `1px solid #EBD9A6` }}>
          <Container maxWidth="lg" sx={{ py: 1, fontSize: ".85rem", display: "flex", gap: 1, flexWrap: "wrap", alignItems: "baseline" }}>
            <strong>Demo mode.</strong>
            <span>Nothing touches the chain; data lives in this browser.</span>
            <Link component="button" onClick={() => setWhy((v) => !v)} sx={{ fontWeight: 650, color: "inherit" }}>
              {why ? "Hide details" : "Why?"}
            </Link>
          </Container>
          <Collapse in={why}>
            <Container maxWidth="lg" sx={{ pb: 1.5 }}>
              <Box component="ul" sx={{ m: 0, pl: 2.5, fontSize: ".82rem" }}>
                {runtime.demoReasons.map((r) => <li key={r}>{r}</li>)}
              </Box>
            </Container>
          </Collapse>
        </Box>
      )}

      {wrongNetwork && (
        <Alert severity="error" square sx={{ justifyContent: "center" }}>
          Your wallet is on a different network. Switch it to {config.network}; signing is disabled until you do.
        </Alert>
      )}

      <Container component="main" maxWidth="lg" sx={{ py: { xs: 3, md: 5 }, flex: 1 }} key={loc.pathname}>
        {children}
      </Container>

      <Box component="footer" sx={{ borderTop: 1, borderColor: "divider", py: 3 }}>
        <Container maxWidth="lg" sx={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 1, fontSize: ".8rem", color: "text.secondary" }}>
          <span>Slotstream: programmable payouts on Cardano. The protocol fee is enforced on-chain by the minting policy.</span>
          <span>Built for the Cardano DevX Hackathon, December 2026</span>
        </Container>
      </Box>

      <ConnectWalletDialog open={open} onClose={() => setOpen(false)} />
    </Box>
  );
}
