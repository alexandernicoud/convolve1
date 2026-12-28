import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { botsApi, type AnalyticsPeriod, type BotAnalyticsPayload } from "@/lib/api";
import { axisProps, gridProps } from "@/components/viz/chartKit";
import { workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";

const PERIODS: AnalyticsPeriod[] = ["7D", "30D", "90D", "ALL"];

const METHOD_LABEL: Record<string, string> = {
  simple_no_flows: "Simple return (no mid-life flows)",
  exact_twr: "Exact time-weighted return (TWR)",
  modified_dietz_estimated: "Modified Dietz (estimated)",
  unavailable: "Unavailable",
};

const EXIT_LABEL: Record<string, string> = {
  take_profit: "Take profit",
  stop_loss: "Stop loss",
  horizon: "Horizon expiry",
  explicit_closure: "Explicit closure",
  other: "Other",
  unknown: "Unknown",
};

const REJECTION_LABEL: Record<string, string> = {
  insufficient_capital: "Insufficient capital",
  position_limit: "Position limit",
  exposure_restriction: "Exposure limit",
  lifecycle_restriction: "Lifecycle paused/closing",
  accounting_reconciliation: "Wallet reconciliation",
  market_execution_unavailable: "Market bar unavailable",
  pending_cancelled: "Pending cancelled",
  other: "Other",
};

function fmtCcy(v: number | null | undefined, ccy: string, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${ccy} ${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPctVal(v: number | null | undefined, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : "";
  return `${sign}${v.toFixed(2)}%`;
}

function fmtProfitFactor(pf: number | null, state: string): string {
  if (pf != null && Number.isFinite(pf)) return pf.toFixed(2);
  if (state === "no_losses_undefined") return "No losses";
  if (state === "breakeven_only") return "Break-even";
  return "—";
}

type SeriesMode = "pnl" | "equity" | "index";

export function BotAnalyticsPanel({ botId, refreshToken }: { botId: string; refreshToken?: string | number }) {
  const [period, setPeriod] = useState<AnalyticsPeriod>("ALL");
  const [mode, setMode] = useState<SeriesMode>("pnl");
  const [data, setData] = useState<BotAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async (p: AnalyticsPeriod) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await botsApi.getAnalytics(botId, p);
      setData(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load performance analytics.");
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void load(period);
  }, [load, period, refreshToken]);

  const chartRows = useMemo(() => {
    if (!data) return [];
    return data.performance.equity_series.map((pt) => ({
      t: new Date(pt.as_of).getTime(),
      label: new Date(pt.as_of).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      equity: pt.equity,
      pnl: pt.cumulative_trading_pnl,
      indexPct: pt.performance_index != null ? (pt.performance_index - 1) * 100 : null,
      val:
        mode === "equity"
          ? pt.equity
          : mode === "index"
            ? pt.performance_index != null
              ? (pt.performance_index - 1) * 100
              : null
            : pt.cumulative_trading_pnl,
    }));
  }, [data, mode]);

  if (err && !data) {
    return (
      <section className={`${workspaceSurface} px-4 py-3`} aria-label="Performance analytics">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Performance &amp; scientific analytics</h2>
          <button type="button" onClick={() => void load(period)} className="text-[12px] text-[#FAFAFA]/70 underline">
            Try again
          </button>
        </div>
        <p className="mt-1 text-[13px] text-[#FCA5A5]">{err}</p>
      </section>
    );
  }

  if (!data) {
    return (
      <section className={`${workspaceSurface} px-4 py-3`} aria-label="Performance analytics">
        <p className="text-[13px] text-[#FAFAFA]/55">{loading ? "Loading performance analytics…" : "Analytics unavailable."}</p>
      </section>
    );
  }

  const ccy = data.currency;
  const rm = data.performance.return_methodology;
  const dd = data.performance.drawdown;
  const tr = data.trading.period;
  const trLife = data.trading.lifetime;
  const sci = data.scientific;
  const resComp = data.research_comparison;
  const indexAvailable = data.performance.equity_series.some((pt) => pt.performance_index != null);
  const hasPlot = chartRows.filter((r) => r.val != null).length >= 2;
  const maxBin = Math.max(1, ...sci.confidence_summary.histogram.map((b) => b.count));

  return (
    <div className="space-y-3" aria-label="Bot analytical reporting">
      {/* Header + Period & Mode controls + Flow-adjusted Return & Drawdown */}
      <section className={`${workspaceSurface} space-y-3 px-4 py-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em]">
              Performance analytics
            </h2>
            <span className="rounded-full border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 font-digits text-[11px] text-[#FAFAFA]/70">
              {ccy}
            </span>
            <WorkspaceInfo label="Return & valuation methodology">
              <p>Return methodology: {METHOD_LABEL[rm.methodology] ?? rm.methodology}.</p>
              <p>Valuation quality: {data.portfolio.valuation_quality.replace(/_/g, " ")}.</p>
              <p>Flow completeness: {rm.flow_completeness.replace(/_/g, " ")}.</p>
              {rm.unavailable_reason ? <p>{rm.unavailable_reason}</p> : null}
              {data.is_closed_returned ? (
                <p>Closed bot: settled cash returned to wallet (current equity is 0); lifetime trading results remain preserved.</p>
              ) : null}
            </WorkspaceInfo>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Chart measure">
              {(
                [
                  ["pnl", "Trading P&L"],
                  ["equity", "Equity"],
                  ...(indexAvailable ? [["index", "Flow-adj %"]] : []),
                ] as [SeriesMode, string][]
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={mode === k}
                  onClick={() => setMode(k)}
                  className={`h-6 rounded px-2 text-[11.5px] font-medium transition ${
                    mode === k ? "bg-[#1A1A1A] text-[#FAFAFA]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Analytical period">
              {PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={period === p}
                  onClick={() => setPeriod(p)}
                  className={`h-6 rounded px-2 font-digits text-[11.5px] font-medium transition ${
                    period === p ? "bg-[#1A1A1A] text-[#A6ECC8]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Concise primary analytical figures */}
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
            <dt className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">
              {rm.is_estimated ? "Return (est.)" : "Return"}
            </dt>
            <dd className={`mt-0.5 font-digits text-[15px] font-semibold tabular-nums ${
              data.performance.return_pct == null ? "text-[#FAFAFA]/60" : data.performance.return_pct < 0 ? "text-[#FCA5A5]" : data.performance.return_pct > 0 ? "text-[#A6ECC8]" : "text-[#FAFAFA]"
            }`}>
              {fmtPctVal(data.performance.return_pct)}
            </dd>
            <div className="mt-0.5 truncate text-[11px] text-[#FAFAFA]/55" title={METHOD_LABEL[rm.methodology] ?? rm.methodology}>
              {METHOD_LABEL[rm.methodology] ?? rm.methodology}
            </div>
          </div>

          <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
            <dt className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">
              Max drawdown ({period})
            </dt>
            <dd className={`mt-0.5 font-digits text-[15px] font-semibold tabular-nums ${
              (period === "ALL" ? dd.lifetime_max_drawdown_pct : dd.period_max_drawdown_pct) != null &&
              ((period === "ALL" ? dd.lifetime_max_drawdown_pct : dd.period_max_drawdown_pct) ?? 0) < 0
                ? "text-[#FCA5A5]"
                : "text-[#FAFAFA]"
            }`}>
              {fmtPctVal(period === "ALL" ? dd.lifetime_max_drawdown_pct : dd.period_max_drawdown_pct, false)}
            </dd>
            <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
              Current: {fmtPctVal(dd.current_drawdown_pct, false)} · {dd.series_basis.replace(/_/g, " ")}
            </div>
          </div>

          <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
            <dt className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">
              Lifetime trading P&amp;L
            </dt>
            <dd className={`mt-0.5 font-digits text-[15px] font-semibold tabular-nums ${
              data.portfolio.total_net_trading_pnl < 0 ? "text-[#FCA5A5]" : data.portfolio.total_net_trading_pnl > 0 ? "text-[#A6ECC8]" : "text-[#FAFAFA]"
            }`}>
              {fmtCcy(data.portfolio.total_net_trading_pnl, ccy, true)}
            </dd>
            <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
              {data.is_closed_returned ? "Final settled · equity returned" : `Net contrib: ${fmtCcy(data.portfolio.net_contributed_capital, ccy)}`}
            </div>
          </div>

          <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
            <dt className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">
              Closed trades ({period})
            </dt>
            <dd className="mt-0.5 font-digits text-[15px] font-semibold tabular-nums text-[#FAFAFA]">
              {tr.closed_trades}
            </dd>
            <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
              Lifetime: {trLife.closed_trades} · Open: {tr.open_trades}
            </div>
          </div>
        </dl>

        {/* Equity / Trading P&L / Flow-Adjusted Index Plot */}
        <div className="h-[220px] w-full">
          {!hasPlot ? (
            <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[#2E2E2E] px-4 text-center text-[12.5px] text-[#FAFAFA]/55">
              {data.performance.total_snapshot_count < 2
                ? "At least two persisted valuation snapshots are required to render a historical curve. No synthetic points are fabricated."
                : `Fewer than two valuation observations in the ${period} window.`}
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartRows} margin={{ top: 8, right: 12, bottom: 2, left: 4 }}>
                <CartesianGrid {...gridProps} stroke="rgba(250,250,250,0.06)" />
                <XAxis dataKey="label" {...axisProps} tick={{ ...axisProps.tick, fontSize: 11 }} />
                <YAxis
                  {...axisProps}
                  width={62}
                  tick={{ ...axisProps.tick, fontSize: 11 }}
                  tickFormatter={(v: number) =>
                    mode === "index" ? `${v.toFixed(1)}%` : `${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
                  }
                />
                {mode !== "equity" ? <ReferenceLine y={0} stroke="rgba(255,255,255,0.2)" strokeDasharray="3 3" /> : null}
                <Line
                  type="monotone"
                  dataKey="val"
                  stroke="#A6ECC8"
                  strokeWidth={1.75}
                  dot={false}
                  isAnimationActive={false}
                  connectNulls={false}
                />
                <Tooltip
                  isAnimationActive={false}
                  content={({ active, payload }) => {
                    const r = payload?.[0]?.payload as { label: string; equity: number; pnl: number; indexPct: number | null } | undefined;
                    if (!active || !r) return null;
                    return (
                      <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2 text-[12px] text-[#FAFAFA] shadow-xl">
                        <p className="text-[11px] text-[#FAFAFA]/55">{r.label}</p>
                        <p className="mt-1 flex justify-between gap-4">
                          <span className="text-[#FAFAFA]/65">Equity</span>
                          <span className="font-digits tabular-nums">{fmtCcy(r.equity, ccy)}</span>
                        </p>
                        <p className="flex justify-between gap-4">
                          <span className="text-[#FAFAFA]/65">Trading P&amp;L</span>
                          <span className="font-digits tabular-nums">{fmtCcy(r.pnl, ccy, true)}</span>
                        </p>
                        {r.indexPct != null ? (
                          <p className="flex justify-between gap-4">
                            <span className="text-[#FAFAFA]/65">Flow-adj index</span>
                            <span className="font-digits tabular-nums">{fmtPctVal(r.indexPct)}</span>
                          </p>
                        ) : null}
                      </div>
                    );
                  }}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        {data.performance.flow_annotations.length > 0 ? (
          <p className="text-[11.5px] text-[#FAFAFA]/55">
            Capital flow events in window:{" "}
            {data.performance.flow_annotations
              .map((f) => `${new Date(f.as_of).toLocaleDateString()} (${f.event_type.replace(/_/g, " ")} ${fmtCcy(f.amount, ccy, true)})`)
              .join(" · ")}
          </p>
        ) : null}
      </section>

      {/* Balanced 2-column grid: Closed-Trade Economics + Scientific Prediction Evaluation */}
      <div className="grid gap-3 lg:grid-cols-2">
        <section className={`${workspaceSurface} flex flex-col justify-between space-y-3 px-4 py-4`}>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold">Economic trade analytics ({period})</h3>
              <span className="text-[11.5px] text-[#FAFAFA]/55">Net after recorded costs</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-3">
              <div>
                <dt className="text-[#FAFAFA]/55">Win rate</dt>
                <dd className="font-digits tabular-nums text-[#FAFAFA]">
                  {tr.win_rate != null ? `${(tr.win_rate * 100).toFixed(1)}%` : "—"}
                  <span className="ml-1 text-[11px] text-[#FAFAFA]/50">({tr.winning_trades}/{tr.closed_trades_with_pnl})</span>
                </dd>
              </div>
              <div>
                <dt className="text-[#FAFAFA]/55">Profit factor</dt>
                <dd className="font-digits tabular-nums text-[#FAFAFA]">{fmtProfitFactor(tr.profit_factor, tr.profit_factor_state)}</dd>
              </div>
              <div>
                <dt className="text-[#FAFAFA]/55">Avg net / trade</dt>
                <dd className="font-digits tabular-nums text-[#FAFAFA]">{fmtCcy(tr.avg_net_pnl, ccy, true)}</dd>
              </div>
              <div>
                <dt className="text-[#FAFAFA]/55">Avg winner</dt>
                <dd className="font-digits tabular-nums text-[#A6ECC8]">{fmtCcy(tr.avg_win, ccy, true)}</dd>
              </div>
              <div>
                <dt className="text-[#FAFAFA]/55">Avg loser</dt>
                <dd className="font-digits tabular-nums text-[#FCA5A5]">{fmtCcy(tr.avg_loss, ccy, true)}</dd>
              </div>
              <div>
                <dt className="text-[#FAFAFA]/55">Avg hold / commissions</dt>
                <dd className="font-digits tabular-nums text-[#FAFAFA]">
                  {tr.avg_holding_days != null ? `${tr.avg_holding_days}d` : "—"} · {fmtCcy(tr.total_commissions, ccy)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="border-t border-[#2E2E2E] pt-2.5">
            <p className="mb-1.5 text-[11.5px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">Exit-reason distribution</p>
            {Object.keys(tr.exit_reasons).length === 0 ? (
              <p className="text-[12px] text-[#FAFAFA]/55">No closed trades in this period.</p>
            ) : (
              <div className="flex flex-wrap gap-2 text-[12px]">
                {Object.entries(tr.exit_reasons).map(([k, count]) => (
                  <span key={k} className="rounded border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 text-[#FAFAFA]/80">
                    {EXIT_LABEL[k] ?? k}: <strong className="font-digits tabular-nums">{count}</strong>
                  </span>
                ))}
              </div>
            )}
            {!tr.commissions_complete ? (
              <p className="mt-1.5 text-[11.5px] text-[#FCD34D]">
                {tr.missing_commission_trades} legacy trade(s) lack recorded commission fields.
              </p>
            ) : null}
          </div>
        </section>

        <section className={`${workspaceSurface} flex flex-col justify-between space-y-3 px-4 py-4`}>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[14px] font-semibold">Prediction cohort ({period})</h3>
                <WorkspaceInfo label="Prediction cohort funnel">
                  <p>Deduplicates retries by logical decision slot (execution key).</p>
                  <p>Executed and closed counts track only trades originating from predictions made in this {period} cohort — separate from reporting-period trade activity.</p>
                </WorkspaceInfo>
              </div>
              <span className="text-[11.5px] text-[#FAFAFA]/55">
                {sci.funnel.cohort_open_trades ? `${sci.funnel.cohort_open_trades} open in cohort` : "Logical decisions"}
              </span>
            </div>

            {/* 6-stage transparent prediction-cohort funnel */}
            <dl className="grid grid-cols-3 gap-2 text-[12px]">
              {[
                ["Valid predictions", sci.funnel.valid_predictions],
                ["BUY signals", sci.funnel.buy_signals],
                ["BUY frequency", sci.buy_frequency_pct != null ? `${sci.buy_frequency_pct.toFixed(1)}%` : "—"],
                ["Accepted intents", sci.funnel.accepted_entry_intents],
                ["Cohort executed", sci.funnel.executed_entries],
                ["Cohort closed", sci.funnel.cohort_closed_trades ?? sci.funnel.closed_trades],
              ].map(([lbl, val]) => (
                <div key={String(lbl)} className="rounded border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5">
                  <dt className="text-[11px] text-[#FAFAFA]/55">{lbl}</dt>
                  <dd className="mt-0.5 font-digits text-[13.5px] font-semibold tabular-nums text-[#FAFAFA]">{val}</dd>
                </div>
              ))}
            </dl>

            {/* Compact confidence distribution */}
            {sci.confidence_summary.count > 0 ? (
              <div className="mt-3">
                <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#FAFAFA]/55">
                  <span>Confidence distribution (n={sci.confidence_summary.count})</span>
                  <span className="font-digits tabular-nums">
                    median {sci.confidence_summary.median?.toFixed(3) ?? "—"} · mean {sci.confidence_summary.mean?.toFixed(3) ?? "—"}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {sci.confidence_summary.histogram.map((b) => (
                    <div key={b.range} className="space-y-1 text-center">
                      <div className="flex h-10 items-end justify-center rounded bg-[#141414] p-1">
                        <div
                          className="w-full rounded-sm bg-[#FAFAFA]/55"
                          style={{ height: `${Math.max(b.count > 0 ? 12 : 0, Math.round((b.count / maxBin) * 100))}%` }}
                        />
                      </div>
                      <div className="font-digits text-[10px] text-[#FAFAFA]/55">{b.range}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {Object.keys(sci.rejection_breakdown).length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11.5px]">
                <span className="text-[#FAFAFA]/55">Rejected / cancelled BUYs:</span>
                {Object.entries(sci.rejection_breakdown).map(([k, count]) => (
                  <span key={k} className="rounded border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 text-[#FAFAFA]/80">
                    {REJECTION_LABEL[k] ?? k}: <strong className="font-digits">{count}</strong>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2E2E2E] pt-2 text-[12px]">
            <div className="flex items-center gap-1.5 text-[#FAFAFA]/70">
              <span>Classification (P / R / F1):</span>
              <span className="font-digits text-[#FAFAFA]/55">—</span>
              <WorkspaceInfo label="Scientific classification accuracy">
                <p>{sci.classification_accuracy.reason}</p>
              </WorkspaceInfo>
            </div>
            {sci.sample_maturity.small_sample_warning ? (
              <span className="text-[11.5px] text-[#FCD34D]">Limited sample (n={sci.valid_predictions})</span>
            ) : null}
          </div>
        </section>
      </div>

      {/* Conditional Historical Research Provenance Reference */}
      {resComp.available ? (
        <section className={`${workspaceSurface} px-4 py-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[13.5px] font-semibold">Historical research provenance</h3>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] ${
                  resComp.comparison_status === "methodologically_aligned"
                    ? "border-[#A6ECC8]/40 text-[#A6ECC8]"
                    : "border-[#FCD34D]/40 text-[#FCD34D]"
                }`}
              >
                {resComp.comparison_status === "methodologically_aligned" ? "Methodologically aligned" : "Contextual reference only"}
              </span>
            </div>
            <span className="font-digits text-[11.5px] text-[#FAFAFA]/55">
              Backtest {resComp.source_backtest_run_id?.slice(0, 10)}
              {resComp.model_checksum_prefix ? ` · sha256:${resComp.model_checksum_prefix}` : ""}
            </span>
          </div>
          <p className="mt-1.5 text-[12px] leading-snug text-[#FAFAFA]/65">{resComp.note}</p>
          {resComp.material_differences && resComp.material_differences.length > 0 ? (
            <ul className="mt-2 space-y-1 text-[11.5px] text-[#FAFAFA]/70">
              {resComp.material_differences.map((d) => (
                <li key={d.dimension}>
                  <strong className="text-[#FAFAFA]/85">{d.dimension}:</strong> Backtest {d.backtest_value ?? "—"} vs Deploy {d.deploy_value ?? "—"}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
