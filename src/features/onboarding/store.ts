import { create } from "zustand";
import { fetchApi, StaleSessionError } from "@/lib/api";
import { readAccountValue, removeAccountValue, writeAccountValue } from "@/session/accountStorage";
import { captureSession, registerSessionReset, sessionOwns } from "@/session/lifecycle";
import { INITIAL_STATE, clampStep, move, shouldAutoWelcome, type OnboardingState, type TourPosition } from "./model";
import { TOUR_STEPS } from "./steps";

/**
 * Tour progress. The server keeps the durable state (status, step, welcome seen), so it
 * follows the account across devices. The position inside a step lives in
 * sessionStorage only, so a reload resumes on the same control.
 */

const SPOT = "tour-spot";

export type OnboardingView = "welcome" | "tour" | "complete" | null;

type Store = {
  loaded: boolean;
  server: OnboardingState | null;
  view: OnboardingView;
  pos: TourPosition;
  load: () => Promise<void>;
  openWelcome: () => void;
  start: (step?: number) => void;
  next: () => void;
  prev: () => void;
  arrived: () => void;
  left: () => void;
  /** Pause the tour, keeping the step so it can be resumed from Help. */
  exit: () => void;
  /** Skip the welcome without starting the tour. */
  skip: () => void;
  closeComplete: () => void;
  reset: () => void;
};

function readSpot(userId: string): number {
  return Number(readAccountValue(userId, SPOT, "session") ?? 0) || 0;
}

function writeSpot(userId: string | null, spot: number | null) {
  if (!userId) return;
  if (spot == null) removeAccountValue(userId, SPOT, "session");
  else writeAccountValue(userId, SPOT, String(spot), "session");
}

async function save(state: Pick<OnboardingState, "status" | "step" | "welcome_seen">): Promise<OnboardingState | null> {
  try {
    const res = await fetchApi("/api/account/onboarding", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state),
    });
    return res.ok ? ((await res.json()) as OnboardingState) : null;
  } catch {
    return null;
  }
}

let loading: Promise<void> | null = null;

export const useOnboardingStore = create<Store>((set, get) => {
  const persist = (status: OnboardingState["status"], step: number) => {
    const stamp = captureSession();
    const local = { ...(get().server ?? INITIAL_STATE), status, step, welcome_seen: true };
    set({ server: local });
    void save({ status, step, welcome_seen: true }).then((s) => {
      if (s && sessionOwns(stamp)) set({ server: s });
    });
  };

  const goTo = (pos: TourPosition | null) => {
    if (pos == null) {
      writeSpot(captureSession().userId, null);
      set({ view: "complete" });
      persist("completed", TOUR_STEPS.length - 1);
      return;
    }
    const stepChanged = pos.step !== get().pos.step;
    set({ pos, view: "tour" });
    writeSpot(captureSession().userId, pos.spot);
    if (stepChanged || get().server?.status !== "active") persist("active", pos.step);
  };

  return {
    loaded: false,
    server: null,
    view: null,
    pos: { step: 0, spot: 0 },

    load: () => {
      const stamp = captureSession();
      if (!stamp.userId) return Promise.resolve();
      if (loading) return loading;
      const run = (async () => {
        try {
          const res = await fetchApi("/api/account/onboarding");
          if (!sessionOwns(stamp)) return;
          const server = res.ok ? ((await res.json()) as OnboardingState) : null;
          const step = server ? clampStep(server.step, TOUR_STEPS.length) : 0;
          let view: OnboardingView = null;
          if (shouldAutoWelcome(server)) view = "welcome";
          else if (server?.status === "active") view = "tour";
          set({ loaded: true, server, view, pos: { step, spot: view === "tour" && stamp.userId ? readSpot(stamp.userId) : 0 } });
        } catch (error) {
          if (error instanceof StaleSessionError || !sessionOwns(stamp)) return;
          set({ loaded: true });
        } finally {
          if (loading === run) loading = null;
        }
      })();
      loading = run;
      return run;
    },

    openWelcome: () => set({ view: "welcome" }),

    start: (step = 0) => goTo(move(get().pos, { type: "start", step: clampStep(step, TOUR_STEPS.length) })),

    next: () => {
      const { pos } = get();
      goTo(move(pos, { type: "next", spotsInStep: TOUR_STEPS[pos.step].spots.length, stepCount: TOUR_STEPS.length }));
    },

    prev: () => {
      const { pos } = get();
      const prevSpots = pos.step > 0 ? TOUR_STEPS[pos.step - 1].spots.length : 0;
      goTo(move(pos, { type: "prev", spotsInPrevStep: prevSpots }));
    },

    arrived: () => {
      const next = move(get().pos, { type: "arrived" });
      if (next && next.spot !== get().pos.spot) goTo(next);
    },

    left: () => {
      const next = move(get().pos, { type: "left" });
      if (next && next.spot !== get().pos.spot) goTo(next);
    },

    exit: () => {
      writeSpot(captureSession().userId, null);
      set({ view: null });
      persist("dismissed", get().pos.step);
    },

    skip: () => {
      set({ view: null });
      persist("dismissed", 0);
    },

    closeComplete: () => set({ view: null }),

    reset: () => {
      loading = null;
      set({ loaded: false, server: null, view: null, pos: { step: 0, spot: 0 } });
    },
  };
});

registerSessionReset("onboarding", ({ previousUserId }) => {
  writeSpot(previousUserId, null);
  useOnboardingStore.getState().reset();
});
