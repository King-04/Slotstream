import { Link as RouterLink } from "react-router-dom";
import { Alert, Box, Button, Skeleton, Stack, Typography } from "@mui/material";
import { runtime } from "../services";
import { useLoad } from "../hooks/useLoad";
import { useNow } from "../hooks/useNow";
import { Amount } from "../components/Amount";
import { SegmentBar } from "../components/SlotMeter";
import { Empty, PageHeader } from "../components/Section";
import { palette } from "../theme";
import { relTime } from "./Dashboard";

export function Campaigns() {
  const now = useNow(30_000);
  const { data, loading, error, refresh } = useLoad(() => runtime.service.listCampaigns(), []);
  const open = (data ?? []).filter((c) => c.deadline > now).sort((a, b) => a.deadline - b.deadline);

  return (
    <Box>
      <PageHeader
        title="Open campaigns"
        intro="Brands and streamers paying creators for results. Pick a campaign, post your clip, and submit the link. Budgets are locked on-chain, so the money is there before you start."
        action={<Button variant="contained" component={RouterLink} to="/new/campaign">Start a campaign</Button>}
      />
      {error ? <Alert severity="error" action={<Button color="inherit" onClick={refresh}>Retry</Button>}>Couldn't load campaigns from the chain.</Alert> : null}
      {loading && !data ? (
        <Stack spacing={1}>{[0, 1, 2].map((i) => <Skeleton key={i} height={96} />)}</Stack>
      ) : open.length === 0 ? (
        <Empty title="No open campaigns right now" action={<Button variant="contained" component={RouterLink} to="/new/campaign">Start one</Button>}>Fund the first one: set a budget, a pay rate and a deadline.</Empty>
      ) : (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {open.map((c) => (
            <Box key={c.id} component={RouterLink} to={`/c/${c.id}`} sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1.5fr 1fr 1fr" }, gap: { xs: 1.5, md: 4 }, alignItems: "center", py: 3, borderBottom: 1, borderColor: "divider", color: "inherit", textDecoration: "none", "&:hover h2": { color: "primary.main" } }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="h4" component="h2" sx={{ transition: "color .15s" }}>{c.title}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{c.description || "No brief yet."}</Typography>
              </Box>
              <Box>
                <Box sx={{ fontSize: "1.15rem" }}><Amount value={c.rate} asset={c.asset} /></Box>
                <Typography variant="body2" color="text.secondary">{c.rateUnit === "per_post" ? "per post" : "per 1,000 views"}, up to <Amount value={c.cap} asset={c.asset} weight={500} maxFraction={0} /></Typography>
              </Box>
              <Box>
                <SegmentBar segments={[{ value: c.allocated, color: palette.flow, label: "paid out" }, { value: c.remaining, color: palette.locked, label: "left" }]} />
                <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.75, fontSize: ".8rem", color: "text.secondary" }}>
                  <span><Amount value={c.remaining} asset={c.asset} weight={500} maxFraction={0} /> left</span>
                  <span>closes {relTime(c.deadline, now)}</span>
                </Box>
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
