/**
 * Colour roles for canonical technical workspaces.
 * The authority is `docs/design/convolve-brand-system.md`.
 * Search Hub is the density reference. The homepage hero is the public reference.
 * These tokens are not a licence to recolour a scientific scale or a financial series.
 * Sequential colour stays in `@/lib/viz/heatScale`. Ordinary monochrome series stay in `@/lib/viz/tokens`.
 *
 * Canonical T0-C2A tokens (do not invent alternatives per page):
 * - Canvas `#050505` — application ground
 * - Surface `#0D0D0D` — primary content panels
 * - Elevated `#141414` — nested controls / rows
 * - Border `#2E2E2E`
 * - Brand accent `#A6ECC8` — selection, focus, active indicators, deliberate series
 * - Primary action remains white fill / `#050505` label (`accent-btn`)
 * - Financial chart accent `#8FB3E0` stays for equity/P&L series only
 */

export const WORKSPACE = {
  canvas: "#050505",
  surface: "#0D0D0D",
  elevated: "#141414",
  border: "#2E2E2E",
  track: "#2A2A2A",
  text: "#FAFAFA",
  /** White at 70%. Secondary copy. Not a second accent. */
  textSecondary: "rgb(250 250 250 / 0.7)",
  /** White at 55%. Metadata and axis-adjacent notes. */
  textMuted: "rgb(250 250 250 / 0.55)",
  /** Brand mint. Punctuation, selection, continuation, and a chosen analytical series. Not a default. */
  accent: "#A6ECC8",
  /** Restrained comparison. Not a heat colour. */
  comparison: "#C4B5FD",
  warning: "#FCD34D",
  warningText: "rgb(254 243 199 / 0.9)",
  error: "#FCA5A5",
  /** Positive financial outcome or a recorded success. Not decoration. */
  positive: "#6EE7B7",
  /** Primary button fill. Label is `canvas`. */
  action: "#FAFAFA",
  radius: {
    panel: "0.75rem",
    section: "1rem",
    control: "0.5rem",
  },
  space: {
    card: "0.5rem",
    section: "1.25rem",
  },
} as const;

/**
 * Scientific workspace series. Mint is the deliberately selected primary series.
 * White, grey and purple are comparisons. This is not the palette for activity or account charts.
 */
export const WORKSPACE_SERIES = {
  training: "#FAFAFA",
  validation: "#A6ECC8",
  comparison: "#C4B5FD",
  baseline: "rgba(250,250,250,0.48)",
  zero: "rgba(250,250,250,0.28)",
  checkpoint: "rgba(166,236,200,0.85)",
} as const;

/** Activity and account statistics. Monochrome. Do not substitute mint for a bar that only means "a count". */
export const ACTIVITY_SERIES = {
  primary: "#FAFAFA",
  secondary: "rgba(250,250,250,0.55)",
  tertiary: "rgba(250,250,250,0.28)",
} as const;

export const WORKSPACE_CHART = {
  grid: "rgba(250,250,250,0.08)",
  axis: "rgba(250,250,250,0.22)",
  tick: "rgba(250,250,250,0.72)",
} as const;
