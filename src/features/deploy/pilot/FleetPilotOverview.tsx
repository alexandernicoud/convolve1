import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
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
import { FleetWorkspaceSkin } from "@/features/fleet/skin";
import { PaperWalletPanel } from "@/features/fleet/panels/PaperWalletPanel";
import { useFleetDestinations } from "@/features/fleet/destinations";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { WarningNote } from "@/features/workspace/fields";
import {
  botsApi,
  type AnalyticsPeriod,
  type FleetAnalyticsBotRow,
  type FleetAnalyticsPayload,
  type FleetOperationsSummary,
} from "@/lib/api";
import { readFleetCurrency, readFleetPeriod, writeFleetCurrency, writeFleetPeriod } from "@/features/fleet/prefs";
import { tickLabel, timeTicks } from "@/features/fleet/lib";

const PERIODS: AnalyticsPeriod[] = ["7D", "30D", "90D", "ALL"];

type FleetChartMeasure = "pnl" | "account_equity" | "active_equity";
type SortKey = "current_equity" | "net_trading_pnl" | "return_pct" | "closed_trades" | "win_rate" | "max_drawdown_pct";

const ACCT_METHOD_LABEL: Record<string, string> = {
  simple_account_external_basis: "Simple (external capital basis)",
  modified_dietz_account_estimated: "Modified Dietz (est.)",
  legacy_allocated_capital_ratio: "Legacy allocated ratio",
  unavailable: "Unavailable",
};

function fmtMoney(v: number | null | undefined, ccy: string, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${ccy} ${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number | null | undefined, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export function FleetPilotOverview() {
  const to = useFleetDestinations();
  const [params, setParams] = useSearchParams();
  const [period, setPeriod] = useState<AnalyticsPeriod>(() => {
    const raw = params.get("period");
    return raw === "7D" || raw === "30D" || raw === "90D" || raw === "ALL" ? raw : readFleetPeriod();
  });
  const [measure, setMeasure] = useState<FleetChartMeasure>("pnl");
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(() => params.get("currency") || readFleetCurrency());
  const [sortKey, setSortKey] = useState<SortKey>("net_trading_pnl");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [refreshCounter, setRefreshCounter] = useState(0);

  const [analytics, setAnalytics] = useState<FleetAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opsSummary, setOpsSummary] = useState<FleetOperationsSummary | null>(null);

  const loadAnalytics = useCallback(async (p: AnalyticsPeriod, ccy: string | null) => {
    setLoading(true);
    try {
      const res = await botsApi.getFleetAnalytics({ period: p, currency: ccy });
      setAnalytics(res);
      setError(null);
      if (!ccy && res.selected_currency) {
        setSelectedCurrency(res.selected_currency);
      }
      if (res.selected_currency) writeFleetCurrency(res.selected_currency);
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("period", p);
          if (res.selected_currency) next.set("currency", res.selected_currency);
          return next;
        },
        { replace: true },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Fleet analytics.");
    } finally {
      setLoading(false);
    }
  }, [setParams]);

  useEffect(() => {
    void loadAnalytics(period, selectedCurrency);
  }, [loadAnalytics, period, selectedCurrency, refreshCounter]);

  useEffect(() => {
    let alive = true;
    void botsApi
      .getOperationsSummary()
      .then((res) => {
        if (alive) setOpsSummary(res);
      })
      .catch(() => {
        // Non-blocking: D8 operational counts still render if ops summary fails.
      });
    return () => {
      alive = false;
    };
  }, [refreshCounter]);

  const handleRefreshAll = useCallback(() => {
    setRefreshCounter((c) => c + 1);
  }, []);

  const chartRows = useMemo(() => {
    if (!analytics) return [];
    return analytics.historical_performance.series.map((pt) => {
      const val =
        measure === "account_equity"
          ? pt.total_account_equity
          : measure === "active_equity"
            ? pt.active_fleet_equity
            : pt.cumulative_trading_pnl;
      return {
        t: Date.parse(pt.as_of),
        label: new Date(pt.as_of).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        as_of: pt.as_of,
        val,
        account_equity: pt.total_account_equity,
        active_equity: pt.active_fleet_equity,
        pnl: pt.cumulative_trading_pnl,
        completeness: pt.completeness,
        missing_bots: pt.missing_bots,
        carried_forward_bots: pt.carried_forward_bots,
      };
    });
  }, [analytics, measure]);

  const sortedBots = useMemo(() => {
    if (!analytics) return [];
    const rows = [...analytics.bots];
    rows.sort((a: FleetAnalyticsBotRow, b: FleetAnalyticsBotRow) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return a.name.localeCompare(b.name);
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortDir === "desc" ? bv - av : av - bv;
    });
    return rows;
  }, [analytics, sortKey, sortDir]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(k);
      setSortDir("desc");
    }
  };

  if (error && !analytics) {
    return (
      <FleetWorkspaceSkin>
        <div className="flex h-full items-center justify-center px-4">
          <p className="text-[13px] text-[#FCA5A5]">
            Fleet analytics could not be loaded ({error}).{" "}
            <button type="button" className="text-[#FAFAFA] underline" onClick={handleRefreshAll}>
              Try again
            </button>
          </p>
        </div>
      </FleetWorkspaceSkin>
    );
  }

  if (!analytics) {
    return (
      <FleetWorkspaceSkin>
        <div className="flex h-full items-center justify-center">
          <p className="text-[13px] text-[#FAFAFA]/55">{loading ? "Loading Fleet analytics…" : "Fleet analytics unavailable."}</p>
        </div>
      </FleetWorkspaceSkin>
    );
  }

  const ccy = analytics.selected_currency;
  const acct = analytics.scopes.total_paper_account;
  const act = analytics.scopes.active_fleet;
  const hist = analytics.scopes.all_deployed_including_closed;
  const hp = analytics.historical_performance;
  const sci = analytics.scientific;
  const op = analytics.operational;
  const ddVal = period === "ALL" ? hp.drawdown.lifetime_max_drawdown_pct : hp.drawdown.period_max_drawdown_pct;
  const validPlotCount = chartRows.filter((r) => r.val != null).length;
  const hasAnyBots = hist.total_bots > 0;
  const winRate = analytics.trading.period.win_rate;

  const summaryMetrics: WorkspaceMetric[] = [
    {
      id: "active-fleet-eq",
      label: `Active Fleet (${act.bot_count})`,
      value: fmtMoney(act.equity, ccy),
      note: `${act.gross_exposure_pct.toFixed(1)}% invested`,
    },
    {
      id: "account-return",
      label: "Account return",
      value: fmtPct(acct.return_pct),
      tone: acct.return_pct != null && acct.return_pct < 0 ? "negative" : undefined,
      unavailable: acct.return_pct == null,
      note: ACCT_METHOD_LABEL[acct.return_methodology] ?? acct.return_methodology,
    },
    {
      id: "fleet-dd",
      label: `Max drawdown (${period})`,
      value: hp.drawdown.unavailable_reason ? "—" : fmtPct(ddVal, false),
      tone: ddVal != null && ddVal < 0 ? "negative" : undefined,
      unavailable: ddVal == null || Boolean(hp.drawdown.unavailable_reason),
      note: ddVal == null || hp.drawdown.unavailable_reason ? "Unavailable" : hp.drawdown.series_basis.replace(/_/g, " "),
    },
    {
      id: "fleet-winrate",
      label: `Closed win rate (${period})`,
      value: winRate != null ? `${(winRate * 100).toFixed(1)}%` : "—",
      unavailable: winRate == null,
      note: `${analytics.trading.period.closed_trades} closed trade${analytics.trading.period.closed_trades === 1 ? "" : "s"}`,
    },
  ];

  return (
    <FleetWorkspaceSkin>
      <div className="h-full min-h-0 space-y-2.5 overflow-y-auto pb-4">
        {error ? <WarningNote>Refresh failed ({error}). Showing last loaded analytical snapshot.</WarningNote> : null}

        {/* 1. Authoritative Paper Account & Wallet Control (synchronized currency compartment) */}
        <ComponentErrorBoundary label="Paper account wallet">
          <PaperWalletPanel
            selectedCurrency={ccy}
            onCurrencyChange={(next) => {
              writeFleetCurrency(next);
              setSelectedCurrency(next);
            }}
            onMutated={handleRefreshAll}
          />
        </ComponentErrorBoundary>

        {!hasAnyBots ? (
          /* Intentional Fleet empty state — avoids empty dashed charts & 0/0 placeholder tables */
          <section
            className={`${workspaceSurface} flex flex-col items-start gap-3 px-4 py-5`}
            aria-label="Empty Fleet state"
          >
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#FAFAFA]">
              No paper bots deployed in {ccy}
            </h2>
            <p className="max-w-xl text-[13px] text-[#FAFAFA]/60">
              Allocate virtual capital from the wallet above, then deploy a trained model.
            </p>
            <Link
              to="/tools/deploy"
              className="rounded-full bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-[#050505] transition hover:bg-white"
            >
              Deploy a model
            </Link>
          </section>
        ) : (
          <>
            {/* 2. Consolidated Fleet Historical Performance & Scoped KPIs (D8 fleet_analytics.v1) */}
            <ComponentErrorBoundary label="Consolidated Fleet performance">
              <section className={`${workspaceSurface} space-y-3 p-3.5 sm:p-4`} aria-label="Consolidated Fleet performance">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14.5px] font-semibold tracking-[-0.01em]">
                      Consolidated Fleet performance
                    </h2>
                    <span className="rounded-full border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 font-digits text-[11px] text-[#FAFAFA]/75">
                      {ccy}
                    </span>
                    <WorkspaceInfo label="Consolidated Fleet methodology">
                      <p>Built from persisted bot valuation snapshots and the authoritative paper-wallet ledger — never averages bot return percentages.</p>
                      <p>Closed bots keep 0 owned equity after capital return while preserving their lifetime realised P&amp;L.</p>
                      <p>Bounded carry-forward: up to {hp.carry_forward_max_hours}h; active bots missing valuations beyond that bound leave explicit gaps rather than substituting zero.</p>
                      {analytics.multicurrency_note ? <p>{analytics.multicurrency_note}</p> : null}
                      <p>{hist.retention_disclosure}</p>
                    </WorkspaceInfo>
                    {hp.completeness_summary.incomplete_points > 0 || hp.completeness_summary.partial_carry_forward_points > 0 ? (
                      <span className="rounded border border-[#FCD34D]/35 bg-[#FCD34D]/10 px-1.5 py-0.5 text-[11px] text-[#FCD34D]">
                        {hp.completeness_summary.incomplete_points > 0
                          ? `${hp.completeness_summary.incomplete_points} incomplete gap${hp.completeness_summary.incomplete_points === 1 ? "" : "s"}`
                          : `${hp.completeness_summary.partial_carry_forward_points} carry-forward pt${hp.completeness_summary.partial_carry_forward_points === 1 ? "" : "s"}`}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {analytics.available_currencies.length > 1 ? (
                      <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Currency compartment">
                        {analytics.available_currencies.map((c) => (
                          <button
                            key={c}
                            type="button"
                            aria-pressed={ccy === c}
                            onClick={() => {
                              writeFleetCurrency(c);
                              setSelectedCurrency(c);
                            }}
                            className={`h-6 rounded px-2 font-digits text-[11px] font-medium transition ${
                              ccy === c ? "bg-[#1A1A1A] text-[#FAFAFA]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                            }`}
                          >
                            {c}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Consolidated chart series">
                      {(
                        [
                          ["pnl", "Trading P&L"],
                          ...(hp.has_wallet_ledger ? [["account_equity", "Account equity"]] : []),
                          ["active_equity", "Active Fleet"],
                        ] as [FleetChartMeasure, string][]
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          aria-pressed={measure === k}
                          onClick={() => setMeasure(k)}
                          className={`h-6 rounded px-2 text-[11.5px] font-medium transition ${
                            measure === k ? "bg-[#1A1A1A] text-[#FAFAFA]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>

                    <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Reporting period">
                      {PERIODS.map((p) => (
                        <button
                          key={p}
                          type="button"
                          aria-pressed={period === p}
                          onClick={() => {
                            writeFleetPeriod(p);
                            setPeriod(p);
                          }}
                          className={`h-6 rounded px-2 font-digits text-[11px] font-medium transition ${
                            period === p ? "bg-[#1A1A1A] text-[#A6ECC8]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <MetricStrip metrics={summaryMetrics} label="Consolidated Fleet & account summary" />

                <div className="h-[290px] w-full">
                  {validPlotCount < 2 ? (
                    <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[#2E2E2E] px-4 text-center text-[12.5px] text-[#FAFAFA]/55">
                      {hp.total_points < 2
                        ? "Awaiting at least two valuation snapshots to plot consolidated Fleet performance."
                        : `Fewer than two complete consolidated observations in the ${period} window.`}
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={chartRows} margin={{ top: 8, right: 12, bottom: 2, left: 4 }}>
                        <CartesianGrid {...gridProps} stroke="rgba(250,250,250,0.06)" />
                        <XAxis
                          dataKey="t"
                          type="number"
                          scale="time"
                          domain={["dataMin", "dataMax"]}
                          ticks={timeTicks(
                            chartRows[0]?.t ?? 0,
                            chartRows[chartRows.length - 1]?.t ?? 0,
                            640,
                          ).ticks}
                          tickFormatter={(t: number) =>
                            tickLabel(t, timeTicks(chartRows[0]?.t ?? 0, chartRows[chartRows.length - 1]?.t ?? 0, 640).step)
                          }
                          {...axisProps}
                          tick={{ ...axisProps.tick, fontSize: 11 }}
                        />
                        <YAxis
                          {...axisProps}
                          width={66}
                          tick={{ ...axisProps.tick, fontSize: 11 }}
                          tickFormatter={(v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                        />
                        {measure === "pnl" ? <ReferenceLine y={0} stroke="rgba(255,255,255,0.2)" strokeDasharray="3 3" /> : null}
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
                            const r = payload?.[0]?.payload as {
                              label: string;
                              account_equity: number | null;
                              active_equity: number | null;
                              pnl: number | null;
                              completeness: string;
                              carried_forward_bots: number;
                              missing_bots: number;
                            } | undefined;
                            if (!active || !r) return null;
                            return (
                              <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2 text-[12px] text-[#FAFAFA] shadow-xl">
                                <p className="text-[11px] text-[#FAFAFA]/55">
                                  {r.label} · {r.completeness.replace(/_/g, " ")}
                                </p>
                                {r.account_equity != null ? (
                                  <p className="mt-1 flex justify-between gap-4">
                                    <span className="text-[#FAFAFA]/65">Account equity</span>
                                    <span className="font-digits tabular-nums">{fmtMoney(r.account_equity, ccy)}</span>
                                  </p>
                                ) : null}
                                <p className="flex justify-between gap-4">
                                  <span className="text-[#FAFAFA]/65">Active Fleet</span>
                                  <span className="font-digits tabular-nums">{fmtMoney(r.active_equity, ccy)}</span>
                                </p>
                                <p className="flex justify-between gap-4">
                                  <span className="text-[#FAFAFA]/65">Trading P&amp;L</span>
                                  <span className="font-digits tabular-nums">{fmtMoney(r.pnl, ccy, true)}</span>
                                </p>
                                {r.missing_bots > 0 ? (
                                  <p className="mt-1 text-[11px] text-[#FCD34D]">{r.missing_bots} active bot(s) missing valuation</p>
                                ) : r.carried_forward_bots > 0 ? (
                                  <p className="mt-1 text-[11px] text-[#FAFAFA]/55">{r.carried_forward_bots} bot(s) carried forward ≤72h</p>
                                ) : null}
                              </div>
                            );
                          }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  )}
                </div>

                {hp.account_flow_annotations.length > 0 ? (
                  <p className="text-[11.5px] text-[#FAFAFA]/55">
                    External virtual capital flows:{" "}
                    {hp.account_flow_annotations
                      .map((f) => `${new Date(f.as_of).toLocaleDateString()} (${f.event_type.replace(/_/g, " ")} ${fmtMoney(f.amount, ccy, true)})`)
                      .join(" · ")}
                  </p>
                ) : null}
              </section>
            </ComponentErrorBoundary>

            {/* 3. Balanced 2-Column Analytical Row: Capital Concentration + Operations & Signals */}
            <ComponentErrorBoundary label="Capital concentration and operational reliability">
              <div className="grid gap-2.5 lg:grid-cols-2">
                <section className={`${workspaceSurface} flex flex-col justify-between px-4 py-3.5`} aria-label="Capital concentration">
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-[13.5px] font-semibold text-[#FAFAFA]/90">Capital concentration</h3>
                      <span className="font-digits text-[11.5px] text-[#FAFAFA]/55">
                        Idle wallet:{" "}
                        {analytics.concentration.idle_wallet_share_pct != null
                          ? `${analytics.concentration.idle_wallet_share_pct.toFixed(1)}%`
                          : "—"}
                      </span>
                    </div>
                    {analytics.concentration.by_instrument.length === 0 ? (
                      <p className="text-[12.5px] text-[#FAFAFA]/55">No active bots allocated in {ccy}.</p>
                    ) : (
                      <div className="space-y-1.5 text-[12px]">
                        {analytics.concentration.by_instrument.map((ib) => (
                          <div key={ib.symbol} className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-1.5 first:border-0 first:pt-0">
                            <span className="min-w-0 truncate text-[#FAFAFA]/90">
                              <strong className="font-medium">{ib.symbol}</strong>
                              <span className="ml-1.5 text-[11px] text-[#FAFAFA]/55">
                                {ib.bot_count} bot{ib.bot_count === 1 ? "" : "s"}
                                {ib.multi_bot_overlap ? " · overlapping exposure" : ""}
                              </span>
                            </span>
                            <span className="shrink-0 font-digits tabular-nums text-[#FAFAFA]/85">
                              {fmtMoney(ib.current_equity, ccy)}
                              {ib.share_of_account_pct != null ? ` (${ib.share_of_account_pct.toFixed(1)}%)` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="mt-2.5 flex items-center justify-between border-t border-[#2E2E2E] pt-2 text-[11.5px] text-[#FAFAFA]/55">
                    <span>Bot cash / reserved: {fmtMoney(act.bot_cash, ccy)} / {fmtMoney(act.reserved_cash, ccy)}</span>
                    {analytics.concentration.has_multi_bot_instrument_overlap ? (
                      <span className="text-[#FCD34D]">Shared instrument exposure</span>
                    ) : null}
                  </div>
                </section>

                <section className={`${workspaceSurface} flex flex-col justify-between px-4 py-3.5`} aria-label="Operational and scientific reliability">
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-[13.5px] font-semibold text-[#FAFAFA]/90">Operations &amp; signals</h3>
                        <span className="rounded border border-[#2E2E2E] bg-[#141414] px-1.5 py-0.5 font-digits text-[10.5px] text-[#FAFAFA]/60">
                          {period}
                        </span>
                      </div>
                      <span className="flex shrink-0 gap-3 text-[12px]">
                        <Link to={to.bots} className="text-[#FAFAFA]/60 hover:text-[#FAFAFA]">Bots</Link>
                        <Link to={to.trades} className="text-[#FAFAFA]/60 hover:text-[#FAFAFA]">Trades</Link>
                        <Link to="/tools/deploy/fleet/activity" className="text-[#FAFAFA]/60 hover:text-[#FAFAFA]">Activity</Link>
                      </span>
                    </div>

                    {opsSummary ? (
                      <p className="mb-2 text-[12.5px] text-[#FAFAFA]/85">
                        <span className="font-digits tabular-nums">{opsSummary.active_healthy}</span> healthy ·{" "}
                        <span className="font-digits tabular-nums">{opsSummary.waiting_market_data}</span> awaiting data ·{" "}
                        <span className="font-digits tabular-nums">{opsSummary.paused + opsSummary.paused_managing_positions}</span> paused ·{" "}
                        <span className={opsSummary.retrying > 0 ? "text-[#FCD34D]" : ""}>
                          <span className="font-digits tabular-nums">{opsSummary.retrying}</span> retrying
                        </span>{" "}
                        ·{" "}
                        <span className={opsSummary.blocked > 0 ? "text-[#FCA5A5]" : ""}>
                          <span className="font-digits tabular-nums">{opsSummary.blocked}</span> blocked
                        </span>
                      </p>
                    ) : null}

                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px] sm:grid-cols-3">
                      <div>
                        <dt className="text-[#FAFAFA]/55">Prediction cohort</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">
                          {sci.valid_predictions} ({sci.buy_predictions} BUY)
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#FAFAFA]/55">Cohort exec / closed</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">
                          {sci.funnel.executed_entries} / {sci.funnel.cohort_closed_trades ?? sci.funnel.closed_trades}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#FAFAFA]/55">Period closed trades</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">{analytics.trading.period.closed_trades}</dd>
                      </div>
                      <div>
                        <dt className="text-[#FAFAFA]/55">Decision success</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">
                          {op.observed_decision_success_rate_pct != null
                            ? `${op.observed_decision_success_rate_pct.toFixed(1)}% (${op.logical_decisions_completed}/${op.observed_decision_denominator})`
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#FAFAFA]/55">Missed / deferred</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">
                          {op.missed_eligible_decisions} / {op.capacity_deferrals}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#FAFAFA]/55">Median latency</dt>
                        <dd className="font-digits tabular-nums text-[#FAFAFA]">
                          {op.median_duration_ms != null ? `${(op.median_duration_ms / 1000).toFixed(1)}s` : "—"}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#2E2E2E] pt-2 text-[11.5px] text-[#FAFAFA]/60">
                    <span className="inline-flex items-center gap-1.5">
                      Classification (P / R / F1): <strong className="font-digits text-[#FAFAFA]/55">—</strong>
                      <WorkspaceInfo label="Scientific classification accuracy">
                        <p>{sci.classification_accuracy.reason}</p>
                      </WorkspaceInfo>
                    </span>
                    <span>
                      {opsSummary?.scheduler?.enabled
                        ? opsSummary.scheduler.mode === "in_process"
                          ? "Scheduler: local in-process"
                          : "Scheduler: external"
                        : "Scheduler: disabled"}
                    </span>
                  </div>
                </section>
              </div>
            </ComponentErrorBoundary>

            {/* 4. Single Authoritative Sortable Bot Comparison Table */}
            <ComponentErrorBoundary label="Bot analytical comparison">
              <section className={`${workspaceSurface} overflow-x-auto px-4 py-3.5`} aria-label="Bot analytical comparison">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[14px] font-semibold">Bot comparison ({ccy})</h3>
                  <span className="text-[11.5px] text-[#FAFAFA]/55">
                    Unavailable values sort last · closed bots retained
                  </span>
                </div>
                <table className="w-full min-w-[820px] text-left text-[12px]">
                  <thead className="text-[#FAFAFA]/55">
                    <tr>
                      <th className="pb-2 pr-3 font-medium">Bot</th>
                      <th className="pb-2 pr-3 font-medium">State</th>
                      {(
                        [
                          ["current_equity", "Equity"],
                          ["net_trading_pnl", "Net P&L"],
                          ["return_pct", "Return"],
                          ["closed_trades", "Closed"],
                          ["win_rate", "Win rate"],
                          ["max_drawdown_pct", "Max DD"],
                        ] as [SortKey, string][]
                      ).map(([k, lbl]) => (
                        <th key={k} className="pb-2 pr-3 font-medium">
                          <button
                            type="button"
                            onClick={() => toggleSort(k)}
                            className="inline-flex items-center gap-1 hover:text-[#FAFAFA]"
                          >
                            {lbl}
                            {sortKey === k ? <span className="text-[#A6ECC8]">{sortDir === "desc" ? "↓" : "↑"}</span> : null}
                          </button>
                        </th>
                      ))}
                      <th className="pb-2 font-medium">Last prediction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedBots.map((b) => (
                      <tr key={b.bot_id} className="border-t border-[#2E2E2E] text-[#FAFAFA]/90">
                        <td className="py-1.5 pr-3">
                          <Link to={`/tools/deploy/bots/${b.bot_id}`} className="font-medium hover:text-[#A6ECC8] hover:underline">
                            {b.name}
                          </Link>
                          <span className="ml-1.5 text-[11px] text-[#FAFAFA]/50">{b.symbol}</span>
                        </td>
                        <td className="py-1.5 pr-3 capitalize text-[#FAFAFA]/70">
                          {b.lifecycle_state}
                          {!b.has_trade_evidence ? <span className="ml-1 text-[10.5px] text-[#FAFAFA]/45">(no trades)</span> : null}
                        </td>
                        <td className="py-1.5 pr-3 font-digits tabular-nums">{fmtMoney(b.current_equity, ccy)}</td>
                        <td className={`py-1.5 pr-3 font-digits tabular-nums ${
                          b.net_trading_pnl < 0 ? "text-[#FCA5A5]" : b.net_trading_pnl > 0 ? "text-[#A6ECC8]" : ""
                        }`}>
                          {fmtMoney(b.net_trading_pnl, ccy, true)}
                        </td>
                        <td className="py-1.5 pr-3 font-digits tabular-nums" title={b.return_methodology.replace(/_/g, " ")}>
                          {fmtPct(b.return_pct)}
                          {b.return_methodology === "modified_dietz_estimated" ? (
                            <span className="ml-1 text-[10px] text-[#FAFAFA]/45">est.</span>
                          ) : null}
                        </td>
                        <td className="py-1.5 pr-3 font-digits tabular-nums">{b.closed_trades}</td>
                        <td className="py-1.5 pr-3 font-digits tabular-nums">
                          {b.win_rate != null ? `${(b.win_rate * 100).toFixed(1)}%` : "—"}
                        </td>
                        <td className={`py-1.5 pr-3 font-digits tabular-nums ${
                          b.max_drawdown_pct != null && b.max_drawdown_pct < 0 ? "text-[#FCA5A5]" : ""
                        }`}>
                          {fmtPct(b.max_drawdown_pct, false)}
                        </td>
                        <td className="py-1.5 text-[#FAFAFA]/65">
                          {b.last_signal ? `${b.last_signal} · ` : ""}
                          {b.last_valid_prediction_at ? new Date(b.last_valid_prediction_at).toLocaleDateString() : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </ComponentErrorBoundary>
          </>
        )}
      </div>
    </FleetWorkspaceSkin>
  );
}
