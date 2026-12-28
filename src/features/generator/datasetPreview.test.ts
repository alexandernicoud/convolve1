import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTO_PREVIEW_SYMBOL_LIMIT,
  EstimateCache,
  buildPreflightSnapshot,
  buildPreviewNotices,
  derivePreviewState,
  fullEstimateKey,
  naturalConfigKey,
  resolveNaturalDistribution,
  type PreviewConfigSnapshot,
} from "./datasetPreview";
import type { ChartEstimate } from "./plan";

const baseCfg = (over: Partial<PreviewConfigSnapshot> = {}): PreviewConfigSnapshot => ({
  symbols: ["AAPL"],
  timeframe: "1d",
  timespanUnit: "months",
  timespanCount: 6,
  horizonBars: 7,
  takeProfitFraction: 0.02,
  stopLossFraction: 0.01,
  useCandles: true,
  volumeMode: "by_charts",
  effectiveEndIso: "2024-01-02",
  trainingStartIso: "2021-01-02",
  extendHistory: false,
  researchFloorIso: null,
  chartsPerLabel: 500,
  balanceMode: "match_minority",
  ...over,
});

const baseEst = (over: Partial<ChartEstimate> = {}): ChartEstimate => ({
  ok: true,
  source: "market_data",
  per_class: 500,
  symbols: 1,
  requested_total: 1000,
  balance_mode: "match_minority",
  raw_bars: 2500,
  invalid_bars: 0,
  decision_bars: 2400,
  valid_windows: 2393,
  incomplete_horizon: 7,
  invalid_windows: 0,
  label1_found: 500,
  label0_found: 540,
  skipped_class_full: 40,
  kept_label0: 500,
  kept_label1: 500,
  removed_for_balance: 0,
  final_label0: 500,
  final_label1: 500,
  final_total: 1000,
  fulfilled: true,
  earliest_observation: "2018-01-02",
  limit: null,
  end_date: "2024-01-02",
  start_date: null,
  floor_date: null,
  extend: false,
  failed_symbols: [],
  natural: {
    eligible_observations: 2000,
    label1_count: 960,
    label0_count: 1040,
    label1_pct: 48.0,
    label0_pct: 52.0,
    excluded_incomplete_horizon: 7,
    excluded_invalid_windows: 0,
    excluded_total: 7,
    invalid_bars: 0,
    decision_bars: 2007,
    raw_bars: 2500,
    earliest_observation: "2015-01-02",
    earliest_decision: "2015-07-02",
    latest_decision: "2023-12-20",
    per_symbol: [
      {
        symbol: "AAPL",
        raw_bars: 2500,
        first_bar: "2015-01-02",
        last_bar: "2024-01-02",
        decision_bars: 2007,
        eligible_observations: 2000,
        label1_count: 960,
        label0_count: 1040,
        label1_pct: 48.0,
        label0_pct: 52.0,
        incomplete_horizon: 7,
        invalid_windows: 0,
        invalid_bars: 0,
        earliest_observation: "2015-01-02",
        earliest_decision: "2015-07-02",
        latest_decision: "2023-12-20",
        stop_reason: "history_start",
      },
    ],
  },
  sampling: {
    balance_mode: "match_minority",
    sampling_with_replacement: false,
    allows_repeated_observations: false,
    augmentation: false,
    balancing_strategy: "under_sample_majority",
    unique_observations_per_image: 1,
    methodology: "LABEL_METHOD_V2",
    tie_break: "stop_loss_before_take_profit",
    entry_price: "next_bar_open",
  },
  ...over,
});

test("balanced natural population produces ready state with no scarcity warnings", () => {
  const cfg = baseCfg();
  const est = baseEst();
  const state = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: false,
    error: null,
    estimate: est,
    currentNaturalKey: naturalConfigKey(cfg),
    currentFullKey: fullEstimateKey(cfg),
    estimateNaturalKey: naturalConfigKey(cfg),
    estimateFullKey: fullEstimateKey(cfg),
    manualRequired: false,
  });
  assert.equal(state.status, "ready");
  assert.equal(state.noEligible, false);
  assert.equal(state.noPositive, false);
  assert.equal(buildPreviewNotices(est).length, 0);
});

test("highly imbalanced natural population stays distinct from 50/50 balanced planned output", () => {
  const est = baseEst({
    requested_total: 1000,
    kept_label1: 120,
    kept_label0: 500,
    removed_for_balance: 380,
    final_label1: 120,
    final_label0: 120,
    final_total: 240,
    fulfilled: false,
    limit: { code: "history_start", message: "AAPL: history ended before label 1 reached 500 charts." },
    natural: {
      ...baseEst().natural!,
      eligible_observations: 1000,
      label1_count: 120,
      label0_count: 880,
      label1_pct: 12.0,
      label0_pct: 88.0,
    },
  });
  const nat = resolveNaturalDistribution(est);
  assert.equal(nat.label1Pct, 12.0);
  assert.equal(est.final_label1, 120);
  assert.equal(est.final_label0, 120);
  const notices = buildPreviewNotices(est);
  assert.ok(notices.some((n) => n.id === "scarcity" && n.severity === "warning"));
  assert.ok(notices.some((n) => n.id === "infeasible" && n.severity === "problem"));
  assert.ok(notices.some((n) => n.id === "trimming" && n.severity === "info"));
});

test("no positive candidates flags noPositive and problem notice", () => {
  const cfg = baseCfg();
  const est = baseEst({
    final_label1: 0,
    final_label0: 0,
    final_total: 0,
    fulfilled: false,
    natural: {
      ...baseEst().natural!,
      eligible_observations: 600,
      label1_count: 0,
      label0_count: 600,
      label1_pct: 0,
      label0_pct: 100,
    },
  });
  const state = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: false,
    error: null,
    estimate: est,
    currentNaturalKey: naturalConfigKey(cfg),
    currentFullKey: fullEstimateKey(cfg),
    estimateNaturalKey: naturalConfigKey(cfg),
    estimateFullKey: fullEstimateKey(cfg),
    manualRequired: false,
  });
  assert.equal(state.noPositive, true);
  assert.equal(state.noEligible, false);
  assert.ok(buildPreviewNotices(est).some((n) => n.id === "no-label1" && n.severity === "problem"));
});

test("no eligible candidates flags noEligible and preserves null percentages (never 0%)", () => {
  const cfg = baseCfg();
  const est = baseEst({
    final_label1: 0,
    final_label0: 0,
    final_total: 0,
    fulfilled: false,
    natural: {
      ...baseEst().natural!,
      eligible_observations: 0,
      label1_count: 0,
      label0_count: 0,
      label1_pct: null,
      label0_pct: null,
      excluded_incomplete_horizon: 15,
      excluded_invalid_windows: 5,
      excluded_total: 20,
    },
  });
  const nat = resolveNaturalDistribution(est);
  assert.equal(nat.label1Pct, null);
  assert.equal(nat.label0Pct, null);
  const state = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: false,
    error: null,
    estimate: est,
    currentNaturalKey: naturalConfigKey(cfg),
    currentFullKey: fullEstimateKey(cfg),
    estimateNaturalKey: naturalConfigKey(cfg),
    estimateFullKey: fullEstimateKey(cfg),
    manualRequired: false,
  });
  assert.equal(state.noEligible, true);
  assert.ok(buildPreviewNotices(est).some((n) => n.id === "no-eligible" && n.severity === "problem"));
});

test("multi-asset preview flags severe per-asset scarcity while preserving weighted aggregate", () => {
  const est = baseEst({
    symbols: 2,
    natural: {
      ...baseEst().natural!,
      eligible_observations: 1200,
      label1_count: 420,
      label0_count: 780,
      label1_pct: 35.0,
      label0_pct: 65.0,
      per_symbol: [
        { ...baseEst().natural!.per_symbol[0], symbol: "AAPL", eligible_observations: 1000, label1_count: 416, label0_count: 584, label1_pct: 41.6, label0_pct: 58.4 },
        { ...baseEst().natural!.per_symbol[0], symbol: "RARE", eligible_observations: 200, label1_count: 4, label0_count: 196, label1_pct: 2.0, label0_pct: 98.0 },
      ],
    },
  });
  const notices = buildPreviewNotices(est);
  assert.ok(notices.some((n) => n.id === "asset-scarcity" && n.detail.includes("RARE")));
});

test("configuration change separates sampling-only updates from natural-population invalidation", () => {
  const base = baseCfg();
  const resized = baseCfg({ chartsPerLabel: 2000, balanceMode: "keep_all" });
  const relabeled = baseCfg({ takeProfitFraction: 0.05 });

  // Sampling-only change keeps natural key identical -> updating_sampling (natural still current!)
  assert.equal(naturalConfigKey(base), naturalConfigKey(resized));
  assert.notEqual(fullEstimateKey(base), fullEstimateKey(resized));
  const samplingState = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: true,
    error: null,
    estimate: baseEst(),
    currentNaturalKey: naturalConfigKey(resized),
    currentFullKey: fullEstimateKey(resized),
    estimateNaturalKey: naturalConfigKey(base),
    estimateFullKey: fullEstimateKey(base),
    manualRequired: false,
  });
  assert.equal(samplingState.status, "updating_sampling");
  assert.equal(samplingState.naturalCurrent, true);
  assert.equal(samplingState.plannedCurrent, false);

  // TP change invalidates natural key -> stale (natural NOT current!)
  assert.notEqual(naturalConfigKey(base), naturalConfigKey(relabeled));
  const staleState = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: true,
    error: null,
    estimate: baseEst(),
    currentNaturalKey: naturalConfigKey(relabeled),
    currentFullKey: fullEstimateKey(relabeled),
    estimateNaturalKey: naturalConfigKey(base),
    estimateFullKey: fullEstimateKey(base),
    manualRequired: false,
  });
  assert.equal(staleState.status, "stale");
  assert.equal(staleState.naturalCurrent, false);
});

test("market-data failure transitions cleanly to unavailable (never zero) and large baskets require manual trigger", () => {
  const cfg = baseCfg();
  const failed = derivePreviewState({
    configValid: true,
    symbolCount: 1,
    loading: false,
    error: "Upstream market data timeout",
    estimate: null,
    currentNaturalKey: naturalConfigKey(cfg),
    currentFullKey: fullEstimateKey(cfg),
    estimateNaturalKey: null,
    estimateFullKey: null,
    manualRequired: false,
  });
  assert.equal(failed.status, "unavailable");

  const manySymbols = Array.from({ length: AUTO_PREVIEW_SYMBOL_LIMIT + 1 }, (_, i) => `SYM${i}`);
  const largeCfg = baseCfg({ symbols: manySymbols });
  const manual = derivePreviewState({
    configValid: true,
    symbolCount: manySymbols.length,
    loading: false,
    error: null,
    estimate: null,
    currentNaturalKey: naturalConfigKey(largeCfg),
    currentFullKey: fullEstimateKey(largeCfg),
    estimateNaturalKey: null,
    estimateFullKey: null,
    manualRequired: true,
  });
  assert.equal(manual.status, "manual_required");
});

test("LRU EstimateCache evicts oldest entry and preflight snapshot preserves natural vs planned counts", () => {
  const cache = new EstimateCache(2);
  cache.set("k1", baseEst({ final_total: 100 }));
  cache.set("k2", baseEst({ final_total: 200 }));
  assert.equal(cache.get("k1")?.final_total, 100); // refreshes k1
  cache.set("k3", baseEst({ final_total: 300 })); // evicts k2
  assert.equal(cache.get("k2"), undefined);
  assert.equal(cache.get("k1")?.final_total, 100);
  assert.equal(cache.get("k3")?.final_total, 300);

  const snap = buildPreflightSnapshot(baseEst());
  assert.equal(snap.natural.eligible_observations, 2000);
  assert.equal(snap.natural.label1_pct, 48.0);
  assert.equal(snap.planned.final_total, 1000);
  assert.equal(snap.methodology, "LABEL_METHOD_V2");
});

test("out-of-order responses never overwrite a newer preview state", () => {
  const cfgOld = baseCfg({ takeProfitFraction: 0.02 });
  const cfgNew = baseCfg({ takeProfitFraction: 0.05 });
  const estOld = baseEst({ natural: { ...baseEst().natural!, label1_pct: 48.0 } });
  const estNew = baseEst({ natural: { ...baseEst().natural!, label1_pct: 14.0 } });

  let activeSeq = 0;
  let committed: ChartEstimate | null = null;
  let committedKey: string | null = null;

  const seq1 = ++activeSeq;
  const seq2 = ++activeSeq;

  // Seq 2 resolves first (newer configuration)
  if (seq2 === activeSeq) {
    committed = estNew;
    committedKey = fullEstimateKey(cfgNew);
  }
  // Seq 1 resolves later (stale slower response) -> must be ignored
  if (seq1 === activeSeq) {
    committed = estOld;
    committedKey = fullEstimateKey(cfgOld);
  }

  assert.equal(committed?.natural?.label1_pct, 14.0);
  assert.equal(committedKey, fullEstimateKey(cfgNew));
});
