/**
 * Experiment-scoped research resolution (E0).
 *
 * Direct members vs lineage-related artefacts. Does not mutate membership.
 * Designed so E1 nested folders can pass a flattened folder id set.
 */
import type { ExperimentFolder, ReviewEdge, ReviewModel, ReviewOverviewResponse, ReviewRun } from "@/lib/api";
import { buildLogicalDatasets, buildLogicalModels, type LogicalDataset, type LogicalModel } from "./logicalIdentity";
import type { MembershipRelation } from "./types";

export type ScopedRun = {
  run: ReviewRun;
  relation: MembershipRelation;
};

export type ScopedModel = {
  model: ReviewModel;
  logical: LogicalModel;
  relation: MembershipRelation;
};

export type ScopedDataset = {
  logical: LogicalDataset;
  relation: MembershipRelation;
};

export type ExperimentResearchScope = {
  experiment: ExperimentFolder;
  /** Folder id set this scope covers (E1 may pass ancestors + self). */
  folderIds: string[];
  runs: ScopedRun[];
  models: ScopedModel[];
  datasets: ScopedDataset[];
  /** Lineage-related runs/models/datasets not in expanded membership. */
  relatedRuns: ScopedRun[];
  relatedModels: ScopedModel[];
  relatedDatasets: ScopedDataset[];
};

function memberSet(folder: ExperimentFolder, kind: "model" | "dataset" | "run"): Set<string> {
  const direct = folder.member_ids?.[kind] ?? [];
  const expanded = folder.expanded_member_ids?.[kind] ?? [];
  return new Set([...direct, ...expanded]);
}

function unionMemberSet(folders: ExperimentFolder[], kind: "model" | "dataset" | "run"): Set<string> {
  const out = new Set<string>();
  for (const folder of folders) {
    for (const id of memberSet(folder, kind)) out.add(id);
  }
  return out;
}

function isDirectInAny(folders: ExperimentFolder[], kind: "model" | "dataset" | "run", id: string): boolean {
  return folders.some((folder) => (folder.member_ids?.[kind] ?? []).includes(id));
}

function relatedIdsFromEdges(
  edges: ReviewEdge[] | undefined,
  seedKeys: Set<string>,
): { runs: Set<string>; models: Set<string>; datasets: Set<string> } {
  const runs = new Set<string>();
  const models = new Set<string>();
  const datasets = new Set<string>();
  if (!edges?.length || seedKeys.size === 0) return { runs, models, datasets };

  const parse = (key: string) => {
    const i = key.indexOf(":");
    if (i < 0) return null;
    return { kind: key.slice(0, i), id: key.slice(i + 1) };
  };

  // One hop from seeds (bounded; no uncontrolled fan-out).
  for (const e of edges) {
    const s = parse(e.source);
    const t = parse(e.target);
    if (!s || !t) continue;
    const sSeed = seedKeys.has(e.source);
    const tSeed = seedKeys.has(e.target);
    if (!sSeed && !tSeed) continue;
    const other = sSeed ? t : s;
    if (other.kind === "run") runs.add(other.id);
    else if (other.kind === "model") models.add(other.id);
    else if (other.kind === "dataset") datasets.add(other.id);
  }
  return { runs, models, datasets };
}

/**
 * Resolve research for one experiment folder (or a future multi-folder scope).
 * Uses a single overview payload — no per-artifact fetches.
 */
export function resolveExperimentResearch(
  overview: ReviewOverviewResponse,
  experimentId: string,
  options?: { folderIds?: string[] },
): ExperimentResearchScope | null {
  const experiment = (overview.experiments ?? []).find((e) => e.id === experimentId) ?? null;
  if (!experiment) return null;

  const folderIds = options?.folderIds?.length
    ? options.folderIds
    : experiment.scope_folder_ids?.length
      ? experiment.scope_folder_ids
      : [experimentId];
  const scopeFolders = (overview.experiments ?? []).filter((e) => folderIds.includes(e.id));
  const folders = scopeFolders.length ? scopeFolders : [experiment];
  const runMembers = unionMemberSet(folders, "run");
  const modelMembers = unionMemberSet(folders, "model");
  const datasetMembers = unionMemberSet(folders, "dataset");

  const runs: ScopedRun[] = [];
  for (const run of overview.runs) {
    if (!runMembers.has(run.id)) continue;
    runs.push({
      run,
      relation: isDirectInAny(folders, "run", run.id) ? "direct" : "expanded",
    });
  }

  const logicalModels = buildLogicalModels(overview.models);
  const logicalByModelId = new Map(logicalModels.map((m) => [m.modelId, m]));
  const models: ScopedModel[] = [];
  for (const model of overview.models) {
    if (model.archived) continue;
    const inFolder =
      modelMembers.has(model.id) ||
      (model.training_run_id != null && runMembers.has(model.training_run_id)) ||
      (model.experiment_ids ?? []).some((id) => folderIds.includes(id));
    if (!inFolder) continue;
    const logical = logicalByModelId.get(model.id);
    if (!logical) continue;
    models.push({
      model,
      logical,
      relation: isDirectInAny(folders, "model", model.id) ? "direct" : "expanded",
    });
  }

  const logicalDatasets = buildLogicalDatasets(overview.datasets);
  const datasets: ScopedDataset[] = [];
  for (const logical of logicalDatasets) {
    const isTest = logical.kind === "test" || Boolean(logical.testdataRunId);
    const hit = logical.representations.some(
      (r) =>
        (r.datasetId && datasetMembers.has(r.datasetId)) ||
        (!isTest && r.generatorRunId && datasetMembers.has(r.generatorRunId)) ||
        datasetMembers.has(r.overviewId) ||
        (r.organizationId && datasetMembers.has(r.organizationId)) ||
        (!isTest && r.generatorRunId && runMembers.has(r.generatorRunId)),
    ) || Boolean(isTest && logical.testdataRunId && runMembers.has(logical.testdataRunId));
    const viaExp = logical.experimentIds.some((id) => folderIds.includes(id));
    if (!hit && !viaExp) continue;
    const direct = logical.representations.some((r) =>
      folders.some(
        (folder) =>
          (r.datasetId && (folder.member_ids?.dataset ?? []).includes(r.datasetId)) ||
          (!isTest && r.generatorRunId && (folder.member_ids?.dataset ?? []).includes(r.generatorRunId)) ||
          (r.organizationId && (folder.member_ids?.dataset ?? []).includes(r.organizationId)),
      ),
    );
    datasets.push({ logical, relation: direct ? "direct" : "expanded" });
  }

  const seedKeys = new Set<string>();
  for (const r of runs) seedKeys.add(`run:${r.run.id}`);
  for (const m of models) seedKeys.add(`model:${m.model.id}`);
  for (const d of datasets) {
    for (const rep of d.logical.representations) {
      seedKeys.add(`dataset:${rep.overviewId}`);
      if (rep.datasetId) seedKeys.add(`dataset:${rep.datasetId}`);
      if (rep.generatorRunId) seedKeys.add(`dataset:generated:${rep.generatorRunId}`);
    }
  }

  const related = relatedIdsFromEdges(overview.edges, seedKeys);
  const memberRunIds = new Set(runs.map((r) => r.run.id));
  const memberModelIds = new Set(models.map((m) => m.model.id));
  const memberLogicalIds = new Set(datasets.map((d) => d.logical.logicalId));

  const relatedRuns: ScopedRun[] = overview.runs
    .filter((r) => related.runs.has(r.id) && !memberRunIds.has(r.id))
    .map((run) => ({ run, relation: "lineage_related" as const }));

  const relatedModels: ScopedModel[] = [];
  for (const model of overview.models) {
    if (model.archived || !related.models.has(model.id) || memberModelIds.has(model.id)) continue;
    const logical = logicalByModelId.get(model.id);
    if (!logical) continue;
    relatedModels.push({ model, logical, relation: "lineage_related" });
  }

  const relatedDatasets: ScopedDataset[] = logicalDatasets
    .filter((logical) => {
      if (memberLogicalIds.has(logical.logicalId)) return false;
      return logical.representations.some(
        (r) =>
          (r.datasetId && related.datasets.has(r.datasetId)) ||
          related.datasets.has(r.overviewId) ||
          (r.generatorRunId && related.datasets.has(`generated:${r.generatorRunId}`)),
      );
    })
    .map((logical) => ({ logical, relation: "lineage_related" as const }));

  return {
    experiment,
    folderIds,
    runs,
    models,
    datasets,
    relatedRuns,
    relatedModels,
    relatedDatasets,
  };
}
