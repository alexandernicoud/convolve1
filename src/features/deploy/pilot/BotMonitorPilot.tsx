import { useEffect, useMemo, useState, type SyntheticEvent } from "react";
import { ArrowRight, Bell } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchApi, type BotRun, type BotTrade, type BotTradingDetailFull } from "@/lib/api";
import { captureImageSession, imageSessionCurrent, openAccountImageUrl, releaseAccountObjectUrl } from "@/session/imageBlobs";
import { SingleBotEquityChart } from "@/components/dashboard/SingleBotEquityChart";
import { SegmentedControl, WarningNote } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";
import { MetricStrip } from "@/features/workspace/metrics";
import { BotMonitorAssistance } from "./botMonitorAssistance";
import { BotCapitalPanel } from "./BotCapitalPanel";
import { BotOperationalPanel } from "./BotOperationalPanel";
import { BotAnalyticsPanel } from "./BotAnalyticsPanel";
import { BotNotificationsCard } from "@/features/notifications/BotNotificationsCard";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";

const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";

type View = "overview" | "predictions" | "trades" | "settings";

export function BotMonitorPilot({
  botId,
  data,
  loading,
  error,
  notice,
  actionLoading,
  canPause,
  canResume,
  canClose,
  canArchive,
  onRun,
  onPause,
  onResume,
  onClose,
  onArchive,
  onRefresh,
}: {
  botId: string;
  data: BotTradingDetailFull | null;
  loading: boolean;
  error: string | null;
  notice: string | null;
  actionLoading: string | null;
  canPause: boolean;
  canResume: boolean;
  canClose: boolean;
  canArchive: boolean;
  onRun: () => void;
  onPause: () => void;
  onResume: () => void;
  onClose: () => void;
  onArchive: () => void;
  onRefresh?: () => void;
}) {
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab");
  const [view, setView] = useState<View>(
    initialTab === "predictions" || initialTab === "trades" || initialTab === "settings" ? initialTab : "overview",
  );
  useEffect(() => {
    const t = searchParams.get("tab");
    if (t === "overview" || t === "predictions" || t === "trades" || t === "settings") {
      setView(t);
    }
  }, [searchParams]);
  const bot = data?.bot;
  const perf = data?.performance;
  const summary = data?.summary;
  const latest = bot?.latest_run ?? data?.recent_runs?.[0] ?? null;
  const title = bot?.name || bot?.symbol || "Paper bot";

  return (
    <div className="cv-workspace pb-10 font-sans text-[#FAFAFA]">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-4 pt-2">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h2 className="truncate text-[18px] font-semibold leading-none tracking-[-0.03em]">
              {title}
              <span className="text-[#A6ECC8]">.</span>
            </h2>
            <span className="rounded-full border border-[#2E2E2E] px-2.5 py-0.5 text-[12px] text-[#FAFAFA]/55">Paper</span>
          </div>
          <p className="mt-2 text-[13.5px] text-[#FAFAFA]/55">
            {bot ? `${bot.symbol} · ${bot.model_filename || "Model file name not recorded"}` : "Loading the stored bot."}
          </p>
        </div>
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            type="button"
            onClick={() => setView("settings")}
            className={`${link} inline-flex items-center gap-1`}
          >
            <Bell className="h-3.5 w-3.5" aria-hidden />
            <span>Alerts</span>
          </button>
          <Link to="/tools/deploy/fleet" className={link}>Fleet</Link>
          <Link to="/tools/deploy" className={link}>Deploy</Link>
        </nav>
      </header>
      <BotMonitorAssistance title={title} />

      {error ? <p className="mb-3 text-[13px] leading-relaxed text-[#FCA5A5]">{error}</p> : null}
      {notice ? <WarningNote className="mb-3">{notice}</WarningNote> : null}
      {loading && !data ? <p className="text-[13px] text-[#FAFAFA]/55">Loading the stored bot…</p> : null}

      {data && bot && summary && perf ? (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {summary.lifecycle_state === "active" ? (
              <Action disabled={!!actionLoading} onClick={onRun}>{actionLoading === "run" ? "…" : "Run now"}</Action>
            ) : null}
            {canPause ? <Action disabled={!!actionLoading} onClick={onPause}>{actionLoading === "pause" ? "…" : "Pause"}</Action> : null}
            {canResume ? <Action disabled={!!actionLoading} onClick={onResume}>{actionLoading === "resume" ? "…" : "Resume"}</Action> : null}
            {canClose ? (
              <Action
                danger
                disabled={!!actionLoading}
                onClick={() => {
                  if (!window.confirm("Close all open positions at market prices and stop this bot? Future scheduled runs will not execute.")) return;
                  onClose();
                }}
              >
                {actionLoading === "close" ? "…" : "Close bot"}
              </Action>
            ) : null}
            {canArchive ? (
              <Action disabled={!!actionLoading} onClick={onArchive}>{actionLoading === "archive" ? "…" : "Archive"}</Action>
            ) : null}
          </div>

          <div className="mb-4">
            <SegmentedControl
              value={view}
              ariaLabel="Bot sections"
              onChange={(v) => setView(v)}
              options={[
                ["overview", "Overview"],
                ["predictions", "Predictions"],
                ["trades", "Trades"],
                ["settings", "Configuration"],
              ]}
            />
          </div>

          {view === "overview" ? <Overview data={data} latest={latest} onRefresh={onRefresh} /> : null}
          {view === "predictions" ? <Predictions botId={botId} data={data} /> : null}
          {view === "trades" ? <Trades data={data} /> : null}
          {view === "settings" ? <Settings data={data} /> : null}
        </>
      ) : null}
    </div>
  );
}

function Overview({ data, latest, onRefresh }: { data: BotTradingDetailFull; latest: BotRun | null; onRefresh?: () => void }) {
  const bot = data.bot;
  const perf = data.performance;
  const portfolio = data.portfolio;
  const summary = data.summary;
  const unreal = perf.unrealized_pnl;
  const win = perf.trade_win_rate;
  const sample = perf.trade_win_sample ?? 0;
  return (
    <div className="space-y-3">
      {portfolio?.accounting_warning ? (
        <WarningNote>{portfolio.accounting_warning}</WarningNote>
      ) : null}
      {portfolio?.valuation_stale ? (
        <WarningNote>
          Latest market observation could not be refreshed; open-position valuation may be stale.
        </WarningNote>
      ) : null}
      <MetricStrip
        label="Portfolio summary"
        metrics={[
          { id: "equity", label: "Equity", value: money(perf.current_equity, false), emphasis: true },
          { id: "realized", label: "Realised P&L", value: money(perf.realized_pnl, true), tone: perf.realized_pnl < 0 ? "negative" : undefined },
          { id: "unrealized", label: "Unrealised P&L", value: unreal == null ? "—" : money(unreal, true), tone: unreal != null && unreal < 0 ? "negative" : undefined, unavailable: unreal == null ? "missing" : undefined },
          ...(portfolio
            ? [
                { id: "avail", label: "Available cash", value: money(portfolio.available_cash, false) },
                { id: "exp", label: "Gross exposure", value: `${portfolio.gross_exposure_pct.toFixed(1)}%` },
              ]
            : [{ id: "win", label: "Win rate", value: win == null || sample === 0 ? "—" : `${(win * 100).toFixed(1)}%`, unavailable: win == null || sample === 0 ? "missing" : undefined }]),
        ]}
      />
      <ComponentErrorBoundary label="Bot analytical reporting" resetKey={bot.id}>
        <BotAnalyticsPanel
          botId={bot.id}
          refreshToken={`${summary.lifecycle_state}:${latest?.id ?? ""}:${perf.closed_trades_count}`}
        />
      </ComponentErrorBoundary>
      <ComponentErrorBoundary label="Bot capital management" resetKey={bot.id}>
        <BotCapitalPanel
          botId={bot.id}
          returnMethodology={portfolio?.return_methodology}
          onChanged={onRefresh}
        />
      </ComponentErrorBoundary>
      <ComponentErrorBoundary label="Operational status" resetKey={bot.id}>
        <BotOperationalPanel
          botId={bot.id}
          refreshToken={`${summary.lifecycle_state}:${latest?.id ?? ""}:${latest?.status ?? ""}`}
        />
      </ComponentErrorBoundary>
      <div className="grid items-stretch gap-3 md:grid-cols-3">
        <Card title="Latest successful output">
          <Fact k="Label-1 output" v={bot.last_confidence == null ? "Not recorded" : bot.last_confidence.toFixed(4)} />
          <Fact k="Threshold" v={String(bot.confidence_threshold)} />
          <Fact k="Decision" v={bot.last_signal || "Not recorded"} />
          <p className="mt-2 text-[13px] leading-snug text-[#FAFAFA]/55">The output is the network score, not a calibrated probability.</p>
        </Card>
        <Card title="Latest run">
          <Fact k="Status" v={latest?.status ?? "No run recorded"} />
          <Fact k="Entry state" v={latest?.entry_state || "Not recorded"} />
          <Fact k="Trigger" v={latest?.trigger || "Not recorded"} />
          <Fact k="When" v={fmtTime(latest?.run_at)} />
          {latest?.error_message ? <p className="mt-2 text-[13px] leading-snug text-[#FCA5A5]">{latest.error_message}</p> : null}
        </Card>
        <Card title="Schedule">
          <Fact k="Lifecycle" v={summary.lifecycle_state} />
          <Fact k="Derived" v={summary.derived_status} />
          <Fact k="Next slot" v={fmtTime(summary.next_scheduled_run_iso)} />
          <Fact k="Last error" v={bot.last_error || "None recorded"} />
          <p className="mt-2 text-[13px] leading-snug text-[#FAFAFA]/55">The next slot is the bot’s clock. This page does not know if the scheduler will run it.</p>
        </Card>
      </div>
    </div>
  );
}

function Predictions({ botId, data }: { botId: string; data: BotTradingDetailFull }) {
  const runs = useMemo(() => new Map(data.recent_runs.map((r) => [r.id, r])), [data.recent_runs]);
  const rows = data.prediction_history;
  const [selected, setSelected] = useState(rows[0]?.run_id ?? "");
  const row = rows.find((r) => r.run_id === selected) ?? null;
  const run = row ? runs.get(row.run_id) ?? null : null;
  return (
    <div className="space-y-3">
      {rows.length === 0 ? <p className="text-[13px] text-[#FAFAFA]/70">No predictions are recorded.</p> : null}
      {row ? <RunInspection botId={botId} row={row} run={run} threshold={data.bot.confidence_threshold} capped={rows.length > data.recent_runs.length} /> : null}
      {rows.length ? (
        <div className={`${workspaceSurface} max-h-[28rem] overflow-auto`}>
          <table className="w-full min-w-[880px] text-left text-[13px]">
            <thead className="sticky top-0 bg-[#0D0D0D] text-[#FAFAFA]/55">
              <tr>
                {["Time", "Session", "Signal", "Label-1 output", "Run", "Entry state", "Reason / Lot"].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const extra = runs.get(r.run_id);
                const on = r.run_id === selected;
                const entryState = r.entry_state ?? extra?.entry_state ?? (extra ? "—" : "—");
                const rejection = r.entry_rejection_reason ?? extra?.entry_rejection_reason;
                return (
                  <tr
                    key={r.run_id}
                    aria-selected={on}
                    onClick={() => setSelected(r.run_id)}
                    className={`cursor-pointer border-t border-[#2E2E2E] ${on ? "bg-[#FAFAFA]/[0.06]" : "hover:bg-[#FAFAFA]/[0.03]"}`}
                  >
                    <td className="px-3 py-1.5 font-digits tabular-nums">{fmtTime(r.run_at)}</td>
                    <td className="px-3 py-1.5 font-digits tabular-nums">{r.decision_session_id ?? (r.chart_date ? fmtTime(r.chart_date) : "—")}</td>
                    <td className="px-3 py-1.5">{r.signal || "—"}</td>
                    <td className="px-3 py-1.5 font-digits tabular-nums">{r.confidence == null ? "—" : r.confidence.toFixed(4)}</td>
                    <td className="px-3 py-1.5">{r.status}</td>
                    <td className="px-3 py-1.5">{entryState}</td>
                    <td className="px-3 py-1.5 font-digits">
                      {r.trade_opened
                        ? r.linked_trade_id ?? "Opened"
                        : rejection
                          ? rejection.replace(/_/g, " ")
                          : "—"}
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

function RunInspection({
  botId,
  row,
  run,
  threshold,
  capped,
}: {
  botId: string;
  row: BotTradingDetailFull["prediction_history"][number];
  run: BotRun | null;
  threshold: number;
  capped: boolean;
}) {
  const chart = useAuthedImage(`/api/bots/${botId}/runs/${row.run_id}/chart`);
  const heat = useAuthedImage(`/api/bots/${botId}/runs/${row.run_id}/heatmap`);
  const meta = parseMeta(run?.run_metadata_json);
  const both = chart.state === "ready" && heat.state === "ready";
  return (
    <section className={`${workspaceSurface} px-4 py-4`}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold">Recorded inference</h2>
          <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Selecting a row reads that run. It does not run the model.</p>
        </div>
        <p className="font-digits text-[22px] tabular-nums text-[#FAFAFA]">{row.confidence == null ? "—" : row.confidence.toFixed(4)}</p>
      </div>
      <dl className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Fact k="Signal" v={row.signal || "Not recorded"} />
        <Fact k="Legacy label" v={row.label || "Not recorded"} />
        <Fact k="Threshold" v={String(threshold)} />
        <Fact k="Entry state" v={run ? run.entry_state || "Not recorded" : capped ? "Not in the 80 most recent runs" : "Not recorded"} />
        <Fact
          k="Explanation"
          v={
            row.explanation_status === "available"
              ? "Explanation available"
              : row.explanation_status === "unsupported_architecture"
                ? "Unsupported architecture"
                : row.explanation_status === "timed_out"
                  ? "Explanation timed out"
                  : row.explanation_status === "unavailable"
                    ? "Explanation unavailable"
                    : "Not recorded"
          }
        />
      </dl>
      {row.status === "error" ? <WarningNote className="mb-3">{run?.error_message || "This run is recorded as an error."}</WarningNote> : null}
      <div className={both ? "grid items-start gap-3 md:grid-cols-2" : "space-y-3"}>
        <Artifact title="Input chart" image={chart} />
        <Artifact title="Stored overlay" image={heat} />
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-[#FAFAFA]/70">{overlayCopy(meta)}</p>
      {meta.fields.length ? (
        <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
          {meta.fields.map(([k, v]) => <Fact key={k} k={k} v={v} />)}
        </dl>
      ) : null}
    </section>
  );
}

function Artifact({ title, image }: { title: string; image: ImageState }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1.5 text-[13px] font-medium text-[#FAFAFA]">{title}</figcaption>
      {image.state === "loading" ? <p className="text-[13px] text-[#FAFAFA]/55">Loading the stored PNG…</p> : null}
      {image.state === "ready" && image.url ? (
        <img src={image.url} alt={title} className="block h-auto w-full rounded-xl border border-[#2E2E2E]" onLoad={image.onLoad} />
      ) : null}
      {image.state === "missing" ? <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">No PNG is stored for this run.</p> : null}
      {image.state === "error" ? <p className="text-[13px] text-[#FCA5A5]">The image could not be loaded.</p> : null}
      {image.width ? <p className="mt-1 text-[13px] text-[#FAFAFA]/45">Stored PNG, {image.width}×{image.height}.</p> : null}
    </figure>
  );
}

function Trades({ data }: { data: BotTradingDetailFull }) {
  const pendings = data.pending_entries ?? [];
  return (
    <div className="space-y-3">
      <section className={`${workspaceSurface} overflow-x-auto px-4 py-4`}>
        <h2 className="mb-1 text-[17px] font-semibold">Open position lots</h2>
        <p className="mb-3 text-[13px] text-[#FAFAFA]/55">
          Each qualifying prediction opens an independent lot with its own entry price, quantity, TP/SL levels, and holding horizon.
        </p>
        {data.open_trades_detail.length === 0 ? <p className="text-[13px] text-[#FAFAFA]/70">No open positions.</p> : (
          <table className="w-full min-w-[1060px] text-left text-[13px]">
            <thead className="text-[#FAFAFA]/55">
              <tr>
                {["Lot ID", "Entry", "Qty", "Notional", "Entry px", "Latest px", "Mkt value", "TP", "SL", "Bars / Left", "Unrealised", "Status"].map((h) => (
                  <th key={h} className="pb-2 pr-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.open_trades_detail.map((t) => (
                <tr key={t.id} className="border-t border-[#2E2E2E] font-digits tabular-nums">
                  <td className="py-1.5 pr-3">{t.id.slice(0, 8)}</td>
                  <td className="py-1.5 pr-3">{t.entry_date}</td>
                  <td className="py-1.5 pr-3">{t.quantity != null ? t.quantity.toFixed(4) : "—"}</td>
                  <td className="py-1.5 pr-3">{t.position_notional != null ? money(t.position_notional, false) : "—"}</td>
                  <td className="py-1.5 pr-3">{t.entry_price.toFixed(4)}</td>
                  <td className="py-1.5 pr-3">{t.current_price?.toFixed(4) ?? "—"}</td>
                  <td className="py-1.5 pr-3">{t.current_market_value != null ? money(t.current_market_value, false) : "—"}</td>
                  <td className="py-1.5 pr-3">{t.tp_price?.toFixed(4) ?? "—"}</td>
                  <td className="py-1.5 pr-3">{t.sl_price?.toFixed(4) ?? "—"}</td>
                  <td className="py-1.5 pr-3">
                    {t.bars_held != null && t.horizon_days != null
                      ? `${t.bars_held} / ${t.remaining_bars ?? Math.max(0, t.horizon_days - t.bars_held)}`
                      : `${t.days_held}d`}
                  </td>
                  <td className={`py-1.5 pr-3 ${t.unrealized_pnl < 0 ? "text-[#FCA5A5]" : t.unrealized_pnl > 0 ? "text-[#6EE7B7]" : "text-[#FAFAFA]"}`}>
                    {money(t.unrealized_pnl, true)}
                    {t.unrealized_return_pct != null ? ` (${t.unrealized_return_pct >= 0 ? "+" : ""}${t.unrealized_return_pct.toFixed(2)}%)` : ""}
                  </td>
                  <td className="py-1.5 font-sans">
                    {t.price_basis_warning ? (
                      <span className="text-[#FCD34D]" title={t.price_basis_warning}>Basis drift blocked</span>
                    ) : (
                      t.status ?? "open"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={`${workspaceSurface} overflow-x-auto px-4 py-4`}>
        <h2 className="mb-1 text-[17px] font-semibold">Pending entries</h2>
        <p className="mb-3 text-[13px] text-[#FAFAFA]/55">
          Accepted BUY signals awaiting the next completed session opening price. Reserved capital is held separately from executed positions.
        </p>
        {pendings.length === 0 ? <p className="text-[13px] text-[#FAFAFA]/70">No pending entries.</p> : (
          <table className="w-full min-w-[780px] text-left text-[13px]">
            <thead className="text-[#FAFAFA]/55">
              <tr>
                {["Run ID", "Decision session", "Intended entry", "Signal", "Score", "Reserved notional", "Est. fee", "Status"].map((h) => (
                  <th key={h} className="pb-2 pr-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pendings.map((r) => (
                <tr key={r.run_id} className="border-t border-[#2E2E2E] font-digits tabular-nums">
                  <td className="py-1.5 pr-3">{r.run_id.slice(0, 8)}</td>
                  <td className="py-1.5 pr-3">{r.decision_session_id ?? "—"}</td>
                  <td className="py-1.5 pr-3">{r.intended_entry_session ?? "Next valid session"}</td>
                  <td className="py-1.5 pr-3 font-sans">{r.signal ?? "BUY"}</td>
                  <td className="py-1.5 pr-3">{r.confidence != null ? r.confidence.toFixed(4) : "—"}</td>
                  <td className="py-1.5 pr-3">{r.reserved_notional != null ? money(r.reserved_notional, false) : "—"}</td>
                  <td className="py-1.5 pr-3">{r.reserved_commission != null ? money(r.reserved_commission, false) : "—"}</td>
                  <td className="py-1.5 font-sans">{r.entry_state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className={`${workspaceSurface} max-h-[32rem] overflow-auto px-4 py-4`}>
        <h2 className="mb-3 text-[17px] font-semibold">Closed trades</h2>
        <table className="w-full min-w-[1100px] text-left text-[13px]">
          <thead className="sticky top-0 bg-[#0D0D0D] text-[#FAFAFA]/55">
            <tr>{["Id", "Prediction", "Entry", "Exit", "Entry px", "Exit px", "Notional", "TP", "SL", "Bars", "Days", "Reason", "Status", "P&L"].map((h) => <th key={h} className="pb-2 pr-3 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {data.closed_trades.map((t) => <ClosedRow key={t.id} t={t} />)}
          </tbody>
        </table>
        {data.closed_trades.length === 0 ? <p className="mt-2 text-[13px] text-[#FAFAFA]/70">None</p> : null}
      </section>
    </div>
  );
}

function ClosedRow({ t }: { t: BotTrade }) {
  const days = calendarDays(String(t.entry_date), t.exit_date);
  return (
    <tr className="border-t border-[#2E2E2E] font-digits tabular-nums">
      <td className="py-1.5 pr-3">{t.id}</td>
      <td className="py-1.5 pr-3">{t.prediction_run_id ?? "—"}</td>
      <td className="py-1.5 pr-3">{String(t.entry_date)}</td>
      <td className="py-1.5 pr-3">{t.exit_date ? String(t.exit_date) : "—"}</td>
      <td className="py-1.5 pr-3">{t.entry_price.toFixed(4)}</td>
      <td className="py-1.5 pr-3">{t.exit_price != null ? t.exit_price.toFixed(4) : "—"}</td>
      <td className="py-1.5 pr-3">{money(t.position_notional, false)}</td>
      <td className="py-1.5 pr-3">{t.tp_price?.toFixed(4) ?? "—"}</td>
      <td className="py-1.5 pr-3">{t.sl_price?.toFixed(4) ?? "—"}</td>
      <td className="py-1.5 pr-3">{t.bars_held ?? "—"}</td>
      <td className="py-1.5 pr-3">{days ?? "—"}</td>
      <td className="py-1.5 pr-3">{t.exit_reason ?? "—"}</td>
      <td className="py-1.5 pr-3">{t.status}</td>
      <td className={`py-1.5 ${t.pnl_amount == null ? "text-[#FAFAFA]" : t.pnl_amount < 0 ? "text-[#FCA5A5]" : t.pnl_amount > 0 ? "text-[#6EE7B7]" : "text-[#FAFAFA]"}`}>{t.pnl_amount == null ? "—" : money(t.pnl_amount, true)}</td>
    </tr>
  );
}

function Settings({ data }: { data: BotTradingDetailFull }) {
  const bot = data.bot;
  const cfg = data.config;
  const assumptions = stringFields(bot.execution_assumptions);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card title="Recorded deployment">
        <Fact k="Bot id" v={bot.id} />
        <Fact k="Model file" v={bot.model_filename || "Not recorded"} />
        <Fact k="Provenance" v={bot.provenance || "Not recorded"} />
        <Fact k="Training run" v={bot.source_training_run_id || "Not recorded"} />
        <Fact k="Model id" v={bot.source_model_id || "Not recorded"} />
        <Fact k="Informing backtest" v={bot.source_backtest_run_id || "Not recorded"} />
        <Fact k="Symbol" v={bot.symbol} />
        <Fact k="Timeframe" v={bot.timeframe || "Not recorded"} />
        <Fact k="Image size" v={bot.img_size != null ? String(bot.img_size) : "Not recorded"} />
        <Fact k="Chart span" v={bot.chart_span_count && bot.chart_span_unit ? `${bot.chart_span_count} ${bot.chart_span_unit}` : "Not recorded"} />
        <Fact k="Threshold" v={String(bot.confidence_threshold)} />
      </Card>
      <Card title="Capital, policy, costs and schedule">
        <Fact k="Engine version" v={cfg.engine_version || "paper_next_open_v1"} />
        <Fact k="Position policy" v={cfg.position_policy || "single_position_per_symbol"} />
        <Fact k="Sizing basis" v={cfg.sizing_basis || "realized_cash"} />
        <Fact k="Max concurrent" v={cfg.max_concurrent_positions != null ? String(cfg.max_concurrent_positions) : "1"} />
        <Fact k="Max gross exposure" v={cfg.max_gross_exposure_pct != null ? `${cfg.max_gross_exposure_pct}%` : "100%"} />
        {cfg.max_positions_per_symbol != null ? <Fact k="Max per asset" v={String(cfg.max_positions_per_symbol)} /> : null}
        <Fact k="Starting capital" v={money(cfg.starting_capital, false)} />
        <Fact k="Position size" v={`${cfg.position_size_pct}%`} />
        <Fact k="Commission" v={`${cfg.commission_pct}%`} />
        <Fact k="Slippage" v={`${cfg.slippage_pct}%`} />
        <Fact k="Take profit" v={cfg.tp_pct == null ? "Not recorded" : `${cfg.tp_pct}%`} />
        <Fact k="Stop" v={cfg.sl_pct == null ? "Not recorded" : `${cfg.sl_pct}%`} />
        <Fact k="Horizon" v={`${cfg.horizon_days} bars`} />
        <Fact k="Run time" v={cfg.run_time || "Not recorded"} />
        <Fact k="Timezone" v={cfg.timezone || "Not recorded"} />
        <Fact k="Runtime cap" v={summaryRuntime(data)} />
      </Card>
      <BotNotificationsCard botId={bot.id} />
      <section className={`${workspaceSurface} px-4 py-3.5 lg:col-span-2`}>
        <h2 className="mb-2 text-[13px] font-medium">Stored execution assumptions</h2>
        {assumptions.length ? assumptions.map(([k, v]) => <Fact key={k} k={k} v={v} />) : (
          <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">This bot has no stored execution-assumption record. Missing fields are left blank rather than filled from today’s defaults.</p>
        )}
      </section>
    </div>
  );
}

function summaryRuntime(data: BotTradingDetailFull): string {
  const days = data.summary.runtime_days ?? data.bot.runtime_days;
  return days == null ? "Not recorded" : `${days} days`;
}

type ImageState = { state: "loading" | "ready" | "missing" | "error"; url: string | null; width: number | null; height: number | null; onLoad: (e: SyntheticEvent<HTMLImageElement>) => void };

function useAuthedImage(path: string | null): ImageState {
  const [state, setState] = useState<ImageState["state"]>("loading");
  const [url, setUrl] = useState<string | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    if (!path) {
      setState("missing");
      setUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const stamp = captureImageSession();
    setState("loading");
    setUrl(null);
    setWidth(null);
    setHeight(null);
    void (async () => {
      try {
        const res = await fetchApi(path, { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 404) {
          setState("missing");
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const next = openAccountImageUrl(blob, stamp);
        if (!next) return;
        objectUrl = next;
        if (cancelled || !imageSessionCurrent(stamp)) {
          releaseAccountObjectUrl(objectUrl);
          return;
        }
        setUrl(objectUrl);
        setState("ready");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
      releaseAccountObjectUrl(objectUrl);
    };
  }, [path]);
  return {
    state,
    url,
    width,
    height,
    onLoad: (e) => {
      setWidth(e.currentTarget.naturalWidth);
      setHeight(e.currentTarget.naturalHeight);
    },
  };
}

function parseMeta(raw: string | null | undefined): { ok: boolean | null; error: string | null; fields: [string, string][] } {
  if (!raw) return { ok: null, error: null, fields: [] };
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const ok = typeof value.gradcam_ok === "boolean" ? value.gradcam_ok : null;
    const error = typeof value.gradcam_error === "string" && value.gradcam_error ? value.gradcam_error : null;
    const fields: [string, string][] = [];
    for (const key of ["execution_key", "trigger", "attempt", "decision_bar", "bars_used"] as const) {
      const item = value[key];
      if (typeof item === "string" || typeof item === "number") fields.push([key.replace(/_/g, " "), String(item)]);
    }
    return { ok, error, fields };
  } catch {
    return { ok: null, error: null, fields: [] };
  }
}

function overlayCopy(meta: { ok: boolean | null; error: string | null }): string {
  const method = "The generator prefers Grad-CAM of the label-1 output on the last convolution, and uses input-gradient saliency if that fails. The PNG is a 45% jet blend and does not record which branch was saved or a numeric scale.";
  if (meta.ok === false) return meta.error ? `No overlay was stored. ${meta.error}` : "No overlay was stored for this run.";
  if (meta.ok === true) return method;
  return `This run record does not say whether an overlay was written. ${method}`;
}

function stringFields(value: Record<string, unknown> | null | undefined): [string, string][] {
  if (!value) return [];
  return Object.entries(value).flatMap(([k, v]) => (typeof v === "string" || typeof v === "number" ? [[k.replace(/_/g, " "), String(v)] as [string, string]] : []));
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={`${workspaceSurface} px-4 py-3.5`}>
      <h2 className="mb-2 text-[13px] font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="mb-2 min-w-0">
      <dt className="text-[13px] text-[#FAFAFA]/45">{k}</dt>
      <dd className="break-all text-[13px] leading-snug text-[#FAFAFA]/85">{v}</dd>
    </div>
  );
}

function Action({ children, onClick, disabled, danger }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-lg border px-3 py-1.5 text-[13px] disabled:opacity-50 ${danger ? "border-[#FCA5A5]/40 text-[#FCA5A5]" : "border-[#2E2E2E] text-[#FAFAFA] hover:border-[#FAFAFA]/40"}`}
    >
      {children}
    </button>
  );
}

function money(n: number, signed: boolean): string {
  const body = `$${Math.abs(n).toFixed(2)}`;
  if (!signed) return body;
  return `${n < 0 ? "−" : "+"}${body}`;
}

function fmtTime(iso?: string | null): string {
  if (!iso) return "Not recorded";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Not recorded" : d.toLocaleString();
}

function calendarDays(entry: string, exit?: string | null): number | null {
  if (!exit) return null;
  const a = new Date(entry).getTime();
  const b = new Date(exit).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 86400000));
}
