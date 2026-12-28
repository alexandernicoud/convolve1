import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { apiUrl } from "@/lib/api";

export type OhlcBar = { d: string; o: number; h: number; l: number; c: number };

type SeriesPayload = {
  symbol: string;
  available_years: number;
  full_coverage_start: string;
  full_coverage_end: string;
  bars: OhlcBar[];
};

/** Full daily series per ticker — slider filters locally without re-fetching. */
const seriesCache = new Map<string, SeriesPayload>();
const inflight = new Map<string, Promise<SeriesPayload | null>>();

async function loadSeries(symbol: string): Promise<SeriesPayload | null> {
  const key = symbol.toUpperCase();
  const hit = seriesCache.get(key);
  if (hit) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;

  const req = (async () => {
    try {
    // Public marketing endpoint. Production uses the API origin, not the Vercel host.
    const res = await fetch(
      apiUrl(`/api/first-model/chart?symbol=${encodeURIComponent(key)}&years=40&aggregate=0`),
      { credentials: "include" }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      symbol?: string;
      available_years?: number;
      full_coverage_start?: string;
      full_coverage_end?: string;
      coverage_start?: string;
      coverage_end?: string;
      bars?: OhlcBar[];
    };
    if (!body?.bars?.length) return null;
    const payload: SeriesPayload = {
      symbol: (body.symbol || key).toUpperCase(),
      available_years: Math.max(1, Math.min(40, Number(body.available_years) || 40)),
      full_coverage_start: body.full_coverage_start || body.coverage_start || body.bars[0].d,
      full_coverage_end: body.full_coverage_end || body.coverage_end || body.bars[body.bars.length - 1].d,
      bars: body.bars,
    };
    seriesCache.set(key, payload);
    return payload;
    } catch {
      return null;
    }
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, req);
  return req;
}

/** Prefetch a few homepage instruments in the background after the default loads. */
export function prefetchFirstModelCharts(tickers: string[]) {
  for (const t of tickers) {
    const key = t.toUpperCase();
    if (seriesCache.has(key) || inflight.has(key)) continue;
    void loadSeries(key);
  }
}

function windowBars(daily: OhlcBar[], years: number): OhlcBar[] {
  if (!daily.length) return [];
  const end = new Date(`${daily[daily.length - 1].d}T00:00:00Z`);
  const startMs = end.getTime() - years * 365 * 24 * 60 * 60 * 1000 - 2 * 24 * 60 * 60 * 1000;
  const window = daily.filter((b) => new Date(`${b.d}T00:00:00Z`).getTime() >= startMs);
  return window.length ? window : daily;
}

/** Visualisation-only aggregation — must not change training timeframe. */
function aggregateBars(window: OhlcBar[], years: number): { bars: OhlcBar[]; interval: string } {
  if (years <= 3 || window.length <= 260) return { bars: window, interval: "1d" };

  const useMonth = years > 15 || window.length > 4000;
  const buckets = new Map<string, OhlcBar>();
  for (const r of window) {
    const dt = new Date(`${r.d}T00:00:00Z`);
    let key: string;
    if (useMonth) {
      key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    } else {
      // ISO week key (UTC) — matches server %G-W%V intent closely enough for viz.
      const tmp = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
      tmp.setUTCDate(tmp.getUTCDate() + 4 - (tmp.getUTCDay() || 7));
      const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
      const week = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
      key = `${tmp.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
    }
    const b = buckets.get(key);
    if (!b) {
      buckets.set(key, { d: r.d, o: r.o, h: r.h, l: r.l, c: r.c });
    } else {
      b.h = Math.max(b.h, r.h);
      b.l = Math.min(b.l, r.l);
      b.c = r.c;
    }
  }
  return {
    bars: Array.from(buckets.values()).sort((a, b) => (a.d < b.d ? -1 : 1)),
    interval: useMonth ? "1mo" : "1wk",
  };
}

function fmtPrice(n: number) {
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 100) return n.toFixed(1);
  return n.toFixed(2);
}

function intervalLabel(interval: string) {
  if (interval === "1wk") return "Weekly OHLC";
  if (interval === "1mo") return "Monthly OHLC";
  return null;
}

/** Premium monochrome candlestick chart for the first-model configurator. */
export function FirstModelChart({
  ticker,
  years,
  name,
}: {
  ticker: string;
  years: number;
  name: string;
}) {
  const [series, setSeries] = useState<SeriesPayload | null>(() => seriesCache.get(ticker.toUpperCase()) ?? null);
  const [loading, setLoading] = useState(!seriesCache.has(ticker.toUpperCase()));
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [fade, setFade] = useState(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const reqId = useRef(0);
  const shownTicker = useRef(ticker);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const id = ++reqId.current;
    const key = ticker.toUpperCase();
    const cached = seriesCache.get(key);
    if (cached) {
      setSeries(cached);
      setLoading(false);
      setFailed(false);
      shownTicker.current = key;
      setFade(0.72);
      const t = window.setTimeout(() => setFade(1), 120);
      return () => window.clearTimeout(t);
    }

    setLoading(true);
    setFailed(false);
    void loadSeries(key)
      .then((p) => {
        if (reqId.current !== id) return; // stale response — ignore
        if (!p) {
          setFailed(true);
          setLoading(false);
          return;
        }
        setSeries(p);
        setLoading(false);
        shownTicker.current = key;
        setFade(0.72);
        window.setTimeout(() => setFade(1), 140);
      })
      .catch(() => {
        if (reqId.current !== id) return;
        setFailed(true);
        setLoading(false);
      });
  }, [ticker, retry]);

  // Subtle fade when only the history window changes (data already local).
  useEffect(() => {
    setHover(null);
    setFade(0.78);
    const t = window.setTimeout(() => setFade(1), 100);
    return () => window.clearTimeout(t);
  }, [years]);

  const view = useMemo(() => {
    if (!series?.bars.length) return null;
    const y = Math.max(1, Math.min(years, series.available_years || 40));
    const window = windowBars(series.bars, y);
    const { bars, interval } = aggregateBars(window, y);
    if (!bars.length) return null;
    return {
      bars,
      interval,
      coverage_start: bars[0].d,
      coverage_end: bars[bars.length - 1].d,
      years: y,
      symbol: series.symbol,
    };
  }, [series, years]);

  const layout = useMemo(() => {
    const bars = view?.bars ?? [];
    const W = 900;
    const H = 420;
    const pad = { t: 16, r: 56, b: 28, l: 12 };
    if (!bars.length) return null;
    const lo = Math.min(...bars.map((b) => b.l));
    const hi = Math.max(...bars.map((b) => b.h));
    const span = Math.max(1e-6, hi - lo);
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const n = bars.length;
    const slot = plotW / Math.max(1, n);
    const bodyW = Math.max(1.2, Math.min(7, slot * 0.62));
    const y = (p: number) => pad.t + (1 - (p - lo) / span) * plotH;
    const x = (i: number) => pad.l + (i + 0.5) * slot;
    const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      y: pad.t + t * plotH,
      v: hi - t * span,
    }));
    return { W, H, pad, bars, lo, hi, y, x, bodyW, grid, plotW, plotH };
  }, [view]);

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!layout || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * layout.W;
    const i = Math.round((mx - layout.pad.l) / (layout.plotW / Math.max(1, layout.bars.length)) - 0.5);
    if (i >= 0 && i < layout.bars.length) setHover(i);
  };

  const showChart = Boolean(layout && view && (!failed || series));
  const label = intervalLabel(view?.interval || "");

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[18px] border border-white/[0.1] bg-[#08090b]">
      <div className="flex shrink-0 items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
        <p className="text-[14px] font-medium tracking-tight text-white">
          {ticker} · {years} {years === 1 ? "year" : "years"}
          {label ? <span className="ml-2 text-[11px] font-normal text-white/35">{label}</span> : null}
        </p>
        <span className="text-[12px] text-white/40">{name}</span>
      </div>

      <div className="relative min-h-0 flex-1">
        {showChart && layout && view ? (
          <div className="absolute inset-0 transition-opacity duration-150 ease-out" style={{ opacity: fade }}>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${layout.W} ${layout.H}`}
              className="absolute inset-0 h-full w-full"
              preserveAspectRatio="none"
              role="img"
              aria-label={`${ticker} candlestick chart`}
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            >
              {layout.grid.map((g) => (
                <g key={g.y}>
                  <line
                    x1={layout.pad.l}
                    x2={layout.W - layout.pad.r}
                    y1={g.y}
                    y2={g.y}
                    stroke="rgba(255,255,255,0.06)"
                  />
                  <text
                    x={layout.W - layout.pad.r + 6}
                    y={g.y + 3}
                    fill="rgba(255,255,255,0.32)"
                    fontSize="11"
                    fontFamily="ui-monospace, monospace"
                  >
                    {fmtPrice(g.v)}
                  </text>
                </g>
              ))}
              {layout.bars.map((b, i) => {
                const up = b.c >= b.o;
                const x = layout.x(i);
                const yO = layout.y(b.o);
                const yC = layout.y(b.c);
                const yH = layout.y(b.h);
                const yL = layout.y(b.l);
                const top = Math.min(yO, yC);
                const bot = Math.max(yO, yC);
                const fill = up ? "rgba(244,245,247,0.88)" : "rgba(120,124,132,0.92)";
                return (
                  <g key={`${b.d}-${i}`}>
                    <line x1={x} x2={x} y1={yH} y2={yL} stroke="rgba(255,255,255,0.45)" strokeWidth={1} />
                    <rect
                      x={x - layout.bodyW / 2}
                      y={top}
                      width={layout.bodyW}
                      height={Math.max(1, bot - top)}
                      fill={fill}
                    />
                  </g>
                );
              })}
              {hover != null ? (
                <g>
                  <line
                    x1={layout.x(hover)}
                    x2={layout.x(hover)}
                    y1={layout.pad.t}
                    y2={layout.H - layout.pad.b}
                    stroke="rgba(166,236,200,0.35)"
                    strokeWidth={1}
                  />
                </g>
              ) : null}
              <text
                x={layout.pad.l}
                y={layout.H - 8}
                fill="rgba(255,255,255,0.3)"
                fontSize="11"
                fontFamily="ui-monospace, monospace"
              >
                {view.coverage_start}
              </text>
              <text
                x={layout.W - layout.pad.r}
                y={layout.H - 8}
                textAnchor="end"
                fill="rgba(255,255,255,0.3)"
                fontSize="11"
                fontFamily="ui-monospace, monospace"
              >
                {view.coverage_end}
              </text>
            </svg>
            {hover != null && layout.bars[hover] ? (
              <div className="pointer-events-none absolute left-3 top-3 rounded-lg border border-white/[0.1] bg-black/80 px-3 py-2 text-[12px] text-white/80 backdrop-blur-md">
                <p className="font-mono text-[11px] text-white/45">{layout.bars[hover].d}</p>
                <p className="mt-1 tabular-nums">
                  O {fmtPrice(layout.bars[hover].o)} · H {fmtPrice(layout.bars[hover].h)} · L{" "}
                  {fmtPrice(layout.bars[hover].l)} · C {fmtPrice(layout.bars[hover].c)}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <div className="absolute inset-0 flex items-center justify-center bg-[#08090b]/55 px-6 text-center backdrop-blur-[1px]">
            <p className="max-w-sm text-[14px] leading-relaxed text-white/45">Loading historical prices…</p>
          </div>
        ) : null}

        {!loading && failed && !showChart ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="max-w-sm text-[14px] leading-relaxed text-white/45">
              Historical prices for this instrument could not be loaded.
            </p>
            <button
              type="button"
              onClick={() => setRetry((n) => n + 1)}
              className="rounded-full border border-white/20 px-4 py-1.5 text-[13px] text-white/80 hover:border-white/40"
            >
              Try again
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default FirstModelChart;
