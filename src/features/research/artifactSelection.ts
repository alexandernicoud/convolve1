/**
 * Shared research artifact selection.
 *
 * Priority, never inverted:
 * 1. Explicitly selected artifact
 * 2. Directly related artifacts through stored metadata and lineage
 * 3. Compatible artifacts within the current experiment
 * 4. Remaining compatible library artifacts
 *
 * Automatic selection happens only when a tier has exactly one unambiguous match.
 * An established selection is never replaced by a later asynchronous load.
 */
import type { DatasetListItem, InternalModel, ReviewDataset, ReviewModel } from "@/lib/api";

export type SelectionSource = "explicit" | "related" | "experiment" | "library";

export type SelectionPick<T> = { item: T; source: SelectionSource };

export function unambiguousOne<T>(items: readonly T[]): T | null {
  return items.length === 1 ? items[0]! : null;
}

export function pickBySelectionPriority<T>(args: {
  explicit?: T | null;
  related?: readonly T[];
  experiment?: readonly T[];
  library?: readonly T[];
}): SelectionPick<T> | null {
  if (args.explicit) return { item: args.explicit, source: "explicit" };
  const related = unambiguousOne(args.related ?? []);
  if (related) return { item: related, source: "related" };
  const experiment = unambiguousOne(args.experiment ?? []);
  if (experiment) return { item: experiment, source: "experiment" };
  const library = unambiguousOne(args.library ?? []);
  if (library) return { item: library, source: "library" };
  return null;
}

function tokenSet(value: string | null | undefined): Set<string> {
  return new Set(
    String(value || "")
      .split(/[,\s]+/)
      .map((part) => part.trim().toUpperCase())
      .filter(Boolean),
  );
}

export function symbolsOverlap(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = tokenSet(a);
  const right = tokenSet(b);
  if (!left.size || !right.size) return false;
  for (const token of left) if (right.has(token)) return true;
  return false;
}

export function timeframesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return String(a).toLowerCase() === String(b).toLowerCase();
}

export function modelCompatibleWithDataset(
  model: Pick<InternalModel, "symbols" | "timeframe" | "horizon_bars" | "take_profit_fraction" | "stop_loss_fraction">,
  dataset: Pick<DatasetListItem, "symbols" | "timeframe" | "horizon_bars" | "take_profit_fraction" | "stop_loss_fraction">,
): boolean {
  if (!symbolsOverlap(model.symbols, dataset.symbols)) return false;
  if (!timeframesMatch(model.timeframe, dataset.timeframe)) return false;
  if (model.horizon_bars != null && dataset.horizon_bars != null && model.horizon_bars !== dataset.horizon_bars) return false;
  if (
    model.take_profit_fraction != null &&
    dataset.take_profit_fraction != null &&
    Math.abs(model.take_profit_fraction - dataset.take_profit_fraction) > 1e-9
  ) {
    return false;
  }
  if (
    model.stop_loss_fraction != null &&
    dataset.stop_loss_fraction != null &&
    Math.abs(model.stop_loss_fraction - dataset.stop_loss_fraction) > 1e-9
  ) {
    return false;
  }
  return true;
}

export function modelIds(model: Pick<InternalModel, "model_id" | "training_run_id">): string[] {
  return [model.model_id, model.training_run_id].filter((id): id is string => Boolean(id));
}

export function datasetRelatedToModel(
  dataset: Pick<ReviewDataset, "model_id" | "training_run_id" | "used_by_training_runs" | "dataset_id">,
  model: Pick<InternalModel, "model_id" | "training_run_id" | "dataset_id">,
): boolean {
  const ids = new Set(modelIds(model));
  if (dataset.model_id && ids.has(dataset.model_id)) return true;
  if (dataset.training_run_id && ids.has(dataset.training_run_id)) return true;
  if (model.dataset_id && dataset.dataset_id === model.dataset_id) return true;
  if (dataset.used_by_training_runs?.some((id) => ids.has(id))) return true;
  return false;
}

export function findInternalModel(
  models: readonly InternalModel[],
  raw: string | null | undefined,
): InternalModel | null {
  if (!raw) return null;
  const value = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  return (
    models.find((m) => m.model_id === value || m.training_run_id === value || m.model_id === raw || m.training_run_id === raw) ??
    null
  );
}

export function experimentMemberModels(
  models: readonly InternalModel[],
  overviewModels: readonly ReviewModel[] | undefined,
  experimentId: string | null | undefined,
): InternalModel[] {
  if (!experimentId) return [];
  const memberIds = new Set(
    (overviewModels ?? [])
      .filter((m) => (m.experiment_ids ?? []).includes(experimentId))
      .flatMap((m) => [m.id, m.training_run_id].filter(Boolean) as string[]),
  );
  return models.filter((m) => memberIds.has(m.model_id) || (m.training_run_id != null && memberIds.has(m.training_run_id)));
}

export function experimentMemberDatasets(
  datasets: readonly DatasetListItem[],
  experimentId: string | null | undefined,
  kind?: DatasetListItem["kind"],
): DatasetListItem[] {
  if (!experimentId) return [];
  return datasets.filter(
    (d) => (d.experiment_ids ?? []).includes(experimentId) && (!kind || d.kind === kind) && !d.archived,
  );
}
