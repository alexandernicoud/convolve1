import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { motion, useTransform, type MotionValue } from "framer-motion";
import { fetchApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useRunQuote } from "@/components/RunCostHint";
import {
  formatMinor,
  tierLines,
  type BillingCatalog,
  type Tier,
} from "@/features/billing/model";
import { CHAPTER, ChapterTitle, Container, Pinned, V2_SCROLL_PACE, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";

const pill =
  "group relative inline-flex h-[44px] items-center justify-center gap-2 overflow-hidden rounded-full border border-white/20 bg-transparent px-6 text-[14px] font-medium tracking-[-0.01em] text-white/55 transition-colors duration-200 hover:border-white/35 hover:bg-white/[0.03] hover:text-white/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black";

const TRAINER_PARAMS = {
  use_standard_config: false,
  dataset_images: 2000,
  epochs: 12,
  image_height: 224,
  image_width: 224,
  val_split: 0.2,
};

const BACKTEST_PARAMS = {
  dataset_images: 600,
  sample_size: "all",
  engine: "v2",
};

const CATALOG_CACHE_KEY = "convolve.public.billing.catalog";

function readCachedCatalog(): BillingCatalog | null {
  try {
    const raw = sessionStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BillingCatalog;
    return parsed?.tiers?.length ? parsed : null;
  } catch {
    return null;
  }
}

function useCatalog() {
  const [catalog, setCatalog] = useState<BillingCatalog | null>(() => readCachedCatalog());
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    fetchApi("/api/billing/catalog")
      .then((r) => (r.ok ? (r.json() as Promise<BillingCatalog>) : Promise.reject()))
      .then((c) => {
        if (!live) return;
        setCatalog(c);
        try {
          sessionStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(c));
        } catch {
          /* private mode */
        }
      })
      .catch(() => {
        if (!live) return;
        setFailed(!readCachedCatalog());
      });
    return () => {
      live = false;
    };
  }, [tick]);
  return { catalog, failed, retry: () => setTick((n) => n + 1) };
}

function CostExample() {
  const trainer = useRunQuote("trainer", TRAINER_PARAMS);
  const analysis = useRunQuote("analysis", {});
  const backtest = useRunQuote("backtester", BACKTEST_PARAMS);

  const fmt = (n: number | null | undefined, loading: boolean) => (loading ? "…" : n != null ? String(n) : "—");

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-4 sm:gap-y-1">
      <p className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">Example first-model cost</p>
      <p className="text-[13.5px] leading-snug text-white/65">
        <span className="text-white/85">Training: {fmt(trainer.quote?.cost, trainer.loading)} credits</span>
        <span className="mx-2 text-white/25">|</span>
        <span>
          Visual analysis: {fmt(analysis.quote?.cost, analysis.loading)} credits
          <span className="text-white/35"> · optional</span>
        </span>
        <span className="mx-2 text-white/25">|</span>
        <span>
          Independent backtest: {fmt(backtest.quote?.cost, backtest.loading)} credits
          <span className="text-white/35"> · optional</span>
        </span>
      </p>
    </div>
  );
}

function PlanCard({
  tier,
  emphasis,
}: {
  tier: Tier;
  emphasis?: MotionValue<number>;
}) {
  const href = `/products?plan=${encodeURIComponent(tier.id)}#pricing`;
  const lines = tierLines(tier).filter((l) => l.included).slice(0, 5);
  return (
    <motion.article
      className="flex h-full flex-col rounded-[14px] border border-white/[0.12] bg-[#0b0c0f] px-4 py-4 sm:px-5 sm:py-4"
      style={emphasis ? { opacity: emphasis } : undefined}
    >
      <h3 className="text-[16px] font-medium tracking-[-0.02em] text-white">{tier.name}</h3>
      <p className="mt-3 text-[clamp(1.7rem,2.2vw,2.05rem)] font-extralight leading-none tracking-[-0.03em] text-white">
        {formatMinor(tier.price.amount_minor, tier.price.currency)}
        <span className="ml-1.5 text-[13px] text-white/45">/ {tier.price.interval ?? "month"}</span>
      </p>
      <p className="mt-1.5 text-[13px] tabular-nums text-[#a6ecc8]/85">
        {tier.monthly_credits.toLocaleString("en-US")} credits / month
      </p>
      <p className="mt-2 text-[13px] leading-snug text-white/55">{tier.summary}</p>
      <ul className="mt-3 flex-1 space-y-1.5">
        {lines.map((l) => (
          <li key={l.label} className="flex gap-2 text-[12.5px] leading-snug text-white/55">
            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#a6ecc8]/70" aria-hidden />
            <span>{l.label}</span>
          </li>
        ))}
      </ul>
      <Link
        to={href}
        className="group relative mt-4 inline-flex h-[44px] w-full items-center justify-center gap-2 overflow-hidden rounded-full accent-btn convolve-press px-5 text-[14px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
      >
        <CtaTrace variant="primary" phase={0.15} />
        <span className="relative">View {tier.name}</span>
        <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
      </Link>
    </motion.article>
  );
}

function PricingLayout({
  tiers,
  accents,
}: {
  tiers: Tier[];
  accents?: MotionValue<number>[];
}) {
  return (
    <div className="flex min-h-0 flex-col justify-center">
      <ChapterTitle line1="Your research." line2="Your budget" />
      <p className="mt-3 max-w-2xl text-[15px] leading-[1.5] text-white/60 lg:mt-4 lg:text-[16px]">
        From your first model to advanced financial AI research. Choose the resources you need.
      </p>

      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:mt-6">
        {tiers.map((tier, i) => (
          <PlanCard key={tier.id} tier={tier} emphasis={accents?.[i]} />
        ))}
      </div>

      <div className="mt-4 flex flex-col gap-3 border-t border-white/[0.08] pt-3 sm:mt-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 lg:pt-4">
        <div className="min-w-0 flex-1">
          <CostExample />
          <p className="mt-1.5 text-[12px] leading-relaxed text-white/35">
            Credits are spent when you run tools. Subscriptions renew monthly; extra packs are available from your account.
          </p>
        </div>
        <Link to="/products#pricing" className={cn(pill, "shrink-0 self-start sm:self-center")}>
          <CtaTrace variant="secondary" phase={0.9} />
          <span className="relative">Full pricing details</span>
          <ArrowRight className="relative h-4 w-4" aria-hidden />
        </Link>
      </div>
    </div>
  );
}

function PricingAnimated({
  progress,
  tiers,
}: {
  progress: MotionValue<number>;
  tiers: Tier[];
}) {
  const a0 = useTransform(progress, [0.1, 0.3], [0.65, 1]);
  const a1 = useTransform(progress, [0.25, 0.45], [0.65, 1]);
  const a2 = useTransform(progress, [0.4, 0.6], [0.65, 1]);
  return <PricingLayout tiers={tiers} accents={[a0, a1, a2]} />;
}

function PricingBody({ progress }: { progress?: MotionValue<number> }) {
  const { catalog, failed, retry } = useCatalog();
  const tiers = (catalog?.tiers ?? []).filter((t) => t.availability === "available").sort((a, b) => a.rank - b.rank);

  if (!catalog) {
    return (
      <div className="flex flex-col">
        <ChapterTitle line1="Your research." line2="Your budget" />
        <p className={CHAPTER.intro}>From your first model to advanced financial AI research. Choose the resources you need.</p>
        <div className="mt-5 rounded-[14px] border border-white/[0.1] bg-white/[0.02] px-4 py-5">
          <p className="text-[14px] text-white/60">{failed ? "Pricing is temporarily unavailable." : "Loading planned pricing…"}</p>
          {failed ? (
            <button type="button" onClick={retry} className="mt-3 text-[13px] text-white/80 underline underline-offset-2">
              Try again
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (progress) {
    return <PricingAnimated progress={progress} tiers={tiers} />;
  }
  return <PricingLayout tiers={tiers} />;
}

function PricingPinnedBody({ p }: { p: MotionValue<number> }) {
  return (
    <Container className="flex h-full min-h-0 flex-col justify-center py-4 lg:py-5">
      <PricingBody progress={p} />
    </Container>
  );
}

export function PricingSection() {
  const pin = usePinEnabled(720);

  if (!pin) {
    return (
      <section id="pricing" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
        <Container className={cn("relative flex flex-col justify-center", CHAPTER.viewport, CHAPTER.shellPad)}>
          <PricingBody />
        </Container>
      </section>
    );
  }

  return (
    <section id="pricing" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="150vh" pace={V2_SCROLL_PACE}>
        {(p) => <PricingPinnedBody p={p} />}
      </Pinned>
    </section>
  );
}

export default PricingSection;
