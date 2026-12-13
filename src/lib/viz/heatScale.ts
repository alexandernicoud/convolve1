/**
 * Shared Grad-CAM-style scientific heat scale used by Labeling Optimizer Search Space
 * charts and Analysis Lab saliency / SmoothGrad overlays.
 *
 * Deep purple → purple → magenta → orange → yellow.
 */
export const HEAT_SCALE: [number, string][] = [
  [0, "#5B2C8B"],
  [0.22, "#8E3FB8"],
  [0.45, "#D44A9A"],
  [0.72, "#F08A3C"],
  [1, "#F6E05E"],
];

export function heatRgb(t: number): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  let i = 0;
  while (i < HEAT_SCALE.length - 1 && HEAT_SCALE[i + 1]![0] < u) i += 1;
  const [t0, c0] = HEAT_SCALE[i]!;
  const [t1, c1] = HEAT_SCALE[Math.min(i + 1, HEAT_SCALE.length - 1)]!;
  const parse = (hex: string) => {
    const h = hex.replace("#", "");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)] as const;
  };
  const [r0, g0, b0] = parse(c0);
  const [r1, g1, b1] = parse(c1);
  if (t1 === t0) return [r0, g0, b0];
  const f = (u - t0) / (t1 - t0);
  return [Math.round(r0 + (r1 - r0) * f), Math.round(g0 + (g1 - g0) * f), Math.round(b0 + (b1 - b0) * f)];
}

export function heatColorAt(t: number): string {
  const [r, g, b] = heatRgb(t);
  const hex2 = (n: number) => n.toString(16).padStart(2, "0");
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

export function heatRgba(t: number, a: number): string {
  const [r, g, b] = heatRgb(t);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** CSS linear-gradient (left → right) for colourbars. */
export function heatScaleCss(direction: "90deg" | "180deg" = "90deg"): string {
  const stops = HEAT_SCALE.map(([t, c]) => `${c} ${(t * 100).toFixed(0)}%`).join(", ");
  return `linear-gradient(${direction}, ${stops})`;
}
