/**
 * Evidence-supported observation beside a recorded result.
 * Not a permanent footer and not a quality score.
 */
import { useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { inspectsRecordedResult, researchDestination } from "./continuity";
import { readStoredContext, subscribeWorkflowStorage, workflowStorageRevision, writeStoredContext } from "./persistence";
import { useWorkflow } from "./snapshot";
import type { ResearchAssetId } from "./types";
import type { ScientificObservation } from "./evidence";

function here(to: string, pathname: string, search: string): boolean {
  const query = to.indexOf("?");
  const path = query >= 0 ? to.slice(0, query) : to;
  const suffix = query >= 0 ? to.slice(query) : "";
  return path === pathname && (suffix === "" || suffix === search);
}

/** Compact observation beside the evidence it interprets. */
export function ResultObservation({ observation }: { observation: ScientificObservation | null }) {
  const { pathname, search } = useLocation();
  if (!observation) return null;
  return (
    <div className="min-w-0 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-3">
      <p className="text-[13px] leading-5 text-[#FAFAFA]">{observation.headline}</p>
      <p className="mt-1 text-[12px] leading-5 text-[#FAFAFA]/70">{observation.interpretation}</p>
      {observation.limitation ? <p className="mt-1 text-[12px] leading-5 text-[#FAFAFA]/55">{observation.limitation}</p> : null}
      <p className="mt-1 text-[12px] leading-5 text-[#FAFAFA]/55">
        {observation.scope}
        {observation.checkpoint ? ` · ${observation.checkpoint}` : ""}
      </p>
      {observation.evidence.length ? (
        <p className="mt-1 text-[11px] leading-5 text-[#FAFAFA]/55">
          {observation.evidence.map((item) => `${item.label} ${item.value}`).join(" · ")}
        </p>
      ) : null}
      {observation.action && !here(observation.action.to, pathname, search) ? (
        <Link to={observation.action.to} className="mt-2 inline-flex min-h-11 items-center text-[13px] text-[#FAFAFA] underline underline-offset-2">
          {observation.action.label}
        </Link>
      ) : null}
    </div>
  );
}

/** Explicit adoption when inspecting a recorded result that is not the selected research. */
export function UseAsCurrentResearch({ asset, experimentId }: { asset: ResearchAssetId; experimentId?: string | null }) {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const storageRevision = useSyncExternalStore(subscribeWorkflowStorage, workflowStorageRevision, workflowStorageRevision);
  const workflow = useWorkflow();
  if (!user?.id || !inspectsRecordedResult(pathname, search)) return null;
  const stored = readStoredContext(user.id);
  void storageRevision;
  if (stored?.asset && stored.asset.kind === asset.kind && stored.asset.id === asset.id) return null;
  return (
    <button
      type="button"
      className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#2E2E2E] px-4 text-[13px] text-[#FAFAFA]"
      onClick={() => writeStoredContext(user.id, {
        asset,
        experimentId: experimentId ?? workflow.context.experimentId,
        destination: researchDestination(pathname, search),
        selectedAt: Date.now(),
      })}
    >
      Use as current research
    </button>
  );
}
