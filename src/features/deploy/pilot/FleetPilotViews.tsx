import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { botsApi, dashboardApi, type Bot, type DashboardEquitySeries, type DashboardTradeRow } from "@/lib/api";
import { formatSignedUsd } from "@/components/dashboard/dashboardMetrics";
import { useFleet } from "@/features/fleet/useFleet";
import { fmtAge } from "@/features/fleet/lib";
import { ActivitySwimlane } from "@/features/fleet/panels/ActivitySwimlane";
import { describeFleetEvent } from "@/features/fleet/panels/HealthEventsPanel";
import { WarningNote } from "@/features/workspace/fields";
import { workspaceSurface } from "@/features/workspace/layout";

const BOT = (id: string) => `/tools/deploy/bots/${encodeURIComponent(id)}`;

export function FleetBotsView() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [series, setSeries] = useState<DashboardEquitySeries[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, bundle] = await Promise.all([botsApi.listBots(), dashboardApi.getBundle()]);
      setBots(list);
      setSeries(bundle.equity_by_bot ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your bots");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-[#FAFAFA]/60">Non-archived bots, newest first. The same actions as the bot directory.</p>
        <Link to="/tools/deploy" className="rounded-lg bg-[#FAFAFA] px-3 py-1.5 text-[13px] font-semibold text-black">New deployment</Link>
      </div>
      {error ? <p className="text-[13px] text-[#FCA5A5]">{error}</p> : null}
      {loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading bots…</p> : null}
      {!loading && bots.length === 0 ? (
        <p className="text-[13px] text-[#FAFAFA]/70">No bots yet. <Link to="/tools/deploy" className="text-[#FAFAFA] underline">Deploy a paper bot</Link></p>
      ) : null}
      {bots.length ? (
        <div className={`${workspaceSurface} min-h-0 flex-1 overflow-auto`}>
          <table className="w-full min-w-[1080px] text-left text-[13px]">
            <thead className="sticky top-0 bg-[#0D0D0D] text-[#FAFAFA]/55">
              <tr>
                {["Bot", "Lifecycle", "Status", "Signal", "Score", "Next slot", "Capital", "Last equity", "Return", "Error", "Actions"].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bots.map((bot) => {
                const points = series.find((s) => s.bot_id === bot.id)?.points ?? [];
                const last = points.length ? points[points.length - 1] : null;
                const start = bot.starting_capital;
                const ret = last && start != null && start > 0 ? ((last.total_equity - start) / start) * 100 : null;
                const ls = bot.lifecycle_state ?? "active";
                return (
                  <tr key={bot.id} className="border-t border-[#2E2E2E]">
                    <td className="px-3 py-2">
                      <Link to={BOT(bot.id)} className="font-medium text-[#FAFAFA] hover:text-[#FAFAFA]">{bot.symbol}</Link>
                      <span className="mt-0.5 block text-[#FAFAFA]/55">{bot.name || "Unnamed"} · {bot.model_filename || "Model name not recorded"}</span>
                    </td>
                    <td className="px-3 py-2">{ls}</td>
                    <td className="px-3 py-2">{bot.derived_status || "Not recorded"}</td>
                    <td className="px-3 py-2">{bot.last_signal || "Not recorded"}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">{bot.last_confidence == null ? "—" : bot.last_confidence.toFixed(4)}</td>
                    <td className="px-3 py-2">{bot.next_scheduled_run_iso ? new Date(bot.next_scheduled_run_iso).toLocaleString() : "Not recorded"}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">{start == null ? "—" : `$${start.toFixed(2)}`}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">{last ? `$${last.total_equity.toFixed(2)}` : "—"}</td>
                    <td className={`px-3 py-2 font-digits tabular-nums ${ret != null && ret < 0 ? "text-[#FCA5A5]" : "text-[#FAFAFA]"}`}>{ret == null ? "—" : `${ret.toFixed(2)}%`}</td>
                    <td className="max-w-[14rem] px-3 py-2 text-[#FCA5A5]">{bot.last_error || "—"}</td>
                    <td className="px-3 py-2">
                      <BotActions botId={bot.id} lifecycle={ls} busy={busy} act={act} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function BotActions({ botId, lifecycle, busy, act }: { botId: string; lifecycle: string; busy: string | null; act: (key: string, fn: () => Promise<unknown>) => void }) {
  const canPause = lifecycle === "active";
  const canResume = lifecycle === "paused";
  const canClose = lifecycle !== "closed" && lifecycle !== "archived";
  const canArchive = lifecycle !== "archived";
  const off = !!busy;
  return (
    <div className="flex flex-wrap gap-1">
      {canPause ? <Mini disabled={off} onClick={() => void act(`${botId}:run`, () => botsApi.runNow(botId))}>Run now</Mini> : null}
      {canPause ? <Mini disabled={off} onClick={() => void act(`${botId}:pause`, () => botsApi.pauseBot(botId))}>Pause</Mini> : null}
      {canResume ? <Mini disabled={off} onClick={() => void act(`${botId}:resume`, () => botsApi.resumeBot(botId))}>Resume</Mini> : null}
      {canClose ? (
        <Mini
          danger
          disabled={off}
          onClick={() => {
            if (!window.confirm("Close all open positions at market prices and stop this bot? Future scheduled runs will not execute.")) return;
            void act(`${botId}:close`, () => botsApi.closeBot(botId));
          }}
        >
          Close
        </Mini>
      ) : null}
      {canArchive ? (
        <Mini
          disabled={off}
          onClick={() => {
            if (!window.confirm("Archive this bot? It will disappear from the active dashboard overview. You can still access it by ID if needed.")) return;
            void act(`${botId}:archive`, () => botsApi.archiveBot(botId));
          }}
        >
          Archive
        </Mini>
      ) : null}
    </div>
  );
}

function Mini({ children, onClick, disabled, danger }: { children: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={`rounded-md border px-2 py-1 text-[12px] disabled:opacity-40 ${danger ? "border-[#FCA5A5]/40 text-[#FCA5A5]" : "border-[#2E2E2E] text-[#FAFAFA]/80"}`}>
      {children}
    </button>
  );
}

export function FleetTradesView() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [trades, setTrades] = useState<DashboardTradeRow[]>([]);
  const [filterBotId, setFilterBotId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, rows] = await Promise.all([botsApi.listBots(), dashboardApi.listTrades()]);
      setBots(list);
      setTrades(rows);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load trades");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => (filterBotId ? trades.filter((t) => t.bot_id === filterBotId) : trades), [trades, filterBotId]);
  const byBot = useMemo(() => {
    const m = new Map<string, DashboardTradeRow[]>();
    for (const t of trades) {
      const arr = m.get(t.bot_id) ?? [];
      arr.push(t);
      m.set(t.bot_id, arr);
    }
    return m;
  }, [trades]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-[13px] text-[#FAFAFA]/70" htmlFor="fleet-trade-bot">Bot</label>
        <select id="fleet-trade-bot" value={filterBotId} onChange={(e) => setFilterBotId(e.target.value)} className="h-10 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 text-[13px]">
          <option value="">All bots</option>
          {bots.map((b) => <option key={b.id} value={b.id}>{b.name || b.symbol}</option>)}
        </select>
      </div>
      {error ? <p className="text-[13px] text-[#FCA5A5]">{error}</p> : null}
      {loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading trades…</p> : null}
      {!loading && filtered.length === 0 ? <p className="text-[13px] text-[#FAFAFA]/70">No trades yet.</p> : null}
      {filtered.length ? <TradeTable rows={filtered} showBot /> : null}
      {!filterBotId && !loading && trades.length > 0 ? (
        <div className="space-y-4">
          <h2 className="text-[17px] font-semibold">Per bot</h2>
          {Array.from(byBot.entries()).map(([id, rows]) => (
            <section key={id}>
              <p className="mb-2 text-[13px]">
                <Link to={BOT(id)} className="text-[#FAFAFA] hover:text-[#FAFAFA]">{rows[0]?.bot_name ?? id}</Link>
                <span className="ml-2 text-[#FAFAFA]/45">{rows.length}</span>
              </p>
              <TradeTable rows={rows} showBot={false} />
            </section>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TradeTable({ rows, showBot }: { rows: DashboardTradeRow[]; showBot: boolean }) {
  return (
    <div className={`${workspaceSurface} overflow-x-auto`}>
      <table className="w-full min-w-[860px] text-left text-[13px]">
        <thead className="text-[#FAFAFA]/55">
          <tr>
            {["Id", ...(showBot ? ["Bot"] : []), "Symbol", "Entry", "Exit", "Status", "P&L", "P&L %"].map((h) => (
              <th key={h} className="px-3 py-2 font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id} className="border-t border-[#2E2E2E]">
              <td className="px-3 py-1.5 font-digits">{t.id}</td>
              {showBot ? <td className="px-3 py-1.5"><Link to={BOT(t.bot_id)} className="hover:text-[#FAFAFA]">{t.bot_name}</Link></td> : null}
              <td className="px-3 py-1.5">{t.symbol}</td>
              <td className="px-3 py-1.5">{fmtDay(t.entry_date)}</td>
              <td className="px-3 py-1.5">{t.exit_date ? fmtDay(t.exit_date) : "—"}</td>
              <td className="px-3 py-1.5">{t.status}</td>
              <td className={`px-3 py-1.5 font-digits tabular-nums ${t.pnl_amount != null && t.pnl_amount < 0 ? "text-[#FCA5A5]" : ""}`}>{t.pnl_amount == null ? "—" : formatSignedUsd(t.pnl_amount)}</td>
              <td className="px-3 py-1.5 font-digits tabular-nums">{t.pnl_pct == null ? "—" : `${t.pnl_pct.toFixed(2)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FleetActivityView() {
  const [hovered, setHovered] = useState<string | null>(null);
  const fleet = useFleet("1W");
  const p = fleet.data;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-[#FAFAFA]/60">The swimlane is the last 24 hours. The event list is the recorded recent errors, deployments and trades.</p>
        {fleet.error && p ? <WarningNote>Refresh failed ({fleet.error}). Showing data from {fmtAge(fleet.okAt ? (Date.now() - fleet.okAt) / 1000 : null)} ago.</WarningNote> : null}
      </div>
      {!p && fleet.loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading activity…</p> : null}
      {!p && !fleet.loading ? (
        <p className="text-[13px] text-[#FCA5A5]">Activity could not be loaded. <button type="button" className="underline" onClick={fleet.refresh}>Retry</button></p>
      ) : null}
      {p ? (
        <div className={`grid min-h-0 flex-1 gap-3 ${p.events.length ? "lg:grid-cols-[minmax(0,1.5fr)_minmax(16rem,0.7fr)]" : ""}`}>
          <div className="h-full min-h-[280px] min-w-0">
            <ActivitySwimlane p={p} hovered={hovered} onHover={setHovered} />
          </div>
          {p.events.length ? (
            <div className={`${workspaceSurface} min-h-0 overflow-auto px-3 py-3`}>
              <h2 className="mb-2 text-[13px] font-medium">Events</h2>
              <ul className="space-y-2">
                {p.events.map((e, i) => {
                  const d = describeFleetEvent(e, p.currency.base);
                  return (
                    <li key={`${e.kind}${e.bot_id}${e.t}${i}`} className="text-[13px] leading-snug">
                      <Link to={BOT(e.bot_id)} className="text-[#FAFAFA] hover:text-[#FAFAFA]">{p.bots.find((b) => b.id === e.bot_id)?.symbol ?? "bot"}</Link>
                      <span className="mx-1 text-[#FAFAFA]/35">{e.kind}</span>
                      <span className={d.tone === "error" ? "text-[#FCA5A5]" : "text-[#FAFAFA]/75"}>{d.text}</span>
                      <span className="mt-0.5 block text-[#FAFAFA]/45">{new Date(e.t).toLocaleString()}{e.precise === false ? " · bar date" : ""}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="text-[13px] text-[#FAFAFA]/60">No errors, deployments or trades in this window.</p>
          )}
        </div>
      ) : null}
      {p ? <p className="text-[13px] text-[#FAFAFA]/45">Base currency {p.currency.base ?? "not set"}. Converted totals include the exchange-rate move. Bots without a rate stay out of the aggregate.</p> : null}
    </div>
  );
}

function fmtDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
