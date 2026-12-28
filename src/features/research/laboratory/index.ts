export type {
  ComparabilityClass,
  DataSplitRole,
  EvaluationKind,
  LaboratoryEntityKind,
  MembershipRelation,
  ProvenanceConfidence,
  StorageRepresentationKind,
} from "./types";

export {
  buildLogicalDatasets,
  buildLogicalModels,
  edgeConfidence,
  type DatasetRepresentationRef,
  type LogicalDataset,
  type LogicalModel,
} from "./logicalIdentity";

export {
  resolveExperimentResearch,
  type ExperimentResearchScope,
  type ScopedDataset,
  type ScopedModel,
  type ScopedRun,
} from "./experimentScope";

export {
  EVALUATION_SELECTION_RULES,
  assessBacktestComparison,
  assessModelComparison,
  type ComparisonEligibility,
} from "./comparisonEligibility";

export { METRICS_CATALOG, metricsByDomain, type MetricAvailability, type MetricCatalogEntry } from "./metricsCatalog";

export {
  buildFolderForest,
  collectScopeFolderIds,
  displayCounts,
  folderPathLabel,
  type FolderTreeNode,
} from "./folderHierarchy";

export {
  buildExperimentAnalytics,
  comparabilityLabel,
  formatFraction,
  formatMetricValue,
  formatPct,
  selectedBacktest,
  type BacktestEvaluation,
  type DevelopmentLink,
  type ExperimentAnalytics,
  type ExperimentFinding,
  type MetricRef,
  type ModelMatrixRow,
  type ScopeMode,
} from "./experimentAnalytics";

export {
  MAX_COMPARE_MODELS,
  assessSubjectsEligibility,
  backtestComparisonFromSubjects,
  buildComparisonFindings,
  buildConfigDiff,
  buildSubjects,
  modelComparisonFromSubjects,
  summarizeFolderGroup,
  type ComparisonSubject,
  type ConfigDiffRow,
  type GroupSummary,
  type SavedComparisonPayload,
} from "./experimentComparison";

export {
  folderHasChildFolders,
  folderHasDirectMembers,
  maturityLabel,
  recommendExperimentActions,
  resolveExperimentMaturity,
  type ExperimentActionKind,
  type ExperimentMaturity,
  type ExperimentPlanHints,
  type ExperimentRecommendedAction,
} from "./experimentMaturity";

export {
  experimentOverviewHref,
  experimentPathLabel,
  parseExperimentId,
  readExperimentSearch,
  recalledRunExperimentOrigin,
  rememberRunExperimentOrigin,
  resolveInstrumentExperimentId,
  withExperimentDestination,
  type AssociationStatus,
  type ExperimentInstrumentContext,
} from "./experimentInstrumentContext";

export { ExperimentContextBar } from "./ExperimentContextBar";
export { ExperimentAssociatePanel } from "./ExperimentAssociatePanel";
export {
  GUIDED_PLAN_TEMPLATES,
  resolveGuidedPlan,
  type GuidedAction,
  type GuidedStageEvidence,
  type GuidedStageResolution,
  type GuidedStageStatus,
  type GuidedTemplateMeta,
  type ResolvedActiveDataset,
  type ResolvedActiveModel,
  type ResolvedGuidedPlan,
} from "./guidedPlan";
