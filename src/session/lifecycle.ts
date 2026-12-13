/**
 * Authenticated session identity for the whole client.
 * The generation changes when the signed-in user changes. A token refresh for the same user does not.
 */

export type SessionPhase = "loading" | "unauthenticated" | "transition" | "authenticated";

export type SessionResetReason = "logout" | "switch";

export type SessionStamp = {
  generation: number;
  userId: string | null;
};

export type SessionSnapshot = SessionStamp & {
  phase: SessionPhase;
};

export type SessionResetContext = {
  reason: SessionResetReason;
  previousUserId: string | null;
  nextUserId: string | null;
  generation: number;
};

export type SessionActivateContext = {
  userId: string;
  generation: number;
};

type ResetContract = {
  name: string;
  reset: (ctx: SessionResetContext) => void;
};

type ActivateContract = {
  name: string;
  activate: (ctx: SessionActivateContext) => void;
};

const resets: ResetContract[] = [];
const activates: ActivateContract[] = [];
const listeners = new Set<() => void>();

let phase: SessionPhase = "loading";
let userId: string | null = null;
let generation = 0;
let snapshot: SessionSnapshot = { phase, userId, generation };

function emit() {
  snapshot = { phase, userId, generation };
  for (const listener of [...listeners]) listener();
}

export function getSessionSnapshot(): SessionSnapshot {
  return snapshot;
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSessionPhase(): SessionPhase {
  return phase;
}

export function getSessionUserId(): string | null {
  return userId;
}

export function getSessionGeneration(): number {
  return generation;
}

export function captureSession(): SessionStamp {
  return { generation, userId };
}

/** True only when this response still belongs to the signed-in account that started it. */
export function sessionOwns(stamp: SessionStamp): boolean {
  return stamp.generation === generation && stamp.userId === userId;
}

export class StaleSessionError extends Error {
  constructor() {
    super("The signed-in account changed");
    this.name = "StaleSessionError";
  }
}

export function registerSessionReset(name: string, reset: ResetContract["reset"]): void {
  if (resets.some((contract) => contract.name === name)) return;
  resets.push({ name, reset });
}

export function registerSessionActivate(name: string, activate: ActivateContract["activate"]): void {
  if (activates.some((contract) => contract.name === name)) return;
  activates.push({ name, activate });
}

export function sessionResetNames(): string[] {
  return resets.map((contract) => contract.name);
}

/**
 * Bind the verified Supabase user id.
 * `authLoading` keeps the client in the loading phase and does not clear account state.
 */
export function applyAuthenticatedIdentity(nextUserId: string | null, authLoading: boolean): void {
  if (authLoading) return;
  if (phase !== "loading" && nextUserId === userId) return;

  const previousUserId = userId;
  const previousPhase = phase;

  if (previousPhase !== "loading" && previousUserId !== nextUserId) {
    generation += 1;
    phase = "transition";
    userId = nextUserId;
    emit();
    const reason: SessionResetReason = nextUserId == null ? "logout" : "switch";
    const ctx: SessionResetContext = { reason, previousUserId, nextUserId, generation };
    for (const contract of resets) {
      try {
        contract.reset(ctx);
      } catch (error) {
        console.error(`Session reset failed: ${contract.name}`, error);
      }
    }
    phase = nextUserId ? "authenticated" : "unauthenticated";
    emit();
    if (nextUserId) activateAccount(nextUserId);
    return;
  }

  userId = nextUserId;
  phase = nextUserId ? "authenticated" : "unauthenticated";
  emit();
  if (nextUserId) activateAccount(nextUserId);
}

function activateAccount(nextUserId: string) {
  const ctx: SessionActivateContext = { userId: nextUserId, generation };
  for (const contract of activates) {
    try {
      contract.activate(ctx);
    } catch (error) {
      console.error(`Session activate failed: ${contract.name}`, error);
    }
  }
}

/** Abort an authenticated request when its session generation is no longer current. */
export function linkSessionAbort(
  external: AbortSignal | null | undefined,
  stamp: SessionStamp,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const onExternal = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternal);
  }
  const unsubscribe = subscribeSession(() => {
    if (!sessionOwns(stamp)) controller.abort();
  });
  return {
    signal: controller.signal,
    dispose: () => {
      unsubscribe();
      external?.removeEventListener("abort", onExternal);
    },
  };
}
