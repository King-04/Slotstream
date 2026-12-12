import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Box, Button, Chip, FormControlLabel, Stack, Switch, TextField, Typography } from "@mui/material";
import { ADA, type Asset } from "../domain/types";
import { DAY_MS } from "../domain/vesting";
import { protocolFee, bpsToPercent } from "../domain/fees";
import { parseAmount } from "../lib/amounts";
import { checkAddress, samePaymentKey } from "../lib/address";
import { config } from "../config/env";
import { runtime } from "../services";
import { useTx } from "../hooks/useTx";
import { useNow } from "../hooks/useNow";
import { useWallet } from "../wallet/WalletContext";
import { AddressField, AmountField, AssetField, DateTimeField, amountError, assetValid } from "../components/Fields";
import { Amount } from "../components/Amount";
import { PageHeader, Panel } from "../components/Section";
import { SlotMeter, MeterLegend } from "../components/SlotMeter";

const roundToHour = (ms: number) => Math.ceil(ms / 3_600_000) * 3_600_000;

const PRESETS = [
  { label: "Monthly retainer", days: 30, cliff: 0, cancellable: true },
  { label: "Token vesting: 30-day cliff, then 90 days", days: 120, cliff: 30, cancellable: false },
  { label: "Clip payout, 7 days", days: 7, cliff: 0, cancellable: false },
];

export function NewStream() {
  const nav = useNavigate();
  const now = useNow(5000);
  const { wallet } = useWallet();
  const { run, busy } = useTx();
  const [asset, setAsset] = useState<Asset>(ADA);
  const [amount, setAmount] = useState("");
  const [beneficiary, setBeneficiary] = useState("");
  const [start, setStart] = useState<number | null>(() => roundToHour(Date.now()));
  const [cliff, setCliff] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(() => roundToHour(Date.now()) + 30 * DAY_MS);
  const [cancellable, setCancellable] = useState(true);
  const [label, setLabel] = useState("");
  const [touched, setTouched] = useState(false);

  const parsed = parseAmount(amount, asset.decimals);
  const addr = checkAddress(beneficiary, config.network);
  const errs = {
    amount: amountError(amount, asset, touched),
    start: touched && start === null ? "Pick a start" : null,
    end: end !== null && start !== null && end <= start ? "The end must be after the start" : touched && end === null ? "Pick an end" : null,
    cliff: cliff !== null && start !== null && end !== null && (cliff < start || cliff > end) ? "The cliff must fall between start and end" : null,
    self: wallet && beneficiary && samePaymentKey(beneficiary, wallet.address) ? "That's your own wallet" : null,
  };
  const valid = parsed.ok && addr.ok && start !== null && end !== null && end > start && !errs.cliff && !errs.self && assetValid(asset);
  const fee = parsed.ok ? protocolFee(parsed.value, config.fee.bps.stream) : 0n;

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    const s = roundToHour(Date.now());
    setStart(s);
    setEnd(s + p.days * DAY_MS);
    setCliff(p.cliff ? s + p.cliff * DAY_MS : null);
    setCancellable(p.cancellable);
    if (!label) setLabel(p.label.split(":")[0]!);
  };

  const submit = () => {
    setTouched(true);
    if (!valid || !parsed.ok) return;
    void run({
      prepare: (w) => runtime.service.createStream(w, { asset, amount: parsed.value, beneficiary, start: start!, cliff, end: end!, cancellable, label: label.trim() || undefined }),
      confirmLabel: "Create stream",
      doneTitle: "Stream created",
      doneText: "The funds are locked and start unlocking on schedule. The beneficiary will see it on their dashboard.",
      onDone: () => nav("/"),
    });
  };

  const preview = parsed.ok && start !== null && end !== null && end > start ? { total: parsed.value, start, end, cliff, claimed: 0n } : null;
  const previewAt = preview ? Math.max(now, preview.start + (preview.end - preview.start) * 0.4) : now;

  return (
    <Box>
      <PageHeader title="New stream" intro="Lock funds that unlock to one beneficiary every slot between a start and an end date. Use it for retainers, grants and token vesting." />
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.5fr 1fr" }, gap: 3, alignItems: "start" }}>
        <Panel>
          <Stack spacing={3}>
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Start from a common schedule</Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
                {PRESETS.map((p) => <Chip key={p.label} label={p.label} onClick={() => applyPreset(p)} variant="outlined" />)}
              </Stack>
            </Box>
            <AssetField value={asset} onChange={setAsset} />
            <AmountField label="Amount to stream" value={amount} onChange={setAmount} asset={asset} error={errs.amount} />
            <AddressField label="Beneficiary address" value={beneficiary} onChange={setBeneficiary} touched={touched} helper="The wallet that will claim. It must sign each claim." />
            {errs.self && <Alert severity="warning">{errs.self}: you can't stream to yourself.</Alert>}
            <Box sx={{ display: "grid", gridTemplateColumns: { sm: "1fr 1fr" }, gap: 2 }}>
              <DateTimeField label="Start" value={start} onChange={setStart} error={errs.start} />
              <DateTimeField label="Fully vested" value={end} onChange={setEnd} error={errs.end} min={start ?? undefined} />
            </Box>
            <DateTimeField label="Cliff" optional value={cliff} onChange={setCliff} error={errs.cliff} helper="Nothing can be claimed before the cliff; then everything vested so far unlocks at once." min={start ?? undefined} />
            <FormControlLabel control={<Switch checked={cancellable} onChange={(e) => setCancellable(e.target.checked)} />} label={<Box><Typography sx={{ fontWeight: 600 }}>You can cancel</Typography><Typography variant="body2" color="text.secondary">If you cancel, the beneficiary keeps what has vested and the rest comes back to you.</Typography></Box>} />
            <TextField label="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value.slice(0, 60))} helperText="Shown on both dashboards and written publicly into the transaction's metadata." />
          </Stack>
        </Panel>

        <Box sx={{ position: { md: "sticky" }, top: 96 }}>
          <Panel>
            <Typography variant="h4" component="h2">Summary</Typography>
            {preview ? (
              <Box sx={{ mt: 2 }}>
                <SlotMeter stream={preview} now={previewAt} ticks={36} compact label="Schedule preview" />
                <MeterLegend cliff={cliff !== null} />
              </Box>
            ) : (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Enter an amount and dates to preview the schedule.</Typography>
            )}
            <Stack spacing={1.25} sx={{ mt: 3, fontSize: ".92rem" }}>
              <Box sx={{ display: "flex", justifyContent: "space-between" }}><span>Streamed to beneficiary</span>{parsed.ok ? <Amount value={parsed.value} asset={asset} /> : "—"}</Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}><span>Protocol fee ({bpsToPercent(config.fee.bps.stream)})</span>{parsed.ok ? <Amount value={fee} asset={asset} weight={500} /> : "—"}</Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", fontWeight: 750, pt: 1.25, borderTop: 1, borderColor: "divider" }}><span>You lock</span>{parsed.ok ? <Amount value={parsed.value + fee} asset={asset} weight={750} /> : "—"}</Box>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>Plus the Cardano network fee and a small ADA deposit that travels with the locked funds.</Typography>
            <Button fullWidth size="large" variant="contained" sx={{ mt: 3 }} onClick={submit} disabled={busy || !wallet}>
              {wallet ? "Review and create" : "Connect a wallet to continue"}
            </Button>
          </Panel>
        </Box>
      </Box>
    </Box>
  );
}
