import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { motion, useTransform, type MotionValue } from "framer-motion";
import { asset, domain } from "../data";
import { CHAPTER, ChapterTitle, Container, Pinned, ProvenanceTag, V2_SCROLL_PACE, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";

function Pair({
  label,
  input,
  map,
  inputAlt,
  mapAlt,
  blend,
}: {
  label: string;
  input: string;
  map: string;
  inputAlt: string;
  mapAlt: string;
  blend: MotionValue<number> | number;
}) {
  const overlay =
    typeof blend === "number" ? (
      <img src={asset(map)} alt={mapAlt} className="absolute inset-0 h-full w-full object-contain" style={{ opacity: blend }} draggable={false} />
    ) : (
      <motion.img src={asset(map)} alt={mapAlt} className="absolute inset-0 h-full w-full object-contain" style={{ opacity: blend }} draggable={false} />
    );

  return (
    <div className="min-w-0">
      <p className="mb-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/50">{label}</p>
      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <p className="mb-1 text-[11.5px] text-white/40">Original image</p>
          <div className="mx-auto w-full max-w-[min(100%,220px)] overflow-hidden rounded-[10px] border border-white/[0.1] bg-black lg:max-w-[min(100%,240px)]">
            <img src={asset(input)} alt={inputAlt} className="aspect-square w-full object-contain" draggable={false} />
          </div>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[11.5px] text-white/40">Model interpretation</p>
          <div className="relative mx-auto aspect-square w-full max-w-[min(100%,220px)] overflow-hidden rounded-[10px] border border-white/[0.1] bg-black lg:max-w-[min(100%,240px)]">
            <img src={asset(input)} alt="" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
            {overlay}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Compact viewport-fit composition for typical laptop heights.
 * Natural flow — no absolute text, no flex stretch gaps.
 */
function TechnologyBody({ blend }: { blend: MotionValue<number> | number }) {
  return (
    <div className="flex flex-col">
      <ChapterTitle line1="Image recognition." line2="Applied to financial markets" />
      <div className="mt-4 grid gap-4 lg:grid-cols-2 lg:gap-10">
        <p className="text-[18px] font-light leading-[1.35] tracking-[-0.02em] text-white lg:text-[20px]">
          The same family of computer-vision techniques used in medical AI research. Applied to trading.
        </p>
        <p className="text-[14.5px] leading-relaxed text-white/50 lg:text-[15px]">
          Convolve applies convolutional neural networks to financial chart images. That shared technique family does not imply clinical-grade
          reliability for trading predictions.
        </p>
      </div>

      <div className="relative mt-5 grid gap-4 lg:mt-6 lg:grid-cols-2 lg:gap-6">
        <Pair
          label="Medical AI"
          input={domain.mri.input}
          map={domain.mri.gradcam}
          inputAlt="Axial MRI brain template"
          mapAlt="Grad-CAM on MRI"
          blend={blend}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-[52%] z-[1] hidden h-px w-10 -translate-x-1/2 bg-gradient-to-r from-transparent via-[#a6ecc8]/70 to-transparent lg:block"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-[52%] z-[1] hidden h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#a6ecc8] lg:block"
        />
        <Pair
          label="Financial AI"
          input={domain.chart.input}
          map={domain.chart.gradcam}
          inputAlt="Candlestick chart"
          mapAlt="Grad-CAM on chart"
          blend={blend}
        />
      </div>

      <div className="mt-5 grid gap-4 border-t border-white/[0.08] pt-4 lg:grid-cols-12 lg:items-start lg:gap-6">
        <div className="lg:col-span-5">
          <Link
            to="/about"
            className="group relative inline-flex h-[48px] items-center justify-center gap-2 overflow-hidden rounded-full border border-white/30 bg-transparent px-7 text-[14.5px] font-medium tracking-[-0.01em] text-white/75 transition-colors duration-200 hover:border-white/45 hover:bg-white/[0.04] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          >
            <CtaTrace variant="secondary" phase={0.5} />
            <span className="relative">Explore the technology</span>
            <ArrowRight className="relative h-4 w-4" aria-hidden />
          </Link>
          <div className="mt-2.5">
            <ProvenanceTag kind="real" detail="Paired domain assets · illustrative method demo" />
          </div>
        </div>
        <div className="max-w-md lg:col-span-7 lg:justify-self-end">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">Convolve Research</p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-white/50">
            Convolve Research investigates how visual machine learning can support financial decision-making through controlled
            experiments and transparent evaluation.
          </p>
          <p className="mt-1.5 text-[11px] leading-relaxed text-white/30">{domain.mri.copyright}</p>
        </div>
      </div>
    </div>
  );
}

function TechnologyPinnedBody({ p }: { p: MotionValue<number> }) {
  const blend = useTransform(p, [0.12, 0.55], [0, 1]);
  return (
    <Container className="flex h-full min-h-0 flex-col justify-center py-6 lg:py-7">
      <TechnologyBody blend={blend} />
    </Container>
  );
}

export function TechnologySection() {
  const pin = usePinEnabled(720);

  if (!pin) {
    return (
      <section id="technology" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
        <Container className={`relative flex flex-col justify-center ${CHAPTER.viewport} ${CHAPTER.shellPad}`}>
          <TechnologyBody blend={1} />
        </Container>
      </section>
    );
  }

  return (
    <section id="technology" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="160vh" pace={V2_SCROLL_PACE}>{(p) => <TechnologyPinnedBody p={p} />}</Pinned>
    </section>
  );
}

export default TechnologySection;
