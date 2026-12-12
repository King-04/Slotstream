import { useMemo, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { Alert, Box, Button, Chip, Skeleton, Stack, Tab, Tabs, Typography } from "@mui/material";
import { runtime } from "../services";
import { useWallet } from "../wallet/WalletContext";
import { useLoad } from "../hooks/useLoad";
import { useNow } from "../hooks/useNow";
import { useTx } from "../hooks/useTx";
import { claimableAt, streamPhase } from "../domain/vesting";
import { assetUnit, type Asset, type Campaign, type Escrow, type Stream } from "../domain/types";
import { samePaymentKey } from "../lib/address";
import { Amount } from "../components/Amount";
import { AddressText } from "../components/AddressText";
import { SlotMeter, SegmentBar } from "../components/SlotMeter";
import { Empty, Panel } from "../components/Section";
import { palette } from "../theme";
import { formatAmount } from "../lib/amounts";

const PHASE_LABEL = { scheduled: "Not started", cliff: "In cliff", vesting: "Streaming", vested: "Fully vested", completed: "Completed" } as const;

function relTime(ms: number, now: number) {
  const d = ms - now;
  const abs = Math.abs(d);
  const unit = abs >= 86_400_000 ? ["day", 86_400_000] : abs >= 3_600_000 ? ["hour", 3_600_000] : ["minute", 60_000];
  const n = Math.max(1, Math.round(abs / (unit[1] as number)));
  const s = `${n} ${unit[0]}${n === 1 ? "" : "s"}`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}
export { relTime };

function Welcome({ onConnect }: { onConnect: () => void }) {
  const demo = useMemo(
    () => ({ total: 9_000_000_000n, start: Date.now() - 40 * 86_400_000, cliff: Date.now() - 25 * 86_400_000, end: Date.now() + 50 * 86_400_000, claimed: 2_100_000_000n }),
    [],
  );
  const now = useNow();
  return (
    <Box>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.1fr 1fr" }, gap: { xs: 4, md: 8 }, alignItems: "center", mb: 6 }}>
        <Box>
          <Typography variant="h1" sx={{ maxWidth: 560 }}>Pay people as the work happens, not in one lump sum.</Typography>
          <Typography color="text.secondary" sx={{ mt: 2, maxWidth: 520, fontSize: "1.02rem" }}>
            Slotstream locks funds on Cardano and unlocks them slot by slot, when a milestone is approved, or when results are verified. Everyone can see the rules; no one has to trust a spreadsheet.
          </Typography>
          <Stack direction="row" spacing={1.5} sx={{ mt: 3 }}>
            <Button variant="contained" size="large" onClick={onConnect}>Connect wallet</Button>
            <Button size="large" component={RouterLink} to="/campaigns">Browse campaigns</Button>
          </Stack>
        </Box>
        <Panel>
          <Typography variant="body2" color="text.secondary">Example: contributor grant, 9,000 ADA, 15-day cliff</Typography>
          <Box sx={{ my: 2 }}>
            <Typography className="ss-mono ss-tabular" sx={{ fontSize: "2rem", fontWeight: 650, color: palette.flow }}>
              {formatAmount(claimableAt(demo, now), 6, { maxFraction: 6 })}
              <Box component="span" sx={{ fontSize: "1rem", color: "text.secondary", ml: 1 }}>ADA claimable</Box>
            </Typography>
          </Box>
          <SlotMeter stream={demo} now={now} ticks={40} />
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>Each tick is a slice of the schedule. The teal part can be claimed right now, and it grows every slot.</Typography>
        </Panel>
      </Box>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "repeat(3, 1fr)" }, gap: 2 }}>
        {[
          { to: "/new/campaign", title: "Clipper and creator campaigns", body: "Fund a pool, pay per 1,000 views up to a cap, approve verified clips in one batch." },
          { to: "/new/escrow", title: "Freelancer escrow", body: "Lock the full fee up front; each milestone you approve pays out on the spot." },
          { to: "/new/stream", title: "Streams and token vesting", body: "Retainers and grants that unlock every slot, with an optional cliff and cancel." },
        ].map((x) => (
          <Box key={x.to} component={RouterLink} to={x.to} sx={{ color: "inherit", textDecoration: "none", p: 2.5, borderTop: `3px solid ${palette.ink}`, bgcolor: "background.paper", "&:hover h3": { color: "primary.main" } }}>
            <Typography variant="h5" component="h3" sx={{ transition: "color .15s" }}>{x.title}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>{x.body}</Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

function sumByAsset(items: { asset: Asset; amount: bigint }[]) {
  const m = new Map<string, { asset: Asset; amount: bigint }>();
  for (const i of items) {
    const k = assetUnit(i.asset);
    const cur = m.get(k);
    m.set(k, { asset: i.asset, amount: (cur?.amount ?? 0n) + i.amount });
  }
  return [...m.values()].filter((x) => x.amount > 0n).sort((a, b) => (a.asset.ticker === "ADA" ? -1 : b.asset.ticker === "ADA" ? 1 : 0));
}

function StreamRow({ s, me, now, onClaim, busy }: { s: Stream; me: string; now: number; onClaim: () => void; busy: boolean }) {
  const incoming = samePaymentKey(s.beneficiary, me);
  const claimable = claimableAt(s, now);
  const phase = streamPhase(s, now);
  const nav = useNavigate();
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(200px, 1fr) minmax(0, 1.5fr) 290px" }, gap: { xs: 1.5, md: 3 }, alignItems: "center", py: 2.25, borderBottom: 1, borderColor: "divider" }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography component={RouterLink} to={`/stream/${s.id}`} sx={{ fontWeight: 700, color: "inherit", textDecoration: "none", "&:hover": { color: "primary.main" } }}>
          {s.label || (incoming ? "Incoming stream" : "Outgoing stream")}
        </Typography>
        <Box sx={{ fontSize: ".82rem", color: "text.secondary", display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
          {incoming ? "from" : "to"} <AddressText address={incoming ? s.payer : s.beneficiary} head={10} tail={4} />
        </Box>
      </Box>
      <Box>
        <SlotMeter stream={s} now={now} compact />
        <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.75, fontSize: ".78rem", color: "text.secondary" }}>
          <span>{PHASE_LABEL[phase]}{phase === "cliff" && s.cliff ? `, unlocks ${relTime(s.cliff, now)}` : ""}</span>
          <span>
            <Amount value={s.claimed} asset={s.asset} weight={500} maxFraction={2} /> of <Amount value={s.total} asset={s.asset} weight={500} maxFraction={2} />
          </span>
        </Box>
      </Box>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", justifyContent: { md: "flex-end" } }}>
        {incoming ? (
          <>
            <Box sx={{ textAlign: "right" }}>
              <Amount value={claimable} asset={s.asset} maxFraction={s.asset.decimals > 2 ? 4 : undefined} />
              <Typography variant="body2" color="text.secondary" sx={{ fontSize: ".74rem" }}>claimable</Typography>
            </Box>
            <Button variant="contained" color="secondary" disabled={claimable <= 0n || busy} onClick={onClaim}>Claim</Button>
          </>
        ) : (
          <Button variant="outlined" onClick={() => nav(`/stream/${s.id}`)}>Manage</Button>
        )}
      </Stack>
    </Box>
  );
}

function EscrowRow({ e, me }: { e: Escrow; me: string }) {
  const client = samePaymentKey(e.client, me);
  const released = e.milestones.filter((m) => m.released);
  const next = e.milestones.findIndex((m) => !m.released);
  const total = e.milestones.reduce((a, m) => a + m.amount, 0n);
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(200px, 1fr) minmax(0, 1.5fr) 290px" }, gap: { xs: 1.5, md: 3 }, alignItems: "center", py: 2.25, borderBottom: 1, borderColor: "divider" }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography component={RouterLink} to={`/escrow/${e.id}`} sx={{ fontWeight: 700, color: "inherit", textDecoration: "none", "&:hover": { color: "primary.main" } }}>{e.label || "Milestone escrow"}</Typography>
        <Box sx={{ fontSize: ".82rem", color: "text.secondary", display: "flex", alignItems: "center", gap: 0.5 }}>
          {client ? "to" : "from"} <AddressText address={client ? e.payees[0]!.address : e.client} head={10} tail={4} />
        </Box>
      </Box>
      <Box>
        <SegmentBar
          segments={e.milestones.map((m, i) => ({ value: m.amount, color: m.released ? palette.claimed : i === next ? palette.action : palette.locked, label: `${m.title}: ${m.released ? "released" : "locked"}` }))}
        />
        <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.75, fontSize: ".78rem", color: "text.secondary" }}>
          <span>{released.length} of {e.milestones.length} milestones released{e.pendingCancel ? " · cancellation pending" : ""}</span>
          <Amount value={total} asset={e.asset} weight={500} maxFraction={2} />
        </Box>
      </Box>
      <Stack direction="row" sx={{ justifyContent: { md: "flex-end" } }}>
        <Button variant={client && next >= 0 ? "contained" : "outlined"} component={RouterLink} to={`/escrow/${e.id}`}>
          {client && next >= 0 ? "Review milestone" : "View"}
        </Button>
      </Stack>
    </Box>
  );
}

function CampaignRow({ c, now }: { c: Campaign; now: number }) {
  const open = now < c.deadline;
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(200px, 1fr) minmax(0, 1.5fr) 290px" }, gap: { xs: 1.5, md: 3 }, alignItems: "center", py: 2.25, borderBottom: 1, borderColor: "divider" }}>
      <Box>
        <Typography component={RouterLink} to={`/c/${c.id}`} sx={{ fontWeight: 700, color: "inherit", textDecoration: "none", "&:hover": { color: "primary.main" } }}>{c.title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ fontSize: ".82rem" }}>
          {open ? `Closes ${relTime(c.deadline, now)}` : "Deadline passed: reclaim the rest"}
        </Typography>
      </Box>
      <Box>
        <SegmentBar segments={[{ value: c.allocated, color: palette.flow, label: "allocated" }, { value: c.remaining, color: palette.locked, label: "remaining" }]} />
        <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.75, fontSize: ".78rem", color: "text.secondary" }}>
          <span><Amount value={c.allocated} asset={c.asset} weight={500} maxFraction={0} /> paid out</span>
          <span><Amount value={c.remaining} asset={c.asset} weight={500} maxFraction={0} /> left</span>
        </Box>
      </Box>
      <Stack direction="row" sx={{ justifyContent: { md: "flex-end" } }}>
        <Button variant="outlined" component={RouterLink} to={`/c/${c.id}`}>{open ? "Review submissions" : "Reclaim"}</Button>
      </Stack>
    </Box>
  );
}

export function Dashboard({ onConnect }: { onConnect: () => void }) {
  const { wallet } = useWallet();
  const now = useNow();
  const [tab, setTab] = useState(0);
  const { run, busy } = useTx();
  const { data, error, loading, refresh } = useLoad(() => (wallet ? runtime.service.listMine(wallet.address) : Promise.resolve(null)), [wallet?.address]);

  if (!wallet) return <Welcome onConnect={onConnect} />;

  const me = wallet.address;
  const incoming = data?.streams.filter((s) => samePaymentKey(s.beneficiary, me)) ?? [];
  const outgoing = data?.streams.filter((s) => samePaymentKey(s.payer, me)) ?? [];
  const claimable = sumByAsset(incoming.map((s) => ({ asset: s.asset, amount: claimableAt(s, now) })));
  const lockedForYou = sumByAsset([
    ...incoming.map((s) => ({ asset: s.asset, amount: s.total - s.claimed - claimableAt(s, now) })),
    ...(data?.escrows ?? []).filter((e) => !samePaymentKey(e.client, me)).flatMap((e) => e.milestones.filter((m) => !m.released).map((m) => ({ asset: e.asset, amount: m.amount }))),
  ]);
  const payingOut = sumByAsset([
    ...outgoing.map((s) => ({ asset: s.asset, amount: s.total - s.claimed })),
    ...(data?.escrows ?? []).filter((e) => samePaymentKey(e.client, me)).flatMap((e) => e.milestones.filter((m) => !m.released).map((m) => ({ asset: e.asset, amount: m.amount }))),
    ...(data?.campaigns ?? []).map((c) => ({ asset: c.asset, amount: c.remaining })),
  ]);

  const claim = (s: Stream) =>
    run({
      prepare: (w) => runtime.service.claim(w, s, claimableAt(s, Date.now())),
      confirmLabel: "Claim",
      doneTitle: "Claimed",
      onDone: () => refresh(),
    });

  const lists = [
    { label: "Streams", count: (data?.streams.length ?? 0) },
    { label: "Escrows", count: data?.escrows.length ?? 0 },
    { label: "Campaigns", count: data?.campaigns.length ?? 0 },
  ];

  return (
    <Box>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.4fr 1fr 1fr" }, gap: { xs: 3, md: 5 }, mb: 5, alignItems: "start" }}>
        <Box>
          <Typography color="text.secondary" sx={{ fontWeight: 600 }}>Claimable now</Typography>
          {loading && !data ? (
            <Skeleton width={260} height={64} />
          ) : claimable.length === 0 ? (
            <Typography className="ss-mono" sx={{ fontSize: { xs: "2.2rem", md: "3rem" }, fontWeight: 600, lineHeight: 1.1, color: "text.disabled" }}>0</Typography>
          ) : (
            claimable.map((c, i) => (
              <Typography key={assetUnit(c.asset)} className="ss-mono ss-tabular" sx={{ fontSize: i === 0 ? { xs: "2.2rem", md: "3rem" } : "1.3rem", fontWeight: 600, lineHeight: 1.15, color: palette.flow }} aria-live="off">
                {formatAmount(c.amount, c.asset.decimals, { maxFraction: c.asset.decimals })}
                <Box component="span" sx={{ fontSize: ".45em", color: "text.secondary", ml: 1 }}>{c.asset.ticker}</Box>
              </Typography>
            ))
          )}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Grows every slot (one second) while your streams vest.</Typography>
        </Box>
        <Box>
          <Typography color="text.secondary" sx={{ fontWeight: 600 }}>Still locked for you</Typography>
          {lockedForYou.length ? lockedForYou.map((x) => <Box key={assetUnit(x.asset)} sx={{ fontSize: "1.25rem" }}><Amount value={x.amount} asset={x.asset} maxFraction={2} /></Box>) : <Typography className="ss-mono" sx={{ fontSize: "1.25rem", color: "text.disabled" }}>0</Typography>}
        </Box>
        <Box>
          <Typography color="text.secondary" sx={{ fontWeight: 600 }}>You're paying out</Typography>
          {payingOut.length ? payingOut.map((x) => <Box key={assetUnit(x.asset)} sx={{ fontSize: "1.25rem" }}><Amount value={x.amount} asset={x.asset} maxFraction={2} /></Box>) : <Typography className="ss-mono" sx={{ fontSize: "1.25rem", color: "text.disabled" }}>0</Typography>}
        </Box>
      </Box>

      {error ? (
        <Alert severity="error" action={<Button color="inherit" onClick={refresh}>Retry</Button>}>
          Couldn't load your positions from the chain. {error instanceof Error ? error.message.slice(0, 160) : ""}
        </Alert>
      ) : null}

      <Box sx={{ borderBottom: 1, borderColor: "divider", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 2 }}>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Your positions" variant="scrollable" scrollButtons={false} sx={{ minWidth: 0 }}>
          {lists.map((l) => (
            <Tab key={l.label} sx={{ fontWeight: 650, minWidth: 0, px: { xs: 1.5, sm: 2 } }} label={<Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>{l.label}<Chip size="small" label={l.count} sx={{ height: 20, fontSize: ".72rem" }} /></Box>} />
          ))}
        </Tabs>
        <Button size="small" onClick={refresh} disabled={loading} sx={{ flexShrink: 0, display: { xs: "none", sm: "inline-flex" } }}>Refresh</Button>
      </Box>

      {loading && !data ? (
        <Stack spacing={1} sx={{ mt: 2 }}>{[0, 1, 2].map((i) => <Skeleton key={i} height={72} />)}</Stack>
      ) : tab === 0 ? (
        data?.streams.length ? (
          [...incoming, ...outgoing].map((s) => <StreamRow key={s.id} s={s} me={me} now={now} busy={busy} onClaim={() => claim(s)} />)
        ) : (
          <Box sx={{ mt: 3 }}><Empty title="No streams yet" action={<Button variant="contained" component={RouterLink} to="/new/stream">Create a stream</Button>}>Streams pay a beneficiary a little every slot, from a start date to an end date.</Empty></Box>
        )
      ) : tab === 1 ? (
        data?.escrows.length ? (
          data.escrows.map((e) => <EscrowRow key={e.id} e={e} me={me} />)
        ) : (
          <Box sx={{ mt: 3 }}><Empty title="No escrows yet" action={<Button variant="contained" component={RouterLink} to="/new/escrow">Create an escrow</Button>}>Lock a project's fee and release it milestone by milestone as work is delivered.</Empty></Box>
        )
      ) : data?.campaigns.length ? (
        data.campaigns.map((c) => <CampaignRow key={c.id} c={c} now={now} />)
      ) : (
        <Box sx={{ mt: 3 }}><Empty title="You aren't running a campaign" action={<Button variant="contained" component={RouterLink} to="/new/campaign">Start a campaign</Button>}>Fund a pool, share the campaign link, and pay clippers for verified views.</Empty></Box>
      )}
    </Box>
  );
}
