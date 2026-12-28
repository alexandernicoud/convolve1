/**
 * Compact experiment continuity chrome for instrument config / progress / results.
 * Hidden when no experiment context exists (independent instrument use).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { reviewApi, type ExperimentFolder } from "@/lib/api";
import { cx } from "@/features/review/components/primitives";
import {
  experimentOverviewHref,
  experimentPathLabel,
  parseExperimentId,
  type AssociationStatus,
} from "./experimentInstrumentContext";

export function ExperimentContextBar({
  experimentFolderId,
  runId,
  association,
  showAssociate = false,
  className,
  pilot = true,
}: {
  /** Originating / destination folder id from URL, form, or recovered origin. */
  experimentFolderId: string | null | undefined;
  /** When set, enable membership lookup / optional associate action. */
  runId?: string | null;
  /** Confirmed association presentation; omit until known. */
  association?: AssociationStatus | null;
  /** Offer explicit associate when destination known but membership unconfirmed. */
  showAssociate?: boolean;
  className?: string;
  pilot?: boolean;
}) {
  const eid = parseExperimentId(experimentFolderId);
  const [searchParams] = useSearchParams();
  const stageParam = searchParams.get("stage")?.trim().toLowerCase() || null;
  const stageLabel =
    stageParam === "generate"
      ? "Generate"
      : stageParam === "train"
        ? "Train"
        : stageParam === "evaluate"
          ? "Evaluate"
          : stageParam === "compare"
            ? "Compare"
            : stageParam === "improve"
              ? "Improve"
              : null;
  const [folders, setFolders] = useState<ExperimentFolder[]>([]);
  const [membershipConfirmed, setMembershipConfirmed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [associatedLocal, setAssociatedLocal] = useState(false);

  useEffect(() => {
    if (!eid) return;
    let live = true;
    reviewApi
      .listExperiments()
      .then((r) => {
        if (live) setFolders((r.experiments ?? []).filter((e) => !e.archived));
      })
      .catch(() => {
        if (live) setFolders([]);
      });
    return () => {
      live = false;
    };
  }, [eid]);

  useEffect(() => {
    if (!eid || !runId) {
      setMembershipConfirmed(null);
      return;
    }
    let live = true;
    reviewApi
      .suggestExperiments([{ kind: "run", asset_id: runId }])
      .then((r) => {
        if (!live) return;
        const hit = (r.experiments ?? []).some((e) => e.id === eid);
        setMembershipConfirmed(hit);
      })
      .catch(() => {
        if (live) setMembershipConfirmed(null);
      });
    return () => {
      live = false;
    };
  }, [eid, runId, associatedLocal]);

  const folder = useMemo(() => folders.find((f) => f.id === eid) ?? null, [folders, eid]);
  const pathLabel = experimentPathLabel(folder, folders) || folder?.name || "Experiment";

  const associate = useCallback(async () => {
    if (!eid || !runId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await reviewApi.addExperimentMember(eid, { kind: "run", asset_id: runId });
      setAssociatedLocal(true);
      setMembershipConfirmed(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not associate this run");
    } finally {
      setBusy(false);
    }
  }, [eid, runId, busy]);

  if (!eid) return null;

  const overview = experimentOverviewHref(eid, pilot);
  const status: AssociationStatus | null =
    association ??
    (membershipConfirmed === true || associatedLocal
      ? { kind: "associated", folderId: eid, pathLabel }
      : membershipConfirmed === false && showAssociate
        ? { kind: "attention", folderId: eid, message: "Research completed; association requires attention." }
        : runId
          ? { kind: "url_only", folderId: eid }
          : { kind: "url_only", folderId: eid });

  const statusLine =
    status.kind === "associated"
      ? `Associated with ${status.pathLabel}`
      : status.kind === "attention"
        ? status.message
        : status.kind === "unavailable"
          ? status.message
          : status.kind === "ambiguous"
            ? "This run belongs to multiple experiments — choose a destination."
            : null;

  return (
    <div
      className={cx(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3 py-2",
        className,
      )}
      data-slot="experiment-instrument-context"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-[13px] font-medium text-[#FAFAFA]" title={pathLabel}>
            {pathLabel}
          </p>
          {folder?.guided_plan ? (
            <span className="rounded-full border border-[#A6ECC8]/35 bg-[#A6ECC8]/10 px-2 py-0.5 text-[10.5px] font-medium text-[#A6ECC8]">
              Guided{stageLabel ? ` · ${stageLabel}` : ""}
            </span>
          ) : null}
        </div>
        {statusLine ? (
          <p
            className={cx(
              "mt-0.5 text-[12px]",
              status.kind === "attention" || status.kind === "unavailable"
                ? "text-amber-200/80"
                : "text-[#FAFAFA]/55",
            )}
          >
            {statusLine}
          </p>
        ) : null}
        {error ? <p className="mt-0.5 text-[12px] text-red-300/90">{error}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {showAssociate && membershipConfirmed === false && runId ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void associate()}
            className="rounded-md border border-[#2E2E2E] px-2.5 py-1 text-[12px] text-[#FAFAFA]/85 hover:border-[#FAFAFA]/35 disabled:opacity-50"
          >
            {busy ? "Associating…" : "Associate with this experiment"}
          </button>
        ) : null}
        <Link
          to={overview}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 py-1 text-[12.5px] text-[#FAFAFA] transition hover:border-[#FAFAFA]/35"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Return to experiment overview
        </Link>
      </div>
    </div>
  );
}
