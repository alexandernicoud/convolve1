import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ApiError,
  trainerApi,
  runsApi,
  trainingChartGeneratorApi,
  datasetsApi,
  reviewApi,
  testDataGeneratorApi,
  type GlobalRun,
  type DatasetListItem,
  type ReviewDataset,
  type TrainerCatalog,
  type TrainingChartGeneratorConfig,
  type SplitPreviewRequest,
  type SelectionMetric,
  type OptimizerSettings,
  type ScheduleSettings,
} from "@/lib/api";
import { uploadDataset } from "@/lib/directUpload";
import { saveFirstModelPreview } from "@/features/marketing2/v2/firstModelPreview";
import { getSessionUserId } from "@/session/lifecycle";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
} from "@/state/creditsStore";
import { useRunsStore } from "@/state/runsStore";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  type OperationConflictState,
} from "@/features/reliability/operationIdentity";
import { rememberRunExperimentOrigin, withExperimentDestination } from "@/features/research/laboratory";
import { experimentMemberDatasets } from "@/features/research/artifactSelection";
import { architecturePreview } from "@/features/trainer/architecture";
import {
  DEFAULT_OPTIONS,
  applyMethodology,
  changedSections,
  optionsProblem,
  type AdvancedOptions,
  type SectionId,
  type TrainingMethodology,
} from "@/features/trainer/options";
import { useSplitPreview } from "@/features/trainer/SplitPreview";
import { fmtInt } from "@/lib/viz/format";
import { datasetListLabel, datasetName, formatSymbols, labelingTag } from "@/features/review/lib/naming";
import { fracLabel } from "@/features/review/lib/format";
import type { ResearchDatasetChoice } from "@/features/research/artifactIdentity";
import { TIMESPAN_PRESETS } from "@/components/generator/timespanPresets";
import {
  STANDARD,
  defaultConfig,
  effectiveTrainerValues,
  isLive,
  sessionPath,
  type TrainerConfig,
  type UploadedDataset,
} from "./trainerTypes";
import {
  buildPricingParams,
  computeEconomicBlockedReason,
  economicSelectionAllowed,
  validateTrainerConfig,
} from "./trainerValidation";
import { buildTrainerRunRequest } from "./trainerRequest";

export type UseTrainerConfigOptions = {
  /**
   * When true, always fetch split preview whenever a request can be built.
   * Production Trainer only fetches while reviewing or Advanced validation/selection is open.
   * The pilot overview needs live partition counts without opening those sections.
   */
  alwaysSplitPreview?: boolean;
  /**
   * When true, do not auto-redirect to an active trainer session.
   * Production redirects unless `?new=1` / `?datasetId=`; the pilot stays on the form.
   */
  stayOnForm?: boolean;
  /**
   * Where a run started from this form should open. Production uses the classic session route.
   * The configuration pilot passes the results pilot so it does not send the researcher to production.
   */
  resultsPath?: (runId: string) => string;
};

/**
 * All Trainer form state, effects and handlers (`/tools/trainer`), without any UI.
 * Reads `?datasetId`, `?new`, `?runId`, `?experiment`, `?symbol` and `?years`, and redirects to an active
 * trainer session unless `?new=1` or `?datasetId=` is set (or `stayOnForm`).
 */
export function useTrainerConfig(options: UseTrainerConfigOptions = {}) {
  const { alwaysSplitPreview = false, stayOnForm = false, resultsPath = sessionPath } = options;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const wantedDatasetId = searchParams.get("datasetId");
  const forceNew = searchParams.get("new") === "1" || !!wantedDatasetId || stayOnForm;
  const legacyRunId = stayOnForm ? null : searchParams.get("runId");
  const [experimentFolderId, setExperimentFolderId] = useState(() => searchParams.get("experiment") || "");

  // Homepage first-model now launches via /first-model/launch (skips this form).
  // Keep a soft naming seed if an old bookmark still hits ?symbol=&years=.
  const previewSymbol = (searchParams.get("symbol") || "").toUpperCase().replace(/[^A-Z0-9.\-^]/g, "");
  const previewYearsRaw = Number(searchParams.get("years"));
  const previewYears = Number.isFinite(previewYearsRaw) && previewYearsRaw >= 1 ? Math.round(previewYearsRaw) : null;

  useEffect(() => {
    if (!previewSymbol || previewYears == null) return;
    saveFirstModelPreview(previewSymbol, previewYears, getSessionUserId());
  }, [previewSymbol, previewYears]);

  const [config, setConfig] = useState<TrainerConfig>(() => {
    if (!previewSymbol || previewYears == null) return defaultConfig;
    const base = `${previewSymbol.toLowerCase()}_${previewYears}y`;
    return {
      ...defaultConfig,
      folder_name: base,
      model_name: `${base}.keras`,
    };
  });
  const [catalog, setCatalog] = useState<TrainerCatalog | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [opts, setOpts] = useState<AdvancedOptions>(DEFAULT_OPTIONS);
  const patchOpts = (p: Partial<AdvancedOptions>) => setOpts((o) => ({ ...o, ...p }));
  const [methodMemory, setMethodMemory] = useState<{ ml: SelectionMetric; economic: SelectionMetric }>({
    ml: "val_loss",
    economic: "val_asv",
  });
  const setMethodology = (next: TrainingMethodology) => {
    setOpts((o) => {
      const { opts: nextOpts, remembered } = applyMethodology(o, next, methodMemory);
      setMethodMemory(remembered);
      return nextOpts;
    });
  };
  const isEconomic = opts.training_methodology === "economic";
  const [openSections, setOpenSections] = useState<Set<SectionId>>(new Set());
  const toggleSection = (id: SectionId) =>
    setOpenSections((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** Pre-run review: nothing starts until the user presses Start training there. */
  const [reviewing, setReviewing] = useState(false);
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    trainerApi.getCatalog().then(setCatalog).catch(() => setCatalog(null));
  }, []);
  /** Dataset registered from a completed chart-generator ZIP (background default). */
  const [generatorDataset, setGeneratorDataset] = useState<UploadedDataset | null>(null);
  /** Optional override from the upload dropzone only (UI stays empty until user drops a file here). */
  const [manualUploadedDataset, setManualUploadedDataset] = useState<UploadedDataset | null>(null);
  /** Existing workspace dataset preselected with `?datasetId=` (Search Hub "Train a model on it"). */
  const [libraryDataset, setLibraryDataset] = useState<UploadedDataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const [starting, setStarting] = useState(false);
  const [ingestingGenZip, setIngestingGenZip] = useState(false);
  const [importToken, setImportToken] = useState(0);
  const importTokenRef = useRef(0);
  /** Generator run the currently loaded `generatorDataset` came from (survives ref resets; used for lineage). */
  const [generatorDatasetRunId, setGeneratorDatasetRunId] = useState<string | null>(null);
  /** Last chart-generator run id we successfully registered as `generatorDataset` (avoids re-download loops). */
  const loadedGeneratorRunIdRef = useRef<string | null>(null);
  /**
   * null = follow “latest completed” in the store; otherwise load that run’s ZIP.
   * `?generatorRun=` pins the dataset the Generator pilot just opened. Classic Generator
   * does not set this parameter, so its Trainer link is unchanged.
   */
  const [preferredGeneratorRunId, setPreferredGeneratorRunId] = useState<string | null>(() => searchParams.get("generatorRun"));
  const lastSeenLatestGenIdRef = useRef<string | null>(null);
  /** Local UX: reveal DatasetUploader / generator-run picker / server-folder path. */
  const [showUpload, setShowUpload] = useState(false);
  const [showChangeDataset, setShowChangeDataset] = useState(false);
  const [showServerFolder, setShowServerFolder] = useState(false);
  /** Cached generator configs for confirmation-card metadata (TP/SL/horizon, stocks). */
  const [genConfigByRunId, setGenConfigByRunId] = useState<Record<string, TrainingChartGeneratorConfig>>({});
  const fetchedGenConfigRef = useRef<Set<string>>(new Set());
  /** Synchronous lock so rapid double-clicks / re-renders can't launch multiple trainings. */
  const startInFlightRef = useRef(false);
  /** Trainer run the server reports as active (source of truth for restore). */
  const [activeTrainerRun, setActiveTrainerRun] = useState<GlobalRun | null>(null);
  /** In-page creation of a chronological validation dataset (does not leave the Trainer form). */
  const [validationGenOpen, setValidationGenOpen] = useState(false);
  const [validationGenRunId, setValidationGenRunId] = useState<string | null>(null);
  const [validationGenMessage, setValidationGenMessage] = useState<string | null>(null);

  const runsById = useRunsStore((s) => s.runsById);

  // Old links (`/tools/trainer?runId=`) and returning to the Trainer while a run is active both
  // resume the session view instead of showing an empty form. `?new=1` opts out.
  useEffect(() => {
    if (legacyRunId) {
      navigate(sessionPath(legacyRunId), { replace: true });
      return;
    }
    let active = true;
    runsApi
      .getActiveRuns()
      .then(({ runs }) => {
        if (!active) return;
        const live = runs.filter(isLive).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0] ?? null;
        setActiveTrainerRun(live);
        if (live && !forceNew) navigate(sessionPath(live.id), { replace: true });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [legacyRunId, forceNew, navigate]);

  /** Friendly dataset info keyed by the generator run that produced it (for the run dropdown labels). */
  const [datasetsByGenRun, setDatasetsByGenRun] = useState<Record<string, DatasetListItem>>({});
  const [datasetsById, setDatasetsById] = useState<Record<string, DatasetListItem>>({});
  const [datasetsReady, setDatasetsReady] = useState(false);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [inheritedCancelled, setInheritedCancelled] = useState(false);
  const refreshDatasets = useCallback(async () => {
    const { datasets } = await datasetsApi.list();
    const map: Record<string, DatasetListItem> = {};
    const byId: Record<string, DatasetListItem> = {};
    for (const d of datasets) {
      if (d.generator_run_id) map[d.generator_run_id] = d;
      byId[d.dataset_id] = d;
    }
    setDatasetsByGenRun(map);
    setDatasetsById(byId);
    setDatasetsReady(true);
    setDatasetsError(null);
    return byId;
  }, []);
  useEffect(() => {
    void refreshDatasets().catch((e) => {
      setDatasetsReady(true);
      setDatasetsError(e instanceof Error ? e.message : "Could not retrieve the selected dataset.");
    });
  }, [refreshDatasets]);

  useEffect(() => {
    if (!validationGenRunId) return;
    let alive = true;
    const poll = async () => {
      try {
        const status = await testDataGeneratorApi.getStatus(validationGenRunId);
        if (!alive) return;
        useRunsStore.getState().updateRun(validationGenRunId, {
          status: status.status,
          progress: status.progress,
          stage: status.stage || "running",
          message: status.message || "Running",
        });
        if (status.status === "succeeded") {
          const result = await testDataGeneratorApi.getResult(validationGenRunId);
          if (!alive) return;
          await refreshDatasets();
          if (result.dataset_id) {
            patchOpts({
              validation_source: "external_dataset",
              validation_method: "chronological",
              validation_dataset_id: result.dataset_id,
            });
            setValidationGenMessage(
              `Validation dataset ready · ${result.dataset_name || result.dataset_id.slice(-8)}. Selected below.`,
            );
          } else {
            setValidationGenMessage("Validation dataset finished, but no dataset id was returned.");
          }
          setValidationGenRunId(null);
        } else if (status.status === "failed" || status.status === "cancelled") {
          setValidationGenMessage(status.message || "Validation dataset generation failed.");
          setValidationGenRunId(null);
        } else {
          setValidationGenMessage(status.message || "Generating validation dataset…");
        }
      } catch (e) {
        if (!alive) return;
        setValidationGenMessage(e instanceof Error ? e.message : "Could not poll validation dataset status");
        setValidationGenRunId(null);
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [validationGenRunId, refreshDatasets]);

  useEffect(() => {
    void useRunsStore.getState().mergeRunsFromBackendList(200);
  }, []);

  const genRunLabel = useCallback(
    (r: GlobalRun): string => {
      const dateStr = new Date(
        (r.updated_at ?? 0) > 1e12 ? (r.updated_at as number) : (r.updated_at ?? 0) * 1000,
      ).toLocaleDateString();
      const ds = datasetsByGenRun[r.id];
      return ds ? `${datasetListLabel(ds)} · ${dateStr}` : `Generator run ${r.id.slice(-6)} · ${dateStr}`;
    },
    [datasetsByGenRun],
  );

  const chartGenRunsWithZip = useMemo(() => {
    return Object.values(runsById)
      .filter((r) => r.tool === "training-chart-generator" && r.status === "succeeded" && r.download_zip_url)
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  }, [runsById]);

  const latestCompletedChartGen = chartGenRunsWithZip[0] ?? null;

  const effectiveGeneratorRun = useMemo((): GlobalRun | null => {
    if (preferredGeneratorRunId) {
      const pick = runsById[preferredGeneratorRunId];
      if (pick && pick.tool === "training-chart-generator" && pick.status === "succeeded" && pick.download_zip_url) {
        return pick;
      }
    }
    return latestCompletedChartGen;
  }, [runsById, preferredGeneratorRunId, latestCompletedChartGen]);

  const recentTrainerRuns = useMemo(
    () =>
      Object.values(runsById)
        .filter((r) => r.tool === "trainer")
        .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
        .slice(0, 6),
    [runsById],
  );

  const trainingDataset = manualUploadedDataset ?? libraryDataset ?? generatorDataset;

  useEffect(() => {
    if (inheritedCancelled || !wantedDatasetId || libraryDataset?.dataset_id === wantedDatasetId) return;
    if (libraryDataset && libraryDataset.dataset_id !== wantedDatasetId) return;
    const d = datasetsById[wantedDatasetId];
    if (!d) return;
    if (d.kind === "test") {
      setError("This dataset is a test set. Train on a training dataset and keep test sets for backtests.");
      return;
    }
    setLibraryDataset({
      dataset_id: d.dataset_id,
      extracted_path: "",
      summary: { total_images: d.total_images ?? 0, label_distribution: {}, example_filenames: d.example_filenames ?? [] },
    });
    reviewApi
      .getOverview()
      .then((o) => {
        const dist = o.datasets.find((x) => x.dataset_id === wantedDatasetId)?.label_distribution;
        if (dist) setLibraryDataset((cur) => (cur && cur.dataset_id === wantedDatasetId ? { ...cur, summary: { ...cur.summary, label_distribution: dist as Record<string, number> } } : cur));
      })
      .catch(() => undefined);
  }, [wantedDatasetId, datasetsById, libraryDataset?.dataset_id, inheritedCancelled]);

  const experimentDatasetPreselectRef = useRef(false);
  useEffect(() => {
    if (experimentDatasetPreselectRef.current) return;
    if (wantedDatasetId || preferredGeneratorRunId || manualUploadedDataset || libraryDataset) return;
    if (!experimentFolderId) return;
    const members = experimentMemberDatasets(Object.values(datasetsById), experimentFolderId).filter(
      (d) => d.kind !== "test",
    );
    if (members.length !== 1) return;
    const d = members[0]!;
    experimentDatasetPreselectRef.current = true;
    setLibraryDataset({
      dataset_id: d.dataset_id,
      extracted_path: "",
      summary: { total_images: d.total_images ?? 0, label_distribution: {}, example_filenames: d.example_filenames ?? [] },
    });
  }, [
    wantedDatasetId,
    preferredGeneratorRunId,
    manualUploadedDataset,
    libraryDataset,
    experimentFolderId,
    datasetsById,
  ]);

  /** When “latest” in the store advances and we are not pinned to an older run, allow re-import of the new latest. */
  useEffect(() => {
    const lid = latestCompletedChartGen?.id ?? null;
    if (preferredGeneratorRunId != null) return;
    if (lid == null) return;
    if (lastSeenLatestGenIdRef.current !== lid) {
      lastSeenLatestGenIdRef.current = lid;
      loadedGeneratorRunIdRef.current = null;
    }
  }, [latestCompletedChartGen?.id, preferredGeneratorRunId]);

  useEffect(() => {
    if (!preferredGeneratorRunId) return;
    const r = runsById[preferredGeneratorRunId];
    // The run list arrives after the first paint. Absence is not a rejection.
    if (!r) return;
    if (r.tool !== "training-chart-generator" || r.status !== "succeeded" || !r.download_zip_url) {
      setPreferredGeneratorRunId(null);
    }
  }, [preferredGeneratorRunId, runsById]);

  useEffect(() => {
    const runId = preferredGeneratorRunId;
    if (inheritedCancelled || !runId || manualUploadedDataset || wantedDatasetId) return;
    const existing = datasetsByGenRun[runId];
    if (existing && existing.kind !== "test") {
      if (libraryDataset?.dataset_id !== existing.dataset_id) {
        setLibraryDataset({
          dataset_id: existing.dataset_id,
          extracted_path: "",
          summary: { total_images: existing.total_images ?? 0, label_distribution: {}, example_filenames: existing.example_filenames ?? [] },
        });
      }
      return;
    }
    if (importToken === 0 || importTokenRef.current === importToken) return;
    const run = runsById[runId];
    if (!run || run.tool !== "training-chart-generator" || run.status !== "succeeded" || !run.download_zip_url) return;
    importTokenRef.current = importToken;
    let cancelled = false;
    (async () => {
      setIngestingGenZip(true);
      try {
        const blob = await trainingChartGeneratorApi.fetchDatasetZipBlob(run.id);
        if (cancelled) return;
        const file = new File([blob], `training-dataset-${run.id}.zip`, { type: "application/zip" });
        const data = await uploadDataset<UploadedDataset>(file, {
          source: "generator",
          generatorRunId: run.id,
        });
        if (cancelled) return;
        setGeneratorDataset(data);
        setGeneratorDatasetRunId(run.id);
        setError(null);
        loadedGeneratorRunIdRef.current = run.id;
        void refreshDatasets();
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Failed to load the generator dataset ZIP");
          loadedGeneratorRunIdRef.current = null;
          importTokenRef.current = 0;
        }
      } finally {
        if (!cancelled) setIngestingGenZip(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [preferredGeneratorRunId, datasetsByGenRun, importToken, manualUploadedDataset, wantedDatasetId, libraryDataset?.dataset_id, runsById, refreshDatasets, inheritedCancelled]);

  const selectedArch = catalog?.architectures.find((a) => a.id === config.architecture) ?? null;
  const { effSeed, effValSplit, effEpochs } = effectiveTrainerValues(config);

  const validateConfig = (): string | null =>
    validateTrainerConfig({ config, opts, trainingDataset, selectedArch, ingestingGenZip });

  const lineageGeneratorRunId = manualUploadedDataset
    ? undefined
    : libraryDataset
      ? datasetsById[libraryDataset.dataset_id]?.generator_run_id ?? undefined
      : generatorDataset
        ? generatorDatasetRunId ?? loadedGeneratorRunIdRef.current ?? undefined
        : undefined;

  useEffect(() => {
    const runId = lineageGeneratorRunId;
    if (!runId || fetchedGenConfigRef.current.has(runId)) return;
    fetchedGenConfigRef.current.add(runId);
    let cancelled = false;
    trainingChartGeneratorApi
      .getSavedConfig(runId)
      .then((cfg) => {
        if (!cancelled) setGenConfigByRunId((m) => ({ ...m, [runId]: cfg }));
      })
      .catch(() => {
        fetchedGenConfigRef.current.delete(runId);
      });
    return () => {
      cancelled = true;
    };
  }, [lineageGeneratorRunId]);

  const uploadModeOpen = showUpload || !!manualUploadedDataset;
  /** Explicit generator/library pick vs auto-following latest completed. */
  const usingLatestGenerated =
    !manualUploadedDataset && !libraryDataset && !preferredGeneratorRunId && !!generatorDataset;
  const convolveDatasetReady =
    !manualUploadedDataset && !ingestingGenZip && !!(libraryDataset || generatorDataset);

  const datasetCardMeta = useMemo(() => {
    if (!trainingDataset) return null;
    const ds = datasetsById[trainingDataset.dataset_id];
    const cfg = lineageGeneratorRunId ? genConfigByRunId[lineageGeneratorRunId] : undefined;
    const reviewLike = ds
      ? {
          id: ds.dataset_id,
          dataset_id: ds.dataset_id,
          name: ds.name,
          display_name: ds.display_name,
          auto_name: ds.auto_name,
          kind: ds.kind,
          representation: "extracted" as const,
          generator_run_id: ds.generator_run_id,
          symbols: ds.symbols,
          timeframe: ds.timeframe,
          take_profit_fraction: cfg?.takeProfitFraction ?? null,
          stop_loss_fraction: cfg?.stopLossFraction ?? null,
          horizon_bars: cfg?.horizonBars ?? null,
        }
      : null;
    const named = reviewLike ? datasetName(reviewLike as ReviewDataset) : null;
    const name =
      named && !named.opaque
        ? named.title
        : ds?.display_name ||
          (ds?.auto_name && !ds.auto_name.match(/dataset_|^\d{8}_/) ? ds.auto_name : null) ||
          cfg?.datasetName ||
          (named ? named.title : null) ||
          (formatSymbols(ds?.symbols ?? cfg?.symbols ?? null)
            ? `${formatSymbols(ds?.symbols ?? cfg?.symbols ?? null)} training set`
            : null) ||
          "Selected dataset";
    const symbols = formatSymbols(ds?.symbols ?? cfg?.symbols ?? null);
    const timeframe = (ds?.timeframe ?? cfg?.timeframe ?? null)?.toString().toUpperCase() || null;
    const periodStart = ds?.period_start ?? cfg?.trainingStartIso ?? null;
    const periodEnd = ds?.period_end ?? cfg?.referenceEndIso ?? null;
    const period =
      periodStart && periodEnd
        ? `${String(periodStart).slice(0, 10)} → ${String(periodEnd).slice(0, 10)}`
        : null;
    const tp = cfg?.takeProfitFraction ?? null;
    const sl = cfg?.stopLossFraction ?? null;
    const horizon = cfg?.horizonBars ?? null;
    const lookback =
      cfg?.timespanUnit && cfg?.timespanCount != null
        ? TIMESPAN_PRESETS.find(
            (p) => p.unit === cfg.timespanUnit.toLowerCase() && p.count === cfg.timespanCount,
          )?.label ?? `${cfg.timespanCount} ${cfg.timespanUnit}`
        : null;
    const labeling = labelingTag(tp, sl, horizon);
    const tpSl =
      tp != null || sl != null
        ? `TP +${fracLabel(tp) ?? "?"}%, SL −${fracLabel(sl) ?? "?"}%`
        : null;
    return {
      name,
      symbols,
      timeframe,
      period,
      lookback,
      labeling,
      tpSl,
      horizon: horizon != null ? `${horizon} bars` : null,
      images: trainingDataset.summary.total_images,
      datasetId: trainingDataset.dataset_id,
      generatorRunId: lineageGeneratorRunId ?? ds?.generator_run_id ?? null,
    };
  }, [
    trainingDataset,
    datasetsById,
    lineageGeneratorRunId,
    genConfigByRunId,
    runsById,
  ]);

  const selectResearchDataset = useCallback(
    (choice: ResearchDatasetChoice) => {
      setManualUploadedDataset(null);
      setShowUpload(false);
      setShowChangeDataset(false);
      setError(null);
      if (choice.selectionMode === "extracted" && choice.datasetId) {
        loadedGeneratorRunIdRef.current = choice.generatorRunId;
        if (choice.generatorRunId) setPreferredGeneratorRunId(choice.generatorRunId);
        setLibraryDataset({
          dataset_id: choice.datasetId,
          extracted_path: "",
          summary: {
            total_images: choice.totalImages ?? 0,
            label_distribution: {},
            example_filenames: [],
          },
        });
        setGeneratorDataset(null);
        setGeneratorDatasetRunId(choice.generatorRunId);
        navigate(`/tools/trainer?datasetId=${encodeURIComponent(choice.datasetId)}&new=1`, { replace: true });
        void refreshDatasets();
        return;
      }
      if (choice.generatorRunId) {
        setLibraryDataset(null);
        setGeneratorDataset(null);
        setGeneratorDatasetRunId(null);
        loadedGeneratorRunIdRef.current = null;
        setPreferredGeneratorRunId(choice.generatorRunId);
        setImportToken((token) => token + 1);
        navigate(`/tools/trainer?generatorRun=${encodeURIComponent(choice.generatorRunId)}&new=1`, { replace: true });
        return;
      }
      setError("This dataset has no usable training identifier.");
    },
    [navigate, refreshDatasets],
  );

  const selectValidationDataset = useCallback(
    (choice: ResearchDatasetChoice, economic: boolean) => {
      if (!choice.datasetId) {
        setError(
          "Validation needs a registered extracted dataset. Import or train once from the archive first, then select it here.",
        );
        return;
      }
      if (choice.datasetId === trainingDataset?.dataset_id) {
        setError("Choose a different dataset for validation — it must not be the training set.");
        return;
      }
      setError(null);
      patchOpts(
        economic
          ? {
              validation_source: "external_dataset",
              validation_method: "chronological",
              validation_dataset_id: choice.datasetId,
            }
          : { validation_dataset_id: choice.datasetId },
      );
    },
    [trainingDataset?.dataset_id],
  );

  const changed = changedSections(opts, effSeed);

  const splitRequest = useMemo((): SplitPreviewRequest | null => {
    if (!trainingDataset) return null;
    if (opts.validation_source === "external_dataset" && !opts.validation_dataset_id) return null;
    return {
      dataset_id: trainingDataset.dataset_id,
      generator_run_id: lineageGeneratorRunId,
      validation_source: opts.validation_source,
      validation_dataset_id: opts.validation_dataset_id ?? undefined,
      validation_method: opts.validation_source === "external_dataset" ? "chronological" : opts.validation_method,
      val_split: opts.validation_source === "external_dataset" ? undefined : effValSplit,
      test_fraction: opts.test_fraction,
      random_seed: effSeed,
      purge_chart_windows: opts.purge_chart_windows,
      embargo_bars: opts.embargo_bars,
      label_horizon_bars: opts.label_horizon_bars ?? undefined,
      label_timeframe: opts.label_horizon_bars != null ? opts.label_timeframe : undefined,
    };
  }, [
    opts.label_timeframe,
    trainingDataset,
    lineageGeneratorRunId,
    opts.validation_source,
    opts.validation_dataset_id,
    opts.validation_method,
    opts.test_fraction,
    opts.purge_chart_windows,
    opts.embargo_bars,
    opts.label_horizon_bars,
    effValSplit,
    effSeed,
  ]);

  const validationDatasetChoices = useMemo(
    () =>
      Object.values(datasetsById)
        .filter((d) => d.dataset_id !== trainingDataset?.dataset_id)
        .sort((a, b) => (b.created_at || 0) - (a.created_at || 0)),
    [datasetsById, trainingDataset?.dataset_id],
  );

  const validationFittingSourceKey = useMemo(() => {
    if (!trainingDataset) return undefined;
    const ds = datasetsById[trainingDataset.dataset_id];
    const genId =
      ds?.generator_run_id || generatorDatasetRunId || preferredGeneratorRunId || effectiveGeneratorRun?.id;
    return genId ? `generator:${genId}` : undefined;
  }, [trainingDataset, datasetsById, generatorDatasetRunId, preferredGeneratorRunId, effectiveGeneratorRun?.id]);

  const openValidationGenerator = () => {
    if (!trainingDataset) {
      setError("Select a training dataset first — validation charts must match its symbols, timeframe and labels.");
      return;
    }
    setValidationGenMessage(null);
    setValidationGenOpen(true);
  };

  /** Production: fetch only while reviewing or Advanced validation/selection is open. Pilot: always when requested. */
  const previewWanted =
    alwaysSplitPreview ||
    reviewing ||
    (showAdvanced && (openSections.has("validation") || openSections.has("selection")));
  const splitPreview = useSplitPreview(previewWanted ? splitRequest : null);
  const splitRefused = splitPreview.data != null && !splitPreview.data.ok;
  const asvSelectionAllowed = useMemo(
    () =>
      economicSelectionAllowed(
        { validation_source: opts.validation_source, validation_dataset_id: opts.validation_dataset_id },
        splitPreview.data,
        "asv",
      ),
    [opts.validation_source, opts.validation_dataset_id, splitPreview.data],
  );
  const vtrSelectionAllowed = useMemo(
    () =>
      economicSelectionAllowed(
        { validation_source: opts.validation_source, validation_dataset_id: opts.validation_dataset_id },
        splitPreview.data,
        "vtr",
      ),
    [opts.validation_source, opts.validation_dataset_id, splitPreview.data],
  );
  const econCompatSummary = useMemo(() => {
    const c = splitPreview.data?.compatibility;
    const ext = splitPreview.data?.external_validation;
    if (!c && !ext) return null as [string, string][] | null;
    const period =
      ext?.val_decision_period
        ? `${ext.val_decision_period[0]} → ${ext.val_decision_period[1]}`
        : c?.validation?.decision_period
          ? `${c.validation.decision_period[0]} → ${c.validation.decision_period[1]}`
          : "—";
    const oc = c?.validation; // label counts / symbols from compat
    const rows: [string, string][] = [
      ["Validation period", period],
      [
        "Natural stream",
        c?.natural_stream?.verified ? "verified" : c?.natural_stream?.status || "unverifiable",
      ],
      [
        "ASV eligibility",
        c?.economic_readiness?.asv?.compatible ? "eligible" : c?.economic_readiness?.asv?.reason || "not ready",
      ],
      [
        "VTR eligibility",
        c?.economic_readiness?.vtr?.compatible ? "eligible" : c?.economic_readiness?.vtr?.reason || "not ready",
      ],
      [
        "Compatibility",
        c?.compatible ? "compatible" : c?.reason || "unknown",
      ],
    ];
    if (oc?.symbols?.length) rows.push(["Validation symbols", oc.symbols.join(", ")]);
    const lw = splitPreview.data?.label_window;
    if (lw?.label_horizon_bars != null) {
      rows.push(["Prediction horizon", `${lw.label_horizon_bars} bars (${lw.label_timeframe || "—"})`]);
    }
    // Inherited outcome fields appear as compatibility mismatches when train/val differ; otherwise from training gen config.
    const tp = c?.mismatches?.find((m) => m.field === "outcome.tp_frac");
    const sl = c?.mismatches?.find((m) => m.field === "outcome.sl_frac");
    if (tp) rows.push(["Take profit", `train ${String(tp.train)} / val ${String(tp.validation)}`]);
    if (sl) rows.push(["Stop loss", `train ${String(sl.train)} / val ${String(sl.validation)}`]);
    return rows;
  }, [splitPreview.data]);

  useEffect(() => {
    if (!isEconomic) return;
    if (opts.selection_metric === "val_asv" && !asvSelectionAllowed && vtrSelectionAllowed) {
      patchOpts({ selection_metric: "val_vtr" });
    } else if (opts.selection_metric === "val_vtr" && !vtrSelectionAllowed && asvSelectionAllowed) {
      patchOpts({ selection_metric: "val_asv" });
    }
  }, [asvSelectionAllowed, vtrSelectionAllowed, opts.selection_metric, isEconomic]);

  const economicBlockedReason = useMemo(
    () =>
      computeEconomicBlockedReason({
        isEconomic,
        opts: {
          validation_source: opts.validation_source,
          validation_dataset_id: opts.validation_dataset_id,
          selection_metric: opts.selection_metric,
        },
        splitPreview: { data: splitPreview.data, error: splitPreview.error },
      }),
    [isEconomic, opts.validation_source, opts.validation_dataset_id, opts.selection_metric, splitPreview.data, splitPreview.error],
  );

  const openReview = () => {
    const problem = validateConfig() || optionsProblem(opts, selectedArch) || economicBlockedReason;
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setReviewing(true);
    // Economic runs need the selection section visible for costs / execution.
    if (isEconomic) setShowAdvanced(true);
    window.setTimeout(() => reviewRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
  };

  const plan = splitPreview.data?.plan;
  const splitCountsText = plan
    ? (["train", "val", "test"] as const)
        .filter((k) => plan.partitions[k])
        .map((k) => `${fmtInt(plan.partitions[k]!.samples)} ${k === "train" ? "training" : k === "val" ? "validation" : "test"}`)
        .join(" · ")
    : splitPreview.loading
      ? "Computing the split…"
      : splitPreview.data && !splitPreview.data.ok
        ? "This split cannot be built"
        : splitPreview.error
          ? "Split preview unavailable"
          : "—";

  const pricingParams = useMemo(
    () =>
      buildPricingParams(
        {
          use_standard_config: config.use_standard_config,
          image_height: config.image_height,
          image_width: config.image_width,
          epochs: config.epochs,
          val_split: config.val_split,
        },
        trainingDataset,
      ),
    [config.use_standard_config, config.image_height, config.image_width, config.epochs, config.val_split, trainingDataset],
  );

  const handleStartTraining = async (forceFreshOperation?: boolean) => {
    const forceFresh = forceFreshOperation === true;
    // Synchronous lock: the button's disabled state only updates after the request resolves.
    if (startInFlightRef.current) return;

    const validationError = validateConfig() || economicBlockedReason;
    if (validationError) {
      setError(validationError);
      return;
    }
    const requestConfig = buildTrainerRunRequest({
      config,
      opts,
      trainingDataset,
      experimentFolderId,
      lineageGeneratorRunId,
    });

    startInFlightRef.current = true;
    setOperationConflict(null);
    if (
      !(await confirmRun("trainer", pricingParams, {
        payload: requestConfig as unknown as Record<string, unknown>,
        forceFreshOperation: forceFresh,
      }))
    ) {
      startInFlightRef.current = false;
      return;
    }

    setStarting(true);
    setError(null);
    try {
      const response = await trainerApi.run(requestConfig);
      const dest = withExperimentDestination(resultsPath(response.run_id), experimentFolderId);
      rememberRunExperimentOrigin(response.run_id, experimentFolderId);
      resolveRunStartAccepted("trainer", response.run_id, dest);
      chargeRunCredits("trainer");

      useRunsStore.getState().registerRun({
        id: response.run_id,
        tool: "trainer",
        status: "running",
        progress: 0,
        stage: "starting",
        message: "Initializing CNN trainer...",
        route: dest,
      });
      navigate(dest);
    } catch (err) {
      const dupId = duplicateSubmissionRunId(err);
      if (isDuplicateSubmission(err) && dupId) {
        const dest = withExperimentDestination(resultsPath(dupId), experimentFolderId);
        rememberRunExperimentOrigin(dupId, experimentFolderId);
        resolveRunStartAccepted("trainer", dupId, dest);
        chargeRunCredits("trainer");
        useRunsStore.getState().registerRun({
          id: dupId,
          tool: "trainer",
          status: "running",
          progress: 0,
          stage: "starting",
          message: "Reconnecting to existing training run...",
          route: dest,
        });
        navigate(dest);
        return;
      }
      if (isOperationPayloadMismatch(err)) {
        const conflict = operationConflictFromError(err);
        resolveRunStartConflict("trainer", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        return;
      }
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        resolveRunStartRejected("trainer");
      }
      setError(err instanceof Error ? err.message : "Failed to start training");
    } finally {
      startInFlightRef.current = false;
      setStarting(false);
    }
  };

  const augmentations = catalog?.options?.augmentations ?? [];
  const setOptimizer = (p: Partial<OptimizerSettings>) => patchOpts({ optimizer: { ...opts.optimizer, ...p } });
  const setSchedule = (p: Partial<ScheduleSettings>) => patchOpts({ lr_schedule: { ...opts.lr_schedule, ...p } });
  const previewArch = architecturePreview(
    config.architecture,
    config.use_standard_config ? STANDARD.image : config.image_height ?? STANDARD.image,
    config.use_standard_config ? STANDARD.image : config.image_width ?? STANDARD.image,
    selectedArch,
  );

  const runSummary = [
    trainingDataset ? `${fmtInt(trainingDataset.summary.total_images)} charts` : config.folder_name ? "server folder" : "no dataset",
    selectedArch?.label ?? "Original (v1)",
    previewArch.totalParams != null ? `${fmtInt(previewArch.totalParams)} parameters` : null,
    `${previewArch.input[0]} × ${previewArch.input[1]} px`,
    `up to ${effEpochs} epochs`,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    navigate,
    wantedDatasetId,
    datasetsReady,
    datasetsError,
    inheritedCancelled,
    setInheritedCancelled,
    inheritedResolving: Boolean(
      !inheritedCancelled &&
        !manualUploadedDataset &&
        !libraryDataset &&
        !generatorDataset &&
        !ingestingGenZip &&
        !datasetsError &&
        ((wantedDatasetId && !datasetsReady) || (preferredGeneratorRunId && !datasetsReady)),
    ),
    inheritedLoadError:
      !inheritedCancelled && wantedDatasetId && datasetsReady && !datasetsById[wantedDatasetId]
        ? datasetsError || "The selected dataset could not be retrieved."
        : datasetsError && (wantedDatasetId || preferredGeneratorRunId) && !libraryDataset && !generatorDataset
          ? datasetsError
          : null,

    // Basic form and advanced options
    config,
    setConfig,
    opts,
    patchOpts,
    setOptimizer,
    setSchedule,
    setMethodology,
    isEconomic,
    methodMemory,
    catalog,
    augmentations,
    selectedArch,
    previewArch,
    effSeed,
    effValSplit,
    effEpochs,
    changed,

    // Disclosure / review
    showAdvanced,
    setShowAdvanced,
    openSections,
    toggleSection,
    reviewing,
    setReviewing,
    reviewRef,
    error,
    setError,
    starting,

    // Training dataset
    trainingDataset,
    generatorDataset,
    manualUploadedDataset,
    setManualUploadedDataset,
    libraryDataset,
    setLibraryDataset,
    ingestingGenZip,
    generatorDatasetRunId,
    lineageGeneratorRunId,
    loadedGeneratorRunIdRef,
    preferredGeneratorRunId,
    setPreferredGeneratorRunId,
    chartGenRunsWithZip,
    latestCompletedChartGen,
    effectiveGeneratorRun,
    genRunLabel,
    datasetsById,
    datasetsByGenRun,
    refreshDatasets,
    importPinnedGenerator: () => setImportToken((token) => token + 1),
    pinnedGeneratorNeedsImport: Boolean(
      preferredGeneratorRunId && !datasetsByGenRun[preferredGeneratorRunId] && !ingestingGenZip && !libraryDataset && !generatorDataset,
    ),
    selectResearchDataset,
    selectValidationDataset,
    datasetCardMeta,
    showUpload,
    setShowUpload,
    showChangeDataset,
    setShowChangeDataset,
    showServerFolder,
    setShowServerFolder,
    uploadModeOpen,
    usingLatestGenerated,
    convolveDatasetReady,

    // Experiment folder
    experimentFolderId,
    setExperimentFolderId,

    // Validation dataset and split preview
    validationDatasetChoices,
    validationFittingSourceKey,
    validationGenOpen,
    setValidationGenOpen,
    validationGenRunId,
    setValidationGenRunId,
    validationGenMessage,
    setValidationGenMessage,
    openValidationGenerator,
    splitRequest,
    splitPreview,
    splitRefused,
    splitCountsText,
    asvSelectionAllowed,
    vtrSelectionAllowed,
    econCompatSummary,

    // Validation, pricing, start
    validateConfig,
    economicBlockedReason,
    pricingParams,
    runSummary,
    openReview,
    handleStartTraining,
    operationConflict,
    clearOperationConflict: () => setOperationConflict(null),
    resultsPath,

    // Runs
    activeTrainerRun,
    recentTrainerRuns,
    runsById,
  };
}

export type TrainerConfigState = ReturnType<typeof useTrainerConfig>;
