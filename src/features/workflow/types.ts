/**
 * Shared research-workflow contracts.
 * A stage the user is looking at and an artifact that exists are separate facts.
 * There is no single completion score.
 */
import type { ScientificObservation } from "./evidence";

export type WorkflowStage = "define" | "generate" | "train" | "analyse" | "evaluate" | "deploy";

/** Improve is an iterative branch. It is never a required stage. */
export type WorkflowInstrument = WorkflowStage | "improve" | "overview" | "search" | "fleet";

export type AssetKind = "dataset" | "model" | "run" | "bot";

export type ResearchAssetId = {
  kind: AssetKind;
  id: string;
};

/** How the resolver chose the context. A suggestion is not a saved selection. */
export type ContextSelection = "explicit" | "route" | "suggestion" | "none";

export type ArtifactState = "none" | "running" | "completed" | "attention" | "interrupted" | "unknown";

export type StageAvailability = "available" | "unavailable" | "optional";

export type LineageQuality = "recorded" | "recovered" | "none";

export type StageView = {
  stage: WorkflowStage;
  /** The open route is this instrument. */
  workspace: boolean;
  artifact: ArtifactState;
  availability: StageAvailability;
  lineage: LineageQuality;
};

export type ActionKind = "configure" | "available" | "continuation" | "evidence";

export type WorkflowAction = {
  id: string;
  kind: ActionKind;
  label: string;
  to: string;
  stage: WorkflowStage | "improve";
  asset?: ResearchAssetId;
  limitation?: string | null;
};

/** What the current page knows. Cleared when that page unmounts. Not persisted. */
export type PageRegistration = {
  instrument: WorkflowInstrument;
  /** Dataset or model the form is using. Not saved as the research context. */
  formAsset: ResearchAssetId | null;
  /** The form cannot proceed. Takes priority over historical continuation. */
  requirement: { label: string; to?: string } | null;
  /** A finding the page already computed. Never invented by the resolver. */
  evidence: { label: string; to: string; limitation?: string } | null;
  /** One evidence-supported observation. It does not replace the continuation. */
  observation?: ScientificObservation | null;
};

export type FocusKey = {
  source: Exclude<ContextSelection, "none">;
  kind: "live" | "lineage" | "run" | "dataset" | "model";
  id: string;
} | null;

export type ResolvedContext = {
  selection: ContextSelection;
  asset: ResearchAssetId | null;
  experimentId: string | null;
  /** Assigned only when the asset's own experiment_ids say so. */
  membership: "assigned" | "unassigned" | "unknown";
  experimentName: string | null;
  title: string | null;
  lineage: LineageQuality;
};

export type ResolvedWorkflow = {
  accountId: string | null;
  active: boolean;
  instrument: WorkflowInstrument | null;
  context: ResolvedContext;
  stages: StageView[];
  improve: { workspace: boolean; availability: StageAvailability };
  actions: WorkflowAction[];
  primary: WorkflowAction | null;
  limitations: string[];
  focus: FocusKey;
  overview: "ready" | "loading" | "unavailable";
  /** Another live job exists and was not applied to this context. */
  unrelatedRunId: string | null;
  /** The stored id is not in this account's overview. The provider clears it. */
  dropStored: boolean;
  /** The open page's evidence-supported observation. Absent when none is supported. */
  observation: ScientificObservation | null;
};

export type StoredContext = {
  asset: ResearchAssetId | null;
  experimentId: string | null;
  /** Validated research route. Preview fixtures and external URLs are never stored. */
  destination: string | null;
  /** When the user opened this asset. Not a computation timestamp. */
  selectedAt: number | null;
};
