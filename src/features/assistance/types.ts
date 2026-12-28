/**
 * Page context for the assistance layer. Tools fill this from state they already have.
 * The drawer does not fetch, poll, or score anything itself.
 */

import type { AssistantContextRef } from "@/lib/api";

export type AssistanceTool = "trainer" | "generator" | "analysis" | "backtester" | "labeling" | "improve" | "review" | "deploy";

export type AssistancePage = "configuration" | "live" | "completed" | "other";

export type AssistanceTopic = {
  id: string;
  title: string;
  body: string;
  more?: string;
  use?: string;
  misconception?: string;
  links?: { label: string; to: string }[];
};

export type AssistanceAction = {
  label: string;
  to?: string;
  onSelect?: () => void;
};

export type AssistanceSeverity = "problem" | "warning" | "info" | "ok";

/** A recorded check, finding, or status. Not a generated conclusion. */
export type AssistanceFinding = {
  id: string;
  title: string;
  severity: AssistanceSeverity;
  /** Existing evidence label, when the source finding has one. */
  evidence?: string | null;
  detail: string;
  why?: string;
  measured?: { label: string; value: string }[];
  action?: AssistanceAction;
  /** Source id for a Model Health finding, so the drawer can show its recorded picture. */
  healthId?: string;
};

export type AssistanceChange = {
  parameter: string;
  current: string;
  proposed: string;
};

/** A hypothesis already produced by Improve. Exact rows only when the preset names them. */
export type AssistanceRecommendation = {
  id: string;
  hypothesis: string;
  findingTitle: string;
  findingDetail?: string;
  changes: AssistanceChange[];
  unchanged: { label: string; value: string }[];
  note?: string;
  limitation: string;
  /** True when the preset does not name an exact configuration. */
  directionOnly: boolean;
  prepare?: AssistanceAction;
};

export type AssistanceContext = {
  tool: AssistanceTool;
  page: AssistancePage;
  title: string;
  subtitle?: string;
  notice?: string;
  topics: AssistanceTopic[];
  findings: AssistanceFinding[];
  /** Passed checks, collapsed so they do not look like new findings. */
  passed?: AssistanceFinding[];
  recommendations: AssistanceRecommendation[];
  /** Authoritative typed reference for A2 context-aware assistant retrieval. */
  researchRef?: AssistantContextRef;
};
