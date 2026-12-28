import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/context/AuthContext";
import { CHAPTER, ChapterTitle, Container, Reveal } from "../ui";
import { CtaTrace } from "./CtaTrace";
import { FirstModelChart, prefetchFirstModelCharts } from "./FirstModelChart";
import {
  firstModelLaunchPath,
  readFirstModelCatalog,
  saveFirstModelIntent,
  type FirstModelInstrument,
} from "./firstModelLaunch";

const FALLBACK_STOCKS: FirstModelInstrument[] = [
  { ticker: "AAPL", name: "Apple", logo: "/marketing/logos/apple.svg", maxYears: 40, ready: false, yearsReady: [] },
  { ticker: "MSFT", name: "Microsoft", logo: "/marketing/logos/microsoft.svg", maxYears: 40, ready: false, yearsReady: [] },
  { ticker: "NVDA", name: "NVIDIA", logo: "/marketing/logos/nvidia.svg", maxYears: 27, ready: false, yearsReady: [] },
  { ticker: "AMZN", name: "Amazon", logo: "/marketing/logos/amazon.svg", maxYears: 29, ready: false, yearsReady: [] },
  { ticker: "GOOGL", name: "Alphabet", logo: "/marketing/logos/google.svg", maxYears: 22, ready: false, yearsReady: [] },
  { ticker: "META", name: "Meta", logo: "/marketing/logos/meta.svg", maxYears: 14, ready: false, yearsReady: [] },
  { ticker: "TSLA", name: "Tesla", logo: "/marketing/logos/tesla.svg", maxYears: 16, ready: false, yearsReady: [] },
  { ticker: "AMD", name: "AMD", logo: "/marketing/logos/amd.svg", maxYears: 40, ready: false, yearsReady: [] },
  { ticker: "JPM", name: "JPMorgan", logo: "/marketing/logos/jpmorgan.svg", maxYears: 40, ready: false, yearsReady: [] },
  { ticker: "COST", name: "Costco", logo: "/marketing/logos/costco.svg", maxYears: 40, ready: false, yearsReady: [] },
];

export function FirstModelSection({
  compact = true,
  pane = "all",
}: {
  compact?: boolean;
  /** Phone lock: choose the stock, then review the chart. Desktop keeps both. */
  pane?: "all" | "choose" | "review";
}) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [stocks, setStocks] = useState<FirstModelInstrument[]>(FALLBACK_STOCKS);
  const [ticker, setTicker] = useState("MSFT");
  const stock = stocks.find((s) => s.ticker === ticker) ?? stocks[1] ?? FALLBACK_STOCKS[1];
  const [years, setYears] = useState(Math.min(8, stock.maxYears));
  const [launching, setLaunching] = useState(false);
  const launchLock = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void readFirstModelCatalog().then((list) => {
      if (cancelled || !list?.length) return;
      setStocks(list);
      const cur = list.find((s) => s.ticker === ticker) ?? list.find((s) => s.ready) ?? list[0];
      if (cur) {
        setTicker(cur.ticker);
        setYears((y) => Math.min(y, cur.maxYears));
      }
      // Default stock first (chart loads via FirstModelChart); then selective prefetch.
      const order = ["MSFT", ...list.map((s) => s.ticker).filter((t) => t !== "MSFT")];
      window.setTimeout(() => prefetchFirstModelCharts(order.slice(0, 4)), 600);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const yearReady =
    stock.ready &&
    Array.isArray(stock.yearsReady) &&
    stock.yearsReady.length > 0 &&
    stock.yearsReady.includes(years);
  const canTrain = Boolean(yearReady && !launching);

  const onPick = (t: string) => {
    const s = stocks.find((x) => x.ticker === t);
    if (!s) return;
    setTicker(t);
    setYears((y) => Math.min(Math.max(1, y), s.maxYears));
  };

  const onTrain = () => {
    if (!canTrain || launchLock.current) return;
    launchLock.current = true;
    setLaunching(true);
    saveFirstModelIntent({ symbol: ticker, years, action: "beginner-train" }, session?.user?.id ?? null);
    const dest = firstModelLaunchPath(ticker, years);
    if (!session) {
      navigate(`/signup?next=${encodeURIComponent(dest)}`);
      return;
    }
    navigate(dest);
  };

  return (
    <section
      id="first-model"
      className={cn(
        "relative isolate scroll-mt-20",
        compact ? "flex h-full max-h-[calc(100svh-5rem)] min-h-0 flex-col overflow-hidden" : ""
      )}
    >
      <Container
        className={cn(
          "relative flex flex-col lg:justify-between",
          compact
            ? "h-full max-h-[calc(100svh-5rem)] justify-between py-3 lg:py-6 [@media(min-height:900px)]:lg:py-9"
            : CHAPTER.shellPad,
          "min-h-0"
        )}
      >
        <div className="shrink-0">
          <Reveal>
            <ChapterTitle className="max-lg:text-[clamp(1.7rem,7vw,2.2rem)]" line1="Your first model." line2="About as hard as setting an alarm" />
          </Reveal>
          <Reveal delay={0.06}>
            <p className={cn(CHAPTER.intro, "max-lg:mt-2 max-lg:text-[15px] max-lg:leading-snug", compact && "lg:mt-4")}>
              Pick a stock. Choose how much history your AI should learn from. We&apos;ll take care of the rest.
            </p>
          </Reveal>
        </div>

        <div
          className={cn(
            "grid grid-cols-1 items-stretch gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-12 lg:gap-8 xl:gap-10",
            compact ? "mt-4 min-h-0 flex-1 lg:mt-6 [@media(min-height:900px)]:mt-8 [@media(min-height:900px)]:lg:mt-10" : CHAPTER.stageGap,
            pane === "review" && "max-lg:flex max-lg:flex-col"
          )}
        >
          {/* Left ~35% — defines shared vertical bounds for the chart */}
          <div
            className={cn(
              "contents lg:col-span-4 lg:flex lg:min-h-0 lg:flex-col lg:justify-between xl:col-span-4",
              compact ? "lg:gap-5 [@media(min-height:900px)]:lg:gap-8" : "lg:gap-8"
            )}
          >
            <div className={cn("order-1 lg:order-none", pane === "review" && "max-lg:hidden")}>
              <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-white/40">Stock</p>
              <div className="mt-3 grid grid-cols-5 gap-1.5 sm:gap-2">
                {stocks.map((s) => {
                  const on = s.ticker === ticker;
                  return (
                    <button
                      key={s.ticker}
                      type="button"
                      onClick={() => onPick(s.ticker)}
                      aria-pressed={on}
                      title={s.name}
                      className={cn(
                        "flex min-h-11 flex-col items-center justify-center gap-1 rounded-2xl border px-0.5 py-2 transition-colors outline-none",
                        "focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black",
                        on
                          ? "border-[#a6ecc8]/45 bg-[#a6ecc8]/[0.08]"
                          : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]",
                        !s.ready && "opacity-70"
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-xl",
                          on ? "bg-[#a6ecc8]/15" : "bg-white/[0.07]"
                        )}
                      >
                        <img
                          src={s.logo}
                          alt=""
                          className={cn("h-4 w-4 object-contain brightness-0 invert", on ? "opacity-95" : "opacity-75")}
                          draggable={false}
                        />
                      </span>
                      <span className={cn("text-[11px] font-medium leading-none", on ? "text-white" : "text-white/70")}>{s.ticker}</span>
                    </button>
                  );
                })}
              </div>

              <div className={cn(compact ? "mt-3 lg:mt-5 [@media(min-height:900px)]:lg:mt-8" : "mt-8")}>
                <div className="flex items-end justify-between gap-4">
                  <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-white/40">History</p>
                  <p className="font-extralight tracking-[-0.04em] text-white max-lg:text-[1.75rem] lg:text-[clamp(2.25rem,3.6vw,3.25rem)]">
                    {years}
                    <span className="ml-1 text-[0.45em] font-light text-white/40">years</span>
                  </p>
                </div>
                <input
                  type="range"
                  min={1}
                  max={Math.max(1, stock.maxYears)}
                  value={Math.min(years, stock.maxYears)}
                  onChange={(e) => setYears(Number(e.target.value))}
                  className="mt-2 h-11 w-full accent-[#a6ecc8]"
                  aria-label="Years of history"
                />
                <div className="mt-1.5 flex justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-white/30">
                  <span>1 yr</span>
                  <span>
                    Up to {stock.maxYears} yrs · {stock.name}
                  </span>
                </div>
              </div>
            </div>

            {pane === "review" ? (
              <p className="order-1 font-mono text-[12px] uppercase tracking-[0.16em] text-white/55 lg:hidden">
                {stock.ticker} · {years} years
              </p>
            ) : null}
            <div className={cn("order-3 lg:order-none", pane === "choose" && "max-lg:hidden")}>
              <button
                type="button"
                disabled={!canTrain}
                onClick={onTrain}
                className={cn(
                  "group convolve-magnetic relative accent-btn convolve-press inline-flex h-[54px] w-full min-w-0 items-center justify-center gap-2.5 overflow-hidden rounded-full px-8 text-[15px] font-medium tracking-[-0.01em] sm:w-auto sm:min-w-[14rem] sm:px-10",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black",
                  !canTrain && "cursor-not-allowed opacity-40"
                )}
              >
                <CtaTrace variant="primary" phase={0.05} />
                {launching ? (
                  <>
                    <Loader2 className="relative h-4 w-4 animate-spin" aria-hidden />
                    <span className="relative">Starting…</span>
                  </>
                ) : (
                  <>
                    <span className="relative">Train your first model</span>
                    <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
                  </>
                )}
              </button>
              {!stock.ready ? (
                <p className="mt-1.5 text-[13px] text-white/55">This instrument is not available for training yet.</p>
              ) : !yearReady ? (
                <p className="mt-1.5 text-[13px] text-white/55">
                  {years} years is not prepared for {stock.name} yet. Choose a ready history span.
                </p>
              ) : null}
            </div>
          </div>

          {/* Right ~65% — same grid row, stretched to match configurator bounds */}
          <div
            className={cn(
              "order-2 w-full shrink-0 lg:order-none lg:col-span-8 lg:h-full lg:min-h-0 xl:col-span-8",
              pane === "choose" && "max-lg:hidden",
              pane === "review" ? "min-h-[220px] flex-1" : compact ? "h-[168px]" : "h-[min(72vw,440px)] min-h-[300px]"
            )}
          >
            <FirstModelChart ticker={ticker} years={years} name={stock.name} />
          </div>
        </div>

        <div
          className={cn(
            "shrink-0",
            compact ? "h-3 lg:h-4 [@media(min-height:900px)]:h-6 [@media(min-height:900px)]:lg:h-8" : "h-6 lg:h-8"
          )}
          aria-hidden
        />
      </Container>
    </section>
  );
}

export default FirstModelSection;
