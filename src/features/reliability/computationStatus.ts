/**
 * Computation lifecycle vs communication uncertainty (U6).
 * A failed poll must not rewrite a confirmed run into failed/cancelled.
 */

import type { ComputationStatus } from "@/features/workflow/guidance/logic";

export type ConfirmedComputationView = {
  /** Last status confirmed by a successful retrieval. */
  status: ComputationStatus | null;
  /** Last confirmed progress fraction 0–1 when known. */
  progress: number | null;
  /** Epoch ms of last successful status retrieval. */
  retrievedAt: number | null;
  /** True when the latest poll failed while a prior confirmation exists. */
  communicationUncertain: boolean;
  /** Preserved run id. */
  runId: string | null;
};

export type PollOutcome =
  | { ok: true; status: ComputationStatus; progress?: number | null; at?: number }
  | { ok: false; error: unknown; at?: number };

/** Merge a poll outcome into the last confirmed view without fabricating progress. */
export function applyPollOutcome(prev: ConfirmedComputationView, runId: string, outcome: PollOutcome): ConfirmedComputationView {
  if (outcome.ok) {
    return {
      runId,
      status: outcome.status,
      progress: outcome.progress ?? prev.progress,
      retrievedAt: outcome.at ?? Date.now(),
      communicationUncertain: false,
    };
  }
  return {
    ...prev,
    runId: prev.runId ?? runId,
    communicationUncertain: prev.status != null || prev.retrievedAt != null,
  };
}

export function emptyComputationView(runId: string | null = null): ConfirmedComputationView {
  return {
    runId,
    status: null,
    progress: null,
    retrievedAt: null,
    communicationUncertain: false,
  };
}

/** Short banner copy when communication is uncertain but a prior status exists. */
export function uncertaintyCopy(view: ConfirmedComputationView): { headline: string; detail: string } | null {
  if (!view.communicationUncertain) return null;
  const when =
    view.retrievedAt != null
      ? ` Last confirmed ${new Date(view.retrievedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.`
      : "";
  const status = view.status ? ` Last confirmed status: ${view.status}.` : "";
  return {
    headline: "Status could not be refreshed.",
    detail: `Showing the last confirmed computation state.${status}${when} A failed poll does not mark the run as failed.`,
  };
}

/** Map coarse instrument statuses onto ComputationStatus without inventing terminals. */
export function normalizeInstrumentStatus(raw: string | null | undefined): ComputationStatus | null {
  const s = (raw || "").toLowerCase();
  if (!s) return null;
  if (s === "queued" || s === "pending") return "queued";
  if (s === "running" || s === "in_progress" || s === "active") return "running";
  if (s === "succeeded" || s === "completed" || s === "done" || s === "success") return "succeeded";
  if (s === "failed" || s === "error") return "failed";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  if (s === "interrupted") return "interrupted";
  if (s === "uncertain" || s === "unknown") return "uncertain";
  return null;
}
