import { registerSessionReset } from "@/session/lifecycle";

export type AdminPermission = "unknown" | "loading" | "authorized" | "unauthorized" | "failed";

type Settled = {
  userId: string;
  token: string;
  generation: number;
  state: "authorized" | "unauthorized";
};

let generation = 0;
let settled: Settled | null = null;
const inflight = new Map<string, Promise<AdminPermission | "stale">>();
const listeners = new Set<() => void>();

export function currentAdminGeneration(): number {
  return generation;
}

export function subscribeAdminPermission(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Drop every cached administrator answer. In-flight responses from the previous generation are ignored. */
export function invalidateAdminPermission(): void {
  generation += 1;
  settled = null;
  inflight.clear();
  listeners.forEach((listener) => listener());
}

export function settledAdminPermission(): Settled | null {
  return settled;
}

export function rememberAdminPermission(entry: Settled): void {
  if (entry.generation !== generation) return;
  settled = entry;
}

export function adminPermissionRequest(
  userId: string,
  gen: number,
  load: () => Promise<AdminPermission | "stale">,
): Promise<AdminPermission | "stale"> {
  const key = `${gen}\n${userId}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const promise = load().finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

registerSessionReset("administrator-permission", () => {
  invalidateAdminPermission();
});
