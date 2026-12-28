/**
 * Organisation identity for datasets.
 *
 * Extracted folders use their registered dataset_id.
 * Archive-only generator outputs use the generator run id (never the synthetic
 * overview key `generated:<runId>`, which is unsafe for persistence validators).
 */
import type { ReviewDataset } from "@/lib/api";

/** Durable id used for favorites / labels / experiment membership (kind=dataset). */
export function datasetOrganizationId(d: Pick<ReviewDataset, "dataset_id" | "generator_run_id" | "id" | "representation">): string | null {
  const extracted = d.dataset_id?.trim();
  if (extracted) return extracted;
  const gid = d.generator_run_id?.trim();
  if (gid) return gid;
  const raw = d.id?.trim();
  if (raw?.startsWith("generated:")) {
    const fromKey = raw.slice("generated:".length).trim();
    return fromKey || null;
  }
  return raw || null;
}

/** API path segment for PATCH /api/datasets/{id}/label — may use generated: for archives. */
export function datasetLabelApiId(d: Pick<ReviewDataset, "dataset_id" | "generator_run_id" | "id" | "representation">): string | null {
  const extracted = d.dataset_id?.trim();
  if (extracted) return extracted;
  const gid = d.generator_run_id?.trim();
  if (gid) return `generated:${gid}`;
  const raw = d.id?.trim();
  if (raw?.startsWith("generated:")) return raw;
  return null;
}

export function canOrganizeDataset(d: Pick<ReviewDataset, "dataset_id" | "generator_run_id" | "id" | "representation">): boolean {
  return datasetOrganizationId(d) != null;
}

/** Trainer continuation for a training chart dataset (archive or extracted). */
export function trainOnDatasetHref(d: Pick<ReviewDataset, "dataset_id" | "generator_run_id" | "kind" | "representation">): string | null {
  if (d.kind === "test") return null;
  if (d.dataset_id) return `/tools/trainer?datasetId=${encodeURIComponent(d.dataset_id)}&new=1`;
  if (d.generator_run_id) return `/tools/trainer?generatorRun=${encodeURIComponent(d.generator_run_id)}&new=1`;
  return null;
}
