/**
 * D1 Deployment Readiness, Research Profile, Evaluation Evidence & Execution-Policy Compatibility.
 *
 * Strictly distinguishes:
 *   1. Technical readiness (artifact, architecture, dimensions, chart config)
 *   2. Research evidence (provenance, validation, completed backtests, independence)
 *   3. Operational readiness (data source, timeframe, supported execution policy, scheduling, paper capital)
 *
 * Missing metadata is reported honestly as unavailable/not recorded — never fabricated.
 * Absence of independent evaluation is disclosed under Research evidence without conflating it
 * with technical incompatibility, and historical profitability is never treated as a requirement.
 */
import type {
  DeployCapabilities,
  DeployPreflight,
  InternalModel,
  ReviewDataset,
  ReviewModel,
  ReviewRun,
} from "@/lib/api";
import {
  POSITION_POLICY_MULTIPLE,
  POSITION_POLICY_SINGLE,
  resolveRecordedPositionPolicy,
  type ResolvedPositionPolicy,
} from "@/features/backtest/positionPolicy";
import { modelName as formatReviewModelName } from "@/features/review/lib/naming";
import { TIMEFRAMES, libraryLabel, type Check } from "./shared";

export type ReadinessState =
  | "ready"
  | "requires_configuration"
  | "warning"
  | "unsupported"
  | "unavailable";

export interface ReadinessItem {
  label: string;
  state: ReadinessState;
  detail: string;
}

export interface ReadinessDimension {
  id: "technical" | "research" | "operational";
  title: string;
  state: ReadinessState;
  summary: string;
  items: ReadinessItem[];
}

export interface EvaluationEvidenceSummary {
  status: "independent" | "exploratory" | "none" | "unknown";
  label: string;
  explanation: string;
  completedCount: number;
  independentCount: number;
  exploratoryCount: number;
}

export interface BacktestEvidenceRow {
  runId: string;
  title: string;
  createdAt: number;
  periodLabel: string;
  assets: string;
  returnPct: number | null;
  maxDrawdownPct: number | null;
  precisionPct: number | null;
  trades: number | null;
  benchmarkReturnPct: number | null;
  executionPolicy: ResolvedPositionPolicy;
  policySupportedByDeploy: boolean | null;
  evaluationClass: "independent_test" | "exploratory" | "blocked" | null;
  evaluationClassLabel: string;
  methodologyId: string | null;
  methodologyLabel: string;
  threshold: number | null;
  thresholdLocked: boolean;
  href: string;
}

export interface ExecutionPolicyAssessment {
  supportedInDeploy: readonly { label: string; detail: string }[];
  unsupportedInDeploy: readonly { label: string; detail: string }[];
  selectedBacktestParity: "compatible" | "incompatible" | "legacy" | "not_selected" | "unknown";
  parityHeadline: string;
  parityDetail: string;
  requiresAcknowledgement: boolean;
}

export interface ModelResearchProfile {
  title: string;
  sourceLabel: string;
  architecture: string | null;
  trainingDatasetTitle: string | null;
  trainingDatasetHref: string | null;
  trainingRunHref: string | null;
  improveHref: string | null;
  backtestHref: string | null;
  experimentNames: string[];
  assets: string | null;
  timeframeLabel: string | null;
  chartHistory: string | null;
  imageDimensions: string | null;
  tpSlLabel: string | null;
  horizonLabel: string | null;
  trainingMethodologyLabel: string | null;
  checkpointLabel: string | null;
  selectionMetricLabel: string | null;
  validationMetrics: { label: string; value: string }[];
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

export function formatSelectionMetric(raw: string | null | undefined): string | null {
  const key = (raw ?? "").trim();
  if (!key) return null;
  return SELECTION_METRIC_LABELS[key] ?? key.replace(/_/g, " ");
}

export function formatTrainingMethodology(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw === "ml") return "ML Training (statistical checkpoint selection)";
  if (raw === "economic") return "Economic Training (ASV/VTR checkpoint selection)";
  return raw;
}

export function formatBacktestMethodologyLabel(id: string | null | undefined): string {
  if (!id) return "Not recorded";
  if (id === "price_sim_v2") return "Price simulation (v2)";
  if (id === "label_payoff_v1") return "Label payoff (v1 legacy)";
  return id.replace(/_/g, " ");
}

export function formatEvaluationClassLabel(
  cls: "independent_test" | "exploratory" | "blocked" | null | undefined,
): string {
  if (cls === "independent_test") return "Independent test";
  if (cls === "exploratory") return "Exploratory";
  if (cls === "blocked") return "Blocked";
  return "Unclassified";
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function readBenchmarkReturn(run: ReviewRun): number | null {
  const details = run.details ?? {};
  const candidates = [
    details.benchmark_return_pct,
    details.spy_return_pct,
    details.buy_and_hold_return_pct,
    (details.benchmarks as Record<string, unknown> | undefined)?.spy_return_pct,
    (details.benchmarks as Record<string, unknown> | undefined)?.underlying_return_pct,
  ];
  for (const c of candidates) {
    const n = finiteNum(c);
    if (n != null) return n;
  }
  return null;
}

export function buildBacktestEvidenceRows(runs: ReviewRun[]): BacktestEvidenceRow[] {
  return [...runs]
    .sort((a, b) => b.created_at - a.created_at)
    .map((r) => {
      const bt = r.backtest;
      const perf = bt?.performance;
      const meth = bt?.methodology;
      const policy = resolveRecordedPositionPolicy({
        config: bt?.assumptions as Record<string, unknown> | undefined,
        methodology: meth
          ? {
              id: meth.id,
              engine_version: meth.engine_version ?? undefined,
              position_policy: meth.position_policy ?? null,
            }
          : null,
      });
      const cls = meth?.evaluation_class ?? null;
      const when = new Date(r.created_at * 1000).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
      const periodStart = bt?.period?.start ? String(bt.period.start).slice(0, 10) : null;
      const periodEnd = bt?.period?.end ? String(bt.period.end).slice(0, 10) : null;
      const precisionRaw = finiteNum(bt?.classification?.precision);
      const legacyPrecision = finiteNum(perf?.label_precision_pct);
      const precisionPct = precisionRaw != null ? precisionRaw * 100 : legacyPrecision;
      const rawDd = finiteNum(perf?.max_drawdown_pct);
      const maxDrawdownPct = rawDd != null ? -Math.abs(rawDd) : null;
      const policySupportedByDeploy =
        policy.policy === POSITION_POLICY_SINGLE || policy.policy === POSITION_POLICY_MULTIPLE
          ? true
          : null;
      return {
        runId: r.id,
        title: r.display_name || r.auto_name || `${bt?.symbol ?? "Backtest"} · ${when}`,
        createdAt: r.created_at,
        periodLabel: periodStart && periodEnd ? `${periodStart} → ${periodEnd}` : "Not recorded",
        assets: bt?.symbol || "Not recorded",
        returnPct: finiteNum(perf?.return_pct),
        maxDrawdownPct,
        precisionPct,
        trades: finiteNum(perf?.trades),
        benchmarkReturnPct: readBenchmarkReturn(r),
        executionPolicy: policy,
        policySupportedByDeploy,
        evaluationClass: cls,
        evaluationClassLabel: formatEvaluationClassLabel(cls),
        methodologyId: meth?.id ?? null,
        methodologyLabel: formatBacktestMethodologyLabel(meth?.id),
        threshold: finiteNum(bt?.assumptions?.confidence_threshold),
        thresholdLocked: meth?.threshold_source === "validation_locked",
        href: `/tools/backtester/runs/${encodeURIComponent(r.id)}`,
      };
    });
}

export function summarizeEvaluationEvidence(
  modelSource: "library" | "upload",
  selectedModel: InternalModel | null,
  rows: BacktestEvidenceRow[],
): EvaluationEvidenceSummary {
  if (modelSource === "upload") {
    return {
      status: "unknown",
      label: "Provenance unavailable",
      explanation:
        "A locally uploaded .keras file carries no recorded training or backtest history in Convolve. Evaluation status cannot be established.",
      completedCount: 0,
      independentCount: 0,
      exploratoryCount: 0,
    };
  }
  if (!selectedModel) {
    return {
      status: "unknown",
      label: "No model selected",
      explanation: "Select a model from the research library to inspect its recorded backtests.",
      completedCount: 0,
      independentCount: 0,
      exploratoryCount: 0,
    };
  }
  const independentCount = rows.filter((r) => r.evaluationClass === "independent_test").length;
  const exploratoryCount = rows.filter((r) => r.evaluationClass === "exploratory").length;
  if (rows.length === 0) {
    return {
      status: "none",
      label: "No completed backtests",
      explanation:
        "Training completion alone is not independent economic evaluation. No completed backtest is recorded for this exact model.",
      completedCount: 0,
      independentCount: 0,
      exploratoryCount: 0,
    };
  }
  if (independentCount > 0) {
    return {
      status: "independent",
      label: "Independently evaluated",
      explanation: `${independentCount} completed independent test backtest${independentCount === 1 ? "" : "s"} recorded for this exact model. Inspect the selected evaluation before deploying.`,
      completedCount: rows.length,
      independentCount,
      exploratoryCount,
    };
  }
  return {
    status: "exploratory",
    label: "Exploratory evaluations only",
    explanation: `${rows.length} completed backtest${rows.length === 1 ? "" : "s"} recorded, but none classified as an independent test. Exploratory results do not establish out-of-sample performance.`,
    completedCount: rows.length,
    independentCount: 0,
    exploratoryCount,
  };
}

export function buildModelResearchProfile(params: {
  selectedModel: InternalModel;
  reviewModel: ReviewModel | null;
  datasets: ReviewDataset[];
  experimentNames: string[];
  chartSpan: { unit: string; count: number } | null;
}): ModelResearchProfile {
  const { selectedModel, reviewModel, datasets, experimentNames, chartSpan } = params;
  const title = reviewModel ? formatReviewModelName(reviewModel).title : libraryLabel(selectedModel);
  const tfEntry = TIMEFRAMES.find((t) => t.value === (selectedModel.timeframe ?? reviewModel?.timeframe));
  const tp = selectedModel.take_profit_fraction ?? reviewModel?.take_profit_fraction;
  const sl = selectedModel.stop_loss_fraction ?? reviewModel?.stop_loss_fraction;
  const horizon = selectedModel.horizon_bars ?? reviewModel?.horizon_bars;
  const imgDim = selectedModel.image_dimension ?? reviewModel?.image_dimension;
  const datasetId = reviewModel?.dataset_id ?? selectedModel.dataset_id ?? null;
  const matchedDataset = datasetId
    ? datasets.find((d) => d.dataset_id === datasetId || d.id === datasetId || d.generator_run_id === reviewModel?.generator_run_id) ?? null
    : reviewModel?.generator_run_id
      ? datasets.find((d) => d.generator_run_id === reviewModel.generator_run_id) ?? null
      : null;

  const trainingRunId = selectedModel.training_run_id ?? reviewModel?.training_run_id ?? null;
  const metrics = reviewModel?.metrics ?? selectedModel.metrics ?? null;
  const validationMetrics: { label: string; value: string }[] = [];
  const pctMetric = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : null);
  const rawMetric = (v: number | null | undefined, digits = 4) => (v != null && Number.isFinite(v) ? v.toFixed(digits) : null);

  if (metrics) {
    const acc = pctMetric(metrics.val_accuracy);
    if (acc) validationMetrics.push({ label: "Validation accuracy", value: acc });
    const prec = pctMetric(metrics.val_precision);
    if (prec) validationMetrics.push({ label: "Validation precision", value: prec });
    const prAuc = pctMetric(metrics.val_pr_auc);
    if (prAuc) validationMetrics.push({ label: "Validation PR-AUC", value: prAuc });
    const rocAuc = pctMetric(metrics.val_auc);
    if (rocAuc) validationMetrics.push({ label: "Validation ROC-AUC", value: rocAuc });
    const loss = rawMetric(metrics.val_loss);
    if (loss) validationMetrics.push({ label: "Validation loss", value: loss });
    const asv = rawMetric((metrics as Record<string, number | null | undefined>).val_asv, 3);
    if (asv) validationMetrics.push({ label: "Annualised Signal Value (ASV)", value: asv });
    const vtr = rawMetric((metrics as Record<string, number | null | undefined>).val_vtr, 3);
    if (vtr) validationMetrics.push({ label: "Validation Trading Return (VTR)", value: vtr });
  }

  const bestEpoch = (metrics as Record<string, number | null | undefined> | null)?.best_epoch ?? null;
  const epochsTrained = metrics?.epochs_trained ?? null;
  const checkpointLabel =
    bestEpoch != null && epochsTrained != null
      ? `Epoch ${bestEpoch} of ${epochsTrained}`
      : epochsTrained != null
        ? `${epochsTrained} epochs trained`
        : null;

  return {
    title,
    sourceLabel:
      selectedModel.kind === "trained"
        ? reviewModel?.improve
          ? "Improved model (trained in Convolve)"
          : "Trained in Convolve"
        : "Uploaded library model",
    architecture: reviewModel?.training?.architecture ?? null,
    trainingDatasetTitle: matchedDataset
      ? matchedDataset.display_name || matchedDataset.auto_name || matchedDataset.name || "Recorded dataset"
      : datasetId
        ? "Recorded dataset"
        : null,
    trainingDatasetHref: matchedDataset?.generator_run_id
      ? `/tools/generator/runs/${encodeURIComponent(matchedDataset.generator_run_id)}`
      : "/tools/run-log?tab=datasets",
    trainingRunHref: trainingRunId ? `/tools/trainer/sessions/${encodeURIComponent(trainingRunId)}` : null,
    improveHref: trainingRunId
      ? `/tools/improve?model=${encodeURIComponent(`trained:${trainingRunId}`)}`
      : `/tools/improve?modelId=${encodeURIComponent(selectedModel.model_id)}`,
    backtestHref: trainingRunId
      ? `/tools/backtester?modelRunId=${encodeURIComponent(trainingRunId)}`
      : `/tools/backtester?modelId=${encodeURIComponent(selectedModel.model_id)}`,
    experimentNames,
    assets: selectedModel.symbols || reviewModel?.symbols || null,
    timeframeLabel: tfEntry ? tfEntry.label : selectedModel.timeframe || reviewModel?.timeframe || null,
    chartHistory: chartSpan ? `${chartSpan.count} ${chartSpan.unit}` : null,
    imageDimensions: imgDim ? `${imgDim} × ${imgDim} px` : null,
    tpSlLabel:
      tp != null && tp > 0 && sl != null && sl > 0
        ? `TP +${+(tp * 100).toFixed(2)}% · SL −${+(sl * 100).toFixed(2)}%`
        : null,
    horizonLabel: horizon != null && horizon > 0 ? `${horizon} bars` : null,
    trainingMethodologyLabel: formatTrainingMethodology(reviewModel?.training_methodology),
    checkpointLabel,
    selectionMetricLabel: formatSelectionMetric(reviewModel?.selection_metric ?? reviewModel?.training?.selection_metric),
    validationMetrics,
  };
}

export const DEPLOY_SUPPORTED_POLICIES = [
  {
    label: "Single position per asset",
    detail: "At most one open or pending long lot per bot. A BUY signal while a position is already active is recorded and skipped.",
  },
  {
    label: "Multiple positions per asset (BT-05 parity)",
    detail: "Distinct qualifying signals open independently managed long lots with separate entry, TP, SL, and holding horizons, subject to concurrency and exposure caps.",
  },
  {
    label: "Previous-close equity sizing & cash-backed limits",
    detail: "Sizes each new lot from previous-close portfolio equity (never silently resized), enforcing cash availability, capital reservation, and max gross exposure <= 100%.",
  },
  {
    label: "Next-bar open entry, SL-first exits & per-side costs",
    detail: "Signal forms at completed bar close; fills at next completed bar open with adverse slippage; per-lot TP/SL anchored to raw open; per-side commission.",
  },
] as const;

export const DEPLOY_UNSUPPORTED_POLICIES = [
  {
    label: "Multi-asset single bot",
    detail: "Each paper bot currently executes on one ticker symbol per deployment.",
  },
  {
    label: "Drawdown-halt & max-trades-per-day circuit breakers",
    detail: "Backtester drawdown halts and daily trade caps are not yet enforced automatically in Deploy.",
  },
] as const;

export function assessExecutionPolicyCompatibility(
  selectedBacktest: BacktestEvidenceRow | null,
  selectedPositionPolicy: "single_position_per_symbol" | "multiple_positions_per_symbol" = "single_position_per_symbol",
): ExecutionPolicyAssessment {
  const policyLabel =
    selectedPositionPolicy === "multiple_positions_per_symbol"
      ? "Multiple positions per asset"
      : "Single position per asset";

  if (!selectedBacktest) {
    return {
      supportedInDeploy: DEPLOY_SUPPORTED_POLICIES,
      unsupportedInDeploy: DEPLOY_UNSUPPORTED_POLICIES,
      selectedBacktestParity: "not_selected",
      parityHeadline: policyLabel,
      parityDetail:
        `No informing backtest is selected. Paper trading will run under Deploy's ${policyLabel.toLowerCase()} policy (engine v2).`,
      requiresAcknowledgement: false,
    };
  }
  if (selectedBacktest.methodologyId === "label_payoff_v1") {
    return {
      supportedInDeploy: DEPLOY_SUPPORTED_POLICIES,
      unsupportedInDeploy: DEPLOY_UNSUPPORTED_POLICIES,
      selectedBacktestParity: "legacy",
      parityHeadline: "Legacy evaluation methodology",
      parityDetail:
        "The selected backtest used legacy label-payoff estimation rather than next-bar price simulation. Paper trading executes on real completed OHLC bars with next-open fills.",
      requiresAcknowledgement: false,
    };
  }
  const btPol = selectedBacktest.executionPolicy.policy;
  if (btPol === POSITION_POLICY_SINGLE || btPol === POSITION_POLICY_MULTIPLE) {
    if (btPol === selectedPositionPolicy) {
      return {
        supportedInDeploy: DEPLOY_SUPPORTED_POLICIES,
        unsupportedInDeploy: DEPLOY_UNSUPPORTED_POLICIES,
        selectedBacktestParity: "compatible",
        parityHeadline: `Compatible — ${policyLabel.toLowerCase()}`,
        parityDetail:
          `The selected backtest and Deploy both run ${policyLabel.toLowerCase()} with previous-close equity sizing, next-bar open entry, independent per-lot TP/SL, and SL-first ambiguity handling.`,
        requiresAcknowledgement: false,
      };
    }
    return {
      supportedInDeploy: DEPLOY_SUPPORTED_POLICIES,
      unsupportedInDeploy: DEPLOY_UNSUPPORTED_POLICIES,
      selectedBacktestParity: "incompatible",
      parityHeadline: `Execution policy differs — backtest used ${btPol === POSITION_POLICY_MULTIPLE ? "multiple positions" : "single position"}`,
      parityDetail:
        `The selected informing backtest used ${btPol === POSITION_POLICY_MULTIPLE ? "multiple positions per asset" : "single position per asset"}, while Deploy is currently set to ${policyLabel.toLowerCase()}. Match the backtest policy or explicitly confirm this deliberate difference.`,
      requiresAcknowledgement: true,
    };
  }
  return {
    supportedInDeploy: DEPLOY_SUPPORTED_POLICIES,
    unsupportedInDeploy: DEPLOY_UNSUPPORTED_POLICIES,
    selectedBacktestParity: "unknown",
    parityHeadline: "Backtest policy not recorded",
    parityDetail:
      `The selected backtest did not record an explicit execution policy. Paper trading will run under ${policyLabel.toLowerCase()}.`,
    requiresAcknowledgement: false,
  };
}

function worstState(states: ReadinessState[]): ReadinessState {
  if (states.includes("unsupported")) return "unsupported";
  if (states.includes("requires_configuration")) return "requires_configuration";
  if (states.includes("warning")) return "warning";
  if (states.includes("unavailable")) return "unavailable";
  return "ready";
}

export function assessDeploymentReadiness(params: {
  modelSource: "library" | "upload";
  selectedModel: InternalModel | null;
  reviewModel: ReviewModel | null;
  modelFile: File | null;
  chartSpan: { unit: string; count: number } | null;
  chartSpanSource: "provenance" | "manual" | "missing";
  chartType: "candlestick" | "line";
  preflight: DeployPreflight | null;
  checks: Check[];
  evidence: EvaluationEvidenceSummary;
  policyAssessment: ExecutionPolicyAssessment;
  capabilities: DeployCapabilities | null;
  symbol: string;
  timeframe: string;
  imgSize: number;
  capitalValid: boolean;
  capitalWithinWallet: boolean;
  acknowledgePolicyMismatch: boolean;
}): ReadinessDimension[] {
  const {
    modelSource,
    selectedModel,
    reviewModel,
    modelFile,
    chartSpan,
    chartSpanSource,
    chartType,
    preflight,
    checks,
    evidence,
    policyAssessment,
    capabilities,
    symbol,
    timeframe,
    imgSize,
    capitalValid,
    capitalWithinWallet,
    acknowledgePolicyMismatch,
  } = params;

  const hasModel = modelSource === "library" ? Boolean(selectedModel) : Boolean(modelFile);
  const symbolClean = symbol.trim().toUpperCase();
  const multiSymbolEntered = /[\s,;]/.test(symbolClean);
  const modelWarnChecks = checks.filter((c) => c.state === "warn");
  const specConflicts = preflight?.model_input?.conflicts ?? [];

  // 1. Technical readiness
  const technicalItems: ReadinessItem[] = [
    hasModel
      ? {
          label: "Model artifact",
          state: "ready",
          detail:
            modelSource === "library"
              ? "Available in your Convolve library."
              : `Local file selected (${modelFile?.name}).`,
        }
      : {
          label: "Model artifact",
          state: "requires_configuration",
          detail: "Select a model from the library or provide a .keras file.",
        },
    {
      label: "Input dimensions",
      state:
        !hasModel
          ? "requires_configuration"
          : modelSource === "upload"
            ? "warning"
            : selectedModel?.image_dimension
              ? selectedModel.image_dimension === imgSize
                ? "ready"
                : "warning"
              : "unavailable",
      detail:
        !hasModel
          ? "Waiting for model selection."
          : modelSource === "upload"
            ? `Configured as ${imgSize} × ${imgSize} px (verify against your uploaded model's input layer).`
            : selectedModel?.image_dimension
              ? selectedModel.image_dimension === imgSize
                ? `${imgSize} × ${imgSize} px matches trained input size.`
                : `Trained on ${selectedModel.image_dimension} px, currently set to ${imgSize} px.`
              : "Input dimension was not recorded on this model.",
    },
    {
      label: "Chart input specification",
      state:
        !hasModel
          ? "requires_configuration"
          : !chartSpan || chartSpanSource === "missing"
            ? "requires_configuration"
            : specConflicts.length > 0 || modelWarnChecks.length > 0 || chartSpanSource === "manual"
              ? "warning"
              : "ready",
      detail:
        !hasModel
          ? "Waiting for model selection."
          : !chartSpan || chartSpanSource === "missing"
            ? "Your model's original chart history could not be established. Specify the chart lookback window explicitly."
            : specConflicts.length > 0
              ? specConflicts[0]
              : modelWarnChecks.length > 0
                ? `${modelWarnChecks.length} deployment setting${modelWarnChecks.length === 1 ? "" : "s"} differ from trained metadata.`
                : chartSpanSource === "manual"
                  ? `${chartType === "line" ? "Line" : "Candlestick"} · ${chartSpan.count} ${chartSpan.unit} (manually configured — not verified by training provenance).`
                  : `${chartType === "line" ? "Line" : "Candlestick"} · ${chartSpan.count} ${chartSpan.unit} verified from model provenance.`,
    },
  ];
  const technicalState = worstState(technicalItems.map((i) => i.state));

  // 2. Research evidence
  const hasValidation = Boolean(
    reviewModel?.metrics &&
      (reviewModel.metrics.val_loss != null ||
        reviewModel.metrics.val_accuracy != null ||
        reviewModel.metrics.val_pr_auc != null),
  );
  const researchItems: ReadinessItem[] = [
    {
      label: "Training provenance",
      state:
        !hasModel
          ? "requires_configuration"
          : modelSource === "upload"
            ? "unavailable"
            : selectedModel?.kind === "trained"
              ? "ready"
              : "unavailable",
      detail:
        !hasModel
          ? "Select a model to inspect provenance."
          : modelSource === "upload"
            ? "Local .keras upload carries no recorded training lineage."
            : selectedModel?.kind === "trained"
              ? "Linked to its Convolve training run and dataset provenance."
              : "Uploaded library model; training provenance is not recorded.",
    },
    {
      label: "Validation metrics",
      state: !hasModel ? "requires_configuration" : hasValidation ? "ready" : "unavailable",
      detail: !hasModel
        ? "Waiting for model selection."
        : hasValidation
          ? "Validation-set checkpoint metrics are recorded."
          : "No validation metrics recorded for this model.",
    },
    {
      label: "Historical evaluation",
      state:
        !hasModel
          ? "requires_configuration"
          : evidence.status === "independent"
            ? "ready"
            : evidence.status === "unknown"
              ? "unavailable"
              : "warning",
      detail: evidence.explanation,
    },
  ];
  const researchState = worstState(researchItems.map((i) => i.state));

  // 3. Operational readiness
  const supportedTimeframe = (capabilities?.supported_timeframes ?? ["1d", "1wk", "1mo"]).includes(timeframe);
  const inst = preflight?.instrument ?? null;
  const opData = preflight?.operational_data ?? null;

  const instrumentCalendarState: ReadinessState = !symbolClean
    ? "requires_configuration"
    : multiSymbolEntered || !supportedTimeframe
      ? "unsupported"
      : inst?.resolution_status === "unsupported_calendar"
        ? "unsupported"
        : inst?.resolution_status === "unresolved"
          ? "warning"
          : inst?.resolution_status === "resolved"
            ? "ready"
            : "unavailable";

  const instrumentCalendarDetail = !symbolClean
    ? "Enter one market ticker symbol."
    : multiSymbolEntered
      ? "Deploy currently supports one ticker symbol per paper bot."
      : !supportedTimeframe
        ? `Timeframe ${timeframe} is not supported by scheduled paper execution.`
        : inst?.resolution_status === "resolved"
          ? `${inst.symbol} · ${inst.exchange_name ?? inst.exchange_code} (${inst.exchange_timezone}) · ${TIMEFRAMES.find((t) => t.value === timeframe)?.label ?? timeframe} completed bars.`
          : inst?.resolution_status === "unsupported_calendar"
            ? "This exchange is not yet supported for scheduled operation."
            : inst?.resolution_status === "unresolved"
              ? inst.note || "Exchange and timezone could not be verified for this symbol."
              : `${symbolClean} on ${TIMEFRAMES.find((t) => t.value === timeframe)?.label ?? timeframe} bars (exchange calendar unchecked — verify before deploying).`;

  const operationalItems: ReadinessItem[] = [
    {
      label: "Instrument & exchange calendar",
      state: instrumentCalendarState,
      detail: instrumentCalendarDetail,
    },
    {
      label: "Execution policy",
      state:
        policyAssessment.selectedBacktestParity === "incompatible"
          ? acknowledgePolicyMismatch
            ? "warning"
            : "unsupported"
          : policyAssessment.selectedBacktestParity === "legacy" || policyAssessment.selectedBacktestParity === "unknown"
            ? "warning"
            : "ready",
      detail: policyAssessment.parityDetail,
    },
    {
      label: "Market data & scheduling",
      state:
        capabilities == null
          ? "unavailable"
          : capabilities.live_deploy_enabled && capabilities.scheduled_bots_enabled
            ? "ready"
            : "warning",
      detail:
        capabilities == null
          ? "Runtime execution status could not be read from the server."
          : opData?.expected_completed_session
            ? `${opData.provider.display_name} · ${opData.freshness_note}${
                opData.latest_known_completed_session
                  ? ` Latest cached session: ${opData.latest_known_completed_session}.`
                  : ""
              }`
            : capabilities.live_deploy_enabled && capabilities.scheduled_bots_enabled
              ? `Scheduled paper execution is enabled (${capabilities.market_data_provider?.display_name ?? capabilities.data_source}).`
              : "Paper bot creation is available, but automated scheduled execution is currently disabled in this environment.",
    },
    {
      label: "Paper portfolio allocation",
      state: !capitalValid ? "requires_configuration" : !capitalWithinWallet ? "unsupported" : "ready",
      detail: !capitalValid
        ? "Enter positive starting paper capital and a valid position size (0–100%)."
        : !capitalWithinWallet
          ? "Starting capital exceeds your available simulated paper wallet."
          : "Simulated paper capital only — no brokerage account or real funds.",
    },
  ];
  const operationalState = worstState(operationalItems.map((i) => i.state));

  const summarize = (s: ReadinessState, dim: "technical" | "research" | "operational"): string => {
    if (s === "ready") {
      if (dim === "technical") return "Model artifact and chart parameters are ready.";
      if (dim === "research") return "Provenance and independent evaluation are recorded.";
      return "Supported single-position paper execution and schedule are ready.";
    }
    if (s === "requires_configuration") return "Required configuration is incomplete.";
    if (s === "unsupported") {
      return dim === "operational"
        ? "An unsupported execution policy or scope conflict must be resolved."
        : "Unsupported deployment configuration.";
    }
    if (s === "unavailable") return "Recorded metadata or runtime status is unavailable.";
    return dim === "research"
      ? "Technically deployable for paper trading, but independent evaluation is missing."
      : "Review warnings before confirming deployment.";
  };

  return [
    { id: "technical", title: "Technical readiness", state: technicalState, summary: summarize(technicalState, "technical"), items: technicalItems },
    { id: "research", title: "Research evidence", state: researchState, summary: summarize(researchState, "research"), items: researchItems },
    { id: "operational", title: "Operational readiness", state: operationalState, summary: summarize(operationalState, "operational"), items: operationalItems },
  ];
}
