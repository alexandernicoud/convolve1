/**
 * Compact Overview summary of Fleet. Consumes D8 fleet_analytics.v1 — the same
 * authoritative accounting and historical series as the dedicated Fleet dashboard.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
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
import { axisProps, gridProps } from "@/components/viz/chartKit";
import type { AnalyticsPeriod, FleetAnalyticsPayload } from "@/lib/api";
import { fleetHref, writeFleetCurrency, writeFleetPeriod } from "@/features/fleet/prefs";
import { focusRing, workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import { useElementSize } from "@/features/fleet/ui";
import { tickLabel, timeTicks } from "@/features/fleet/lib";

const PERIODS: AnalyticsPeriod[] = ["7D", "30D", "90D", "ALL"];
const METHOD_LABEL: Record<string, string> = {
  simple_account_external_basis: "Simple return",
  modified_dietz_account_estimated: "Modified Dietz (est.)",
  twr: "TWR",
  exact_twr: "TWR",
  unavailable: "Unavailable",
};

function fmtMoney(v: number | null | undefined, ccy: string, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${ccy} ${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export function OverviewFleetPerformance({
  analytics,
  period,
  currency,
  onPeriod,
  onCurrency,
}: {
  analytics: {
    data: FleetAnalyticsPayload | null;
    loading: boolean;
    error: string | null;
    refresh: () => void;
  };
  period: AnalyticsPeriod;
  currency: string | null;
  onPeriod: (period: AnalyticsPeriod) => void;
  onCurrency: (currency: string) => void;
}) {
  const p = analytics.data;
  const [measure, setMeasure] = useState<"pnl" | "account_equity" | "active_equity">("pnl");
  const unavailable = Boolean(analytics.error && !p);
  const empty = Boolean(p && p.scopes.all_deployed_including_closed.total_bots === 0);

  const chartRows = useMemo(() => {
    if (!p) return [];
    return p.historical_performance.series.map((pt) => ({
      t: Date.parse(pt.as_of),
      as_of: pt.as_of,
      val:
        measure === "account_equity"
          ? pt.total_account_equity
          : measure === "active_equity"
            ? pt.active_fleet_equity
            : pt.cumulative_trading_pnl,
      completeness: pt.completeness,
      missing_bots: pt.missing_bots,
    }));
  }, [p, measure]);

  const [plotRef, plot] = useElementSize<HTMLDivElement>();
  const times = chartRows.map((r) => r.t).filter((t) => Number.isFinite(t));
  const start = times[0] ?? 0;
  const end = times[times.length - 1] ?? 0;
  const { ticks, step } = timeTicks(start, end, Math.max(160, plot.width - 56));
  const validPlotCount = chartRows.filter((r) => r.val != null).length;
  const pnlPoints = (p?.historical_performance.series ?? []).filter((pt) => pt.cumulative_trading_pnl != null);
  const periodPnl =
    pnlPoints.length >= 2
      ? (pnlPoints[pnlPoints.length - 1].cumulative_trading_pnl as number) - (pnlPoints[0].cumulative_trading_pnl as number)
      : null;
  const ccy = p?.selected_currency ?? currency ?? "USD";
  const href = fleetHref(ccy, period);

  return (
    <section aria-label="Fleet performance" className={`${workspaceSurface} flex h-full min-h-0 min-w-0 flex-col p-3.5 sm:p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Fleet performance</h2>
          <span className="text-[11.5px] text-[#FAFAFA]/45">Paper · {ccy}</span>
          <WorkspaceInfo label="Paper fleet performance on Overview">
            <p>Overview uses the same D8 Fleet analytics as the Fleet workspace. Currencies are never combined.</p>
            <p>Total paper account is unallocated wallet cash plus economically owned bot equity.</p>
            <p>Active Fleet is the currently active bot population and its owned capital.</p>
            <p>Lifetime trading P&amp;L includes realised performance of closed bots. Internal capital movements are not trading gains.</p>
            <p>Unavailable valuation is shown as —, never as zero.</p>
          </WorkspaceInfo>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {p && p.available_currencies.length > 1
            ? p.available_currencies.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={ccy === c}
                  onClick={() => {
                    writeFleetCurrency(c);
                    onCurrency(c);
                  }}
                  className={`${focusRing} h-6 rounded-md border px-2 font-digits text-[11px] ${
                    ccy === c ? "border-white/30 bg-[#1A1A1A] text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"
                  }`}
                >
                  {c}
                </button>
              ))
            : null}
          {PERIODS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={period === item}
              onClick={() => {
                writeFleetPeriod(item);
                onPeriod(item);
              }}
              className={`${focusRing} h-6 rounded px-1.5 font-digits text-[11px] ${
                period === item ? "bg-[#1A1A1A] text-[#A6ECC8]" : "text-[#FAFAFA]/50"
              }`}
            >
              {item}
            </button>
          ))}
          <Link to={href} className={`${focusRing} inline-flex h-7 items-center gap-1 rounded-md border border-[#2E2E2E] px-2.5 text-[11.5px] text-[#FAFAFA]/80`}>
            Fleet <ArrowUpRight className="h-3 w-3 text-[#FAFAFA]/50" aria-hidden />
          </Link>
        </div>
      </div>

      {analytics.loading && !p && !analytics.error ? (
        <div className="mt-3 flex min-h-[8rem] items-center justify-center text-[12.5px] text-[#FAFAFA]/55">Loading paper fleet…</div>
      ) : null}

      {unavailable ? (
        <div className="mt-3 flex flex-col items-start gap-2 rounded-lg border border-[#2E2E2E] bg-[#141414]/40 px-4 py-3">
          <p className="text-[12.5px] text-[#FCA5A5]">Fleet performance could not be loaded.</p>
          <button type="button" className="text-[12px] text-[#FAFAFA]/85 underline underline-offset-2" onClick={() => analytics.refresh()}>
            Try again
          </button>
        </div>
      ) : null}

      {analytics.error && p ? (
        <p className="mt-1.5 text-[11.5px] text-[#FCD34D]">Showing last loaded Fleet analytics. Refresh failed.</p>
      ) : null}

      {p && empty ? (
        <div className="mt-3 rounded-lg border border-dashed border-[#2E2E2E] px-4 py-4">
          <p className="text-[13px] font-medium text-[#FAFAFA]/85">No paper-trading bots deployed in {ccy}</p>
          <p className="mt-1 text-[12px] text-[#FAFAFA]/50">Account equity and trading performance appear after a paper deployment.</p>
        </div>
      ) : null}

      {p && !empty ? (
        <>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 border-b border-white/[0.06] pb-2.5 sm:grid-cols-4">
            <Kpi label={`Paper account (${ccy})`} value={fmtMoney(p.scopes.total_paper_account.account_equity, ccy)} />
            <Kpi label="Unallocated cash" value={fmtMoney(p.scopes.total_paper_account.unallocated_wallet_cash, ccy)} />
            <Kpi
              label="Lifetime trading P&L"
              value={fmtMoney(p.scopes.all_deployed_including_closed.lifetime_net_trading_pnl, ccy, true)}
              tone={
                p.scopes.all_deployed_including_closed.lifetime_net_trading_pnl < 0
                  ? "neg"
                  : p.scopes.all_deployed_including_closed.lifetime_net_trading_pnl > 0
                    ? "pos"
                    : undefined
              }
            />
            <Kpi
              label={METHOD_LABEL[p.scopes.total_paper_account.return_methodology] ?? "Account return"}
              value={fmtPct(p.scopes.total_paper_account.return_pct)}
            />
            <Kpi label={`Active Fleet (${p.scopes.active_fleet.bot_count})`} value={fmtMoney(p.scopes.active_fleet.equity, ccy)} />
            <Kpi label={`Period trading P&L (${period})`} value={fmtMoney(periodPnl, ccy, true)} />
            <Kpi
              label="Max drawdown"
              value={
                p.historical_performance.drawdown.unavailable_reason
                  ? "—"
                  : fmtPct(period === "ALL" ? p.historical_performance.drawdown.lifetime_max_drawdown_pct : p.historical_performance.drawdown.period_max_drawdown_pct)
              }
            />
            <Kpi
              label="History"
              value={
                p.historical_performance.completeness_summary.incomplete_points > 0
                  ? `${p.historical_performance.completeness_summary.incomplete_points} gaps`
                  : p.historical_performance.completeness_summary.status.replace(/_/g, " ")
              }
            />
          </dl>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {(
              [
                ["pnl", "Trading P&L"],
                ["account_equity", "Account equity"],
                ["active_equity", "Active Fleet"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={measure === id}
                onClick={() => setMeasure(id)}
                className={`${focusRing} h-6 rounded px-2 text-[11px] ${measure === id ? "bg-[#1A1A1A] text-[#FAFAFA]" : "text-[#FAFAFA]/50"}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div ref={plotRef} className="mt-1.5 min-h-[10.5rem] w-full flex-1">
            {validPlotCount < 2 ? (
              <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[#2E2E2E] px-3 text-center text-[12px] text-[#FAFAFA]/50">
                Historical Fleet performance is unavailable for this currency and period.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartRows} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                  <CartesianGrid {...gridProps} stroke="rgba(250,250,250,0.05)" />
                  <XAxis
                    dataKey="t"
                    type="number"
                    scale="time"
                    domain={[start, end]}
                    ticks={ticks}
                    tickFormatter={(t: number) => tickLabel(t, step)}
                    {...axisProps}
                    tick={{ ...axisProps.tick, fontSize: 10.5, fill: "rgba(250,250,250,0.48)" }}
                    height={18}
                  />
                  <YAxis {...axisProps} width={50} tick={{ ...axisProps.tick, fontSize: 10.5, fill: "rgba(250,250,250,0.48)" }} />
                  {measure === "pnl" ? <ReferenceLine y={0} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 3" /> : null}
                  <Line dataKey="val" type="stepAfter" stroke="#A6ECC8" strokeWidth={1.75} dot={false} isAnimationActive={false} connectNulls={false} />
                  <Tooltip
                    isAnimationActive={false}
                    content={({ active, payload }) => {
                      const r = payload?.[0]?.payload as { as_of?: string; val?: number | null; completeness?: string; missing_bots?: number } | undefined;
                      if (!active || !r) return null;
                      return (
                        <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5 text-[12px] text-[#FAFAFA]">
                          <p className="text-[11px] text-[#FAFAFA]/50">{r.as_of ? new Date(r.as_of).toLocaleString() : ""}</p>
                          <p className="font-digits tabular-nums">{fmtMoney(r.val ?? null, ccy, measure === "pnl")}</p>
                          {r.completeness && r.completeness !== "complete" ? (
                            <p className="text-[11px] text-[#FCD34D]">{r.completeness.replace(/_/g, " ")}</p>
                          ) : null}
                        </div>
                      );
                    }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: "pos" | "neg" }) {
  const color = tone === "pos" ? "text-[#A6ECC8]" : tone === "neg" ? "text-[#FCA5A5]" : "text-[#FAFAFA]";
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-snug text-[#FAFAFA]/50">{label}</dt>
      <dd className={`mt-0.5 truncate font-digits text-[15px] font-semibold tabular-nums ${color}`}>{value}</dd>
    </div>
  );
}
