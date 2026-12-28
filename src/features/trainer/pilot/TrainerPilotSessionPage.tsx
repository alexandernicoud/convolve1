import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowRight, Download, RefreshCw, WifiOff } from "lucide-react";
import { trainerApi, type TrainerProgressResponse, type TrainingSession } from "@/lib/api";
import { cx, EmptyState, btnPrimary } from "@/features/review/components/primitives";
import { fmtDateTime } from "@/lib/viz/format";
import { marketLabel, stageOf } from "@/features/trainer/lib";
import { epochField } from "@/features/trainer/epochFields";
import { useTrainingRun } from "@/features/trainer/useTrainingRun";
import { PilotAccess } from "./PilotAccess";
import { TrainerPilotResultsTabs, type ResultsTab } from "./TrainerPilotResultsTabs";
import { TrainerPilotResultsOverview } from "./TrainerPilotResultsOverview";
import { TrainerPilotEvaluation } from "./TrainerPilotEvaluation";
import { TrainerPilotResearch } from "./TrainerPilotResearch";
import { TrainerPilotProvenance } from "./TrainerPilotProvenance";
import { checkpointView } from "./resultsModel";
import { TrainerPilotLive, useTrainerCompletionGuidance } from "./TrainerPilotLive";
import { trainingObservation } from "@/features/workflow/evidence";
import { UseAsCurrentResearch } from "@/features/workflow/observation";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { useWorkflowPage } from "@/features/workflow/provider";
import { refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { useAuth } from "@/context/AuthContext";
import {
  ExperimentAssociatePanel,
  resolveInstrumentExperimentId,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { TrainerResultsAssistance } from "./trainerAssistance";
import { ResultActionBar } from "@/features/research/ResultActionBar";
import { Bone, LoadingRegion, SkeletonChart, SkeletonPanel, SkeletonStatGrid } from "@/components/skeleton/Skeleton";

const TABS: ResultsTab[] = ["overview", "evaluation", "research", "configuration"];

const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";

function useResultsTab(research: boolean) {
  const [params, setParams] = useSearchParams();
  const allowed = research ? TABS : TABS.filter((t) => t !== "research");
  const raw = params.get("tab");
  const tab: ResultsTab = allowed.includes(raw as ResultsTab) ? (raw as ResultsTab) : "overview";
  const setTab = (next: ResultsTab) => {
    const nextParams = new URLSearchParams(params);
    if (next === "overview") nextParams.delete("tab");
    else nextParams.set("tab", next);
    setParams(nextParams, { replace: true });
  };
  return { tab, setTab, allowed };
}

/** Development-only view of a finished run's recorded prefix. It is not a live job. */
function recordedPreview(session: TrainingSession, mode: string): { data: TrainerProgressResponse; note: string } | null {
  if (!import.meta.env.DEV) return null;
  if (mode === "preparing") {
    return {
      note: "Development preview of this run’s recorded configuration, before any epoch. This job is not running.",
      data: {
        status: "running",
        progress: { phase: "preparing", percent: 0, message: "Preparing the recorded dataset split." },
        session: { ...session, stage: "preparing", history: [], epochs_completed: 0, best_epoch: null, best_metrics: null, live_epoch: null, summary: undefined, started_at: null, finished_at: null, error: null, timings: null, mean_epoch_seconds: null },
      },
    };
  }
  if (mode === "training") {
    const history = [...session.history].sort((a, b) => a.epoch - b.epoch).slice(0, Math.min(2, session.history.length));
    if (!history.length) return null;
    const key = session.selection_metric?.name ?? "val_loss";
    const higher = session.selection_metric?.mode === "max";
    const best = history.reduce((pick, row) => {
      const value = epochField(row, key);
      const current = epochField(pick, key);
      if (typeof value !== "number" || !Number.isFinite(value)) return pick;
      if (typeof current !== "number" || !Number.isFinite(current)) return row;
      return higher ? (value > current ? row : pick) : value < current ? row : pick;
    });
    const configured = session.epochs_total ?? session.config?.epochs ?? history.length;
    return {
      note: `Development preview of recorded history through epoch ${history[history.length - 1].epoch}. This job is not running.`,
      data: {
        status: "running",
        progress: { phase: "training", percent: configured > 0 ? (history.length / configured) * 100 : 0, epoch: history.length, epochs: configured },
        session: {
          ...session,
          stage: "training",
          history,
          epochs_completed: history.length,
          best_epoch: best.epoch,
          live_epoch: null,
          summary: undefined,
          finished_at: history[history.length - 1].timestamp ?? session.started_at ?? null,
          error: null,
          timings: null,
          evaluation: null,
          mean_epoch_seconds: null,
        },
      },
    };
  }
  return null;
}

function SessionBody() {
  const { runId } = useParams();
  const [params] = useSearchParams();
  const { data, connection, failures, refresh, cancel, resume } = useTrainingRun(runId);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  if (!runId) return <Navigate to="/tools/trainer" replace />;

  if (connection === "not_found" || connection === "forbidden") {
    return (
      <div className="mx-auto max-w-3xl py-10">
        <EmptyState
          title="This training run could not be found"
          body="It may belong to another account, or its files were removed. Runs you started are listed in the Search Hub."
          action={
            <div className="flex gap-2">
              <Link to="/tools/trainer" className={btnPrimary}>
                New training configuration
              </Link>
              <Link to="/tools/run-log?tab=runs" className="inline-flex items-center rounded-xl border border-white/15 px-4 py-2 text-sm text-white/80">
                Open Search Hub
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  if (!data) {
    const statusText = failures > 0 ? "Reconnecting to server…" : "Opening training results";
    return (
      <div className="space-y-4 py-2">
        <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
          {statusText}
        </p>
        <LoadingRegion label={statusText} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-2">
              <Bone className="h-5 w-56 max-w-[70vw]" />
              <Bone className="h-3 w-80 max-w-[85vw]" />
            </div>
            <div className="flex items-center gap-2">
              <Bone className="h-8 w-28 rounded-lg" />
              <Bone className="h-8 w-24 rounded-lg" />
            </div>
          </div>
          <SkeletonStatGrid count={4} />
          <div className="flex gap-2">
            <Bone className="h-8 w-20 rounded-lg" />
            <Bone className="h-8 w-24 rounded-lg" />
            <Bone className="h-8 w-24 rounded-lg" />
            <Bone className="h-8 w-28 rounded-lg" />
          </div>
          <div className="grid gap-4 lg:grid-cols-12">
            <SkeletonChart height={220} className="lg:col-span-8" />
            <SkeletonPanel rows={4} className="lg:col-span-4" />
          </div>
        </LoadingRegion>
      </div>
    );
  }

  const session = data.session ?? null;
  const stage = stageOf(data);
  const preview = import.meta.env.DEV && session && stage === "completed" ? recordedPreview(session, params.get("preview") || "") : null;
  if (preview || stage !== "completed" || !session) {
    return (
      <TrainerPilotLive
        runId={runId}
        data={preview?.data ?? data}
        connection={connection}
        failures={failures}
        refresh={refresh}
        cancel={cancel}
        resume={resume}
        replay={preview?.note}
      />
    );
  }

  return <CompletedResults runId={runId} dataStatus={data.status} session={session} message={data.progress?.message} connection={connection} failures={failures} refresh={refresh} downloadError={downloadError} setDownloadError={setDownloadError} />;
}

function CompletedResults({
  runId,
  dataStatus,
  session,
  message,
  connection,
  failures,
  refresh,
  downloadError,
  setDownloadError,
}: {
  runId: string;
  dataStatus: string;
  session: TrainingSession;
  message?: string;
  connection: string;
  failures: number;
  refresh: () => void;
  downloadError: string | null;
  setDownloadError: (v: string | null) => void;
}) {
  useTrainerCompletionGuidance(runId, session);
  useWorkflowPage({
    instrument: "train",
    formAsset: { kind: "run", id: runId },
    requirement: null,
    evidence: null,
    observation: trainingObservation(session, runId),
  });
  const research = !!session.research?.enabled;
  const { tab, setTab, allowed } = useResultsTab(research);
  const cp = checkpointView(session);
  const name = (session.model_name || "").replace(/\.keras$/i, "") || "Training run";
  const dataset = session.dataset?.name || (session.dataset?.id ? `Dataset ${session.dataset.id.slice(-8)}` : null);
  const market = marketLabel(session.dataset?.market);
  const arch = session.architecture?.family || session.model?.architecture || null;
  const when = session.finished_at ?? session.started_at;
  // The progress payload maps a succeeded database row to `done`. The download route serves the
  // model file either way, so the pilot also offers it if `succeeded` is ever returned directly.
  const canDownload = dataStatus === "done" || dataStatus === "succeeded";
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const overview = useOverviewRecord();
  const originatingExperimentId = resolveInstrumentExperimentId({ search: searchParams, runId });
  useEffect(() => {
    if (canDownload && user?.id) void refreshOverview(user.id);
  }, [canDownload, runId, user?.id]);
  const existingBacktest = useMemo(() => {
    const runs = overview.data?.runs ?? [];
    return runs.find(
      (r) =>
        r.tool === "backtester" &&
        r.status === "succeeded" &&
        (r.links?.trainer_run_id === runId || r.links?.model_id === runId),
    ) ?? null;
  }, [overview.data?.runs, runId]);
  const compatibleTestDatasetId = useMemo(() => {
    const datasets = overview.data?.datasets ?? [];
    const related = datasets.filter((d) => {
      if (d.kind !== "test" || d.catalog_only) return false;
      if (d.training_run_id && d.training_run_id !== runId) return false;
      if (d.model_id && d.model_id !== runId && d.training_run_id !== runId) return false;
      const relatedToModel = d.training_run_id === runId || d.model_id === runId || (d.used_by_training_runs ?? []).includes(runId);
      const inExperiment = Boolean(originatingExperimentId && (d.experiment_ids ?? []).includes(originatingExperimentId));
      return relatedToModel || inExperiment;
    });
    const lineage = related.filter((d) => d.training_run_id === runId || d.model_id === runId || (d.used_by_training_runs ?? []).includes(runId));
    if (lineage.length === 1) return lineage[0]!.dataset_id || lineage[0]!.id;
    if (!lineage.length && related.length === 1) return related[0]!.dataset_id || related[0]!.id;
    return null;
  }, [overview.data?.datasets, originatingExperimentId, runId]);
  const backtestHref = withExperimentDestination(
    `/tools/backtester?modelRunId=${encodeURIComponent(runId)}${compatibleTestDatasetId ? `&datasetId=${encodeURIComponent(compatibleTestDatasetId)}` : ""}`,
    originatingExperimentId,
  );
  const existingBacktestHref = existingBacktest
    ? withExperimentDestination(`/tools/backtester/runs/${encodeURIComponent(existingBacktest.id)}`, originatingExperimentId)
    : null;
  const analysisHref = withExperimentDestination(
    `/tools/analysis?model=${encodeURIComponent(`trained:${runId}`)}`,
    originatingExperimentId,
  );
  const improveHref = withExperimentDestination(
    `/tools/improve?model=${encodeURIComponent(`trained:${runId}`)}&from=trainer`,
    originatingExperimentId,
  );
  const deployHref = withExperimentDestination(
    `/tools/deploy?trainingRunId=${encodeURIComponent(runId)}`,
    originatingExperimentId,
  );
  const exp = session.experiment;

  const onDownload = async () => {
    setDownloadError(null);
    try {
      await trainerApi.downloadModel(runId);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "Could not download the model");
    }
  };

  return (
    <div className="pb-2 font-sans text-[#FAFAFA]">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="truncate text-[18px] font-semibold leading-none tracking-[-0.03em] text-[#FAFAFA]">
            {name}
            <span className="text-[#A6ECC8]">.</span>
          </h2>
          <p className="mt-1 truncate text-[12.5px] leading-none text-[#FAFAFA]/55">
            <span className="text-[#FAFAFA]/80">Completed</span>
            <span className="px-1.5 text-[#FAFAFA]/25">·</span>
            {cp.methodology === "economic" ? "Economic training" : "ML training"}
            {arch ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{arch}</> : null}
            {dataset ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{dataset}</> : null}
            {market ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{market}</> : null}
            {when ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{fmtDateTime(when)}</> : null}
            {exp ? (
              <>
                <span className="px-1.5 text-[#FAFAFA]/25">·</span>
                Improve{exp.preset ? ` ${exp.preset}` : ""}
                {exp.variant_key ? ` ${exp.variant_key}` : ""}
                {exp.parent_run_id ? (
                  <>
                    {" "}
                    <Link className="underline-offset-2 hover:text-[#FAFAFA] hover:underline" to={`/tools/trainer/runs/${encodeURIComponent(exp.parent_run_id)}`}>
                      Parent
                    </Link>
                  </>
                ) : null}
              </>
            ) : null}
          </p>
        </div>
        <nav aria-label="Run actions" className="flex flex-wrap items-center justify-end gap-2">
          <TrainerResultsAssistance session={session} runId={runId} />
          {canDownload ? (
            <ResultActionBar
              secondary={[
                ...(existingBacktestHref ? [{ id: "view-bt", label: "View backtest", to: existingBacktestHref }] : []),
                { id: "analyse", label: "Analyse model", to: analysisHref },
                { id: "improve", label: "Improve model", to: improveHref },
              ]}
              overflow={[
                { id: "deploy", label: "Deploy", to: deployHref },
                { id: "download", label: "Download model", onClick: () => void onDownload() },
                { id: "new", label: "New training", to: withExperimentDestination("/tools/trainer", originatingExperimentId) },
                { id: "prev", label: "Previous runs", to: "/tools/run-log/trainer" },
              ]}
              overflowExtra={<UseAsCurrentResearch asset={{ kind: "run", id: runId }} />}
              extra={
                <ExperimentAssign
                  placement="header"
                  kind="run"
                  assetId={runId}
                  experimentIds={overview.data?.runs.find((run) => run.id === runId)?.experiment_ids}
                  onChanged={() => {
                    if (user?.id) void refreshOverview(user.id);
                  }}
                />
              }
              primary={{
                id: "backtest",
                label: "Backtest model",
                to: backtestHref,
                icon: <ArrowRight className="h-3.5 w-3.5" aria-hidden />,
              }}
            />
          ) : (
            <>
              <Link to={withExperimentDestination("/tools/trainer", originatingExperimentId)} className={link}>
                New training
              </Link>
              <ExperimentAssign
                placement="header"
                kind="run"
                assetId={runId}
                experimentIds={overview.data?.runs.find((run) => run.id === runId)?.experiment_ids}
                onChanged={() => {
                  if (user?.id) void refreshOverview(user.id);
                }}
              />
            </>
          )}
        </nav>
      </header>

      <ExperimentAssociatePanel runId={runId} knownExperimentId={originatingExperimentId} className="mt-3 mb-2" />

      {connection === "reconnecting" ? (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-amber-300/25 bg-amber-300/[0.05] px-4 py-3 text-[13.5px] text-amber-100/90">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            Status could not be refreshed ({failures} failed {failures === 1 ? "attempt" : "attempts"}). Showing the last
            confirmed progress — a failed poll does not mark training as failed. Run {runId}.
          </span>
          <button type="button" className="inline-flex items-center gap-1.5 text-[13px] text-[#FAFAFA]" onClick={refresh}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : null}
      {downloadError ? <p className="mb-4 text-[13.5px] text-red-200/90">{downloadError}</p> : null}

      <TrainerPilotResultsTabs tab={tab} tabs={allowed} onChange={setTab} />
      <div className="pt-2">
        {tab === "overview" ? <TrainerPilotResultsOverview session={session} runId={runId} /> : null}
        {tab === "evaluation" ? <TrainerPilotEvaluation session={session} runId={runId} /> : null}
        {tab === "research" && research ? <TrainerPilotResearch session={session} runId={runId} /> : null}
        {tab === "configuration" ? <TrainerPilotProvenance session={session} message={message} /> : null}
      </div>
    </div>
  );
}

/** Completed-results pilot. Non-completed runs render the existing session page. */
export default function TrainerPilotSessionPage() {
  return (
    <PilotAccess>
      <SessionBody />
    </PilotAccess>
  );
}
