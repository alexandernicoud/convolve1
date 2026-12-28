/**
 * Explicit run→experiment association when persisted destination evidence is missing.
 * Does not invent membership; requires researcher confirmation.
 */
import { useEffect, useState } from "react";
import { reviewApi } from "@/lib/api";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { ExperimentContextBar } from "./ExperimentContextBar";
import { cx } from "@/features/review/components/primitives";

export function ExperimentAssociatePanel({
  runId,
  knownExperimentId,
  pilot = true,
  className,
}: {
  runId: string;
  /** When already known from URL/session/membership, prefer the context bar. */
  knownExperimentId?: string | null;
  pilot?: boolean;
  className?: string;
}) {
  const [suggestedId, setSuggestedId] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState(false);
  const [picked, setPicked] = useState("");
  const [lookedUp, setLookedUp] = useState(false);

  useEffect(() => {
    let live = true;
    reviewApi
      .suggestExperiments([{ kind: "run", asset_id: runId }])
      .then((r) => {
        if (!live) return;
        setAmbiguous(!!r.ambiguous);
        setSuggestedId(r.unambiguous_id);
        setLookedUp(true);
      })
      .catch(() => {
        if (live) setLookedUp(true);
      });
    return () => {
      live = false;
    };
  }, [runId]);

  const effective = knownExperimentId || suggestedId || picked || null;

  if (effective) {
    return (
      <ExperimentContextBar
        experimentFolderId={effective}
        runId={runId}
        showAssociate={!suggestedId || suggestedId !== effective}
        pilot={pilot}
        className={className}
      />
    );
  }

  if (!lookedUp) return null;

  return (
    <div
      className={cx(
        "flex flex-col gap-2 rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3 py-2.5 sm:flex-row sm:items-end",
        className,
      )}
      data-slot="experiment-associate-panel"
    >
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-[#FAFAFA]">No originating experiment recorded</p>
        <p className="mt-0.5 text-[12px] text-[#FAFAFA]/55">
          {ambiguous
            ? "This run appears in multiple folders. Choose the intended destination to associate it."
            : "Associate this completed run with an experiment if it was started from one. Scientific results are unchanged."}
        </p>
        <div className="mt-2">
          <ExperimentSelector value={picked} onChange={setPicked} label="Associate with experiment" />
        </div>
      </div>
    </div>
  );
}
