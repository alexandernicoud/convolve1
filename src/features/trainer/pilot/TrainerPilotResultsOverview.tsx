import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { resolveInstrumentExperimentId, withExperimentDestination } from "@/features/research/laboratory";
import type { TrainingSession } from "@/lib/api";
import { cx } from "@/features/review/components/primitives";
import { isFiniteNum } from "@/lib/viz/format";
import { stoppingText } from "@/features/trainer/evaluation";
import { modelHealth, skillVerdict } from "@/features/trainer/health";
import { recommendedExperiment } from "@/features/trainer/improveRecommendation";
import { MetricStrip } from "@/features/workspace/metrics";
import { EpochTrack } from "@/features/workspace/progress";
import { usePaneRemainder } from "./PilotLayout";
import { PilotInfo } from "./PilotInfo";
import { PilotResultsFindings } from "./PilotResultsFindings";
import { availableCurves, curveLabel, PilotCurve, preferredCurve, type CurveId } from "./PilotResultsCharts";
import {
  asvDefinition,
  checkpointView,
  headlineMetrics,
  limitations,
  vtrDefinition,
  type HeadlineMetric,
} from "./resultsModel";

const surface = "rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]";

function CheckpointMetrics({ metrics, session }: { metrics: HeadlineMetric[]; session: TrainingSession }) {
  const reasons = metrics.filter((m) => m.unavailable && m.note);
  return (
    <MetricStrip
      label="Selected checkpoint metrics"
      metrics={metrics}
      info={
        <PilotInfo label="What these numbers are">
          <p>These are the saved checkpoint&apos;s recorded values, not the final training epoch when those differ.</p>
          <p>The marked figure is the criterion that selected the checkpoint. Binary cross-entropy is the training loss. It does not optimise economic return.</p>
          <p>{asvDefinition(session)}</p>
          <p>{vtrDefinition(session)}</p>
          <p>Accuracy above 50% alone is not evidence of skill. Classification metrics do not measure profitability.</p>
          {reasons.map((m) => (
            <p key={m.id}>
              {m.label}: {m.note}
            </p>
          ))}
        </PilotInfo>
      }
    />
  );
}

function Outcome({ session, runId }: { session: TrainingSession; runId: string }) {
  const cp = checkpointView(session);
  const findings = useMemo(() => modelHealth(session, runId), [session, runId]);
  const verdict = skillVerdict(findings);
  const aucFinding = findings.find((f) => f.id === "auc");
  const auc = session.evaluation?.validation?.roc_auc;
  const recorded = aucFinding?.measured?.find((m) => m.label === "ROC-AUC")?.value ?? "";
  const band = recorded.match(/95% CI ([0-9.]+)[–-]([0-9.]+)/);
  const lo = band ? Number(band[1]) : null;
  const hi = band ? Number(band[2]) : null;
  const stop = stoppingText(session);
  const stopShort = !stop ? "Not recorded" : stop.startsWith("Early stopping") ? "Early stopping" : stop.startsWith("Ran to") ? "Configured maximum" : stop;
  const tone = verdict.kind === "worse" ? "text-[#FCA5A5]" : verdict.kind === "none" || verdict.kind === "unmeasured" ? "text-amber-100/90" : "text-[#FAFAFA]";
  return (
    <section className={cx(surface, "flex h-full flex-col px-3 py-2")} aria-label="Training outcome">
      <div className="grid grid-cols-3 gap-2">
        {[
          ["Selected", cp.savedEpoch != null ? String(cp.savedEpoch) : "—"],
          ["Completed", cp.completedEpochs != null ? String(cp.completedEpochs) : "—"],
          ["Configured", cp.configuredEpochs != null ? String(cp.configuredEpochs) : "—"],
        ].map(([label, value]) => (
          <div key={label}>
            <p className="text-[12px] leading-none text-[#FAFAFA]/50">{label}</p>
            <p className="mt-1 font-digits text-[22px] font-semibold leading-none tabular-nums text-[#FAFAFA]">{value}</p>
          </div>
        ))}
      </div>
      <div className="mt-2.5">
        <EpochTrack selected={cp.savedEpoch} completed={cp.completedEpochs} configured={cp.configuredEpochs} />
        <p className="mt-1.5 flex gap-3 text-[12px] text-[#FAFAFA]/45">
          <span className="inline-flex items-center gap-1"><span className="h-1.5 w-2.5 rounded-[1px] bg-[#A6ECC8]" /> Selected</span>
          <span className="inline-flex items-center gap-1"><span className="h-1.5 w-2.5 rounded-[1px] bg-[#FAFAFA]/75" /> Completed</span>
          <span className="inline-flex items-center gap-1"><span className="h-1.5 w-2.5 rounded-[1px] bg-[#2A2A2A]" /> Not run</span>
        </p>
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-2 text-[12.5px]">
        <div>
          <dt className="text-[#FAFAFA]/40">Stopped</dt>
          <dd className="leading-snug text-[#FAFAFA]/85">{stopShort}</dd>
        </div>
        <div>
          <dt className="text-[#FAFAFA]/40">Criterion</dt>
          <dd className="leading-snug text-[#FAFAFA]/85">{cp.direction === "max" ? "Highest" : "Lowest"} {cp.selectionLabel}</dd>
        </div>
        <div>
          <dt className="text-[#FAFAFA]/40">Weights</dt>
          <dd className="leading-snug text-[#FAFAFA]/85">{cp.kindLabel}</dd>
        </div>
      </dl>
      <div className="mt-2 flex flex-1 flex-col justify-end border-t border-[#2E2E2E] pt-2">
        <div className="flex items-start justify-between gap-2">
          <p className={cx("text-[14px] font-medium leading-snug", tone)}>{verdict.headline}</p>
          <PilotInfo label="Predictive skill">
            <p>{verdict.detail}</p>
            {stop ? <p>{stop}</p> : null}
            {cp.fallbackReason ? <p>{cp.fallbackReason}</p> : null}
            {cp.inferredNote ? <p>{cp.inferredNote}</p> : null}
            <p>A finished run is not evidence of predictive skill. Trading profitability is only measured by an independent backtest.</p>
          </PilotInfo>
        </div>
        {isFiniteNum(auc) ? (
          <div className="mt-2">
            <p className="font-digits text-[22px] font-semibold leading-none tabular-nums text-[#FAFAFA]">{auc.toFixed(3)}</p>
            <p className="mt-1 text-[12px] leading-none text-[#FAFAFA]/55">Validation evaluation{lo != null && hi != null ? ` · 95% interval ${lo.toFixed(3)}–${hi.toFixed(3)}` : ""}</p>
            <div className="relative mt-2 h-2.5 rounded-full bg-[#2A2A2A]">
              {lo != null && hi != null && hi > lo ? (
                <span className="absolute inset-y-0 bg-[#FAFAFA]/20" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />
              ) : null}
              <span className="absolute inset-y-[-3px] w-px bg-[#FAFAFA]/45" style={{ left: "50%" }} />
              <span className="absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-[#A6ECC8]" style={{ left: `${Math.min(100, Math.max(0, auc * 100))}%` }} />
            </div>
          </div>
        ) : null}
        <p className="mt-2 text-[12.5px] leading-snug text-[#FAFAFA]/55">Validation ranking. Not an independent trading result.</p>
      </div>
    </section>
  );
}

function NextActions({ session, runId }: { session: TrainingSession; runId: string }) {
  const [searchParams] = useSearchParams();
  const originatingExperimentId = resolveInstrumentExperimentId({ search: searchParams, runId });
  const findings = useMemo(() => modelHealth(session, runId), [session, runId]);
  const verdict = skillVerdict(findings);
  const rec = recommendedExperiment(findings);
  const economic = checkpointView(session).methodology === "economic";
  const backtest = {
    to: withExperimentDestination(`/tools/backtester?modelRunId=${encodeURIComponent(runId)}`, originatingExperimentId),
    label: "Backtest model",
  };
  const improve = rec
    ? { to: rec.to, label: rec.label }
    : {
        to: withExperimentDestination(
          `/tools/improve?model=${encodeURIComponent(`trained:${runId}`)}&from=trainer`,
          originatingExperimentId,
        ),
        label: "Improve model",
      };
  const analysis = {
    to: withExperimentDestination(`/tools/analysis?model=${encodeURIComponent(`trained:${runId}`)}`, originatingExperimentId),
    label: "Analyse model",
  };
  const deploy = {
    to: withExperimentDestination(`/tools/deploy?trainingRunId=${encodeURIComponent(runId)}`, originatingExperimentId),
    label: "Deploy",
  };
  const hub = { to: `/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${runId}`)}`, label: "Search Hub" };
  const primary = economic || verdict.kind === "skill" || verdict.kind === "unmeasured" ? backtest : improve;
  const rest = [backtest, improve, analysis, deploy, hub].filter((a, i, all) => a.to !== primary.to && all.findIndex((b) => b.to === a.to) === i);
  return (
    <div className="flex flex-wrap items-center gap-2" data-help="improve-callout">
      <Link to={primary.to} className="inline-flex items-center gap-1.5 rounded-full bg-[#FAFAFA] px-3 py-1.5 text-[12.5px] font-semibold text-black hover:bg-white">
        {primary.label} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
      {rest.map((a) => (
        <Link key={a.to} to={a.to} className="inline-flex items-center rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[12.5px] text-[#FAFAFA]/80 hover:text-[#FAFAFA]">
          {a.label}
        </Link>
      ))}
    </div>
  );
}

export function TrainerPilotResultsOverview({ session, runId }: { session: TrainingSession; runId: string }) {
  const cp = checkpointView(session);
  const metrics = headlineMetrics(session, cp);
  const warnings = limitations(session, cp).filter((n) => n.tone === "warning" || n.text.includes("overlap"));
  const curves = availableCurves(session);
  const [curve, setCurve] = useState<CurveId>(() => preferredCurve(session, curves));
  const active = curves.includes(curve) ? curve : curves[0];
  const paneRef = useRef<HTMLDivElement>(null);
  const budget = usePaneRemainder(paneRef);

  return (
    <div
      ref={paneRef}
      className="flex flex-col gap-1"
      style={budget ? { minHeight: budget } : undefined}
      role="tabpanel"
      id="results-panel-overview"
      aria-labelledby="results-tab-overview"
      data-results-overview=""
    >
      {warnings.length ? (
        <p className="text-[13px] leading-snug text-amber-100/85">
          {warnings.map((w) => w.text).join(" ")}
        </p>
      ) : null}

      <CheckpointMetrics metrics={metrics} session={session} />

      <div className="grid min-h-[260px] flex-[1.35] items-stretch gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
        <section className={cx(surface, "flex h-full min-h-[260px] flex-col px-3 py-1.5")} data-help="learning-curves">
          {active ? (
            <PilotCurve
              id={active}
              session={session}
              runId={runId}
              fill
              leading={
                <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Chart">
                  {curves.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCurve(id)}
                      aria-pressed={id === active}
                      className={cx(
                        "rounded-full px-2.5 py-0.5 text-[12.5px] transition",
                        id === active ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/50 hover:text-[#FAFAFA]",
                      )}
                    >
                      {curveLabel(id)}
                    </button>
                  ))}
                </div>
              }
            />
          ) : (
            <p className="py-8 text-[14px] text-[#FAFAFA]/50">No epoch history was recorded for this run.</p>
          )}
        </section>
        <Outcome session={session} runId={runId} />
      </div>

      <NextActions session={session} runId={runId} />
      <div className="flex min-h-[220px] flex-1 flex-col">
        <PilotResultsFindings session={session} runId={runId} />
      </div>
    </div>
  );
}
