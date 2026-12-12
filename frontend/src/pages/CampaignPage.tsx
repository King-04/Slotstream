import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Box, Button, Chip, Skeleton, Stack, TextField, Typography } from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import { InputNumber, Table, Tag, type TableColumnsType } from "antd";
import { runtime } from "../services";
import { useLoad } from "../hooks/useLoad";
import { useNow } from "../hooks/useNow";
import { useTx } from "../hooks/useTx";
import { useWallet } from "../wallet/WalletContext";
import type { Campaign, Submission } from "../domain/types";
import { allocationFor, planBatch } from "../domain/campaign";
import { checkAddress, pkhOf, samePaymentKey } from "../lib/address";
import { checkLink } from "../lib/links";
import { parseAmount } from "../lib/amounts";
import { config } from "../config/env";
import { showError, showInfo } from "../lib/alerts";
import { Amount } from "../components/Amount";
import { AddressText } from "../components/AddressText";
import { SafeLink } from "../components/SafeLink";
import { SegmentBar } from "../components/SlotMeter";
import { Empty, Fact, Panel } from "../components/Section";
import { AddressField, AmountField } from "../components/Fields";
import { palette } from "../theme";
import { relTime } from "./Dashboard";

const STATUS_TAG: Record<Submission["status"], { color: string; label: string }> = {
  pending: { color: "gold", label: "Needs views" },
  verified: { color: "blue", label: "Ready to pay" },
  approved: { color: "green", label: "Paid" },
  rejected: { color: "default", label: "Rejected" },
};

function SubmitForm({ c, onSubmitted }: { c: Campaign; onSubmitted: () => void }) {
  const { wallet } = useWallet();
  const [link, setLink] = useState("");
  const [address, setAddress] = useState("");
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (wallet && !address) setAddress(wallet.address);
  }, [wallet, address]);
  const linkChk = link || touched ? checkLink(link) : null;
  const addrOk = checkAddress(address, config.network).ok;

  const send = async () => {
    setTouched(true);
    if (!linkChk?.ok || !addrOk || sending) return;
    setSending(true);
    try {
      await runtime.submissions.submit(c.id, linkChk.url.toString(), address);
      setLink("");
      setTouched(false);
      onSubmitted();
      await showInfo("Submitted", "The campaign owner will check your post's views and approve a payout. Payouts appear on your dashboard.");
    } catch (e) {
      await showError("Couldn't submit", e);
    } finally {
      setSending(false);
    }
  };

  return (
    <Panel>
      <Typography variant="h4" component="h2">Submit your post</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Paste the public link to your clip or post. You'll be paid at the address below once the owner verifies it.</Typography>
      <Stack spacing={2.5} sx={{ mt: 2.5 }}>
        <TextField label="Link to your post" value={link} onChange={(e) => setLink(e.target.value.slice(0, 2048))} placeholder="https://www.tiktok.com/@you/video/…" error={!!linkChk && !linkChk.ok} helperText={linkChk && !linkChk.ok ? linkChk.error : "YouTube, TikTok, X, Twitch or Instagram. https links only."} slotProps={{ htmlInput: { spellCheck: false, inputMode: "url" } }} />
        <AddressField label="Your payout address" value={address} onChange={setAddress} touched={touched} helper="Must be a wallet you control: you'll sign to claim vested payouts." />
        <Button variant="contained" size="large" onClick={send} disabled={sending}>{sending ? "Submitting…" : "Submit post"}</Button>
      </Stack>
    </Panel>
  );
}

function OwnerQueue({ c, subs, reload, onPaid }: { c: Campaign; subs: Submission[]; reload: () => void; onPaid: () => void }) {
  const { wallet } = useWallet();
  const { run, busy } = useTx();
  const [views, setViews] = useState<Record<string, number | null>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const open = Date.now() < c.deadline;

  const dirty = Object.entries(views).filter(([id, v]) => v !== null && subs.find((s) => s.id === id)?.views !== v);
  const effectiveViews = (s: Submission) => (views[s.id] !== undefined ? views[s.id]! : s.views);
  const payable = subs.filter((s) => selected.includes(s.id) && s.status === "verified" && !dirty.some(([id]) => id === s.id));
  const plan = useMemo(() => planBatch(c, payable), [c, payable]);

  const saveViews = async () => {
    if (!wallet) return;
    setSaving(true);
    try {
      await runtime.submissions.setViews(wallet, c.id, dirty.map(([id, v]) => ({ id, views: v! })));
      setViews({});
      reload();
    } catch (e) {
      await showError("Couldn't save views", e);
    } finally {
      setSaving(false);
    }
  };

  const reject = async () => {
    if (!wallet) return;
    try {
      await runtime.submissions.reject(wallet, c.id, selected);
      setSelected([]);
      reload();
    } catch (e) {
      await showError("Couldn't reject", e);
    }
  };

  const approve = () =>
    run({
      prepare: (w) => runtime.service.allocate(w, c, plan.lines),
      confirmLabel: "Approve and pay",
      doneTitle: `${plan.lines.length} payout${plan.lines.length === 1 ? "" : "s"} sent`,
      doneText: c.vestDays > 0 ? `Each creator now has a stream vesting over ${c.vestDays} days.` : "Each creator has been paid directly.",
      onDone: async (txHash) => {
        try {
          await runtime.submissions.markPaid(w0(), c.id, plan.lines.map((l) => ({ id: l.submission.id, amount: l.amount })), txHash);
        } catch {
          /* chain is the source of truth; the queue status will catch up */
        }
        setSelected([]);
        onPaid();
      },
    });
  const w0 = () => wallet!;

  const columns: TableColumnsType<Submission> = [
    { title: "Submitted", dataIndex: "submittedAt", width: 120, render: (t: number) => <span style={{ whiteSpace: "nowrap" }}>{relTime(t, Date.now())}</span>, sorter: (a, b) => a.submittedAt - b.submittedAt, defaultSortOrder: "ascend" },
    { title: "Post", dataIndex: "link", render: (l: string) => <SafeLink href={l} /> },
    { title: "Pays to", dataIndex: "payoutAddress", render: (a: string) => <AddressText address={a} head={10} tail={4} /> },
    {
      title: c.rateUnit === "per_post" ? "Views (optional)" : "Verified views",
      width: 150,
      render: (_, s) =>
        s.status === "approved" || s.status === "rejected" ? (
          <span className="ss-mono">{s.views?.toLocaleString() ?? "—"}</span>
        ) : (
          <InputNumber<number>
            min={0}
            max={10_000_000_000}
            precision={0}
            value={effectiveViews(s)}
            onChange={(v) => setViews((m) => ({ ...m, [s.id]: v }))}
            placeholder="Enter"
            aria-label="Verified views"
            style={{ width: 130 }}
          />
        ),
    },
    {
      title: "Payout",
      align: "right",
      render: (_, s) => {
        if (s.allocation) return <Amount value={s.allocation.amount} asset={c.asset} />;
        const a = allocationFor(c, effectiveViews(s));
        return a > 0n ? (
          <Box component="span" sx={{ display: "inline-flex", gap: 0.75, alignItems: "center" }}>
            <Amount value={a} asset={c.asset} />
            {a === c.cap && <Chip size="small" label="cap" sx={{ height: 18, fontSize: ".68rem" }} />}
          </Box>
        ) : (
          <Box component="span" sx={{ color: "text.disabled" }}>—</Box>
        );
      },
    },
    { title: "Status", dataIndex: "status", width: 120, render: (s: Submission["status"]) => <Tag color={STATUS_TAG[s].color}>{STATUS_TAG[s].label}</Tag> },
  ];

  return (
    <Panel pad={2.5}>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: { sm: "center" }, gap: 2, flexDirection: { xs: "column", sm: "row" }, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h2">Review queue</Typography>
          <Typography variant="body2" color="text.secondary">Check each post, enter its views, then pay several creators in one transaction.</Typography>
        </Box>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", "& .MuiButton-root": { whiteSpace: "nowrap" } }}>
          <Button variant="outlined" disabled={!dirty.length || saving} onClick={saveViews}>{saving ? "Saving…" : `Save views${dirty.length ? ` (${dirty.length})` : ""}`}</Button>
          <Button color="error" disabled={!selected.length} onClick={reject}>Reject</Button>
          <Button variant="contained" color="secondary" disabled={!open || busy || plan.lines.length === 0} onClick={approve}>
            Approve {plan.lines.length || ""} payout{plan.lines.length === 1 ? "" : "s"}
          </Button>
        </Stack>
      </Box>
      {plan.deferred.length > 0 && <Alert severity="warning" sx={{ mb: 2 }}>{plan.deferred.length} selected payout{plan.deferred.length === 1 ? "" : "s"} won't fit in this batch (pool balance or the 20-per-transaction limit). Approve them next.</Alert>}
      {dirty.length > 0 && selected.some((id) => dirty.some(([d]) => d === id)) && <Alert severity="info" sx={{ mb: 2 }}>Save views before approving the rows you edited.</Alert>}
      <Table<Submission>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={subs}
        pagination={subs.length > 15 ? { pageSize: 15 } : false}
        scroll={{ x: 820 }}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: (keys) => setSelected(keys as string[]),
          getCheckboxProps: (s) => ({ disabled: s.status === "approved" || s.status === "rejected" }),
        }}
        locale={{ emptyText: "No submissions yet. Share the campaign link with creators." }}
      />
      {plan.lines.length > 0 && (
        <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2, gap: 1, fontSize: ".92rem" }}>
          <span>This batch pays</span>
          <Amount value={plan.total} asset={c.asset} weight={750} />
        </Box>
      )}
    </Panel>
  );
}

function OwnerActions({ c, onDone }: { c: Campaign; onDone: () => void }) {
  const { run, busy } = useTx();
  const nav = useNavigate();
  const [amount, setAmount] = useState("");
  const parsed = amount ? parseAmount(amount, c.asset.decimals) : null;
  const ended = Date.now() >= c.deadline;
  const caps = runtime.service.capabilities;

  return (
    <Panel>
      {ended ? (
        <>
          <Typography variant="h5" component="h2">Reclaim the rest</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>The deadline has passed. Take back the unallocated budget. Payouts already vesting keep vesting.</Typography>
          <Button fullWidth variant="contained" sx={{ mt: 2 }} disabled={busy || c.remaining <= 0n} onClick={() => run({ prepare: (w) => runtime.service.reclaim(w, c), confirmLabel: "Reclaim", doneTitle: "Budget reclaimed", onDone: () => nav("/") })}>
            Reclaim <Box component="span" sx={{ ml: 1 }}><Amount value={c.remaining} asset={c.asset} /></Box>
          </Button>
        </>
      ) : (
        <>
          <Typography variant="h5" component="h2">Top up budget</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{caps.topUp ? "Add funds to the pool. The protocol fee applies to the amount added." : "Top-ups (P1) aren't in the deployed campaign validator yet."}</Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start", mt: 2 }}>
            <AmountField label="Amount" value={amount} onChange={setAmount} asset={c.asset} required={false} error={parsed && !parsed.ok ? parsed.error : null} />
            <Button variant="outlined" sx={{ height: 56, flexShrink: 0 }} disabled={!caps.topUp || busy || !parsed?.ok} onClick={() => parsed?.ok && run({ prepare: (w) => runtime.service.topUp(w, c, parsed.value), confirmLabel: "Top up", doneTitle: "Budget topped up", onDone: () => { setAmount(""); onDone(); } })}>
              Add
            </Button>
          </Stack>
        </>
      )}
    </Panel>
  );
}

export function CampaignPage() {
  const { id = "" } = useParams();
  const { wallet } = useWallet();
  const now = useNow(30_000);
  const { data: c, loading, refresh } = useLoad(() => runtime.service.getCampaign(id), [id]);
  const subs = useLoad(() => runtime.submissions.listSubmissions(id), [id]);
  const [copied, setCopied] = useState(false);

  // A just-created campaign may not be indexed yet: poll briefly.
  useEffect(() => {
    if (loading || c) return;
    const t = window.setTimeout(refresh, 8_000);
    return () => window.clearTimeout(t);
  }, [loading, c, refresh]);

  if (loading && !c) return <Skeleton height={360} />;
  if (!c)
    return (
      <Empty title="Campaign not found yet">
        If it was just created, it appears once the transaction is confirmed (usually within a minute). Otherwise the campaign has ended and its budget was reclaimed.
      </Empty>
    );

  const me = wallet?.address ?? "";
  const isAttestor = !!wallet && pkhOf(c.attestor, config.network) === pkhOf(me, config.network);
  const isOwner = !!wallet && samePaymentKey(c.owner, me);
  const open = now < c.deadline;
  const mine = (subs.data ?? []).filter((s) => wallet && samePaymentKey(s.payoutAddress, me));

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <Box>
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, flexDirection: { xs: "column", sm: "row" }, alignItems: { sm: "flex-start" } }}>
        <Box sx={{ maxWidth: 720 }}>
          <Stack direction="row" spacing={1} sx={{ mb: 1.5 }}>
            <Chip size="small" label={open ? `Open · closes ${relTime(c.deadline, now)}` : "Closed"} sx={{ bgcolor: open ? palette.flowSoft : palette.locked, color: open ? palette.flow : "text.secondary" }} />
            {c.vestDays > 0 && <Chip size="small" variant="outlined" label={`Payouts vest over ${c.vestDays} days`} />}
          </Stack>
          <Typography variant="h2" component="h1">{c.title}</Typography>
          {c.description && <Typography color="text.secondary" sx={{ mt: 1.25, whiteSpace: "pre-line" }}>{c.description}</Typography>}
        </Box>
        <Button variant="outlined" startIcon={<ContentCopyRoundedIcon />} onClick={copyLink} sx={{ flexShrink: 0 }}>{copied ? "Link copied" : "Copy campaign link"}</Button>
      </Box>

      <Panel sx={{ mt: 3.5 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr 1fr", md: "repeat(4, 1fr)" }, gap: 3 }}>
          <Fact label={c.rateUnit === "per_post" ? "Pay per post" : "Pay per 1,000 views"}><Box sx={{ fontSize: "1.3rem" }}><Amount value={c.rate} asset={c.asset} /></Box></Fact>
          <Fact label="Most per payout"><Box sx={{ fontSize: "1.3rem" }}><Amount value={c.cap} asset={c.asset} /></Box></Fact>
          <Fact label="Left in the pool"><Box sx={{ fontSize: "1.3rem", color: palette.flow }}><Amount value={c.remaining} asset={c.asset} /></Box></Fact>
          <Fact label="Deadline">{new Date(c.deadline).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Fact>
        </Box>
        <Box sx={{ mt: 3 }}>
          <SegmentBar segments={[{ value: c.allocated, color: palette.flow, label: "paid out" }, { value: c.remaining, color: palette.locked, label: "left in the pool" }]} />
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            <Amount value={c.allocated} asset={c.asset} weight={600} /> paid to creators so far. Payouts are approved by <AddressText address={c.attestor.startsWith("key ") ? c.owner : c.attestor} head={10} tail={4} />.
          </Typography>
        </Box>
      </Panel>

      {subs.error ? <Alert severity="warning" sx={{ mt: 3 }}>The submissions service isn't reachable right now. On-chain details above are current.</Alert> : null}

      <Box sx={{ mt: 3 }}>
        {isAttestor ? (
          <Stack spacing={3}>
            <OwnerQueue c={c} subs={subs.data ?? []} reload={subs.refresh} onPaid={() => { void refresh(); void subs.refresh(); }} />
            {isOwner && <Box sx={{ maxWidth: 520 }}><OwnerActions c={c} onDone={refresh} /></Box>}
          </Stack>
        ) : (
          <Box sx={{ display: "grid", gridTemplateColumns: { md: "1.2fr 1fr" }, gap: 3, alignItems: "start" }}>
            {open ? <SubmitForm c={c} onSubmitted={subs.refresh} /> : <Alert severity="info">This campaign has closed and no longer accepts posts.</Alert>}
            <Panel>
              <Typography variant="h5" component="h2">Your submissions</Typography>
              {!wallet ? (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Connect your wallet to see the status of posts you've submitted.</Typography>
              ) : mine.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Nothing yet. Submitted posts and their payouts show up here.</Typography>
              ) : (
                <Stack sx={{ mt: 1 }}>
                  {mine.map((s) => (
                    <Box key={s.id} sx={{ py: 1.5, borderBottom: 1, borderColor: "divider", display: "flex", justifyContent: "space-between", gap: 2, alignItems: "center" }}>
                      <Box sx={{ minWidth: 0 }}>
                        <SafeLink href={s.link} />
                        <Typography variant="body2" color="text.secondary">{s.views !== null ? `${s.views.toLocaleString()} views` : "Waiting for review"}</Typography>
                      </Box>
                      {s.allocation ? <Amount value={s.allocation.amount} asset={c.asset} /> : <Tag color={STATUS_TAG[s.status].color}>{STATUS_TAG[s.status].label}</Tag>}
                    </Box>
                  ))}
                </Stack>
              )}
            </Panel>
          </Box>
        )}
      </Box>
    </Box>
  );
}
