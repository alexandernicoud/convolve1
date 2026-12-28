/**
 * Lightweight service availability signals derived from request outcomes.
 * No aggressive background polling — instruments publish what they observe.
 */

import { classifyServiceFailure, type ClassifiedFailure, type ServiceFailureKind } from "@/lib/serviceFailure";

export type ServiceAvailability =
  | "available"
  | "connecting"
  | "temporarily_unavailable"
  | "authentication_required"
  | "degraded"
  | "unknown";

export type ServiceScope =
  | "api"
  | "auth"
  | "inventory"
  | "runs"
  | "credits"
  | "fleet"
  | "experiments"
  | string;

type ScopeState = {
  availability: ServiceAvailability;
  updatedAt: number;
  lastFailure: ClassifiedFailure | null;
  endpointHint: string | null;
};

const scopes = new Map<ServiceScope, ScopeState>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeServiceAvailability(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getServiceAvailability(scope: ServiceScope = "api"): ScopeState {
  return (
    scopes.get(scope) ?? {
      availability: "unknown",
      updatedAt: 0,
      lastFailure: null,
      endpointHint: null,
    }
  );
}

function kindToAvailability(kind: ServiceFailureKind): ServiceAvailability {
  switch (kind) {
    case "unauthorized":
      return "authentication_required";
    case "connection":
    case "timeout":
    case "unavailable":
      return "temporarily_unavailable";
    case "degraded":
    case "rate_limited":
      return "degraded";
    default:
      return "unknown";
  }
}

/** Record a successful essential read for a scope. */
export function noteServiceSuccess(scope: ServiceScope, endpointHint?: string | null): void {
  scopes.set(scope, {
    availability: "available",
    updatedAt: Date.now(),
    lastFailure: null,
    endpointHint: endpointHint ?? null,
  });
  emit();
}

/** Record a failed request. Endpoint-specific failures do not force global outage UI. */
export function noteServiceFailure(scope: ServiceScope, error: unknown, endpointHint?: string | null): ClassifiedFailure {
  const failure = classifyServiceFailure(error);
  const prev = getServiceAvailability(scope);
  // A single optional endpoint failure while we were available → degraded, not full unavailable,
  // unless the classifier marks a transport outage for this scope.
  let availability = kindToAvailability(failure.kind);
  if (prev.availability === "available" && !failure.outage && availability === "unknown") {
    availability = "degraded";
  }
  scopes.set(scope, {
    availability,
    updatedAt: Date.now(),
    lastFailure: failure,
    endpointHint: endpointHint ?? prev.endpointHint,
  });
  emit();
  return failure;
}

export function noteServiceConnecting(scope: ServiceScope): void {
  const prev = getServiceAvailability(scope);
  scopes.set(scope, { ...prev, availability: "connecting", updatedAt: Date.now() });
  emit();
}
