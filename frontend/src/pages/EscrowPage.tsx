import { useNavigate, useParams } from "react-router-dom";
import { Alert, Box, Button, Skeleton, Stack, Typography } from "@mui/material";
import { Steps } from "antd";
import { runtime } from "../services";
import { useLoad } from "../hooks/useLoad";
import { useNow } from "../hooks/useNow";
import { useTx } from "../hooks/useTx";
import { useWallet } from "../wallet/WalletContext";
import { samePaymentKey } from "../lib/address";
import { Amount } from "../components/Amount";
import { AddressText } from "../components/AddressText";
import { SegmentBar } from "../components/SlotMeter";
import { Empty, Fact, Panel } from "../components/Section";
import { palette } from "../theme";
import { relTime } from "./Dashboard";

export function EscrowPage() {
  const { id = "" } = useParams();
  const { wallet } = useWallet();
  const now = useNow(10_000);
  const nav = useNavigate();
  const { run, busy } = useTx();
  const { data: e, loading, refresh } = useLoad(() => runtime.service.getEscrow(id), [id]);
  const caps = runtime.service.capabilities;

  if (loading && !e) return <Skeleton height={320} />;
  if (!e) return <Empty title="Escrow not found">Once every milestone is released (or the escrow is cancelled) it closes on-chain.</Empty>;

  const me = wallet?.address ?? "";
  const isClient = !!wallet && samePaymentKey(e.client, me);
  const isPayee = !!wallet && e.payees.some((p) => samePaymentKey(p.address, me));
  const total = e.milestones.reduce((a, m) => a + m.amount, 0n);
  const released = e.milestones.filter((m) => m.released).reduce((a, m) => a + m.amount, 0n);
  const next = e.milestones.findIndex((m) => !m.released);

  const approve = (i: number) =>
    run({
      prepare: (w) => runtime.service.approveMilestone(w, e, i),
      confirmLabel: "Approve and pay",
      doneTitle: "Milestone paid",
      doneText: "The payee can see the payment in their wallet now.",
      onDone: async () => { const left = e.milestones.filter((m) => !m.released).length; if (left <= 1) nav("/"); else await refresh(); },
    });
  const autoRelease = (i: number) =>
    run({ prepare: (w) => runtime.service.autoRelease(w, e, i), confirmLabel: "Release", doneTitle: "Milestone released", onDone: () => refresh() });
  const cancel = () =>
    run({
      prepare: (w) => runtime.service.cancelEscrow(w, e),
      confirmLabel: e.pendingCancel && !samePaymentKey(e.pendingCancel.by, me) ? "Co-sign cancellation" : "Propose cancellation",
      danger: true,
      doneTitle: e.pendingCancel ? "Escrow cancelled" : "Cancellation proposed",
      doneText: e.pendingCancel ? "Unreleased funds went back to the client." : "The other party has to co-sign before anything moves.",
      onDone: async () => { if (e.pendingCancel) nav("/"); else await refresh(); },
    });

  return (
    <Box>
      <Typography variant="h2" component="h1">{e.label || "Milestone escrow"}</Typography>
      <Typography color="text.secondary" sx={{ mt: 1 }}>
        <Amount value={released} asset={e.asset} /> of <Amount value={total} asset={e.asset} /> released
      </Typography>

      <Box sx={{ mt: 3 }}>
        <SegmentBar height={12} segments={e.milestones.map((m, i) => ({ value: m.amount, color: m.released ? palette.claimed : i === next ? palette.action : palette.locked, label: `${m.title}: ${m.released ? "released" : "locked"}` }))} />
      </Box>

      {e.pendingCancel && (
        <Alert severity="warning" sx={{ mt: 3 }}>
          {samePaymentKey(e.pendingCancel.by, me) ? "You proposed cancelling this escrow. Waiting for the other party to co-sign." : "The other party proposed cancelling this escrow. If you co-sign, unreleased funds go back to the client."}
        </Alert>
      )}

      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.6fr 1fr" }, gap: 3, mt: 3 }}>
        <Panel>
          <Typography variant="h4" component="h2" sx={{ mb: 2.5 }}>Milestones</Typography>
          <Steps
            direction="vertical"
            current={next === -1 ? e.milestones.length : next}
            items={e.milestones.map((m, i) => {
              const due = m.autoRelease !== null && !m.released && now >= m.autoRelease;
              return {
                status: m.released ? "finish" : i === next ? "process" : "wait",
                title: <Box component="span" sx={{ fontWeight: 700 }}>{m.title}</Box>,
                description: (
                  <Box sx={{ pb: 2.5, pt: 0.5 }}>
                    <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center", color: "text.secondary", fontSize: ".86rem" }}>
                      <Amount value={m.amount} asset={e.asset} />
                      <span>{m.released ? "Released" : m.autoRelease ? (due ? "Auto-release date passed" : `Auto-releases ${relTime(m.autoRelease, now)}`) : "Released when approved"}</span>
                    </Box>
                    {!m.released && (
                      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
                        {isClient && <Button variant={i === next ? "contained" : "outlined"} size="small" disabled={busy} onClick={() => approve(i)}>Approve and pay</Button>}
                        {due && caps.autoRelease && <Button variant="outlined" size="small" disabled={busy || !wallet} onClick={() => autoRelease(i)}>Release now</Button>}
                      </Stack>
                    )}
                  </Box>
                ),
              };
            })}
          />
        </Panel>
        <Stack spacing={3}>
          <Panel>
            <Stack spacing={2}>
              <Fact label="Client"><AddressText address={e.client} you={isClient} /></Fact>
              {e.payees.map((p) => (
                <Fact key={p.address} label={e.payees.length > 1 ? `Payee · ${(p.shareBps / 100).toFixed(2)}%` : "Payee"}><AddressText address={p.address} you={samePaymentKey(p.address, me)} /></Fact>
              ))}
            </Stack>
          </Panel>
          {(isClient || isPayee) && (
            <Panel>
              <Typography variant="h5" component="h2">Cancel escrow</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Needs both the client and the payee to sign. Unreleased funds go back to the client.</Typography>
              <Button variant="outlined" color="error" fullWidth sx={{ mt: 2 }} disabled={busy || !caps.escrowCancel || (!!e.pendingCancel && samePaymentKey(e.pendingCancel.by, me))} onClick={cancel}>
                {e.pendingCancel && !samePaymentKey(e.pendingCancel.by, me) ? "Co-sign cancellation" : "Propose cancellation"}
              </Button>
              {!caps.escrowCancel && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Co-signed cancellation isn't available on-chain in this release.</Typography>}
            </Panel>
          )}
        </Stack>
      </Box>
    </Box>
  );
}
