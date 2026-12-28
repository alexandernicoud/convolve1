import { useCallback, useEffect, useMemo } from "react";
import type { TrainerProgressResponse, TrainingSession } from "@/lib/api";
import { useAssistance, useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "@/features/assistance/types";
import { getAnnotation } from "@/features/help/annotations";
import { EVIDENCE_LABEL, type Finding } from "@/features/research/findings";
import {
  PRESET_SELECTS,
  VARIANT_COPY,
  baselineFromSession,
  buildVariant,
  describeChanges,
  unchangedSettings,
  type VariantKey,
} from "@/features/improve/variants";
import { modelHealth } from "@/features/trainer/health";
import { recommendedExperiment } from "@/features/trainer/improveRecommendation";
import { STAGE_DETAIL, STAGE_LABEL, patienceUsed, stageOf } from "@/features/trainer/lib";
import { selectionName } from "@/features/trainer/evaluation";
import { epochField } from "@/features/trainer/epochFields";
import {
  ASV_SHORT,
  METHODOLOGY_COPY,
  RESEARCH_RETENTION_LABEL,
  SECTION_COPY,
  VTR_SHORT,
} from "@/features/trainer/options";
import type { TrainerConfigState } from "@/features/trainer/state";
import { formatEpochMetric, checkpointView, limitations } from "./resultsModel";
import { FindingEvidenceVisual } from "./PilotResultsFindings";
import type { Connection } from "@/features/trainer/useTrainingRun";

const CONFIG_TOPICS = [
  "train-architecture",
  "train-epochs",
  "train-batch_size",
  "train-validation-method",
  "train-purge-chart-windows",
  "train-embargo",
  "train-adv-selection",
  "train-selection-metric",
  "train-adv-early-stopping",
  "train-adv-optimizer",
  "train-adv-reproducibility",
];

const RESULT_TOPICS = ["model-health", "learning-curves", "validation-accuracy", "train-evaluation", "train-test-status", "train-adv-selection", "improve-callout", "research-checkpoints"];

const LIVE_TOPICS = ["train-progress", "train-process", "train-queue", "learning-curves", "train-computation", "train-resume", "train-retry", "train-network"];

const PRIMARY: Record<string, VariantKey> = {
  smaller: "smaller",
  gap: "gap",
  dense: "dense",
  regularize: "regularize",
  dropout: "dropout",
  l2: "l2",
  lr: "lr_down",
  class_weight: "class_weight",
  epochs: "epochs",
};

const HELD = new Set(["Dataset", "Validation method", "Validation share", "Seed"]);

function recordedTopics(ids: string[], extra: AssistanceTopic[] = []): AssistanceTopic[] {
  const known = ids.flatMap((id) => {
    const item = getAnnotation(id);
    if (!item) return [];
    return [{ id: item.id, title: item.title, body: item.body, more: item.more, use: item.use, misconception: item.misconception }];
  });
  return [...extra, ...known];
}

function reveal(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  useAssistance.getState().setOpen(false);
}

function targetFor(message: string): { id: string; label: string } {
  const text = message.toLowerCase();
  if (text.includes("research")) return { id: "pilot-research", label: "Open research settings" };
  if (text.includes("model name") || text.includes("model a name") || text.includes(".keras") || text.includes("pretrained") || text.includes("architecture") || text.includes("images of at least")) {
    return { id: "pilot-model", label: "Open model settings" };
  }
  if (
    text.includes("dataset") ||
    text.includes("validation") ||
    text.includes("split") ||
    text.includes("chronological") ||
    text.includes("asv") ||
    text.includes("vtr") ||
    text.includes("economic") ||
    text.includes("purge") ||
    text.includes("embargo")
  ) {
    return { id: "pilot-data", label: "Open data and validation" };
  }
  return { id: "pilot-training", label: "Open training settings" };
}

function titleFor(message: string): string {
  const text = message.toLowerCase();
  if (text.includes("validation dataset") || text.includes("chronological validation") || text.includes("natural chronological")) return "Validation dataset required";
  if (text.includes("training dataset") || text.includes("no training dataset") || text.includes("folder")) return "Training dataset required";
  if (text.includes("model name") || text.includes("model a name") || text.includes(".keras")) return "Model name";
  if (text.includes("split") || text.includes("test share") || text.includes("validation and test")) return "Validation split";
  if (text.includes("research")) return "Research criteria";
  if (text.includes("architecture") || text.includes("pretrained") || text.includes("images of at least")) return "Architecture";
  return "Configuration check";
}

function checkCard(message: string): AssistanceFinding {
  const target = targetFor(message);
  return {
    id: message,
    title: titleFor(message),
    severity: "problem",
    detail: message,
    action: { label: target.label, onSelect: () => reveal(target.id) },
  };
}

function buildConfig(s: TrainerConfigState): AssistanceContext {
  const methodology = s.opts.training_methodology;
  const messages = [...new Set([s.validateConfig(), s.economicBlockedReason].filter((item): item is string => !!item))];
  const findings = messages.map(checkCard);
  if (s.splitRefused && !messages.some((item) => item.toLowerCase().includes("split"))) {
    const reason = (s.splitPreview.data as { reason?: string } | null)?.reason;
    findings.push(checkCard(reason || "Change the validation settings above; this split would make the run fail."));
  }
  if (s.opts.research_retention !== "standard") {
    findings.push({
      id: "research-mode",
      title: RESEARCH_RETENTION_LABEL[s.opts.research_retention],
      severity: "info",
      detail: SECTION_COPY.research.effect,
      why: "Research findings on validation are not independent out-of-sample evidence. The primary saved model still follows the selected checkpoint criterion.",
      action: { label: "Open research settings", onSelect: () => reveal("pilot-research") },
    });
  }
  if (!findings.some((item) => item.severity === "problem")) {
    findings.unshift({
      id: "checks-passed",
      title: "Existing checks are satisfied",
      severity: "ok",
      detail: "The current configuration passes the recorded validation checks. That does not mean the trained model will be scientifically useful.",
    });
  }
  const dataset = s.datasetCardMeta?.name || s.config.folder_name || "No dataset selected";
  return {
    tool: "trainer",
    page: "configuration",
    title: "Training configuration",
    subtitle: `${METHODOLOGY_COPY[methodology].title} · ${dataset}`,
    topics: recordedTopics(CONFIG_TOPICS, [
      {
        id: "methodology",
        title: METHODOLOGY_COPY[methodology].title,
        body: `${METHODOLOGY_COPY[methodology].description} ${SECTION_COPY.selection.effect}`,
        more: methodology === "economic" ? `${ASV_SHORT} ${VTR_SHORT}` : SECTION_COPY.selection.cost,
        misconception: methodology === "economic" ? "Validation ASV and VTR are not independent trading results." : undefined,
      },
      ...(s.opts.research_retention !== "standard"
        ? [{ id: "research-copy", title: SECTION_COPY.research.title, body: SECTION_COPY.research.effect, more: SECTION_COPY.research.cost }]
        : []),
    ]),
    findings,
    recommendations: [],
    researchRef: {
      tool: "trainer",
      page: "configuration",
      label: `Trainer · ${dataset}`,
      dataset_id: s.trainingDataset?.dataset_id || null,
      config_draft: {
        methodology,
        model_name: s.config.model_name || null,
        folder_name: s.config.folder_name || null,
        validation_source: s.opts.validation_source,
        validation_dataset_id: s.opts.validation_dataset_id || null,
        research_retention: s.opts.research_retention,
        validation_errors: messages,
      },
    },
  };
}

function healthCard(finding: Finding): AssistanceFinding {
  const why = [finding.why, finding.experiment ? `Experiment that would test it: ${finding.experiment}` : null].filter(Boolean).join(" ");
  return {
    id: finding.id,
    healthId: finding.id,
    title: finding.title,
    severity: finding.severity,
    evidence: finding.evidence ? EVIDENCE_LABEL[finding.evidence] : undefined,
    detail: finding.detail,
    why: why || undefined,
    measured: finding.measured,
    action: finding.action?.to
      ? { label: finding.action.label, to: finding.action.to, onSelect: () => useAssistance.getState().setOpen(false) }
      : undefined,
  };
}

function parseChange(line: string): { parameter: string; current: string; proposed: string } | null {
  const match = /^(.+): (.+) → (.+)$/.exec(line);
  if (!match) return null;
  return { parameter: match[1], current: match[2], proposed: match[3] };
}

function recommendationFor(session: TrainingSession, runId: string, findings: Finding[]): AssistanceRecommendation[] {
  const workspace = `/tools/improve?model=${encodeURIComponent(`trained:${runId}`)}&from=trainer`;
  const limitation = getAnnotation("improve-callout")?.misconception || "A higher validation number is not automatically better.";
  if (session.experiment) {
    return [{
      id: "existing-experiment",
      hypothesis: "This model is already an Improve experiment. The workspace compares it with the original model.",
      findingTitle: session.experiment.preset ? `Recorded preset · ${session.experiment.preset}` : session.experiment.variant_key || "Recorded experiment",
      changes: [],
      unchanged: [],
      directionOnly: false,
      limitation,
      prepare: { label: "Open improvement workspace", to: workspace, onSelect: () => useAssistance.getState().setOpen(false) },
    }];
  }
  const rec = recommendedExperiment(findings);
  if (!rec) return [];
  const preset = new URL(rec.to, "http://local").searchParams.get("preset") || "";
  const key = PRIMARY[preset];
  const baseline = baselineFromSession(session);
  const hypothesis = key ? VARIANT_COPY[key].hypothesis : rec.finding.experiment || rec.finding.title;
  if (!key || baseline.problems.length) {
    return [{
      id: rec.finding.id,
      hypothesis,
      findingTitle: rec.finding.title,
      findingDetail: rec.finding.detail,
      changes: [],
      unchanged: [],
      directionOnly: true,
      note: baseline.problems[0],
      limitation,
      prepare: { label: rec.label, to: rec.to, onSelect: () => useAssistance.getState().setOpen(false) },
    }];
  }
  const variant = buildVariant(key, baseline.request);
  const changes = variant.available ? variant.changed.map(parseChange).filter((row): row is NonNullable<typeof row> => !!row) : [];
  const also = (PRESET_SELECTS[preset] ?? []).filter((item) => item !== key && item !== "seed");
  const note = [
    VARIANT_COPY.seed.hypothesis,
    variant.note,
    also.length ? `Improve also prepares ${also.map((item) => VARIANT_COPY[item].label).join(", ")}.` : null,
    !variant.available ? variant.reason : null,
  ].filter(Boolean).join(" ");
  return [{
    id: rec.finding.id,
    hypothesis,
    findingTitle: rec.finding.title,
    findingDetail: rec.finding.detail,
    changes,
    unchanged: unchangedSettings(baseline.request, variant.request).filter((row) => HELD.has(row.label)),
    directionOnly: !variant.available || changes.length === 0,
    note: note || undefined,
    limitation,
    prepare: { label: rec.label, to: rec.to, onSelect: () => useAssistance.getState().setOpen(false) },
  }];
}

function recordedEconomicTopics(session: TrainingSession | null): AssistanceTopic[] {
  if (!session) return [];
  const notes = limitations(session, checkpointView(session)).filter((item) => item.id === "asv-def" || item.id === "vtr-def");
  if (!notes.length) return [];
  const title = notes.length > 1 ? "ASV and VTR" : notes[0].id === "vtr-def" ? "VTR" : "ASV";
  return [{
    id: "economic-metrics",
    title,
    body: notes.map((item) => item.text).join(" "),
    misconception: "Validation ASV and VTR are not independent trading results.",
  }];
}

function buildCompleted(session: TrainingSession, runId: string): AssistanceContext {
  const view = checkpointView(session);
  const all = modelHealth(session, runId);
  const active = all.filter((item) => item.severity === "problem" || item.severity === "warning" || item.severity === "info").map(healthCard);
  const passed = all.filter((item) => item.severity === "ok");
  const name = (session.model_name || "This model").replace(/\.keras$/i, "");
  const dataset = session.dataset?.name || (session.dataset?.id ? `Dataset ${session.dataset.id.slice(-8)}` : "Recorded dataset");
  const research = session.options?.research_retention;
  const economicTopic = recordedEconomicTopics(session);
  const researchTopic: AssistanceTopic[] = research && research !== "standard"
    ? [{ id: "research-copy", title: SECTION_COPY.research.title, body: SECTION_COPY.research.effect, more: SECTION_COPY.research.cost }]
    : [];
  return {
    tool: "trainer",
    page: "completed",
    title: name,
    subtitle: `${view.methodology === "economic" ? "Economic training" : "ML training"} · ${dataset}`,
    topics: [
      ...recordedTopics(RESULT_TOPICS),
      ...economicTopic,
      ...researchTopic,
      {
        id: "external-ai",
        title: "External AI prompt",
        body: "Analysis and the Backtester can export a prompt for ChatGPT, Claude or Gemini. Convolve does not send this run to an AI service, and this page does not generate one.",
        use: "Open the tool and use its existing AI analysis prompt. That does not start a job by itself.",
        links: [
          { label: "Open Analysis", to: `/tools/analysis?trainer_run=${encodeURIComponent(runId)}` },
          { label: "Open Backtester", to: `/tools/backtester?modelRunId=${encodeURIComponent(runId)}` },
        ],
      },
    ],
    findings: active,
    passed: passed.map(healthCard),
    recommendations: recommendationFor(session, runId, all),
    researchRef: {
      tool: "trainer",
      page: "completed",
      label: `Trainer · ${name}`,
      training_run_id: runId,
      dataset_id: session.dataset?.id || null,
    },
  };
}

function buildLive(runId: string, data: TrainerProgressResponse, connection: Connection, replay?: string | null): AssistanceContext {
  const session = data.session ?? null;
  const stage = stageOf(data);
  const name = (session?.model_name || "Training run").replace(/\.keras$/i, "");
  const findings: AssistanceFinding[] = [];
  if (replay) {
    findings.push({
      id: "replay",
      title: "Development preview",
      severity: "info",
      detail: replay,
      why: "The figures are previously recorded history. This job is not running, and actions that would change it are disabled.",
    });
  }
  if (connection === "reconnecting") {
    findings.push({
      id: "connection",
      title: "Browser connection lost",
      severity: "warning",
      detail: "The browser lost contact with the API. Training on the machine is unchanged. Figures on the page are the last update received.",
    });
  }
  const failed = stage === "failed" || stage === "cancelled" || data.status === "interrupted";
  const stopping = !replay && data.status === "cancelled" && session?.worker_active === true;
  if (failed || stopping) {
    const reached = (session?.epochs_completed ?? 0) > 0
      ? `Reached training, after ${session?.epochs_completed} completed epochs.`
      : "Stopped before the first epoch finished.";
    findings.push({
      id: "outcome",
      title: stopping ? "Stopping after the current batch" : data.status === "interrupted" ? "Training was interrupted" : stage === "cancelled" ? "Training was cancelled" : "Training failed",
      severity: stage === "failed" || data.status === "interrupted" ? "problem" : "warning",
      detail: [session?.error || data.progress?.message || (stage === "cancelled" ? "No further error was recorded." : "No error text was recorded."), reached, failed ? "No model file is saved for this outcome." : ""].filter(Boolean).map((part) => /[.!?]$/.test(part) ? part : `${part}.`).join(" "),
      action: session?.retry_only && session.resumable_from_epoch == null
        ? { label: "Open the training configuration", to: "/tools/trainer", onSelect: () => useAssistance.getState().setOpen(false) }
        : session?.resumable_from_epoch != null
          ? { label: "Review resume on this page", onSelect: () => useAssistance.getState().setOpen(false) }
          : undefined,
    });
  } else {
    findings.push({
      id: "stage",
      title: STAGE_LABEL[stage] ?? stage,
      severity: "info",
      detail: data.progress?.message || STAGE_DETAIL[stage] || "The recorded stage is shown on the page.",
    });
  }
  const history = session?.history ?? [];
  const best = session?.best_epoch;
  if (history.length && best != null) {
    const row = history.find((item) => item.epoch === best);
    const criterion = session?.selection_metric?.name ?? "val_loss";
    const raw = row ? epochField(row, criterion) : undefined;
    const value = typeof raw === "number" && Number.isFinite(raw) ? formatEpochMetric(criterion, raw) : null;
    findings.push({
      id: "provisional",
      title: `Provisional best epoch ${best}`,
      severity: "info",
      detail: `Epoch ${best} has the best recorded ${selectionName(session)} so far. It is not a saved model, and it does not predict the final checkpoint.`,
      measured: value ? [{ label: selectionName(session), value }] : undefined,
    });
  } else if (!history.length) {
    findings.push({
      id: "waiting",
      title: "No epoch metrics yet",
      severity: "info",
      detail: "Learning curves and checkpoint selection appear after the first epoch is recorded. Nothing is filled in before that.",
    });
  }
  const patience = history.length ? patienceUsed(session) : null;
  if (patience && session?.architecture?.early_stopping?.enabled !== false) {
    findings.push({
      id: "early-stop-live",
      title: "Early stopping",
      severity: "info",
      detail: `It watches ${session?.architecture?.early_stopping?.monitor || selectionName(session)}, with patience ${patience.patience}. ${patience.since} epoch${patience.since === 1 ? "" : "s"} since the best recorded value.`,
      why: "Reaching fewer than the configured maximum can still be a successful finish. That decision is not made from this provisional count.",
    });
  }
  const view = session ? checkpointView(session) : null;
  return {
    tool: "trainer",
    page: "live",
    title: name,
    subtitle: view ? (view.methodology === "economic" ? "Economic training" : "ML training") : "Training",
    notice: replay || undefined,
    topics: recordedTopics(LIVE_TOPICS, recordedEconomicTopics(session)),
    findings,
    recommendations: [],
    researchRef: {
      tool: "trainer",
      page: "live",
      label: `Trainer · ${name}`,
      training_run_id: runId,
      dataset_id: session?.dataset?.id || null,
    },
  };
}

export function TrainerConfigAssistance({ state }: { state: TrainerConfigState }) {
  const signature = [
    state.opts.training_methodology,
    state.opts.research_retention,
    state.opts.validation_source,
    state.opts.validation_dataset_id,
    state.economicBlockedReason,
    state.validateConfig(),
    state.splitRefused,
    state.config.model_name,
    state.config.folder_name,
    state.trainingDataset?.dataset_id,
    state.datasetCardMeta?.name,
    (state.splitPreview.data as { reason?: string } | null)?.reason,
  ].join("|");
  const context = useMemo(() => buildConfig(state), [signature, state]);
  useAssistanceContext(context);
  return null;
}

export function TrainerResultsAssistance({ session, runId }: { session: TrainingSession; runId: string }) {
  const context = useMemo(() => buildCompleted(session, runId), [session, runId]);
  useAssistanceContext(context);
  const setEvidenceFor = useAssistance((s) => s.setEvidenceFor);
  const evidence = useCallback(
    (healthId: string) => {
      const finding = modelHealth(session, runId).find((item) => item.id === healthId);
      return finding ? <FindingEvidenceVisual finding={finding} session={session} /> : null;
    },
    [session, runId],
  );
  useEffect(() => {
    setEvidenceFor(evidence);
    return () => setEvidenceFor(null);
  }, [evidence, setEvidenceFor]);
  return null;
}

export function TrainerLiveAssistance({
  runId,
  data,
  connection,
  replay,
}: {
  runId: string;
  data: TrainerProgressResponse;
  connection: Connection;
  replay?: string | null;
}) {
  const context = useMemo(() => buildLive(runId, data, connection, replay), [runId, data, connection, replay]);
  useAssistanceContext(context);
  return null;
}
