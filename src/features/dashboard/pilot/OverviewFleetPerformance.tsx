/**
 * Prominent aggregate paper-trading Fleet performance panel for Workspace Overview (T0-C2D).
 * Reuses authoritative Fleet payload + buildChartRows — never invents valuations or curves.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { botsApi, paperWalletApi, type FleetAnalyticsPayload, type PaperWalletSummary } from "@/lib/api";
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
import type { FleetPayload, FleetRange } from "@/features/fleet/api";
import { FLEET_RANGES } from "@/features/fleet/api";
import {
  buildChartRows,
  fmtMoney,
  fmtPct,
  isInactive,
  isNum,
  ms,
  tickLabel,
  timeTicks,
  type ChartMode,
} from "@/features/fleet/lib";
import type { useFleet } from "@/features/fleet/useFleet";
import { focusRing, workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import { useElementSize } from "@/features/fleet/ui";

const SERIES_NEUTRAL = "#E5E7EB";
const SERIES_POSITIVE = "#A6ECC8";
const SERIES_NEGATIVE = "#FCA5A5";

type FleetHook = ReturnType<typeof useFleet>;

export function OverviewFleetPerformance({
  fleet,
  range,
  onRange,
}: {
  fleet: FleetHook;
  range: FleetRange;
  onRange: (r: FleetRange) => void;
}) {
  const [mode, setMode] = useState<ChartMode>("pnl");
  const [wallet, setWallet] = useState<PaperWalletSummary | null>(null);
  const [fleetAnalytics, setFleetAnalytics] = useState<FleetAnalyticsPayload | null>(null);
  const p = fleet.data;
  const bots = p?.bots.length ?? 0;
  const emptyFleet = Boolean(p && bots === 0);
  const unavailable = Boolean(fleet.error && !p);

  useEffect(() => {
    let cancelled = false;
    paperWalletApi
      .getSummary()
      .then((res) => {
        if (!cancelled) setWallet(res);
      })
      .catch(() => {
        if (!cancelled) setWallet(null);
      });
    botsApi
      .getFleetAnalytics({ period: "ALL" })
      .then((res) => {
        if (!cancelled) setFleetAnalytics(res);
      })
      .catch(() => {
        if (!cancelled) setFleetAnalytics(null);
      });
    return () => {
      cancelled = true;
    };
  }, [p]);

  const primaryWallet = wallet?.compartments.find((c) => c.currency === wallet.primary_currency) ?? wallet?.compartments[0] ?? null;

  return (
    <section
      aria-label="Fleet performance"
      className={`${workspaceSurface} flex h-full min-h-0 min-w-0 flex-col p-3.5 sm:p-4`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Fleet performance</h2>
          <span className="text-[11.5px] text-[#FAFAFA]/45">Paper · aggregate</span>
          <WorkspaceInfo label="Paper fleet performance on Overview">
            <p>Paper execution only — not realised brokerage profit.</p>
            <p>Series, opening/latest values, and KPIs come from the same Fleet aggregate endpoint as the Fleet workspace.</p>
            <p>Unavailable valuation is shown as —, never as zero.</p>
          </WorkspaceInfo>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!emptyFleet ? (
            <>
              <ModeToggle mode={mode} onMode={setMode} />
              <RangeToggle range={range} onRange={onRange} />
            </>
          ) : null}
          <Link
            to="/tools/deploy/fleet"
            className={`${focusRing} inline-flex h-7 items-center gap-1 rounded-md border border-[#2E2E2E] px-2.5 text-[11.5px] font-medium text-[#FAFAFA]/80 transition hover:border-white/25 hover:text-[#FAFAFA]`}
          >
            Fleet <ArrowUpRight className="h-3 w-3 text-[#FAFAFA]/50" aria-hidden />
          </Link>
        </div>
      </div>

      {fleet.loading && !p && !fleet.error ? (
        <div className="mt-3 flex min-h-[8rem] items-center justify-center text-[12.5px] text-[#FAFAFA]/55">
          Loading paper fleet…
        </div>
      ) : null}

      {unavailable || (fleet.error && !p) ? (
        <div className="mt-3 flex flex-1 flex-col items-start justify-center gap-2 rounded-lg border border-[#2E2E2E] bg-[#141414]/40 px-4 py-3">
          <p className="text-[12.5px] text-[#FCA5A5]">Fleet performance could not be loaded.</p>
          <button
            type="button"
            className="text-[12px] text-[#FAFAFA]/85 underline underline-offset-2 hover:text-[#FAFAFA]"
            onClick={() => fleet.refresh()}
          >
            Try again
          </button>
        </div>
      ) : null}

      {fleet.error && p ? (
        <p className="mt-1.5 text-[11.5px] text-[#FCD34D]">Showing last loaded Fleet payload. Refresh failed.</p>
      ) : null}

      {primaryWallet ? (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-1.5 text-[11.5px] text-[#FAFAFA]/65">
          <span>
            Paper account ({primaryWallet.currency}):{" "}
            <strong className="font-digits tabular-nums text-[#FAFAFA]">
              {fmtMoney(primaryWallet.account_equity, primaryWallet.currency)}
            </strong>{" "}
            total ·{" "}
            <strong className="font-digits tabular-nums text-[#FAFAFA]">
              {fmtMoney(primaryWallet.unallocated_cash, primaryWallet.currency)}
            </strong>{" "}
            unallocated wallet cash
            {fleetAnalytics && fleetAnalytics.selected_currency === primaryWallet.currency ? (
              <>
                {" · "}
                <strong
                  className={`font-digits tabular-nums ${
                    fleetAnalytics.scopes.all_deployed_including_closed.lifetime_net_trading_pnl < 0
                      ? "text-[#FCA5A5]"
                      : fleetAnalytics.scopes.all_deployed_including_closed.lifetime_net_trading_pnl > 0
                        ? "text-[#A6ECC8]"
                        : "text-[#FAFAFA]"
                  }`}
                >
                  {fmtMoney(
                    fleetAnalytics.scopes.all_deployed_including_closed.lifetime_net_trading_pnl,
                    primaryWallet.currency,
                    { signed: true },
                  )}
                </strong>{" "}
                lifetime trading P&amp;L
              </>
            ) : null}
          </span>
          <span className="text-[#FAFAFA]/45">Virtual funds only</span>
        </div>
      ) : null}

      {p && emptyFleet ? <EmptyFleetChart p={p} /> : null}
      {p && !emptyFleet ? <FleetChartBody p={p} mode={mode} /> : null}
    </section>
  );
}

function ModeToggle({ mode, onMode }: { mode: ChartMode; onMode: (m: ChartMode) => void }) {
  const opts: { id: ChartMode; label: string }[] = [
    { id: "pnl", label: "P&L" },
    { id: "equity", label: "Equity" },
    { id: "twr", label: "TWR" },
  ];
  return (
    <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Fleet chart measure">
      {opts.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={mode === o.id}
          onClick={() => onMode(o.id)}
          className={`${focusRing} h-6 rounded px-2 text-[11px] font-medium transition ${
            mode === o.id ? "bg-[#1A1A1A] text-[#FAFAFA]" : "text-[#FAFAFA]/50 hover:text-[#FAFAFA]/85"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function RangeToggle({ range, onRange }: { range: FleetRange; onRange: (r: FleetRange) => void }) {
  return (
    <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#080808] p-0.5" role="group" aria-label="Fleet time range">
      {FLEET_RANGES.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={range === r}
          onClick={() => onRange(r)}
          className={`${focusRing} h-6 rounded px-1.5 font-digits text-[11px] font-medium transition ${
            range === r ? "bg-[#1A1A1A] text-[#A6ECC8]" : "text-[#FAFAFA]/50 hover:text-[#FAFAFA]/85"
          }`}
        >
          {r}
        </button>
      ))}
    </div>
  );
}

function EmptyFleetChart({ p }: { p: FleetPayload }) {
  const archived = Object.values(p.excluded_lifecycles ?? {}).reduce((a, b) => a + b, 0);
  return (
    <div className="mt-3 flex min-h-[12rem] flex-1 flex-col justify-between rounded-lg border border-dashed border-[#2E2E2E] bg-[#090909] p-4">
      <div className="space-y-1.5">
        <p className="text-[13px] font-medium text-[#FAFAFA]/85">No paper-trading bots deployed</p>
        <p className="max-w-md text-[12px] leading-relaxed text-[#FAFAFA]/50">
          Aggregate paper equity, net P&amp;L, and time-weighted return will plot here once a model is deployed to paper execution. No synthetic curve is rendered.
          {archived > 0 ? ` ${archived} archived bot${archived === 1 ? "" : "s"} excluded.` : ""}
        </p>
      </div>

      <dl className="my-3 grid grid-cols-3 gap-3 border-y border-white/[0.06] py-2.5 text-[11.5px]">
        <div>
          <dt className="text-[#FAFAFA]/45">Valuation basis</dt>
          <dd className="mt-0.5 text-[#FAFAFA]/80">Mark-to-market</dd>
        </div>
        <div>
          <dt className="text-[#FAFAFA]/45">Execution mode</dt>
          <dd className="mt-0.5 text-[#FAFAFA]/80">Paper simulation</dd>
        </div>
        <div>
          <dt className="text-[#FAFAFA]/45">Currency</dt>
          <dd className="mt-0.5 font-digits text-[#FAFAFA]/80">{p.currency.base || "USD"}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center gap-2.5">
        <Link
          to="/tools/deploy"
          className={`${focusRing} inline-flex h-8 items-center rounded-md border border-white/20 bg-white/[0.06] px-3 text-[12px] font-medium text-[#FAFAFA] transition hover:border-[#A6ECC8]/50 hover:bg-white/[0.1]`}
        >
          Deploy paper bot
        </Link>
        <Link
          to="/tools/deploy/fleet"
          className={`${focusRing} inline-flex h-8 items-center text-[12px] text-[#FAFAFA]/60 transition hover:text-[#FAFAFA]`}
        >
          Inspect Fleet workspace
        </Link>
      </div>
    </div>
  );
}

function FleetChartBody({ p, mode }: { p: FleetPayload; mode: ChartMode }) {
  const rows = useMemo(() => buildChartRows(p, mode), [p, mode]);
  const [plotRef, plot] = useElementSize<HTMLDivElement>();
  const ccy = p.currency.base;
  const start = ms(p.window.start) ?? rows[0]?.t ?? 0;
  const end = ms(p.window.end) ?? rows[rows.length - 1]?.t ?? 0;
  const { ticks, step } = useMemo(
    () => timeTicks(start, end, Math.max(160, plot.width - 56)),
    [start, end, plot.width],
  );
  const hasValues = rows.some((r) => r.value != null);
  const inactive = isInactive(p);
  const first = rows.find((r) => r.value != null);
  const last = [...rows].reverse().find((r) => r.value != null);
  const delta =
    first && last && isNum(first.value) && isNum(last.value)
      ? mode === "twr"
        ? (1 + last.value) / (1 + first.value) - 1
        : last.value - first.value
      : null;

  const fmtPoint = (v: number | null | undefined) =>
    v == null || !isNum(v)
      ? "—"
      : mode === "twr"
        ? fmtPct(v)
        : fmtMoney(v, ccy, { signed: mode === "pnl" });

  const fmtY = (v: number) =>
    mode === "twr"
      ? fmtPct(v, Math.abs(v) < 0.01 ? 2 : 1)
      : fmtMoney(v, ccy, { compact: true, digits: Math.abs(v) < 10 ? 2 : 0, signed: mode === "pnl" });

  const strokeColor =
    !isNum(delta) || delta === 0
      ? SERIES_NEUTRAL
      : delta > 0
        ? SERIES_POSITIVE
        : SERIES_NEGATIVE;

  const live = p.health.counts.live;
  const issues = p.health.counts.error + p.health.counts.ops_stale + p.health.counts.valuation_stale;
  const kpiUnavailable = Boolean(p.kpis.unavailable);
  const netPnl = kpiUnavailable ? null : p.kpis.net_pnl;
  const equity = kpiUnavailable ? null : p.kpis.equity;
  const twr = kpiUnavailable ? null : p.kpis.twr;

  return (
    <>
      <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 border-b border-white/[0.06] pb-2.5 sm:grid-cols-4">
        <Kpi
          label="Paper net P&L"
          value={netPnl == null ? "—" : fmtMoney(netPnl, ccy, { signed: true })}
          tone={netPnl == null || netPnl === 0 ? undefined : netPnl > 0 ? "pos" : "neg"}
        />
        <Kpi label="Paper equity" value={equity == null ? "—" : fmtMoney(equity, ccy)} />
        <Kpi
          label="TWR"
          value={twr == null ? "—" : fmtPct(twr)}
          tone={twr == null || twr === 0 ? undefined : twr > 0 ? "pos" : "neg"}
        />
        <Kpi
          label={issues > 0 ? "Fleet health" : "Active bots"}
          value={issues > 0 ? `${issues} issue${issues === 1 ? "" : "s"}` : `${live} / ${p.bots.length}`}
          tone={issues > 0 ? "warn" : live > 0 ? "pos" : undefined}
        />
      </dl>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] text-[#FAFAFA]/55">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {hasValues ? (
            <>
              <span>
                Open <span className="font-digits tabular-nums text-[#FAFAFA]/85">{fmtPoint(first?.value)}</span>
              </span>
              <span aria-hidden="true" className="text-[#FAFAFA]/25">→</span>
              <span>
                Latest <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtPoint(last?.value)}</span>
              </span>
              <span>
                Δ{" "}
                <span
                  className="font-digits font-medium tabular-nums"
                  style={{ color: strokeColor }}
                >
                  {mode === "twr" ? fmtPct(delta) : fmtMoney(delta, ccy, { signed: true })}
                </span>
              </span>
            </>
          ) : (
            <span className="text-[#FAFAFA]/45">
              {inactive ? "Inactive baseline — no historical observations" : "No valuations recorded in this range"}
            </span>
          )}
        </div>
        {hasValues ? (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#FAFAFA]/50">
            <span className="h-0.5 w-3 rounded-full" style={{ background: strokeColor }} />
            Aggregate ({p.bots.length} bot{p.bots.length === 1 ? "" : "s"})
          </span>
        ) : null}
      </div>

      <div ref={plotRef} className="mt-1.5 min-h-[10.5rem] w-full flex-1">
        {!hasValues ? (
          <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[#2E2E2E] px-3 text-center text-[12px] leading-snug text-[#FAFAFA]/50">
            {inactive
              ? "Fleet history begins with the first paper valuation. No curve is fabricated."
              : "No valuations in this window — distinct from a flat zero P&L."}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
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
                allowDataOverflow
              />
              <YAxis
                {...axisProps}
                width={50}
                tickFormatter={fmtY}
                tick={{ ...axisProps.tick, fontSize: 10.5, fill: "rgba(250,250,250,0.48)" }}
                domain={["auto", "auto"]}
                tickCount={4}
              />
              {mode !== "equity" ? <ReferenceLine y={0} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 3" /> : null}
              <Line
                dataKey="value"
                type="stepAfter"
                stroke={strokeColor}
                strokeWidth={1.75}
                dot={false}
                isAnimationActive={false}
                connectNulls={false}
              />
              <Tooltip
                cursor={{ stroke: "rgba(255,255,255,0.22)" }}
                isAnimationActive={false}
                content={({ active, payload }) => {
                  const r = payload?.[0]?.payload as
                    | { t?: number; netPnl?: number | null; equity?: number | null; twr?: number | null }
                    | undefined;
                  if (!active || !r) return null;
                  return (
                    <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5 text-[12px] text-[#FAFAFA] shadow-xl">
                      <p className="text-[11px] text-[#FAFAFA]/50">{r.t ? new Date(r.t).toLocaleString() : ""}</p>
                      <p className="mt-1 flex justify-between gap-4">
                        <span className="text-[#FAFAFA]/60">Net P&amp;L</span>
                        <span className="font-digits tabular-nums">{fmtMoney(r.netPnl ?? null, ccy, { signed: true })}</span>
                      </p>
                      <p className="flex justify-between gap-4">
                        <span className="text-[#FAFAFA]/60">Equity</span>
                        <span className="font-digits tabular-nums">{fmtMoney(r.equity ?? null, ccy)}</span>
                      </p>
                      <p className="flex justify-between gap-4">
                        <span className="text-[#FAFAFA]/60">TWR</span>
                        <span className="font-digits tabular-nums">{fmtPct(r.twr ?? null)}</span>
                      </p>
                    </div>
                  );
                }}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </>
  );
}

function Kpi({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "pos" | "neg" | "warn";
}) {
  const color =
    tone === "pos"
      ? "text-[#A6ECC8]"
      : tone === "neg"
        ? "text-[#FCA5A5]"
        : tone === "warn"
          ? "text-[#FCD34D]"
          : "text-[#FAFAFA]";
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-snug text-[#FAFAFA]/50">{label}</dt>
      <dd className={`mt-0.5 truncate font-digits text-[15px] font-semibold tabular-nums ${color}`}>{value}</dd>
    </div>
  );
}
