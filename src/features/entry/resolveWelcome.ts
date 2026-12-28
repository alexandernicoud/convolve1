/**
 * Which welcome to show from recorded research, not from the account's age.
 * A database row that merely says "running" is not a live session.
 */

export type WelcomeRun = {
  id: string;
  tool: string;
  status: string;
  progress?: number | null;
  route?: string | null;
  updated_at?: number | null;
  recovery?: { resumable_from_epoch?: number | null; retry_only?: boolean | null } | null;
};

export type WelcomeExplicit = {
  title: string | null;
  stage: string | null;
  actionLabel: string;
  to: string;
  run: WelcomeRun | null;
};

export type WelcomeInput = {
  overview: "loading" | "unavailable" | "ready";
  counts: { datasets: number; models: number; runs: number; bots: number; experiments: number };
  /** Jobs the client is actually tracking. Not the overview's historical status. */
  live: WelcomeRun[];
  explicit: WelcomeExplicit | null;
  /** A run observed earlier that the record now shows as finished. Not a live completion. */
  review?: {
    title: string;
    to: string;
    eventId: string;
    extra: number;
  } | null;
};

export type WelcomeModel =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | {
      kind: "running";
      tool: string;
      runId: string;
      status: "running" | "queued";
      progress: string | null;
      to: string;
    }
  | {
      kind: "attention";
      tool: string;
      runId: string;
      status: "interrupted" | "failed" | "cancelled";
      note: string;
      to: string;
    }
  | {
      kind: "review";
      title: string;
      to: string;
      eventId: string;
      extra: number;
    }
  | {
      kind: "continue";
      title: string;
      stage: string | null;
      actionLabel: string;
      to: string;
    }
  | { kind: "choose" }
  | { kind: "empty" };

const TOOLS: Record<string, string> = {
  trainer: "Trainer",
  backtester: "Backtester",
  "training-chart-generator": "Generator",
  generator: "Generator",
  testdata: "Test data",
  analysis: "Analysis",
  lab: "Analysis",
  optimizer: "Labeling Optimizer",
  labeling: "Labeling Optimizer",
  improve: "Improve",
  deploy: "Deploy",
};

export function toolLabel(tool: string): string {
  return TOOLS[tool] || "Research";
}

function inspectPath(route: string | null | undefined): string {
  if (route && route.startsWith("/tools/")) return route;
  return "/tools/run-log";
}

function progressLabel(progress: number | null | undefined): string | null {
  if (typeof progress !== "number" || !Number.isFinite(progress)) return null;
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  return `${pct}% recorded`;
}

function attentionNote(run: WelcomeRun): string {
  if (run.status === "failed") return "This session failed. Opening it does not start it again.";
  if (run.status === "cancelled") return "This session was cancelled. Opening it does not start it again.";
  const epoch = run.recovery?.resumable_from_epoch;
  if (typeof epoch === "number") {
    return `A checkpoint after epoch ${epoch} is recorded. Continuation is approximate, not a guaranteed resume.`;
  }
  if (run.recovery?.retry_only) return "No checkpoint is recorded. This session can be inspected. It cannot resume.";
  return "This session was interrupted. No resume checkpoint is recorded.";
}

function attentionStatus(status: string): "interrupted" | "failed" | "cancelled" | null {
  if (status === "interrupted" || status === "failed" || status === "cancelled") return status;
  return null;
}

function hasResearch(counts: WelcomeInput["counts"]): boolean {
  return counts.datasets + counts.models + counts.runs + counts.bots + counts.experiments > 0;
}

export function resolveWelcome(input: WelcomeInput): WelcomeModel {
  const live = input.live.find((run) => run.status === "running" || run.status === "queued");
  if (live && (live.status === "running" || live.status === "queued")) {
    return {
      kind: "running",
      tool: toolLabel(live.tool),
      runId: live.id,
      status: live.status,
      progress: progressLabel(live.progress),
      to: inspectPath(live.route),
    };
  }

  if (input.overview === "unavailable") return { kind: "unavailable" };
  if (input.overview === "loading") return { kind: "loading" };

  const explicitAttention = input.explicit?.run ? attentionStatus(input.explicit.run.status) : null;
  const trackedInterrupted = input.live.find((run) => run.status === "interrupted");
  const attention = explicitAttention && input.explicit?.run
    ? input.explicit.run
    : trackedInterrupted ?? null;
  const attentionKind = attention ? attentionStatus(attention.status) : null;
  if (attention && attentionKind) {
    return {
      kind: "attention",
      tool: toolLabel(attention.tool),
      runId: attention.id,
      status: attentionKind,
      note: attentionNote(attention),
      to: inspectPath(attention.route || input.explicit?.to),
    };
  }

  if (input.review && input.review.to.startsWith("/tools/") && input.review.eventId) {
    return {
      kind: "review",
      title: input.review.title.trim() || "Recorded research",
      to: input.review.to,
      eventId: input.review.eventId,
      extra: Math.max(0, input.review.extra),
    };
  }

  if (input.explicit && input.explicit.to.startsWith("/")) {
    return {
      kind: "continue",
      title: input.explicit.title?.trim() || "Selected research",
      stage: input.explicit.stage,
      actionLabel: input.explicit.actionLabel,
      to: input.explicit.to,
    };
  }

  if (hasResearch(input.counts)) return { kind: "choose" };
  return { kind: "empty" };
}
