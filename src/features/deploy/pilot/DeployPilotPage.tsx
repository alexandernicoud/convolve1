import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import Deploy from "@/pages/tools/Deploy";

function Denied() {
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-[22px] font-semibold text-[#FAFAFA]">
        Deploy<span className="text-[#A6ECC8]">.</span>
      </h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#FAFAFA]/55">
        This redesigned Deployment page is an internal pilot. The Deployment page you already use is unchanged.
      </p>
      <Link to="/tools/deploy" className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black">
        Open Deploy <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

export default function DeployPilotPage() {
  return <Deploy pilot />;
}
