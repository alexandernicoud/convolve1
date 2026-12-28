import { useEffect, useState } from "react";
import { COMPUTATION_OBSERVED_MS, CONFIGURATION_IDLE_MS, overlayBlocks } from "./logic";

const ACTIVITY = ["pointerdown", "keydown", "input", "touchstart", "wheel"] as const;

/**
 * True only after a quiet, visible interval with no configuration interaction.
 * Hiding the tab or disabling the watch clears the flag and starts again later.
 */
export function useConfigurationIdle(enabled: boolean, resetKey = ""): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setIdle(false);
      return;
    }
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      timer = window.setTimeout(() => setIdle(true), CONFIGURATION_IDLE_MS);
    };
    const reset = () => {
      setIdle(false);
      arm();
    };
    const onVisibility = () => {
      setIdle(false);
      arm();
    };
    arm();
    for (const type of ACTIVITY) window.addEventListener(type, reset, true);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      for (const type of ACTIVITY) window.removeEventListener(type, reset, true);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, resetKey]);
  return idle;
}

/** Re-check overlays when focus moves onto a select or another control. */
export function useGuidanceFocus(): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const bump = () => setRevision((value) => value + 1);
    window.addEventListener("focusin", bump, true);
    window.addEventListener("focusout", bump, true);
    return () => {
      window.removeEventListener("focusin", bump, true);
      window.removeEventListener("focusout", bump, true);
    };
  }, []);
  return revision;
}

export function guidanceBlocked(): boolean {
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  const nodes = document.querySelectorAll("[role='dialog'], [role='alertdialog'], [role='menu']");
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.closest("[data-guided-slot='dialog']") || node.querySelector("[data-guided-slot='dialog']")) continue;
    const style = getComputedStyle(node);
    if (overlayBlocks({
      hiddenAttr: node.hasAttribute("hidden"),
      ariaHidden: node.getAttribute("aria-hidden"),
      dataState: node.getAttribute("data-state"),
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      hasBox: node.getClientRects().length > 0,
    })) return true;
  }
  return document.activeElement instanceof HTMLSelectElement;
}

/** Defer a completion dialog while a higher overlay or text entry is active. */
export function terminalBlocked(entry: boolean, explain: boolean): boolean {
  if (entry || explain) return true;
  if (guidanceBlocked()) return true;
  const el = document.activeElement;
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.closest("[data-guided-slot='dialog']")) return true;
  return false;
}

/**
 * True after this page has continuously watched the same active run.
 * Hiding the tab or changing the run starts the observation again.
 * Pointer activity does not reset it.
 */
export function useObservedComputation(runId: string | null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!runId) return;
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      timer = window.setTimeout(() => setReady(true), COMPUTATION_OBSERVED_MS);
    };
    const onVisibility = () => {
      setReady(false);
      arm();
    };
    arm();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [runId]);
  return ready;
}
