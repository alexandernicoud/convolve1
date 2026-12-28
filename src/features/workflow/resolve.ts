/**
 * One research-context resolver.
 * Explicit route selection wins. A suggestion is only for Overview, and it is not saved.
 * A later artifact does not mark earlier stages complete.
 */
import type { GlobalRun, ReviewDataset, ReviewLineage, ReviewModel, ReviewOverviewResponse, ReviewRun } from "@/lib/api";
import { toCanonical } from "@/features/research/pilotRoutes";
import {
  analysisRouteForModel,
  backtestRouteForModel,
  deployRouteForModel,
  improveRouteForModel,
} from "@/features/review/lib/nodeActions";
import { datasetName, isOpaqueName, modelName, runName, TOOL_LABELS } from "@/features/review/lib/naming";
import { contextFromLocation } from "./transfers";
import type {
  ArtifactState,
  ContextSelection,
  FocusKey,
  LineageQuality,
  PageRegistration,
  ResearchAssetId,
  ResolvedWorkflow,
  StageAvailability,
  StageView,
  StoredContext,
  WorkflowAction,
  WorkflowInstrument,
  WorkflowStage,
} from "./types";

export type ResolveInput = {
  accountId: string | null;
  active: boolean;
  pathname: string;
  search: string;
  stored: StoredContext | null;
  overview: ReviewOverviewResponse | null;
  overviewState: "ready" | "loading" | "unavailable";
  runs: GlobalRun[];
  page: PageRegistration | null;
};

const STAGES: WorkflowStage[] = ["define", "generate", "train", "analyse", "evaluate", "deploy"];
const LAB_SESSION = /^lab_\d{8}_\d{6}_[a-f0-9]{6}$/i;

function isLabRun(run: { id?: string | null; message?: string | null } | null | undefined): boolean {
  return Boolean(run?.id && LAB_SESSION.test(run.id) && /^Lab:/i.test(run.message || ""));
}

/** A lab session is stored under the trainer tool. It is an analysis record, not a trained model. */
function isLabModel(model: ReviewModel | undefined): boolean {
  return Boolean(model && LAB_SESSION.test(model.id));
}

const EMPTY_CONTEXT = {
  selection: "none" as const,
  asset: null,
  experimentId: null,
  membership: "unknown" as const,
  experimentName: null,
  title: null,
  lineage: "none" as const,
};

export function idleWorkflow(accountId: string | null): ResolvedWorkflow {
  return {
    accountId,
    active: false,
    instrument: null,
    context: EMPTY_CONTEXT,
    stages: STAGES.map((stage) => ({ stage, workspace: false, artifact: "unknown", availability: "unavailable", lineage: "none" })),
    improve: { workspace: false, availability: "unavailable" },
    actions: [],
    primary: null,
    limitations: [],
    focus: null,
    overview: "loading",
    unrelatedRunId: null,
    dropStored: false,
    observation: null,
  };
}

function done(status: string | null | undefined): boolean {
  return status === "succeeded" || status === "done" || status === "completed";
}

function artifactOf(status: string | null | undefined): ArtifactState {
  if (!status) return "unknown";
  if (done(status)) return "completed";
  if (status === "running" || status === "queued") return "running";
  if (status === "interrupted") return "interrupted";
  if (status === "failed" || status === "cancelled" || status === "error") return "attention";
  return "unknown";
}

function findDataset(data: ReviewOverviewResponse, id: string): ReviewDataset | undefined {
  return data.datasets.find((dataset) => dataset.id === id || dataset.dataset_id === id);
}

function findModel(data: ReviewOverviewResponse, asset: ResearchAssetId): ReviewModel | undefined {
  const model =
    asset.kind === "model"
      ? data.models.find((item) => item.id === asset.id)
      : asset.kind === "run"
        ? data.models.find((item) => item.training_run_id === asset.id && item.id !== asset.id)
        : undefined;
  return isLabModel(model) ? undefined : model;
}

function assetExists(data: ReviewOverviewResponse, asset: ResearchAssetId): boolean {
  if (asset.kind === "model") return data.models.some((model) => model.id === asset.id);
  if (asset.kind === "dataset") return Boolean(findDataset(data, asset.id));
  if (asset.kind === "bot") return (data.bots ?? []).some((bot) => bot.id === asset.id);
  return (
    data.runs.some((run) => run.id === asset.id) ||
    data.models.some((model) => model.training_run_id === asset.id) ||
    data.datasets.some((dataset) => dataset.generator_run_id === asset.id || dataset.testdata_run_id === asset.id) ||
    (data.lineages ?? []).some(
      (lineage) =>
        lineage.training_run?.id === asset.id ||
        lineage.training_dataset?.generator_run_id === asset.id ||
        lineage.analyses.some((item) => item.run_id === asset.id) ||
        lineage.backtests.some((item) => item.run_id === asset.id) ||
        lineage.test_datasets.some((item) => item.run_id === asset.id),
    )
  );
}

function lineageContaining(data: ReviewOverviewResponse, asset: ResearchAssetId): ReviewLineage | null {
  const hits = (data.lineages ?? []).filter((lineage) => {
    if (asset.kind === "model") return lineage.model?.id === asset.id;
    if (asset.kind === "bot") return lineage.bot?.id === asset.id;
    if (asset.kind === "dataset") {
      const dataset = findDataset(data, asset.id);
      const ids = [asset.id, dataset?.dataset_id, dataset?.id].filter((id): id is string => Boolean(id));
      return ids.some(
        (id) => lineage.training_dataset?.dataset_id === id || lineage.test_datasets.some((item) => item.dataset_id === id),
      );
    }
    return (
      lineage.training_run?.id === asset.id ||
      lineage.training_dataset?.generator_run_id === asset.id ||
      lineage.analyses.some((item) => item.run_id === asset.id) ||
      lineage.backtests.some((item) => item.run_id === asset.id) ||
      lineage.test_datasets.some((item) => item.run_id === asset.id)
    );
  });
  hits.sort((a, b) => b.updated_at - a.updated_at);
  return hits[0] ?? null;
}

function linkQuality(data: ReviewOverviewResponse, fromId: string, toId: string): LineageQuality {
  const edges = (data.edges ?? []).filter((edge) => {
    const ends = [edge.source, edge.target];
    return ends.some((end) => end.endsWith(fromId)) && ends.some((end) => end.endsWith(toId));
  });
  if (!edges.length) return "recorded";
  if (edges.every((edge) => edge.provenance === "recovered")) return "recovered";
  if (edges.some((edge) => edge.provenance === "recorded")) return "recorded";
  return "none";
}

function hasLineageNode(lineage: ReviewLineage): boolean {
  return Boolean(
    lineage.training_dataset || lineage.training_run || lineage.model || lineage.test_datasets.length || lineage.analyses.length || lineage.backtests.length || lineage.bot,
  );
}

function lineageAsset(data: ReviewOverviewResponse, lineage: ReviewLineage): ResearchAssetId | null {
  if (lineage.model?.id) return { kind: "model", id: lineage.model.id };
  if (lineage.training_run?.id) return { kind: "run", id: lineage.training_run.id };
  if (lineage.training_dataset?.dataset_id) return { kind: "dataset", id: lineage.training_dataset.dataset_id };
  const run = [...lineage.analyses, ...lineage.backtests].sort((a, b) => {
    const left = data.runs.find((item) => item.id === a.run_id)?.updated_at || 0;
    const right = data.runs.find((item) => item.id === b.run_id)?.updated_at || 0;
    return right - left;
  })[0];
  return run ? { kind: "run", id: run.run_id } : null;
}

function suggest(data: ReviewOverviewResponse, runs: GlobalRun[]): { asset: ResearchAssetId; focus: FocusKey } | null {
  const live = [...runs]
    .filter((run) => run.status === "running" || run.status === "queued")
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  const running = live.find((run) => run.status === "running") || live[0];
  if (running) return { asset: { kind: "run", id: running.id }, focus: { source: "suggestion", kind: "live", id: running.id } };
  const empty = !data.runs.length && !data.models.length && !data.datasets.length && !(data.lineages ?? []).some(hasLineageNode);
  if (empty) return null;
  const latestRun = [...data.runs].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  const lineage = [...(data.lineages ?? [])].filter(hasLineageNode).sort((a, b) => b.updated_at - a.updated_at)[0];
  if (lineage && (!latestRun || lineage.updated_at >= (latestRun.updated_at || 0))) {
    const asset = lineageAsset(data, lineage);
    if (asset) return { asset, focus: { source: "suggestion", kind: "lineage", id: lineage.key } };
  }
  if (latestRun) return { asset: { kind: "run", id: latestRun.id }, focus: { source: "suggestion", kind: "run", id: latestRun.id } };
  const dataset = data.datasets[0];
  if (dataset) return { asset: { kind: "dataset", id: dataset.dataset_id || dataset.id }, focus: { source: "suggestion", kind: "dataset", id: dataset.id } };
  const model = data.models[0];
  if (model) return { asset: { kind: "model", id: model.id }, focus: { source: "suggestion", kind: "model", id: model.id } };
  return null;
}

function openRun(run: ReviewRun): string {
  if (LAB_SESSION.test(run.id) && /^Lab:/i.test(run.message || "")) return `/tools/analysis?session=${encodeURIComponent(run.id)}`;
  if (run.route) return toCanonical(run.route);
  if (run.tool === "trainer") return `/tools/trainer/runs/${encodeURIComponent(run.id)}`;
  if (run.tool === "generator" || run.tool === "training-chart-generator") return `/tools/generator/runs/${encodeURIComponent(run.id)}`;
  if (run.tool === "backtester") return `/tools/backtester/runs/${encodeURIComponent(run.id)}`;
  if (run.tool === "optimizer" || run.tool === "labeling") return `/tools/optimizer/results/${encodeURIComponent(run.id)}`;
  if (run.tool === "analysis" || run.tool === "lab") return `/tools/analysis/runs/${encodeURIComponent(run.id)}`;
  return "/tools/run-log";
}

function action(partial: Omit<WorkflowAction, "limitation"> & { limitation?: string | null }): WorkflowAction {
  return { limitation: null, ...partial };
}

function bareTool(instrument: WorkflowInstrument | null): WorkflowAction | null {
  if (instrument === "train") {
    return action({ id: "need-dataset", kind: "configure", label: "Select or generate a training dataset.", to: "/tools/generator", stage: "generate" });
  }
  if (instrument === "analyse") {
    return action({ id: "need-model", kind: "configure", label: "Select a compatible model.", to: "/tools/trainer", stage: "train" });
  }
  if (instrument === "evaluate") {
    return action({ id: "need-subject", kind: "configure", label: "Choose a trained model.", to: "/tools/trainer", stage: "train" });
  }
  if (instrument === "deploy") {
    return action({ id: "need-model", kind: "configure", label: "Select a trained model.", to: "/tools/trainer", stage: "train" });
  }
  if (instrument === "improve") {
    return action({ id: "need-trained", kind: "configure", label: "Select a trained model.", to: "/tools/trainer", stage: "train" });
  }
  if (instrument === "define") {
    return action({ id: "define-label", kind: "configure", label: "Choose a market instrument.", to: "/tools/optimizer", stage: "define" });
  }
  if (instrument === "generate") {
    return action({ id: "generate-form", kind: "configure", label: "Choose a market instrument.", to: "/tools/generator", stage: "generate" });
  }
  if (instrument === "overview") {
    return action({ id: "begin-generate", kind: "configure", label: "Create training data", to: "/tools/generator", stage: "generate" });
  }
  return null;
}

function membershipOf(data: ReviewOverviewResponse | null, asset: ResearchAssetId | null) {
  if (!data || !asset) return { membership: "unknown" as const, experimentName: null, experimentId: null };
  let ids: string[] | undefined;
  if (asset.kind === "model") ids = data.models.find((model) => model.id === asset.id)?.experiment_ids;
  else if (asset.kind === "dataset") ids = findDataset(data, asset.id)?.experiment_ids;
  else if (asset.kind === "run") ids = data.runs.find((run) => run.id === asset.id)?.experiment_ids;
  else ids = undefined;
  if (!ids) return { membership: "unknown" as const, experimentName: null, experimentId: null };
  if (!ids.length) return { membership: "unassigned" as const, experimentName: null, experimentId: null };
  const folder = (data.experiments ?? []).find((item) => ids!.includes(item.id));
  return { membership: "assigned" as const, experimentName: folder?.name ?? null, experimentId: folder?.id ?? ids[0] };
}

function titleOf(data: ReviewOverviewResponse | null, asset: ResearchAssetId | null): string | null {
  if (!data || !asset) return null;
  if (asset.kind === "model") {
    const model = data.models.find((item) => item.id === asset.id);
    return model ? presentModel(model) : "Neural network";
  }
  if (asset.kind === "dataset") {
    const dataset = findDataset(data, asset.id);
    return dataset ? presentDataset(dataset) : "Dataset";
  }
  if (asset.kind === "bot") return data.bots.find((bot) => bot.id === asset.id)?.name || "Paper bot";
  const run = data.runs.find((item) => item.id === asset.id);
  return run ? presentRun(data, run) : "Recorded research";
}

function fileTitle(value?: string | null): boolean {
  return Boolean(value && /\.(keras|h5|zip)$/i.test(value.trim()));
}

function presentModel(model: ReviewModel): string {
  const named = modelName(model);
  const file = fileTitle(model.display_name) || fileTitle(model.name) || fileTitle(named.title);
  if ((file || named.opaque) && named.derived && !isOpaqueName(named.derived)) return named.derived;
  if (!named.opaque && !isOpaqueName(named.title)) return named.title;
  return model.source === "uploaded" ? "Uploaded neural network" : "Neural network";
}

function presentDataset(dataset: ReviewDataset): string {
  const named = datasetName(dataset);
  if (!named.opaque && !isOpaqueName(named.title)) return named.title;
  if (dataset.kind === "test") return "Test set";
  if (dataset.kind === "training") return "Training set";
  return "Dataset";
}

function presentRun(data: ReviewOverviewResponse | null, run: ReviewRun): string {
  const titles = new Map<string, string>();
  for (const model of data?.models ?? []) {
    const title = presentModel(model);
    if (model.id) titles.set(model.id, title);
    if (model.training_run_id) titles.set(model.training_run_id, title);
  }
  const named = runName(run, titles);
  if (!named.opaque && !isOpaqueName(named.title)) return named.title;
  return TOOL_LABELS[run.tool] || "Recorded research";
}

function lineageOwns(lineage: ReviewLineage | null, asset: ResearchAssetId | null): boolean {
  if (!lineage || !asset) return false;
  if (asset.kind === "model") return lineage.model?.id === asset.id;
  if (asset.kind === "bot") return lineage.bot?.id === asset.id;
  if (asset.kind === "dataset") return lineage.training_dataset?.dataset_id === asset.id;
  return lineage.training_run?.id === asset.id || lineage.training_dataset?.generator_run_id === asset.id;
}

function focusFor(data: ReviewOverviewResponse, asset: ResearchAssetId, source: Exclude<ContextSelection, "none">, runs: GlobalRun[]): FocusKey {
  const live = runs.find((run) => run.id === asset.id && (run.status === "running" || run.status === "queued"));
  if (live) return { source, kind: "live", id: live.id };
  const lineage = lineageContaining(data, asset);
  if (lineage && lineageOwns(lineage, asset)) return { source, kind: "lineage", id: lineage.key };
  if (asset.kind === "run") return { source, kind: "run", id: asset.id };
  if (asset.kind === "dataset") {
    const dataset = findDataset(data, asset.id);
    return { source, kind: "dataset", id: dataset?.id || asset.id };
  }
  if (asset.kind === "model") return { source, kind: "model", id: asset.id };
  return null;
}

export function resolveWorkflow(input: ResolveInput): ResolvedWorkflow {
  const route = contextFromLocation(input.pathname, input.search);
  const instrument = route?.instrument ?? input.page?.instrument ?? null;
  const limitations: string[] = [];
  let dropStored = false;
  let selection: ContextSelection = "none";
  let asset: ResearchAssetId | null = null;
  let focus: FocusKey = null;

  if (!input.active) return idleWorkflow(input.accountId);

  if (route?.asset) {
    selection = "route";
    asset = route.asset;
  } else if (input.stored?.asset && input.overviewState !== "ready") {
    selection = "explicit";
    asset = input.stored.asset;
  } else if (input.stored?.asset && input.overview && assetExists(input.overview, input.stored.asset)) {
    selection = "explicit";
    asset = input.stored.asset;
  } else if (input.stored?.asset && input.overviewState === "ready") {
    dropStored = true;
    limitations.push("The selected research asset is no longer in this account's overview.");
  } else if (instrument === "overview" && input.overview) {
    const suggested = suggest(input.overview, input.runs);
    if (suggested) {
      selection = "suggestion";
      asset = suggested.asset;
      focus = suggested.focus;
    }
  }

  if (input.overviewState === "unavailable") {
    limitations.push("The research overview could not be loaded. Current-tool guidance does not use it.");
  }

  if (input.overview && asset && selection !== "suggestion") {
    focus = focusFor(input.overview, asset, selection === "route" ? "route" : "explicit", input.runs);
  }

  const data = input.overview;
  const run = data && asset?.kind === "run" ? data.runs.find((item) => item.id === asset!.id) : undefined;
  const lineage = data && asset ? lineageContaining(data, asset) : null;
  const owned = lineageOwns(lineage, asset);
  const lineageModel = owned && lineage?.model?.id ? data?.models.find((item) => item.id === lineage.model?.id) : undefined;
  const model = (data && asset ? findModel(data, asset) : undefined) || (isLabModel(lineageModel) ? undefined : lineageModel);
  const dataset =
    (data && asset?.kind === "dataset" ? findDataset(data, asset.id) : undefined) ||
    (owned && model?.dataset_id && data ? findDataset(data, model.dataset_id) : undefined) ||
    (owned && lineage?.training_dataset?.dataset_id && data ? findDataset(data, lineage.training_dataset.dataset_id) : undefined);
  const member = membershipOf(data, asset);

  const recordedDatasetId = model?.dataset_id || model?.generator_run_id || (owned ? lineage?.training_dataset?.dataset_id : null) || dataset?.dataset_id || null;
  const datasetEdge = model && recordedDatasetId && data ? linkQuality(data, model.id, recordedDatasetId) : "none";
  const datasetLink: LineageQuality = !recordedDatasetId
    ? "none"
    : model?.generator_link === "recorded" || dataset?.generator_link === "recorded" || datasetEdge === "recorded"
      ? "recorded"
      : model?.generator_link === "recovered" || dataset?.generator_link === "recovered" || datasetEdge === "recovered"
        ? "recovered"
        : "recorded";

  if (datasetLink === "recovered") {
    limitations.push("A dataset link was recovered. It is not treated as a completed generation stage.");
  }
  if (model?.source === "uploaded") {
    limitations.push("This model was uploaded. No training run is recorded for it.");
  }

  const trainingRun = model?.training_run_id ? data?.runs.find((item) => item.id === model.training_run_id) : run?.tool === "trainer" ? run : undefined;
  const analysisRefs = owned ? lineage?.analyses ?? [] : [];
  const backtestRefs = owned ? lineage?.backtests ?? [] : [];
  const analysisQuality = model && analysisRefs[0] ? linkQuality(data!, model.id, analysisRefs[0].run_id) : "none";
  const backtestQuality = model && backtestRefs[0] ? linkQuality(data!, model.id, backtestRefs[0].run_id) : "none";
  if (analysisQuality === "recovered" || backtestQuality === "recovered") {
    limitations.push("A recovered link is not evidence that the earlier stage was completed.");
  }

  const liveMatch = input.runs.find((item) => {
    if (item.status !== "running" && item.status !== "queued") return false;
    if (!asset) return false;
    return item.id === asset.id || item.trainer_run_id === asset.id || (asset.kind === "run" && item.parent_run_id === asset.id);
  });
  const otherLive = input.runs.find((item) => (item.status === "running" || item.status === "queued") && item.id !== liveMatch?.id);
  const unrelatedRunId = selection !== "none" && selection !== "suggestion" && otherLive && !liveMatch ? otherLive.id : null;

  const stageArtifact = (stage: WorkflowStage): { artifact: ArtifactState; availability: StageAvailability; lineage: LineageQuality } => {
    if (liveMatch) {
      const tool = liveMatch.tool;
      const matches =
        (stage === "define" && (tool === "optimizer" || tool === "labeling")) ||
        (stage === "generate" && (tool === "generator" || tool === "training-chart-generator")) ||
        (stage === "train" && tool === "trainer") ||
        (stage === "analyse" && (tool === "analysis" || tool === "lab")) ||
        (stage === "evaluate" && tool === "backtester");
      if (matches) return { artifact: "running", availability: "available", lineage: "recorded" };
    }
    if (stage === "define") {
      const optimizer = run && (run.tool === "optimizer" || run.tool === "labeling") ? run : null;
      return { artifact: optimizer ? artifactOf(optimizer.status) : "none", availability: "available", lineage: optimizer ? "recorded" : "none" };
    }
    if (stage === "generate") {
      if (datasetLink === "recovered") return { artifact: "unknown", availability: "available", lineage: "recovered" };
      if (dataset) return { artifact: "completed", availability: "available", lineage: "recorded" };
      if (recordedDatasetId) return { artifact: "unknown", availability: "available", lineage: "recorded" };
      return { artifact: "none", availability: "available", lineage: "none" };
    }
    if (stage === "train") {
      if (model?.source === "uploaded") return { artifact: "none", availability: "unavailable", lineage: "recorded" };
      if (model?.source === "trained") return { artifact: "completed", availability: "available", lineage: "recorded" };
      if (trainingRun && !isLabRun(trainingRun)) return { artifact: artifactOf(trainingRun.status), availability: "available", lineage: "recorded" };
      if (run?.tool === "trainer" && !isLabRun(run)) return { artifact: artifactOf(run.status), availability: "available", lineage: "recorded" };
      return { artifact: "none", availability: model ? "unavailable" : "available", lineage: "none" };
    }
    if (stage === "analyse") {
      if (analysisQuality === "recovered") return { artifact: "unknown", availability: "available", lineage: "recovered" };
      const linked = analysisRefs[0];
      if (!linked && run && (isLabRun(run) || run.tool === "analysis" || run.tool === "lab")) {
        return { artifact: artifactOf(run.status), availability: "available", lineage: "recorded" };
      }
      if (!linked) return { artifact: "none", availability: model || dataset ? "available" : "unavailable", lineage: "none" };
      const recorded = data?.runs.find((item) => item.id === linked.run_id);
      return { artifact: artifactOf(recorded?.status || linked.status), availability: "available", lineage: "recorded" };
    }
    if (stage === "evaluate") {
      if (backtestQuality === "recovered") return { artifact: "unknown", availability: "available", lineage: "recovered" };
      const linked = backtestRefs[0];
      if (!linked && run && (run.tool === "backtester" || run.tool === "testdata")) return { artifact: artifactOf(run.status), availability: "available", lineage: "recorded" };
      if (!linked) return { artifact: "none", availability: model || dataset ? "available" : "unavailable", lineage: "none" };
      const recorded = data?.runs.find((item) => item.id === linked.run_id);
      return { artifact: artifactOf(recorded?.status || linked.status), availability: "available", lineage: "recorded" };
    }
    const bot = data?.bots.find(
      (item) => item.source_model_id === model?.id || (model?.training_run_id && item.source_training_run_id === model.training_run_id) || (asset?.kind === "bot" && item.id === asset.id),
    );
    if (!bot) return { artifact: "none", availability: model ? "available" : "unavailable", lineage: "none" };
    if (bot.provenance === "unknown") return { artifact: "unknown", availability: "available", lineage: "none" };
    return { artifact: "completed", availability: "available", lineage: "recorded" };
  };

  const stages: StageView[] = STAGES.map((stage) => {
    const view = stageArtifact(stage);
    return { stage, workspace: instrument === stage, ...view };
  });

  const trained = Boolean(model && model.source === "trained" && model.training_run_id);
  const improve = {
    workspace: instrument === "improve",
    availability: (trained ? "optional" : "unavailable") as StageAvailability,
  };

  const actions: WorkflowAction[] = [];
  if (input.page?.requirement && instrument === input.page.instrument) {
    actions.push(
      action({
        id: "requirement",
        kind: "configure",
        label: input.page.requirement.label,
        to: input.page.requirement.to || (instrument === "train" ? "/tools/generator" : input.pathname),
        stage: instrument === "train" ? "generate" : instrument === "improve" ? "improve" : ((instrument as WorkflowStage) || "define"),
      }),
    );
  }
  if (input.page?.evidence) {
    actions.push(
      action({
        id: input.page.evidence.to.includes("src=optimizer") ? "configure-generator" : "evidence",
        kind: "evidence",
        label: input.page.evidence.label,
        to: input.page.evidence.to,
        stage: input.page.evidence.to.includes("src=optimizer") ? "generate" : instrument === "improve" ? "improve" : ((instrument as WorkflowStage) || "analyse"),
        limitation: input.page.evidence.limitation ?? null,
      }),
    );
  }
  if (liveMatch) {
    actions.push(action({ id: "open-live", kind: "continuation", label: "Inspect the running computation", to: liveMatch.route ? toCanonical(liveMatch.route) : `/tools/run-log`, stage: "train", asset }));
  }
  const interrupted = [run, trainingRun].find((item) => item?.status === "interrupted");
  if (interrupted) {
    actions.push(
      action({
        id: "open-interrupted",
        kind: "continuation",
        label: "Inspect your interrupted research session",
        to: openRun(interrupted),
        stage: interrupted.tool === "backtester" ? "evaluate" : interrupted.tool === "trainer" ? "train" : "generate",
        asset: { kind: "run", id: interrupted.id },
        limitation: "A finished or interrupted computation is not a scientific result.",
      }),
    );
  }
  if (dataset?.kind === "training" && dataset.representation !== "archive" && dataset.dataset_id) {
    actions.push(
      action({
        id: "train-dataset",
        kind: "continuation",
        label: "Configure your neural network",
        to: `/tools/trainer?datasetId=${encodeURIComponent(dataset.dataset_id)}`,
        stage: "train",
        asset: { kind: "dataset", id: dataset.dataset_id },
      }),
    );
  }
  if (dataset && (dataset.kind === "test" || dataset.kind === "unknown") && dataset.dataset_id) {
    actions.push(
      action({
        id: "backtest-dataset",
        kind: "available",
        label: "Evaluate economic behaviour",
        to: `/tools/backtester?datasetId=${encodeURIComponent(dataset.dataset_id)}`,
        stage: "evaluate",
        asset: { kind: "dataset", id: dataset.dataset_id },
      }),
    );
  }
  if (model) {
    actions.push(action({ id: "analyse-model", kind: "available", label: "Understand what your model has learned", to: analysisRouteForModel(model), stage: "analyse", asset: { kind: "model", id: model.id } }));
    actions.push(action({ id: "backtest-model", kind: "available", label: "Evaluate economic behaviour", to: backtestRouteForModel(model), stage: "evaluate", asset: { kind: "model", id: model.id }, limitation: "A finished training run is not an independent economic evaluation." }));
    actions.push(
      action({
        id: "deploy-model",
        kind: "available",
        label: "Configure paper deployment",
        to: deployRouteForModel(model),
        stage: "deploy",
        asset: { kind: "model", id: model.id },
        limitation: "Deployment is available. It is not a recommendation.",
      }),
    );
    if (trained) {
      actions.push(
        action({
          id: "improve-model",
          kind: "available",
          label: "Compare an improvement branch",
          to: improveRouteForModel(model, "workflow", "pilot"),
          stage: "improve",
          asset: { kind: "model", id: model.id },
        }),
      );
    }
  }
  if (run) {
    const lab = isLabRun(run);
    actions.push(
      action({
        id: "open-run",
        kind: "continuation",
        label: lab ? "Inspect the recorded analysis" : run.tool === "optimizer" || run.tool === "labeling" ? "Investigate your labeling candidates" : "Inspect this recorded run",
        to: openRun(run),
        stage: lab ? "analyse" : run.tool === "optimizer" || run.tool === "labeling" ? "define" : run.tool === "generator" || run.tool === "training-chart-generator" ? "generate" : run.tool === "backtester" ? "evaluate" : "train",
        asset: { kind: "run", id: run.id },
      }),
    );
  }
  if (asset?.kind === "bot") {
    actions.push(action({ id: "open-bot", kind: "continuation", label: "Inspect this paper bot", to: `/tools/deploy/bots/${encodeURIComponent(asset.id)}`, stage: "deploy", asset }));
    actions.push(action({ id: "open-fleet", kind: "available", label: "Open the fleet", to: "/tools/deploy/fleet", stage: "deploy" }));
  }
  if (selection === "none" && input.page?.formAsset && !input.page.requirement) {
    limitations.push("Dataset in the form. Not a saved context.");
  }

  let primary: WorkflowAction | null = actions.find((item) => item.id === "requirement") || actions.find((item) => item.id === "open-interrupted") || actions.find((item) => item.id === "open-live") || null;
  if (!primary && selection === "none" && !input.page?.formAsset) primary = bareTool(instrument);
  if (!primary) primary = actions.find((item) => item.id === "configure-generator") || null;
  if (!primary && run && isLabRun(run)) primary = actions.find((item) => item.id === "open-run") || null;
  if (!primary && dataset?.kind === "training" && (asset?.kind === "dataset" || instrument === "generate")) {
    primary = actions.find((item) => item.id === "train-dataset") || null;
  }
  if (!primary && lineage && data && lineage.backtests.length) {
    const linked = [...lineage.backtests]
      .map((item) => data.runs.find((run) => run.id === item.run_id))
      .filter((item): item is ReviewRun => Boolean(item))
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
    primary = linked
      ? action({ id: "open-backtest", kind: "continuation", label: "Inspect the recorded evaluation", to: openRun(linked), stage: "evaluate", asset: { kind: "run", id: linked.id }, limitation: linked.backtest?.performance?.estimate ? "Label-payoff estimate. This is not a profitability result." : "A completed evaluation is not a deployment recommendation." })
      : null;
    if (!linked) limitations.push("A backtest is linked. Its result is not in this overview.");
  }
  if (!primary && lineage && data && lineage.analyses.length) {
    const linked = [...lineage.analyses]
      .map((item) => data.runs.find((run) => run.id === item.run_id))
      .filter((item): item is ReviewRun => Boolean(item))
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
    if (linked) primary = action({ id: "open-analysis", kind: "continuation", label: "Inspect the recorded analysis", to: openRun(linked), stage: "analyse", asset: { kind: "run", id: linked.id } });
  }
  if (!primary && model && !backtestRefs.length) primary = actions.find((item) => item.id === "backtest-model") || null;
  if (!primary && model && !analysisRefs.length) primary = actions.find((item) => item.id === "analyse-model") || null;
  if (!primary && run) primary = actions.find((item) => item.id === "open-run") || null;
  if (!primary && asset?.kind === "bot") primary = actions.find((item) => item.id === "open-bot") || null;
  if (!primary) primary = actions.find((item) => item.kind === "continuation" && item.id !== "deploy-model") || actions.find((item) => item.kind === "available" && item.id !== "deploy-model") || null;
  if (primary && !actions.some((item) => item.id === primary!.id)) actions.unshift(primary);

  if (selection === "none" && !primary && instrument === "overview") primary = bareTool("overview");

  let title = model ? presentModel(model) : dataset ? presentDataset(dataset) : run ? presentRun(data, run) : titleOf(data, asset);
  if ((title == null || title === "Recorded research") && input.page?.formAsset?.kind === "dataset" && data) {
    const named = findDataset(data, input.page.formAsset.id);
    if (named) title = presentDataset(named);
  }

  return {
    accountId: input.accountId,
    active: true,
    instrument,
    context: {
      selection,
      asset,
      experimentId: member.experimentId,
      membership: member.membership,
      experimentName: member.experimentName,
      title,
      lineage: datasetLink === "recovered" || analysisQuality === "recovered" || backtestQuality === "recovered" ? "recovered" : asset ? "recorded" : "none",
    },
    stages,
    improve,
    actions,
    primary,
    limitations,
    focus,
    overview: input.overviewState,
    unrelatedRunId,
    dropStored,
    observation: input.page?.observation ?? null,
  };
}
