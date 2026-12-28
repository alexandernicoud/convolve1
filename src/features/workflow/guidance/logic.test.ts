import assert from "node:assert/strict";
import test from "node:test";
import { chooseGuidance, computationOccupies, idleReady, overlayBlocks, periodFacts, presentGuidance, rememberDismissal, retainedShown, waitingReady, type Guidance } from "./logic";

function item(partial: Partial<Guidance> & Pick<Guidance, "id" | "priority">): Guidance {
  return {
    instrument: "generate",
    contextKey: "ctx",
    purpose: "purpose",
    headline: "headline",
    explanation: "explanation",
    primaryLabel: "Open",
    primaryTarget: "field",
    ...partial,
  };
}

test("one intervention: missing configuration outranks explanation", () => {
  const chosen = chooseGuidance(
    [item({ id: "explain", priority: 4 }), item({ id: "missing", priority: 1 }), item({ id: "compat", priority: 2 })],
    {},
  );
  assert.equal(chosen?.id, "missing");
});

test("a dismissed decision stays closed and a different context can open", () => {
  const current = item({ id: "label", priority: 4, contextKey: "INTC:7" });
  const next = item({ id: "label", priority: 4, contextKey: "MSFT:7" });
  const dismissed = rememberDismissal({}, current, 1);
  assert.equal(chooseGuidance([current, next], dismissed)?.contextKey, "MSFT:7");
  assert.equal(chooseGuidance([current], dismissed), null);
});

test("no useful guidance publishes nothing", () => {
  assert.equal(chooseGuidance([], {}), null);
});

test("idle requires a visible, unobstructed interval", () => {
  assert.equal(idleReady({ enabled: true, idleForMs: 45_000, hidden: false, overlay: false }), true);
  assert.equal(idleReady({ enabled: true, idleForMs: 44_999, hidden: false, overlay: false }), false);
  assert.equal(idleReady({ enabled: true, idleForMs: 45_000, hidden: true, overlay: false }), false);
  assert.equal(idleReady({ enabled: true, idleForMs: 45_000, hidden: false, overlay: true }), false);
  assert.equal(idleReady({ enabled: false, idleForMs: 45_000, hidden: false, overlay: false }), false);
});

test("dismissal memory stays bounded", () => {
  let map: Record<string, number> = {};
  for (let i = 0; i < 45; i += 1) map = rememberDismissal(map, item({ id: "a", priority: 4, contextKey: String(i) }), i);
  assert.equal(Object.keys(map).length, 40);
  assert.equal(map["a::0"], undefined);
  assert.equal(map["a::44"], 44);
});

function present(partial: Partial<Parameters<typeof presentGuidance>[0]> = {}) {
  return presentGuidance({
    items: [],
    dismissed: {},
    configurationIdle: false,
    computationOccupies: false,
    computationReady: false,
    holdRunId: null,
    topicId: null,
    ...partial,
  });
}

test("waiting guidance needs a minute of observed active computation", () => {
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "running", observedForMs: 60_000 }), true);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "running", observedForMs: 59_999 }), false);
  assert.equal(waitingReady({ account: true, hidden: true, overlay: false, status: "running", observedForMs: 60_000 }), false);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: true, status: "queued", observedForMs: 60_000 }), false);
  assert.equal(waitingReady({ account: false, hidden: false, overlay: false, status: "running", observedForMs: 60_000 }), false);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "uncertain", observedForMs: 120_000 }), false);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "succeeded", observedForMs: 120_000 }), false);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "failed", observedForMs: 120_000 }), false);
  assert.equal(waitingReady({ account: true, hidden: false, overlay: false, status: "cancelled", observedForMs: 120_000 }), false);
});

test("an active computation suppresses configuration guidance until it is ready", () => {
  const config = item({ id: "missing", priority: 1 });
  const waiting = item({ id: "wait", priority: 3, lane: "computation", runId: "run-a", contextKey: "run-a" });
  assert.equal(present({ items: [config, waiting], configurationIdle: true, computationOccupies: true, computationReady: false }), null);
  assert.equal(present({ items: [config, waiting], configurationIdle: true, computationOccupies: true, computationReady: true })?.id, "wait");
  assert.equal(present({ items: [config], configurationIdle: true })?.id, "missing");
});

test("dismissing a waiting card holds the rest of that run", () => {
  const first = item({ id: "wait.a", priority: 3, lane: "computation", runId: "run-a", contextKey: "run-a" });
  const second = item({ id: "wait.b", priority: 4, lane: "computation", runId: "run-a", contextKey: "run-a" });
  const other = item({ id: "wait.a", priority: 3, lane: "computation", runId: "run-b", contextKey: "run-b" });
  const dismissed = rememberDismissal({}, first, 1);
  assert.equal(present({ items: [second], dismissed, computationOccupies: true, computationReady: true }), null);
  assert.equal(present({ items: [second], dismissed, computationOccupies: true, computationReady: true, topicId: "wait.b" })?.id, "wait.b");
  assert.equal(present({ items: [other], dismissed, computationOccupies: true, computationReady: true })?.runId, "run-b");
});

test("a resolved configuration removes obsolete guidance", () => {
  const shown = item({ id: "missing", priority: 1, contextKey: "none" });
  assert.equal(retainedShown(shown, [shown]), shown);
  assert.equal(retainedShown(shown, [item({ id: "explain", priority: 4, contextKey: "ready" })]), null);
});

test("a closed dialog does not count as an overlay", () => {
  assert.equal(overlayBlocks({ hiddenAttr: false, ariaHidden: null, dataState: "closed", display: "block", visibility: "visible", opacity: "1", hasBox: true }), false);
  assert.equal(overlayBlocks({ hiddenAttr: true, ariaHidden: null, dataState: "open", display: "block", visibility: "visible", opacity: "1", hasBox: true }), false);
  assert.equal(overlayBlocks({ hiddenAttr: false, ariaHidden: "true", dataState: null, display: "none", visibility: "hidden", opacity: "0", hasBox: false }), false);
  assert.equal(overlayBlocks({ hiddenAttr: false, ariaHidden: null, dataState: "open", display: "block", visibility: "visible", opacity: "1", hasBox: true }), true);
  assert.equal(computationOccupies("uncertain"), true);
  assert.equal(computationOccupies("succeeded"), false);
});

test("period facts do not invent independence", () => {
  assert.equal(periodFacts({ trainingDataset: true, trainingStart: "2020-01-01", trainingEnd: "2021-01-01", testStart: "2022-01-01", testEnd: "2023-01-01" }).trainingDataset, true);
  const overlap = periodFacts({ trainingStart: "2020-01-01", trainingEnd: "2021-06-01", testStart: "2021-01-01", testEnd: "2022-01-01" });
  assert.equal(overlap.overlap, true);
  assert.equal(overlap.incomplete, false);
  const gap = periodFacts({ trainingStart: "2020-01-01", trainingEnd: "2020-12-31", testStart: "2021-01-01", testEnd: "2021-12-31" });
  assert.equal(gap.overlap, false);
  assert.equal(gap.incomplete, false);
  const missing = periodFacts({ trainingStart: "2020-01-01", testStart: "2021-01-01", testEnd: "2021-12-31" });
  assert.equal(missing.incomplete, true);
  assert.equal(missing.overlap, false);
});
