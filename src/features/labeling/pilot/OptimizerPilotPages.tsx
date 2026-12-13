import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import LabelingOptimizerTechnical from "@/pages/products/LabelingOptimizerTechnical";
import RunProgressPage from "@/features/labeling/RunProgressPage";
import LabelingResultsPage from "@/features/labeling/ResultsPage";

function Denied() {
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-[22px] font-semibold text-[#FAFAFA]">
        Optimize<span className="text-[#A6ECC8]">.</span>
      </h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#FAFAFA]/55">
        This redesigned labeling optimizer is an internal pilot. The optimizer you already use is unchanged.
      </p>
      <Link
        to="/products/labeling-optimizer/technical"
        className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black"
      >
        Open labeling optimizer <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Gate({ children }: { children: ReactNode }) {
  return children;
}

export default function OptimizerPilotPage() {
  return (
    <Gate>
      <LabelingOptimizerTechnical pilot />
    </Gate>
  );
}

export function OptimizerPilotRunPage() {
  return (
    <Gate>
      <RunProgressPage pilot />
    </Gate>
  );
}

export function OptimizerPilotResultsPage() {
  return (
    <Gate>
      <LabelingResultsPage pilot />
    </Gate>
  );
}
