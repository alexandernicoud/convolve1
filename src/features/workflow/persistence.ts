/**
 * Account-scoped ids for an explicitly selected research context.
 * Artifacts are not stored. Another account's key is never read.
 */
import { adoptOwnedValue, readAccountValue, removeAccountValue, writeAccountValue } from "@/session/accountStorage";
import type { ResearchAssetId, StoredContext } from "./types";

const NAME = "workflow-context";

function isAsset(value: unknown): value is ResearchAssetId {
  if (!value || typeof value !== "object") return false;
  const asset = value as ResearchAssetId;
  return (
    (asset.kind === "dataset" || asset.kind === "model" || asset.kind === "run" || asset.kind === "bot") &&
    typeof asset.id === "string" &&
    asset.id.length > 0 &&
    asset.id.length < 120
  );
}

export function readStoredContext(accountId: string): StoredContext | null {
  try {
    adoptOwnedValue(accountId, NAME, `convolve:workflow-context:${accountId}`);
    const raw = readAccountValue(accountId, NAME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredContext;
    const asset = parsed?.asset == null ? null : isAsset(parsed.asset) ? parsed.asset : null;
    const experimentId = typeof parsed?.experimentId === "string" ? parsed.experimentId : null;
    if (!asset && !experimentId) return null;
    return { asset, experimentId };
  } catch {
    return null;
  }
}

export function writeStoredContext(accountId: string, value: StoredContext | null): void {
  try {
    if (!value || (!value.asset && !value.experimentId)) {
      removeAccountValue(accountId, NAME);
      return;
    }
    writeAccountValue(accountId, NAME, JSON.stringify({ asset: value.asset, experimentId: value.experimentId }));
  } catch {
    /* Storage can be unavailable. The in-memory context still works for this visit. */
  }
}
