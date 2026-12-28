import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { REASON_LABELS, zeroCreditMessage, type CreditSummary, type LedgerEntry, type PlanCatalogue } from "@/features/credits/model";
import { useIsAdmin } from "@/features/admin/useIsAdmin";
import { AdminCreditGrant } from "@/features/admin/AdminCreditGrant";
import { useAuth } from "@/context/AuthContext";
import { PlanTab } from "@/features/account/PlanTab";
import { EarnTab } from "@/features/rewards/EarnTab";
import { isClosedBeta } from "@/features/beta/model";
import { fetchApi } from "@/lib/api";
import { formatMinor, type BillingCatalog } from "@/features/billing/model";
import { useCreditsStore } from "@/state/creditsStore";
import { runHref, type AccountProfile, type Loadable, type RunSummary, type Usage } from "./data";
import { BarChart, Card, Empty, Notice, Stat, formatDateTime, formatDuration } from "./ui";
import { LoadingRegion, SkeletonChart, SkeletonStatGrid } from "@/components/skeleton/Skeleton";

const STATUS_STYLE: Record<string, string> = {
  succeeded: "text-[#a6ecc8]",
  failed: "text-red-300",
  interrupted: "text-red-300",
  cancelled: "text-white/45",
  running: "text-amber-200",
  queued: "text-amber-200",
};

const RECENT_PREVIEW = 5;

function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function reasonKind(reason: string): "reward" | "charge" | "refund" | "other" {
  if (reason === "charge") return "charge";
  if (reason === "refund" || reason === "credit_refund" || reason === "credit_refund_reversal") return "refund";
  if (reason === "grant" || reason === "allocation" || reason === "adjustment" || reason === "subscription" || reason === "purchase" || reason === "reward") {
    return "reward";
  }
  return "other";
}

function TransactionRow({ t }: { t: LedgerEntry }) {
  const kind = reasonKind(t.reason);
  const title = REASON_LABELS[t.reason] ?? t.reason;
  return (
    <li className="flex items-start justify-between gap-4 py-2.5 text-sm">
      <div className="min-w-0">
        <div className="truncate text-white/85">
          {title}
          {t.tool_label ? ` · ${t.tool_label}` : ""}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-white/40">
          <span>{formatDateTime(t.created_at)}</span>
          <span className="text-white/25">·</span>
          <span className="capitalize">{kind === "reward" ? "credit added" : kind === "charge" ? "deduction" : kind === "refund" ? "refund" : t.reason}</span>
          {t.run_id ? (
            <>
              <span className="text-white/25">·</span>
              <span className="font-mono truncate" title={t.run_id}>
                run {t.run_id.slice(0, 8)}
              </span>
            </>
          ) : null}
          {t.note ? (
            <>
              <span className="text-white/25">·</span>
              <span className="truncate">{t.note}</span>
            </>
          ) : null}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className={`tabular-nums ${t.delta < 0 ? "text-white" : "text-[#a6ecc8]"}`}>
          {t.delta > 0 ? "+" : ""}
          {t.delta}
        </div>
        <div className="text-[11px] tabular-nums text-white/35">balance {t.balance_after}</div>
      </div>
    </li>
  );
}

export function RunList({
  runs,
  creditsByRun,
  preview = runs.length,
  expanded,
}: {
  runs: RunSummary[];
  creditsByRun?: Map<string, number>;
  preview?: number;
  expanded?: boolean;
}) {
  if (runs.length === 0) return <Empty>No research runs yet. Runs you start in any tool appear here.</Empty>;
  const shown = expanded || preview >= runs.length ? runs : runs.slice(0, preview);
  return (
    <ul className="divide-y divide-white/[0.06]">
      {shown.map((r) => {
        const href = runHref(r);
        const credits = creditsByRun?.get(r.id);
        const body = (
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <div className="truncate text-sm text-white/85">{r.label}</div>
              <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-white/40">
                <span className="capitalize">{r.tool.replace(/_/g, " ")}</span>
                <span className="text-white/25">·</span>
                <span>{formatDateTime(r.created_at)}</span>
              </div>
              {r.error_summary && <div className="mt-1 line-clamp-1 text-xs text-red-300/80">{r.error_summary}</div>}
            </div>
            <div className="shrink-0 text-right">
              <div className={`text-xs capitalize ${STATUS_STYLE[r.status] ?? "text-white/55"}`}>{r.status}</div>
              <div className="text-[11px] tabular-nums text-white/40">
                {credits == null ? "not charged" : credits === 0 ? "no charge" : `${Math.abs(credits)} cr`}
              </div>
            </div>
          </div>
        );
        return (
          <li key={r.id}>
            {href ? (
              <Link to={href} className="block rounded-lg transition hover:bg-white/[0.03]">
                {body}
              </Link>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CreditsSection({
  credits,
  plans,
  profile,
}: {
  credits: Loadable<CreditSummary>;
  plans: Loadable<PlanCatalogue>;
  profile: Loadable<AccountProfile>;
}) {
  const c = credits.data;
  const enforced = c?.mode === "enforce";
  const unlimited = Boolean(c?.unlimited);
  const last30 = c?.daily.reduce((s, d) => s + d.credits, 0) ?? 0;
  const [txExpanded, setTxExpanded] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  const txPreview = 8;
  const txs = c?.transactions ?? [];
  const shownTx = txExpanded || txs.length <= txPreview ? txs : txs.slice(0, txPreview);
  const admin = useIsAdmin();
  const userId = useAuth().user?.id ?? null;
  const refreshCredits = useCreditsStore((s) => s.refresh);
  const beta = useCreditsStore((s) => s.beta);
  const closedBeta = isClosedBeta(beta) || plans.data?.operating_mode === "closed_beta";
  const checkoutOn = plans.data?.billing_available === true && !closedBeta;
  const zeroHint = !unlimited && (c?.balance ?? 0) <= 0 ? zeroCreditMessage(c?.zero_credit_reason) : null;
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  useEffect(() => {
    let live = true;
    fetchApi("/api/billing/catalog")
      .then((r) => (r.ok ? (r.json() as Promise<BillingCatalog>) : Promise.reject()))
      .then((body) => live && setCatalog(body))
      .catch(() => live && setCatalog(null));
    return () => {
      live = false;
    };
  }, []);
  const packs = catalog?.packs ?? [];
  const upgrades = (catalog?.tiers ?? []).filter((p) => p.id !== c?.plan.plan_id);

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4 sm:p-5">
        {credits.error && <Notice kind="error">{credits.error}</Notice>}
        {!c && !credits.error ? (
          <LoadingRegion label="Loading credit balance">
            <SkeletonStatGrid />
          </LoadingRegion>
        ) : null}
        {c ? (
          <>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-[0.16em] text-white/40">Research allowance</p>
                <p className="mt-1 font-digits text-[40px] font-light leading-none tracking-tight text-[#FAFAFA]">
                  {unlimited ? "Unlimited" : enforced ? c.balance.toLocaleString() : "—"}
                </p>
                <p className="mt-2 text-[13px] text-white/55">
                  {c.plan.name}
                  {unlimited || c.beta_access?.state === "administrator" ? " · Administrator" : ""}
                  {" · "}
                  {closedBeta ? "Closed beta" : plans.data?.operating_mode === "commercial" ? "Commercial" : "Beta"}
                  {c.beta_access?.state === "admitted" ? " · Admitted" : ""}
                  {c.beta_access?.state === "pending" || c.beta_access?.state === "registered" ? " · Awaiting admission" : ""}
                  {c.beta_access?.state === "suspended" ? " · Suspended" : ""}
                </p>
                <p className="mt-1 text-[12.5px] text-white/45">
                  Recorded balance {c.balance.toLocaleString()} · Allocated {c.totals.allocated.toLocaleString()} · Consumed{" "}
                  {c.totals.consumed.toLocaleString()}
                </p>
                {unlimited ? (
                  <p className="mt-2 text-[12.5px] text-[#A6ECC8]">
                    Administrator research is not charged against the recorded ledger balance.
                  </p>
                ) : zeroHint ? (
                  <p className="mt-2 text-[12.5px] text-white/60">{zeroHint}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href="#earn-credits"
                  className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]"
                >
                  Earn credits
                </a>
                <a
                  href="#buy-credits"
                  className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 px-4 text-[13px] font-medium text-[#FAFAFA]"
                >
                  Buy credits
                </a>
                <a
                  href="#upgrade-plan"
                  className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 px-4 text-[13px] font-medium text-[#FAFAFA]"
                >
                  Upgrade plan
                </a>
                {admin && userId ? (
                  <AdminCreditGrant
                    userId={userId}
                    recipientLabel="your administrator account"
                    onGranted={() => {
                      credits.reload();
                      void refreshCredits();
                    }}
                  />
                ) : null}
              </div>
            </div>
            {closedBeta ? (
              <p className="mt-4 text-[12.5px] text-white/50">Purchasing and subscription upgrades become available at commercial launch.</p>
            ) : null}
          </>
        ) : null}
      </section>

      <section id="earn-credits" className="space-y-4">
        <h2 className="text-[15px] font-medium text-[#FAFAFA]">Credit acquisition</h2>
        <EarnTab />
        <div className="grid gap-3 lg:grid-cols-2">
          <div id="buy-credits">
          <Card title="Credit packages">
            {packs.length === 0 ? (
              <p className="text-sm text-white/55">Credit packages follow the existing pricing catalogue.</p>
            ) : (
              <ul className="divide-y divide-white/[0.06]">
                {packs.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="text-white/80">{p.name}</span>
                    <span className="tabular-nums text-white">
                      {p.credits.toLocaleString()} credits · {formatMinor(p.price.amount_minor, p.price.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-[12.5px] text-white/45">
              {closedBeta ? "Package checkout is unavailable during closed beta." : checkoutOn ? "Checkout uses the existing billing flow." : "Checkout is not operational."}
            </p>
            <Link to="/products#pricing" className="mt-2 inline-block text-[12.5px] text-[#A6ECC8] hover:underline">
              View public pricing
            </Link>
          </Card>
          </div>
          <div id="upgrade-plan">
          <Card title="Subscription upgrades">
            {upgrades.length === 0 ? (
              <p className="text-sm text-white/55">No additional plans are listed.</p>
            ) : (
              <ul className="divide-y divide-white/[0.06]">
                {upgrades.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="text-white/80">{p.name}</span>
                    <span className="text-white/50">
                      {formatMinor(p.price.amount_minor, p.price.currency)} / {p.price.interval ?? "month"} · {p.monthly_credits.toLocaleString()} credits
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-[12.5px] text-white/45">
              {closedBeta ? "Plan upgrades become available at commercial launch." : "Plan changes use the existing plan catalogue."}
            </p>
            <Link to="/products#pricing" className="mt-2 inline-block text-[12.5px] text-[#A6ECC8] hover:underline">
              Compare plans
            </Link>
          </Card>
          </div>
        </div>
        <PlanTab profile={profile} plans={plans} credits={credits} />
      </section>

      <section className="space-y-4">
        <h2 className="text-[15px] font-medium text-[#FAFAFA]">Usage and history</h2>
        {c ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Allocated" value={c.totals.allocated.toLocaleString()} />
            <Stat label="Consumed" value={c.totals.consumed.toLocaleString()} hint={c.totals.refunded ? `${c.totals.refunded} refunded` : undefined} />
            <Stat label="Used, last 30 days" value={last30.toLocaleString()} />
            <Stat label="Ledger entries" value={String(txs.length)} />
          </div>
        ) : null}

        <Card title="Transaction ledger">
          {txs.length === 0 ? (
            <Empty>No credit transactions yet. Allocations, run charges, refunds and rewards will appear here.</Empty>
          ) : (
            <>
              <ul className="divide-y divide-white/[0.06]">
                {shownTx.map((t) => (
                  <TransactionRow key={t.id} t={t} />
                ))}
              </ul>
              {txs.length > txPreview ? (
                <button
                  type="button"
                  onClick={() => setTxExpanded((v) => !v)}
                  className="mt-3 text-sm font-medium text-white/55 underline-offset-4 hover:text-white hover:underline"
                >
                  {txExpanded ? "Show less" : `Show more (${txs.length - txPreview} more)`}
                </button>
              ) : null}
            </>
          )}
        </Card>

        {c && c.by_tool.length > 0 ? (
          <Card title="Credits by tool">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-white/40">
                  <th className="pb-2 font-normal">Tool</th>
                  <th className="pb-2 text-right font-normal">Runs charged</th>
                  <th className="pb-2 text-right font-normal">Credits</th>
                </tr>
              </thead>
              <tbody>
                {c.by_tool.map((t) => (
                  <tr key={t.tool} className="border-t border-white/[0.06]">
                    <td className="py-2.5 text-white/80">{t.label}</td>
                    <td className="py-2.5 text-right tabular-nums text-white/60">{t.runs}</td>
                    <td className="py-2.5 text-right tabular-nums text-white">{t.credits}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}

        {plans.data ? (
          <Card
            title="Cost per run"
            action={
              <button type="button" onClick={() => setCostOpen((v) => !v)} className="text-sm text-white/55 hover:text-white">
                {costOpen ? "Hide" : "Show"}
              </button>
            }
          >
            {costOpen ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {plans.data.run_costs.map((r) => (
                  <div key={r.tool} className="flex items-center justify-between rounded-xl border border-white/[0.07] px-4 py-2.5 text-sm">
                    <span className="text-white/70">{r.label}</span>
                    <span className="tabular-nums text-white">{r.credits} credits</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-white/50">Server prices for each research tool.</p>
            )}
          </Card>
        ) : null}
      </section>
    </div>
  );
}

function ActivitySection({ usage, credits }: { usage: Loadable<Usage>; credits: Loadable<CreditSummary> }) {
  const u = usage.data;
  const [expanded, setExpanded] = useState(false);
  const creditsByRun = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of credits.data?.transactions ?? []) {
      if (t.run_id && t.reason === "charge") m.set(t.run_id, (m.get(t.run_id) ?? 0) + t.delta);
    }
    return m;
  }, [credits.data]);

  if (usage.error) {
    return (
      <Card title="Research activity">
        <Notice kind="error">{usage.error}</Notice>
      </Card>
    );
  }
  if (!u) {
    return (
      <Card title="Research activity">
        <LoadingRegion label="Loading research activity" className="space-y-6">
          <SkeletonStatGrid />
          <SkeletonChart height={120} />
        </LoadingRegion>
      </Card>
    );
  }
  const more = Math.max(0, u.recent.length - RECENT_PREVIEW);
  return (
    <>
      <Card title="Research activity">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Runs" value={u.totals.runs} />
          <Stat label="Completed" value={u.totals.succeeded} />
          <Stat label="Failed or interrupted" value={u.totals.failed} />
          <Stat label="Cancelled" value={u.totals.cancelled} hint={u.totals.active ? `${u.totals.active} in progress` : undefined} />
        </div>
        {u.totals.runs > 0 ? (
          <div className="mt-4">
            <BarChart
              label="Runs per week, last 12 weeks"
              unit="runs"
              data={u.weekly.map((w) => ({ key: w.week, label: shortDate(w.week), value: w.runs }))}
            />
          </div>
        ) : null}
      </Card>

      <Card title="Recent runs">
        <RunList runs={u.recent} creditsByRun={creditsByRun} preview={RECENT_PREVIEW} expanded={expanded} />
        {more > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-3 text-sm font-medium text-white/55 underline-offset-4 hover:text-white hover:underline"
          >
            {expanded ? "Show less" : `Show more (${more} more)`}
          </button>
        ) : null}
      </Card>
    </>
  );
}

export function UsageTab({
  credits,
  usage,
  plans,
  profile,
}: {
  credits: Loadable<CreditSummary>;
  usage: Loadable<Usage>;
  plans: Loadable<PlanCatalogue>;
  profile: Loadable<AccountProfile>;
}) {
  return (
    <div className="space-y-6">
      <CreditsSection credits={credits} plans={plans} profile={profile} />
      <ActivitySection usage={usage} credits={credits} />
    </div>
  );
}
