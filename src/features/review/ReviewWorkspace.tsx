import { Boxes, Database, FolderKanban, GitBranch, GitCompare, LayoutGrid, ListTree, RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ReviewProvider, TABS, useReview, type TabId } from "./ReviewContext";
import { clearAssetDetailCache } from "./useAssetDetail";
import { formatRelative } from "./lib/format";
import { btn, cx, PanelTitle, surface } from "./components/primitives";
import { OverviewView } from "./views/OverviewView";
import { ExperimentsView } from "./views/ExperimentsView";
import { ModelsView } from "./views/ModelsView";
import { DatasetsView } from "./views/DatasetsView";
import { RunsView } from "./views/RunsView";
import { producedListedAsset } from "./lib/runs";
import { LineageView } from "./views/LineageView";
import { CompareView } from "./views/CompareView";
import { Inspector } from "./inspector/Inspector";
import { LoadingRegion, SkeletonPanel, SkeletonStatGrid, SkeletonTable } from "@/components/skeleton/Skeleton";
import { ResearchPilotScope } from "@/features/research/pilotScope";
import { scopedPath } from "@/features/research/pilotRoutes";
import { SearchHubAssist } from "./pilot/searchHubAssistance";
import { classifyServiceFailure } from "@/lib/serviceFailure";
import { noteServiceFailure, noteServiceSuccess } from "@/features/reliability";
import { ServiceUnavailable } from "@/features/workspace/ServiceUnavailable";

const TAB_META: Record<TabId, { label: string; icon: typeof LayoutGrid }> = {
  overview: { label: "Overview", icon: LayoutGrid },
  experiments: { label: "Experiments", icon: FolderKanban },
  lineage: { label: "Lineage graph", icon: GitBranch },
  models: { label: "Models", icon: Boxes },
  datasets: { label: "Datasets", icon: Database },
  runs: { label: "All runs", icon: ListTree },
  compare: { label: "Compare", icon: GitCompare },
};

const FAMILIES = [
  { slug: "backtester", title: "Backtests" },
  { slug: "labeling-optimizer", title: "Labeling optimizers" },
  { slug: "training-chart-generator", title: "Chart generators" },
  { slug: "testdata", title: "Test datasets" },
  { slug: "trainer", title: "Model training" },
  { slug: "analysis", title: "CNN analysis" },
];

function Workspace({ pilot = false }: { pilot?: boolean }) {
  const { data, loading, error, reload, tab, setTab, inspected, compare } = useReview();
  const hub = scopedPath(pilot, "/tools/run-log");
  const [params, setParams] = useSearchParams();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input,textarea,select,[contenteditable]")) return;
      const n = Number(e.key);
      if (n >= 1 && n <= TABS.length) setTab(TABS[n - 1]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setTab]);

  useEffect(() => {
    if (data && !error) noteServiceSuccess("inventory", "/api/review/overview");
    else if (error) noteServiceFailure("inventory", new Error(error), "/api/review/overview");
  }, [data, error]);

  // Legacy Phase 4 links used ?tab=overview&experiment= — open Experiments detail instead.
  useEffect(() => {
    if (params.get("experiment") && tab === "overview") {
      setParams(
        (p) => {
          p.set("tab", "experiments");
          return p;
        },
        { replace: true },
      );
    }
  }, [params, tab, setParams]);

  const count: Partial<Record<TabId, number>> = data
    ? {
        experiments: (data.experiments ?? []).filter((e) => !e.archived).length,
        models: data.models.length,
        datasets: data.datasets.length,
        runs: data.runs.filter((r) => !producedListedAsset(r, data)).length,
        lineage: data.edges?.length ?? 0,
        compare: compare.length,
      }
    : {};

  return (
    <div className={cx(pilot && "cv-workspace", "flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto pb-4 transition-[padding]", inspected && "xl:pr-[min(560px,90vw)]")}>
      {pilot ? <SearchHubAssist tab={tab} /> : null}
      <div className={cx(pilot ? "relative z-10" : "sticky top-0 z-20", "mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-[#2E2E2E] bg-[#050505]")}>
        <nav className="-mb-px flex flex-wrap" role="tablist" aria-label="Search Hub sections">
          {TABS.map((t, i) => {
            const M = TAB_META[t];
            const active = tab === t;
            return (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={active}
                title={`${M.label} (${i + 1})`}
                onClick={() => setTab(t)}
                className={cx(
                  "inline-flex items-center gap-2 border-b-2 px-3 pb-2.5 pt-2.5 text-[13.5px] font-medium transition first:pl-1 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#A6ECC8]/55",
                  active ? "border-[#A6ECC8] text-[#FAFAFA]" : "border-transparent text-white/45 hover:text-white/85",
                )}
              >
                <M.icon className={cx("h-3.5 w-3.5", active ? "text-[#A6ECC8]" : "text-white/40")} />
                {M.label}
                {count[t] ? (
                  <span className={cx("font-digits text-[12px] tabular-nums", active ? "text-[#A6ECC8]/80" : "text-white/30")}>
                    {count[t]}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
        <div className="flex items-center gap-3 pb-2">
          {data?.generated_at ? (
            <span className="text-[12.5px] text-white/40" title={data.sources?.catalog ? "Filesystem + database catalog" : "Filesystem"}>
              Updated {formatRelative(data.generated_at)}
              {data.sources?.catalog ? " · incl. catalog" : ""}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              clearAssetDetailCache();
              void reload();
            }}
            className={btn}
          >
            <RefreshCw className={cx("h-4 w-4", loading && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      {error && data ? (
        <div className="mb-4">
          <ServiceUnavailable
            failure={classifyServiceFailure(new Error(error))}
            stale
            onRetry={() => {
              clearAssetDetailCache();
              void reload();
            }}
            className="w-full max-w-none"
          />
        </div>
      ) : null}

      {loading && !data ? (
        <div className="space-y-3">
          <p className="text-[12.5px] font-medium text-[#FAFAFA]/50" aria-live="polite">
            {params.get("experiment") ? "Loading experiment" : "Loading research library"}
          </p>
          <LoadingRegion label={params.get("experiment") ? "Loading experiment" : "Loading Search Hub"} className="space-y-4">
            <SkeletonStatGrid />
            <div className="grid gap-4 xl:grid-cols-12">
              <SkeletonTable rows={6} cols={4} className="xl:col-span-8" />
              <SkeletonPanel rows={5} className="xl:col-span-4" />
            </div>
          </LoadingRegion>
        </div>
      ) : error && !data ? (
        <div className="space-y-4">
          <ServiceUnavailable
            failure={classifyServiceFailure(new Error(error))}
            onRetry={() => {
              clearAssetDetailCache();
              void reload();
            }}
          />
          <div className={cx(surface, "px-6 py-5")}>
            <PanelTitle muted>Local run history</PanelTitle>
            <p className="mt-2 max-w-2xl pl-4 text-[14px] leading-relaxed text-white/50">
              Per-tool run history stored in this browser may still be available:
            </p>
            <div className="mt-4 flex flex-wrap gap-2 pl-4">
              {FAMILIES.map((f) => (
                <Link key={f.slug} to={`${hub}/${f.slug}`} className={btn}>
                  {f.title}
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : data ? (
        <div role="tabpanel" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === "overview" && <OverviewView />}
          {tab === "experiments" && <ExperimentsView />}
          {tab === "models" && <ModelsView />}
          {tab === "datasets" && <DatasetsView />}
          {tab === "runs" && <RunsView />}
          {tab === "lineage" && <LineageView />}
          {tab === "compare" && <CompareView />}
        </div>
      ) : null}

      {data ? <Inspector /> : null}
    </div>
  );
}

export function ReviewWorkspace({ pilot = false }: { pilot?: boolean }) {
  return (
    <ResearchPilotScope enabled={pilot}>
      <ReviewProvider>
        <Workspace pilot={pilot} />
      </ReviewProvider>
    </ResearchPilotScope>
  );
}
