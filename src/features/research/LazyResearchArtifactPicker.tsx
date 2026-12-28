/**
 * Lazy-loaded research library dialog.
 * Mount only when open so inventory fetch and picker module failures cannot blank instrument pages.
 */
import { lazy, Suspense } from "react";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { SkeletonPickerRows } from "@/components/skeleton/Skeleton";
import type { ResearchArtifactPickerProps } from "./ResearchArtifactPicker";

const ResearchArtifactPickerLazy = lazy(() =>
  import("./ResearchArtifactPicker").then((m) => ({ default: m.ResearchArtifactPicker })),
);

export function LazyResearchArtifactPicker(props: ResearchArtifactPickerProps) {
  if (!props.open) return null;
  return (
    <ComponentErrorBoundary label="Research library picker" resetKey={`${props.category}:${props.title}`}>
      <Suspense
        fallback={
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3">
            <SkeletonPickerRows rows={3} label="Opening research library" />
          </div>
        }
      >
        <ResearchArtifactPickerLazy {...props} />
      </Suspense>
    </ComponentErrorBoundary>
  );
}
