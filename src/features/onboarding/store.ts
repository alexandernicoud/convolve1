import { create } from "zustand";
import { fetchApi, StaleSessionError } from "@/lib/api";
import { readAccountValue, removeAccountValue, writeAccountValue } from "@/session/accountStorage";
import { captureSession, registerSessionReset, sessionOwns } from "@/session/lifecycle";
import {
  INITIAL_STATE,
  ONBOARDING_VERSION,
  clampPosition,
  clampStep,
  move,
  shouldAutoWelcome,
  type OnboardingState,
  type TourPosition,
} from "./model";
import { TOUR_STEPS } from "./steps";

/**
 * Account-scoped tour progress (UX-13).
 *
 * The server stores the authoritative state (`status`, `step`, `spot`, `welcome_seen`,
 * `completed_spots`, `skipped_spots`) so paused/active progress survives navigation,
 * reload, and sign-out/sign-in. Account-scoped sessionStorage mirrors `spot` locally for
 * instant recovery if a PUT is still in flight.
 */

const SPOT = "tour-spot";

export type OnboardingView = "welcome" | "tour" | "complete" | null;

type Store = {
  loaded: boolean;
  server: OnboardingState | null;
  view: OnboardingView;
  pos: TourPosition;
  completedSpots: string[];
  skippedSpots: string[];
  load: () => Promise<void>;
  openWelcome: () => void;
  start: (step?: number, spot?: number) => void;
  /** Explicitly restart from step 0, spot 0 (never deletes research or guided experiment plans). */
  restart: () => void;
  next: () => void;
  prev: () => void;
  arrived: () => void;
  left: () => void;
  /** Pause the tour: removes overlays & locks immediately while preserving exact step + spot. */
  pause: () => void;
  /** Resume a paused tour at its exact saved step + spot. Returns destination route for caller navigation. */
  resume: () => { step: number; spot: number; route: string };
  /** Explicitly dismiss/exit the tour (distinct from paused). */
  exit: () => void;
  /** Skip the welcome modal without starting the tour. */
  skip: () => void;
  /** Record genuine completion of an interactive spot. */
  markSpotCompleted: (spotId: string) => void;
  /** Explicitly skip the current spot and advance. */
  skipCurrentSpot: (spotId: string) => void;
  closeComplete: () => void;
  reset: () => void;
};

const SPOT_COUNTS = TOUR_STEPS.map((s) => s.spots.length);

function readSpot(userId: string): number | null {
  const raw = readAccountValue(userId, SPOT, "session");
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function writeSpot(userId: string | null, spot: number | null) {
  if (!userId) return;
  if (spot == null) removeAccountValue(userId, SPOT, "session");
  else writeAccountValue(userId, SPOT, String(spot), "session");
}

async function save(payload: {
  status: OnboardingState["status"];
  step: number;
  spot: number;
  welcome_seen: boolean;
  completed_spots: string[];
  skipped_spots: string[];
}): Promise<OnboardingState | null> {
  try {
    const res = await fetchApi("/api/account/onboarding", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return res.ok ? ((await res.json()) as OnboardingState) : null;
  } catch {
    return null;
  }
}

let loading: Promise<void> | null = null;

export const useOnboardingStore = create<Store>((set, get) => {
  const persist = (
    status: OnboardingState["status"],
    step: number,
    spot: number,
    extras?: { completedSpots?: string[]; skippedSpots?: string[] },
  ) => {
    const stamp = captureSession();
    const completed_spots = extras?.completedSpots ?? get().completedSpots;
    const skipped_spots = extras?.skippedSpots ?? get().skippedSpots;
    const local: OnboardingState = {
      ...(get().server ?? INITIAL_STATE),
      status,
      step,
      spot,
      version: ONBOARDING_VERSION,
      welcome_seen: true,
      completed_spots,
      skipped_spots,
    };
    set({ server: local, completedSpots: completed_spots, skippedSpots: skipped_spots });
    void save({ status, step, spot, welcome_seen: true, completed_spots, skipped_spots }).then((s) => {
      if (s && sessionOwns(stamp)) {
        set({
          server: s,
          completedSpots: s.completed_spots ?? completed_spots,
          skippedSpots: s.skipped_spots ?? skipped_spots,
        });
      }
    });
  };

  const goTo = (pos: TourPosition | null) => {
    if (pos == null) {
      writeSpot(captureSession().userId, null);
      set({ view: "complete" });
      persist("completed", TOUR_STEPS.length - 1, TOUR_STEPS[TOUR_STEPS.length - 1].spots.length);
      return;
    }
    const clamped = clampPosition(pos.step, pos.spot, SPOT_COUNTS);
    const changed = clamped.step !== get().pos.step || clamped.spot !== get().pos.spot;
    set({ pos: clamped, view: "tour" });
    writeSpot(captureSession().userId, clamped.spot);
    if (changed || get().server?.status !== "active") {
      persist("active", clamped.step, clamped.spot);
    }
  };

  return {
    loaded: false,
    server: null,
    view: null,
    pos: { step: 0, spot: 0 },
    completedSpots: [],
    skippedSpots: [],

    load: () => {
      const stamp = captureSession();
      if (!stamp.userId) return Promise.resolve();
      if (loading) return loading;
      const run = (async () => {
        try {
          const res = await fetchApi("/api/account/onboarding");
          if (!sessionOwns(stamp)) return;
          const server = res.ok ? ((await res.json()) as OnboardingState) : null;
          const sessionSpot = stamp.userId ? readSpot(stamp.userId) : null;
          const rawSpot =
            typeof server?.spot === "number" && Number.isFinite(server.spot)
              ? server.spot
              : sessionSpot ?? 0;
          const pos = server ? clampPosition(server.step, rawSpot, SPOT_COUNTS) : { step: 0, spot: 0 };
          let view: OnboardingView = null;
          if (shouldAutoWelcome(server)) view = "welcome";
          else if (server?.status === "active") view = "tour";
          set({
            loaded: true,
            server,
            view,
            pos,
            completedSpots: server?.completed_spots ?? [],
            skippedSpots: server?.skipped_spots ?? [],
          });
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

    start: (step = 0, spot = 0) => {
      const target = clampPosition(clampStep(step, TOUR_STEPS.length), spot, SPOT_COUNTS);
      goTo(move(get().pos, { type: "start", step: target.step, spot: target.spot }));
    },

    restart: () => {
      writeSpot(captureSession().userId, 0);
      set({ pos: { step: 0, spot: 0 }, view: "tour", completedSpots: [], skippedSpots: [] });
      persist("active", 0, 0, { completedSpots: [], skippedSpots: [] });
    },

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

    pause: () => {
      const { pos } = get();
      writeSpot(captureSession().userId, pos.spot);
      set({ view: null });
      persist("paused", pos.step, pos.spot);
    },

    resume: () => {
      const state = get();
      const savedStep = state.server?.step ?? state.pos.step;
      const savedSpot =
        typeof state.server?.spot === "number" ? state.server.spot : state.pos.spot;
      const target = clampPosition(savedStep, savedSpot, SPOT_COUNTS);
      set({ pos: target, view: "tour" });
      writeSpot(captureSession().userId, target.spot);
      persist("active", target.step, target.spot);
      return { ...target, route: TOUR_STEPS[target.step].route };
    },

    exit: () => {
      const { pos } = get();
      writeSpot(captureSession().userId, null);
      set({ view: null });
      persist("dismissed", pos.step, pos.spot);
    },

    skip: () => {
      writeSpot(captureSession().userId, null);
      set({ view: null });
      persist("dismissed", 0, 0);
    },

    markSpotCompleted: (spotId: string) => {
      const { completedSpots, skippedSpots, pos, server } = get();
      if (completedSpots.includes(spotId)) return;
      const nextCompleted = [...completedSpots, spotId];
      const nextSkipped = skippedSpots.filter((id) => id !== spotId);
      set({ completedSpots: nextCompleted, skippedSpots: nextSkipped });
      persist(server?.status ?? "active", pos.step, pos.spot, {
        completedSpots: nextCompleted,
        skippedSpots: nextSkipped,
      });
    },

    skipCurrentSpot: (spotId: string) => {
      const { skippedSpots, completedSpots } = get();
      const nextSkipped = skippedSpots.includes(spotId) ? skippedSpots : [...skippedSpots, spotId];
      set({ skippedSpots: nextSkipped });
      const { pos } = get();
      const nextPos = move(pos, {
        type: "next",
        spotsInStep: TOUR_STEPS[pos.step].spots.length,
        stepCount: TOUR_STEPS.length,
      });
      if (nextPos == null) {
        writeSpot(captureSession().userId, null);
        set({ view: "complete" });
        persist("completed", TOUR_STEPS.length - 1, TOUR_STEPS[TOUR_STEPS.length - 1].spots.length, {
          completedSpots,
          skippedSpots: nextSkipped,
        });
      } else {
        const clamped = clampPosition(nextPos.step, nextPos.spot, SPOT_COUNTS);
        set({ pos: clamped, view: "tour" });
        writeSpot(captureSession().userId, clamped.spot);
        persist("active", clamped.step, clamped.spot, {
          completedSpots,
          skippedSpots: nextSkipped,
        });
      }
    },

    closeComplete: () => set({ view: null }),

    reset: () => {
      loading = null;
      set({ loaded: false, server: null, view: null, pos: { step: 0, spot: 0 }, completedSpots: [], skippedSpots: [] });
    },
  };
});

registerSessionReset("onboarding", ({ previousUserId }) => {
  writeSpot(previousUserId, null);
  useOnboardingStore.getState().reset();
});
