/**
 * Unified classification of unsuccessful requests and service outcomes (U6).
 *
 * Communication failure is not computation failure.
 * A single failed endpoint is not proof the whole backend is down.
 * Missing information is not zero.
 */

export type ServiceFailureKind =
  | "connection"
  | "timeout"
  | "unavailable"
  | "degraded"
  | "unauthorized"
  | "auth_service"
  | "forbidden"
  | "missing"
  | "invalid"
  | "scientific"
  | "rate_limited"
  | "insufficient_credits"
  | "artifact_unavailable"
  | "computation_failed"
  | "computation_unknown"
  | "unexpected"
  | "uncertain";

export type ClassifiedFailure = {
  kind: ServiceFailureKind;
  status: number | null;
  message: string;
  /**
   * Full-page branded outage is appropriate only when an essential read has no usable cache.
   * Endpoint-specific or optional failures keep outage=false.
   */
  outage: boolean;
  /** Safe, short label for compact recovery chrome. */
  title: string;
  /** Whether a manual GET retry is appropriate (never implies POST / start-job). */
  retryable: boolean;
  /** Whether signing in again is genuinely required. */
  requiresSignIn: boolean;
};

const SCIENTIFIC =
  /confusion matrix|label count|invalid configuration|validation failed|metric is undefined|partition|threshold|incompatible|not comparable|eligibility/i;

function httpStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

function refusal(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { refusal?: unknown }).refusal;
  return typeof code === "string" && code.trim() ? code : null;
}

function rawMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Unknown error";
}

function base(
  kind: ServiceFailureKind,
  status: number | null,
  message: string,
  extras: Partial<Pick<ClassifiedFailure, "outage" | "title" | "retryable" | "requiresSignIn">> = {},
): ClassifiedFailure {
  const defaults: Record<ServiceFailureKind, Pick<ClassifiedFailure, "outage" | "title" | "retryable" | "requiresSignIn">> = {
    connection: { outage: true, title: "Connection interrupted", retryable: true, requiresSignIn: false },
    timeout: { outage: true, title: "Request timed out", retryable: true, requiresSignIn: false },
    unavailable: { outage: true, title: "Service temporarily unavailable", retryable: true, requiresSignIn: false },
    degraded: { outage: false, title: "Service degraded", retryable: true, requiresSignIn: false },
    unauthorized: { outage: false, title: "Sign-in required", retryable: false, requiresSignIn: true },
    auth_service: { outage: false, title: "Authentication service unavailable", retryable: true, requiresSignIn: false },
    forbidden: { outage: false, title: "Permission denied", retryable: false, requiresSignIn: false },
    missing: { outage: false, title: "Not found", retryable: false, requiresSignIn: false },
    invalid: { outage: false, title: "Configuration invalid", retryable: false, requiresSignIn: false },
    scientific: { outage: false, title: "Scientific compatibility", retryable: false, requiresSignIn: false },
    rate_limited: { outage: false, title: "Rate limited", retryable: true, requiresSignIn: false },
    insufficient_credits: { outage: false, title: "Insufficient credits", retryable: false, requiresSignIn: false },
    artifact_unavailable: { outage: false, title: "Research artifact unavailable", retryable: true, requiresSignIn: false },
    computation_failed: { outage: false, title: "Computation failed", retryable: false, requiresSignIn: false },
    computation_unknown: { outage: false, title: "Computation status unknown", retryable: true, requiresSignIn: false },
    unexpected: { outage: false, title: "Unexpected application error", retryable: true, requiresSignIn: false },
    uncertain: { outage: false, title: "Request unsuccessful", retryable: true, requiresSignIn: false },
  };
  return { kind, status, message, ...defaults[kind], ...extras };
}

/**
 * Classify a thrown error or failed response without inferring whole-app outage from every failure.
 * Prefer attaching HTTP `status` (e.g. ApiError) when available.
 */
export function classifyServiceFailure(error: unknown): ClassifiedFailure {
  const message = rawMessage(error);
  const code = refusal(error);

  if (error instanceof DOMException && error.name === "AbortError") {
    return base("timeout", null, message || "The request timed out.");
  }
  if (error instanceof TypeError) {
    return base("connection", null, message || "Cannot reach the Convolve server.");
  }

  const status = httpStatus(error);

  if (status === 402 || code === "insufficient_credits") {
    return base("insufficient_credits", status ?? 402, message);
  }
  if (status === 503) {
    return base("unavailable", 503, message);
  }
  if (status === 502 || status === 504) {
    return base("unavailable", status, message, { title: "Upstream service unavailable" });
  }
  if (status === 401) {
    // Do not treat every 401 as proof the auth provider is down — that is usually an expired session.
    if (/auth.*(unavailable|timeout)|identity provider|supabase.*(fail|timeout|network)/i.test(message)) {
      return base("auth_service", 401, message);
    }
    return base("unauthorized", 401, message);
  }
  if (status === 403) {
    return base("forbidden", 403, message);
  }
  if (status === 404) {
    if (/artifact|dataset|model|run|checkpoint|equity|history/i.test(message)) {
      return base("artifact_unavailable", 404, message);
    }
    return base("missing", 404, message);
  }
  if (status === 408) {
    return base("timeout", 408, message);
  }
  if (status === 409 && code === "duplicate_submission") {
    return base("uncertain", 409, message, {
      title: "Submission already registered",
      retryable: false,
    });
  }
  if (status === 422) {
    if (SCIENTIFIC.test(message)) return base("scientific", 422, message);
    return base("invalid", 422, message);
  }
  if (status === 429) {
    return base("rate_limited", 429, message);
  }
  if (status != null && status >= 500) {
    return base("unavailable", status, message, { outage: false, title: "Server error on this request" });
  }
  if (status != null) {
    return base("uncertain", status, message);
  }

  if (SCIENTIFIC.test(message)) {
    return base("scientific", null, message);
  }
  if (/Cannot reach the Convolve server|Failed to fetch|NetworkError|ERR_NETWORK|ECONNREFUSED|ECONNRESET/i.test(message)) {
    return base("connection", null, message);
  }
  if (/took too long|timed out|timeout/i.test(message)) {
    return base("timeout", null, message);
  }
  if (/computation status|lost connection|status unknown|could not confirm/i.test(message)) {
    return base("computation_unknown", null, message);
  }
  if (/run failed|training failed|backtest failed|generation failed/i.test(message)) {
    return base("computation_failed", null, message, { retryable: false });
  }

  return base("uncertain", null, message);
}

/** Human copy for recovery surfaces — never claims research was deleted. */
export function failureUserCopy(failure: ClassifiedFailure, opts?: { stale?: boolean }): { headline: string; body: string } {
  if (opts?.stale) {
    return {
      headline: "This information could not be refreshed.",
      body: "Showing the last loaded research for this account. Try again reloads this view and does not start a new computation.",
    };
  }
  switch (failure.kind) {
    case "connection":
      return {
        headline: "Connection to Convolve was interrupted.",
        body: "A temporary network problem prevented this request. Configuration and known run identifiers are kept when possible.",
      };
    case "timeout":
      return {
        headline: "The request timed out.",
        body: "The service did not respond in time. This does not by itself mean a computation failed.",
      };
    case "unavailable":
      return {
        headline: "Research services are temporarily unavailable.",
        body: "Servers are temporarily unavailable. We’re working to restore service. Retry only reloads this view.",
      };
    case "unauthorized":
      return {
        headline: "Sign in again to continue.",
        body: "Your session is no longer valid. Valid configuration is preserved where the instrument already supports it.",
      };
    case "auth_service":
      return {
        headline: "Authentication could not be verified.",
        body: "The authentication service did not respond. You have not been signed out solely for a network timeout — try again shortly.",
      };
    case "forbidden":
      return {
        headline: "You do not have access to this resource.",
        body: "Account ownership and permissions were not changed by this failure.",
      };
    case "missing":
    case "artifact_unavailable":
      return {
        headline: "This research item is unavailable.",
        body: "It may have been removed, not yet written, or is outside the current account scope.",
      };
    case "invalid":
      return {
        headline: "Configuration could not be accepted.",
        body: "Adjust the highlighted fields. No computation was started by this validation failure.",
      };
    case "scientific":
      return {
        headline: "Scientific compatibility check failed.",
        body: "The selection is not eligible under the recorded methodology rules.",
      };
    case "rate_limited":
      return {
        headline: "Too many requests.",
        body: "Wait briefly, then retry this read. Do not restart a computation to recover status.",
      };
    case "insufficient_credits":
      return {
        headline: "Not enough credits for this operation.",
        body: "Balance retrieval failures never invent a zero balance. Open Account when you need to top up.",
      };
    case "computation_failed":
      return {
        headline: "The computation reported a failure.",
        body: "This is a confirmed run outcome, not a connection problem. Inspect the run for details.",
      };
    case "computation_unknown":
      return {
        headline: "Computation status could not be confirmed.",
        body: "Showing the last confirmed status when available. A failed poll does not mark the run as failed.",
      };
    case "degraded":
      return {
        headline: "Some services are degraded.",
        body: "Core workspace controls remain available. Optional panels may be incomplete.",
      };
    default:
      return {
        headline: "This request could not be completed.",
        body: "Technical details remain available for diagnostics. Retry reloads this view and does not start a new computation.",
      };
  }
}
