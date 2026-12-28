/**
 * One terminal event for a run this page was already watching.
 * W7 can add another optional surface on the same controller.
 * W8 can replace a continuation link with an evidence-based choice. It is not implemented here.
 */
import type { GuidanceInstrument, ComputationStatus } from "./logic";

export type TerminalStatus = "succeeded" | "failed" | "cancelled" | "interrupted";

export type TerminalFact = {
  label: string;
  value: string;
  /** Only a recorded negative or positive economic result. */
  tone?: "negative" | "positive";
};

export type TerminalLink = {
  label: string;
  href: string;
  /** Continuation requires an available artifact. Inspection does not. */
  kind: "continue" | "inspect";
};

/** Facts the open page already has. Missing values are omitted by the caller. */
export type TerminalDraft = {
  runId: string;
  instrument: GuidanceInstrument;
  status: TerminalStatus;
  identity: string;
  artifactReady: boolean;
  facts: TerminalFact[];
  detail?: string | null;
  /** Interrupted, and the existing resume contract reports a checkpoint. */
  recoverable?: boolean;
  /** Paper-bot creation observed in this view. Not a historical bot. */
  origin?: "transition" | "created";
  primary?: TerminalLink | null;
  secondary?: TerminalLink[];
  /** Development preview. Production ignores it. */
  preview?: boolean;
  /** The run was observed earlier and is already terminal in the record. This is not a live completion time. */
  returned?: boolean;
  /** One evidence-supported observation. It does not replace the continuation links. */
  observation?: {
    headline: string;
    interpretation: string;
    limitation: string | null;
    evidence: string;
    action: { label: string; href: string } | null;
  } | null;
};

export type TerminalEvent = {
  id: string;
  draft: TerminalDraft;
  headline: string;
  context: string;
  primary: TerminalLink | null;
  secondary: TerminalLink[];
  observedAt: number;
};

export function isTerminalStatus(status: ComputationStatus | string | null | undefined): status is TerminalStatus {
  return status === "succeeded" || status === "failed" || status === "cancelled" || status === "interrupted";
}

export function terminalEventId(draft: Pick<TerminalDraft, "instrument" | "runId" | "status">): string {
  return `${draft.instrument}::${draft.runId}::${draft.status}`;
}

/** A historical or restored terminal record has not been watched while active. */
export function earnedTerminal(input: { watchedActive: boolean; status: ComputationStatus | null | undefined }): boolean {
  return input.watchedActive && isTerminalStatus(input.status);
}

export function recordedFacts(
  rows: Array<{ label: string; value: string | number | null | undefined; tone?: TerminalFact["tone"] }>,
): TerminalFact[] {
  const out: TerminalFact[] = [];
  for (const row of rows) {
    if (typeof row.value === "number") {
      if (!Number.isFinite(row.value)) continue;
      out.push({ label: row.label, value: String(row.value), tone: row.tone });
    } else if (typeof row.value === "string" && row.value.trim()) {
      out.push({ label: row.label, value: row.value.trim(), tone: row.tone });
    }
    if (out.length === 3) break;
  }
  return out;
}

/** Keep a short message. Drop credentials, tokens, and local paths. */
export function sanitizeDetail(value: string | null | undefined): string | null {
  if (!value) return null;
  const line = value.replace(/\s+/g, " ").trim();
  if (!line) return null;
  if (/(bearer\s+|api[_-]?key|access[_-]?token|password|secret|\/Users\/|sqlite:\/\/|BEGIN [A-Z ]*KEY)/i.test(line)) {
    return "An error was recorded. The run page has the diagnostic detail.";
  }
  const first = line.split(/Traceback| at [A-Za-z0-9_./]+:\d+/)[0]?.trim() || line;
  return first.length > 180 ? `${first.slice(0, 177)}…` : first;
}

function statusCopy(draft: TerminalDraft): { headline: string; context: string } {
  if (draft.status === "failed") {
    return {
      headline: "This run did not finish",
      context: "The recorded error is below. Closing this dialog does not retry the run, and it does not change the result.",
    };
  }
  if (draft.status === "cancelled") {
    return {
      headline: "This run was cancelled",
      context: "Cancellation is not a failed experiment. Anything recorded before the stop is on the run page. It is not treated as a finished result.",
    };
  }
  if (draft.status === "interrupted") {
    return draft.recoverable
      ? {
          headline: "A recovery checkpoint is recorded",
          context: "The run stopped before it finished. A checkpoint the trainer can resume from is recorded. Resume stays on the run page and is not started from this dialog.",
        }
      : {
          headline: "This run was interrupted",
          context: "The run stopped before it finished. No resume checkpoint is recorded, so there is no resume action for this outcome.",
        };
  }
  if (!draft.artifactReady) {
    return {
      headline: "The run finished",
      context: "Execution completed. The artifact this continuation needs is not available yet, so this dialog does not offer the next instrument.",
    };
  }
  switch (draft.instrument) {
    case "generate":
      return {
        headline: "Your training data is ready",
        context: "The dataset is registered for training. Opening the trainer does not start training and does not create another dataset.",
      };
    case "train":
      return {
        headline: "Your model is ready to investigate",
        context: "A model file is recorded. A completed training run does not establish predictive quality or a trading result.",
      };
    case "define":
      return {
        headline: "The labeling search is recorded",
        context: "The search finished. No candidate is selected from this dialog, and a high score is not a trading result.",
      };
    case "analyse":
      return {
        headline: "The analysis is recorded",
        context: "The job finished. An attribution is influence inside the model, not a cause in the market. No new analysis is started from this dialog.",
      };
    case "evaluate":
      return {
        headline: "Your evaluation is complete",
        context: "The backtest finished and wrote a result. A historical return is not future performance, and this dialog does not deploy the model.",
      };
    case "improve":
      return {
        headline: "The variant run is recorded",
        context: "The comparison finished. A change in one validation metric does not accept the variant, and nothing is promoted from this dialog.",
      };
    case "deploy":
      return {
        headline: "Your paper deployment is configured",
        context: "The paper bot exists. That does not mean a prediction has run, and no broker order is sent.",
      };
    default:
      return {
        headline: "The run finished",
        context: "The recorded result stays on its page.",
      };
  }
}

export function composeTerminal(draft: TerminalDraft, observedAt: number): TerminalEvent {
  const copy = statusCopy(draft);
  const emptyPreview = Boolean(draft.preview && draft.status === "succeeded" && draft.runId.startsWith("preview:") && draft.facts.length === 0);
  const context = draft.preview
    ? draft.status === "succeeded"
      ? "Development preview. This dialog was not opened by a live completion."
      : `Development preview. ${copy.context}`
    : draft.returned
      ? `${copy.context} This was already recorded when you returned. It was not monitored while this browser was closed.`
      : copy.context;
  const allowContinue = draft.status !== "succeeded" || draft.artifactReady;
  const primary = draft.primary && (draft.primary.kind === "inspect" || allowContinue) ? draft.primary : null;
  const secondary = (draft.secondary ?? [])
    .filter((link) => link.href !== primary?.href && (link.kind === "inspect" || allowContinue))
    .slice(0, 2);
  return {
    id: terminalEventId(draft),
    draft: { ...draft, detail: sanitizeDetail(draft.detail), facts: draft.facts.slice(0, 3) },
    headline: emptyPreview ? "Completion preview" : copy.headline,
    context,
    primary,
    secondary,
    observedAt,
  };
}

function structuralPreview(event: TerminalEvent): boolean {
  return event.draft.preview === true && event.draft.runId.startsWith("preview:");
}

export function enqueueTerminal(queue: TerminalEvent[], event: TerminalEvent): TerminalEvent[] {
  const base = queue.filter((item) => {
    if (!structuralPreview(event) && structuralPreview(item)) return false;
    if (event.draft.preview !== true && item.draft.preview) return false;
    return true;
  });
  const existing = base.find((item) => item.id === event.id);
  const next = existing
    ? base.map((item) => (item.id === event.id ? { ...event, observedAt: item.observedAt } : item))
    : [...base, event];
  next.sort((a, b) => a.observedAt - b.observedAt || a.id.localeCompare(b.id));
  return next.slice(-3);
}

export function presentTerminal(input: {
  queue: TerminalEvent[];
  acknowledged: Record<string, number>;
  blocked: boolean;
}): TerminalEvent | null {
  if (input.blocked) return null;
  return input.queue.find((event) => !(event.id in input.acknowledged)) ?? null;
}

export function rememberTerminal(current: Record<string, number>, id: string, at: number): Record<string, number> {
  const next = { ...current, [id]: at };
  const keys = Object.keys(next);
  if (keys.length <= 40) return next;
  const ordered = keys.sort((a, b) => next[a] - next[b]);
  for (const key of ordered.slice(0, keys.length - 40)) delete next[key];
  return next;
}
