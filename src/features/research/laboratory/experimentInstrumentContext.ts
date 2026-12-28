/**
 * T0-C3B-R — canonical experiment context for instrument routes.
 * Preserves originating experiment / destination across config → progress → results.
 * Does not invent membership; association status must be confirmed separately.
 */
import type { ExperimentFolder } from "@/lib/api";
import { folderPathLabel } from "./folderHierarchy";

const EXPERIMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ASSIGNMENT_KEY = (runId: string) => `convolve:assignment:${runId}`;
const ORIGIN_KEY = (runId: string) => `convolve:experiment-origin:${runId}`;

export type ExperimentInstrumentContext = {
  /** Explicit destination from URL / form (may differ from recovered membership). */
  destinationFolderId: string | null;
  /** Originating experiment when the instrument was opened from an experiment. */
  originatingFolderId: string | null;
  planId?: string | null;
  planRevision?: string | null;
  stageId?: string | null;
  requirementId?: string | null;
};

export type AssociationStatus =
  | { kind: "none" }
  | { kind: "url_only"; folderId: string }
  | { kind: "associated"; folderId: string; pathLabel: string }
  | { kind: "attention"; folderId: string | null; message: string }
  | { kind: "unavailable"; message: string }
  | { kind: "ambiguous"; folderIds: string[] };

export function parseExperimentId(raw: string | null | undefined): string | null {
  const v = (raw || "").trim();
  return v && EXPERIMENT_ID_RE.test(v) ? v : null;
}

/** Read experiment destination and optional plan keys from a query string. */
export function readExperimentSearch(q: URLSearchParams): ExperimentInstrumentContext {
  const destinationFolderId =
    parseExperimentId(q.get("experiment")) || parseExperimentId(q.get("experiment_folder_id"));
  const originatingFolderId = parseExperimentId(q.get("from_experiment")) || destinationFolderId;
  return {
    destinationFolderId,
    originatingFolderId,
    planId: q.get("plan")?.trim() || null,
    planRevision: q.get("plan_rev")?.trim() || null,
    stageId: q.get("stage")?.trim() || null,
    requirementId: q.get("requirement")?.trim() || null,
  };
}

/** Append or replace experiment destination on a path (keeps other query params). */
export function withExperimentDestination(
  path: string,
  experimentFolderId: string | null | undefined,
  extras?: Partial<Pick<ExperimentInstrumentContext, "planId" | "stageId" | "requirementId" | "originatingFolderId">>,
): string {
  const eid = parseExperimentId(experimentFolderId);
  if (!eid && !extras?.originatingFolderId && !extras?.planId && !extras?.stageId && !extras?.requirementId) return path;
  const [base, qs = ""] = path.split("?");
  const params = new URLSearchParams(qs);
  if (eid) params.set("experiment", eid);
  if (extras?.originatingFolderId && extras.originatingFolderId !== eid) {
    params.set("from_experiment", extras.originatingFolderId);
  }
  if (extras?.planId) params.set("plan", extras.planId);
  if (extras?.stageId) params.set("stage", extras.stageId);
  if (extras?.requirementId) params.set("requirement", extras.requirementId);
  const s = params.toString();
  return s ? `${base}?${s}` : base;
}

/** Search Hub experiment Overview for a folder (not the listing). */
export function experimentOverviewHref(experimentFolderId: string, pilot = true): string {
  const q = `tab=experiments&experiment=${encodeURIComponent(experimentFolderId)}`;
  return pilot ? `/tools/run-log?${q}` : `/archive/tools/run-log?${q}`;
}

export function experimentPathLabel(folder: ExperimentFolder | null | undefined, _all?: ExperimentFolder[]): string {
  if (!folder) return "";
  return folderPathLabel(folder) || folder.name;
}

/** Persist intended destination for a registered run so result routes can recover after refresh. */
export function rememberRunExperimentOrigin(runId: string, experimentFolderId: string | null | undefined): void {
  if (typeof window === "undefined") return;
  const eid = parseExperimentId(experimentFolderId);
  if (!eid || !runId) return;
  try {
    window.sessionStorage.setItem(ORIGIN_KEY(runId), eid);
  } catch {
    /* ignore */
  }
}

export function recalledRunExperimentOrigin(runId: string | null | undefined): string | null {
  if (typeof window === "undefined" || !runId) return null;
  try {
    return parseExperimentId(window.sessionStorage.getItem(ORIGIN_KEY(runId)));
  } catch {
    return null;
  }
}

export function readStoredAssignment(runId: string): unknown | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(ASSIGNMENT_KEY(runId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve display context for an instrument page.
 * Prefer URL destination; fall back to session origin; do not invent from timestamps.
 */
export function resolveInstrumentExperimentId(args: {
  search: URLSearchParams;
  runId?: string | null;
  formDestinationId?: string | null;
}): string | null {
  const fromSearch = readExperimentSearch(args.search);
  return (
    parseExperimentId(args.formDestinationId) ||
    fromSearch.destinationFolderId ||
    recalledRunExperimentOrigin(args.runId) ||
    null
  );
}
