import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { fetchApi } from "@/lib/api";
import { Notice } from "@/features/account/ui";
import { ToggleSwitch } from "@/features/notifications/NotificationPreferencesCard";
import { WorkspaceInfo } from "@/features/workspace";
import { cn } from "@/lib/utils";

type OperatingModeState = {
  operating_mode: "closed_beta" | "commercial";
  closed_beta: boolean;
  commercial_requested: boolean;
  admission_required: boolean;
  credits_enforced: boolean;
  payments_operational: boolean;
  checkout_enabled: boolean;
  pause_new_purchases: boolean;
  initial_grant?: number;
  workload_limits_active?: boolean;
  commercial_blocked?: boolean;
  payment_readiness: {
    ready: boolean;
    provider: string;
    billing_mode: string;
    stripe_environment: string | null;
    stripe_test_mode: boolean;
    stripe_live_mode: boolean;
    missing: { code: string; message: string }[];
  };
  infrastructure_restrictions: { code: string; message: string }[];
};

type BetaPolicy = {
  closed_beta_enabled: boolean;
  operating_mode?: "closed_beta" | "commercial";
  pause_new_purchases?: boolean;
  initial_beta_credits: number;
  auto_replenish_enabled: boolean;
  max_generated_images: number;
  max_training_val_images: number;
  max_training_epochs: number;
  max_concurrent_jobs_per_user: number;
  max_active_bots_per_user: number;
  max_admitted_participants: number;
  low_credit_threshold: number;
  pause_new_research: boolean;
  pause_new_deployments: boolean;
  pause_new_scheduled_entries: boolean;
  disabled_tools: string[];
  global_max_concurrent_jobs: number;
  global_max_queued_jobs: number;
  max_runs_per_day?: number;
  max_charts_per_label?: number;
  max_symbols?: number;
  max_image_dimension?: number;
  max_upload_images?: number;
  updated_at: string | null;
  updated_by: string | null;
};

type Participant = {
  user_id: string;
  email: string | null;
  display_name: string | null;
  state: "administrator" | "admitted" | "pending" | "registered" | "suspended";
  is_admin: boolean;
  balance: number;
  credits_consumed: number;
  active_jobs: number;
  active_bots: number;
  total_runs: number;
  compute_duration_seconds: number;
  admitted_at: string | null;
  suspended_at: string | null;
  note: string | null;
};

type BetaConsolePayload = {
  policy: BetaPolicy;
  credits_mode: string;
  billing_mode: string;
  assistant_enabled: boolean;
  operating_mode?: OperatingModeState;
  effective_closed_beta?: boolean;
  closed_beta_mode_env?: boolean;
  config_conflicts?: { code: string; message: string }[];
  scheduled_bots?: {
    active: number;
    paused: number;
    closing: number;
    expired: number;
    stuck_running_attempts: number;
    repeated_failures: number;
    market_data_problems: number;
    reconciliation_failures: number;
    live_deploy_enabled: boolean;
    scheduled_bots_enabled: boolean;
    inprocess_scheduler: boolean;
  };
  capacity: {
    admitted: number;
    capacity: number;
    pending: number;
    suspended: number;
    admins: number;
    total_accounts: number;
  };
  participants: Participant[];
  research_queue: {
    running: number;
    queued: number;
    global_max_concurrent_jobs: number;
    effective_execution_capacity?: number;
    configured_worker_capacity?: number;
    global_max_queued_jobs: number;
    active_items: { run_id: string; user_id: string; tool: string; status: string; created_at: string | null }[];
    measured_compute_seconds_recent: number;
    cost_reporting_note: string;
  };
  credit_stats?: {
    outstanding: number;
    consumed: number;
    admitted_users: number;
  };
  usage_by_tool?: {
    tool: string;
    runs: number;
    compute_duration_seconds: number;
    generated_images: number;
    training_image_epochs: number;
    credits_consumed: number;
  }[];
  notification_delivery: {
    email_provider: string;
    dispatch_enabled?: boolean;
    email_configured?: boolean;
    canonical_origin?: string;
    total_events?: number;
    unread_in_app_events?: number;
    deliveries_by_state: Record<string, number>;
    recent_failures: {
      id: string;
      channel: string;
      provider: string;
      state: string;
      attempt_count: number;
      failure_category: string | null;
      failure_detail: string | null;
      updated_at: string | null;
    }[];
  };
  recent_credit_ledger: {
    id: string;
    user_id: string;
    email: string | null;
    delta: number;
    balance_after: number;
    reason: string;
    tool: string | null;
    note: string | null;
    created_at: string | null;
  }[];
  audit_log: {
    id: string;
    action: string;
    actor_user_id: string;
    target_user_id: string | null;
    detail: Record<string, unknown>;
    created_at: string | null;
  }[];
};

const TOOL_SWITCHES = [
  ["generator", "Generator"],
  ["trainer", "Trainer"],
  ["improve", "Improve"],
  ["analysis", "Analysis"],
  ["backtester", "Backtester"],
  ["labeling-optimizer", "Labeling Optimizer"],
  ["testdata", "Test Data"],
] as const;

function fmtDuration(sec: number): string {
  if (!sec || sec < 1) return "0s";
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${Math.round(sec % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function fmtWhen(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "—";
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchApi(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const det = body?.detail;
    const msg = typeof det === "string" ? det : det?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return body as T;
}

export function AdminBetaTab() {
  const [data, setData] = useState<BetaConsolePayload | null>(null);
  const [draft, setDraft] = useState<BetaPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [grantTarget, setGrantTarget] = useState<Participant | null>(null);
  const [grantDelta, setGrantDelta] = useState("50");
  const [grantNote, setGrantNote] = useState("");
  const [grantKey, setGrantKey] = useState<string | null>(null);
  const [filterState, setFilterState] = useState<"all" | "pending" | "admitted" | "suspended">("all");
  const [modeDialog, setModeDialog] = useState<null | { target: "closed_beta" | "commercial"; preview: { consequences: string[]; requires_subscription_acknowledgement: boolean; paid_subscriptions: number; payment_readiness: OperatingModeState["payment_readiness"]; blocked?: boolean; block_reason?: string | null } }>(null);
  const [ackSubscriptions, setAckSubscriptions] = useState(false);
  const [modePending, setModePending] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiJson<BetaConsolePayload>("/api/admin/beta");
      setData(payload);
      setDraft(payload.policy);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load beta console.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (key: string, fn: () => Promise<void>, successMsg: string) => {
    setBusyKey(key);
    setError(null);
    setFeedback(null);
    try {
      await fn();
      setFeedback(successMsg);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Action failed.";
      setError(message);
      if (key === "operating_mode") setModeError(message);
    } finally {
      setBusyKey(null);
    }
  };

  const openModeDialog = async (closed: boolean) => {
    const target = closed ? "closed_beta" : "commercial";
    setError(null);
    setModeError(null);
    setModePending(true);
    try {
      const preview = await apiJson<{
        consequences: string[];
        requires_subscription_acknowledgement: boolean;
        paid_subscriptions: number;
        payment_readiness: OperatingModeState["payment_readiness"];
      }>("/api/admin/beta/operating-mode/preview", {
        method: "POST",
        body: JSON.stringify({ mode: target, confirm: false }),
      });
      setAckSubscriptions(false);
      setModeDialog({ target, preview });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not prepare the operating-mode change.";
      setError(message);
      setModeError(message);
    } finally {
      setModePending(false);
    }
  };

  const confirmModeChange = () => {
    if (!modeDialog) return;
    const target = modeDialog.target;
    setModeError(null);
    void runAction(
      "operating_mode",
      async () => {
        const result = await apiJson<{ effective?: OperatingModeState; policy?: BetaPolicy }>("/api/admin/beta/operating-mode", {
          method: "POST",
          body: JSON.stringify({
            mode: target,
            confirm: true,
            acknowledge_active_subscriptions: ackSubscriptions,
          }),
        });
        const effective = result.effective;
        if (!effective || effective.operating_mode !== target || (target === "commercial" && effective.commercial_blocked)) {
          throw new Error(
            target === "commercial"
              ? "Commercial mode was not activated. Payment infrastructure must be configured first."
              : "The operating-mode change was not applied.",
          );
        }
        setData((current) => (current ? { ...current, operating_mode: effective, policy: result.policy ?? current.policy } : current));
        if (result.policy) setDraft(result.policy);
        setModeDialog(null);
        window.dispatchEvent(new Event("convolve:policy-changed"));
      },
      target === "closed_beta" ? "Closed beta is now the effective platform mode." : "Commercial mode is now the effective platform mode.",
    );
  };

  const savePolicy = () => {
    if (!draft) return;
    const { closed_beta_enabled: _closed, operating_mode: _mode, pause_new_purchases: _pause, ...limits } = draft;
    void runAction(
      "save_policy",
      async () => {
        await apiJson("/api/admin/beta/policy", {
          method: "PUT",
          body: JSON.stringify(limits),
        });
      },
      "Beta policy and operational controls updated (recorded in audit log).",
    );
  };

  const toggleDisabledTool = (slug: string) => {
    if (!draft) return;
    const set = new Set(draft.disabled_tools);
    if (set.has(slug)) set.delete(slug);
    else set.add(slug);
    setDraft({ ...draft, disabled_tools: Array.from(set).sort() });
  };

  const submitCreditGrant = (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantTarget) return;
    const delta = parseInt(grantDelta, 10);
    if (!Number.isFinite(delta) || delta === 0) {
      setError("Enter a non-zero integer credit delta.");
      return;
    }
    if (grantNote.trim().length < 2) {
      setError("Enter a short audit note for this credit adjustment.");
      return;
    }
    const target = grantTarget;
    const key = grantKey ?? crypto.randomUUID();
    setGrantKey(key);
    void runAction(
      `grant:${target.user_id}`,
      async () => {
        await apiJson(`/api/admin/beta/users/${encodeURIComponent(target.user_id)}/credits`, {
          method: "POST",
          body: JSON.stringify({ delta, note: grantNote.trim(), idempotency_key: key }),
        });
        setGrantTarget(null);
        setGrantNote("");
        setGrantKey(null);
      },
      `Applied ${delta > 0 ? `+${delta}` : delta} credits for ${target.email || target.user_id.slice(0, 8)}.`,
    );
  };

  if (loading && !data) {
    return <p className="py-6 text-sm text-[#FAFAFA]/55">Loading beta controls…</p>;
  }
  if (!data || !draft) {
    return <Notice kind="error">{error || "Beta console unavailable."}</Notice>;
  }

  const cap = data.capacity;
  const q = data.research_queue;
  const notif = data.notification_delivery;
  const filteredParticipants = data.participants.filter((p) => {
    if (filterState === "all") return true;
    if (filterState === "pending") return p.state === "pending" || p.state === "registered";
    return p.state === filterState;
  });

  const numField = (label: string, key: keyof BetaPolicy, min = 0) => (
    <label key={key} className="block space-y-1">
      <span className="text-[11px] font-medium text-[#FAFAFA]/60">{label}</span>
      <input
        type="number"
        min={min}
        value={Number(draft[key] ?? 0)}
        onChange={(e) => setDraft({ ...draft, [key]: Math.max(min, parseInt(e.target.value || "0", 10) || 0) })}
        className="w-full rounded-lg border border-[#2E2E2E] bg-[#050505] px-2.5 py-1.5 font-digits text-sm tabular-nums text-[#FAFAFA] focus:border-white/40 focus:outline-none"
      />
    </label>
  );

  return (
    <div className="space-y-5">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {feedback ? (
        <div className="rounded-xl border border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.06] px-4 py-2.5 text-xs text-[#A6ECC8]">
          {feedback}
        </div>
      ) : null}

      {data.operating_mode ? (
        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium text-[#FAFAFA]">Platform mode</h3>
              <WorkspaceInfo label="Platform mode">
                Closed beta requires admission, grants the configured initial credits once, and enforces research credits.
                Commercial mode removes the admission restriction and enables purchases only when payment infrastructure is ready.
              </WorkspaceInfo>
            </div>
            <div className="inline-flex rounded-full border border-[#2E2E2E] p-0.5">
              <button
                type="button"
                disabled={busyKey === "operating_mode" || modePending}
                onClick={() => {
                  if (data.operating_mode.operating_mode !== "closed_beta") void openModeDialog(true);
                }}
                className={`rounded-full px-3 py-1.5 text-[12.5px] ${data.operating_mode.operating_mode === "closed_beta" ? "bg-[#FAFAFA] font-semibold text-[#050505]" : "text-[#FAFAFA]/70"}`}
              >
                Closed beta
              </button>
              <button
                type="button"
                disabled={busyKey === "operating_mode" || modePending}
                onClick={() => {
                  if (data.operating_mode.operating_mode !== "commercial") void openModeDialog(false);
                }}
                className={`rounded-full px-3 py-1.5 text-[12.5px] ${data.operating_mode.operating_mode === "commercial" ? "bg-[#FAFAFA] font-semibold text-[#050505]" : "text-[#FAFAFA]/70"}`}
              >
                Commercial
              </button>
            </div>
          </div>
          {modePending || busyKey === "operating_mode" ? (
            <p className="mt-2 text-[12px] text-[#FAFAFA]/55">Updating platform mode…</p>
          ) : null}
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
            <ModeStat label="Admission" value={data.operating_mode.admission_required ? "Required" : "Not required"} />
            <ModeStat label="Research credits" value={data.operating_mode.credits_enforced ? "Enforced" : "Not enforced"} />
            <ModeStat
              label="Initial grant"
              value={data.operating_mode.closed_beta || data.operating_mode.admission_required ? `${data.operating_mode.initial_grant ?? draft.initial_beta_credits} credits` : "Not applicable"}
            />
            <ModeStat label="Purchases" value={data.operating_mode.checkout_enabled ? "Available" : "Disabled"} />
            <ModeStat label="Workload limits" value={data.operating_mode.workload_limits_active === false ? "Inactive" : "Active"} />
            <ModeStat label="Payment system" value={data.operating_mode.payment_readiness.ready ? "Ready" : "Not configured"} />
          </div>
          {data.operating_mode.commercial_blocked ? (
            <p className="mt-3 text-[12.5px] text-[#FCD34D]">
              Commercial mode is saved, but checkout is unavailable because payment infrastructure is not configured. Research credits remain enforced.
            </p>
          ) : null}
          {!data.operating_mode.payment_readiness.ready ? (
            <p className="mt-2 text-[12.5px] text-[#FAFAFA]/60">Commercial mode requires payment infrastructure to be configured first.</p>
          ) : null}
          <details className="mt-3 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2">
            <summary className="cursor-pointer text-[12.5px] text-[#FAFAFA]/70">Technical deployment diagnostics</summary>
            <ul className="mt-2 space-y-1 text-[12px] text-[#FAFAFA]/55">
              {(data.config_conflicts ?? []).map((item) => (
                <li key={item.code}>{item.message}</li>
              ))}
              {data.operating_mode.infrastructure_restrictions.map((item) => (
                <li key={item.code}>{item.message}</li>
              ))}
              <li>CREDITS_MODE diagnostic: {data.credits_mode}</li>
              <li>BILLING_MODE diagnostic: {data.billing_mode}</li>
            </ul>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-[#FAFAFA]">Pause new purchases</span>
              <ToggleSwitch
                checked={data.operating_mode.pause_new_purchases}
                disabled={busyKey === "pause_purchases"}
                label="Pause new purchases"
                onChange={(v) =>
                  void runAction(
                    "pause_purchases",
                    async () => {
                      await apiJson("/api/admin/beta/purchases", { method: "PUT", body: JSON.stringify({ paused: v }) });
                    },
                    v ? "New purchases paused." : "New purchases resumed.",
                  )
                }
              />
            </div>
          </details>
          {modeError && !modeDialog ? <p className="mt-3 text-[12px] text-[#FCA5A5]">{modeError}</p> : null}
        </section>
      ) : (
        <Notice kind="error">Operating-mode state was not returned by the server. The persisted policy cannot be confirmed.</Notice>
      )}

      {modeDialog ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D] p-5">
            <h3 className="text-sm font-medium text-[#FAFAFA]">
              {modeDialog.target === "closed_beta" ? "Switch to closed beta" : "Switch to commercial"}
            </h3>
            <ul className="mt-3 space-y-1.5 text-[13px] text-[#FAFAFA]/75">
              {modeDialog.preview.consequences.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {modeError ? <p className="mt-3 text-[12.5px] text-[#FCA5A5]">{modeError}</p> : null}
            {modeDialog.target === "commercial" && (modeDialog.preview.blocked || modeDialog.preview.payment_readiness.missing.length > 0) ? (
              <>
                <p className="mt-3 text-[12.5px] text-[#FCD34D]">
                  {modeDialog.preview.block_reason || "Payment infrastructure must be configured before commercial mode can be activated."}
                </p>
                <ul className="mt-2 space-y-1 text-[12px] text-[#FCD34D]">
                  {modeDialog.preview.payment_readiness.missing.map((item) => (
                    <li key={item.code}>{item.message}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {modeDialog.preview.requires_subscription_acknowledgement ? (
              <label className="mt-3 flex items-start gap-2 text-[12.5px] text-[#FAFAFA]/80">
                <input
                  type="checkbox"
                  checked={ackSubscriptions}
                  onChange={(e) => setAckSubscriptions(e.target.checked)}
                  className="mt-0.5"
                />
                I understand that disabling checkout does not cancel existing paid subscription renewals.
              </label>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModeDialog(null)}
                className="rounded-lg border border-[#2E2E2E] px-3 py-1.5 text-xs text-[#FAFAFA]/70"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyKey === "operating_mode" || (modeDialog.preview.requires_subscription_acknowledgement && !ackSubscriptions) || Boolean(modeDialog.preview.blocked) || (modeDialog.target === "commercial" && modeDialog.preview.payment_readiness.missing.length > 0)}
                onClick={confirmModeChange}
                className="rounded-lg bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#050505] disabled:opacity-50"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Top capacity & operational KPI row */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Beta capacity</p>
          <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">
            {cap.admitted} <span className="text-sm text-[#FAFAFA]/45">/ {cap.capacity}</span>
          </p>
          <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
            {cap.pending} pending · {cap.suspended} suspended
          </p>
        </div>

        <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Research queue</p>
          <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">
            {q.running} <span className="text-sm text-[#FAFAFA]/45">running · {q.queued} queued</span>
          </p>
          <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
            Measured recent compute: {fmtDuration(q.measured_compute_seconds_recent)}
          </p>
        </div>

        <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Enforcement modes</p>
          <p className="mt-1.5 text-sm font-medium text-[#FAFAFA]">
            Credits: <span className={data.credits_mode === "enforce" ? "text-[#A6ECC8]" : "text-[#FCD34D]"}>{data.credits_mode}</span>
          </p>
          <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
            Mode: {data.operating_mode?.operating_mode === "closed_beta" ? "closed beta" : "commercial"} · AI assistant:{" "}
            {data.assistant_enabled ? "enabled" : "disabled"}
          </p>
        </div>

        <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Notification delivery</p>
          <p className="mt-1.5 text-sm font-medium text-[#FAFAFA]">
            Email: {notif.email_provider}{" "}
            <span className="text-xs text-[#FAFAFA]/50">({notif.email_configured ? "configured" : "not configured"})</span>
          </p>
          <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
            {notif.deliveries_by_state.delivered ?? 0} delivered ·{" "}
            {(notif.deliveries_by_state.failed_retrying ?? 0) +
              (notif.deliveries_by_state.failed_permanent ?? 0) +
              (notif.deliveries_by_state.uncertain ?? 0)}{" "}
            failures/uncertain
          </p>
        </div>
      </div>

      {data.scheduled_bots ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Scheduled bots</p>
            <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">{data.scheduled_bots.active}</p>
            <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
              {data.scheduled_bots.paused} paused · {data.scheduled_bots.closing} closing · {data.scheduled_bots.expired} expired
            </p>
          </div>
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Stuck attempts</p>
            <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">{data.scheduled_bots.stuck_running_attempts}</p>
            <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">Lease expired while still marked running</p>
          </div>
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Bot failures / data</p>
            <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">
              {data.scheduled_bots.repeated_failures}
              <span className="text-sm text-[#FAFAFA]/45"> · {data.scheduled_bots.market_data_problems} data</span>
            </p>
            <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
              Scheduler: {data.scheduled_bots.scheduled_bots_enabled ? "enabled" : "disabled"}
              {data.scheduled_bots.inprocess_scheduler ? " · in-process" : " · external"}
            </p>
          </div>
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">Reconciliation</p>
            <p className="mt-1.5 font-digits text-2xl tabular-nums text-[#FAFAFA]">{data.scheduled_bots.reconciliation_failures}</p>
            <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
              Worker cap {q.configured_worker_capacity ?? "—"} · effective concurrent {q.effective_execution_capacity ?? q.global_max_concurrent_jobs}
            </p>
          </div>
        </div>
      ) : null}

      {/* Global operational switches & configurable beta limits */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-[#FAFAFA]">Global operational switches</h3>
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1 rounded-md border border-[#2E2E2E] px-2 py-1 text-[11px] text-[#FAFAFA]/65 hover:text-[#FAFAFA]"
            >
              <RefreshCw className="h-3 w-3" aria-hidden /> Sync
            </button>
          </div>
          <div className="mt-3 space-y-3 text-[12.5px]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[#FAFAFA]/85">Pause all new research submissions</span>
              <ToggleSwitch
                checked={draft.pause_new_research}
                label="Pause all new research submissions"
                onChange={(v) => setDraft({ ...draft, pause_new_research: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-[#FAFAFA]/85">Pause new paper bot deployments</span>
                <p className="text-[11px] text-[#FAFAFA]/45">Existing open positions continue settling normally.</p>
              </div>
              <ToggleSwitch
                checked={draft.pause_new_deployments}
                label="Pause new paper bot deployments"
                onChange={(v) => setDraft({ ...draft, pause_new_deployments: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-[#FAFAFA]/85">Pause new scheduled inference and entries</span>
                <p className="text-[11px] text-[#FAFAFA]/45">
                  Settlement, closure, and capital reconciliation continue. Pending reservations are retained.
                </p>
              </div>
              <ToggleSwitch
                checked={Boolean(draft.pause_new_scheduled_entries)}
                label="Pause new scheduled inference and entries"
                onChange={(v) => setDraft({ ...draft, pause_new_scheduled_entries: v })}
              />
            </div>

            <div className="border-t border-white/[0.06] pt-3">
              <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#FAFAFA]/50">
                Temporarily disable specific tools
              </p>
              <div className="flex flex-wrap gap-1.5">
                {TOOL_SWITCHES.map(([slug, label]) => {
                  const disabled = draft.disabled_tools.includes(slug);
                  return (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => toggleDisabledTool(slug)}
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-[11.5px] transition",
                        disabled
                          ? "border-[#FCA5A5]/45 bg-[#FCA5A5]/15 text-[#FCA5A5]"
                          : "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/70 hover:text-[#FAFAFA]",
                      )}
                    >
                      {disabled ? `Disabled: ${label}` : label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-[#FAFAFA]">Configurable beta restrictions</h3>
            <button
              type="button"
              disabled={busyKey === "save_policy"}
              onClick={savePolicy}
              className="rounded-lg bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#050505] transition hover:bg-white/90 disabled:opacity-50"
            >
              {busyKey === "save_policy" ? "Saving…" : "Save policy"}
            </button>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 text-[12.5px]">
            <span className="text-[#FAFAFA]/85">Automatic credit replenishment</span>
            <ToggleSwitch
              checked={Boolean(draft.auto_replenish_enabled)}
              label="Automatic credit replenishment"
              onChange={(v) => setDraft({ ...draft, auto_replenish_enabled: v })}
            />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {numField("Initial beta credits", "initial_beta_credits", 0)}
            {numField("Participant capacity", "max_admitted_participants", 0)}
            {numField("Max generated images", "max_generated_images", 10)}
            {numField("Max train + val images", "max_training_val_images", 10)}
            {numField("Max training epochs", "max_training_epochs", 1)}
            {numField("Concurrent jobs / user", "max_concurrent_jobs_per_user", 1)}
            {numField("Daily run submissions", "max_runs_per_day", 0)}
            {numField("Max charts per label", "max_charts_per_label", 0)}
            {numField("Max symbols per run", "max_symbols", 0)}
            {numField("Max image dimension", "max_image_dimension", 0)}
            {numField("Max upload images", "max_upload_images", 0)}
            {numField("Max active paper bots", "max_active_bots_per_user", 0)}
            {numField("Global max concurrent", "global_max_concurrent_jobs", 1)}
            {numField("Global max queued", "global_max_queued_jobs", 0)}
          </div>
          <p className="mt-3 text-[11px] text-[#FAFAFA]/45">
            {q.cost_reporting_note}
            {draft.updated_at ? ` · Last updated ${fmtWhen(draft.updated_at)}` : ""}
          </p>
        </section>
      </div>

      {data.usage_by_tool && data.usage_by_tool.length > 0 ? (
        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <h3 className="text-sm font-medium text-[#FAFAFA]">Computational activity by instrument</h3>
          <p className="mt-1 text-[11.5px] text-[#FAFAFA]/50">
            Measured duration, generated or priced image counts, training workload, and credits. Infrastructure cash cost is not estimated.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[12px]">
              <thead className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/45">
                <tr>
                  <th className="px-2 py-1.5 font-medium">Instrument</th>
                  <th className="px-2 py-1.5 text-right font-medium">Runs</th>
                  <th className="px-2 py-1.5 text-right font-medium">Duration</th>
                  <th className="px-2 py-1.5 text-right font-medium">Images</th>
                  <th className="px-2 py-1.5 text-right font-medium">Train image-epochs</th>
                  <th className="px-2 py-1.5 text-right font-medium">Credits</th>
                </tr>
              </thead>
              <tbody>
                {data.usage_by_tool.map((row) => (
                  <tr key={row.tool} className="border-t border-white/[0.06] text-[#FAFAFA]/80">
                    <td className="px-2 py-1.5">{row.tool}</td>
                    <td className="px-2 py-1.5 text-right font-digits tabular-nums">{row.runs}</td>
                    <td className="px-2 py-1.5 text-right font-digits tabular-nums">{fmtDuration(row.compute_duration_seconds)}</td>
                    <td className="px-2 py-1.5 text-right font-digits tabular-nums">{row.generated_images.toLocaleString("en-US")}</td>
                    <td className="px-2 py-1.5 text-right font-digits tabular-nums">{row.training_image_epochs.toLocaleString("en-US")}</td>
                    <td className="px-2 py-1.5 text-right font-digits tabular-nums">{row.credits_consumed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Participant admission & credit management */}
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-[#FAFAFA]">Beta admission &amp; per-user usage</h3>
          <div className="flex items-center gap-1">
            {(["all", "pending", "admitted", "suspended"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilterState(st)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[11.5px] capitalize transition",
                  filterState === st
                    ? "bg-white/[0.1] text-[#FAFAFA]"
                    : "text-[#FAFAFA]/55 hover:bg-white/[0.05] hover:text-[#FAFAFA]",
                )}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {grantTarget ? (
          <form
            onSubmit={submitCreditGrant}
            className="mt-3 flex flex-wrap items-end gap-2.5 rounded-lg border border-white/15 bg-[#141414] p-3"
          >
            <div className="min-w-[12rem] flex-1">
              <p className="text-[11px] text-[#FAFAFA]/55">Manual credit grant / correction</p>
              <p className="truncate text-xs font-medium text-[#FAFAFA]">{grantTarget.email || grantTarget.user_id}</p>
            </div>
            <label className="w-24 space-y-1">
              <span className="text-[11px] text-[#FAFAFA]/55">Delta</span>
              <input
                type="number"
                value={grantDelta}
                onChange={(e) => setGrantDelta(e.target.value)}
                className="w-full rounded-md border border-[#2E2E2E] bg-[#050505] px-2 py-1 font-digits text-xs text-[#FAFAFA]"
              />
            </label>
            <label className="min-w-[14rem] flex-1 space-y-1">
              <span className="text-[11px] text-[#FAFAFA]/55">Audit note (required)</span>
              <input
                type="text"
                placeholder="e.g. Closed beta follow-up grant"
                value={grantNote}
                onChange={(e) => setGrantNote(e.target.value)}
                className="w-full rounded-md border border-[#2E2E2E] bg-[#050505] px-2.5 py-1 text-xs text-[#FAFAFA]"
              />
            </label>
            <div className="flex gap-1.5">
              <button
                type="submit"
                disabled={busyKey?.startsWith("grant:")}
                className="rounded-md bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#050505]"
              >
                Apply
              </button>
              <button
                type="button"
                onClick={() => setGrantTarget(null)}
                className="rounded-md border border-[#2E2E2E] px-2.5 py-1.5 text-xs text-[#FAFAFA]/70"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] text-[11px] uppercase tracking-wider text-[#FAFAFA]/45">
                <th className="py-2 pr-3 font-medium">Account</th>
                <th className="px-2 py-2 font-medium">Status</th>
                <th className="px-2 py-2 text-right font-medium">Credits</th>
                <th className="px-2 py-2 text-right font-medium">Used</th>
                <th className="px-2 py-2 text-right font-medium">Runs / Active</th>
                <th className="px-2 py-2 text-right font-medium">Bots</th>
                <th className="px-2 py-2 text-right font-medium">Compute</th>
                <th className="pl-2 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filteredParticipants.map((p) => (
                <tr key={p.user_id} className="hover:bg-white/[0.02]">
                  <td className="py-2 pr-3">
                    <p className="truncate font-medium text-[#FAFAFA]">{p.email || p.user_id.slice(0, 12)}</p>
                    {p.display_name ? <p className="truncate text-[11px] text-[#FAFAFA]/45">{p.display_name}</p> : null}
                  </td>
                  <td className="px-2 py-2">
                    <span
                      className={cn(
                        "inline-block rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize",
                        p.state === "administrator" && "bg-white/15 text-[#FAFAFA]",
                        p.state === "admitted" && "bg-[#A6ECC8]/15 text-[#A6ECC8]",
                        (p.state === "pending" || p.state === "registered") && "bg-[#FCD34D]/15 text-[#FCD34D]",
                        p.state === "suspended" && "bg-[#FCA5A5]/15 text-[#FCA5A5]",
                      )}
                    >
                      {p.state}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right font-digits tabular-nums text-[#FAFAFA]">{p.balance}</td>
                  <td className="px-2 py-2 text-right font-digits tabular-nums text-[#FAFAFA]/65">{p.credits_consumed}</td>
                  <td className="px-2 py-2 text-right font-digits tabular-nums text-[#FAFAFA]/75">
                    {p.total_runs} / {p.active_jobs}
                  </td>
                  <td className="px-2 py-2 text-right font-digits tabular-nums text-[#FAFAFA]/75">{p.active_bots}</td>
                  <td className="px-2 py-2 text-right font-digits tabular-nums text-[#FAFAFA]/60">
                    {fmtDuration(p.compute_duration_seconds)}
                  </td>
                  <td className="pl-2 py-2 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {!p.is_admin && (p.state === "pending" || p.state === "registered") ? (
                        <button
                          type="button"
                          disabled={busyKey === `admit:${p.user_id}`}
                          onClick={() =>
                            void runAction(
                              `admit:${p.user_id}`,
                              async () => {
                                await apiJson(`/api/admin/beta/users/${encodeURIComponent(p.user_id)}/admit`, {
                                  method: "POST",
                                  body: JSON.stringify({}),
                                });
                              },
                              `Admitted ${p.email || p.user_id.slice(0, 8)} to closed beta.`,
                            )
                          }
                          className="rounded-md bg-[#FAFAFA] px-2 py-1 text-[11px] font-semibold text-[#050505]"
                        >
                          Admit
                        </button>
                      ) : null}
                      {!p.is_admin && p.state === "admitted" ? (
                        <button
                          type="button"
                          disabled={busyKey === `suspend:${p.user_id}`}
                          onClick={() =>
                            void runAction(
                              `suspend:${p.user_id}`,
                              async () => {
                                await apiJson(`/api/admin/beta/users/${encodeURIComponent(p.user_id)}/suspend`, {
                                  method: "POST",
                                  body: JSON.stringify({}),
                                });
                              },
                              `Suspended ${p.email || p.user_id.slice(0, 8)}.`,
                            )
                          }
                          className="rounded-md border border-[#FCA5A5]/35 px-2 py-1 text-[11px] text-[#FCA5A5]"
                        >
                          Suspend
                        </button>
                      ) : null}
                      {!p.is_admin && p.state === "suspended" ? (
                        <button
                          type="button"
                          disabled={busyKey === `reinstate:${p.user_id}`}
                          onClick={() =>
                            void runAction(
                              `reinstate:${p.user_id}`,
                              async () => {
                                await apiJson(`/api/admin/beta/users/${encodeURIComponent(p.user_id)}/reinstate`, {
                                  method: "POST",
                                  body: JSON.stringify({}),
                                });
                              },
                              `Reinstated ${p.email || p.user_id.slice(0, 8)} (no duplicate initial credits).`,
                            )
                          }
                          className="rounded-md border border-[#A6ECC8]/40 px-2 py-1 text-[11px] text-[#A6ECC8]"
                        >
                          Reinstate
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setGrantTarget(p);
                          setGrantDelta("50");
                          setGrantNote("");
                        }}
                        className="rounded-md border border-[#2E2E2E] px-2 py-1 text-[11px] text-[#FAFAFA]/80 hover:bg-white/[0.06]"
                      >
                        Credits
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredParticipants.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-[#FAFAFA]/50">
                    No matching accounts.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {/* Bottom 2-column operational panels: Credit ledger & Notification failures + Audit log */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <h3 className="text-sm font-medium text-[#FAFAFA]">Recent credit ledger</h3>
          {data.recent_credit_ledger.length === 0 ? (
            <p className="mt-3 text-xs text-[#FAFAFA]/45">No credit ledger entries yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-white/[0.05] text-xs">
              {data.recent_credit_ledger.slice(0, 12).map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-[#FAFAFA]/85">
                      {entry.email || entry.user_id.slice(0, 8)} · <span className="text-[#FAFAFA]/55">{entry.reason}</span>
                    </p>
                    {entry.note ? <p className="truncate text-[11px] text-[#FAFAFA]/45">{entry.note}</p> : null}
                  </div>
                  <div className="shrink-0 text-right font-digits tabular-nums">
                    <span className={entry.delta > 0 ? "text-[#A6ECC8]" : "text-[#FAFAFA]"}>
                      {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                    </span>
                    <p className="text-[10.5px] text-[#FAFAFA]/45">bal {entry.balance_after}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
          <h3 className="text-sm font-medium text-[#FAFAFA]">Notification delivery &amp; audit trail</h3>
          <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-[#FAFAFA]/60">
            {Object.entries(notif.deliveries_by_state).map(([st, cnt]) => (
              <span key={st} className="rounded border border-white/10 bg-white/[0.03] px-2 py-0.5 tabular-nums">
                {st}: {cnt}
              </span>
            ))}
          </div>
          {notif.recent_failures.length > 0 ? (
            <div className="mt-3 space-y-1">
              <p className="text-[11px] font-medium text-[#FCA5A5]">Recent delivery failures</p>
              {notif.recent_failures.slice(0, 5).map((f) => (
                <p key={f.id} className="truncate text-[11.5px] text-[#FAFAFA]/65">
                  [{f.channel}/{f.provider}] {f.state}: {f.failure_category || f.failure_detail || "error"} · {fmtWhen(f.updated_at)}
                </p>
              ))}
            </div>
          ) : (
            <p className="mt-2.5 text-xs text-[#FAFAFA]/45">No external delivery failures recorded.</p>
          )}

          <div className="mt-4 border-t border-white/[0.06] pt-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-[#FAFAFA]/50">Recent admin audit log</p>
            {data.audit_log.length === 0 ? (
              <p className="mt-2 text-xs text-[#FAFAFA]/45">No administrative actions recorded yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-white/[0.05] text-xs">
                {data.audit_log.slice(0, 8).map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="truncate text-[#FAFAFA]/80">
                      {a.action}
                      {a.target_user_id ? ` · ${a.target_user_id.slice(0, 8)}` : ""}
                    </span>
                    <span className="shrink-0 text-[11px] text-[#FAFAFA]/45">{fmtWhen(a.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function ModeStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-[#2E2E2E] bg-[#141414] p-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/45">{label}</p>
      <p className="mt-1.5 text-sm font-medium text-[#FAFAFA]">{value}</p>
      {sub ? <p className="mt-0.5 text-[11px] text-[#FAFAFA]/50">{sub}</p> : null}
    </div>
  );
}
