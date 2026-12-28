import assert from "node:assert/strict";
import test from "node:test";
import { reconcileObserved, rememberObserved, researchDestination, shouldPersistRoute, type ObservedActive } from "./continuity";

function observed(runId: string, observedAt: number): ObservedActive {
  return { runId, instrument: "train", route: `/tools/trainer/runs/${runId}`, observedAt };
}

test("a research destination drops preview fixtures and rejects external urls", () => {
  assert.equal(researchDestination("/tools/trainer", "?datasetId=ds1&terminalPreview=trainer"), "/tools/trainer?datasetId=ds1");
  assert.equal(researchDestination("/tools/analysis/runs/lab?terminalPreview=analysis&session=lab"), "/tools/analysis/runs/lab?session=lab");
  assert.equal(researchDestination("https://example.com/tools/trainer"), null);
  assert.equal(researchDestination("/dashboard"), null);
});

test("only a run observed as active can become a return milestone", () => {
  const observedRuns = rememberObserved([], observed("run-live", 10));
  const missed = reconcileObserved({
    observed: observedRuns,
    recorded: [
      { id: "run-live", status: "succeeded", tool: "trainer", route: "/tools/trainer/runs/run-live" },
      { id: "historical", status: "succeeded", tool: "trainer" },
    ],
    acknowledged: {},
    recordedReady: true,
  });
  assert.equal(missed.milestone?.runId, "run-live");
  assert.equal(missed.milestone?.returned, true);
  assert.equal(missed.milestone?.artifactReady, false);
  assert.equal(missed.stillActive.length, 0);
  const historical = reconcileObserved({
    observed: [],
    recorded: [{ id: "historical", status: "succeeded", tool: "trainer" }],
    acknowledged: {},
    recordedReady: true,
  });
  assert.equal(historical.milestone, null);
});

test("a failed overview does not turn an observed run into a finished one", () => {
  const open = reconcileObserved({
    observed: [observed("run-live", 10)],
    recorded: [],
    acknowledged: {},
    recordedReady: false,
  });
  assert.equal(open.milestone, null);
  assert.equal(open.stillActive[0]?.runId, "run-live");
});

test("several finished observations produce one milestone and keep an uncertain run", () => {
  const many = [
    observed("older", 1),
    observed("newer", 5),
    observed("still", 4),
    observed("missing", 3),
  ];
  const result = reconcileObserved({
    observed: many,
    recorded: [
      { id: "older", status: "succeeded", tool: "trainer" },
      { id: "newer", status: "failed", tool: "backtester" },
      { id: "still", status: "running", tool: "trainer" },
    ],
    acknowledged: { "train::older::succeeded": 9 },
    recordedReady: true,
    preferredRunId: "older",
  });
  assert.equal(result.milestone?.runId, "newer");
  assert.deepEqual(result.stillActive.map((item) => item.runId).sort(), ["missing", "still"]);
});

test("inspecting a different result does not replace a selected asset", () => {
  const stored = { kind: "dataset", id: "dataset-1" };
  assert.equal(shouldPersistRoute({
    stored,
    route: { kind: "run", id: "backtest-1" },
    pathname: "/tools/backtester/runs/backtest-1",
    search: "",
  }), false);
  assert.equal(shouldPersistRoute({
    stored,
    route: { kind: "dataset", id: "dataset-2" },
    pathname: "/tools/trainer",
    search: "?datasetId=dataset-2",
  }), true);
  assert.equal(shouldPersistRoute({
    stored: null,
    route: { kind: "run", id: "backtest-1" },
    pathname: "/tools/backtester/runs/backtest-1",
    search: "",
  }), true);
  assert.equal(shouldPersistRoute({
    stored,
    route: { kind: "run", id: "trained-run" },
    pathname: "/tools/analysis/runs/lab-session",
    search: "?model=trained:trained-run&dataset=dataset-9&image=chart.png",
  }), false);
});
