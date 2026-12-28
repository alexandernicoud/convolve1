/**
 * Canonical logical artifact identity for Experiment Laboratory (E0).
 *
 * Merge archive ↔ extracted only when generator_run_id provenance matches.
 * Never merge on name/asset/config similarity.
 */
import type { ReviewDataset, ReviewModel } from "@/lib/api";
import { datasetOrganizationId } from "@/features/review/lib/datasetOrg";
import { datasetName, modelName } from "@/features/review/lib/naming";
import type { ProvenanceConfidence, StorageRepresentationKind } from "./types";

export type LogicalDatasetId = string;
export type LogicalModelId = string;

export type DatasetRepresentationRef = {
  overviewId: string;
  organizationId: string | null;
  datasetId: string | null;
  generatorRunId: string | null;
  representation: StorageRepresentationKind;
  favorite: boolean;
  experimentIds: string[];
};

export type LogicalDataset = {
  logicalId: LogicalDatasetId;
  title: string;
  kind: ReviewDataset["kind"];
  /** Prefer extracted when present. */
  preferredDatasetId: string | null;
  /** Primary overview row id (extracted preferred over archive). */
  primaryOverviewId: string;
  generatorRunId: string | null;
  testdataRunId: string | null;
  representations: DatasetRepresentationRef[];
  favorite: boolean;
  experimentIds: string[];
  symbols: string | null;
  timeframe: string | null;
  totalImages: number | null;
  createdAt: number | null;
};

export type LogicalModel = {
  logicalId: LogicalModelId;
  title: string;
  modelId: string;
  trainingRunId: string | null;
  datasetId: string | null;
  generatorRunId: string | null;
  favorite: boolean;
  experimentIds: string[];
  symbols: string | null;
  timeframe: string | null;
};

function isTestDatasetRow(d: ReviewDataset): boolean {
  return d.kind === "test" || Boolean(d.testdata_run_id?.trim());
}

function provenanceKey(d: ReviewDataset): string | null {
  const did = d.dataset_id?.trim();
  const tid = d.testdata_run_id?.trim();
  // Independent test datasets record generator_run_id only as inherited config lineage,
  // never as the same logical dataset as the training generator archive.
  if (isTestDatasetRow(d)) {
    if (did) return `test:${did}`;
    if (tid) return `testrun:${tid}`;
    return `test:${d.id}`;
  }
  const gid = d.generator_run_id?.trim();
  if (gid) return `gen:${gid}`;
  if (did) return `ds:${did}`;
  const org = datasetOrganizationId(d);
  return org ? `org:${org}` : null;
}

function pickLogicalTitle(primary: ReviewDataset, archive: ReviewDataset | undefined): string {
  const primaryNamed = datasetName(primary);
  const archiveNamed = archive ? datasetName(archive) : null;
  const primaryRaw = primary.display_name?.trim() || primary.name?.trim() || "";
  const isOpaquePrimary =
    !primary.display_name?.trim() &&
    (!primaryRaw || primaryRaw === primary.dataset_id || primaryRaw === primary.id);
  if (isOpaquePrimary && archiveNamed) {
    const archiveRaw = archive?.display_name?.trim() || archive?.name?.trim() || "";
    if (archiveRaw && archiveRaw !== archive?.id) return archiveNamed.title;
  }
  return primaryNamed.title;
}

/**
 * Collapse overview dataset rows into logical datasets.
 * Archive + extracted with the same generator_run_id (non-test) become one logical artifact.
 */
export function buildLogicalDatasets(datasets: ReviewDataset[]): LogicalDataset[] {
  const groups = new Map<string, ReviewDataset[]>();
  for (const d of datasets) {
    if (d.archived) continue;
    const key = provenanceKey(d);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(d);
    groups.set(key, list);
  }

  const out: LogicalDataset[] = [];
  for (const [, group] of groups) {
    const extracted =
      group.find((d) => d.dataset_id && d.representation !== "archive") ?? group.find((d) => !!d.dataset_id);
    const archive = group.find((d) => d.representation === "archive" || (!d.dataset_id && d.id.startsWith("generated:")));
    const primary = extracted ?? archive ?? group[0];
    const title = pickLogicalTitle(primary, archive);
    const representations: DatasetRepresentationRef[] = group.map((d) => ({
      overviewId: d.id,
      organizationId: datasetOrganizationId(d),
      datasetId: d.dataset_id ?? null,
      generatorRunId: d.generator_run_id ?? null,
      representation: d.representation === "archive" ? "archive" : d.dataset_id ? "extracted" : "unknown",
      favorite: !!d.favorite,
      experimentIds: [...(d.experiment_ids ?? [])],
    }));
    const experimentIds = Array.from(new Set(representations.flatMap((r) => r.experimentIds)));
    const favorite = representations.some((r) => r.favorite);
    const generatorRunId = primary.generator_run_id?.trim() || archive?.generator_run_id?.trim() || null;
    const testdataRunId = group.find((d) => d.testdata_run_id?.trim())?.testdata_run_id?.trim() || null;
    const preferredDatasetId = extracted?.dataset_id?.trim() || null;
    const isTest = isTestDatasetRow(primary);
    const logicalId = preferredDatasetId
      ? `dataset:${preferredDatasetId}`
      : isTest && testdataRunId
        ? `dataset:test:${testdataRunId}`
        : generatorRunId
          ? `dataset:gen:${generatorRunId}`
          : `dataset:${primary.id}`;
    const totalImages = primary.total_images ?? archive?.total_images ?? null;
    const createdAt = primary.created_at ?? archive?.created_at ?? null;

    out.push({
      logicalId,
      title,
      kind: primary.kind,
      preferredDatasetId,
      primaryOverviewId: primary.id,
      generatorRunId,
      testdataRunId,
      representations,
      favorite,
      experimentIds,
      symbols: primary.symbols ?? archive?.symbols ?? null,
      timeframe: primary.timeframe ?? archive?.timeframe ?? null,
      totalImages: typeof totalImages === "number" ? totalImages : null,
      createdAt: typeof createdAt === "number" ? createdAt : null,
    });
  }
  return out;
}

/** Models are 1:1 with registered model ids today; training run is provenance, not a second identity. */
export function buildLogicalModels(models: ReviewModel[]): LogicalModel[] {
  return models
    .filter((m) => !m.archived)
    .map((m) => {
      const named = modelName(m);
      return {
        logicalId: `model:${m.id}`,
        title: named.title,
        modelId: m.id,
        trainingRunId: m.training_run_id ?? null,
        datasetId: m.dataset_id ?? null,
        generatorRunId: m.generator_run_id ?? null,
        favorite: !!m.favorite,
        experimentIds: [...(m.experiment_ids ?? [])],
        symbols: m.symbols ?? null,
        timeframe: m.timeframe ?? null,
      };
    });
}

export function edgeConfidence(provenance?: string | null): ProvenanceConfidence {
  if (provenance === "recorded") return "recorded";
  if (provenance === "recovered") return "recovered";
  return "missing";
}
