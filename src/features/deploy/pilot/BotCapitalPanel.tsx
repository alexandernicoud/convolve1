import { useCallback, useEffect, useState } from "react";
import {
  paperWalletApi,
  type BotTransferableState,
  type PaperWalletLedgerEntry,
} from "@/lib/api";

function makeKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function fmt(v: number, ccy: string, signed = false): string {
  const abs = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = v < 0 ? "-" : signed && v > 0 ? "+" : "";
  return `${sign}${abs} ${ccy}`;
}

export function BotCapitalPanel({
  botId,
  returnMethodology,
  onChanged,
}: {
  botId: string;
  returnMethodology?: string;
  onChanged?: () => void;
}) {
  const [state, setState] = useState<BotTransferableState | null>(null);
  const [history, setHistory] = useState<PaperWalletLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<"add" | "return" | null>(null);
  const [amount, setAmount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [opError, setOpError] = useState<string | null>(null);
  const [opNotice, setOpNotice] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tr, led] = await Promise.all([
        paperWalletApi.getBotTransferable(botId),
        paperWalletApi.getLedger({ bot_id: botId, limit: 25 }),
      ]);
      setState(tr);
      setHistory(led.entries);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Capital transfer state unavailable.");
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading && !state) {
    return (
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3" aria-label="Bot capital transfers">
        <p className="text-[12.5px] text-[#FAFAFA]/55">Loading authoritative bot capital accounting…</p>
      </section>
    );
  }
  if (error || !state) {
    return (
      <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3" aria-label="Bot capital transfers">
        <p className="text-[12.5px] text-[#FCA5A5]">Bot capital accounting unavailable{error ? `: ${error}` : ""}.</p>
      </section>
    );
  }

  const ccy = state.currency || "USD";
  const parsedAmt = parseFloat(amount.replace(",", "."));
  const validAmt = Number.isFinite(parsedAmt) && parsedAmt > 0;

  // Live pre-confirmation projection
  const projectedBotCash =
    validAmt && mode === "add"
      ? state.current_cash + parsedAmt
      : validAmt && mode === "return"
        ? state.current_cash - parsedAmt
        : null;
  const projectedWalletCash =
    validAmt && mode === "add"
      ? state.wallet_unallocated_cash - parsedAmt
      : validAmt && mode === "return"
        ? state.wallet_unallocated_cash + parsedAmt
        : null;
  const projectedEquity =
    validAmt && mode === "add"
      ? state.current_equity + parsedAmt
      : validAmt && mode === "return"
        ? state.current_equity - parsedAmt
        : null;
  const projectedExpPct =
    projectedEquity != null && projectedEquity > 1e-6
      ? (state.open_market_value / projectedEquity) * 100
      : null;

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mode || !validAmt) {
      setOpError("Enter a positive amount.");
      return;
    }
    setOpError(null);
    setOpNotice(null);
    setSubmitting(true);
    try {
      const key = makeKey(mode === "add" ? `bot-add-${botId.slice(0, 8)}` : `bot-ret-${botId.slice(0, 8)}`);
      if (mode === "add") {
        const res = await paperWalletApi.addBotCapital(botId, { amount: parsedAmt, idempotency_key: key });
        setState(res.transferable);
        setOpNotice(`Allocated ${fmt(parsedAmt, ccy)} from paper wallet to this bot. Effective for future sizing decisions.`);
      } else {
        const res = await paperWalletApi.returnBotCapital(botId, { amount: parsedAmt, idempotency_key: key });
        setState(res.transferable);
        setOpNotice(`Returned ${fmt(parsedAmt, ccy)} of idle bot cash back to your paper wallet.`);
      }
      setAmount("");
      setMode(null);
      const led = await paperWalletApi.getLedger({ bot_id: botId, limit: 25 });
      setHistory(led.entries);
      onChanged?.();
    } catch (err) {
      setOpError(err instanceof Error ? err.message : "Transfer failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4" aria-label="Bot capital management">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[13.5px] font-medium text-[#FAFAFA]">Capital allocation &amp; transfers ({ccy})</h3>
          <p className="text-[12px] text-[#FAFAFA]/55">
            Original starting capital remains immutable provenance. Internal transfers never resize open lots or count as trading P&amp;L.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!state.can_add_capital}
            onClick={() => {
              setMode(mode === "add" ? null : "add");
              setAmount("");
              setOpError(null);
            }}
            className="h-7 rounded-md bg-[#FAFAFA] px-2.5 text-[12px] font-medium text-[#050505] hover:bg-white/90 disabled:opacity-40"
          >
            Add capital
          </button>
          <button
            type="button"
            disabled={!state.can_return_capital}
            onClick={() => {
              setMode(mode === "return" ? null : "return");
              setAmount(state.returnable_cash > 0 ? String(Math.floor(state.returnable_cash * 100) / 100) : "");
              setOpError(null);
            }}
            className="h-7 rounded-md border border-[#2E2E2E] bg-[#141414] px-2.5 text-[12px] font-medium text-[#FAFAFA]/85 hover:border-white/30 disabled:opacity-40"
          >
            Return idle cash
          </button>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Original allocation</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{fmt(state.original_starting_capital, ccy)}</dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Later additions</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{fmt(state.additional_capital_contributed, ccy)}</dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Returned to wallet</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{fmt(state.capital_returned, ccy)}</dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Net contributed</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{fmt(state.net_contributed_capital, ccy)}</dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Returnable idle cash</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#A6ECC8]">{fmt(state.returnable_cash, ccy)}</dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-[#141414] px-2.5 py-2">
          <dt className="text-[#FAFAFA]/50">Wallet available</dt>
          <dd className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]">{fmt(state.wallet_unallocated_cash, ccy)}</dd>
        </div>
      </dl>

      {returnMethodology === "cash_flow_adjusted_pnl_over_capital" ? (
        <p className="mt-2 text-[11.5px] text-[#FAFAFA]/55">
          Return % uses cash-flow-adjusted methodology (realised + unrealised trading P&amp;L divided by contributed capital) because external capital transfers occurred on this bot.
        </p>
      ) : null}

      {state.restrictions.length > 0 ? (
        <div className="mt-2 space-y-0.5 text-[11.5px] text-[#FAFAFA]/60">
          {state.restrictions.map((r) => (
            <p key={r}>· {r}</p>
          ))}
        </div>
      ) : null}

      {opNotice ? (
        <p className="mt-2.5 rounded-lg border border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.06] px-3 py-1.5 text-[12px] text-[#A6ECC8]">
          {opNotice}
        </p>
      ) : null}

      {mode ? (
        <form onSubmit={submitTransfer} className="mt-3 rounded-lg border border-[#2E2E2E] bg-[#141414] p-3">
          <h4 className="text-[12.5px] font-medium text-[#FAFAFA]">
            {mode === "add"
              ? `Confirm internal transfer: Paper wallet → ${state.bot_name}`
              : `Confirm internal transfer: ${state.bot_name} → Paper wallet`}
          </h4>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="number"
              step="any"
              min="0.01"
              max={mode === "add" ? state.wallet_unallocated_cash : state.returnable_cash}
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={`Amount (${ccy})`}
              className="h-8 w-44 rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 font-digits text-[12.5px] text-[#FAFAFA]"
            />
            <button
              type="submit"
              disabled={submitting || !validAmt}
              className="h-8 rounded-md bg-[#FAFAFA] px-3 text-[12px] font-medium text-[#050505] hover:bg-white/90 disabled:opacity-45"
            >
              {submitting ? "Transferring…" : mode === "add" ? "Confirm addition" : "Confirm return"}
            </button>
            <button
              type="button"
              onClick={() => setMode(null)}
              className="h-8 rounded-md border border-[#2E2E2E] px-2.5 text-[12px] text-[#FAFAFA]/75 hover:text-[#FAFAFA]"
            >
              Cancel
            </button>
          </div>
          {validAmt && projectedBotCash != null && projectedWalletCash != null ? (
            <div className="mt-2.5 grid gap-1.5 rounded-md border border-white/[0.06] bg-[#0D0D0D] px-2.5 py-2 text-[11.5px] text-[#FAFAFA]/75 sm:grid-cols-3">
              <span>
                Projected bot cash: <strong className="font-digits text-[#FAFAFA]">{fmt(projectedBotCash, ccy)}</strong>
              </span>
              <span>
                Projected wallet cash: <strong className="font-digits text-[#FAFAFA]">{fmt(projectedWalletCash, ccy)}</strong>
              </span>
              <span>
                Projected exposure:{" "}
                <strong className="font-digits text-[#FAFAFA]">
                  {projectedExpPct != null ? `${projectedExpPct.toFixed(1)}%` : "—"}
                </strong>
              </span>
              <span className="sm:col-span-3 text-[#FAFAFA]/55">
                {mode === "add"
                  ? "Existing open positions, TP/SL levels, and pending reserves remain unchanged. Additional capital applies to future completed-bar decisions."
                  : `Open positions (${state.open_positions_count}) are never liquidated and pending reserves (${fmt(state.reserved_cash, ccy)}) remain protected.`}
              </span>
            </div>
          ) : null}
          {opError ? <p className="mt-1.5 text-[12px] text-[#FCA5A5]">{opError}</p> : null}
        </form>
      ) : null}

      <div className="mt-2.5">
        <button
          type="button"
          onClick={() => setShowHistory((v) => !v)}
          className="text-[12px] text-[#FAFAFA]/70 underline underline-offset-2 hover:text-[#FAFAFA]"
        >
          {showHistory ? "Hide bot capital transfer history" : `Bot capital transfer history (${history.length})`}
        </button>
        {showHistory ? (
          history.length === 0 ? (
            <p className="mt-1.5 text-[12px] text-[#FAFAFA]/50">No server-side capital transfer entries recorded for this bot.</p>
          ) : (
            <div className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06]">
              <table className="w-full min-w-[480px] text-left text-[12px]">
                <thead className="border-b border-white/[0.08] bg-[#141414] text-[#FAFAFA]/55">
                  <tr>
                    <th className="px-2.5 py-1 font-medium">Date (UTC)</th>
                    <th className="px-2.5 py-1 font-medium">Transfer</th>
                    <th className="px-2.5 py-1 text-right font-medium">Bot capital impact</th>
                    <th className="px-2.5 py-1 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-[#FAFAFA]/80">
                  {history.map((e) => (
                    <tr key={e.id}>
                      <td className="px-2.5 py-1.5 font-digits text-[11.5px] text-[#FAFAFA]/60">
                        {e.effective_at ? e.effective_at.slice(0, 16).replace("T", " ") : "—"}
                      </td>
                      <td className="px-2.5 py-1.5">{e.event_type.replace(/_/g, " ")}</td>
                      <td className="px-2.5 py-1.5 text-right font-digits tabular-nums">{fmt(e.bot_delta, e.currency, true)}</td>
                      <td className="px-2.5 py-1.5 text-[#FAFAFA]/60">{e.reason || "—"}</td>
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
