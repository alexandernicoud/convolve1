import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Clock,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  WifiOff,
  XCircle,
} from "lucide-react";
import type { ReviewOverviewResponse } from "@/lib/api";
import { btnSm, cx } from "@/features/review/components/primitives";
import { datasetName, modelName } from "@/features/review/lib/naming";
import { workspaceSurface } from "@/features/workspace/layout";
import { StageList, type StageState } from "@/features/workspace/progress";
import { KeyValueGrid } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import {
  uncertaintyCopy,
  type ConfirmedComputationView,
} from "@/features/reliability/computationStatus";
import { failureUserCopy, type ClassifiedFailure } from "@/lib/serviceFailure";
import {
  experimentOverviewHref,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { fmtDateTime, fmtInt, fmtPct } from "@/lib/viz/format";
import { isV2, TERMINAL, type BacktestStatus, type Summary } from "./api";
import { positionPolicyLabel, resolveRecordedPositionPolicy } from "./positionPolicy";
import { fmtDay, fmtMoney } from "./ui";

export type BacktestStageId =
  | "preparing"
  | "inference"
  | "validation"
  | "simulation"
  | "metrics"
  | "saving";

export const BACKTEST_STAGES: { id: BacktestStageId; label: string; detail: string }[] = [
  {
    id: "preparing",
    label: "Preparing",
    detail: "Verifying dataset provenance, loading market data, and loading the selected model.",
  },
  {
    id: "inference",
    label: "Model inference",
    detail: "Scoring historical test charts with the selected trained checkpoint.",
  },
  {
    id: "validation",
    label: "Validation & audit",
    detail: "Locking the probability threshold and auditing information availability.",
  },
  {
    id: "simulation",
    label: "Portfolio simulation",
    detail: "Simulating chronological entries, independent position exits, and transaction costs on OHLC bars.",
  },
  {
    id: "metrics",
    label: "Metrics & baselines",
    detail: "Computing trading metrics, cost robustness, and no-model benchmarks under the same execution policy.",
  },
  {
    id: "saving",
    label: "Saving results",
    detail: "Persisting summary JSON, trade lots, skipped signals, and daily equity curves.",
  },
];

const STAGE_INDEX: Record<BacktestStageId, number> = {
  preparing: 0,
  inference: 1,
  validation: 2,
  simulation: 3,
  metrics: 4,
  saving: 5,
};

function resolveStageId(status: BacktestStatus | null): BacktestStageId | null {
  if (!status) return null;
  if (status.status === "queued" || status.status === "pending") return null;
  const raw = (status.stage || "").toLowerCase();
  if (raw in STAGE_INDEX) return raw as BacktestStageId;
  const msg = (status.message || "").toLowerCase();
  if (/saving results|completed successfully|generate charts/.test(msg)) return "saving";
  if (/computing metrics|robustness|baselines|threshold sensitivity/.test(msg)) return "metrics";
  if (/simulating portfolio|running simulation|running backtest simulation/.test(msg)) return "simulation";
  if (/selecting threshold|auditing information/.test(msg)) return "validation";
  if (/predicting|processing predictions/.test(msg)) return "inference";
  if (/verifying dataset|loading model|loading dataset|preparing|starting/.test(msg)) return "preparing";
  const p = Number(status.progress ?? 0);
  if (p >= 0.92) return "saving";
  if (p >= 0.7) return "metrics";
  if (p >= 0.6) return "simulation";
  if (p >= 0.51) return "validation";
  if (p >= 0.16) return "inference";
  return "preparing";
}

function buildStageSteps(status: BacktestStatus): { id: string; label: string; state: StageState }[] {
  const queued = status.status === "queued" || status.status === "pending";
  const stopped = status.status === "failed" || status.status === "cancelled" || status.status === "interrupted";
  const succeeded = status.status === "succeeded";
  const currentId = resolveStageId(status);
  const currentIdx = currentId ? STAGE_INDEX[currentId] : -1;

  return BACKTEST_STAGES.map((stage, idx) => {
    let state: StageState = "pending";
    if (succeeded) state = "done";
    else if (queued) state = "pending";
    else if (stopped) state = idx < currentIdx ? "done" : idx === currentIdx ? "stopped" : "pending";
    else if (idx < currentIdx) state = "done";
    else if (idx === currentIdx) state = "active";
    return { id: stage.id, label: stage.label, state };
  });
}

function toEpochSeconds(value: number): number {
  return value > 1e12 ? value / 1000 : value;
}

function formatElapsed(startedAt: number | null | undefined, endAtSeconds: number): string {
  if (startedAt == null || !Number.isFinite(startedAt)) return "—";
  const span = Math.max(0, Math.floor(endAtSeconds - toEpochSeconds(startedAt)));
  const h = Math.floor(span / 3600);
  const m = Math.floor((span % 3600) / 60);
  const s = span % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatClockTime(epochMsOrSec: number | null | undefined): string {
  if (epochMsOrSec == null || !Number.isFinite(epochMsOrSec)) return "—";
  const ms = epochMsOrSec > 1e12 ? epochMsOrSec : epochMsOrSec * 1000;
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function shortDate(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return fmtDay(raw);
}

export interface ResolvedExperimentLink {
  id: string;
  name: string;
}

export interface ResolvedRunIdentity {
  title: string;
  modelLabel: string | null;
  datasetLabel: string | null;
  symbols: string[];
  /** Validated, authorised experiment destination (never stale, never arbitrarily guessed across multiple memberships). */
  experimentId: string | null;
  experimentName: string | null;
  /** All valid, authorised experiment memberships for this run (used when a run belongs to multiple experiments without explicit selection). */
  memberExperiments: ResolvedExperimentLink[];
  /** True when the overview has loaded and confirmed this run has no valid experiment membership. */
  unassigned: boolean;
  /** True when an explicit or historical experiment reference no longer resolves to an authorised, active experiment. */
  staleExperimentReference: boolean;
}

function modelLabelIncludesSymbols(modelLabel: string, symbols: string[]): boolean {
  if (!modelLabel || !symbols.length) return false;
  const upper = modelLabel.toUpperCase();
  return symbols.every((sym) => {
    const escaped = sym.trim().toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return escaped.length > 0 && new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`).test(upper);
  });
}

/**
 * Resolve human-readable identity and authoritative experiment destination
 * from persisted status, results summary, and overview records.
 * Never returns a raw UUID/hash as the main run title, never renders broken
 * links to stale/deleted experiments, and never arbitrarily selects the first
 * experiment when a run belongs to multiple experiments without explicit context.
 */
export function resolveBacktestIdentity(input: {
  runId: string;
  status: BacktestStatus | null;
  summary: Summary | null;
  overview: ReviewOverviewResponse | null;
  explicitExperimentId?: string | null;
  fallbackExperimentId: string | null;
}): ResolvedRunIdentity {
  const { runId, status, summary, overview, explicitExperimentId, fallbackExperimentId } = input;
  const v2 = summary && isV2(summary) ? summary : null;
  const cfg = (status?.config ?? (summary?.config as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
  const dsMeta = status?.dataset_meta ?? null;

  const runRecord = overview?.runs.find((r) => r.id === runId) ?? null;

  // Model lookup
  const trainerRunId =
    (typeof cfg.trainer_run_id === "string" && cfg.trainer_run_id) ||
    v2?.model.trainer_run_id ||
    v2?.model.training_run_id ||
    runRecord?.links?.trainer_run_id ||
    null;
  const modelId =
    (typeof cfg.model_id === "string" && cfg.model_id) ||
    v2?.model.model_id ||
    runRecord?.links?.model_id ||
    null;
  const matchedModel = overview?.models.find(
    (m) => (trainerRunId && (m.training_run_id === trainerRunId || m.id === trainerRunId)) || (modelId && m.id === modelId),
  );
  const modelLabel = matchedModel
    ? modelName(matchedModel).title
    : typeof cfg.model_name === "string" && cfg.model_name
      ? cfg.model_name.replace(/\.keras$/i, "")
      : trainerRunId
        ? `Trained model (${trainerRunId.slice(0, 8)})`
        : modelId
          ? `Model (${modelId.slice(0, 8)})`
          : null;

  // Dataset lookup
  const datasetId =
    (typeof cfg.dataset_id === "string" && cfg.dataset_id) ||
    dsMeta?.dataset_id ||
    v2?.dataset.dataset_id ||
    runRecord?.links?.dataset_id ||
    null;
  const matchedDataset = overview?.datasets.find((d) => datasetId && d.id === datasetId);
  const datasetLabel = matchedDataset
    ? datasetName(matchedDataset).title
    : dsMeta?.name || (datasetId ? `Dataset (${datasetId.slice(0, 8)})` : null);

  // Symbols
  const rawSymbols = v2?.dataset.symbols ?? dsMeta?.symbols ?? matchedDataset?.symbols ?? [];
  const symbols = Array.isArray(rawSymbols)
    ? rawSymbols.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : typeof rawSymbols === "string"
      ? rawSymbols.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  // Authoritative experiment resolution (validated against active, authorised overview experiments).
  const overviewLoaded = Boolean(overview);
  const validExperiments = new Map(
    (overview?.experiments ?? [])
      .filter((e) => !e.archived)
      .map((e) => [e.id, e]),
  );
  const rawMemberIds = Array.from(new Set(runRecord?.experiment_ids ?? []));
  const memberExperiments: ResolvedExperimentLink[] = overviewLoaded
    ? rawMemberIds
        .map((id) => validExperiments.get(id))
        .filter((e): e is NonNullable<typeof e> => Boolean(e))
        .map((e) => ({ id: e.id, name: e.name }))
    : [];

  const explicitId = (explicitExperimentId || "").trim() || null;
  const fallbackId = (fallbackExperimentId || "").trim() || null;
  const statusExpId = (status?.experiment_folder_id || "").trim() || null;

  let experimentId: string | null = null;
  let experimentName: string | null = null;
  let staleExperimentReference = false;

  if (overviewLoaded) {
    // 1. Preserve explicitly selected experiment context (e.g. ?experiment=...) when valid and authorised.
    if (explicitId) {
      const folder = validExperiments.get(explicitId);
      if (folder) {
        experimentId = folder.id;
        experimentName = folder.name;
      } else {
        staleExperimentReference = true;
      }
    }

    // 2. Otherwise check session fallback if it matches a valid membership of this run.
    if (!experimentId && fallbackId && fallbackId !== explicitId) {
      const folder = validExperiments.get(fallbackId);
      if (folder && (rawMemberIds.includes(folder.id) || statusExpId === folder.id)) {
        experimentId = folder.id;
        experimentName = folder.name;
      }
    }

    // 3. Otherwise use unambiguous single valid membership — never arbitrarily pick index 0 when multiple exist.
    if (!experimentId) {
      if (memberExperiments.length === 1) {
        experimentId = memberExperiments[0].id;
        experimentName = memberExperiments[0].name;
      } else if (memberExperiments.length === 0 && statusExpId) {
        const folder = validExperiments.get(statusExpId);
        if (folder) {
          experimentId = folder.id;
          experimentName = folder.name;
        } else {
          staleExperimentReference = true;
        }
      }
    }
  }

  const unassigned = overviewLoaded && !experimentId && memberExperiments.length === 0;

  // Human-readable title (never a raw run ID, never duplicating symbol prefixes already in modelLabel)
  const customRunName = runRecord?.display_name || runRecord?.auto_name || null;
  let title = customRunName || "";
  if (!title) {
    const symPart =
      symbols.length > 0
        ? symbols.length <= 3
          ? symbols.join(", ")
          : `${symbols.slice(0, 2).join(", ")} +${symbols.length - 2}`
        : null;
    if (symPart && modelLabel) {
      title = modelLabelIncludesSymbols(modelLabel, symbols) ? modelLabel : `${symPart} · ${modelLabel}`;
    } else if (modelLabel && datasetLabel) {
      title = `${modelLabel} on ${datasetLabel}`;
    } else if (symPart) {
      title = `${symPart} backtest`;
    } else if (modelLabel) {
      title = `${modelLabel} backtest`;
    } else {
      title = "Backtest evaluation";
    }
  }

  return {
    title,
    modelLabel,
    datasetLabel,
    symbols,
    experimentId,
    experimentName,
    memberExperiments,
    unassigned,
    staleExperimentReference,
  };
}

export type BacktestPollIssueKind = "none" | "disconnected" | "server_error" | "client_error";

export function classifyBacktestPollIssue(
  pollFailure: ClassifiedFailure | null | undefined,
  pollError: string | null,
): BacktestPollIssueKind {
  if (!pollFailure && !pollError) return "none";
  if (pollFailure) {
    if (
      pollFailure.kind === "connection" ||
      pollFailure.kind === "timeout" ||
      pollFailure.status === 502 ||
      pollFailure.status === 503 ||
      pollFailure.status === 504
    ) {
      return "disconnected";
    }
    if (pollFailure.status != null && pollFailure.status >= 500) {
      return "server_error";
    }
    return "client_error";
  }
  if (pollError && /\b500\b|internal server error/i.test(pollError)) {
    return "server_error";
  }
  return "disconnected";
}

function statusPillAppearance(
  status: BacktestStatus["status"] | "disconnected" | "server_error" | "client_error" | "loading",
): { label: string; dotClass: string; textClass: string; borderClass: string } {
  switch (status) {
    case "queued":
    case "pending":
      return {
        label: "Queued",
        dotClass: "bg-[#FCD34D]",
        textClass: "text-[#FCD34D]",
        borderClass: "border-[#FCD34D]/30 bg-[#FCD34D]/[0.07]",
      };
    case "running":
      return {
        label: "Running",
        dotClass: "bg-[#A6ECC8] animate-pulse",
        textClass: "text-[#A6ECC8]",
        borderClass: "border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.08]",
      };
    case "disconnected":
      return {
        label: "Temporarily disconnected",
        dotClass: "bg-[#FCD34D]",
        textClass: "text-[#FCD34D]",
        borderClass: "border-[#FCD34D]/30 bg-[#FCD34D]/[0.07]",
      };
    case "server_error":
      return {
        label: "Status error",
        dotClass: "bg-[#FCD34D]",
        textClass: "text-[#FCD34D]",
        borderClass: "border-[#FCD34D]/30 bg-[#FCD34D]/[0.07]",
      };
    case "client_error":
      return {
        label: "Status unavailable",
        dotClass: "bg-[#FCD34D]",
        textClass: "text-[#FCD34D]",
        borderClass: "border-[#FCD34D]/30 bg-[#FCD34D]/[0.07]",
      };
    case "succeeded":
      return {
        label: "Completed",
        dotClass: "bg-[#A6ECC8]",
        textClass: "text-[#FAFAFA]/85",
        borderClass: "border-white/15 bg-white/[0.04]",
      };
    case "failed":
      return {
        label: "Failed",
        dotClass: "bg-[#FCA5A5]",
        textClass: "text-[#FCA5A5]",
        borderClass: "border-[#FCA5A5]/30 bg-[#FCA5A5]/[0.07]",
      };
    case "interrupted":
      return {
        label: "Interrupted",
        dotClass: "bg-[#FCA5A5]",
        textClass: "text-[#FCA5A5]",
        borderClass: "border-[#FCA5A5]/30 bg-[#FCA5A5]/[0.07]",
      };
    case "cancelled":
      return {
        label: "Cancelled",
        dotClass: "bg-white/45",
        textClass: "text-white/70",
        borderClass: "border-white/15 bg-white/[0.04]",
      };
    default:
      return {
        label: "Connecting",
        dotClass: "bg-white/45 animate-pulse",
        textClass: "text-white/70",
        borderClass: "border-white/15 bg-white/[0.04]",
      };
  }
}

function MultiExperimentMenu({ experiments }: { experiments: ResolvedExperimentLink[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#141414] px-2.5 py-1 text-[12px] text-[#FAFAFA]/85 transition hover:border-white/25 hover:text-[#FAFAFA]"
      >
        <FolderOpen className="h-3.5 w-3.5 text-[#FAFAFA]/65" />
        In {experiments.length} experiments
        <ChevronDown className="h-3 w-3 text-[#FAFAFA]/55" />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute left-0 top-full z-40 mt-1.5 min-w-[220px] rounded-lg border border-white/[0.12] bg-[#141414] p-1 shadow-xl"
        >
          <p className="px-2.5 py-1 text-[11px] text-[#FAFAFA]/45">Open experiment overview</p>
          {experiments.map((exp) => (
            <Link
              key={exp.id}
              role="menuitem"
              to={experimentOverviewHref(exp.id, true)}
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] text-[#FAFAFA]/85 transition hover:bg-white/[0.07] hover:text-[#FAFAFA]"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/50" />
              <span className="truncate">{exp.name}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function BacktestSessionHeader({
  runId,
  identity,
  status,
  summary,
  disconnected,
  pollFailure,
  pollError,
  fixtureLabel,
  onExperimentAssigned,
  actions,
}: {
  runId: string;
  identity: ResolvedRunIdentity;
  status: BacktestStatus | null;
  summary: Summary | null;
  disconnected: boolean;
  pollFailure?: ClassifiedFailure | null;
  pollError?: string | null;
  fixtureLabel?: string | null;
  onExperimentAssigned?: () => void;
  actions?: ReactNode;
}) {
  const pollIssue = disconnected
    ? classifyBacktestPollIssue(pollFailure, pollError ?? "disconnected")
    : "none";
  const pillKind:
    | BacktestStatus["status"]
    | "disconnected"
    | "server_error"
    | "client_error"
    | "loading" =
    pollIssue !== "none" ? pollIssue : status?.status ?? "loading";
  const pill = statusPillAppearance(pillKind);
  const experimentHref = identity.experimentId
    ? experimentOverviewHref(identity.experimentId, true)
    : null;
  const inheritedBacktestHref = (() => {
    const cfg = (status?.config ?? {}) as Record<string, unknown>;
    const params = new URLSearchParams();
    if (typeof cfg.trainer_run_id === "string" && cfg.trainer_run_id) params.set("modelRunId", cfg.trainer_run_id);
    else if (typeof cfg.model_id === "string" && cfg.model_id) params.set("modelId", cfg.model_id);
    const datasetId =
      (typeof cfg.dataset_id === "string" && cfg.dataset_id) || status?.dataset_meta?.dataset_id || null;
    if (datasetId) params.set("datasetId", datasetId);
    params.set("fromBacktest", runId);
    const q = params.toString();
    return withExperimentDestination(`/tools/backtester?${q}`, identity.experimentId);
  })();
  const backtesterHref = inheritedBacktestHref;
  const completed = status?.status === "succeeded" && Boolean(status?.result_ready);

  return (
    <header className="space-y-2 border-b border-white/[0.07] pb-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#FAFAFA]/55">
          {experimentHref ? (
            <Link
              to={experimentHref}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.12] bg-[#141414] px-2.5 py-1 text-[12px] font-medium text-[#FAFAFA]/90 transition hover:border-white/25 hover:text-[#FAFAFA]"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
              <span>Return to experiment</span>
              {identity.experimentName ? (
                <span className="font-normal text-[#FAFAFA]/55">· {identity.experimentName}</span>
              ) : null}
            </Link>
          ) : identity.memberExperiments.length > 1 ? (
            <>
              <MultiExperimentMenu experiments={identity.memberExperiments} />
              <Link
                to={backtesterHref}
                className="inline-flex items-center gap-1 text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Backtester
              </Link>
            </>
          ) : (
            <>
              <Link
                to={backtesterHref}
                className="inline-flex items-center gap-1 text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Backtester
              </Link>
              <Link
                to="/tools/run-log?tab=experiments"
                className="inline-flex items-center gap-1 text-[#FAFAFA]/45 transition hover:text-[#FAFAFA]/80"
              >
                <Search className="h-3 w-3" /> Search Hub
              </Link>
            </>
          )}
          {identity.staleExperimentReference && !experimentHref ? (
            <span className="text-[11.5px] text-[#FAFAFA]/45">
              Previous experiment unavailable
            </span>
          ) : null}
          {fixtureLabel ? (
            <span className="rounded border border-[#FCD34D]/35 bg-[#FCD34D]/10 px-2 py-0.5 text-[11px] font-medium text-[#FCD34D]">
              {fixtureLabel}
            </span>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="min-w-0 truncate text-[17px] font-medium tracking-tight text-[#FAFAFA]">
            {identity.title}
          </h2>
          <span
            className={cx(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
              pill.borderClass,
              pill.textClass,
            )}
          >
            <span className={cx("h-1.5 w-1.5 rounded-full", pill.dotClass)} />
            {pill.label}
          </span>
        </div>

        <p className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-[#FAFAFA]/50">
          <span>{summary ? summary.methodology.label : status?.methodology?.label ?? "Price-based simulation"}</span>
          {summary && isV2(summary) ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{summary.evaluation_class.replace(/_/g, " ")}</span>
            </>
          ) : null}
          {!completed && status?.started_at ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Started {fmtDateTime(status.started_at)}</span>
            </>
          ) : null}
        </p>
      </div>
    </header>
  );
}

export function BacktestLiveSession({
  runId,
  status,
  confirmedView,
  pollError,
  pollFailure,
  onRecheck,
  identity,
  fixtureLabel,
}: {
  runId: string;
  status: BacktestStatus | null;
  confirmedView: ConfirmedComputationView;
  pollError: string | null;
  pollFailure?: ClassifiedFailure | null;
  onRecheck: () => void;
  identity: ResolvedRunIdentity;
  fixtureLabel?: string | null;
}) {
  const live = Boolean(status && !TERMINAL.includes(status.status));
  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);

  // Gentle 1-second elapsed clock ONLY while the run is actively queued/running and connected.
  useEffect(() => {
    if (!live || pollError) return;
    const t = setInterval(() => setNowSec(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [live, pollError]);

  const disconnectedWithPrior = Boolean(pollError && status);
  const disconnectedWithoutPrior = Boolean(pollError && !status);

  const steps = useMemo(() => (status ? buildStageSteps(status) : []), [status]);
  const currentStageId = resolveStageId(status);
  const currentStageMeta = currentStageId ? BACKTEST_STAGES.find((s) => s.id === currentStageId) : null;

  const isQueued = status?.status === "queued" || status?.status === "pending";
  const isRunning = status?.status === "running";
  const isFailed = status?.status === "failed";
  const isInterrupted = status?.status === "interrupted";
  const isCancelled = status?.status === "cancelled";
  const isFinalizingResults = status?.status === "succeeded" && !status.result_ready;

  const rawProgress = status && Number.isFinite(status.progress) ? Math.max(0, Math.min(1, status.progress)) : null;
  const hasQuantifiedProgress = Boolean(
    isRunning &&
      ((status?.units_done != null && status?.units_total != null && status.units_total > 0) ||
        (rawProgress != null && rawProgress > 0)),
  );
  const progressPct = rawProgress != null ? Math.round(rawProgress * 100) : null;

  const elapsedEnd =
    !live && status?.updated_at && Number.isFinite(status.updated_at)
      ? toEpochSeconds(status.updated_at)
      : nowSec;
  const elapsed = formatElapsed(status?.started_at, elapsedEnd);
  const lastConfirmedText = formatClockTime(confirmedView.retrievedAt ?? status?.updated_at ?? null);

  const experimentHref = identity.experimentId
    ? experimentOverviewHref(identity.experimentId, true)
    : null;

  // Accepted run configuration summary (persisted backend metadata only — never form state)
  const cfg = (status?.config ?? {}) as Record<string, unknown>;
  const dsMeta = status?.dataset_meta ?? null;
  const labelDef = dsMeta?.label_definition ?? null;
  const newBacktestHref = (() => {
    const params = new URLSearchParams();
    if (typeof cfg.trainer_run_id === "string" && cfg.trainer_run_id) params.set("modelRunId", String(cfg.trainer_run_id));
    else if (typeof cfg.model_id === "string" && cfg.model_id) params.set("modelId", String(cfg.model_id));
    const datasetId =
      (typeof cfg.dataset_id === "string" && cfg.dataset_id) || dsMeta?.dataset_id || null;
    if (datasetId) params.set("datasetId", datasetId);
    params.set("fromBacktest", runId);
    return withExperimentDestination(`/tools/backtester?${params.toString()}`, identity.experimentId);
  })();

  const resolvedPolicy = status
    ? resolveRecordedPositionPolicy({
        methodology: status.methodology,
        config: cfg,
      })
    : null;

  const tpText =
    labelDef?.tp_frac != null
      ? `${(labelDef.tp_frac * 100).toFixed(2)}%`
      : typeof cfg.tp_pct === "number"
        ? `${cfg.tp_pct}%`
        : null;
  const slText =
    labelDef?.sl_frac != null
      ? `${(labelDef.sl_frac * 100).toFixed(2)}%`
      : typeof cfg.sl_pct === "number"
        ? `${cfg.sl_pct}%`
        : null;
  const horizonText = labelDef?.horizon_bars != null ? `${fmtInt(labelDef.horizon_bars)} bars` : null;
  const exitSummary =
    tpText || slText
      ? [`TP ${tpText ?? "—"}`, `SL ${slText ?? "—"}`, horizonText ? `H ${horizonText}` : null]
          .filter(Boolean)
          .join(" · ")
      : "From dataset labels";

  const periodStart = shortDate(dsMeta?.start_date);
  const periodEnd = shortDate(dsMeta?.end_date);
  const periodSummary =
    periodStart && periodEnd ? `${periodStart} → ${periodEnd}` : periodStart || periodEnd || "From test dataset";

  const thresholdMode = cfg.threshold_mode === "validation" ? "Validation-locked" : cfg.threshold_mode === "fixed" ? "Fixed" : null;
  const thresholdSummary =
    thresholdMode === "Validation-locked"
      ? "Validation-locked"
      : typeof cfg.confidence_threshold === "number"
        ? `${cfg.confidence_threshold.toFixed(2)}${thresholdMode ? ` (${thresholdMode})` : ""}`
        : thresholdMode ?? "Not recorded";

  const capitalNum = typeof cfg.starting_capital === "number" ? cfg.starting_capital : null;
  const sizeNum = typeof cfg.position_size_pct === "number" ? cfg.position_size_pct : null;
  const maxLotsNum = typeof cfg.max_concurrent_positions === "number" ? cfg.max_concurrent_positions : null;
  const maxExpNum = typeof cfg.max_exposure_pct === "number" ? cfg.max_exposure_pct : null;
  const commNum = typeof cfg.commission_pct === "number" ? cfg.commission_pct : null;
  const slipNum = typeof cfg.slippage_pct === "number" ? cfg.slippage_pct : null;

  const configRows: [string, string][] = [
    ["Model", identity.modelLabel ?? "Recorded in run"],
    ["Test dataset", identity.datasetLabel ?? "Recorded in run"],
    ["Assets", identity.symbols.length ? identity.symbols.join(", ") : "Not recorded"],
    ["Test period", periodSummary],
    ["Timeframe", dsMeta?.timeframe ?? "Not recorded"],
    ["Exits (TP / SL / H)", exitSummary],
    ["Threshold", thresholdSummary],
    [
      "Capital & sizing",
      capitalNum != null
        ? `${fmtMoney(capitalNum)}${sizeNum != null ? ` · ${sizeNum}% / lot` : ""}`
        : sizeNum != null
          ? `${sizeNum}% / lot`
          : "Not recorded",
    ],
    [
      "Position policy",
      resolvedPolicy
        ? `${positionPolicyLabel(resolvedPolicy.policy)}${resolvedPolicy.maxPositionsPerSymbol != null ? ` (${resolvedPolicy.maxPositionsPerSymbol}/asset)` : ""}`
        : "Not recorded",
    ],
    [
      "Portfolio limits",
      maxLotsNum != null || maxExpNum != null
        ? `${maxLotsNum != null ? `Max ${maxLotsNum} lots` : "—"} · ${maxExpNum != null ? `${maxExpNum}% exposure` : "—"}`
        : "Not recorded",
    ],
    [
      "Trading costs",
      commNum != null || slipNum != null
        ? `${commNum ?? 0}% comm · ${slipNum ?? 0}% slip / side`
        : "Not recorded",
    ],
  ];

  const extraConfigRows: [string, string][] = [
    ["Run ID", runId],
    ["Engine", status?.engine === "v2" ? "Price simulation (v2)" : status?.engine === "v1" ? "Legacy (v1)" : "Not recorded"],
    ...(typeof cfg.sample_size !== "undefined" ? [["Sample size", String(cfg.sample_size)] as [string, string]] : []),
    ...(typeof cfg.img_size === "number" ? [["Image size", `${cfg.img_size} px`] as [string, string]] : []),
    ...(typeof cfg.max_drawdown_pct === "number" ? [["Drawdown halt", fmtPct(cfg.max_drawdown_pct / 100, 1)] as [string, string]] : []),
    ...(dsMeta?.total_images != null ? [["Charts in dataset", fmtInt(dsMeta.total_images)] as [string, string]] : []),
  ];

  const pollIssue = classifyBacktestPollIssue(pollFailure, pollError);
  const uncertaintyBanner = disconnectedWithPrior ? uncertaintyCopy(confirmedView) : null;

  if (disconnectedWithoutPrior) {
    const isServerError = pollIssue === "server_error";
    const isClientError = pollIssue === "client_error";
    const statusCodeLabel = pollFailure?.status ? ` (HTTP ${pollFailure.status})` : "";
    const clientCopy = pollFailure ? failureUserCopy(pollFailure) : null;
    const canRetry = !isClientError || (pollFailure?.retryable ?? true);

    const heading = isServerError
      ? "Server error loading backtest status"
      : isClientError
        ? clientCopy?.headline ?? "Backtest status could not be loaded"
        : "Temporarily disconnected from status service";

    const body = isServerError
      ? `The Convolve backend returned an error${statusCodeLabel} while retrieving this backtest's status${pollError ? ` (${pollError})` : ""}. This is a server response error, not a network disconnection, and it does not mean the underlying backtest computation failed or that recorded results were lost.`
      : isClientError
        ? `${clientCopy?.body ?? "This request could not be completed."}${pollError ? ` (${pollError})` : ""}`
        : `Convolve could not reach the backend to confirm this backtest's current status (${pollError}). This does not mean the computation stopped or failed.`;

    const retryLabel = isServerError ? "Retry loading status" : "Check status again";

    return (
      <section className={cx(workspaceSurface, "p-5 space-y-3")} aria-live="polite" role={isServerError || isClientError ? "alert" : "status"}>
        <div className="flex items-start gap-3">
          {isServerError || isClientError ? (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#FCD34D]" />
          ) : (
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-[#FCD34D]" />
          )}
          <div className="min-w-0 space-y-1">
            <h3 className="text-[15px] font-medium text-[#FAFAFA]">{heading}</h3>
            <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">{body}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canRetry ? (
            <button type="button" className={btnSm} onClick={onRecheck}>
              <RefreshCw className="h-3.5 w-3.5" /> {retryLabel}
            </button>
          ) : null}
          {experimentHref ? (
            <Link to={experimentHref} className={btnSm}>
              <FolderOpen className="h-3.5 w-3.5" /> Return to experiment overview
            </Link>
          ) : null}
        </div>
        <p className="text-[12px] text-[#FAFAFA]/45">
          Retrying only reads the recorded backend state. It never starts a new backtest.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-3" data-computation-progress>
      {disconnectedWithPrior ? (
        <div
          role={pollIssue === "server_error" ? "alert" : "status"}
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#FCD34D]/30 bg-[#FCD34D]/[0.07] px-4 py-2.5 text-[13px]"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            {pollIssue === "server_error" || pollIssue === "client_error" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FCD34D]" />
            ) : (
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-[#FCD34D]" />
            )}
            <div className="min-w-0">
              <p className="font-medium text-[#FAFAFA]">
                {pollIssue === "server_error"
                  ? `Server error refreshing status${pollFailure?.status ? ` (HTTP ${pollFailure.status})` : ""} — showing last confirmed status.`
                  : uncertaintyBanner?.headline ?? "Temporarily disconnected — showing last confirmed status."}
              </p>
              <p className="mt-0.5 text-[12px] text-[#FAFAFA]/70">
                {pollIssue === "server_error"
                  ? "The backend returned an error on the latest status read. This does not mean the backtest stopped or failed; retrying only reads status."
                  : uncertaintyBanner?.detail ??
                    "Connection interrupted. This does not mean your backtest stopped running on the server."}
              </p>
            </div>
          </div>
          <button type="button" className={btnSm} onClick={onRecheck}>
            <RefreshCw className="h-3.5 w-3.5" /> {pollIssue === "server_error" ? "Retry loading status" : "Check status again"}
          </button>
        </div>
      ) : null}

      {steps.length > 0 ? <StageList steps={steps} /> : null}

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(19rem,1fr)]">
        {/* B. Primary computation panel */}
        <section className={cx(workspaceSurface, "p-5 space-y-4")} aria-label="Computation status">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              {isQueued ? (
                <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#FCD34D]" />
              ) : isRunning || isFinalizingResults ? (
                <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-[#A6ECC8]" />
              ) : isFailed || isInterrupted ? (
                <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#FCA5A5]" />
              ) : isCancelled ? (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-white/60" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#A6ECC8]" />
              )}
              <div className="min-w-0">
                <h3 className="text-[15px] font-medium text-[#FAFAFA]">
                  {isQueued
                    ? "Accepted and waiting to start"
                    : isFinalizingResults
                      ? "Finalising persisted research artifacts"
                      : isRunning
                        ? currentStageMeta?.label ?? "Running backtest"
                        : isFailed
                          ? "Backtest did not complete"
                          : isInterrupted
                            ? "Backtest was interrupted"
                            : isCancelled
                              ? "Backtest was cancelled"
                              : "Backtest completed"}
                </h3>
                <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">
                  {isQueued
                    ? "Your backtest configuration has been accepted by the server and is waiting for execution to begin. Prediction and portfolio simulation have not started yet."
                    : isFinalizingResults
                      ? "Execution finished on the server. Waiting for the persisted summary file to become readable."
                      : isRunning
                        ? status?.message || currentStageMeta?.detail || "Executing simulation pipeline."
                        : status?.message || "No additional status detail was recorded."}
                </p>
              </div>
            </div>

            {hasQuantifiedProgress && progressPct != null ? (
              <div className="text-right font-digits tabular-nums">
                <div className="text-[20px] font-medium leading-none text-[#FAFAFA]">{progressPct}%</div>
                {status?.units_done != null && status?.units_total != null ? (
                  <div className="mt-1 text-[11.5px] text-[#FAFAFA]/55">
                    {fmtInt(status.units_done)} / {fmtInt(status.units_total)} charts
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Progress visual: quantified bar when real progress exists, honest indeterminate when queued/unquantified */}
          {live || isFinalizingResults ? (
            <div className="space-y-1.5">
              <div
                className="h-2 overflow-hidden rounded-full bg-white/[0.08]"
                role="progressbar"
                aria-label="Backtest progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={hasQuantifiedProgress && progressPct != null ? progressPct : undefined}
              >
                {hasQuantifiedProgress && progressPct != null ? (
                  <div
                    className="h-full rounded-full bg-[#A6ECC8] transition-[width] duration-300"
                    style={{ width: `${Math.max(3, progressPct)}%` }}
                  />
                ) : (
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-[#A6ECC8]/60" />
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#FAFAFA]/50">
                <span>
                  {isQueued
                    ? "Waiting for worker slot — no queue position or wait time estimate is available"
                    : currentStageMeta?.detail ?? "Backend-confirmed progress"}
                </span>
                {status?.units_done != null && status?.units_total != null ? (
                  <span className="font-digits tabular-nums text-[#FAFAFA]/70">
                    {fmtInt(status.units_done)} of {fmtInt(status.units_total)} scored
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Verified timing & backend confirmation strip */}
          <dl className="grid grid-cols-2 gap-3 rounded-lg border border-white/[0.06] bg-[#090909] p-3 text-[12.5px] sm:grid-cols-3">
            <div>
              <dt className="text-[#FAFAFA]/45">Current phase</dt>
              <dd className="mt-0.5 text-[#FAFAFA]">
                {isQueued ? "Queued" : currentStageMeta?.label ?? status?.status ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/45">Elapsed</dt>
              <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{elapsed}</dd>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-[#FAFAFA]/45">Last confirmed update</dt>
              <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{lastConfirmedText}</dd>
            </div>
          </dl>

          {/* Safe navigation reassurance vs failure recovery actions */}
          {live || isFinalizingResults ? (
            <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/65">
              <p>
                <span className="font-medium text-[#FAFAFA]/90">You can safely leave this page.</span>{" "}
                This backtest runs on the server and will continue if you switch tools or refresh. Results will appear
                automatically at this exact URL when complete, and you can reopen it anytime from{" "}
                {identity.experimentId ? "your experiment overview, " : ""}Search Hub, or the active-run bar.
              </p>
              {isFinalizingResults ? (
                <button type="button" className={cx(btnSm, "mt-2.5")} onClick={onRecheck}>
                  <RefreshCw className="h-3.5 w-3.5" /> Check for results
                </button>
              ) : null}
            </div>
          ) : isFailed || isInterrupted || isCancelled ? (
            <div className="space-y-3 rounded-lg border border-[#FCA5A5]/20 bg-[#FCA5A5]/[0.05] px-4 py-3">
              <p className="text-[12.5px] leading-relaxed text-[#FAFAFA]/75">
                {isInterrupted
                  ? "The backend service restarted before this run finished. Convolve never automatically retries interrupted computations; review your inputs and start a deliberate new run if needed."
                  : isCancelled
                    ? "This computation stopped before completion. No completed backtest results were recorded."
                    : "The computation terminated with an error before writing final results. Inspect the technical log below, or return to configure a new run."}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {experimentHref ? (
                  <Link
                    to={experimentHref}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#FAFAFA] px-3 py-1.5 text-[12.5px] font-medium text-[#050505] transition hover:bg-white/90"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> Return to experiment overview
                  </Link>
                ) : null}
                <Link to={newBacktestHref} className={btnSm}>
                  Configure new backtest
                </Link>
                <button type="button" className={btnSm} onClick={onRecheck}>
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh recorded status
                </button>
              </div>
            </div>
          ) : null}

          {/* Collapsed technical details & backend log tail */}
          <details className="border-t border-white/[0.06] pt-2.5 text-[12.5px] text-[#FAFAFA]/55">
            <summary className="cursor-pointer select-none text-[#FAFAFA]/70 hover:text-[#FAFAFA]">
              Technical details &amp; execution log
            </summary>
            <div className="mt-2.5 space-y-2.5">
              <p className="font-digits text-[11.5px] text-[#FAFAFA]/50">
                Run ID: <span className="text-[#FAFAFA]/80">{runId}</span>
                {status?.engine ? ` · engine ${status.engine}` : ""}
              </p>
              {status?.log_tail ? (
                <pre className="max-h-48 overflow-auto rounded-lg border border-[#2E2E2E] bg-black/50 p-3 font-mono text-[11.5px] leading-relaxed text-[#FAFAFA]/65">
                  {status.log_tail}
                </pre>
              ) : (
                <p className="text-[12px] text-[#FAFAFA]/45">No runner log lines have been emitted yet.</p>
              )}
            </div>
          </details>
        </section>

        {/* C. Accepted research configuration summary */}
        <aside className={cx(workspaceSurface, "p-4 space-y-3")} aria-label="Accepted run configuration">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-medium text-[#FAFAFA]">Accepted configuration</h3>
            <WorkspaceInfo label="Source of these parameters">
              <p>
                These values come directly from the persisted configuration accepted for this run on the server — not
                from whatever may currently be selected in the Backtester form.
              </p>
            </WorkspaceInfo>
          </div>

          <KeyValueGrid cols={2} rows={configRows} />

          <details className="border-t border-white/[0.06] pt-2.5 text-[12px] text-[#FAFAFA]/55">
            <summary className="cursor-pointer select-none text-[#FAFAFA]/70 hover:text-[#FAFAFA]">
              More parameters
            </summary>
            <div className="mt-2.5">
              <KeyValueGrid cols={2} rows={extraConfigRows} />
            </div>
          </details>

          {fixtureLabel ? (
            <p className="text-[11.5px] text-[#FCD34D]/80">
              Controlled development fixture active — displaying simulated state without touching persisted research data.
            </p>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

export type Bt02FixtureMode = "live" | "queued" | "disconnected" | "failed";

/**
 * Strictly dev-only controlled fixtures for inspecting live/queued/disconnected/failed
 * states without launching paid computations or mutating persisted research records.
 */
export function buildBt02Fixture(
  mode: Bt02FixtureMode,
  runId: string,
): { status: BacktestStatus; pollError: string | null; label: string } {
  const now = Date.now() / 1000;
  const baseConfig = {
    model_name: "NVDA-CNN-ResNet18-v2",
    dataset_id: "ds_nvda_test_2025",
    starting_capital: 100000,
    position_size_pct: 20,
    position_policy: "multiple_positions_per_symbol",
    max_concurrent_positions: 5,
    max_exposure_pct: 100,
    commission_pct: 0.1,
    slippage_pct: 0.05,
    max_drawdown_pct: 20,
    threshold_mode: "validation",
    confidence_threshold: 0.5,
    sample_size: "all",
    img_size: 224,
  };
  const baseMeta = {
    dataset_id: "ds_nvda_test_2025",
    name: "NVDA Test Set (2024–2025)",
    symbols: ["NVDA"],
    timeframe: "1d",
    start_date: "2024-01-02",
    end_date: "2025-12-31",
    total_images: 496,
    label_definition: { tp_frac: 0.02, sl_frac: 0.01, horizon_bars: 5 },
  };
  const baseStatus: BacktestStatus = {
    status: "running",
    progress: 0.42,
    stage: "inference",
    units_done: 378,
    units_total: 496,
    message: "Predicting 378/496",
    log_tail:
      "12:48:02 Verifying dataset provenance\n12:48:04 Loading model\n12:48:09 Predicting 250/496\n12:48:14 Predicting 378/496",
    result_ready: false,
    engine: "v2",
    methodology: {
      id: "price_sim_v2",
      version: 2,
      label: "Price-based portfolio simulation on stored OHLC bars",
    },
    terminal: false,
    started_at: now - 48,
    updated_at: now - 2,
    config: baseConfig,
    dataset_meta: baseMeta,
  };

  if (mode === "queued") {
    return {
      status: {
        ...baseStatus,
        status: "queued",
        stage: "queued",
        progress: 0,
        units_done: null,
        units_total: null,
        message: "Accepted and queued for execution",
        log_tail: "",
        started_at: now - 6,
      },
      pollError: null,
      label: "Controlled fixture: queued",
    };
  }
  if (mode === "disconnected") {
    return {
      status: {
        ...baseStatus,
        stage: "simulation",
        progress: 0.62,
        units_done: null,
        units_total: null,
        message: "Simulating portfolio",
        updated_at: now - 19,
      },
      pollError: "NetworkError: status endpoint temporarily unreachable",
      label: "Controlled fixture: disconnected",
    };
  }
  if (mode === "failed") {
    return {
      status: {
        ...baseStatus,
        status: "failed",
        stage: "preparing",
        progress: 0.05,
        units_done: null,
        units_total: null,
        terminal: true,
        message: "Stored OHLC market data is missing required bars for NVDA after 2025-11-14.",
        log_tail:
          "12:48:02 Verifying dataset provenance\n12:48:04 INPUT_ERROR: Stored OHLC market data is missing required bars for NVDA after 2025-11-14.",
      },
      pollError: null,
      label: "Controlled fixture: failed",
    };
  }
  return {
    status: baseStatus,
    pollError: null,
    label: `Controlled fixture: live (${runId.slice(0, 6)})`,
  };
}
