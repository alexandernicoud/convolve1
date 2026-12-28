import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Activity as ActivityIcon, ArrowLeftRight, Bot as BotIcon, Search } from "lucide-react";
import {
  botsApi,
  dashboardApi,
  type Bot,
  type DashboardTradeRow,
  type FleetAnalyticsBotRow,
  type FleetAnalyticsPayload,
} from "@/lib/api";
import { formatSignedUsd } from "@/components/dashboard/dashboardMetrics";
import { useFleet } from "@/features/fleet/useFleet";
import { fmtAge } from "@/features/fleet/lib";
import { describeFleetEvent } from "@/features/fleet/panels/HealthEventsPanel";
import { WarningNote } from "@/features/workspace/fields";
import { workspaceSurface } from "@/features/workspace/layout";

const BOT = (id: string) => `/tools/deploy/bots/${encodeURIComponent(id)}`;

type BotSortKey = "current_equity" | "net_trading_pnl" | "return_pct" | "closed_trades" | "win_rate" | "max_drawdown_pct";

function fmtCcy(v: number | null | undefined, ccy: string, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : v < 0 ? "−" : "";
  return `${sign}${ccy} ${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPctVal(v: number | null | undefined, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export function FleetBotsView() {
  const [params, setParams] = useSearchParams();
  const rawFilter = params.get("filter");
  const filter: "all" | "active" | "paused" | "closed" | "profitable" =
    rawFilter === "active" || rawFilter === "paused" || rawFilter === "closed" || rawFilter === "profitable"
      ? rawFilter
      : "all";
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<BotSortKey>("net_trading_pnl");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [bots, setBots] = useState<Bot[]>([]);
  const [analytics, setAnalytics] = useState<FleetAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const setFilter = (next: "all" | "active" | "paused" | "closed" | "profitable") => {
    setParams(
      (cur) => {
        const p = new URLSearchParams(cur);
        if (next === "all") p.delete("filter");
        else p.set("filter", next);
        return p;
      },
      { replace: true },
    );
  };

  const load = useCallback(async () => {
    try {
      const [list, an] = await Promise.all([
        botsApi.listBots(),
        botsApi.getFleetAnalytics({ period: "ALL" }).catch(() => null),
      ]);
      setBots(list);
      setAnalytics(an);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load bots.");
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

  const rows = useMemo(() => {
    const byId = new Map<string, FleetAnalyticsBotRow>((analytics?.bots ?? []).map((r) => [r.bot_id, r]));
    const q = query.trim().toLowerCase();
    const list = bots
      .map((bot) => ({ bot, an: byId.get(bot.id) ?? null }))
      .filter(({ bot, an }) => {
        const ls = (bot.lifecycle_state ?? "active").toLowerCase();
        if (filter === "active" && ls !== "active") return false;
        if (filter === "paused" && ls !== "paused") return false;
        if (filter === "closed" && ls !== "closed" && ls !== "archived") return false;
        if (filter === "profitable" && !((an?.net_trading_pnl ?? 0) > 0)) return false;
        if (q) {
          const hay = `${bot.name ?? ""} ${bot.symbol} ${bot.model_filename ?? ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    list.sort((a, b) => {
      const av = a.an?.[sortKey] ?? null;
      const bv = b.an?.[sortKey] ?? null;
      if (av == null && bv == null) return (a.bot.name || a.bot.symbol).localeCompare(b.bot.name || b.bot.symbol);
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortDir === "desc" ? bv - av : av - bv;
    });
    return list;
  }, [bots, analytics, filter, query, sortKey, sortDir]);

  const toggleSort = (k: BotSortKey) => {
    if (sortKey === k) setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setSortKey(k);
      setSortDir("desc");
    }
  };

  const ccy = analytics?.selected_currency ?? "USD";

  if (!loading && !error && bots.length === 0) {
    return (
      <section className={`${workspaceSurface} flex flex-col items-center justify-center px-6 py-16 text-center`}>
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414]">
          <BotIcon className="h-5 w-5 text-[#FAFAFA]/70" aria-hidden />
        </div>
        <h2 className="text-[16px] font-semibold text-[#FAFAFA]">No bots deployed</h2>
        <p className="mt-1 text-[13px] text-[#FAFAFA]/55">
          Deploy a trained model to start scheduled paper trading.
        </p>
        <Link
          to="/tools/deploy"
          className="mt-5 rounded-full bg-[#FAFAFA] px-5 py-2 text-[13px] font-semibold text-black transition hover:bg-white"
        >
          Deploy bot
        </Link>
      </section>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#FAFAFA]/40" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search bots…"
              aria-label="Search bots"
              className="h-8 w-44 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] pl-8 pr-2.5 text-[12.5px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/35 focus:border-white/30 focus:outline-none"
            />
          </div>
          <div className="inline-flex rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] p-0.5" role="group" aria-label="Filter bots">
            {(
              [
                ["all", `All (${bots.length})`],
                ["active", "Active"],
                ["paused", "Paused"],
                ["closed", "Closed"],
                ["profitable", "Profitable"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={`h-7 rounded-md px-2.5 text-[12px] font-medium transition ${
                  filter === key ? "bg-[#141414] text-[#FAFAFA]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <Link to="/tools/deploy" className="rounded-full bg-[#FAFAFA] px-3.5 py-1.5 text-[12.5px] font-semibold text-black hover:bg-white">
          Deploy bot
        </Link>
      </div>

      {error ? <p className="text-[13px] text-[#FCA5A5]">{error}</p> : null}
      {loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading bots…</p> : null}

      {!loading && bots.length > 0 && rows.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3 text-[13px] text-[#FAFAFA]/65">
          <span>No bots match the current filter.</span>
          <button
            type="button"
            onClick={() => {
              setFilter("all");
              setQuery("");
            }}
            className="text-[#FAFAFA] underline underline-offset-2"
          >
            Reset filters
          </button>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div className={`${workspaceSurface} min-h-0 flex-1 overflow-auto`}>
          <table className="w-full min-w-[960px] text-left text-[12.5px]">
            <thead className="sticky top-0 bg-[#0D0D0D] text-[#FAFAFA]/55">
              <tr>
                <th className="px-3 py-2 font-medium">Bot</th>
                <th className="px-3 py-2 font-medium">Status</th>
                {(
                  [
                    ["current_equity", "Equity"],
                    ["net_trading_pnl", "Net P&L"],
                    ["return_pct", "Return"],
                    ["closed_trades", "Closed"],
                    ["win_rate", "Win rate"],
                    ["max_drawdown_pct", "Max DD"],
                  ] as [BotSortKey, string][]
                ).map(([k, lbl]) => (
                  <th key={k} className="px-3 py-2 font-medium">
                    <button type="button" onClick={() => toggleSort(k)} className="inline-flex items-center gap-1 hover:text-[#FAFAFA]">
                      {lbl}
                      {sortKey === k ? <span className="text-[#A6ECC8]">{sortDir === "desc" ? "↓" : "↑"}</span> : null}
                    </button>
                  </th>
                ))}
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ bot, an }) => {
                const ls = bot.lifecycle_state ?? "active";
                const rowCcy = an?.currency ?? ccy;
                return (
                  <tr key={bot.id} className="border-t border-[#2E2E2E]">
                    <td className="px-3 py-2">
                      <Link to={BOT(bot.id)} className="font-medium text-[#FAFAFA] hover:text-[#A6ECC8] hover:underline">
                        {bot.name || bot.symbol}
                      </Link>
                      <span className="ml-1.5 font-digits text-[11.5px] text-[#FAFAFA]/50">{bot.symbol}</span>
                    </td>
                    <td className="px-3 py-2 capitalize text-[#FAFAFA]/70">{ls}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">{fmtCcy(an?.current_equity, rowCcy)}</td>
                    <td className={`px-3 py-2 font-digits tabular-nums ${(an?.net_trading_pnl ?? 0) < 0 ? "text-[#FCA5A5]" : (an?.net_trading_pnl ?? 0) > 0 ? "text-[#A6ECC8]" : ""}`}>
                      {fmtCcy(an?.net_trading_pnl, rowCcy, true)}
                    </td>
                    <td className="px-3 py-2 font-digits tabular-nums">{fmtPctVal(an?.return_pct)}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">{an?.closed_trades ?? "—"}</td>
                    <td className="px-3 py-2 font-digits tabular-nums">
                      {an?.win_rate != null ? `${(an.win_rate * 100).toFixed(1)}%` : "—"}
                    </td>
                    <td className={`px-3 py-2 font-digits tabular-nums ${(an?.max_drawdown_pct ?? 0) < 0 ? "text-[#FCA5A5]" : ""}`}>
                      {fmtPctVal(an?.max_drawdown_pct, false)}
                    </td>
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

function BotActions({
  botId,
  lifecycle,
  busy,
  act,
}: {
  botId: string;
  lifecycle: string;
  busy: string | null;
  act: (key: string, fn: () => Promise<unknown>) => void;
}) {
  const canPause = lifecycle === "active";
  const canResume = lifecycle === "paused";
  const canClose = lifecycle !== "closed" && lifecycle !== "archived";
  const canArchive = lifecycle !== "archived";
  const off = !!busy;
  return (
    <div className="flex flex-wrap gap-1">
      {canPause ? <Mini disabled={off} onClick={() => void act(`${botId}:pause`, () => botsApi.pauseBot(botId))}>Pause</Mini> : null}
      {canResume ? <Mini disabled={off} onClick={() => void act(`${botId}:resume`, () => botsApi.resumeBot(botId))}>Resume</Mini> : null}
      {canClose ? (
        <Mini
          danger
          disabled={off}
          onClick={() => {
            if (!window.confirm("Close all open positions and stop this bot?")) return;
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
            if (!window.confirm("Archive this bot?")) return;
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
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md border px-2 py-0.5 text-[11.5px] disabled:opacity-40 ${
        danger ? "border-[#FCA5A5]/40 text-[#FCA5A5]" : "border-[#2E2E2E] text-[#FAFAFA]/80 hover:border-white/30"
      }`}
    >
      {children}
    </button>
  );
}

export function FleetTradesView() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [trades, setTrades] = useState<DashboardTradeRow[]>([]);
  const [filterBotId, setFilterBotId] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "closed">("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, rows] = await Promise.all([botsApi.listBots(), dashboardApi.listTrades()]);
      setBots(list);
      setTrades(rows);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load trades.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return trades.filter((t) => {
      if (filterBotId && t.bot_id !== filterBotId) return false;
      const st = (t.status || "").toLowerCase();
      if (statusFilter === "open" && st !== "open") return false;
      if (statusFilter === "closed" && st === "open") return false;
      if (q && !`${t.symbol} ${t.bot_name ?? ""} ${t.status}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [trades, filterBotId, statusFilter, query]);

  if (!loading && !error && trades.length === 0) {
    return (
      <section className={`${workspaceSurface} flex flex-col items-center justify-center px-6 py-16 text-center`}>
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414]">
          <ArrowLeftRight className="h-5 w-5 text-[#FAFAFA]/70" aria-hidden />
        </div>
        <h2 className="text-[16px] font-semibold text-[#FAFAFA]">No trades recorded</h2>
        <p className="mt-1 text-[13px] text-[#FAFAFA]/55">
          Executed paper positions and closed lots will appear here.
        </p>
      </section>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#FAFAFA]/40" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search symbol or bot…"
            aria-label="Search trades"
            className="h-8 w-44 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] pl-8 pr-2.5 text-[12.5px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/35 focus:border-white/30 focus:outline-none"
          />
        </div>
        <select
          id="fleet-trade-bot"
          value={filterBotId}
          onChange={(e) => setFilterBotId(e.target.value)}
          aria-label="Filter by bot"
          className="h-8 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 text-[12.5px] text-[#FAFAFA]"
        >
          <option value="">All bots</option>
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name || b.symbol}
            </option>
          ))}
        </select>
        <div className="inline-flex rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] p-0.5" role="group" aria-label="Trade status">
          {(
            [
              ["all", "All"],
              ["open", "Open"],
              ["closed", "Closed"],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              aria-pressed={statusFilter === k}
              onClick={() => setStatusFilter(k)}
              className={`h-7 rounded-md px-2.5 text-[12px] font-medium transition ${
                statusFilter === k ? "bg-[#141414] text-[#FAFAFA]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {error ? <p className="text-[13px] text-[#FCA5A5]">{error}</p> : null}
      {loading ? <p className="text-[13px] text-[#FAFAFA]/55">Loading trades…</p> : null}
      {!loading && trades.length > 0 && filtered.length === 0 ? (
        <p className="text-[13px] text-[#FAFAFA]/60">No trades match the current filters.</p>
      ) : null}

      {filtered.length > 0 ? (
        <div className={`${workspaceSurface} min-h-0 flex-1 overflow-auto`}>
          <table className="w-full min-w-[780px] text-left text-[12.5px]">
            <thead className="sticky top-0 bg-[#0D0D0D] text-[#FAFAFA]/55">
              <tr>
                {["Bot", "Instrument", "Entry", "Exit", "Status", "Net P&L", "Return"].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => (
                <tr key={t.id} className="border-t border-[#2E2E2E]">
                  <td className="px-3 py-2 font-medium">
                    <Link to={BOT(t.bot_id)} className="text-[#FAFAFA] hover:text-[#A6ECC8] hover:underline">
                      {t.bot_name || t.symbol}
                    </Link>
                  </td>
                  <td className="px-3 py-2 font-digits text-[#FAFAFA]/80">{t.symbol}</td>
                  <td className="px-3 py-2 font-digits text-[#FAFAFA]/75">{fmtDay(t.entry_date)}</td>
                  <td className="px-3 py-2 font-digits text-[#FAFAFA]/75">{t.exit_date ? fmtDay(t.exit_date) : "—"}</td>
                  <td className="px-3 py-2 capitalize text-[#FAFAFA]/70">{t.status.replace(/_/g, " ")}</td>
                  <td className={`px-3 py-2 font-digits tabular-nums ${t.pnl_amount != null && t.pnl_amount < 0 ? "text-[#FCA5A5]" : t.pnl_amount != null && t.pnl_amount > 0 ? "text-[#A6ECC8]" : ""}`}>
                    {t.pnl_amount == null ? "—" : formatSignedUsd(t.pnl_amount)}
                  </td>
                  <td className="px-3 py-2 font-digits tabular-nums">
                    {t.pnl_pct == null ? "—" : `${t.pnl_pct > 0 ? "+" : ""}${t.pnl_pct.toFixed(2)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  deploy: "Bot deployed",
  deployed: "Bot deployed",
  buy: "BUY signal",
  no_buy: "NO BUY signal",
  trade_open: "Position opened",
  trade_close: "Position closed",
  error: "Execution failure",
  pause: "Bot paused",
  resume: "Bot resumed",
  close: "Bot closed",
};

export function FleetActivityView() {
  const fleet = useFleet("1W");
  const p = fleet.data;
  const [botFilter, setBotFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");

  const events = useMemo(() => {
    if (!p) return [];
    return p.events.filter((e) => {
      if (botFilter && e.bot_id !== botFilter) return false;
      if (kindFilter && e.kind !== kindFilter) return false;
      return true;
    });
  }, [p, botFilter, kindFilter]);

  const kinds = useMemo(() => {
    if (!p) return [];
    return Array.from(new Set(p.events.map((e) => e.kind)));
  }, [p]);

  if (!p && fleet.loading) return <p className="text-[13px] text-[#FAFAFA]/55">Loading activity…</p>;
  if (!p) {
    return (
      <p className="text-[13px] text-[#FCA5A5]">
        Activity could not be loaded.{" "}
        <button type="button" className="underline" onClick={fleet.refresh}>
          Retry
        </button>
      </p>
    );
  }

  if (p.events.length === 0) {
    return (
      <section className={`${workspaceSurface} flex flex-col items-center justify-center px-6 py-16 text-center`}>
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414]">
          <ActivityIcon className="h-5 w-5 text-[#FAFAFA]/70" aria-hidden />
        </div>
        <h2 className="text-[16px] font-semibold text-[#FAFAFA]">No recorded activity</h2>
        <p className="mt-1 text-[13px] text-[#FAFAFA]/55">
          Deployments, predictions, trades, and operational alerts will appear here chronologically.
        </p>
      </section>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={botFilter}
            onChange={(e) => setBotFilter(e.target.value)}
            aria-label="Filter activity by bot"
            className="h-8 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 text-[12.5px] text-[#FAFAFA]"
          >
            <option value="">All bots</option>
            {p.bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name || b.symbol}
              </option>
            ))}
          </select>
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            aria-label="Filter activity by event type"
            className="h-8 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 text-[12.5px] text-[#FAFAFA]"
          >
            <option value="">All event types</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {EVENT_LABEL[k] ?? k.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </div>
        {fleet.error ? (
          <WarningNote>
            Showing data from {fmtAge(fleet.okAt ? (Date.now() - fleet.okAt) / 1000 : null)} ago.
          </WarningNote>
        ) : null}
      </div>

      <div className={`${workspaceSurface} min-h-0 flex-1 overflow-auto`}>
        {events.length === 0 ? (
          <p className="p-4 text-[13px] text-[#FAFAFA]/60">No events match the current filters.</p>
        ) : (
          <ul className="divide-y divide-[#2E2E2E]">
            {events.map((e, i) => {
              const d = describeFleetEvent(e, p.currency.base);
              const bot = p.bots.find((b) => b.id === e.bot_id);
              const lbl = EVENT_LABEL[e.kind] ?? e.kind.replace(/_/g, " ");
              return (
                <li key={`${e.kind}-${e.bot_id}-${e.t}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12.5px]">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Link to={BOT(e.bot_id)} className="font-medium text-[#FAFAFA] hover:text-[#A6ECC8] hover:underline">
                      {bot?.name || bot?.symbol || "Bot"}
                    </Link>
                    <span className="rounded border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 text-[11px] capitalize text-[#FAFAFA]/75">
                      {lbl}
                    </span>
                    <span className={d.tone === "error" ? "text-[#FCA5A5]" : "text-[#FAFAFA]/70"}>{d.text}</span>
                  </div>
                  <span className="shrink-0 font-digits text-[11.5px] text-[#FAFAFA]/45">
                    {new Date(e.t).toLocaleString()}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function fmtDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
