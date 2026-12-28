/**
 * Durable account-scoped research operation identity (U7 / U7-R).
 *
 * Complements the short-lived in-memory Idempotency-Key window in creditsStore.
 * Survives refresh, navigation, and reconnection beyond 60s for the same account.
 * Never auto-resubmits; reconciliation is read-only.
 *
 * Lifecycle invariant:
 * - Every intentional new computation receives a fresh operationId.
 * - An existing operationId is reused ONLY when retrying the exact same
 *   unresolved submission (matching tool + payload fingerprint).
 * - Definitive HTTP outcomes (2xx accepted, 4xx pre-creation refusals, 409
 *   duplicate/mismatch) immediately settle the durable record so stale keys
 *   cannot block subsequent computations.
 */

export type OperationOutcome = "pending" | "ambiguous" | "accepted" | "rejected" | "unresolved";

export type ResearchOperation = {
  operationId: string;
  tool: string;
  accountId: string;
  expectedCredits: number;
  fingerprint?: string;
  outcome: OperationOutcome;
  runId?: string | null;
  route?: string | null;
  createdAt: number;
  updatedAt: number;
};

const STORAGE_KEY = "convolve:research-ops:v1";
export const OPERATION_CHANGE_EVENT = "convolve:research-ops-changed";

/**
 * Unresolved / ambiguous mappings stay available for reconciliation.
 * Aligned with server OPERATION_LOOKUP_RETENTION (30 days). Client prune must not
 * invent a shorter window that makes an unresolved chargeable operation look safe to repeat.
 */
export const OPERATION_UNRESOLVED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Accepted / rejected records are trimmed sooner. */
const RESOLVED_TTL_MS = 24 * 60 * 60 * 1000;
/** Recent ambiguous network error window where a request could still be in flight. */
export const RECENT_AMBIGUOUS_WINDOW_MS = 2 * 60 * 1000;
/** Legacy records (pre-fingerprint) still active within this window require explicit reconnect. */
const LEGACY_ACTIVE_WINDOW_MS = 5 * 60 * 1000;

const TERMINAL_RUN_STATUSES = new Set(["succeeded", "done", "completed", "failed", "error", "cancelled", "canceled", "interrupted"]);

function emitChange(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new Event(OPERATION_CHANGE_EVENT));
  } catch {
    /* non-DOM test environment */
  }
}

function readAll(): ResearchOperation[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ResearchOperation[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(rows: ResearchOperation[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
    emitChange();
  } catch {
    /* quota / private mode — in-memory path in creditsStore still applies */
  }
}

function prune(rows: ResearchOperation[], now = Date.now()): ResearchOperation[] {
  return rows.filter((r) => {
    const age = now - r.updatedAt;
    if (r.outcome === "accepted" || r.outcome === "rejected") return age < RESOLVED_TTL_MS;
    return age < OPERATION_UNRESOLVED_TTL_MS;
  });
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src).sort()) {
    const v = src[key];
    if (v !== undefined) out[key] = canonicalize(v);
  }
  return out;
}

/** Deterministic 128-bit hex digest of tool + canonical payload (sync, zero-dependency). */
export function operationFingerprint(tool: string, payload?: unknown): string {
  let blob = "";
  try {
    blob = JSON.stringify({ tool, payload: canonicalize(payload ?? {}) });
  } catch {
    blob = `${tool}:${String(payload ?? "")}`;
  }
  // Four independent 32-bit FNV-1a lanes seeded differently for a compact 128-bit fingerprint.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  let h3 = 0x85ebca77;
  let h4 = 0xc2b2ae3d;
  for (let i = 0; i < blob.length; i += 1) {
    const c = blob.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x01000193);
    h3 = Math.imul(h3 ^ (c ^ 0x5a), 0x85ebca6b);
    h4 = Math.imul(h4 ^ ((c << 1) ^ (i & 0xff)), 0xc2b2ae35);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}`;
}

export function fingerprintFromBody(tool: string, body: unknown): string | undefined {
  if (typeof body !== "string" || !body.trim()) return undefined;
  try {
    return operationFingerprint(tool, JSON.parse(body));
  } catch {
    return operationFingerprint(tool, body);
  }
}

export function listOpenOperations(accountId: string | null | undefined, tool?: string): ResearchOperation[] {
  if (!accountId) return [];
  const now = Date.now();
  return prune(readAll(), now).filter(
    (r) =>
      r.accountId === accountId &&
      (tool == null || r.tool === tool) &&
      (r.outcome === "pending" || r.outcome === "ambiguous" || r.outcome === "unresolved"),
  );
}

/** Most recent open operation for this account + tool, if any. */
export function openOperationForTool(accountId: string | null | undefined, tool: string): ResearchOperation | null {
  const open = listOpenOperations(accountId, tool);
  if (!open.length) return null;
  return open.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

export function rememberOperation(op: ResearchOperation): void {
  const now = Date.now();
  const rows = prune(readAll(), now).filter((r) => !(r.accountId === op.accountId && r.operationId === op.operationId));
  rows.push({ ...op, updatedAt: op.updatedAt || now });
  writeAll(rows);
}

export function markOperationOutcome(
  accountId: string,
  operationId: string,
  outcome: OperationOutcome,
  patch?: Partial<Pick<ResearchOperation, "runId" | "route" | "fingerprint">>,
): void {
  const now = Date.now();
  const rows = prune(readAll(), now).map((r) => {
    if (r.accountId !== accountId || r.operationId !== operationId) return r;
    return { ...r, outcome, updatedAt: now, ...patch };
  });
  writeAll(rows);
}

export function retireOpenOperations(
  accountId: string,
  tool: string,
  outcome: "accepted" | "rejected" = "rejected",
  patch?: Partial<Pick<ResearchOperation, "runId" | "route">>,
): void {
  const now = Date.now();
  const rows = prune(readAll(), now).map((r) => {
    if (
      r.accountId !== accountId ||
      r.tool !== tool ||
      (r.outcome !== "pending" && r.outcome !== "ambiguous" && r.outcome !== "unresolved")
    ) {
      return r;
    }
    return { ...r, outcome, updatedAt: now, ...patch };
  });
  writeAll(rows);
}

export function clearOperation(accountId: string, operationId: string): void {
  writeAll(prune(readAll()).filter((r) => !(r.accountId === accountId && r.operationId === operationId)));
}

export type ReconcileResult = {
  operation_id: string | null;
  outcome: "accepted" | "unresolved" | "invalid" | string;
  run_id: string | null;
  tool: string | null;
  status: string | null;
  charged: boolean;
  refunded?: boolean;
  accounting_state?: string | null;
  dispatch_state?: string | null;
  recovery_eligible?: boolean;
  uncertainty?: string | null;
  retention_days?: number | null;
  route?: string | null;
  progress?: number | null;
  stage?: string | null;
  message: string;
};

export type OperationDecision =
  | {
      action: "mint_fresh";
      /** Optional settlement for the inspected open operation before minting fresh. */
      settleOpen?: { outcome: "accepted" | "rejected"; runId?: string | null; route?: string | null };
    }
  | {
      action: "reuse_id";
      operationId: string;
      expectedCredits: number;
    }
  | {
      action: "already_accepted";
      operationId: string;
      runId: string;
      route?: string | null;
    }
  | {
      action: "require_reconciliation";
      operationId: string;
      reason: string;
      reconcile?: ReconcileResult | null;
    };

/**
 * Pure policy deciding how an open operation interacts with a new run submission.
 *
 * Guarantees:
 * - Never reuses an operationId for different parameters (prevents 409 operation_payload_mismatch).
 * - Preserves the original operationId exclusively for retries of the same unresolved submission.
 * - Reconciles prior accepted operations so stale pending entries never trap new computations.
 * - Never permits silent duplicate submission when the exact same ambiguous submission was already accepted.
 */
export function decideOperationAction(args: {
  open: ResearchOperation | null;
  nextFingerprint: string | undefined;
  reconcile: ReconcileResult | null;
  now?: number;
  explicitFresh?: boolean;
}): OperationDecision {
  const { open, nextFingerprint, reconcile, explicitFresh = false } = args;
  const now = args.now ?? Date.now();
  if (!open) return { action: "mint_fresh" };

  if (explicitFresh) {
    if (reconcile?.outcome === "accepted" && reconcile.run_id) {
      return {
        action: "mint_fresh",
        settleOpen: { outcome: "accepted", runId: reconcile.run_id, route: reconcile.route ?? null },
      };
    }
    return { action: "mint_fresh", settleOpen: { outcome: "rejected" } };
  }

  const sameFingerprint = Boolean(open.fingerprint && nextFingerprint && open.fingerprint === nextFingerprint);
  const ageMs = Math.max(0, now - open.updatedAt);

  if (reconcile?.outcome === "accepted" && reconcile.run_id) {
    const settleOpen = {
      outcome: "accepted" as const,
      runId: reconcile.run_id,
      route: reconcile.route ?? null,
    };
    if (sameFingerprint) {
      return {
        action: "already_accepted",
        operationId: open.operationId,
        runId: reconcile.run_id,
        route: reconcile.route ?? null,
      };
    }
    // Legacy record without fingerprint: only intercept if it was a recent ambiguous network drop
    // whose run is still actively queued/running. Completed or older stuck pending records are retired.
    const status = (reconcile.status || "").toLowerCase();
    const activeRun = Boolean(status) && !TERMINAL_RUN_STATUSES.has(status);
    if (!open.fingerprint && open.outcome === "ambiguous" && activeRun && ageMs < LEGACY_ACTIVE_WINDOW_MS) {
      return {
        action: "already_accepted",
        operationId: open.operationId,
        runId: reconcile.run_id,
        route: reconcile.route ?? null,
      };
    }
    return { action: "mint_fresh", settleOpen };
  }

  if (reconcile && (reconcile.outcome === "unresolved" || reconcile.outcome === "invalid")) {
    if (sameFingerprint) {
      return {
        action: "reuse_id",
        operationId: open.operationId,
        expectedCredits: open.expectedCredits,
      };
    }
    // Different configuration (or legacy record): never reuse open.operationId.
    // If a genuine network drop happened very recently, ask the user to reconcile or explicitly start fresh.
    if (open.outcome === "ambiguous" && ageMs < RECENT_AMBIGUOUS_WINDOW_MS) {
      return {
        action: "require_reconciliation",
        operationId: open.operationId,
        reason:
          "An earlier submission encountered a network error moments ago and has not yet appeared on the server. " +
          "Inspect that submission or explicitly start this new computation with a fresh operation ID.",
        reconcile,
      };
    }
    // Confirmed absent on the server (no registered run, no charge) and not an in-flight retry -> retire and mint fresh.
    return { action: "mint_fresh", settleOpen: { outcome: "rejected" } };
  }

  // Reconciliation endpoint itself could not be reached.
  if (sameFingerprint) {
    return {
      action: "reuse_id",
      operationId: open.operationId,
      expectedCredits: open.expectedCredits,
    };
  }
  return {
    action: "require_reconciliation",
    operationId: open.operationId,
    reason:
      "Could not verify whether a prior unresolved submission reached the server. " +
      "Inspect that submission or explicitly clear it to start this computation with a fresh operation ID.",
    reconcile: null,
  };
}

/** Extract a recoverable run id from a duplicate_submission or operation_payload_mismatch ApiError. */
export function duplicateSubmissionRunId(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { refusal?: string | null; runId?: string | null; detail?: { run_id?: unknown; code?: unknown } };
  if (e.runId && typeof e.runId === "string") return e.runId;
  if (e.detail && typeof e.detail === "object" && typeof e.detail.run_id === "string") return e.detail.run_id;
  return null;
}

export function isDuplicateSubmission(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { refusal?: string | null; detail?: { code?: unknown } };
  if (e.refusal === "duplicate_submission") return true;
  return e.detail?.code === "duplicate_submission";
}

export function isOperationPayloadMismatch(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { refusal?: string | null; status?: number; detail?: { code?: unknown } };
  if (e.refusal === "operation_payload_mismatch") return true;
  return e.detail?.code === "operation_payload_mismatch";
}

export type OperationConflictState = {
  message: string;
  existingRunId: string | null;
};

export function operationConflictFromError(err: unknown): OperationConflictState | null {
  if (!isOperationPayloadMismatch(err)) return null;
  const rawMessage = err instanceof Error && err.message ? err.message : "";
  const isJargon = /operation identifier|operation id|payload_mismatch|request_key/i.test(rawMessage);
  const message =
    rawMessage && !isJargon
      ? rawMessage
      : "Your browser held onto a previous submission attempt that used different settings. The earlier run was left unchanged.";
  return {
    message,
    existingRunId: duplicateSubmissionRunId(err),
  };
}
