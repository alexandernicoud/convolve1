/**
 * E3 experiment comparison workspace — extends Search Hub compare.ts presentations.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  reviewApi,
  type ExperimentSavedComparison,
  type ReviewEquityPoint,
  type ReviewHistoryPoint,
  type ReviewModel,
  type ReviewOverviewResponse,
} from "@/lib/api";
import {
  analysisRouteForModel,
  backtestRouteForModel,
  improveRouteForModel,
} from "@/features/review/lib/nodeActions";
import { formatDelta, formatUnit } from "@/features/review/lib/compare";
import {
  MAX_COMPARE_MODELS,
  assessSubjectsEligibility,
  backtestComparisonFromSubjects,
  buildComparisonFindings,
  buildConfigDiff,
  buildExperimentAnalytics,
  buildSubjects,
  comparabilityLabel,
  formatFraction,
  formatPct,
  modelComparisonFromSubjects,
  selectedBacktest,
  summarizeFolderGroup,
  type ExperimentAnalytics,
  type SavedComparisonPayload,
  type ScopeMode,
} from "@/features/research/laboratory";
import { workspaceSurface } from "@/features/workspace";
import { btn, btnSm, Chip, cx, Panel } from "../components/primitives";

const COLORS = ["#FAFAFA", "#A6ECC8", "#C4B5FD", "#FCD34D"];

type CompareSection = "summary" | "configuration" | "training" | "economic" | "groups" | "saved";

function withExperiment(path: string, experimentId: string): string {
  const join = path.includes("?") ? "&" : "?";
  return `${path}${join}experiment=${encodeURIComponent(experimentId)}`;
}

function isFinished(status: string | null | undefined): boolean {
  const s = (status || "").toLowerCase();
  return s === "succeeded" || s === "completed" || s === "done";
}

export function ExperimentComparisonWorkspace({
  experimentId,
  overview,
  analytics,
  scopeMode,
  selectedModelIds,
  selectedBacktests,
  onChangeSelection,
  onSelectBacktest,
  dest,
  onComparisonsChanged,
}: {
  experimentId: string;
  overview: ReviewOverviewResponse;
  analytics: ExperimentAnalytics;
  scopeMode: ScopeMode;
  selectedModelIds: string[];
  selectedBacktests: Record<string, string>;
  onChangeSelection: (ids: string[]) => void;
  onSelectBacktest: (modelId: string, runId: string) => void;
  dest: (path: string) => string;
  onComparisonsChanged?: (comparisons: ExperimentSavedComparison[]) => void;
}) {
  const [section, setSection] = useState<CompareSection>("summary");
  const [diffOnly, setDiffOnly] = useState(true);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [saved, setSaved] = useState<ExperimentSavedComparison[]>([]);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saveBusy, setSaveBusy] = useState(false);

  const subjects = useMemo(
    () => buildSubjects(analytics, overview, selectedModelIds),
    [analytics, overview, selectedModelIds],
  );
  const available = subjects.filter((s) => s.available);
  const modelEligibility = useMemo(() => assessSubjectsEligibility(subjects), [subjects]);
  const modelCmpTable = useMemo(() => modelComparisonFromSubjects(subjects), [subjects]);

  const btBundle = useMemo(
    () => backtestComparisonFromSubjects(subjects, overview),
    [subjects, overview],
  );
  const configRows = useMemo(() => {
    const rows = buildConfigDiff(subjects);
    return diffOnly ? rows.filter((r) => r.status === "differs" || r.status === "partial") : rows;
  }, [subjects, diffOnly]);
  const findings = useMemo(
    () => buildComparisonFindings(subjects, modelEligibility, btBundle.eligibility),
    [subjects, modelEligibility, btBundle.eligibility],
  );

  const childFolders = useMemo(
    () => (overview.experiments ?? []).filter((e) => e.parent_id === experimentId && !e.archived),
    [overview.experiments, experimentId],
  );

  useEffect(() => {
    let live = true;
    setSavedError(null);
    void reviewApi
      .listExperimentComparisons(experimentId)
      .then((r) => {
        if (!live) return;
        setSaved(r.comparisons);
        onComparisonsChanged?.(r.comparisons);
      })
      .catch((e) => live && setSavedError(e instanceof Error ? e.message : "Could not load saved comparisons"));
    return () => {
      live = false;
    };
  }, [experimentId, onComparisonsChanged]);

  const payload = (): SavedComparisonPayload => {
    const resolvedBacktests: Record<string, string> = { ...selectedBacktests };
    for (const s of available) {
      if (!resolvedBacktests[s.modelId] && s.row?.selectedBacktestId) {
        resolvedBacktests[s.modelId] = s.row.selectedBacktestId;
      }
    }
    return {
      modelIds: selectedModelIds,
      backtestByModel: resolvedBacktests,
      scopeMode,
      folderIds: analytics.folderIds,
      groupFolderIds: groupIds,
      showDifferencesOnly: diffOnly,
    };
  };

  const saveComparison = async () => {
    const name = saveName.trim() || `Comparison · ${available.map((s) => s.title).slice(0, 2).join(" vs ")}`;
    setSaveBusy(true);
    setSavedError(null);
    try {
      const row = await reviewApi.createExperimentComparison(experimentId, {
        name,
        payload: payload() as Record<string, unknown>,
      });
      setSaved((prev) => {
        const next = [row, ...prev];
        onComparisonsChanged?.(next);
        return next;
      });
      setSaveName("");
    } catch (e) {
      setSavedError(e instanceof Error ? e.message : "Could not save comparison");
    } finally {
      setSaveBusy(false);
    }
  };

  const openSaved = (row: ExperimentSavedComparison) => {
    const p = row.payload || {};
    const ids = (p.modelIds ?? []).slice(0, MAX_COMPARE_MODELS);
    onChangeSelection(ids);
    for (const [mid, rid] of Object.entries(p.backtestByModel ?? {})) {
      if (rid) onSelectBacktest(mid, rid);
    }
    if (p.groupFolderIds) setGroupIds(p.groupFolderIds);
    if (typeof p.showDifferencesOnly === "boolean") setDiffOnly(p.showDifferencesOnly);
    setSection("summary");
  };

  const deleteSaved = async (id: string) => {
    try {
      await reviewApi.deleteExperimentComparison(experimentId, id);
      setSaved((prev) => {
        const next = prev.filter((c) => c.id !== id);
        onComparisonsChanged?.(next);
        return next;
      });
    } catch (e) {
      setSavedError(e instanceof Error ? e.message : "Could not delete comparison");
    }
  };

  const sections: { id: CompareSection; label: string }[] = [
    { id: "summary", label: "Summary" },
    { id: "configuration", label: "Configuration" },
    { id: "training", label: "Training" },
    { id: "economic", label: "Economic performance" },
    { id: "groups", label: "Research groups" },
    { id: "saved", label: "Saved comparisons" },
  ];

  const cols = Math.max(available.length, 1);
  const grid = { gridTemplateColumns: `minmax(160px, 1.1fr) repeat(${cols}, minmax(140px, 1fr))` };

  return (
    <div className="space-y-4">
      <div className={cx(workspaceSurface, "space-y-3 px-4 py-3")}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-medium text-white">Direct comparison</h2>
            <p className="mt-1 text-[12.5px] text-white/45">
              {available.length} model{available.length === 1 ? "" : "s"} ·{" "}
              {comparabilityLabel(modelEligibility.classification)} · evaluations stay explicit
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {available.map((s, i) => (
              <span
                key={s.modelId}
                className="inline-flex max-w-[200px] items-center gap-2 truncate rounded border border-white/15 px-2 py-1 text-[12px] text-white/80"
              >
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                <span className="truncate">{s.title}</span>
                <button
                  type="button"
                  className="text-white/40 hover:text-white"
                  onClick={() => onChangeSelection(selectedModelIds.filter((id) => id !== s.modelId))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
        {subjects.some((s) => !s.available) ? (
          <p className="text-[12.5px] text-amber-200/80">
            Some saved or selected models are unavailable in the current scope and remain listed as missing.
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1 border-b border-white/10 pb-px" role="tablist">
        {sections.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={section === s.id}
            className={cx(
              "rounded-t-md px-3 py-2 text-[13px]",
              section === s.id ? "bg-white/[0.06] text-white" : "text-white/50 hover:text-white/80",
            )}
            onClick={() => setSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {section === "summary" ? (
        <div className="space-y-4">
          {available.length < 2 ? (
            <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/50")}>
              Select two to four models from the Models table to compare side-by-side. ERP1 currently contains one
              registered model — additional models from other folders can be compared when selected into a multi-model
              scope, or use Search Hub Compare for library-wide selection.
            </p>
          ) : null}

          <Panel title="Comparability" description="E0 eligibility — not automatic leakage detection.">
            <p className="text-[13px] text-white/70">{comparabilityLabel(modelEligibility.classification)}</p>
            {modelEligibility.warnings.length ? (
              <ul className="mt-2 space-y-1 text-[12.5px] text-white/50">
                {modelEligibility.warnings.map((w, i) => (
                  <li key={`${w.field}-${i}`}>
                    <span className="text-white/40">{w.field}: </span>
                    {w.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[12.5px] text-white/45">No material statistical setup warnings recorded.</p>
            )}
            <p className="mt-3 text-[12.5px] text-white/45">
              Backtests: {comparabilityLabel(btBundle.eligibility.classification)}. An independent_test label is not proof
              of genuine statistical independence.
            </p>
          </Panel>

          {modelCmpTable ? (
            <div className={cx(workspaceSurface, "overflow-x-auto")}>
              <div className="min-w-[640px]">
                <div className="grid border-b border-white/10 text-[11px] uppercase tracking-[0.06em] text-white/40" style={grid}>
                  <div className="px-4 py-2">Metric</div>
                  {available.map((s) => (
                    <div key={s.modelId} className="border-l border-white/10 px-3 py-2 text-white/70 normal-case tracking-normal">
                      <Link
                        className="underline-offset-2 hover:underline"
                        to={`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${s.modelId}`)}`}
                      >
                        {s.title}
                      </Link>
                    </div>
                  ))}
                </div>
                {[...new Set(modelCmpTable.rows.map((r) => r.def.group))].map((group) => (
                  <div key={group}>
                    <div className="px-4 py-2 text-[12px] font-medium text-white/55">{group}</div>
                    {modelCmpTable.rows
                      .filter((r) => r.def.group === group)
                      .map((r) => (
                        <div key={r.def.key} className="grid border-t border-white/[0.05] text-[13px]" style={grid}>
                          <div className="px-4 py-2 text-white/50">{r.def.label}</div>
                          {r.values.map((v, i) => (
                            <div key={i} className="border-l border-white/[0.05] px-3 py-2 font-digits tabular-nums text-white/85">
                              {formatUnit(v, r.def.unit)}
                              {r.deltas?.[i] != null ? (
                                <span className="ml-1 text-[11px] text-white/40">{formatDelta(r.deltas[i], r.def.unit)}</span>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <SideBySideExtended subjects={available} onSelectBacktest={onSelectBacktest} />

          <Panel title="Findings" description="Deterministic evidence — not an assistant.">
            <ul className="space-y-3">
              {findings.map((f) => (
                <li key={f.id} className="border-t border-white/[0.06] pt-3 first:border-0 first:pt-0">
                  <div className="text-[14px] font-medium text-white">{f.headline}</div>
                  <p className="mt-1 text-[13px] text-white/60">{f.detail}</p>
                  {f.limitation ? <p className="mt-1 text-[12px] text-amber-200/70">{f.limitation}</p> : null}
                </li>
              ))}
            </ul>
          </Panel>

          <ContinueFromComparison subjects={available} experimentId={experimentId} dest={dest} />
        </div>
      ) : null}

      {section === "configuration" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Chip active={diffOnly} onClick={() => setDiffOnly(true)}>
              Differences only
            </Chip>
            <Chip active={!diffOnly} onClick={() => setDiffOnly(false)}>
              All fields
            </Chip>
            <p className="text-[12px] text-white/40">Two missing values are not treated as identical.</p>
          </div>
          {available.length < 1 ? (
            <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>Select models to compare configuration.</p>
          ) : (
            <div className={cx(workspaceSurface, "overflow-x-auto")}>
              <div className="min-w-[640px]">
                <div className="grid border-b border-white/10 text-[11px] uppercase tracking-[0.06em] text-white/40" style={grid}>
                  <div className="px-4 py-2">Field</div>
                  {available.map((s) => (
                    <div key={s.modelId} className="border-l border-white/10 px-3 py-2 normal-case tracking-normal text-white/70">
                      {s.title}
                    </div>
                  ))}
                </div>
                {configRows.map((r) => (
                  <div
                    key={r.label}
                    className={cx(
                      "grid border-t border-white/[0.05] text-[13px]",
                      r.status === "differs" && "bg-white/[0.03]",
                    )}
                    style={grid}
                  >
                    <div className="flex items-center gap-2 px-4 py-2 text-white/50">
                      {r.status === "differs" ? <span className="h-1.5 w-1.5 rounded-full bg-white/70" /> : <span className="h-1.5 w-1.5" />}
                      <span>
                        {r.label}
                        <span className="ml-1 text-[11px] text-white/30">{r.group}</span>
                      </span>
                    </div>
                    {r.values.map((v, i) => (
                      <div
                        key={i}
                        className={cx(
                          "truncate border-l border-white/[0.05] px-3 py-2 font-digits",
                          v === "—" ? "text-white/25" : "text-white/85",
                        )}
                        title={v}
                      >
                        {v}
                      </div>
                    ))}
                  </div>
                ))}
                {!configRows.length ? (
                  <p className="px-4 py-6 text-[13px] text-white/45">No differing recorded fields under the current filter.</p>
                ) : null}
              </div>
            </div>
          )}
        </div>
      ) : null}

      {section === "training" ? (
        <TrainingCompare subjects={available} />
      ) : null}

      {section === "economic" ? (
        <EconomicCompare
          subjects={available}
          btBundle={btBundle}
          onSelectBacktest={onSelectBacktest}
        />
      ) : null}

      {section === "groups" ? (
        <GroupCompare
          overview={overview}
          experimentId={experimentId}
          childFolders={childFolders}
          groupIds={groupIds}
          setGroupIds={setGroupIds}
          scopeMode={scopeMode}
        />
      ) : null}

      {section === "saved" ? (
        <div className="space-y-3">
          <Panel title="Save current selection">
            <div className="flex flex-wrap gap-2">
              <input
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="Comparison name"
                className="h-9 min-w-[200px] flex-1 rounded-lg border border-white/12 bg-black px-3 text-[13px] text-white placeholder:text-white/30 focus:outline-none"
              />
              <button type="button" className={btn} disabled={saveBusy || available.length < 1} onClick={() => void saveComparison()}>
                {saveBusy ? "Saving…" : "Save comparison"}
              </button>
            </div>
            <p className="mt-2 text-[12px] text-white/40">
              Saves references to models and evaluations — never copies weights or datasets.
            </p>
          </Panel>
          {savedError ? <p className="text-[13px] text-amber-200/80">{savedError}</p> : null}
          {!saved.length ? (
            <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>No saved comparisons in this folder yet.</p>
          ) : (
            <ul className={cx(workspaceSurface, "divide-y divide-white/[0.06]")}>
              {saved.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] text-white">{c.name}</div>
                    <div className="text-[12px] text-white/40">
                      {(c.payload.modelIds ?? []).length} model{(c.payload.modelIds ?? []).length === 1 ? "" : "s"}
                      {c.description ? ` · ${c.description}` : ""}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={btnSm} onClick={() => openSaved(c)}>
                      Open
                    </button>
                    <button type="button" className={btnSm} onClick={() => void deleteSaved(c.id)}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SideBySideExtended({
  subjects,
  onSelectBacktest,
}: {
  subjects: ReturnType<typeof buildSubjects>;
  onSelectBacktest: (modelId: string, runId: string) => void;
}) {
  if (!subjects.length) return null;
  const cols = subjects.length;
  const grid = { gridTemplateColumns: `minmax(160px, 1.1fr) repeat(${cols}, minmax(140px, 1fr))` };
  const rows: { label: string; values: string[] }[] = [
    { label: "Val accuracy", values: subjects.map((s) => (s.row.valAccuracy != null ? formatFraction(s.row.valAccuracy) : "—")) },
    { label: "Val precision", values: subjects.map((s) => (s.row.valPrecision != null ? formatFraction(s.row.valPrecision) : "—")) },
    { label: "F1", values: subjects.map((s) => (s.row.valF1 != null ? formatFraction(s.row.valF1) : "—")) },
    { label: "PR-AUC", values: subjects.map((s) => (s.row.valPrAuc != null ? formatFraction(s.row.valPrAuc) : "—")) },
    { label: "ASV", values: subjects.map((s) => (s.row.valAsv != null ? s.row.valAsv.toFixed(4) : "—")) },
    { label: "VTR", values: subjects.map((s) => (s.row.valVtr != null ? s.row.valVtr.toFixed(4) : "—")) },
    {
      label: "Backtest return",
      values: subjects.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt?.returnPct != null ? formatPct(bt.returnPct) : "—";
      }),
    },
    {
      label: "Max drawdown",
      values: subjects.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt?.maxDrawdownPct != null ? `${Math.abs(bt.maxDrawdownPct).toFixed(2)}%` : "—";
      }),
    },
    {
      label: "Sharpe",
      values: subjects.map((s) => {
        const bt = selectedBacktest(s.row);
        if (bt?.sharpe == null) return "—";
        return `${bt.sharpe.toFixed(4)}${bt.sharpeIsHint ? " (hint)" : ""}`;
      }),
    },
    {
      label: "Trades",
      values: subjects.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt?.trades != null ? String(bt.trades) : "—";
      }),
    },
  ];
  return (
    <div className="space-y-2">
      <h3 className="text-[13px] font-medium text-white/70">Economic & extended statistical</h3>
      <div className={cx(workspaceSurface, "overflow-x-auto")}>
        <div className="min-w-[640px]">
          {rows.map((r) => (
            <div key={r.label} className="grid border-b border-white/[0.05] text-[13px]" style={grid}>
              <div className="px-4 py-2 text-white/50">{r.label}</div>
              {r.values.map((v, i) => (
                <div key={i} className="border-l border-white/[0.05] px-3 py-2 font-digits tabular-nums text-white/85">
                  {v}
                </div>
              ))}
            </div>
          ))}
          <div className="grid border-b border-white/[0.05] text-[13px]" style={grid}>
            <div className="px-4 py-2 text-white/50">Evaluation</div>
            {subjects.map((s) => (
              <div key={s.modelId} className="border-l border-white/[0.05] px-3 py-2">
                {s.row.backtests.filter((b) => isFinished(b.status)).length === 0 ? (
                  <span className="text-white/35">No completed backtest</span>
                ) : (
                  <select
                    className="max-w-full rounded border border-white/15 bg-black px-1.5 py-1 text-[11px] text-white/75"
                    value={s.row.selectedBacktestId ?? ""}
                    onChange={(e) => onSelectBacktest(s.modelId, e.target.value)}
                  >
                    <option value="">Select evaluation…</option>
                    {s.row.backtests.map((b) => (
                      <option key={b.runId} value={b.runId}>
                        {b.title}
                        {b.returnPct != null ? ` · ${formatPct(b.returnPct)}` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <p className="text-[12px] text-white/40">ASV/VTR are validation scores, not live trading. Missing metrics stay blank.</p>
    </div>
  );
}

function TrainingCompare({ subjects }: { subjects: ReturnType<typeof buildSubjects> }) {
  const [histories, setHistories] = useState<Record<string, ReviewHistoryPoint[] | "loading" | "error">>({});
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setHistories({});
    setNote(null);
    for (const s of subjects) {
      const runId = s.row.trainingRunId;
      if (!runId) {
        setHistories((h) => ({ ...h, [s.modelId]: "error" }));
        continue;
      }
      setHistories((h) => ({ ...h, [s.modelId]: "loading" }));
      void reviewApi
        .getAsset("run", runId)
        .then((detail) => {
          if (cancelled) return;
          const hist = detail.history;
          if (!hist?.length) {
            setHistories((h) => ({ ...h, [s.modelId]: "error" }));
            return;
          }
          setHistories((h) => ({ ...h, [s.modelId]: hist }));
        })
        .catch(() => {
          if (cancelled) return;
          setHistories((h) => ({ ...h, [s.modelId]: "error" }));
          setNote("Some training histories could not be loaded.");
        });
    }
    return () => {
      cancelled = true;
    };
  }, [subjects.map((s) => s.row.trainingRunId).join("|")]);

  const chartData = useMemo(() => {
    const byEpoch = new Map<number, Record<string, number | string>>();
    subjects.forEach((s, idx) => {
      const h = histories[s.modelId];
      if (!h || h === "loading" || h === "error") return;
      for (const pt of h) {
        if (!Number.isFinite(pt.epoch)) continue;
        const row = byEpoch.get(pt.epoch) ?? { epoch: pt.epoch };
        if (Number.isFinite(pt.val_loss)) row[`loss${idx}`] = pt.val_loss as number;
        if (Number.isFinite(pt.val_accuracy)) row[`acc${idx}`] = pt.val_accuracy as number;
        byEpoch.set(pt.epoch, row);
      }
    });
    return [...byEpoch.values()].sort((a, b) => Number(a.epoch) - Number(b.epoch));
  }, [subjects, histories]);

  if (!subjects.length) {
    return <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>Select models to compare training histories.</p>;
  }

  return (
    <div className="space-y-3">
      <p className="text-[12.5px] text-white/45">
        Persisted per-epoch observations only. Selected checkpoints are marked when recorded. Curves are not extrapolated.
      </p>
      {note ? <p className="text-[13px] text-amber-200/80">{note}</p> : null}
      <div className={cx(workspaceSurface, "h-[300px] px-2 py-3")}>
        {chartData.length < 2 ? (
          <p className="px-3 py-8 text-[13px] text-white/45">
            {subjects.some((s) => histories[s.modelId] === "loading")
              ? "Loading training histories…"
              : "Training history unavailable for the selected models."}
          </p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
              <XAxis dataKey="epoch" tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} />
              <YAxis yAxisId="loss" tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} width={40} />
              <YAxis yAxisId="acc" orientation="right" tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} width={40} />
              <Tooltip contentStyle={{ background: "#141414", border: "1px solid #2E2E2E", fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {subjects.map((s, idx) => (
                <Line
                  key={`loss-${s.modelId}`}
                  yAxisId="loss"
                  type="monotone"
                  dataKey={`loss${idx}`}
                  name={`${s.title} · val loss`}
                  stroke={COLORS[idx % COLORS.length]}
                  dot={false}
                  strokeWidth={1.5}
                  connectNulls={false}
                />
              ))}
              {subjects.map((s, idx) => (
                <Line
                  key={`acc-${s.modelId}`}
                  yAxisId="acc"
                  type="monotone"
                  dataKey={`acc${idx}`}
                  name={`${s.title} · val acc`}
                  stroke={COLORS[idx % COLORS.length]}
                  strokeDasharray="4 3"
                  dot={false}
                  strokeWidth={1.25}
                  connectNulls={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
      <ul className="text-[12.5px] text-white/50">
        {subjects.map((s) => (
          <li key={s.modelId}>
            {s.title}: selected checkpoint epoch {s.row.selectionEpoch ?? "—"}
            {s.row.selectionMetric ? ` · ${s.row.selectionMetric}` : ""}
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-white/40">
        Retained Research Mode checkpoint comparison is limited to recorded selection metadata here — no new inference or
        model registration.
      </p>
    </div>
  );
}

function EconomicCompare({
  subjects,
  btBundle,
  onSelectBacktest,
}: {
  subjects: ReturnType<typeof buildSubjects>;
  btBundle: ReturnType<typeof backtestComparisonFromSubjects>;
  onSelectBacktest: (modelId: string, runId: string) => void;
}) {
  const [series, setSeries] = useState<Record<string, ReviewEquityPoint[] | "loading" | "error">>({});
  const [rich, setRich] = useState<Record<string, { annualised?: number | null; benchmark?: number | null; note?: string }>>({});

  useEffect(() => {
    let cancelled = false;
    setSeries({});
    setRich({});
    for (const s of subjects) {
      const bt = selectedBacktest(s.row);
      if (!bt) continue;
      setSeries((prev) => ({ ...prev, [bt.runId]: "loading" }));
      void reviewApi
        .getAsset("run", bt.runId)
        .then((detail) => {
          if (cancelled) return;
          const eq = detail.backtest?.equity;
          setSeries((prev) => ({ ...prev, [bt.runId]: eq?.length ? eq : "error" }));
          const trading = (detail.backtest as { trading_metrics?: Record<string, unknown> } | undefined)?.trading_metrics
            ?? (detail as { trading_metrics?: Record<string, unknown> }).trading_metrics;
          const annualised =
            typeof trading?.annualized_return === "number"
              ? trading.annualized_return
              : typeof trading?.annualised_return === "number"
                ? trading.annualised_return
                : null;
          setRich((prev) => ({
            ...prev,
            [bt.runId]: {
              annualised,
              benchmark: null,
              note: annualised == null ? "Annualised return not present on this detail payload." : undefined,
            },
          }));
        })
        .catch(() => {
          if (cancelled) return;
          setSeries((prev) => ({ ...prev, [bt.runId]: "error" }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [subjects.map((s) => selectedBacktest(s.row)?.runId).join("|")]);

  const chartData = useMemo(() => {
    const byDate = new Map<string, Record<string, number | string>>();
    subjects.forEach((s, idx) => {
      const bt = selectedBacktest(s.row);
      if (!bt) return;
      const pts = series[bt.runId];
      if (!pts || pts === "loading" || pts === "error") return;
      for (const p of pts) {
        const date = p.as_of_date;
        if (!date) continue;
        const row = byDate.get(date) ?? { date };
        if (Number.isFinite(p.strategy_indexed ?? p.equity)) {
          row[`s${idx}`] = Number.isFinite(p.strategy_indexed) ? (p.strategy_indexed as number) : (p.equity as number);
        }
        if (Number.isFinite(p.spy_indexed)) row[`b${idx}`] = p.spy_indexed as number;
        byDate.set(date, row);
      }
    });
    return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [subjects, series]);

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-white/45">
        {comparabilityLabel(btBundle.eligibility.classification)}. Curves use each evaluation&apos;s own timestamps —
        mismatched periods are not force-aligned into one comparable window.
      </p>
      <SideBySideExtended subjects={subjects} onSelectBacktest={onSelectBacktest} />
      <div className={cx(workspaceSurface, "overflow-x-auto")}>
        <table className="w-full min-w-[520px] text-left text-[12.5px]">
          <thead>
            <tr className="text-[11px] uppercase tracking-[0.06em] text-white/40">
              <th className="px-3 py-2">Model</th>
              <th className="px-3 py-2">Annualised (detail)</th>
              <th className="px-3 py-2">Note</th>
            </tr>
          </thead>
          <tbody>
            {subjects.map((s) => {
              const bt = selectedBacktest(s.row);
              const r = bt ? rich[bt.runId] : null;
              return (
                <tr key={s.modelId} className="border-t border-white/[0.06]">
                  <td className="px-3 py-2 text-white">
                    <Link
                      className="underline-offset-2 hover:underline"
                      to={`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${s.modelId}`)}`}
                    >
                      {s.title}
                    </Link>
                  </td>
                  <td className="px-3 py-2 font-digits tabular-nums text-white/80">
                    {r?.annualised != null ? formatPct(r.annualised * (Math.abs(r.annualised) <= 2 ? 100 : 1)) : "—"}
                  </td>
                  <td className="px-3 py-2 text-white/40">{r?.note ?? (bt ? "" : "No evaluation selected")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={cx(workspaceSurface, "h-[320px] px-2 py-3")}>
        {chartData.length < 2 ? (
          <p className="px-3 py-8 text-[13px] text-white/45">
            {subjects.some((s) => {
              const id = selectedBacktest(s.row)?.runId;
              return id && series[id] === "loading";
            })
              ? "Loading equity series…"
              : "Equity series unavailable for the selected evaluations."}
          </p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
              <XAxis dataKey="date" tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} minTickGap={28} />
              <YAxis tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} width={44} />
              <Tooltip contentStyle={{ background: "#141414", border: "1px solid #2E2E2E", fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {subjects.map((s, idx) => (
                <Line
                  key={s.modelId}
                  type="monotone"
                  dataKey={`s${idx}`}
                  name={s.title}
                  stroke={COLORS[idx % COLORS.length]}
                  dot={false}
                  strokeWidth={1.75}
                  connectNulls={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

function GroupCompare({
  overview,
  experimentId,
  childFolders,
  groupIds,
  setGroupIds,
  scopeMode,
}: {
  overview: ReviewOverviewResponse;
  experimentId: string;
  childFolders: { id: string; name: string }[];
  groupIds: string[];
  setGroupIds: (ids: string[]) => void;
  scopeMode: ScopeMode;
}) {
  const options = [{ id: experimentId, name: "This folder" }, ...childFolders];
  const toggle = (id: string) => {
    setGroupIds(groupIds.includes(id) ? groupIds.filter((x) => x !== id) : [...groupIds, id].slice(0, 4));
  };

  const summaries = useMemo(() => {
    if (groupIds.length < 2) return [];
    const modelSets = groupIds.map((id) => {
      const analytics = buildExperimentAnalytics(overview, id, { scopeMode });
      return new Set<string>((analytics?.models ?? []).map((m) => m.modelId));
    });
    return groupIds
      .map((id, i) => {
        const others = new Set<string>();
        modelSets.forEach((set, j) => {
          if (j === i) return;
          for (const mid of set) others.add(mid);
        });
        return summarizeFolderGroup(overview, id, scopeMode, others);
      })
      .filter((g): g is NonNullable<typeof g> => Boolean(g));
  }, [groupIds, overview, scopeMode]);

  return (
    <div className="space-y-3">
      <p className="text-[12.5px] text-white/45">
        Compare folder scopes using E2 analytics. Overlapping models are disclosed and are not treated as independent
        samples. No significance tests or distribution charts in E3.
      </p>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <Chip key={o.id} active={groupIds.includes(o.id)} onClick={() => toggle(o.id)}>
            {o.name}
          </Chip>
        ))}
      </div>
      {groupIds.length < 2 ? (
        <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>Select at least two folder scopes.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {summaries.map((g) =>
            g ? (
              <div key={g.folderId} className={cx(workspaceSurface, "px-4 py-3")}>
                <div className="text-[14px] font-medium text-white">{g.name}</div>
                <dl className="mt-2 grid grid-cols-2 gap-1 text-[12.5px] text-white/55">
                  <div>Models · {g.modelCount}</div>
                  <div>Backtests · {g.evaluationCount}</div>
                  <div>With stats · {g.withStats}</div>
                  <div>With backtest · {g.withBacktest}</div>
                </dl>
                {g.leadingAccuracy ? (
                  <p className="mt-2 text-[12.5px] text-white/70">
                    Leading val acc · {g.leadingAccuracy.title} · {formatFraction(g.leadingAccuracy.value)}
                  </p>
                ) : null}
                {g.leadingReturn ? (
                  <p className="text-[12.5px] text-white/70">
                    Leading return · {g.leadingReturn.title} · {formatPct(g.leadingReturn.value)}
                    <span className="text-white/40"> · {g.leadingReturn.evaluationTitle}</span>
                  </p>
                ) : null}
                {g.overlapModelIds.length ? (
                  <p className="mt-2 text-[12px] text-amber-200/70">
                    Overlap with other selected groups: {g.overlapModelIds.length} model
                    {g.overlapModelIds.length === 1 ? "" : "s"}
                  </p>
                ) : null}
              </div>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

function ContinueFromComparison({
  subjects,
  experimentId,
  dest,
}: {
  subjects: ReturnType<typeof buildSubjects>;
  experimentId: string;
  dest: (path: string) => string;
}) {
  if (!subjects.length) return null;
  return (
    <Panel title="Continue from comparison">
      <div className="flex flex-col gap-2">
        {subjects.slice(0, 4).map((s) => {
          const stub = { id: s.modelId, source: "trained" as const, training_run_id: s.row.trainingRunId };
          return (
            <div key={s.modelId} className="flex flex-wrap gap-2 border-t border-white/[0.06] pt-2 first:border-0 first:pt-0">
              <span className="w-full text-[12px] text-white/45">{s.title}</span>
              {s.row.trainingRunId ? (
                <Link className={btnSm} to={dest(withExperiment(`/tools/trainer/runs/${encodeURIComponent(s.row.trainingRunId)}`, experimentId))}>
                  Training run
                </Link>
              ) : null}
              <Link className={btnSm} to={dest(withExperiment(backtestRouteForModel(stub as ReviewModel), experimentId))}>
                Configure backtest
              </Link>
              <Link className={btnSm} to={dest(withExperiment(analysisRouteForModel(stub as ReviewModel), experimentId))}>
                Analysis
              </Link>
              {s.row.trainingRunId ? (
                <Link className={btnSm} to={withExperiment(improveRouteForModel(stub as ReviewModel, "experiment", "pilot"), experimentId)}>
                  Improve
                </Link>
              ) : null}
              <Link
                className={btnSm}
                to={dest(
                  withExperiment(
                    s.row.trainingRunId
                      ? `/tools/deploy?trainingRunId=${encodeURIComponent(s.row.trainingRunId)}`
                      : `/tools/deploy?modelId=${encodeURIComponent(s.modelId)}`,
                    experimentId,
                  ),
                )}
              >
                Deploy
              </Link>
              <Link
                className={btnSm}
                to={dest(
                  `/tools/run-log?tab=lineage&focus=${encodeURIComponent(`model:${s.row.modelId}`)}&experiment=${encodeURIComponent(experimentId)}`,
                )}
              >
                Lineage
              </Link>
            </div>
          );
        })}
        <Link
          className={btn}
          to={dest(
            `/tools/run-log?tab=lineage&experiment=${encodeURIComponent(experimentId)}${
              subjects.length === 1 ? `&focus=${encodeURIComponent(`model:${subjects[0]!.row.modelId}`)}` : ""
            }`,
          )}
        >
          Open lineage graph
        </Link>
      </div>
    </Panel>
  );
}
