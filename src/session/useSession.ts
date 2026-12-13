import { useSyncExternalStore } from "react";
import { getSessionSnapshot, subscribeSession, type SessionPhase, type SessionSnapshot } from "./lifecycle";

export function useSessionSnapshot(): SessionSnapshot {
  return useSyncExternalStore(subscribeSession, getSessionSnapshot, getSessionSnapshot);
}

export function useSessionGeneration(): number {
  return useSessionSnapshot().generation;
}

export function useSessionPhase(): SessionPhase {
  return useSessionSnapshot().phase;
}

export function useSessionUserId(): string | null {
  return useSessionSnapshot().userId;
}
