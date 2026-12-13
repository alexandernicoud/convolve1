import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useUsage, useCreditSummary, type Usage } from "@/features/account/data";
import { useAuth } from "@/context/AuthContext";
import {
  type ReviewDataset,
  type ReviewLineage,
  type ReviewModel,
  type ReviewOverviewResponse,
  type ReviewRun,
} from "@/lib/api";
import { ensureOverview, refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { useWorkflow } from "@/features/workflow/provider";
import type { FocusKey } from "@/features/workflow/types";
import type { GlobalRun } from "@/lib/api";
import { useRunsStore } from "@/state/runsStore";
import { toResearchPilot } from "@/features/research/pilotRoutes";
import { backtestRouteForModel, modelActions, nodeActions } from "@/features/review/lib/nodeActions";
import type { GraphNode } from "@/features/review/lib/graph";
import { datasetName, isOpaqueName, modelName, runName, TOOL_LABELS, type AssetName } from "@/features/review/lib/naming";
import { shortId } from "@/features/review/lib/format";
import { useFleet } from "@/features/fleet/useFleet";
import { fmtMoney } from "@/features/fleet/lib";
import { workspaceSurface } from "@/features/workspace/layout";
import { MetricStrip } from "@/features/workspace/metrics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { ACTIVITY_SERIES } from "@/features/workspace/tokens";
import { axisProps, gridProps } from "@/components/viz/chartKit";
import { CommandAssistance } from "./commandAssistance";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
const LAB_SESSION = /^lab_\d{8}_\d{6}_[a-f0-9]{6}$/i;

type ChainNode = { key: string; label: string; value: string; current?: boolean };
type NextAction = { label: string; to: string };
type Focus = {
  title: string;
  identity: string | null;
  chain: ChainNode[];
  recorded: string;
  limitation: string | null;
  action: NextAction | null;
};
type RouteLink = { id: string; verb: string; asset: string; to: string };
type MetricLine = { text: string | null; tone?: "negative" | "positive"; limitation?: string | null };

function isLabSession(run: { id?: string | null; message?: string | null }): boolean {
  return Boolean(run.id && LAB_SESSION.test(run.id) && /^Lab:/i.test(run.message || ""));
}

function recordedTool(run: { id?: string | null; tool?: string | null; message?: string | null; analysis_id?: string | null; training?: unknown }): string {
  if (isLabSession(run)) return "analysis";
  if (run.tool === "analysis" || run.tool === "trainer") return run.tool;
  if (run.tool) return run.tool;
  if (run.analysis_id && !run.training) return "analysis";
  return "unknown";
}

function toolLabel(tool: string): string {
  if (tool === "trainer") return "Trainer";
  if (tool === "backtester") return "Backtester";
  return TOOL_LABELS[tool] || (tool === "unknown" ? "Run" : tool);
}

function artifactName(name?: string | null): boolean {
  if (!name) return true;
  const n = name.trim();
  if (isOpaqueName(n)) return true;
  return /\.(keras|h5|zip)$/i.test(n);
}

function labSubject(message?: string | null): string | null {
  if (!message) return null;
  const match = message.match(/^Lab:\s+(.+?)(?:\s+completed|\s+failed|\s+cancelled)?\.?$/i);
  if (!match) return null;
  const subject = match[1].trim();
  if (!subject || artifactName(subject)) return null;
  return subject.charAt(0).toUpperCase() + subject.slice(1);
}

function buildTitles(models: ReviewModel[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const model of models) {
    const named = modelName(model);
    const title = named.opaque ? named.derived : named.title;
    if (model.id) map.set(model.id, title);
    if (model.training_run_id) map.set(model.training_run_id, title);
  }
  return map;
}

function researchTitle(run: ReviewRun, titles: Map<string, string>): string {
  const lab = labSubject(run.message);
  if (isLabSession(run) && lab) return lab;
  const named = runName(run, titles);
  const display = run.display_name?.trim();
  if (display && !artifactName(display)) return withoutBareIds(display) || display;
  const auto = run.auto_name?.trim();
  if (auto && !artifactName(auto)) return withoutBareIds(auto) || auto;
  if (recordedTool(run) === "analysis" && lab) return lab;
  if (named.opaque) return toolLabel(recordedTool(run));
  const title = withoutBareIds(artifactName(named.title) ? named.derived : named.title);
  return title || toolLabel(recordedTool(run));
}

type NamedRun = {
  id: string;
  tool: string;
  status: string;
  route?: string | null;
  display_name?: string | null;
  analysis_id?: string | null;
  training?: unknown;
};

function liveTitle(run: NamedRun, detail: ReviewRun | undefined, titles: Map<string, string>): string {
  if (detail) return researchTitle(detail, titles);
  const display = run.display_name?.trim();
  if (display && !artifactName(display)) return display;
  return `${toolLabel(recordedTool(run))} ${shortId(run.id)}`;
}

function withoutBareIds(name: string): string {
  return name
    .replace(/(?:^|[·\s])(?:lab_)?\d{8}_\d{6}_[a-f0-9]+(?=$|[·\s])/gi, " ")
    .replace(/\s*·\s*(?:·\s*)+/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function assetTitle(named: AssetName): string {
  const raw = named.opaque ? named.derived : named.title;
  return withoutBareIds(artifactName(raw) ? named.derived : raw) || named.derived || "Recorded";
}

function metadataNote(run: ReviewRun): string | null {
  if (isLabSession(run) && run.tool && run.tool !== "analysis") {
    return `Recorded tool is ${run.tool}. The session id and lab record identify this as analysis.`;
  }
  const hasAnalysis = Boolean(run.analysis_id) || typeof run.analysis?.artifact_count === "number";
  const hasTraining = Boolean(run.training);
  if (run.tool === "trainer" && hasAnalysis && !hasTraining) {
    return "Recorded tool is trainer. Analysis metadata is also stored, and no training metrics are recorded.";
  }
  if (run.tool === "analysis" && hasTraining) {
    return "Recorded tool is analysis. Training metrics are also stored on this run.";
  }
  return null;
}

function statusLabel(status: string): string {
  if (status === "succeeded" || status === "done") return "Completed";
  if (status === "failed") return "Failed";
  if (status === "running") return "Running";
  if (status === "queued") return "Queued";
  if (status === "cancelled") return "Cancelled";
  if (status === "interrupted") return "Interrupted";
  return status ? status.charAt(0).toUpperCase() + status.slice(1) : "Not recorded";
}

function statusClass(status: string): string {
  if (status === "failed") return "text-[#FCA5A5]";
  if (status === "interrupted") return "text-[#FCD34D]";
  return "text-[#FAFAFA]/70";
}

function when(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return "Not recorded";
  return new Date(sec * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function weekLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Keep every bar. Thin the date ticks so neighbouring labels do not collide. */
function useTickInterval(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [interval, setInterval] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const fit = Math.max(2, Math.floor(el.clientWidth / 58));
      setInterval(count > fit ? Math.ceil(count / fit) - 1 : 0);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [count]);
  return { ref, interval };
}

function labelPct(v: number): string {
  if (v >= 0 && v <= 1) {
    const rounded = Math.round(v * 10000) / 100;
    return `${rounded}%`;
  }
  return String(v);
}

function runHref(run: { route?: string | null; id: string; tool: string; status: string; message?: string | null }): string {
  if (isLabSession(run)) return toResearchPilot(`/tools/analysis?session=${encodeURIComponent(run.id)}`);
  const stored = run.route || useRunsStore.getState().getRunRoute(run as GlobalRun);
  return toResearchPilot(stored);
}

function recoveryText(run: ReviewRun): string {
  const ep = run.recovery?.resumable_from_epoch;
  if (typeof ep === "number") return `Checkpoint after epoch ${ep}. Continuation is approximate, not a guaranteed resume.`;
  if (run.recovery?.retry_only) return "No checkpoint. Retry only — this run cannot resume.";
  if (run.tool !== "trainer") return "No resume checkpoint is recorded for this tool.";
  return "Recovery detail is not in the loaded overview.";
}

function progressText(progress: number): string | null {
  if (!Number.isFinite(progress)) return null;
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  return `${pct}%`;
}

function membershipLine(data: ReviewOverviewResponse, ids?: string[] | null): string | null {
  if (!ids) return null;
  if (ids.length === 0) return "Not assigned to an experiment";
  const names = (data.experiments ?? []).filter((folder) => ids.includes(folder.id)).map((folder) => folder.name);
  return names.length ? names.join(", ") : "Experiment folder not in this overview";
}

function findDataset(data: ReviewOverviewResponse, id?: string | null, generatorRunId?: string | null): ReviewDataset | undefined {
  if (id) {
    const byId = data.datasets.find((dataset) => dataset.id === id || dataset.dataset_id === id);
    if (byId) return byId;
  }
  if (generatorRunId) return data.datasets.find((dataset) => dataset.generator_run_id === generatorRunId);
  return undefined;
}

function latestLoaded(ids: string[], data: ReviewOverviewResponse): ReviewRun | undefined {
  const runs = ids.map((id) => data.runs.find((run) => run.id === id)).filter((run): run is ReviewRun => Boolean(run));
  runs.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  return runs[0];
}

function hasLineageNode(lineage: ReviewLineage): boolean {
  return Boolean(
    lineage.training_dataset ||
      lineage.training_run ||
      lineage.model ||
      lineage.test_datasets?.length ||
      lineage.analyses?.length ||
      lineage.backtests?.length ||
      lineage.bot,
  );
}

function isEmptyAccount(data: ReviewOverviewResponse): boolean {
  return data.runs.length === 0 && data.models.length === 0 && data.datasets.length === 0 && !(data.lineages ?? []).some(hasLineageNode);
}

function chainForRun(run: ReviewRun, data: ReviewOverviewResponse): ChainNode[] {
  const nodes: ChainNode[] = [];
  const dataset = findDataset(data, run.links?.dataset_id);
  if (dataset) {
    nodes.push({
      key: `dataset:${dataset.id}`,
      label: dataset.kind === "test" ? "Test set" : "Dataset",
      value: assetTitle(datasetName(dataset)),
    });
  }
  const model = run.links?.model_id ? data.models.find((item) => item.id === run.links?.model_id) : undefined;
  if (model) nodes.push({ key: `model:${model.id}`, label: "Model", value: assetTitle(modelName(model)) });
  nodes.push({
    key: `run:${run.id}`,
    label: toolLabel(recordedTool(run)),
    value: statusLabel(run.status),
    current: true,
  });
  return nodes;
}

function lineageNodes(lineage: ReviewLineage, data: ReviewOverviewResponse): ChainNode[] {
  const nodes: ChainNode[] = [];
  if (lineage.training_dataset) {
    const ref = lineage.training_dataset;
    const dataset = findDataset(data, ref.dataset_id, ref.generator_run_id);
    const recorded = ref.label && !isOpaqueName(ref.label) ? ref.label : ref.symbols || "Recorded";
    nodes.push({ key: "dataset", label: "Dataset", value: dataset ? assetTitle(datasetName(dataset)) : recorded });
  }
  if (lineage.training_run) {
    nodes.push({
      key: "train",
      label: "Training",
      value: lineage.training_run.status ? statusLabel(lineage.training_run.status) : "Recorded",
    });
  }
  if (lineage.model) {
    const model = data.models.find((item) => item.id === lineage.model?.id);
    const fallback = lineage.model.name;
    const value = model
      ? assetTitle(modelName(model))
      : fallback && !isOpaqueName(fallback) && !artifactName(fallback)
        ? fallback
        : "Recorded model";
    nodes.push({ key: "model", label: "Model", value });
  }
  if (lineage.test_datasets?.length) nodes.push({ key: "test", label: "Test data", value: `${lineage.test_datasets.length} recorded` });
  if (lineage.analyses?.length) nodes.push({ key: "analysis", label: "Analysis", value: `${lineage.analyses.length} recorded` });
  if (lineage.backtests?.length) nodes.push({ key: "backtest", label: "Backtest", value: `${lineage.backtests.length} recorded` });
  if (lineage.bot) {
    const name = lineage.bot.name && !isOpaqueName(lineage.bot.name) ? lineage.bot.name : lineage.bot.symbol;
    nodes.push({ key: "bot", label: "Bot", value: name || "Recorded" });
  }
  if (nodes.length) nodes[nodes.length - 1].current = true;
  return nodes;
}

function lineageTitle(nodes: ChainNode[]): string {
  const preferred = nodes.find((node) => node.key === "model") || nodes.find((node) => node.key === "dataset") || nodes.find((node) => node.key === "bot");
  return preferred?.value || "Linked research";
}

function modelHasBacktest(model: ReviewModel, data: ReviewOverviewResponse): boolean {
  const lineage = (data.lineages ?? []).find((item) => item.model?.id === model.id);
  if (lineage && (lineage.backtests?.length ?? 0) > 0) return true;
  return data.runs.some(
    (run) =>
      run.tool === "backtester" &&
      (run.links?.model_id === model.id || (model.training_run_id != null && run.links?.trainer_run_id === model.training_run_id)),
  );
}

function datasetAction(dataset: ReviewDataset, data: ReviewOverviewResponse): NextAction | null {
  if (dataset.kind === "training" && dataset.representation !== "archive" && dataset.dataset_id) {
    return { label: "Train a model on it", to: toResearchPilot(`/tools/trainer?datasetId=${encodeURIComponent(dataset.dataset_id)}`) };
  }
  if (dataset.kind === "test" && dataset.dataset_id) {
    return { label: "Backtest on this test set", to: toResearchPilot(`/tools/backtester?datasetId=${encodeURIComponent(dataset.dataset_id)}`) };
  }
  if (dataset.generator_run_id) {
    const run = data.runs.find((item) => item.id === dataset.generator_run_id);
    if (run) return { label: "Open generator run", to: runHref(run) };
  }
  return null;
}

function lineageContinuation(lineage: ReviewLineage, data: ReviewOverviewResponse): { action: NextAction | null; limitation: string | null } {
  const model = lineage.model ? data.models.find((item) => item.id === lineage.model?.id) : undefined;
  if ((lineage.backtests?.length ?? 0) > 0) {
    const run = latestLoaded((lineage.backtests ?? []).map((item) => item.run_id), data);
    if (run) {
      return {
        action: { label: "Open backtest", to: runHref(run) },
        limitation: run.backtest?.performance?.estimate ? "Label-payoff estimate" : null,
      };
    }
    return { action: null, limitation: "A backtest is linked. Its result is not in this overview." };
  }
  if ((lineage.analyses?.length ?? 0) > 0) {
    const run = latestLoaded((lineage.analyses ?? []).map((item) => item.run_id), data);
    if (run) return { action: { label: "Open analysis", to: runHref(run) }, limitation: null };
  }
  if (model && (model.source === "trained" || model.source === "uploaded")) {
    return { action: { label: "Backtest model", to: toResearchPilot(backtestRouteForModel(model)) }, limitation: null };
  }
  if (!lineage.model && lineage.training_dataset) {
    const dataset = findDataset(data, lineage.training_dataset.dataset_id, lineage.training_dataset.generator_run_id);
    if (dataset) {
      const action = datasetAction(dataset, data);
      if (action) return { action, limitation: null };
    }
  }
  if (lineage.training_run) {
    const run = data.runs.find((item) => item.id === lineage.training_run?.id);
    if (run) {
      return {
        action: { label: "Open training", to: runHref(run) },
        limitation: run.status === "interrupted" ? recoveryText(run) : null,
      };
    }
  }
  if (lineage.bot) {
    return { action: { label: "Open bot", to: toResearchPilot(`/tools/deploy/bots/${encodeURIComponent(lineage.bot.id)}`) }, limitation: null };
  }
  return { action: null, limitation: null };
}

function focusLive(run: GlobalRun, detail: ReviewRun | undefined, titles: Map<string, string>, data: ReviewOverviewResponse): Focus {
  const pct = progressText(run.progress);
  const chain = detail
    ? chainForRun(detail, data)
    : [{ key: run.id, label: toolLabel(recordedTool(run)), value: statusLabel(run.status), current: true }];
  return {
    title: liveTitle(run, detail, titles),
    identity: detail ? membershipLine(data, detail.experiment_ids) : null,
    chain,
    recorded: [statusLabel(run.status), run.stage || null, pct].filter(Boolean).join(" · "),
    limitation: detail?.status === "interrupted" ? recoveryText(detail) : null,
    action: { label: run.status === "queued" ? "Open queued run" : "Open this run", to: runHref(run) },
  };
}

function focusRun(run: ReviewRun, data: ReviewOverviewResponse, titles: Map<string, string>): Focus {
  const tool = recordedTool(run);
  const line = recordedLine(run);
  let action: NextAction | null = { label: "Open result", to: runHref(run) };
  let limitation = run.status === "interrupted" ? recoveryText(run) : line.limitation ?? null;
  if (run.status === "failed" || run.status === "interrupted") {
    action = { label: "Open this run", to: runHref(run) };
  } else if (tool === "training-chart-generator" || tool === "testdata") {
    const dataset = findDataset(data, run.links?.dataset_id, run.id) || data.datasets.find((item) => item.testdata_run_id === run.id);
    const next = dataset ? datasetAction(dataset, data) : null;
    if (next) action = next;
  } else if (tool === "trainer" && (run.status === "succeeded" || run.status === "done")) {
    const model = data.models.find((item) => item.training_run_id === run.id);
    if (model && (model.source === "trained" || model.source === "uploaded") && !modelHasBacktest(model, data)) {
      action = { label: "Backtest model", to: toResearchPilot(backtestRouteForModel(model)) };
    }
  }
  return {
    title: researchTitle(run, titles),
    identity: membershipLine(data, run.experiment_ids),
    chain: chainForRun(run, data),
    recorded: `${statusLabel(run.status)} · ${when(run.finished_at || run.updated_at)}`,
    limitation,
    action,
  };
}

function focusLineage(lineage: ReviewLineage, data: ReviewOverviewResponse): Focus {
  const nodes = lineageNodes(lineage, data);
  const next = lineageContinuation(lineage, data);
  const model = lineage.model ? data.models.find((item) => item.id === lineage.model?.id) : undefined;
  const run = lineage.training_run ? data.runs.find((item) => item.id === lineage.training_run?.id) : undefined;
  return {
    title: lineageTitle(nodes),
    identity: model ? membershipLine(data, model.experiment_ids) : run ? membershipLine(data, run.experiment_ids) : null,
    chain: nodes,
    recorded: `Latest linked record · ${when(lineage.updated_at)}`,
    limitation: next.limitation,
    action: next.action,
  };
}

function renderFocus(key: FocusKey, data: ReviewOverviewResponse, titles: Map<string, string>): Focus | null {
  if (!key) return null;
  if (key.kind === "live") {
    const run = useRunsStore.getState().runsById[key.id];
    if (!run) return null;
    return focusLive(run, data.runs.find((item) => item.id === run.id), titles, data);
  }
  if (key.kind === "lineage") {
    const lineage = (data.lineages ?? []).find((item) => item.key === key.id);
    return lineage ? focusLineage(lineage, data) : null;
  }
  if (key.kind === "run") {
    const run = data.runs.find((item) => item.id === key.id);
    return run ? focusRun(run, data, titles) : null;
  }
  if (key.kind === "dataset") {
    const dataset = data.datasets.find((item) => item.id === key.id || item.dataset_id === key.id);
    if (!dataset) return null;
    return {
      title: assetTitle(datasetName(dataset)),
      identity: membershipLine(data, dataset.experiment_ids),
      chain: [{ key: dataset.id, label: dataset.kind === "test" ? "Test set" : "Dataset", value: "Recorded", current: true }],
      recorded: key.source === "suggestion" ? "Latest linked record is this dataset" : "Selected dataset",
      limitation: null,
      action: datasetAction(dataset, data),
    };
  }
  const model = data.models.find((item) => item.id === key.id);
  if (!model) return null;
  const linked = model.source === "trained" || model.source === "uploaded";
  return {
    title: assetTitle(modelName(model)),
    identity: membershipLine(data, model.experiment_ids),
    chain: [{ key: model.id, label: "Model", value: "Recorded", current: true }],
    recorded: key.source === "suggestion" ? "Latest linked record is this model" : "Selected model",
    limitation: null,
    action: linked && !modelHasBacktest(model, data) ? { label: "Backtest model", to: toResearchPilot(backtestRouteForModel(model)) } : null,
  };
}

function recordedLine(run: ReviewRun): MetricLine {
  const tool = recordedTool(run);
  if (tool === "training-chart-generator") {
    const stats = run.generator?.stats;
    const charts = typeof stats?.total_charts === "number" ? stats.total_charts : null;
    const symbols = typeof stats?.symbols_count === "number" ? stats.symbols_count : null;
    const entries = run.generator?.label_distribution
      ? Object.entries(run.generator.label_distribution).filter((entry): entry is [string, number] => typeof entry[1] === "number")
      : [];
    const parts = [
      charts != null ? `${charts} charts` : null,
      symbols != null ? `${symbols} ${symbols === 1 ? "symbol" : "symbols"}` : null,
      ...entries.slice(0, 3).map(([key, value]) => `label ${key} ${value}`),
    ].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null };
  }
  if (tool === "trainer") {
    const metrics = run.training?.metrics;
    const accuracy = typeof metrics?.val_accuracy === "number" && Number.isFinite(metrics.val_accuracy) ? metrics.val_accuracy : null;
    const loss = typeof metrics?.val_loss === "number" && Number.isFinite(metrics.val_loss) ? metrics.val_loss : null;
    const accuracyText = accuracy == null ? null : accuracy >= 0 && accuracy <= 1 ? `${(accuracy * 100).toFixed(1)}%` : accuracy > 1 && accuracy <= 100 ? `${accuracy.toFixed(1)}%` : accuracy.toFixed(3);
    const parts = [accuracyText ? `val acc ${accuracyText}` : null, loss != null ? `val loss ${loss.toFixed(3)}` : null].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null };
  }
  if (tool === "backtester") {
    const performance = run.backtest?.performance;
    if (!performance) return { text: null };
    const ret = typeof performance.return_pct === "number" ? performance.return_pct : null;
    const trades = typeof performance.trades === "number" ? performance.trades : null;
    const parts = [ret != null ? `net ${ret > 0 ? "+" : ""}${ret.toFixed(2)}%` : null, trades != null ? `${trades} trades` : null].filter(Boolean);
    return {
      text: parts.length ? parts.join(" · ") : null,
      tone: ret == null || ret === 0 ? undefined : ret < 0 ? "negative" : "positive",
      limitation: performance.estimate ? "Label-payoff estimate" : null,
    };
  }
  if (tool === "labeling-optimizer") {
    const best = run.optimizer?.best;
    const tp = typeof best?.best_tp === "number" ? labelPct(best.best_tp) : null;
    const sl = typeof best?.best_sl === "number" ? labelPct(best.best_sl) : null;
    const horizon = typeof best?.best_h === "number" ? String(best.best_h) : null;
    const parts = [tp && sl ? `TP ${tp} / SL ${sl}` : null, horizon ? `horizon ${horizon}` : null].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null, limitation: "In-sample search" };
  }
  if (tool === "analysis") {
    const count = run.analysis?.artifact_count;
    return { text: typeof count === "number" ? `${count} ${count === 1 ? "artifact" : "artifacts"}` : null };
  }
  return { text: null };
}

function toneClass(tone?: "negative" | "positive"): string {
  if (tone === "negative") return "text-[#FCA5A5]";
  if (tone === "positive") return "text-[#6EE7B7]";
  return "text-[#FAFAFA]";
}

export default function CommandCentrePage() {
  return <Centre />;
}

function Centre() {
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const usage = useUsage();
  const credits = useCreditSummary();
  const record = useOverviewRecord();
  const overview = record.accountId === accountId ? record.data : null;
  const overviewError = record.accountId === accountId ? record.error : null;
  const overviewLoading = !overview && (record.loading || record.accountId !== accountId);
  const workflow = useWorkflow();
  const runsById = useRunsStore((s) => s.runsById);
  const seen = useRef<Record<string, string>>({});
  const refreshTimer = useRef<number | null>(null);

  useEffect(() => {
    if (accountId) void ensureOverview(accountId);
  }, [accountId]);

  useEffect(() => {
    let finished = false;
    for (const run of Object.values(runsById)) {
      const before = seen.current[run.id];
      if (before && !TERMINAL.has(before) && TERMINAL.has(run.status)) finished = true;
      seen.current[run.id] = run.status;
    }
    if (!finished || !accountId) return;
    if (refreshTimer.current != null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void refreshOverview(accountId);
      usage.reload();
    }, 800);
  }, [runsById, accountId, usage.reload]);

  const jobs = useMemo(() => Object.values(runsById), [runsById]);
  const queued = jobs.filter((run) => run.status === "queued");
  const running = jobs.filter((run) => run.status === "running");
  const interruptedLive = jobs.filter((run) => run.status === "interrupted");
  const titles = useMemo(() => buildTitles(overview?.models ?? []), [overview]);
  const rendered = overview ? renderFocus(workflow.focus, overview, titles) : null;
  const focus = rendered && workflow.primary ? { ...rendered, action: { label: workflow.primary.label, to: workflow.primary.to } } : rendered;

  return (
    <div className="cv-workspace flex h-full min-h-0 flex-col overflow-y-auto font-sans text-[#FAFAFA]">
      <CommandAssistance />
      <div className="flex flex-col gap-3 pb-8">
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.45fr)_minmax(17rem,0.7fr)]">
          <Continue focus={focus} data={overview} loading={overviewLoading} error={overviewError} selection={workflow.context.selection} />
          <FleetGate />
        </div>
        <Inventory data={overview} loading={overviewLoading} error={overviewError} />
        <CreditLine data={credits.data} loading={credits.loading} error={credits.error} />
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.45fr)_minmax(16rem,0.68fr)]">
          <WeeklyActivity usage={usage.data} loading={usage.loading} error={usage.error} />
          <Computations queued={queued} running={running} interrupted={interruptedLive} overview={overview} titles={titles} />
        </div>
        <RecentRuns data={overview} loading={overviewLoading} titles={titles} />
        <Projects data={overview} loading={overviewLoading} primaryTo={focus?.action?.to ?? null} />
      </div>
    </div>
  );
}

function Continue({
  focus,
  data,
  loading,
  error,
  selection,
}: {
  focus: Focus | null;
  data: ReviewOverviewResponse | null;
  loading: boolean;
  error: string | null;
  selection: "explicit" | "route" | "suggestion" | "none";
}) {
  const empty = data != null && isEmptyAccount(data) && selection !== "explicit" && selection !== "route";
  const sentence =
    selection === "suggestion"
      ? "Suggested from the latest recorded research. It is not a selected context."
      : selection === "explicit" || selection === "route"
        ? "Selected research context."
        : "No research context is selected.";
  return (
    <section className={`${workspaceSurface} min-w-0 p-3.5 sm:p-4`} aria-busy={loading && !data}>
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-[15px] font-medium leading-none">Continue your research</h2>
        <WorkspaceInfo label="How this continuation is chosen">
          <p>A selected research context is an asset you opened. A suggestion is the newest running job or the latest linked record, and it is not saved.</p>
          <p>The open instrument and a finished computation are separate. A later artifact does not mark earlier stages complete. There is no overall completion score.</p>
          <p>The chain lists linked assets on the loaded overview. Missing instruments are omitted.</p>
          <p>The action opens an existing route. It does not start a job and it is not a performance recommendation. Runs outside the newest 500 may be absent.</p>
        </WorkspaceInfo>
      </div>
      {error && !data ? <p className="mt-3 text-[13px] leading-snug text-[#FCA5A5]">Research overview could not be loaded. {error}</p> : null}
      {error && data ? <p className="mt-3 text-[13px] leading-snug text-[#FCD34D]">Overview refresh failed. Showing the last loaded research. {error}</p> : null}
      {loading && !data ? <p className="mt-3 text-[13px] text-[#FAFAFA]/70">Loading recorded research…</p> : null}
      {empty ? (
        <div className="mt-3">
          <p className="text-[15px] font-medium leading-snug">No research is recorded on this account.</p>
          <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]/70">No research context is selected.</p>
          <p className="mt-2 text-[13px] leading-snug text-[#FAFAFA]/70">Generate a labelled dataset to begin.</p>
          <Link to={toResearchPilot("/tools/generator")} className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[14px] font-semibold text-[#050505]">
            Generate a labelled dataset
          </Link>
        </div>
      ) : null}
      {focus ? (
        <div className="mt-3">
          <p className="text-[17px] font-medium leading-snug">{focus.title}</p>
          {focus.identity ? <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]/70">{focus.identity}</p> : null}
          <ol className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {focus.chain.map((node, index) => (
              <li key={node.key} className="flex shrink-0 items-center gap-2">
                {index > 0 ? <span className="text-[13px] text-[#FAFAFA]/30" aria-hidden>→</span> : null}
                <span className={`block max-w-[11rem] border-b pb-1 ${node.current ? "border-[#A6ECC8]" : "border-[#2E2E2E]"}`}>
                  <span className="block text-[11px] uppercase tracking-[0.04em] text-[#FAFAFA]/55">{node.label}</span>
                  <span className="block truncate text-[13px] text-[#FAFAFA]">{node.value}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-[13px] leading-snug text-[#FAFAFA]/70">{sentence}</p>
          <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]">{focus.recorded}</p>
          {focus.limitation ? <p className="mt-1 text-[13px] leading-snug text-[#FCD34D]">{focus.limitation}</p> : null}
          {focus.action ? (
            <Link to={focus.action.to} className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[14px] font-semibold text-[#050505]">
              {focus.action.label}
            </Link>
          ) : (
            <p className="mt-3 text-[13px] leading-snug text-[#FAFAFA]/70">No continuation route is available on the loaded record.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function Inventory({ data, loading, error }: { data: ReviewOverviewResponse | null; loading: boolean; error: string | null }) {
  const summary = data?.summary;
  const experiments = summary ? summary.totalExperiments ?? data?.experiments?.length ?? 0 : null;
  const pending = !summary;
  return (
    <div>
      {error && !data ? <p className="mb-2 text-[13px] text-[#FCA5A5]">Account inventory is unavailable. {error}</p> : null}
      <MetricStrip
        label="Account inventory"
        metrics={[
          { id: "models", label: "Models", value: summary ? String(summary.totalModels) : "—", unavailable: pending },
          { id: "datasets", label: "Datasets", value: summary ? String(summary.totalDatasets) : "—", unavailable: pending },
          { id: "runs", label: "Research runs", value: summary ? String(summary.totalRuns) : "—", unavailable: pending },
          { id: "experiments", label: "Experiments", value: experiments == null ? "—" : String(experiments), unavailable: pending },
        ]}
        info={
          <WorkspaceInfo label="What these counts include">
            <p>These figures are the loaded research overview. Research runs are the newest 500 runs, not a lifetime total.</p>
            <p>They are not the account-usage total, and they do not include deployed bots.</p>
            {loading && !data ? <p>The overview is still loading.</p> : null}
          </WorkspaceInfo>
        }
      />
    </div>
  );
}

function CreditLine({
  data,
  loading,
  error,
}: {
  data: { mode: "off" | "enforce"; balance: number } | null;
  loading: boolean;
  error: string | null;
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-1 text-[13px] leading-snug">
      <span className="text-[#FAFAFA]/55">Credits</span>
      <span className="font-digits text-[15px] tabular-nums text-[#FAFAFA]">{data ? String(data.balance) : "—"}</span>
      {data ? (
        <span className="text-[#FAFAFA]/70">
          {data.mode === "enforce" ? "Enforcement is on. This balance is what a charged run checks." : "Enforcement is off. This balance does not block a run."}
        </span>
      ) : loading ? (
        <span className="text-[#FAFAFA]/55">Loading credits…</span>
      ) : null}
      <span className="text-[#FCD34D]">This is not the paper wallet.</span>
      {error ? <span className="text-[#FCA5A5]">{data ? `Credit refresh failed. Showing the last balance. ${error}` : `Credits could not be loaded. ${error}`}</span> : null}
    </p>
  );
}

function WeeklyActivity({ usage, loading, error }: { usage: Usage | null; loading: boolean; error: string | null }) {
  const rows = (usage?.weekly ?? []).map((week) => ({ ...week, label: weekLabel(week.week) }));
  const ticks = useTickInterval(rows.length);
  const step = ticks.interval + 1;
  const tickLabels: string[] = [];
  for (let i = 0; i < rows.length; i += step) tickLabels.push(rows[i].label);
  if (rows.length && tickLabels[tickLabels.length - 1] !== rows[rows.length - 1].label) tickLabels.push(rows[rows.length - 1].label);
  const emphasis = rows.reduce((latest, row, index) => (row.runs > 0 ? index : latest), -1);
  const mix = (usage?.by_tool ?? []).filter((tool) => tool.runs > 0);
  return (
    <section className={`${workspaceSurface} min-w-0 p-3.5 sm:p-4`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium leading-none">Research activity</h2>
        <WorkspaceInfo label="How this activity is counted">
          <p>Each bar is runs created in that ISO week, from account usage. A zero is a week with no runs created.</p>
          <p>This series is not credit usage. The tool counts are account-usage totals, not the newest 500 overview runs. The latest week with runs is marked.</p>
        </WorkspaceInfo>
      </div>
      {loading && !usage ? <p className="mt-3 text-[13px] text-[#FAFAFA]/70">Loading activity…</p> : null}
      {error && !usage ? <p className="mt-3 text-[13px] text-[#FCA5A5]">Activity could not be loaded. {error}</p> : null}
      {error && usage ? <p className="mt-3 text-[13px] text-[#FCD34D]">Activity refresh failed. Showing the last loaded series. {error}</p> : null}
      {usage ? (
        <>
          <div ref={ticks.ref} className="mt-3 h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid {...gridProps} />
                <XAxis dataKey="label" {...axisProps} ticks={tickLabels} interval={0} tick={{ ...axisProps.tick, fontSize: 12, fill: "rgba(250,250,250,0.55)" }} />
                <YAxis {...axisProps} width={28} allowDecimals={false} tick={{ ...axisProps.tick, fontSize: 12, fill: "rgba(250,250,250,0.55)" }} />
                <Tooltip
                  cursor={{ fill: "rgba(255,255,255,0.04)" }}
                  content={({ active, payload }) => {
                    const row = payload?.[0]?.payload as { week?: string; runs?: number } | undefined;
                    if (!active || !row) return null;
                    return (
                      <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5 text-[13px]">
                        Week of {row.week}: {row.runs} runs created
                      </div>
                    );
                  }}
                />
                <Bar dataKey="runs" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                  {rows.map((row, index) => (
                    <Cell
                      key={row.week}
                      fill={index === emphasis ? "#A6ECC8" : row.runs > 0 ? ACTIVITY_SERIES.primary : ACTIVITY_SERIES.tertiary}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          {mix.length ? (
            <p className="mt-2 text-[13px] leading-snug text-[#FAFAFA]/55">
              {mix.map((tool) => (
                <span key={tool.tool} className="mr-3 inline-block">
                  {tool.label || toolLabel(tool.tool)} <span className="font-digits tabular-nums text-[#FAFAFA]">{tool.runs}</span>
                </span>
              ))}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Computations({
  queued,
  running,
  interrupted,
  overview,
  titles,
}: {
  queued: GlobalRun[];
  running: GlobalRun[];
  interrupted: GlobalRun[];
  overview: ReviewOverviewResponse | null;
  titles: Map<string, string>;
}) {
  const byId = new Map((overview?.runs ?? []).map((run) => [run.id, run]));
  const extra = (overview?.runs ?? []).filter((run) => run.status === "interrupted" && !interrupted.some((job) => job.id === run.id));
  const interruptedItems: { id: string; run: NamedRun; detail?: ReviewRun }[] = [
    ...interrupted.map((run) => ({ id: run.id, run, detail: byId.get(run.id) })),
    ...extra.map((detail) => ({ id: detail.id, run: detail, detail })),
  ];
  const shownRunning = running.slice(0, 2);
  const shownQueued = queued.slice(0, 1);
  const shownInterrupted = interruptedItems.slice(0, 3);
  const idle = running.length === 0 && queued.length === 0 && interruptedItems.length === 0;
  return (
    <section className={`${workspaceSurface} p-3.5 sm:p-4`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium leading-none">Computation</h2>
        <WorkspaceInfo label="How live jobs are counted">
          <p>Running and queued are separate live jobs. A combined running total elsewhere can include both.</p>
          <p>Deployed bots are not included. Interrupted jobs stay listed when a checkpoint or retry limit is recorded.</p>
        </WorkspaceInfo>
      </div>
      {idle ? <p className="mt-3 text-[13px] leading-snug text-[#FAFAFA]/70">Idle. Nothing is running or queued.</p> : null}
      {!idle && running.length === 0 && queued.length === 0 ? <p className="mt-3 text-[13px] leading-snug text-[#FAFAFA]/70">Nothing is running or queued.</p> : null}
      {!idle && (running.length > 0 || queued.length > 0) ? (
        <p className="mt-3 text-[13px] text-[#FAFAFA]/70">
          Running <span className="font-digits tabular-nums text-[#FAFAFA]">{running.length}</span>
          <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
          Queued <span className="font-digits tabular-nums text-[#FAFAFA]">{queued.length}</span>
        </p>
      ) : null}
      {!idle ? (
        <ul className="mt-2">
          {shownRunning.map((run) => <LiveJob key={run.id} run={run} detail={byId.get(run.id)} titles={titles} />)}
          {running.length > shownRunning.length ? (
            <li className="py-1 text-[13px] text-[#FAFAFA]/70">{running.length - shownRunning.length} more running in Search Hub.</li>
          ) : null}
          {shownQueued.map((run) => (
            <li key={run.id} className="flex min-h-11 items-center justify-between gap-3 border-b border-[#2E2E2E] py-1">
              <Link to={runHref(run)} className="min-w-0 text-[14px] leading-snug hover:text-[#FAFAFA]">{liveTitle(run, byId.get(run.id), titles)}</Link>
              <span className="shrink-0 text-[12px] text-[#FAFAFA]/70">Queued</span>
            </li>
          ))}
          {queued.length > shownQueued.length ? (
            <li className="py-1">
              <Link to={toResearchPilot("/tools/run-log")} className="text-[13px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]">{queued.length - shownQueued.length} more queued</Link>
            </li>
          ) : null}
          {shownInterrupted.map((item) => (
            <li key={item.id} className="border-b border-[#2E2E2E] py-2">
              <div className="flex items-center justify-between gap-3">
                <Link to={runHref(item.run)} className="min-w-0 text-[14px] leading-snug hover:text-[#FAFAFA]">{liveTitle(item.run, item.detail, titles)}</Link>
                <span className="shrink-0 text-[12px] text-[#FCD34D]">Interrupted</span>
              </div>
              <p className="mt-1 text-[12px] leading-snug text-[#FCD34D]">{item.detail ? recoveryText(item.detail) : "Recovery detail is not in the loaded overview."}</p>
            </li>
          ))}
          {interruptedItems.length > shownInterrupted.length ? (
            <li className="py-1">
              <Link to={toResearchPilot("/tools/run-log")} className="text-[13px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]">{interruptedItems.length - shownInterrupted.length} more interrupted</Link>
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

function LiveJob({ run, detail, titles }: { run: GlobalRun; detail?: ReviewRun; titles: Map<string, string> }) {
  const pct = progressText(run.progress);
  return (
    <li className="border-b border-[#2E2E2E] py-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <Link to={runHref(run)} className="flex min-w-0 items-center gap-2 text-[14px] hover:text-[#FAFAFA]">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#A6ECC8]" aria-hidden />
          <span className="leading-snug">{liveTitle(run, detail, titles)}</span>
        </Link>
        <span className="shrink-0 font-digits text-[13px] tabular-nums text-[#FAFAFA]">{pct ?? "Not recorded"}</span>
      </div>
      {run.stage ? <p className="text-[12px] leading-snug text-[#FAFAFA]/55">{run.stage}</p> : null}
    </li>
  );
}

function RecentRuns({
  data,
  loading,
  titles,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
  titles: Map<string, string>;
}) {
  const recent = [...(data?.runs ?? [])].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0)).slice(0, 8);
  const counts = statusCounts(data?.runs ?? []);
  return (
    <section>
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-medium leading-none">Recent research</h2>
          {counts.length ? (
            <p className="mt-1.5 text-[12px] leading-snug text-[#FAFAFA]/55">
              {counts.map((item) => (
                <span key={item.key} className="mr-3 inline-block">
                  <span className="font-digits tabular-nums text-[#FAFAFA]">{item.n}</span>{" "}
                  <span className={item.key === "failed" ? "text-[#FCA5A5]" : item.key === "interrupted" ? "text-[#FCD34D]" : "text-[#FAFAFA]/55"}>{item.label}</span>
                </span>
              ))}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link to={toResearchPilot("/tools/run-log")} className="text-[13px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]">Search Hub</Link>
          <WorkspaceInfo label="How recent research is shown">
            <p>Names use a recorded display name when it is not an artifact filename. Otherwise they use recorded market, model, or lab context.</p>
            <p>The counts are this loaded overview, capped at the newest 500 runs. A finished run is not a measure of predictive skill. A missing metric is omitted.</p>
          </WorkspaceInfo>
        </div>
      </div>
      {loading && !data ? <p className="text-[13px] text-[#FAFAFA]/70">Loading recent runs…</p> : null}
      {!loading && !data ? <p className="text-[13px] text-[#FCA5A5]">Recent runs are unavailable.</p> : null}
      {data && recent.length === 0 ? <p className="text-[13px] text-[#FAFAFA]/70">No runs in this overview.</p> : null}
      {recent.length ? (
        <ul className={`${workspaceSurface} divide-y divide-[#2E2E2E] px-3.5 sm:px-4`}>
          {recent.map((run) => <RecentRow key={run.id} run={run} titles={titles} />)}
        </ul>
      ) : null}
    </section>
  );
}

function statusCounts(runs: ReviewRun[]): { key: string; label: string; n: number }[] {
  const order = ["succeeded", "failed", "interrupted", "running", "queued", "cancelled"];
  const map = new Map<string, number>();
  for (const run of runs) map.set(run.status, (map.get(run.status) ?? 0) + 1);
  const known = order.filter((key) => (map.get(key) ?? 0) > 0).map((key) => ({ key, label: statusLabel(key), n: map.get(key) ?? 0 }));
  const rest = [...map.keys()].filter((key) => !order.includes(key)).map((key) => ({ key, label: statusLabel(key), n: map.get(key) ?? 0 }));
  return [...known, ...rest];
}

function RecentRow({ run, titles }: { run: ReviewRun; titles: Map<string, string> }) {
  const tool = recordedTool(run);
  const title = researchTitle(run, titles);
  const note = metadataNote(run);
  const line = recordedLine(run);
  return (
    <li className="flex items-start gap-2 py-2.5">
      <Link to={runHref(run)} className="min-h-11 min-w-0 flex-1">
        <span className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[6.25rem_minmax(0,1fr)_auto] sm:items-baseline">
          <span className="text-[12px] text-[#FAFAFA]/55">{toolLabel(tool)}</span>
          <span className="text-[14px] font-medium leading-snug text-[#FAFAFA]">{title}</span>
          <span className={`text-[12px] sm:text-right ${statusClass(run.status)}`}>
            {statusLabel(run.status)}
            <span className="text-[#FAFAFA]/40"> · </span>
            <time dateTime={Number.isFinite(run.finished_at || run.updated_at) ? new Date((run.finished_at || run.updated_at) * 1000).toISOString() : undefined}>
              {when(run.finished_at || run.updated_at)}
            </time>
          </span>
          {line.text ? <span className={`font-digits text-[13px] tabular-nums sm:col-start-2 ${toneClass(line.tone)}`}>{line.text}</span> : null}
        </span>
        {line.limitation ? <span className="mt-0.5 block text-[12px] leading-snug text-[#FCD34D] sm:pl-[calc(6.25rem+0.75rem)]">{line.limitation}</span> : null}
        {note ? <span className="mt-0.5 block text-[12px] leading-snug text-[#FCD34D] sm:pl-[calc(6.25rem+0.75rem)]">{note}</span> : null}
      </Link>
      <WorkspaceInfo label={`Recorded identifiers for ${title}`}>
        <p>Id: {run.id}</p>
        <p>Recorded tool: {run.tool || "not recorded"}</p>
        {run.analysis_id ? <p>Analysis id: {run.analysis_id}</p> : null}
        {run.tool === "analysis" && run.trainer_run_id ? <p>Linked training run: {run.trainer_run_id}</p> : null}
        {run.route ? <p>Route: {run.route}</p> : null}
      </WorkspaceInfo>
    </li>
  );
}

function Projects({
  data,
  loading,
  primaryTo,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
  primaryTo: string | null;
}) {
  const folders = (data?.experiments ?? []).filter((folder) => !folder.archived);
  const archived = (data?.experiments ?? []).filter((folder) => folder.archived).length;
  const actions = collectActions(data).filter((action) => action.to !== primaryTo).slice(0, 6);
  const shown = folders.slice(0, 8);
  const unassigned = data?.unassigned?.total ?? 0;
  const empty = data != null && shown.length === 0 && actions.length === 0 && archived === 0 && unassigned === 0;
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium leading-none">Research projects</h2>
        <div className="flex items-center gap-2">
          <Link to={toResearchPilot("/tools/run-log?tab=experiments")} className="text-[13px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]">Experiments</Link>
          <WorkspaceInfo label="What these projects include">
            <p>Folders are recorded experiment workspaces. Routes are the ones already available on the first recorded models and datasets.</p>
            <p>Opening a route configures that tool. It does not start a job, and it is not a research recommendation.</p>
          </WorkspaceInfo>
        </div>
      </div>
      {loading && !data ? <p className="text-[13px] text-[#FAFAFA]/70">Loading experiments…</p> : null}
      {!loading && !data ? <p className="text-[13px] text-[#FCA5A5]">Experiment folders are unavailable.</p> : null}
      {empty ? <p className="text-[13px] text-[#FAFAFA]/70">No experiment folders or recorded routes in this overview.</p> : null}
      {data && (shown.length > 0 || actions.length > 0 || archived > 0 || unassigned > 0) ? (
        <div className={`${workspaceSurface} px-3.5 sm:px-4`}>
          {shown.map((folder) => (
            <Link
              key={folder.id}
              to={toResearchPilot(`/tools/run-log?tab=experiments&experiment=${encodeURIComponent(folder.id)}`)}
              className="flex min-h-11 flex-col justify-center gap-0.5 border-b border-[#2E2E2E] py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
            >
              <span className="truncate text-[14px]">{folder.name}</span>
              <span className="shrink-0 text-[12px] text-[#FAFAFA]/55">
                <span className="font-digits tabular-nums text-[#FAFAFA]">{folder.counts.models}</span> models
                <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]">{folder.counts.datasets}</span> datasets
                <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]">{folder.counts.runs}</span> runs
              </span>
            </Link>
          ))}
          {folders.length > shown.length ? (
            <p className="border-b border-[#2E2E2E] py-2 text-[13px] text-[#FAFAFA]/70">
              <Link to={toResearchPilot("/tools/run-log?tab=experiments")} className="hover:text-[#FAFAFA]">{folders.length - shown.length} more experiments</Link>
            </p>
          ) : null}
          {archived > 0 ? <p className="border-b border-[#2E2E2E] py-2 text-[13px] text-[#FAFAFA]/70">{archived} archived {archived === 1 ? "experiment is" : "experiments are"} in Search Hub.</p> : null}
          {unassigned > 0 ? <p className="border-b border-[#2E2E2E] py-2 text-[13px] text-[#FAFAFA]/70">{unassigned} recorded {unassigned === 1 ? "item is" : "items are"} not in an experiment.</p> : null}
          {actions.map((action) => (
            <Link key={action.id} to={action.to} className="flex min-h-11 flex-col justify-center border-b border-[#2E2E2E] py-2 last:border-b-0">
              <span className="text-[14px]">{action.verb}</span>
              <span className="text-[12px] text-[#FAFAFA]/55">{action.asset}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function collectActions(data: ReviewOverviewResponse | null): RouteLink[] {
  if (!data) return [];
  const out: RouteLink[] = [];
  for (const model of data.models.slice(0, 2)) {
    const asset = assetTitle(modelName(model)) || "Model";
    for (const action of modelActions(model, true)) {
      if (action.to && action.id !== "details") out.push({ id: `${model.id}:${action.id}`, verb: action.label, asset, to: action.to });
    }
  }
  for (const dataset of data.datasets.slice(0, 2)) {
    const asset = assetTitle(datasetName(dataset)) || "Dataset";
    const node: GraphNode = {
      key: `dataset:${dataset.id}`,
      kind: dataset.kind === "test" ? "testset" : dataset.representation === "archive" ? "archive" : "dataset",
      ref: { kind: "dataset", id: dataset.id },
      label: dataset.name || dataset.id,
    };
    const found = nodeActions(node, {
      graph: { in: new Map(), out: new Map(), nodes: new Map() },
      model: () => null,
      run: () => null,
      dataset: () => dataset,
      runRoute: (run) => toResearchPilot(run.route || ""),
      pilot: true,
    });
    for (const action of found) {
      if (action.to) out.push({ id: `${dataset.id}:${action.id}`, verb: action.label, asset, to: action.to });
    }
  }
  return out.slice(0, 6);
}

function FleetGate() {
  const ref = useRef<HTMLElement | null>(null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || armed) return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setArmed(true);
    }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, [armed]);
  return (
    <section ref={ref} className={`${workspaceSurface} min-w-0 p-3.5 sm:p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-[15px] font-medium leading-none">Fleet</h2>
        <div className="flex items-center gap-1">
          <Link to="/tools/deploy/fleet" className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3 text-[13px] font-medium text-[#FAFAFA] hover:border-[#FAFAFA]/40">
            Open Fleet Dashboard
          </Link>
          <WorkspaceInfo label="What this fleet summary includes">
            <p>This is a paper-execution summary, not the full portfolio and not the paper wallet.</p>
            <p>Ops-stale and valuation-stale flags can overlap, so they are not a count of distinct bots. Scheduler availability is not known here.</p>
          </WorkspaceInfo>
        </div>
      </div>
      <p className="mt-2 text-[13px] leading-snug text-[#FCD34D]">Paper execution. Live does not mean the latest run succeeded.</p>
      {armed ? <FleetBody /> : <FleetFigures equity="—" pnl="—" pnlTone="text-[#FAFAFA]/35" contributed="—" counts={null} />}
    </section>
  );
}

function FleetBody() {
  const fleet = useFleet("1D");
  const payload = fleet.data;
  if (fleet.loading && !payload) return <FleetFigures equity="—" pnl="—" pnlTone="text-[#FAFAFA]/35" contributed="—" counts={null} />;
  if (fleet.error && !payload) return <p className="mt-3 text-[13px] text-[#FCA5A5]">Fleet summary could not be loaded. {fleet.error}</p>;
  if (!payload) return null;
  const kpis = payload.kpis;
  if (payload.bots.length === 0) {
    return (
      <p className="mt-3 text-[13px] leading-snug text-[#FAFAFA]/80">
        No bots in the fleet aggregate. <Link to="/tools/deploy" className="text-[#FAFAFA] underline decoration-[#2E2E2E] underline-offset-2 hover:decoration-[#FAFAFA]">Configure a paper deployment</Link>
      </p>
    );
  }
  const pnl = typeof kpis.net_pnl === "number" ? kpis.net_pnl : null;
  return (
    <>
      {fleet.error ? <p className="mt-3 text-[13px] text-[#FCD34D]">Showing the last fleet payload. Refresh failed.</p> : null}
      <FleetFigures
        equity={kpis.unavailable ? "—" : fmtMoney(kpis.equity, payload.currency.base)}
        currency={payload.currency.base || undefined}
        pnl={fmtMoney(kpis.net_pnl, payload.currency.base, { signed: true })}
        pnlTone={pnl == null || pnl === 0 ? "text-[#FAFAFA]" : pnl < 0 ? "text-[#FCA5A5]" : "text-[#6EE7B7]"}
        contributed={fmtMoney(kpis.contributed_capital, payload.currency.base)}
        counts={payload.health.counts}
      />
    </>
  );
}

function FleetFigures({
  equity,
  currency,
  pnl,
  pnlTone,
  contributed,
  counts,
}: {
  equity: string;
  currency?: string;
  pnl: string;
  pnlTone: string;
  contributed: string;
  counts: { live: number; paused: number; error: number; expired: number; ops_stale: number; valuation_stale: number } | null;
}) {
  return (
    <div className="mt-3">
      <dl className="grid grid-cols-3 gap-3">
        <div className="min-w-0">
          <dt className="text-[12px] leading-snug text-[#FAFAFA]/55">Paper equity{currency ? ` · ${currency}` : ""}</dt>
          <dd className="mt-1 truncate font-digits text-[18px] font-semibold tabular-nums text-[#FAFAFA]">{equity}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[12px] leading-snug text-[#FAFAFA]/55">Net P&L</dt>
          <dd className={`mt-1 truncate font-digits text-[18px] font-semibold tabular-nums ${pnlTone}`}>{pnl}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[12px] leading-snug text-[#FAFAFA]/55">Contributed</dt>
          <dd className="mt-1 truncate font-digits text-[18px] font-semibold tabular-nums text-[#FAFAFA]">{contributed}</dd>
        </div>
      </dl>
      {counts ? (
        <p className="mt-2 text-[13px] leading-snug text-[#FAFAFA]/70">
          Live <span className="font-digits tabular-nums text-[#FAFAFA]">{counts.live}</span>
          <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
          Paused <span className="font-digits tabular-nums text-[#FAFAFA]">{counts.paused}</span>
          <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
          Error <span className={`font-digits tabular-nums ${counts.error > 0 ? "text-[#FCA5A5]" : "text-[#FAFAFA]"}`}>{counts.error}</span>
          <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
          Expired <span className="font-digits tabular-nums text-[#FAFAFA]">{counts.expired}</span>
        </p>
      ) : null}
      {counts && (counts.ops_stale > 0 || counts.valuation_stale > 0) ? (
        <p className="mt-1 text-[12px] leading-snug text-[#FCD34D]">
          {counts.ops_stale > 0 ? `Ops stale ${counts.ops_stale}` : null}
          {counts.ops_stale > 0 && counts.valuation_stale > 0 ? " · " : null}
          {counts.valuation_stale > 0 ? `Valuation stale ${counts.valuation_stale}` : null}
          . These flags can overlap.
        </p>
      ) : null}
    </div>
  );
}
