/**
 * Shared research artifact identity for instrument selection.
 *
 * Display names never replace durable ids. Archive and extracted rows are merged
 * only when they share an explicit generator_run_id provenance link (U5D/U5E).
 */
import type { ExperimentFolder, ModelClassLabel, ReviewDataset, ReviewModel } from "@/lib/api";
import { datasetOrganizationId } from "@/features/review/lib/datasetOrg";
import { formatDate, shortId } from "@/features/review/lib/format";
import { datasetName, formatSymbols, labelingTag, modelName } from "@/features/review/lib/naming";

export type ResearchCategory = "dataset" | "model";

export type DatasetSelectionMode = "extracted" | "archive";

export type ResearchDatasetChoice = {
  category: "dataset";
  /** Stable picker key. Prefer extracted dataset_id, else generated:<runId>. */
  key: string;
  title: string;
  /** Compact secondary line (asset · timeframe · charts). */
  subtitle: string;
  kind: ReviewDataset["kind"];
  /** Prefer extracted when both forms share provenance. */
  selectionMode: DatasetSelectionMode;
  datasetId: string | null;
  generatorRunId: string | null;
  testdataRunId: string | null;
  overviewId: string;
  archiveOverviewId: string | null;
  /** Organisation ids that match experiment membership / favorites. */
  orgIds: string[];
  favorite: boolean;
  archived: boolean;
  symbols: string | null;
  timeframe: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  totalImages: number | null;
  takeProfit: number | null;
  stopLoss: number | null;
  horizonBars: number | null;
  timespanUnit: string | null;
  timespanCount: number | null;
  createdAt: number | null;
  experimentIds: string[];
  experimentNames: string[];
  representation: "archive" | "extracted" | "linked";
  searchText: string;
};

export type ResearchModelChoice = {
  category: "model";
  key: string;
  title: string;
  subtitle: string;
  modelId: string;
  trainingRunId: string | null;
  source: ReviewModel["source"];
  datasetId: string | null;
  architecture: string | null;
  selectionMetric: string | null;
  trainingMethodology: ReviewModel["training_methodology"] | null;
  imageDimension: number | null;
  favorite: boolean;
  archived: boolean;
  symbols: string | null;
  timeframe: string | null;
  createdAt: number | null;
  experimentIds: string[];
  experimentNames: string[];
  searchText: string;
  /** User classifications — not independently verified science. */
  classLabels: ModelClassLabel[];
};

export type ResearchArtifactChoice = ResearchDatasetChoice | ResearchModelChoice;

export function isTestDatasetChoice(item: ResearchDatasetChoice): boolean {
  return item.kind === "test" || Boolean(item.testdataRunId);
}

export function datasetRoleInfo(item: ResearchDatasetChoice): {
  role: "training" | "test" | "unknown";
  label: string;
} {
  if (isTestDatasetChoice(item)) return { role: "test", label: "Test set" };
  if (item.kind === "training") return { role: "training", label: "Training set" };
  return { role: "unknown", label: "Unverified role" };
}

function periodLabel(start?: string | null, end?: string | null): string | null {
  if (!start || !end) return null;
  return `${String(start).slice(0, 10)} → ${String(end).slice(0, 10)}`;
}

function lookbackLabel(unit?: string | null, count?: number | null): string | null {
  if (!unit || count == null) return null;
  return `${count} ${unit}`;
}

function datasetSubtitle(d: {
  symbols?: string | null;
  timeframe?: string | null;
  totalImages?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
  horizonBars?: number | null;
  representation?: string;
}): string {
  const parts = [
    formatSymbols(d.symbols),
    d.timeframe ? String(d.timeframe).toUpperCase() : null,
    periodLabel(d.periodStart, d.periodEnd),
    d.totalImages != null ? `${d.totalImages.toLocaleString("en-US")} charts` : null,
    labelingTag(d.takeProfit, d.stopLoss, d.horizonBars),
    d.representation === "archive" ? "archive" : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

function pushUnique(list: string[], value: string | null | undefined) {
  const v = value?.trim();
  if (v && !list.includes(v)) list.push(v);
}

function isTestReviewRow(d: ReviewDataset): boolean {
  return d.kind === "test" || Boolean(d.testdata_run_id?.trim());
}

function fromReviewDataset(d: ReviewDataset, expNameById?: Map<string, string>): ResearchDatasetChoice {
  const named = datasetName(d);
  const org = datasetOrganizationId(d);
  const datasetId = d.dataset_id?.trim() || null;
  const generatorRunId = d.generator_run_id?.trim() || null;
  const testdataRunId = d.testdata_run_id?.trim() || null;
  const isTest = isTestReviewRow(d);
  const isArchive = !isTest && (d.representation === "archive" || (!datasetId && !!generatorRunId));
  const key = datasetId || (isTest && testdataRunId ? `test:${testdataRunId}` : generatorRunId ? `generated:${generatorRunId}` : d.id);
  const orgIds: string[] = [];
  pushUnique(orgIds, org);
  pushUnique(orgIds, datasetId);
  if (!isTest) pushUnique(orgIds, generatorRunId);
  if (testdataRunId) pushUnique(orgIds, testdataRunId);
  const subtitle = datasetSubtitle({
    symbols: d.symbols,
    timeframe: d.timeframe,
    totalImages: d.total_images,
    periodStart: d.period_start,
    periodEnd: d.period_end,
    takeProfit: d.take_profit_fraction,
    stopLoss: d.stop_loss_fraction,
    horizonBars: d.horizon_bars,
    representation: isArchive ? "archive" : "extracted",
  });
  const expNames = (d.experiment_ids ?? [])
    .map((id) => expNameById?.get(id))
    .filter((v): v is string => Boolean(v));
  const searchText = [
    named.title,
    named.derived,
    d.display_name,
    d.auto_name,
    d.name,
    d.symbols,
    d.timeframe,
    d.kind,
    d.period_start,
    d.period_end,
    d.dataset_id,
    d.generator_run_id,
    d.testdata_run_id,
    d.id,
    ...expNames,
    ...(d.tags ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return {
    category: "dataset",
    key,
    title: named.title,
    subtitle,
    kind: isTest ? "test" : d.kind,
    selectionMode: datasetId ? "extracted" : "archive",
    datasetId,
    generatorRunId,
    testdataRunId,
    overviewId: d.id,
    archiveOverviewId: isTest
      ? null
      : isArchive
        ? d.id
        : d.archive_key ?? (generatorRunId ? `generated:${generatorRunId}` : null),
    orgIds,
    favorite: !!d.favorite,
    archived: !!d.archived,
    symbols: d.symbols ?? null,
    timeframe: d.timeframe ?? null,
    periodStart: d.period_start ?? null,
    periodEnd: d.period_end ?? null,
    totalImages: d.total_images ?? null,
    takeProfit: d.take_profit_fraction ?? null,
    stopLoss: d.stop_loss_fraction ?? null,
    horizonBars: d.horizon_bars ?? null,
    timespanUnit: d.timespan_unit ?? null,
    timespanCount: d.timespan_count ?? null,
    createdAt: d.created_at ?? null,
    experimentIds: [...(d.experiment_ids ?? [])],
    experimentNames: Array.from(new Set(expNames)),
    representation: isArchive ? "archive" : "extracted",
    searchText,
  };
}

function hasExplicitUserName(d: ReviewDataset): boolean {
  if (d.display_name?.trim()) return true;
  const raw = d.auto_name?.trim() || d.name?.trim() || "";
  return Boolean(raw && raw !== d.dataset_id && raw !== d.id && !datasetName(d).opaque);
}

/**
 * Collapse archive + extracted siblings that share a non-test generator_run_id into one
 * logical dataset (matching E0 logicalIdentity.ts).
 *
 * Independent test datasets (kind === "test" or testdata_run_id present) record
 * generator_run_id only as inherited config lineage and are NEVER merged with the
 * training dataset or with each other.
 */
export function buildDatasetChoices(
  datasets: ReviewDataset[],
  experiments?: ExperimentFolder[],
): ResearchDatasetChoice[] {
  const expNameById = new Map<string, string>();
  for (const e of experiments ?? []) {
    if (e.id && e.name) expNameById.set(e.id, e.name);
  }
  const active = datasets.filter((d) => !d.archived);
  const byGen = new Map<string, ReviewDataset[]>();
  const ungrouped: ReviewDataset[] = [];

  for (const d of active) {
    if (isTestReviewRow(d)) {
      ungrouped.push(d);
      continue;
    }
    const gid = d.generator_run_id?.trim();
    if (gid) {
      const list = byGen.get(gid) ?? [];
      list.push(d);
      byGen.set(gid, list);
    } else {
      ungrouped.push(d);
    }
  }

  const out: ResearchDatasetChoice[] = [];

  for (const [gid, group] of byGen) {
    const extractedRows = group.filter((d) => d.dataset_id && d.representation !== "archive");
    const archiveRows = group.filter(
      (d) => d.representation === "archive" || (!d.dataset_id && typeof d.id === "string" && d.id.startsWith("generated:")),
    );
    const primaryRow =
      extractedRows.find((d) => Boolean(d.display_name?.trim())) ??
      extractedRows.find((d) => (d.experiment_ids?.length ?? 0) > 0) ??
      extractedRows[0] ??
      group.find((d) => !!d.dataset_id) ??
      archiveRows[0] ??
      group[0];

    const primary = fromReviewDataset(primaryRow, expNameById);
    const allChoices = group.map((row) => fromReviewDataset(row, expNameById));

    const titledRow =
      group.find((d) => Boolean(d.display_name?.trim())) ??
      group.find((d) => hasExplicitUserName(d)) ??
      primaryRow;
    const title = datasetName(titledRow).title;

    const orgIds: string[] = [];
    for (const c of allChoices) {
      for (const id of c.orgIds) pushUnique(orgIds, id);
    }
    const experimentIds = Array.from(new Set(allChoices.flatMap((c) => c.experimentIds)));
    const experimentNames = Array.from(
      new Set(
        experimentIds
          .map((id) => expNameById.get(id))
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const firstNonNull = <T,>(pick: (c: ResearchDatasetChoice) => T | null): T | null => {
      for (const c of allChoices) {
        const v = pick(c);
        if (v != null) return v;
      }
      return null;
    };

    const symbols = primary.symbols ?? firstNonNull((c) => c.symbols);
    const timeframe = primary.timeframe ?? firstNonNull((c) => c.timeframe);
    const periodStart = primary.periodStart ?? firstNonNull((c) => c.periodStart);
    const periodEnd = primary.periodEnd ?? firstNonNull((c) => c.periodEnd);
    const totalImages = primary.totalImages ?? firstNonNull((c) => c.totalImages);
    const takeProfit = primary.takeProfit ?? firstNonNull((c) => c.takeProfit);
    const stopLoss = primary.stopLoss ?? firstNonNull((c) => c.stopLoss);
    const horizonBars = primary.horizonBars ?? firstNonNull((c) => c.horizonBars);
    const timespanUnit = primary.timespanUnit ?? firstNonNull((c) => c.timespanUnit);
    const timespanCount = primary.timespanCount ?? firstNonNull((c) => c.timespanCount);
    const hasExtracted = extractedRows.length > 0 || Boolean(primary.datasetId);
    const hasArchive = archiveRows.length > 0;
    const representation: ResearchDatasetChoice["representation"] =
      hasExtracted && hasArchive ? "linked" : hasExtracted ? "extracted" : "archive";
    const archiveOverviewId =
      archiveRows[0]?.id ?? primary.archiveOverviewId ?? (gid ? `generated:${gid}` : null);
    const createdAt =
      Math.max(...allChoices.map((c) => c.createdAt ?? 0)) || primary.createdAt || null;

    out.push({
      ...primary,
      title,
      subtitle: datasetSubtitle({
        symbols,
        timeframe,
        totalImages,
        periodStart,
        periodEnd,
        takeProfit,
        stopLoss,
        horizonBars,
        representation: representation === "archive" ? "archive" : "extracted",
      }),
      selectionMode: primary.datasetId ? "extracted" : "archive",
      datasetId: primary.datasetId,
      generatorRunId: gid,
      archiveOverviewId,
      orgIds,
      favorite: allChoices.some((c) => c.favorite),
      experimentIds,
      experimentNames,
      representation,
      symbols,
      timeframe,
      periodStart,
      periodEnd,
      totalImages,
      takeProfit,
      stopLoss,
      horizonBars,
      timespanUnit,
      timespanCount,
      createdAt,
      searchText: Array.from(new Set(allChoices.map((c) => c.searchText))).join(" ").trim(),
    });
  }

  for (const d of ungrouped) out.push(fromReviewDataset(d, expNameById));

  return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export function buildModelChoices(
  models: ReviewModel[],
  experiments?: ExperimentFolder[],
): ResearchModelChoice[] {
  const expNameById = new Map<string, string>();
  for (const e of experiments ?? []) {
    if (e.id && e.name) expNameById.set(e.id, e.name);
  }
  return models
    .filter((m) => !m.archived)
    .map((m) => {
      const named = modelName(m);
      const architecture = m.training?.architecture ?? null;
      const selectionMetric = m.selection_metric ?? null;
      const subtitle = [
        formatSymbols(m.symbols),
        m.timeframe ? String(m.timeframe).toUpperCase() : null,
        architecture,
        labelingTag(m.take_profit_fraction, m.stop_loss_fraction, m.horizon_bars),
        m.training_methodology === "economic" ? "economic selection" : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const expNames = (m.experiment_ids ?? []).map((id) => expNameById.get(id)).filter(Boolean);
      const searchText = [
        named.title,
        named.derived,
        m.display_name,
        m.auto_name,
        m.name,
        m.symbols,
        m.timeframe,
        architecture,
        selectionMetric,
        m.id,
        m.training_run_id,
        ...expNames,
        ...(m.tags ?? []),
        ...((m.class_labels ?? []).map((l) => l.name)),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return {
        category: "model" as const,
        key: m.id,
        title: named.title,
        subtitle,
        modelId: m.id,
        trainingRunId: m.training_run_id ?? null,
        source: m.source,
        datasetId: m.dataset_id ?? null,
        architecture,
        selectionMetric,
        trainingMethodology: m.training_methodology ?? null,
        imageDimension: m.image_dimension ?? null,
        favorite: !!m.favorite,
        archived: !!m.archived,
        symbols: m.symbols ?? null,
        timeframe: m.timeframe ?? null,
        createdAt: m.created_at ?? null,
        experimentIds: [...(m.experiment_ids ?? [])],
        experimentNames: Array.from(new Set(expNames.filter((v): v is string => Boolean(v)))),
        searchText,
        classLabels: m.class_labels ?? [],
      };
    })
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export function choiceMatchesExperiment(choice: ResearchArtifactChoice, folder: ExperimentFolder): boolean {
  const members =
    choice.category === "dataset"
      ? [...(folder.expanded_member_ids?.dataset ?? []), ...(folder.member_ids?.dataset ?? [])]
      : [...(folder.expanded_member_ids?.model ?? []), ...(folder.member_ids?.model ?? [])];
  if (choice.experimentIds.includes(folder.id)) return true;
  if (choice.category === "dataset") {
    return choice.orgIds.some((id) => members.includes(id));
  }
  return members.includes(choice.modelId) || members.includes(choice.key);
}

export function datasetInspectHref(choice: ResearchDatasetChoice): string {
  const id = choice.overviewId || choice.archiveOverviewId || choice.datasetId;
  return `/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:${id}`)}`;
}

export function datasetOriginalResearchHref(choice: ResearchDatasetChoice): string | null {
  if (choice.generatorRunId) return `/tools/generator/runs/${encodeURIComponent(choice.generatorRunId)}`;
  return null;
}

export function formatChoiceCreated(choice: ResearchArtifactChoice): string | null {
  if (choice.createdAt == null) return null;
  return formatDate(choice.createdAt, false);
}

export function technicalIdLabel(choice: ResearchArtifactChoice): string {
  if (choice.category === "dataset") {
    return choice.datasetId || choice.generatorRunId || shortId(choice.key, 10);
  }
  return shortId(choice.modelId, 10);
}

export function lookbackForChoice(choice: ResearchDatasetChoice): string | null {
  return lookbackLabel(choice.timespanUnit, choice.timespanCount);
}

export function periodForChoice(choice: ResearchDatasetChoice): string | null {
  return periodLabel(choice.periodStart, choice.periodEnd);
}
