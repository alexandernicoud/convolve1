/**
 * Map a research-library model choice onto an InternalModel used by instrument APIs.
 * Prefer explicit model_id / training_run_id match; never invent identity from names.
 */
import type { InternalModel } from "@/lib/api";
import type { ResearchModelChoice } from "./artifactIdentity";

export function resolveInternalModel(
  models: InternalModel[],
  choice: Pick<ResearchModelChoice, "modelId" | "trainingRunId">,
): InternalModel | null {
  const byId = models.find((m) => m.model_id === choice.modelId);
  if (byId) return byId;
  if (choice.trainingRunId) {
    const byRun = models.find(
      (m) => m.kind === "trained" && (m.training_run_id === choice.trainingRunId || m.model_id === choice.trainingRunId),
    );
    if (byRun) return byRun;
  }
  return null;
}

/** Analysis / transfer URL key: trained:<runId> or uploaded:<modelId>. */
export function analysisModelParam(m: InternalModel): string {
  if (m.kind === "trained") return `trained:${m.training_run_id ?? m.model_id}`;
  return `uploaded:${m.model_id}`;
}

/** Backtester library select value: kind:model_id. */
export function backtesterModelSelectValue(m: InternalModel): string {
  return `${m.kind}:${m.model_id}`;
}
