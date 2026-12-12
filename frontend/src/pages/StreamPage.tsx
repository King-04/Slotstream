import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Box, Button, Divider, Skeleton, Stack, Typography } from "@mui/material";
import { runtime } from "../services";
import { useLoad } from "../hooks/useLoad";
import { useNow } from "../hooks/useNow";
import { useTx } from "../hooks/useTx";
import { useWallet } from "../wallet/WalletContext";
import { cancelSplit, claimableAt, streamPhase } from "../domain/vesting";
import { samePaymentKey } from "../lib/address";
import { parseAmount, toInputString } from "../lib/amounts";
import { Amount } from "../components/Amount";
import { AddressText } from "../components/AddressText";
import { MeterLegend, SlotMeter } from "../components/SlotMeter";
import { Empty, Fact, Panel } from "../components/Section";
import { AmountField } from "../components/Fields";
import { palette } from "../theme";
import { relTime } from "./Dashboard";

const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function StreamPage() {
  const { id = "" } = useParams();
  const { wallet } = useWallet();
  const now = useNow();
  const nav = useNavigate();
  const { run, busy } = useTx();
  const { data: s, loading, refresh } = useLoad(() => runtime.service.getStream(id), [id]);
  const [partial, setPartial] = useState("");

  if (loading && !s) return <Skeleton height={320} />;
  if (!s) return <Empty title="Stream not found">It may have been fully claimed or cancelled, which closes it on-chain.</Empty>;

  const me = wallet?.address ?? "";
  const isBeneficiary = !!wallet && samePaymentKey(s.beneficiary, me);
  const isPayer = !!wallet && samePaymentKey(s.payer, me);
  const claimable = claimableAt(s, now);
  const phase = streamPhase(s, now);
  const partialParsed = partial ? parseAmount(partial, s.asset.decimals) : null;
  const partialErr = partialParsed && !partialParsed.ok ? partialParsed.error : partialParsed?.ok && partialParsed.value > claimable ? "More than is claimable right now" : null;
  const split = cancelSplit(s, now);

  const claim = (amount: bigint) =>
    run({ prepare: (w) => runtime.service.claim(w, s, amount), confirmLabel: "Claim", doneTitle: "Claimed", onDone: async () => { setPartial(""); await refresh(); } });

  const cancel = () =>
    run({
      prepare: (w) => runtime.service.cancelStream(w, s),
      confirmLabel: "Cancel stream",
      danger: true,
      doneTitle: "Stream cancelled",
      doneText: "The vested part went to the beneficiary; the rest is back in your wallet.",
      onDone: () => nav("/"),
    });

  return (
    <Box>
      <Typography variant="h2" component="h1">{s.label || "Stream"}</Typography>
      <Typography color="text.secondary" sx={{ mt: 1 }}>
        <Amount value={s.total} asset={s.asset} /> from {fmt(s.start)} to {fmt(s.end)}
        {s.origin?.kind === "campaign" ? " · campaign payout" : ""}
      </Typography>

      <Panel sx={{ mt: 4 }}>
        <SlotMeter stream={s} now={now} ticks={72} />
        <MeterLegend cliff={s.cliff !== null} />
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr 1fr", md: "repeat(4, 1fr)" }, gap: 3, mt: 3 }}>
          <Fact label="Claimable now"><Box sx={{ color: palette.flow, fontSize: "1.35rem" }}><Amount value={claimable} asset={s.asset} /></Box></Fact>
          <Fact label="Claimed"><Amount value={s.claimed} asset={s.asset} /></Fact>
          <Fact label="Still locked"><Amount value={s.total - s.claimed - claimable} asset={s.asset} /></Fact>
          <Fact label="Status">
            {phase === "cliff" && s.cliff ? `Cliff ends ${relTime(s.cliff, now)}` : phase === "scheduled" ? `Starts ${relTime(s.start, now)}` : phase === "vesting" ? `Fully vested ${relTime(s.end, now)}` : "Fully vested"}
          </Fact>
        </Box>
      </Panel>

      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.3fr 1fr" }, gap: 3, mt: 3 }}>
        <Panel>
          <Typography variant="h4" component="h2">Details</Typography>
          <Stack spacing={2} sx={{ mt: 2 }}>
            <Fact label="Payer"><AddressText address={s.payer} you={isPayer} /></Fact>
            <Fact label="Beneficiary"><AddressText address={s.beneficiary} you={isBeneficiary} /></Fact>
            <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
              <Fact label="Starts">{fmt(s.start)}</Fact>
              <Fact label="Cliff">{s.cliff ? fmt(s.cliff) : "None"}</Fact>
              <Fact label="Fully vested">{fmt(s.end)}</Fact>
              <Fact label="Payer can cancel">{s.cancellable ? "Yes" : "No"}</Fact>
            </Box>
            <Fact label="Stream id"><Box component="span" className="ss-mono" sx={{ fontSize: ".78rem", wordBreak: "break-all", fontWeight: 500 }}>{s.id}</Box></Fact>
          </Stack>
        </Panel>

        <Panel>
          {isBeneficiary ? (
            <>
              <Typography variant="h4" component="h2">Claim</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Take everything that has vested, or part of it. The rest keeps streaming.</Typography>
              <Button fullWidth size="large" variant="contained" color="secondary" sx={{ mt: 2 }} disabled={busy || claimable <= 0n} onClick={() => claim(claimable)}>
                Claim all
              </Button>
              <Divider sx={{ my: 2.5 }}>or a part</Divider>
              <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
                <AmountField label="Amount" value={partial} onChange={setPartial} asset={s.asset} error={partialErr} required={false} helper={`Up to ${toInputString(claimable, s.asset.decimals)}`} />
                <Button variant="outlined" sx={{ height: 56, flexShrink: 0 }} disabled={busy || !partialParsed?.ok || !!partialErr} onClick={() => partialParsed?.ok && claim(partialParsed.value)}>
                  Claim
                </Button>
              </Stack>
            </>
          ) : isPayer ? (
            <>
              <Typography variant="h4" component="h2">Cancel</Typography>
              {s.cancellable ? (
                <>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    Cancelling pays the beneficiary what has vested and returns the rest to you. It can't be undone.
                  </Typography>
                  <Stack spacing={1} sx={{ mt: 2, fontSize: ".9rem" }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between" }}><span>Beneficiary gets</span><Amount value={split.toBeneficiary} asset={s.asset} /></Box>
                    <Box sx={{ display: "flex", justifyContent: "space-between" }}><span>Returns to you</span><Amount value={split.toPayer} asset={s.asset} /></Box>
                  </Stack>
                  <Button fullWidth size="large" variant="outlined" color="error" sx={{ mt: 2.5 }} disabled={busy} onClick={cancel}>Cancel stream</Button>
                </>
              ) : (
                <Alert severity="info" sx={{ mt: 2 }}>This stream was created as non-cancellable, so it will run to the end.</Alert>
              )}
            </>
          ) : (
            <Alert severity="info">Connect the payer's or beneficiary's wallet to act on this stream.</Alert>
          )}
        </Panel>
      </Box>
    </Box>
  );
}
