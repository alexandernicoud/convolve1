import assert from "node:assert/strict";
import test from "node:test";
import { resolveWelcome, type WelcomeInput } from "./resolveWelcome";

const emptyCounts = { datasets: 0, models: 0, runs: 0, bots: 0, experiments: 0 };
const someCounts = { datasets: 2, models: 1, runs: 4, bots: 0, experiments: 1 };

function input(patch: Partial<WelcomeInput> = {}): WelcomeInput {
  return {
    overview: "ready",
    counts: emptyCounts,
    live: [],
    explicit: null,
    ...patch,
  };
}

test("a missing overview is not treated as an empty account", () => {
  assert.equal(resolveWelcome(input({ overview: "loading", counts: someCounts })).kind, "loading");
  assert.equal(resolveWelcome(input({ overview: "unavailable", counts: someCounts })).kind, "unavailable");
});

test("a historical running row is not a live session", () => {
  const model = resolveWelcome(input({ counts: someCounts }));
  assert.equal(model.kind, "choose");
});

test("a tracked running job is the running welcome, including when overview failed", () => {
  const live = [{ id: "run-1", tool: "trainer", status: "running", progress: 0.4, route: "/tools/trainer/runs/run-1" }];
  const ready = resolveWelcome(input({ live }));
  assert.equal(ready.kind, "running");
  if (ready.kind === "running") {
    assert.equal(ready.tool, "Trainer");
    assert.equal(ready.progress, "40% recorded");
    assert.equal(ready.to, "/tools/trainer/runs/run-1");
  }
  const failed = resolveWelcome(input({ overview: "unavailable", live }));
  assert.equal(failed.kind, "running");
});

test("interruption, failure and cancellation stay distinct and do not promise a missing checkpoint", () => {
  const interrupted = resolveWelcome(input({
    explicit: {
      title: "Selected model",
      stage: "Training · interrupted",
      actionLabel: "Open the interrupted run",
      to: "/tools/trainer/runs/run-2",
      run: { id: "run-2", tool: "trainer", status: "interrupted", recovery: { retry_only: true }, route: "/tools/trainer/runs/run-2" },
    },
  }));
  assert.equal(interrupted.kind, "attention");
  if (interrupted.kind === "attention") {
    assert.equal(interrupted.status, "interrupted");
    assert.match(interrupted.note, /cannot resume/);
    assert.equal(interrupted.note.includes("guaranteed"), false);
  }

  const failed = resolveWelcome(input({
    explicit: {
      title: "Backtest",
      stage: null,
      actionLabel: "Open this run",
      to: "/tools/backtester/runs/run-3",
      run: { id: "run-3", tool: "backtester", status: "failed", route: "/tools/backtester/runs/run-3" },
    },
  }));
  assert.equal(failed.kind, "attention");
  if (failed.kind === "attention") assert.match(failed.note, /failed/);

  const cancelled = resolveWelcome(input({
    live: [{ id: "run-4", tool: "trainer", status: "cancelled" }],
    explicit: {
      title: "Training",
      stage: null,
      actionLabel: "Open this run",
      to: "/tools/trainer/runs/run-4",
      run: { id: "run-4", tool: "trainer", status: "cancelled" },
    },
  }));
  assert.equal(cancelled.kind, "attention");
  if (cancelled.kind === "attention") assert.match(cancelled.note, /cancelled/);
});

test("a previously observed completion is one welcome, and it does not outrank a live or interrupted session", () => {
  const review = {
    title: "Training",
    to: "/tools/trainer/runs/run-9",
    eventId: "train::run-9::succeeded",
    extra: 2,
  };
  const completed = resolveWelcome(input({ counts: someCounts, review, explicit: {
    title: "MSFT charts",
    stage: "Dataset · recorded",
    actionLabel: "Train on this dataset",
    to: "/tools/trainer?datasetId=ds1",
    run: null,
  } }));
  assert.equal(completed.kind, "review");
  if (completed.kind === "review") assert.equal(completed.extra, 2);
  const loading = resolveWelcome(input({ overview: "loading", review }));
  assert.equal(loading.kind, "loading");
  const interrupted = resolveWelcome(input({
    review,
    explicit: {
      title: "Training",
      stage: null,
      actionLabel: "Open the interrupted run",
      to: "/tools/trainer/runs/run-2",
      run: { id: "run-2", tool: "trainer", status: "interrupted", recovery: { retry_only: true }, route: "/tools/trainer/runs/run-2" },
    },
  }));
  assert.equal(interrupted.kind, "attention");
});

test("an explicit selection continues, and research without one asks for a choice", () => {
  const selected = resolveWelcome(input({
    counts: someCounts,
    explicit: {
      title: "MSFT charts",
      stage: "Dataset · recorded",
      actionLabel: "Train on this dataset",
      to: "/tools/trainer?datasetId=ds1",
      run: null,
    },
  }));
  assert.equal(selected.kind, "continue");
  if (selected.kind === "continue") assert.equal(selected.to, "/tools/trainer?datasetId=ds1");
  assert.equal(resolveWelcome(input({ counts: someCounts })).kind, "choose");
  assert.equal(resolveWelcome(input()).kind, "empty");
});

test("a recorded checkpoint is described as approximate", () => {
  const model = resolveWelcome(input({
    explicit: {
      title: "Training",
      stage: "Training · interrupted",
      actionLabel: "Open the interrupted run",
      to: "/tools/trainer/runs/run-5",
      run: { id: "run-5", tool: "trainer", status: "interrupted", recovery: { resumable_from_epoch: 3 }, route: "/tools/trainer/runs/run-5" },
    },
  }));
  assert.equal(model.kind, "attention");
  if (model.kind === "attention") {
    assert.match(model.note, /epoch 3/);
    assert.match(model.note, /approximate/);
  }
});
