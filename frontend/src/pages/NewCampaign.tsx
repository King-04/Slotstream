import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Box, Button, MenuItem, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { ADA, type Asset, type RateUnit } from "../domain/types";
import { DAY_MS } from "../domain/vesting";
import { protocolFee, bpsToPercent } from "../domain/fees";
import { formatAmount, parseAmount } from "../lib/amounts";
import { checkAddress } from "../lib/address";
import { config } from "../config/env";
import { runtime } from "../services";
import { useTx } from "../hooks/useTx";
import { useWallet } from "../wallet/WalletContext";
import { AddressField, AmountField, AssetField, DateTimeField, amountError, assetValid } from "../components/Fields";
import { Amount } from "../components/Amount";
import { PageHeader, Panel } from "../components/Section";
import { showError } from "../lib/alerts";

export function NewCampaign() {
  const nav = useNavigate();
  const { wallet } = useWallet();
  const { run, busy } = useTx();
  const [asset, setAsset] = useState<Asset>(ADA);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [budget, setBudget] = useState("");
  const [rateUnit, setRateUnit] = useState<RateUnit>("per_1000_views");
  const [rate, setRate] = useState("");
  const [cap, setCap] = useState("");
  const [deadline, setDeadline] = useState<number | null>(() => Math.ceil((Date.now() + 14 * DAY_MS) / 3_600_000) * 3_600_000);
  const [vestDays, setVestDays] = useState(7);
  const [attestor, setAttestor] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (wallet && !attestor) setAttestor(wallet.address);
  }, [wallet, attestor]);

  const b = parseAmount(budget, asset.decimals);
  const r = parseAmount(rate, asset.decimals);
  const c = parseAmount(cap, asset.decimals);
  const errs = {
    title: touched && !title.trim() ? "Give the campaign a name creators will recognise" : null,
    cap: c.ok && b.ok && c.value > b.value ? "The cap can't be larger than the budget" : null,
    deadline: deadline !== null && deadline <= Date.now() + 3_600_000 ? "Pick a deadline at least an hour away" : touched && deadline === null ? "Pick a deadline" : null,
  };
  const attestorOk = checkAddress(attestor, config.network).ok;
  const valid = !!title.trim() && b.ok && r.ok && c.ok && !errs.cap && deadline !== null && !errs.deadline && attestorOk && assetValid(asset);
  const fee = b.ok ? protocolFee(b.value, config.fee.bps.campaign) : 0n;
  const fundedRecipients = b.ok && c.ok && c.value > 0n ? b.value / c.value : null;
  const viewsToCap = r.ok && c.ok && rateUnit === "per_1000_views" && r.value > 0n ? (c.value * 1000n) / r.value : null;

  const submit = () => {
    setTouched(true);
    if (!valid || !b.ok || !r.ok || !c.ok) return;
    void run({
      prepare: (w) =>
        runtime.service.createCampaign(w, { asset, budget: b.value, rate: r.value, rateUnit, cap: c.value, deadline: deadline!, vestDays, attestor, title: title.trim(), description: description.trim() }),
      confirmLabel: "Fund campaign",
      doneTitle: "Campaign live",
      doneText: "Share the campaign page with creators. Submissions appear in your review queue.",
      onDone: async (_txHash, tx) => {
        const id = tx.positionId;
        if (id) {
          try {
            await runtime.submissions.putCampaignMeta(wallet!, { campaignId: id, title: title.trim(), description: description.trim(), rateUnit });
          } catch (e) {
            await showError("Campaign funded, but its description wasn't saved", e);
          }
          nav(`/c/${id}`);
        } else nav("/");
      },
    });
  };

  return (
    <Box>
      <PageHeader title="New campaign" intro="Fund a pool and pay creators or clippers for verified results. You check each post's views and approve payouts in batches; the pool can only pay out with your signature." />
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.5fr 1fr" }, gap: 3, alignItems: "start" }}>
        <Stack spacing={3}>
          <Panel>
            <Stack spacing={3}>
              <TextField label="Campaign name" required value={title} onChange={(e) => setTitle(e.target.value.slice(0, 80))} error={!!errs.title} helperText={errs.title ?? "Shown on the public campaign page."} placeholder="Clip my Friday streams" />
              <TextField label="Brief for creators" multiline minRows={3} value={description} onChange={(e) => setDescription(e.target.value.slice(0, 1200))} helperText={`${description.length}/1200 · what to post, where, and any rules`} />
              <AssetField value={asset} onChange={setAsset} />
              <AmountField label="Budget" value={budget} onChange={setBudget} asset={asset} error={amountError(budget, asset, touched)} />
            </Stack>
          </Panel>

          <Panel>
            <Typography variant="h5" component="h2">How creators earn</Typography>
            <ToggleButtonGroup exclusive value={rateUnit} onChange={(_, v) => v && setRateUnit(v)} size="small" sx={{ mt: 2 }} aria-label="Pay rate unit">
              <ToggleButton value="per_1000_views" sx={{ fontWeight: 650, px: 2 }}>Per 1,000 views</ToggleButton>
              <ToggleButton value="per_post" sx={{ fontWeight: 650, px: 2 }}>Per post</ToggleButton>
            </ToggleButtonGroup>
            <Box sx={{ display: "grid", gridTemplateColumns: { sm: "1fr 1fr" }, gap: 2, mt: 2.5 }}>
              <AmountField label={rateUnit === "per_post" ? "Pay per approved post" : "Pay per 1,000 views"} value={rate} onChange={setRate} asset={asset} error={amountError(rate, asset, touched)} />
              <AmountField label="Cap per payout" value={cap} onChange={setCap} asset={asset} error={errs.cap ?? amountError(cap, asset, touched)} helper={viewsToCap !== null ? `Reached at ${viewsToCap.toLocaleString()} views` : " "} />
            </Box>
            <Box sx={{ display: "grid", gridTemplateColumns: { sm: "1fr 1fr" }, gap: 2, mt: 1 }}>
              <DateTimeField label="Submission deadline" value={deadline} onChange={setDeadline} error={errs.deadline} helper="After this, no more payouts; you can reclaim what's left." min={Date.now()} />
              <TextField select label="Payout vesting" value={vestDays} onChange={(e) => setVestDays(Number(e.target.value))} helperText="Vesting discourages bought views: a payout can't be cashed out at once.">
                {[0, 1, 3, 7, 14, 30].map((d) => <MenuItem key={d} value={d}>{d === 0 ? "Pay immediately" : `Vest over ${d} day${d === 1 ? "" : "s"}`}</MenuItem>)}
              </TextField>
            </Box>
            <Alert severity="info" variant="outlined" sx={{ mt: 2 }}>
              The cap applies to each payout. A creator approved in two separate batches could receive up to twice the cap, so review repeat submitters before approving.
            </Alert>
          </Panel>

          <Panel>
            <Typography variant="h5" component="h2">Who approves payouts</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>This wallet's signature is required for every allocation. Usually yours.</Typography>
            <AddressField label="Attestor address" value={attestor} onChange={setAttestor} touched={touched} />
          </Panel>
        </Stack>

        <Box sx={{ position: { md: "sticky" }, top: 96 }}>
          <Panel>
            <Typography variant="h4" component="h2">Summary</Typography>
            <Stack spacing={1.25} sx={{ mt: 2, fontSize: ".92rem" }}>
              <Box sx={{ display: "flex", justifyContent: "space-between" }}><span>Budget</span>{b.ok ? <Amount value={b.value} asset={asset} /> : "—"}</Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}><span>Protocol fee ({bpsToPercent(config.fee.bps.campaign)})</span>{b.ok ? <Amount value={fee} asset={asset} weight={500} /> : "—"}</Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", fontWeight: 750, pt: 1.25, borderTop: 1, borderColor: "divider" }}><span>You lock</span>{b.ok ? <Amount value={b.value + fee} asset={asset} weight={750} /> : "—"}</Box>
            </Stack>
            {fundedRecipients !== null && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                Enough for at least {fundedRecipients.toLocaleString()} maxed-out payout{fundedRecipients === 1n ? "" : "s"}
                {r.ok && rateUnit === "per_1000_views" ? `, or ${((b.ok ? b.value : 0n) * 1000n / (r.value || 1n)).toLocaleString()} paid views in total` : ""}.
              </Typography>
            )}
            {r.ok && c.ok && r.value > c.value && <Alert severity="warning" sx={{ mt: 2 }}>The rate is above the cap: every payout will be capped at {formatAmount(c.value, asset.decimals)} {asset.ticker}.</Alert>}
            <Button fullWidth size="large" variant="contained" sx={{ mt: 3 }} onClick={submit} disabled={busy || !wallet}>
              {wallet ? "Review and fund" : "Connect a wallet to continue"}
            </Button>
          </Panel>
        </Box>
      </Box>
    </Box>
  );
}
