import assert from "node:assert/strict";
import { test, before } from "node:test";
import {
  clearOperation,
  decideOperationAction,
  duplicateSubmissionRunId,
  fingerprintFromBody,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  listOpenOperations,
  markOperationOutcome,
  openOperationForTool,
  operationConflictFromError,
  operationFingerprint,
  OPERATION_UNRESOLVED_TTL_MS,
  RECENT_AMBIGUOUS_WINDOW_MS,
  rememberOperation,
  retireOpenOperations,
  type ReconcileResult,
  type ResearchOperation,
} from "./operationIdentity.ts";

before(() => {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    dispatchEvent: () => true,
  };
});

test("account-scoped open operations survive mark ambiguous and prefer latest", () => {
  const account = "acct-u7-test";
  clearOperation(account, "op-1");
  clearOperation(account, "op-2");
  rememberOperation({
    operationId: "op-1",
    tool: "trainer",
    accountId: account,
    expectedCredits: 10,
    outcome: "ambiguous",
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
  });
  rememberOperation({
    operationId: "op-2",
    tool: "trainer",
    accountId: account,
    expectedCredits: 10,
    outcome: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  assert.equal(listOpenOperations(account, "trainer").length, 2);
  const open = openOperationForTool(account, "trainer");
  assert.ok(open && (open.operationId === "op-1" || open.operationId === "op-2"));
  markOperationOutcome(account, open!.operationId, "accepted", { runId: "run-9" });
  const remaining = openOperationForTool(account, "trainer");
  assert.ok(remaining);
  assert.notEqual(remaining!.operationId, open!.operationId);
  assert.equal(listOpenOperations("other-account", "trainer").length, 0);
  clearOperation(account, "op-1");
  clearOperation(account, "op-2");
});

test("duplicate submission and payload mismatch helpers read ApiError-shaped objects", () => {
  assert.equal(isDuplicateSubmission({ refusal: "duplicate_submission", runId: "r1" }), true);
  assert.equal(duplicateSubmissionRunId({ refusal: "duplicate_submission", runId: "r1" }), "r1");
  assert.equal(duplicateSubmissionRunId({ detail: { code: "duplicate_submission", run_id: "r2" } }), "r2");
  assert.equal(isDuplicateSubmission({ refusal: "busy" }), false);

  const mismatchErr = Object.assign(new Error("Operation already used"), {
    status: 409,
    refusal: "operation_payload_mismatch",
    runId: "20261215_141145_584320",
    detail: { code: "operation_payload_mismatch", run_id: "20261215_141145_584320" },
  });
  assert.equal(isOperationPayloadMismatch(mismatchErr), true);
  const conflict = operationConflictFromError(mismatchErr);
  assert.equal(conflict?.existingRunId, "20261215_141145_584320");
  assert.equal(isOperationPayloadMismatch({ refusal: "duplicate_submission" }), false);
});

test("unresolved operation retention matches 30-day server window", () => {
  assert.equal(OPERATION_UNRESOLVED_TTL_MS, 30 * 24 * 60 * 60 * 1000);
  const account = "acct-u7r-ttl";
  const old = Date.now() - 20 * 24 * 60 * 60 * 1000;
  rememberOperation({
    operationId: "op-old",
    tool: "generator",
    accountId: account,
    expectedCredits: 1,
    outcome: "ambiguous",
    createdAt: old,
    updatedAt: old,
  });
  assert.equal(listOpenOperations(account, "generator").length, 1);
  clearOperation(account, "op-old");
});

test("operationFingerprint is canonical and distinguishes material config/experiment changes", () => {
  const a1 = operationFingerprint("trainer", {
    dataset_id: "ds_nvda_1",
    epochs: 12,
    experiment_folder_id: "nvda-001",
    selection_metric: "val_accuracy",
  });
  const a2 = operationFingerprint("trainer", {
    selection_metric: "val_accuracy",
    experiment_folder_id: "nvda-001",
    epochs: 12,
    dataset_id: "ds_nvda_1",
    unused: undefined,
  });
  const b = operationFingerprint("trainer", {
    dataset_id: "ds_nvda_1",
    epochs: 12,
    experiment_folder_id: "nvda-001",
    selection_metric: "val_precision",
  });
  const c = operationFingerprint("trainer", {
    dataset_id: "ds_nvda_1",
    epochs: 12,
    experiment_folder_id: "other-exp",
    selection_metric: "val_accuracy",
  });
  assert.equal(a1, a2);
  assert.notEqual(a1, b);
  assert.notEqual(a1, c);
  assert.equal(
    fingerprintFromBody("trainer", JSON.stringify({ dataset_id: "ds_nvda_1", epochs: 12, experiment_folder_id: "nvda-001", selection_metric: "val_accuracy" })),
    a1,
  );
});

test("NVDA_001 regression: stale prior accepted Trainer op is retired and new computation gets fresh ID", () => {
  const now = Date.now();
  const stalePendingFromDec15: ResearchOperation = {
    operationId: "23877029-eecb-4273-a606-70ada24dc03c",
    tool: "trainer",
    accountId: "acct-owner",
    expectedCredits: 10,
    // Pre-fix record had no fingerprint and stayed pending after HTTP 200.
    outcome: "pending",
    createdAt: now - 3 * 24 * 60 * 60 * 1000,
    updatedAt: now - 3 * 24 * 60 * 60 * 1000,
  };
  const reconcileAccepted: ReconcileResult = {
    operation_id: stalePendingFromDec15.operationId,
    outcome: "accepted",
    run_id: "20261215_141145_584320",
    tool: "trainer",
    status: "succeeded",
    charged: true,
    route: "/tools/trainer/runs/20261215_141145_584320",
    message: "Accepted",
  };
  const nextFp = operationFingerprint("trainer", { dataset_id: "nvda_ds", experiment_folder_id: "nvda_001" });
  const decision = decideOperationAction({
    open: stalePendingFromDec15,
    nextFingerprint: nextFp,
    reconcile: reconcileAccepted,
    now,
  });
  assert.equal(decision.action, "mint_fresh");
  assert.equal(decision.settleOpen?.outcome, "accepted");
  assert.equal(decision.settleOpen?.runId, "20261215_141145_584320");
});

test("decideOperationAction preserves original ID exclusively for retries of the same unresolved submission", () => {
  const now = Date.now();
  const fpA = operationFingerprint("trainer", { dataset_id: "ds-a", epochs: 10 });
  const fpB = operationFingerprint("trainer", { dataset_id: "ds-b", epochs: 10 });
  const ambiguousA: ResearchOperation = {
    operationId: "op-a",
    tool: "trainer",
    accountId: "acct-1",
    expectedCredits: 10,
    fingerprint: fpA,
    outcome: "ambiguous",
    createdAt: now - 15_000,
    updatedAt: now - 15_000,
  };
  const unresolved: ReconcileResult = {
    operation_id: "op-a",
    outcome: "unresolved",
    run_id: null,
    tool: null,
    status: null,
    charged: false,
    message: "No run registered yet",
  };

  // Same payload retry -> reuse original ID (duplicate-charge protection).
  const sameRetry = decideOperationAction({ open: ambiguousA, nextFingerprint: fpA, reconcile: unresolved, now });
  assert.equal(sameRetry.action, "reuse_id");
  assert.equal(sameRetry.operationId, "op-a");

  // Different payload while recent network error is still ambiguous -> require reconciliation (never reuse mismatched ID!).
  const diffRecent = decideOperationAction({ open: ambiguousA, nextFingerprint: fpB, reconcile: unresolved, now });
  assert.equal(diffRecent.action, "require_reconciliation");
  assert.equal(diffRecent.operationId, "op-a");

  // Same payload when server actually accepted it -> already_accepted (prevent duplicate charge!).
  const acceptedA: ReconcileResult = {
    operation_id: "op-a",
    outcome: "accepted",
    run_id: "run-a",
    tool: "trainer",
    status: "running",
    charged: true,
    message: "Accepted",
  };
  const sameAccepted = decideOperationAction({ open: ambiguousA, nextFingerprint: fpA, reconcile: acceptedA, now });
  assert.equal(sameAccepted.action, "already_accepted");
  assert.equal(sameAccepted.runId, "run-a");

  // Different payload when server already accepted op-a -> settle op-a as accepted and mint fresh ID for B!
  const diffAccepted = decideOperationAction({ open: ambiguousA, nextFingerprint: fpB, reconcile: acceptedA, now });
  assert.equal(diffAccepted.action, "mint_fresh");
  assert.equal(diffAccepted.settleOpen?.outcome, "accepted");
  assert.equal(diffAccepted.settleOpen?.runId, "run-a");

  // Older ambiguous op confirmed absent on server after in-flight window -> retire and mint fresh for B.
  const oldAmbiguous: ResearchOperation = {
    ...ambiguousA,
    updatedAt: now - RECENT_AMBIGUOUS_WINDOW_MS - 5000,
  };
  const diffOld = decideOperationAction({ open: oldAmbiguous, nextFingerprint: fpB, reconcile: unresolved, now });
  assert.equal(diffOld.action, "mint_fresh");
  assert.equal(diffOld.settleOpen?.outcome, "rejected");

  // Explicit recovery CTA ("Start with fresh operation ID") always settles and mints fresh.
  const explicit = decideOperationAction({
    open: ambiguousA,
    nextFingerprint: fpB,
    reconcile: unresolved,
    now,
    explicitFresh: true,
  });
  assert.equal(explicit.action, "mint_fresh");
  assert.equal(explicit.settleOpen?.outcome, "rejected");
});

test("retireOpenOperations clears stuck tool operations without affecting other tools", () => {
  const acct = "acct-retire";
  rememberOperation({
    operationId: "op-tr",
    tool: "trainer",
    accountId: acct,
    expectedCredits: 5,
    outcome: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  rememberOperation({
    operationId: "op-bt",
    tool: "backtester",
    accountId: acct,
    expectedCredits: 5,
    outcome: "ambiguous",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  retireOpenOperations(acct, "trainer", "rejected");
  assert.equal(listOpenOperations(acct, "trainer").length, 0);
  assert.equal(listOpenOperations(acct, "backtester").length, 1);
  clearOperation(acct, "op-tr");
  clearOperation(acct, "op-bt");
});
