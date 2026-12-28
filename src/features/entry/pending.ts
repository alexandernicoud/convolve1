/**
 * One welcome per interactive sign-in, for that account only.
 * The armed id lives in memory, so a refresh or token renewal cannot replay it.
 * Session storage only lets the same document survive the redirect to Overview.
 */
import { isOrdinaryOverviewDestination } from "@/lib/authRedirect";
import { registerSessionReset } from "@/session/lifecycle";

const KEY = "convolve.auth.entry";

type Pending = { userId: string; eventId: string };

let armedEvent: string | null = null;
let claimed: Pending | null = null;
let token = 0;
const listeners = new Set<() => void>();
let overlayOpen = false;
const overlayListeners = new Set<() => void>();

function emit() {
  token += 1;
  for (const listener of [...listeners]) listener();
}

function read(): Pending | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Pending>;
    if (!parsed || typeof parsed.userId !== "string" || typeof parsed.eventId !== "string") return null;
    return { userId: parsed.userId, eventId: parsed.eventId };
  } catch {
    return null;
  }
}

function write(pending: Pending | null) {
  try {
    if (!pending) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(pending));
  } catch {
    /* Storage can be unavailable. The in-memory arm still covers this document. */
  }
}

export function subscribeEntry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getEntryToken(): number {
  return token;
}

export function setEntryOverlayOpen(open: boolean) {
  if (overlayOpen === open) return;
  overlayOpen = open;
  for (const listener of [...overlayListeners]) listener();
}

export function subscribeEntryOverlay(listener: () => void): () => void {
  overlayListeners.add(listener);
  return () => overlayListeners.delete(listener);
}

export function getEntryOverlayOpen(): boolean {
  return overlayOpen;
}

/** Call after a password, Google, or confirmed-email sign-in. Not after a refresh. */
export function markInteractiveAuth(userId: string, destination: string): void {
  if (!userId || !isOrdinaryOverviewDestination(destination)) {
    if (claimed?.userId === userId) {
      claimed = null;
      armedEvent = null;
      write(null);
      emit();
    }
    return;
  }
  const eventId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  armedEvent = eventId;
  claimed = null;
  write({ userId, eventId });
  emit();
}

/** Returns the event once per interactive sign-in. A later read in this document keeps it until dismiss. */
export function claimWelcome(userId: string | null): string | null {
  if (!userId) return null;
  if (claimed?.userId === userId) return claimed.eventId;
  if (claimed && claimed.userId !== userId) return null;
  const pending = read();
  if (!pending || pending.userId !== userId || pending.eventId !== armedEvent) return null;
  claimed = pending;
  armedEvent = null;
  return pending.eventId;
}

export function dismissWelcome(userId: string | null): void {
  if (userId && claimed && claimed.userId !== userId) return;
  claimed = null;
  armedEvent = null;
  write(null);
  emit();
}

registerSessionReset("auth-entry", ({ nextUserId }) => {
  const pending = read();
  if (pending && nextUserId && pending.userId === nextUserId && armedEvent === pending.eventId) {
    setEntryOverlayOpen(false);
    emit();
    return;
  }
  armedEvent = null;
  claimed = null;
  write(null);
  setEntryOverlayOpen(false);
  emit();
});
