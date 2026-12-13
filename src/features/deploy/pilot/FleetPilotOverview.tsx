import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { FleetPayload, FleetRange } from "@/features/fleet/api";
import { useFleet } from "@/features/fleet/useFleet";
import { fmtAge, fmtMoney, fmtPct, isNum, type ChartMode } from "@/features/fleet/lib";
import { FleetWorkspaceSkin } from "@/features/fleet/skin";
import { EquityPanel } from "@/features/fleet/panels/EquityPanel";
import { FleetTable } from "@/features/fleet/panels/FleetTable";
import { DailyPnlPanel } from "@/features/fleet/panels/DailyPnlPanel";
import { ContributionPanel } from "@/features/fleet/panels/ContributionPanel";
import { ExposurePanel } from "@/features/fleet/panels/ExposurePanel";
import { HealthEventsPanel } from "@/features/fleet/panels/HealthEventsPanel";
import { ActivitySwimlane } from "@/features/fleet/panels/ActivitySwimlane";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { WarningNote } from "@/features/workspace/fields";
import { useFleetDestinations } from "@/features/fleet/destinations";

function useNow(stepMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return now;
}

function signed(v: number | null | undefined): "negative" | undefined {
  return typeof v === "number" && v < 0 ? "negative" : undefined;
}

function metrics(p: FleetPayload): { primary: WorkspaceMetric[]; secondary: WorkspaceMetric[] } {
  const k = p.kpis;
  const ccy = p.currency.base;
  const dd = k.max_drawdown;
  const day = k.pnl_24h;
  const wr = k.win_rate;
  return {
    primary: [
      { id: "equity", label: `Paper equity${ccy ? ` · ${ccy}` : ""}`, value: k.unavailable ? "—" : fmtMoney(k.equity, ccy), unavailable: !!k.unavailable, note: k.unavailable },
      { id: "capital", label: "Contributed capital", value: k.unavailable ? "—" : fmtMoney(k.contributed_capital, ccy), unavailable: !!k.unavailable, note: k.unavailable },
      { id: "twr", label: "Time-weighted return", value: fmtPct(k.twr), tone: signed(k.twr), unavailable: k.twr == null, note: k.twr == null ? "No valuation history." : undefined },
      { id: "net", label: "Net P&L", value: fmtMoney(k.net_pnl, ccy, { signed: true }), tone: signed(k.net_pnl), unavailable: !isNum(k.net_pnl) },
    ],
    secondary: [
      { id: "day", label: "24-hour P&L", value: fmtMoney(day?.value, ccy, { signed: true }), tone: signed(day?.value), unavailable: !!day?.unavailable || day?.value == null, note: day?.unavailable },
      { id: "dd", label: "Maximum drawdown", value: isNum(dd?.value) ? fmtPct(dd?.value, 2) : "—", tone: isNum(dd?.value) && (dd?.value ?? 0) < 0 ? "negative" : undefined, unavailable: !isNum(dd?.value), note: dd?.unavailable },
      { id: "exp", label: "Gross exposure", value: fmtPct(k.gross_exposure?.value, 1, false), unavailable: k.gross_exposure?.value == null, note: k.gross_exposure ? undefined : "No capital in fleet totals." },
      {
        id: "win",
        label: "Win rate",
        value: wr && wr.n > 0 && wr.value != null ? fmtPct(wr.value, 0, false) : "—",
        unavailable: !wr || wr.n === 0,
        note: wr ? (wr.n > 0 ? undefined : "No closed trades.") : "Not recorded.",
      },
    ],
  };
}

export function FleetPilotOverview() {
  const [range, setRange] = useState<FleetRange>("1W");
  const [mode, setMode] = useState<ChartMode>("pnl");
  const [breakdown, setBreakdown] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const fleet = useFleet(range);
  const now = useNow(5000);
  const to = useFleetDestinations();
  const p = fleet.data;

  if (!p) {
    return (
      <div className="flex h-full items-center justify-center">
        {fleet.loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading fleet…</p> : (
          <p className="text-[13px] text-[#FCA5A5]">Fleet data could not be loaded{fleet.error ? `: ${fleet.error}` : ""}. <button type="button" className="underline" onClick={fleet.refresh}>Retry</button></p>
        )}
      </div>
    );
  }

  const m = metrics(p);
  const c = p.health.counts;
  const r = p.health.runs_24h;
  const material = p.limitations.filter((text) => /excluded|converted|exchange-rate/i.test(text));
  const k = p.kpis;

  return (
    <FleetWorkspaceSkin>
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto">
        {fleet.fixture ? <WarningNote>Fixture “{fleet.fixture}”. Development preview, not this account.</WarningNote> : null}
        {fleet.error ? <WarningNote>Refresh failed ({fleet.error}). Showing data from {fmtAge(fleet.okAt ? (now - fleet.okAt) / 1000 : null)} ago.</WarningNote> : null}
        <MetricStrip metrics={m.primary} label="Fleet totals" />
        <MetricStrip metrics={m.secondary} label="Return and exposure" />
        <p className="px-1 text-[13px] leading-snug text-[#FAFAFA]/70">
          Realised {fmtMoney(k.realized_pnl, p.currency.base, { signed: true })} · Unrealised {fmtMoney(k.unrealized_pnl, p.currency.base, { signed: true })}.
          These totals include bots still in the monetary aggregate. Closed and archived bots are omitted because closure time is not stored.
        </p>
        {material.map((text) => <p key={text} className="px-1 text-[13px] leading-snug text-[#FCD34D]">{text}</p>)}
        <div className="grid min-h-[320px] flex-[1.45] gap-2 lg:grid-cols-[minmax(0,1.65fr)_minmax(17rem,0.72fr)]">
          <EquityPanel p={p} range={range} onRange={setRange} mode={mode} onMode={setMode} breakdown={breakdown} onBreakdown={setBreakdown} hovered={hovered} showUnderwater loadingRange={fleet.loading} />
          <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2">
            <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2" aria-label="Operational health">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-medium text-[#FAFAFA]/70">Operational health</h2>
                <span className="flex gap-3 text-[12px]">
                  <Link to={to.bots} className="text-[#FAFAFA]/55 hover:text-[#FAFAFA]">Bots</Link>
                  <Link to={to.trades} className="text-[#FAFAFA]/55 hover:text-[#FAFAFA]">Trades</Link>
                  <Link to="/tools/deploy/fleet/activity" className="text-[#FAFAFA]/55 hover:text-[#FAFAFA]">Activity</Link>
                </span>
              </div>
              <p className="text-[13px] leading-snug text-[#FAFAFA]">
                <span className="font-digits tabular-nums">{c.live}</span> live · <span className="font-digits tabular-nums">{c.paused}</span> paused · <span className={c.error ? "text-[#FCA5A5]" : ""}><span className="font-digits tabular-nums">{c.error}</span> error</span> · <span className="font-digits tabular-nums">{c.expired}</span> expired
              </p>
              <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]/60">
                Flags, which can overlap: {c.ops_stale} ops-stale, {c.valuation_stale} valuation-stale. 24 h runs: {r.ok} succeeded, {r.error} failed, {r.buy} buy. Live does not mean the latest run succeeded. Scheduler availability is not known here.
              </p>
            </section>
            <FleetTable p={p} hovered={hovered} onHover={setHovered} compact activity={false} />
          </div>
        </div>
        <div className="grid min-h-[200px] flex-[0.72] gap-2 md:grid-cols-3">
          <DailyPnlPanel p={p} />
          <ExposurePanel p={p} hovered={hovered} />
          <ContributionPanel p={p} hovered={hovered} onHover={setHovered} />
        </div>
        <div className="grid min-h-[188px] flex-[0.62] gap-2 lg:grid-cols-[minmax(0,1.45fr)_minmax(16rem,0.7fr)]">
          <ActivitySwimlane p={p} hovered={hovered} onHover={setHovered} />
          <HealthEventsPanel p={p} now={now} />
        </div>
        <details className="px-1 pb-1 text-[13px] text-[#FAFAFA]/55">
          <summary className="cursor-pointer">How these totals are built</summary>
          {p.limitations.map((text) => <p key={text} className="mt-1">{text}</p>)}
        </details>
      </div>
    </FleetWorkspaceSkin>
  );
}
