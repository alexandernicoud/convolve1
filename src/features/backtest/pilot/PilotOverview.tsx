import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartFrame, ChartLoading, ChartPlaceholder, ChartTooltip, type LegendItem } from "@/components/viz/chartKit";
import { fmtInt, fmtPct, isFiniteNum, niceScale, paddedDomain } from "@/lib/viz/format";
import { WORKSPACE_CHART, WORKSPACE_SERIES } from "@/features/workspace/tokens";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { KeyValueGrid, WarningNote } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";
import { useWorkspace } from "../BacktestWorkspace";
import { useEquityRows } from "../tabs/OverviewTab";
import { fmtDay, fmtMoney, fmtSignedPct, metricValue, monthTick } from "../ui";

const SERIES_COLOR = [WORKSPACE_SERIES.training, WORKSPACE_SERIES.comparison, WORKSPACE_SERIES.baseline];

function metricText(metric: { value?: number | null; unavailable?: string } | undefined, format: (v: number) => string): { value: string; unavailable?: string } {
  const v = metricValue(metric as never);
  if (v == null) return { value: "—", unavailable: metric?.unavailable || "Not recorded" };
  return { value: format(v) };
}

export default function PilotOverview() {
  const { summary, equity, failed, retry } = useWorkspace();
  const tm = summary.trading_metrics;
  const bm = summary.benchmarks.benchmarks;
  const rows = useEquityRows();
  const capital = Number(summary.config.starting_capital);
  const benchKeys = Object.keys(bm).filter((k) => rows?.some((r) => isFiniteNum((r as Record<string, unknown>)[k])));
  const primaryBench = bm.spy ? "spy" : benchKeys[0];
  const primary = primaryBench ? bm[primaryBench] : undefined;
  const ret = metricText(tm.total_return, fmtSignedPct);
  const benchRet = metricText(primary?.total_return, fmtSignedPct);
  const dd = metricText(tm.max_drawdown, (v) => fmtPct(v));
  const sharpe = metricText(tm.sharpe, (v) => v.toFixed(2));
  const trades = metricText({ value: tm.executed_trades }, fmtInt);
  const retNum = metricValue(tm.total_return);

  const metrics: WorkspaceMetric[] = [
    { id: "return", label: "Net return", value: ret.value, unavailable: ret.unavailable, tone: retNum != null && retNum < 0 ? "negative" : undefined, note: metricValue(tm.net_pnl) != null ? fmtMoney(metricValue(tm.net_pnl)) : undefined },
    { id: "benchmark", label: primary?.label ?? "Benchmark", value: benchRet.value, unavailable: primary ? benchRet.unavailable : "No benchmark was recorded" },
    { id: "drawdown", label: "Max drawdown", value: dd.value, unavailable: dd.unavailable, note: "Peak to trough" },
    { id: "sharpe", label: "Sharpe", value: sharpe.value, unavailable: sharpe.unavailable, note: "Daily, annualized" },
    { id: "trades", label: "Trades", value: trades.value, unavailable: trades.unavailable, note: tm.executed_trades != null ? `of ${fmtInt(summary.diagnostics.candidates)} signals` : undefined },
  ];

  const legend: LegendItem[] = [
    { label: "Strategy, net", color: WORKSPACE_SERIES.validation },
    ...benchKeys.map((k, i) => ({ label: bm[k].label, color: SERIES_COLOR[i % SERIES_COLOR.length] })),
  ];
  const scale = rows ? niceScale(paddedDomain(rows.flatMap((r) => ["equity", ...benchKeys].map((k) => (r as Record<string, unknown>)[k])))) : undefined;
  const last = rows?.[rows.length - 1] as Record<string, unknown> | undefined;
  const finalEquity = last && isFiniteNum(last.equity) ? Number(last.equity) : null;
  const benchFinal = primaryBench && last && isFiniteNum(last[primaryBench]) ? Number(last[primaryBench]) : null;
  const strategyReturn = metricValue(tm.total_return);
  const benchReturn = metricValue(primary?.total_return);
  const excess = strategyReturn != null && benchReturn != null ? strategyReturn - benchReturn : null;

  const facts = [
    { label: "Initial capital", value: isFiniteNum(capital) ? fmtMoney(capital) : "—" },
    { label: "Final equity", value: finalEquity != null ? fmtMoney(finalEquity) : "—" },
    { label: "Net profit", value: metricValue(tm.net_pnl) != null ? fmtMoney(metricValue(tm.net_pnl)) : "—" },
    { label: primary ? `${primary.label} final` : "Benchmark final", value: benchFinal != null ? fmtMoney(benchFinal) : "—" },
    { label: "Return minus benchmark", value: excess != null ? `${excess > 0 ? "+" : excess < 0 ? "−" : ""}${Math.abs(excess * 100).toFixed(1)} pp` : "—" },
    { label: "Average exposure", value: metricValue(tm.avg_exposure) != null ? fmtPct(metricValue(tm.avg_exposure) as number) : "—" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {summary.warnings.map((w) => (
        <WarningNote key={w}>{w}</WarningNote>
      ))}
      <MetricStrip
        label="Backtest result"
        metrics={metrics}
        info={
          <WorkspaceInfo label="How these figures are quoted">
            <p>Net return, drawdown, Sharpe and trade count are the recorded trading metrics. A missing figure stays blank.</p>
            <p className="mt-2">Return minus benchmark is the difference in return, in percentage points. It is not a relative or risk-adjusted comparison.</p>
            <p className="mt-2">These are historical simulation results. They do not bound future losses and they are not a recommendation to deploy capital.</p>
          </WorkspaceInfo>
        }
      />
      <div className="grid min-h-0 flex-1 items-start gap-3 xl:grid-cols-[minmax(0,1.7fr)_minmax(16rem,0.72fr)] xl:items-stretch">
        <div className={`${workspaceSurface} flex h-[clamp(22rem,46dvh,32rem)] min-h-0 flex-col xl:h-full`}>
          <ChartFrame
            fill
            className="min-h-0 flex-1"
            title="Equity and benchmarks"
            header={
              <div className="flex min-w-0 items-center gap-1.5">
                <p className="text-[14px] font-medium text-[#F5F5F5]">Equity and benchmarks</p>
                <WorkspaceInfo label="How the equity chart is drawn">
                  <p>Daily closes. Each benchmark starts with the same capital on the first entry day.</p>
                </WorkspaceInfo>
              </div>
            }
            legend={legend}
            csv={rows ? { filename: "equity_and_benchmarks.csv", rows, columns: [{ key: "date" }, { key: "equity" }, ...benchKeys.map((k) => ({ key: k, label: bm[k].label }))] } : undefined}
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
                  {benchKeys.map((k, i) => (
                    <Line key={k} type="linear" dataKey={k} name={bm[k].label} stroke={SERIES_COLOR[i % SERIES_COLOR.length]} strokeWidth={1.25} dot={false} isAnimationActive={false} connectNulls={false} />
                  ))}
                  <Line type="linear" dataKey="equity" name="Strategy" stroke={WORKSPACE_SERIES.validation} strokeWidth={1.75} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </ChartFrame>
        </div>
        <div className={`${workspaceSurface} self-start p-3`}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-[13px] font-medium text-[#FAFAFA]">Capital</h2>
            <WorkspaceInfo label="What the capital panel uses">
              <p>Initial capital is the recorded simulation setting. Final equity is the last marked close. Net profit is the recorded net profit and loss.</p>
              <p className="mt-2">A benchmark final value is that series on the same last date, when the equity file contains it.</p>
            </WorkspaceInfo>
          </div>
          <KeyValueGrid cols={2} rows={facts.map((fact) => [fact.label, fact.value])} />
          <p className="mt-3 text-[12px] leading-relaxed text-[#FAFAFA]/55">
            {fmtInt(summary.dataset.n_samples_used)} samples · {fmtDay(summary.dataset.first_decision)} → {fmtDay(summary.dataset.last_decision)}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-[#FAFAFA]/55">
            Commission {String(summary.config.commission_pct)}% · slippage {String(summary.config.slippage_pct)}% per side
          </p>
        </div>
      </div>
    </div>
  );
}
