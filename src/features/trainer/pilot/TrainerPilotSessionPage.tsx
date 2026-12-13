import { useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowRight, Download, RefreshCw, WifiOff } from "lucide-react";
import { trainerApi, type TrainerProgressResponse, type TrainingSession } from "@/lib/api";
import { cx, EmptyState, btnPrimary } from "@/features/review/components/primitives";
import { fmtDateTime } from "@/lib/viz/format";
import { marketLabel, stageOf } from "@/features/trainer/lib";
import { useTrainingRun } from "@/features/trainer/useTrainingRun";
import { PilotAccess } from "./PilotAccess";
import { TrainerPilotResultsTabs, type ResultsTab } from "./TrainerPilotResultsTabs";
import { TrainerPilotResultsOverview } from "./TrainerPilotResultsOverview";
import { TrainerPilotEvaluation } from "./TrainerPilotEvaluation";
import { TrainerPilotResearch } from "./TrainerPilotResearch";
import { TrainerPilotProvenance } from "./TrainerPilotProvenance";
import { checkpointView } from "./resultsModel";
import { TrainerPilotLive } from "./TrainerPilotLive";
import { TrainerResultsAssistance } from "./trainerAssistance";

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
      const value = (row as Record<string, unknown>)[key];
      const current = (pick as Record<string, unknown>)[key];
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
    return (
      <div className="space-y-4 py-6" aria-busy="true">
        <div className="h-8 w-64 rounded bg-[#141414]" />
        <div className="h-10 w-full rounded bg-[#141414]" />
        <div className="h-56 rounded-2xl bg-[#0D0D0D]" />
        <p className="text-[13px] text-[#FAFAFA]/45">{failures > 0 ? "Still trying to reach the server…" : "Restoring training session…"}</p>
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
        <nav aria-label="Run actions" className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <TrainerResultsAssistance session={session} runId={runId} />
          {canDownload ? (
            <button type="button" onClick={() => void onDownload()} className={cx(link, "inline-flex items-center gap-1.5")}>
              <Download className="h-3.5 w-3.5" aria-hidden /> Download model
            </button>
          ) : null}
          <Link to="/tools/trainer" className={link}>
            New training
          </Link>
          <Link to="/tools/run-log/trainer" className={link}>
            Previous runs
          </Link>
        </nav>
      </header>

      {connection === "reconnecting" ? (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-amber-300/25 bg-amber-300/[0.05] px-4 py-3 text-[13.5px] text-amber-100/90">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            Lost contact with the API ({failures} failed {failures === 1 ? "attempt" : "attempts"}). Showing the last update received.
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
