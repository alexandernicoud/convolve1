/**
 * Ambiguous submission presentation (U7 / U7-R). Never auto-resubmits.
 * Subscribes to durable operation updates and offers explicit safe clearing
 * once the server confirms no run or charge exists for an unresolved operation.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { recoverResearchOperationDispatch, reconcileResearchOperation } from "@/lib/api";
import {
  markOperationOutcome,
  openOperationForTool,
  OPERATION_CHANGE_EVENT,
  type ReconcileResult,
  type ResearchOperation,
} from "@/features/reliability/operationIdentity";
import { clearStaleToolOperations } from "@/state/creditsStore";
import { getSessionUserId } from "@/session/lifecycle";

function accountingLabel(state: string | null | undefined, charged: boolean, refunded?: boolean): string | null {
  if (state === "refunded" || refunded) return "Credits for this operation were refunded on the ledger.";
  if (state === "compensation_pending") {
    return "A charge exists and a policy refund may still be pending. Do not assume a refund until the ledger confirms it.";
  }
  if (state === "charged" || charged) return "A charge is recorded for this operation.";
  if (state === "uncharged") return "No charge is recorded for this operation.";
  return null;
}

function dispatchLabel(state: string | null | undefined): string | null {
  switch (state) {
    case "awaiting_dispatch":
      return "Registered and waiting for a worker.";
    case "dispatch_requested":
      return "Dispatch was requested; worker acceptance is not confirmed.";
    case "registered_undispatched":
      return "Registered, but durable enqueue is not confirmed.";
    case "running":
    case "worker_accepted_or_running":
      return "Execution appears to have begun.";
    case "terminal":
      return "The computation has a terminal recorded status.";
    case "dispatch_failure_confirmed":
      return "Dispatch failure was confirmed for the original run.";
    default:
      return null;
  }
}

export function SubmissionUncertainty({
  tool,
  resultsPath,
}: {
  tool: string;
  resultsPath?: (runId: string) => string;
}) {
  const navigate = useNavigate();
  const accountId = getSessionUserId();
  const [open, setOpen] = useState<ResearchOperation | null>(() => openOperationForTool(accountId, tool));
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [result, setResult] = useState<ReconcileResult | null>(null);
  const [settledRunId, setSettledRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => setOpen(openOperationForTool(accountId, tool));
    sync();
    if (typeof window === "undefined") return;
    window.addEventListener(OPERATION_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(OPERATION_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [accountId, tool]);

  const hasOpen = Boolean(
    open && (open.outcome === "ambiguous" || open.outcome === "pending" || open.outcome === "unresolved"),
  );
  if (!hasOpen && !settledRunId) {
    return null;
  }

  const inspect = async () => {
    if (!accountId || !open || busy) return;
    setBusy(true);
    setError(null);
    setRecoveryNote(null);
    try {
      const res = await reconcileResearchOperation(open.operationId);
      setResult(res);
      if (res.outcome === "accepted" && res.run_id) {
        setSettledRunId(res.run_id);
        markOperationOutcome(accountId, open.operationId, "accepted", {
          runId: res.run_id,
          route: res.route ?? null,
        });
      } else if (res.outcome === "unresolved") {
        markOperationOutcome(accountId, open.operationId, "unresolved");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not inspect the submission");
    } finally {
      setBusy(false);
    }
  };

  const recover = async () => {
    if (!accountId || !open || recovering || !result?.recovery_eligible) return;
    setRecovering(true);
    setError(null);
    try {
      const res = await recoverResearchOperationDispatch(open.operationId);
      setResult(res.operation);
      setRecoveryNote(res.recovery.message || "Original run recovery was requested.");
      if (res.operation.run_id) {
        setSettledRunId(res.operation.run_id);
        markOperationOutcome(accountId, open.operationId, "accepted", {
          runId: res.operation.run_id,
          route: res.operation.route ?? null,
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Safe recovery is not available");
    } finally {
      setRecovering(false);
    }
  };

  const clearUnresolved = () => {
    clearStaleToolOperations(tool);
    setResult(null);
    setSettledRunId(null);
    setError(null);
    setRecoveryNote(null);
  };

  const targetRunId = result?.run_id || settledRunId || open?.runId || null;

  const reconnect = () => {
    if (!targetRunId) return;
    if (resultsPath) navigate(resultsPath(targetRunId));
    else if (result?.route) navigate(result.route);
  };

  const acct = accountingLabel(result?.accounting_state, Boolean(result?.charged), result?.refunded);
  const disp = dispatchLabel(result?.dispatch_state);
  const canClearFresh = Boolean(
    hasOpen &&
      ((result?.outcome === "unresolved" && !result.charged) ||
        result?.outcome === "invalid" ||
        open?.outcome === "unresolved"),
  );

  return (
    <div
      className="rounded-lg border border-amber-300/30 bg-amber-300/[0.07] px-3 py-2.5 text-[12.5px] text-white/75"
      role="status"
      data-help="submission-uncertainty"
    >
      <p className="font-medium text-white/90">
        {settledRunId && !hasOpen
          ? "Earlier run found on the server"
          : result?.outcome === "unresolved"
            ? "Previous submission could not be confirmed"
            : "Checking previous submission status"}
      </p>
      <p className="mt-1 text-white/55">
        {settledRunId && !hasOpen
          ? "The earlier submission is recorded on the server. Open it to check progress, or dismiss this notice if you intend to start a separate new run."
          : result?.outcome === "unresolved"
            ? "No active run was confirmed for the previous attempt. Review the status details below before choosing whether to start a new run."
            : "An earlier submission attempt may still be processing or require status verification. Check status before starting a new run; checking status is read-only."}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {hasOpen ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void inspect()}
            className="rounded-md border border-white/20 px-2.5 py-1 text-[12px] text-white/85 hover:border-white/35 disabled:opacity-50"
          >
            {busy ? "Checking…" : "Check submission status"}
          </button>
        ) : null}
        {targetRunId && (resultsPath || result?.route) ? (
          <button
            type="button"
            onClick={reconnect}
            className="rounded-md bg-[#FAFAFA] px-2.5 py-1 text-[12px] font-medium text-[#050505] transition hover:bg-white"
          >
            Inspect existing run
          </button>
        ) : null}
        {result?.recovery_eligible ? (
          <button
            type="button"
            disabled={recovering}
            onClick={() => void recover()}
            className="rounded-md border border-white/20 px-2.5 py-1 text-[12px] text-white/85 hover:border-white/35 disabled:opacity-50"
          >
            {recovering ? "Resuming…" : "Resume existing run"}
          </button>
        ) : null}
        {canClearFresh ? (
          <button
            type="button"
            onClick={clearUnresolved}
            className="rounded-md border border-white/20 px-2.5 py-1 text-[12px] text-white/85 hover:border-white/35"
          >
            Allow new run
          </button>
        ) : null}
        {settledRunId && !hasOpen ? (
          <button
            type="button"
            onClick={() => {
              setSettledRunId(null);
              setResult(null);
            }}
            className="rounded-md px-2 py-1 text-[12px] text-white/55 hover:text-white/85"
          >
            Dismiss
          </button>
        ) : null}
      </div>
      {result ? <p className="mt-2 text-white/50">{result.message}</p> : null}
      {disp ? <p className="mt-1 text-white/45">{disp}</p> : null}
      {acct ? <p className="mt-1 text-white/45">{acct}</p> : null}
      {result?.uncertainty ? <p className="mt-1 text-white/45">{result.uncertainty}</p> : null}
      {result?.accounting_state === "compensation_pending" ? (
        <p className="mt-1 text-white/45">Contact support if the ledger does not settle; do not start again.</p>
      ) : null}
      {recoveryNote ? <p className="mt-2 text-white/50">{recoveryNote}</p> : null}
      {error ? <p className="mt-2 text-red-300/90">{error}</p> : null}
    </div>
  );
}
