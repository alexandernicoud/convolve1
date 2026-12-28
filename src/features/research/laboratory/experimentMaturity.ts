/**
 * T0-C3A — experiment maturity + passive next-action recommendations.
 * Uses folder membership counts and E2 analytics only — no invented metrics.
 */
import type { ExperimentFolder } from "@/lib/api";
import { displayCounts } from "./folderHierarchy";
import type { ExperimentAnalytics, ModelMatrixRow, ScopeMode } from "./experimentAnalytics";

export type ExperimentMaturity =
  | "unavailable"
  | "empty"
  | "datasets_only"
  | "models_unevaluated"
  | "evaluated"
  | "multi_evaluated";

export type ExperimentActionKind =
  | "labeling_optimizer"
  | "generate"
  | "associate"
  | "edit_objective"
  | "train"
  | "backtest"
  | "analysis"
  | "compare"
  | "inspect";

export type ExperimentRecommendedAction = {
  kind: ExperimentActionKind;
  label: string;
  /** Relative instrument path; caller adds experiment destination scoping. */
  path: string;
  primary?: boolean;
  note?: string;
};

function unevaluatedModels(analytics: ExperimentAnalytics): ModelMatrixRow[] {
  return analytics.models.filter((m) => m.coverage.trained && m.coverage.completedBacktests === 0);
}

function unambiguousDatasetId(analytics: ExperimentAnalytics, kind: "training" | "test"): string | null {
  const ids = (analytics.scope.datasets ?? [])
    .filter((d) => d.logical.kind === kind && d.logical.preferredDatasetId)
    .map((d) => d.logical.preferredDatasetId as string);
  return ids.length === 1 ? ids[0]! : null;
}

function analysisModelParam(row: ModelMatrixRow): string {
  return row.trainingRunId ? `trained:${row.trainingRunId}` : `uploaded:${row.modelId}`;
}

function backtestModelQuery(row: ModelMatrixRow, analytics: ExperimentAnalytics): string {
  const parts = [
    row.trainingRunId
      ? `modelRunId=${encodeURIComponent(row.trainingRunId)}`
      : `modelId=${encodeURIComponent(row.modelId)}`,
  ];
  const testId = unambiguousDatasetId(analytics, "test");
  if (testId) parts.push(`datasetId=${encodeURIComponent(testId)}`);
  return parts.join("&");
}

function trainerExperimentPath(expQ: string, analytics: ExperimentAnalytics | null): string {
  const datasetId = analytics ? unambiguousDatasetId(analytics, "training") : null;
  return datasetId
    ? `/tools/trainer?${expQ}&datasetId=${encodeURIComponent(datasetId)}&new=1`
    : `/tools/trainer?${expQ}`;
}

function evaluatedModels(analytics: ExperimentAnalytics): ModelMatrixRow[] {
  return analytics.models.filter((m) => m.coverage.completedBacktests > 0);
}

function missingAnalysis(analytics: ExperimentAnalytics): ModelMatrixRow[] {
  return evaluatedModels(analytics).filter((m) => !m.coverage.analysis);
}

/** Direct membership emptiness — recursive contents do not make a folder "non-empty" for delete UX. */
export function folderHasDirectMembers(folder: ExperimentFolder): boolean {
  const c = displayCounts(folder, "direct");
  return c.total > 0;
}

export function folderHasChildFolders(folder: ExperimentFolder, all: ExperimentFolder[]): boolean {
  if (folder.child_ids?.length) return true;
  return all.some((e) => e.parent_id === folder.id && !e.archived);
}

export function resolveExperimentMaturity(args: {
  folder: ExperimentFolder;
  analytics: ExperimentAnalytics | null;
  scopeMode?: ScopeMode;
  overviewAvailable: boolean;
}): ExperimentMaturity {
  const { folder, analytics, overviewAvailable } = args;
  if (!overviewAvailable) return "unavailable";
  if (!analytics) return "unavailable";

  const counts = displayCounts(folder, args.scopeMode === "recursive" ? "recursive" : "direct");
  const modelCount = analytics.models.length;
  const datasetCount = Math.max(counts.datasets, analytics.scope.datasets?.length ?? 0);
  const evaluated = evaluatedModels(analytics);
  const uneval = unevaluatedModels(analytics);

  if (modelCount === 0 && datasetCount === 0 && counts.runs === 0) return "empty";
  if (modelCount === 0 && datasetCount > 0) return "datasets_only";
  if (evaluated.length === 0 && (uneval.length > 0 || modelCount > 0)) return "models_unevaluated";
  if (evaluated.length >= 2) return "multi_evaluated";
  if (evaluated.length >= 1) return "evaluated";
  // Runs without datasets/models (e.g. failed training) — treat as empty-ish start, not dashboards.
  if (modelCount === 0) return "empty";
  return "models_unevaluated";
}

/** Optional guided-plan hints (T0-C3B). When labeling optimisation is an outstanding planned requirement, elevate LO. */
export type ExperimentPlanHints = {
  /** Outstanding approved requirement kinds, e.g. "labeling_optimization", "dataset_generation". */
  outstandingRequirements?: string[];
  /** Methodology selected / approved — when false, treat as independent research. */
  methodologyApproved?: boolean;
};

function wantsLabelingOptimization(plan?: ExperimentPlanHints | null): boolean {
  const reqs = plan?.outstandingRequirements ?? [];
  return reqs.some((r) => {
    const k = r.toLowerCase();
    return k === "labeling_optimization" || k === "labeling-optimizer" || k === "optimize_labels";
  });
}

export function recommendExperimentActions(args: {
  maturity: ExperimentMaturity;
  experimentId: string;
  analytics: ExperimentAnalytics | null;
  plan?: ExperimentPlanHints | null;
}): ExperimentRecommendedAction[] {
  const { maturity, experimentId, analytics, plan } = args;
  const expQ = `experiment=${encodeURIComponent(experimentId)}`;
  const loPrimary = wantsLabelingOptimization(plan);

  if (maturity === "unavailable") {
    return [{ kind: "inspect", label: "Retry inventory", path: `/tools/run-log?tab=experiments&${expQ}`, primary: true }];
  }

  if (maturity === "empty") {
    // Independent / default: Generator is the first computational step.
    // Labeling Optimizer is optional unless the approved plan explicitly requires it.
    const generate: ExperimentRecommendedAction = {
      kind: "generate",
      label: "Generate a dataset",
      path: `/tools/generator?${expQ}`,
      primary: !loPrimary,
      note: "Default first computational step. Opens Generator with this folder as research destination.",
    };
    const labeling: ExperimentRecommendedAction = {
      kind: "labeling_optimizer",
      label: "Configure Labeling Optimizer",
      path: `/tools/optimizer?${expQ}`,
      primary: loPrimary,
      note: loPrimary
        ? "Outstanding planned labeling optimisation requirement."
        : "Optional investigation — labeling parameters can also be set directly in Generator.",
    };
    return [
      loPrimary ? labeling : generate,
      loPrimary ? generate : labeling,
      {
        kind: "associate",
        label: "Associate existing research",
        path: `/tools/run-log?tab=experiments&${expQ}`,
        note: "Use Research inventory or Unassigned to link artifacts — files are not copied.",
      },
      {
        kind: "edit_objective",
        label: "Edit research objective",
        path: `#edit-identity`,
      },
    ];
  }

  if (maturity === "datasets_only") {
    const trainingIds = (analytics?.scope.datasets ?? [])
      .filter((d) => d.logical.kind === "training" && (d.logical.preferredDatasetId || d.logical.generatorRunId))
      .map((d) => d.logical);
    const logical = trainingIds.length === 1 ? trainingIds[0]! : null;
    const datasetParam = logical?.preferredDatasetId || null;
    // Trainer hydrates `datasetId` (not legacy `dataset`). Prefill only when the training dataset is unambiguous.
    const trainPath = datasetParam
      ? `/tools/trainer?${expQ}&datasetId=${encodeURIComponent(datasetParam)}&new=1`
      : logical?.generatorRunId
        ? `/tools/trainer?${expQ}&generatorRun=${encodeURIComponent(logical.generatorRunId)}&new=1`
        : `/tools/trainer?${expQ}`;
    return [
      {
        kind: "train",
        label: logical ? `Configure Trainer · ${logical.title}` : "Open Trainer",
        path: trainPath,
        primary: true,
        note: logical
          ? "Prefills a linked dataset when identity is known. Confirm scientific compatibility before starting."
          : "Select a compatible dataset in Trainer — membership alone does not prove suitability.",
      },
      { kind: "generate", label: "Generate another dataset", path: `/tools/generator?${expQ}` },
      {
        kind: "labeling_optimizer",
        label: "Configure Labeling Optimizer",
        path: `/tools/optimizer?${expQ}`,
        note: "Optional — only elevate when labeling optimisation is a planned requirement.",
      },
    ];
  }

  if (maturity === "models_unevaluated" && analytics) {
    const uneval = unevaluatedModels(analytics);
    const primary = uneval[0];
    const actions: ExperimentRecommendedAction[] = [];
    if (primary) {
      actions.push({
        kind: "backtest",
        label: `Configure backtest · ${primary.title}`,
        path: `/tools/backtester?${expQ}&${backtestModelQuery(primary, analytics)}`,
        primary: true,
        note: "Historical evaluation — not proof of profitability.",
      });
      actions.push({
        kind: "analysis",
        label: `Analyse · ${primary.title}`,
        path: `/tools/analysis?${expQ}&model=${encodeURIComponent(analysisModelParam(primary))}`,
      });
    } else {
      const testId = unambiguousDatasetId(analytics, "test");
      actions.push({
        kind: "backtest",
        label: "Configure a backtest",
        path: testId ? `/tools/backtester?${expQ}&datasetId=${encodeURIComponent(testId)}` : `/tools/backtester?${expQ}`,
        primary: true,
      });
    }
    if (uneval.length > 1) {
      actions.push({
        kind: "inspect",
        label: `${uneval.length - 1} other unevaluated model${uneval.length > 2 ? "s" : ""}`,
        path: `#models`,
        note: "Open Models to choose a specific evaluation subject.",
      });
    }
    actions.push({ kind: "train", label: "Train another model", path: trainerExperimentPath(expQ, analytics) });
    return actions;
  }

  if ((maturity === "evaluated" || maturity === "multi_evaluated") && analytics) {
    const evaluated = evaluatedModels(analytics);
    const missing = missingAnalysis(analytics);
    const actions: ExperimentRecommendedAction[] = [];

    if (maturity === "multi_evaluated") {
      actions.push({
        kind: "compare",
        label: "Compare evaluated models",
        path: `#comparisons`,
        primary: true,
        note: "Comparison requires explicit evaluation attribution — not silent max-return selection.",
      });
    }

    if (missing[0]) {
      actions.push({
        kind: "analysis",
        label: `Analyse · ${missing[0].title}`,
        path: `/tools/analysis?${expQ}&model=${encodeURIComponent(analysisModelParam(missing[0]))}`,
        primary: !actions.some((a) => a.primary),
        note: "Model has a completed backtest but no analysis in this scope.",
      });
    }

    if (evaluated[0] && !actions.some((a) => a.primary)) {
      actions.push({
        kind: "inspect",
        label: "Inspect performance",
        path: `#performance`,
        primary: true,
      });
    }

    const testId = unambiguousDatasetId(analytics, "test");
    actions.push({
      kind: "backtest",
      label: "Configure another backtest",
      path: testId ? `/tools/backtester?${expQ}&datasetId=${encodeURIComponent(testId)}` : `/tools/backtester?${expQ}`,
    });
    actions.push({ kind: "train", label: "Train another model", path: trainerExperimentPath(expQ, analytics) });
    return actions;
  }

  return [
    { kind: "generate", label: "Generate a dataset", path: `/tools/generator?${expQ}`, primary: true },
    { kind: "train", label: "Open Trainer", path: trainerExperimentPath(expQ, analytics) },
  ];
}

export function maturityLabel(m: ExperimentMaturity): string {
  switch (m) {
    case "unavailable":
      return "Inventory unavailable";
    case "empty":
      return "No research associated yet";
    case "datasets_only":
      return "Datasets ready · no trained models";
    case "models_unevaluated":
      return "Models without completed backtests";
    case "evaluated":
      return "Evaluated models available";
    case "multi_evaluated":
      return "Multiple evaluated models";
    default:
      return m;
  }
}
