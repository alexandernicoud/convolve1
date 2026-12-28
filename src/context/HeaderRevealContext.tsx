import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

const HEADER_PX = 80;
/** Visible strip height when header is collapsed in reveal mode */
export const HEADER_PEEK_PX = 12;

/** Inset around the compact (rounded) header bar on all sides — matches workspace gutters */
export const HEADER_INSET_PX = 10;
/** Inner height of the expanded header bar */
export const HEADER_INNER_EXPANDED_PX = 80;
/** Inner height when collapsed to peek strip */
export const HEADER_INNER_PEEK_PX = 12;

/**
 * Viewport Y where the technical shell (sidebar + workspace) should start:
 * top inset + inner bar + bottom inset below the bar.
 */
export function getCompactShellTopPx(revealMode: boolean, headerRevealed: boolean): number {
  const inner = revealMode && !headerRevealed ? HEADER_INNER_PEEK_PX : HEADER_INNER_EXPANDED_PX;
  return HEADER_INSET_PX + inner + HEADER_INSET_PX;
}

/**
 * Routes where the global header uses the slim top strip + expand-on-hover behavior.
 * All other routes keep the header fully visible at all times.
 */
export function isCompactHeaderPathname(pathname: string): boolean {
  if (pathname === "/archive/homepage") return false;
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) return true;
  if (pathname.startsWith("/archive")) return true;
  if (pathname === "/credits" || pathname === "/account") return true;
  if (pathname.startsWith("/tools/")) return true;
  if (pathname.startsWith("/products/labeling-optimizer/")) return true;
  if (pathname.startsWith("/products/trainer/analysis/")) return true;
  return false;
}

/**
 * Canonical authenticated workspace routes rendered inside WorkspaceShell / TechnicalLayout.
 * These routes own their own authenticated DashboardTopBar + sidebar chrome and must never
 * mount the public marketing Header above the workspace.
 */
export function isCanonicalWorkspacePathname(pathname: string): boolean {
  if (pathname.startsWith("/archive")) return false;
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) return true;
  if (pathname === "/credits" || pathname === "/account") return true;
  if (pathname.startsWith("/tools/")) return true;
  if (pathname.startsWith("/products/labeling-optimizer/")) return true;
  if (pathname.startsWith("/products/trainer/analysis/")) return true;
  return false;
}

/**
 * Single-screen routes where the revealed header floats over the shell instead of pushing it
 * down, so hovering the header never resizes (reflows) the page layout.
 */
export function isOverlayHeaderPathname(pathname: string): boolean {
  return pathname === "/dashboard" || pathname === "/archive/dashboard";
}

type Ctx = {
  headerStripPx: number;
  headerContentPushPx: number;
  /** Top offset for fixed TechnicalLayout on compact routes (below inset header). */
  compactShellTopPx: number;
  headerRevealed: boolean;
  setHeaderRevealed: (v: boolean) => void;
  /** True only on dashboard + technical routes (and fine pointer): header can collapse to peek strip */
  revealMode: boolean;
  /** Revealed header overlays the shell (no reflow); see isOverlayHeaderPathname. */
  headerOverlay: boolean;
};

const HeaderRevealContext = createContext<Ctx | null>(null);

export function HeaderRevealProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const compactRoute = useMemo(() => isCompactHeaderPathname(pathname), [pathname]);

  const [finePointer, setFinePointer] = useState(true);
  const [headerRevealed, setHeaderRevealedState] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    const sync = () => {
      const fine = mq.matches;
      setFinePointer(fine);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  /** Collapse behavior only on dashboard / technical pages, and only with fine pointer */
  const revealMode = compactRoute && finePointer;

  useEffect(() => {
    if (!compactRoute) {
      setHeaderRevealedState(true);
    } else if (finePointer) {
      setHeaderRevealedState(false);
    } else {
      setHeaderRevealedState(true);
    }
  }, [compactRoute, pathname, finePointer]);

  const setHeaderRevealed = useCallback((v: boolean) => {
    setHeaderRevealedState(v);
  }, []);

  const headerStripPx = useMemo(() => {
    if (!revealMode) return HEADER_PX;
    return headerRevealed ? HEADER_PX : HEADER_PEEK_PX;
  }, [revealMode, headerRevealed]);

  const headerOverlay = revealMode && isOverlayHeaderPathname(pathname);

  const canonicalWorkspace = useMemo(() => isCanonicalWorkspacePathname(pathname), [pathname]);

  const compactShellTopPx = useMemo(() => {
    if (canonicalWorkspace) return 0;
    if (!compactRoute) return HEADER_PX;
    if (headerOverlay) return getCompactShellTopPx(true, false);
    return getCompactShellTopPx(revealMode, revealMode ? headerRevealed : true);
  }, [canonicalWorkspace, compactRoute, revealMode, headerRevealed, headerOverlay]);

  const headerContentPushPx = useMemo(() => {
    if (!compactRoute) return HEADER_PX;
    return compactShellTopPx;
  }, [compactRoute, compactShellTopPx]);

  const value = useMemo(
    () => ({
      headerStripPx,
      headerContentPushPx,
      compactShellTopPx,
      headerRevealed: revealMode ? headerRevealed : true,
      setHeaderRevealed,
      revealMode,
      headerOverlay,
    }),
    [compactShellTopPx, headerContentPushPx, headerRevealed, headerStripPx, revealMode, setHeaderRevealed, headerOverlay],
  );

  return <HeaderRevealContext.Provider value={value}>{children}</HeaderRevealContext.Provider>;
}

export function useHeaderReveal() {
  const ctx = useContext(HeaderRevealContext);
  if (!ctx) throw new Error("useHeaderReveal must be used within HeaderRevealProvider");
  return ctx;
}

export const HEADER_HEIGHT_PX = HEADER_PX;
