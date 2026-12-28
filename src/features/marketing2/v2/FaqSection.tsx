import { useState } from "react";
import { motion, useMotionValueEvent, useTransform, type MotionValue } from "framer-motion";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { cn } from "@/lib/utils";
import { CHAPTER, ChapterTitle, Container, Pinned, V2_SCROLL_PACE, useMediaQuery, usePinEnabled } from "../ui";

const FAQS: { q: string; a: string }[] = [
  {
    q: "Do I need programming or machine-learning experience?",
    a: "No. Convolve is a browser-based research workspace. You configure experiments, train models and run backtests through the interface — without writing code or setting up GPUs.",
  },
  {
    q: "How does Convolve train AI on financial charts?",
    a: "Price history is rendered as labelled chart images. Convolutional neural networks — the same class of models used in medical image recognition — learn patterns from those charts. You choose the labelling rule, architecture and training settings; Convolve runs the training on its servers. Shared technique family does not mean trading results match clinical reliability.",
  },
  {
    q: "Can I create models, organise experiments and compare versions?",
    a: "Yes. A training run produces a model. An experiment groups datasets, training runs, model versions, analyses and backtests around one research question so configurations stay comparable and lineage stays traceable.",
  },
  {
    q: "Can I see why a model made a prediction, and test it on unseen history?",
    a: "Yes. The Analysis Lab provides Grad-CAM, SmoothGrad, saliency and related views on real charts. The Backtester evaluates models on held-out test data with trading costs, locked thresholds and benchmarks. Backtests are paper simulations, not live brokerage fills.",
  },
  {
    q: "What is Scientific Research Mode?",
    a: "Ordinary training keeps the checkpoint that best matches one selection metric. Scientific Research Mode retains multiple checkpoints from the same training run under different criteria — for example validation loss, precision, ROC-AUC, PR-AUC, Annualised Signal Value or Validation Trading Return — so you can compare statistical and economic definitions of success. Validation metrics are not independent backtest results.",
  },
  {
    q: "How does the AI-powered Model Improver work?",
    a: "Improve inspects a Convolve-trained model’s health findings and results, then recommends a single controlled change (for example another seed, regularisation or class weights). You confirm before anything runs. It does not auto-execute training or claim progress from noise; comparisons stay under your control.",
  },
  {
    q: "Can I deploy a model to monitor markets?",
    a: "You can deploy a tested model on a schedule for paper execution and review predictions from the dashboard. There is no brokerage connection and no live trading. SMS, push and automated alert channels are not available today.",
  },
  {
    q: "How do pricing and credits work?",
    a: "Subscriptions (Starter, Research, Professional) renew monthly and include credits. Credits are spent when you run tools such as training or backtesting; quotes appear before each run. Extra credit packs can be bought from your account. See the pricing section for current plans.",
  },
  {
    q: "Does Convolve guarantee profitable trading?",
    a: "No. Convolve is a research platform for building, evaluating and rejecting models. Negative backtests are expected scientific outcomes. Nothing on Convolve is investment advice, and past simulated results do not predict future performance.",
  },
];

function FaqBody({
  open,
  onOpenChange,
  titleOp,
  listOp,
  items,
}: {
  open: string | undefined;
  onOpenChange: (v: string | undefined) => void;
  titleOp?: number | MotionValue<number>;
  listOp?: number | MotionValue<number>;
  items: { q: string; a: string; i: number }[];
}) {
  return (
    <div className="grid gap-5 lg:grid-cols-12 lg:gap-12">
      <motion.div className="lg:col-span-5" style={titleOp != null ? { opacity: titleOp } : undefined}>
        <ChapterTitle line1="The details." line2="Before you get started" />
        <p className={`${CHAPTER.intro} !mt-3 lg:!mt-4`}>
          Straight answers about how Convolve works, what it can do today, and what it does not promise.
        </p>
      </motion.div>
      <motion.div className="lg:col-span-7" style={listOp != null ? { opacity: listOp } : undefined}>
        <Accordion type="single" collapsible value={open} onValueChange={(v) => onOpenChange(v || undefined)} className="w-full">
          {items.map((item) => (
            <AccordionItem key={item.q} value={`faq-${item.i}`} className="border-white/[0.1] first:border-t first:border-white/[0.1]">
              <AccordionTrigger className="py-3 text-left text-[14.5px] font-medium leading-snug tracking-[-0.015em] text-white hover:no-underline hover:text-white/90 data-[state=open]:text-white lg:py-4 lg:text-[15.5px] [&[data-state=open]>svg]:text-[#a6ecc8]">
                {item.q}
              </AccordionTrigger>
              <AccordionContent className="pb-3 text-[14px] leading-[1.55] text-white/55 lg:pb-4 lg:text-[14.5px] lg:leading-[1.65]">{item.a}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </motion.div>
    </div>
  );
}

function FaqAnswer({
  item,
  onClose,
  titleOp,
}: {
  item: { q: string; a: string };
  onClose: () => void;
  titleOp?: number | MotionValue<number>;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <motion.div className="shrink-0" style={titleOp != null ? { opacity: titleOp } : undefined}>
        <ChapterTitle line1="The details." line2="Before you get started" className="max-lg:!text-[1.45rem]" />
      </motion.div>
      <div className="mt-4 min-h-0 flex-1">
        <h3 className="text-[15px] font-medium leading-snug tracking-[-0.015em] text-white">{item.q}</h3>
        <p className="mt-3 text-[14.5px] leading-[1.55] text-white/70">{item.a}</p>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="mt-4 h-11 shrink-0 self-start rounded-full border border-white/20 px-5 text-[14px] text-white/70"
      >
        All questions
      </button>
    </div>
  );
}

function FaqPinned({
  progress,
  open,
  onOpenChange,
}: {
  progress: MotionValue<number>;
  open: string | undefined;
  onOpenChange: (v: string | undefined) => void;
}) {
  const titleOp = useTransform(progress, [0.05, 0.22], [0.4, 1]);
  const listOp = useTransform(progress, [0.15, 0.4], [0.35, 1]);
  const phone = useMediaQuery("(max-width: 1023px)");
  const [half, setHalf] = useState<"a" | "b">("a");
  useMotionValueEvent(progress, "change", (v) => {
    if (!phone) return;
    setHalf(v < 0.5 ? "a" : "b");
  });
  const indexed = FAQS.map((item, i) => ({ ...item, i }));
  const items = !phone ? indexed : half === "a" ? indexed.slice(0, 5) : indexed.slice(5);
  const openItem = phone && open ? indexed.find((item) => `faq-${item.i}` === open) : undefined;

  return (
    <Container className={cn("flex h-full min-h-0 flex-col justify-start py-4 lg:justify-center lg:py-6", openItem ? "overflow-visible" : "overflow-hidden")}>
      {openItem ? (
        <FaqAnswer item={openItem} onClose={() => onOpenChange(undefined)} titleOp={titleOp} />
      ) : (
        <FaqBody open={open} onOpenChange={onOpenChange} titleOp={titleOp} listOp={listOp} items={items} />
      )}
    </Container>
  );
}

function FaqStatic() {
  const [open, setOpen] = useState<string | undefined>();
  return (
    <section id="faq" className="relative isolate scroll-mt-20 border-t border-white/[0.06] py-20 lg:py-28">
      <Container>
        <FaqBody open={open} onOpenChange={setOpen} items={FAQS.map((item, i) => ({ ...item, i }))} />
      </Container>
    </section>
  );
}

/**
 * FAQ as a brief cinematic chapter. Expanded answers scroll inside the sticky
 * panel so content is never clipped or trapped.
 */
export function FaqSection() {
  const pin = usePinEnabled(720);
  const [open, setOpen] = useState<string | undefined>();

  if (!pin) return <FaqStatic />;

  return (
    <section id="faq" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="140vh" pace={V2_SCROLL_PACE} className="!justify-start lg:!justify-center">
        {(p) => <FaqPinned progress={p} open={open} onOpenChange={setOpen} />}
      </Pinned>
    </section>
  );
}

export default FaqSection;
