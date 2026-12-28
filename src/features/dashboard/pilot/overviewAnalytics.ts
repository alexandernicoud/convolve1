import type { GlobalRun, ReviewModel, ReviewOverviewResponse, ReviewRun } from "@/lib/api";
import { producedListedAsset } from "@/features/review/lib/runs";

const LAB_SESSION_RE = /^lab_\d{8}_\d{6}_[a-f0-9]{6}$/i;

export function isLabSessionRun(run: { id?: string | null; message?: string | null }): boolean {
  return Boolean(run.id && LAB_SESSION_RE.test(run.id) && /^Lab:/i.test(run.message || ""));
}

export function normalizeRunTool(run: {
  id?: string | null;
  tool?: string | null;
  message?: string | null;
  analysis_id?: string | null;
  training?: unknown;
}): string {
  if (isLabSessionRun(run)) return "analysis";
  if (run.tool === "analysis" || run.tool === "trainer") return run.tool;
  if (run.tool) return run.tool;
  if (run.analysis_id && !run.training) return "analysis";
  return "unknown";
}

export function normalizeRunStatus(status?: string | null): "running" | "queued" | "succeeded" | "failed" | "interrupted" | "cancelled" | "other" {
  const s = (status || "").toLowerCase();
  if (s === "running") return "running";
  if (s === "queued" || s === "pending") return "queued";
  if (s === "succeeded" || s === "done" || s === "completed") return "succeeded";
  if (s === "failed" || s === "error") return "failed";
  if (s === "interrupted") return "interrupted";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return "other";
}

/**
 * Canonical definition of an eligible trained model for Evaluation Coverage.
 * Non-archived, non-candidate trained models belonging to the loaded account overview.
 */
export function isEligibleTrainedModel(model: ReviewModel): boolean {
  return model.source === "trained" && !model.archived && model.lifecycle !== "candidate";
}

/**
 * Build the set of model/training-run identifiers that have at least one qualifying
 * succeeded backtest in the canonical account overview.
 */
export function buildEvaluatedModelIndex(
  overview: Pick<ReviewOverviewResponse, "runs">,
): { modelIds: Set<string>; trainerRunIds: Set<string> } {
  const modelIds = new Set<string>();
  const trainerRunIds = new Set<string>();
  for (const run of overview.runs) {
    if (run.tool !== "backtester") continue;
    if (normalizeRunStatus(run.status) !== "succeeded") continue;
    if (run.links?.model_id) modelIds.add(run.links.model_id);
    if (run.links?.trainer_run_id) trainerRunIds.add(run.links.trainer_run_id);
  }
  return { modelIds, trainerRunIds };
}

/**
 * Whether a model has a qualifying succeeded backtest in the loaded overview.
 * Shared across Overview KPIs, Evaluation Coverage, and Search Hub Models filtering
 * so numerator and denominator always match identically.
 */
export function modelHasQualifyingEvaluation(
  model: ReviewModel,
  index: { modelIds: Set<string>; trainerRunIds: Set<string> },
): boolean {
  if (index.modelIds.has(model.id)) return true;
  if (model.training_run_id && index.trainerRunIds.has(model.training_run_id)) return true;
  return false;
}

export interface EvaluationCoverage {
  totalTrained: number;
  evaluated: number;
  unevaluated: number;
  coveragePct: number | null;
}

export function computeEvaluationCoverage(overview: ReviewOverviewResponse | null): EvaluationCoverage | null {
  if (!overview) return null;
  const eligible = overview.models.filter(isEligibleTrainedModel);
  const index = buildEvaluatedModelIndex(overview);
  let evaluated = 0;
  for (const m of eligible) {
    if (modelHasQualifyingEvaluation(m, index)) evaluated += 1;
  }
  const totalTrained = eligible.length;
  const unevaluated = Math.max(0, totalTrained - evaluated);
  const coveragePct = totalTrained > 0 ? Math.round((evaluated / totalTrained) * 100) : null;
  return { totalTrained, evaluated, unevaluated, coveragePct };
}

export interface ReconciledRunEntry {
  id: string;
  tool: string;
  status: ReturnType<typeof normalizeRunStatus>;
  rawStatus: string;
  updatedAt: number;
  overviewRun?: ReviewRun;
  liveRun?: GlobalRun;
}

export interface ReconciledRunMetrics {
  entries: ReconciledRunEntry[];
  totalRuns: number;
  standaloneRuns: number;
  foldedAssetRuns: number;
  running: ReconciledRunEntry[];
  queued: ReconciledRunEntry[];
  activeCount: number;
  completedCount: number;
  failedRuns: ReconciledRunEntry[];
  interruptedRuns: ReconciledRunEntry[];
  cancelledCount: number;
  attentionCount: number;
}

/**
 * Reconciles persisted overview runs with live session runsStore entries by canonical run ID.
 * Eliminates UX-013 discrepancies between Execution status, Needs Attention, and KPI run totals.
 */
export function reconcileOverviewRuns(
  overview: ReviewOverviewResponse | null,
  liveRunsById: Record<string, GlobalRun>,
): ReconciledRunMetrics {
  const byId = new Map<string, ReconciledRunEntry>();

  for (const run of overview?.runs ?? []) {
    const status = normalizeRunStatus(run.status);
    byId.set(run.id, {
      id: run.id,
      tool: normalizeRunTool(run),
      status,
      rawStatus: run.status,
      updatedAt: Number(run.finished_at || run.updated_at || run.created_at || 0),
      overviewRun: run,
    });
  }

  for (const live of Object.values(liveRunsById)) {
    const liveStatus = normalizeRunStatus(live.status);
    const liveUpdated = Number(live.updated_at || 0) > 1e12 ? Number(live.updated_at) / 1000 : Number(live.updated_at || 0);
    const existing = byId.get(live.id);
    if (!existing) {
      byId.set(live.id, {
        id: live.id,
        tool: normalizeRunTool(live),
        status: liveStatus,
        rawStatus: live.status,
        updatedAt: liveUpdated,
        liveRun: live,
      });
    } else {
      // Live in-session status wins if fresher or actively executing, without creating duplicate entries.
      const preferLive =
        liveStatus === "running" ||
        liveStatus === "queued" ||
        (liveUpdated > existing.updatedAt && liveStatus !== existing.status);
      byId.set(live.id, {
        ...existing,
        liveRun: live,
        status: preferLive ? liveStatus : existing.status,
        rawStatus: preferLive ? live.status : existing.rawStatus,
        updatedAt: Math.max(existing.updatedAt, liveUpdated),
      });
    }
  }

  const entries = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  const running: ReconciledRunEntry[] = [];
  const queued: ReconciledRunEntry[] = [];
  const failedRuns: ReconciledRunEntry[] = [];
  const interruptedRuns: ReconciledRunEntry[] = [];
  let completedCount = 0;
  let cancelledCount = 0;

  for (const entry of entries) {
    switch (entry.status) {
      case "running":
        running.push(entry);
        break;
      case "queued":
        queued.push(entry);
        break;
      case "succeeded":
        completedCount += 1;
        break;
      case "failed":
        failedRuns.push(entry);
        break;
      case "interrupted":
        interruptedRuns.push(entry);
        break;
      case "cancelled":
        cancelledCount += 1;
        break;
      default:
        break;
    }
  }

  const standaloneRuns = overview
    ? overview.runs.filter((r) => !producedListedAsset(r, overview)).length
    : entries.length;
  const totalRuns = entries.length;
  const foldedAssetRuns = overview ? Math.max(0, overview.runs.length - standaloneRuns) : 0;

  return {
    entries,
    totalRuns,
    standaloneRuns,
    foldedAssetRuns,
    running,
    queued,
    activeCount: running.length + queued.length,
    completedCount,
    failedRuns,
    interruptedRuns,
    cancelledCount,
    attentionCount: interruptedRuns.length + failedRuns.length,
  };
}

export interface InstrumentCompositionBucket {
  id: string;
  label: string;
  count: number;
  sharePct: number;
  href: string;
}

const INSTRUMENT_BUCKETS: {
  id: string;
  label: string;
  match: (tool: string) => boolean;
  href: string;
}[] = [
  {
    id: "generator",
    label: "Generator",
    match: (t) => t === "training-chart-generator" || t === "testdata",
    href: "/tools/run-log?tab=runs&scope=all&family=datasets",
  },
  {
    id: "trainer",
    label: "Trainer",
    match: (t) => t === "trainer",
    href: "/tools/run-log?tab=runs&scope=all&type=trainer",
  },
  {
    id: "backtester",
    label: "Backtester",
    match: (t) => t === "backtester",
    href: "/tools/run-log?tab=runs&scope=all&type=backtester",
  },
  {
    id: "analysis",
    label: "Analysis",
    match: (t) => t === "analysis",
    href: "/tools/run-log?tab=runs&scope=all&type=analysis",
  },
  {
    id: "labeling-optimizer",
    label: "Labeling Opt.",
    match: (t) => t === "labeling-optimizer",
    href: "/tools/run-log?tab=runs&scope=all&type=labeling-optimizer",
  },
  {
    id: "improve",
    label: "Improve",
    match: (t) => t === "improve",
    href: "/tools/run-log?tab=runs&scope=all&type=improve",
  },
];

/**
 * Distribution of recorded executions across canonical research instruments.
 * Counts executions (distinct from unique stored artifacts).
 */
export function computeResearchComposition(entries: ReconciledRunEntry[]): InstrumentCompositionBucket[] {
  const total = entries.length;
  const counts = new Map<string, number>();
  let otherCount = 0;

  for (const entry of entries) {
    const bucket = INSTRUMENT_BUCKETS.find((b) => b.match(entry.tool));
    if (bucket) {
      counts.set(bucket.id, (counts.get(bucket.id) ?? 0) + 1);
    } else {
      otherCount += 1;
    }
  }

  const out: InstrumentCompositionBucket[] = INSTRUMENT_BUCKETS.map((b) => {
    const count = counts.get(b.id) ?? 0;
    return {
      id: b.id,
      label: b.label,
      count,
      sharePct: total > 0 ? Math.round((count / total) * 100) : 0,
      href: b.href,
    };
  }).filter((b) => b.count > 0 || ["generator", "trainer", "backtester", "analysis"].includes(b.id));

  if (otherCount > 0) {
    out.push({
      id: "other",
      label: "Other",
      count: otherCount,
      sharePct: total > 0 ? Math.round((otherCount / total) * 100) : 0,
      href: "/tools/run-log?tab=runs&scope=all&family=other",
    });
  }

  return out.sort((a, b) => b.count - a.count);
}
