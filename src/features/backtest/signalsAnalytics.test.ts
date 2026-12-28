import assert from "node:assert/strict";
import test from "node:test";
import type { SignalBar, SignalObservation } from "./api";
import {
  LOW_SAMPLE_MIN_SIGNALS,
  computeConfidenceAnalysis,
  computePeriodSummary,
  computeRollingSeries,
  filterPositiveSignals,
} from "./signalsAnalytics";

function makeBars(count: number, startDay = 1): SignalBar[] {
  const out: SignalBar[] = [];
  const d = new Date(Date.UTC(2024, 0, startDay));
  for (let i = 0; i < count; i++) {
    const iso = d.toISOString().slice(0, 10);
    out.push({ date: iso, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1000 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function obs(date: string, over: Partial<SignalObservation> = {}): SignalObservation {
  const predicted = over.predicted_positive ?? true;
  const purged = over.purged ?? false;
  const actual = over.actual_label !== undefined ? over.actual_label : 1;
  const correctness: SignalObservation["correctness"] =
    purged || !predicted ? "not_positive" : actual === 1 ? "correct" : actual === 0 ? "incorrect" : "unresolved";
  return {
    sample_id: over.sample_id ?? `NVDA_${date}.png`,
    symbol: over.symbol ?? "NVDA",
    decision_ts: `${date}T00:00:00-05:00`,
    date,
    prob: over.prob ?? 0.48,
    threshold: over.threshold ?? 0.46,
    predicted_positive: predicted,
    actual_label: actual,
    purged,
    eligibility: purged ? "purged" : actual == null ? "unresolved_label" : "eligible",
    correctness,
    execution_status: over.execution_status ?? (purged ? "purged" : predicted ? "executed" : "not_signaled"),
    skip_reason: over.skip_reason ?? null,
    skip_detail: over.skip_detail ?? null,
    price_at_decision: over.price_at_decision ?? 100,
    has_image: true,
    trade: over.trade ?? null,
    ...over,
  };
}

test("rolling precision uses trailing asset bars, returns null (never 0%) on zero positives, and flags low sample", () => {
  const bars = makeBars(65);
  const observations: SignalObservation[] = [];

  // First 35 bars: 0 positive signals, all negative predictions (mix of actual 0 and 1)
  for (let i = 0; i < 35; i++) {
    observations.push(
      obs(bars[i].date, {
        predicted_positive: false,
        actual_label: i % 5 === 0 ? 1 : 0,
        execution_status: "not_signaled",
      }),
    );
  }
  // Next 5 bars (35..39): 5 positive signals (low sample < 10), 4 correct, 1 incorrect
  for (let i = 35; i < 40; i++) {
    observations.push(
      obs(bars[i].date, {
        predicted_positive: true,
        actual_label: i === 39 ? 0 : 1,
        execution_status: i % 2 === 0 ? "executed" : "skipped",
        skip_reason: i % 2 === 0 ? null : "symbol_position_open",
      }),
    );
  }
  // Bars 40..54: 15 positive signals (sufficient >= 10), 10 correct, 5 incorrect
  for (let i = 40; i < 55; i++) {
    observations.push(
      obs(bars[i].date, {
        predicted_positive: true,
        actual_label: i < 50 ? 1 : 0,
        execution_status: "executed",
      }),
    );
  }

  const series = computeRollingSeries(bars, observations, 30);
  // Before 30 bars, window is incomplete -> null
  assert.equal(series[28].windowComplete, false);
  assert.equal(series[28].rollingPrecision, null);

  // At bar 34 (bars 5..34): 0 positive signals -> precision MUST be null (never 0%), base rate valid!
  assert.equal(series[34].windowComplete, true);
  assert.equal(series[34].validPredictedPositives, 0);
  assert.equal(series[34].rollingPrecision, null);
  assert.ok(series[34].localBaseRate != null && series[34].localBaseRate > 0);

  // At bar 39 (bars 10..39): 5 valid positive signals -> low sample (< 10), precision = 4/5 = 0.8
  assert.equal(series[39].validPredictedPositives, 5);
  assert.equal(series[39].lowSample, true);
  assert.equal(series[39].rollingPrecision, 0.8);
  assert.equal(series[39].rollingPrecisionSufficient, null);
  assert.equal(series[39].rollingPrecisionLowSample, 0.8);

  // At bar 54 (bars 25..54): 20 valid positive signals (>= 10), 14 correct -> sufficient precision = 14/20 = 0.7
  assert.equal(series[54].validPredictedPositives, 20);
  assert.equal(series[54].lowSample, false);
  assert.equal(series[54].rollingPrecision, 14 / 20);
  assert.equal(series[54].rollingPrecisionSufficient, 14 / 20);
  assert.equal(series[54].rollingPrecisionLowSample, null);
  assert.equal(LOW_SAMPLE_MIN_SIGNALS, 10);
});

test("purged and unresolved observations are excluded from precision and base-rate denominators", () => {
  const bars = makeBars(32);
  const observations: SignalObservation[] = [
    // 2 purged signals (must NOT enter denominators)
    obs(bars[0].date, { purged: true, predicted_positive: true, actual_label: 1, execution_status: "purged" }),
    obs(bars[1].date, { purged: true, predicted_positive: true, actual_label: 0, execution_status: "purged" }),
    // 2 unresolved positive signals (actual_label === null -> counted in positiveSignals, NOT in precision/base rate)
    obs(bars[2].date, { predicted_positive: true, actual_label: null, execution_status: "skipped", skip_reason: "no_entry_bar" }),
    obs(bars[3].date, { predicted_positive: true, actual_label: null, execution_status: "skipped", skip_reason: "no_entry_bar" }),
    // 4 valid positive signals (3 correct, 1 incorrect) + 4 valid negative predictions (1 actual L1, 3 actual L0)
    obs(bars[4].date, { predicted_positive: true, actual_label: 1 }),
    obs(bars[5].date, { predicted_positive: true, actual_label: 1 }),
    obs(bars[6].date, { predicted_positive: true, actual_label: 1 }),
    obs(bars[7].date, { predicted_positive: true, actual_label: 0 }),
    obs(bars[8].date, { predicted_positive: false, actual_label: 1, execution_status: "not_signaled" }),
    obs(bars[9].date, { predicted_positive: false, actual_label: 0, execution_status: "not_signaled" }),
    obs(bars[10].date, { predicted_positive: false, actual_label: 0, execution_status: "not_signaled" }),
    obs(bars[11].date, { predicted_positive: false, actual_label: 0, execution_status: "not_signaled" }),
  ];

  const summary = computePeriodSummary(observations);
  assert.equal(summary.purgedCount, 2);
  assert.equal(summary.evaluatedObservations, 10);
  assert.equal(summary.validLabelled, 8);
  assert.equal(summary.positiveSignals, 6);
  assert.equal(summary.unresolvedPositives, 2);
  assert.equal(summary.precision, 3 / 4);
  assert.equal(summary.localBaseRate, 4 / 8); // (3 pos L1 + 1 neg L1) / 8 valid labelled
});

test("recorded threshold != 0.5 and overlapping BT-05 positions preserve distinct observation and lot identities", () => {
  const bars = makeBars(5);
  const observations: SignalObservation[] = [
    // prob 0.47 >= recorded threshold 0.46 -> positive signal, lot P1
    obs(bars[0].date, {
      sample_id: "NVDA_s1.png",
      prob: 0.47,
      threshold: 0.46,
      predicted_positive: true,
      actual_label: 1,
      execution_status: "executed",
      trade: { position_id: "pos_1", status: "closed", net_pnl: 150, net_return: 0.03 },
    }),
    // Overlapping second signal on next bar, lot P2 (BT-05 multiple positions)
    obs(bars[1].date, {
      sample_id: "NVDA_s2.png",
      prob: 0.48,
      threshold: 0.46,
      predicted_positive: true,
      actual_label: 0,
      execution_status: "executed",
      trade: { position_id: "pos_2", status: "closed", net_pnl: -80, net_return: -0.015 },
    }),
    // Third signal skipped due to max_positions_per_symbol
    obs(bars[2].date, {
      sample_id: "NVDA_s3.png",
      prob: 0.52,
      threshold: 0.46,
      predicted_positive: true,
      actual_label: 1,
      execution_status: "skipped",
      skip_reason: "max_positions_per_symbol",
    }),
  ];

  const summary = computePeriodSummary(observations);
  assert.equal(summary.positiveSignals, 3);
  assert.equal(summary.executedSignals, 2);
  assert.equal(summary.skippedSignals, 1);
  assert.equal(summary.precision, 2 / 3);
  assert.equal(summary.triggeredTrades.closed, 2);
  assert.equal(summary.triggeredTrades.totalNetPnl, 70);
  assert.equal(summary.skipReasons[0].reason, "max_positions_per_symbol");

  // Visual filter does not mutate observations; separates executed vs skipped and minProb cleanly
  const skippedOnly = filterPositiveSignals(observations, { execution: "skipped", correctness: "all" });
  assert.equal(skippedOnly.length, 1);
  assert.equal(skippedOnly[0].sample_id, "NVDA_s3.png");

  const highConfOnly = filterPositiveSignals(observations, { execution: "all", correctness: "all", minProb: 0.5 });
  assert.equal(highConfOnly.length, 1);
  assert.equal(highConfOnly[0].sample_id, "NVDA_s3.png");
});

test("period filtering and confidence score-bin analysis compute empirical frequencies accurately", () => {
  const bars = makeBars(10);
  const observations = [
    obs(bars[0].date, { prob: 0.35, predicted_positive: false, actual_label: 0, execution_status: "not_signaled" }),
    obs(bars[1].date, { prob: 0.55, predicted_positive: true, actual_label: 1, execution_status: "executed" }),
    obs(bars[2].date, { prob: 0.58, predicted_positive: true, actual_label: 0, execution_status: "skipped" }),
    obs(bars[8].date, { prob: 0.85, predicted_positive: true, actual_label: 1, execution_status: "executed" }),
  ];

  const sub = computePeriodSummary(observations, bars[0].date, bars[3].date);
  assert.equal(sub.evaluatedObservations, 3);
  assert.equal(sub.positiveSignals, 2);
  assert.equal(sub.precision, 0.5);

  const conf = computeConfidenceAnalysis(observations);
  assert.equal(conf.correctPositive.n, 2);
  assert.equal(conf.incorrectPositive.n, 1);
  const bin5 = conf.bins.find((b) => b.label === "0.5–0.6");
  assert.ok(bin5);
  assert.equal(bin5.validLabelled, 2);
  assert.equal(bin5.observedLabel1, 1);
  assert.equal(bin5.observedRate, 0.5);
});
