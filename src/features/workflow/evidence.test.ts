import assert from "node:assert/strict";
import test from "node:test";
import {
  observeAttribution,
  observeClassification,
  observeDataset,
  observeDeployment,
  observeEvaluation,
  observeLossDifference,
  observePeriods,
  observeRecordedSelections,
  observeSearch,
  observeVariant,
} from "./evidence";

const href = "/tools/trainer/runs/example?tab=evaluation";

test("no predicted positives leaves precision undefined and quotes accuracy only when it matches prevalence", () => {
  const observation = observeClassification({
    assetId: "run-a",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 341, fp: 0, fn: 162, tp: 0 },
    accuracy: 341 / 503,
    balancedAccuracy: 0.5,
    precision: 0,
    recall: 0,
    rocAuc: 0.482,
    labelCounts: { negative: 341, positive: 162 },
    baselineAccuracy: 341 / 503,
    checkpoint: "Saved epoch 2",
    scoresRecorded: true,
    inspectHref: href,
  });
  assert.ok(observation);
  assert.equal(observation.assetId, "run-a");
  assert.match(observation.headline, /classified as negative/);
  assert.match(observation.interpretation, /Precision is undefined/);
  assert.equal(observation.evidence.some((item) => item.label === "Precision"), false);
  assert.match(observation.interpretation, /share of labeled negatives/);
  assert.doesNotMatch(observation.interpretation, /learned nothing/);
  assert.doesNotMatch(observation.limitation ?? "", /changing the threshold will/);
  assert.equal(observation.evidence.find((item) => item.label === "Source")?.value, "run-a");
});

test("a missing accuracy is not turned into zero", () => {
  const observation = observeClassification({
    assetId: "run-a",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 341, fp: 0, fn: 162, tp: 0 },
    accuracy: null,
    balancedAccuracy: null,
    precision: null,
    recall: null,
    rocAuc: null,
    labelCounts: null,
    baselineAccuracy: null,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.ok(observation);
  assert.equal(observation.evidence.some((item) => item.label === "Accuracy"), false);
  assert.doesNotMatch(observation.interpretation, /0%/);
});

test("no predicted negatives is distinguished from the all-negative case", () => {
  const observation = observeClassification({
    assetId: "run-b",
    scope: "validation",
    threshold: null,
    matrix: { tn: 0, fp: 40, fn: 0, tp: 60 },
    accuracy: 0.6,
    balancedAccuracy: null,
    precision: 0.6,
    recall: 1,
    rocAuc: null,
    labelCounts: { negative: 40, positive: 60 },
    baselineAccuracy: null,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.ok(observation);
  assert.match(observation.headline, /classified as positive/);
  assert.match(observation.interpretation, /opposite of a matrix with no positive predictions/);
  assert.match(observation.interpretation, /threshold for this matrix was not recorded/);
});

test("accuracy that does not exceed the majority share is stated without calling the predictions equivalent", () => {
  const withheld = observeClassification({
    assetId: "run-c",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 80, fp: 5, fn: 5, tp: 10 },
    accuracy: 0.9,
    balancedAccuracy: null,
    precision: 0.667,
    recall: 0.667,
    rocAuc: null,
    labelCounts: { negative: 85, positive: 15 },
    baselineAccuracy: 0.85,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.equal(withheld, null);
  const noneIdentified = observeClassification({
    assetId: "run-c",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 70, fp: 10, fn: 20, tp: 0 },
    accuracy: 0.7,
    balancedAccuracy: null,
    precision: 0,
    recall: 0,
    rocAuc: null,
    labelCounts: { negative: 80, positive: 20 },
    baselineAccuracy: 0.8,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.ok(noneIdentified);
  assert.match(noneIdentified.interpretation, /Precision is 0%/);
  const matched = observeClassification({
    assetId: "run-c",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 50, fp: 20, fn: 10, tp: 20 },
    accuracy: 0.7,
    balancedAccuracy: null,
    precision: 0.5,
    recall: 0.667,
    rocAuc: null,
    labelCounts: { negative: 70, positive: 30 },
    baselineAccuracy: 0.7,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.ok(matched);
  assert.match(matched.headline, /does not exceed the majority-class share/);
  assert.match(matched.interpretation, /does not mean the predictions match the majority class/);
});

test("a missing matrix withholds the classification observation", () => {
  assert.equal(observeClassification({
    assetId: "run-d",
    scope: "validation",
    threshold: 0.5,
    matrix: null,
    accuracy: 0.9,
    balancedAccuracy: null,
    precision: null,
    recall: null,
    rocAuc: null,
    labelCounts: null,
    baselineAccuracy: null,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  }), null);
});

test("accuracy that disagrees with the matrix is not quoted", () => {
  const observation = observeClassification({
    assetId: "run-e",
    scope: "validation",
    threshold: 0.5,
    matrix: { tn: 341, fp: 0, fn: 162, tp: 0 },
    accuracy: 0.9,
    balancedAccuracy: null,
    precision: null,
    recall: null,
    rocAuc: null,
    labelCounts: { negative: 341, positive: 162 },
    baselineAccuracy: null,
    checkpoint: null,
    scoresRecorded: false,
    inspectHref: href,
  });
  assert.ok(observation);
  assert.match(observation.limitation ?? "", /does not match this matrix/);
  assert.equal(observation.evidence.some((item) => item.label === "Accuracy"), false);
});

test("recorded criteria are compared only when each epoch was stored", () => {
  const compared = observeRecordedSelections({
    assetId: "run-f",
    selections: [
      { criterion: "val_precision", epoch: 4, value: 0.8 },
      { criterion: "val_vtr", epoch: 9, value: 0.02 },
    ],
    inspectHref: href,
  });
  assert.ok(compared);
  assert.match(compared.interpretation, /Precision selects epoch 4/);
  assert.match(compared.interpretation, /Validation Trading Return selects epoch 9/);
  assert.match(compared.limitation ?? "", /not an independent backtest/);
  assert.equal(observeRecordedSelections({
    assetId: "run-f",
    selections: [
      { criterion: "val_precision", epoch: 4, value: 0.8 },
      { criterion: "val_vtr", epoch: null, value: null },
    ],
    inspectHref: href,
  }), null);
});

test("overlapping dates do not become a leakage claim and missing dates stay silent", () => {
  const overlap = observePeriods({
    assetId: "run-g",
    leftLabel: "Training",
    rightLabel: "Validation",
    leftStart: "2020-01-01",
    leftEnd: "2021-06-01",
    rightStart: "2021-01-01",
    rightEnd: "2022-01-01",
    inspectHref: href,
  });
  assert.ok(overlap);
  assert.match(overlap.interpretation, /Independence has not been established/);
  assert.doesNotMatch(overlap.interpretation, /leakage occurred|establishes data leakage/);
  assert.equal(observePeriods({
    assetId: "run-g",
    leftLabel: "Training",
    rightLabel: "Validation",
    leftStart: "2020-01-01",
    leftEnd: "2020-12-31",
    rightStart: "2021-01-01",
    rightEnd: "2021-12-31",
    inspectHref: href,
  }), null);
  assert.equal(observePeriods({
    assetId: "run-g",
    leftLabel: "Training",
    rightLabel: "Validation",
    leftStart: "2020-01-01",
    leftEnd: null,
    rightStart: "2021-01-01",
    rightEnd: "2021-12-31",
    inspectHref: href,
  }), null);
});

test("a missing class count is not treated as zero", () => {
  assert.equal(observeDataset({
    assetId: "dataset-a",
    label0: 100,
    label1: null,
    symbol: "MSFT",
    timeframe: "1d",
    horizon: 10,
    lookback: null,
    inspectHref: href,
  }), null);
  const one = observeDataset({
    assetId: "dataset-a",
    label0: 100,
    label1: 0,
    symbol: null,
    timeframe: null,
    horizon: null,
    lookback: null,
    inspectHref: href,
  });
  assert.ok(one);
  assert.match(one.headline, /Only one class/);
  assert.doesNotMatch(one.interpretation, /defective/);
});

test("a tied search score is not called optimal", () => {
  const observation = observeSearch({
    assetId: "opt-a",
    ties: 3,
    objective: "label payoff",
    evaluation: "in_sample",
    inspectHref: href,
  });
  assert.ok(observation);
  assert.match(observation.interpretation, /does not make one of them scientifically optimal/);
  assert.match(observation.limitation ?? "", /not an independent evaluation/);
  assert.equal(observeSearch({ assetId: "opt-a", ties: 1, objective: "label payoff", evaluation: "in_sample", inspectHref: href }), null);
  assert.equal(observeSearch({ assetId: "opt-a", ties: null, objective: null, evaluation: null, inspectHref: href }), null);
});

test("a negative net return is kept and a missing benchmark is not invented", () => {
  const compared = observeEvaluation({
    assetId: "bt-a",
    netReturn: -0.105,
    benchmarkReturn: 1.336,
    benchmarkLabel: "Buy and hold",
    comparable: true,
    trades: 622,
    maxDrawdown: 0.115,
    period: "recorded window",
    inspectHref: href,
  });
  assert.ok(compared);
  assert.match(compared.headline, /below its recorded benchmark/);
  assert.match(compared.interpretation, /−10\.5%/);
  assert.match(compared.interpretation, /\+133\.6%/);
  assert.match(compared.interpretation, /percentage points/);
  assert.match(compared.interpretation, /not an investment return/);
  assert.doesNotMatch(compared.limitation ?? "", /transaction costs caused/);
  const missing = observeEvaluation({
    assetId: "bt-a",
    netReturn: -0.105,
    benchmarkReturn: null,
    benchmarkLabel: null,
    comparable: false,
    trades: null,
    maxDrawdown: null,
    period: null,
    inspectHref: href,
  });
  assert.ok(missing);
  assert.match(missing.headline, /negative/);
  assert.match(missing.interpretation, /No comparable benchmark/);
  assert.equal(observeEvaluation({
    assetId: "bt-a",
    netReturn: null,
    benchmarkReturn: 1,
    benchmarkLabel: "Buy and hold",
    comparable: true,
    trades: 0,
    maxDrawdown: 0,
    period: null,
    inspectHref: href,
  }), null);
});

test("incompatible variant metrics and a missing analysis artifact are withheld", () => {
  assert.equal(observeVariant({
    assetId: "var-a",
    metric: "validation accuracy",
    source: 0.6,
    variant: 0.7,
    sameScope: false,
    sameDefinition: true,
    other: null,
    inspectHref: href,
  }), null);
  const compared = observeVariant({
    assetId: "var-a",
    metric: "validation accuracy",
    source: 0.6,
    variant: 0.7,
    sameScope: true,
    sameDefinition: true,
    other: { metric: "validation loss", source: 0.4, variant: 0.5 },
    inspectHref: href,
  });
  assert.ok(compared);
  assert.match(compared.limitation ?? "", /does not make the variant a better model/);
  assert.equal(observeAttribution({ assetId: "an-a", kind: "atlas", hasResult: false, inspectHref: href }), null);
  const map = observeAttribution({ assetId: "an-a", kind: "atlas", hasResult: true, inspectHref: href });
  assert.ok(map);
  assert.match(map.headline, /not a trading rule/);
  assert.doesNotMatch(map.interpretation, /%/);
});

test("deployment without a recorded evaluation does not score readiness", () => {
  const observation = observeDeployment({ assetId: "model-a", economicEvaluationRecorded: false, inspectHref: href });
  assert.ok(observation);
  assert.match(observation.interpretation, /not evidence of live tradability/);
  assert.doesNotMatch(observation.headline, /ready/i);
  assert.equal(observeDeployment({ assetId: "model-a", economicEvaluationRecorded: null, inspectHref: href }), null);
});

test("a loss difference is not labeled overfitting", () => {
  const observation = observeLossDifference({
    assetId: "run-h",
    savedEpoch: 2,
    trainLoss: 0.4,
    validationLoss: 0.645,
    inspectHref: href,
  });
  assert.ok(observation);
  assert.match(observation.limitation ?? "", /not a diagnosis of overfitting/);
  assert.equal(observeLossDifference({ assetId: "run-h", savedEpoch: 2, trainLoss: null, validationLoss: 0.645, inspectHref: href }), null);
});
