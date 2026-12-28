import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartFrame, ChartLoading, ChartPlaceholder, ChartTooltip, type LegendItem } from "@/components/viz/chartKit";
import { fmtInt, isFiniteNum, niceScale, paddedDomain } from "@/lib/viz/format";
import { WORKSPACE_CHART, WORKSPACE_SERIES } from "@/features/workspace/tokens";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { WarningNote } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";
import { SEMANTIC } from "@/lib/viz/tokens";
import { useWorkspace } from "../BacktestWorkspace";
import { useEquityRows } from "../tabs/OverviewTab";
import { EvaluationBadge, fmtDay, fmtDrawdown, fmtMoney, fmtSignedPct, metricValue, monthTick } from "../ui";
import { assetBenchmark, findingTab, selectKeyFindings, spyBenchmark, tabLabel } from "./analysisPresentation";

function metricText(metric: { value?: number | null; unavailable?: string } | undefined, format: (v: number) => string): { value: string; unavailable?: string } {
  const v = metricValue(metric as never);
  if (v == null) return { value: "—", unavailable: metric?.unavailable || "Not recorded" };
  return { value: format(v) };
}

function seriesColor(key: string): string {
  if (key === "underlying" || key === "equal_weight") return WORKSPACE_SERIES.comparison;
  if (key === "spy") return WORKSPACE_SERIES.baseline;
  return WORKSPACE_SERIES.training;
}

export default function PilotOverview() {
  const { summary, equity, failed, retry, goTab } = useWorkspace();
  const tm = summary.trading_metrics;
  const bm = summary.benchmarks.benchmarks;
  const rows = useEquityRows();
  const capital = Number(summary.config.starting_capital);
  const asset = assetBenchmark(summary);
  const spy = spyBenchmark(summary);
  const chartKeys = Object.keys(bm).filter((k) => rows?.some((r) => isFiniteNum((r as Record<string, unknown>)[k])));
  const orderedKeys = [
    ...chartKeys.filter((k) => k === "underlying" || k === "equal_weight"),
    ...chartKeys.filter((k) => k === "spy"),
    ...chartKeys.filter((k) => k !== "underlying" && k !== "equal_weight" && k !== "spy"),
  ];

  const ret = metricText(tm.total_return, fmtSignedPct);
  const assetRet = metricText(asset?.bench.total_return, fmtSignedPct);
  const dd = metricText(tm.max_drawdown, (v) => fmtDrawdown(v));
  const sharpe = metricText(tm.sharpe, (v) => v.toFixed(2));
  const trades = metricText({ value: tm.executed_trades }, fmtInt);
  const retNum = metricValue(tm.total_return);
  const assetReturn = metricValue(asset?.bench.total_return);
  const excess = retNum != null && assetReturn != null ? retNum - assetReturn : null;
  const spyReturn = metricValue(spy?.total_return);

  const metrics: WorkspaceMetric[] = [
    {
      id: "return",
      label: "Net return",
      value: ret.value,
      unavailable: ret.unavailable,
      tone: retNum != null && retNum < 0 ? "negative" : retNum != null && retNum > 0 ? "positive" : undefined,
      note: metricValue(tm.net_pnl) != null ? fmtMoney(metricValue(tm.net_pnl)) : undefined,
    },
    {
      id: "underlying",
      label: asset?.bench.label ?? "Underlying buy-and-hold",
      value: asset ? assetRet.value : "—",
      unavailable: asset ? assetRet.unavailable : "No underlying buy-and-hold was recorded",
    },
    {
      id: "excess",
      label: "Vs underlying",
      value: excess != null ? `${excess > 0 ? "+" : excess < 0 ? "−" : ""}${Math.abs(excess * 100).toFixed(1)} pp` : "—",
      unavailable: excess == null ? "Not comparable" : undefined,
      tone: excess != null && excess < 0 ? "negative" : excess != null && excess > 0 ? "positive" : undefined,
      note: spyReturn != null ? `SPY ${fmtSignedPct(spyReturn)}` : undefined,
    },
    { id: "drawdown", label: "Max drawdown", value: dd.value, unavailable: dd.unavailable, note: "Peak to trough" },
    { id: "sharpe", label: "Sharpe", value: sharpe.value, unavailable: sharpe.unavailable, note: "Daily, annualized" },
    { id: "trades", label: "Trades", value: trades.value, unavailable: trades.unavailable, note: tm.executed_trades != null ? `of ${fmtInt(summary.diagnostics.candidates)} signals` : undefined },
  ];

  const legend: LegendItem[] = [
    { label: "Strategy, net", color: WORKSPACE_SERIES.validation },
    ...orderedKeys.map((k) => ({ label: bm[k].label, color: seriesColor(k) })),
  ];
  const scale = rows ? niceScale(paddedDomain(rows.flatMap((r) => ["equity", ...orderedKeys].map((k) => (r as Record<string, unknown>)[k])))) : undefined;
  const keyFindings = selectKeyFindings(summary.findings, 5);
  const period =
    summary.dataset.first_decision && summary.dataset.last_decision
      ? `${fmtDay(summary.dataset.first_decision)} → ${fmtDay(summary.dataset.last_decision)}`
      : "Period not recorded";
  const symbols = summary.dataset.symbols?.length ? summary.dataset.symbols.join(", ") : "Instrument not recorded";
  const timeframe = summary.dataset.timeframe || null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {summary.warnings.map((w) => (
        <WarningNote key={w}>{w}</WarningNote>
      ))}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] text-[#FAFAFA]/70">
        <span className="text-[#FAFAFA]">{symbols}</span>
        {timeframe ? <span className="text-[#FAFAFA]/45">·</span> : null}
        {timeframe ? <span>{timeframe}</span> : null}
        <span className="text-[#FAFAFA]/45">·</span>
        <span className="font-digits tabular-nums">{period}</span>
        <EvaluationBadge cls={summary.evaluation_class} />
        <WorkspaceInfo label="Evaluation independence">
          <p>Independence is the recorded evaluation class for this run. Leakage checks and missing provenance are listed on Record.</p>
        </WorkspaceInfo>
      </div>

      <MetricStrip
        label="Backtest result"
        metrics={metrics}
        info={
          <WorkspaceInfo label="How these figures are quoted">
            <p>Net return, drawdown, Sharpe and trade count are the recorded trading metrics. A missing figure stays blank.</p>
            <p className="mt-2">Vs underlying is net strategy return minus the recorded buy-and-hold return of the tested instrument, in percentage points. It is not evidence that the CNN adds value.</p>
            <p className="mt-2">SPY is a secondary market reference when it was stored with the dataset.</p>
            <p className="mt-2">These are historical simulation results. They do not bound future losses and they are not a recommendation to deploy capital.</p>
          </WorkspaceInfo>
        }
      />

      <div className={`${workspaceSurface} flex h-[clamp(22rem,46dvh,32rem)] min-h-0 flex-col`}>
        <ChartFrame
          fill
          className="min-h-0 flex-1"
          title="Equity and benchmarks"
          header={
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="text-[14px] font-medium text-[#F5F5F5]">Equity and benchmarks</p>
              <WorkspaceInfo label="How the equity chart is drawn">
                <p>Daily closes. The strategy and the underlying buy-and-hold are the primary series. SPY is drawn as a secondary market reference. Each benchmark starts with the same capital on the first entry day.</p>
              </WorkspaceInfo>
            </div>
          }
          legend={legend}
          csv={rows ? { filename: "equity_and_benchmarks.csv", rows, columns: [{ key: "date" }, { key: "equity" }, ...orderedKeys.map((k) => ({ key: k, label: bm[k].label }))] } : undefined}
        >
          {!equity ? (
            <ChartLoading height={420} label="Loading equity" error={failed.equity} onRetry={retry} />
          ) : !rows?.length ? (
            <ChartPlaceholder height={420}>No equity series was written.</ChartPlaceholder>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 12, left: 4 }}>
                <CartesianGrid stroke={WORKSPACE_CHART.grid} vertical={false} />
                <XAxis dataKey="date" tick={{ fill: WORKSPACE_CHART.tick, fontSize: 11 }} tickLine={false} axisLine={{ stroke: WORKSPACE_CHART.axis }} tickFormatter={monthTick} minTickGap={48} />
                <YAxis width={68} tick={{ fill: WORKSPACE_CHART.tick, fontSize: 11 }} tickLine={false} axisLine={false} domain={scale?.domain ?? ["auto", "auto"]} ticks={scale?.ticks} tickFormatter={(v: number) => fmtMoney(v)} />
                {isFiniteNum(capital) ? <ReferenceLine y={capital} stroke={WORKSPACE_SERIES.zero} strokeDasharray="3 3" /> : null}
                <Tooltip content={<ChartTooltip labelFormat={fmtDay} format={(v) => fmtMoney(v)} />} />
                {orderedKeys.map((k) => (
                  <Line
                    key={k}
                    type="linear"
                    dataKey={k}
                    name={bm[k].label}
                    stroke={seriesColor(k)}
                    strokeWidth={k === "underlying" || k === "equal_weight" ? 1.5 : 1.15}
                    strokeDasharray={k === "spy" ? "4 3" : undefined}
                    dot={false}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                ))}
                <Line type="linear" dataKey="equity" name="Strategy" stroke={WORKSPACE_SERIES.validation} strokeWidth={1.85} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </ChartFrame>
      </div>

      <section className={`${workspaceSurface} p-3`} aria-label="Key findings">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-medium text-[#FAFAFA]">Key findings</h2>
          <button
            type="button"
            className="text-[12px] text-[#FAFAFA]/60 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
            onClick={() => goTab("findings")}
          >
            All findings
          </button>
        </div>
        {keyFindings.length ? (
          <ul className="divide-y divide-white/[0.06]">
            {keyFindings.map((finding) => {
              const tab = findingTab(finding.id);
              const tone =
                finding.severity === "negative" ? SEMANTIC.negative : finding.severity === "caution" ? SEMANTIC.warning : finding.severity === "positive" ? SEMANTIC.positive : "rgba(255,255,255,0.7)";
              return (
                <li key={finding.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-[#FAFAFA]">{finding.title}</p>
                    <p className="mt-0.5 text-[12.5px] leading-snug" style={{ color: tone }}>
                      {finding.measurement}
                    </p>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-[#FAFAFA]/60">{finding.interpretation}</p>
                  </div>
                  {tab ? (
                    <button
                      type="button"
                      className="shrink-0 text-[12px] text-[#FAFAFA]/55 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
                      onClick={() => goTab(tab)}
                    >
                      {tabLabel(tab)}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-[#FAFAFA]/55">No stored finding was produced for this run.</p>
        )}
        <p className="mt-2 text-[12px] text-[#FAFAFA]/45">
          Execution diagnostics, concurrency and accounting remain on Record.
        </p>
      </section>
    </div>
  );
}
