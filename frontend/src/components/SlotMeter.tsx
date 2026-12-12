import { Box, Typography } from "@mui/material";
import type { Stream } from "../domain/types";
import { meterFractions } from "../domain/vesting";

// The signature element: a stream drawn as discrete slots. Each tick is a
// slice of the schedule; grey ticks are claimed, teal ticks are claimable
// now, pale ticks are still locked, amber marks the cliff. The edge tick
// blinks once per slot while value is unlocking.

type Props = { stream: Pick<Stream, "total" | "start" | "cliff" | "end" | "claimed">; now: number; ticks?: number; compact?: boolean; label?: string };

export function SlotMeter({ stream, now, ticks = 48, compact, label }: Props) {
  const f = meterFractions(stream, now);
  const cliffTick = f.cliff === null ? -1 : Math.min(ticks - 1, Math.floor(f.cliff * ticks));
  const claimedEnd = f.claimed * ticks;
  const claimableEnd = (f.claimed + f.claimable) * ticks;
  const unlocking = f.time > 0 && f.time < 1 && (f.cliff === null || f.time >= f.cliff);
  const edge = Math.ceil(claimableEnd) - 1;

  return (
    <Box
      role="img"
      aria-label={label ?? `${Math.round(f.claimed * 100)}% claimed, ${Math.round(f.claimable * 100)}% claimable now, the rest still locked`}
      className={`ss-meter${compact ? " ss-meter--compact" : ""}`}
      sx={{ gridTemplateColumns: `repeat(${ticks}, 1fr)` }}
    >
      {Array.from({ length: ticks }, (_, i) => {
        const mid = i + 0.5;
        let cls = "ss-meter__tick";
        if (mid <= claimedEnd) cls += " ss-meter__tick--claimed";
        else if (mid <= claimableEnd) cls += " ss-meter__tick--claimable";
        else if (i === cliffTick) cls += " ss-meter__tick--cliff";
        if (unlocking && i === edge && mid > claimedEnd) cls += " ss-meter__tick--edge";
        return <span key={i} className={cls} />;
      })}
    </Box>
  );
}

export function MeterLegend({ cliff }: { cliff?: boolean }) {
  return (
    <Typography component="div" className="ss-legend" sx={{ mt: 1 }}>
      <span><i style={{ background: "var(--ss-claimed)" }} />Claimed</span>
      <span><i style={{ background: "var(--ss-flow)" }} />Claimable now</span>
      <span><i style={{ background: "var(--ss-locked)" }} />Locked</span>
      {cliff && <span><i style={{ background: "var(--ss-cliff-soft)", boxShadow: "inset 0 0 0 1.5px var(--ss-cliff)" }} />Cliff</span>}
    </Typography>
  );
}

/** Pool / milestone bar: proportional segments. */
export function SegmentBar({ segments, height = 10 }: { segments: { value: bigint; color: string; label: string }[]; height?: number }) {
  const total = segments.reduce((a, s) => a + s.value, 0n) || 1n;
  return (
    <Box sx={{ display: "flex", gap: "3px", height, borderRadius: 1 }} role="img" aria-label={segments.map((s) => s.label).join(", ")}>
      {segments
        .filter((s) => s.value > 0n)
        .map((s, i) => (
          <Box key={i} title={s.label} sx={{ flex: `${Number((s.value * 10000n) / total)} 1 0`, background: s.color, borderRadius: "3px", minWidth: 4 }} />
        ))}
    </Box>
  );
}
