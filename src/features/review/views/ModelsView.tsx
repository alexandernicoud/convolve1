import { Download, GitCompare } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ReviewModel } from "@/lib/api";
import { AuthorizedDownloadLink } from "@/components/AuthorizedDownloadLink";
import { useReview } from "../ReviewContext";
import {
  buildEvaluatedModelIndex,
  modelHasQualifyingEvaluation,
} from "@/features/dashboard/pilot/overviewAnalytics";
import { pctFrac } from "../lib/format";
import { labelingTag } from "../lib/naming";
import { DataTable, type Column } from "../components/DataTable";
import { LibraryToolbar, useLibraryFilter } from "../components/LibraryToolbar";
import { FavoriteToggle } from "../components/LabelEditor";
import { ModelClassLabelEditor } from "../components/ModelClassLabels";
import { AssetTitle, backtestRouteForModel, deployRouteForModel, Symbols } from "../components/assets";
import { btn, btnSm, Chip, EmptyState, Missing, Tag } from "../components/primitives";
import { analysisRouteForModel, improveRouteForModel } from "../lib/nodeActions";
import { scopedPath } from "@/features/research/pilotRoutes";
import { useResearchPilot } from "@/features/research/pilotScope";

const isCandidate = (m: ReviewModel) => m.lifecycle === "candidate";

function LifecycleLine({ m, anchorName }: { m: ReviewModel; anchorName: (id: string) => string | null }) {
  const anchor = m.improve?.anchor_run_id;
  if (m.lifecycle === "candidate" || m.lifecycle === "kept") {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-white/45">
        <span className={m.lifecycle === "kept" ? "rounded-full border border-white/25 px-1.5 text-white/75" : "rounded-full border border-dashed border-white/25 px-1.5"}>
          {m.lifecycle === "kept" ? (m.improve?.preferred ? "Kept · preferred" : "Kept") : "Improve candidate"}
        </span>
        {anchor ? <span className="truncate">experiment on {anchorName(anchor) ?? anchor}</span> : null}
      </div>
    );
  }
  return null;
}

export function ModelsView() {
  const { data, names, graph, inspect, inspected, compare, toggleCompare, setTab, patchLabel, reload } = useReview();
  const pilot = useResearchPilot();
  const dest = (path: string) => scopedPath(pilot, path);
  const [params] = useSearchParams();
  const initialSource = (() => {
    const raw = params.get("source");
    return raw === "trained" || raw === "uploaded" ? raw : "all";
  })();
  const initialEval = (() => {
    const raw = params.get("evaluated");
    return raw === "yes" || raw === "no" ? raw : "all";
  })();
  const [source, setSource] = useState<"all" | "trained" | "uploaded">(initialSource);
  const [evalFilter, setEvalFilter] = useState<"all" | "yes" | "no">(initialEval);
  const [showCandidates, setShowCandidates] = useState(false);
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [labelMode, setLabelMode] = useState<"any" | "all">("any");
  const models = useMemo(() => data?.models ?? [], [data]);
  const candidateCount = useMemo(() => models.filter(isCandidate).length, [models]);
  const labelOptions = useMemo(() => data?.model_label_distribution ?? [], [data]);
  const evaluatedIndex = useMemo(
    () => (data ? buildEvaluatedModelIndex(data) : { modelIds: new Set<string>(), trainerRunIds: new Set<string>() }),
    [data],
  );

  useEffect(() => {
    const s = params.get("source");
    if (s === "trained" || s === "uploaded") setSource(s);
    const ev = params.get("evaluated");
    if (ev === "yes" || ev === "no") setEvalFilter(ev);
  }, [params]);

  const usage = useMemo(() => {
    const out = new Map<string, { backtests: number; analyses: number; bots: number }>();
    for (const m of models) {
      const keys = [`model:${m.id}`];
      const u = { backtests: 0, analyses: 0, bots: 0 };
      for (const k of keys)
        for (const e of graph.out.get(k) ?? []) {
          if (e.relation === "backtested") u.backtests++;
          else if (e.relation === "analyzed") u.analyses++;
          else if (e.relation === "deployed_as") u.bots++;
        }
      out.set(m.id, u);
    }
    return out;
  }, [models, graph]);

  const hay = useCallback(
    (m: ReviewModel) =>
      `${names.model.get(m.id)} ${m.id} ${m.auto_name ?? ""} ${m.symbols ?? ""} ${m.timeframe ?? ""} ${m.training_run_id ?? ""} ${m.methodology_card ?? ""} ${m.selection_metric ?? ""} ${m.training_methodology ?? ""} ${(m.class_labels ?? []).map((l) => l.name).join(" ")} ${m.research_derived ? "research" : ""}`,
    [names],
  );
  const extra = useCallback(
    (m: ReviewModel) => {
      if (!(source === "all" || m.source === source)) return false;
      if (!(showCandidates || !isCandidate(m))) return false;
      if (evalFilter !== "all") {
        if (m.archived) return false;
        const evaluated = modelHasQualifyingEvaluation(m, evaluatedIndex);
        if (evalFilter === "yes" && !evaluated) return false;
        if (evalFilter === "no" && evaluated) return false;
      }
      if (!labelFilter.length) return true;
      const ids = new Set((m.class_labels ?? []).map((l) => l.id));
      return labelMode === "all" ? labelFilter.every((id) => ids.has(id)) : labelFilter.some((id) => ids.has(id));
    },
    [source, showCandidates, evalFilter, evaluatedIndex, labelFilter, labelMode],
  );
  const f = useLibraryFilter(models, hay, extra);

  const selected = new Set(compare.filter((c) => c.kind === "model").map((c) => c.id));

  if (models.length === 0) {
    return <EmptyState title="No models in the library" body="Train a model in the trainer, or upload a .keras file in the backtester. Models appear here with their training data and evaluation history." />;
  }

  const columns: Column<ReviewModel>[] = [
    {
      id: "fav",
      header: "",
      cell: (m) => <FavoriteToggle on={m.favorite} onToggle={() => void patchLabel({ kind: "model", id: m.id }, { favorite: !m.favorite })} />,
      className: "w-6 pr-0",
    },
    {
      id: "name",
      header: "Model",
      sort: (m) => names.model.get(m.id),
      cell: (m) => (
        <div className="max-w-[340px]">
          <AssetTitle refv={{ kind: "model", id: m.id }} archived={m.archived} />
          <LifecycleLine m={m} anchorName={(id) => names.model.get(id) ?? null} />
          <div className="mt-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <ModelClassLabelEditor
              modelId={m.id}
              assigned={m.class_labels ?? []}
              onChange={() => void reload()}
            />
          </div>
          {m.tags?.length ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {m.tags.map((t) => (
                <Tag key={t}>{t}</Tag>
              ))}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: "market",
      header: "Asset",
      sort: (m) => `${m.symbols ?? ""} ${m.timeframe ?? ""}`,
      cell: (m) => (
        <span className="whitespace-nowrap text-[13px] text-[#FAFAFA]">
          <Symbols value={m.symbols} />
          {m.timeframe ? <span className="ml-1.5 font-mono text-[12.5px] text-[#FAFAFA]/55">{m.timeframe}</span> : null}
        </span>
      ),
    },
    {
      id: "method",
      header: "Selection",
      hint: "Training methodology and checkpoint-selection criterion. Validation figures are not independent backtests.",
      sort: (m) => m.methodology_card || m.selection_metric || "",
      cell: (m) => {
        const card = m.methodology_card || (m.research_derived ? "Research" : null);
        if (!card && !m.selection_metric) return <Missing />;
        return (
          <div className="flex flex-col items-start gap-0.5">
            <span className="whitespace-nowrap text-[12.5px] text-white/80">{card || m.selection_metric}</span>
            {m.research_retention && m.research_retention !== "standard" && !m.research_derived ? (
              <span className="text-[11px] text-white/40">research run</span>
            ) : null}
            {m.research_derived && m.research_lineage?.source_checkpoint_epoch != null ? (
              <span className="text-[11px] text-white/40">epoch {m.research_lineage.source_checkpoint_epoch}</span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "labeling",
      header: "Labeling",
      hideBelow: "xl",
      hint: "Take-profit / stop-loss used to label the training charts, and horizon in bars.",
      cell: (m) => {
        const t = labelingTag(m.take_profit_fraction, m.stop_loss_fraction, m.horizon_bars);
        return t ? <span className="whitespace-nowrap font-mono text-[13px] text-[#FAFAFA]/70">{t}</span> : <Missing />;
      },
    },
    {
      id: "val",
      header: "Val acc",
      hint: "Final-epoch accuracy on the held-out validation split. Not a trading result.",
      align: "right",
      sort: (m) => m.metrics?.val_accuracy,
      cell: (m) => <span className="font-digits text-[#FAFAFA]">{pctFrac(m.metrics?.val_accuracy)}</span>,
    },
    {
      id: "usage",
      header: "Evaluations",
      hint: "Recorded backtests, analyses and deployments only.",
      sort: (m) => {
        const u = usage.get(m.id)!;
        return u.backtests + u.analyses + u.bots;
      },
      cell: (m) => {
        const u = usage.get(m.id)!;
        const parts = [u.backtests && `${u.backtests} BT`, u.analyses && `${u.analyses} AN`, u.bots && `${u.bots} bot`].filter(Boolean);
        return parts.length ? <span className="font-digits text-[13px] text-[#FAFAFA]/70">{parts.join(" · ")}</span> : <Missing />;
      },
    },
    {
      id: "actions",
      header: "",
      cell: (m) => (
        <div className="flex items-center justify-end gap-1.5">
          <Link to={dest(backtestRouteForModel(m))} className={btnSm}>
            Backtest
          </Link>
          <Link to={dest(analysisRouteForModel(m))} className={btnSm}>
            Analyse
          </Link>
          {m.source === "trained" && m.training_run_id ? (
            <Link to={improveRouteForModel(m, "search-hub", pilot ? "pilot" : "classic")} className={btnSm} title={isCandidate(m) ? "Compare with its original and keep or archive it" : "Test controlled changes against this model"}>
              {isCandidate(m) ? "Decide" : "Improve"}
            </Link>
          ) : null}
          <Link to={dest(deployRouteForModel(m))} className={btnSm}>
            Deploy
          </Link>
          {m.download_url ? (
            <AuthorizedDownloadLink path={m.download_url} filename={m.auto_name || `${m.id}.keras`} className={btnSm} title="Download .keras">
              <Download className="h-3.5 w-3.5" />
            </AuthorizedDownloadLink>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <LibraryToolbar
        f={f}
        noun="models"
        total={models.length}
        right={
          <button type="button" className={btn} disabled={selected.size < 2} onClick={() => setTab("compare")}>
            <GitCompare className="h-4 w-4" /> Compare {selected.size ? `(${selected.size})` : ""}
          </button>
        }
      >
        {(["all", "trained", "uploaded"] as const).map((s) => (
          <Chip key={s} active={source === s} onClick={() => setSource(s)}>
            {s === "all" ? "All sources" : s === "trained" ? "Trained" : "Uploaded"}
          </Chip>
        ))}
        {(["all", "yes", "no"] as const).map((ev) => (
          <Chip key={`ev-${ev}`} active={evalFilter === ev} onClick={() => setEvalFilter(ev)}>
            {ev === "all" ? "Any evaluation" : ev === "yes" ? "Evaluated" : "Unevaluated"}
          </Chip>
        ))}
        {candidateCount ? (
          <Chip active={showCandidates} onClick={() => setShowCandidates((v) => !v)}>
            Undecided Improve candidates ({candidateCount})
          </Chip>
        ) : null}
        {labelOptions.map((l) => {
          const on = labelFilter.includes(l.id);
          return (
            <Chip
              key={l.id}
              active={on}
              onClick={() =>
                setLabelFilter((prev) => (on ? prev.filter((id) => id !== l.id) : [...prev, l.id]))
              }
            >
              <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: l.color }} />
              {l.name} ({l.models})
            </Chip>
          );
        })}
        {labelFilter.length > 1 ? (
          <Chip active={labelMode === "all"} onClick={() => setLabelMode((m) => (m === "all" ? "any" : "all"))}>
            Match: {labelMode === "all" ? "all labels" : "any label"}
          </Chip>
        ) : null}
        {labelFilter.length || source !== "all" || evalFilter !== "all" ? (
          <button
            type="button"
            className="text-[12.5px] text-[#FAFAFA]/70 underline underline-offset-2"
            onClick={() => {
              setLabelFilter([]);
              setSource("all");
              setEvalFilter("all");
              setShowCandidates(false);
              setLabelMode("any");
            }}
          >
            Clear filters
          </button>
        ) : null}
      </LibraryToolbar>
      <div data-help="hub-models">
      <DataTable
        ariaLabel="Model library"
        rows={f.filtered}
        rowKey={(m) => m.id}
        columns={columns}
        activeKey={inspected?.kind === "model" ? inspected.id : null}
        onActivate={(m) => inspect({ kind: "model", id: m.id })}
        selected={selected}
        onToggleSelect={(m) => toggleCompare({ kind: "model", id: m.id })}
        defaultSort={{ id: "created", dir: "desc" }}
        rowClassName={(m) => (m.archived ? "opacity-60" : undefined)}
        minWidth={1180}
      />
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-white/40">
        Select rows (Space) to compare · Enter opens the inspector · ↑/↓ moves between rows. Accuracy is classification agreement, not profitability.
      </p>
    </div>
  );
}
