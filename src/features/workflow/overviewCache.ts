/**
 * One overview payload per signed-in account.
 * Route changes reuse it. A terminal run asks for one refresh. Nothing polls here.
 */
import { useSyncExternalStore } from "react";
import { reviewApi, type ReviewOverviewResponse } from "@/lib/api";
import { captureSession, registerSessionReset, sessionOwns } from "@/session/lifecycle";

export type OverviewRecord = {
  accountId: string | null;
  data: ReviewOverviewResponse | null;
  error: string | null;
  loading: boolean;
};

const EMPTY: OverviewRecord = { accountId: null, data: null, error: null, loading: false };
const OVERVIEW_TIMEOUT_MS = 20_000;

let record: OverviewRecord = EMPTY;
let flight: Promise<void> | null = null;
let flightAccount: string | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getOverviewRecord(): OverviewRecord {
  return record;
}

async function load(accountId: string, force: boolean): Promise<void> {
  const stamp = captureSession();
  if (!force && record.accountId === accountId && record.data && !record.error) return;
  if (flight && flightAccount === accountId && !force) return flight;
  const previous = record.accountId === accountId ? record.data : null;
  record = { accountId, data: previous, error: null, loading: true };
  emit();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OVERVIEW_TIMEOUT_MS);
  const run = (async () => {
    try {
      const data = await reviewApi.getOverview(controller.signal);
      if (flightAccount !== accountId || !sessionOwns(stamp)) return;
      record = { accountId, data, error: null, loading: false };
    } catch (error) {
      if (flightAccount !== accountId || !sessionOwns(stamp)) return;
      const timedOut = error instanceof DOMException && error.name === "AbortError";
      record = {
        accountId,
        data: record.accountId === accountId ? record.data : null,
        error: timedOut ? "Recorded research took too long to respond." : error instanceof Error ? error.message : "Overview could not be loaded",
        loading: false,
      };
    } finally {
      clearTimeout(timer);
      if (flight === run) {
        flight = null;
        flightAccount = null;
        emit();
      }
    }
  })();
  flight = run;
  flightAccount = accountId;
  return run;
}

/** Fetch when this account has no payload yet. Repeated calls share one request. */
export function ensureOverview(accountId: string): Promise<void> {
  if (record.accountId !== accountId) {
    record = { accountId, data: null, error: null, loading: true };
    emit();
  }
  return load(accountId, false);
}

/** One refresh after a run reaches a terminal status. Does not start a poll. */
export function refreshOverview(accountId: string): Promise<void> {
  return load(accountId, true);
}

export function useOverviewRecord(): OverviewRecord {
  return useSyncExternalStore(subscribe, getOverviewRecord, getOverviewRecord);
}

export function resetOverviewCache(): void {
  flightAccount = null;
  record = EMPTY;
  emit();
}

registerSessionReset("research-overview", () => {
  resetOverviewCache();
});

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as { __convolveOverview?: () => OverviewRecord }).__convolveOverview = getOverviewRecord;
}
