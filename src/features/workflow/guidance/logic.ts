import type { TerminalDraft } from "./terminal";

/**
 * Deterministic guidance.
 * Configuration inactivity and computation waiting share one prompt.
 * Terminal completion and recovery publish through the dialog slot.
 */

export const CONFIGURATION_IDLE_MS = 45_000;
export const COMPUTATION_OBSERVED_MS = 60_000;

export type GuidanceInstrument = "define" | "generate" | "train" | "analyse" | "evaluate" | "improve" | "deploy";

/** 1 missing required, 2 compatibility, 3 unresolved decision, 4 explanation of the current configuration. */
export type GuidancePriority = 1 | 2 | 3 | 4;

export type GuidanceLane = "configuration" | "computation";

/** Queued and running are active. Uncertain withdraws claims. Terminal statuses end waiting guidance. */
export type ComputationStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | "uncertain";

export type IllustrationKind = "labels" | "charts" | "checkpoint" | "precision" | "economic" | "attribution" | "representation" | "backtest" | "variants" | "horizon";

export type Guidance = {
  id: string;
  instrument: GuidanceInstrument;
  /** Distinguishes a new decision from one already dismissed. Not a stored research record. */
  contextKey: string;
  priority: GuidancePriority;
  purpose: string;
  headline: string;
  explanation: string;
  primaryLabel: string;
  /** Element id, CSS selector, or action:monitor / action:assist. */
  primaryTarget: string;
  lane?: GuidanceLane;
  /** Computation identity. Required for the computation lane. */
  runId?: string;
  /** Fact already recorded for this run. Absent when the application has not recorded it. */
  recorded?: string;
  /** Educational drawing. It is not an output of the current run. */
  illustration?: IllustrationKind;
  /** In-memory presentation. The card says no computation is running. */
  fixture?: boolean;
};

export type ComputationWatch = {
  runId: string;
  status: ComputationStatus;
  /** Development presentation. The 60s observation gate stays in force for real runs. */
  fixture?: boolean;
};

export type GuidanceOffer = {
  active: boolean;
  items: Guidance[];
  computation?: ComputationWatch | null;
  /** Present when this page has a terminal record for the watched run. The controller decides whether it was observed. */
  terminal?: TerminalDraft | null;
};

export function guidanceKey(item: Pick<Guidance, "id" | "contextKey">): string {
  return `${item.id}::${item.contextKey}`;
}

/** Account key that holds every remaining topic of one computation. */
export function computationRunKey(runId: string): string {
  return `run::${runId}`;
}

/** Keep the newest dismissals. Another account never reads this map. */
export function rememberDismissal(
  current: Record<string, number>,
  item: Pick<Guidance, "id" | "contextKey" | "runId">,
  at: number,
): Record<string, number> {
  const next = { ...current, [guidanceKey(item)]: at };
  if (item.runId) next[computationRunKey(item.runId)] = at;
  const keys = Object.keys(next);
  if (keys.length <= 40) return next;
  const ordered = keys.sort((a, b) => next[a] - next[b]);
  for (const key of ordered.slice(0, keys.length - 40)) delete next[key];
  return next;
}

export function isDismissed(current: Record<string, number>, item: Pick<Guidance, "id" | "contextKey">): boolean {
  return guidanceKey(item) in current;
}

export function guidanceLane(item: Guidance): GuidanceLane {
  return item.lane ?? "configuration";
}

/** The single best eligible intervention. Dismissed and empty lists publish nothing. */
export function chooseGuidance(items: Guidance[], dismissed: Record<string, number>): Guidance | null {
  const open = items.filter((item) => item.contextKey && !isDismissed(dismissed, item));
  open.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  return open[0] ?? null;
}

export function chooseForLane(items: Guidance[], dismissed: Record<string, number>, lane: GuidanceLane): Guidance | null {
  return chooseGuidance(items.filter((item) => guidanceLane(item) === lane), dismissed);
}

export function isActiveComputation(status: ComputationStatus | null | undefined): boolean {
  return status === "queued" || status === "running";
}

/** Active or uncertain execution occupies the slot so a configuration prompt cannot replace it. */
export function computationOccupies(status: ComputationStatus | null | undefined): boolean {
  return isActiveComputation(status) || status === "uncertain";
}

export function waitingReady(input: {
  account: boolean;
  hidden: boolean;
  overlay: boolean;
  status: ComputationStatus | null;
  observedForMs: number;
  thresholdMs?: number;
}): boolean {
  if (!input.account || input.hidden || input.overlay) return false;
  if (!isActiveComputation(input.status)) return false;
  return input.observedForMs >= (input.thresholdMs ?? COMPUTATION_OBSERVED_MS);
}

/** Keep the visible card only while its decision is still offered. */
export function retainedShown(shown: Guidance | null, items: Guidance[]): Guidance | null {
  if (!shown) return null;
  return items.find((item) => item.id === shown.id && item.contextKey === shown.contextKey) ?? null;
}

/**
 * One optional card. An occupied computation suppresses configuration guidance.
 * Dismissal of a waiting card holds the rest of that run until the reader asks for another topic.
 */
export function presentGuidance(input: {
  items: Guidance[];
  dismissed: Record<string, number>;
  configurationIdle: boolean;
  computationOccupies: boolean;
  computationReady: boolean;
  holdRunId: string | null;
  topicId: string | null;
}): Guidance | null {
  if (input.computationOccupies) {
    if (!input.computationReady) return null;
    const open = input.items.filter((item) => guidanceLane(item) === "computation" && item.contextKey && !isDismissed(input.dismissed, item));
    if (!open.length) return null;
    if (input.topicId) {
      const picked = open.find((item) => item.id === input.topicId);
      if (picked) return picked;
    }
    const runId = open[0]?.runId ?? null;
    if (runId && computationRunKey(runId) in input.dismissed) return null;
    if (input.holdRunId && runId && open.every((item) => item.runId === input.holdRunId)) return null;
    open.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    return open[0] ?? null;
  }
  if (!input.configurationIdle) return null;
  return chooseForLane(input.items, input.dismissed, "configuration");
}

export function idleReady(input: {
  enabled: boolean;
  idleForMs: number;
  hidden: boolean;
  overlay: boolean;
  thresholdMs?: number;
}): boolean {
  if (!input.enabled || input.hidden || input.overlay) return false;
  return input.idleForMs >= (input.thresholdMs ?? CONFIGURATION_IDLE_MS);
}

export type PeriodFacts = {
  trainingDataset: boolean;
  overlap: boolean;
  incomplete: boolean;
};

/** Same date rule as the backtester period comparison. Missing ends are not invented. */
export function periodFacts(input: {
  trainingStart?: string | null;
  trainingEnd?: string | null;
  testStart?: string | null;
  testEnd?: string | null;
  trainingDataset?: boolean;
}): PeriodFacts {
  const start = (value?: string | null) => {
    if (!value) return null;
    const time = Date.parse(value.slice(0, 10));
    return Number.isFinite(time) ? time : null;
  };
  const trainStart = start(input.trainingStart);
  const trainEnd = start(input.trainingEnd);
  const testStart = start(input.testStart);
  const testEnd = start(input.testEnd);
  const train = trainStart != null && trainEnd != null && trainEnd >= trainStart;
  const test = testStart != null && testEnd != null && testEnd >= testStart;
  const overlap = train && test && trainStart! <= testEnd! && testStart! <= trainEnd!;
  const incomplete = !train || !test;
  return { trainingDataset: Boolean(input.trainingDataset), overlap, incomplete };
}

/** A mounted dialog or menu counts only while it is actually open. */
export function overlayBlocks(input: {
  hiddenAttr: boolean;
  ariaHidden: string | null;
  dataState: string | null;
  display: string;
  visibility: string;
  opacity: string;
  hasBox: boolean;
}): boolean {
  if (input.hiddenAttr || input.ariaHidden === "true" || input.dataState === "closed") return false;
  if (input.display === "none" || input.visibility === "hidden" || input.opacity === "0") return false;
  return input.hasBox;
}
