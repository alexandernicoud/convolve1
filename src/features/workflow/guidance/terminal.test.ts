import assert from "node:assert/strict";
import test from "node:test";
import {
  composeTerminal,
  earnedTerminal,
  enqueueTerminal,
  presentTerminal,
  recordedFacts,
  rememberTerminal,
  sanitizeDetail,
  type TerminalDraft,
} from "./terminal";

function draft(over: Partial<TerminalDraft> = {}): TerminalDraft {
  return {
    runId: "run-a",
    instrument: "train",
    status: "succeeded",
    identity: "Model A",
    artifactReady: true,
    facts: [],
    ...over,
  };
}

test("a terminal dialog requires a run that was watched while active", () => {
  assert.equal(earnedTerminal({ watchedActive: false, status: "succeeded" }), false);
  assert.equal(earnedTerminal({ watchedActive: true, status: "succeeded" }), true);
  assert.equal(earnedTerminal({ watchedActive: true, status: "uncertain" }), false);
  assert.equal(earnedTerminal({ watchedActive: true, status: "running" }), false);
  assert.equal(earnedTerminal({ watchedActive: true, status: null }), false);
});

test("success without an artifact does not offer the next instrument", () => {
  const ready = composeTerminal(draft({
    primary: { label: "Configure analysis", href: "/tools/analysis", kind: "continue" },
  }), 1);
  assert.equal(ready.headline, "Your model is ready to investigate");
  assert.equal(ready.primary?.href, "/tools/analysis");
  const missing = composeTerminal(draft({
    artifactReady: false,
    primary: { label: "Configure analysis", href: "/tools/analysis", kind: "continue" },
    secondary: [{ label: "Open the run", href: "/tools/trainer/runs/run-a", kind: "inspect" }],
  }), 2);
  assert.equal(missing.headline, "The run finished");
  assert.equal(missing.primary, null);
  assert.equal(missing.secondary[0]?.kind, "inspect");
});

test("failure, interruption and cancellation stay distinct", () => {
  assert.equal(composeTerminal(draft({ status: "failed", detail: "disk full" }), 1).headline, "This run did not finish");
  const open = composeTerminal(draft({ status: "interrupted", recoverable: true }), 1);
  const closed = composeTerminal(draft({ status: "interrupted", recoverable: false }), 1);
  assert.equal(open.headline, "A recovery checkpoint is recorded");
  assert.match(closed.context, /No resume checkpoint/);
  assert.equal(composeTerminal(draft({ status: "cancelled" }), 1).headline, "This run was cancelled");
  assert.equal(composeTerminal(draft({ runId: "preview:failed", status: "failed", preview: true }), 1).headline, "This run did not finish");
});

test("generator readiness uses the training-data headline only when the artifact is ready", () => {
  assert.equal(composeTerminal(draft({ instrument: "generate", artifactReady: true }), 1).headline, "Your training data is ready");
  assert.equal(composeTerminal(draft({ instrument: "generate", artifactReady: false }), 1).headline, "The run finished");
  assert.equal(composeTerminal(draft({ runId: "preview:generator", instrument: "generate", artifactReady: true, preview: true }), 1).headline, "Completion preview");
  assert.equal(
    composeTerminal(draft({ instrument: "generate", artifactReady: true, preview: true, facts: [{ label: "Charts", value: "12" }] }), 1).headline,
    "Your training data is ready",
  );
});

test("one dialog is presented and an acknowledgement holds that event", () => {
  const first = composeTerminal(draft({ runId: "run-a" }), 1);
  const second = composeTerminal(draft({ runId: "run-b", instrument: "evaluate" }), 2);
  const queue = enqueueTerminal(enqueueTerminal([], first), second);
  const preview = composeTerminal(draft({ runId: "preview:trainer", preview: true }), 0);
  assert.equal(enqueueTerminal(enqueueTerminal([], preview), first).some((item) => item.draft.preview), false);
  const recordedPreview = composeTerminal(draft({ runId: "job-1", instrument: "analyse", preview: true, facts: [{ label: "Instrument", value: "Grad-CAM" }] }), 4);
  assert.equal(enqueueTerminal(enqueueTerminal([], preview), recordedPreview).some((item) => item.draft.runId.startsWith("preview:")), false);
  assert.equal(enqueueTerminal(enqueueTerminal([], preview), recordedPreview)[0]?.draft.runId, "job-1");
  assert.equal(presentTerminal({ queue, acknowledged: {}, blocked: true }), null);
  assert.equal(presentTerminal({ queue, acknowledged: {}, blocked: false })?.id, first.id);
  const acknowledged = rememberTerminal({}, first.id, 3);
  assert.equal(presentTerminal({ queue, acknowledged, blocked: false })?.draft.runId, "run-b");
});

test("sensitive error text is not copied into the dialog", () => {
  assert.equal(sanitizeDetail("Bearer abc.def"), "An error was recorded. The run page has the diagnostic detail.");
  assert.equal(sanitizeDetail("No bars for the window"), "No bars for the window");
  assert.equal(recordedFacts([{ label: "Precision", value: null }, { label: "Epoch", value: 4 }])[0]?.value, "4");
});
