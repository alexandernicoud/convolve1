import test from "node:test";
import assert from "node:assert/strict";
import type {
  ExperimentFolder,
  ExperimentSavedComparison,
  GuidedResearchPlan,
  ReviewDataset,
  ReviewModel,
  ReviewOverviewResponse,
  ReviewRun,
} from "@/lib/api";
import { buildExperimentAnalytics } from "./experimentAnalytics";
import { resolveGuidedPlan } from "./guidedPlan";

function makeFolder(overrides: Partial<ExperimentFolder> = {}): ExperimentFolder {
  return {
    id: "exp-1",
    name: "NVDA Study",
    member_ids: { model: [], dataset: [], run: [] },
    expanded_member_ids: { model: [], dataset: [], run: [] },
    counts: { models: 0, datasets: 0, runs: 0, total: 0, children: 0 },
    saved_comparisons_count: 0,
    ...overrides,
  };
}

function makeOverview(parts: {
  experiments?: ExperimentFolder[];
  datasets?: ReviewDataset[];
  models?: ReviewModel[];
  runs?: ReviewRun[];
}): ReviewOverviewResponse {
  return {
    experiments: parts.experiments ?? [],
    datasets: parts.datasets ?? [],
    models: parts.models ?? [],
    runs: parts.runs ?? [],
    edges: [],
  } as unknown as ReviewOverviewResponse;
}

function makePlan(overrides: Partial<GuidedResearchPlan> = {}): GuidedResearchPlan {
  return {
    version: 1,
    origin: "template",
    template_id: "new_model",
    objective: "Investigate visual patterns in NVDA",
    ...overrides,
  };
}

test("1. Empty guided experiment recommends Generate dataset (Labeling Optimizer is NOT mandatory)", () => {
  const folder = makeFolder();
  const overview = makeOverview({ experiments: [folder] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const resolved = resolveGuidedPlan({ folder, plan: makePlan(), overview, analytics });

  assert.equal(resolved.stages[0].id, "generate");
  assert.equal(resolved.stages[0].status, "ready");
  assert.equal(resolved.stages[0].isCurrent, true);
  assert.equal(resolved.primaryCta.label, "Generate dataset");
  assert.ok(resolved.primaryCta.href.includes("experiment=exp-1"));
  assert.equal(resolved.stages[1].status, "not_started");
});

test("2. Existing dataset template skips unnecessary regeneration and points directly to Train model", () => {
  const ds = {
    id: "ds-nvda",
    dataset_id: "ds-nvda",
    name: "NVDA Daily 2020-2024",
    symbols: "NVDA",
    timeframe: "1d",
    total_images: 1200,
    kind: "train",
  } as unknown as ReviewDataset;
  const folder = makeFolder({
    member_ids: { model: [], dataset: ["ds-nvda"], run: [] },
    expanded_member_ids: { model: [], dataset: ["ds-nvda"], run: [] },
    counts: { models: 0, datasets: 1, runs: 0, total: 1, children: 0 },
  });
  const overview = makeOverview({ experiments: [folder], datasets: [ds] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const plan = makePlan({ template_id: "existing_dataset", active_dataset_id: "ds-nvda" });
  const resolved = resolveGuidedPlan({ folder, plan, overview, analytics });

  assert.equal(resolved.stages[0].status, "completed");
  assert.equal(resolved.stages[1].status, "ready");
  assert.equal(resolved.stages[1].isCurrent, true);
  assert.equal(resolved.primaryCta.label, "Train model");
  assert.ok(resolved.primaryCta.href.includes("datasetId=ds-nvda"));
});

test("3. UX-003: Analysis alone does NOT complete Evaluate, and unverified/exploratory backtests do not establish independence", () => {
  const m1 = { id: "mdl-1", name: "Model A", dataset_id: "ds-1", symbols: "NVDA" } as unknown as ReviewModel;
  const m2 = { id: "mdl-2", name: "Model B", dataset_id: "ds-1", symbols: "NVDA" } as unknown as ReviewModel;
  const btForM2 = {
    id: "bt-m2",
    tool: "backtester",
    status: "succeeded",
    links: { model_id: "mdl-2" },
    backtest: {
      symbol: "NVDA",
      methodology: { id: "price_sim_v2", label: "Price simulation", evaluation_class: "independent_test", threshold_source: "validation_locked" },
      performance: { return_pct: -8.4, trades: 42 },
      period: { start: "2024-01-01", end: "2025-01-01" },
    },
  } as unknown as ReviewRun;
  const analysisForM1 = {
    id: "an-m1",
    tool: "analysis",
    status: "succeeded",
    links: { model_id: "mdl-1" },
  } as unknown as ReviewRun;
  const folder = makeFolder({
    member_ids: { model: ["mdl-1", "mdl-2"], dataset: [], run: ["bt-m2", "an-m1"] },
    expanded_member_ids: { model: ["mdl-1", "mdl-2"], dataset: [], run: ["bt-m2", "an-m1"] },
    counts: { models: 2, datasets: 0, runs: 2, total: 4, children: 0 },
  });
  const overview = makeOverview({ experiments: [folder], models: [m1, m2], runs: [btForM2, analysisForM1] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const plan = makePlan({ template_id: "existing_model", active_model_id: "mdl-1" });
  const resolved = resolveGuidedPlan({ folder, plan, overview, analytics });

  const evalStage = resolved.stages.find((s) => s.id === "evaluate")!;
  // Model A has Analysis ONLY — must stay ready (NOT completed), and Model B's backtest must not count for Model A.
  assert.equal(evalStage.status, "ready");
  assert.ok(evalStage.evidence?.summary.includes("Independent backtest still required"), evalStage.evidence?.summary);
  assert.equal(evalStage.action?.label, "Backtest model");

  // Switching to Model B (negative return -8.4% on verified independent_test) DOES complete Evaluate!
  const resolvedM2 = resolveGuidedPlan({
    folder,
    plan: makePlan({ template_id: "existing_model", active_model_id: "mdl-2" }),
    overview,
    analytics,
  });
  assert.equal(resolvedM2.stages.find((s) => s.id === "evaluate")!.status, "completed");
});

test("4. Completed Trainer run WITHOUT accessible model marks Train as needs_attention (never completed)", () => {
  const trainRun = {
    id: "tr-orphan",
    tool: "trainer",
    status: "succeeded",
  } as unknown as ReviewRun;
  const folder = makeFolder({
    member_ids: { model: [], dataset: [], run: ["tr-orphan"] },
    expanded_member_ids: { model: [], dataset: [], run: ["tr-orphan"] },
    counts: { models: 0, datasets: 0, runs: 1, total: 1, children: 0 },
  });
  const overview = makeOverview({ experiments: [folder], runs: [trainRun] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const resolved = resolveGuidedPlan({ folder, plan: makePlan(), overview, analytics });

  const trainStage = resolved.stages.find((s) => s.id === "train")!;
  assert.equal(trainStage.status, "needs_attention");
  assert.equal(trainStage.isCurrent, true);
});

test("5. UX-002: Compare requires a qualifying saved comparison including active model + compatible evaluations (not bare count)", () => {
  const m1 = { id: "mdl-1", name: "Model A", symbols: "NVDA" } as unknown as ReviewModel;
  const m2 = { id: "mdl-2", name: "Model B", symbols: "NVDA" } as unknown as ReviewModel;
  const m3 = { id: "mdl-3", name: "Model C", symbols: "NVDA" } as unknown as ReviewModel;
  const makeBt = (id: string, modelId: string, ret: number) =>
    ({
      id,
      tool: "backtester",
      status: "succeeded",
      links: { model_id: modelId },
      backtest: {
        symbol: "NVDA",
        assumptions: { commission_pct: 0.01, slippage_pct: 0.005, tp_pct: 4, sl_pct: 2 },
        methodology: { id: "price_sim_v2", label: "Price simulation", evaluation_class: "independent_test", threshold_source: "validation_locked" },
        performance: { return_pct: ret, trades: 45 },
        period: { start: "2024-01-01", end: "2025-01-01" },
      },
    }) as unknown as ReviewRun;
  const bt1 = makeBt("bt-1", "mdl-1", 8.0);
  const bt2 = makeBt("bt-2", "mdl-2", 12.0);
  const bt3 = makeBt("bt-3", "mdl-3", 5.0);
  const folder = makeFolder({
    member_ids: { model: ["mdl-1", "mdl-2", "mdl-3"], dataset: [], run: ["bt-1", "bt-2", "bt-3"] },
    expanded_member_ids: { model: ["mdl-1", "mdl-2", "mdl-3"], dataset: [], run: ["bt-1", "bt-2", "bt-3"] },
    counts: { models: 3, datasets: 0, runs: 3, total: 6, children: 0 },
    saved_comparisons_count: 1,
  });
  const overview = makeOverview({ experiments: [folder], models: [m1, m2, m3], runs: [bt1, bt2, bt3] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const plan = makePlan({ active_model_id: "mdl-1" });

  // Unrelated comparison (Model B vs Model C) must NOT complete Compare for active Model A!
  const unrelated: ExperimentSavedComparison = {
    id: "cmp-unrelated",
    experiment_id: "exp-1",
    name: "B vs C",
    payload: { modelIds: ["mdl-2", "mdl-3"], backtestByModel: { "mdl-2": "bt-2", "mdl-3": "bt-3" } },
  };
  const withUnrelated = resolveGuidedPlan({ folder, plan, overview, analytics, savedComparisons: [unrelated] });
  assert.equal(withUnrelated.stages.find((s) => s.id === "compare")!.status, "ready");

  // Qualifying comparison including active Model A + Model B DOES complete Compare!
  const qualifying: ExperimentSavedComparison = {
    id: "cmp-ab",
    experiment_id: "exp-1",
    name: "A vs B",
    payload: { modelIds: ["mdl-1", "mdl-2"], backtestByModel: { "mdl-1": "bt-1", "mdl-2": "bt-2" } },
  };
  const after = resolveGuidedPlan({ folder, plan, overview, analytics, savedComparisons: [unrelated, qualifying] });
  assert.equal(after.stages.find((s) => s.id === "compare")!.status, "completed");
});

test("6. Failed generator run without dataset marks needs_attention; subsequent dataset completes Generate while noting prior failure", () => {
  const failedGen = { id: "gen-fail", tool: "generator", status: "failed" } as unknown as ReviewRun;
  const folder1 = makeFolder({
    member_ids: { model: [], dataset: [], run: ["gen-fail"] },
    expanded_member_ids: { model: [], dataset: [], run: ["gen-fail"] },
    counts: { models: 0, datasets: 0, runs: 1, total: 1, children: 0 },
  });
  const ov1 = makeOverview({ experiments: [folder1], runs: [failedGen] });
  const r1 = resolveGuidedPlan({
    folder: folder1,
    plan: makePlan(),
    overview: ov1,
    analytics: buildExperimentAnalytics(ov1, folder1.id),
  });
  assert.equal(r1.stages[0].status, "needs_attention");

  // Subsequent dataset added -> completed + preserves note of earlier failed run
  const ds = { id: "ds-ok", dataset_id: "ds-ok", name: "NVDA OK", symbols: "NVDA", kind: "train" } as unknown as ReviewDataset;
  const folder2 = makeFolder({
    member_ids: { model: [], dataset: ["ds-ok"], run: ["gen-fail"] },
    expanded_member_ids: { model: [], dataset: ["ds-ok"], run: ["gen-fail"] },
    counts: { models: 0, datasets: 1, runs: 1, total: 2, children: 0 },
  });
  const ov2 = makeOverview({ experiments: [folder2], datasets: [ds], runs: [failedGen] });
  const r2 = resolveGuidedPlan({
    folder: folder2,
    plan: makePlan(),
    overview: ov2,
    analytics: buildExperimentAnalytics(ov2, folder2.id),
  });
  assert.equal(r2.stages[0].status, "completed");
  assert.ok(r2.stages[0].evidence?.warning?.includes("failed"));
});

test("7. Ambiguous multiple models without active_model_id does NOT silently pick highest-return model", () => {
  const m1 = { id: "mdl-1", name: "Model A" } as unknown as ReviewModel;
  const m2 = { id: "mdl-2", name: "Model B" } as unknown as ReviewModel;
  const folder = makeFolder({
    member_ids: { model: ["mdl-1", "mdl-2"], dataset: [], run: [] },
    expanded_member_ids: { model: ["mdl-1", "mdl-2"], dataset: [], run: [] },
    counts: { models: 2, datasets: 0, runs: 0, total: 2, children: 0 },
  });
  const overview = makeOverview({ experiments: [folder], models: [m1, m2] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const resolved = resolveGuidedPlan({ folder, plan: makePlan(), overview, analytics });

  assert.equal(resolved.activeModel, null);
  assert.equal(resolved.ambiguousModels, true);
  assert.equal(resolved.primaryCta.label, "Select active model");
});

test("8. UX-004: Creating an unevaluated child model does NOT complete Improve; requires independent child evaluation + parent–child comparison", () => {
  const trParent = { id: "tr-parent", tool: "trainer", status: "succeeded", links: { model_id: "mdl-parent" } } as unknown as ReviewRun;
  const trChild = {
    id: "tr-child",
    tool: "trainer",
    status: "succeeded",
    links: { model_id: "mdl-child" },
    experiment: { parent_run_id: "tr-parent" },
  } as unknown as ReviewRun;
  const parent = { id: "mdl-parent", name: "Base NVDA CNN", symbols: "NVDA", training_run_id: "tr-parent" } as unknown as ReviewModel;
  const child = {
    id: "mdl-child",
    name: "NVDA CNN v2 (Improved)",
    symbols: "NVDA",
    training_run_id: "tr-child",
  } as unknown as ReviewModel;
  const makeBt = (id: string, modelId: string, ret: number) =>
    ({
      id,
      tool: "backtester",
      status: "succeeded",
      links: { model_id: modelId },
      backtest: {
        symbol: "NVDA",
        assumptions: { commission_pct: 0.01, slippage_pct: 0.005, tp_pct: 4, sl_pct: 2 },
        methodology: { id: "price_sim_v2", label: "Price simulation", evaluation_class: "independent_test", threshold_source: "validation_locked" },
        performance: { return_pct: ret, trades: 50 },
        period: { start: "2024-01-01", end: "2025-01-01" },
      },
    }) as unknown as ReviewRun;
  const btParent = makeBt("bt-p", "mdl-parent", 10.0);
  const folder = makeFolder({
    member_ids: { model: ["mdl-parent", "mdl-child"], dataset: [], run: ["tr-parent", "tr-child", "bt-p"] },
    expanded_member_ids: { model: ["mdl-parent", "mdl-child"], dataset: [], run: ["tr-parent", "tr-child", "bt-p"] },
    counts: { models: 2, datasets: 0, runs: 3, total: 5, children: 0 },
  });
  const overview = makeOverview({ experiments: [folder], models: [parent, child], runs: [trParent, trChild, btParent] });
  const analytics = buildExperimentAnalytics(overview, folder.id);
  const plan = makePlan({ active_model_id: "mdl-parent" });
  const resolved = resolveGuidedPlan({ folder, plan, overview, analytics, savedComparisons: [] });

  // Child created but unevaluated -> in_progress (NOT completed!)
  const improveStage = resolved.stages.find((s) => s.id === "improve")!;
  assert.equal(improveStage.status, "in_progress");
  assert.equal(improveStage.action?.label, "Backtest child model");
  assert.ok(improveStage.action?.href.includes("modelId=mdl-child"));

  // Once child is independently evaluated AND compared with parent (lower return = no_improvement) -> completed with honest outcome!
  const btChild = makeBt("bt-c", "mdl-child", 6.5);
  const folder2 = makeFolder({
    member_ids: { model: ["mdl-parent", "mdl-child"], dataset: [], run: ["tr-parent", "tr-child", "bt-p", "bt-c"] },
    expanded_member_ids: { model: ["mdl-parent", "mdl-child"], dataset: [], run: ["tr-parent", "tr-child", "bt-p", "bt-c"] },
    counts: { models: 2, datasets: 0, runs: 4, total: 6, children: 0 },
  });
  const ov2 = makeOverview({ experiments: [folder2], models: [parent, child], runs: [trParent, trChild, btParent, btChild] });
  const cmp: ExperimentSavedComparison = {
    id: "cmp-pc",
    experiment_id: "exp-1",
    name: "Parent vs Child",
    payload: { modelIds: ["mdl-parent", "mdl-child"], backtestByModel: { "mdl-parent": "bt-p", "mdl-child": "bt-c" } },
  };
  const completed = resolveGuidedPlan({
    folder: folder2,
    plan,
    overview: ov2,
    analytics: buildExperimentAnalytics(ov2, folder2.id),
    savedComparisons: [cmp],
  });
  const doneImprove = completed.stages.find((s) => s.id === "improve")!;
  assert.equal(doneImprove.status, "completed");
  assert.equal(doneImprove.evidence?.outcome, "no_improvement");
});
