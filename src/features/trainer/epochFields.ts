/**
 * Read a dynamic metric key from a TrainingEpoch without unsafe structural casts.
 * Selection criteria and chart series keys are runtime strings; Reflect.get preserves
 * the recorded value (including null / missing) without inventing zeros.
 */
import type { TrainingEpoch } from "@/lib/api";

export function epochField(row: TrainingEpoch, key: string): unknown {
  return Reflect.get(row, key);
}

export function epochNumber(row: TrainingEpoch, key: string): number | null {
  const v = epochField(row, key);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
