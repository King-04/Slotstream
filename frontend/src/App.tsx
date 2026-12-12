import { useState } from "react";
import { BrowserRouter, HashRouter, Link as RouterLink, Route, Routes } from "react-router-dom";

// The embedded preview build (VITE_EMBED=1) runs inside a sandboxed viewer that
// can't serve deep paths, so it routes on the hash instead.
const Router = import.meta.env.VITE_EMBED === "1" ? HashRouter : BrowserRouter;
import { Button } from "@mui/material";
import { AppShell } from "./components/AppShell";
import { ConnectWalletDialog } from "./components/ConnectWalletDialog";
import { Empty } from "./components/Section";
import { Dashboard } from "./pages/Dashboard";
import { NewStream } from "./pages/NewStream";
import { NewEscrow } from "./pages/NewEscrow";
import { NewCampaign } from "./pages/NewCampaign";
import { StreamPage } from "./pages/StreamPage";
import { EscrowPage } from "./pages/EscrowPage";
import { CampaignPage } from "./pages/CampaignPage";
import { Campaigns } from "./pages/Campaigns";

export function App() {
  const [connectOpen, setConnectOpen] = useState(false);
  return (
    <Router>
      <AppShell>
        <Routes>
          <Route path="/" element={<Dashboard onConnect={() => setConnectOpen(true)} />} />
          <Route path="/campaigns" element={<Campaigns />} />
          <Route path="/new/stream" element={<NewStream />} />
          <Route path="/new/escrow" element={<NewEscrow />} />
          <Route path="/new/campaign" element={<NewCampaign />} />
          <Route path="/stream/:id" element={<StreamPage />} />
          <Route path="/escrow/:id" element={<EscrowPage />} />
          <Route path="/c/:id" element={<CampaignPage />} />
          <Route path="*" element={<Empty title="Page not found" action={<Button component={RouterLink} to="/" variant="contained">Go to dashboard</Button>}>Check the link, or start from your dashboard.</Empty>} />
        </Routes>
      </AppShell>
      <ConnectWalletDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
    </Router>
  );
}
