import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import { ResearchPilotScope } from "@/features/research/pilotScope";
import { ImproveNavProvider } from "../improveNav";
import ImprovePage from "../ImprovePage";

function Denied() {
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-[22px] font-semibold text-[#FAFAFA]">
        Improve<span className="text-[#A6ECC8]">.</span>
      </h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#FAFAFA]/55">
        This redesigned Improve workspace is an internal pilot. The Improve page you already use is unchanged.
      </p>
      <Link
        to="/tools/improve"
        className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black"
      >
        Open Improve <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Gate({ children }: { children: ReactNode }) {
  return children;
}

export default function ImprovePilotPage() {
  return (
    <Gate>
      <ResearchPilotScope enabled>
        <ImproveNavProvider pilot>
          <ImprovePage pilot />
        </ImproveNavProvider>
      </ResearchPilotScope>
    </Gate>
  );
}
