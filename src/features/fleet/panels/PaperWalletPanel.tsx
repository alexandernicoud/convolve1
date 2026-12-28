import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  paperWalletApi,
  type PaperWalletCompartment,
  type PaperWalletLedgerEntry,
  type PaperWalletSummary,
} from "@/lib/api";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { WarningNote } from "@/features/workspace/fields";

const LEDGER_PAGE_SIZE = 10;
const SUPPORTED_CCYS = ["USD", "EUR", "CHF", "GBP"] as const;

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function fmtAmt(v: number | null | undefined, ccy: string, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = v < 0 ? "-" : signed && v > 0 ? "+" : "";
  return `${sign}${ccy} ${abs}`;
}

function eventLabel(evt: string): string {
  switch (evt) {
    case "initial_funding":
      return "Initial virtual funding";
    case "external_funding":
      return "Added virtual funds";
    case "external_withdrawal":
      return "Removed virtual funds";
    case "bot_initial_allocation":
      return "Initial bot allocation";
    case "bot_capital_addition":
      return "Bot capital addition";
    case "bot_capital_return":
      return "Bot idle cash return";
    case "bot_final_return":
      return "Final bot closure return";
    case "migration_opening_balance":
      return "Migration opening balance";
    case "compensation_reversal":
      return "Accounting reversal";
    default:
      return evt;
  }
}

export function PaperWalletPanel({
  onMutated,
  selectedCurrency,
  onCurrencyChange,
}: {
  onMutated?: () => void;
  selectedCurrency?: string | null;
  onCurrencyChange?: (ccy: string) => void;
}) {
  const [summary, setSummary] = useState<PaperWalletSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [internalCcy, setInternalCcy] = useState<string>("USD");
  const selectedCcy = selectedCurrency ?? internalCcy;
  const setSelectedCcy = useCallback(
    (c: string) => {
      setInternalCcy(c);
      onCurrencyChange?.(c);
    },
    [onCurrencyChange],
  );

  // Wallet action drawer state ("fund" | "withdraw" | null)
  const [actionMode, setActionMode] = useState<"fund" | "withdraw" | null>(null);
  const [amountInput, setAmountInput] = useState("10000");
  const [reasonInput, setReasonInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Collapsible ledger & bot-allocation views
  const [showLedger, setShowLedger] = useState(false);
  const [ledgerFilter, setLedgerFilter] = useState<"all" | "external" | "internal">("all");
  const [ledgerOffset, setLedgerOffset] = useState(0);
  const [ledgerEntries, setLedgerEntries] = useState<PaperWalletLedgerEntry[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [showAllocations, setShowAllocations] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await paperWalletApi.getSummary();
      setSummary(res);
      if (res.compartments.length > 0 && !res.compartments.some((c) => c.currency === selectedCcy)) {
        setSelectedCcy(res.primary_currency || res.compartments[0].currency);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Paper wallet could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [selectedCcy]);

  const loadLedger = useCallback(async (offset = 0) => {
    setLedgerLoading(true);
    try {
      const res = await paperWalletApi.getLedger({
        currency: selectedCcy,
        limit: LEDGER_PAGE_SIZE,
        offset,
      });
      setLedgerEntries(res.entries);
      setLedgerTotal(res.total);
      setLedgerOffset(res.offset);
    } catch {
      setLedgerEntries([]);
    } finally {
      setLedgerLoading(false);
    }
  }, [selectedCcy]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (showLedger) {
      void loadLedger(0);
    }
  }, [showLedger, loadLedger]);

  const compartment: PaperWalletCompartment | null =
    summary?.compartments.find((c) => c.currency === selectedCcy) ?? summary?.compartments[0] ?? null;

  const submitWalletAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionMode) return;
    setActionError(null);
    setActionNotice(null);
    const parsed = parseFloat(amountInput.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setActionError("Enter a positive virtual amount.");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        currency: selectedCcy,
        amount: parsed,
        idempotency_key: makeIdempotencyKey(actionMode === "fund" ? "wallet-fund" : "wallet-withdraw"),
        reason: reasonInput.trim() || undefined,
      };
      const res = actionMode === "fund"
        ? await paperWalletApi.fund(payload)
        : await paperWalletApi.withdraw(payload);
      setSummary(res.summary);
      setActionNotice(
        actionMode === "fund"
          ? `Added ${fmtAmt(parsed, selectedCcy)} of virtual paper funds to unallocated wallet cash.`
          : `Removed ${fmtAmt(parsed, selectedCcy)} from unallocated virtual paper wallet cash.`,
      );
      setReasonInput("");
      setActionMode(null);
      if (showLedger) void loadLedger(0);
      onMutated?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Wallet operation failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !summary) {
    return (
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3" aria-label="Paper account wallet">
        <p className="text-[12.5px] text-[#FAFAFA]/55">Loading authoritative paper wallet…</p>
      </section>
    );
  }

  if (error && !summary) {
    return (
      <section className="rounded-xl border border-[#FCA5A5]/35 bg-[#0D0D0D] px-4 py-3" aria-label="Paper account wallet">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] text-[#FCA5A5]">Paper wallet is unavailable ({error}). Balances are not shown as zero.</p>
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="rounded-md border border-[#2E2E2E] px-2.5 py-1 text-[12px] text-[#FAFAFA] hover:border-white/30"
          >
            Try again
          </button>
        </div>
      </section>
    );
  }

  if (!summary || !compartment) return null;

  const ccy = compartment.currency;
  const accountMetrics: WorkspaceMetric[] = [
    {
      id: "acct-equity",
      label: "Total paper equity",
      value: fmtAmt(compartment.account_equity, ccy),
      note: `Wallet ${fmtAmt(compartment.unallocated_cash, ccy)} + Bots ${fmtAmt(compartment.active_bots_equity, ccy)}`,
    },
    {
      id: "acct-unalloc",
      label: "Unallocated wallet cash",
      value: fmtAmt(compartment.unallocated_cash, ccy),
      note: compartment.initialized ? "Available for new bots or top-ups" : "Not yet initialized — add virtual funds",
    },
    {
      id: "acct-alloc",
      label: "Allocated bot capital",
      value: fmtAmt(compartment.allocated_bot_capital, ccy),
      note: `Bot cash ${fmtAmt(compartment.bot_held_cash, ccy)} (${fmtAmt(compartment.reserved_bot_cash, ccy)} reserved)`,
    },
    {
      id: "acct-invested",
      label: "Invested market value",
      value: fmtAmt(compartment.invested_market_value, ccy),
    },
    {
      id: "acct-pnl",
      label: "Net trading P&L",
      value: fmtAmt(compartment.net_trading_pnl, ccy, true),
      tone: compartment.net_trading_pnl < 0 ? "negative" : undefined,
      note: `Realised ${fmtAmt(compartment.realized_pnl, ccy, true)} · Unrealised ${fmtAmt(compartment.unrealized_pnl, ccy, true)}`,
    },
  ];

  // Distribution bar components: Unallocated wallet cash + Bot idle cash + Bot pending reserves + Open market value = Total account equity
  const barTotal = Math.max(
    0,
    compartment.unallocated_cash +
      compartment.bot_idle_cash +
      compartment.reserved_bot_cash +
      compartment.invested_market_value,
  );
  const pct = (v: number) => (barTotal > 1e-6 ? Math.max(0, Math.min(100, (v / barTotal) * 100)) : 0);

  const visibleLedger = ledgerEntries.filter((e) => {
    if (ledgerFilter === "external") return e.is_external_flow;
    if (ledgerFilter === "internal") return !e.is_external_flow;
    return true;
  });

  const ccyBots = summary.bots.filter((b) => b.currency === ccy);

  return (
    <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3.5 sm:p-4" aria-label="Paper account wallet">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Paper account &amp; wallet</h2>
          <span className="rounded border border-white/15 bg-[#141414] px-1.5 py-0.5 text-[11px] text-[#FAFAFA]/70">
            Virtual paper funds only
          </span>
          <WorkspaceInfo label="About Convolve paper wallet accounting">
            <p>{summary.disclosure}</p>
            <p>
              Account equity equals unallocated wallet cash plus current bot equity. Internal transfers between wallet
              and bots conserve account equity and never count as trading P&amp;L.
            </p>
            <p>
              Pending entry reserves are a subdivision of bot-held cash and are never double-counted as separate assets.
            </p>
          </WorkspaceInfo>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Paper wallet currency compartment"
            value={selectedCcy}
            onChange={(e) => {
              setSelectedCcy(e.target.value);
              setActionError(null);
              setActionNotice(null);
            }}
            className="h-7 rounded-md border border-[#2E2E2E] bg-[#141414] px-2 text-[12px] text-[#FAFAFA]"
          >
            {Array.from(new Set([...summary.compartments.map((c) => c.currency), ...SUPPORTED_CCYS])).map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setActionMode(actionMode === "fund" ? null : "fund");
              setActionError(null);
              setActionNotice(null);
            }}
            className="h-7 rounded-md bg-[#FAFAFA] px-2.5 text-[12px] font-medium text-[#050505] hover:bg-white/90"
          >
            Add virtual funds
          </button>
          <button
            type="button"
            disabled={compartment.unallocated_cash <= 0}
            onClick={() => {
              setActionMode(actionMode === "withdraw" ? null : "withdraw");
              setActionError(null);
              setActionNotice(null);
            }}
            className="h-7 rounded-md border border-[#2E2E2E] bg-[#141414] px-2.5 text-[12px] font-medium text-[#FAFAFA]/85 hover:border-white/30 disabled:opacity-40"
          >
            Remove unallocated
          </button>
        </div>
      </div>

      {!summary.reconciliation.reconciled ? (
        <div className="mb-2.5">
          <WarningNote>
            Accounting reconciliation diagnostic: {summary.reconciliation.discrepancies.join(" ")}
          </WarningNote>
        </div>
      ) : null}

      {summary.multi_currency_note ? (
        <p className="mb-2 text-[12px] text-[#FCD34D]">{summary.multi_currency_note}</p>
      ) : null}

      {compartment.legacy_pre_d4_bot_count > 0 ? (
        <p className="mb-2 text-[12px] text-[#FAFAFA]/60">
          Includes {compartment.legacy_pre_d4_bot_count} historical pre-wallet bot(s) ({fmtAmt(compartment.legacy_pre_d4_bot_capital, ccy)} opening bot capital preserved without inventing historical unallocated wallet cash).
        </p>
      ) : null}

      {actionNotice ? (
        <p className="mb-2.5 rounded-lg border border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.06] px-3 py-1.5 text-[12px] text-[#A6ECC8]">
          {actionNotice}
        </p>
      ) : null}

      {actionMode ? (
        <form
          onSubmit={submitWalletAction}
          className="mb-3 rounded-lg border border-[#2E2E2E] bg-[#141414] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[12.5px] font-medium text-[#FAFAFA]">
              {actionMode === "fund"
                ? `Add simulated ${ccy} paper funds`
                : `Remove unallocated simulated ${ccy} funds`}
            </h3>
            <span className="text-[11.5px] text-[#FAFAFA]/55">
              Simulated paper capital only · No real money or bank transfer
            </span>
          </div>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
            <label className="block">
              <span className="sr-only">Amount ({ccy})</span>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder={`Amount (${ccy})`}
                className="h-8 w-full rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 font-digits text-[12.5px] text-[#FAFAFA]"
              />
            </label>
            <label className="block">
              <span className="sr-only">Optional reason</span>
              <input
                type="text"
                maxLength={200}
                value={reasonInput}
                onChange={(e) => setReasonInput(e.target.value)}
                placeholder={
                  actionMode === "fund"
                    ? "Optional note (e.g. Q1 research paper budget)"
                    : `Max eligible unallocated: ${fmtAmt(compartment.unallocated_cash, ccy)}`
                }
                className="h-8 w-full rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 text-[12.5px] text-[#FAFAFA]"
              />
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={submitting}
                className="h-8 rounded-md bg-[#FAFAFA] px-3 text-[12px] font-medium text-[#050505] hover:bg-white/90 disabled:opacity-50"
              >
                {submitting ? "Recording…" : actionMode === "fund" ? "Confirm virtual funding" : "Confirm removal"}
              </button>
              <button
                type="button"
                onClick={() => setActionMode(null)}
                className="h-8 rounded-md border border-[#2E2E2E] px-2.5 text-[12px] text-[#FAFAFA]/75 hover:text-[#FAFAFA]"
              >
                Cancel
              </button>
            </div>
          </div>
          {actionMode === "withdraw" ? (
            <p className="mt-1.5 text-[11.5px] text-[#FAFAFA]/55">
              Only unallocated wallet cash ({fmtAmt(compartment.unallocated_cash, ccy)}) can be removed here. Bot-allocated funds and open positions are never touched.
            </p>
          ) : null}
          {actionError ? <p className="mt-1.5 text-[12px] text-[#FCA5A5]">{actionError}</p> : null}
        </form>
      ) : null}

      <MetricStrip metrics={accountMetrics} label={`Paper account totals (${ccy})`} />

      {/* Capital allocation visual bar — pending reserves are shown as a subdivision of bot-held cash (never double-counted) */}
      <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#141414]/60 px-3 py-2">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#FAFAFA]/65">
          <span>Capital distribution ({ccy})</span>
          <span className="font-digits tabular-nums">
            Net external virtual contributions: {fmtAmt(compartment.net_external_contributions, ccy)} · Commissions: {fmtAmt(compartment.total_commissions, ccy)}
          </span>
        </div>
        {barTotal > 1e-6 ? (
          <>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/[0.07]" role="img" aria-label="Paper capital distribution">
              <div style={{ width: `${pct(compartment.unallocated_cash)}%` }} className="bg-[#FAFAFA]/80" title={`Unallocated wallet cash: ${fmtAmt(compartment.unallocated_cash, ccy)}`} />
              <div style={{ width: `${pct(compartment.bot_idle_cash)}%` }} className="bg-[#A6ECC8]" title={`Bot idle cash: ${fmtAmt(compartment.bot_idle_cash, ccy)}`} />
              <div style={{ width: `${pct(compartment.reserved_bot_cash)}%` }} className="bg-[#FCD34D]" title={`Pending entry reserves (inside bot cash): ${fmtAmt(compartment.reserved_bot_cash, ccy)}`} />
              <div style={{ width: `${pct(compartment.invested_market_value)}%` }} className="bg-[#93C5FD]" title={`Invested open market value: ${fmtAmt(compartment.invested_market_value, ccy)}`} />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-[#FAFAFA]/65">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#FAFAFA]/80" />
                Wallet cash: <strong className="font-digits tabular-nums text-[#FAFAFA]">{fmtAmt(compartment.unallocated_cash, ccy)}</strong> ({pct(compartment.unallocated_cash).toFixed(1)}%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#A6ECC8]" />
                Bot idle cash: <strong className="font-digits tabular-nums text-[#FAFAFA]">{fmtAmt(compartment.bot_idle_cash, ccy)}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#FCD34D]" />
                Bot pending reserves: <strong className="font-digits tabular-nums text-[#FAFAFA]">{fmtAmt(compartment.reserved_bot_cash, ccy)}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#93C5FD]" />
                Open market value: <strong className="font-digits tabular-nums text-[#FAFAFA]">{fmtAmt(compartment.invested_market_value, ccy)}</strong>
              </span>
            </div>
          </>
        ) : (
          <p className="text-[12px] text-[#FAFAFA]/55">
            No {ccy} virtual paper capital recorded yet. Use <strong>Add virtual funds</strong> above to initialize this compartment explicitly.
          </p>
        )}
      </div>

      {/* Compact toggles for bot allocation breakdown & append-only ledger */}
      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[12px]">
        <button
          type="button"
          onClick={() => setShowAllocations((v) => !v)}
          className="text-[#FAFAFA]/75 underline underline-offset-2 hover:text-[#FAFAFA]"
        >
          {showAllocations ? "Hide bot capital breakdown" : `Bot capital breakdown (${ccyBots.length})`}
        </button>
        <button
          type="button"
          onClick={() => setShowLedger((v) => !v)}
          className="text-[#FAFAFA]/75 underline underline-offset-2 hover:text-[#FAFAFA]"
        >
          {showLedger ? "Hide capital ledger" : "View capital ledger"}
        </button>
      </div>

      {showAllocations ? (
        <div className="mt-2.5 overflow-x-auto rounded-lg border border-white/[0.08]">
          {ccyBots.length === 0 ? (
            <p className="px-3 py-2.5 text-[12px] text-[#FAFAFA]/55">No bots deployed in {ccy} yet.</p>
          ) : (
            <table className="w-full min-w-[680px] text-left text-[12px]">
              <thead className="border-b border-white/[0.08] bg-[#141414] text-[#FAFAFA]/60">
                <tr>
                  <th className="px-2.5 py-1.5 font-medium">Bot</th>
                  <th className="px-2.5 py-1.5 font-medium">State</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Net contributed</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Current equity</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Idle cash</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Reserved</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Exposure</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Realised / Unrealised</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] text-[#FAFAFA]/85">
                {ccyBots.map((b) => (
                  <tr key={b.bot_id} className="hover:bg-white/[0.02]">
                    <td className="px-2.5 py-1.5">
                      <Link to={`/tools/deploy/fleet/bots/${b.bot_id}`} className="font-medium text-[#FAFAFA] hover:underline">
                        {b.bot_name}
                      </Link>{" "}
                      <span className="text-[#FAFAFA]/50">{b.symbol}</span>
                    </td>
                    <td className="px-2.5 py-1.5 capitalize text-[#FAFAFA]/70">
                      {b.lifecycle_state}
                      {b.final_capital_returned_at ? " (returned)" : ""}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{fmtAmt(b.net_contributed_capital, ccy)}</td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{fmtAmt(b.current_equity, ccy)}</td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{fmtAmt(b.available_cash, ccy)}</td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{fmtAmt(b.reserved_cash, ccy)}</td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{b.gross_exposure_pct.toFixed(1)}%</td>
                    <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">
                      {fmtAmt(b.realized_pnl, ccy, true)} / {fmtAmt(b.unrealized_pnl, ccy, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      {showLedger ? (
        <div className="mt-2.5 rounded-lg border border-white/[0.08] bg-[#141414]/40 p-2.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-md border border-[#2E2E2E] bg-[#0D0D0D] p-0.5 text-[11.5px]">
              {(["all", "external", "internal"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLedgerFilter(f)}
                  className={`rounded px-2 py-0.5 capitalize ${
                    ledgerFilter === f ? "bg-[#FAFAFA] text-[#050505]" : "text-[#FAFAFA]/65 hover:text-[#FAFAFA]"
                  }`}
                >
                  {f === "all" ? "All entries" : f === "external" ? "External virtual flows" : "Internal bot transfers"}
                </button>
              ))}
            </div>
            <span className="text-[11.5px] text-[#FAFAFA]/50">
              Append-only ledger · {ledgerTotal} total record(s) in {ccy}
            </span>
          </div>

          {ledgerLoading ? (
            <p className="py-2 text-[12px] text-[#FAFAFA]/55">Loading ledger…</p>
          ) : visibleLedger.length === 0 ? (
            <p className="py-2 text-[12px] text-[#FAFAFA]/55">No matching capital events recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[12px]">
                <thead className="border-b border-white/[0.08] text-[#FAFAFA]/55">
                  <tr>
                    <th className="px-2 py-1 font-medium">Date (UTC)</th>
                    <th className="px-2 py-1 font-medium">Event</th>
                    <th className="px-2 py-1 font-medium">Route</th>
                    <th className="px-2 py-1 font-medium">Bot</th>
                    <th className="px-2 py-1 text-right font-medium">Amount</th>
                    <th className="px-2 py-1 text-right font-medium">Wallet impact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-[#FAFAFA]/85">
                  {visibleLedger.map((e) => (
                    <tr key={e.id}>
                      <td className="px-2 py-1.5 font-digits text-[11.5px] text-[#FAFAFA]/60">
                        {e.effective_at ? e.effective_at.slice(0, 16).replace("T", " ") : "—"}
                      </td>
                      <td className="px-2 py-1.5">
                        <span>{eventLabel(e.event_type)}</span>
                        <span className="ml-1.5 rounded bg-white/[0.06] px-1 py-0.5 text-[10.5px] text-[#FAFAFA]/55">
                          {e.is_external_flow ? "External" : "Internal"}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-[#FAFAFA]/60">
                        {e.source_compartment} → {e.destination_compartment}
                      </td>
                      <td className="px-2 py-1.5">
                        {e.bot_id ? (
                          <Link to={`/tools/deploy/fleet/bots/${e.bot_id}`} className="underline underline-offset-2">
                            {e.bot_name || e.bot_id.slice(0, 8)}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right font-digits tabular-nums">{fmtAmt(e.amount, e.currency)}</td>
                      <td className="px-2 py-1.5 text-right font-digits tabular-nums text-[#FAFAFA]/80">
                        {fmtAmt(e.wallet_delta, e.currency, true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {ledgerTotal > LEDGER_PAGE_SIZE ? (
            <div className="mt-2 flex items-center justify-end gap-2 text-[11.5px]">
              <button
                type="button"
                disabled={ledgerOffset <= 0}
                onClick={() => void loadLedger(Math.max(0, ledgerOffset - LEDGER_PAGE_SIZE))}
                className="rounded border border-[#2E2E2E] px-2 py-0.5 text-[#FAFAFA]/75 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={ledgerOffset + LEDGER_PAGE_SIZE >= ledgerTotal}
                onClick={() => void loadLedger(ledgerOffset + LEDGER_PAGE_SIZE)}
                className="rounded border border-[#2E2E2E] px-2 py-0.5 text-[#FAFAFA]/75 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
