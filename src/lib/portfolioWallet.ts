import { adoptOwnedValue, readAccountValue, writeAccountValue } from "@/session/accountStorage";
import { getSessionUserId } from "@/session/lifecycle";

const NAME = "paper-wallet";

/**
 * Local paper-trading figure used to compare a deploy form with allocated capital.
 * It is not the server bot ledger and not a broker balance.
 * The server does not store this number. An unscoped legacy balance is not transferred.
 */
function userId(): string | null {
  const id = getSessionUserId();
  if (!id) return null;
  adoptOwnedValue(id, NAME, `convolve_paper_wallet_usd:${id}`);
  return id;
}

export function getPaperWalletUsd(fallback: number): number {
  if (typeof window === "undefined") return fallback;
  const id = userId();
  if (!id) return fallback;
  const raw = readAccountValue(id, NAME);
  if (raw == null) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function setPaperWalletUsd(value: number): void {
  const id = userId();
  if (!id) return;
  writeAccountValue(id, NAME, String(Math.max(0, value)));
}
