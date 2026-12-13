/**
 * The resolved workflow for the current render.
 * The provider assigns it before children read it, so a route change does not paint the previous asset.
 */
import { useSyncExternalStore } from "react";
import { idleWorkflow } from "./resolve";
import type { ResolvedWorkflow } from "./types";

let snapshot: ResolvedWorkflow = idleWorkflow(null);
const listeners = new Set<() => void>();

export function readWorkflow(): ResolvedWorkflow {
  return snapshot;
}

export function writeWorkflow(next: ResolvedWorkflow): void {
  snapshot = next;
}

export function useWorkflow(): ResolvedWorkflow {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readWorkflow,
    readWorkflow,
  );
}

export function notifyWorkflow(): void {
  listeners.forEach((listener) => listener());
}
