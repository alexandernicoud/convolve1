import { useSyncExternalStore } from "react";

/**
 * Shared layout breakpoints. Tools use these instead of local media queries.
 *
 * - Below 768px (`md`): phone. The shell uses the bottom navigation and hides the sidebar.
 * - 768px and up: persistent sidebar.
 * - Below 1024px (`lg`): compact header menu, one configuration column, expandable review, full-screen assistance.
 * - 1024px and up: 62/38 configuration and a side assistance panel. Header actions stay in the compact menu until 1280px.
 */
export const PHONE_LAYOUT_QUERY = "(max-width: 767px)";
export const WIDE_LAYOUT_QUERY = "(min-width: 1024px)";

/** Height of the phone navigation row, excluding the safe-area inset. */
export const MOBILE_NAV_HEIGHT = "4.25rem";

function subscribe(query: string, onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useMedia(query: string, serverSnapshot: boolean): boolean {
  return useSyncExternalStore(
    (onChange) => subscribe(query, onChange),
    () => window.matchMedia(query).matches,
    () => serverSnapshot,
  );
}

/** True when the configuration columns and the full header actions are shown. */
export function useWideLayout(): boolean {
  return useMedia(WIDE_LAYOUT_QUERY, true);
}

/** True when the bottom navigation replaces the sidebar. */
export function usePhoneLayout(): boolean {
  return useMedia(PHONE_LAYOUT_QUERY, false);
}
