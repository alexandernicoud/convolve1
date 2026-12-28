import { create } from "zustand";
import {
  BILLING_BLOCK_EVENT,
  fetchApi,
  INSUFFICIENT_CREDITS_EVENT,
  reconcileResearchOperation,
  RUN_REFUSED_EVENT,
  StaleSessionError,
} from "@/lib/api";
import {
  captureSession,
  getSessionUserId,
  registerSessionReset,
  sessionOwns,
  type SessionStamp,
} from "@/session/lifecycle";
import { asBillingBlock, type BillingBlock, type Pack } from "@/features/billing/model";
import {
  asBetaLimits,
  asMarketData,
  runRefusal,
  type BetaLimits,
  type FoundingOffer,
  type MarketDataState,
  type RunRefusal,
} from "@/features/beta/model";
import {
  costFor,
  costMap,
  isRunStartPath,
  needsRunConfirmation,
  runStartToolForPath,
  shouldBlock,
  type CreditsMode,
  type PlanCatalogue,
  type QuoteResponse,
} from "@/features/credits/model";
import {
  decideOperationAction,
  fingerprintFromBody,
  listOpenOperations,
  markOperationOutcome,
  openOperationForTool,
  operationFingerprint,
  rememberOperation,
  retireOpenOperations,
  type ReconcileResult,
} from "@/features/reliability/operationIdentity";

/**
 * Mirror of the server-side credit balance. The backend owns balances, prices and
 * charging; this store only displays them and opens the "not enough credits" and
 * "confirm this run" dialogs. Nothing here is persisted: a balance held in the browser
 * is never trusted.
 */

const LEGACY_STORAGE_KEY = "convolve_credits";

export type RunParams = Record<string, unknown>;

interface CreditsState {
  loaded: boolean;
  mode: CreditsMode | null;
  balance: number | null;
  unlimited: boolean;
  zeroCreditReason: string | null;
  costs: Record<string, number>;
  insufficientOpen: boolean;
  pendingTool: string | null;
  /** Cost and balance from the server's 402 response, when that is what opened the dialog. */
  shortfall: { cost: number; balance: number } | null;
  /** Credit packs offered by a 402 while billing is on. */
  packs: Pack[] | null;
  /** Quote awaiting the user's decision in the confirmation dialog. */
  confirming: QuoteResponse | null;
  /** Subscription, plan feature, quota or country refusal from the server. */
  block: BillingBlock | null;
  /** Free beta limits from /api/plans; null when the beta is off or not loaded yet. */
  beta: BetaLimits | null;
  foundingOffer: FoundingOffer | null;
  /** Market-data tools limited to an invited group, and whether this account belongs to it. */
  marketData: MarketDataState | null;
  marketDataAccess: boolean;
  /** Beta limit, capacity, duplicate or questionnaire refusal of a run start. */
  refusal: RunRefusal | null;
}

interface CreditsActions {
  refresh: () => Promise<void>;
  costOf: (tool: string) => number;
  requestRun: (tool: string) => boolean;
  openInsufficient: (tool?: string, shortfall?: { cost: number; balance: number } | null, packs?: Pack[] | null) => void;
  closeInsufficient: () => void;
  resolveConfirm: (ok: boolean) => void;
  openBlock: (block: BillingBlock) => void;
  closeBlock: () => void;
  closeRefusal: () => void;
}

export type CreditsStore = CreditsState & CreditsActions;

try {
  localStorage.removeItem(LEGACY_STORAGE_KEY);
} catch {
  /* storage unavailable */
}

let inflight: Promise<void> | null = null;
let inflightStamp: SessionStamp | null = null;
let confirmResolver: ((ok: boolean) => void) | null = null;

const CLEARED_CREDITS: Pick<
  CreditsState,
  | "loaded"
  | "mode"
  | "balance"
  | "unlimited"
  | "zeroCreditReason"
  | "costs"
  | "insufficientOpen"
  | "pendingTool"
  | "shortfall"
  | "packs"
  | "confirming"
  | "block"
  | "beta"
  | "foundingOffer"
  | "marketData"
  | "marketDataAccess"
  | "refusal"
> = {
  loaded: false,
  mode: null,
  balance: null,
  unlimited: false,
  zeroCreditReason: null,
  costs: {},
  insufficientOpen: false,
  pendingTool: null,
  shortfall: null,
  packs: null,
  confirming: null,
  block: null,
  beta: null,
  foundingOffer: null,
  marketData: null,
  marketDataAccess: false,
  refusal: null,
};

export function resetCreditsSession(): void {
  inflight = null;
  inflightStamp = null;
  pendingStart = null;
  lastAttemptedStart = null;
  lastSettledKeyByTool.clear();
  const resolve = confirmResolver;
  confirmResolver = null;
  resolve?.(false);
  useCreditsStore.setState(CLEARED_CREDITS);
}

export const useCreditsStore = create<CreditsStore>((set, get) => ({
  loaded: false,
  mode: null,
  balance: null,
  unlimited: false,
  zeroCreditReason: null,
  costs: {},
  insufficientOpen: false,
  pendingTool: null,
  shortfall: null,
  packs: null,
  confirming: null,
  block: null,
  beta: null,
  foundingOffer: null,
  marketData: null,
  marketDataAccess: true,
  refusal: null,

  refresh: () => {
    const stamp = captureSession();
    if (!stamp.userId) return Promise.resolve();
    if (inflight && inflightStamp && inflightStamp.generation === stamp.generation && inflightStamp.userId === stamp.userId) {
      return inflight;
    }
    inflightStamp = stamp;
    inflight = (async () => {
      try {
        const [plansRes, creditsRes] = await Promise.all([fetchApi("/api/plans"), fetchApi("/api/credits")]);
        if (!sessionOwns(stamp)) return;
        const next: Partial<CreditsState> = { loaded: true };
        if (plansRes.ok) {
          const plans = (await plansRes.json()) as PlanCatalogue;
          next.costs = costMap(plans.run_costs);
          next.beta = asBetaLimits(plans.beta);
          next.foundingOffer = plans.founding_offer ?? null;
          next.marketData = asMarketData(plans.market_data);
          if (next.marketData?.access === "cohort") {
            const meRes = await fetchApi("/api/me");
            if (!sessionOwns(stamp)) return;
            const me = meRes.ok ? ((await meRes.json()) as { market_data_access?: boolean }) : null;
            next.marketDataAccess = me?.market_data_access === true;
          }
        }
        if (creditsRes.ok) {
          const body = (await creditsRes.json()) as {
            mode: CreditsMode;
            balance: number;
            unlimited?: boolean;
            zero_credit_reason?: string | null;
          };
          next.mode = body.mode;
          next.balance = body.balance;
          next.unlimited = body.unlimited === true;
          next.zeroCreditReason = body.zero_credit_reason ?? null;
        } else if (get().balance == null) {
          next.balance = null;
          next.mode = null;
        }
        if (!sessionOwns(stamp)) return;
        set(next);
      } catch (error) {
        if (error instanceof StaleSessionError || !sessionOwns(stamp)) return;
        if (get().balance == null) set({ loaded: true, balance: null, mode: null });
        else set({ loaded: true });
      } finally {
        if (inflightStamp === stamp) {
          inflight = null;
          inflightStamp = null;
        }
      }
    })();
    return inflight;
  },

  costOf: (tool) => costFor(get().costs, tool),

  requestRun: (tool) => {
    const { mode, balance, loaded, unlimited, zeroCreditReason } = get();
    if (!loaded) void get().refresh();
    if (unlimited) return true;
    if (zeroCreditReason === "awaiting_admission" || zeroCreditReason === "suspended") {
      set({ insufficientOpen: true, pendingTool: tool, shortfall: null });
      return false;
    }
    if (!shouldBlock(mode, balance, get().costOf(tool), unlimited)) return true;
    set({ insufficientOpen: true, pendingTool: tool, shortfall: null });
    return false;
  },

  openInsufficient: (tool, shortfall = null, packs = null) =>
    set({ insufficientOpen: true, pendingTool: tool ?? null, shortfall, packs }),
  closeInsufficient: () => set({ insufficientOpen: false, pendingTool: null, shortfall: null, packs: null }),
  openBlock: (block) => set({ block }),
  closeBlock: () => set({ block: null }),
  closeRefusal: () => set({ refusal: null }),

  resolveConfirm: (ok) => {
    set({ confirming: null });
    const resolve = confirmResolver;
    confirmResolver = null;
    resolve?.(ok);
  },
}));

if (typeof window !== "undefined") {
  window.addEventListener(INSUFFICIENT_CREDITS_EVENT, (event) => {
    const detail = (event as CustomEvent).detail as { cost?: number; balance?: number; packs?: Pack[] } | null;
    const shortfall =
      detail && typeof detail.cost === "number" && typeof detail.balance === "number"
        ? { cost: detail.cost, balance: detail.balance }
        : null;
    useCreditsStore.getState().openInsufficient(undefined, shortfall, Array.isArray(detail?.packs) ? detail.packs : null);
    void useCreditsStore.getState().refresh();
  });
  window.addEventListener(BILLING_BLOCK_EVENT, (event) => {
    const block = asBillingBlock((event as CustomEvent).detail);
    if (block) useCreditsStore.getState().openBlock(block);
  });
  window.addEventListener(RUN_REFUSED_EVENT, (event) => {
    const { status, detail, tool } = ((event as CustomEvent).detail ?? {}) as {
      status?: number;
      detail?: unknown;
      tool?: string | null;
    };
    const refusal = typeof status === "number" ? runRefusal(status, detail, tool) : null;
    if (refusal) useCreditsStore.setState({ refusal });
  });
}

/** Server price for one configuration. ``null`` when the server cannot be reached. */
export async function fetchRunQuote(tool: string, params: RunParams = {}, signal?: AbortSignal): Promise<QuoteResponse | null> {
  try {
    const res = await fetchApi("/api/credits/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, params }),
      signal,
    });
    return res.ok ? ((await res.json()) as QuoteResponse) : null;
  } catch {
    return null;
  }
}

type PendingRunStart = {
  expected: number;
  key: string;
  tool: string;
  accountId: string | null;
  fingerprint?: string;
  at: number;
};

/** Confirmed price and request key for the next run-start request (short-lived, tool-scoped). */
let pendingStart: PendingRunStart | null = null;
/**
 * Last key attached to a run-start POST. Restored after a network failure so a deliberate
 * retry of the same submission reuses the same Idempotency-Key instead of inventing a second charge/start.
 * Cleared after any HTTP response for that start path.
 */
let lastAttemptedStart: (PendingRunStart & { path: string }) | null = null;
/**
 * Most recent operation key settled by an HTTP response for each tool so callers'
 * `resolveRunStartAccepted(tool, runId, route)` can enrich the exact key with `route`.
 */
const lastSettledKeyByTool = new Map<string, string>();
const PENDING_START_TTL_MS = 60_000;

function newRequestKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Called by ``fetchApi`` for POSTs: attaches the confirmed price and Idempotency-Key to a run-start request. */
export function takeRunStartHeaders(path: string, body?: BodyInit | null): Record<string, string> {
  const pathTool = runStartToolForPath(path);
  if (!pendingStart || !pathTool) return {};
  if (pendingStart.tool && pendingStart.tool !== pathTool) return {};
  const fresh = Date.now() - pendingStart.at < PENDING_START_TTL_MS;
  if (!fresh) {
    pendingStart = null;
    return {};
  }
  const now = Date.now();
  const fingerprint = pendingStart.fingerprint ?? fingerprintFromBody(pathTool, body);
  const accountId = pendingStart.accountId ?? getSessionUserId();
  const attempt: PendingRunStart & { path: string } = {
    ...pendingStart,
    tool: pathTool,
    accountId,
    fingerprint,
    path,
  };
  if (accountId) {
    rememberOperation({
      operationId: attempt.key,
      tool: pathTool,
      accountId,
      expectedCredits: attempt.expected,
      fingerprint,
      outcome: "pending",
      createdAt: now,
      updatedAt: now,
    });
  }
  lastAttemptedStart = attempt;
  const out = { "X-Expected-Credits": String(attempt.expected), "Idempotency-Key": attempt.key };
  pendingStart = null;
  return out;
}

export type RunStartHttpAck = {
  status: number;
  detailCode?: string | null;
  runId?: string | null;
};

function isDefinitivePreCreationRefusal(status: number, detailCode?: string | null): boolean {
  if (status === 400 || status === 401 || status === 402 || status === 403 || status === 404) return true;
  if (status === 422 || status === 429 || status === 451) return true;
  if (status === 409 && detailCode !== "duplicate_submission" && detailCode !== "operation_payload_mismatch") {
    return true;
  }
  if (status === 503 && detailCode === "busy") return true;
  return false;
}

/**
 * Outcome of a run-start POST.
 * - ``http`` settles the durable operation according to the authoritative HTTP status/code
 *   so accepted and definitively refused keys can never linger in ``pending`` state.
 * - ``network`` restores the key for a deliberate retry of the same submission and marks
 *   the durable operation ``ambiguous``.
 * Never auto-retries the mutation — callers must not loop this.
 */
export function acknowledgeRunStartAttempt(
  path: string,
  outcome: "http" | "network",
  http?: RunStartHttpAck,
): void {
  if (!isRunStartPath(path)) return;
  const sent = lastAttemptedStart && lastAttemptedStart.path === path ? lastAttemptedStart : null;
  const accountId = sent?.accountId ?? getSessionUserId();

  if (outcome === "http") {
    pendingStart = null;
    lastAttemptedStart = null;
    if (!sent) return;
    lastSettledKeyByTool.set(sent.tool, sent.key);
    if (!accountId) return;
    const status = http?.status ?? 0;
    const code = http?.detailCode ?? null;
    if (status >= 200 && status < 300) {
      markOperationOutcome(accountId, sent.key, "accepted", {
        ...(http?.runId ? { runId: http.runId } : {}),
        ...(sent.fingerprint ? { fingerprint: sent.fingerprint } : {}),
      });
    } else if (status === 409 && (code === "duplicate_submission" || code === "operation_payload_mismatch")) {
      // Server authoritatively confirmed this key already created `http.runId`. Retire it immediately.
      markOperationOutcome(accountId, sent.key, "accepted", {
        ...(http?.runId ? { runId: http.runId } : {}),
      });
    } else if (isDefinitivePreCreationRefusal(status, code)) {
      markOperationOutcome(accountId, sent.key, "rejected");
    } else if (status >= 500) {
      // 500 / 502 / 504 / generic 503 may have committed before failing; keep ambiguous for reconciliation.
      markOperationOutcome(accountId, sent.key, "ambiguous");
    }
    return;
  }

  if (sent) {
    pendingStart = {
      expected: sent.expected,
      key: sent.key,
      tool: sent.tool,
      accountId: sent.accountId,
      fingerprint: sent.fingerprint,
      at: sent.at,
    };
    if (accountId) {
      markOperationOutcome(accountId, sent.key, "ambiguous");
    }
  }
}

/** True when a start may already have reached the server without a confirmed response. */
export function hasAmbiguousRunStart(tool?: string): boolean {
  if (
    lastAttemptedStart &&
    (!tool || lastAttemptedStart.tool === tool) &&
    Date.now() - lastAttemptedStart.at < PENDING_START_TTL_MS &&
    !pendingStart
  ) {
    return true;
  }
  if (!tool) return false;
  const accountId = getSessionUserId();
  const open = openOperationForTool(accountId, tool);
  return Boolean(open && (open.outcome === "ambiguous" || open.outcome === "pending" || open.outcome === "unresolved"));
}

export type ConfirmRunOptions = {
  /** Full material request payload used to distinguish retries from new intentional computations. */
  payload?: Record<string, unknown>;
  /** True only when the user explicitly chose a recovery CTA to start fresh with a new operation ID. */
  forceFreshOperation?: boolean;
};

/**
 * Run-start gate: reconciles any open operation for this account+tool, prices the
 * configuration on the server, blocks when the balance is short, and asks for
 * confirmation on large runs.
 *
 * Operation ID rules:
 * - Every intentional new computation receives a fresh operation ID.
 * - An existing operation ID is reused ONLY when retrying the exact same unresolved submission.
 * - Stale accepted/rejected records left in persistent storage are reconciled and retired
 *   automatically so they cannot trigger 409 operation_payload_mismatch.
 */
/** Synchronous per-tool lock preventing rapid double-clicks from minting concurrent operation IDs. */
const confirmInFlightTools = new Set<string>();

export async function confirmRun(
  tool: string,
  params: RunParams = {},
  options: ConfirmRunOptions = {},
): Promise<boolean> {
  if (confirmInFlightTools.has(tool)) return false;
  confirmInFlightTools.add(tool);
  try {
    return await _confirmRunInner(tool, params, options);
  } finally {
    confirmInFlightTools.delete(tool);
  }
}

async function _confirmRunInner(
  tool: string,
  params: RunParams = {},
  options: ConfirmRunOptions = {},
): Promise<boolean> {
  const store = useCreditsStore.getState();
  if (!store.loaded) void store.refresh();

  const accountId = getSessionUserId();
  const nextFingerprint = operationFingerprint(tool, options.payload ?? params);

  // Step 1: Reconcile any open operations for this account+tool before charging or quoting.
  let reuseOp: { operationId: string; expectedCredits: number } | null = null;
  if (accountId) {
    const openRows = listOpenOperations(accountId, tool).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const open of openRows) {
      let reconciled: ReconcileResult | null = null;
      try {
        reconciled = await reconcileResearchOperation(open.operationId);
      } catch {
        reconciled = null;
      }
      const decision = decideOperationAction({
        open,
        nextFingerprint,
        reconcile: reconciled,
        explicitFresh: Boolean(options.forceFreshOperation),
      });
      if (decision.action === "mint_fresh") {
        if (decision.settleOpen) {
          markOperationOutcome(accountId, open.operationId, decision.settleOpen.outcome, {
            runId: decision.settleOpen.runId ?? open.runId ?? null,
            route: decision.settleOpen.route ?? open.route ?? null,
          });
        }
        continue;
      }
      if (decision.action === "already_accepted") {
        markOperationOutcome(accountId, open.operationId, "accepted", {
          runId: decision.runId,
          route: decision.route ?? null,
        });
        useCreditsStore.setState({
          refusal: {
            code: "duplicate_submission",
            tool,
            operationId: decision.operationId,
            title: "Previous submission already accepted",
            message:
              "Your earlier submission with these parameters was already accepted by the server and was not started again. " +
              "Inspect that run, or prepare a fresh submission if you intentionally want a separate run.",
            runId: decision.runId,
            allowFreshRetry: true,
          },
        });
        return false;
      }
      if (decision.action === "require_reconciliation") {
        if (reconciled?.outcome === "unresolved") {
          markOperationOutcome(accountId, open.operationId, "unresolved");
        }
        useCreditsStore.setState({
          refusal: {
            code: "operation_reconciliation_required",
            tool,
            operationId: decision.operationId,
            title: "Previous submission outcome unconfirmed",
            message: decision.reason,
            allowFreshRetry: true,
          },
        });
        return false;
      }
      if (decision.action === "reuse_id" && !reuseOp) {
        reuseOp = {
          operationId: decision.operationId,
          expectedCredits: decision.expectedCredits,
        };
      }
    }
  }

  // Step 2: Price and confirm with the server.
  const quote = await fetchRunQuote(tool, params);
  let expectedCredits = store.costOf(tool);
  if (!quote) {
    if (!store.requestRun(tool)) return false;
  } else {
    expectedCredits = quote.cost;
    const block = asBillingBlock(quote.blocked);
    if (block) {
      store.openBlock(block);
      return false;
    }
    if (quote.mode === "enforce" && !quote.sufficient && !quote.unlimited) {
      store.openInsufficient(tool, quote.balance != null ? { cost: quote.cost, balance: quote.balance } : null);
      if (quote.blocked_reason) useCreditsStore.setState({ zeroCreditReason: quote.blocked_reason });
      return false;
    }
    if (needsRunConfirmation(quote)) {
      confirmResolver?.(false);
      const ok = await new Promise<boolean>((resolve) => {
        confirmResolver = resolve;
        useCreditsStore.setState({ confirming: quote });
      });
      if (!ok) return false;
    }
  }

  // Step 3: Stage pendingStart. Only reuse an operationId for the exact same unresolved submission.
  if (reuseOp) {
    pendingStart = {
      expected: reuseOp.expectedCredits || expectedCredits,
      key: reuseOp.operationId,
      tool,
      accountId,
      fingerprint: nextFingerprint,
      at: Date.now(),
    };
  } else {
    const key = newRequestKey();
    pendingStart = {
      expected: expectedCredits,
      key,
      tool,
      accountId,
      fingerprint: nextFingerprint,
      at: Date.now(),
    };
  }
  return true;
}

/** Mark the durable operation accepted after the server returns a run id (enriches route). */
export function resolveRunStartAccepted(tool: string, runId: string, route?: string | null): void {
  const accountId = getSessionUserId();
  const key =
    (lastAttemptedStart?.tool === tool ? lastAttemptedStart.key : null) ??
    lastSettledKeyByTool.get(tool) ??
    openOperationForTool(accountId, tool)?.operationId;
  if (accountId && key) {
    markOperationOutcome(accountId, key, "accepted", { runId, route: route ?? null });
  }
  if (pendingStart?.tool === tool) pendingStart = null;
  if (lastAttemptedStart?.tool === tool) lastAttemptedStart = null;
  lastSettledKeyByTool.delete(tool);
  // Close duplicate_submission refusal modal when caller seamlessly reconnects to the existing run.
  const currentRefusal = useCreditsStore.getState().refusal;
  if (currentRefusal?.code === "duplicate_submission" && (!currentRefusal.tool || currentRefusal.tool === tool)) {
    useCreditsStore.setState({ refusal: null });
  }
}

/** Mark rejected when the server confirmed refusal before creating a run. */
export function resolveRunStartRejected(tool: string): void {
  const accountId = getSessionUserId();
  const key =
    (lastAttemptedStart?.tool === tool ? lastAttemptedStart.key : null) ??
    lastSettledKeyByTool.get(tool) ??
    openOperationForTool(accountId, tool)?.operationId;
  if (accountId && key) {
    markOperationOutcome(accountId, key, "rejected");
  }
  if (pendingStart?.tool === tool) pendingStart = null;
  if (lastAttemptedStart?.tool === tool) lastAttemptedStart = null;
  lastSettledKeyByTool.delete(tool);
}

/** Retire a conflicted operation id (409 operation_payload_mismatch) so the next submit gets a fresh ID. */
export function resolveRunStartConflict(tool: string, existingRunId?: string | null): void {
  const accountId = getSessionUserId();
  const key =
    (lastAttemptedStart?.tool === tool ? lastAttemptedStart.key : null) ??
    lastSettledKeyByTool.get(tool) ??
    openOperationForTool(accountId, tool)?.operationId;
  if (accountId && key) {
    markOperationOutcome(accountId, key, "accepted", { runId: existingRunId ?? null });
  }
  if (accountId) {
    retireOpenOperations(accountId, tool, existingRunId ? "accepted" : "rejected", {
      runId: existingRunId ?? null,
    });
  }
  if (pendingStart?.tool === tool) pendingStart = null;
  if (lastAttemptedStart?.tool === tool) lastAttemptedStart = null;
  lastSettledKeyByTool.delete(tool);
}

/** Explicit user recovery action: clear open/stale operation state for a tool so a new computation gets a fresh ID. */
export function clearStaleToolOperations(tool: string): void {
  const accountId = getSessionUserId();
  if (accountId) {
    retireOpenOperations(accountId, tool, "rejected");
  }
  if (pendingStart?.tool === tool) pendingStart = null;
  if (lastAttemptedStart?.tool === tool) lastAttemptedStart = null;
  lastSettledKeyByTool.delete(tool);
}

/** Synchronous gate kept for callers without a configuration to price. */
export const requestRunCredits = (tool: string): boolean => useCreditsStore.getState().requestRun(tool);

/** The server charged the run when it accepted it; fetch the new balance. */
export const chargeRunCredits = (_tool: string): void => {
  void useCreditsStore.getState().refresh();
};

registerSessionReset("credits", () => {
  resetCreditsSession();
});

if (typeof window !== "undefined") {
  window.addEventListener("convolve:policy-changed", () => {
    void useCreditsStore.getState().refresh();
  });
}
