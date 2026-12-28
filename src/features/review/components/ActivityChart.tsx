import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ReviewRun } from "@/lib/api";
import { axisProps, ChartTooltip, gridProps, SeriesLegend } from "@/components/viz/chartKit";
import { VIZ } from "@/lib/viz/tokens";
import {
  ACTIVITY_TOOLS,
  buildActivityStats,
  formatComputeTime,
  type ActivityPeriod,
} from "../lib/activity";
import { Chip, cx, surface } from "./primitives";
import { int, pctFrac } from "../lib/format";

/** Differentiated scientific series — mint reserved for the primary tool stack. */
const STACK_FILLS = [
  "#A6ECC8",
  "rgba(250,250,250,0.82)",
  "rgba(196,181,253,0.85)",
  "rgba(250,250,250,0.55)",
  "rgba(103,232,249,0.55)",
  "rgba(250,250,250,0.35)",
  "rgba(250,250,250,0.22)",
];

export function ActivityChart({ runs }: { runs: ReviewRun[] }) {
  const [period, setPeriod] = useState<ActivityPeriod>(30);
  const stats = useMemo(() => buildActivityStats(runs, period), [runs, period]);

  const legend = [
    ...ACTIVITY_TOOLS.map((t, i) => ({ label: t.label, color: STACK_FILLS[i], kind: "area" as const })),
    { label: "Other", color: STACK_FILLS[6], kind: "area" as const },
  ];

  return (
    <section className={cx(surface, "flex w-full flex-col px-3.5 py-3.5 sm:px-4")}>
      <div className="mb-2.5 flex shrink-0 flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-medium text-[#FAFAFA]">Research activity</h2>
          <p className="mt-0.5 text-[12px] text-[#FAFAFA]/55">Daily runs by tool</p>
        </div>
        <div className="flex gap-1.5">
          {([7, 30, 90] as const).map((d) => (
            <Chip key={d} active={period === d} onClick={() => setPeriod(d)}>
              {d}d
            </Chip>
          ))}
        </div>
      </div>

      <div className="mb-3 grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-4">
        <MiniStat label="Initiated" value={int(stats.initiated)} />
        <MiniStat label="Completed" value={int(stats.completed)} />
        <MiniStat label="Compute time" value={formatComputeTime(stats.computeSeconds)} hint="Sum of recorded durations only" />
        <MiniStat
          label="Completion rate"
          value={stats.completionRate == null ? "—" : pctFrac(stats.completionRate, 0)}
        />
      </div>

      {stats.initiated === 0 ? (
        <p className="rounded-lg border border-dashed border-[#2E2E2E] px-3 py-3 text-[12.5px] text-[#FAFAFA]/50">
          No research observations in the selected period.
        </p>
      ) : (
      <>
      <SeriesLegend items={legend} className="mb-2 shrink-0" />
      <div className="relative h-[13rem] w-full min-h-[13rem] shrink-0">
        <div className="absolute inset-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={stats.days} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="18%">
            <CartesianGrid {...gridProps} />
            <XAxis dataKey="label" {...axisProps} minTickGap={period === 7 ? 8 : 28} interval="preserveStartEnd" />
            <YAxis {...axisProps} allowDecimals={false} width={28} />
            <Tooltip
              content={
                <ChartTooltip
                  labelFormat={(l) => {
                    const row = stats.days.find((d) => d.label === String(l));
                    return row ? row.date : String(l);
                  }}
                  format={(v) => (typeof v === "number" ? String(v) : "—")}
                />
              }
              cursor={{ fill: "rgba(255,255,255,0.04)" }}
            />
            {ACTIVITY_TOOLS.map((t, i) => (
              <Bar
                key={t.key}
                dataKey={t.key}
                name={t.label}
                stackId="a"
                fill={STACK_FILLS[i]}
                isAnimationActive={false}
                maxBarSize={18}
              />
            ))}
            <Bar dataKey="other" name="Other" stackId="a" fill={STACK_FILLS[6]} isAnimationActive={false} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
        </div>
      </div>
      {stats.computeSeconds == null && stats.initiated > 0 ? (
        <p className="mt-2 text-[11.5px] text-white/35">Some runs lack recorded duration; compute time only sums available values.</p>
      ) : null}
      </>
      )}
    </section>
  );
}

function MiniStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[11.5px] text-white/40">{label}</div>
      <div className="mt-0.5 font-digits text-[18px] font-semibold tabular-nums text-white">{value}</div>
    </div>
  );
}
