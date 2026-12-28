import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import {
  ExperimentContextBar,
  resolveInstrumentExperimentId,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { ArrowRight, Download, RefreshCw, Square, WifiOff } from "lucide-react";
import type { TrainerProgressResponse, TrainingEpoch, TrainingSession } from "@/lib/api";
import { downloadText, fmtClock, fmtDateTime, fmtDuration, fmtInt, fmtNum, fmtPct, isFiniteNum, MISSING, toCsv } from "@/lib/viz/format";
import { cx } from "@/features/review/components/primitives";
import { marketLabel, STAGE_DETAIL, STAGE_LABEL, STAGE_ORDER, elapsedSeconds, epochProgress, fmtPhaseSeconds, patienceUsed, remainingLikely, remainingUpperBound, stageOf, timingRows } from "@/features/trainer/lib";
import { selectionName } from "@/features/trainer/evaluation";
import { epochField } from "@/features/trainer/epochFields";
import { fmtSci, runCompute } from "@/features/trainer/compute";
import { EPOCH_CSV_COLUMNS } from "@/features/trainer/TrainingSessionPage";
import type { Connection } from "@/features/trainer/useTrainingRun";
import { availableCurves, curveLabel, PilotCurve, preferredCurve, type CurveId } from "./PilotResultsCharts";
import { checkpointView, formatEpochMetric, sessionMethodology } from "./resultsModel";
import { PilotInfo } from "./PilotInfo";
import { TrainerLiveAssistance } from "./trainerAssistance";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { EpochBlocks, StageList, type StageState } from "@/features/workspace/progress";
import { focusRing, pilotSurface, usePaneRemainder } from "./PilotLayout";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { terminalPreviewActive } from "@/features/workflow/guidance/preview";
import { recordedFacts } from "@/features/workflow/guidance/terminal";
import { observationNote, trainingObservation } from "@/features/workflow/evidence";
import { computationWatch, trainerWaiting } from "@/features/workflow/guidance/topics";

const surface = pilotSurface;

/** Finished results replace the live view. This publishes the same completion draft so a watched run can still open the dialog. A historical result stays closed unless a development preview is requested. */
export function useTrainerCompletionGuidance(runId: string, session: TrainingSession | null) {
  const location = useLocation();
  const savedEpoch = session?.summary?.saved_weights_epoch;
  const fallbackWeights = session?.summary?.saved_weights_are_fallback === true;
  const modelReady = savedEpoch != null && !fallbackWeights;
  const savedMetrics = modelReady ? session?.summary?.saved_weights_metrics ?? null : null;
  const selection = session?.selection_metric?.name ?? null;
  const selectionValue = savedMetrics && selection ? epochField(savedMetrics, selection) : null;
  const fraction = selection === "val_loss" || selection === "val_asv" || selection === "val_vtr" ? false : true;
  useConfigurationGuidance({
    active: false,
    items: [],
    computation: session ? computationWatch("succeeded", runId) : null,
    terminal: session
      ? {
          runId,
          instrument: "train",
          status: "succeeded",
          identity: [session.model_name?.replace(/\.keras$/i, ""), session.dataset?.name].filter(Boolean).join(" · ") || "Training run",
          artifactReady: modelReady,
          facts: recordedFacts([
            { label: "Saved epoch", value: modelReady && savedEpoch != null ? String(savedEpoch) : null },
            { label: selectionName(session), value: isFiniteNum(selectionValue) ? (fraction ? fmtPct(selectionValue) : fmtNum(selectionValue)) : null },
            { label: "Epochs recorded", value: isFiniteNum(session.epochs_completed) ? String(session.epochs_completed) : null },
          ]),
          preview: terminalPreviewActive(location.search, "trainer"),
          observation: observationNote(trainingObservation(session, runId)),
          primary: modelReady
            ? { label: "Configure analysis", href: `/tools/analysis?model=${encodeURIComponent(`trained:${runId}`)}`, kind: "continue" }
            : { label: "Review this run", href: location.pathname, kind: "inspect" },
          secondary: modelReady
            ? [
                { label: "View training results", href: location.pathname, kind: "inspect" },
                {
                  label: "Configure backtesting",
                  href: withExperimentDestination(
                    `/tools/backtester?modelRunId=${encodeURIComponent(runId)}`,
                    resolveInstrumentExperimentId({ search: new URLSearchParams(location.search), runId }),
                  ),
                  kind: "continue",
                },
              ]
            : [],
        }
      : null,
  });
}

type Metric = { id: string; label: string; value: string; emphasis?: boolean };

function latestRow(session: TrainingSession | null): TrainingEpoch | undefined {
  const rows = session?.history ?? [];
  return rows.length ? rows[rows.length - 1] : undefined;
}

function bestRow(session: TrainingSession | null): TrainingEpoch | undefined {
  const epoch = session?.best_epoch;
  if (!epoch) return undefined;
  return session?.history?.find((row) => row.epoch === epoch);
}

function metric(id: string, label: string, key: string, row: TrainingEpoch | undefined, emphasis = false): Metric | null {
  const raw = row ? epochField(row, key) : undefined;
  if (!isFiniteNum(raw)) return null;
  return { id, label, value: formatEpochMetric(key, raw), emphasis };
}

/** Latest observed epoch and the provisional best checkpoint. Missing values are omitted, never shown as zero. */
function liveMetrics(session: TrainingSession | null): Metric[] {
  if (!session) return [];
  const latest = latestRow(session);
  const best = bestRow(session);
  const epoch = latest?.epoch;
  const methodology = checkpointView(session).methodology;
  const criterion = session.selection_metric?.name ?? "val_loss";
  const out: Metric[] = [];
  const push = (item: Metric | null) => {
    if (item) out.push(item);
  };
  if (methodology === "economic") {
    push(metric("asv", `ASV · epoch ${epoch ?? ""}`, "val_asv", latest));
    push(metric("vtr", `VTR · epoch ${epoch ?? ""}`, "val_vtr", latest));
    push(metric("best", `Best ${selectionName(session)} · epoch ${best?.epoch ?? ""}`, criterion, best, true));
    push(metric("loss", `Validation loss · epoch ${epoch ?? ""}`, "val_loss", latest));
    push(metric("precision", `Precision · epoch ${epoch ?? ""}`, "val_precision", latest));
  } else {
    push(metric("train-loss", `Training loss · epoch ${epoch ?? ""}`, "loss", latest));
    push(metric("val-loss", `Validation loss · epoch ${epoch ?? ""}`, "val_loss", latest));
    push(metric("acc", `Accuracy · epoch ${epoch ?? ""}`, "val_accuracy", latest));
    push(metric("precision", `Precision · epoch ${epoch ?? ""}`, "val_precision", latest));
    push(metric("best", `Best ${selectionName(session)} · epoch ${best?.epoch ?? ""}`, criterion, best, true));
  }
  return out.slice(0, 5);
}

function modelSaved(session: TrainingSession | null, stage: string): boolean {
  if (stage === "completed") return true;
  return session?.summary?.saved_weights_epoch != null;
}

export function TrainerPilotLive({
  runId,
  data,
  connection,
  failures,
  refresh,
  cancel,
  resume,
  replay,
}: {
  runId: string;
  data: TrainerProgressResponse;
  connection: Connection;
  failures: number;
  refresh: () => void;
  cancel: () => Promise<void>;
  resume: () => Promise<void>;
  /** Development-only label. Real mutation actions stay disabled. */
  replay?: string | null;
}) {
  const session = data.session ?? null;
  const stage = stageOf(data);
  const running = !replay && data.status !== "done" && data.status !== "succeeded" && data.status !== "failed" && data.status !== "cancelled" && data.status !== "interrupted";
  const trainerStatus = replay
    ? null
    : connection === "reconnecting"
      ? "uncertain"
      : data.status === "queued" || data.status === "running"
        ? data.status
        : data.status === "done" || data.status === "succeeded"
          ? "succeeded"
          : data.status === "interrupted"
            ? "interrupted"
            : data.status === "failed"
              ? "failed"
              : data.status === "cancelled"
                ? "cancelled"
              : connection === "live" && running
                ? "running"
                : null;
  const liveTraining = trainerStatus === "running" || trainerStatus === "queued";
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const liveExperimentId = resolveInstrumentExperimentId({ search: searchParams, runId });
  const backtestHref = withExperimentDestination(
    `/tools/backtester?modelRunId=${encodeURIComponent(runId)}`,
    liveExperimentId,
  );
  const analysisHref = withExperimentDestination(
    `/tools/analysis?model=${encodeURIComponent(`trained:${runId}`)}`,
    liveExperimentId,
  );
  const savedEpoch = session?.summary?.saved_weights_epoch;
  const fallbackWeights = session?.summary?.saved_weights_are_fallback === true;
  const modelReady = trainerStatus === "succeeded" && savedEpoch != null && !fallbackWeights;
  const savedMetrics = modelReady ? session?.summary?.saved_weights_metrics ?? null : null;
  const selection = session?.selection_metric?.name ?? null;
  const selectionValue = savedMetrics && selection ? epochField(savedMetrics, selection) : null;
  const fraction = selection === "val_loss" || selection === "val_asv" || selection === "val_vtr" ? false : true;
  const resumeEpoch = trainerStatus === "interrupted" && typeof session?.resumable_from_epoch === "number" ? session.resumable_from_epoch : null;
  const terminal = trainerStatus === "succeeded" || trainerStatus === "failed" || trainerStatus === "cancelled" || trainerStatus === "interrupted"
    ? {
        runId,
        instrument: "train" as const,
        status: trainerStatus as "succeeded" | "failed" | "cancelled" | "interrupted",
        identity: [session?.model_name?.replace(/\.keras$/i, ""), session?.dataset?.name].filter(Boolean).join(" · ") || "Training run",
        artifactReady: modelReady,
        recoverable: resumeEpoch != null,
        facts: recordedFacts([
          { label: "Saved epoch", value: modelReady && savedEpoch != null ? String(savedEpoch) : null },
          { label: selection ? selectionName({ selection_metric: { name: selection } }) : "Selection metric", value: isFiniteNum(selectionValue) ? (fraction ? fmtPct(selectionValue) : fmtNum(selectionValue)) : null },
          { label: "Epochs recorded", value: isFiniteNum(session?.epochs_completed) ? String(session?.epochs_completed) : null },
        ]),
        detail: trainerStatus === "failed" ? session?.error ?? data.error_message ?? null : null,
        preview: terminalPreviewActive(location.search, "trainer"),
        primary: trainerStatus === "interrupted" && resumeEpoch != null
          ? { label: "Inspect recovery options", href: `${location.pathname}#recovery`, kind: "inspect" as const }
          : modelReady
            ? { label: "Backtest model", href: backtestHref, kind: "continue" as const }
            : { label: "Review this run", href: location.pathname, kind: "inspect" as const },
        secondary: modelReady
          ? [
              { label: "View training results", href: location.pathname, kind: "inspect" as const },
              { label: "Analyse model", href: analysisHref, kind: "continue" as const },
            ]
          : [],
      }
    : null;
  useConfigurationGuidance({
    active: liveTraining,
    items: liveTraining ? trainerWaiting({
      runId,
      metric: session?.selection_metric?.name ?? session?.options?.selection_metric ?? null,
      retention: session?.research?.retention ?? session?.options?.research_retention ?? null,
      research: session?.research?.enabled === true,
      epochsCompleted: session?.epochs_completed,
      epochsTotal: session?.epochs_total ?? session?.config?.epochs ?? null,
    }) : [],
    computation: trainerStatus ? computationWatch(trainerStatus, runId) : null,
    terminal,
  });
  const stopping = !replay && data.status === "cancelled" && session?.worker_active === true;
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const [cancelling, setCancelling] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [curve, setCurve] = useState<CurveId | null>(null);

  const curves = session ? availableCurves(session) : [];
  const active = curves.includes(curve as CurveId) ? (curve as CurveId) : curves.length ? preferredCurve(session!, curves) : null;
  const metrics = liveMetrics(session);
  const saved = modelSaved(session, stage);
  const bestEpoch = session?.best_epoch ?? null;
  const checkpointLabel = !saved && bestEpoch ? `Best so far · ${bestEpoch}` : undefined;

  const paneRef = useRef<HTMLDivElement>(null);
  const budget = usePaneRemainder(paneRef);
  const resumeFrom = !running && !stopping ? session?.resumable_from_epoch ?? null : null;
  const showRetry = !running && !stopping && !resumeFrom && !!session?.retry_only;

  const onCancel = async () => {
    if (replay) return;
    setCancelling(true);
    setActionError(null);
    try {
      await cancel();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not cancel the run");
    } finally {
      setCancelling(false);
    }
  };
  const onResume = async () => {
    if (replay) return;
    setResuming(true);
    setActionError(null);
    try {
      await resume();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not resume the run");
    } finally {
      setResuming(false);
    }
  };

  const name = (session?.model_name || "").replace(/\.keras$/i, "") || "Training run";
  const dataset = session?.dataset?.name || (session?.dataset?.id ? `Dataset ${session.dataset.id.slice(-8)}` : null);
  const market = marketLabel(session?.dataset?.market);
  const arch = session?.architecture?.family || session?.model?.architecture || null;
  const methodology = session ? (checkpointView(session).methodology === "economic" ? "Economic training" : "ML training") : null;
  const exp = session?.experiment;
  const statusLabel = replay
    ? "Development preview"
    : stopping
      ? "Stopping"
      : data.status === "interrupted"
        ? "Interrupted"
        : STAGE_LABEL[stage] ?? stage;

  return (
    <div ref={paneRef} className="flex flex-col gap-1 pb-2 font-sans text-[#FAFAFA]" style={budget ? { minHeight: budget } : undefined} data-trainer-live="">
      <ExperimentContextBar experimentFolderId={liveExperimentId} runId={runId} className="mb-1" />
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="truncate text-[18px] font-semibold leading-none tracking-[-0.03em]">
            {name}
            <span className="text-[#A6ECC8]">.</span>
          </h2>
          <p className="mt-1 truncate text-[12.5px] leading-none text-[#FAFAFA]/55">
            <span className={stage === "failed" || data.status === "interrupted" ? "text-[#FCA5A5]" : "text-[#FAFAFA]/80"}>{statusLabel}</span>
            {methodology ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{methodology}</> : null}
            {arch ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{arch}</> : null}
            {dataset ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{dataset}</> : null}
            {market ? <><span className="px-1.5 text-[#FAFAFA]/25">·</span>{market}</> : null}
            {exp ? (
              <>
                <span className="px-1.5 text-[#FAFAFA]/25">·</span>
                Improve{exp.preset ? ` ${exp.preset}` : ""}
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
        <nav aria-label="Run actions" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          <TrainerLiveAssistance runId={runId} data={data} connection={connection} replay={replay} />
          {running && !stopping ? (
            <button type="button" onClick={() => void onCancel()} disabled={cancelling || !!replay} className={cx(focusRing, "text-[#FAFAFA]/45 hover:text-[#FCA5A5] disabled:opacity-40")}>
              <Square className="mr-1 inline h-3 w-3" aria-hidden />
              {cancelling ? "Cancelling…" : "Cancel training"}
            </button>
          ) : null}
          <Link to="/tools/trainer" className="text-[#FAFAFA]/55 hover:text-[#FAFAFA]">New training</Link>
          <ExperimentAssign placement="header" kind="run" assetId={runId} />
          <Link to="/tools/run-log/trainer" className="text-[#FAFAFA]/55 hover:text-[#FAFAFA]">Previous runs</Link>
        </nav>
      </header>

      {replay ? (
        <p className="text-[12.5px] leading-snug text-[#FAFAFA]/70">{replay} Actions that would change this run are disabled.</p>
      ) : null}
      {connection === "reconnecting" ? (
        <div className="flex items-center gap-3 rounded-xl border border-amber-300/25 bg-amber-300/[0.05] px-3 py-2 text-[13px] text-amber-100/90">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            Status could not be refreshed ({failures} failed {failures === 1 ? "attempt" : "attempts"}). Training on the
            machine is unchanged. Figures below are the last confirmed update — a failed poll does not mark the run as
            failed.
          </span>
          <button type="button" className={cx(focusRing, "inline-flex items-center gap-1.5 text-[#FAFAFA]")} onClick={refresh}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : null}
      {actionError ? <p className="text-[13px] text-[#FCA5A5]">{actionError}</p> : null}
      <OutcomeNotice stage={stage} status={data.status} session={session} stopping={stopping} message={data.progress?.message} />

      <div className="grid items-stretch gap-2 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,1fr)]">
        <ProgressCard data={data} session={session} stage={stage} now={now} running={running && !stopping} />
        <StageTimeline stage={stage} queued={stage === "queued" || data.progress?.phase === "queued"} epochsDone={session?.epochs_completed ?? 0} />
      </div>

      {metrics.length ? (
        <section className={cx(surface, "flex flex-wrap overflow-hidden")} aria-label="Latest training metrics">
          {metrics.map((item) => (
            <div key={item.id} className={cx("min-w-[9.5rem] flex-1 border-[#2E2E2E] px-3 py-2", item.emphasis ? "border-t-2 border-t-[#FAFAFA]" : "border-t-2 border-t-transparent")}>
              <p className="text-[12.5px] leading-snug text-[#FAFAFA]/55">{item.label}</p>
              <p className="mt-1.5 font-digits text-[22px] font-semibold leading-none tabular-nums tracking-[-0.03em]">{item.value}</p>
            </div>
          ))}
        </section>
      ) : (
        <section className={cx(surface, "px-3 py-2.5")}>
          <p className="text-[13px] text-[#FAFAFA]/70">Waiting for the first completed epoch</p>
          <p className="mt-1 text-[12.5px] text-[#FAFAFA]/45">{data.progress?.message || STAGE_DETAIL[stage] || "Metrics are recorded at the end of each epoch."}</p>
        </section>
      )}

      <div className={cx("grid items-stretch gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]", active ? "min-h-[240px] max-h-[24rem] flex-[1.35]" : "")}>
        <section className={cx(surface, "h-full px-3 py-1.5", active ? "flex min-h-[240px] flex-col" : "")}>
          {session && active ? (
            <>
              <div className="min-h-0 flex-1">
                <PilotCurve
                  id={active}
                  session={session}
                  runId={runId}
                  fill
                  checkpointLabel={checkpointLabel}
                  leading={
                    <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Chart">
                      {curves.map((id) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setCurve(id)}
                          aria-pressed={id === active}
                          className={cx(focusRing, "rounded-full px-2.5 py-0.5 text-[12.5px]", id === active ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/50 hover:text-[#FAFAFA]")}
                        >
                          {curveLabel(id)}
                        </button>
                      ))}
                    </div>
                  }
                />
              </div>
              {(session.epochs_total ?? session.config?.epochs ?? 0) > (session.epochs_completed ?? session.history.length) ? (
                <p className="pt-1 text-[11.5px] text-[#FAFAFA]/40">
                  Plotted epochs are observed. Epochs after {session.epochs_completed ?? session.history.length} of the configured {session.epochs_total ?? session.config?.epochs} have not been recorded.
                </p>
              ) : null}
            </>
          ) : (
            <div className="px-1 py-2">
              <p className="text-[14px] text-[#FAFAFA]/75">No learning curve yet</p>
              <p className="mt-1 max-w-md text-[12.5px] leading-snug text-[#FAFAFA]/45">The plot starts when the first epoch finishes. Nothing is drawn for epochs that have not run.</p>
            </div>
          )}
        </section>
        <CheckpointPanel session={session} stage={stage} saved={saved} />
      </div>

      <ComputationRow session={session} running={running} />
      {resumeFrom ? (
        <ResumeBar epoch={resumeFrom} mode={session?.continuation_mode} resuming={resuming} disabled={!!replay} onResume={() => void onResume()} />
      ) : null}
      {showRetry ? <RetryBar runId={runId} epochsDone={session?.epochs_completed ?? 0} /> : null}
      <Details session={session} runId={runId} message={data.progress?.message} />
    </div>
  );
}

function OutcomeNotice({
  stage,
  status,
  session,
  stopping,
  message,
}: {
  stage: string;
  status: string;
  session: TrainingSession | null;
  stopping: boolean;
  message?: string;
}) {
  if (stage !== "failed" && stage !== "cancelled" && status !== "interrupted" && !stopping) return null;
  const error = session?.error || message;
  const reached = (session?.epochs_completed ?? 0) > 0 ? `Reached training, after ${session?.epochs_completed} completed epoch${session?.epochs_completed === 1 ? "" : "s"}.` : "Stopped before the first epoch finished.";
  const title = stopping ? "Stopping after the current batch" : status === "interrupted" ? "Training was interrupted" : stage === "cancelled" ? "Training was cancelled" : "Training failed";
  return (
    <section className={cx(surface, "px-3 py-2", stage === "failed" || status === "interrupted" ? "border-[#FCA5A5]/30" : "")}>
      <p className={cx("text-[13px] font-medium", stage === "failed" || status === "interrupted" ? "text-[#FCA5A5]" : "text-[#FAFAFA]")}>{title}</p>
      <p className="mt-1 text-[12.5px] leading-snug text-[#FAFAFA]/70">{error || (stage === "cancelled" ? "No further error was recorded." : "No error text was recorded.")}</p>
      <p className="mt-1 text-[12px] text-[#FAFAFA]/45">
        {reached} {stage === "cancelled" || stage === "failed" || status === "interrupted" ? "No model file is saved for this outcome." : null}
        {(session?.history?.length ?? 0) > 0 ? " Epoch metrics recorded before it stopped stay available below." : ""}
      </p>
    </section>
  );
}

function ProgressCard({
  data,
  session,
  stage,
  now,
  running,
}: {
  data: TrainerProgressResponse;
  session: TrainingSession | null;
  stage: string;
  now: number;
  running: boolean;
}) {
  const { done, total } = epochProgress(session);
  const elapsed = elapsedSeconds(session, now);
  const remaining = running ? remainingLikely(session) : null;
  const ceiling = running ? remainingUpperBound(session) : null;
  const pre = stage === "queued" || stage === "preparing" || stage === "initializing";
  const live = session?.live_epoch;
  const batch = live?.batch;
  const batches = live?.batches;
  const fraction = isFiniteNum(batch) && isFiniteNum(batches) && batches > 0 ? Math.min(1, batch / batches) : null;
  const queue = session?.queue;

  return (
    <section data-computation-progress className={cx(surface, "px-3 py-2.5")}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[12px] text-[#FAFAFA]/45">{pre ? STAGE_LABEL[stage] : "Epochs"}</p>
          <p className="mt-1 flex items-baseline gap-2">
            <span className="font-digits text-[28px] font-semibold leading-none tabular-nums">{pre ? "—" : done}</span>
            <span className="text-[13px] text-[#FAFAFA]/55">{total ? `of up to ${total}` : pre ? "No epoch finished" : "completed"}</span>
          </p>
        </div>
        <div className="text-right">
          <p className="text-[12px] text-[#FAFAFA]/45">{running ? "Elapsed" : "Duration"}</p>
          <p className="mt-1 font-digits text-[18px] font-semibold tabular-nums">{elapsed != null ? fmtClock(elapsed) : MISSING}</p>
          {remaining != null ? (
            <p className="mt-1 text-[12px] text-[#FAFAFA]/45">
              Estimate ~{fmtDuration(remaining)}
              {ceiling != null && ceiling > remaining * 1.2 ? ` · at most ${fmtDuration(ceiling)}` : ""}
            </p>
          ) : null}
        </div>
      </div>
      {total && !pre ? <EpochBlocks total={total} done={done} best={session?.best_epoch} /> : null}
      {running && stage === "training" && isFiniteNum(batch) && live?.epoch_in_progress ? (
        <div className="mt-2">
          <div className="flex items-baseline justify-between text-[12px] text-[#FAFAFA]/60">
            <span>
              {live.validating
                ? `Epoch ${live.epoch_in_progress} · scoring validation`
                : `Epoch ${live.epoch_in_progress} · batch ${fmtInt(batch)}${isFiniteNum(batches) ? ` of ${fmtInt(batches)}` : ""}`}
            </span>
            {isFiniteNum(live.images_per_second) && !live.validating ? <span className="font-digits tabular-nums">{fmtNum(live.images_per_second, 1)} img/s</span> : null}
          </div>
          {fraction != null ? (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.08]" role="progressbar" aria-valuenow={batch} aria-valuemax={batches ?? undefined} aria-valuemin={0}>
              <div className="h-full rounded-full bg-[#FAFAFA]" style={{ width: `${fraction * 100}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      {pre ? (
        <p className="mt-2 text-[12.5px] leading-snug text-[#FAFAFA]/50">
          {queue
            ? queue.waiting_for === "user"
              ? "Another run from this account is using the machine. This one starts when that finishes."
              : `Queue position ${queue.position}${queue.waiting_for === "gpu" ? " for a GPU" : ""}.`
            : data.progress?.message || STAGE_DETAIL[stage]}
        </p>
      ) : null}
    </section>
  );
}

function StageTimeline({ stage, queued, epochsDone }: { stage: string; queued: boolean; epochsDone: number }) {
  const steps = STAGE_ORDER.filter((step) => step !== "queued" || queued);
  const terminal = stage === "failed" || stage === "cancelled";
  const stoppedAt = epochsDone > 0 ? "training" : "preparing";
  const currentIndex = steps.indexOf((terminal ? stoppedAt : stage) as (typeof STAGE_ORDER)[number]);
  return (
    <StageList
      steps={steps.map((step, index) => {
        const done = currentIndex >= 0 && index < currentIndex;
        const active = !terminal && step === stage && stage !== "completed";
        const failedHere = terminal && step === stoppedAt;
        const state: StageState = failedHere ? "stopped" : active ? "active" : done ? "done" : "pending";
        return { id: step, label: STAGE_LABEL[step], state };
      })}
    />
  );
}

function CheckpointPanel({ session, stage, saved }: { session: TrainingSession | null; stage: string; saved: boolean }) {
  const best = bestRow(session);
  const criterion = session?.selection_metric?.name ?? "val_loss";
  const value = best ? formatEpochMetric(criterion, epochField(best, criterion)) : MISSING;
  const patience = patienceUsed(session);
  const es = session?.architecture?.early_stopping;
  const enabled = es?.enabled !== false;
  const { done, total } = epochProgress(session);
  return (
    <section className={cx(surface, "flex h-full flex-col px-3 py-2.5")}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">{saved ? "Saved checkpoint" : "Best so far"}</h2>
        <PilotInfo label="Checkpoint selection">
          <p>The best epoch is the one with the {session?.selection_metric?.mode === "max" ? "highest" : "lowest"} recorded {selectionName(session)} on the validation split.</p>
          <p>{saved ? "A model file has been saved for this run." : "This is provisional. A model file is written when training finishes, not after every epoch."}</p>
          <p>Early stopping can end the run before the configured maximum. Fewer epochs is then a completed run, not a failure.</p>
        </PilotInfo>
      </div>
      <p className="mt-2 font-digits text-[28px] font-semibold leading-none tabular-nums">{best?.epoch ?? "—"}</p>
      <p className="mt-1 text-[12.5px] text-[#FAFAFA]/55">
        {selectionName(session)} · {value === MISSING ? "Not recorded yet" : value}
      </p>
      <p className="mt-2 text-[12.5px] text-[#FAFAFA]/60">
        {done} completed{total ? ` · ${total} configured` : ""}
        {stage === "completed" && total != null && done < total ? " · stopped early" : ""}
      </p>
      <p className="mt-1 text-[12.5px] leading-snug text-[#FAFAFA]/45">
        {enabled
          ? `Early stopping watches ${es?.monitor || selectionName(session)}${es?.patience ? `, patience ${es.patience}` : ""}.${patience ? ` ${patience.since} epoch${patience.since === 1 ? "" : "s"} since the best.` : ""}`
          : "Early stopping is off. The run continues to the configured maximum and keeps the best epoch."}
      </p>
      {total ? <div className="mt-3"><EpochBlocks total={total} done={done} best={session?.best_epoch} /></div> : null}
    </section>
  );
}

function ComputationRow({ session, running }: { session: TrainingSession | null; running: boolean }) {
  const c = runCompute(session);
  const show = (value: number | null, format: (n: number) => string = fmtInt) => (value == null ? "—" : format(value));
  const timings = session?.timings;
  const started = (session?.epochs_completed ?? session?.history?.length ?? 0) > 0 || session?.live_epoch != null;
  if (!started) {
    return (
      <section className={cx(surface, "px-3 py-2.5")} aria-label="Computation">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">Computation</h2>
          <PilotInfo label="How these counts are derived">
            <p>Images, steps and parameter updates are counted from the recorded split, finished epochs and the latest batch report. They are not a separate monitor.</p>
            <p>Training FLOPs are an estimate: about three times one forward pass, for training images only. Validation is excluded.</p>
          </PilotInfo>
        </div>
        <p className="mt-1 text-[12.5px] text-[#FAFAFA]/45">Counts start when the first training batch is recorded. Nothing has been processed yet.</p>
      </section>
    );
  }
  const cells: { id: string; label: string; value: string; estimate?: boolean }[] = [
    { id: "images", label: "Images processed", value: show(c.imagesProcessed) },
    { id: "steps", label: "Optimizer steps", value: show(c.optimizerSteps) },
    { id: "updates", label: "Parameter updates", value: show(c.parameterUpdates, (n) => fmtSci(n)) },
    { id: "flops", label: "Training FLOPs", value: show(c.trainingFlopsEstimate, (n) => fmtSci(n)), estimate: true },
  ];
  if (isFiniteNum(timings?.train_images_per_second) || isFiniteNum(session?.live_epoch?.images_per_second)) {
    const rate = session?.live_epoch?.images_per_second ?? timings?.train_images_per_second;
    cells.push({ id: "rate", label: running && session?.live_epoch?.images_per_second ? "Throughput" : "Recorded throughput", value: isFiniteNum(rate) ? `${fmtNum(rate, 1)} img/s` : "—" });
  }
  if (isFiniteNum(timings?.peak_rss_mb)) cells.push({ id: "mem", label: "Peak memory", value: `${fmtInt(timings?.peak_rss_mb)} MB` });
  if (isFiniteNum(timings?.cpu_utilization)) cells.push({ id: "cpu", label: "CPU utilisation", value: fmtNum(timings?.cpu_utilization, 1) });
  return (
    <section className={cx(surface, "px-3 py-2")} aria-label="Computation">
      <div className="mb-1.5 flex items-center gap-2">
        <h2 className="text-[13px] font-medium text-[#FAFAFA]/80">{running ? "Computation so far" : "Computation recorded"}</h2>
        <PilotInfo label="How these counts are derived">
          <p>Images, steps and parameter updates are counted from the recorded split, finished epochs and the latest batch report. They are not a separate monitor.</p>
          <p>Training FLOPs are an estimate: about three times one forward pass, for training images only. Validation is excluded.</p>
          <p>Throughput, memory and CPU appear only when this run recorded them.</p>
        </PilotInfo>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {cells.map((cell) => (
          <div key={cell.id} className="min-w-[8.75rem] flex-1">
            <p className="text-[11.5px] leading-snug text-[#FAFAFA]/45">
              {cell.label}
              {cell.estimate ? " · est." : ""}
            </p>
            <p className={cx("mt-0.5 font-digits text-[16px] font-semibold leading-none tabular-nums", cell.value === "—" && "text-[#FAFAFA]/35")}>{cell.value}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function ResumeBar({
  epoch,
  mode,
  resuming,
  disabled,
  onResume,
}: {
  epoch: number;
  mode?: string | null;
  resuming: boolean;
  disabled: boolean;
  onResume: () => void;
}) {
  return (
    <section id="recovery" className={cx(surface, "flex flex-wrap items-center justify-between gap-3 px-3 py-2.5")}>
      <p className="max-w-3xl text-[12.5px] leading-snug text-[#FAFAFA]/65">
        A recovery checkpoint exists after epoch {epoch}. Resume continues this run from epoch {epoch + 1}.
        {mode === "approximate" ? " Continuation is approximate: a resumed run is not claimed to match an uninterrupted one." : ""}
      </p>
      <button type="button" disabled={disabled || resuming} onClick={onResume} className={cx(focusRing, "rounded-full bg-[#FAFAFA] px-3 py-1.5 text-[13px] font-medium text-black disabled:opacity-40")}>
        {resuming ? "Resuming…" : `Resume from epoch ${epoch + 1}`}
      </button>
    </section>
  );
}

function RetryBar({ runId, epochsDone }: { runId: string; epochsDone: number }) {
  return (
    <section className={cx(surface, "px-3 py-2.5")}>
      <p className="text-[12.5px] leading-snug text-[#FAFAFA]/65">
        No usable recovery checkpoint was found{epochsDone ? ` after ${epochsDone} epoch${epochsDone === 1 ? "" : "s"}` : ""}. Exact resume is unavailable. A new training run with the same configuration is a restart, not a continuation of {runId}.
      </p>
      <Link to="/tools/trainer" className="mt-2 inline-flex text-[13px] text-[#FAFAFA] underline-offset-2 hover:underline">
        Open the training configuration
      </Link>
    </section>
  );
}

function Details({ session, runId, message }: { session: TrainingSession | null; runId: string; message?: string }) {
  const rows = useMemo(() => [...(session?.history ?? [])].sort((a, b) => a.epoch - b.epoch), [session?.history]);
  const phases = timingRows(session?.timings ?? undefined);
  const economic = sessionMethodology(session) === "economic";
  const hasV2 = rows.some((row) => isFiniteNum(row.val_auc) || isFiniteNum(row.learning_rate) || isFiniteNum(row.val_precision));
  const c = session?.config;
  const exportCsv = () => {
    if (!rows.length) return;
    downloadText(`training_${runId}_epochs.csv`, toCsv(rows as unknown as Record<string, unknown>[], EPOCH_CSV_COLUMNS.map((key) => ({ key }))));
  };
  return (
    <div className="grid gap-2 lg:grid-cols-3">
      <details className={cx(surface, "px-3 py-2")}>
        <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/80">Configuration</summary>
        <dl className="mt-2 space-y-1 text-[12.5px] text-[#FAFAFA]/65">
          <Row k="Dataset" v={session?.dataset?.name} />
          <Row k="Training images" v={isFiniteNum(session?.train_samples) ? fmtInt(session?.train_samples) : null} />
          <Row k="Validation images" v={isFiniteNum(session?.val_samples) ? fmtInt(session?.val_samples) : null} />
          <Row k="Batch size" v={c?.batch_size != null ? String(c.batch_size) : null} />
          <Row k="Epochs configured" v={c?.epochs != null ? String(c.epochs) : null} />
          <Row k="Architecture" v={session?.architecture?.family || session?.model?.architecture} />
          <Row k="Parameters" v={isFiniteNum(session?.model?.parameters) ? fmtInt(session?.model?.parameters) : isFiniteNum(session?.architecture?.total_params) ? fmtInt(session?.architecture?.total_params) : null} />
          <Row k="Device" v={session?.training_setup?.device} />
          <Row k="Seed" v={session?.reproducibility?.random_seed != null ? String(session.reproducibility.random_seed) : null} />
        </dl>
      </details>
      <details className={cx(surface, "px-3 py-2")}>
        <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/80">Epoch log{rows.length ? ` · ${rows.length}` : ""}</summary>
        {rows.length ? (
          <>
            <button type="button" onClick={exportCsv} className={cx(focusRing, "mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-[#FAFAFA]/70")}>
              <Download className="h-3.5 w-3.5" /> CSV of every recorded field
            </button>
            <div className="mt-2 max-h-48 overflow-auto">
              <table className="w-full min-w-[720px] font-digits text-[12px] tabular-nums">
                <thead className="text-left text-[#FAFAFA]/40">
                  <tr>
                    <th className="py-1 font-normal">Epoch</th>
                    <th className="py-1 font-normal">Finished</th>
                    <th className="py-1 text-right font-normal">Loss</th>
                    <th className="py-1 text-right font-normal">Val loss</th>
                    {economic ? (
                      <>
                        <th className="py-1 text-right font-normal">Precision</th>
                        <th className="py-1 text-right font-normal">Pos.</th>
                        <th className="py-1 text-right font-normal">NSE</th>
                        <th className="py-1 text-right font-normal">ASV</th>
                        <th className="py-1 text-right font-normal">VTR</th>
                        <th className="py-1 text-right font-normal">Trades</th>
                        <th className="py-1 text-right font-normal">LR</th>
                      </>
                    ) : hasV2 ? (
                      <>
                        <th className="py-1 text-right font-normal">Acc.</th>
                        <th className="py-1 text-right font-normal">Bal. acc.</th>
                        <th className="py-1 text-right font-normal">Precision</th>
                        <th className="py-1 text-right font-normal">Recall</th>
                        <th className="py-1 text-right font-normal">ROC-AUC</th>
                        <th className="py-1 text-right font-normal">LR</th>
                      </>
                    ) : (
                      <th className="py-1 text-right font-normal">Val acc.</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {[...rows].reverse().map((row) => (
                    <tr key={row.epoch} className="border-t border-[#2E2E2E]">
                      <td className="py-1">{row.epoch}{row.epoch === session?.best_epoch ? " · best" : ""}</td>
                      <td className="py-1 text-[#FAFAFA]/45">{row.timestamp ? new Date(row.timestamp * 1000).toLocaleTimeString("en-GB") : MISSING}</td>
                      <td className="py-1 text-right">{fmtNum(row.loss, 4)}</td>
                      <td className="py-1 text-right">{fmtNum(row.val_loss, 4)}</td>
                      {economic ? (
                        <>
                          <td className="py-1 text-right">{fmtPct(row.val_precision, 1)}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.val_positive_predictions) ? fmtInt(row.val_positive_predictions) : MISSING}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.val_nse) ? fmtPct(row.val_nse, 2) : MISSING}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.val_asv) ? `${fmtNum(row.val_asv * 100, 1)}%` : MISSING}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.val_vtr) ? `${fmtNum(row.val_vtr * 100, 1)}%` : MISSING}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.val_vtr_executed_trades) ? fmtInt(row.val_vtr_executed_trades) : MISSING}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.learning_rate) ? row.learning_rate.toExponential(2) : MISSING}</td>
                        </>
                      ) : hasV2 ? (
                        <>
                          <td className="py-1 text-right">{fmtPct(row.val_accuracy, 1)}</td>
                          <td className="py-1 text-right">{fmtPct(row.val_balanced_accuracy, 1)}</td>
                          <td className="py-1 text-right">{fmtPct(row.val_precision, 1)}</td>
                          <td className="py-1 text-right">{fmtPct(row.val_recall, 1)}</td>
                          <td className="py-1 text-right">{fmtNum(row.val_auc, 3)}</td>
                          <td className="py-1 text-right">{isFiniteNum(row.learning_rate) ? row.learning_rate.toExponential(2) : MISSING}</td>
                        </>
                      ) : (
                        <td className="py-1 text-right">{fmtPct(row.val_accuracy, 1)}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="mt-2 text-[12.5px] text-[#FAFAFA]/45">No epoch has been recorded.</p>
        )}
        {message ? <p className="mt-2 text-[12px] text-[#FAFAFA]/40">Latest status: {message}</p> : null}
      </details>
      <details className={cx(surface, "px-3 py-2")}>
        <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/80">Runtime</summary>
        {phases.length ? (
          <ul className="mt-2 space-y-1">
            {phases.map((phase) => (
              <li key={phase.key} className="flex items-baseline justify-between gap-3 text-[12.5px]">
                <span className="text-[#FAFAFA]/70">{phase.label}</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]/55">{fmtPhaseSeconds(phase.seconds)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[12.5px] text-[#FAFAFA]/45">Phase timings are recorded when the run finishes. None are available yet.</p>
        )}
        {session?.started_at ? <p className="mt-2 text-[12px] text-[#FAFAFA]/40">Started {fmtDateTime(session.started_at)}</p> : null}
      </details>
    </div>
  );
}

function Row({ k, v }: { k: string; v?: string | null }) {
  if (!v) return null;
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-[#FAFAFA]/40">{k}</dt>
      <dd className="truncate text-right text-[#FAFAFA]/80" title={v}>{v}</dd>
    </div>
  );
}
