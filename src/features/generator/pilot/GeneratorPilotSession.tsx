import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Download } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import {
  ApiError,
  trainingChartGeneratorApi,
  type DatasetStats,
  type TrainingChartGeneratorConfig,
} from "@/lib/api";
import { createEtaEstimator, formatRemaining } from "@/lib/eta";
import { useRunsStore } from "@/state/runsStore";
import { AllocationBar } from "@/features/workspace/evidence";
import { KeyValueGrid, WarningNote } from "@/features/workspace/fields";
import { workspaceSurface } from "@/features/workspace/layout";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { StageList, type StageState } from "@/features/workspace/progress";
import { DatasetBrowser, DatasetSample } from "./DatasetImages";
import { FindingCards } from "./FindingCards";
import { GeneratorAssistance, progressAssistance, resultsAssistance } from "./generatorAssistance";
import { recordedDatasetFindings } from "./recordedFindings";

type JobStatus = "loading" | "running" | "done" | "error" | "cancelled";
type View = "overview" | "inspection" | "configuration";

const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";

function clock(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function fractionOf(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return percent > 1 ? percent / 100 : percent;
}

function symbolFromPhase(phase: string): string | null {
  const match = phase.match(/(?:processing_symbol_|generating_charts_)(.+)$/i);
  return match?.[1] ?? null;
}

function stageIndex(phase: string): number {
  if (/creating zip|^done$/i.test(phase)) return 3;
  if (/generation_complete|finaliz|processing generated/i.test(phase)) return 2;
  if (/processing_symbol_|generating_charts_/i.test(phase)) return 1;
  return 0;
}

const STAGE_LABELS = ["Preparing", "Rendering charts", "Finalising", "Packaging"];

function stagesFor(phase: string, status: JobStatus): { id: string; label: string; state: StageState }[] {
  const current = stageIndex(phase);
  return STAGE_LABELS.map((label, index) => {
    let state: StageState = "pending";
    if (status === "done") state = "done";
    else if (status === "error" || status === "cancelled") state = index < current ? "done" : index === current ? "stopped" : "pending";
    else if (index < current) state = "done";
    else if (index === current) state = "active";
    return { id: label, label, state };
  });
}

function AccessGate({ children }: { children: ReactNode }) {
  return children;
}

export default function GeneratorPilotSessionPage() {
  return (
    <AccessGate>
      <Session />
    </AccessGate>
  );
}

function Session() {
  const { runId: runIdParam } = useParams<{ runId: string }>();
  const runId = runIdParam?.trim() ?? "";
  const [status, setStatus] = useState<JobStatus>("loading");
  const [phase, setPhase] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [rendered, setRendered] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<DatasetStats | null>(null);
  const [savedConfig, setSavedConfig] = useState<TrainingChartGeneratorConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [view, setView] = useState<View>("overview");
  const [cancelling, setCancelling] = useState(false);
  const etaRef = useRef(createEtaEstimator());
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tokenRef = useRef(0);
  const clearPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const applyProgress = useCallback((data: { phase?: string; percent?: number | null; elapsed_s?: number | null; step?: number | null; error_message?: string }) => {
    const nextPhase = data.phase || "";
    setPhase(nextPhase);
    const fraction = typeof data.percent === "number" && Number.isFinite(data.percent) ? fractionOf(data.percent) : null;
    if (fraction != null) setProgress((prev) => Math.max(prev ?? 0, fraction));
    setElapsed(typeof data.elapsed_s === "number" && Number.isFinite(data.elapsed_s) ? data.elapsed_s : null);
    if (/generating_charts_/i.test(nextPhase) && data.step != null) setRendered(data.step);
    if (fraction != null) etaRef.current.record(fraction);
    setEtaSeconds(etaRef.current.remainingSeconds());
    return nextPhase;
  }, []);

  useEffect(() => {
    if (!runId) return;
    void useRunsStore.getState().mergeRunsFromBackendList(200);
    let cancelled = false;
    trainingChartGeneratorApi
      .getSavedConfig(runId)
      .then((cfg) => {
        if (!cancelled) setSavedConfig(cfg);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setConfigError(err instanceof ApiError && err.status === 404 ? "No saved settings file for this run." : err instanceof Error ? err.message : "Could not load settings");
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    const token = ++tokenRef.current;
    etaRef.current.reset();
    const poll = () => {
      pollRef.current = setInterval(async () => {
        if (token !== tokenRef.current) return;
        try {
          const data = await trainingChartGeneratorApi.getProgress(runId);
          if (token !== tokenRef.current) return;
          const nextPhase = applyProgress(data);
          const normalized = (data.phase || "").toLowerCase();
          useRunsStore.getState().updateRun(runId, {
            status: normalized === "done" ? "succeeded" : normalized === "error" ? "failed" : normalized === "cancelled" || normalized === "canceled" ? "cancelled" : "running",
            progress: typeof data.percent === "number" ? fractionOf(data.percent) : 0,
            stage: data.phase || "running",
            message: data.error_message || data.phase || "Running",
          });
          if (normalized === "done") {
            clearPoll();
            setStatus("done");
            setEtaSeconds(null);
            try {
              const artifacts = await trainingChartGeneratorApi.getArtifacts(runId);
              if (token === tokenRef.current) setStats(artifacts);
            } catch {
              if (token === tokenRef.current) setError("Completed, but the dataset statistics could not be loaded.");
            }
          } else if (normalized === "error") {
            clearPoll();
            setStatus("error");
            setError(data.error_message || "Generation failed");
          } else if (normalized === "cancelled" || normalized === "canceled") {
            clearPoll();
            setStatus("cancelled");
          }
        } catch (err) {
          if (token !== tokenRef.current) return;
          clearPoll();
          setStatus("error");
          setError(err instanceof Error ? err.message : "Lost connection to the generation job");
        }
      }, 1500);
    };
    void (async () => {
      try {
        const data = await trainingChartGeneratorApi.getProgress(runId);
        if (cancelled) return;
        const nextPhase = applyProgress(data);
        const normalized = (nextPhase || "").toLowerCase();
        if (["done", "completed", "succeeded"].includes(normalized)) {
          setStatus("done");
          try {
            const artifacts = await trainingChartGeneratorApi.getArtifacts(runId);
            if (!cancelled) setStats(artifacts);
          } catch {
            if (!cancelled) setError("Completed, but the dataset statistics could not be loaded.");
          }
        } else if (normalized === "error" || normalized === "failed") {
          setStatus("error");
          setError(data.error_message || "Generation failed");
        } else if (normalized === "cancelled" || normalized === "canceled") {
          setStatus("cancelled");
          setError(data.error_message || "This run was cancelled.");
        } else {
          setStatus("running");
          poll();
        }
      } catch {
        if (!cancelled) {
          setStatus("error");
          setError("Run not found or progress unavailable.");
        }
      }
    })();
    return () => {
      cancelled = true;
      tokenRef.current += 1;
      clearPoll();
    };
  }, [runId, applyProgress, clearPoll]);

  const cancel = async () => {
    if (!runId || status !== "running") return;
    setCancelling(true);
    try {
      await trainingChartGeneratorApi.cancel(runId);
      clearPoll();
      setStatus("cancelled");
      setError("This run was cancelled.");
      useRunsStore.getState().updateRun(runId, { status: "cancelled", message: "Cancelled by user", stage: "cancelled" });
    } catch {
      clearPoll();
      setStatus("cancelled");
    } finally {
      setCancelling(false);
    }
  };

  const download = async () => {
    if (!runId) return;
    try {
      await trainingChartGeneratorApi.download(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    }
  };

  const findings = useMemo(() => (stats ? recordedDatasetFindings(stats) : []), [stats]);
  const title = savedConfig?.datasetName?.trim() || (runId ? `Dataset ${runId.slice(-6)}` : "Dataset");
  const assistance =
    status === "done"
      ? resultsAssistance(title, findings)
      : progressAssistance(title, phase, status === "error" || status === "cancelled" ? error : null);

  if (!runId) {
    return (
      <p className="py-16 text-[14px] text-[#FAFAFA]/70">
        Missing run id. <Link to="/tools/generator" className="underline">Back to the generator</Link>
      </p>
    );
  }

  return (
    <div className="pb-10 font-sans text-[#FAFAFA]">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4 pt-2">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-[22px] font-semibold leading-none tracking-[-0.03em]">{title}</h2>
          </div>
          <p className="mt-2 text-[14px] text-[#FAFAFA]/55">
            {savedConfig?.symbols || "Chart generator"} · {status === "running" ? phase || "Running" : status === "done" ? "Completed dataset" : status === "cancelled" ? "Cancelled" : status === "error" ? "Stopped" : "Loading"}
          </p>
        </div>
        <nav aria-label="Generator links" className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link to="/tools/generator" className={link}>New dataset</Link>
        </nav>
      </header>
      <GeneratorAssistance context={assistance} />

      {status === "loading" ? <p className="text-[14px] text-[#FAFAFA]/55">Loading this run…</p> : null}

      {status === "running" ? (
        <ProgressView
          phase={phase}
          status={status}
          shown={progress}
          elapsed={elapsed}
          rendered={rendered}
          eta={formatRemaining(etaSeconds)}
          cancelling={cancelling}
          onCancel={() => void cancel()}
        />
      ) : null}

      {status === "error" || status === "cancelled" ? (
        <Unsuccessful
          status={status}
          phase={phase}
          shown={progress}
          elapsed={elapsed}
          rendered={rendered}
          message={error || (status === "cancelled" ? "This run was cancelled." : "Generation failed.")}
        />
      ) : null}

      {status === "done" && stats ? (
        <Completed
          runId={runId}
          stats={stats}
          config={savedConfig}
          configError={configError}
          findings={findings}
          selectedFile={selectedFile}
          onSelect={setSelectedFile}
          view={view}
          onView={setView}
          onDownload={() => void download()}
          error={error}
        />
      ) : null}
      {status === "done" && !stats ? <p className="text-[14px] text-[#FAFAFA]/55">{error || "Loading the dataset record…"}</p> : null}
    </div>
  );
}

function Unsuccessful({
  status,
  phase,
  shown,
  elapsed,
  rendered,
  message,
}: {
  status: JobStatus;
  phase: string;
  shown: number | null;
  elapsed: number | null;
  rendered: number | null;
  message: string;
}) {
  const symbol = symbolFromPhase(phase);
  const recordedPercent = shown == null ? null : Math.round(shown * 100);
  return (
    <section className={`${workspaceSurface} max-w-3xl p-4`}>
      <WarningNote>{message}</WarningNote>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] text-[#FAFAFA]/45">Recorded progress</p>
          <p className="mt-1 font-digits text-[28px] tabular-nums leading-none">{recordedPercent == null ? "—" : `${recordedPercent}%`}</p>
          <p className="mt-1 text-[13px] text-[#FAFAFA]/70">{phase || "No phase was recorded"}</p>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
          <div>
            <dt className="text-[12px] text-[#FAFAFA]/45">Elapsed</dt>
            <dd className="font-digits text-[15px] tabular-nums">{clock(elapsed)}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-[#FAFAFA]/45">Charts rendered</dt>
            <dd className="font-digits text-[15px] tabular-nums">{rendered == null ? "—" : rendered.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-[#FAFAFA]/45">Current symbol</dt>
            <dd className="text-[15px]">{symbol || "—"}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-[#FAFAFA]/45">Status</dt>
            <dd className="text-[15px]">{status === "cancelled" ? "Cancelled" : "Stopped"}</dd>
          </div>
        </dl>
      </div>
      <ol className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
        {stagesFor(phase, status).map((step) => (
          <li key={step.id}>
            <span className={`block text-[12.5px] ${step.state === "pending" ? "text-[#FAFAFA]/40" : "text-[#FAFAFA]"}`}>{step.label}</span>
            <span className="block text-[11px] text-[#FAFAFA]/40">
              {step.state === "stopped" ? "Stopped" : step.state === "active" ? "Active" : step.state === "done" ? "Done" : "Pending"}
            </span>
          </li>
        ))}
      </ol>
      <Link to="/tools/generator" className="mt-4 inline-flex text-[13px] text-[#FAFAFA] underline-offset-2 hover:underline">
        Return to configuration
      </Link>
    </section>
  );
}

function ProgressView({
  phase,
  status,
  shown,
  elapsed,
  rendered,
  eta,
  cancelling,
  onCancel,
}: {
  phase: string;
  status: JobStatus;
  shown: number | null;
  elapsed: number | null;
  rendered: number | null;
  eta: string | null;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const symbol = symbolFromPhase(phase);
  const recordedPercent = shown == null ? null : Math.round(shown * 100);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)]">
        <section className={`${workspaceSurface} p-4`}>
          <p className="text-[12.5px] text-[#FAFAFA]/45">Recorded progress</p>
          <p className="mt-1 font-digits text-[28px] tabular-nums leading-none">{recordedPercent == null ? "—" : `${recordedPercent}%`}</p>
          <p className="mt-2 text-[13px] text-[#FAFAFA]/70">{phase || "Waiting for the first progress record"}</p>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]">
            <div className="h-full rounded-full bg-[#FAFAFA]" style={{ width: `${recordedPercent == null ? 0 : Math.min(100, recordedPercent)}%` }} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3">
            <div>
              <dt className="text-[12px] text-[#FAFAFA]/45">Elapsed</dt>
              <dd className="font-digits text-[15px] tabular-nums">{clock(elapsed)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-[#FAFAFA]/45">Charts rendered</dt>
              <dd className="font-digits text-[15px] tabular-nums">{rendered == null ? "—" : rendered.toLocaleString()}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-[#FAFAFA]/45">Current symbol</dt>
              <dd className="text-[15px]">{symbol || "—"}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-[#FAFAFA]/45">Remaining estimate</dt>
              <dd className="text-[15px]">{eta || "—"}</dd>
            </div>
          </dl>
          {status === "running" ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className="mt-4 rounded-full border border-[#FCA5A5]/40 px-4 py-1.5 text-[13px] text-[#FCA5A5] disabled:opacity-50"
            >
              {cancelling ? "Cancelling…" : "Cancel generation"}
            </button>
          ) : null}
        </section>
        <StageList steps={stagesFor(phase, status)} />
      </div>
    </div>
  );
}

function Completed({
  runId,
  stats,
  config,
  configError,
  findings,
  selectedFile,
  onSelect,
  view,
  onView,
  onDownload,
  error,
}: {
  runId: string;
  stats: DatasetStats;
  config: TrainingChartGeneratorConfig | null;
  configError: string | null;
  findings: ReturnType<typeof recordedDatasetFindings>;
  selectedFile: string | null;
  onSelect: (name: string) => void;
  view: View;
  onView: (view: View) => void;
  onDownload: () => void;
  error: string | null;
}) {
  const counts = stats.label_counts;
  const keys = counts ? Object.keys(counts) : [];
  const n0 = counts?.["0"];
  const n1 = counts?.["1"];
  const binary = keys.length > 0 && keys.every((key) => key === "0" || key === "1") && n0 != null && n1 != null;
  const symbols = config?.symbols?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
  const metrics: WorkspaceMetric[] = [
    {
      id: "charts",
      label: "Charts written",
      value: stats.total_charts == null ? "—" : stats.total_charts.toLocaleString(),
      unavailable: stats.total_charts == null ? "missing" : undefined,
      emphasis: true,
    },
    {
      id: "labels",
      label: "Label 0 / 1",
      value: binary ? `${n0.toLocaleString()} / ${n1.toLocaleString()}` : counts ? `${keys.length} classes` : "—",
      note: binary ? "Recorded counts" : counts ? keys.map((key) => `${key}: ${counts[key]}`).join(" · ") : "Not recorded",
      unavailable: counts ? undefined : "missing",
    },
    {
      id: "symbols",
      label: "Symbols",
      value: stats.symbols_count != null ? String(stats.symbols_count) : symbols.length ? String(symbols.length) : "—",
      note: symbols.slice(0, 4).join(", ") || undefined,
      unavailable: stats.symbols_count == null && !symbols.length ? "missing" : undefined,
    },
    {
      id: "image",
      label: "Image",
      value: config?.imageDimension ? `${config.imageDimension} px` : "—",
      note: stats.chart_type || (config?.useCandles ? "Candlestick" : config ? "Line" : "Not recorded"),
      unavailable: config?.imageDimension ? undefined : "missing",
    },
  ];
  const tabs: { id: View; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "inspection", label: "Dataset inspection" },
    { id: "configuration", label: "Configuration" },
  ];
  return (
    <div className="space-y-4">
      <MetricStrip label="Dataset record" metrics={metrics} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Dataset views" className="flex flex-wrap gap-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              onClick={() => onView(tab.id)}
              className={`rounded-full px-3 py-1.5 text-[13px] ${view === tab.id ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/60 hover:text-[#FAFAFA]"}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onDownload} className="inline-flex items-center gap-1.5 rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[13px] text-[#FAFAFA]/80 hover:text-[#FAFAFA]">
            <Download className="h-3.5 w-3.5" aria-hidden /> Download ZIP
          </button>
          <Link
            to={`/tools/trainer?generatorRun=${encodeURIComponent(runId)}&new=1`}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#FAFAFA] px-3 py-1.5 text-[13px] font-semibold text-black"
          >
            Train model <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </div>
      {error ? <WarningNote>{error}</WarningNote> : null}

      {view === "overview" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <section className={`${workspaceSurface} p-4`}>
              <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">Label distribution</h2>
              {binary ? (
                <div className="mt-4">
                  <p className="font-digits text-[26px] tabular-nums leading-none">{n0.toLocaleString()} <span className="text-[15px] text-[#FAFAFA]/45">/ {n1.toLocaleString()}</span></p>
                  <div className="mt-3">
                    <AllocationBar left={n0} right={n1} leftLabel={`Label 0 ${(100 * n0 / (n0 + n1 || 1)).toFixed(1)}%`} rightLabel={`Label 1 ${(100 * n1 / (n0 + n1 || 1)).toFixed(1)}%`} />
                  </div>
                  <p className="mt-3 text-[13px] text-[#FAFAFA]/55">
                    {stats.balanced ? "The written classes match." : "The run kept the classes as generated."}
                    {stats.removed_for_balance ? ` ${stats.removed_for_balance.toLocaleString()} charts were removed while balancing.` : ""}
                  </p>
                </div>
              ) : counts ? (
                <ul className="mt-3 space-y-1 text-[13px]">
                  {keys.map((key) => (
                    <li key={key} className="flex justify-between gap-3">
                      <span className="text-[#FAFAFA]/55">Label {key}</span>
                      <span className="font-digits tabular-nums">{counts[key].toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-[13px] text-[#FAFAFA]/55">This run did not record a label distribution.</p>
              )}
            </section>
            <section className={`${workspaceSurface} p-4`}>
              <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">Recorded coverage</h2>
              <div className="mt-3">
                <KeyValueGrid
                  rows={[
                    ["Symbols", symbols.length ? symbols.join(", ") : "—"],
                    ["Timeframe", stats.timeframe || config?.timeframe || "—"],
                    ["Period", config?.trainingStartIso && config.referenceEndIso ? `${config.trainingStartIso} → ${config.referenceEndIso}` : config?.referenceEndIso || "—"],
                    ["Lookback", config ? `${config.timespanCount} ${config.timespanUnit}` : "—"],
                    ["Horizon", config ? `${config.horizonBars} bars` : "—"],
                    ["Take profit / stop", config ? `${(config.takeProfitFraction * 100).toFixed(2)}% / ${(config.stopLossFraction * 100).toFixed(2)}%` : "—"],
                  ]}
                />
              </div>
              {stats.breakdown ? (
                <p className="mt-3 text-[13px] leading-relaxed text-[#FAFAFA]/60">
                  {stats.breakdown.raw_bars.toLocaleString()} bars checked, {stats.breakdown.label1_found.toLocaleString()} label 1 and {stats.breakdown.label0_found.toLocaleString()} label 0 outcomes found
                  {stats.breakdown.incomplete_horizon ? `, ${stats.breakdown.incomplete_horizon.toLocaleString()} without a complete horizon` : ""}
                  {stats.breakdown.invalid_windows ? `, ${stats.breakdown.invalid_windows.toLocaleString()} with missing prices` : ""}
                  {stats.breakdown.render_failed ? `, ${stats.breakdown.render_failed.toLocaleString()} not rendered` : ""}.
                </p>
              ) : null}
            </section>
          </div>
          {findings.length ? <FindingCards findings={findings} maxColumns={3} /> : <p className="text-[13px] text-[#FAFAFA]/55">The generation report has no recorded size, balance, or data-quality exception.</p>}
          <DatasetSample runId={runId} onInspect={(filename) => { if (filename) onSelect(filename); onView("inspection"); }} />
        </div>
      ) : null}

      {view === "inspection" ? (
        <div className="space-y-4">
          <DatasetBrowser runId={runId} selected={selectedFile} onSelect={onSelect} />
          {stats.breakdown ? (
            <section className={`${workspaceSurface} p-4`}>
              <h2 className="mb-3 text-[13px] font-medium">Generation counts</h2>
              <KeyValueGrid
                rows={[
                  ["Bars", stats.breakdown.raw_bars.toLocaleString()],
                  ["Windows checked", stats.breakdown.decision_bars.toLocaleString()],
                  ["Complete outcomes", stats.breakdown.valid_windows.toLocaleString()],
                  ["Incomplete horizon", stats.breakdown.incomplete_horizon.toLocaleString()],
                  ["Missing prices", stats.breakdown.invalid_windows.toLocaleString()],
                  ["Written", stats.breakdown.final_total.toLocaleString()],
                ]}
              />
            </section>
          ) : null}
        </div>
      ) : null}

      {view === "configuration" ? (
        <section className={`${workspaceSurface} p-4`}>
          {configError ? <WarningNote>{configError}</WarningNote> : null}
          {config ? <RecordedConfig config={config} stats={stats} /> : !configError ? <p className="text-[13px] text-[#FAFAFA]/55">Loading the recorded settings…</p> : null}
        </section>
      ) : null}
    </div>
  );
}

function RecordedConfig({ config, stats }: { config: TrainingChartGeneratorConfig; stats: DatasetStats }) {
  const groups: { title: string; rows: [string, string][] }[] = [
    {
      title: "Market data",
      rows: [
        ["Symbols", config.symbols || "—"],
        ["Timeframe", config.timeframe],
        ["Dataset end", config.referenceEndIso || "—"],
        ["Training start", config.trainingStartIso || "—"],
      ],
    },
    {
      title: "Chart",
      rows: [
        ["Type", config.useCandles ? "Candlestick" : "Line"],
        ["History", `${config.timespanCount} ${config.timespanUnit}`],
        ["Image", `${config.imageDimension} px`],
        ["End offset", String(config.endOffset)],
      ],
    },
    {
      title: "Labels",
      rows: [
        ["Horizon", `${config.horizonBars} bars`],
        ["Take profit", `${(config.takeProfitFraction * 100).toFixed(2)}%`],
        ["Stop loss", `${(config.stopLossFraction * 100).toFixed(2)}%`],
        ["Balance", config.balanceMode === "keep_all" ? "Keep all" : config.balanceMode === "match_minority" ? "Balanced" : "—"],
      ],
    },
    {
      title: "Composition",
      rows: [
        ["Charts per class", String(config.chartsPerLabel)],
        ["Size mode", config.volumeMode === "by_period" ? "Fixed period" : config.volumeMode === "by_charts" ? "Fixed size" : "—"],
        ["Extend history", config.extendHistory ? "Yes" : "No"],
        ["Name", config.datasetName || "—"],
      ],
    },
  ];
  if (stats.requested_total != null || stats.total_charts != null) {
    groups.push({
      title: "Recorded result",
      rows: [
        ["Requested", stats.requested_total == null ? "—" : stats.requested_total.toLocaleString()],
        ["Written", stats.total_charts == null ? "—" : stats.total_charts.toLocaleString()],
        ["Removed to balance", stats.removed_for_balance == null ? "—" : stats.removed_for_balance.toLocaleString()],
        ["Chart type recorded", stats.chart_type || "—"],
      ],
    });
  }
  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
      {groups.map((group) => (
        <div key={group.title}>
          <h3 className="mb-2 text-[12.5px] text-[#FAFAFA]/45">{group.title}</h3>
          <KeyValueGrid cols={2} rows={group.rows} />
        </div>
      ))}
    </div>
  );
}
