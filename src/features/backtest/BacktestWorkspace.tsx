import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { ChevronDown, Download, RefreshCw } from "lucide-react";
import { btnSm, cx } from "@/features/review/components/primitives";
import { LoadingRegion, SkeletonChart, SkeletonPanel, SkeletonStatGrid } from "@/components/skeleton/Skeleton";
import type { ExperimentAssignmentOutcome } from "@/lib/api";
import { useRunsStore } from "@/state/runsStore";
import {
  applyPollOutcome,
  emptyComputationView,
  normalizeInstrumentStatus,
  type ConfirmedComputationView,
} from "@/features/reliability/computationStatus";
import { classifyServiceFailure, type ClassifiedFailure } from "@/lib/serviceFailure";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { AssociationNotice } from "@/features/reliability/AssociationNotice";
import {
  experimentOverviewHref,
  readExperimentSearch,
  resolveInstrumentExperimentId,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { ResultActionBar } from "@/features/research/ResultActionBar";
import { useAuth } from "@/context/AuthContext";
import { backtestApi, isV2, TERMINAL, type BacktestStatus, type EquityPayload, type MetricsPayload, type Summary, type Trade, type V2Summary } from "./api";
import {
  BacktestLiveSession,
  BacktestSessionHeader,
  buildBt02Fixture,
  resolveBacktestIdentity,
  type Bt02FixtureMode,
} from "./BacktestLiveSession";
import { fmtDrawdown, fmtSignedPct } from "./ui";
import OverviewTab, { RecordPanels } from "./tabs/OverviewTab";
import PilotOverview from "./pilot/PilotOverview";
import { BacktestAssistance, liveAssistance, resultAssistance } from "./pilot/backtestAssistance";
import PerformanceTab from "./tabs/PerformanceTab";
import SignalsTab from "./tabs/SignalsTab";
import ThresholdTab from "./tabs/ThresholdTab";
import TradesTab from "./tabs/TradesTab";
import RobustnessTab from "./tabs/RobustnessTab";
import FindingsTab from "./tabs/FindingsTab";
import BaselinesTab from "./tabs/BaselinesTab";
import LegacyView from "./LegacyView";
import AiPromptButton from "@/features/aiPrompt/AiPromptButton";
import { collectBacktest } from "@/features/aiPrompt/collect";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { terminalPreviewActive } from "@/features/workflow/guidance/preview";
import { researchDestination } from "@/features/workflow/continuity";
import { recordedFacts } from "@/features/workflow/guidance/terminal";
import { observationNote, observeEvaluation } from "@/features/workflow/evidence";
import { UseAsCurrentResearch } from "@/features/workflow/observation";
import { useWorkflowPage } from "@/features/workflow/provider";
import { backtestWaiting, computationWatch } from "@/features/workflow/guidance/topics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";

function metricNumber(metric: unknown): number | null {
  if (typeof metric === "number" && Number.isFinite(metric)) return metric;
  if (metric && typeof metric === "object" && "value" in metric) {
    const value = (metric as { value: unknown }).value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "signals", label: "Signals" },
  { id: "performance", label: "Performance" },
  { id: "threshold", label: "Threshold lab" },
  { id: "trades", label: "Trade explorer" },
  { id: "robustness", label: "Robustness" },
  { id: "baselines", label: "Baselines" },
  { id: "findings", label: "Findings" },
] as const;

const PILOT_TABS = [...TABS, { id: "record", label: "Record" }] as const;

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

const POLL_MS = 2500;
const MAX_POLL_FAILURES = 3;

function parseFixtureMode(sp: URLSearchParams): Bt02FixtureMode | null {
  if (!import.meta.env.DEV) return null;
  const raw = sp.get("bt02Fixture");
  if (raw === "live" || raw === "queued" || raw === "disconnected" || raw === "failed") {
    return raw;
  }
  return null;
}

const EXPORT_ITEMS: { key: "trades" | "equity" | "predictions"; label: string; detail: string }[] = [
  { key: "trades", label: "Trades CSV", detail: "trades.csv" },
  { key: "equity", label: "Equity curve CSV", detail: "equity.csv" },
  { key: "predictions", label: "Predictions CSV", detail: "predictions.csv" },
];

function BacktestExportMenu({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={btnSm}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        <Download className="h-3.5 w-3.5" />
        Export
        <ChevronDown className="h-3 w-3 text-white/55" />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-1.5 min-w-[200px] rounded-lg border border-white/[0.12] bg-[#141414] p-1 shadow-xl"
        >
          {EXPORT_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void backtestApi.downloadArtifact(runId, item.key);
              }}
              className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-[#FAFAFA]/85 transition hover:bg-white/[0.07] hover:text-[#FAFAFA]"
            >
              <span>{item.label}</span>
              <span className="font-digits text-[11px] text-[#FAFAFA]/45">{item.detail}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function BacktestWorkspace({ pilot = false }: { pilot?: boolean }) {
  const { runId = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") ?? "overview";
  const fixtureMode = parseFixtureMode(sp);
  const { user } = useAuth();
  const overviewRecord = useOverviewRecord();
  const overview = overviewRecord.data;
  const searchExperimentCtx = useMemo(() => readExperimentSearch(sp), [sp]);
  const explicitExperimentId = searchExperimentCtx.originatingFolderId || searchExperimentCtx.destinationFolderId || null;
  const fallbackExperimentId = resolveInstrumentExperimentId({ search: sp, runId });

  const [status, setStatus] = useState<BacktestStatus | null>(null);
  const [confirmedView, setConfirmedView] = useState<ConfirmedComputationView>(() =>
    emptyComputationView(runId || null),
  );
  const [pollError, setPollError] = useState<string | null>(null);
  const [pollFailure, setPollFailure] = useState<ClassifiedFailure | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [summaryNonce, setSummaryNonce] = useState(0);
  const [equity, setEquity] = useState<EquityPayload | null>(null);
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [failed, setFailed] = useState<LoadFailures>({});
  const [pollNonce, setPollNonce] = useState(0);
  const [assignmentFail, setAssignmentFail] = useState<ExperimentAssignmentOutcome | null>(null);

  const tradesRequested = useRef(false);
  const terminalLockedRef = useRef<BacktestStatus["status"] | null>(null);
  const overviewRefreshedRef = useRef(false);

  // Reset run-scoped refs & state cleanly if the route runId changes.
  useEffect(() => {
    terminalLockedRef.current = null;
    overviewRefreshedRef.current = false;
    tradesRequested.current = false;
    setStatus(null);
    setConfirmedView(emptyComputationView(runId || null));
    setPollError(null);
    setPollFailure(null);
    setSummary(null);
    setLoadErr(null);
    setEquity(null);
    setMetrics(null);
    setTrades(null);
    setFailed({});
    if (!runId || typeof window === "undefined") {
      setAssignmentFail(null);
      return;
    }
    try {
      const raw = window.sessionStorage.getItem(`convolve:assignment:${runId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ExperimentAssignmentOutcome;
        setAssignmentFail(parsed?.status === "failed" ? parsed : null);
      } else {
        setAssignmentFail(null);
      }
    } catch {
      setAssignmentFail(null);
    }
  }, [runId]);

  // Controlled dev-only fixture mode (never mutates real runs or polls backend).
  const activeFixture = useMemo(
    () => (fixtureMode ? buildBt02Fixture(fixtureMode, runId || "fixture-run") : null),
    [fixtureMode, runId],
  );

  // Authoritative status polling:
  // - Single loop per mounted run session; cleaned up strictly on unmount.
  // - T0-F1 monotonic terminal lock: once terminal, never regresses to running/queued.
  // - U6 communication uncertainty: failed polls retain the last confirmed status & progress.
  // - Synchronises state back into runsStore so ActiveRunBanner clears completed runs cleanly.
  useEffect(() => {
    if (!runId || activeFixture) return;
    let alive = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const s = await backtestApi.status(runId);
        if (!alive) return;
        failures = 0;

        // T0-F1 guard: never allow an out-of-order non-terminal response to regress a terminal run.
        const locked = terminalLockedRef.current;
        const incomingTerminal = Boolean(s.terminal || TERMINAL.includes(s.status));
        if (locked && !incomingTerminal) {
          return;
        }
        if (incomingTerminal) {
          terminalLockedRef.current = s.status;
        }

        setStatus(s);
        setPollError(null);
        setPollFailure(null);
        const norm = normalizeInstrumentStatus(s.status);
        if (norm) {
          setConfirmedView((prev) =>
            applyPollOutcome(prev, runId, {
              ok: true,
              status: norm,
              progress: Number.isFinite(s.progress) ? s.progress : null,
            }),
          );
        }

        // Keep global runsStore in sync (clears completed runs from ActiveRunBanner without extra polls).
        const existingRun = useRunsStore.getState().runsById[runId];
        if (existingRun) {
          const storeStatus: "queued" | "running" | "succeeded" | "failed" =
            s.status === "succeeded"
              ? "succeeded"
              : s.status === "failed" || s.status === "cancelled" || s.status === "interrupted"
                ? "failed"
                : s.status === "queued" || s.status === "pending"
                  ? "queued"
                  : "running";
          useRunsStore.getState().updateRun(runId, {
            status: storeStatus,
            progress: Number.isFinite(s.progress) ? s.progress : existingRun.progress,
            stage: s.stage || s.status,
            message: s.message || existingRun.message,
          });
        }

        if (s.status === "succeeded" && s.result_ready && !overviewRefreshedRef.current) {
          overviewRefreshedRef.current = true;
          if (user?.id) void refreshOverview(user.id);
        }

        // Stop polling once terminal AND (if succeeded) results are written.
        // If succeeded with result_ready=false, keep polling briefly until the file is readable.
        if (incomingTerminal && (s.status !== "succeeded" || s.result_ready)) {
          return;
        }
      } catch (e) {
        failures += 1;
        if (!alive) return;
        const classified = classifyServiceFailure(e);
        setConfirmedView((prev) => applyPollOutcome(prev, runId, { ok: false, error: e }));
        const transientReachability =
          classified.kind === "connection" ||
          classified.kind === "timeout" ||
          classified.status === 502 ||
          classified.status === 503 ||
          classified.status === 504;
        if (!transientReachability || failures >= MAX_POLL_FAILURES) {
          setPollFailure(classified);
          setPollError(message(e));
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
  }, [runId, pollNonce, activeFixture, user?.id]);

  const effectiveStatus = activeFixture ? activeFixture.status : status;
  const effectivePollError = activeFixture ? activeFixture.pollError : pollError;
  const effectivePollFailure = activeFixture ? null : pollFailure;
  const effectiveConfirmedView: ConfirmedComputationView = useMemo(() => {
    if (!activeFixture) return confirmedView;
    const norm = normalizeInstrumentStatus(activeFixture.status.status);
    return {
      runId: runId || "fixture",
      status: norm,
      progress: activeFixture.status.progress,
      retrievedAt: (activeFixture.status.updated_at ?? Date.now() / 1000) * 1000,
      communicationUncertain: Boolean(activeFixture.pollError),
    };
  }, [activeFixture, confirmedView, runId]);

  const succeeded = Boolean(
    !activeFixture && effectiveStatus?.status === "succeeded" && effectiveStatus.result_ready,
  );

  const loadSeries = useCallback(() => {
    setFailed((f) => ({ ...f, equity: undefined, metrics: undefined }));
    backtestApi.equity(runId).then(setEquity).catch((e) => setFailed((f) => ({ ...f, equity: message(e) })));
    backtestApi.metrics(runId).then(setMetrics).catch((e) => setFailed((f) => ({ ...f, metrics: message(e) })));
  }, [runId]);

  useEffect(() => {
    if (!succeeded) return;
    let alive = true;
    setLoadErr(null);
    backtestApi
      .summary(runId)
      .then((s) => {
        if (!alive) return;
        setSummary(s);
        if (isV2(s)) loadSeries();
      })
      .catch((e) => alive && setLoadErr(message(e)));
    return () => {
      alive = false;
    };
  }, [succeeded, runId, loadSeries, summaryNonce]);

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

  const goTab = useCallback(
    (t: string) =>
      setSp((cur) => {
        const n = new URLSearchParams(cur);
        n.set("tab", t);
        return n;
      }),
    [setSp],
  );

  const data: WorkspaceData | null = useMemo(
    () => (summary && isV2(summary) ? { runId, summary, equity, metrics, trades, loadTrades, goTab, failed, retry, pilot } : null),
    [runId, summary, equity, metrics, trades, loadTrades, goTab, failed, retry, pilot],
  );

  const identity = useMemo(
    () =>
      resolveBacktestIdentity({
        runId,
        status: effectiveStatus,
        summary,
        overview,
        explicitExperimentId,
        fallbackExperimentId,
      }),
    [runId, effectiveStatus, summary, overview, explicitExperimentId, fallbackExperimentId],
  );

  const observedStatus = effectivePollError
    ? "uncertain"
    : !effectiveStatus
      ? null
      : effectiveStatus.status === "pending"
        ? "queued"
        : effectiveStatus.status === "queued" ||
            effectiveStatus.status === "running" ||
            effectiveStatus.status === "succeeded" ||
            effectiveStatus.status === "failed" ||
            effectiveStatus.status === "cancelled" ||
            effectiveStatus.status === "interrupted"
          ? effectiveStatus.status
          : null;

  const backtestLive = observedStatus === "running" || observedStatus === "queued";
  const location = useLocation();
  const v2 = summary && isV2(summary) ? summary : null;
  const net = metricNumber(v2?.trading_metrics.total_return);
  const drawdown = metricNumber(v2?.trading_metrics.max_drawdown);
  const executedTrades = metricNumber(v2?.trading_metrics.executed_trades);
  const modelRun = v2?.model.training_run_id || v2?.model.trainer_run_id || null;
  const benches = v2?.benchmarks.benchmarks ?? {};
  const benchKey =
    metricNumber(benches.spy?.total_return) != null
      ? "spy"
      : Object.keys(benches).find((key) => metricNumber(benches[key]?.total_return) != null) ?? null;
  const bench = benchKey ? benches[benchKey] : undefined;
  const benchReturn = metricNumber(bench?.total_return);
  const overviewBenchKey =
    metricNumber(benches.underlying?.total_return) != null
      ? "underlying"
      : metricNumber(benches.equal_weight?.total_return) != null
        ? "equal_weight"
        : benchKey;
  const overviewBench = overviewBenchKey ? benches[overviewBenchKey] : undefined;
  const overviewBenchReturn = metricNumber(overviewBench?.total_return);

  const evaluationObservation = runId
    ? observeEvaluation({
        assetId: runId,
        netReturn: net,
        benchmarkReturn: benchReturn,
        benchmarkLabel: bench?.label ?? null,
        comparable: Boolean(v2 && v2.evaluation_class !== "blocked" && benchReturn != null),
        trades: executedTrades,
        maxDrawdown: drawdown,
        period:
          v2?.dataset.first_decision && v2?.dataset.last_decision
            ? `${v2.dataset.first_decision.slice(0, 10)} to ${v2.dataset.last_decision.slice(0, 10)}`
            : null,
        inspectHref: `${location.pathname}?tab=trades`,
      })
    : null;

  useWorkflowPage({
    instrument: "evaluate",
    formAsset: runId ? { kind: "run", id: runId } : null,
    requirement: null,
    evidence: null,
    observation: evaluationObservation,
  });

  const terminal =
    pilot &&
    !activeFixture &&
    runId &&
    (observedStatus === "succeeded" ||
      observedStatus === "failed" ||
      observedStatus === "cancelled" ||
      observedStatus === "interrupted")
      ? {
          runId,
          instrument: "evaluate" as const,
          status: observedStatus,
          identity: identity.title,
          artifactReady: observedStatus === "succeeded" && Boolean(effectiveStatus?.result_ready),
          facts: recordedFacts([
            { label: "Net return", value: net == null ? null : fmtSignedPct(net), tone: net != null && net < 0 ? ("negative" as const) : undefined },
            { label: "Max drawdown", value: drawdown == null ? null : fmtDrawdown(drawdown) },
            { label: "Trades", value: executedTrades },
          ]),
          detail: observedStatus === "failed" ? effectiveStatus?.message ?? null : null,
          preview: terminalPreviewActive(location.search, "backtester"),
          observation: observationNote(evaluationObservation),
          primary: {
            label: observedStatus === "succeeded" && effectiveStatus?.result_ready ? "Inspect evaluation results" : "Review this run",
            href: researchDestination(location.pathname, location.search) || location.pathname,
            kind: "inspect" as const,
          },
          secondary:
            modelRun && observedStatus === "succeeded" && effectiveStatus?.result_ready
              ? [{ label: "Open Improve", href: `/tools/improve?model=${encodeURIComponent(`trained:${modelRun}`)}`, kind: "continue" as const }]
              : [],
        }
      : null;

  useConfigurationGuidance({
    active: Boolean(pilot) && backtestLive && !activeFixture,
    items:
      pilot && backtestLive && !activeFixture
        ? backtestWaiting({
            runId,
            methodology: effectiveStatus?.methodology?.label ?? null,
            progress: effectiveStatus && Number.isFinite(effectiveStatus.progress) ? effectiveStatus.progress : null,
          })
        : [],
    computation: pilot && observedStatus && !activeFixture ? computationWatch(observedStatus, runId) : null,
    terminal,
  });

  const handleRecheck = useCallback(() => {
    setPollError(null);
    setPollFailure(null);
    setPollNonce((n) => n + 1);
  }, []);

  const handleRetrySummary = useCallback(() => {
    setLoadErr(null);
    setSummaryNonce((n) => n + 1);
  }, []);

  const clearAssignmentFail = useCallback(() => {
    setAssignmentFail(null);
    if (runId && typeof window !== "undefined") {
      try {
        window.sessionStorage.removeItem(`convolve:assignment:${runId}`);
      } catch {
        /* ignore */
      }
    }
    if (user?.id) void refreshOverview(user.id);
  }, [runId, user?.id]);

  const overviewRun = useMemo(
    () => (runId ? overview?.runs.find((r) => r.id === runId) ?? null : null),
    [overview?.runs, runId],
  );
  const backtestedTrainerRunId = useMemo(() => {
    const cfg = (effectiveStatus?.config ?? {}) as Record<string, unknown>;
    if (typeof cfg.trainer_run_id === "string" && cfg.trainer_run_id.trim()) return cfg.trainer_run_id.trim();
    if (overviewRun?.links?.trainer_run_id) return overviewRun.links.trainer_run_id;
    return null;
  }, [effectiveStatus?.config, overviewRun]);
  const backtestedModelId = useMemo(() => {
    const cfg = (effectiveStatus?.config ?? {}) as Record<string, unknown>;
    if (typeof cfg.model_id === "string" && cfg.model_id.trim()) return cfg.model_id.trim();
    if (overviewRun?.links?.model_id) return overviewRun.links.model_id;
    return null;
  }, [effectiveStatus?.config, overviewRun]);

  useEffect(() => {
    if (succeeded && user?.id && !activeFixture) {
      void refreshOverview(user.id);
    }
  }, [succeeded, runId, user?.id, activeFixture]);

  const improveHref = backtestedTrainerRunId
    ? withExperimentDestination(
        `/tools/improve?model=${encodeURIComponent(`trained:${backtestedTrainerRunId}`)}&from=backtest:${encodeURIComponent(runId)}`,
        identity.experimentId,
      )
    : null;
  const analyseHref = backtestedTrainerRunId
    ? withExperimentDestination(
        `/tools/analysis?model=${encodeURIComponent(`trained:${backtestedTrainerRunId}`)}`,
        identity.experimentId,
      )
    : backtestedModelId
      ? withExperimentDestination(
          `/tools/analysis?model=${encodeURIComponent(`uploaded:${backtestedModelId}`)}`,
          identity.experimentId,
        )
      : null;

  const deployHref = backtestedTrainerRunId
    ? withExperimentDestination(
        `/tools/deploy?trainingRunId=${encodeURIComponent(backtestedTrainerRunId)}&backtestRunId=${encodeURIComponent(runId)}`,
        identity.experimentId,
      )
    : backtestedModelId
      ? withExperimentDestination(
          `/tools/deploy?modelId=${encodeURIComponent(backtestedModelId)}&backtestRunId=${encodeURIComponent(runId)}`,
          identity.experimentId,
        )
      : null;

  const resultsActions = (
    <ResultActionBar
      secondary={succeeded && improveHref ? [{ id: "improve", label: "Improve model", to: improveHref }] : []}
      overflow={[
        ...(succeeded && deployHref ? [{ id: "deploy", label: "Deploy", to: deployHref }] : []),
      ]}
      overflowExtra={
        <>
          {succeeded ? <UseAsCurrentResearch asset={{ kind: "run", id: runId }} /> : null}
          {summary ? (
            <AiPromptButton
              className={btnSm}
              fileName={`convolve_backtest_${runId.slice(0, 8)}_ai_prompt`}
              collect={() =>
                collectBacktest({
                  runId,
                  summary,
                  metrics: data?.metrics ?? null,
                  equity: data?.equity ?? null,
                  trades: data?.trades ?? null,
                })
              }
            />
          ) : null}
          {summary && isV2(summary) ? <BacktestExportMenu runId={runId} /> : null}
        </>
      }
      extra={
        runId && !activeFixture ? (
          <ExperimentAssign
            placement="header"
            kind="run"
            assetId={runId}
            experimentIds={overviewRun?.experiment_ids}
            onChanged={() => {
              if (user?.id) void refreshOverview(user.id);
            }}
          />
        ) : null
      }
      primary={succeeded && analyseHref ? { id: "analyse", label: "Analyse model", to: analyseHref } : succeeded && improveHref ? { id: "improve-primary", label: "Improve model", to: improveHref } : null}
    />
  );

  const assistance = summary && isV2(summary) ? resultAssistance(summary, runId, tab) : null;
  const fillOverview = pilot && tab === "overview" && succeeded && !!summary && isV2(summary);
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

  const activeTabs = pilot ? PILOT_TABS : TABS;

  return (
    <ComponentErrorBoundary label="Backtest session">
      <div
        ref={shellRef}
        className={cx(
          pilot ? "cv-workspace space-y-3 text-[#FAFAFA]" : "mx-auto w-full max-w-[100rem] space-y-5 pb-10",
          fillOverview ? "flex min-h-0 flex-col pb-3" : pilot ? "pb-8" : "",
        )}
        style={fillOverview && paneHeight ? { minHeight: paneHeight } : undefined}
      >
        <BacktestSessionHeader
          runId={runId}
          identity={identity}
          status={effectiveStatus}
          summary={summary}
          disconnected={Boolean(effectivePollError)}
          pollFailure={effectivePollFailure}
          pollError={effectivePollError}
          fixtureLabel={activeFixture?.label ?? null}
          onExperimentAssigned={() => {
            if (user?.id) void refreshOverview(user.id);
          }}
          actions={resultsActions}
        />

        {assignmentFail && runId ? (
          <AssociationNotice
            runId={runId}
            assignment={assignmentFail}
            onResolved={clearAssignmentFail}
          />
        ) : null}

        {!succeeded ? (
          !effectiveStatus && !effectivePollError ? (
            <div className="space-y-3 py-1">
              <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
                Opening backtest results
              </p>
              <LoadingRegion label="Opening backtest results" className="space-y-4">
                <SkeletonStatGrid count={4} />
                <SkeletonPanel rows={3} />
              </LoadingRegion>
            </div>
          ) : (
            <BacktestLiveSession
              runId={runId}
              status={effectiveStatus}
              confirmedView={effectiveConfirmedView}
              pollError={effectivePollError}
              pollFailure={effectivePollFailure}
              onRecheck={handleRecheck}
              identity={identity}
              fixtureLabel={activeFixture?.label ?? null}
            />
          )
        ) : loadErr ? (
          <section className={cx(workspaceSurface, "p-5 space-y-3")} role="alert">
            <h3 className="text-[15px] font-medium text-[#FAFAFA]">Results temporarily unavailable</h3>
            <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
              This backtest completed successfully, but its persisted summary could not be loaded right now ({loadErr}).
              The scientific results have not been lost.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnSm} onClick={handleRetrySummary}>
                <RefreshCw className="h-3.5 w-3.5" /> Try loading results again
              </button>
              {identity.experimentId ? (
                <Link
                  to={experimentOverviewHref(identity.experimentId, pilot)}
                  className={btnSm}
                >
                  Return to experiment overview
                </Link>
              ) : null}
            </div>
            <p className="text-[12px] text-[#FAFAFA]/45">
              Retrying only reads the stored summary artifact. It does not restart the backtest.
            </p>
          </section>
        ) : !summary ? (
          <div className="space-y-3 py-1">
            <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
              Opening backtest results
            </p>
            <LoadingRegion label="Opening backtest results" className="space-y-4">
              <SkeletonStatGrid count={4} />
              <SkeletonChart height={240} />
            </LoadingRegion>
          </div>
        ) : !isV2(summary) ? (
          <LegacyView summary={summary} />
        ) : data ? (
          <Ctx.Provider value={data}>
            {pilot ? (
              <nav className="flex flex-wrap gap-1.5" aria-label="Backtest modules">
                {activeTabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => goTab(item.id)}
                    aria-current={tab === item.id ? "page" : undefined}
                    className={cx(
                      "rounded-full border px-3 py-1 text-[13px] transition",
                      tab === item.id
                        ? "border-[#FAFAFA]/70 text-[#FAFAFA]"
                        : "border-[#2E2E2E] text-[#FAFAFA]/60 hover:text-[#FAFAFA]",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </nav>
            ) : (
              <nav className="flex gap-1 overflow-x-auto border-b border-white/[0.08]" aria-label="Backtest modules">
                {activeTabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => goTab(t.id)}
                    aria-current={tab === t.id ? "page" : undefined}
                    className={cx(
                      "relative whitespace-nowrap px-3.5 py-2.5 text-[14px] transition",
                      tab === t.id
                        ? "text-white after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-white"
                        : "text-white/50 hover:text-white/85",
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </nav>
            )}

            {tab === "overview" ? (
              pilot ? (
                <div className="flex min-h-0 flex-1 flex-col gap-2.5">
                  <CompactBenchmarkNotice
                    netReturn={net}
                    benchmarkReturn={overviewBenchReturn}
                    benchmarkLabel={overviewBench?.label ?? null}
                    comparable={Boolean(v2 && v2.evaluation_class !== "blocked" && overviewBenchReturn != null)}
                    maxDrawdown={drawdown}
                    period={
                      v2?.dataset.first_decision && v2?.dataset.last_decision
                        ? `${v2.dataset.first_decision.slice(0, 10)} to ${v2.dataset.last_decision.slice(0, 10)}`
                        : null
                    }
                    onOpenFindings={() => goTab("findings")}
                  />
                  <PilotOverview />
                </div>
              ) : (
                <OverviewTab />
              )
            ) : null}
            {tab === "signals" ? <SignalsTab /> : null}
            {tab === "performance" ? <PerformanceTab /> : null}
            {tab === "threshold" ? <ThresholdTab /> : null}
            {tab === "trades" ? <TradesTab /> : null}
            {tab === "robustness" ? <RobustnessTab /> : null}
            {tab === "baselines" ? <BaselinesTab /> : null}
            {tab === "findings" ? <FindingsTab /> : null}
            {pilot && tab === "record" ? <RecordPanels /> : null}
          </Ctx.Provider>
        ) : null}

        {pilot ? <BacktestAssistance context={assistance ?? liveAssistance(runId)} /> : null}
      </div>
    </ComponentErrorBoundary>
  );
}

function CompactBenchmarkNotice({
  netReturn,
  benchmarkReturn,
  benchmarkLabel,
  comparable,
  maxDrawdown,
  period,
  onOpenFindings,
}: {
  netReturn: number | null;
  benchmarkReturn: number | null;
  benchmarkLabel: string | null;
  comparable: boolean;
  maxDrawdown: number | null;
  period: string | null;
  onOpenFindings: () => void;
}) {
  if (netReturn == null) return null;

  let text: string;
  let toneClass = "text-[#FAFAFA]/85";
  if (comparable && benchmarkReturn != null) {
    const label = benchmarkLabel || "benchmark";
    const diffPp = (netReturn - benchmarkReturn) * 100;
    const absPp = Math.abs(diffPp).toFixed(1);
    if (diffPp < -0.05) {
      text = `Strategy underperformed ${label} by ${absPp} pp.`;
      toneClass = "text-[#FCA5A5]";
    } else if (diffPp > 0.05) {
      text = `Strategy outperformed ${label} by ${absPp} pp.`;
      toneClass = "text-[#A6ECC8]";
    } else {
      text = `Strategy matched ${label} (${absPp} pp).`;
    }
  } else {
    text = "No comparable benchmark recorded for this evaluation.";
    toneClass = "text-[#FAFAFA]/70";
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-1.5 text-[13px]"
      role="status"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`font-medium ${toneClass}`}>{text}</span>
        <WorkspaceInfo label="Benchmark comparison methodology">
          <p>
            Comparison is net strategy return minus the recorded underlying buy-and-hold return over the same evaluation window, expressed in percentage points. This is not evidence that the CNN adds value.
          </p>
          {period ? <p className="mt-1.5">Evaluation window: {period}.</p> : null}
          {maxDrawdown != null ? <p className="mt-1.5">Maximum drawdown: {fmtDrawdown(maxDrawdown)}.</p> : null}
          <p className="mt-1.5">
            Historical simulation results do not guarantee future profitability.
          </p>
        </WorkspaceInfo>
      </div>
      <button
        type="button"
        onClick={onOpenFindings}
        className="shrink-0 text-[12px] text-[#FAFAFA]/65 underline underline-offset-2 transition hover:text-[#FAFAFA]"
      >
        Findings
      </button>
    </div>
  );
}
