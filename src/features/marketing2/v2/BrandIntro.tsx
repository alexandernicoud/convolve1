import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "framer-motion";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { contours } from "../visuals/TopoMap";

/**
 * Cinematic brand intro for the homepage.
 * Contour field + dense mathematical vortex → large brand lockup.
 * Portaled above the header so the nav only appears with the hero reveal.
 *
 * First-paint contract: `index.html` may set `html.brand-intro-pending` before JS.
 * This component must start `active` synchronously when the intro should play so the
 * portal covers the homepage on the first React paint (no homepage flash).
 */

const SESSION_KEY = "convolve-v2-brand-intro-played";
const PENDING_CLASS = "brand-intro-pending";

/** Module guard for the current document; sessionStorage covers SPA navigations in the same tab. */
let playedThisDocumentLoad = false;

function hasPlayedThisSession(): boolean {
  if (playedThisDocumentLoad) return true;
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markPlayedThisSession() {
  playedThisDocumentLoad = true;
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    /* private mode / blocked storage — document flag still prevents remount loops */
  }
}

function clearIntroPending() {
  try {
    document.documentElement.classList.remove(PENDING_CLASS);
  } catch {
    /* ignore */
  }
}

/** True when the cinematic intro should run on this mount (sync-safe for first paint). */
function shouldPlayBrandIntro(): boolean {
  if (typeof window === "undefined") return false;
  if (prefersReduced()) return false;
  if (hasPlayedThisSession()) return false;
  return true;
}

/**
 * Absolute timeline (ms) — Phase 7 pacing (~3.2s total):
 * 0–350 field · 350–1400 vortex (accelerating) · 1400–1750 mark · 1550–2000 wordmark ·
 * 1850–2200 slogan · 2200–2550 brief hold · 2550–3200 fade word/slogan + geometric logo → nav.
 */
const DURATION_MS = 3200;
const T_VORTEX0 = 350;
const T_VORTEX1 = 1400;
const T_LOGO0 = 1400;
const T_LOGO1 = 1750;
const T_WORD0 = 1550;
const T_WORD1 = 2000;
const T_SLOGAN0 = 1850;
const T_SLOGAN1 = 2200;
const T_HOLD_END = 2550;
const T_FLY_END = 3200;
const WORD = "convolve";

const BG = "#050506";
const MINT = "#a6ecc8";
const ICE = "rgba(214,226,245,0.85)";

function clamp01(t: number) {
  return Math.min(1, Math.max(0, t));
}

function progress(elapsed: number, a: number, b: number) {
  return clamp01((elapsed - a) / Math.max(1, b - a));
}

type Kind = "eq" | "frac" | "candle" | "chart" | "net" | "matrix";

type Particle = {
  kind: Kind;
  /** Polar birth: angle + normalised radius (0.22–1.05) */
  theta0: number;
  rNorm: number;
  depth: number;
  scale: number;
  opacity: number;
  phase: number;
  seed: number;
  dir: 1 | -1;
  /** Angular speed multiplier */
  omega: number;
  label?: string;
  num?: string;
  den?: string;
  rows?: string[][];
};

/** Professionally typeset-facing expressions (serif sprites). Varied; not product claims. */
const EQ_TEXTS = [
  "(f ∗ g)(t) = ∫₋∞^∞ f(τ) g(t − τ) dτ",
  "∇_θ 𝓛 = (1/n) Σᵢ ∇_θ ℓ(yᵢ, ŷᵢ)",
  "ℓ_BCE = −[y log ŷ + (1 − y) log(1 − ŷ)]",
  "σ(z) = 1 / (1 + e^{−z})",
  "softmax(z)_i = e^{z_i} / Σⱼ e^{z_j}",
  "m̂_t = m_t / (1 − β₁ᵗ)",
  "v̂_t = v_t / (1 − β₂ᵗ)",
  "θ ← θ − α · m̂_t / (√v̂_t + ε)",
  "p(θ∣D) ∝ p(D∣θ) p(θ)",
  "𝓛(θ) = −Σ log p(xᵢ∣θ)",
  "X = U Σ Vᵀ",
  "det(A − λI) = 0",
  "ℱ{f}(ω) = ∫ f(t) e^{−iωt} dt",
  "w* = arg max_w (μᵀw) / √(wᵀΣw)",
  "dS_t = μ S_t dt + σ S_t dW_t",
  "∂V/∂t + ½σ²S² ∂²V/∂S² + rS ∂V/∂S − rV = 0",
  "Sharpe = (E[R] − r_f) / σ_R",
  "VaR_α = −inf{x : F_R(x) ≥ α}",
  "corr(X,Y) = Cov(X,Y)/(σ_X σ_Y)",
  "KL(p ‖ q) = Σ pᵢ log(pᵢ/qᵢ)",
  "H(p) = −Σ pᵢ log pᵢ",
  "ReLU(z) = max(0, z)",
  "y = Conv₂d(X; W) + b",
  "∂L/∂W = Xᵀ · δ",
  "𝔼[R] = Σ pᵢ rᵢ",
  "Var(X) = 𝔼[X²] − (𝔼[X])²",
  "N(μ, σ²)",
  "Φ(z) = (1/√(2π)) ∫₋∞^z e^{−t²/2} dt",
  "R_t = log(P_t / P_{t−1})",
  "β = (XᵀX)⁻¹ Xᵀ y",
  "‖Ax − b‖₂²",
  "tr(Σ) = Σᵢ λᵢ",
  "κ(A) = ‖A‖ ‖A⁻¹‖",
  "∇ · F = ∂F_x/∂x + ∂F_y/∂y",
  "Π = αS − B(S,t)",
  "γ = ∂²V/∂S²",
  "Δ = ∂V/∂S",
  "C = S N(d₁) − K e^{−rT} N(d₂)",
  "d₁ = [ln(S/K) + (r + σ²/2)T] / (σ√T)",
  "ρ_{i j} ∈ [−1, 1]",
];

const FRACS: { num: string; den: string }[] = [
  { num: "∂L", den: "∂θ" },
  { num: "1", den: "1 + e^{−z}" },
  { num: "μᵀ w", den: "√(wᵀ Σ w)" },
  { num: "e^{z_i}", den: "Σⱼ e^{z_j}" },
  { num: "P(A∩B)", den: "P(B)" },
  { num: "Cov(X,Y)", den: "σ_X σ_Y" },
  { num: "m̂_t", den: "√v̂_t + ε" },
  { num: "∂²V", den: "∂S²" },
];

const MATRICES: string[][][] = [
  [
    ["w₁₁", "w₁₂"],
    ["w₂₁", "w₂₂"],
  ],
  [
    ["Σ₁₁", "Σ₁₂"],
    ["Σ₂₁", "Σ₂₂"],
  ],
  [
    ["∂f/∂x", "∂f/∂y"],
    ["∂g/∂x", "∂g/∂y"],
  ],
];

function prefersReduced(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function easeInCubic(t: number): number {
  return t * t * t;
}

function easeInExpo(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, 10 * t - 10);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function mulberry32(a: number) {
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SERIF = '"Times New Roman", Times, "Noto Serif", Georgia, serif';

function buildParticles(count: number): Particle[] {
  const rnd = mulberry32(0xc0ffee);
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const roll = rnd();
    let kind: Kind = "eq";
    if (roll > 0.78) kind = "frac";
    else if (roll > 0.88) kind = "candle";
    else if (roll > 0.93) kind = "chart";
    else if (roll > 0.96) kind = "net";
    else if (roll > 0.985) kind = "matrix";
    // Bias toward equations
    if (i % 5 !== 0 && (kind === "candle" || kind === "chart" || kind === "net")) kind = "eq";

    const theta0 = rnd() * Math.PI * 2;
    const rNorm = 0.22 + rnd() * 0.82;
    const p: Particle = {
      kind,
      theta0,
      rNorm,
      depth: rnd(),
      scale: 0.72 + rnd() * 0.85,
      opacity: 0.34 + rnd() * 0.52,
      phase: rnd() * Math.PI * 2,
      seed: rnd() * 1e9,
      dir: 1, // coherent orbital direction
      omega: 0.85 + rnd() * 0.45,
    };
    if (kind === "eq") p.label = EQ_TEXTS[i % EQ_TEXTS.length];
    if (kind === "frac") {
      const f = FRACS[i % FRACS.length];
      p.num = f.num;
      p.den = f.den;
    }
    if (kind === "matrix") p.rows = MATRICES[i % MATRICES.length];
    out.push(p);
  }
  return out;
}

function drawCandles(ctx: CanvasRenderingContext2D, seed: number, w: number, h: number) {
  const rnd = mulberry32(seed | 0);
  const n = 7;
  const gap = w / n;
  ctx.strokeStyle = "rgba(255,255,255,0.48)";
  ctx.fillStyle = "rgba(255,255,255,0.26)";
  ctx.lineWidth = 1;
  let price = h * 0.55;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = o + (rnd() - 0.48) * h * 0.3;
    const hi = Math.max(o, c) + rnd() * h * 0.1;
    const lo = Math.min(o, c) - rnd() * h * 0.1;
    const x = gap * (i + 0.5);
    ctx.beginPath();
    ctx.moveTo(x, lo);
    ctx.lineTo(x, hi);
    ctx.stroke();
    const top = Math.min(o, c);
    const bh = Math.max(2, Math.abs(c - o));
    if (c >= o) ctx.strokeRect(x - gap * 0.2, top, gap * 0.4, bh);
    else ctx.fillRect(x - gap * 0.2, top, gap * 0.4, bh);
    price = c;
  }
}

function drawChart(ctx: CanvasRenderingContext2D, seed: number, w: number, h: number) {
  const rnd = mulberry32(seed | 0);
  ctx.strokeStyle = "rgba(255,255,255,0.4)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  let y = h * (0.35 + rnd() * 0.3);
  for (let i = 0; i <= 22; i++) {
    const x = (i / 22) * w;
    y += (rnd() - 0.48) * h * 0.14;
    y = Math.max(h * 0.1, Math.min(h * 0.9, y));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function drawNet(ctx: CanvasRenderingContext2D, seed: number, w: number, h: number) {
  const rnd = mulberry32(seed | 0);
  const layers = [2, 4, 3, 2];
  const nodes: { x: number; y: number }[][] = [];
  layers.forEach((n, li) => {
    const col: { x: number; y: number }[] = [];
    for (let i = 0; i < n; i++) col.push({ x: (li / (layers.length - 1)) * w, y: ((i + 1) / (n + 1)) * h });
    nodes.push(col);
  });
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 0.7;
  for (let li = 0; li < nodes.length - 1; li++) {
    for (const a of nodes[li]) {
      for (const b of nodes[li + 1]) {
        if (rnd() > 0.35) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }
  }
  for (const col of nodes) {
    for (const p of col) {
      ctx.beginPath();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function paintFrac(num: string, den: string, opacity: number, scale: number): HTMLCanvasElement {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const fs = Math.round(13 + scale * 5);
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = `italic ${fs}px ${SERIF}`;
  const nw = measure.measureText(num).width;
  const dw = measure.measureText(den).width;
  const tw = Math.max(nw, dw) + 10;
  const th = fs * 2.4 + 8;
  const c = document.createElement("canvas");
  c.width = Math.ceil(tw * dpr);
  c.height = Math.ceil(th * dpr);
  const ctx = c.getContext("2d")!;
  ctx.scale(dpr, dpr);
  ctx.font = `italic ${fs}px ${SERIF}`;
  ctx.fillStyle = `rgba(244,245,247,${0.4 + opacity * 0.4})`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(num, tw / 2, fs * 0.65);
  ctx.strokeStyle = `rgba(244,245,247,${0.45 + opacity * 0.3})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(4, th / 2);
  ctx.lineTo(tw - 4, th / 2);
  ctx.stroke();
  ctx.fillText(den, tw / 2, th / 2 + fs * 0.7);
  return c;
}

function paintMatrix(rows: string[][], opacity: number, scale: number): HTMLCanvasElement {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const fs = Math.round(11 + scale * 3);
  const cellW = fs * 3.2;
  const cellH = fs * 1.5;
  const pad = 10;
  const tw = rows[0].length * cellW + pad * 2;
  const th = rows.length * cellH + pad * 2;
  const c = document.createElement("canvas");
  c.width = Math.ceil(tw * dpr);
  c.height = Math.ceil(th * dpr);
  const ctx = c.getContext("2d")!;
  ctx.scale(dpr, dpr);
  ctx.strokeStyle = `rgba(244,245,247,${0.35 + opacity * 0.3})`;
  ctx.lineWidth = 1.2;
  // brackets
  ctx.beginPath();
  ctx.moveTo(pad * 0.6, pad * 0.4);
  ctx.lineTo(2, pad * 0.4);
  ctx.lineTo(2, th - pad * 0.4);
  ctx.lineTo(pad * 0.6, th - pad * 0.4);
  ctx.moveTo(tw - pad * 0.6, pad * 0.4);
  ctx.lineTo(tw - 2, pad * 0.4);
  ctx.lineTo(tw - 2, th - pad * 0.4);
  ctx.lineTo(tw - pad * 0.6, th - pad * 0.4);
  ctx.stroke();
  ctx.font = `italic ${fs}px ${SERIF}`;
  ctx.fillStyle = `rgba(244,245,247,${0.4 + opacity * 0.35})`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  rows.forEach((row, ri) => {
    row.forEach((cell, ci) => {
      ctx.fillText(cell, pad + ci * cellW + cellW / 2, pad + ri * cellH + cellH / 2);
    });
  });
  return c;
}

function paintGlyph(p: Particle, size: number): HTMLCanvasElement {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (p.kind === "frac" && p.num && p.den) return paintFrac(p.num, p.den, p.opacity, p.scale);
  if (p.kind === "matrix" && p.rows) return paintMatrix(p.rows, p.opacity, p.scale);
  if (p.kind === "eq" && p.label) {
    const fontSize = Math.round(12 + p.scale * 5);
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = `italic ${fontSize}px ${SERIF}`;
    const textW = Math.ceil(measure.measureText(p.label).width);
    const padX = 8;
    const padY = 6;
    const c = document.createElement("canvas");
    c.width = Math.ceil((textW + padX * 2) * dpr);
    c.height = Math.ceil((fontSize + padY * 2) * dpr);
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.font = `italic ${fontSize}px ${SERIF}`;
    ctx.fillStyle = `rgba(244,245,247,${0.36 + p.opacity * 0.42})`;
    ctx.textBaseline = "middle";
    ctx.fillText(p.label, padX, (fontSize + padY * 2) / 2);
    return c;
  }
  const side = Math.round(size * dpr);
  const c = document.createElement("canvas");
  c.width = side;
  c.height = side;
  const ctx = c.getContext("2d")!;
  ctx.scale(dpr, dpr);
  const s = size;
  if (p.kind === "candle") drawCandles(ctx, p.seed, s, s * 0.65);
  else if (p.kind === "chart") drawChart(ctx, p.seed, s, s * 0.6);
  else drawNet(ctx, p.seed, s, s * 0.65);
  return c;
}

/** Timing driven by absolute ms via `elapsed`, normalised only for field/converge. */
function stageWeights(elapsed: number) {
  const t = elapsed / DURATION_MS;
  const field = 1 - easeInCubic(clamp01((t - 0.08) / 0.12));
  // Progressive acceleration: analytical start → sharper finish (ease-in on the window).
  const converge = easeInCubic(clamp01((elapsed - T_VORTEX0) / Math.max(1, T_VORTEX1 - T_VORTEX0)));
  const logo = easeOutCubic(progress(elapsed, T_LOGO0, T_LOGO1));
  const word = easeOutCubic(progress(elapsed, T_WORD0, T_WORD1));
  const slogan = easeOutCubic(progress(elapsed, T_SLOGAN0, T_SLOGAN1));
  const fly = easeInOutCubic(progress(elapsed, T_HOLD_END, T_FLY_END));
  return { field, converge, logo, word, slogan, fly };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Navigation geometric mark only — destination for the logo traveller. */
function measureNavMark(): DOMRect | null {
  try {
    const el = document.querySelector('a[aria-label="Convolve home"] [aria-label="Convolve"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    return r;
  } catch {
    return null;
  }
}

function strokeContourField(
  ctx: CanvasRenderingContext2D,
  segs: ArrayLike<number>,
  w: number,
  h: number,
  cx: number,
  cy: number,
  compress: number,
  alpha: number,
  mintBoost: number
) {
  const minor = new Path2D();
  const major = new Path2D();
  for (let s = 0; s < segs.length; s += 5) {
    const x1 = (segs[s] - 0.5) * w * compress + cx;
    const y1 = (segs[s + 1] - 0.5) * h * compress + cy;
    const x2 = (segs[s + 2] - 0.5) * w * compress + cx;
    const y2 = (segs[s + 3] - 0.5) * h * compress + cy;
    const path = segs[s + 4] % 5 === 0 ? major : minor;
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
  }
  ctx.save();
  ctx.globalAlpha = 0.11 * alpha;
  ctx.strokeStyle = ICE;
  ctx.lineWidth = 0.65;
  ctx.stroke(minor);
  ctx.globalAlpha = 0.2 * alpha;
  ctx.lineWidth = 1.05;
  ctx.stroke(major);
  if (mintBoost > 0.01) {
    ctx.globalAlpha = 0.1 * alpha * mintBoost;
    ctx.strokeStyle = MINT;
    ctx.lineWidth = 0.85;
    ctx.stroke(major);
  }
  ctx.restore();
}

function drawContours(
  ctx: CanvasRenderingContext2D,
  primary: ArrayLike<number>,
  secondary: ArrayLike<number>,
  w: number,
  h: number,
  cx: number,
  cy: number,
  alpha: number,
  pull: number,
  logoT: number
) {
  if (alpha < 0.01) return;
  // During logo resolve, field expands slightly and stays rich — not emptied out
  const compress = 1 - pull * 0.06 + logoT * 0.04;
  const mintBoost = Math.min(1, pull * 0.5 + logoT * 0.85);
  strokeContourField(ctx, primary, w, h, cx, cy, compress, alpha, mintBoost);
  // Second centre — offset for multi-basin atmosphere
  strokeContourField(
    ctx,
    secondary,
    w * 1.05,
    h * 0.98,
    cx - w * 0.06,
    cy + h * 0.08,
    compress * 0.98,
    alpha * 0.75,
    mintBoost * 0.6
  );
}

/** Sharp technical frame — axes, ticks, fine grid. No soft orbital / eco rings. */
function drawTechnicalFrame(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  baseR: number,
  pull: number,
  logoT: number,
  alpha: number
) {
  if (alpha < 0.01) return;
  const settle = Math.max(pull, logoT);
  const a = alpha * (0.2 + settle * 0.8);
  const R = baseR * (0.78 + logoT * 0.22);

  ctx.save();
  ctx.translate(cx, cy);

  // Crosshair axes
  ctx.strokeStyle = `rgba(255,255,255,${0.14 * a})`;
  ctx.lineWidth = 1;
  const arm = R * 1.65;
  const gap = R * 0.55;
  ctx.beginPath();
  ctx.moveTo(-arm, 0);
  ctx.lineTo(-gap, 0);
  ctx.moveTo(gap, 0);
  ctx.lineTo(arm, 0);
  ctx.moveTo(0, -arm);
  ctx.lineTo(0, -gap);
  ctx.moveTo(0, gap);
  ctx.lineTo(0, arm);
  ctx.stroke();

  // Axis ticks
  for (let i = -4; i <= 4; i++) {
    if (i === 0) continue;
    const x = (i / 4) * arm * 0.92;
    const y = (i / 4) * arm * 0.92;
    const long = i % 2 === 0;
    ctx.beginPath();
    ctx.strokeStyle = `rgba(255,255,255,${(long ? 0.28 : 0.12) * a})`;
    ctx.moveTo(x, long ? -6 : -3.5);
    ctx.lineTo(x, long ? 6 : 3.5);
    ctx.moveTo(long ? -6 : -3.5, y);
    ctx.lineTo(long ? 6 : 3.5, y);
    ctx.stroke();
  }

  // Fine square registration marks (corners) — precise, not circular
  const corner = R * 1.05;
  const tick = 10;
  ctx.strokeStyle = `rgba(166,236,200,${0.22 * a * Math.max(logoT, pull * 0.5)})`;
  ctx.lineWidth = 1;
  (
    [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const
  ).forEach(([sx, sy]) => {
    const x = sx * corner;
    const y = sy * corner;
    ctx.beginPath();
    ctx.moveTo(x, y - sy * tick);
    ctx.lineTo(x, y);
    ctx.lineTo(x - sx * tick, y);
    ctx.stroke();
  });

  // Single restrained mint origin
  if (logoT > 0.15) {
    ctx.beginPath();
    ctx.fillStyle = `rgba(166,236,200,${0.7 * logoT * a})`;
    ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export function BrandIntro() {
  const reduceMotionHook = useReducedMotion();
  /** Sync initial state — avoids one-frame homepage flash before useEffect. */
  const [active, setActive] = useState(() => shouldPlayBrandIntro());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const lockupRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLDivElement | null>(null);
  const wordRef = useRef<HTMLDivElement | null>(null);
  const sloganRef = useRef<HTMLParagraphElement | null>(null);
  const letterRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const periodRef = useRef<HTMLSpanElement | null>(null);
  /** Geometric logo only — FLIP from lockup mark → nav mark. */
  const travellerRef = useRef<HTMLDivElement | null>(null);
  const contourPrimary = useMemo(() => contours(), []);
  const contourSecondary = useMemo(() => contours({ x0: -0.2, y0: -0.05, x1: 0.9, y1: 1.1 }, 130, 95), []);

  /**
   * Before paint: drop the HTML pending cover and lock body chrome when playing,
   * or clear a stale pending class when the intro is skipped this session.
   */
  useLayoutEffect(() => {
    if (active) {
      clearIntroPending();
      document.body.classList.add("brand-intro-active");
      return;
    }
    clearIntroPending();
  }, [active]);

  useEffect(() => {
    if (prefersReduced() || reduceMotionHook) {
      clearIntroPending();
      markPlayedThisSession();
      if (active) setActive(false);
      document.body.classList.remove("brand-intro-active", "brand-intro-flying");
      window.dispatchEvent(new CustomEvent("convolve:brand-intro-done"));
      return;
    }
    if (!active) {
      /* Already played this session (or never started) — homepage shows normally. */
      clearIntroPending();
      window.dispatchEvent(new CustomEvent("convolve:brand-intro-done"));
    }
  }, [reduceMotionHook, active]);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    clearIntroPending();
    document.body.classList.add("brand-intro-active");

    let cancelled = false;
    let raf = 0;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      markPlayedThisSession();
      document.body.classList.remove("brand-intro-active");
      setActive(false);
      return;
    }

    const n = window.innerWidth < 768 ? 85 : window.innerWidth < 1200 ? 110 : 135;
    const particles = buildParticles(n);
    const glyphs = particles.map((p) => paintGlyph(p, 78 + p.scale * 48));
    const segsPrimary = contourPrimary.segs;
    const segsSecondary = contourSecondary.segs;

    let start = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";

    let flyStarted = false;
    let flyFrom: DOMRect | null = null;
    let flyTo: DOMRect | null = null;

    const teardown = () => {
      cancelled = true;
      markPlayedThisSession();
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      document.documentElement.style.overflow = prevOverflow;
      clearIntroPending();
      document.body.classList.remove("brand-intro-active", "brand-intro-flying");
      wrap.style.pointerEvents = "none";
      setActive(false);
      window.dispatchEvent(new CustomEvent("convolve:brand-intro-done"));
    };

    const finishSafe = () => {
      if (cancelled) return;
      teardown();
    };

    const onSkip = (e: KeyboardEvent | MouseEvent) => {
      if ("key" in e && e.key !== "Escape" && e.key !== "Enter" && e.key !== " ") return;
      finishSafe();
    };
    window.addEventListener("keydown", onSkip);
    wrap.addEventListener("pointerdown", onSkip);

    const frame = (now: number) => {
      if (cancelled) return;
      if (!start) start = now;
      const elapsed = now - start;
      const { field, converge, logo: logoT, word: wordT, slogan: sloganT, fly: flyT } = stageWeights(elapsed);

      const w = window.innerWidth;
      const h = window.innerHeight;
      const cx = w * 0.5;
      const cy = h * 0.46;
      const maxR = Math.hypot(w, h) * 0.55;

      // ——— Lockup choreography (DOM) — freeze once flight owns the brand ———
      if (!flyStarted) {
        if (lockupRef.current) {
          lockupRef.current.style.opacity = logoT > 0.02 || wordT > 0 ? "1" : "0";
        }
        if (markRef.current) {
          const e = easeOutCubic(logoT);
          markRef.current.style.opacity = String(Math.min(1, e * 1.1));
          markRef.current.style.filter = `blur(${(1 - e) * 10}px)`;
          markRef.current.style.transform = `scale(${0.88 + e * 0.12})`;
          markRef.current.style.clipPath = "none";
          markRef.current.style.setProperty("-webkit-clip-path", "none");
        }
        const letters = letterRefs.current;
        for (let i = 0; i < letters.length; i++) {
          const el = letters[i];
          if (!el) continue;
          const local = clamp01((wordT * (letters.length + 1.35) - i) / 1.35);
          const e = easeOutCubic(local);
          const y = (1 - e) * 28;
          const blur = (1 - e) * 8;
          const track = (1 - e) * 0.08;
          el.style.transform = `translateY(${y}%) translateX(${track * 12}px)`;
          el.style.opacity = String(e);
          el.style.filter = `blur(${blur}px)`;
          el.style.letterSpacing = `${track}em`;
        }
        if (periodRef.current) {
          const local = clamp01((wordT - 0.7) / 0.3);
          const e = easeOutCubic(local);
          periodRef.current.style.transform = `translateY(${(1 - e) * 18}%)`;
          periodRef.current.style.opacity = String(e);
          periodRef.current.style.filter = `blur(${(1 - e) * 6}px)`;
        }
        if (wordRef.current) {
          wordRef.current.style.opacity = wordT > 0.05 ? "1" : "0";
          wordRef.current.style.visibility = "visible";
        }
        if (sloganRef.current) {
          const up = (1 - sloganT) * 14;
          sloganRef.current.style.opacity = String(sloganT);
          sloganRef.current.style.transform = `translateY(${up}px)`;
        }
      }

      // ——— Canvas field ———
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, w, h);

      const pullGlobal = easeInExpo(converge);
      const atmosFade = flyStarted ? 1 - flyT : 1;
      const contourAlpha = (0.65 + field * 0.35 + logoT * 0.25) * atmosFade;
      drawContours(ctx, segsPrimary, segsSecondary, w, h, cx, cy, contourAlpha, pullGlobal, logoT);
      drawTechnicalFrame(
        ctx,
        cx,
        cy,
        Math.min(w, h) * 0.24,
        pullGlobal,
        logoT,
        atmosFade * (0.4 + field * 0.35 + logoT * 0.55)
      );

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const g = glyphs[i];

        const lag = p.depth * 0.12;
        const local = Math.min(1, Math.max(0, (converge - lag) / Math.max(0.001, 1 - lag)));
        const pull = easeInExpo(local);

        const drift = field * (1 - pull) * 0.012 * maxR;
        const rField = p.rNorm * maxR + Math.sin(elapsed * 0.0004 + p.phase) * drift;
        const residual = logoT > 0.2 && p.depth > 0.55 ? 0.12 + p.depth * 0.1 : 0;
        const r =
          rField * Math.pow(1 - pull, 1.2) * (0.04 + 0.96 * (1 - p.depth * 0.15 * pull)) +
          residual * maxR * (0.55 + Math.sin(elapsed * 0.0003 + p.phase) * 0.02);
        const theta =
          p.theta0 +
          p.dir *
            (elapsed * 0.00015 * (1 - pull) * p.omega +
              pull * p.omega * Math.PI * 2 * 0.85 +
              logoT * elapsed * 0.00004 * p.omega);

        const foreshorten = 1 - p.depth * 0.14 * pull;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r * foreshorten;

        const scale = p.scale * (1 - pull * 0.88) * (0.75 + (1 - p.depth) * 0.3) * (residual > 0 ? 0.55 : 1);
        const rot = theta + Math.PI / 2 + (1 - pull) * Math.sin(p.phase) * 0.08;
        const fadeIn = Math.min(1, elapsed / 500);
        const vanishCore = 1 - easeInCubic(Math.min(1, Math.max(0, (local - 0.82) / 0.18)));
        const residualAlpha = residual > 0 ? 0.18 * logoT * atmosFade : 0;
        const alpha =
          (p.opacity * fadeIn * vanishCore * (1 - Math.min(1, logoT * 1.05)) + residualAlpha) * atmosFade;

        if (alpha < 0.02 || scale < 0.03) continue;

        const gw = g.width / Math.min(2, dpr);
        const gh = g.height / Math.min(2, dpr);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rot * 0.12);
        ctx.scale(scale, scale);
        ctx.globalAlpha = alpha * (0.55 + (1 - p.depth) * 0.45);
        ctx.drawImage(g, -gw / 2, -gh / 2, gw, gh);
        ctx.restore();
      }

      // Soften canvas during fly so the hero shows through while the mark travels
      if (flyStarted && canvas) {
        canvas.style.opacity = String(1 - flyT);
      }
      if (flyStarted && wrap) {
        wrap.style.background = flyT > 0.15 ? "transparent" : BG;
        wrap.style.pointerEvents = flyT > 0.2 ? "none" : "auto";
      }

      // ——— Exit: fade wordmark + slogan; geometric logo FLIP → nav mark ———
      if (elapsed >= T_HOLD_END && !flyStarted) {
        flyFrom = markRef.current?.getBoundingClientRect() ?? null;
        flyTo = measureNavMark();
        if (!flyFrom || !flyTo || !travellerRef.current) {
          finishSafe();
          return;
        }

        // Hide source mark before traveller appears — one geometric logo only.
        if (markRef.current) {
          markRef.current.style.opacity = "0";
          markRef.current.style.visibility = "hidden";
        }

        flyStarted = true;
        document.body.classList.remove("brand-intro-active");
        document.body.classList.add("brand-intro-flying");

        const t = travellerRef.current;
        t.style.display = "block";
        t.style.visibility = "visible";
        t.style.opacity = "1";
        t.style.left = `${flyFrom.left}px`;
        t.style.top = `${flyFrom.top}px`;
        t.style.width = `${flyFrom.width}px`;
        t.style.height = `${flyFrom.height}px`;
        t.style.transformOrigin = "top left";
        t.style.transform = "translate(0px, 0px) scale(1)";
      }

      if (flyStarted) {
        const ease = easeInOutCubic(flyT);
        // Wordmark + slogan fade early; logo continues alone.
        const textFade = 1 - clamp01(flyT / 0.35);
        if (wordRef.current) wordRef.current.style.opacity = String(textFade);
        if (sloganRef.current) sloganRef.current.style.opacity = String(textFade * sloganT);

        if (travellerRef.current && flyFrom && flyTo) {
          const dx = flyTo.left - flyFrom.left;
          const dy = flyTo.top - flyFrom.top;
          const sx = flyTo.width / Math.max(1, flyFrom.width);
          const sy = flyTo.height / Math.max(1, flyFrom.height);
          const s = sx + (sy - sx) * 0.5;
          const scale = 1 + (s - 1) * ease;
          const arc = Math.sin(ease * Math.PI) * Math.min(32, Math.abs(dy) * 0.12 + 14);
          travellerRef.current.style.transform = `translate(${dx * ease}px, ${dy * ease - arc}px) scale(${scale})`;
          travellerRef.current.style.opacity = "1";
        }
      }

      if (elapsed >= T_FLY_END) {
        if (travellerRef.current) {
          travellerRef.current.style.opacity = "0";
          travellerRef.current.style.visibility = "hidden";
          travellerRef.current.style.display = "none";
        }
        // Reveal nav mark; header wordmark transitions in via its own CSS.
        document.body.classList.remove("brand-intro-flying");
        finishSafe();
        return;
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onSkip);
      wrap.removeEventListener("pointerdown", onSkip);
      document.documentElement.style.overflow = prevOverflow;
      clearIntroPending();
      document.body.classList.remove("brand-intro-active", "brand-intro-flying");
    };
  }, [active, contourPrimary.segs, contourSecondary.segs]);

  if (!active || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={wrapRef}
      className="fixed inset-0 z-[100] bg-[#050506]"
      style={{ pointerEvents: "auto" }}
      role="presentation"
      aria-hidden
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div
        ref={lockupRef}
        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center opacity-0"
      >
        <div
          ref={markRef}
          className="will-change-transform"
          style={{
            width: "min(36vw, 176px)",
            height: "min(36vw, 176px)",
            opacity: 0,
            transform: "scale(0.88)",
            filter: "blur(10px)",
          }}
        >
          <ConvolveMark accented={false} className="h-full w-full bg-white" title="Convolve" />
        </div>
        <div
          ref={wordRef}
          className="mt-2 flex font-extralight tracking-[-0.055em] text-white"
          style={{ fontSize: "clamp(3.75rem, 8.5vw, 7.5rem)", lineHeight: 0.95 }}
        >
          {WORD.split("").map((ch, i) => (
            <span
              key={`${ch}-${i}`}
              ref={(el) => {
                letterRefs.current[i] = el;
              }}
              className="inline-block will-change-transform"
              style={{ opacity: 0, filter: "blur(8px)", transform: "translateY(28%)" }}
            >
              {ch}
            </span>
          ))}
          <span
            ref={periodRef}
            className="inline-block will-change-transform"
            style={{ color: MINT, opacity: 0, filter: "blur(6px)", transform: "translateY(18%)" }}
          >
            .
          </span>
        </div>
        <p
          ref={sloganRef}
          className="mt-2.5 font-light tracking-[-0.03em] text-white/60 will-change-transform"
          style={{ fontSize: "clamp(1.35rem, 2.3vw, 2rem)", lineHeight: 1.2, opacity: 0, transform: "translateY(14px)" }}
        >
          Complexity, simplified<span style={{ color: MINT }}>.</span>
        </p>
      </div>
      {/* Geometric logo traveller only — wordmark does not fly */}
      <div
        ref={travellerRef}
        className="pointer-events-none fixed z-[110] hidden will-change-transform"
        style={{ opacity: 0, top: 0, left: 0 }}
        aria-hidden
      >
        <ConvolveMark accented={false} className="h-full w-full bg-white" title="Convolve" />
      </div>
      <span className="sr-only">Convolve brand introduction. Press Escape to skip.</span>
    </div>,
    document.body
  );
}

export default BrandIntro;
