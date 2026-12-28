import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartRejected,
  takeRunStartHeaders,
} from "@/state/creditsStore";
import {
  claimFirstModelIntent,
  clearFirstModelIntent,
  launchFirstModel,
  readFirstModelIntent,
  saveFirstModelIntent,
} from "@/features/marketing2/v2/firstModelLaunch";

/**
 * Post-auth entry: confirms credits, launches beginner training, opens the live session.
 * Skips the technical Trainer configuration form.
 */
export default function FirstModelLaunch() {
  const { session, loading } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState("Preparing your model…");
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const userId = session?.user?.id ?? null;
  const remembered = readFirstModelIntent(userId);
  const symbol = (params.get("symbol") || remembered?.symbol || "").toUpperCase();
  const years = Number(params.get("years") || remembered?.years || 0);

  useEffect(() => {
    if (loading) return;
    if (!session) {
      const next = `/first-model/launch?symbol=${encodeURIComponent(symbol)}&years=${years || ""}`;
      navigate(`/signup?next=${encodeURIComponent(next)}`, { replace: true });
      return;
    }
    if (!symbol || !Number.isFinite(years) || years < 1) {
      setError("Missing stock or history selection.");
      return;
    }
    if (started.current) return;
    started.current = true;

    const run = async () => {
      try {
        setStatus("Confirming training cost…");
        const intent = userId ? claimFirstModelIntent(userId) : null;
        const launchKey =
          intent?.launchKey && intent.symbol === symbol && intent.years === years
            ? intent.launchKey
            : crypto.randomUUID();
        saveFirstModelIntent({ symbol, years, action: "beginner-train", launchKey }, userId);

        const ok = await confirmRun(
          "trainer",
          {
            architecture: "convolve-cnn-compact-v1",
            epochs: 12,
            batch_size: 16,
            image_height: 224,
            image_width: 224,
          },
          { payload: { symbol, years, launchKey } },
        );
        if (!ok) {
          setError("Training was not confirmed.");
          started.current = false;
          return;
        }

        setStatus("Resolving your training data…");
        const headers = takeRunStartHeaders("/trainer/runs");
        setStatus("Starting training…");
        const result = await launchFirstModel({ symbol, years, launchKey, headers });
        const dest = result.route || `/tools/trainer/runs/${result.run_id}`;
        resolveRunStartAccepted("trainer", result.run_id, dest);
        chargeRunCredits("trainer");
        clearFirstModelIntent();
        setStatus("Learning from historical charts…");
        navigate(dest, { replace: true });
      } catch (e) {
        resolveRunStartRejected("trainer");
        const message = e instanceof Error ? e.message : "Could not start training.";
        const datasetMissing = /prepared dataset|not provisioned|not available for beginner|year-subset/i.test(message);
        if (datasetMissing) {
          const months = Math.max(1, years * 12);
          navigate(`/tools/generator?symbols=${encodeURIComponent(symbol)}&months=${months}`, { replace: true });
          return;
        }
        started.current = false;
        setError(message);
      }
    };
    void run();
  }, [loading, session, symbol, years, navigate]);

  return (
    <div className="flex min-h-[calc(100svh-5rem)] flex-col items-center justify-center bg-[#050506] px-6 text-white">
      <div className="w-full max-w-md text-center">
        {error ? (
          <>
            <p className="text-[18px] font-light tracking-tight text-white">{error}</p>
            <p className="mt-3 text-[14px] text-white/45">
              Prepared datasets may not be provisioned yet. Return to the homepage configurator when ready.
            </p>
            <Link
              to="/#first-model"
              className="mt-8 inline-flex h-11 items-center justify-center rounded-full border border-white/20 px-6 text-[14px] text-white/70 hover:border-white/40 hover:text-white"
            >
              Back to first model
            </Link>
          </>
        ) : (
          <>
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#a6ecc8]" aria-hidden />
            <p className="mt-6 text-[18px] font-light tracking-tight text-white">{status}</p>
            <p className="mt-2 text-[13px] text-white/40">
              {symbol} · {years} years
            </p>
          </>
        )}
      </div>
    </div>
  );
}
