/**
 * Visible soft-failure for optional experiment organisation (U7).
 * Computation success is independent; membership can be retried without re-running.
 */
import { useState } from "react";
import { reviewApi, type ExperimentAssignmentOutcome } from "@/lib/api";

export function AssociationNotice({
  runId,
  assignment,
  onResolved,
}: {
  runId: string;
  assignment: ExperimentAssignmentOutcome | null | undefined;
  onResolved?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!assignment || assignment.status !== "failed" || !assignment.intended_folder_id || done) {
    return null;
  }

  const retry = async () => {
    if (!assignment.intended_folder_id || busy) return;
    setBusy(true);
    setError(null);
    try {
      await reviewApi.addExperimentMember(assignment.intended_folder_id, {
        kind: "run",
        asset_id: runId,
      });
      setDone(true);
      onResolved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not complete organisation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-3 py-2.5 text-[12.5px] text-white/75"
      role="status"
    >
      <p className="font-medium text-white/90">Computation completed; organisation incomplete</p>
      <p className="mt-1 text-white/55">
        {assignment.message ||
          "The run is available. The intended research destination could not be linked."}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void retry()}
          className="rounded-md border border-white/20 px-2.5 py-1 text-[12px] text-white/85 hover:border-white/35 disabled:opacity-50"
        >
          {busy ? "Retrying…" : "Retry organisation"}
        </button>
        {error ? <span className="text-red-300/90">{error}</span> : null}
      </div>
    </div>
  );
}
