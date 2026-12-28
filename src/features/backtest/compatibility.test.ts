import test from "node:test";
import assert from "node:assert/strict";
import { evaluateModelDatasetCompatibility, modelTestCompatibility, parseSymbols } from "./compatibility";
import { resolveModelRequirements, suggestIndependentTestPeriod, suggestTestDatasetName } from "./modelRequirements";
import { datasetName, isOpaqueName } from "@/features/review/lib/naming";

test("symbol lists parse case-insensitively and de-duplicate", () => {
  assert.deepEqual(parseSymbols("aapl, MSFT;aapl"), ["AAPL", "MSFT"]);
  assert.deepEqual(parseSymbols(null), []);
});

test("no test set yet is pending", () => {
  assert.equal(modelTestCompatibility({ modelSymbols: "DIS" }).state, "pending");
});

test("testing on the training dataset is flagged as not independent", () => {
  const r = modelTestCompatibility({ modelDatasetId: "d1", testDatasetId: "d1" });
  assert.equal(r.state, "bad");
});

test("matching symbols and timeframe pass", () => {
  const r = modelTestCompatibility({ modelSymbols: "AAPL,MSFT", modelTimeframe: "1d", testDatasetId: "t", testSymbols: "MSFT", testTimeframe: "1D" });
  assert.equal(r.state, "ok");
});

test("different symbols or timeframe warn without blocking", () => {
  const sym = modelTestCompatibility({ modelSymbols: "DIS", modelTimeframe: "1d", testDatasetId: "t", testSymbols: "COST", testTimeframe: "1d" });
  assert.equal(sym.state, "warn");
  assert.match(sym.detail ?? "", /DIS/);
  const tf = modelTestCompatibility({ modelSymbols: "DIS", modelTimeframe: "1d", testDatasetId: "t", testSymbols: "DIS", testTimeframe: "1h" });
  assert.equal(tf.state, "warn");
  assert.match(tf.detail ?? "", /1h/);
});

test("missing metadata is reported as informational", () => {
  assert.equal(modelTestCompatibility({ testDatasetId: "t", testSymbols: "DIS" }).state, "info");
});

test("resolveModelRequirements preserves recorded fields and flags missing fields honestly", () => {
  const recorded = resolveModelRequirements({
    model: {
      model_id: "m1",
      kind: "trained",
      training_run_id: "20261218_111613_2bc7d6",
      display_name: "QQQ Momentum CNN",
      metadata_available: true,
    },
    metadata: {
      symbols: "QQQ",
      timeframe: "1d",
      useCandles: true,
      timespanUnit: "months",
      timespanCount: 6,
      takeProfitFraction: 0.04,
      stopLossFraction: 0.02,
      horizonBars: 10,
      imageDimension: 224,
      useSma: true,
      smaLength: 20,
      training_period_start: "2018-01-01",
      training_period_end: "2023-12-31",
    },
  });
  assert.ok(recorded);
  assert.equal(recorded.source, "recorded");
  assert.equal(recorded.displayName, "QQQ Momentum CNN");
  assert.equal(recorded.missingCriticalFields.length, 0);
  assert.equal(recorded.useSma, true);
  assert.equal(recorded.smaLength, 20);

  const external = resolveModelRequirements({
    localFileName: "external_cnn.keras",
  });
  assert.ok(external);
  assert.equal(external.source, "unavailable");
  assert.ok(external.missingCriticalFields.includes("timeframe"));
  assert.ok(external.missingCriticalFields.includes("take-profit"));
});

test("evaluateModelDatasetCompatibility classifies compatible, incompatible, and insufficient_metadata", () => {
  const model = resolveModelRequirements({
    model: { model_id: "m1", kind: "trained", training_run_id: "r1", display_name: "QQQ CNN", metadata_available: true },
    metadata: {
      dataset_id: "train_ds",
      symbols: "QQQ",
      timeframe: "1d",
      useCandles: true,
      timespanUnit: "months",
      timespanCount: 6,
      takeProfitFraction: 0.04,
      stopLossFraction: 0.02,
      horizonBars: 10,
      imageDimension: 224,
      training_period_start: "2018-01-01",
      training_period_end: "2023-12-31",
    },
  });

  // Compatible cross-asset test set (allowed with info note)
  const crossAsset = evaluateModelDatasetCompatibility(model, {
    datasetId: "test_msft",
    kind: "test",
    symbols: "MSFT",
    timeframe: "1d",
    useCandles: true,
    timespanUnit: "months",
    timespanCount: 6,
    takeProfitFraction: 0.04,
    stopLossFraction: 0.02,
    horizonBars: 10,
    imageDimension: 224,
    periodStart: "2024-01-02",
    periodEnd: "2025-12-31",
  });
  assert.equal(crossAsset.status, "compatible");
  assert.equal(crossAsset.hardMismatches.length, 0);
  assert.ok(crossAsset.methodologicalNotes.some((n) => n.code === "cross_asset_universe"));

  // Hard incompatibility: timeframe + TP mismatch
  const bad = evaluateModelDatasetCompatibility(model, {
    datasetId: "test_bad",
    kind: "test",
    symbols: "QQQ",
    timeframe: "1wk",
    useCandles: false,
    timespanUnit: "months",
    timespanCount: 6,
    takeProfitFraction: 0.02,
    stopLossFraction: 0.02,
    horizonBars: 10,
    imageDimension: 224,
  });
  assert.equal(bad.status, "incompatible");
  assert.ok(bad.hardMismatches.some((m) => m.field === "timeframe"));
  assert.ok(bad.hardMismatches.some((m) => m.field === "chart_representation"));
  assert.ok(bad.hardMismatches.some((m) => m.field === "take_profit"));

  // External model without metadata -> insufficient_metadata (never silently compatible)
  const externalModel = resolveModelRequirements({ localFileName: "custom.keras" });
  const unverified = evaluateModelDatasetCompatibility(externalModel, {
    datasetId: "test_msft",
    symbols: "MSFT",
    timeframe: "1d",
  });
  assert.equal(unverified.status, "insufficient_metadata");
});

test("dataset naming hides auto-generated technical slugs while keeping user-assigned names", () => {
  assert.equal(isOpaqueName("test_qqq_2026-12-17"), true);
  assert.equal(isOpaqueName("MSFT v2 verification (2024-2026)"), false);

  const slugFallback = datasetName({
    id: "ds1",
    dataset_id: "ds1",
    name: "test_qqq_2026-12-17",
    kind: "test",
    source: "testdata",
    symbols: "QQQ",
    timeframe: "1d",
  });
  assert.equal(slugFallback.title, "QQQ · 1D · Test set");

  const userNamed = datasetName({
    id: "ds2",
    dataset_id: "ds2",
    name: "test_qqq_2026-12-17",
    display_name: "QQQ OOS 2024-2026",
    kind: "test",
    source: "testdata",
    symbols: "QQQ",
    timeframe: "1d",
  });
  assert.equal(userNamed.title, "QQQ OOS 2024-2026");

  const suggested = suggestTestDatasetName({
    symbols: "QQQ",
    timeframe: "1d",
    startDate: "2024-01-02",
    endDate: "2026-12-17",
  });
  assert.equal(suggested, "QQQ · 1D · 2024–2026 · Test set");

  const nextPeriod = suggestIndependentTestPeriod("2023-12-31");
  assert.ok(nextPeriod);
  assert.equal(nextPeriod.start, "2024-01-01");
});
