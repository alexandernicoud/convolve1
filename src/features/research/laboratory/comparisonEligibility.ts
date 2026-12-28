/**
 * Scientific comparison eligibility contracts (E0).
 * Extends Search Hub compare.ts ideas into an explicit classification vocabulary.
 */
import type { ReviewModel, ReviewRun } from "@/lib/api";
import { compareBacktests, compareModels, type Comparison } from "@/features/review/lib/compare";
import type { ComparabilityClass } from "./types";

export type ComparisonEligibility = {
  classification: ComparabilityClass;
  /** True only for directly_comparable. */
  comparable: boolean;
  warnings: { field: string; message: string; values: string[] }[];
  /** Underlying Search Hub comparison when applicable. */
  comparison: Comparison | null;
};

function classifyFromComparison(c: Comparison): ComparabilityClass {
  if (c.comparable && c.warnings.length === 0) return "directly_comparable";
  if (c.comparable) return "descriptive_with_differences";
  const missing = c.warnings.some(
    (w) => /unknown|missing|insufficient|no recorded/i.test(w.message) || w.field === "Results",
  );
  if (missing && c.warnings.every((w) => w.field === "Results" || w.field === "Sample")) {
    return "unknown_insufficient_metadata";
  }
  return "incompatible";
}

/** Model-level statistical comparison using recorded validation metrics and setup. */
export function assessModelComparison(models: ReviewModel[]): ComparisonEligibility {
  if (models.length < 2) {
    return {
      classification: "unknown_insufficient_metadata",
      comparable: false,
      warnings: [{ field: "Count", message: "At least two models are required.", values: [] }],
      comparison: null,
    };
  }
  const comparison = compareModels(models);
  const classification = classifyFromComparison(comparison);
  return {
    classification,
    comparable: classification === "directly_comparable",
    warnings: comparison.warnings,
    comparison,
  };
}

/** Backtest comparison; never treats methodology mixes as directly comparable. */
export function assessBacktestComparison(
  runs: ReviewRun[],
  modelTitle: (id?: string | null) => string,
): ComparisonEligibility {
  if (runs.length < 2) {
    return {
      classification: "unknown_insufficient_metadata",
      comparable: false,
      warnings: [{ field: "Count", message: "At least two backtests are required.", values: [] }],
      comparison: null,
    };
  }
  const comparison = compareBacktests(runs, modelTitle);
  const classification = classifyFromComparison(comparison);
  return {
    classification,
    comparable: classification === "directly_comparable",
    warnings: comparison.warnings,
    comparison,
  };
}

/**
 * Documented selection rules for later phases — not executed as an overall score.
 * Callers must keep every metric tied to its evaluation id.
 */
export const EVALUATION_SELECTION_RULES = {
  noSilentBestReturn: "Do not assign a model its highest-return backtest as canonical performance without explicit user selection.",
  preserveNegatives: "Unsuccessful and negative evaluations remain listed.",
  filterByCohort: "Comparable cohorts are defined by assess* classification, not by experiment membership.",
  aggregateOnlyWhenDirect: "Aggregate statistics only within directly_comparable sets.",
} as const;
