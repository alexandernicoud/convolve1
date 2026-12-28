/**
 * Evidence-supported observations for one recorded result.
 * A mechanically available route is not an observation.
 * No quality score, readiness percentage, or profitability probability is computed here.
 *
 * Accuracy is quoted with a confusion matrix only when it matches
 * (true positives + true negatives) / n within 0.001. That tolerance checks
 * consistency. It is not a quality cutoff. A larger difference withholds the
 * accuracy sentence instead of choosing the more favourable number.
 */
import type { PartitionMetrics, TrainingSession } from "@/lib/api";
import { periodFacts } from "./guidance/logic";

export type ObservationBasis = "recorded" | "derived" | "limitation";

export type EvidenceValue = { label: string; value: string };

export type ScientificObservation = {
  id: string;
  assetId: string;
  instrument: "train" | "generate" | "define" | "analyse" | "evaluate" | "improve" | "deploy";
  basis: ObservationBasis;
  headline: string;
  interpretation: string;
  limitation: string | null;
  evidence: EvidenceValue[];
  scope: string;
  checkpoint: string | null;
  methodology: string | null;
  action: { label: string; to: string } | null;
};

const AGREE = 0.001;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function pct(fraction: number, digits = 1): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}

function signedPct(fraction: number): string {
  const sign = fraction > 0 ? "+" : fraction < 0 ? "−" : "";
  return `${sign}${Math.abs(fraction * 100).toFixed(1)}%`;
}

function signedPp(points: number): string {
  const sign = points > 0 ? "+" : points < 0 ? "−" : "";
  return `${sign}${Math.abs(points).toFixed(1)} percentage points`;
}

function agrees(left: number, right: number): boolean {
  return Math.abs(left - right) <= AGREE;
}

function source(assetId: string): EvidenceValue {
  return { label: "Source", value: assetId };
}

export function observeClassification(input: {
  assetId: string;
  scope: "validation" | "test";
  threshold: number | null;
  matrix: { tn: number; fp: number; fn: number; tp: number } | null;
  accuracy: number | null;
  balancedAccuracy: number | null;
  precision: number | null;
  recall: number | null;
  rocAuc: number | null;
  labelCounts: { negative: number; positive: number } | null;
  baselineAccuracy: number | null;
  checkpoint: string | null;
  scoresRecorded: boolean;
  inspectHref: string;
}): ScientificObservation | null {
  const matrix = input.matrix;
  if (!matrix) return null;
  const { tn, fp, fn, tp } = matrix;
  if (![tn, fp, fn, tp].every((count) => finite(count) && count >= 0)) return null;
  const predictedPositive = tp + fp;
  const predictedNegative = tn + fn;
  const labeledPositive = tp + fn;
  const labeledNegative = tn + fp;
  const total = predictedPositive + predictedNegative;
  if (total <= 0) return null;
  const scopeName = input.scope === "validation" ? "validation" : "test";
  const countsDisagree = input.labelCounts != null
    && (input.labelCounts.negative !== labeledNegative || input.labelCounts.positive !== labeledPositive);
  const matrixAccuracy = (tp + tn) / total;
  const accuracyMatches = input.accuracy != null && agrees(input.accuracy, matrixAccuracy);
  const evidence: EvidenceValue[] = [
    source(input.assetId),
    { label: "TN", value: String(tn) },
    { label: "FP", value: String(fp) },
    { label: "FN", value: String(fn) },
    { label: "TP", value: String(tp) },
  ];
  if (input.threshold != null) evidence.push({ label: "Threshold", value: String(input.threshold) });
  if (accuracyMatches && input.accuracy != null) evidence.push({ label: "Accuracy", value: pct(input.accuracy) });
  if (input.balancedAccuracy != null) evidence.push({ label: "Balanced accuracy", value: pct(input.balancedAccuracy) });
  if (input.rocAuc != null) evidence.push({ label: "ROC-AUC", value: input.rocAuc.toFixed(3) });
  const thresholdSentence = input.threshold != null
    ? `No positive prediction was recorded at the recorded threshold ${input.threshold}.`
    : "No positive prediction was recorded. The classification threshold for this matrix was not recorded, so another threshold is not used.";
  const scoreSentence = input.scoresRecorded
    ? "The evaluation page includes this matrix and the recorded prediction scores."
    : "The evaluation page includes this matrix.";
  const accuracyLimitation = input.accuracy != null && !accuracyMatches
    ? "The recorded accuracy does not match this matrix, so it is not quoted with these counts."
    : null;
  const countLimitation = countsDisagree
    ? "The recorded class counts do not match this matrix, so the class share is taken from the matrix alone."
    : null;

  if (predictedPositive === 0 && predictedNegative > 0) {
    const prevalence = labeledNegative / total;
    const prevalenceSentence = accuracyMatches && input.accuracy != null && agrees(input.accuracy, prevalence)
      ? `The reported accuracy ${pct(input.accuracy)} equals the share of labeled negatives.`
      : null;
    const missed = labeledPositive > 0 ? `None of the ${labeledPositive.toLocaleString("en-US")} labeled positives were identified.` : null;
    return {
      id: "classification-all-negative",
      assetId: input.assetId,
      instrument: "train",
      basis: "derived",
      headline: `All ${scopeName} examples were classified as negative.`,
      interpretation: [thresholdSentence, missed, "Precision is undefined because no positive prediction was recorded. It is not given a percentage.", prevalenceSentence, scoreSentence].filter(Boolean).join(" "),
      limitation: [accuracyLimitation, countLimitation, "This describes the recorded classifications at one evaluation. It does not establish that the model learned nothing, and it does not establish that another threshold would change the result."].filter(Boolean).join(" "),
      evidence,
      scope: `Recorded ${scopeName} evaluation`,
      checkpoint: input.checkpoint,
      methodology: "Confusion matrix, rows true and columns predicted",
      action: { label: "Inspect the recorded classifications", to: input.inspectHref },
    };
  }

  if (predictedNegative === 0 && predictedPositive > 0) {
    const precision = tp / predictedPositive;
    const storedAgrees = input.precision == null || agrees(input.precision, precision);
    return {
      id: "classification-all-positive",
      assetId: input.assetId,
      instrument: "train",
      basis: "derived",
      headline: `All ${scopeName} examples were classified as positive.`,
      interpretation: [
        input.threshold != null
          ? `Every example received a positive classification at the recorded threshold ${input.threshold}.`
          : "Every example received a positive classification. The classification threshold for this matrix was not recorded.",
        "This is the opposite of a matrix with no positive predictions.",
        storedAgrees ? `Precision is ${pct(precision)} because ${tp.toLocaleString("en-US")} of ${predictedPositive.toLocaleString("en-US")} positive predictions match a labeled positive.` : "The recorded precision does not match this matrix, so it is not quoted.",
        scoreSentence,
      ].join(" "),
      limitation: [accuracyLimitation, countLimitation, "Classifying every example as positive is not evidence of a trading rule."].filter(Boolean).join(" "),
      evidence,
      scope: `Recorded ${scopeName} evaluation`,
      checkpoint: input.checkpoint,
      methodology: "Confusion matrix, rows true and columns predicted",
      action: { label: "Inspect the recorded classifications", to: input.inspectHref },
    };
  }

  if (tp === 0 && fp > 0) {
    return {
      id: "classification-no-true-positive",
      assetId: input.assetId,
      instrument: "train",
      basis: "derived",
      headline: `No labeled positive was identified in the recorded ${scopeName} evaluation.`,
      interpretation: `Precision is 0% because all ${fp.toLocaleString("en-US")} positive predictions are false positives. Recall is 0% because none of the labeled positives were predicted positive. ${scoreSentence}`,
      limitation: "A precision of 0% here is the recorded ratio, not an undefined value. It does not establish profitability.",
      evidence,
      scope: `Recorded ${scopeName} evaluation`,
      checkpoint: input.checkpoint,
      methodology: "Confusion matrix, rows true and columns predicted",
      action: { label: "Inspect the recorded classifications", to: input.inspectHref },
    };
  }

  const majority = Math.max(labeledNegative, labeledPositive) / total;
  const baselineAgrees = input.baselineAccuracy == null || agrees(input.baselineAccuracy, majority);
  if (accuracyMatches && input.accuracy != null && input.accuracy <= majority + AGREE) {
    return {
      id: "classification-majority",
      assetId: input.assetId,
      instrument: "train",
      basis: "derived",
      headline: `Recorded ${scopeName} accuracy does not exceed the majority-class share.`,
      interpretation: `Accuracy is ${pct(input.accuracy)}. The larger class is ${pct(majority)} of the ${total.toLocaleString("en-US")} ${scopeName} examples. Matching that share does not mean the predictions match the majority class.`,
      limitation: baselineAgrees ? null : "A recorded baseline does not match the class share of this matrix, so the comparison uses the matrix.",
      evidence,
      scope: `Recorded ${scopeName} evaluation`,
      checkpoint: input.checkpoint,
      methodology: "Accuracy compared with the larger class share on the same matrix",
      action: { label: "Inspect the recorded classifications", to: input.inspectHref },
    };
  }
  return null;
}

const CRITERION_LABEL: Record<string, string> = {
  val_precision: "Precision",
  val_accuracy: "Accuracy",
  val_f1: "F1",
  val_auc: "ROC-AUC",
  val_roc_auc: "ROC-AUC",
  val_pr_auc: "PR-AUC",
  val_loss: "Validation loss",
  val_asv: "Annualised Signal Value",
  val_vtr: "Validation Trading Return",
  val_balanced_accuracy: "Balanced accuracy",
};

export function observeRecordedSelections(input: {
  assetId: string;
  selections: Array<{ criterion: string; epoch: number | null; value: number | null }>;
  inspectHref: string;
}): ScientificObservation | null {
  const rows = input.selections.filter((row) => finite(row.epoch));
  if (rows.length < 2) return null;
  const epochs = new Set(rows.map((row) => row.epoch));
  if (epochs.size < 2) return null;
  const named = rows.map((row) => {
    const label = CRITERION_LABEL[row.criterion] ?? row.criterion;
    return `${label} selects epoch ${row.epoch}`;
  });
  const notes: string[] = [];
  if (rows.some((row) => row.criterion === "val_asv")) {
    notes.push("Annualised Signal Value is the recorded selection score. It is not an annualised portfolio return.");
  }
  if (rows.some((row) => row.criterion === "val_vtr")) {
    notes.push("Validation Trading Return is simulated performance on the validation period under the recorded execution constraints. It is not an independent backtest.");
  }
  return {
    id: "selection-difference",
    assetId: input.assetId,
    instrument: "train",
    basis: "recorded",
    headline: "Recorded selection criteria keep different epochs.",
    interpretation: `${named.join(". ")}.`,
    limitation: notes.join(" ") || "Each epoch is the recorded selection for that criterion. This does not change the saved model.",
    evidence: [source(input.assetId), ...rows.map((row) => ({ label: CRITERION_LABEL[row.criterion] ?? row.criterion, value: `epoch ${row.epoch}` }))],
    scope: "Recorded research selections",
    checkpoint: null,
    methodology: "The epoch stored for each selection criterion",
    action: { label: "Compare the retained checkpoints", to: input.inspectHref },
  };
}

export function observePeriods(input: {
  assetId: string;
  leftLabel: string;
  rightLabel: string;
  leftStart: string | null;
  leftEnd: string | null;
  rightStart: string | null;
  rightEnd: string | null;
  inspectHref: string;
}): ScientificObservation | null {
  const facts = periodFacts({
    trainingStart: input.leftStart,
    trainingEnd: input.leftEnd,
    testStart: input.rightStart,
    testEnd: input.rightEnd,
  });
  if (!facts.overlap || facts.incomplete) return null;
  return {
    id: "period-overlap",
    assetId: input.assetId,
    instrument: "evaluate",
    basis: "recorded",
    headline: "The recorded date ranges overlap.",
    interpretation: `${input.leftLabel} runs from ${input.leftStart} to ${input.leftEnd}. ${input.rightLabel} runs from ${input.rightStart} to ${input.rightEnd}. Overlapping headline dates are not treated as data leakage. Independence has not been established from these dates alone.`,
    limitation: "Lookback, label horizon, and example windows can overlap even when headline dates do not, and they can be separate when headline dates overlap.",
    evidence: [
      source(input.assetId),
      { label: input.leftLabel, value: `${input.leftStart} to ${input.leftEnd}` },
      { label: input.rightLabel, value: `${input.rightStart} to ${input.rightEnd}` },
    ],
    scope: "Recorded headline date ranges",
    checkpoint: null,
    methodology: "Inclusive comparison of the recorded start and end dates",
    action: { label: "Inspect the data configuration", to: input.inspectHref },
  };
}

export function observeDataset(input: {
  assetId: string;
  label0: number | null;
  label1: number | null;
  symbol: string | null;
  timeframe: string | null;
  horizon: number | null;
  lookback: string | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (!finite(input.label0) || !finite(input.label1)) return null;
  const total = input.label0 + input.label1;
  if (total <= 0) return null;
  const evidence: EvidenceValue[] = [
    source(input.assetId),
    { label: "Label 0", value: input.label0.toLocaleString("en-US") },
    { label: "Label 1", value: input.label1.toLocaleString("en-US") },
  ];
  if (input.symbol) evidence.push({ label: "Symbol", value: input.symbol });
  if (input.timeframe) evidence.push({ label: "Timeframe", value: input.timeframe });
  if (input.horizon != null) evidence.push({ label: "Horizon", value: `${input.horizon} bars` });
  if (input.lookback) evidence.push({ label: "Lookback", value: input.lookback });
  if (input.label0 === 0 || input.label1 === 0) {
    return {
      id: "dataset-one-class",
      assetId: input.assetId,
      instrument: "generate",
      basis: "limitation",
      headline: "Only one class was recorded.",
      interpretation: `Label 0 has ${input.label0.toLocaleString("en-US")} charts and label 1 has ${input.label1.toLocaleString("en-US")}. A later classifier cannot be distinguished from that single class on this dataset.`,
      limitation: "The recorded labels are left as they are. Nothing is rebalanced from this observation.",
      evidence,
      scope: "Recorded dataset class counts",
      checkpoint: null,
      methodology: "Counts written by the completed generation",
      action: { label: "Inspect the recorded class counts", to: input.inspectHref },
    };
  }
  const majority = Math.max(input.label0, input.label1) / total;
  return {
    id: "dataset-prevalence",
    assetId: input.assetId,
    instrument: "generate",
    basis: "recorded",
    headline: "The recorded class shares are available.",
    interpretation: `Label 0 has ${input.label0.toLocaleString("en-US")} charts and label 1 has ${input.label1.toLocaleString("en-US")}. The larger class is ${pct(majority)} of ${total.toLocaleString("en-US")} charts. A later accuracy can reflect that share.`,
    limitation: "Class prevalence is part of how accuracy is read. The recorded labels are left as they are.",
    evidence,
    scope: "Recorded dataset class counts",
    checkpoint: null,
    methodology: "Counts written by the completed generation",
    action: { label: "Inspect the recorded class counts", to: input.inspectHref },
  };
}

export function observeSearch(input: {
  assetId: string;
  ties: number | null;
  objective: string | null;
  evaluation: "in_sample" | "out_of_sample" | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (!finite(input.ties) || input.ties <= 1) return null;
  return {
    id: "search-tie",
    assetId: input.assetId,
    instrument: "define",
    basis: "recorded",
    headline: "The recorded objective does not distinguish the tied candidates.",
    interpretation: `${input.ties.toLocaleString("en-US")} candidates share the recorded objective score${input.objective ? ` for ${input.objective}` : ""}. The search rank does not make one of them scientifically optimal.`,
    limitation: input.evaluation === "in_sample"
      ? "This ranking is the configured search. It is not an independent evaluation, and a historical score does not establish future profitability."
      : "A shared historical score does not establish future profitability. This observation does not select a candidate.",
    evidence: [source(input.assetId), { label: "Tied candidates", value: String(input.ties) }],
    scope: input.evaluation === "in_sample" ? "In-sample label search" : "Recorded label search",
    checkpoint: null,
    methodology: input.objective,
    action: { label: "Inspect the labeling candidates", to: input.inspectHref },
  };
}

export function observeEvaluation(input: {
  assetId: string;
  netReturn: number | null;
  benchmarkReturn: number | null;
  benchmarkLabel: string | null;
  comparable: boolean;
  trades: number | null;
  maxDrawdown: number | null;
  period: string | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (!finite(input.netReturn)) return null;
  const evidence: EvidenceValue[] = [source(input.assetId), { label: "Net return", value: signedPct(input.netReturn) }];
  if (finite(input.trades)) evidence.push({ label: "Trades", value: input.trades.toLocaleString("en-US") });
  const fmtDrawdownSigned = (dd: number): string => {
    const mag = Math.abs(dd) * 100;
    return mag < 1e-9 ? "0.0%" : `−${mag.toFixed(1)}%`;
  };
  if (finite(input.maxDrawdown)) evidence.push({ label: "Max drawdown", value: fmtDrawdownSigned(input.maxDrawdown) });
  if (input.period) evidence.push({ label: "Period", value: input.period });
  const drawdownSentence = finite(input.maxDrawdown)
    ? `Maximum drawdown: ${fmtDrawdownSigned(input.maxDrawdown)}.`
    : null;
  if (input.comparable && finite(input.benchmarkReturn)) {
    const label = input.benchmarkLabel || "Benchmark";
    const difference = (input.netReturn - input.benchmarkReturn) * 100;
    evidence.push({ label: label, value: signedPct(input.benchmarkReturn) });
    evidence.push({ label: "Difference", value: signedPp(difference) });
    const relation = input.netReturn < input.benchmarkReturn ? "below" : input.netReturn > input.benchmarkReturn ? "above" : "equal to";
    return {
      id: "evaluation-benchmark",
      assetId: input.assetId,
      instrument: "evaluate",
      basis: "derived",
      headline: `The recorded strategy return is ${relation} its recorded benchmark.`,
      interpretation: `Strategy net return is ${signedPct(input.netReturn)}. ${label} is ${signedPct(input.benchmarkReturn)}. The difference is ${signedPp(difference)}. ${drawdownSentence ?? ""}`.trim(),
      limitation: "This is a historical difference on the recorded evaluation. It does not establish future performance, and it does not identify transaction costs as the cause.",
      evidence,
      scope: input.period ? `Recorded evaluation, ${input.period}` : "Recorded evaluation",
      checkpoint: null,
      methodology: "Net strategy return minus the recorded benchmark return, in percentage points",
      action: { label: "Inspect the recorded trades", to: input.inspectHref },
    };
  }
  return {
    id: input.netReturn < 0 ? "evaluation-negative" : "evaluation-positive",
    assetId: input.assetId,
    instrument: "evaluate",
    basis: "recorded",
    headline: input.netReturn < 0 ? "The recorded net return is negative." : input.netReturn > 0 ? "The recorded net return is positive." : "The recorded net return is zero.",
    interpretation: [`Strategy net return is ${signedPct(input.netReturn)}.`, input.benchmarkReturn == null ? "No comparable benchmark was recorded with this result." : "A benchmark figure is present, but this observation does not treat it as comparable.", drawdownSentence].filter(Boolean).join(" "),
    limitation: "A historical net return does not establish future performance.",
    evidence,
    scope: input.period ? `Recorded evaluation, ${input.period}` : "Recorded evaluation",
    checkpoint: null,
    methodology: "Recorded net trading return",
    action: { label: "Inspect the recorded trades", to: input.inspectHref },
  };
}

export function observeAttribution(input: {
  assetId: string;
  kind: string | null;
  hasResult: boolean;
  inspectHref: string;
}): ScientificObservation | null {
  if (!input.hasResult || !input.kind) return null;
  if (input.kind === "atlas" || input.kind === "gradcam") {
    return {
      id: "analysis-attribution",
      assetId: input.assetId,
      instrument: "analyse",
      basis: "limitation",
      headline: "The recorded map is an attribution, not a trading rule.",
      interpretation: "Grad-CAM weights the selected layer by how it changes the explained output. A bright region is not a causal market relationship. Regional summaries, when the analysis computed them, stay on the analysis page and are not restated here.",
      limitation: "This observation does not measure the map. It does not infer a learned trading rule from it.",
      evidence: [source(input.assetId), { label: "Method", value: input.kind }],
      scope: "Recorded attribution artifact",
      checkpoint: null,
      methodology: "Grad-CAM attribution of the selected layer",
      action: { label: "Inspect the recorded map", to: input.inspectHref },
    };
  }
  if (input.kind === "sensitivity" || input.kind === "saliency" || input.kind === "smoothgrad" || input.kind === "occlusion") {
    return {
      id: "analysis-sensitivity",
      assetId: input.assetId,
      instrument: "analyse",
      basis: "limitation",
      headline: "The sensitivity result covers the perturbations that were recorded.",
      interpretation: "The analysis page shows what was changed and how the recorded output moved. Those measurements are not extended to charts that were not examined.",
      limitation: "No additional perturbation is computed for this observation.",
      evidence: [source(input.assetId), { label: "Method", value: input.kind }],
      scope: "Recorded sensitivity artifact",
      checkpoint: null,
      methodology: "Recorded input perturbation",
      action: { label: "Inspect the recorded sensitivity result", to: input.inspectHref },
    };
  }
  if (input.kind === "features" || input.kind === "embedding") {
    return {
      id: "analysis-representation",
      assetId: input.assetId,
      instrument: "analyse",
      basis: "limitation",
      headline: input.kind === "features" ? "Feature measurements were recorded." : "A representation was recorded.",
      interpretation: input.kind === "features"
        ? "The recorded features stay on the analysis page. This observation does not assign market meanings to them."
        : "The recorded representation stays on the analysis page. It is not described here as a market regime or a cluster.",
      limitation: "No feature name or regime is invented from the artifact existing.",
      evidence: [source(input.assetId), { label: "Method", value: input.kind }],
      scope: "Recorded analysis artifact",
      checkpoint: null,
      methodology: input.kind,
      action: { label: "Inspect the recorded analysis", to: input.inspectHref },
    };
  }
  return null;
}

export function observeVariant(input: {
  assetId: string;
  metric: string | null;
  source: number | null;
  variant: number | null;
  sameScope: boolean;
  sameDefinition: boolean;
  other: { metric: string; source: number; variant: number } | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (!input.sameScope || !input.sameDefinition || !input.metric || !finite(input.source) || !finite(input.variant)) return null;
  const other = input.other && finite(input.other.source) && finite(input.other.variant)
    ? ` Recorded ${input.other.metric} moved from ${input.other.source} to ${input.other.variant}.`
    : "";
  return {
    id: "variant-difference",
    assetId: input.assetId,
    instrument: "improve",
    basis: "recorded",
    headline: `Recorded ${input.metric} differs between the source and the variant.`,
    interpretation: `Source ${input.metric} is ${input.source}. Variant ${input.metric} is ${input.variant}.${other}`,
    limitation: "A change in one recorded metric does not make the variant a better model. The source model is not replaced.",
    evidence: [source(input.assetId), { label: "Source", value: String(input.source) }, { label: "Variant", value: String(input.variant) }],
    scope: "Comparable recorded evaluations",
    checkpoint: null,
    methodology: input.metric,
    action: { label: "Inspect the recorded comparison", to: input.inspectHref },
  };
}

export function observeDeployment(input: {
  assetId: string;
  economicEvaluationRecorded: boolean | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (input.economicEvaluationRecorded !== false) return null;
  return {
    id: "deployment-without-evaluation",
    assetId: input.assetId,
    instrument: "deploy",
    basis: "limitation",
    headline: "No economic evaluation is recorded for this model.",
    interpretation: "Paper deployment can still be configured. A paper bot is not evidence of live tradability.",
    limitation: "Missing evaluation evidence does not block the configuration. This observation does not score readiness.",
    evidence: [source(input.assetId)],
    scope: "Deployment configuration",
    checkpoint: null,
    methodology: null,
    action: { label: "Review evaluation records", to: input.inspectHref },
  };
}

export function observeLossDifference(input: {
  assetId: string;
  savedEpoch: number | null;
  trainLoss: number | null;
  validationLoss: number | null;
  inspectHref: string;
}): ScientificObservation | null {
  if (!finite(input.savedEpoch) || !finite(input.trainLoss) || !finite(input.validationLoss)) return null;
  if (input.trainLoss === input.validationLoss) return null;
  return {
    id: "loss-difference",
    assetId: input.assetId,
    instrument: "train",
    basis: "recorded",
    headline: "Training loss and validation loss differ at the saved epoch.",
    interpretation: `At epoch ${input.savedEpoch}, training loss is ${input.trainLoss.toFixed(3)} and validation loss is ${input.validationLoss.toFixed(3)}.`,
    limitation: "A lower training loss is not a diagnosis of overfitting.",
    evidence: [
      source(input.assetId),
      { label: "Epoch", value: String(input.savedEpoch) },
      { label: "Training loss", value: input.trainLoss.toFixed(3) },
      { label: "Validation loss", value: input.validationLoss.toFixed(3) },
    ],
    scope: "Saved epoch",
    checkpoint: `Epoch ${input.savedEpoch}`,
    methodology: "Recorded training loss and validation loss for the same run",
    action: { label: "Inspect the training history", to: input.inspectHref },
  };
}

function matrixFrom(metrics: PartitionMetrics | undefined): { tn: number; fp: number; fn: number; tp: number } | null {
  const rows = metrics?.confusion_matrix?.rows_true_cols_pred;
  if (!rows || rows.length !== 2 || rows[0]?.length !== 2 || rows[1]?.length !== 2) return null;
  const [tn, fp, fn, tp] = [rows[0][0], rows[0][1], rows[1][0], rows[1][1]];
  if (![tn, fp, fn, tp].every((count) => finite(count))) return null;
  return { tn, fp, fn, tp };
}

function countsFrom(metrics: PartitionMetrics | undefined): { negative: number; positive: number } | null {
  const counts = metrics?.label_counts;
  if (!counts || !finite(counts["0"]) || !finite(counts["1"])) return null;
  return { negative: counts["0"], positive: counts["1"] };
}

export function observationNote(observation: ScientificObservation | null): {
  headline: string;
  interpretation: string;
  limitation: string | null;
  evidence: string;
  action: { label: string; href: string } | null;
} | null {
  if (!observation) return null;
  return {
    headline: observation.headline,
    interpretation: observation.interpretation,
    limitation: observation.limitation,
    evidence: [observation.scope, observation.checkpoint, ...observation.evidence.map((item) => `${item.label} ${item.value}`)].filter(Boolean).join(" · "),
    action: observation.action ? { label: observation.action.label, href: observation.action.to } : null,
  };
}

/** One observation from a loaded training session. Validation is not mixed with test. */
export function trainingObservation(session: TrainingSession, runId: string): ScientificObservation | null {
  const validation = session.evaluation?.validation;
  const checkpoint = finite(session.summary?.saved_weights_epoch) ? `Saved epoch ${session.summary?.saved_weights_epoch}` : null;
  const evaluationHref = `/tools/trainer/runs/${encodeURIComponent(runId)}?tab=evaluation`;
  if (validation && validation.status !== "reserved_not_evaluated") {
    const classification = observeClassification({
      assetId: runId,
      scope: "validation",
      threshold: finite(validation.threshold) ? validation.threshold : null,
      matrix: matrixFrom(validation),
      accuracy: finite(validation.accuracy) ? validation.accuracy : null,
      balancedAccuracy: finite(validation.balanced_accuracy) ? validation.balanced_accuracy : null,
      precision: finite(validation.precision) ? validation.precision : null,
      recall: finite(validation.recall) ? validation.recall : null,
      rocAuc: finite(validation.roc_auc) ? validation.roc_auc : null,
      labelCounts: countsFrom(validation),
      baselineAccuracy: finite(validation.baseline?.accuracy) ? validation.baseline?.accuracy ?? null : null,
      checkpoint,
      scoresRecorded: Boolean(validation.probability_histogram),
      inspectHref: evaluationHref,
    });
    if (classification) {
      const configured = finite(session.prediction_threshold) ? session.prediction_threshold : null;
      const recorded = finite(validation.threshold) ? validation.threshold : null;
      if (configured != null && recorded != null && !agrees(configured, recorded)) {
        return {
          ...classification,
          limitation: `${classification.limitation ?? ""} The run also stores threshold ${configured}, which is not the threshold of this matrix.`.trim(),
        };
      }
      return classification;
    }
  }
  const selections = session.research?.selections;
  if (selections) {
    const compared = observeRecordedSelections({
      assetId: runId,
      selections: Object.entries(selections).map(([criterion, row]) => ({
        criterion,
        epoch: row && finite(row.epoch) ? row.epoch : null,
        value: row && finite(row.value) ? row.value : null,
      })),
      inspectHref: `/tools/trainer/runs/${encodeURIComponent(runId)}?tab=research`,
    });
    if (compared) return compared;
  }
  const trainPeriod = session.split?.partitions?.train?.decision_period ?? session.split?.partitions?.train?.period ?? null;
  const valPeriod = session.split?.partitions?.val?.decision_period ?? session.split?.partitions?.val?.period ?? null;
  if (trainPeriod && valPeriod) {
    const overlap = observePeriods({
      assetId: runId,
      leftLabel: "Training",
      rightLabel: "Validation",
      leftStart: trainPeriod[0] ?? null,
      leftEnd: trainPeriod[1] ?? null,
      rightStart: valPeriod[0] ?? null,
      rightEnd: valPeriod[1] ?? null,
      inspectHref: `/tools/trainer/runs/${encodeURIComponent(runId)}?tab=configuration`,
    });
    if (overlap) return { ...overlap, instrument: "train" };
  }
  const saved = session.summary?.saved_weights_epoch;
  const row = finite(saved) ? session.history?.find((item) => item.epoch === saved) : undefined;
  return observeLossDifference({
    assetId: runId,
    savedEpoch: finite(saved) ? saved : null,
    trainLoss: row && finite(row.loss) ? row.loss : null,
    validationLoss: row && finite(row.val_loss) ? row.val_loss : null,
    inspectHref: `/tools/trainer/runs/${encodeURIComponent(runId)}?tab=evaluation`,
  });
}
