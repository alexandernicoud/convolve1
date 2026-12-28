import { ArrowUpRight, Download } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ReviewRun } from "@/lib/api";
import { AuthorizedDownloadLink } from "@/components/AuthorizedDownloadLink";
import { useReview } from "../ReviewContext";
import { formatDate, formatDuration } from "../lib/format";
import { TOOL_LABELS } from "../lib/naming";
import { runSummary } from "../lib/runSummary";
import { producedListedAsset } from "../lib/runs";
import { DataTable, type Column } from "../components/DataTable";
import { LibraryToolbar, useLibraryFilter } from "../components/LibraryToolbar";
import { FavoriteToggle } from "../components/LabelEditor";
import { AssetTitle, useRunRoute } from "../components/assets";
import { useResearchPilot } from "@/features/research/pilotScope";
import { scopedPath } from "@/features/research/pilotRoutes";
import { btnSm, Chip, cx, EmptyState, KindTag, Missing, StatusPill } from "../components/primitives";
import { BacktestsView } from "./BacktestsView";
import { normalizeRunTool } from "@/features/dashboard/pilot/overviewAnalytics";

const STATUS_FILTERS: { id: string; label: string; match: (s: string) => boolean }[] = [
  { id: "all", label: "Any status", match: () => true },
  { id: "active", label: "Active", match: (s) => s === "running" || s === "queued" || s === "pending" },
  { id: "running", label: "Running", match: (s) => s === "running" },
  { id: "queued", label: "Queued", match: (s) => s === "queued" || s === "pending" },
  { id: "completed", label: "Completed", match: (s) => s === "succeeded" || s === "done" },
  { id: "interrupted", label: "Interrupted", match: (s) => s === "interrupted" },
  { id: "failed", label: "Failed", match: (s) => s === "failed" },
  { id: "cancelled", label: "Cancelled", match: (s) => s === "cancelled" },
];

const FAMILY_FILTERS: { id: string; label: string; match: (r: ReviewRun) => boolean }[] = [
  { id: "all", label: "All runs", match: () => true },
  { id: "datasets", label: "Datasets", match: (r) => { const t = normalizeRunTool(r); return t === "training-chart-generator" || t === "testdata"; } },
  { id: "trainer", label: "Training", match: (r) => normalizeRunTool(r) === "trainer" },
  { id: "models", label: "Models", match: (r) => normalizeRunTool(r) === "trainer" && r.status === "succeeded" },
  { id: "backtester", label: "Backtests", match: (r) => normalizeRunTool(r) === "backtester" },
  { id: "analysis", label: "Analysis", match: (r) => normalizeRunTool(r) === "analysis" },
  { id: "other", label: "Other tools", match: (r) => !["training-chart-generator", "testdata", "trainer", "backtester", "analysis"].includes(normalizeRunTool(r)) },
];

const RUN_FAMILIES = [
  { slug: "backtester", title: "Backtests" },
  { slug: "labeling-optimizer", title: "Labeling optimizers" },
  { slug: "training-chart-generator", title: "Chart generators" },
  { slug: "testdata", title: "Test datasets" },
  { slug: "trainer", title: "Model training" },
  { slug: "analysis", title: "CNN analysis" },
];

const AVAIL_SHORT: Record<string, string> = {
  complete: "Ready",
  partial: "Partial",
  checkpoint: "Checkpoint",
  metadata: "Metadata",
  missing: "Missing",
};

export function RunsView() {
  const { data, names, graph, inspect, inspected, patchLabel } = useReview();
  const routeFor = useRunRoute();
  const pilot = useResearchPilot();
  const [params] = useSearchParams();
  const [includeAssetRuns, setIncludeAssetRuns] = useState(() => params.get("scope") === "all");
  const allRuns = useMemo(() => data?.runs ?? [], [data]);
  const standaloneRuns = useMemo(
    () => (data ? allRuns.filter((r) => !producedListedAsset(r, data)) : []),
    [allRuns, data],
  );
  const runs = includeAssetRuns ? allRuns : standaloneRuns;
  const folded = allRuns.length - standaloneRuns.length;
  const [tool, setTool] = useState(() => params.get("type") ?? "all");
  const [family, setFamily] = useState(() => params.get("family") ?? "all");
  const [status, setStatus] = useState(() => params.get("status") ?? "all");

  useEffect(() => {
    setIncludeAssetRuns(params.get("scope") === "all");
    setTool(params.get("type") ?? "all");
    setFamily(params.get("family") ?? "all");
    setStatus(params.get("status") ?? "all");
  }, [params]);

  const hay = useCallback(
    (r: ReviewRun) => {
      const d = r.details || {};
      return [
        names.run.get(r.id),
        r.id,
        r.tool,
        r.status,
        r.error ?? "",
        r.auto_name ?? "",
        r.display_name ?? "",
        r.stage,
        r.message,
        d.model_name,
        d.dataset_name,
        d.symbols,
        d.architecture,
        d.methodology_card,
        d.selection_metric,
        d.research_retention,
        r.research?.primary_metric,
        r.research?.retention,
        r.links?.model_id,
        r.links?.dataset_id,
        r.links?.trainer_run_id,
        r.availability,
      ]
        .filter(Boolean)
        .join(" ");
    },
    [names],
  );
  const extra = useCallback(
    (r: ReviewRun) => {
      const fam = FAMILY_FILTERS.find((f) => f.id === family) ?? FAMILY_FILTERS[0];
      const st = STATUS_FILTERS.find((s) => s.id === status) ?? STATUS_FILTERS[0];
      const toolOk = tool === "all" || normalizeRunTool(r) === tool;
      return fam.match(r) && st.match(r.status) && toolOk;
    },
    [tool, family, status],
  );
  const f = useLibraryFilter(runs, hay, extra);
  const tools = useMemo(() => [...new Set(runs.map((r) => normalizeRunTool(r)))], [runs]);

  if (runs.length === 0)
    return (
      <EmptyState
        title={allRuns.length ? "Every run is listed under Models or Datasets" : "No runs yet"}
        body="Label searches, analyses, backtests and runs that produced no model or dataset appear here with their configuration, outcome and outputs."
      />
    );

  const toolSelect = (
    <select
      value={tool}
      onChange={(e) => setTool(e.target.value)}
      aria-label="Filter by run type"
      className="h-9 rounded-lg border border-white/[0.1] bg-black px-3 text-[13px] font-medium text-white/85 transition hover:border-white/20 focus:border-white/30 focus:outline-none"
    >
      <option value="all">All types</option>
      {tools.map((t) => (
        <option key={t} value={t}>
          {TOOL_LABELS[t] ?? t} ({runs.filter((r) => normalizeRunTool(r) === t).length})
        </option>
      ))}
    </select>
  );

  if (tool === "backtester")
    return (
      <div>
        <div className="mb-3 flex items-center gap-3">
          {toolSelect}
          <span className="text-[13px] text-white/45">Backtests show method, net result and cost assumptions; select two or more to compare.</span>
        </div>
        <BacktestsView />
      </div>
    );

  const columns: Column<ReviewRun>[] = [
    {
      id: "fav",
      header: "",
      className: "w-6 pr-0",
      cell: (r) => <FavoriteToggle on={r.favorite} onToggle={() => void patchLabel({ kind: "run", id: r.id }, { favorite: !r.favorite })} />,
    },
    {
      id: "name",
      header: "Run",
      sort: (r) => names.run.get(r.id) ?? "",
      cell: (r) => (
        <div className="max-w-[320px]">
          <AssetTitle refv={{ kind: "run", id: r.id }} archived={r.archived} />
          {r.research?.enabled ? (
            <div className="mt-0.5 text-[11.5px] text-[#FAFAFA]/45">
              Research
              {r.research.primary_metric ? ` · ${r.research.primary_metric}` : ""}
              {r.research.checkpoint_count != null ? ` · ${r.research.checkpoint_count} ckpt` : ""}
            </div>
          ) : null}
        </div>
      ),
    },
    { id: "tool", header: "Type", sort: (r) => r.tool, cell: (r) => <KindTag>{TOOL_LABELS[r.tool] ?? r.tool}</KindTag> },
    { id: "status", header: "Status", sort: (r) => r.status, cell: (r) => <StatusPill status={r.status} progress={r.progress} /> },
    {
      id: "result",
      header: "Result",
      cell: (r) => {
        const s = runSummary(r);
        const failed = r.status === "failed" || r.status === "interrupted";
        const recovery =
          r.recovery?.resumable_from_epoch != null
            ? `Resume from epoch ${r.recovery.resumable_from_epoch}${r.recovery.continuation_mode === "approximate" ? " (approx.)" : ""}`
            : null;
        return s || recovery ? (
          <span className={cx("block max-w-[300px] truncate text-[13px]", failed ? "font-mono text-[#FCA5A5]/80" : "font-digits text-[#FAFAFA]/70")} title={s || recovery || undefined}>
            {s || recovery}
          </span>
        ) : (
          <Missing />
        );
      },
    },
    {
      id: "availability",
      header: "Recovery",
      hideBelow: "xl",
      sort: (r) => r.availability ?? "",
      cell: (r) =>
        r.availability ? (
          <span className="text-[12.5px] text-[#FAFAFA]/55">{AVAIL_SHORT[r.availability] || r.availability}</span>
        ) : (
          <Missing />
        ),
    },
    {
      id: "links",
      header: "Links",
      hideBelow: "2xl",
      align: "right",
      hint: "Recorded or recovered provenance links touching this run.",
      sort: (r) => (graph.in.get(`run:${r.id}`)?.length ?? 0) + (graph.out.get(`run:${r.id}`)?.length ?? 0),
      cell: (r) => {
        const n = (graph.in.get(`run:${r.id}`)?.length ?? 0) + (graph.out.get(`run:${r.id}`)?.length ?? 0);
        return n ? <span className="font-digits text-[#FAFAFA]/70">{n}</span> : <Missing />;
      },
    },
    { id: "started", header: "Started", sort: (r) => r.created_at, cell: (r) => <span className="whitespace-nowrap text-[13px] text-[#FAFAFA]/55" title={formatDate(r.created_at)}>{formatDate(r.created_at, false)}</span> },
    { id: "duration", header: "Duration", align: "right", sort: (r) => r.duration_s, cell: (r) => formatDuration(r.duration_s) },
    {
      id: "actions",
      header: "",
      cell: (r) => (
        <div className="flex items-center justify-end gap-1.5">
          <Link to={routeFor(r)} className={btnSm} title="Open in the originating tool">
            Open <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
          {r.download_zip_url && r.status === "succeeded" ? (
            <AuthorizedDownloadLink path={r.download_zip_url} filename={`${r.id}.zip`} className={btnSm} title="Download outputs">
              <Download className="h-3.5 w-3.5" />
            </AuthorizedDownloadLink>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <LibraryToolbar f={f} noun="runs" total={runs.length}>
        {folded > 0 ? (
          <Chip
            active={includeAssetRuns}
            onClick={() => setIncludeAssetRuns((v) => !v)}
          >
            {includeAssetRuns
              ? `All executions (${allRuns.length})`
              : `Standalone (${standaloneRuns.length}) · +${folded} asset runs`}
          </Chip>
        ) : null}
        {toolSelect}
        <select
          value={family}
          onChange={(e) => setFamily(e.target.value)}
          aria-label="Filter by family"
          className="h-9 rounded-lg border border-white/[0.1] bg-black px-3 text-[13px] font-medium text-white/85 transition hover:border-white/20 focus:border-white/30 focus:outline-none"
        >
          {FAMILY_FILTERS.map((fam) => (
            <option key={fam.id} value={fam.id}>
              {fam.label}
            </option>
          ))}
        </select>
        {STATUS_FILTERS.map((s) => (
          <Chip key={s.id} active={status === s.id} onClick={() => setStatus(s.id)}>
            {s.label}
          </Chip>
        ))}
      </LibraryToolbar>
      <DataTable
        ariaLabel="Runs"
        rows={f.filtered}
        rowKey={(r) => r.id}
        columns={columns}
        activeKey={inspected?.kind === "run" ? inspected.id : null}
        onActivate={(r) => inspect({ kind: "run", id: r.id })}
        defaultSort={{ id: "started", dir: "desc" }}
        rowClassName={(r) => (r.archived ? "opacity-60" : undefined)}
        minWidth={1100}
      />
      {folded ? (
        <p className="mt-3 text-[13px] text-white/40">
          {folded} run{folded > 1 ? "s" : ""} that produced a model or dataset {folded > 1 ? "are" : "is"} listed under Models and Datasets instead.
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-white/40">
        <span className="text-white/55">Per-tool history in this browser</span>
        {RUN_FAMILIES.map((fam) => (
          <Link key={fam.slug} to={scopedPath(pilot, `/tools/run-log/${fam.slug}`)} className="transition hover:text-white">
            {fam.title} →
          </Link>
        ))}
      </div>
    </div>
  );
}
