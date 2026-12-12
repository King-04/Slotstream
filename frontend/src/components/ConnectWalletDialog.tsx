import { Alert, Avatar, Box, Dialog, DialogContent, DialogTitle, IconButton, List, ListItemButton, ListItemAvatar, ListItemText, Typography, CircularProgress, Divider } from "@mui/material";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import { useWallet } from "../wallet/WalletContext";
import { runtime } from "../services";
import { DEMO_IDENTITIES } from "../services/mock/demoIdentities";
import { config } from "../config/env";

export function ConnectWalletDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { installed, connect, connectDemo, connecting, error } = useWallet();
  const demo = runtime.service.mode === "demo";

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="connect-title">
      <DialogTitle id="connect-title" sx={{ pr: 6, fontWeight: 720 }}>
        Connect a wallet
        <IconButton aria-label="Close" onClick={onClose} sx={{ position: "absolute", right: 12, top: 12 }}>
          <CloseRoundedIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ pt: 0 }}>
        {demo && (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              Demo mode: act as one of these people to try each flow. Switch between them to see both sides of a payout.
            </Typography>
            <List dense disablePadding>
              {DEMO_IDENTITIES.map((d) => (
                <ListItemButton key={d.id} onClick={() => { connectDemo(d); onClose(); }} sx={{ borderRadius: 2 }}>
                  <ListItemAvatar>
                    <Avatar sx={{ bgcolor: "#E8ECFB", color: "primary.main", fontWeight: 700, fontSize: "0.9rem" }}>{d.name.split(" ").map((p) => p[0]).join("")}</Avatar>
                  </ListItemAvatar>
                  <ListItemText primary={d.name} secondary={d.role} slotProps={{ primary: { sx: { fontWeight: 650 } } }} />
                </ListItemButton>
              ))}
            </List>
            <Divider sx={{ my: 2 }}>or a real wallet</Divider>
          </>
        )}
        {installed.length === 0 ? (
          <Alert severity="info" variant="outlined">
            No Cardano wallet extension found. Install Eternl, Lace, Nami-compatible or Typhon, switch it to {config.network}, then reload this page.
          </Alert>
        ) : (
          <List dense disablePadding>
            {installed.map((w) => (
              <ListItemButton
                key={w.id}
                disabled={connecting}
                onClick={async () => {
                  try {
                    await connect(w.id);
                    onClose();
                  } catch {
                    /* error shown below */
                  }
                }}
                sx={{ borderRadius: 2 }}
              >
                <ListItemAvatar>
                  <Avatar src={w.icon || undefined} alt="" variant="rounded" sx={{ width: 32, height: 32, bgcolor: "background.default" }}>
                    {w.name[0]}
                  </Avatar>
                </ListItemAvatar>
                <ListItemText primary={w.name} slotProps={{ primary: { sx: { fontWeight: 650 } } }} />
                {connecting && <CircularProgress size={16} />}
              </ListItemButton>
            ))}
          </List>
        )}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        <Box sx={{ mt: 2 }}>
          <Typography variant="body2" color="text.secondary">
            Slotstream reads your address and asks your wallet to sign each transaction. It never sees your recovery phrase or keys.
          </Typography>
        </Box>
      </DialogContent>
    </Dialog>
  );
}
