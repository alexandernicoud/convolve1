import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Download } from "lucide-react";
import { btnSm, cx, Panel, StatusPill } from "@/features/review/components/primitives";
import { LoadingRegion, SkeletonChart, SkeletonPanel, SkeletonStatGrid } from "@/components/skeleton/Skeleton";
import { fmtDateTime } from "@/lib/viz/format";
import { backtestApi, isV2, TERMINAL, type BacktestStatus, type EquityPayload, type MetricsPayload, type Summary, type Trade, type V2Summary } from "./api";
import { EvaluationBadge, MethodologyBadge } from "./ui";
import OverviewTab, { RecordPanels } from "./tabs/OverviewTab";
import PilotOverview from "./pilot/PilotOverview";
import { BacktestAssistance, liveAssistance, resultAssistance } from "./pilot/backtestAssistance";
import PerformanceTab from "./tabs/PerformanceTab";
import ThresholdTab from "./tabs/ThresholdTab";
import TradesTab from "./tabs/TradesTab";
import RobustnessTab from "./tabs/RobustnessTab";
import FindingsTab from "./tabs/FindingsTab";
import BaselinesTab from "./tabs/BaselinesTab";
import LegacyView from "./LegacyView";
import AiPromptButton from "@/features/aiPrompt/AiPromptButton";
import { collectBacktest } from "@/features/aiPrompt/collect";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "performance", label: "Performance" },
  { id: "threshold", label: "Threshold lab" },
  { id: "trades", label: "Trade explorer" },
  { id: "robustness", label: "Robustness" },
  { id: "baselines", label: "Baselines" },
  { id: "findings", label: "Findings" },
] as const;

export interface WorkspaceData {
  runId: string;
  summary: V2Summary;
  equity: EquityPayload | null;
  metrics: MetricsPayload | null;
  trades: Trade[] | null;
  loadTrades: () => void;
  goTab: (t: string) => void;
  failed: LoadFailures;
  retry: () => void;
  pilot: boolean;
}

export type LoadFailures = { equity?: string; metrics?: string; trades?: string };

const message = (e: unknown) => (e instanceof Error ? e.message : "Could not reach the server");

const Ctx = createContext<WorkspaceData | null>(null);
export function useWorkspace(): WorkspaceData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWorkspace outside BacktestWorkspace");
  return v;
}

const POLL_MS = 2000;
const MAX_POLL_FAILURES = 3;

export default function BacktestWorkspace({ pilot = false }: { pilot?: boolean }) {
  const { runId = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") ?? "overview";
  const [status, setStatus] = useState<BacktestStatus | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [equity, setEquity] = useState<EquityPayload | null>(null);
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const tradesRequested = useRef(false);
  const [failed, setFailed] = useState<LoadFailures>({});
  const [pollNonce, setPollNonce] = useState(0);

  // Status polling: stops on any terminal state, and after repeated request failures (no silent retry loop).
  useEffect(() => {
    if (!runId) return;
    let alive = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const s = await backtestApi.status(runId);
        if (!alive) return;
        failures = 0;
        setStatus(s);
        setPollError(null);
        if (s.terminal || TERMINAL.includes(s.status)) return;
      } catch (e) {
        failures += 1;
        if (!alive) return;
        if (failures >= MAX_POLL_FAILURES) {
          setPollError(e instanceof Error ? e.message : "Could not reach the server");
          return;
        }
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [runId, pollNonce]);

  const succeeded = status?.status === "succeeded" && status.result_ready;
  const loadSeries = useCallback(() => {
    setFailed((f) => ({ ...f, equity: undefined, metrics: undefined }));
    backtestApi.equity(runId).then(setEquity).catch((e) => setFailed((f) => ({ ...f, equity: message(e) })));
    backtestApi.metrics(runId).then(setMetrics).catch((e) => setFailed((f) => ({ ...f, metrics: message(e) })));
  }, [runId]);

  useEffect(() => {
    if (!succeeded) return;
    let alive = true;
    backtestApi
      .summary(runId)
      .then((s) => {
        if (!alive) return;
        setSummary(s);
        if (isV2(s)) loadSeries();
      })
      .catch((e) => alive && setLoadErr(e instanceof Error ? e.message : "Could not load results"));
    return () => {
      alive = false;
    };
  }, [succeeded, runId, loadSeries]);

  const loadTrades = useCallback(() => {
    if (tradesRequested.current) return;
    tradesRequested.current = true;
    setFailed((f) => ({ ...f, trades: undefined }));
    backtestApi
      .allTrades(runId)
      .then(setTrades)
      .catch((e) => {
        tradesRequested.current = false;
        setFailed((f) => ({ ...f, trades: message(e) }));
      });
  }, [runId]);

  const retry = useCallback(() => {
    if (!equity || !metrics) loadSeries();
    if (!trades && failed.trades) loadTrades();
  }, [equity, metrics, trades, failed.trades, loadSeries, loadTrades]);

  const goTab = useCallback((t: string) => setSp((cur) => {
    const n = new URLSearchParams(cur);
    n.set("tab", t);
    return n;
  }), [setSp]);

  const data: WorkspaceData | null = useMemo(
    () => (summary && isV2(summary) ? { runId, summary, equity, metrics, trades, loadTrades, goTab, failed, retry, pilot } : null),
    [runId, summary, equity, metrics, trades, loadTrades, goTab, failed, retry, pilot],
  );

  if (pilot) {
    return (
      <PilotShell
        runId={runId}
        tab={tab}
        goTab={goTab}
        status={status}
        pollError={pollError}
        onRecheck={() => setPollNonce((n) => n + 1)}
        succeeded={Boolean(succeeded)}
        loadErr={loadErr}
        summary={summary}
        data={data}
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-[100rem] space-y-5 pb-10">
      <header className="flex flex-wrap items-start justify-between gap-4 pt-1">
        <div className="min-w-0">
          <Link to="/tools/backtester" className="inline-flex items-center gap-1 text-[13px] text-white/45 transition hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" /> Backtester
          </Link>
          <h1 className="mt-1.5 text-[19px] font-medium tracking-tight text-white">
            Backtest <span className="font-digits text-white/70">{runId.slice(0, 8)}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-white/50">
            {summary ? <MethodologyBadge id={summary.methodology.id} /> : status?.methodology ? <MethodologyBadge id={status.methodology.id} /> : null}
            {summary && isV2(summary) ? <EvaluationBadge cls={summary.evaluation_class} /> : null}
            {status?.started_at ? <span>Started {fmtDateTime(status.started_at)}</span> : null}
          </div>
        </div>
        {summary ? (
          <div className="flex flex-wrap gap-2">
            <AiPromptButton
              className={btnSm}
              fileName={`convolve_backtest_${runId.slice(0, 8)}_ai_prompt`}
              collect={() => collectBacktest({ runId, summary, metrics, equity, trades })}
            />
            {isV2(summary)
              ? (["trades", "equity", "predictions"] as const).map((a) => (
                  <button key={a} type="button" className={btnSm} onClick={() => void backtestApi.downloadArtifact(runId, a)}>
                    <Download className="h-3.5 w-3.5" /> {a}.csv
                  </button>
                ))
              : null}
          </div>
        ) : null}
      </header>

      {!succeeded ? (
        <RunState status={status} pollError={pollError} onRecheck={() => setPollNonce((n) => n + 1)} />
      ) : loadErr ? (
        <p className="rounded-xl border border-red-400/25 bg-red-400/[0.06] px-4 py-3 text-[13.5px] text-red-200/90">{loadErr}</p>
      ) : !summary ? (
        <LoadingRegion label="Loading backtest results" className="space-y-4">
          <SkeletonStatGrid />
          <SkeletonChart height={220} />
        </LoadingRegion>
      ) : !isV2(summary) ? (
        <LegacyView summary={summary} />
      ) : data ? (
        <Ctx.Provider value={data}>
          <nav className="flex gap-1 overflow-x-auto border-b border-white/[0.08]" aria-label="Backtest modules">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => goTab(t.id)}
                aria-current={tab === t.id ? "page" : undefined}
                className={cx(
                  "relative whitespace-nowrap px-3.5 py-2.5 text-[14px] transition",
                  tab === t.id ? "text-white after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-white" : "text-white/50 hover:text-white/85",
                )}
              >
                {t.label}
              </button>
            ))}
          </nav>
          {tab === "overview" ? <OverviewTab /> : null}
          {tab === "performance" ? <PerformanceTab /> : null}
          {tab === "threshold" ? <ThresholdTab /> : null}
          {tab === "trades" ? <TradesTab /> : null}
          {tab === "robustness" ? <RobustnessTab /> : null}
          {tab === "baselines" ? <BaselinesTab /> : null}
          {tab === "findings" ? <FindingsTab /> : null}
        </Ctx.Provider>
      ) : null}
    </div>
  );
}

const PILOT_TABS = [...TABS, { id: "record", label: "Record" }] as const;

function seconds(value: number): number {
  return value > 1e12 ? value / 1000 : value;
}

function elapsedText(status: BacktestStatus): string | null {
  if (status.started_at == null || !Number.isFinite(status.started_at)) return null;
  const end = status.updated_at != null && Number.isFinite(status.updated_at) ? seconds(status.updated_at) : Date.now() / 1000;
  const span = Math.max(0, end - seconds(status.started_at));
  const minutes = Math.floor(span / 60);
  const secs = Math.floor(span % 60);
  return minutes > 0 ? `${minutes}m ${secs}s` : `${secs}s`;
}

function PilotShell({
  runId,
  tab,
  goTab,
  status,
  pollError,
  onRecheck,
  succeeded,
  loadErr,
  summary,
  data,
}: {
  runId: string;
  tab: string;
  goTab: (t: string) => void;
  status: BacktestStatus | null;
  pollError: string | null;
  onRecheck: () => void;
  succeeded: boolean;
  loadErr: string | null;
  summary: Summary | null;
  data: WorkspaceData | null;
}) {
  const assistance = summary && isV2(summary) ? resultAssistance(summary, runId, tab) : null;
  const fillOverview = tab === "overview" && succeeded && !!summary && isV2(summary);
  const shellRef = useRef<HTMLDivElement>(null);
  const [paneHeight, setPaneHeight] = useState<number | null>(null);
  useEffect(() => {
    const el = shellRef.current;
    if (!fillOverview || !el) {
      setPaneHeight(null);
      return;
    }
    const wide = window.matchMedia("(min-width: 1280px)");
    let frame = 0;
    const measure = () => {
      if (!wide.matches) {
        setPaneHeight(null);
        return;
      }
      const pane = el.closest(".overflow-y-auto");
      if (!pane) return;
      const next = Math.max(420, Math.floor(pane.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 8));
      setPaneHeight((prev) => (prev != null && Math.abs(prev - next) < 2 ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    ro.observe(document.documentElement);
    const pane = el.closest(".overflow-y-auto");
    if (pane) ro.observe(pane);
    wide.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      wide.removeEventListener("change", measure);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [fillOverview]);
  return (
    <div
      ref={shellRef}
      className={cx("cv-workspace space-y-3 text-[#FAFAFA]", fillOverview ? "flex min-h-0 flex-col pb-3" : "pb-8")}
      style={fillOverview && paneHeight ? { minHeight: paneHeight } : undefined}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to="/tools/backtester" className="inline-flex items-center gap-1 text-[12.5px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]">
            <ArrowLeft className="h-3.5 w-3.5" /> Backtester
          </Link>
          <h2 className="mt-1 font-digits text-[15px] font-normal tracking-tight text-[#FAFAFA]/70">{runId.slice(0, 8)}</h2>
          <p className="mt-1 text-[12.5px] text-[#FAFAFA]/55">
            {summary ? summary.methodology.label : status?.methodology?.label ?? "Price simulation"}
            {summary && isV2(summary) ? ` · ${summary.evaluation_class.replaceAll("_", " ")}` : ""}
            {status?.started_at ? ` · started ${fmtDateTime(status.started_at)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {summary ? (
            <AiPromptButton
              className={btnSm}
              fileName={`convolve_backtest_${runId.slice(0, 8)}_ai_prompt`}
              collect={() => collectBacktest({ runId, summary, metrics: data?.metrics ?? null, equity: data?.equity ?? null, trades: data?.trades ?? null })}
            />
          ) : null}
          {summary && isV2(summary)
            ? (["trades", "equity", "predictions"] as const).map((a) => (
                <button key={a} type="button" className={btnSm} onClick={() => void backtestApi.downloadArtifact(runId, a)}>
                  <Download className="h-3.5 w-3.5" /> {a}.csv
                </button>
              ))
            : null}
        </div>
      </header>

      {!succeeded ? (
        <PilotRunState status={status} pollError={pollError} onRecheck={onRecheck} />
      ) : loadErr ? (
        <p className="rounded-xl border border-[#FCA5A5]/30 px-4 py-3 text-[13.5px] text-[#FCA5A5]">{loadErr}</p>
      ) : !summary ? (
        <LoadingRegion label="Loading backtest results" className="space-y-4">
          <SkeletonStatGrid />
          <SkeletonChart height={220} />
        </LoadingRegion>
      ) : !isV2(summary) ? (
        <LegacyView summary={summary} />
      ) : data ? (
        <Ctx.Provider value={data}>
          <nav className="flex flex-wrap gap-1.5" aria-label="Backtest modules">
            {PILOT_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => goTab(item.id)}
                aria-current={tab === item.id ? "page" : undefined}
                className={cx(
                  "rounded-full border px-3 py-1 text-[13px]",
                  tab === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/60",
                )}
              >
                {item.label}
              </button>
            ))}
          </nav>
          {tab === "overview" ? <div className="flex min-h-0 flex-1 flex-col"><PilotOverview /></div> : null}
          {tab === "performance" ? <PerformanceTab /> : null}
          {tab === "threshold" ? <ThresholdTab /> : null}
          {tab === "trades" ? <TradesTab /> : null}
          {tab === "robustness" ? <RobustnessTab /> : null}
          {tab === "baselines" ? <BaselinesTab /> : null}
          {tab === "findings" ? <FindingsTab /> : null}
          {tab === "record" ? <RecordPanels /> : null}
        </Ctx.Provider>
      ) : null}
      <BacktestAssistance context={assistance ?? liveAssistance(runId)} />
    </div>
  );
}

function PilotRunState({ status, pollError, onRecheck }: { status: BacktestStatus | null; pollError: string | null; onRecheck: () => void }) {
  if (pollError) {
    return (
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3">
        <h2 className="text-[14px] font-medium">Status unavailable</h2>
        <p className="mt-1 text-[13px] text-[#FAFAFA]/60">Polling stopped after repeated errors: {pollError}</p>
        <button type="button" className={cx(btnSm, "mt-3")} onClick={onRecheck}>Check status again</button>
        <p className="mt-2 text-[12.5px] text-[#FAFAFA]/45">This only re-reads the status. It does not restart the backtest.</p>
      </section>
    );
  }
  if (!status) {
    return (
      <LoadingRegion label="Loading backtest status">
        <SkeletonPanel rows={2} />
      </LoadingRegion>
    );
  }
  const live = !TERMINAL.includes(status.status);
  const recorded = Number.isFinite(status.progress);
  const elapsed = elapsedText(status);
  const unsuccessful = status.status === "failed" || status.status === "cancelled" || status.status === "interrupted";
  return (
    <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-medium">{live ? "Backtest running" : unsuccessful ? "Backtest stopped" : "Backtest finished"}</h2>
        <p className="font-digits text-[13px] tabular-nums text-[#FAFAFA]/70">{status.status}{recorded && live ? ` · ${Math.round(status.progress * 100)}%` : ""}</p>
      </div>
      <p className="mt-2 text-[13.5px] text-[#FAFAFA]/75">{status.message || (live ? "Working." : "No message recorded.")}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-[12.5px] sm:grid-cols-3">
        <div><dt className="text-[#FAFAFA]/45">Elapsed</dt><dd className="font-digits text-[#FAFAFA]">{elapsed ?? "—"}</dd></div>
        <div><dt className="text-[#FAFAFA]/45">Remaining</dt><dd className="text-[#FAFAFA]">—</dd></div>
        <div><dt className="text-[#FAFAFA]/45">Stage</dt><dd className="text-[#FAFAFA]">{status.message || "—"}</dd></div>
      </dl>
      {live && recorded ? (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]">
          <div className="h-full rounded-full bg-[#FAFAFA]" style={{ width: `${Math.round(status.progress * 100)}%` }} />
        </div>
      ) : null}
      {status.status === "succeeded" && !status.result_ready ? <p className="mt-2 text-[13px] text-[#FAFAFA]/55">The run finished but wrote no results file.</p> : null}
      {status.log_tail ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-[12.5px] text-[#FAFAFA]/55">Log</summary>
          <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-[#2E2E2E] bg-black/40 p-3 font-mono text-[11.5px] leading-relaxed text-[#FAFAFA]/55">{status.log_tail}</pre>
        </details>
      ) : null}
    </section>
  );
}

function RunState({ status, pollError, onRecheck }: { status: BacktestStatus | null; pollError: string | null; onRecheck: () => void }) {
  if (pollError) {
    return (
      <Panel title="Status unavailable">
        <p className="pl-4 text-[13.5px] text-white/60">Polling stopped after repeated errors: {pollError}</p>
        <button type="button" className={cx(btnSm, "ml-4 mt-3")} onClick={onRecheck}>
          Check status again
        </button>
        <p className="mt-2 pl-4 text-[12.5px] text-white/40">This only re-reads the status; it never restarts the backtest.</p>
      </Panel>
    );
  }
  if (!status) {
    return (
      <LoadingRegion label="Loading backtest status">
        <SkeletonPanel rows={2} />
      </LoadingRegion>
    );
  }
  const live = !TERMINAL.includes(status.status);
  return (
    <Panel title={live ? "Backtest running" : "Backtest did not complete"} aside={<StatusPill status={status.status} progress={status.progress} />}>
      <div className="space-y-3 pl-4">
        {live ? (
          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
            <div className="h-full rounded-full bg-white/80 transition-all" style={{ width: `${Math.round((status.progress || 0) * 100)}%` }} />
          </div>
        ) : null}
        <p className="text-[13.5px] text-white/70">{status.message || (live ? "Working…" : "No message recorded.")}</p>
        {status.status === "succeeded" && !status.result_ready ? <p className="text-[13px] text-white/50">The run finished but wrote no results file.</p> : null}
        {status.log_tail ? (
          <pre className="max-h-64 overflow-auto rounded-lg border border-white/[0.07] bg-black/40 p-3 font-mono text-[11.5px] leading-relaxed text-white/50">{status.log_tail}</pre>
        ) : null}
      </div>
    </Panel>
  );
}
