/**
 * Actionable recovery notice for `409 operation_payload_mismatch` conflicts.
 * Retires the stale operation ID and lets the user start their intended computation
 * with a fresh operation ID, or inspect the earlier run — never trapping the user.
 */
import { Link } from "react-router-dom";
import type { OperationConflictState } from "./operationIdentity";

export function OperationConflictNotice({
  conflict,
  existingRunHref,
  onRetryFresh,
  onDismiss,
  busy = false,
}: {
  conflict: OperationConflictState | null;
  existingRunHref?: string | null;
  onRetryFresh: () => void;
  onDismiss?: () => void;
  busy?: boolean;
}) {
  if (!conflict) return null;

  return (
    <div
      className="rounded-xl border border-amber-300/30 bg-[#141414] px-4 py-3 text-[13px] text-[#FAFAFA]/85"
      role="alert"
      data-slot="operation-conflict-recovery"
    >
      <p className="font-medium text-[#FAFAFA]">Settings changed since the previous submission</p>
      <p className="mt-1 leading-relaxed text-[#FAFAFA]/65">
        {conflict.message} Inspect the earlier run if you want to check its status, or start this configuration intentionally as a new run.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onRetryFresh}
          className="rounded-md bg-[#FAFAFA] px-3 py-1.5 text-[12.5px] font-semibold text-[#050505] transition hover:bg-white disabled:opacity-50"
        >
          {busy ? "Starting…" : "Start as new run"}
        </button>
        {existingRunHref ? (
          <Link
            to={existingRunHref}
            className="rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-1.5 text-[12.5px] text-[#FAFAFA]/85 transition hover:border-[#FAFAFA]/35 hover:text-[#FAFAFA]"
          >
            Inspect existing run
          </Link>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md px-2.5 py-1.5 text-[12.5px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}
