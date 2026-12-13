/** Persist "don't show the Manage starting screen again" for one account. */
import { accountStorageKey, adoptOwnedValue, readAccountValue, writeAccountValue } from "@/session/accountStorage";

const NAME = "hide-research-start";

export function hideResearchStartKey(accountId: string): string {
  return accountStorageKey(accountId, NAME);
}

export function readHideResearchStart(accountId: string | null | undefined): boolean {
  if (!accountId) return false;
  adoptOwnedValue(accountId, NAME, `convolve:hide-research-start:${accountId}`);
  return readAccountValue(accountId, NAME) === "1";
}

export function writeHideResearchStart(accountId: string | null | undefined, v: boolean): void {
  if (!accountId) return;
  writeAccountValue(accountId, NAME, v ? "1" : "0");
}
