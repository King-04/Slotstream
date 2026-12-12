import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Box, Button, FormControlLabel, IconButton, Stack, Switch, TextField, Tooltip, Typography } from "@mui/material";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import { ADA, type Asset } from "../domain/types";
import { protocolFee, bpsToPercent } from "../domain/fees";
import { parseAmount } from "../lib/amounts";
import { checkAddress, samePaymentKey } from "../lib/address";
import { config } from "../config/env";
import { runtime } from "../services";
import { useTx } from "../hooks/useTx";
import { useWallet } from "../wallet/WalletContext";
import { AddressField, AmountField, AssetField, DateTimeField, amountError, assetValid } from "../components/Fields";
import { Amount } from "../components/Amount";
import { PageHeader, Panel } from "../components/Section";

type Row = { key: number; title: string; amount: string; autoRelease: number | null };
type PayeeRow = { key: number; address: string; share: string };

const MAX_MILESTONES = 12;
let k = 0;
const newRow = (title = ""): Row => ({ key: ++k, title, amount: "", autoRelease: null });

export function NewEscrow() {
  const nav = useNavigate();
  const { wallet } = useWallet();
  const { run, busy } = useTx();
  const caps = runtime.service.capabilities;
  const [asset, setAsset] = useState<Asset>(ADA);
  const [label, setLabel] = useState("");
  const [split, setSplit] = useState(false);
  const [payees, setPayees] = useState<PayeeRow[]>([{ key: ++k, address: "", share: "100" }]);
  const [rows, setRows] = useState<Row[]>([newRow("Discovery and first draft"), newRow("Final delivery")]);
  const [touched, setTouched] = useState(false);

  const parsed = rows.map((r) => parseAmount(r.amount, asset.decimals));
  const total = parsed.reduce((a, p) => a + (p.ok ? p.value : 0n), 0n);
  const fee = protocolFee(total, config.fee.bps.escrow);
  const activePayees = split ? payees : payees.slice(0, 1);
  const shareBps = activePayees.map((p) => (split ? Math.round(Number(p.share) * 100) : 10_000));
  const sharesOk = !split || (shareBps.every((s) => Number.isInteger(s) && s > 0) && shareBps.reduce((a, b) => a + b, 0) === 10_000);
  const payeesOk = activePayees.every((p) => checkAddress(p.address, config.network).ok) && new Set(activePayees.map((p) => p.address)).size === activePayees.length;
  const selfPay = !!wallet && activePayees.some((p) => p.address && samePaymentKey(p.address, wallet.address));
  const rowsOk = rows.length > 0 && rows.every((r, i) => r.title.trim() && parsed[i]!.ok && (r.autoRelease === null || r.autoRelease > Date.now()));
  const valid = rowsOk && payeesOk && sharesOk && !selfPay && assetValid(asset);

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const updatePayee = (key: number, patch: Partial<PayeeRow>) => setPayees((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const submit = () => {
    setTouched(true);
    if (!valid) return;
    void run({
      prepare: (w) =>
        runtime.service.createEscrow(w, {
          asset,
          label: label.trim() || undefined,
          payees: activePayees.map((p, i) => ({ address: p.address, shareBps: shareBps[i]! })),
          milestones: rows.map((r, i) => ({ title: r.title.trim(), amount: (parsed[i] as { value: bigint }).value, autoRelease: r.autoRelease })),
        }),
      confirmLabel: "Create escrow",
      doneTitle: "Escrow funded",
      doneText: "The full amount is locked. Each milestone pays out the moment you approve it.",
      onDone: () => nav("/"),
    });
  };

  return (
    <Box>
      <PageHeader title="New escrow" intro="Lock the whole budget up front so the freelancer knows the money exists. Approve each milestone when it's delivered and that part pays out immediately." />
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.5fr 1fr" }, gap: 3, alignItems: "start" }}>
        <Stack spacing={3}>
          <Panel>
            <Stack spacing={3}>
              <TextField label="Project name" value={label} onChange={(e) => setLabel(e.target.value.slice(0, 60))} placeholder="Brand identity for Q1 launch" helperText="Public: written into the transaction's metadata." />
              <AssetField value={asset} onChange={setAsset} />
              <Box>
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
                  <Typography variant="h5" component="h2">Payee</Typography>
                  <Tooltip title={caps.split ? "" : "Agency split needs the P1 split validator, which isn't deployed yet."}>
                    <span>
                      <FormControlLabel disabled={!caps.split} control={<Switch size="small" checked={split} onChange={(e) => setSplit(e.target.checked)} />} label="Split across a team" />
                    </span>
                  </Tooltip>
                </Box>
                <Stack spacing={2}>
                  {activePayees.map((p, i) => (
                    <Stack key={p.key} direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
                      <AddressField label={split ? `Team member ${i + 1}` : "Payee address"} value={p.address} onChange={(v) => updatePayee(p.key, { address: v })} touched={touched} />
                      {split && (
                        <>
                          <TextField label="Share %" value={p.share} onChange={(e) => updatePayee(p.key, { share: e.target.value.replace(/[^\d.]/g, "").slice(0, 6) })} sx={{ width: 110, flexShrink: 0 }} slotProps={{ htmlInput: { inputMode: "decimal" } }} />
                          <IconButton aria-label="Remove team member" disabled={payees.length <= 1} onClick={() => setPayees((ps) => ps.filter((x) => x.key !== p.key))} sx={{ mt: 1 }}>
                            <DeleteOutlineRoundedIcon />
                          </IconButton>
                        </>
                      )}
                    </Stack>
                  ))}
                  {split && (
                    <Box>
                      <Button startIcon={<AddRoundedIcon />} onClick={() => setPayees((ps) => [...ps, { key: ++k, address: "", share: "" }])} disabled={payees.length >= 8}>Add team member</Button>
                      {!sharesOk && <Typography variant="body2" color="error" sx={{ mt: 0.5 }}>Shares must add up to exactly 100%.</Typography>}
                    </Box>
                  )}
                  {selfPay && <Alert severity="warning">You can't be your own payee.</Alert>}
                </Stack>
              </Box>
            </Stack>
          </Panel>

          <Panel>
            <Typography variant="h5" component="h2">Milestones</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Paid in order of approval. An auto-release date pays the freelancer automatically if you haven't responded by then{caps.autoRelease ? "" : " (not in the deployed validator yet)"}.</Typography>
            <Stack spacing={2.5} sx={{ mt: 2.5 }}>
              {rows.map((r, i) => (
                <Box key={r.key} sx={{ display: "grid", gridTemplateColumns: { xs: "28px 1fr", sm: "28px 1.6fr 1fr" }, gap: 1.5, alignItems: "start", pb: 2.5, borderBottom: 1, borderColor: "divider" }}>
                  <Box sx={{ width: 28, height: 28, borderRadius: "50%", bgcolor: "#E8ECFB", color: "primary.main", display: "grid", placeItems: "center", fontWeight: 750, fontSize: ".85rem", mt: 1.5 }}>{i + 1}</Box>
                  <Stack spacing={1.5} sx={{ minWidth: 0 }}>
                    <TextField label="What's delivered" value={r.title} onChange={(e) => update(r.key, { title: e.target.value.slice(0, 60) })} error={touched && !r.title.trim()} helperText={touched && !r.title.trim() ? "Describe the deliverable" : " "} />
                    {caps.autoRelease && <DateTimeField label="Auto-release" optional value={r.autoRelease} onChange={(v) => update(r.key, { autoRelease: v })} min={Date.now()} helper="Protects the freelancer if you go silent." error={r.autoRelease !== null && r.autoRelease <= Date.now() ? "Pick a future date" : null} />}
                  </Stack>
                  <Stack direction="row" spacing={0.5} sx={{ alignItems: "flex-start", gridColumn: { xs: "2", sm: "auto" } }}>
                    <AmountField label="Amount" value={r.amount} onChange={(v) => update(r.key, { amount: v })} asset={asset} error={amountError(r.amount, asset, touched)} />
                    <IconButton aria-label={`Remove milestone ${i + 1}`} disabled={rows.length <= 1} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} sx={{ mt: 1 }}>
                      <DeleteOutlineRoundedIcon />
                    </IconButton>
                  </Stack>
                </Box>
              ))}
            </Stack>
            <Button startIcon={<AddRoundedIcon />} sx={{ mt: 2 }} disabled={rows.length >= MAX_MILESTONES} onClick={() => setRows((rs) => [...rs, newRow()])}>Add milestone</Button>
          </Panel>
        </Stack>

        <Box sx={{ position: { md: "sticky" }, top: 96 }}>
          <Panel>
            <Typography variant="h4" component="h2">Summary</Typography>
            <Stack spacing={1.25} sx={{ mt: 2, fontSize: ".92rem" }}>
              {rows.map((r, i) => (
                <Box key={r.key} sx={{ display: "flex", justifyContent: "space-between", gap: 2, color: "text.secondary" }}>
                  <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{i + 1}. {r.title || "Untitled"}</Box>
                  {parsed[i]!.ok ? <Amount value={(parsed[i] as { value: bigint }).value} asset={asset} weight={500} /> : "—"}
                </Box>
              ))}
              <Box sx={{ display: "flex", justifyContent: "space-between", pt: 1.25, borderTop: 1, borderColor: "divider" }}><span>Escrowed</span><Amount value={total} asset={asset} /></Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}><span>Protocol fee ({bpsToPercent(config.fee.bps.escrow)})</span><Amount value={fee} asset={asset} weight={500} /></Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", fontWeight: 750 }}><span>You lock</span><Amount value={total + fee} asset={asset} weight={750} /></Box>
            </Stack>
            <Button fullWidth size="large" variant="contained" sx={{ mt: 3 }} onClick={submit} disabled={busy || !wallet}>
              {wallet ? "Review and fund escrow" : "Connect a wallet to continue"}
            </Button>
            {touched && !valid && <Typography variant="body2" color="error" sx={{ mt: 1.5 }}>Check the highlighted fields.</Typography>}
          </Panel>
        </Box>
      </Box>
    </Box>
  );
}
