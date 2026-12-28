/**
 * Experiment Laboratory analytics aggregation (E2).
 * Uses one overview payload + resolveExperimentResearch. No per-model fan-out.
 * Missing metrics stay missing (never coerced to zero).
 */
import type {
  ExperimentFolder,
  ModelClassLabel,
  ReviewModel,
  ReviewOverviewResponse,
  ReviewRun,
  ReviewTrainingMetrics,
} from "@/lib/api";
import { modelName, runName } from "@/features/review/lib/naming";
import {
  assessBacktestComparison,
  assessModelComparison,
  EVALUATION_SELECTION_RULES,
  type ComparisonEligibility,
} from "./comparisonEligibility";
import { collectScopeFolderIds } from "./folderHierarchy";
import { resolveExperimentResearch, type ExperimentResearchScope } from "./experimentScope";
import type { ComparabilityClass, MembershipRelation } from "./types";

export { EVALUATION_SELECTION_RULES };

export type ScopeMode = "direct" | "recursive";

export type MetricRef = {
  metricId: string;
  label: string;
  value: number;
  unit: "fraction" | "percent" | "ratio" | "count" | "raw";
  /** Exact evaluation that produced the value. */
  evaluationKind: "training_checkpoint" | "backtest" | "analysis";
  evaluationId: string;
  evaluationTitle: string;
  modelId: string;
  modelTitle: string;
  checkpointEpoch: number | null;
  sampleCount: number | null;
  methodology: string | null;
  /** How the ranking cohort was formed. */
  comparisonScope: string;
  higherIsBetter: boolean;
};

export type BacktestEvaluation = {
  runId: string;
  title: string;
  modelId: string | null;
  status: string;
  returnPct: number | null;
  maxDrawdownPct: number | null;
  sharpe: number | null;
  sharpeIsHint: boolean;
  trades: number | null;
  winRate: number | null;
  symbol: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  evaluationClass: string | null;
  methodologyId: string | null;
  metricsInsufficientSample: boolean;
  benchmarkOutperformancePct: number | null;
  annualisedReturnPct: number | null;
};

export type ModelCoverage = {
  trained: boolean;
  statisticalValidation: boolean;
  externalValidation: boolean;
  analysis: boolean;
  backtests: number;
  completedBacktests: number;
  improveHistory: boolean;
  missing: string[];
};

export type ModelMatrixRow = {
  modelId: string;
  title: string;
  symbols: string | null;
  architecture: string | null;
  datasetId: string | null;
  labeling: string | null;
  selectionMetric: string | null;
  selectionEpoch: number | null;
  relation: MembershipRelation;
  /** Checkpoint metrics tied to the saved model — not an unrelated best-epoch peak. */
  valAccuracy: number | null;
  valPrecision: number | null;
  valF1: number | null;
  valLoss: number | null;
  valAuc: number | null;
  valPrAuc: number | null;
  valAsv: number | null;
  valVtr: number | null;
  trainSamples: number | null;
  valSamples: number | null;
  validationSource: string | null;
  backtests: BacktestEvaluation[];
  /** Explicitly selected evaluation for matrix backtest columns; null = none / ambiguous. */
  selectedBacktestId: string | null;
  analysisRunIds: string[];
  trainingRunId: string | null;
  coverage: ModelCoverage;
  parentModelId: string | null;
  improveSession: boolean;
  /** User-defined classifications — not independently verified science. */
  classLabels: ModelClassLabel[];
};

export type ExperimentFinding = {
  id: string;
  severity: "info" | "warning" | "positive" | "negative";
  headline: string;
  detail: string;
  evidence: { label: string; value: string }[];
  limitation: string | null;
};

export type DevelopmentLink = {
  parentModelId: string;
  parentTitle: string;
  childModelId: string;
  childTitle: string;
  improveRunId: string | null;
  comparable: boolean;
  deltaSummary: string | null;
};

export type ExperimentAnalytics = {
  experimentId: string;
  scopeMode: ScopeMode;
  folderIds: string[];
  inventoryPartial: boolean;
  inventoryNote: string | null;
  scope: ExperimentResearchScope;
  models: ModelMatrixRow[];
  statisticalLeaders: MetricRef[];
  economicLeaders: MetricRef[];
  modelComparability: ComparisonEligibility;
  backtestComparability: ComparisonEligibility;
  coverageSummary: {
    models: number;
    withStats: number;
    withBacktest: number;
    withAnalysis: number;
    withExternalVal: number;
    withImprove: number;
    unevaluated: number;
  };
  findings: ExperimentFinding[];
  development: DevelopmentLink[];
  /** Completed backtest run ids eligible for lazy equity fetch. */
  chartableBacktestIds: string[];
};

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** Overview uses `succeeded`; some UI maps that to “Completed”. Failed runs are not evaluations. */
export function isFinished(status: string | null | undefined): boolean {
  const s = (status || "").toLowerCase();
  return s === "succeeded" || s === "completed" || s === "done";
}

function metric(m: ReviewTrainingMetrics | null | undefined, key: keyof ReviewTrainingMetrics | string): number | null {
  if (!m) return null;
  const v = (m as Record<string, number | undefined>)[key as string];
  return finite(v) ? v : null;
}

function labelingLabel(m: ReviewModel): string | null {
  const parts: string[] = [];
  if (m.timeframe) parts.push(m.timeframe);
  if (finite(m.take_profit_fraction) && finite(m.stop_loss_fraction)) {
    parts.push(`TP${Math.round(m.take_profit_fraction * 100)}/SL${Math.round(m.stop_loss_fraction * 100)}`);
  }
  if (finite(m.horizon_bars)) parts.push(`H${m.horizon_bars}`);
  return parts.length ? parts.join(" · ") : null;
}

const SELECTION_METRIC_LABELS: Record<string, string> = {
  val_loss: "Validation loss",
  val_accuracy: "Validation accuracy",
  val_precision: "Validation precision",
  val_recall: "Validation recall",
  val_f1: "Validation F1",
  val_pr_auc: "Validation PR-AUC",
  val_auc: "Validation ROC-AUC",
  val_roc_auc: "Validation ROC-AUC",
  val_balanced_accuracy: "Balanced accuracy",
  val_asv: "Annualised Signal Value (ASV)",
  val_vtr: "Validation Trading Return (VTR)",
};

const VALIDATION_SOURCE_LABELS: Record<string, string> = {
  external_dataset: "Separate validation dataset",
  chronological: "Chronological validation split",
  random: "Random validation split",
  split: "Validation split",
};

function formatValidationMethodology(selectionMetric: string | null, validationSource: string | null): string | null {
  const metric = selectionMetric?.trim();
  if (metric) return SELECTION_METRIC_LABELS[metric] ?? metric.replace(/_/g, " ");
  const source = validationSource?.trim();
  if (source) return VALIDATION_SOURCE_LABELS[source] ?? source.replace(/_/g, " ");
  return null;
}

function formatBacktestMethodology(id: string | null): string | null {
  if (!id) return null;
  if (id === "price_sim_v2") return "Price simulation (v2)";
  if (id === "label_payoff_v1") return "Label payoff (v1 legacy)";
  return id.replace(/_/g, " ");
}

function formatEvaluationClass(cls: string | null): string | null {
  if (!cls) return null;
  if (cls === "independent_test") return "Independent test";
  if (cls === "exploratory") return "Exploratory";
  if (cls === "blocked") return "Blocked";
  return cls.replace(/_/g, " ");
}

function resolveBacktestModelId(run: ReviewRun, models: ReviewModel[]): string | null {
  const fromLink = run.links?.model_id?.trim();
  if (fromLink && models.some((m) => m.id === fromLink)) return fromLink;
  const trainer = run.links?.trainer_run_id?.trim() || run.trainer_run_id?.trim();
  if (trainer) {
    const hit = models.find((m) => m.training_run_id === trainer || m.id === trainer);
    if (hit) return hit.id;
  }
  return fromLink || null;
}

function buildBacktestEval(run: ReviewRun, title: string, modelId: string | null): BacktestEvaluation {
  const perf = run.backtest?.performance;
  const period = run.backtest?.period;
  const method = run.backtest?.methodology;
  const sharpeHint = finite(perf?.sharpe_ratio_annualized_hint);
  const sharpeDirect = finite(perf?.sharpe_ratio);
  return {
    runId: run.id,
    title,
    modelId,
    status: run.status,
    returnPct: finite(perf?.return_pct) ? perf!.return_pct! : null,
    maxDrawdownPct: finite(perf?.max_drawdown_pct)
      ? perf!.max_drawdown_pct!
      : finite(perf?.max_drawdown)
        ? perf!.max_drawdown!
        : null,
    sharpe: sharpeHint ? perf!.sharpe_ratio_annualized_hint! : sharpeDirect ? perf!.sharpe_ratio! : null,
    sharpeIsHint: sharpeHint || Boolean(perf?.definitions?.sharpe_ratio),
    trades: finite(perf?.trades) ? perf!.trades! : null,
    winRate: finite(perf?.win_rate) ? perf!.win_rate! : null,
    symbol: run.backtest?.symbol ?? null,
    periodStart: period?.start ?? null,
    periodEnd: period?.end ?? null,
    evaluationClass: method?.evaluation_class ?? null,
    methodologyId: method?.id ?? null,
    metricsInsufficientSample: Boolean(perf?.metrics_insufficient_sample),
    // Annualised / benchmark outperformance are not first-class overview fields.
    benchmarkOutperformancePct: null,
    annualisedReturnPct: null,
  };
}

function pickLeader(
  candidates: MetricRef[],
  metricId: string,
  higherIsBetter: boolean,
): MetricRef | null {
  const pool = candidates.filter((c) => c.metricId === metricId);
  if (!pool.length) return null;
  const sorted = [...pool].sort((a, b) => (higherIsBetter ? b.value - a.value : a.value - b.value));
  return sorted[0] ?? null;
}

function buildFindings(input: {
  rows: ModelMatrixRow[];
  statisticalLeaders: MetricRef[];
  economicLeaders: MetricRef[];
  backtestComparability: ComparisonEligibility;
  modelComparability: ComparisonEligibility;
}): ExperimentFinding[] {
  const out: ExperimentFinding[] = [];
  const { rows } = input;
  if (!rows.length) {
    out.push({
      id: "empty",
      severity: "info",
      headline: "No models in this research scope yet",
      detail: "Assign trained models or complete training with this folder as the research destination.",
      evidence: [],
      limitation: null,
    });
    return out;
  }

  const withBacktest = rows.filter((r) => r.coverage.completedBacktests > 0);
  const withoutBacktest = rows.filter((r) => r.coverage.trained && r.coverage.completedBacktests === 0);
  if (withoutBacktest.length > 0) {
    out.push({
      id: "missing-backtests",
      severity: "warning",
      headline: `${withoutBacktest.length} trained model${withoutBacktest.length === 1 ? "" : "s"} lack a completed backtest`,
      detail: "Statistical validation alone does not establish historical trading performance under stated costs.",
      evidence: withoutBacktest.slice(0, 4).map((r) => ({ label: "Model", value: r.title })),
      limitation: "Absence of a backtest is not evidence of failure.",
    });
  }

  const precLeader = input.statisticalLeaders.find((l) => l.metricId === "val_precision");
  const retLeader = input.economicLeaders.find((l) => l.metricId === "return_pct");
  if (precLeader && retLeader && precLeader.modelId !== retLeader.modelId) {
    out.push({
      id: "precision-vs-return",
      severity: "info",
      headline: "Highest validation precision and highest backtest return belong to different models",
      detail: "Statistical and economic rankings need not coincide. Treat each metric with its evaluation context.",
      evidence: [
        { label: "Precision leader", value: `${precLeader.modelTitle} · ${formatFraction(precLeader.value)}` },
        { label: "Return leader", value: `${retLeader.modelTitle} · ${formatPct(retLeader.value)} (${retLeader.evaluationTitle})` },
      ],
      limitation: "Observational comparison only — not a causal claim.",
    });
  }

  if (input.backtestComparability.classification === "descriptive_with_differences" || input.backtestComparability.classification === "incompatible") {
    const periods = new Set(
      rows.flatMap((r) => r.backtests.map((b) => `${b.periodStart ?? "?"}→${b.periodEnd ?? "?"}`)).filter((p) => p !== "?→?"),
    );
    if (periods.size > 1) {
      out.push({
        id: "period-mismatch",
        severity: "warning",
        headline: "Completed backtests use materially different evaluation periods",
        detail: "Return rankings across mismatched periods are descriptive extrema, not a controlled cohort ranking.",
        evidence: [...periods].slice(0, 5).map((p) => ({ label: "Period", value: p })),
        limitation: input.backtestComparability.warnings[0]?.message ?? null,
      });
    }
  }

  const completed = rows.flatMap((r) => r.backtests.filter((b) => isFinished(b.status) && finite(b.returnPct)));
  if (completed.length >= 1 && completed.every((b) => (b.returnPct as number) < 0)) {
    out.push({
      id: "all-negative-returns",
      severity: "negative",
      headline: "Every completed backtest in this scope finished with a negative net return",
      detail: "Negative results are retained. Historical simulation does not establish future profitability.",
      evidence: completed.slice(0, 4).map((b) => ({
        label: b.title,
        value: formatPct(b.returnPct as number),
      })),
      limitation: "Costs and rules are those recorded on each evaluation.",
    });
  }

  const missingStats = rows.filter((r) => r.coverage.trained && !r.coverage.statisticalValidation);
  if (missingStats.length) {
    out.push({
      id: "missing-stats",
      severity: "warning",
      headline: `${missingStats.length} model${missingStats.length === 1 ? "" : "s"} lack recorded validation metrics on the overview`,
      detail: "Historical research may omit precision, F1 or AUC. Open the training run for fuller detail when available.",
      evidence: missingStats.slice(0, 4).map((r) => ({ label: "Model", value: r.title })),
      limitation: null,
    });
  }

  for (const link of buildDevelopmentLinks(rows).filter((d) => d.deltaSummary)) {
    out.push({
      id: `improve-${link.childModelId}`,
      severity: "info",
      headline: `${link.childTitle} relative to parent ${link.parentTitle}`,
      detail: link.deltaSummary!,
      evidence: [
        { label: "Parent", value: link.parentTitle },
        { label: "Child", value: link.childTitle },
      ],
      limitation: link.comparable
        ? null
        : "Parent and child validation setups differ or lack metadata — treat as descriptive.",
    });
  }

  if (!out.length && withBacktest.length) {
    out.push({
      id: "coverage-ok",
      severity: "positive",
      headline: `${withBacktest.length} of ${rows.length} models have at least one completed backtest`,
      detail: "Continue with comparable evaluations before treating rankings as controlled evidence.",
      evidence: [{ label: "Comparability", value: input.backtestComparability.classification.replace(/_/g, " ") }],
      limitation: null,
    });
  }

  return out.slice(0, 8);
}

function buildDevelopmentLinks(rows: ModelMatrixRow[]): DevelopmentLink[] {
  // Improve links require recorded experiment metadata on training runs — filled by caller via parentModelId.
  return rows
    .filter((r) => r.parentModelId)
    .map((child) => {
      const parent = rows.find((r) => r.modelId === child.parentModelId);
      if (!parent) {
        return {
          parentModelId: child.parentModelId!,
          parentTitle: child.parentModelId!,
          childModelId: child.modelId,
          childTitle: child.title,
          improveRunId: child.trainingRunId,
          comparable: false,
          deltaSummary: null,
        };
      }
      const deltas: string[] = [];
      if (finite(child.valAccuracy) && finite(parent.valAccuracy)) {
        const d = child.valAccuracy - parent.valAccuracy;
        deltas.push(`validation accuracy ${d >= 0 ? "+" : ""}${(d * 100).toFixed(1)} pp`);
      }
      const childBt = child.backtests.find((b) => isFinished(b.status) && finite(b.returnPct));
      const parentBt = parent.backtests.find((b) => isFinished(b.status) && finite(b.returnPct));
      let comparable = true;
      if (childBt && parentBt) {
        if (childBt.periodStart !== parentBt.periodStart || childBt.periodEnd !== parentBt.periodEnd) comparable = false;
        deltas.push(
          `backtest return ${formatPct(childBt.returnPct!)} vs parent ${formatPct(parentBt.returnPct!)} (${comparable ? "same period labels" : "period labels differ"})`,
        );
      }
      return {
        parentModelId: parent.modelId,
        parentTitle: parent.title,
        childModelId: child.modelId,
        childTitle: child.title,
        improveRunId: child.trainingRunId,
        comparable,
        deltaSummary: deltas.length ? deltas.join("; ") : null,
      };
    });
}

export function formatFraction(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function formatPct(v: number): string {
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(2)}%`;
}

export function formatMetricValue(ref: MetricRef): string {
  if (ref.unit === "fraction") return formatFraction(ref.value);
  if (ref.unit === "percent") {
    if (ref.metricId === "max_drawdown_pct") return `${Math.abs(ref.value).toFixed(2)}%`;
    return formatPct(ref.value);
  }
  if (ref.unit === "ratio") return ref.value.toFixed(4);
  if (ref.unit === "count") return String(Math.round(ref.value));
  return ref.value.toFixed(4);
}

/**
 * Aggregate scientific analytics for an experiment folder.
 * `scopeMode` selects direct membership vs recursive `scope_folder_ids`.
 */
export function buildExperimentAnalytics(
  overview: ReviewOverviewResponse,
  experimentId: string,
  options?: {
    scopeMode?: ScopeMode;
    /** Per-model preferred backtest evaluation (explicit user selection). */
    selectedBacktests?: Record<string, string>;
    modelTitle?: (id: string) => string;
    runTitle?: (id: string) => string;
  },
): ExperimentAnalytics | null {
  const experiment = (overview.experiments ?? []).find((e) => e.id === experimentId) ?? null;
  if (!experiment) return null;

  const scopeMode = options?.scopeMode ?? "direct";
  const folderIds =
    scopeMode === "recursive"
      ? collectScopeFolderIds(overview.experiments ?? [], experimentId)
      : [experimentId];

  const scope = resolveExperimentResearch(overview, experimentId, { folderIds });
  if (!scope) return null;

  const titleOfModel = options?.modelTitle ?? ((id: string) => {
    const m = overview.models.find((x) => x.id === id);
    return m ? modelName(m).title : id.slice(0, 8);
  });
  const titleOfRun = options?.runTitle ?? ((id: string) => {
    const r = overview.runs.find((x) => x.id === id);
    return r ? runName(r).title : id.slice(0, 8);
  });

  const memberModels = scope.models.map((s) => s.model);
  const runsById = new Map(overview.runs.map((r) => [r.id, r]));

  const analysisByModel = new Map<string, string[]>();
  for (const { run } of [...scope.runs, ...scope.relatedRuns]) {
    if (run.tool !== "analysis" || !isFinished(run.status)) continue;
    const mid = resolveBacktestModelId(run, memberModels) || run.links?.model_id || null;
    if (!mid) continue;
    const list = analysisByModel.get(mid) ?? [];
    list.push(run.id);
    analysisByModel.set(mid, list);
  }

  const backtestsByModel = new Map<string, BacktestEvaluation[]>();
  const orphanBacktests: BacktestEvaluation[] = [];
  for (const { run } of scope.runs) {
    if (run.tool !== "backtester") continue;
    const mid = resolveBacktestModelId(run, memberModels);
    const ev = buildBacktestEval(run, titleOfRun(run.id), mid);
    if (mid) {
      const list = backtestsByModel.get(mid) ?? [];
      list.push(ev);
      backtestsByModel.set(mid, list);
    } else {
      orphanBacktests.push(ev);
    }
  }

  const parentByTrainingRun = new Map<string, string>();
  for (const { run } of scope.runs) {
    if (run.tool !== "trainer" || !run.experiment?.parent_run_id) continue;
    const parentModel = memberModels.find((m) => m.training_run_id === run.experiment?.parent_run_id);
    if (parentModel && run.links?.model_id) parentByTrainingRun.set(run.id, parentModel.id);
    if (parentModel) parentByTrainingRun.set(run.id, parentModel.id);
  }

  const rows: ModelMatrixRow[] = scope.models.map(({ model, relation }) => {
    const metrics = model.metrics ?? null;
    const trainingRun = model.training_run_id ? runsById.get(model.training_run_id) : undefined;
    const training = model.training ?? trainingRun?.training ?? null;
    const trainMetrics = trainingRun?.training?.metrics ?? metrics;
    const valAccuracy = metric(trainMetrics, "val_accuracy");
    const valPrecision = metric(trainMetrics, "val_precision");
    const valF1 = metric(trainMetrics, "val_f1");
    const valLoss = metric(trainMetrics, "val_loss");
    const valAuc = metric(trainMetrics, "val_auc");
    const valPrAuc = metric(trainMetrics, "val_pr_auc");
    const valAsv = metric(trainMetrics, "val_asv");
    const valVtr = metric(trainMetrics, "val_vtr");
    const backtests = backtestsByModel.get(model.id) ?? [];
    const completedBacktests = backtests.filter((b) => isFinished(b.status));
    const preferred = options?.selectedBacktests?.[model.id];
    const selectedBacktestId =
      preferred && completedBacktests.some((b) => b.runId === preferred)
        ? preferred
        : completedBacktests.length === 1
          ? completedBacktests[0]!.runId
          : null;

    const statisticalValidation = [valAccuracy, valPrecision, valF1, valLoss, valAuc, valPrAuc].some(finite);
    const externalValidation = Boolean(training?.validation_dataset_id || training?.validation_source === "external");
    const analysisIds = analysisByModel.get(model.id) ?? [];
    const improveHistory = Boolean(model.research_lineage?.parent_research_run_id || training?.research_lineage?.parent_research_run_id || (model.training_run_id && parentByTrainingRun.has(model.training_run_id)));
    const missing: string[] = [];
    if (!statisticalValidation) missing.push("statistical validation metrics");
    if (!completedBacktests.length) missing.push("completed backtest");
    if (!analysisIds.length) missing.push("analysis");
    if (!externalValidation) missing.push("external validation dataset");

    const lineageParentRunId =
      model.research_lineage?.parent_research_run_id ||
      training?.research_lineage?.parent_research_run_id ||
      null;
    const lineageParentModel = lineageParentRunId
      ? overview.models.find((m) => m.training_run_id === lineageParentRunId && m.id !== model.id) ?? null
      : null;
    const parentModelId =
      (model.training_run_id && parentByTrainingRun.get(model.training_run_id)) ||
      lineageParentModel?.id ||
      null;

    return {
      modelId: model.id,
      title: titleOfModel(model.id),
      symbols: model.symbols ?? null,
      architecture: training?.architecture ?? null,
      datasetId: model.dataset_id ?? training?.validation_dataset_id ?? null,
      labeling: labelingLabel(model),
      selectionMetric: model.selection_metric ?? training?.selection_metric_label ?? training?.selection_metric ?? null,
      selectionEpoch:
        finite(training?.selected_epoch) ? training!.selected_epoch! : finite(training?.best_epoch) ? training!.best_epoch! : null,
      relation,
      valAccuracy,
      valPrecision,
      valF1,
      valLoss,
      valAuc,
      valPrAuc,
      valAsv,
      valVtr,
      trainSamples: finite(training?.train_samples) ? training!.train_samples! : null,
      valSamples: finite(training?.val_samples) ? training!.val_samples! : null,
      validationSource: training?.validation_source ?? null,
      backtests,
      selectedBacktestId,
      analysisRunIds: analysisIds,
      trainingRunId: model.training_run_id ?? null,
      coverage: {
        trained: model.source === "trained" || Boolean(model.training_run_id),
        statisticalValidation,
        externalValidation,
        analysis: analysisIds.length > 0,
        backtests: completedBacktests.length,
        completedBacktests: completedBacktests.length,
        improveHistory,
        missing,
      },
      parentModelId,
      improveSession: Boolean(runsById.get(model.training_run_id || "")?.experiment),
      classLabels: model.class_labels ?? [],
    };
  });

  const comparisonScope =
    scopeMode === "recursive"
      ? `Recursive folder scope (${folderIds.length} folders)`
      : "Direct folder membership";

  const statCandidates: MetricRef[] = [];
  for (const row of rows) {
    const push = (
      metricId: string,
      label: string,
      value: number | null,
      higherIsBetter: boolean,
      unit: MetricRef["unit"] = "fraction",
    ) => {
      if (!finite(value)) return;
      statCandidates.push({
        metricId,
        label,
        value,
        unit,
        evaluationKind: "training_checkpoint",
        evaluationId: row.trainingRunId || row.modelId,
        evaluationTitle: row.trainingRunId ? titleOfRun(row.trainingRunId) : row.title,
        modelId: row.modelId,
        modelTitle: row.title,
        checkpointEpoch: row.selectionEpoch,
        sampleCount: row.valSamples,
        methodology: formatValidationMethodology(row.selectionMetric, row.validationSource),
        comparisonScope,
        higherIsBetter,
      });
    };
    push("val_accuracy", "Validation accuracy", row.valAccuracy, true);
    push("val_precision", "Validation precision", row.valPrecision, true);
    push("val_f1", "Validation F1", row.valF1, true);
    push("val_pr_auc", "Validation PR-AUC", row.valPrAuc, true);
    push("val_auc", "Validation ROC-AUC", row.valAuc, true);
    push("val_loss", "Validation loss", row.valLoss, false, "raw");
    push("val_asv", "Annualised Signal Value (ASV)", row.valAsv, true, "raw");
    push("val_vtr", "Validation Trading Return (VTR)", row.valVtr, true, "raw");
  }

  const economicCandidates: MetricRef[] = [];
  for (const row of rows) {
    for (const bt of row.backtests) {
      if (!isFinished(bt.status)) continue;
      const base = {
        evaluationKind: "backtest" as const,
        evaluationId: bt.runId,
        evaluationTitle: bt.title,
        modelId: row.modelId,
        modelTitle: row.title,
        checkpointEpoch: row.selectionEpoch,
        sampleCount: bt.trades,
        methodology: [
          formatBacktestMethodology(bt.methodologyId),
          formatEvaluationClass(bt.evaluationClass),
          bt.symbol,
          bt.periodStart && bt.periodEnd ? `${bt.periodStart}→${bt.periodEnd}` : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
        comparisonScope,
      };
      if (finite(bt.returnPct)) {
        economicCandidates.push({
          ...base,
          metricId: "return_pct",
          label: "Backtest net return",
          value: bt.returnPct,
          unit: "percent",
          higherIsBetter: true,
        });
      }
      if (finite(bt.maxDrawdownPct)) {
        economicCandidates.push({
          ...base,
          metricId: "max_drawdown_pct",
          label: "Max drawdown",
          value: bt.maxDrawdownPct,
          unit: "percent",
          higherIsBetter: false,
        });
      }
      if (finite(bt.sharpe)) {
        economicCandidates.push({
          ...base,
          metricId: "sharpe_ratio",
          label: bt.sharpeIsHint ? "Sharpe (annualized hint)" : "Sharpe",
          value: bt.sharpe,
          unit: "ratio",
          higherIsBetter: true,
        });
      }
    }
  }

  // Restrained Overview leaders — each tied to an explicit evaluation.
  const statisticalLeaders = [
    pickLeader(statCandidates, "val_accuracy", true),
    pickLeader(statCandidates, "val_precision", true),
    pickLeader(statCandidates, "val_f1", true),
    pickLeader(statCandidates, "val_pr_auc", true) || pickLeader(statCandidates, "val_auc", true),
    pickLeader(statCandidates, "val_loss", false),
  ].filter(Boolean) as MetricRef[];

  const economicLeaders = [
    pickLeader(economicCandidates, "return_pct", true),
    pickLeader(economicCandidates, "max_drawdown_pct", false),
    pickLeader(economicCandidates, "sharpe_ratio", true),
  ].filter(Boolean) as MetricRef[];

  // ASV/VTR as economic-validation leaders (not live trading).
  const asv = pickLeader(statCandidates, "val_asv", true);
  const vtr = pickLeader(statCandidates, "val_vtr", true);
  if (asv) {
    economicLeaders.unshift({
      ...asv,
      label: "Validation ASV (not live P&L)",
      evaluationKind: "training_checkpoint",
    });
  }
  if (vtr) {
    economicLeaders.splice(asv ? 1 : 0, 0, {
      ...vtr,
      label: "Validation VTR (not live P&L)",
      evaluationKind: "training_checkpoint",
    });
  }

  const modelComparability = assessModelComparison(memberModels);
  const completedBtRuns = scope.runs
    .filter((s) => s.run.tool === "backtester" && isFinished(s.run.status))
    .map((s) => s.run);
  const backtestComparability = assessBacktestComparison(completedBtRuns, (id) => (id ? titleOfModel(id) : "—"));

  const coverageSummary = {
    models: rows.length,
    withStats: rows.filter((r) => r.coverage.statisticalValidation).length,
    withBacktest: rows.filter((r) => r.coverage.completedBacktests > 0).length,
    withAnalysis: rows.filter((r) => r.coverage.analysis).length,
    withExternalVal: rows.filter((r) => r.coverage.externalValidation).length,
    withImprove: rows.filter((r) => r.coverage.improveHistory).length,
    unevaluated: rows.filter((r) => r.coverage.trained && r.coverage.completedBacktests === 0).length,
  };

  const findings = buildFindings({
    rows,
    statisticalLeaders,
    economicLeaders,
    backtestComparability,
    modelComparability,
  });

  const development = buildDevelopmentLinks(rows);

  const overviewCap = overview.summary as { runs?: number; models?: number } | undefined;
  const listedRuns = overview.runs.length;
  const inventoryPartial =
    typeof overviewCap?.runs === "number" && overviewCap.runs > listedRuns + 5
      ? true
      : false;
  const inventoryNote = inventoryPartial
    ? `Overview lists ${listedRuns} runs while summary reports ${overviewCap?.runs}. Rankings use listed inventory only.`
    : orphanBacktests.length
      ? `${orphanBacktests.length} backtest${orphanBacktests.length === 1 ? "" : "s"} in this folder are not linked to a model in scope.`
      : null;

  const chartableBacktestIds = rows
    .flatMap((r) => r.backtests)
    .filter((b) => isFinished(b.status))
    .map((b) => b.runId);

  return {
    experimentId,
    scopeMode,
    folderIds,
    inventoryPartial,
    inventoryNote,
    scope,
    models: rows,
    statisticalLeaders: statisticalLeaders.slice(0, 5),
    economicLeaders: economicLeaders.slice(0, 5),
    modelComparability,
    backtestComparability,
    coverageSummary,
    findings,
    development,
    chartableBacktestIds,
  };
}

export function selectedBacktest(row: ModelMatrixRow): BacktestEvaluation | null {
  if (!row.selectedBacktestId) return null;
  const hit = row.backtests.find((b) => b.runId === row.selectedBacktestId) ?? null;
  if (!hit || !isFinished(hit.status)) return null;
  return hit;
}

export function comparabilityLabel(c: ComparabilityClass): string {
  switch (c) {
    case "directly_comparable":
      return "Directly comparable";
    case "descriptive_with_differences":
      return "Descriptive · material differences";
    case "incompatible":
      return "Incompatible setups";
    default:
      return "Insufficient metadata";
  }
}

/** Expose folder helper for UI without importing hierarchy internals twice. */
export function experimentFolder(overview: ReviewOverviewResponse, id: string): ExperimentFolder | null {
  return (overview.experiments ?? []).find((e) => e.id === id) ?? null;
}
