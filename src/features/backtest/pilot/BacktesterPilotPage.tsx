import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import Backtester from "@/pages/Backtester";
import BacktestWorkspace from "@/features/backtest/BacktestWorkspace";

function Denied() {
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-[22px] font-semibold text-[#FAFAFA]">Backtester<span className="text-[#A6ECC8]">.</span></h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#FAFAFA]/55">This redesigned Backtester is an internal pilot. The Backtester you already use is unchanged.</p>
      <Link to="/tools/backtester" className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black">
        Open Backtester <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

export default function BacktesterPilotPage() {
  return <Backtester pilot />;
}

export function BacktestPilotSessionPage() {
  return <BacktestWorkspace pilot />;
}
