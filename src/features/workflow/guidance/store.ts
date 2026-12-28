import { create } from "zustand";
import { readAccountValue, writeAccountValue } from "@/session/accountStorage";
import { registerSessionReset } from "@/session/lifecycle";
import { guidanceLane, rememberDismissal, retainedShown, type Guidance, type GuidanceOffer } from "./logic";
import { forgetPending, readPending, writePending } from "../continuity";
import { enqueueTerminal, rememberTerminal, type TerminalEvent } from "./terminal";

const STORAGE = "configuration-guidance";
const TERMINAL_STORAGE = "terminal-events";

type Registration = { token: number; offer: GuidanceOffer };

type GuidanceState = {
  registration: Registration | null;
  shown: Guidance | null;
  dismissalRevision: number;
  /** Waiting topics for this run stay closed until the reader asks. */
  holdRunId: string | null;
  topicId: string | null;
  /** Terminal events observed this session, oldest first. At most three. */
  terminalQueue: TerminalEvent[];
  shownTerminal: TerminalEvent | null;
  /** After the welcome presents one return, later returns stay in Recent research for this visit. */
  holdReturns: boolean;
  setRegistration: (token: number, offer: GuidanceOffer | null) => void;
  setShown: (shown: Guidance | null) => void;
  dismiss: (accountId: string, item: Guidance) => void;
  revealTopic: (id: string) => void;
  acceptTerminal: (event: TerminalEvent) => void;
  setShownTerminal: (event: TerminalEvent | null) => void;
  dismissTerminal: (accountId: string, id: string) => void;
  holdReturnDialogs: () => void;
  clearTerminal: () => void;
};

function readDismissals(accountId: string): Record<string, number> {
  try {
    const raw = readAccountValue(accountId, STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key === "string" && key.length < 180 && typeof value === "number") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function dismissedMap(accountId: string | null): Record<string, number> {
  return accountId ? readDismissals(accountId) : {};
}

export function terminalMap(accountId: string | null): Record<string, number> {
  if (!accountId) return {};
  try {
    const raw = readAccountValue(accountId, TERMINAL_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key === "string" && key.length < 180 && typeof value === "number") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

let token = 0;

export const useGuidanceStore = create<GuidanceState>((set, get) => ({
  registration: null,
  shown: null,
  dismissalRevision: 0,
  holdRunId: null,
  topicId: null,
  terminalQueue: [],
  shownTerminal: null,
  holdReturns: false,
  setRegistration: (next, offer) =>
    set((state) => {
      if (offer == null) {
        if (state.registration?.token !== next) return state;
        return { registration: null, shown: null };
      }
      if (next < (state.registration?.token ?? 0)) return state;
      const runId = offer.computation?.runId ?? null;
      const previousRun = state.registration?.offer.computation?.runId ?? null;
      const sameRun = runId === previousRun;
      return {
        registration: { token: next, offer },
        shown: offer.active ? retainedShown(state.shown, offer.items) : null,
        holdRunId: sameRun ? state.holdRunId : null,
        topicId: sameRun ? state.topicId : null,
      };
    }),
  setShown: (shown) => set({ shown }),
  dismiss: (accountId, item) => {
    const next = rememberDismissal(readDismissals(accountId), item, Date.now());
    writeAccountValue(accountId, STORAGE, JSON.stringify(next));
    const computation = guidanceLane(item) === "computation";
    set((state) => ({
      shown: state.shown && state.shown.id === item.id && state.shown.contextKey === item.contextKey ? null : state.shown,
      dismissalRevision: state.dismissalRevision + 1,
      holdRunId: computation ? item.runId ?? state.holdRunId : state.holdRunId,
      topicId: computation ? null : state.topicId,
    }));
  },
  revealTopic: (id) => set({ holdRunId: null, topicId: id }),
  acceptTerminal: (event) =>
    set((state) => ({ terminalQueue: enqueueTerminal(state.terminalQueue, event) })),
  setShownTerminal: (shownTerminal) => set({ shownTerminal }),
  dismissTerminal: (accountId, id) => {
    const next = rememberTerminal(terminalMap(accountId), id, Date.now());
    writeAccountValue(accountId, TERMINAL_STORAGE, JSON.stringify(next));
    writePending(accountId, forgetPending(readPending(accountId), id));
    set((state) => ({
      shownTerminal: state.shownTerminal?.id === id ? null : state.shownTerminal,
      dismissalRevision: state.dismissalRevision + 1,
    }));
  },
  holdReturnDialogs: () => set({ holdReturns: true, shownTerminal: null }),
  clearTerminal: () => set({ terminalQueue: [], shownTerminal: null, holdReturns: false }),
}));

export function claimGuidance(offer: GuidanceOffer | null): number {
  const next = ++token;
  useGuidanceStore.getState().setRegistration(next, offer);
  return next;
}

export function releaseGuidance(owned: number): void {
  useGuidanceStore.getState().setRegistration(owned, null);
}

registerSessionReset("configuration-guidance", () => {
  token = 0;
  useGuidanceStore.setState({ registration: null, shown: null, holdRunId: null, topicId: null, terminalQueue: [], shownTerminal: null, holdReturns: false });
});
