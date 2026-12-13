/**
 * Persistent workflow provider for canonical research routes.
 * It owns context resolution. A page unmount clears only that page's registration.
 */
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { create } from "zustand";
import { useAuth } from "@/context/AuthContext";
import { useRunsStore } from "@/state/runsStore";
import { useGuidedPublication } from "@/features/workspace/guided";
import { ensureOverview, useOverviewRecord } from "./overviewCache";
import { WorkflowNext, WorkflowPhone, WorkflowStrip } from "./navigator";
import { readStoredContext, writeStoredContext } from "./persistence";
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
  }, [active, accountId, pathname, search, overview, runs, page]);
  writeWorkflow(resolved);
  useEffect(() => {
    notifyWorkflow();
  }, [resolved]);

  const publication = useMemo(
    () => ({
      navigator: active ? <WorkflowStrip /> : null,
      mobileIndicator: active ? <WorkflowPhone /> : null,
      nextAction: active ? <WorkflowNext /> : null,
    }),
    [active],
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
      const signature = `${accountId}:${resolved.context.asset.kind}:${resolved.context.asset.id}:${resolved.context.experimentId ?? ""}`;
      if (written.current !== signature) {
        written.current = signature;
        writeStoredContext(accountId, { asset: resolved.context.asset, experimentId: resolved.context.experimentId });
      }
    }
  }, [active, accountId, resolved]);

  return children;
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
