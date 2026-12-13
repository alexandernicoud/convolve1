/**
 * Load account-owned modules so their reset contracts exist before the first logout.
 * Workflow registers from its own module because that module reads the auth context.
 */
import "@/state/runsStore";
import "@/state/creditsStore";
import "@/features/admin/permission";
import "@/features/workflow/overviewCache";
import "@/features/onboarding/store";
import "@/features/assistance/store";
import "@/features/review/useAssetDetail";
import "@/lib/queryClient";
import "@/lib/smoothProgress";
import "@/session/handoff";
import "@/components/RunCostHint";
import "@/components/ActiveRunBanner";
import "@/features/lab/maps";
import "@/session/imageBlobs";
