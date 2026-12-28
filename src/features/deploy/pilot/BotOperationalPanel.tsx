import { useCallback, useEffect, useState } from "react";
import { botsApi, type BotOperationsStatus } from "@/lib/api";
import { workspaceSurface } from "@/features/workspace/layout";

const CONDITION_META: Record<string, { label: string; tone: string }> = {
  healthy: { label: "Healthy", tone: "border-[#2E2E2E] text-[#A6ECC8]" },
  waiting_market_data: { label: "Waiting for market data", tone: "border-[#2E2E2E] text-[#FAFAFA]/80" },
  waiting_capacity: { label: "Waiting for capacity", tone: "border-[#2E2E2E] text-[#FAFAFA]/80" },
  executing: { label: "Executing", tone: "border-[#A6ECC8]/40 text-[#A6ECC8]" },
  retrying: { label: "Retrying (recoverable)", tone: "border-[#FCD34D]/40 text-[#FCD34D]" },
  blocked: { label: "Action required", tone: "border-[#FCA5A5]/40 text-[#FCA5A5]" },
  closing_pending_settlement: { label: "Closing · awaiting settlement", tone: "border-[#FCD34D]/40 text-[#FCD34D]" },
  paused_managing_positions: { label: "Paused · settling open lots", tone: "border-[#2E2E2E] text-[#FAFAFA]/85" },
  paused: { label: "Paused", tone: "border-[#2E2E2E] text-[#FAFAFA]/65" },
  closed: { label: "Closed", tone: "border-[#2E2E2E] text-[#FAFAFA]/55" },
  archived: { label: "Archived", tone: "border-[#2E2E2E] text-[#FAFAFA]/55" },
};

const STAGE_LABEL: Record<string, string> = {
  claimed: "Claimed",
  materializing_model: "Materializing model",
  preparing_input: "Preparing model input",
  loading_model: "Loading model",
  computing_prediction: "Computing prediction",
  generating_explanation: "Generating explanation",
  validating_result: "Validating result",
  committing: "Committing decision",
  waiting_capacity: "Waiting for capacity",
  settling: "Settling positions",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  fenced_out: "Superseded",
};

const OUTCOME_CLASS_LABEL: Record<string, string> = {
  scientific_outcome: "Scientific",
  normal_waiting: "Waiting",
  recoverable_operational: "Recoverable",
  permanent_configuration: "Blocked",
  settlement_only: "Settlement",
  skipped_claimed: "Claimed",
};

function fmtTs(iso?: string | null): string {
  if (!iso) return "Unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function BotOperationalPanel({ botId, refreshToken }: { botId: string; refreshToken?: string | number }) {
  const [ops, setOps] = useState<BotOperationsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const pageSize = 10;

  const load = useCallback(async (pageOffset: number) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await botsApi.getOperations(botId, { limit: pageSize, offset: pageOffset });
      setOps(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load operational diagnostics.");
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void load(offset);
  }, [load, offset, refreshToken]);

  if (err && !ops) {
    return (
      <section className={`${workspaceSurface} px-4 py-3`} aria-label="Operational status">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Operational status</h2>
          <button type="button" onClick={() => void load(offset)} className="text-[12px] text-[#FAFAFA]/70 underline hover:text-[#FAFAFA]">
            Try again
          </button>
        </div>
        <p className="mt-1 text-[13px] text-[#FCA5A5]">{err}</p>
      </section>
    );
  }

  if (!ops) {
    return (
      <section className={`${workspaceSurface} px-4 py-3`} aria-label="Operational status">
        <p className="text-[13px] text-[#FAFAFA]/55">{loading ? "Loading operational status…" : "Operational status unavailable."}</p>
      </section>
    );
  }

  const cond = CONDITION_META[ops.operational_condition] ?? {
    label: ops.operational_condition,
    tone: "border-[#2E2E2E] text-[#FAFAFA]/80",
  };
  const sched = ops.schedule;

  return (
    <section className={`${workspaceSurface} space-y-3 px-4 py-3.5`} aria-label="Operational status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">Operational status</h2>
          <span className="rounded-full border border-[#2E2E2E] bg-[#141414] px-2.5 py-0.5 text-[12px] capitalize text-[#FAFAFA]/80">
            {ops.lifecycle_state}
          </span>
          <span className={`rounded-full border bg-[#141414] px-2.5 py-0.5 text-[12px] ${cond.tone}`}>
            {cond.label}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[12px] text-[#FAFAFA]/60">
          <span>Data: <strong className="font-medium text-[#FAFAFA]/85">{ops.data_availability_status}</strong></span>
          <button
            type="button"
            onClick={() => void load(offset)}
            className="text-[#FAFAFA]/70 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Distinct operational timestamps — never collapsed into one ambiguous "last run" */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
          <div className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">Next scheduled check</div>
          <div className="mt-0.5 font-digits text-[13px] tabular-nums text-[#FAFAFA]">
            {ops.next_scheduled_check ? fmtTs(ops.next_scheduled_check) : "Not scheduled"}
          </div>
          <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
            {sched.run_time || "—"} {sched.user_timezone || "UTC"} · Exch {sched.exchange_timezone || "UTC"}
          </div>
        </div>

        <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
          <div className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">Last inference</div>
          <div className="mt-0.5 font-digits text-[13px] tabular-nums text-[#FAFAFA]">
            {fmtTs(ops.last_successful_inference)}
          </div>
          <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
            Candle: {ops.last_successful_inference_session || "Unknown"}
          </div>
        </div>

        <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
          <div className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">Last settlement</div>
          <div className="mt-0.5 font-digits text-[13px] tabular-nums text-[#FAFAFA]">
            {fmtTs(ops.last_successful_settlement)}
          </div>
          <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
            Session: {ops.last_successful_settlement_session || "Unknown"}
          </div>
        </div>

        <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
          <div className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/55">Observation &amp; misses</div>
          <div className="mt-0.5 font-digits text-[13px] tabular-nums text-[#FAFAFA]">
            {ops.last_observed_session_id || "Unknown"}
          </div>
          <div className="mt-0.5 text-[11px] text-[#FAFAFA]/55">
            Missed eligible decisions: <span className={ops.missed_decisions_count > 0 ? "text-[#FCD34D]" : ""}>{ops.missed_decisions_count}</span>
          </div>
        </div>
      </div>

      {ops.active_lease ? (
        <p className="rounded-lg border border-[#A6ECC8]/30 bg-[#141414] px-3 py-2 text-[12.5px] text-[#FAFAFA]/85">
          Active execution ·{" "}
          <span className="font-medium text-[#A6ECC8]">
            {STAGE_LABEL[ops.active_lease.execution_stage || ""] ?? ops.active_lease.execution_stage ?? "Running"}
          </span>
          {" · "}heartbeat {fmtTs(ops.active_lease.heartbeat_at)}
          {ops.active_lease.is_expired ? " (lease expired; eligible for recovery)" : ""}
        </p>
      ) : null}

      {ops.retry_state ? (
        <p className="rounded-lg border border-[#FCD34D]/35 bg-[#141414] px-3 py-2 text-[12.5px] text-[#FCD34D]">
          {ops.retry_state.exhausted ? "Retries exhausted" : "Retry scheduled"} ({ops.retry_state.attempts}/{ops.retry_state.max_attempts})
          {ops.retry_state.failure_class ? ` · ${ops.retry_state.failure_class}` : ""}
          {ops.retry_state.next_retry_at ? ` · next retry ${fmtTs(ops.retry_state.next_retry_at)}` : ""}
        </p>
      ) : null}

      {!ops.wallet_reconciled && ops.wallet_reconciliation_warning ? (
        <p className="rounded-lg border border-[#FCA5A5]/40 bg-[#141414] px-3 py-2 text-[12.5px] text-[#FCA5A5]">
          Wallet reconciliation blocked new entries: {ops.wallet_reconciliation_warning}
        </p>
      ) : null}

      {ops.most_recent_error && (ops.operational_condition === "blocked" || ops.operational_condition === "retrying" || ops.operational_condition === "closing_pending_settlement") ? (
        <p className="text-[12.5px] leading-snug text-[#FCA5A5]">
          Latest operational notice: {ops.most_recent_error}
        </p>
      ) : null}

      <p className="text-[12px] leading-snug text-[#FAFAFA]/60">
        {ops.pause_policy_note}
        {ops.model_checksum_prefix ? ` · Artifact sha256:${ops.model_checksum_prefix}` : ""}
        {ops.environment_mode === "local_machine_dependent"
          ? " · Local runtime (runs only while this machine and backend stay online)."
          : ""}
      </p>

      {/* Collapsible, bounded execution history separate from Predictions and Trades */}
      <div className="border-t border-[#2E2E2E] pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="text-[13px] font-medium text-[#FAFAFA]/85 hover:text-[#FAFAFA]"
            aria-expanded={historyOpen}
          >
            {historyOpen ? "Hide execution history" : "Show execution history"}{" "}
            <span className="font-digits text-[#FAFAFA]/55">({ops.attempts_total})</span>
          </button>
          {historyOpen && ops.attempts_total > pageSize ? (
            <div className="flex items-center gap-2 text-[12px] text-[#FAFAFA]/70">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - pageSize))}
                className="rounded border border-[#2E2E2E] px-2 py-0.5 disabled:opacity-40"
              >
                Newer
              </button>
              <span className="font-digits tabular-nums">
                {offset + 1}–{Math.min(offset + pageSize, ops.attempts_total)} / {ops.attempts_total}
              </span>
              <button
                type="button"
                disabled={offset + pageSize >= ops.attempts_total}
                onClick={() => setOffset((o) => o + pageSize)}
                className="rounded border border-[#2E2E2E] px-2 py-0.5 disabled:opacity-40"
              >
                Older
              </button>
            </div>
          ) : null}
        </div>

        {historyOpen ? (
          ops.attempts.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-[#FAFAFA]/55">
              No D5 operational attempts recorded yet. Historical trades and predictions remain in their dedicated tabs.
            </p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-[12px]">
                <thead className="text-[#FAFAFA]/55">
                  <tr>
                    {["Processed", "Trigger", "Candle", "Attempt", "Stage", "Class", "Prediction", "Exit / RSS", "Duration", "Reason"].map((h) => (
                      <th key={h} className="pb-1.5 pr-3 font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ops.attempts.map((a) => (
                    <tr key={a.id} className="border-t border-[#2E2E2E] text-[#FAFAFA]/85">
                      <td className="py-1.5 pr-3 font-digits tabular-nums whitespace-nowrap">{fmtTs(a.started_at)}</td>
                      <td className="py-1.5 pr-3">{a.trigger}</td>
                      <td className="py-1.5 pr-3 font-digits tabular-nums">{a.decision_session_id || "—"}</td>
                      <td className="py-1.5 pr-3 font-digits tabular-nums">#{a.attempt_number}</td>
                      <td className="py-1.5 pr-3">{STAGE_LABEL[a.execution_stage] ?? a.execution_stage}</td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={
                            a.outcome_class === "permanent_configuration"
                              ? "text-[#FCA5A5]"
                              : a.outcome_class === "recoverable_operational"
                                ? "text-[#FCD34D]"
                                : a.outcome_class === "scientific_outcome"
                                  ? "text-[#A6ECC8]"
                                  : "text-[#FAFAFA]/70"
                          }
                        >
                          {OUTCOME_CLASS_LABEL[a.outcome_class] ?? a.outcome_class}
                        </span>
                      </td>
                      <td className="py-1.5 pr-3">{a.prediction_status || "—"}</td>
                      <td className="py-1.5 pr-3 font-digits tabular-nums text-[#FAFAFA]/70">
                        {a.worker_exit_class || "—"}
                        {a.peak_rss_mb != null ? ` · ${Math.round(a.peak_rss_mb)}MB` : ""}
                      </td>
                      <td className="py-1.5 pr-3 font-digits tabular-nums">{fmtDuration(a.duration_ms)}</td>
                      <td className="max-w-[260px] truncate py-1.5 text-[#FAFAFA]/65" title={a.reason || a.outcome_code}>
                        {a.reason || a.outcome_code}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </div>
    </section>
  );
}
