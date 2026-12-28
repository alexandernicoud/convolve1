import test from "node:test";
import assert from "node:assert/strict";
import { applyPollOutcome, emptyComputationView } from "@/features/reliability/computationStatus";
import { buildBt02Fixture, resolveBacktestIdentity } from "./BacktestLiveSession";

test("BT-02 resolves human-readable titles from persisted metadata instead of raw run IDs", () => {
  const runId = "911aa8bf-2676-4f29-a606-101649887363";
  const fx = buildBt02Fixture("live", runId);
  const id = resolveBacktestIdentity({
    runId,
    status: fx.status,
    summary: null,
    overview: null,
    fallbackExperimentId: "exp_nvda_01",
  });

  assert.equal(id.title, "NVDA · NVDA-CNN-ResNet18-v2");
  assert.equal(id.title.includes("911aa8bf"), false);
  assert.deepEqual(id.symbols, ["NVDA"]);
  assert.equal(id.experimentId, "exp_nvda_01");
});

test("BT-02 prefers authoritative backend experiment_folder_id over fallback query param", () => {
  const fx = buildBt02Fixture("live", "run_1");
  fx.status.experiment_folder_id = "exp_authoritative";
  const id = resolveBacktestIdentity({
    runId: "run_1",
    status: fx.status,
    summary: null,
    overview: null,
    fallbackExperimentId: "exp_stale_query",
  });

  assert.equal(id.experimentId, "exp_authoritative");
});

test("BT-02 retains last confirmed status and progress across temporary disconnection", () => {
  let view = emptyComputationView("run_1");
  view = applyPollOutcome(view, "run_1", { ok: true, status: "running", progress: 0.62, at: 1_700_000_000_000 });
  assert.equal(view.status, "running");
  assert.equal(view.progress, 0.62);
  assert.equal(view.communicationUncertain, false);

  view = applyPollOutcome(view, "run_1", { ok: false, error: new Error("timeout") });
  assert.equal(view.status, "running");
  assert.equal(view.progress, 0.62);
  assert.equal(view.communicationUncertain, true);
});

test("BT-02 distinguishes queued, live, disconnected, and failed controlled fixtures", () => {
  const queued = buildBt02Fixture("queued", "run_q");
  assert.equal(queued.status.status, "queued");
  assert.equal(queued.status.progress, 0);
  assert.equal(queued.status.units_done, null);

  const live = buildBt02Fixture("live", "run_l");
  assert.equal(live.status.status, "running");
  assert.equal(live.status.stage, "inference");
  assert.equal(live.status.units_done, 378);
  assert.equal(live.status.units_total, 496);

  const disc = buildBt02Fixture("disconnected", "run_d");
  assert.equal(disc.status.status, "running");
  assert.ok(disc.pollError);

  const failed = buildBt02Fixture("failed", "run_f");
  assert.equal(failed.status.status, "failed");
  assert.equal(failed.status.terminal, true);
});
