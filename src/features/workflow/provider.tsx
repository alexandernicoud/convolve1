/**
 * Persistent workflow provider for canonical research routes.
 * It owns context resolution. A page unmount clears only that page's registration.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { create } from "zustand";
import { useAuth } from "@/context/AuthContext";
import { useRunsStore } from "@/state/runsStore";
import { useGuidedPublication } from "@/features/workspace/guided";
import { ensureOverview, useOverviewRecord } from "./overviewCache";
import { ConfigurationGuidanceController } from "./guidance/controller";
import { GuidancePrompt } from "./guidance/GuidancePrompt";
import { terminalMap, useGuidanceStore } from "./guidance/store";
import { terminalDialog } from "./guidance/terminalView";
import { pendingFromDraft, readObserved, readPending, reconcileObserved, rememberPending, researchDestination, shouldPersistRoute, writeObserved, writePending } from "./continuity";
import { composeTerminal } from "./guidance/terminal";
import { readStoredContext, subscribeWorkflowStorage, workflowStorageRevision, writeStoredContext } from "./persistence";
import { idleWorkflow, resolveWorkflow } from "./resolve";
import { registerSessionReset } from "@/session/lifecycle";
import { notifyWorkflow, readWorkflow, writeWorkflow } from "./snapshot";
import { isWorkflowPath } from "./transfers";
import type { PageRegistration, ResolvedWorkflow } from "./types";

type Slot = { token: number; input: PageRegistration | null };

type WorkflowState = {
  page: PageRegistration | null;
  pageToken: number;
  resolved: ResolvedWorkflow;
  setPage: (slot: Slot) => void;
  setResolved: (resolved: ResolvedWorkflow) => void;
};

export const useWorkflowStore = create<WorkflowState>((set) => ({
  page: null,
  pageToken: 0,
  resolved: idleWorkflow(null),
  setPage: (slot) =>
    set((state) => {
      if (slot.input == null) {
        if (state.pageToken !== slot.token) return state;
        return { page: null };
      }
      if (slot.token < state.pageToken) return state;
      return { page: slot.input, pageToken: slot.token };
    }),
  setResolved: (resolved) => set({ resolved }),
}));

let pageToken = 0;

/** Register the open page's form, missing input, and any finding it already computed. */
export function useWorkflowPage(input: PageRegistration) {
  const setPage = useWorkflowStore((state) => state.setPage);
  const key = JSON.stringify(input);
  useEffect(() => {
    const token = ++pageToken;
    setPage({ token, input });
    return () => setPage({ token, input: null });
    // key is the registration snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPage]);
}

export { useWorkflow } from "./snapshot";

export function WorkflowProvider({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const active = isWorkflowPath(pathname);
  const overview = useOverviewRecord();
  const runsById = useRunsStore((state) => state.runsById);
  const page = useWorkflowStore((state) => state.page);
  const written = useRef("");
  const reconciled = useRef("");
  const storedRevision = useSyncExternalStore(subscribeWorkflowStorage, workflowStorageRevision);
  const runs = useMemo(() => Object.values(runsById), [runsById]);

  const resolved = useMemo(() => {
    if (!active) return idleWorkflow(accountId);
    const sameAccount = overview.accountId === accountId;
    const overviewState = sameAccount && overview.data ? "ready" : sameAccount && overview.error ? "unavailable" : "loading";
    return resolveWorkflow({
      accountId,
      active: true,
      pathname,
      search,
      stored: accountId ? readStoredContext(accountId) : null,
      overview: sameAccount ? overview.data : null,
      overviewState,
      runs,
      page,
    });
  }, [active, accountId, pathname, search, overview, runs, page, storedRevision]);
  writeWorkflow(resolved);
  useEffect(() => {
    notifyWorkflow();
  }, [resolved]);

  const guidance = useGuidanceStore((state) => state.shown);
  const terminal = useGuidanceStore((state) => state.shownTerminal);
  const dismissTerminal = useGuidanceStore((state) => state.dismissTerminal);
  const publication = useMemo(
    () => ({
      navigator: null,
      mobileIndicator: null,
      nextAction: null,
      prompt: active && resolved.instrument !== "overview" && guidance && !terminal ? <GuidancePrompt /> : null,
      dialog: active && accountId && terminal
        ? terminalDialog(terminal, () => dismissTerminal(accountId, terminal.id))
        : null,
    }),
    [active, accountId, guidance, resolved.instrument, terminal, dismissTerminal],
  );
  useGuidedPublication(publication);

  useEffect(() => {
    if (!active || !accountId) return;
    void ensureOverview(accountId);
  }, [active, accountId]);

  useEffect(() => {
    if (!accountId || !active) return;
    if (resolved.dropStored) {
      if (written.current !== "drop") {
        written.current = "drop";
        writeStoredContext(accountId, null);
      }
      return;
    }
    if (resolved.context.selection === "route" && resolved.context.asset) {
      const stored = readStoredContext(accountId);
      const asset = resolved.context.asset;
      if (!shouldPersistRoute({
        stored: stored?.asset ?? null,
        pathname,
        search,
        route: asset,
      })) return;
      const destination = researchDestination(pathname, search);
      const signature = `${accountId}:${asset.kind}:${asset.id}:${resolved.context.experimentId ?? ""}:${destination ?? ""}`;
      if (written.current !== signature) {
        written.current = signature;
        writeStoredContext(accountId, {
          asset,
          experimentId: resolved.context.experimentId,
          destination,
          selectedAt: Date.now(),
        });
      }
    }
  }, [active, accountId, pathname, search, resolved]);

  const acceptTerminal = useGuidanceStore((state) => state.acceptTerminal);
  useEffect(() => {
    if (!accountId || !active || overview.accountId !== accountId || !overview.data) return;
    const observed = readObserved(accountId);
    if (!observed.length) return;
    const preferred = resolved.context.selection === "explicit" || resolved.context.selection === "route" ? resolved.context.asset?.id ?? null : null;
    const key = `${accountId}:${preferred ?? ""}:${observed.map((item) => {
      const row = overview.data?.runs.find((run) => run.id === item.runId);
      return `${item.runId}:${row?.status ?? "missing"}`;
    }).join("|")}`;
    if (reconciled.current === key) return;
    reconciled.current = key;
    const result = reconcileObserved({
      observed,
      recorded: overview.data.runs.map((run) => ({
        id: run.id,
        status: run.status,
        tool: run.tool,
        route: run.route,
        resumableFromEpoch: run.recovery?.resumable_from_epoch,
      })),
      acknowledged: terminalMap(accountId),
      recordedReady: true,
      preferredRunId: preferred,
    });
    if (JSON.stringify(result.stillActive) !== JSON.stringify(observed)) writeObserved(accountId, result.stillActive);
    if (!result.milestone) return;
    const event = composeTerminal(result.milestone, Date.now());
    acceptTerminal(event);
    const ref = pendingFromDraft(result.milestone, event.id, event.observedAt);
    if (ref) writePending(accountId, rememberPending(readPending(accountId), ref));
  }, [active, accountId, overview, resolved.context.asset, resolved.context.selection, acceptTerminal]);

  return (
    <>
      <ConfigurationGuidanceController />
      {children}
    </>
  );
}

registerSessionReset("workflow-context", () => {
  pageToken = 0;
  useWorkflowStore.setState({ page: null, pageToken: 0, resolved: idleWorkflow(null) });
  writeWorkflow(idleWorkflow(null));
  notifyWorkflow();
});

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as { __convolveWorkflow?: { getState: () => { resolved: ResolvedWorkflow; page: PageRegistration | null } } }).__convolveWorkflow = {
    getState: () => ({ resolved: readWorkflow(), page: useWorkflowStore.getState().page }),
  };
}
