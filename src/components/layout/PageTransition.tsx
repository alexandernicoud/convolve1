import { Suspense, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Bone, LoadingRegion, SkeletonPanel, SkeletonStatGrid } from "@/components/skeleton/Skeleton";

/**
 * Quiet content-area placeholder while a lazy workspace chunk loads.
 * Keeps sidebar, top bar, and experiment chrome mounted continuously.
 */
function WorkspacePageFallback() {
  return (
    <LoadingRegion label="Loading workspace view" className="flex min-h-[45vh] flex-1 flex-col gap-4 py-2">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <Bone className="h-5 w-44 max-w-[55%]" />
          <Bone className="h-3 w-72 max-w-[75%]" />
        </div>
        <Bone className="h-8 w-24 rounded-lg" />
      </div>
      <SkeletonStatGrid count={4} />
      <SkeletonPanel rows={4} className="flex-1" />
    </LoadingRegion>
  );
}

/**
 * Opacity-only enter (same language as marketing `animate-page-enter`).
 * No transform — transforms here would break `position:fixed` TechnicalLayout descendants.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <div key={pathname} className="animate-page-enter flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <Suspense fallback={<WorkspacePageFallback />}>{children}</Suspense>
    </div>
  );
}
