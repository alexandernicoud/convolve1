import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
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
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { terminalPreviewActive } from "@/features/workflow/guidance/preview";
import { recordedFacts } from "@/features/workflow/guidance/terminal";
import { computationWatch, generatorWaiting } from "@/features/workflow/guidance/topics";
import { refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { observationNote, observeDataset } from "@/features/workflow/evidence";
import { ResultObservation, UseAsCurrentResearch } from "@/features/workflow/observation";
import { ResultActionBar } from "@/features/research/ResultActionBar";
import type { ScientificObservation } from "@/features/workflow/evidence";
import { useWorkflowPage } from "@/features/workflow/provider";
import { Bone, LoadingRegion, SkeletonPanel, SkeletonStatGrid } from "@/components/skeleton/Skeleton";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { AssociationNotice } from "@/features/reliability/AssociationNotice";
import {
  applyPollOutcome,
  emptyComputationView,
  normalizeInstrumentStatus,
  uncertaintyCopy,
  type ConfirmedComputationView,
} from "@/features/reliability/computationStatus";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { datasetOrganizationId } from "@/features/review/lib/datasetOrg";
import { FavoriteToggle } from "@/features/review/components/LabelEditor";
import {
  ExperimentAssociatePanel,
  resolveInstrumentExperimentId,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { datasetsApi, type ExperimentAssignmentOutcome } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";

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
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const experimentFolderId = resolveInstrumentExperimentId({ search: searchParams, runId });
  const overview = useOverviewRecord();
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
  const [assignmentFail, setAssignmentFail] = useState<ExperimentAssignmentOutcome | null>(null);
  const [confirmedView, setConfirmedView] = useState<ConfirmedComputationView>(() => emptyComputationView(runId || null));
  const etaRef = useRef(createEtaEstimator());
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tokenRef = useRef(0);

  useEffect(() => {
    if (!runId || typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(`convolve:assignment:${runId}`);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ExperimentAssignmentOutcome;
      if (parsed?.status === "failed") setAssignmentFail(parsed);
    } catch {
      /* ignore */
    }
  }, [runId]);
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
          applyProgress(data);
          const normalized = (data.phase || "").toLowerCase();
          const progressFrac = typeof data.percent === "number" ? fractionOf(data.percent) : null;
          setConfirmedView((prev) =>
            applyPollOutcome(prev, runId, {
              ok: true,
              status: normalizeInstrumentStatus(normalized === "done" ? "succeeded" : normalized === "error" ? "failed" : normalized) ?? "running",
              progress: progressFrac,
            }),
          );
          useRunsStore.getState().updateRun(runId, {
            status: normalized === "done" ? "succeeded" : normalized === "error" ? "failed" : normalized === "cancelled" || normalized === "canceled" ? "cancelled" : "running",
            progress: progressFrac ?? 0,
            stage: data.phase || "running",
            message: data.error_message || data.phase || "Running",
          });
          if (normalized === "done") {
            clearPoll();
            setStatus("done");
            setEtaSeconds(null);
            if (user?.id) void refreshOverview(user.id);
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
          // Communication failure ≠ computation failure: keep last confirmed state.
          setConfirmedView((prev) => applyPollOutcome(prev, runId, { ok: false, error: err }));
          setError(err instanceof Error ? err.message : "Lost connection to the generation job");
          // Keep polling; do not rewrite a confirmed run into failed.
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
  const overviewDataset = useMemo(
    () =>
      overview.data?.datasets.find(
        (item) =>
          item.kind !== "test" &&
          (item.generator_run_id === runId || item.id === `generated:${runId}`),
      ) ?? null,
    [overview.data?.datasets, runId],
  );
  const title =
    savedConfig?.datasetName?.trim() ||
    overviewDataset?.display_name?.trim() ||
    (overviewDataset?.name && overviewDataset.name !== overviewDataset.dataset_id ? overviewDataset.name : null) ||
    (runId ? `Dataset ${runId.slice(-6)}` : "Dataset");
  const effectiveSymbols = savedConfig?.symbols?.trim() || overviewDataset?.symbols?.trim() || null;
  const effectiveExperimentId =
    experimentFolderId ||
    (overviewDataset?.experiment_ids?.length === 1 ? overviewDataset.experiment_ids[0] : null);
  const assistance =
    status === "done"
      ? resultsAssistance(title, findings)
      : progressAssistance(title, phase, status === "error" || status === "cancelled" ? error : null);

  const generationStatus =
    status === "running" ? "running"
    : status === "cancelled" ? "cancelled"
    : status === "done" ? "succeeded"
    : status === "error" ? (error && /lost connection|not found|unavailable/i.test(error) ? "uncertain" : "failed")
    : null;
  const registered = overview.data?.datasets.find((item) =>
    item.generator_run_id === runId && item.kind === "training" && item.representation === "extracted" && item.dataset_id && !item.catalog_only,
  );
  const trainHref = withExperimentDestination(
    registered?.dataset_id
      ? `/tools/trainer?datasetId=${encodeURIComponent(registered.dataset_id)}&new=1`
      : `/tools/trainer?generatorRun=${encodeURIComponent(runId)}&new=1`,
    effectiveExperimentId,
  );
  const label0 = stats?.label_counts?.["0"];
  const label1 = stats?.label_counts?.["1"];
  const datasetObservation = status === "done" && runId
    ? observeDataset({
        assetId: runId,
        label0: typeof label0 === "number" ? label0 : null,
        label1: typeof label1 === "number" ? label1 : null,
        symbol: savedConfig?.symbols ?? null,
        timeframe: savedConfig?.timeframe ?? null,
        horizon: typeof savedConfig?.horizonBars === "number" ? savedConfig.horizonBars : null,
        lookback: savedConfig?.timespanCount && savedConfig.timespanUnit ? `${savedConfig.timespanCount} ${savedConfig.timespanUnit}` : null,
        inspectHref: `/tools/generator/runs/${encodeURIComponent(runId)}`,
      })
    : null;
  useWorkflowPage({
    instrument: "generate",
    formAsset: registered?.dataset_id ? { kind: "dataset", id: registered.dataset_id } : runId ? { kind: "run", id: runId } : null,
    requirement: null,
    evidence: null,
    observation: datasetObservation,
  });
  const terminal = runId && (generationStatus === "succeeded" || generationStatus === "failed" || generationStatus === "cancelled")
    ? {
        runId,
        instrument: "generate" as const,
        status: generationStatus as "succeeded" | "failed" | "cancelled",
        identity: [savedConfig?.symbols, savedConfig?.timeframe].filter(Boolean).join(" · ") || "Chart dataset",
        artifactReady: generationStatus === "succeeded" && Boolean(registered?.dataset_id),
        facts: recordedFacts([
          { label: "Charts", value: stats?.total_charts ?? null },
          { label: "Label 0", value: typeof label0 === "number" ? label0.toLocaleString() : null },
          { label: "Label 1", value: typeof label1 === "number" ? label1.toLocaleString() : null },
        ]),
        detail: generationStatus === "failed" ? error : null,
        preview: terminalPreviewActive(location.search, "generator"),
        observation: observationNote(datasetObservation),
        primary: generationStatus === "succeeded"
          ? { label: "Train on this dataset", href: trainHref, kind: "continue" as const }
          : { label: "Inspect this run", href: `/tools/generator/runs/${encodeURIComponent(runId)}`, kind: "inspect" as const },
        secondary: [{ label: generationStatus === "succeeded" ? "Inspect dataset results" : "Return to configuration", href: generationStatus === "succeeded" ? `/tools/generator/runs/${encodeURIComponent(runId)}` : "/tools/generator", kind: "inspect" as const }],
      }
    : null;
  useConfigurationGuidance({
    active: status === "running",
    items: status === "running" ? generatorWaiting({
      runId,
      symbols: savedConfig?.symbols,
      timeframe: savedConfig?.timeframe,
      timespanCount: savedConfig?.timespanCount,
      timespanUnit: savedConfig?.timespanUnit,
      horizonBars: savedConfig?.horizonBars,
      takeProfitFraction: savedConfig?.takeProfitFraction,
      stopLossFraction: savedConfig?.stopLossFraction,
      balanceMode: savedConfig?.balanceMode,
      rendered,
    }) : [],
    computation: runId ? computationWatch(generationStatus, runId) : null,
    terminal,
  });

  if (!runId) {
    return (
      <p className="py-16 text-[14px] text-[#FAFAFA]/70">
        Missing run id. <Link to="/tools/generator" className="underline">Back to the generator</Link>
      </p>
    );
  }

  const uncertain = uncertaintyCopy(confirmedView);

  return (
    <div className="pb-10 font-sans text-[#FAFAFA]">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4 pt-2">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-[22px] font-semibold leading-none tracking-[-0.03em]">{title}</h2>
          </div>
          <p className="mt-2 text-[14px] text-[#FAFAFA]/55">
            {effectiveSymbols || "Chart generator"} · {status === "running" ? phase || "Running" : status === "done" ? "Completed dataset" : status === "cancelled" ? "Cancelled" : status === "error" ? "Stopped" : "Loading"}
          </p>
        </div>
        <nav aria-label="Generator links" className="flex flex-wrap items-center justify-end gap-2">
          {status === "done" ? (
            <ResultActionBar
              overflow={[
                { id: "new", label: "New dataset", to: withExperimentDestination("/tools/generator", effectiveExperimentId) },
                { id: "download", label: "Download ZIP", onClick: () => void download() },
              ]}
              overflowExtra={
                runId ? (
                  <UseAsCurrentResearch
                    asset={registered?.dataset_id ? { kind: "dataset", id: registered.dataset_id } : { kind: "run", id: runId }}
                  />
                ) : null
              }
              extra={
                runId ? (
                  <ExperimentAssign
                    placement="header"
                    kind="dataset"
                    assetId={
                      datasetOrganizationId(
                        overviewDataset ?? {
                          id: `generated:${runId}`,
                          dataset_id: registered?.dataset_id,
                          generator_run_id: runId,
                          representation: registered?.dataset_id ? "extracted" : "archive",
                        },
                      ) ?? `generated:${runId}`
                    }
                    experimentIds={overviewDataset?.experiment_ids}
                    onChanged={() => {
                      if (user?.id) void refreshOverview(user.id);
                    }}
                  />
                ) : null
              }
              primary={{ id: "train", label: "Train model", to: trainHref }}
            />
          ) : (
            <>
              {runId ? (
                <ExperimentAssign
                  placement="header"
                  kind="run"
                  assetId={runId}
                  onChanged={() => {
                    if (user?.id) void refreshOverview(user.id);
                  }}
                />
              ) : null}
              <Link to={withExperimentDestination("/tools/generator", effectiveExperimentId)} className={link}>New dataset</Link>
            </>
          )}
        </nav>
      </header>
      {runId ? (
        <ExperimentAssociatePanel runId={runId} knownExperimentId={effectiveExperimentId} className="mb-4" />
      ) : null}
      <GeneratorAssistance context={assistance} />
      {uncertain ? (
        <div className="mb-4 rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-3 py-2.5 text-[12.5px] text-white/70" role="status">
          <p className="font-medium text-white/90">{uncertain.headline}</p>
          <p className="mt-1 text-white/55">{uncertain.detail}</p>
          <button
            type="button"
            className="mt-2 rounded-md border border-white/20 px-2.5 py-1 text-[12px] text-white/85 hover:border-white/35"
            onClick={() => {
              setError(null);
              setConfirmedView((prev) => ({ ...prev, communicationUncertain: false }));
              void trainingChartGeneratorApi.getProgress(runId).then((data) => {
                applyProgress(data);
                const normalized = (data.phase || "").toLowerCase();
                setConfirmedView((prev) =>
                  applyPollOutcome(prev, runId, {
                    ok: true,
                    status: normalizeInstrumentStatus(normalized === "done" ? "succeeded" : normalized) ?? "running",
                    progress: typeof data.percent === "number" ? fractionOf(data.percent) : null,
                  }),
                );
                if (normalized === "done") setStatus("done");
                else if (normalized === "error") {
                  setStatus("error");
                  setError(data.error_message || "Generation failed");
                } else if (normalized === "cancelled" || normalized === "canceled") setStatus("cancelled");
                else setStatus("running");
              }).catch((err: unknown) => {
                setConfirmedView((prev) => applyPollOutcome(prev, runId, { ok: false, error: err }));
                setError(err instanceof Error ? err.message : "Status still unavailable");
              });
            }}
          >
            Retry status
          </button>
        </div>
      ) : null}
      {assignmentFail ? (
        <div className="mb-4">
          <AssociationNotice
            runId={runId}
            assignment={assignmentFail}
            onResolved={() => {
              setAssignmentFail(null);
              try {
                window.sessionStorage.removeItem(`convolve:assignment:${runId}`);
              } catch {
                /* ignore */
              }
            }}
          />
        </div>
      ) : null}

      {status === "loading" ? (
        <div className="space-y-4 py-1">
          <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
            Opening dataset results
          </p>
          <LoadingRegion label="Opening dataset results" className="space-y-4">
            <SkeletonStatGrid count={4} />
            <div className="grid gap-4 lg:grid-cols-12">
              <SkeletonPanel rows={4} className="lg:col-span-7" />
              <SkeletonPanel rows={4} className="lg:col-span-5" />
            </div>
          </LoadingRegion>
        </div>
      ) : null}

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
          fallbackSymbols={effectiveSymbols}
          fallbackPeriodStart={overviewDataset?.period_start ?? null}
          fallbackPeriodEnd={overviewDataset?.period_end ?? null}
          fallbackTimeframe={overviewDataset?.timeframe ?? null}
          trainHref={trainHref}
          findings={findings}
          observation={datasetObservation}
          registeredDatasetId={registered?.dataset_id ?? null}
          selectedFile={selectedFile}
          onSelect={setSelectedFile}
          view={view}
          onView={setView}
          onDownload={() => void download()}
          error={error}
        />
      ) : null}
      {status === "done" && !stats ? (
        error ? (
          <p className="text-[14px] text-[#FCA5A5]">{error}</p>
        ) : (
          <div className="space-y-4 py-1">
            <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
              Opening dataset record
            </p>
            <LoadingRegion label="Opening dataset record" className="space-y-4">
              <div className="flex items-center gap-2">
                <Bone className="h-5 w-44" />
                <Bone className="h-5 w-20 rounded-full" />
              </div>
              <SkeletonStatGrid count={4} />
              <SkeletonPanel rows={4} />
            </LoadingRegion>
          </div>
        )
      ) : null}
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
    <div className="mb-8 scroll-mb-16 space-y-4" data-computation-progress>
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
  fallbackSymbols,
  fallbackPeriodStart,
  fallbackPeriodEnd,
  fallbackTimeframe,
  trainHref,
  findings,
  observation,
  registeredDatasetId,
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
  fallbackSymbols: string | null;
  fallbackPeriodStart: string | null;
  fallbackPeriodEnd: string | null;
  fallbackTimeframe: string | null;
  trainHref: string;
  findings: ReturnType<typeof recordedDatasetFindings>;
  observation: ScientificObservation | null;
  registeredDatasetId: string | null;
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
  const rawSymbols = config?.symbols?.trim() || fallbackSymbols?.trim() || "";
  const symbols = rawSymbols ? rawSymbols.split(",").map((item) => item.trim()).filter(Boolean) : [];
  const periodStart = config?.trainingStartIso || fallbackPeriodStart;
  const periodEnd = config?.referenceEndIso || fallbackPeriodEnd;
  const timeframe = stats.timeframe || config?.timeframe || fallbackTimeframe || null;
  const isDerivedPartial = config?._metadata_source === "derived_partial";
  const hasLookback = config?.timespanCount != null && Boolean(config?.timespanUnit);
  const hasTpSl =
    typeof config?.takeProfitFraction === "number" &&
    Number.isFinite(config.takeProfitFraction) &&
    typeof config?.stopLossFraction === "number" &&
    Number.isFinite(config.stopLossFraction);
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
      note: stats.chart_type || (typeof config?.useCandles === "boolean" ? (config.useCandles ? "Candlestick" : "Line") : "Not recorded"),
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
          <button
            type="button"
            onClick={() => onView("inspection")}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[13px] text-[#FAFAFA]/80 hover:text-[#FAFAFA]"
          >
            Inspect dataset
          </button>
          <button type="button" onClick={onDownload} className="inline-flex items-center gap-1.5 rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[13px] text-[#FAFAFA]/80 hover:text-[#FAFAFA]">
            <Download className="h-3.5 w-3.5" aria-hidden /> Download ZIP
          </button>
          <DatasetOrgControls runId={runId} registeredDatasetId={registeredDatasetId} />
        </div>
      </div>
      {error ? <WarningNote>{error}</WarningNote> : null}

      {view === "overview" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <section className={`${workspaceSurface} p-4`}>
              <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">Actual generated distribution</h2>
              {binary ? (
                <div className="mt-4">
                  <p className="font-digits text-[26px] tabular-nums leading-none">{n0.toLocaleString()} <span className="text-[15px] text-[#FAFAFA]/45">/ {n1.toLocaleString()}</span></p>
                  <div className="mt-3">
                    <AllocationBar left={n0} right={n1} leftLabel={`Label 0 ${(100 * n0 / (n0 + n1 || 1)).toFixed(1)}%`} rightLabel={`Label 1 ${(100 * n1 / (n0 + n1 || 1)).toFixed(1)}%`} />
                  </div>
                  <p className="mt-3 text-[13px] text-[#FAFAFA]/55">
                    {stats.balanced ? "Actual generated images are balanced 50 / 50 (one unique observation per chart)." : "Actual generated images kept the classes as sampled (one unique observation per chart)."}
                    {stats.removed_for_balance ? ` ${stats.removed_for_balance.toLocaleString()} majority-class charts were trimmed while balancing.` : ""}
                  </p>
                  {stats.preflight_preview ? (
                    <dl className="mt-3 space-y-1.5 border-t border-[#262626] pt-3 text-[12px]">
                      <div className="flex items-baseline justify-between gap-2">
                        <dt className="text-[#FAFAFA]/50">Natural population (at planning)</dt>
                        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
                          <span className="text-[#A6ECC8]">
                            {stats.preflight_preview.natural.label1_pct != null ? `${stats.preflight_preview.natural.label1_pct.toFixed(1)}%` : "—"} L1
                          </span>{" "}
                          ({stats.preflight_preview.natural.label1_count.toLocaleString()}) ·{" "}
                          {stats.preflight_preview.natural.label0_pct != null ? `${stats.preflight_preview.natural.label0_pct.toFixed(1)}%` : "—"} L0 (
                          {stats.preflight_preview.natural.label0_count.toLocaleString()})
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <dt className="text-[#FAFAFA]/50">Planned output (at planning)</dt>
                        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/75">
                          {stats.preflight_preview.planned.final_total.toLocaleString()} / {stats.preflight_preview.planned.requested_total.toLocaleString()} (
                          {stats.preflight_preview.planned.final_label1.toLocaleString()} L1 / {stats.preflight_preview.planned.final_label0.toLocaleString()} L0)
                        </dd>
                      </div>
                    </dl>
                  ) : null}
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">
                  {isDerivedPartial ? "Derived dataset coverage" : "Recorded coverage"}
                </h2>
                {isDerivedPartial ? (
                  <span className="text-[11.5px] text-amber-200/80">Partial metadata · original settings file absent</span>
                ) : null}
              </div>
              <div className="mt-3">
                <KeyValueGrid
                  rows={[
                    ["Symbols", symbols.length ? symbols.join(", ") : "—"],
                    ["Timeframe", timeframe || "—"],
                    ["Period", periodStart && periodEnd ? `${periodStart} → ${periodEnd}` : periodEnd || periodStart || "—"],
                    ["Lookback", hasLookback ? `${config!.timespanCount} ${config!.timespanUnit}` : "—"],
                    ["Horizon", typeof config?.horizonBars === "number" ? `${config.horizonBars} bars` : "—"],
                    ["Take profit / stop", hasTpSl ? `${(config!.takeProfitFraction * 100).toFixed(2)}% / ${(config!.stopLossFraction * 100).toFixed(2)}%` : "—"],
                  ]}
                />
              </div>
              {stats.breakdown ? (
                <p className="mt-3 text-[13px] leading-relaxed text-[#FAFAFA]/60">
                  {Number.isFinite(stats.breakdown.raw_bars) ? stats.breakdown.raw_bars.toLocaleString() : "—"} bars checked
                  {Number.isFinite(stats.breakdown.label1_found) ? `, ${stats.breakdown.label1_found.toLocaleString()} label 1` : ""}
                  {Number.isFinite(stats.breakdown.label0_found) ? ` and ${stats.breakdown.label0_found.toLocaleString()} label 0 outcomes found` : ""}
                  {stats.breakdown.incomplete_horizon ? `, ${Number(stats.breakdown.incomplete_horizon).toLocaleString()} without a complete horizon` : ""}
                  {stats.breakdown.invalid_windows ? `, ${Number(stats.breakdown.invalid_windows).toLocaleString()} with missing prices` : ""}
                  {stats.breakdown.render_failed ? `, ${Number(stats.breakdown.render_failed).toLocaleString()} not rendered` : ""}.
                </p>
              ) : null}
            </section>
          </div>
          <ResultObservation observation={observation} />
          {findings.length ? (
            <ComponentErrorBoundary label="Dataset findings">
              <FindingCards findings={findings} maxColumns={3} />
            </ComponentErrorBoundary>
          ) : (
            <p className="text-[13px] text-[#FAFAFA]/55">The generation report has no recorded size, balance, or data-quality exception.</p>
          )}
          <ComponentErrorBoundary label="Dataset sample">
            <DatasetSample runId={runId} onInspect={(filename) => { if (filename) onSelect(filename); onView("inspection"); }} />
          </ComponentErrorBoundary>
        </div>
      ) : null}

      {view === "inspection" ? (
        <div className="space-y-4">
          <ComponentErrorBoundary label="Dataset browser">
            <DatasetBrowser runId={runId} selected={selectedFile} onSelect={onSelect} />
          </ComponentErrorBoundary>
          {stats.breakdown ? (
            <section className={`${workspaceSurface} p-4`}>
              <h2 className="mb-3 text-[13px] font-medium">Generation counts</h2>
              <KeyValueGrid
                rows={[
                  ["Bars", Number.isFinite(stats.breakdown.raw_bars) ? stats.breakdown.raw_bars.toLocaleString() : "—"],
                  ["Windows checked", Number.isFinite(stats.breakdown.decision_bars) ? stats.breakdown.decision_bars.toLocaleString() : "—"],
                  ["Complete outcomes", Number.isFinite(stats.breakdown.valid_windows) ? stats.breakdown.valid_windows.toLocaleString() : "—"],
                  ["Incomplete horizon", Number.isFinite(stats.breakdown.incomplete_horizon) ? stats.breakdown.incomplete_horizon.toLocaleString() : "—"],
                  ["Missing prices", Number.isFinite(stats.breakdown.invalid_windows) ? stats.breakdown.invalid_windows.toLocaleString() : "—"],
                  ["Written", Number.isFinite(stats.breakdown.final_total) ? stats.breakdown.final_total.toLocaleString() : "—"],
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

function DatasetOrgControls({
  runId,
  registeredDatasetId,
}: {
  runId: string;
  registeredDatasetId: string | null;
}) {
  const { user } = useAuth();
  const overview = useOverviewRecord();
  const match = overview.data?.datasets.find(
    (item) =>
      item.generator_run_id === runId ||
      item.id === `generated:${runId}` ||
      (registeredDatasetId != null && item.dataset_id === registeredDatasetId),
  );
  const [favorite, setFavorite] = useState(Boolean(match?.favorite));
  const [favError, setFavError] = useState<string | null>(null);
  const [favBusy, setFavBusy] = useState(false);
  const labelId = registeredDatasetId ?? `generated:${runId}`;
  const refresh = () => {
    if (user?.id) void refreshOverview(user.id);
  };

  useEffect(() => {
    setFavorite(Boolean(match?.favorite));
  }, [match?.favorite]);

  const toggleFavorite = async () => {
    const next = !favorite;
    setFavorite(next);
    setFavBusy(true);
    setFavError(null);
    try {
      const overlay = await datasetsApi.updateLabel(labelId, { favorite: next });
      setFavorite(!!overlay.favorite);
      refresh();
    } catch (err) {
      setFavorite(!next);
      setFavError(err instanceof Error ? err.message : "Could not update favorite");
    } finally {
      setFavBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3">
        <FavoriteToggle on={favorite} disabled={favBusy} onToggle={() => void toggleFavorite()} />
        <span className="ml-1.5 text-[13px] text-[#FAFAFA]/80">{favorite ? "Favorited" : "Favorite"}</span>
      </span>
      {favError ? <span className="text-[12px] text-[#FCA5A5]">{favError}</span> : null}
    </div>
  );
}

function RecordedConfig({ config, stats }: { config: TrainingChartGeneratorConfig; stats: DatasetStats }) {
  const source = config._metadata_source ?? "recorded_config";
  const isPartial = source === "derived_partial";
  const groups: { title: string; rows: [string, string][] }[] = [
    {
      title: "Market data",
      rows: [
        ["Symbols", config.symbols || "—"],
        ["Timeframe", config.timeframe || stats.timeframe || "—"],
        ["Dataset end", config.referenceEndIso || "—"],
        ["Training start", config.trainingStartIso || "—"],
      ],
    },
    {
      title: "Chart",
      rows: [
        ["Type", typeof config.useCandles === "boolean" ? (config.useCandles ? "Candlestick" : "Line") : stats.chart_type || "—"],
        ["History", config.timespanCount != null && config.timespanUnit ? `${config.timespanCount} ${config.timespanUnit}` : "—"],
        ["Image", config.imageDimension != null ? `${config.imageDimension} px` : "—"],
        ["End offset", config.endOffset != null ? String(config.endOffset) : "—"],
      ],
    },
    {
      title: "Labels",
      rows: [
        ["Horizon", typeof config.horizonBars === "number" ? `${config.horizonBars} bars` : "—"],
        ["Take profit", typeof config.takeProfitFraction === "number" ? `${(config.takeProfitFraction * 100).toFixed(2)}%` : "—"],
        ["Stop loss", typeof config.stopLossFraction === "number" ? `${(config.stopLossFraction * 100).toFixed(2)}%` : "—"],
        ["Balance", config.balanceMode === "keep_all" ? "Keep all" : config.balanceMode === "match_minority" ? "Balanced" : "—"],
      ],
    },
    {
      title: "Composition",
      rows: [
        ["Charts per class", config.chartsPerLabel != null ? String(config.chartsPerLabel) : "—"],
        ["Size mode", config.volumeMode === "by_period" ? "Fixed period" : config.volumeMode === "by_charts" ? "Fixed size" : "—"],
        ["Extend history", typeof config.extendHistory === "boolean" ? (config.extendHistory ? "Yes" : "No") : "—"],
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
    <div className="space-y-4">
      {isPartial ? (
        <WarningNote>
          The original generator settings file is not stored for this historical run. The populated values below are derived strictly from recorded dataset statistics and provenance; missing fields are shown as — and are not reconstructed from current defaults.
        </WarningNote>
      ) : source === "recorded_run_payload" ? (
        <p className="text-[12.5px] text-[#FAFAFA]/55">
          Recovered from the recorded run submission payload persisted with this job.
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        {groups.map((group) => (
          <div key={group.title}>
            <h3 className="mb-2 text-[12.5px] text-[#FAFAFA]/45">{group.title}</h3>
            <KeyValueGrid cols={2} rows={group.rows} />
          </div>
        ))}
      </div>
    </div>
  );
}
