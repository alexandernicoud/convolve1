/**
 * T0-C3B — Evidence-based Guided Experiment Plan resolution engine.
 *
 * Pure deterministic derivation from persisted `ExperimentFolder.guided_plan`,
 * `ReviewOverviewResponse`, and E2 `ExperimentAnalytics`.
 *
 * Scientific & architectural invariants:
 * - Progress is derived strictly from recorded evidence (never cosmetic tab visits).
 * - Never attributes another model's backtest or analysis to the active research subject.
 * - Never treats completed training without an accessible model as complete.
 * - Never silently selects highest-return or highest-accuracy artifacts when ambiguous.
 * - Never confuses workflow completion with scientific validity or profitability.
 * - Preserves failed/uncertain history while recognising subsequent valid attempts.
 * - Keeps Labeling Optimizer optional and never inserts an automated deployment stage.
 */
import type {
  ExperimentFolder,
  ExperimentSavedComparison,
  GuidedPlanTemplateId,
  GuidedResearchPlan,
  GuidedStageId,
  ReviewDataset,
  ReviewModel,
  ReviewOverviewResponse,
  ReviewRun,
} from "@/lib/api";
import { withExperimentDestination } from "./experimentInstrumentContext";
import { assessBacktestComparison, assessModelComparison } from "./comparisonEligibility";
import type { BacktestEvaluation, DevelopmentLink, ExperimentAnalytics, ModelMatrixRow, ScopeMode } from "./experimentAnalytics";
import type { LogicalDataset } from "./logicalIdentity";

export type GuidedStageStatus =
  | "not_started"
  | "ready"
  | "in_progress"
  | "completed"
  | "needs_attention"
  | "optional"
  | "skipped";

export interface GuidedTemplateMeta {
  id: GuidedPlanTemplateId;
  title: string;
  tagline: string;
  summary: string;
  requiresDatasetPicker?: boolean;
  requiresModelPicker?: boolean;
}

export const GUIDED_PLAN_TEMPLATES: GuidedTemplateMeta[] = [
  {
    id: "new_model",
    title: "Develop a new model",
    tagline: "Recommended starting path",
    summary: "Generate training charts, train a visual AI model, evaluate behavior & backtests, compare alternatives, and iterate.",
  },
  {
    id: "existing_dataset",
    title: "Use an existing dataset",
    tagline: "Skip data regeneration",
    summary: "Start from a dataset you already own and move directly into model training, evaluation, and comparison.",
    requiresDatasetPicker: true,
  },
  {
    id: "existing_model",
    title: "Investigate an existing model",
    tagline: "Inspect & evaluate without retraining",
    summary: "Inspect an existing model's recorded provenance, run Analysis and Backtesting, and compare or iterate.",
    requiresModelPicker: true,
  },
];

export interface GuidedAction {
  id: string;
  label: string;
  /** Route path (already scoped with experiment destination) OR local `#` command. */
  href: string;
  primary?: boolean;
  note?: string;
  /** Local UI command when href starts with `#`. */
  command?:
    | "pick_dataset"
    | "pick_model"
    | "open_comparisons"
    | "open_models"
    | "open_performance"
    | "open_inventory";
}

export type ImprovementOutcomeClassification =
  | "improvement_demonstrated"
  | "no_improvement"
  | "inconclusive";

export interface GuidedStageEvidence {
  summary: string;
  facts: string[];
  /** Explicit statement of which scientific evidence is still missing or unverified. */
  missing?: string | null;
  warning?: string | null;
  adopted?: boolean;
  relatedRunId?: string | null;
  /** Recorded Improve outcome classification when parent and child have been compared. */
  outcome?: ImprovementOutcomeClassification | null;
}

export interface GuidedStageResolution {
  id: GuidedStageId;
  order: number;
  title: string;
  description: string;
  status: GuidedStageStatus;
  /** True for the single highlighted next research stage (mint accent). */
  isCurrent: boolean;
  /** Whether the user can skip or restore this stage. */
  skippable: boolean;
  evidence: GuidedStageEvidence | null;
  /** Primary contextual action inside this stage (only set when actionable). */
  action: GuidedAction | null;
  /** Secondary contextual actions inside this stage (e.g. supporting test dataset or second eval path). */
  secondaryActions: GuidedAction[];
}

export interface ResolvedActiveDataset {
  id: string;
  title: string;
  symbols: string | null;
  timeframe: string | null;
  totalImages: number | null;
  positiveRatePct: number | null;
  /** Explicit selection vs unambiguous single folder dataset vs recovered model provenance. */
  source: "selected" | "unambiguous_member" | "model_provenance";
  inFolder: boolean;
  logical: LogicalDataset | null;
}

export interface ResolvedActiveModel {
  modelId: string;
  title: string;
  datasetId: string | null;
  symbols: string | null;
  source: "selected" | "unambiguous_member";
  inFolder: boolean;
  row: ModelMatrixRow | null;
  raw: ReviewModel | null;
}

export interface ResolvedGuidedPlan {
  plan: GuidedResearchPlan;
  template: GuidedTemplateMeta;
  scopeMode: ScopeMode;
  activeDataset: ResolvedActiveDataset | null;
  activeModel: ResolvedActiveModel | null;
  ambiguousDatasets: boolean;
  ambiguousModels: boolean;
  stages: GuidedStageResolution[];
  currentStage: GuidedStageResolution | null;
  primaryCta: GuidedAction;
  secondaryCtas: GuidedAction[];
  /** Explicit scientific reminder when all core stages are complete or evaluated. */
  completionBoundaryNote: string | null;
  /** Optional manual Deploy path when an evaluated model exists (never marked safe-to-deploy). */
  manualDeployHref: string | null;
}

const ACTIVE_STATUSES = new Set(["queued", "running", "pending", "starting"]);
const FAILED_STATUSES = new Set(["failed", "error", "interrupted", "cancelled", "canceled", "uncertain"]);
const DONE_STATUSES = new Set(["succeeded", "completed", "done"]);

function normStatus(s: string | null | undefined): string {
  return String(s || "").trim().toLowerCase();
}

function isGeneratorTool(tool: string | null | undefined): boolean {
  const t = normStatus(tool);
  return t === "generator" || t === "training-chart-generator" || t === "testdata";
}

function isTrainerTool(tool: string | null | undefined): boolean {
  const t = normStatus(tool);
  return t === "trainer" || t === "train";
}

function isAnalysisTool(tool: string | null | undefined): boolean {
  const t = normStatus(tool);
  return t === "analysis" || t === "lab" || t === "cnn-lab";
}

function isBacktestTool(tool: string | null | undefined): boolean {
  const t = normStatus(tool);
  return t === "backtester" || t === "backtest" || t === "price_sim_v2";
}

function isImproveTool(tool: string | null | undefined): boolean {
  return normStatus(tool) === "improve";
}

function datasetMatchesId(ds: ReviewDataset, id: string): boolean {
  return ds.id === id || ds.dataset_id === id || ds.generator_run_id === id || ds.testdata_run_id === id;
}

function logicalMatchesId(ds: LogicalDataset, id: string): boolean {
  return (
    ds.logicalId === id ||
    ds.preferredDatasetId === id ||
    ds.primaryOverviewId === id ||
    ds.generatorRunId === id ||
    ds.testdataRunId === id ||
    ds.representations.some(
      (r) =>
        r.overviewId === id ||
        r.datasetId === id ||
        r.generatorRunId === id ||
        r.organizationId === id,
    )
  );
}

function extractLabelRatePct(ds: ReviewDataset | undefined): number | null {
  if (!ds) return null;
  const raw = ds as ReviewDataset & {
    positive_rate?: number | null;
    label_1_rate?: number | null;
    class_balance?: { positive_rate?: number | null } | null;
  };
  const val = raw.positive_rate ?? raw.label_1_rate ?? raw.class_balance?.positive_rate;
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return val <= 1 ? Math.round(val * 1000) / 10 : Math.round(val * 10) / 10;
}

function findRawForLogical(ds: LogicalDataset, overview: ReviewOverviewResponse): ReviewDataset | undefined {
  return overview.datasets.find(
    (d) =>
      d.id === ds.primaryOverviewId ||
      (ds.preferredDatasetId != null && d.dataset_id === ds.preferredDatasetId) ||
      (ds.generatorRunId != null && d.generator_run_id === ds.generatorRunId),
  );
}

function resolveDatasetById(
  id: string | null | undefined,
  analytics: ExperimentAnalytics | null,
  overview: ReviewOverviewResponse,
  source: ResolvedActiveDataset["source"],
): ResolvedActiveDataset | null {
  if (!id) return null;
  const scoped = analytics?.scope.datasets.find((d) => logicalMatchesId(d.logical, id));
  if (scoped) {
    const raw = findRawForLogical(scoped.logical, overview);
    return {
      id: scoped.logical.preferredDatasetId || scoped.logical.generatorRunId || id,
      title: scoped.logical.title,
      symbols: scoped.logical.symbols,
      timeframe: scoped.logical.timeframe,
      totalImages: scoped.logical.totalImages,
      positiveRatePct: extractLabelRatePct(raw),
      source,
      inFolder: true,
      logical: scoped.logical,
    };
  }
  const raw = overview.datasets.find((d) => datasetMatchesId(d, id));
  if (!raw) return null;
  return {
    id: raw.dataset_id || raw.generator_run_id || raw.id,
    title: raw.name || raw.symbols || raw.id,
    symbols: raw.symbols ?? null,
    timeframe: raw.timeframe ?? null,
    totalImages: typeof raw.total_images === "number" ? raw.total_images : null,
    positiveRatePct: extractLabelRatePct(raw),
    source,
    inFolder: false,
    logical: null,
  };
}

function runTouchesModel(run: ReviewRun, modelId: string, trainingRunId: string | null): boolean {
  const linkModel = run.links?.model_id;
  if (linkModel && linkModel === modelId) return true;
  if (trainingRunId && run.links?.trainer_run_id === trainingRunId) return true;
  const extra = run as ReviewRun & { config?: Record<string, unknown> | null; params?: Record<string, unknown> | null };
  const cfg = extra.config ?? extra.params ?? null;
  if (cfg && typeof cfg === "object") {
    const cfgModel = cfg.model_id ?? cfg.modelId ?? cfg.model_path ?? cfg.model;
    if (typeof cfgModel === "string" && cfgModel === modelId) return true;
  }
  return false;
}

function routeWithContext(
  path: string,
  experimentId: string,
  stageId: GuidedStageId,
  planTemplateId: GuidedPlanTemplateId,
): string {
  return withExperimentDestination(path, experimentId, {
    planId: planTemplateId,
    stageId,
  });
}

function isIndependentBacktest(bt: BacktestEvaluation): boolean {
  return DONE_STATUSES.has(normStatus(bt.status)) && bt.evaluationClass === "independent_test";
}

function formatEvaluationClassLabel(cls: string | null | undefined): string {
  if (cls === "independent_test") return "Verified independent test";
  if (cls === "exploratory") return "Exploratory (independence unverified)";
  if (cls === "blocked") return "Blocked (leakage check failed)";
  return "Unverified provenance (no independence audit recorded)";
}

interface ComparisonQualification {
  comparison: ExperimentSavedComparison;
  qualifies: boolean;
  includesActive: boolean;
  modelIds: string[];
  /** Backtest runs verified to belong to each compared model (when economic comparison). */
  backtestRunsByModel: Map<string, ReviewRun>;
  comparability: "directly_comparable" | "descriptive_with_differences" | "incompatible" | "unknown_insufficient_metadata";
  reason: string | null;
  warning: string | null;
}

function resolveModelBacktestsForRow(
  modelId: string,
  overview: ReviewOverviewResponse,
  scopedModels: ModelMatrixRow[],
): BacktestEvaluation[] {
  const row = scopedModels.find((m) => m.modelId === modelId);
  if (row) return row.backtests;
  const rawModel = overview.models.find((m) => m.id === modelId);
  const trId = rawModel?.training_run_id ?? null;
  return overview.runs
    .filter((r) => isBacktestTool(r.tool) && runTouchesModel(r, modelId, trId))
    .map((r) => ({
      runId: r.id,
      title: r.id.slice(0, 8),
      modelId,
      status: r.status,
      returnPct: typeof r.backtest?.performance?.return_pct === "number" ? r.backtest.performance.return_pct : null,
      maxDrawdownPct: typeof r.backtest?.performance?.max_drawdown_pct === "number" ? r.backtest.performance.max_drawdown_pct : null,
      sharpe: typeof r.backtest?.performance?.sharpe_ratio === "number" ? r.backtest.performance.sharpe_ratio : null,
      sharpeIsHint: false,
      trades: typeof r.backtest?.performance?.trades === "number" ? r.backtest.performance.trades : null,
      winRate: typeof r.backtest?.performance?.win_rate === "number" ? r.backtest.performance.win_rate : null,
      symbol: r.backtest?.symbol ?? null,
      periodStart: r.backtest?.period?.start ?? null,
      periodEnd: r.backtest?.period?.end ?? null,
      evaluationClass: r.backtest?.methodology?.evaluation_class ?? null,
      methodologyId: r.backtest?.methodology?.id ?? null,
      metricsInsufficientSample: Boolean(r.backtest?.performance?.metrics_insufficient_sample),
      benchmarkOutperformancePct: null,
      annualisedReturnPct: null,
    }));
}

function assessSavedComparisonForModels(args: {
  comparison: ExperimentSavedComparison;
  requiredModelIds: string[];
  activeModelId: string | null;
  overview: ReviewOverviewResponse;
  scopedModels: ModelMatrixRow[];
}): ComparisonQualification {
  const { comparison, requiredModelIds, activeModelId, overview, scopedModels } = args;
  const rawIds = Array.isArray(comparison.payload?.modelIds) ? comparison.payload.modelIds : [];
  const validModelsById = new Map<string, ReviewModel>();
  for (const m of overview.models) validModelsById.set(m.id, m);

  const modelIds = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && validModelsById.has(id)))];
  const includesActive = activeModelId != null && modelIds.includes(activeModelId);
  const backtestRunsByModel = new Map<string, ReviewRun>();

  if (modelIds.length < 2) {
    return {
      comparison,
      qualifies: false,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: "unknown_insufficient_metadata",
      reason: "Saved comparison must include at least two existing models.",
      warning: null,
    };
  }

  for (const reqId of requiredModelIds) {
    if (!modelIds.includes(reqId)) {
      return {
        comparison,
        qualifies: false,
        includesActive,
        modelIds,
        backtestRunsByModel,
        comparability: "unknown_insufficient_metadata",
        reason: "Saved comparison does not include the required active research subject(s).",
        warning: null,
      };
    }
  }

  const runsById = new Map(overview.runs.map((r) => [r.id, r]));
  const explicitBtMap = comparison.payload?.backtestByModel ?? {};
  const hasAnyExplicitBt = Object.values(explicitBtMap).some((v) => typeof v === "string" && v.trim().length > 0);

  // Verify associated evaluation identities for each compared model.
  let missingEvalModel: string | null = null;
  let invalidBtReason: string | null = null;

  for (const mid of modelIds) {
    const rawModel = validModelsById.get(mid)!;
    const trId = rawModel.training_run_id ?? null;
    const explicitRunId = typeof explicitBtMap[mid] === "string" ? explicitBtMap[mid].trim() : "";

    if (explicitRunId) {
      const run = runsById.get(explicitRunId);
      if (!run || !isBacktestTool(run.tool) || !DONE_STATUSES.has(normStatus(run.status))) {
        invalidBtReason = `Saved comparison references an unavailable or incomplete backtest for ${rawModel.name || mid.slice(0, 8)}.`;
        break;
      }
      if (!runTouchesModel(run, mid, trId)) {
        invalidBtReason = `Saved comparison assigns a backtest that does not belong to ${rawModel.name || mid.slice(0, 8)}.`;
        break;
      }
      backtestRunsByModel.set(mid, run);
      continue;
    }

    // No explicit backtest ID saved for this model: resolve only an unambiguous completed backtest.
    const modelBts = resolveModelBacktestsForRow(mid, overview, scopedModels).filter((b) => DONE_STATUSES.has(normStatus(b.status)));
    const independentBts = modelBts.filter(isIndependentBacktest);
    if (independentBts.length === 1) {
      const run = runsById.get(independentBts[0]!.runId);
      if (run) backtestRunsByModel.set(mid, run);
    } else if (modelBts.length === 1) {
      const run = runsById.get(modelBts[0]!.runId);
      if (run) backtestRunsByModel.set(mid, run);
    } else if (modelBts.length > 1) {
      invalidBtReason = `Multiple backtests exist for ${rawModel.name || mid.slice(0, 8)} — save the comparison with an explicit backtest selected for each model.`;
      break;
    } else if (hasAnyExplicitBt) {
      missingEvalModel = rawModel.name || mid.slice(0, 8);
      break;
    }
  }

  if (invalidBtReason) {
    return {
      comparison,
      qualifies: false,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: "unknown_insufficient_metadata",
      reason: invalidBtReason,
      warning: null,
    };
  }

  if (missingEvalModel) {
    return {
      comparison,
      qualifies: false,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: "unknown_insufficient_metadata",
      reason: `${missingEvalModel} lacks a completed backtest for this economic comparison.`,
      warning: null,
    };
  }

  // Economic backtest comparison path when every compared model resolved a valid completed backtest.
  if (backtestRunsByModel.size === modelIds.length) {
    const btRuns = modelIds.map((id) => backtestRunsByModel.get(id)!);
    const titleOf = (id?: string | null) => {
      if (!id) return "—";
      const m = validModelsById.get(id);
      return m?.name || id.slice(0, 8);
    };
    const elig = assessBacktestComparison(btRuns, titleOf);
    if (elig.classification === "incompatible" || elig.classification === "unknown_insufficient_metadata") {
      return {
        comparison,
        qualifies: false,
        includesActive,
        modelIds,
        backtestRunsByModel,
        comparability: elig.classification,
        reason:
          elig.warnings[0]?.message ||
          "Compared backtests use incompatible evaluation conditions (e.g. different methodologies or missing metadata).",
        warning: null,
      };
    }
    return {
      comparison,
      qualifies: true,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: elig.classification,
      reason: null,
      warning:
        elig.classification === "descriptive_with_differences"
          ? elig.warnings[0]?.message || "Compared backtests have material differences; interpret descriptively."
          : null,
    };
  }

  // Statistical model-level comparison fallback ONLY if no economic backtests were mixed in and every model has recorded validation metrics.
  const models = modelIds.map((id) => validModelsById.get(id)!);
  const allHaveStats = models.every((m) => {
    const row = scopedModels.find((r) => r.modelId === m.id);
    if (row) return row.coverage.statisticalValidation;
    const trainingRun = m.training_run_id ? runsById.get(m.training_run_id) : undefined;
    const metrics = m.metrics ?? trainingRun?.training?.metrics ?? null;
    return Boolean(metrics && Object.keys(metrics).length > 0);
  });
  if (!allHaveStats) {
    return {
      comparison,
      qualifies: false,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: "unknown_insufficient_metadata",
      reason: "Every compared model requires a valid recorded evaluation (completed backtest or validation metrics).",
      warning: null,
    };
  }

  const modelElig = assessModelComparison(models);
  if (modelElig.classification === "incompatible" || modelElig.classification === "unknown_insufficient_metadata") {
    return {
      comparison,
      qualifies: false,
      includesActive,
      modelIds,
      backtestRunsByModel,
      comparability: modelElig.classification,
      reason:
        modelElig.warnings[0]?.message ||
        "Compared models have incompatible evaluation setups and cannot complete Compare.",
      warning: null,
    };
  }

  return {
    comparison,
    qualifies: true,
    includesActive,
    modelIds,
    backtestRunsByModel,
    comparability: modelElig.classification,
    reason: null,
    warning:
      modelElig.classification === "descriptive_with_differences"
        ? modelElig.warnings[0]?.message || "Model setups differ; interpret differences descriptively."
        : "Statistical comparison only — compare independent backtests to assess historical economic differences.",
  };
}

function classifyImprovementOutcome(args: {
  parentRun: ReviewRun;
  childRun: ReviewRun;
  comparability: "directly_comparable" | "descriptive_with_differences" | "incompatible" | "unknown_insufficient_metadata";
}): { outcome: ImprovementOutcomeClassification; label: string; detail: string } {
  const { parentRun, childRun, comparability } = args;
  const pPerf = parentRun.backtest?.performance;
  const cPerf = childRun.backtest?.performance;
  const pRet = typeof pPerf?.return_pct === "number" && Number.isFinite(pPerf.return_pct) ? pPerf.return_pct : null;
  const cRet = typeof cPerf?.return_pct === "number" && Number.isFinite(cPerf.return_pct) ? cPerf.return_pct : null;
  const pTrades = typeof pPerf?.trades === "number" && Number.isFinite(pPerf.trades) ? pPerf.trades : null;
  const cTrades = typeof cPerf?.trades === "number" && Number.isFinite(cPerf.trades) ? cPerf.trades : null;
  const smallSample =
    Boolean(pPerf?.metrics_insufficient_sample) ||
    Boolean(cPerf?.metrics_insufficient_sample) ||
    (pTrades != null && pTrades < 30) ||
    (cTrades != null && cTrades < 30);

  if (comparability !== "directly_comparable") {
    return {
      outcome: "inconclusive",
      label: "Inconclusive comparison",
      detail: "Parent and child backtests have material condition differences; treat observed deltas as descriptive.",
    };
  }
  if (pRet == null || cRet == null) {
    return {
      outcome: "inconclusive",
      label: "Inconclusive comparison",
      detail: "Net return metrics are missing on one or both compared backtests.",
    };
  }
  const delta = cRet - pRet;
  const sign = delta >= 0 ? "+" : "";
  if (smallSample) {
    return {
      outcome: "inconclusive",
      label: "Inconclusive comparison",
      detail: `Observed ${sign}${delta.toFixed(1)} pp net return difference, but trade sample size is too small to conclude improvement.`,
    };
  }
  if (delta > 0) {
    return {
      outcome: "improvement_demonstrated",
      label: "Improvement demonstrated",
      detail: `Child outperformed parent by ${sign}${delta.toFixed(1)} pp net return under directly comparable independent test conditions (${cRet.toFixed(1)}% vs ${pRet.toFixed(1)}%).`,
    };
  }
  return {
    outcome: "no_improvement",
    label: "No demonstrated improvement",
    detail: `Child did not outperform parent under directly comparable independent test conditions (${sign}${delta.toFixed(1)} pp net return: ${cRet.toFixed(1)}% vs ${pRet.toFixed(1)}%).`,
  };
}

export function resolveGuidedPlan(args: {
  folder: ExperimentFolder;
  plan: GuidedResearchPlan;
  overview: ReviewOverviewResponse;
  analytics: ExperimentAnalytics | null;
  scopeMode?: ScopeMode;
  savedComparisons?: ExperimentSavedComparison[];
  savedComparisonsCount?: number;
}): ResolvedGuidedPlan {
  const { folder, plan, overview, analytics } = args;
  const scopeMode: ScopeMode = args.scopeMode ?? "direct";
  const template =
    GUIDED_PLAN_TEMPLATES.find((t) => t.id === plan.template_id) ?? GUIDED_PLAN_TEMPLATES[0];
  const skipped = new Set<GuidedStageId>(plan.skipped_stages ?? []);
  const savedComparisons = args.savedComparisons ?? [];
  const savedCompCount =
    args.savedComparisons != null
      ? args.savedComparisons.length
      : typeof args.savedComparisonsCount === "number"
        ? args.savedComparisonsCount
        : folder.saved_comparisons_count ?? 0;

  const scopedRuns: ReviewRun[] = analytics?.scope.runs.map((r) => r.run) ?? [];
  const scopedDatasets = analytics?.scope.datasets ?? [];
  const scopedModels = analytics?.models ?? [];

  // ── 1. Resolve Active Model (explicit > unambiguous single folder model; never silent best-metric!) ──
  let activeModel: ResolvedActiveModel | null = null;
  let ambiguousModels = false;

  if (plan.active_model_id) {
    const row = scopedModels.find((m) => m.modelId === plan.active_model_id) ?? null;
    const raw = overview.models.find((m) => m.id === plan.active_model_id) ?? null;
    if (row || raw) {
      activeModel = {
        modelId: row?.modelId ?? raw!.id,
        title: row?.title ?? raw!.name ?? raw!.id.slice(0, 8),
        datasetId: row?.datasetId ?? raw?.dataset_id ?? null,
        symbols: row?.symbols ?? raw?.symbols ?? null,
        source: "selected",
        inFolder: Boolean(row),
        row,
        raw,
      };
    }
  } else if (scopedModels.length === 1) {
    const row = scopedModels[0];
    const raw = overview.models.find((m) => m.id === row.modelId) ?? null;
    activeModel = {
      modelId: row.modelId,
      title: row.title,
      datasetId: row.datasetId,
      symbols: row.symbols,
      source: "unambiguous_member",
      inFolder: true,
      row,
      raw,
    };
  } else if (scopedModels.length > 1) {
    ambiguousModels = true;
  }

  // ── 2. Resolve Active Dataset (explicit > unambiguous single training dataset > model provenance) ──
  const trainingDatasets = scopedDatasets.filter((d) => d.logical.kind !== "test");
  let activeDataset: ResolvedActiveDataset | null = null;
  let ambiguousDatasets = false;

  const explicitDatasetId = plan.active_dataset_id || plan.adopted_evidence?.generate?.dataset_id || null;
  if (explicitDatasetId) {
    activeDataset = resolveDatasetById(explicitDatasetId, analytics, overview, "selected");
  } else if (trainingDatasets.length === 1) {
    const d = trainingDatasets[0].logical;
    activeDataset = {
      id: d.preferredDatasetId || d.generatorRunId || d.logicalId,
      title: d.title,
      symbols: d.symbols,
      timeframe: d.timeframe,
      totalImages: d.totalImages,
      positiveRatePct: extractLabelRatePct(findRawForLogical(d, overview)),
      source: "unambiguous_member",
      inFolder: true,
      logical: d,
    };
  } else if (trainingDatasets.length > 1) {
    ambiguousDatasets = true;
  } else if (activeModel?.datasetId) {
    activeDataset = resolveDatasetById(activeModel.datasetId, analytics, overview, "model_provenance");
  }

  // ── 3. Stage 1: Generate ──
  const genRuns = scopedRuns.filter((r) => isGeneratorTool(r.tool) && r.tool !== "testdata");
  const activeGenRun = genRuns.find((r) => ACTIVE_STATUSES.has(normStatus(r.status)));
  const failedGenRuns = genRuns.filter((r) => FAILED_STATUSES.has(normStatus(r.status)));

  let generateStatus: GuidedStageStatus;
  let generateEvidence: GuidedStageEvidence | null = null;
  let generateAction: GuidedAction | null = null;
  const generateSecondary: GuidedAction[] = [];

  if (activeDataset) {
    generateStatus = "completed";
    const facts: string[] = [];
    if (activeDataset.symbols) facts.push(activeDataset.symbols);
    if (activeDataset.timeframe) facts.push(activeDataset.timeframe.toUpperCase());
    if (activeDataset.totalImages != null) facts.push(`${activeDataset.totalImages.toLocaleString()} charts`);
    if (activeDataset.positiveRatePct != null) facts.push(`Label 1: ${activeDataset.positiveRatePct}%`);
    generateEvidence = {
      summary: activeDataset.title,
      facts,
      adopted: activeDataset.source !== "unambiguous_member",
      warning:
        failedGenRuns.length > 0
          ? `${failedGenRuns.length} earlier generator run${failedGenRuns.length === 1 ? "" : "s"} failed; active dataset is unaffected.`
          : !activeDataset.inFolder
            ? "Referenced from library provenance (not yet a direct folder member)."
            : null,
    };
    generateSecondary.push({
      id: "pick-dataset",
      label: "Switch dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
    });
  } else if (activeModel || scopedModels.length > 0) {
    generateStatus = "optional";
    generateEvidence = {
      summary: activeModel?.datasetId
        ? `Model provenance records dataset ${activeModel.datasetId}`
        : "Original training dataset is not linked directly in this folder",
      facts: activeModel?.symbols ? [activeModel.symbols] : [],
      warning:
        template.id === "existing_model"
          ? "Retraining is not required to investigate an existing model."
          : "Models already exist in this experiment. Link or select a dataset if you want to train additional variants.",
    };
    generateSecondary.push({
      id: "link-dataset",
      label: "Select dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
    });
  } else if (activeGenRun) {
    generateStatus = "in_progress";
    generateEvidence = {
      summary: "Dataset generation in progress",
      facts: [`Status: ${activeGenRun.status}`],
      relatedRunId: activeGenRun.id,
    };
    generateAction = {
      id: "view-gen-run",
      label: "Inspect generation progress",
      href: routeWithContext(`/tools/generator?run=${encodeURIComponent(activeGenRun.id)}`, folder.id, "generate", template.id),
    };
  } else if (ambiguousDatasets) {
    generateStatus = "ready";
    generateEvidence = {
      summary: `${trainingDatasets.length} datasets exist in this scope`,
      facts: ["Select which dataset is the active training subject."],
    };
    generateAction = {
      id: "choose-dataset",
      label: "Select training dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
    };
  } else if (failedGenRuns.length > 0) {
    generateStatus = "needs_attention";
    generateEvidence = {
      summary: `${failedGenRuns.length} generator attempt${failedGenRuns.length === 1 ? "" : "s"} did not complete`,
      facts: [`Latest status: ${failedGenRuns[0].status}`],
      warning: "Previous failed runs are preserved. Retry generation or select an existing dataset.",
      relatedRunId: failedGenRuns[0].id,
    };
    generateAction = {
      id: "retry-generate",
      label: "Generate dataset",
      href: routeWithContext("/tools/generator", folder.id, "generate", template.id),
    };
    generateSecondary.push({
      id: "adopt-dataset",
      label: "Select existing dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
    });
  } else if (template.id === "existing_dataset") {
    generateStatus = "ready";
    generateAction = {
      id: "select-existing-dataset",
      label: "Select training dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
      note: "Choose a compatible dataset you already own without regenerating charts.",
    };
    generateSecondary.push({
      id: "gen-instead",
      label: "Generate dataset instead",
      href: routeWithContext("/tools/generator", folder.id, "generate", template.id),
    });
  } else {
    generateStatus = "ready";
    generateAction = {
      id: "generate-dataset",
      label: "Generate dataset",
      href: routeWithContext("/tools/generator", folder.id, "generate", template.id),
      note: "Creates the training chart dataset with this experiment as destination. Labeling Optimizer remains optional.",
    };
    generateSecondary.push({
      id: "select-existing-dataset",
      label: "Use existing dataset",
      href: "#pick-dataset",
      command: "pick_dataset",
    });
  }

  // ── 4. Stage 2: Train ──
  const trainerRuns = scopedRuns.filter((r) => isTrainerTool(r.tool));
  const activeTrainerRun = trainerRuns.find((r) => ACTIVE_STATUSES.has(normStatus(r.status)));
  const doneTrainerRuns = trainerRuns.filter((r) => DONE_STATUSES.has(normStatus(r.status)));
  const failedTrainerRuns = trainerRuns.filter((r) => FAILED_STATUSES.has(normStatus(r.status)));

  let trainStatus: GuidedStageStatus;
  let trainEvidence: GuidedStageEvidence | null = null;
  let trainAction: GuidedAction | null = null;
  const trainSecondary: GuidedAction[] = [];

  const trainHref = activeDataset
    ? routeWithContext(`/tools/trainer?datasetId=${encodeURIComponent(activeDataset.id)}`, folder.id, "train", template.id)
    : routeWithContext("/tools/trainer", folder.id, "train", template.id);

  if (activeModel) {
    trainStatus = "completed";
    const facts: string[] = [];
    if (activeModel.row?.architecture) facts.push(activeModel.row.architecture);
    if (activeModel.row?.valAccuracy != null) {
      facts.push(`Val acc ${(activeModel.row.valAccuracy * 100).toFixed(1)}%`);
    }
    if (activeModel.row?.selectionEpoch != null) {
      facts.push(`Epoch ${activeModel.row.selectionEpoch}`);
    }
    let provenanceWarning: string | null = null;
    if (activeDataset && activeModel.datasetId && activeModel.datasetId !== activeDataset.id) {
      provenanceWarning =
        "Recorded model dataset provenance differs from the active dataset — verify before treating them as paired.";
    } else if (activeDataset && !activeModel.datasetId) {
      provenanceWarning =
        "Training dataset provenance is not recorded on this model; folder membership alone does not prove lineage.";
    } else if (failedTrainerRuns.length > 0) {
      provenanceWarning = `${failedTrainerRuns.length} earlier training run${failedTrainerRuns.length === 1 ? "" : "s"} failed; active registered model remains valid.`;
    }
    trainEvidence = {
      summary: activeModel.title,
      facts,
      adopted: activeModel.source === "selected" && template.id === "existing_model",
      warning: provenanceWarning,
    };
    trainSecondary.push({
      id: "train-alternative",
      label: "Train alternative model",
      href: trainHref,
    });
    if (scopedModels.length > 1) {
      trainSecondary.push({
        id: "switch-model",
        label: "Switch active model",
        href: "#pick-model",
        command: "pick_model",
      });
    }
  } else if (activeTrainerRun) {
    trainStatus = "in_progress";
    trainEvidence = {
      summary: "Model training in progress",
      facts: [`Status: ${activeTrainerRun.status}`],
      relatedRunId: activeTrainerRun.id,
    };
    trainAction = {
      id: "inspect-training",
      label: "Inspect training session",
      href: routeWithContext(`/tools/trainer/runs/${encodeURIComponent(activeTrainerRun.id)}`, folder.id, "train", template.id),
    };
  } else if (ambiguousModels) {
    trainStatus = "ready";
    trainEvidence = {
      summary: `${scopedModels.length} models exist in this experiment`,
      facts: ["Select the active research model to focus evaluation and progression."],
    };
    trainAction = {
      id: "choose-active-model",
      label: "Select active model",
      href: "#pick-model",
      command: "pick_model",
    };
  } else if (doneTrainerRuns.length > 0 && !activeModel) {
    // Completed trainer run WITHOUT an accessible registered model must NOT mark Train complete!
    trainStatus = "needs_attention";
    trainEvidence = {
      summary: "Training run finished without an accessible registered model",
      facts: [`Run ${doneTrainerRuns[0].id.slice(0, 8)} (${doneTrainerRuns[0].status})`],
      warning: "A registered model artifact is required before Train can be marked complete.",
      relatedRunId: doneTrainerRuns[0].id,
    };
    trainAction = {
      id: "inspect-missing-model",
      label: "Inspect training run",
      href: routeWithContext(`/tools/trainer/runs/${encodeURIComponent(doneTrainerRuns[0].id)}`, folder.id, "train", template.id),
    };
    trainSecondary.push({
      id: "retrain",
      label: "Train model",
      href: trainHref,
    });
  } else if (failedTrainerRuns.length > 0) {
    trainStatus = "needs_attention";
    trainEvidence = {
      summary: `${failedTrainerRuns.length} training attempt${failedTrainerRuns.length === 1 ? "" : "s"} did not complete`,
      facts: [`Latest status: ${failedTrainerRuns[0].status}`],
      warning: "Failed or uncertain runs are not counted as completion.",
      relatedRunId: failedTrainerRuns[0].id,
    };
    trainAction = {
      id: "retry-train",
      label: "Train model",
      href: trainHref,
    };
  } else if (template.id === "existing_model") {
    trainStatus = "ready";
    trainAction = {
      id: "pick-existing-model",
      label: "Select existing model",
      href: "#pick-model",
      command: "pick_model",
      note: "Adopt a registered model you already own without retraining.",
    };
  } else if (activeDataset) {
    trainStatus = "ready";
    trainAction = {
      id: "train-model",
      label: "Train model",
      href: trainHref,
      note: `Opens Trainer prefilled with ${activeDataset.title}. Confirm settings before starting.`,
    };
  } else {
    trainStatus = "not_started";
  }

  // ── 5. Stage 3: Evaluate (UX-003: requires completed independent backtest; Analysis is complementary!) ──
  const activeModelId = activeModel?.modelId ?? null;
  const activeTrainingRunId = activeModel?.row?.trainingRunId ?? activeModel?.raw?.training_run_id ?? null;

  const modelBacktests: BacktestEvaluation[] = activeModelId
    ? activeModel?.row?.backtests ?? resolveModelBacktestsForRow(activeModelId, overview, scopedModels)
    : [];
  const completedBacktests = modelBacktests.filter((b) => DONE_STATUSES.has(normStatus(b.status)));
  const independentBacktests = completedBacktests.filter(isIndependentBacktest);
  const unverifiedBacktests = completedBacktests.filter((b) => !isIndependentBacktest(b));

  const activeBacktestRun = activeModelId
    ? scopedRuns.find(
        (r) => isBacktestTool(r.tool) && ACTIVE_STATUSES.has(normStatus(r.status)) && runTouchesModel(r, activeModelId, activeTrainingRunId),
      )
    : undefined;
  const failedBacktestRuns = activeModelId
    ? scopedRuns.filter(
        (r) => isBacktestTool(r.tool) && FAILED_STATUSES.has(normStatus(r.status)) && runTouchesModel(r, activeModelId, activeTrainingRunId),
      )
    : [];

  const analysisIds = activeModel?.row?.analysisRunIds ?? [];
  const hasAnalysis =
    analysisIds.length > 0 ||
    Boolean(plan.adopted_evidence?.evaluate_analysis?.run_id) ||
    (activeModelId != null &&
      scopedRuns.some(
        (r) => isAnalysisTool(r.tool) && DONE_STATUSES.has(normStatus(r.status)) && runTouchesModel(r, activeModelId, activeTrainingRunId),
      ));

  // Adopted backtest evidence counts ONLY when the referenced run exists, belongs to activeModel, succeeded, AND passed independence audit.
  const adoptedBtId = plan.adopted_evidence?.evaluate_backtest?.run_id ?? null;
  const adoptedBtRun =
    adoptedBtId && activeModelId
      ? overview.runs.find(
          (r) =>
            r.id === adoptedBtId &&
            isBacktestTool(r.tool) &&
            DONE_STATUSES.has(normStatus(r.status)) &&
            runTouchesModel(r, activeModelId, activeTrainingRunId),
        ) ?? null
      : null;
  const hasVerifiedIndependentBacktest =
    independentBacktests.length > 0 ||
    adoptedBtRun?.backtest?.methodology?.evaluation_class === "independent_test";
  const hasAnyCompletedBacktest = completedBacktests.length > 0 || adoptedBtRun != null;

  const testDatasets = scopedDatasets.filter((d) => d.logical.kind === "test");

  const unambiguousTestId =
    testDatasets.length === 1 ? testDatasets[0]!.logical.preferredDatasetId : null;
  const backtestModelQ = activeTrainingRunId
    ? `modelRunId=${encodeURIComponent(activeTrainingRunId)}`
    : activeModelId
      ? `modelId=${encodeURIComponent(activeModelId)}`
      : "";
  const backtestDsQ = unambiguousTestId ? `&datasetId=${encodeURIComponent(unambiguousTestId)}` : "";
  const backtestHref = activeModelId
    ? routeWithContext(`/tools/backtester?${backtestModelQ}${backtestDsQ}`, folder.id, "evaluate", template.id)
    : routeWithContext(
        unambiguousTestId
          ? `/tools/backtester?datasetId=${encodeURIComponent(unambiguousTestId)}`
          : "/tools/backtester",
        folder.id,
        "evaluate",
        template.id,
      );
  const analysisModelQ = activeTrainingRunId
    ? `trained:${activeTrainingRunId}`
    : activeModelId
      ? `uploaded:${activeModelId}`
      : null;
  const analysisHref = analysisModelQ
    ? routeWithContext(`/tools/analysis?model=${encodeURIComponent(analysisModelQ)}`, folder.id, "evaluate", template.id)
    : routeWithContext("/tools/analysis", folder.id, "evaluate", template.id);
  const testDataHref = routeWithContext("/tools/generator?mode=test", folder.id, "evaluate", template.id);

  let evaluateStatus: GuidedStageStatus;
  let evaluateEvidence: GuidedStageEvidence | null = null;
  let evaluateAction: GuidedAction | null = null;
  const evaluateSecondary: GuidedAction[] = [];

  if (!activeModel) {
    evaluateStatus = "not_started";
  } else if (activeBacktestRun) {
    evaluateStatus = "in_progress";
    evaluateEvidence = {
      summary: `Backtest running for ${activeModel.title}`,
      facts: [
        hasAnalysis ? "Analysis recorded (complementary)" : "Analysis not yet run",
        `Backtest status: ${activeBacktestRun.status}`,
      ],
      missing: "Waiting for backtest completion and independence verification.",
      relatedRunId: activeBacktestRun.id,
    };
    evaluateAction = {
      id: "inspect-backtest-progress",
      label: "Inspect backtest session",
      href: routeWithContext(`/tools/backtester/runs/${encodeURIComponent(activeBacktestRun.id)}`, folder.id, "evaluate", template.id),
    };
  } else if (hasVerifiedIndependentBacktest) {
    evaluateStatus = "completed";
    const indCount = independentBacktests.length || 1;
    const sampleBt = independentBacktests[0] ?? null;
    const retNote =
      sampleBt?.returnPct != null
        ? `Recorded net return: ${sampleBt.returnPct >= 0 ? "+" : ""}${sampleBt.returnPct.toFixed(1)}%`
        : null;
    evaluateEvidence = {
      summary: `${indCount} verified independent backtest${indCount === 1 ? "" : "s"} recorded for ${activeModel.title}`,
      facts: [
        "Independence: verified out-of-sample test",
        ...(retNote ? [retNote] : []),
        hasAnalysis ? "Analysis: completed (complementary)" : "Analysis: not yet run (complementary)",
      ],
      warning:
        "Evaluation completion confirms recorded independent testing — negative or positive returns do not establish future profitability or deployment readiness.",
    };
    evaluateSecondary.push(
      { id: "open-analysis", label: "Inspect model behavior", href: analysisHref },
      { id: "run-another-backtest", label: "Backtest model", href: backtestHref },
    );
  } else if (hasAnyCompletedBacktest) {
    // Completed backtest exists, but independence could NOT be verified (exploratory, blocked, or missing metadata).
    evaluateStatus = "needs_attention";
    const latest = unverifiedBacktests[0] ?? null;
    const classLabel = formatEvaluationClassLabel(
      latest?.evaluationClass ?? adoptedBtRun?.backtest?.methodology?.evaluation_class ?? null,
    );
    evaluateEvidence = {
      summary: `Backtest recorded for ${activeModel.title}, but test independence is unverified`,
      facts: [
        `Recorded status: ${classLabel}`,
        hasAnalysis ? "Analysis: completed (complementary)" : "Analysis: not yet run (complementary)",
      ],
      missing:
        "Complete a backtest on a verified out-of-sample test dataset (evaluation_class = independent_test) to complete Evaluate.",
      warning:
        "Designating a dataset as a test set does not prove independence on its own. Unverified or exploratory backtests remain recorded but do not complete Evaluate.",
    };
    evaluateAction = {
      id: "backtest-independent",
      label: "Run independent backtest",
      href: backtestHref,
      note: "Select a chronologically held-out test set with verified provenance and a validation-locked threshold.",
    };
    evaluateSecondary.push({
      id: "gen-test-set",
      label: "Generate independent test set",
      href: testDataHref,
    });
    if (!hasAnalysis) {
      evaluateSecondary.push({
        id: "inspect-model-behavior",
        label: "Inspect model behavior",
        href: analysisHref,
      });
    }
  } else if (hasAnalysis) {
    // UX-003: Analysis alone is valuable complementary evidence, NEVER completes Evaluate!
    evaluateStatus = "ready";
    evaluateEvidence = {
      summary: `Analysis recorded for ${activeModel.title} · Independent backtest still required`,
      facts: [
        `Analysis: ${analysisIds.length || 1} completed (complementary interpretability evidence)`,
        "Independent backtest: not yet run",
      ],
      missing: "Run a backtest of the active model on a verified independent test dataset to complete Evaluate.",
      warning:
        "Analysis inspects model attributions and features; it does not establish independent historical trading performance.",
    };
    evaluateAction = {
      id: "backtest-model",
      label: "Backtest model",
      href: backtestHref,
      note: "Complete an independent historical backtest for the active model.",
    };
    evaluateSecondary.push({
      id: "gen-test-set",
      label: "Generate independent test set",
      href: testDataHref,
    });
  } else if (failedBacktestRuns.length > 0) {
    evaluateStatus = "needs_attention";
    evaluateEvidence = {
      summary: `${failedBacktestRuns.length} backtest attempt${failedBacktestRuns.length === 1 ? "" : "s"} for ${activeModel.title} did not complete`,
      facts: [`Latest status: ${failedBacktestRuns[0].status}`],
      missing: "A completed independent backtest is required to finish Evaluate.",
      warning: "Failed or uncertain backtests are preserved in history and are not counted as evaluation evidence.",
      relatedRunId: failedBacktestRuns[0].id,
    };
    evaluateAction = {
      id: "retry-backtest",
      label: "Backtest model",
      href: backtestHref,
    };
    evaluateSecondary.push({
      id: "inspect-behavior-alt",
      label: "Inspect model behavior",
      href: analysisHref,
    });
  } else {
    evaluateStatus = "ready";
    evaluateEvidence = {
      summary: `${activeModel.title} has not been backtested yet`,
      facts: [
        testDatasets.length > 0
          ? `${testDatasets.length} test dataset${testDatasets.length === 1 ? "" : "s"} in scope (independence verified during backtest)`
          : "Generate an independent test set if needed before backtesting",
      ],
      missing: "Requires a completed independent backtest for the active model (Analysis is complementary).",
    };
    evaluateAction = {
      id: "backtest-model",
      label: "Backtest model",
      href: backtestHref,
      note: "Evaluates historical performance under recorded costs (negative returns still validly complete Evaluate).",
    };
    evaluateSecondary.push(
      { id: "inspect-model-behavior", label: "Inspect model behavior", href: analysisHref },
      { id: "gen-test-set", label: "Generate independent test set", href: testDataHref },
    );
  }

  // ── 6. Stage 4: Compare (UX-002: evidence-based qualification — active model + >=2 subjects + valid comparable evaluations) ──
  const evaluatedModelsForCompare = scopedModels.filter(
    (m) => m.coverage.completedBacktests > 0 || m.coverage.statisticalValidation,
  );
  const evaluatedModelCount = evaluatedModelsForCompare.length;

  const assessedComparisons = activeModelId
    ? savedComparisons.map((c) =>
        assessSavedComparisonForModels({
          comparison: c,
          requiredModelIds: [activeModelId],
          activeModelId,
          overview,
          scopedModels,
        }),
      )
    : [];

  const qualifyingComparisons = assessedComparisons.filter((q) => q.qualifies);
  const activeButInvalidComparisons = assessedComparisons.filter((q) => !q.qualifies && q.includesActive);
  const unrelatedComparisonsCount = assessedComparisons.filter((q) => !q.includesActive).length;

  let compareStatus: GuidedStageStatus;
  let compareEvidence: GuidedStageEvidence | null = null;
  let compareAction: GuidedAction | null = null;
  const compareSecondary: GuidedAction[] = [];

  if (skipped.has("compare")) {
    compareStatus = "skipped";
    compareEvidence = {
      summary: "Skipped for this research plan",
      facts: ["You can restore Compare at any time when you train or adopt an alternative model."],
    };
  } else if (qualifyingComparisons.length > 0 && activeModel) {
    const best =
      qualifyingComparisons.find((q) => q.comparability === "directly_comparable") ??
      qualifyingComparisons[0]!;
    compareStatus = "completed";
    compareEvidence = {
      summary: `“${best.comparison.name}” compares ${best.modelIds.length} models including ${activeModel.title}`,
      facts: [
        best.backtestRunsByModel.size === best.modelIds.length
          ? `Backtest comparability: ${best.comparability.replace(/_/g, " ")}`
          : `Model comparability: ${best.comparability.replace(/_/g, " ")}`,
        ...(unrelatedComparisonsCount > 0
          ? [`${unrelatedComparisonsCount} other saved comparison${unrelatedComparisonsCount === 1 ? "" : "s"} preserved`]
          : []),
      ],
      warning:
        best.warning ||
        "A saved comparison documents observed differences under recorded conditions; it does not establish statistical significance.",
    };
    compareSecondary.push({
      id: "open-comparisons",
      label: "Open comparisons",
      href: "#comparisons",
      command: "open_comparisons",
    });
  } else if (activeButInvalidComparisons.length > 0 && activeModel) {
    const issue = activeButInvalidComparisons[0]!;
    compareStatus = "needs_attention";
    compareEvidence = {
      summary: `Saved comparison “${issue.comparison.name}” does not satisfy Compare requirements`,
      facts: [
        `Active model: ${activeModel.title}`,
        ...(unrelatedComparisonsCount > 0
          ? [`${unrelatedComparisonsCount} unrelated historical comparison${unrelatedComparisonsCount === 1 ? "" : "s"} preserved`]
          : []),
      ],
      missing: issue.reason || "Save a comparison of at least two models with valid, compatible evaluations.",
      warning: "Historical comparisons are preserved, but incompatible or incomplete comparisons do not complete Compare.",
    };
    compareAction = {
      id: "fix-compare-models",
      label: "Compare models",
      href: "#comparisons",
      command: "open_comparisons",
      note: "Select compatible evaluations for the active model and at least one alternative model.",
    };
  } else if (activeModel && scopedModels.length >= 2 && evaluatedModelCount >= 2) {
    compareStatus = "ready";
    const unrelatedNote =
      unrelatedComparisonsCount > 0
        ? `${unrelatedComparisonsCount} saved comparison${unrelatedComparisonsCount === 1 ? "" : "s"} preserved from other models (does not include ${activeModel.title}).`
        : savedCompCount > 0 && savedComparisons.length === 0
          ? "Loading saved comparison details to verify subject identities."
          : null;
    compareEvidence = {
      summary: `${evaluatedModelCount} evaluated models ready to compare with ${activeModel.title}`,
      facts: unrelatedNote ? [unrelatedNote] : ["Select at least two evaluated models including the active model."],
      missing: `Save a comparison that explicitly includes ${activeModel.title} and at least one other model under comparable conditions.`,
    };
    compareAction = {
      id: "compare-models",
      label: "Compare models",
      href: "#comparisons",
      command: "open_comparisons",
      note: "Records explicit model identities and evaluation attribution.",
    };
  } else if (scopedModels.length >= 2) {
    compareStatus = "not_started";
    compareEvidence = {
      summary: `${scopedModels.length} models in scope, but only ${evaluatedModelCount} evaluated`,
      facts: ["At least two models need recorded evaluations before a valid comparison can be saved."],
      missing: "Evaluate a second model before saving a comparison.",
    };
    compareSecondary.push({
      id: "review-models",
      label: "Review models",
      href: "#models",
      command: "open_models",
    });
  } else if (activeModel && hasVerifiedIndependentBacktest) {
    compareStatus = "optional";
    compareEvidence = {
      summary: "Only one model in this experiment so far",
      facts: ["Train an alternative configuration or adopt another model to compare side by side."],
      missing: "A second eligible model is required to run Compare.",
    };
    compareSecondary.push(
      { id: "train-alt-compare", label: "Train alternative model", href: trainHref },
      { id: "pick-alt-model", label: "Adopt existing model", href: "#pick-model", command: "pick_model" },
    );
  } else {
    compareStatus = "not_started";
  }

  // ── 7. Stage 5: Improve (UX-004: 5-state lifecycle — initiated -> child created -> child evaluated -> parent & child compared -> completed) ──
  const devLinks: DevelopmentLink[] = analytics?.development ?? [];
  const childLinksForActive = activeModelId
    ? devLinks.filter((d) => d.parentModelId === activeModelId && d.childModelId !== activeModelId)
    : [];
  const activeIsImprovedChild = activeModelId
    ? devLinks.find((d) => d.childModelId === activeModelId && d.parentModelId !== activeModelId) ?? null
    : null;
  const activeImproveRun = scopedRuns.find(
    (r) => isImproveTool(r.tool) && ACTIVE_STATUSES.has(normStatus(r.status)),
  );
  const improveHref = activeTrainingRunId
    ? routeWithContext(`/tools/improve?model=${encodeURIComponent(`trained:${activeTrainingRunId}`)}`, folder.id, "improve", template.id)
    : activeModelId
      ? routeWithContext(`/tools/improve?modelId=${encodeURIComponent(activeModelId)}`, folder.id, "improve", template.id)
      : routeWithContext("/tools/improve", folder.id, "improve", template.id);

  // Pair to inspect for parent-child improvement iteration (prefer child of active model; else active model as child of its parent).
  const targetLink: DevelopmentLink | null = childLinksForActive[0] ?? activeIsImprovedChild ?? null;

  let improveStatus: GuidedStageStatus;
  let improveEvidence: GuidedStageEvidence | null = null;
  let improveAction: GuidedAction | null = null;
  const improveSecondary: GuidedAction[] = [];

  if (skipped.has("improve")) {
    improveStatus = "skipped";
    improveEvidence = {
      summary: "Skipped for this research plan",
      facts: ["Underlying models and evaluations remain intact."],
    };
  } else if (activeImproveRun) {
    // State 1: Improvement iteration initiated
    improveStatus = "in_progress";
    improveEvidence = {
      summary: "Improvement iteration initiated",
      facts: [`Status: ${activeImproveRun.status}`],
      missing: "Waiting for child model training, independent evaluation, and comparison with parent.",
      relatedRunId: activeImproveRun.id,
    };
  } else if (targetLink) {
    const parentId = targetLink.parentModelId;
    const childId = targetLink.childModelId;
    const parentBts = resolveModelBacktestsForRow(parentId, overview, scopedModels).filter((b) =>
      DONE_STATUSES.has(normStatus(b.status)),
    );
    const childBts = resolveModelBacktestsForRow(childId, overview, scopedModels).filter((b) =>
      DONE_STATUSES.has(normStatus(b.status)),
    );
    const parentIndBts = parentBts.filter(isIndependentBacktest);
    const childIndBts = childBts.filter(isIndependentBacktest);

    // Check saved comparisons explicitly comparing BOTH parent and child under valid comparable backtest conditions.
    const parentChildComparisons = savedComparisons
      .map((c) =>
        assessSavedComparisonForModels({
          comparison: c,
          requiredModelIds: [parentId, childId],
          activeModelId,
          overview,
          scopedModels,
        }),
      )
      .filter((q) => q.qualifies && q.backtestRunsByModel.has(parentId) && q.backtestRunsByModel.has(childId));

    const verifiedParentChildComparison = parentChildComparisons.find((q) => {
      const pRun = q.backtestRunsByModel.get(parentId)!;
      const cRun = q.backtestRunsByModel.get(childId)!;
      return (
        pRun.backtest?.methodology?.evaluation_class === "independent_test" &&
        cRun.backtest?.methodology?.evaluation_class === "independent_test"
      );
    });

    if (childIndBts.length === 0) {
      // State 2: Child model successfully created (either unevaluated or only exploratory/unverified backtest)
      const hasUnverifiedChildBt = childBts.length > 0;
      improveStatus = hasUnverifiedChildBt ? "needs_attention" : "in_progress";
      improveEvidence = {
        summary: `Child model ${targetLink.childTitle} created from ${targetLink.parentTitle}`,
        facts: [
          "Lineage: verified parent → child relationship",
          hasUnverifiedChildBt
            ? `Child backtest status: ${formatEvaluationClassLabel(childBts[0]?.evaluationClass)}`
            : "Child evaluation: not yet backtested",
        ],
        missing: hasUnverifiedChildBt
          ? `Run an independent backtest of ${targetLink.childTitle} (verified out-of-sample) before comparing with ${targetLink.parentTitle}.`
          : `Evaluate ${targetLink.childTitle} with an independent backtest, then compare it against ${targetLink.parentTitle}.`,
        warning: "Creating a child model does not complete Improve or establish that the child outperforms its parent.",
      };
      improveAction = {
        id: "evaluate-improved-model",
        label: "Backtest child model",
        href: routeWithContext(`/tools/backtester?modelId=${encodeURIComponent(childId)}${backtestDsQ}`, folder.id, "evaluate", template.id),
        note: `Runs an independent backtest on ${targetLink.childTitle}.`,
      };
    } else if (parentIndBts.length === 0) {
      // State 3a: Child model evaluated, but parent lacks independent backtest to compare against
      improveStatus = "needs_attention";
      improveEvidence = {
        summary: `Child model ${targetLink.childTitle} evaluated · Parent lacks independent backtest`,
        facts: [
          `Child: ${childIndBts.length} independent backtest${childIndBts.length === 1 ? "" : "s"}`,
          `Parent (${targetLink.parentTitle}): no verified independent backtest`,
        ],
        missing: `Complete an independent backtest for parent model ${targetLink.parentTitle} so parent and child can be compared.`,
      };
      improveAction = {
        id: "evaluate-parent-model",
        label: "Backtest parent model",
        href: routeWithContext(`/tools/backtester?modelId=${encodeURIComponent(parentId)}${backtestDsQ}`, folder.id, "evaluate", template.id),
      };
    } else if (!verifiedParentChildComparison) {
      // State 3b: Child model evaluated (and parent evaluated), awaiting parent-vs-child comparison under appropriate conditions
      improveStatus = "ready";
      const invalidParentChild = savedComparisons
        .map((c) =>
          assessSavedComparisonForModels({
            comparison: c,
            requiredModelIds: [parentId, childId],
            activeModelId,
            overview,
            scopedModels,
          }),
        )
        .find((q) => q.modelIds.includes(parentId) && q.modelIds.includes(childId) && !q.qualifies);
      improveEvidence = {
        summary: `Child model ${targetLink.childTitle} evaluated · Awaiting parent–child comparison`,
        facts: [
          `Parent (${targetLink.parentTitle}) and child (${targetLink.childTitle}) both have independent backtests`,
          ...(invalidParentChild?.reason ? [`Existing comparison issue: ${invalidParentChild.reason}`] : []),
        ],
        missing: `Save a comparison pairing ${targetLink.parentTitle} and ${targetLink.childTitle} on comparable independent backtests to complete this iteration.`,
        warning: "Evaluating a child model does not establish improvement until compared with its parent under comparable conditions.",
      };
      improveAction = {
        id: "compare-parent-child",
        label: "Compare parent & child",
        href: "#comparisons",
        command: "open_comparisons",
        note: `Select ${targetLink.parentTitle} and ${targetLink.childTitle} in Comparisons and save their paired evaluation.`,
      };
    } else {
      // States 4 & 5: Parent & child compared under appropriate evaluation conditions -> Improvement iteration completed!
      const pRun = verifiedParentChildComparison.backtestRunsByModel.get(parentId)!;
      const cRun = verifiedParentChildComparison.backtestRunsByModel.get(childId)!;
      const outcomeInfo = classifyImprovementOutcome({
        parentRun: pRun,
        childRun: cRun,
        comparability: verifiedParentChildComparison.comparability,
      });

      improveStatus = "completed";
      improveEvidence = {
        summary: `Iteration completed: ${targetLink.childTitle} vs parent ${targetLink.parentTitle}`,
        facts: [
          `Outcome: ${outcomeInfo.label}`,
          outcomeInfo.detail,
        ],
        outcome: outcomeInfo.outcome,
        warning:
          outcomeInfo.outcome === "improvement_demonstrated"
            ? "Observed historical outperformance does not guarantee future profitability."
            : "A completed improvement iteration records evidence honestly — negative and inconclusive outcomes are preserved.",
      };
      improveSecondary.push(
        { id: "open-improve-comparison", label: "Open comparisons", href: "#comparisons", command: "open_comparisons" },
        { id: "improve-again", label: "Start another improvement", href: improveHref },
      );
    }
  } else if (activeModel && hasVerifiedIndependentBacktest) {
    improveStatus = "ready";
    improveEvidence = {
      summary: `Ready to iterate from ${activeModel.title}`,
      facts: ["Creates a distinct child model linked to its parent so original evidence is preserved."],
      missing: "Create a child model, evaluate it independently, and compare it with its parent.",
      warning: "Improvement is iterative — it does not guarantee higher accuracy or profitability.",
    };
    improveAction = {
      id: "improve-model",
      label: "Improve model",
      href: improveHref,
    };
  } else {
    improveStatus = "not_started";
  }

  // ── 8. Assemble 5 stages & pick the SINGLE dominant current stage + primary CTA ──
  const stages: GuidedStageResolution[] = [
    {
      id: "generate",
      order: 1,
      title: "Generate",
      description: "Establish the training chart dataset and inspect its class balance.",
      status: generateStatus,
      isCurrent: false,
      skippable: false,
      evidence: generateEvidence,
      action: generateAction,
      secondaryActions: generateSecondary,
    },
    {
      id: "train",
      order: 2,
      title: "Train",
      description: "Train and register a visual AI model linked to your dataset.",
      status: trainStatus,
      isCurrent: false,
      skippable: false,
      evidence: trainEvidence,
      action: trainAction,
      secondaryActions: trainSecondary,
    },
    {
      id: "evaluate",
      order: 3,
      title: "Evaluate",
      description: "Complete an independent backtest of the active model (Analysis is complementary).",
      status: evaluateStatus,
      isCurrent: false,
      skippable: false,
      evidence: evaluateEvidence,
      action: evaluateAction,
      secondaryActions: evaluateSecondary,
    },
    {
      id: "compare",
      order: 4,
      title: "Compare",
      description: "Compare the active model against at least one alternative under compatible evaluation conditions.",
      status: compareStatus,
      isCurrent: false,
      skippable: true,
      evidence: compareEvidence,
      action: compareAction,
      secondaryActions: compareSecondary,
    },
    {
      id: "improve",
      order: 5,
      title: "Improve",
      description: "Create a child model, evaluate it independently, and compare it against its parent.",
      status: improveStatus,
      isCurrent: false,
      skippable: true,
      evidence: improveEvidence,
      action: improveAction,
      secondaryActions: improveSecondary,
    },
  ];

  // Determine the single active "current" stage in scientific order:
  // 1) Any in_progress or needs_attention stage takes focus first.
  // 2) Otherwise the first "ready" stage.
  let currentStage: GuidedStageResolution | null =
    stages.find((s) => s.status === "in_progress" || s.status === "needs_attention") ??
    stages.find((s) => s.status === "ready") ??
    null;

  if (currentStage) {
    currentStage.isCurrent = true;
  }

  // Dominant single Primary CTA + concise secondary alternatives
  let primaryCta: GuidedAction;
  const secondaryCtas: GuidedAction[] = [];

  if (currentStage?.action) {
    primaryCta = { ...currentStage.action, primary: true };
    secondaryCtas.push(...currentStage.secondaryActions.slice(0, 2));
  } else if (activeModel && hasVerifiedIndependentBacktest) {
    primaryCta = {
      id: "train-next-iteration",
      label: scopedModels.length >= 2 ? "Open comparisons" : "Train alternative model",
      href: scopedModels.length >= 2 ? "#comparisons" : trainHref,
      command: scopedModels.length >= 2 ? "open_comparisons" : undefined,
      primary: true,
      note: "Continue iterative research without altering existing recorded evidence.",
    };
    secondaryCtas.push({ id: "improve-from-end", label: "Improve model", href: improveHref });
  } else {
    primaryCta = {
      id: "fallback-generate",
      label: "Generate dataset",
      href: routeWithContext("/tools/generator", folder.id, "generate", template.id),
      primary: true,
    };
  }

  // Section 19: Deployment boundary — NEVER treat completed backtest as safe-to-deploy.
  const allCoreComplete =
    (generateStatus === "completed" || generateStatus === "optional") &&
    trainStatus === "completed" &&
    evaluateStatus === "completed";

  const completionBoundaryNote = allCoreComplete
    ? "Completed research stages record your experimental process — they do not establish statistical significance, future profitability, or readiness for live capital deployment."
    : null;

  const manualDeployHref =
    activeModelId && hasVerifiedIndependentBacktest
      ? routeWithContext(`/tools/deploy?modelId=${encodeURIComponent(activeModelId)}`, folder.id, "improve", template.id)
      : null;

  return {
    plan,
    template,
    scopeMode,
    activeDataset,
    activeModel,
    ambiguousDatasets,
    ambiguousModels,
    stages,
    currentStage,
    primaryCta,
    secondaryCtas,
    completionBoundaryNote,
    manualDeployHref,
  };
}
