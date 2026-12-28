import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { btnSm, cx, EmptyState } from "@/features/review/components/primitives";
import { IntervalPlot, type IntervalRow } from "@/features/lab/components";
import { ChartFrame, ChartTooltip } from "@/components/viz/chartKit";
import { fmtInt, fmtNum, fmtPct, isFiniteNum, niceScale, paddedDomain } from "@/lib/viz/format";
import { SEMANTIC } from "@/lib/viz/tokens";
import { WORKSPACE_CHART, WORKSPACE_SERIES } from "@/features/workspace/tokens";
import { workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import type { IncrementalStrategy, IncrementalValue, PairedComparison } from "../api";
import { useWorkspace } from "../BacktestWorkspace";
import { findingActionLink } from "../findingActions";
import { assetBenchmark } from "../pilot/analysisPresentation";
import { fmtDrawdown, fmtSignedPct, metricValue } from "../ui";
import { pairedHeadline } from "../verdict";

const VERDICT_TONE: Record<IncrementalValue["verdict"]["id"], string> = {
  edge: SEMANTIC.positive,
  inconclusive: SEMANTIC.warning,
  no_edge: SEMANTIC.negative,
  invalid: "rgba(255,255,255,0.45)",
};

type MetricId = "return" | "drawdown" | "sharpe";
type Row = { key: string; name: string; note?: string; s: IncrementalStrategy | null; range?: [number | null, number | null] };

const METRICS: { id: MetricId; label: string }[] = [
  { id: "return", label: "Return" },
  { id: "drawdown", label: "Max drawdown" },
  { id: "sharpe", label: "Sharpe" },
];

function metricOf(row: Row, metric: MetricId): number | null {
  if (!row.s) return null;
  if (metric === "return") return isFiniteNum(row.s.total_return) ? row.s.total_return : null;
  if (metric === "sharpe") return isFiniteNum(row.s.sharpe) ? row.s.sharpe : null;
  if (!isFiniteNum(row.s.max_drawdown)) return null;
  return -Math.abs(row.s.max_drawdown);
}

function formatMetric(metric: MetricId, value: number | null): string {
  if (value == null) return "—";
  if (metric === "return") return fmtSignedPct(value);
  if (metric === "drawdown") return fmtDrawdown(value);
  return value.toFixed(2);
}

export default function BaselinesTab() {
  const { summary, runId } = useWorkspace();
  const inc = summary.incremental;
  const [metric, setMetric] = useState<MetricId>("return");
  if (!inc) {
    return (
      <EmptyState
        title="No baseline comparison for this run"
        body="This backtest was created before Convolve compared every run with no-model baselines. Run it again to see whether the CNN adds value over trading the same setups without it."
      />
    );
  }
  const tone = VERDICT_TONE[inc.verdict.id] ?? VERDICT_TONE.invalid;
  const headline = inc.verdict.id === "invalid" ? null : pairedHeadline(inc, summary.evaluation_class === "independent_test");
  const trainerRunId = summary.model.trainer_run_id ?? summary.model.training_run_id ?? null;
  const ctx = { runId, trainerRunId, modelId: summary.model.model_id ?? null, datasetId: summary.dataset.dataset_id ?? null };
  const next =
    inc.verdict.id === "edge"
      ? findingActionLink({ kind: "new_test_set", label: "Confirm on a new, later test set" }, ctx)
      : inc.verdict.id === "invalid"
        ? null
        : findingActionLink({ kind: "improve", label: "Improve the model" }, ctx) ?? findingActionLink({ kind: "analyze", label: "Analyze what the model attends to" }, ctx);

  const re = inc.random_entry;
  const asset = assetBenchmark(summary);
  const exposure = summary.benchmarks.benchmarks.exposure_matched;
  const rows: Row[] = [
    { key: "cnn", name: "CNN strategy", note: `${fmtInt(inc.candidates.cnn)} of ${fmtInt(inc.candidates.eligible)} charts above the threshold`, s: inc.cnn },
    { key: "ae", name: "Every eligible chart", note: "Same setups, no model filter", s: inc.always_eligible ?? null },
    {
      key: "re",
      name: "Random entry (median)",
      note: re ? `${re.draws} seeded draws of the same size; range is the 5th–95th percentile` : undefined,
      s: re ? { total_return: re.median_total_return, executed_trades: re.median_executed_trades ?? undefined } : null,
      range: re ? [re.p05_total_return, re.p95_total_return] : undefined,
    },
    {
      key: "pa",
      name: "Exposure-matched passive",
      note: inc.passive?.label,
      s: inc.passive
        ? {
            total_return: inc.passive.total_return,
            sharpe: metricValue(exposure?.sharpe),
            max_drawdown: metricValue(exposure?.max_drawdown),
          }
        : null,
    },
    ...(asset
      ? [
          {
            key: "bh",
            name: asset.bench.label,
            note: "Underlying buy-and-hold, not a no-model trade filter",
            s: {
              total_return: metricValue(asset.bench.total_return),
              sharpe: metricValue(asset.bench.sharpe),
              max_drawdown: metricValue(asset.bench.max_drawdown),
            },
          } satisfies Row,
        ]
      : []),
  ];

  const chartRows = rows.map((row) => ({
    key: row.key,
    name: row.name,
    value: metricOf(row, metric),
  }));
  const plotted = chartRows.map((row) => row.value).filter(isFiniteNum);
  const scale = plotted.length ? niceScale(paddedDomain([...plotted, 0])) : undefined;

  const paired: IntervalRow[] = [
    pairedRow("ae", "CNN − every eligible chart", inc.paired?.always_eligible),
    pairedRow("pa", "CNN − exposure-matched passive", inc.paired?.passive),
  ].filter((r): r is IntervalRow => r !== null);
  const domain = span(paired);

  const randomInterval: IntervalRow[] =
    re && (isFiniteNum(re.p05_total_return) || isFiniteNum(re.median_total_return) || isFiniteNum(re.p95_total_return))
      ? [
          {
            key: "random",
            label: "Random selection",
            mean: re.median_total_return,
            lo: re.p05_total_return,
            hi: re.p95_total_return,
            note: `${re.draws} draws · 5th–95th percentile`,
          },
          {
            key: "cnn-mark",
            label: "CNN strategy",
            mean: inc.cnn.total_return,
            lo: null,
            hi: null,
            color: WORKSPACE_SERIES.validation,
          },
        ]
      : [];
  const randomDomain = span(randomInterval);

  return (
    <div className="space-y-4" data-help="bt-baselines">
      <section className={`${workspaceSurface} p-4`} style={{ borderLeft: `2px solid ${tone}` }}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-[11.5px] uppercase tracking-wide" style={{ color: tone }}>Did the CNN add incremental value?</p>
            <h3 className="mt-1 text-[17px] font-medium text-white">{inc.verdict.label}</h3>
          </div>
          <WorkspaceInfo label="What this comparison tests">
            <p>This tab compares the CNN with trading the same setups without the model, random selections of the same size, and an exposure-matched passive mix.</p>
            <p className="mt-2">Beating the underlying buy-and-hold is a different question. That comparison is shown here as context, and it is not the incremental-value verdict.</p>
          </WorkspaceInfo>
        </div>
        {headline ? (
          <p
            className="mt-2 text-[14px] font-medium leading-relaxed"
            style={{ color: headline.tone === "negative" ? SEMANTIC.negative : headline.tone === "positive" ? SEMANTIC.positive : "rgba(255,255,255,0.8)" }}
          >
            {headline.text}
          </p>
        ) : null}
        <ul className="mt-2 space-y-1 text-[13px] leading-relaxed text-white/70">
          {inc.verdict.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        {summary.evaluation_class !== "independent_test" ? (
          <p className="mt-2 text-[12.5px] text-white/45">
            This run is not an independent test, so the verdict on an edge is capped at inconclusive. Underperformance is still reported: a model that loses on
            data it may have seen will not do better on new data.
          </p>
        ) : null}
        {next ? (
          <Link to={next.to} className={cx(btnSm, "mt-3 inline-flex items-center gap-1.5")}>
            {next.label}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        ) : null}
      </section>

      <section className={`${workspaceSurface} p-3`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[13px] font-medium text-[#FAFAFA]">Recorded comparison</h2>
            <WorkspaceInfo label="Comparison chart">
              <p>{inc.same_as_cnn}</p>
              <p className="mt-2">Bars use a signed scale with a zero baseline. Drawdown is plotted as a decline. Missing recorded values are omitted rather than drawn as zero.</p>
            </WorkspaceInfo>
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Comparison metric">
            {METRICS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={metric === item.id}
                onClick={() => setMetric(item.id)}
                className={cx(
                  "rounded-full border px-2.5 py-1 text-[12.5px]",
                  metric === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55 hover:text-[#FAFAFA]",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        {plotted.length ? (
          <div className="h-[18rem]">
            <ChartFrame fill className="h-full" title={`${METRICS.find((item) => item.id === metric)?.label} comparison`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartRows} margin={{ top: 8, right: 12, bottom: 28, left: 4 }}>
                  <CartesianGrid stroke={WORKSPACE_CHART.grid} vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: WORKSPACE_CHART.tick, fontSize: 11 }} tickLine={false} axisLine={{ stroke: WORKSPACE_CHART.axis }} interval={0} angle={-18} textAnchor="end" height={48} />
                  <YAxis
                    width={64}
                    tick={{ fill: WORKSPACE_CHART.tick, fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    domain={scale?.domain ?? ["auto", "auto"]}
                    ticks={scale?.ticks}
                    tickFormatter={(v: number) => formatMetric(metric, v)}
                  />
                  <ReferenceLine y={0} stroke={WORKSPACE_SERIES.zero} />
                  <Tooltip content={<ChartTooltip format={(v) => formatMetric(metric, typeof v === "number" ? v : null)} />} />
                  <Bar dataKey="value" name={METRICS.find((item) => item.id === metric)?.label} isAnimationActive={false}>
                    {chartRows.map((row) => (
                      <Cell
                        key={row.key}
                        fill={
                          row.value == null
                            ? "transparent"
                            : row.key === "cnn"
                              ? WORKSPACE_SERIES.validation
                              : row.value < 0
                                ? SEMANTIC.negative
                                : "rgba(255,255,255,0.62)"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </ChartFrame>
          </div>
        ) : (
          <p className="text-[13px] text-white/45">No recorded {metric === "return" ? "return" : metric === "drawdown" ? "drawdown" : "Sharpe"} values are available for this comparison.</p>
        )}
        {metric !== "return" ? (
          <p className="mt-2 text-[12px] text-white/45">
            Random-selection {metric === "drawdown" ? "drawdown" : "Sharpe"} was not stored. Only the recorded return distribution is available for that baseline.
          </p>
        ) : null}
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className={`${workspaceSurface} p-3`}>
          <div className="mb-2 flex items-center gap-1.5">
            <h2 className="text-[13px] font-medium text-[#FAFAFA]">Paired incremental difference</h2>
            <WorkspaceInfo label="Paired bootstrap">
              <p>Circular moving-block bootstrap of the per-bar return difference on the dates both strategies share. An interval that crosses zero means the difference is not established.</p>
            </WorkspaceInfo>
          </div>
          {paired.length ? (
            <IntervalPlot rows={paired} domain={domain} reference={0} referenceLabel="no difference" format={(v) => fmtSignedPct(v, 1)} />
          ) : (
            <p className="text-[13px] text-white/40">Not enough shared dates to compare.</p>
          )}
          {inc.paired?.always_eligible ? (
            <p className="mt-2 text-[12px] text-white/45">
              {fmtInt(inc.paired.always_eligible.n_periods)} periods, block length {inc.paired.always_eligible.block_length}, {fmtInt(inc.paired.always_eligible.n_boot)} resamples
            </p>
          ) : null}
        </section>

        <section className={`${workspaceSurface} p-3`}>
          <div className="mb-2 flex items-center gap-1.5">
            <h2 className="text-[13px] font-medium text-[#FAFAFA]">Random selection</h2>
            <WorkspaceInfo label="Random baseline">
              <p>The stored random baseline keeps the median and the 5th–95th percentile of seeded draws. Individual draw results were not persisted, so the plot is an interval, not a reconstructed distribution.</p>
            </WorkspaceInfo>
          </div>
          {randomInterval.length ? (
            <>
              <IntervalPlot rows={randomInterval} domain={randomDomain} reference={0} referenceLabel="zero return" format={(v) => fmtSignedPct(v, 1)} />
              {re && isFiniteNum(re.cnn_percentile) ? (
                <p className="mt-2 text-[13px] text-white/60">
                  The CNN beats {fmtPct(re.cnn_percentile, 0)} of random selections of the same size
                  {isFiniteNum(re.p_random_ge_cnn) ? ` (estimated chance that random selection does at least as well: ${fmtPct(re.p_random_ge_cnn, 0)})` : ""}.
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-[13px] text-white/40">Random-selection bounds were not recorded for this run.</p>
          )}
        </section>
      </div>

      <details className={`${workspaceSurface} px-4 py-3`}>
        <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/75">Comparison table</summary>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead>
              <tr className="border-b border-white/[0.08] text-left text-[12px] text-white/45">
                <th className="py-2 pr-3 font-normal">Strategy</th>
                <th className="py-2 pr-3 text-right font-normal">Total return</th>
                <th className="py-2 pr-3 text-right font-normal">Sharpe</th>
                <th className="py-2 pr-3 text-right font-normal">Max drawdown</th>
                <th className="py-2 pr-3 text-right font-normal">Per trade (net)</th>
                <th className="py-2 text-right font-normal">Trades</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={cx("border-b border-white/[0.05] align-top", r.key === "cnn" && "text-white")}>
                  <td className="py-2.5 pr-3">
                    <p className={r.key === "cnn" ? "font-medium" : "text-white/80"}>{r.name}</p>
                    {r.note ? <p className="mt-0.5 text-[12px] text-white/40">{r.note}</p> : null}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-digits tabular-nums text-white/85">
                    {r.s ? fmtSignedPct(r.s.total_return) : "—"}
                    {r.range ? (
                      <span className="block text-[11.5px] text-white/40">
                        {fmtSignedPct(r.range[0])} to {fmtSignedPct(r.range[1])}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-digits tabular-nums text-white/70">{fmtNum(r.s?.sharpe, 2)}</td>
                  <td className="py-2.5 pr-3 text-right font-digits tabular-nums text-white/70">{fmtDrawdown(r.s?.max_drawdown)}</td>
                  <td className="py-2.5 pr-3 text-right font-digits tabular-nums text-white/70">{fmtSignedPct(r.s?.expectancy_return, 3)}</td>
                  <td className="py-2.5 text-right font-digits tabular-nums text-white/70">{fmtInt(r.s?.executed_trades)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <section className={`${workspaceSurface} p-3`}>
        <h2 className="text-[13px] font-medium text-[#FAFAFA]">By year</h2>
        {isFiniteNum(inc.years_cnn_ahead) && inc.by_year?.length ? (
          <p className="mt-1 text-[12.5px] text-white/50">The CNN was ahead of every eligible chart in {inc.years_cnn_ahead} of {inc.by_year.length} years.</p>
        ) : null}
        {inc.by_year?.length ? (
          <table className="mt-2 w-full text-[13px]">
            <thead>
              <tr className="border-b border-white/[0.08] text-left text-[12px] text-white/45">
                <th className="py-2 pr-3 font-normal">Year</th>
                <th className="py-2 pr-3 text-right font-normal">CNN</th>
                <th className="py-2 pr-3 text-right font-normal">Every eligible</th>
                <th className="py-2 text-right font-normal">Difference</th>
              </tr>
            </thead>
            <tbody>
              {inc.by_year.map((y) => (
                <tr key={y.year} className="border-b border-white/[0.05]">
                  <td className="py-2 pr-3 font-digits text-white/80">{y.year}</td>
                  <td className="py-2 pr-3 text-right font-digits tabular-nums text-white/70">{fmtSignedPct(y.cnn)}</td>
                  <td className="py-2 pr-3 text-right font-digits tabular-nums text-white/70">{fmtSignedPct(y.always_eligible)}</td>
                  <td
                    className="py-2 text-right font-digits tabular-nums"
                    style={{ color: !isFiniteNum(y.diff) || y.diff === 0 ? undefined : y.diff > 0 ? SEMANTIC.positive : SEMANTIC.negative }}
                  >
                    {fmtSignedPct(y.diff)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-2 text-[13px] text-white/40">No yearly breakdown.</p>
        )}
      </section>

      <details className="rounded-xl border border-white/[0.06] px-4 py-3 text-[12.5px] text-white/50">
        <summary className="cursor-pointer text-white/65">How the baselines are built</summary>
        <p className="mt-2 whitespace-pre-line leading-relaxed">{inc.method}</p>
      </details>
    </div>
  );
}

function pairedRow(key: string, label: string, p: PairedComparison | undefined): IntervalRow | null {
  if (!p || !isFiniteNum(p.mean_diff_annualized)) return null;
  return {
    key,
    label,
    mean: p.mean_diff_annualized,
    lo: p.ci95_annualized?.[0] ?? null,
    hi: p.ci95_annualized?.[1] ?? null,
    note: isFiniteNum(p.p_diff_le_0) ? `P(diff ≤ 0) ${fmtPct(p.p_diff_le_0, 0)}` : undefined,
  };
}

function span(rows: IntervalRow[]): [number, number] | null {
  const v = rows.flatMap((x) => [x.lo, x.hi, x.mean]).filter(isFiniteNum);
  if (!v.length) return null;
  const lo = Math.min(0, ...v),
    hi = Math.max(0, ...v),
    pad = (hi - lo) * 0.1 || 0.01;
  return [lo - pad, hi + pad];
}
