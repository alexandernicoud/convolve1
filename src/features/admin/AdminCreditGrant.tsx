import { useState, type FormEvent } from "react";
import { fetchApi } from "@/lib/api";
import { Button, Input, Notice } from "@/features/account/ui";

type Props = {
  userId: string;
  recipientLabel: string;
  onGranted?: (balance: number) => void;
  compact?: boolean;
};

/** Administrator grant of a custom positive credit amount, with a durable idempotency key. */
export function AdminCreditGrant({ userId, recipientLabel, onGranted, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("50");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const reset = () => {
    setAmount("50");
    setReason("");
    setError(null);
    setOk(null);
    setIdempotencyKey(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const delta = Number.parseInt(amount, 10);
    if (!Number.isFinite(delta) || delta <= 0) {
      setError("Enter a positive whole number of credits.");
      return;
    }
    if (reason.trim().length < 2) {
      setError("Enter a short reason for this allocation.");
      return;
    }
    const key = idempotencyKey ?? crypto.randomUUID();
    setIdempotencyKey(key);
    setBusy(true);
    setError(null);
    try {
      const res = await fetchApi(`/api/admin/beta/users/${encodeURIComponent(userId)}/credits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delta, note: reason.trim(), idempotency_key: key }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        balance?: number;
        deduplicated?: boolean;
        detail?: { message?: string } | string;
      };
      if (!res.ok) {
        const detail = body.detail;
        throw new Error(typeof detail === "string" ? detail : detail?.message || `Grant failed (${res.status})`);
      }
      const balance = typeof body.balance === "number" ? body.balance : delta;
      setOk(body.deduplicated ? "This allocation was already recorded." : `Granted ${delta} credits to ${recipientLabel}. Balance ${balance}.`);
      onGranted?.(balance);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not grant credits.");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          compact
            ? "text-[12px] text-[#A6ECC8] underline-offset-2 hover:underline"
            : "inline-flex min-h-11 items-center justify-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]"
        }
      >
        Add credits
      </button>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2 rounded-xl border border-[#2E2E2E] bg-[#141414] p-3">
      <p className="text-[12.5px] text-white/70">Grant credits to {recipientLabel}</p>
      <div className="flex flex-wrap gap-1.5">
        {[25, 50, 100, 250].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setAmount(String(n))}
            className="rounded-md border border-[#2E2E2E] px-2 py-1 font-digits text-[11px] text-[#FAFAFA]/75 hover:border-white/30"
          >
            {n}
          </button>
        ))}
      </div>
      <Input
        type="number"
        min={1}
        step={1}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        aria-label="Credits to add"
      />
      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Reason"
        aria-label="Allocation reason"
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      {ok ? <Notice kind="ok">{ok}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Granting…" : "Confirm grant"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            reset();
          }}
        >
          Close
        </Button>
      </div>
    </form>
  );
}
