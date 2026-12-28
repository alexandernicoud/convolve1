/**
 * Experiment Laboratory foundational entity and comparison vocabulary (E0).
 * These types describe contracts for E1–E3; they do not invent metrics.
 */

/** Distinguishes logical research from storage and computation artefacts. */
export type LaboratoryEntityKind =
  | "logical_dataset"
  | "logical_model"
  | "storage_representation"
  | "computation_run"
  | "retained_checkpoint"
  | "evaluation"
  | "experiment_folder"
  | "deployment";

export type StorageRepresentationKind = "archive" | "extracted" | "model_file" | "unknown";

export type EvaluationKind =
  | "statistical_validation"
  | "economic_validation"
  | "backtest"
  | "analysis"
  | "unknown";

/**
 * Whether two evaluations may be treated as controlled scientific evidence.
 * Descriptive ≠ controlled; unknown ≠ compatible.
 */
export type ComparabilityClass =
  | "directly_comparable"
  | "descriptive_with_differences"
  | "incompatible"
  | "unknown_insufficient_metadata";

export type ProvenanceConfidence = "recorded" | "recovered" | "missing";

export type MembershipRelation =
  /** Explicit ExperimentMember row (or durable org id stored as member). */
  | "direct"
  /** Soft expansion already applied by overview_payload (e.g. model via training run). */
  | "expanded"
  /** Linked only through overview edges / run.links — not a folder member. */
  | "lineage_related";

export type DataSplitRole =
  | "training"
  | "internal_validation"
  | "external_validation"
  | "optimisation"
  | "historical_backtest"
  | "held_out_test"
  | "live_inference"
  | "unknown";
