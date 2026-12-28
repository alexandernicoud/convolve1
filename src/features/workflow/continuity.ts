/**
 * Account-scoped continuity for an investigation the user explicitly opened.
 * Stored values are ids and routes. Artifacts, weights, images, and tokens are not stored.
 * Browser storage does not synchronise across devices, and it is not evidence of live execution.
 */
import { readAccountValue, writeAccountValue } from "@/session/accountStorage";
import type { GuidanceInstrument } from "./guidance/logic";
import { isTerminalStatus, type TerminalDraft, type TerminalStatus } from "./guidance/terminal";

const OBSERVED = "observed-runs";
const PENDING = "terminal-pending";
const OBSERVED_LIMIT = 12;
const PENDING_LIMIT = 8;

const INSTRUMENTS = new Set<GuidanceInstrument>(["define", "generate", "train", "analyse", "evaluate", "improve", "deploy"]);
const STATUSES = new Set<TerminalStatus>(["succeeded", "failed", "cancelled", "interrupted"]);

let revision = 0;
const listeners = new Set<() => void>();

export function subscribeContinuity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function continuityRevision(): number {
  return revision;
}

function bump(): void {
  revision += 1;
  listeners.forEach((listener) => listener());
}

const HANDOFF_QUERY = ["datasetId", "model", "modelRunId", "modelId", "trainingRunId"];

function query(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

/** A configuration handoff the destination already reads. Inspection of a result is not one. */
export function adoptsRecordedContext(pathname: string, search: string): boolean {
  const params = query(search);
  if (params.get("src") === "optimizer" && pathname.startsWith("/tools/generator")) return true;
  return HANDOFF_QUERY.some((key) => Boolean(params.get(key)));
}

/** A historical result route. Opening it inspects that result. */
export function inspectsRecordedResult(pathname: string, search = ""): boolean {
  if (/\/runs\/[^/]+$/.test(pathname) || /\/results\/[^/]+$/.test(pathname) || /\/optimizer\/run\/[^/]+$/.test(pathname)) return true;
  return pathname.startsWith("/tools/analysis") && Boolean(query(search).get("session"));
}

/**
 * Keep an existing selection when the open route only inspects a different result.
 * A handoff query, the same asset, or an empty selection still persists.
 */
export function shouldPersistRoute(input: {
  stored: { kind: string; id: string } | null;
  pathname: string;
  search: string;
  route: { kind: string; id: string };
}): boolean {
  if (!input.stored) return true;
  if (input.stored.kind === input.route.kind && input.stored.id === input.route.id) return true;
  // A result route can gain model or dataset query parameters as the page loads.
  // Those parameters restore the open result. They are not a new selection.
  if (inspectsRecordedResult(input.pathname, input.search)) return false;
  return adoptsRecordedContext(input.pathname, input.search);
}

/** A research route on this origin. Preview and welcome fixtures are removed. */
export function researchDestination(pathname: string, search = ""): string | null {
  const trimmed = pathname.trim();
  if (!trimmed.startsWith("/tools/") || trimmed.startsWith("//") || trimmed.includes("://") || trimmed.includes("\\")) return null;
  const noHash = trimmed.split("#")[0];
  const queryAt = noHash.indexOf("?");
  const path = queryAt >= 0 ? noHash.slice(0, queryAt) : noHash;
  if (!/^\/tools\/[A-Za-z0-9/_-]*$/.test(path)) return null;
  const embedded = queryAt >= 0 ? noHash.slice(queryAt + 1) : "";
  const params = new URLSearchParams(search || embedded);
  params.delete("terminalPreview");
  params.delete("waitingPreview");
  params.delete("welcomePreview");
  params.delete("recovery");
  const query = params.toString();
  const next = `${path}${query ? `?${query}` : ""}`;
  return next.length > 400 ? null : next;
}

export type ObservedActive = {
  runId: string;
  instrument: GuidanceInstrument;
  route: string;
  observedAt: number;
};

export type PendingReturn = {
  id: string;
  runId: string;
  instrument: GuidanceInstrument;
  status: TerminalStatus;
  route: string;
  identity: string;
  observedAt: number;
  recoverable?: boolean;
};

export type RecordedRun = {
  id: string;
  status: string;
  tool?: string | null;
  route?: string | null;
  resumableFromEpoch?: number | null;
};

function isInstrument(value: unknown): value is GuidanceInstrument {
  return typeof value === "string" && INSTRUMENTS.has(value as GuidanceInstrument);
}

function isStatus(value: unknown): value is TerminalStatus {
  return typeof value === "string" && STATUSES.has(value as TerminalStatus);
}

function readList<T>(accountId: string, name: string, parse: (value: unknown) => T | null): T[] {
  try {
    const raw = readAccountValue(accountId, name);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(parse).filter((item): item is T => item != null);
  } catch {
    return [];
  }
}

function writeList(accountId: string, name: string, value: unknown[]): void {
  try {
    writeAccountValue(accountId, name, JSON.stringify(value));
  } catch {
    /* Storage can be unavailable. This visit still has the in-memory event. */
  }
  bump();
}

function parseObserved(value: unknown): ObservedActive | null {
  if (!value || typeof value !== "object") return null;
  const item = value as ObservedActive;
  const route = typeof item.route === "string" ? researchDestination(item.route) : null;
  if (!isInstrument(item.instrument) || typeof item.runId !== "string" || item.runId.length < 1 || item.runId.length > 120 || item.runId.startsWith("preview:")) return null;
  if (!route || typeof item.observedAt !== "number" || !Number.isFinite(item.observedAt)) return null;
  return { runId: item.runId, instrument: item.instrument, route, observedAt: item.observedAt };
}

function parsePending(value: unknown): PendingReturn | null {
  if (!value || typeof value !== "object") return null;
  const item = value as PendingReturn;
  const route = typeof item.route === "string" ? researchDestination(item.route) : null;
  if (typeof item.id !== "string" || item.id.length < 1 || item.id.length > 180 || !isInstrument(item.instrument) || !isStatus(item.status)) return null;
  if (typeof item.runId !== "string" || item.runId.startsWith("preview:") || !route) return null;
  if (typeof item.identity !== "string" || typeof item.observedAt !== "number" || !Number.isFinite(item.observedAt)) return null;
  return {
    id: item.id,
    runId: item.runId,
    instrument: item.instrument,
    status: item.status,
    route,
    identity: item.identity.slice(0, 80),
    observedAt: item.observedAt,
    recoverable: item.recoverable === true,
  };
}

export function readObserved(accountId: string): ObservedActive[] {
  return readList(accountId, OBSERVED, parseObserved);
}

export function writeObserved(accountId: string, value: ObservedActive[]): void {
  writeList(accountId, OBSERVED, value.slice(0, OBSERVED_LIMIT));
}

export function rememberObserved(current: ObservedActive[], next: ObservedActive): ObservedActive[] {
  return [next, ...current.filter((item) => item.runId !== next.runId)].slice(0, OBSERVED_LIMIT);
}

export function readPending(accountId: string): PendingReturn[] {
  return readList(accountId, PENDING, parsePending);
}

export function writePending(accountId: string, value: PendingReturn[]): void {
  writeList(accountId, PENDING, value.slice(-PENDING_LIMIT));
}

export function rememberPending(current: PendingReturn[], next: PendingReturn): PendingReturn[] {
  return [...current.filter((item) => item.id !== next.id), next].slice(-PENDING_LIMIT);
}

export function forgetPending(current: PendingReturn[], id: string): PendingReturn[] {
  return current.filter((item) => item.id !== id);
}

const TOOL_IDENTITY: Record<string, string> = {
  trainer: "Training",
  backtester: "Backtest",
  generator: "Generator",
  "training-chart-generator": "Generator",
  analysis: "Analysis",
  lab: "Analysis",
  optimizer: "Label search",
  labeling: "Label search",
  "labeling-optimizer": "Label search",
  improve: "Improvement",
  deploy: "Paper deployment",
};

export function reconcileObserved(input: {
  observed: ObservedActive[];
  recorded: RecordedRun[];
  acknowledged: Record<string, number>;
  /** False while the overview request has not succeeded. Missing rows are not treated as finished. */
  recordedReady: boolean;
  preferredRunId?: string | null;
}): { stillActive: ObservedActive[]; milestone: TerminalDraft | null } {
  if (!input.recordedReady) return { stillActive: input.observed, milestone: null };
  const byId = new Map(input.recorded.map((run) => [run.id, run]));
  const stillActive: ObservedActive[] = [];
  let chosen: { draft: TerminalDraft; at: number; preferred: boolean } | null = null;
  for (const item of input.observed) {
    const row = byId.get(item.runId);
    if (!row) {
      stillActive.push(item);
      continue;
    }
    if (row.status === "queued" || row.status === "running") {
      stillActive.push(item);
      continue;
    }
    if (!isTerminalStatus(row.status)) {
      stillActive.push(item);
      continue;
    }
    const id = `${item.instrument}::${item.runId}::${row.status}`;
    if (id in input.acknowledged) continue;
    const preferred = input.preferredRunId != null && input.preferredRunId === item.runId;
    const route = (row.route ? researchDestination(row.route) : null) || item.route;
    const recoverable = row.status === "interrupted" && typeof row.resumableFromEpoch === "number";
    const draft: TerminalDraft = {
      runId: item.runId,
      instrument: item.instrument,
      status: row.status,
      identity: (row.tool && TOOL_IDENTITY[row.tool]) || "Research run",
      artifactReady: false,
      facts: [],
      returned: true,
      recoverable,
      primary: {
        label: row.status === "succeeded" ? "Review this result" : "Inspect the recorded session",
        href: route,
        kind: "inspect",
      },
      secondary: [],
    };
    if (!chosen || (preferred && !chosen.preferred) || (preferred === chosen.preferred && item.observedAt > chosen.at)) {
      chosen = { draft, at: item.observedAt, preferred };
    }
  }
  return { stillActive, milestone: chosen?.draft ?? null };
}

export function pendingFromDraft(draft: TerminalDraft, id: string, observedAt: number): PendingReturn | null {
  const route = draft.primary?.href ? researchDestination(draft.primary.href) : null;
  if (!route || draft.preview || draft.runId.startsWith("preview:")) return null;
  return {
    id,
    runId: draft.runId,
    instrument: draft.instrument,
    status: draft.status,
    route,
    identity: draft.identity.slice(0, 80),
    observedAt,
    recoverable: draft.recoverable === true,
  };
}

export function pendingDraft(ref: PendingReturn): TerminalDraft {
  return {
    runId: ref.runId,
    instrument: ref.instrument,
    status: ref.status,
    identity: ref.identity,
    artifactReady: false,
    facts: [],
    returned: true,
    recoverable: ref.recoverable === true,
    primary: {
      label: ref.status === "succeeded" ? "Review this result" : "Inspect the recorded session",
      href: ref.route,
      kind: "inspect",
    },
    secondary: [],
  };
}
