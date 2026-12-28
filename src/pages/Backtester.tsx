import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useSmoothProgress } from "@/lib/smoothProgress";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import {
  Play,
  Zap,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Loader2,
  RefreshCw,
  FolderOpen,
  ArrowRight,
} from "lucide-react";
import { useRunsStore } from "@/state/runsStore";
import { scopedPath } from "@/features/research/pilotRoutes";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
} from "@/state/creditsStore";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  OperationConflictNotice,
  SubmissionUncertainty,
  type OperationConflictState,
} from "@/features/reliability";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import {
  ApiError,
  realtimeBacktesterApi,
  testDataGeneratorApi,
  internalModelsApi,
  datasetsApi,
  reviewApi,
  getTrainerModelMetadata,
  getUploadedModelMetadata,
  type InternalModel,
  type DatasetListItem,
  type ExperimentFolder,
  type ExperimentAssignmentOutcome,
  type BacktestStatusResponse,
  type BacktestDatasetCapabilities,
  type BacktestRunRequest,
  type TestDataGeneratorStatusResponse,
  type TestDataGeneratorResultResponse,
  type GlobalRun,
  type ModelTrainingMetadata,
  type ReviewDataset,
  type ReviewOverviewResponse,
} from "@/lib/api";
import { candidatesLast, lifecycleSuffix } from "@/lib/modelLifecycle";
import {
  describePortfolioPolicyInteraction,
  POSITION_POLICY_MULTIPLE,
  POSITION_POLICY_OPTIONS,
  POSITION_POLICY_SINGLE,
  positionPolicyLabel,
  type PositionPolicy,
} from "@/features/backtest/positionPolicy";
import ModelUploader from "@/components/ModelUploader";
import DatasetUploader from "@/components/DatasetUploader";
import TestDataGeneratorModal from "@/components/TestDataGeneratorModal";
import RecentBacktestsPanel from "@/features/backtest/components/RecentBacktestsPanel";
import StepSection from "@/components/generator/StepSection";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { CheckList, Field, FieldGroup, Note, Segmented, StepGrid, ToolIntro, toolUI, type CheckItem } from "@/components/workspace/ToolUI";
import { datasetListLabel, datasetName, modelListLabel } from "@/features/review/lib/naming";
import {
  datasetRelatedToModel,
  experimentMemberDatasets,
  experimentMemberModels,
  findInternalModel,
  LazyResearchArtifactPicker,
  modelCompatibleWithDataset,
  pickBySelectionPriority,
  resolveInternalModel,
  InheritedArtifactStatus,
} from "@/features/research";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { ExperimentContextBar, rememberRunExperimentOrigin, withExperimentDestination } from "@/features/research/laboratory";
import {
  evaluateModelDatasetCompatibility,
  fromBackendCompatibility,
} from "@/features/backtest/compatibility";
import { resolveModelRequirements } from "@/features/backtest/modelRequirements";
import { SelectedModelCard } from "@/features/backtest/components/SelectedModelCard";
import { SelectedDatasetCard } from "@/features/backtest/components/SelectedDatasetCard";
import { NumericInput } from "@/components/forms/NumericInput";
import { PeriodCompare } from "@/features/backtest/pilot/PeriodCompare";
import { lookbackDaysFrom, periodPair } from "@/features/backtest/EvaluationPeriodStatus";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { ConfigSide, configGridClass, configMainClass, useConfigViewport } from "@/features/workspace/layout";
import { BacktestAssistance, configAssistance } from "@/features/backtest/pilot/backtestAssistance";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { FixtureMonitor, usePreviewOffer, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { periodFacts, type Guidance } from "@/features/workflow/guidance/logic";
import { observePeriods } from "@/features/workflow/evidence";
import { WorkflowCue } from "@/features/workflow/navigator";
import { ResultObservation } from "@/features/workflow/observation";
import { useWorkflowPage } from "@/features/workflow/provider";
import { refreshOverview } from "@/features/workflow/overviewCache";
import { useAuth } from "@/context/AuthContext";

type SourceMode = "library" | "upload";

/** Free-typed numeric field — draft string; commits on blur / Enter; no keystroke coercion. */
function FreeNumberField({
  value,
  onChange,
  className,
  placeholder,
  integer,
}: {
  value: number;
  onChange: (n: number) => void;
  className?: string;
  placeholder?: string;
  integer?: boolean;
}) {
  return (
    <NumericInput
      value={value}
      onChange={(n) => {
        if (n == null) return;
        onChange(n);
      }}
      className={className}
      placeholder={placeholder}
      integer={integer}
      emptyAs="restore"
    />
  );
}
interface UploadedModel {
  model_id: string;
  storage_key: string;
  absolute_path: string;
  original_filename: string;
  byte_size: number;
  content_type: string;
  saved_at: string;
  filename: string;
  size: number;
  uploaded_at: string;
  metadata_matched?: boolean;
  matched_training_run_id?: string | null;
  matched_model_name?: string | null;
  matched_metadata?: Record<string, unknown> | null;
}

interface UploadedDataset {
  dataset_id: string;
  extracted_path: string;
  summary: {
    total_images: number;
    label_distribution: Record<string, number>;
    example_filenames: string[];
  };
}

interface BacktesterConfig {
  modelId?: string;
  datasetId?: string;
  sampleSize: string | number;
  confidenceThreshold: number;
  tpPct: number;
  slPct: number;
  imgSize: number;
  startingCapital: number;
  positionSizePct: number;
  commissionPct: number;
  slippagePct: number;
  maxDrawdownPct: number;
  thresholdMode: "fixed" | "validation";
  maxExposurePct: number;
  maxConcurrentPositions: number;
  positionPolicy: PositionPolicy;
  maxPositionsPerSymbol: number | null;
}

function formatRunStamp(ts: number): string {
  const ms = ts > 1e12 ? ts : ts * 1000;
  return new Date(ms).toLocaleString();
}

function runLabel(run: GlobalRun, names?: Map<string, string>): string {
  const short = run.id.slice(-6);
  const named = names?.get(run.id) ?? (run.trainer_run_id ? names?.get(run.trainer_run_id) : undefined);
  const msg = run.message?.slice(0, 48);
  return `${named ?? msg ?? "Untitled run"} · id ${short}`;
}

export default function Backtester({ pilot = false }: { pilot?: boolean }) {
  useConfigViewport(pilot);
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const { registerRun } = useRunsStore();
  const runsById = useRunsStore((s) => s.runsById);
  const [experimentFolderId, setExperimentFolderId] = useState(() => searchParams.get("experiment") || "");

  const [uploadedModel, setUploadedModel] = useState<UploadedModel | null>(null);
  const [internalModels, setInternalModels] = useState<InternalModel[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [datasetsReady, setDatasetsReady] = useState(false);
  const [inheritedModelCancelled, setInheritedModelCancelled] = useState(false);
  const [inheritedDatasetCancelled, setInheritedDatasetCancelled] = useState(false);
  const inheritedCancelledRef = useRef(false);
  const [selectedInternalModel, setSelectedInternalModel] = useState<InternalModel | null>(null);
  const [modelLibraryOpen, setModelLibraryOpen] = useState(false);
  const [datasetLibraryOpen, setDatasetLibraryOpen] = useState(false);
  const [activityTrainerRunId, setActivityTrainerRunId] = useState("");
  const [activityTestdataRunId, setActivityTestdataRunId] = useState("");
  /** Optional research checkpoint epoch from a Scientific Research Mode trainer run. */
  const [researchEpoch, setResearchEpoch] = useState<number | null>(null);
  const [researchCriterion, setResearchCriterion] = useState<string | null>(null);
  /** Exclusive input path: library (pick + generate) vs local upload. */
  const [sourceMode, setSourceMode] = useState<SourceMode>("library");
  const [modelMetadata, setModelMetadata] = useState<ModelTrainingMetadata | null>(null);
  const [metadataLoading, setMetadataLoading] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [applyingTrainingParams, setApplyingTrainingParams] = useState(false);
  /** Pick a library model just to copy TP/SL/img — does not change the backtest model. */
  const [showParamsSourcePicker, setShowParamsSourcePicker] = useState(false);
  const [paramsSourceKey, setParamsSourceKey] = useState("");
  const [paramsSourceLabel, setParamsSourceLabel] = useState<string | null>(null);
  const [paramsSourceError, setParamsSourceError] = useState<string | null>(null);
  const [uploadedDataset, setUploadedDataset] = useState<UploadedDataset | null>(null);
  /** Tracks whether the active dataset came from a local ZIP upload (keeps the uploader chip). */
  const [datasetFromUpload, setDatasetFromUpload] = useState(false);
  const [datasets, setDatasets] = useState<DatasetListItem[]>([]);
  const [pickedDatasetId, setPickedDatasetId] = useState("");
  const [isTestDataModalOpen, setIsTestDataModalOpen] = useState(false);
  const [showTestDataBanner, setShowTestDataBanner] = useState(false);
  const [testDataBannerMessage, setTestDataBannerMessage] = useState("");
  const [testDataRunId, setTestDataRunId] = useState<string | null>(null);
  const [testDataStatus, setTestDataStatus] = useState<TestDataGeneratorStatusResponse | null>(null);
  const [testDataResult, setTestDataResult] = useState<TestDataGeneratorResultResponse | null>(null);
  const testDataShown = useSmoothProgress(testDataStatus?.progress ?? 0, {
    key: testDataRunId ?? undefined,
    done: !!testDataResult,
    active: !!testDataRunId && !testDataResult,
  });
  const [testDataError, setTestDataError] = useState<string | null>(null);

  const [config, setConfig] = useState<BacktesterConfig>({
    sampleSize: "all",
    confidenceThreshold: 0.5,
    tpPct: 2.0,
    slPct: 2.0,
    imgSize: 224,
    startingCapital: 10000,
    positionSizePct: 10.0,
    commissionPct: 0.1,
    slippagePct: 0.05,
    maxDrawdownPct: 20.0,
    thresholdMode: "validation",
    maxExposurePct: 100,
    maxConcurrentPositions: 10,
    positionPolicy: POSITION_POLICY_SINGLE,
    maxPositionsPerSymbol: null,
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const [datasetCapsState, setDatasetCapsState] = useState<
    | { status: "idle"; key: null; caps: null; error: null; errorStatus: null }
    | { status: "loading"; key: string; caps: null; error: null; errorStatus: null }
    | { status: "ready"; key: string; caps: BacktestDatasetCapabilities; error: null; errorStatus: null }
    | { status: "error"; key: string; caps: null; error: string; errorStatus: number | null }
  >({ status: "idle", key: null, caps: null, error: null, errorStatus: null });
  const capsRequestIdRef = useRef(0);
  const datasetsRef = useRef<DatasetListItem[]>(datasets);
  datasetsRef.current = datasets;
  const handledTestDataRunRef = useRef<string | null>(null);
  const [metadataRetryNonce, setMetadataRetryNonce] = useState(0);
  const [capsRetryNonce, setCapsRetryNonce] = useState(0);
  const [testDataAssignmentWarning, setTestDataAssignmentWarning] = useState<string | null>(null);
  const [experimentFolders, setExperimentFolders] = useState<ExperimentFolder[]>([]);
  const [overview, setOverview] = useState<ReviewOverviewResponse | null>(null);
  const reviewAnchorRef = useRef<HTMLDivElement>(null);
  const establishedModelRef = useRef(false);
  const establishedDatasetRef = useRef(false);
  const inheritedConfigRef = useRef(false);
  const inheritLoadedRef = useRef(false);
  const fromBacktestId = searchParams.get("fromBacktest");

  useEffect(() => {
    let live = true;
    reviewApi
      .listExperiments()
      .then((r) => {
        if (live) setExperimentFolders((r.experiments ?? []).filter((e) => !e.archived));
      })
      .catch(() => {
        /* best-effort experiment name resolution */
      });
    reviewApi
      .getOverview()
      .then((record) => {
        if (live) setOverview(record);
      })
      .catch(() => {
        /* membership is used only for unambiguous preselection */
      });
    return () => {
      live = false;
    };
  }, []);

  const experimentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of experimentFolders) map.set(f.id, f.name);
    return map;
  }, [experimentFolders]);

  const fieldClass = toolUI.field;

  const trainerRunsFromActivity = useMemo(
    () =>
      Object.values(runsById)
        .filter((r) => r.tool === "trainer" && r.status === "succeeded")
        .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
        .slice(0, 40),
    [runsById],
  );

  const modelNamesByRun = useMemo(() => {
    const out = new Map<string, string>();
    for (const m of internalModels) {
      const title = modelListLabel(m);
      if (m.training_run_id && title) out.set(m.training_run_id, title);
    }
    return out;
  }, [internalModels]);

  const testdataRunsFromActivity = useMemo(
    () =>
      Object.values(runsById)
        .filter((r) => r.tool === "testdata" && r.status === "succeeded")
        .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
        .slice(0, 40),
    [runsById],
  );

  const loadDatasets = useCallback(async () => {
    try {
      const { datasets: rows } = await datasetsApi.list();
      setDatasets(rows.filter((d) => !d.archived));
      setDatasetsReady(true);
    } catch {
      setDatasetsReady(true);
    }
  }, []);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  const syncDatasetQueryParam = useCallback(
    (nextDatasetId: string) => {
      setSearchParams(
        (prev) => {
          const cur = prev.get("datasetId") ?? "";
          if (cur === nextDatasetId) return prev;
          const next = new URLSearchParams(prev);
          if (nextDatasetId) next.set("datasetId", nextDatasetId);
          else next.delete("datasetId");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const applyDatasetSelection = useCallback(
    (
      datasetId: string,
      extras?: {
        total_images?: number;
        example_filenames?: string[];
        preserveTestDataBanner?: boolean;
      },
    ) => {
      // Replacing or clearing a dataset invalidates stale upload state and prior test-data run UI.
      // Never wipe datasetCaps directly without triggering the readiness effect; bump capsRetryNonce below
      // so even re-selecting the same dataset re-evaluates cleanly and never strands in a pending state.
      setError(null);
      if (!extras?.preserveTestDataBanner) {
        setTestDataRunId(null);
        setTestDataResult(null);
        setTestDataStatus(null);
        setTestDataError(null);
        setShowTestDataBanner(false);
        setTestDataAssignmentWarning(null);
        setActivityTestdataRunId("");
      }
      if (!datasetId) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setDatasetFromUpload(false);
        setConfig((prev) => ({ ...prev, datasetId: undefined }));
        syncDatasetQueryParam("");
        return;
      }
      const row = datasetsRef.current.find((d) => d.dataset_id === datasetId);
      setPickedDatasetId(datasetId);
      setDatasetFromUpload(false);
      setUploadedDataset({
        dataset_id: datasetId,
        extracted_path: `backend/datasets/${datasetId}/images`,
        summary: {
          total_images: extras?.total_images ?? row?.total_images ?? 0,
          label_distribution: {},
          example_filenames: extras?.example_filenames ?? row?.example_filenames ?? [],
        },
      });
      setConfig((prev) => ({ ...prev, datasetId }));
      setCapsRetryNonce((n) => n + 1);
      syncDatasetQueryParam(datasetId);
    },
    [syncDatasetQueryParam],
  );

  const applyDatasetAsTestSet = useCallback(
    (result: TestDataGeneratorResultResponse, preserveTestDataBanner = true) => {
      establishedDatasetRef.current = true;
      applyDatasetSelection(result.dataset_id, {
        total_images: result.summary?.total_images ?? 0,
        preserveTestDataBanner,
      });
      void loadDatasets();
    },
    [applyDatasetSelection, loadDatasets],
  );

  useEffect(() => {
    void useRunsStore.getState().mergeRunsFromBackendList(200);
  }, []);

  // Load model registry + deep-link modelRunId / modelId
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { models } = await internalModelsApi.list();
        if (cancelled) return;
        setInternalModels(candidatesLast(models.filter((m) => !m.archived)));
        setModelsReady(true);
        if (inheritedCancelledRef.current) return;
        const wantedRun = searchParams.get("modelRunId");
        // `model` is an experiment-maturity alias; prefer explicit modelId / modelRunId.
        const wantedModel = searchParams.get("modelId") || searchParams.get("model");
        if (wantedRun || wantedModel) establishedModelRef.current = true;
        const wantedResearchEpoch = searchParams.get("researchEpoch");
        const wantedResearchCriterion = searchParams.get("researchCriterion");
        if (wantedResearchEpoch && Number.isFinite(Number(wantedResearchEpoch))) {
          setResearchEpoch(Number(wantedResearchEpoch));
        }
        if (wantedResearchCriterion) {
          setResearchCriterion(wantedResearchCriterion);
        }
        if (wantedRun) {
          const match = models.find((m) => m.kind === "trained" && m.training_run_id === wantedRun);
          if (match) {
            setSourceMode("library");
            setSelectedInternalModel(match);
            setUploadedModel(null);
            setActivityTrainerRunId(wantedRun);
          } else {
            setSourceMode("library");
            setSelectedInternalModel({
              model_id: wantedRun,
              kind: "trained",
              training_run_id: wantedRun,
              name: `Trainer run ${wantedRun.slice(-8)}`,
              metadata_available: false,
            });
            setUploadedModel(null);
            setActivityTrainerRunId(wantedRun);
          }
        } else if (wantedModel) {
          const match = findInternalModel(models, wantedModel);
          if (match) {
            setSourceMode("library");
            setSelectedInternalModel(match);
            setUploadedModel(null);
          }
        }
      } catch (e) {
        console.warn("Failed to load internal model list:", e);
        setModelsError(e instanceof Error ? e.message : "Could not retrieve the selected model.");
        setModelsReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const deepLinkedDatasetRef = useRef<string | null>(null);
  // Deep-link datasetId once on initial arrival (never snaps back after user replaces dataset)
  useEffect(() => {
    const wanted = searchParams.get("datasetId");
    if (inheritedDatasetCancelled || !wanted || datasets.length === 0) return;
    establishedDatasetRef.current = true;
    if (deepLinkedDatasetRef.current === wanted) return;
    deepLinkedDatasetRef.current = wanted;
    if (pickedDatasetId !== wanted) {
      applyDatasetSelection(wanted);
    }
  }, [searchParams, datasets, pickedDatasetId, applyDatasetSelection, inheritedDatasetCancelled]);

  const inheritedStatusRef = useRef<BacktestStatusResponse | null>(null);
  useEffect(() => {
    if (!fromBacktestId) return;
    let cancelled = false;
    const applyInherited = (status: BacktestStatusResponse) => {
      const cfg = (status.config ?? {}) as Record<string, unknown>;
      const trainerRun = typeof cfg.trainer_run_id === "string" ? cfg.trainer_run_id : null;
      const modelId = typeof cfg.model_id === "string" ? cfg.model_id : null;
      const datasetId =
        (typeof cfg.dataset_id === "string" && cfg.dataset_id) || status.dataset_meta?.dataset_id || null;
      if (trainerRun || modelId) {
        establishedModelRef.current = true;
        const match = findInternalModel(internalModels, trainerRun || modelId);
        if (match) {
          setSourceMode("library");
          setSelectedInternalModel((cur) =>
            !cur || cur.metadata_available === false || cur.model_id === match.model_id || cur.training_run_id === match.training_run_id
              ? match
              : cur,
          );
          setUploadedModel(null);
        } else if (trainerRun && internalModels.length === 0) {
          setSourceMode("library");
          setSelectedInternalModel((cur) =>
            cur ?? {
              model_id: trainerRun,
              kind: "trained",
              training_run_id: trainerRun,
              name: `Trainer run ${trainerRun.slice(-8)}`,
              metadata_available: false,
            },
          );
          setUploadedModel(null);
        }
      }
      if (datasetId && datasets.some((d) => d.dataset_id === datasetId)) {
        establishedDatasetRef.current = true;
        if (pickedDatasetId !== datasetId) applyDatasetSelection(datasetId);
      }
      if (!inheritLoadedRef.current) {
        inheritLoadedRef.current = true;
        inheritedConfigRef.current = true;
        setConfig((prev) => ({
          ...prev,
          ...(typeof cfg.confidence_threshold === "number" ? { confidenceThreshold: cfg.confidence_threshold } : {}),
          ...(typeof cfg.tp_pct === "number" ? { tpPct: cfg.tp_pct } : {}),
          ...(typeof cfg.sl_pct === "number" ? { slPct: cfg.sl_pct } : {}),
          ...(typeof cfg.img_size === "number" ? { imgSize: cfg.img_size } : {}),
          ...(typeof cfg.starting_capital === "number" ? { startingCapital: cfg.starting_capital } : {}),
          ...(typeof cfg.position_size_pct === "number" ? { positionSizePct: cfg.position_size_pct } : {}),
          ...(typeof cfg.commission_pct === "number" ? { commissionPct: cfg.commission_pct } : {}),
          ...(typeof cfg.slippage_pct === "number" ? { slippagePct: cfg.slippage_pct } : {}),
          ...(typeof cfg.max_drawdown_pct === "number" ? { maxDrawdownPct: cfg.max_drawdown_pct } : {}),
          ...(cfg.threshold_mode === "fixed" || cfg.threshold_mode === "validation"
            ? { thresholdMode: cfg.threshold_mode }
            : {}),
          ...(typeof cfg.max_exposure_pct === "number" ? { maxExposurePct: cfg.max_exposure_pct } : {}),
          ...(typeof cfg.max_concurrent_positions === "number"
            ? { maxConcurrentPositions: cfg.max_concurrent_positions }
            : {}),
        }));
      }
    };
    if (inheritedStatusRef.current) {
      applyInherited(inheritedStatusRef.current);
      return;
    }
    void realtimeBacktesterApi
      .getStatus(fromBacktestId)
      .then((status) => {
        if (cancelled) return;
        inheritedStatusRef.current = status;
        applyInherited(status);
      })
      .catch(() => {
        inheritLoadedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [fromBacktestId, internalModels, datasets, pickedDatasetId, applyDatasetSelection]);

  useEffect(() => {
    if (fromBacktestId && !inheritLoadedRef.current) return;
    if (internalModels.length === 0 && datasets.length === 0) return;
    const overviewDatasets = overview?.datasets ?? [];
    const overviewModels = overview?.models ?? [];
    const currentDataset =
      datasets.find((d) => d.dataset_id === pickedDatasetId) ??
      datasets.find((d) => d.dataset_id === searchParams.get("datasetId")) ??
      null;
    const currentReviewDataset: ReviewDataset | undefined = currentDataset
      ? overviewDatasets.find((d) => d.dataset_id === currentDataset.dataset_id || d.id === currentDataset.dataset_id)
      : undefined;

    if (!establishedModelRef.current && !selectedInternalModel && !uploadedModel) {
      const relatedLineage = currentReviewDataset
        ? internalModels.filter((m) => datasetRelatedToModel(currentReviewDataset, m))
        : [];
      const experiment = experimentMemberModels(internalModels, overviewModels, experimentFolderId).filter((m) =>
        currentDataset ? modelCompatibleWithDataset(m, currentDataset) : true,
      );
      const library = currentDataset
        ? internalModels.filter((m) => modelCompatibleWithDataset(m, currentDataset))
        : [];
      const pick = pickBySelectionPriority({
        related: relatedLineage,
        experiment,
        library,
      });
      if (pick) {
        setSourceMode("library");
        setSelectedInternalModel(pick.item);
        setUploadedModel(null);
        establishedModelRef.current = true;
      }
    }

    if (!establishedDatasetRef.current && !pickedDatasetId && !uploadedDataset && selectedInternalModel) {
      const testDatasets = datasets.filter((d) => d.kind === "test" && !d.archived);
      const related = testDatasets.filter((d) => {
        const review = overviewDatasets.find((row) => row.dataset_id === d.dataset_id || row.id === d.dataset_id);
        return review ? datasetRelatedToModel(review, selectedInternalModel) : false;
      });
      const experiment = experimentMemberDatasets(testDatasets, experimentFolderId, "test").filter((d) =>
        modelCompatibleWithDataset(selectedInternalModel, d),
      );
      const library = testDatasets.filter((d) => modelCompatibleWithDataset(selectedInternalModel, d));
      const pick = pickBySelectionPriority({ related, experiment, library });
      if (pick) {
        establishedDatasetRef.current = true;
        applyDatasetSelection(pick.item.dataset_id);
      }
    }
  }, [
    fromBacktestId,
    internalModels,
    datasets,
    overview,
    experimentFolderId,
    pickedDatasetId,
    selectedInternalModel,
    uploadedModel,
    uploadedDataset,
    searchParams,
    applyDatasetSelection,
  ]);

  useEffect(() => {
    const q = searchParams.get("runId");
    if (!q) return;
    const run = runsById[q];
    if (run?.tool === "backtester") {
      // Redirect legacy ?runId= links directly to the canonical persistent run session.
      navigate(
        scopedPath(pilot, withExperimentDestination(`/tools/backtester/runs/${encodeURIComponent(q)}`, experimentFolderId)),
        { replace: true },
      );
      return;
    }
    if (run?.tool === "testdata") {
      setTestDataRunId(q);
      setActivityTestdataRunId(q);
    }
  }, [searchParams, runsById, navigate, pilot, experimentFolderId]);

const DEFAULT_MODEL_DERIVED_CONFIG = {
  confidenceThreshold: 0.5,
  tpPct: 2.0,
  slPct: 2.0,
  imgSize: 224,
  commissionPct: 0.1,
  slippagePct: 0.05,
} as const;

  const resetModelDerivedState = () => {
    setModelMetadata(null);
    setMetadataError(null);
    setParamsSourceKey("");
    setParamsSourceLabel(null);
    setParamsSourceError(null);
    setShowParamsSourcePicker(false);
    setResearchEpoch(null);
    setResearchCriterion(null);
    setTestDataRunId(null);
    setTestDataResult(null);
    setTestDataStatus(null);
    setTestDataError(null);
    setShowTestDataBanner(false);
    setTestDataAssignmentWarning(null);
    handledTestDataRunRef.current = null;
    setCapsRetryNonce((n) => n + 1);
  };

  const handleModelUploaded = (model: UploadedModel) => {
    establishedModelRef.current = true;
    resetModelDerivedState();
    setSourceMode("upload");
    setUploadedModel(model);
    setSelectedInternalModel(null);
    setActivityTrainerRunId("");
    setConfig((prev) => ({
      ...prev,
      ...DEFAULT_MODEL_DERIVED_CONFIG,
      modelId: model.model_id,
    }));
    setError(null);
  };

  const handleModelRemoved = () => {
    resetModelDerivedState();
    setUploadedModel(null);
    setConfig((prev) => ({
      ...prev,
      ...DEFAULT_MODEL_DERIVED_CONFIG,
      modelId: undefined,
    }));
  };

  const selectInternalModel = (model: InternalModel | null) => {
    // Immediately invalidate stale inherited metadata, derived config, and compatibility before resolving the new model.
    inheritedCancelledRef.current = true;
    setInheritedModelCancelled(true);
    establishedModelRef.current = true;
    inheritedConfigRef.current = false;
    resetModelDerivedState();
    setSelectedInternalModel(model);
    if (model) {
      setSourceMode("library");
      setUploadedModel(null);
      setConfig((prev) => ({
        ...prev,
        ...DEFAULT_MODEL_DERIVED_CONFIG,
        modelId: undefined,
      }));
      if (model.kind === "trained" && model.training_run_id) {
        setActivityTrainerRunId(model.training_run_id);
      } else if (model.kind === "trained") {
        setActivityTrainerRunId(model.model_id);
      } else {
        setActivityTrainerRunId("");
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (model.kind === "trained") {
            next.set("modelRunId", model.training_run_id || model.model_id);
            next.delete("modelId");
          } else {
            next.set("modelId", model.model_id);
            next.delete("modelRunId");
          }
          return next;
        },
        { replace: true },
      );
    } else {
      setActivityTrainerRunId("");
      setConfig((prev) => ({
        ...prev,
        ...DEFAULT_MODEL_DERIVED_CONFIG,
        modelId: undefined,
      }));
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("modelRunId");
          next.delete("modelId");
          return next;
        },
        { replace: true },
      );
    }
  };

  const switchSourceMode = (mode: SourceMode) => {
    if (mode === sourceMode) return;
    resetModelDerivedState();
    setSourceMode(mode);
    setError(null);
    if (mode === "library") {
      setUploadedModel(null);
      if (datasetFromUpload) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setDatasetFromUpload(false);
        setActivityTestdataRunId("");
        setConfig((prev) => ({
          ...prev,
          ...DEFAULT_MODEL_DERIVED_CONFIG,
          datasetId: undefined,
          modelId: undefined,
        }));
      } else {
        setConfig((prev) => ({
          ...prev,
          ...DEFAULT_MODEL_DERIVED_CONFIG,
          modelId: undefined,
        }));
      }
    } else {
      setSelectedInternalModel(null);
      setActivityTrainerRunId("");
      if (!datasetFromUpload) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setActivityTestdataRunId("");
        setConfig((prev) => ({
          ...prev,
          ...DEFAULT_MODEL_DERIVED_CONFIG,
          datasetId: undefined,
        }));
      } else {
        setConfig((prev) => ({
          ...prev,
          ...DEFAULT_MODEL_DERIVED_CONFIG,
        }));
      }
    }
  };

  const resolveMetadataForKey = useCallback(async (key: string): Promise<ModelTrainingMetadata | null> => {
    if (!key) return null;
    if (key.startsWith("trainer:")) {
      return getTrainerModelMetadata(key.slice("trainer:".length));
    }
    if (key.startsWith("uploaded:")) {
      return getUploadedModelMetadata(key.slice("uploaded:".length));
    }
    if (key === "active-uploaded" && uploadedModel?.model_id) {
      return getUploadedModelMetadata(uploadedModel.model_id);
    }
    if (key === "active-library" && selectedInternalModel) {
      if (selectedInternalModel.kind === "trained") {
        return getTrainerModelMetadata(
          selectedInternalModel.training_run_id || selectedInternalModel.model_id,
        );
      }
      return getUploadedModelMetadata(selectedInternalModel.model_id);
    }
    return null;
  }, [uploadedModel, selectedInternalModel]);

  const resolveModelMetadata = useCallback(async (): Promise<ModelTrainingMetadata | null> => {
    if (selectedInternalModel?.kind === "trained") {
      const runId = selectedInternalModel.training_run_id || selectedInternalModel.model_id;
      return getTrainerModelMetadata(runId);
    }
    if (selectedInternalModel?.kind === "uploaded") {
      return getUploadedModelMetadata(selectedInternalModel.model_id);
    }
    if (uploadedModel?.model_id) {
      return getUploadedModelMetadata(uploadedModel.model_id);
    }
    return null;
  }, [selectedInternalModel, uploadedModel]);

  useEffect(() => {
    let cancelled = false;
    const hasTarget = Boolean(selectedInternalModel || uploadedModel);
    if (!hasTarget) {
      setModelMetadata(null);
      setMetadataError(null);
      return;
    }
    setMetadataLoading(true);
    setMetadataError(null);
    void (async () => {
      try {
        const meta = await resolveModelMetadata();
        if (cancelled) return;
        setModelMetadata(meta);
        if (!meta) {
          setMetadataError("No training metadata found for this model.");
        } else if (sourceMode === "library" && selectedInternalModel?.kind === "trained" && !inheritedConfigRef.current) {
          // Prepopulate compatible execution settings from training/research identity; user can still edit.
          applyMetaToConfig(meta);
        }
      } catch (e) {
        if (cancelled) return;
        setModelMetadata(null);
        setMetadataError(e instanceof Error ? e.message : "Could not load training metadata");
      } finally {
        if (!cancelled) setMetadataLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedInternalModel, uploadedModel, resolveModelMetadata, sourceMode, metadataRetryNonce]);

  const applyMetaToConfig = (meta: ModelTrainingMetadata) => {
    setModelMetadata(meta);
    setConfig((prev) => ({
      ...prev,
      ...(meta.takeProfitFraction != null ? { tpPct: meta.takeProfitFraction * 100 } : {}),
      ...(meta.stopLossFraction != null ? { slPct: meta.stopLossFraction * 100 } : {}),
      ...(meta.imageDimension != null ? { imgSize: meta.imageDimension } : {}),
      ...(meta.prediction_threshold != null ? { confidenceThreshold: meta.prediction_threshold } : {}),
      ...(meta.economic_costs?.commission_pct != null ? { commissionPct: meta.economic_costs.commission_pct } : {}),
      ...(meta.economic_costs?.slippage_pct != null ? { slippagePct: meta.economic_costs.slippage_pct } : {}),
      ...(meta.execution?.starting_capital != null ? { startingCapital: meta.execution.starting_capital } : {}),
      ...(meta.execution?.position_size_pct != null ? { positionSizePct: meta.execution.position_size_pct } : {}),
      ...(meta.execution?.max_exposure_pct != null ? { maxExposurePct: meta.execution.max_exposure_pct } : {}),
      ...(meta.execution?.max_concurrent_positions != null
        ? { maxConcurrentPositions: meta.execution.max_concurrent_positions }
        : {}),
    }));
  };

  // After upload: if filename matched a Convolve training name, take over TP/SL/img automatically.
  useEffect(() => {
    if (!uploadedModel?.metadata_matched || !uploadedModel.matched_training_run_id) return;
    const runId = uploadedModel.matched_training_run_id;
    const label =
      uploadedModel.matched_model_name ||
      uploadedModel.original_filename ||
      runId;
    setParamsSourceKey(`trainer:${runId}`);
    setParamsSourceLabel(label);
    setShowParamsSourcePicker(false);
    setParamsSourceError(null);

    const embedded = uploadedModel.matched_metadata as ModelTrainingMetadata | null | undefined;
    if (
      embedded &&
      (embedded.takeProfitFraction != null ||
        embedded.stopLossFraction != null ||
        embedded.imageDimension != null)
    ) {
      applyMetaToConfig(embedded);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const meta = await getTrainerModelMetadata(runId);
        if (!cancelled) applyMetaToConfig(meta);
      } catch {
        /* user can still pick manually */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only re-run when the uploaded model id / match changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadedModel?.model_id, uploadedModel?.matched_training_run_id]);

  const labelForParamsSourceKey = (key: string): string => {
    if (key === "active-uploaded" && uploadedModel) {
      return uploadedModel.original_filename || uploadedModel.model_id;
    }
    if (key === "active-library" && selectedInternalModel) {
      return modelListLabel(selectedInternalModel);
    }
    if (key.startsWith("trainer:")) {
      const id = key.slice("trainer:".length);
      const m = internalModels.find((x) => x.kind === "trained" && (x.training_run_id === id || x.model_id === id));
      return m ? modelListLabel(m) : `Trainer · ${id.slice(-8)}`;
    }
    if (key.startsWith("uploaded:")) {
      const id = key.slice("uploaded:".length);
      const m = internalModels.find((x) => x.kind === "uploaded" && x.model_id === id);
      return m ? modelListLabel(m) : `Uploaded · ${id.slice(-8)}`;
    }
    return key;
  };

  /** Open picker — upload path especially needs to look up a reference model. */
  const openTrainingParamsPicker = () => {
    setParamsSourceError(null);
    setShowParamsSourcePicker(true);
    // Prefer a sensible default selection
    if (!paramsSourceKey) {
      if (sourceMode === "library" && selectedInternalModel) {
        setParamsSourceKey("active-library");
      } else if (uploadedModel) {
        setParamsSourceKey("active-uploaded");
      } else if (internalModels[0]) {
        const m = internalModels[0];
        setParamsSourceKey(
          m.kind === "trained"
            ? `trainer:${m.training_run_id || m.model_id}`
            : `uploaded:${m.model_id}`,
        );
      }
    }
  };

  const applyTrainingParamsFromPicker = async () => {
    if (!paramsSourceKey) {
      setParamsSourceError("Pick the model whose training settings you want to copy.");
      return;
    }
    setApplyingTrainingParams(true);
    setParamsSourceError(null);
    setError(null);
    try {
      const meta = await resolveMetadataForKey(paramsSourceKey);
      if (!meta) {
        setParamsSourceError("No training metadata found for that model.");
        return;
      }
      if (
        meta.takeProfitFraction == null &&
        meta.stopLossFraction == null &&
        meta.imageDimension == null
      ) {
        setParamsSourceError("That model has metadata, but no TP / SL / image size to copy.");
        return;
      }
      applyMetaToConfig(meta);
      setParamsSourceLabel(labelForParamsSourceKey(paramsSourceKey));
      setShowParamsSourcePicker(false);
    } catch (e) {
      setParamsSourceError(e instanceof Error ? e.message : "Failed to load training parameters");
    } finally {
      setApplyingTrainingParams(false);
    }
  };
  const handleInternalModelSelected = (value: string) => {
    if (!value) {
      selectInternalModel(null);
      return;
    }
    const model = internalModels.find((m) => `${m.kind}:${m.model_id}` === value) ?? null;
    selectInternalModel(model);
  };

  const handleActivityTrainerPicked = (runId: string) => {
    setActivityTrainerRunId(runId);
    if (!runId) return;
    const match = internalModels.find((m) => m.kind === "trained" && m.training_run_id === runId);
    if (match) {
      selectInternalModel(match);
    } else {
      selectInternalModel({
        model_id: runId,
        kind: "trained",
        training_run_id: runId,
        name: `Trainer run ${runId.slice(-8)}`,
        metadata_available: false,
      });
    }
  };

  const handleDatasetUploaded = (dataset: UploadedDataset) => {
    setSourceMode("upload");
    setUploadedDataset(dataset);
    setPickedDatasetId(dataset.dataset_id);
    setDatasetFromUpload(true);
    setActivityTestdataRunId("");
    setConfig((prev) => ({ ...prev, datasetId: dataset.dataset_id }));
    setCapsRetryNonce((n) => n + 1);
    setError(null);
    void loadDatasets();
  };

  const handleDatasetRemoved = () => {
    establishedDatasetRef.current = true;
    setInheritedDatasetCancelled(true);
    setUploadedDataset(null);
    setPickedDatasetId("");
    setDatasetFromUpload(false);
    setActivityTestdataRunId("");
    setConfig((prev) => ({ ...prev, datasetId: undefined }));
  };
  const handleDatasetPicked = (datasetId: string) => {
    establishedDatasetRef.current = true;
    setInheritedDatasetCancelled(true);
    setActivityTestdataRunId("");
    applyDatasetSelection(datasetId);
  };

  const handleActivityTestdataPicked = async (runId: string) => {
    setActivityTestdataRunId(runId);
    if (!runId) return;
    setTestDataRunId(runId);
    setTestDataError(null);
    setTestDataResult(null);
    try {
      const result = await testDataGeneratorApi.getResult(runId);
      setTestDataResult(result);
      applyDatasetAsTestSet(result);
    } catch {
      // Fall back to polling if result isn't ready yet
      setTestDataBannerMessage("Loading test dataset from activity…");
      setShowTestDataBanner(true);
    }
  };

  const handleTestDataGenerationStarted = (
    runId: string,
    meta?: { experimentAssignment?: ExperimentAssignmentOutcome | null },
  ) => {
    setTestDataRunId(runId);
    setTestDataResult(null);
    setTestDataStatus(null);
    setTestDataError(null);
    setTestDataAssignmentWarning(
      meta?.experimentAssignment?.status === "failed"
        ? meta.experimentAssignment.message ||
          "Test dataset generation started, but experiment folder linking failed. You can link it after completion."
        : null,
    );
    setTestDataBannerMessage("Generating test dataset…");
    setShowTestDataBanner(true);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("runId", runId);
        return next;
      },
      { replace: true },
    );
  };

  const handleContinueWithGeneratedDataset = useCallback(() => {
    if (!testDataResult) return;
    applyDatasetSelection(testDataResult.dataset_id, {
      total_images: testDataResult.summary?.total_images ?? 0,
      preserveTestDataBanner: false,
    });
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("runId");
        next.set("datasetId", testDataResult.dataset_id);
        return next;
      },
      { replace: true },
    );
    void loadDatasets();
    requestAnimationFrame(() => {
      reviewAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }, [testDataResult, applyDatasetSelection, setSearchParams, loadDatasets]);

  useEffect(() => {
    if (!testDataRunId) return;
    if (handledTestDataRunRef.current === testDataRunId) return;

    let isActive = true;
    let interval: ReturnType<typeof setInterval> | null = null;
    const pollTestData = async () => {
      try {
        const status = await testDataGeneratorApi.getStatus(testDataRunId);
        if (!isActive) return;
        setTestDataStatus(status);
        useRunsStore.getState().updateRun(testDataRunId, {
          status: status.status,
          progress: status.progress,
          stage: status.stage || "running",
          message: status.message || "Running",
        });

        if (status.status === "succeeded") {
          handledTestDataRunRef.current = testDataRunId;
          if (interval) clearInterval(interval);
          const result = await testDataGeneratorApi.getResult(testDataRunId);
          if (!isActive) return;
          setTestDataResult(result);
          if (result.experiment_assignment?.status === "failed") {
            setTestDataAssignmentWarning(
              result.experiment_assignment.message ||
                "Test dataset was generated, but could not be linked to the experiment folder automatically.",
            );
          }
          applyDatasetAsTestSet(result, true);
          if (user?.id) void refreshOverview(user.id);
          setShowTestDataBanner(false);
        } else if (status.status === "failed") {
          handledTestDataRunRef.current = testDataRunId;
          setTestDataError(status.message || "Test data generation failed");
          setShowTestDataBanner(false);
          if (interval) clearInterval(interval);
        }
      } catch (err) {
        if (!isActive) return;
        setTestDataError(err instanceof Error ? err.message : "Failed to get test data status");
        setShowTestDataBanner(false);
        if (interval) clearInterval(interval);
      }
    };

    pollTestData();
    interval = setInterval(pollTestData, 1500);

    return () => {
      isActive = false;
      if (interval) clearInterval(interval);
    };
  }, [testDataRunId, applyDatasetAsTestSet, user?.id]);

  const testFolders = datasets.filter((d) => d.kind === "test");
  const otherFolders = datasets.filter((d) => d.kind !== "test");
  const hasModel =
    sourceMode === "library" ? Boolean(selectedInternalModel) : Boolean(uploadedModel);
  const hasDataset = Boolean(uploadedDataset);
  const datasetIdForCaps = uploadedDataset?.dataset_id ?? null;

  const resolvedModel = useMemo(
    () =>
      resolveModelRequirements({
        model: sourceMode === "library" ? selectedInternalModel : null,
        metadata: modelMetadata,
        localFileName: sourceMode === "upload" ? uploadedModel?.original_filename ?? null : null,
      }),
    [sourceMode, selectedInternalModel, modelMetadata, uploadedModel],
  );

  const activeModelRef = useMemo(() => {
    if (sourceMode === "library" && selectedInternalModel) {
      if (selectedInternalModel.kind === "trained") {
        return { trainer_run_id: selectedInternalModel.training_run_id || selectedInternalModel.model_id };
      }
      return { model_id: selectedInternalModel.model_id };
    }
    if (sourceMode === "upload" && uploadedModel?.model_id) {
      return { model_id: uploadedModel.model_id };
    }
    return undefined;
  }, [sourceMode, selectedInternalModel, uploadedModel]);

  const activeModelRefKey = activeModelRef?.trainer_run_id
    ? `tr:${activeModelRef.trainer_run_id}`
    : activeModelRef?.model_id
      ? `m:${activeModelRef.model_id}`
      : "";

  const currentCapsKey = datasetIdForCaps ? `${datasetIdForCaps}::${activeModelRefKey}` : null;

  useEffect(() => {
    const reqId = ++capsRequestIdRef.current;
    if (!datasetIdForCaps || !currentCapsKey) {
      setDatasetCapsState({ status: "idle", key: null, caps: null, error: null, errorStatus: null });
      return;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);

    setDatasetCapsState({ status: "loading", key: currentCapsKey, caps: null, error: null, errorStatus: null });

    realtimeBacktesterApi
      .getDatasetCapabilities(datasetIdForCaps, activeModelRef, { signal: controller.signal })
      .then((c) => {
        window.clearTimeout(timeoutId);
        if (capsRequestIdRef.current !== reqId || controller.signal.aborted) return;
        if (!c || (c.engine !== "v1" && c.engine !== "v2")) {
          setDatasetCapsState({
            status: "error",
            key: currentCapsKey,
            caps: null,
            error: "Unexpected dataset readiness response from server.",
            errorStatus: null,
          });
          return;
        }
        setDatasetCapsState({ status: "ready", key: currentCapsKey, caps: c, error: null, errorStatus: null });
      })
      .catch((e) => {
        window.clearTimeout(timeoutId);
        if (capsRequestIdRef.current !== reqId) return;
        if (timedOut) {
          setDatasetCapsState({
            status: "error",
            key: currentCapsKey,
            caps: null,
            error: "Dataset readiness check timed out.",
            errorStatus: null,
          });
          return;
        }
        if (controller.signal.aborted) return;
        const status = e instanceof ApiError ? e.status : null;
        const message = e instanceof Error ? e.message : "Could not read dataset capabilities";
        setDatasetCapsState({
          status: "error",
          key: currentCapsKey,
          caps: null,
          error: message,
          errorStatus: status,
        });
      });

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetIdForCaps, activeModelRefKey, currentCapsKey, capsRetryNonce]);

  const capsMatchesSelection = Boolean(currentCapsKey && datasetCapsState.key === currentCapsKey);
  const datasetCaps = capsMatchesSelection && datasetCapsState.status === "ready" ? datasetCapsState.caps : null;
  const datasetCapsLoading = Boolean(currentCapsKey && (!capsMatchesSelection || datasetCapsState.status === "loading"));
  const datasetCapsError = capsMatchesSelection && datasetCapsState.status === "error" ? datasetCapsState.error : null;
  const datasetCapsErrorStatus = capsMatchesSelection && datasetCapsState.status === "error" ? datasetCapsState.errorStatus : null;

  const pickedDataset = datasets.find((d) => d.dataset_id === pickedDatasetId);

  const structuredCompat = useMemo(() => {
    if (!hasDataset) return null;
    if (datasetCaps?.compatibility) {
      return fromBackendCompatibility(datasetCaps.compatibility);
    }
    const cc = datasetCaps?.chart_contract;
    const ld = datasetCaps?.label_definition;
    return evaluateModelDatasetCompatibility(resolvedModel, {
      datasetId: uploadedDataset?.dataset_id ?? pickedDataset?.dataset_id ?? null,
      kind: pickedDataset?.kind ?? cc?.kind ?? null,
      symbols: pickedDataset?.symbols ?? cc?.symbols ?? null,
      timeframe: pickedDataset?.timeframe ?? ld?.timeframe ?? cc?.timeframe ?? null,
      useCandles: pickedDataset?.use_candles ?? cc?.use_candles ?? null,
      timespanUnit: pickedDataset?.timespan_unit ?? cc?.timespan_unit ?? null,
      timespanCount: pickedDataset?.timespan_count ?? cc?.timespan_count ?? null,
      imageDimension: pickedDataset?.image_dimension ?? cc?.image_dimension ?? null,
      useSma: pickedDataset?.use_sma ?? cc?.use_sma ?? null,
      smaLength: pickedDataset?.sma_length ?? cc?.sma_length ?? null,
      takeProfitFraction: ld?.tp_frac ?? pickedDataset?.take_profit_fraction ?? cc?.take_profit_fraction ?? null,
      stopLossFraction: ld?.sl_frac ?? pickedDataset?.stop_loss_fraction ?? cc?.stop_loss_fraction ?? null,
      horizonBars: ld?.horizon_bars ?? pickedDataset?.horizon_bars ?? cc?.horizon_bars ?? null,
      periodStart: pickedDataset?.period_start ?? cc?.period_start ?? null,
      periodEnd: pickedDataset?.period_end ?? cc?.period_end ?? null,
      priceAdjustment: datasetCaps?.price_adjustment ?? pickedDataset?.price_adjustment ?? cc?.price_adjustment ?? null,
    });
  }, [hasDataset, datasetCaps, resolvedModel, uploadedDataset, pickedDataset]);

  const isV2 = datasetCaps?.engine === "v2";
  const showV2PortfolioControls = !datasetCaps || isV2;
  const labelDef = datasetCaps?.label_definition ?? null;

  const marketDataMissing = datasetCaps?.market_data_missing ?? [];
  const hardIncompatible = structuredCompat?.status === "incompatible";
  const capsUnsupported = marketDataMissing.length > 0;
  const capsFatalError =
    datasetCapsError != null &&
    datasetCapsErrorStatus != null &&
    datasetCapsErrorStatus >= 400 &&
    datasetCapsErrorStatus < 500;
  const validationPrereq = modelMetadata?.validation_threshold_prerequisites;
  const validationThresholdBlocked =
    Boolean(isV2) &&
    config.thresholdMode === "validation" &&
    selectedInternalModel?.kind === "trained" &&
    (metadataLoading ||
      Boolean(metadataError) ||
      validationPrereq?.ready === false ||
      (modelMetadata?.validation_dataset_id != null &&
        pickedDatasetId !== "" &&
        modelMetadata.validation_dataset_id === pickedDatasetId));
  const validationThresholdReason =
    metadataLoading && config.thresholdMode === "validation"
      ? "Checking the original validation dataset for threshold selection…"
      : modelMetadata?.validation_dataset_id && pickedDatasetId === modelMetadata.validation_dataset_id
        ? "The independent test dataset cannot be used for validation threshold selection."
        : metadataError && config.thresholdMode === "validation"
        ? "Training metadata could not be loaded, so the original validation threshold cannot be prepared."
        : validationPrereq?.ready === false
          ? `Validation threshold unavailable: ${validationPrereq.reason || "original validation prerequisites are missing"}`
          : null;
  const canRun =
    hasModel &&
    hasDataset &&
    !isSubmitting &&
    !datasetCapsLoading &&
    !hardIncompatible &&
    !capsUnsupported &&
    !capsFatalError &&
    !validationThresholdBlocked &&
    (!datasetIdForCaps || datasetCaps != null || datasetCapsError != null);

  const pricingParams = useMemo(
    () => ({
      dataset_images: uploadedDataset?.summary?.total_images ?? null,
      sample_size: config.sampleSize,
      engine: isV2 ? "v2" : "v1",
    }),
    [uploadedDataset, config.sampleSize, isV2],
  );

  const submitBacktest = async (forceFreshOperation = false) => {
    if (submitInFlightRef.current) return;
    if (sourceMode === "library" && !selectedInternalModel) {
      setError("Pick a model from the library (or switch to Upload)");
      return;
    }
    if (sourceMode === "upload" && !uploadedModel) {
      setError("Upload a .keras model (or switch to Library)");
      return;
    }

    if (!uploadedDataset) {
      setError(
        sourceMode === "library"
          ? "Generate or pick a test dataset for this model"
          : "Upload a test dataset ZIP",
      );
      return;
    }

    if (validationThresholdBlocked) {
      setError(validationThresholdReason || "Validation threshold prerequisites are missing.");
      return;
    }

    const datasetPath = `backend/datasets/${uploadedDataset.dataset_id}/images`;

    let modelRef: {
      trainer_run_id?: string;
      model_id?: string;
      research_epoch?: number;
      research_criterion?: string;
    };
    if (selectedInternalModel?.kind === "trained") {
      modelRef = {
        trainer_run_id: selectedInternalModel.training_run_id || selectedInternalModel.model_id,
      };
      if (researchEpoch != null) {
        modelRef.research_epoch = researchEpoch;
        if (researchCriterion) modelRef.research_criterion = researchCriterion;
      }
    } else if (selectedInternalModel) {
      modelRef = { model_id: selectedInternalModel.model_id };
    } else {
      modelRef = { model_id: uploadedModel!.model_id };
    }

    const common = {
      ...modelRef,
      dataset_path: datasetPath,
      sample_size: config.sampleSize,
      confidence_threshold: config.confidenceThreshold,
      img_size: config.imgSize,
      starting_capital: config.startingCapital,
      position_size_pct: config.positionSizePct,
      commission_pct: config.commissionPct,
      slippage_pct: config.slippagePct,
      max_drawdown_pct: config.maxDrawdownPct,
    };
    // v2 exits come from the dataset's stored label definition, so TP/SL are not sent.
    const requestData: BacktestRunRequest = isV2
      ? {
          ...common,
          engine: "v2",
          threshold_mode: config.thresholdMode,
          max_exposure_pct: config.maxExposurePct,
          max_concurrent_positions: config.maxConcurrentPositions,
          position_policy: config.positionPolicy,
          max_positions_per_symbol:
            config.positionPolicy === POSITION_POLICY_MULTIPLE && config.maxPositionsPerSymbol != null
              ? config.maxPositionsPerSymbol
              : null,
          experiment_folder_id: experimentFolderId || undefined,
        }
      : {
          ...common,
          engine: datasetCaps ? "v1" : "auto",
          tp_pct: config.tpPct,
          sl_pct: config.slPct,
          experiment_folder_id: experimentFolderId || undefined,
        };

    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setOperationConflict(null);
    try {
      if (
        !(await confirmRun("backtester", pricingParams, {
          payload: requestData as unknown as Record<string, unknown>,
          forceFreshOperation,
        }))
      ) {
        return;
      }

      setError(null);

      const response = await realtimeBacktesterApi.startRun(requestData);
      const runId = response.run_id;
      const assignment = response.experiment_assignment;
      const resolvedExpId = assignment?.experiment_folder_id || experimentFolderId || null;
      if (assignment?.status === "failed" && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(`convolve:assignment:${runId}`, JSON.stringify(assignment));
        } catch {
          /* ignore */
        }
      }
      const dest = scopedPath(
        pilot,
        withExperimentDestination(`/tools/backtester/runs/${runId}`, resolvedExpId),
      );
      rememberRunExperimentOrigin(runId, resolvedExpId);
      resolveRunStartAccepted("backtester", runId, dest);
      chargeRunCredits("backtester");

      registerRun({
        id: runId,
        tool: "backtester",
        status: "queued",
        progress: 0,
        stage: "queued",
        message: "Accepted and queued for execution",
        route: dest,
      });

      navigate(dest);
    } catch (err) {
      const dupId = duplicateSubmissionRunId(err);
      if (isDuplicateSubmission(err) && dupId) {
        const dest = scopedPath(
          pilot,
          withExperimentDestination(`/tools/backtester/runs/${dupId}`, experimentFolderId),
        );
        rememberRunExperimentOrigin(dupId, experimentFolderId);
        resolveRunStartAccepted("backtester", dupId, dest);
        chargeRunCredits("backtester");
        registerRun({
          id: dupId,
          tool: "backtester",
          status: "running",
          progress: 0,
          stage: "preparing",
          message: "Reconnecting to accepted backtest",
          route: dest,
        });
        navigate(dest);
        return;
      }
      if (isOperationPayloadMismatch(err)) {
        const conflict = operationConflictFromError(err);
        resolveRunStartConflict("backtester", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        return;
      }
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        resolveRunStartRejected("backtester");
      }
      console.error("Failed to start backtester:", err);
      setError(err instanceof Error ? err.message : "Failed to start backtest");
    } finally {
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitBacktest(false);
  };

  const modelSelectValue = selectedInternalModel
    ? `${selectedInternalModel.kind}:${selectedInternalModel.model_id}`
    : "";

  const activeDatasetName = useMemo(() => {
    if (pickedDataset) {
      return datasetName({
        id: pickedDataset.dataset_id,
        dataset_id: pickedDataset.dataset_id,
        name: pickedDataset.name,
        display_name: pickedDataset.display_name,
        auto_name: pickedDataset.auto_name,
        kind: pickedDataset.kind,
        source: pickedDataset.kind === "test" ? "testdata" : "generator",
        symbols: pickedDataset.symbols,
        timeframe: pickedDataset.timeframe,
        take_profit_fraction: pickedDataset.take_profit_fraction,
        stop_loss_fraction: pickedDataset.stop_loss_fraction,
        horizon_bars: pickedDataset.horizon_bars,
      }).title;
    }
    if (testDataResult?.dataset_id && testDataResult.dataset_id === uploadedDataset?.dataset_id) {
      return testDataResult.dataset_name || "Generated test set";
    }
    return uploadedDataset?.dataset_id || "";
  }, [pickedDataset, testDataResult, uploadedDataset]);

  const activeDatasetExperiments = useMemo(() => {
    const ids = new Set<string>(pickedDataset?.experiment_ids ?? []);
    if (ids.size === 0 && experimentFolderId && testDataResult?.dataset_id === pickedDatasetId) {
      ids.add(experimentFolderId);
    }
    return Array.from(ids)
      .map((id) => experimentNameById.get(id))
      .filter((n): n is string => Boolean(n));
  }, [pickedDataset, experimentFolderId, testDataResult, pickedDatasetId, experimentNameById]);

  const activeModelName = resolvedModel?.displayName ||
    (selectedInternalModel
      ? modelListLabel(selectedInternalModel)
      : uploadedModel
        ? uploadedModel.original_filename || uploadedModel.model_id
        : "");
  const testDataBusy = Boolean(testDataRunId && !testDataResult && !testDataError);
  const pct = (n: number) => `${Number(n.toFixed(3))}%`;

  const compatibilityCheckItem: CheckItem = !hasDataset
    ? { label: "Compatibility", state: "pending", value: "Checked after test data" }
    : datasetCapsLoading
      ? { label: "Compatibility", state: "pending", value: "Checking with server…" }
      : structuredCompat?.status === "incompatible"
        ? {
            label: "Compatibility",
            state: "bad",
            value: "Incompatible with model",
            detail: structuredCompat.hardMismatches.map((m) => m.detail).join("; "),
          }
        : structuredCompat?.status === "compatible"
          ? {
              label: "Compatibility",
              state: structuredCompat.methodologicalNotes.some((n) => n.severity === "warning") ? "warn" : "ok",
              value: structuredCompat.methodologicalNotes.some((n) => n.severity === "warning")
                ? "Compatible (review methodological notes)"
                : "Compatible",
              detail: structuredCompat.methodologicalNotes.map((n) => n.detail).join(" ") || undefined,
            }
          : {
              label: "Compatibility",
              state: "info",
              value: "Insufficient metadata to verify",
              detail: structuredCompat?.summary,
            };

  const readiness: CheckItem[] = [
    {
      label: "Model",
      state: hasModel ? (metadataError ? "warn" : "ok") : "pending",
      value: hasModel
        ? researchEpoch != null
          ? `${activeModelName} · research epoch ${researchEpoch}`
          : activeModelName
        : "Not selected",
      detail: hasModel
        ? researchEpoch != null
          ? `Research checkpoint epoch ${researchEpoch}${researchCriterion ? ` (${researchCriterion})` : ""} — materialised from the parent training trajectory; independent test results must not feed back into validation selection.`
          : metadataLoading
            ? "Loading training metadata…"
            : metadataError
              ? metadataError
              : resolvedModel?.source === "recorded"
                ? "Model requirements recorded"
                : resolvedModel?.source === "partial"
                  ? `Partial metadata (missing: ${resolvedModel.missingCriticalFields.join(", ")})`
                  : "Manual configuration required (no recorded training metadata)"
        : undefined,
    },
    {
      label: "Test data",
      state: !hasDataset ? "pending" : pickedDataset?.kind === "training" ? "warn" : "ok",
      value: hasDataset
        ? `${activeDatasetName}${uploadedDataset?.summary.total_images ? ` · ${uploadedDataset.summary.total_images.toLocaleString("en-US")} charts` : ""}`
        : "Not selected",
      detail:
        pickedDataset?.kind === "training"
          ? "Training dataset: not an independent test if the model was trained on it."
          : undefined,
    },
    compatibilityCheckItem,
    {
      label: "Engine",
      state: !datasetIdForCaps
        ? "pending"
        : datasetCapsLoading
          ? "pending"
          : datasetCapsError
            ? capsFatalError
              ? "bad"
              : "warn"
            : capsUnsupported
              ? "bad"
              : isV2
                ? "ok"
                : "warn",
      value: !datasetIdForCaps
        ? "Checked after test data"
        : datasetCapsLoading
          ? "Checking dataset…"
          : datasetCapsError
            ? capsFatalError
              ? "Unavailable"
              : "Check failed (server decides at start)"
            : capsUnsupported
              ? "Cannot be backtested"
              : isV2
                ? "Price-based simulation (v2)"
                : "Legacy label-payoff estimate",
      detail:
        datasetCapsError
          ? datasetCapsError
          : datasetCaps && capsUnsupported
            ? datasetCaps.reason
            : datasetCaps && !isV2
              ? "Not a price-based trading simulation."
              : undefined,
    },
    {
      label: "Threshold",
      state: isV2
        ? config.thresholdMode === "validation"
          ? validationThresholdBlocked
            ? "bad"
            : "ok"
          : "warn"
        : "info",
      value: isV2
        ? config.thresholdMode === "validation"
          ? validationPrereq?.reused
            ? "Reused recorded validation-locked threshold"
            : "Selected on the original validation data"
          : `Fixed ${config.confidenceThreshold} (exploratory)`
        : `Fixed ${config.confidenceThreshold}`,
      detail:
        isV2 && config.thresholdMode === "validation"
          ? validationThresholdReason || "Locked on the model's recorded validation images before the test set is scored."
          : undefined,
    },
    {
      label: "Exits",
      state: "info",
      value: isV2
        ? labelDef?.tp_frac != null && labelDef?.sl_frac != null
          ? `TP ${pct(labelDef.tp_frac * 100)} · SL ${pct(labelDef.sl_frac * 100)} (from dataset)`
          : "From the dataset's label definition"
        : `TP ${pct(config.tpPct)} · SL ${pct(config.slPct)}`,
    },
    {
      label: "Costs",
      state: config.commissionPct + config.slippagePct > 0 ? "ok" : "warn",
      value: `${pct(config.commissionPct)} commission · ${pct(config.slippagePct)} slippage`,
      detail: config.commissionPct + config.slippagePct > 0 ? undefined : "No trading costs: results will look better than live trading.",
    },
    {
      label: "Capital",
      state: "info",
      value: `${config.startingCapital.toLocaleString()} · ${pct(config.positionSizePct)} per trade · stop at ${pct(config.maxDrawdownPct)} drawdown`,
      detail: showV2PortfolioControls
        ? `Max ${config.maxConcurrentPositions} open lots · ${pct(config.maxExposurePct)} exposure cap`
        : undefined,
    },
    ...(showV2PortfolioControls
      ? [
          {
            label: "Position policy",
            state: "ok" as const,
            value: positionPolicyLabel(config.positionPolicy),
            detail:
              config.positionPolicy === POSITION_POLICY_MULTIPLE && config.maxPositionsPerSymbol != null
                ? `Up to ${config.maxPositionsPerSymbol} concurrent lots per asset (global cap ${config.maxConcurrentPositions})`
                : config.positionPolicy === POSITION_POLICY_MULTIPLE
                  ? `Independent simultaneous lots per asset allowed within global cap (${config.maxConcurrentPositions})`
                  : "At most 1 open lot per asset at a time",
          },
        ]
      : []),
  ];

  const missingReason = !hasModel
    ? sourceMode === "library"
      ? "Choose a model from the research library."
      : "Upload a .keras model."
    : !hasDataset
      ? sourceMode === "library"
        ? "Browse the research library or generate a matching test set."
        : "Upload a test dataset ZIP."
      : datasetCapsLoading
        ? "Checking dataset compatibility and execution engine…"
        : capsFatalError
          ? datasetCapsError || "Selected dataset could not be verified."
          : hardIncompatible
            ? structuredCompat?.hardMismatches[0]?.detail ||
              "Selected dataset is incompatible with this model's requirements."
            : capsUnsupported
              ? datasetCaps?.reason || "Stored market data is missing. Regenerate this test dataset to backtest."
              : validationThresholdBlocked
                ? validationThresholdReason
                : null;

  const sourceSwitch = (
    <Segmented<SourceMode>
      ariaLabel="Model and test data source"
      value={sourceMode}
      onChange={switchSourceMode}
      options={[
        { value: "library", label: "From library" },
        { value: "upload", label: "Upload files" },
      ]}
    />
  );
  const span = pilot ? "lg:col-span-2" : "";
  const backtestResultsPath = (id: string) => scopedPath(pilot, `/tools/backtester/runs/${id}`);
  const disabledReasonNotice =
    !canRun && !isSubmitting && missingReason ? (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[12px] leading-snug text-[#FCD34D]">
        <span className="min-w-0 flex-1">{missingReason}</span>
        {datasetCapsError ? (
          <button
            type="button"
            onClick={() => setCapsRetryNonce((n) => n + 1)}
            className="shrink-0 rounded border border-white/20 px-2 py-0.5 text-[11.5px] font-medium text-[#FAFAFA] transition hover:border-white/35 hover:bg-white/[0.06]"
          >
            Retry check
          </button>
        ) : null}
      </div>
    ) : datasetCapsError && !isSubmitting ? (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-1.5 text-[12px] leading-snug text-[#FCD34D]">
        <span className="min-w-0 flex-1">Readiness check failed — server will validate at start.</span>
        <button
          type="button"
          onClick={() => setCapsRetryNonce((n) => n + 1)}
          className="shrink-0 rounded border border-[#F59E0B]/40 px-2 py-0.5 text-[11.5px] font-medium text-[#FAFAFA] transition hover:bg-[#F59E0B]/20"
        >
          Retry
        </button>
      </div>
    ) : null;

  const runControls = (
    <div ref={reviewAnchorRef} className="flex flex-col gap-2.5" data-tour="bt-run">
      <SubmissionUncertainty tool="backtester" resultsPath={backtestResultsPath} />
      <OperationConflictNotice
        conflict={operationConflict}
        existingRunHref={operationConflict?.existingRunId ? backtestResultsPath(operationConflict.existingRunId) : null}
        onRetryFresh={() => void submitBacktest(true)}
        onDismiss={() => setOperationConflict(null)}
        busy={isSubmitting}
      />
      {error ? <Note tone="bad">{error}</Note> : null}
      {disabledReasonNotice}
      <NextRequiredTarget id="cta">
      <button
        type="submit"
        data-help="bt-run"
        disabled={!canRun}
        className={`${toolUI.primaryBtn} w-full border border-white/25`}
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Starting…
          </>
        ) : (
          <>
            <Play className="h-4 w-4" />
            Run backtest <RunCost tool="backtester" params={pricingParams} />
          </>
        )}
      </button>
      </NextRequiredTarget>
      <RunCostHint tool="backtester" params={pricingParams} className="text-center" />
    </div>
  );
  const assistance = pilot
    ? configAssistance({
        modelName: activeModelName,
        trainedRunId: selectedInternalModel?.kind === "trained" ? selectedInternalModel.training_run_id || selectedInternalModel.model_id : null,
        threshold: isV2 ? (config.thresholdMode === "validation" ? "Selected on validation data, then locked" : `Fixed ${config.confidenceThreshold}`) : `Fixed ${config.confidenceThreshold}`,
        exits: isV2
          ? labelDef?.tp_frac != null && labelDef?.sl_frac != null
            ? `Take profit ${pct(labelDef.tp_frac * 100)} and stop loss ${pct(labelDef.sl_frac * 100)} from the dataset`
            : "Exits come from the dataset label definition"
          : `Take profit ${pct(config.tpPct)} and stop loss ${pct(config.slPct)}`,
        costs: `${pct(config.commissionPct)} commission and ${pct(config.slippagePct)} slippage per side`,
      })
    : null;

  const periodObservation = hasModel && hasDataset ? observePeriods({
    assetId: selectedInternalModel?.kind === "trained" ? selectedInternalModel.training_run_id || selectedInternalModel.model_id : selectedInternalModel?.model_id || "evaluation",
    leftLabel: "Training period",
    rightLabel: "Evaluation period",
    leftStart: modelMetadata?.training_period_start ?? null,
    leftEnd: modelMetadata?.training_period_end ?? null,
    rightStart: pickedDataset?.period_start ?? testDataResult?.summary.start_date ?? null,
    rightEnd: pickedDataset?.period_end ?? testDataResult?.summary.end_date ?? null,
    inspectHref: "/tools/backtester",
  }) : null;
  useWorkflowPage({
    instrument: "evaluate",
    formAsset: selectedInternalModel
      ? { kind: selectedInternalModel.kind === "trained" ? "run" : "model", id: selectedInternalModel.kind === "trained" ? selectedInternalModel.training_run_id || selectedInternalModel.model_id : selectedInternalModel.model_id }
      : null,
    requirement: !hasModel
      ? { label: "Choose a trained model.", to: "/tools/trainer" }
      : !hasDataset
        ? { label: "Select compatible evaluation data." }
        : null,
    evidence: null,
    observation: periodObservation,
  });
  const period = periodFacts({
    trainingStart: modelMetadata?.training_period_start,
    trainingEnd: modelMetadata?.training_period_end,
    testStart: pickedDataset?.period_start ?? testDataResult?.summary.start_date,
    testEnd: pickedDataset?.period_end ?? testDataResult?.summary.end_date,
    trainingDataset: pickedDataset?.kind === "training",
  });
  const modelKey = selectedInternalModel
    ? `${selectedInternalModel.kind}:${selectedInternalModel.model_id}`
    : "none";
  const dataKey = pickedDatasetId || uploadedDataset?.dataset_id || "none";
  const backtestItems: Guidance[] = !pilot
    ? []
    : !hasModel
      ? [
          {
            id: "backtest.model",
            instrument: "evaluate",
            contextKey: "none",
            priority: 1,
            purpose: "A backtest needs a model.",
            headline: "Choose a model",
            explanation: "Evaluation needs a trained or uploaded model. Selecting one does not start a backtest.",
            primaryLabel: "Choose a model",
            primaryTarget: "backtest-model",
          },
        ]
      : !hasDataset
        ? [
            {
              id: "backtest.data",
              instrument: "evaluate",
              contextKey: modelKey,
              priority: 1,
              purpose: "A backtest needs evaluation data.",
              headline: "Select evaluation data",
              explanation: "The model is selected. No evaluation folder is selected, and choosing another dataset does not by itself establish an independent test.",
              primaryLabel: "Select evaluation data",
              primaryTarget: "backtest-data",
            },
          ]
        : period.trainingDataset
          ? [
              {
                id: "backtest.training-data",
                instrument: "evaluate",
                contextKey: `${modelKey}:${dataKey}`,
                priority: 2,
                purpose: "A training folder is not an independent test.",
                headline: "This folder is training data",
                explanation: "The selected folder is a training dataset. Scoring a model on data it was trained on is not an independent test.",
                primaryLabel: "Review the folder",
                primaryTarget: "backtest-data",
              },
            ]
          : period.overlap
            ? [
                {
                  id: "backtest.overlap",
                  instrument: "evaluate",
                  contextKey: `${modelKey}:${dataKey}`,
                  priority: 2,
                  purpose: "Recorded periods overlap.",
                  headline: "The recorded periods overlap",
                  explanation: "These two recorded periods overlap. Overlap is not, by itself, a leakage verdict, and a gap is not proof that the test was unused during model selection.",
                  primaryLabel: "Review the periods",
                  primaryTarget: "backtest-data",
                },
              ]
            : period.incomplete
              ? [
                  {
                    id: "backtest.independence",
                    instrument: "evaluate",
                    contextKey: `${modelKey}:${dataKey}`,
                    priority: 2,
                    purpose: "Independence is not recorded.",
                    headline: "Independence is not established",
                    explanation: "Recorded dates do not confirm training independence; exploratory backtesting remains available.",
                    primaryLabel: "Review periods",
                    primaryTarget: "backtest-data",
                  },
                ]
              : [];
  const preview = usePreviewOffer("backtester");
  const terminalPreview = useTerminalPreview("backtester");
  useConfigurationGuidance(terminalPreview ?? preview ?? { active: Boolean(pilot) && !isSubmitting, items: backtestItems });

  const fromAnalysisNonTest =
    searchParams.get("from") === "analysis" &&
    searchParams.get("analysisDatasetRole") === "non_test";

  return (
    <NextRequiredProvider steps={[
      { id: "model", done: hasModel, pending: Boolean((searchParams.get("modelRunId") || searchParams.get("modelId") || searchParams.get("model")) && !hasModel && !inheritedModelCancelled && !modelsError) },
      { id: "dataset", done: hasDataset, pending: Boolean(searchParams.get("datasetId") && !hasDataset && !inheritedDatasetCancelled) },
    ]}>
    <div className={pilot ? "cv-workspace relative flex min-h-0 flex-1 flex-col gap-3 text-[#FAFAFA] lg:overflow-hidden" : "relative pb-8 text-white"}>
        {preview ? <FixtureMonitor /> : null}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <ExperimentContextBar experimentFolderId={experimentFolderId || null} pilot={pilot} className="min-w-0 flex-1" />
          {testDataResult?.dataset_id ? (
            <ExperimentAssign placement="header" kind="dataset" assetId={testDataResult.dataset_id} />
          ) : testDataRunId ? (
            <ExperimentAssign placement="header" kind="run" assetId={testDataRunId} />
          ) : null}
        </div>
        {fromAnalysisNonTest && !pickedDataset ? (
          <div className="shrink-0">
            <Note>
              The dataset inspected in Analysis is a training or non-test dataset, so it was not carried over as an independent Backtester test set. Choose an independent test dataset from your research library or generate one matched to this model below.
            </Note>
          </div>
        ) : null}
        {pilot ? (
          <PeriodCompare
            trainingStart={modelMetadata?.training_period_start}
            trainingEnd={modelMetadata?.training_period_end}
            validationStart={periodPair(modelMetadata?.validation_period)?.start ?? periodPair(modelMetadata?.training_config?.val_period)?.start}
            validationEnd={periodPair(modelMetadata?.validation_period)?.end ?? periodPair(modelMetadata?.training_config?.val_period)?.end}
            testStart={pickedDataset?.period_start ?? testDataResult?.summary.start_date}
            testEnd={pickedDataset?.period_end ?? testDataResult?.summary.end_date}
            lookbackDays={lookbackDaysFrom(resolvedModel.timespanUnit, resolvedModel.timespanCount)}
            horizonDays={lookbackDaysFrom(resolvedModel.timeframe, resolvedModel.horizonBars)}
            trainingDataset={pickedDataset?.kind === "training"}
          />
        ) : null}
        {pilot && showTestDataBanner ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <Note>{testDataBannerMessage}</Note>
            {testDataResult?.dataset_id ? (
              <button
                type="button"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-[#050505]"
                onClick={() => document.getElementById("backtest-data")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                Backtest on dataset
              </button>
            ) : null}
          </div>
        ) : null}
        <form onSubmit={handleSubmit} className={pilot ? configGridClass : "space-y-4"}>
            {!pilot && showTestDataBanner ? <Note>{testDataBannerMessage}</Note> : null}
            {pilot ? null : (
            <div data-tour="bt-source" data-help="bt-source">
              <ToolIntro actions={sourceSwitch}>
                {sourceMode === "library"
                  ? "Pick a trained model from your workspace, then generate a fitting test set or choose an existing one. Switching to upload clears this path."
                  : "Upload a .keras model and a labelled chart ZIP from your computer. Switching to the library clears this path."}
              </ToolIntro>
            </div>
            )}

            <div className={pilot ? configMainClass : "space-y-4"} data-tour="bt-source" data-help="bt-source">
            <StepGrid stack={pilot}>
            {sourceMode === "library" ? (
              <>
                <NextRequiredTarget id="model">
                <div id="backtest-model">
                <StepSection
                  step={1}
                  title="Model"
                  status={hasModel ? "done" : "todo"}
                  description="Select a trained or uploaded model from your research library."
                >
                  {pilot && (hasModel || inheritedModelCancelled || !(searchParams.get("modelRunId") || searchParams.get("modelId") || searchParams.get("model"))) ? <WorkflowCue active={!hasModel}>Choose a trained model.</WorkflowCue> : null}
                  {pilot ? <div className="mb-3">{sourceSwitch}</div> : null}
                  <div className="space-y-3">
                    {!hasModel && (searchParams.get("modelRunId") || searchParams.get("modelId") || searchParams.get("model")) && !inheritedModelCancelled ? (
                      <InheritedArtifactStatus
                        loading={!modelsReady && !modelsError}
                        error={modelsError || (modelsReady ? "The selected model could not be retrieved." : null)}
                        loadingText="Loading your trained model..."
                        detail={searchParams.get("modelRunId") || searchParams.get("modelId") || searchParams.get("model")}
                        onRetry={() => window.location.reload()}
                        onChooseAnother={() => {
                          inheritedCancelledRef.current = true;
                          setInheritedModelCancelled(true);
                        }}
                      />
                    ) : null}
                    {selectedInternalModel && resolvedModel ? (
                      <>
                        <SelectedModelCard
                          requirements={resolvedModel}
                          loadingMetadata={metadataLoading}
                          metadataError={metadataError}
                          onRetryMetadata={() => setMetadataRetryNonce((n) => n + 1)}
                          onChangeModel={() => setModelLibraryOpen(true)}
                          onClearModel={() => {
                            selectInternalModel(null);
                            setActivityTrainerRunId("");
                          }}
                        />
                        {researchEpoch != null ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#A6ECC8]/30 bg-[#A6ECC8]/10 px-3 py-2 text-[12px] text-[#FAFAFA]">
                            <span>
                              Research checkpoint epoch {researchEpoch}
                              {researchCriterion ? ` (${researchCriterion})` : ""} will be materialised for this backtest.
                            </span>
                            <button
                              type="button"
                              className="text-[12px] text-[#A6ECC8] underline underline-offset-2 hover:text-white"
                              onClick={() => {
                                setResearchEpoch(null);
                                setResearchCriterion(null);
                              }}
                            >
                              Use primary saved model instead
                            </button>
                          </div>
                        ) : null}
                      </>
                    ) : !(searchParams.get("modelRunId") || searchParams.get("modelId") || searchParams.get("model")) || inheritedModelCancelled ? (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setModelLibraryOpen(true)}
                          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#FAFAFA] px-4 py-2 text-[13.5px] font-semibold text-[#050505] transition hover:bg-white"
                        >
                          <FolderOpen className="h-4 w-4" aria-hidden />
                          Browse research library
                        </button>
                        <button
                          type="button"
                          onClick={() => switchSourceMode("upload")}
                          className={`${toolUI.secondaryBtn} h-10`}
                        >
                          Upload local .keras
                        </button>
                      </div>
                    )}

                    {/* Subordinate manual fallback (secondary to research library picker) */}
                    {internalModels.length > 0 || (!pilot && trainerRunsFromActivity.length > 0) ? (
                      <details className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2">
                        <summary className="cursor-pointer text-[12px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]/80">
                          Manual workspace selector
                        </summary>
                        <div className="mt-3 space-y-3 border-t border-[#2E2E2E] pt-3">
                          {internalModels.length > 0 ? (
                            <Field label="Workspace models" tip="Direct list of registered models on this server.">
                              <select
                                value={modelSelectValue}
                                onChange={(e) => handleInternalModelSelected(e.target.value)}
                                className={fieldClass}
                              >
                                <option value="">Select a model…</option>
                                {internalModels.map((m) => (
                                  <option key={`${m.kind}:${m.model_id}`} value={`${m.kind}:${m.model_id}`}>
                                    {m.kind === "trained" ? "Trained" : "Uploaded"} · {modelListLabel(m)}
                                    {lifecycleSuffix(m)}
                                  </option>
                                ))}
                              </select>
                            </Field>
                          ) : null}
                          {!pilot && trainerRunsFromActivity.length > 0 ? (
                            <Field
                              label={
                                <>
                                  Completed trainer run
                                  <Link
                                    to={scopedPath(pilot, "/tools/run-log")}
                                    className="ml-auto text-[11px] font-normal text-white/45 underline-offset-2 hover:text-white/80 hover:underline"
                                  >
                                    Open Search Hub
                                  </Link>
                                </>
                              }
                            >
                              <select
                                value={activityTrainerRunId}
                                onChange={(e) => handleActivityTrainerPicked(e.target.value)}
                                className={fieldClass}
                                aria-label="Completed trainer run"
                              >
                                <option value="">Select a completed trainer run…</option>
                                {trainerRunsFromActivity.map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {runLabel(r, modelNamesByRun)} · {formatRunStamp(r.updated_at)}
                                  </option>
                                ))}
                              </select>
                            </Field>
                          ) : null}
                        </div>
                      </details>
                    ) : null}

                    <LazyResearchArtifactPicker
                      open={modelLibraryOpen}
                      onOpenChange={setModelLibraryOpen}
                      category="model"
                      title="Select backtest model"
                      description="Browse models across all research, favorites, and experiments. Selecting a model never starts a backtest."
                      selectedKey={selectedInternalModel?.model_id}
                      selectedKeys={
                        [
                          selectedInternalModel?.model_id,
                          selectedInternalModel?.training_run_id,
                        ].filter(Boolean) as string[]
                      }
                      initialExperimentId={experimentFolderId || null}
                      eligibility={(item) => {
                        if (item.category !== "model") return { ok: false, reason: "Not a model." };
                        const matched = resolveInternalModel(internalModels, item);
                        if (!matched) {
                          return { ok: false, reason: "Not available as a Backtester model in this workspace." };
                        }
                        return { ok: true };
                      }}
                      onSelect={(item) => {
                        if (item.category !== "model") return;
                        const matched = resolveInternalModel(internalModels, item);
                        if (!matched) return;
                        selectInternalModel(matched);
                      }}
                      emptyLabel="No compatible models found."
                    />
                  </div>
                </StepSection>
                </div>
                </NextRequiredTarget>

                <NextRequiredTarget id="dataset">
                <div id="backtest-data">
                <StepSection
                  step={2}
                  title="Test data"
                  status={hasDataset ? "done" : "todo"}
                  description="Browse compatible datasets from your research library or generate a matching out-of-sample test set."
                >
                  {pilot && hasDataset ? <WorkflowCue active={hasModel && !hasDataset}>Select compatible evaluation data.</WorkflowCue> : pilot && !searchParams.get("datasetId") ? <WorkflowCue active={hasModel && !hasDataset}>Select compatible evaluation data.</WorkflowCue> : null}
                  {periodObservation ? <div className="mb-3"><ResultObservation observation={periodObservation} /></div> : null}
                  <div className="space-y-3">
                    {searchParams.get("datasetId") && !hasDataset && !inheritedDatasetCancelled ? (
                      <InheritedArtifactStatus
                        loading={!datasetsReady}
                        error={datasetsReady && !datasets.some((d) => d.dataset_id === searchParams.get("datasetId")) ? "The selected test dataset could not be retrieved." : null}
                        loadingText="Retrieving the selected test dataset..."
                        detail={searchParams.get("datasetId")}
                        onRetry={() => void loadDatasets()}
                        onChooseAnother={() => setInheritedDatasetCancelled(true)}
                      />
                    ) : null}
                    {pickedDatasetId && uploadedDataset ? (
                      <>
                        <SelectedDatasetCard
                          datasetId={pickedDatasetId}
                          displayName={activeDatasetName}
                          symbols={pickedDataset?.symbols ?? datasetCaps?.chart_contract?.symbols ?? null}
                          timeframe={pickedDataset?.timeframe ?? datasetCaps?.label_definition?.timeframe ?? datasetCaps?.chart_contract?.timeframe ?? null}
                          periodStart={pickedDataset?.period_start ?? datasetCaps?.chart_contract?.period_start ?? testDataResult?.summary?.start_date ?? null}
                          periodEnd={pickedDataset?.period_end ?? datasetCaps?.chart_contract?.period_end ?? testDataResult?.summary?.end_date ?? null}
                          totalImages={pickedDataset?.total_images ?? uploadedDataset.summary.total_images ?? null}
                          kind={pickedDataset?.kind ?? datasetCaps?.chart_contract?.kind ?? null}
                          experimentNames={activeDatasetExperiments}
                          compatibility={structuredCompat}
                          capabilities={datasetCaps}
                          capabilitiesLoading={datasetCapsLoading}
                          capabilitiesError={datasetCapsError}
                          onRetryCapabilities={() => setCapsRetryNonce((n) => n + 1)}
                          onChangeDataset={() => setDatasetLibraryOpen(true)}
                          inspectHref={scopedPath(
                            pilot,
                            `/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:${pickedDatasetId}`)}`,
                          )}
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setIsTestDataModalOpen(true)}
                            disabled={!selectedInternalModel || testDataBusy}
                            className={`${toolUI.secondaryBtn} h-9`}
                          >
                            {testDataBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Zap className="h-4 w-4" aria-hidden />}
                            {testDataBusy ? "Generating…" : "Generate matching test set"}
                          </button>
                          <button
                            type="button"
                            onClick={handleDatasetRemoved}
                            className="min-h-9 rounded-lg px-2.5 text-[12.5px] text-[#FAFAFA]/50 transition hover:text-[#FAFAFA]/80"
                          >
                            Clear selection
                          </button>
                        </div>
                      </>
                    ) : !(searchParams.get("datasetId") && !inheritedDatasetCancelled) ? (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setDatasetLibraryOpen(true)}
                          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#FAFAFA] px-4 py-2 text-[13.5px] font-semibold text-[#050505] transition hover:bg-white"
                        >
                          <FolderOpen className="h-4 w-4" aria-hidden />
                          Browse research library
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsTestDataModalOpen(true)}
                          disabled={!selectedInternalModel || testDataBusy}
                          className={`${toolUI.secondaryBtn} h-10`}
                        >
                          {testDataBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Zap className="h-4 w-4" aria-hidden />}
                          {!selectedInternalModel ? "Select a model first" : testDataBusy ? "Generating…" : "Generate matching test set"}
                        </button>
                      </div>
                    )}

                    <LazyResearchArtifactPicker
                      open={datasetLibraryOpen}
                      onOpenChange={setDatasetLibraryOpen}
                      category="dataset"
                      datasetIntent="evaluation"
                      title="Select test dataset"
                      description="Browse all datasets, favorites, and nested experiments. Experiment membership does not by itself establish scientific independence."
                      selectedKey={pickedDatasetId || null}
                      initialExperimentId={experimentFolderId || null}
                      eligibility={(item) => {
                        if (item.category !== "dataset") return { ok: false, reason: "Not a dataset." };
                        if (!item.datasetId) {
                          return { ok: false, reason: "Archive only — extract or generate a registered folder first." };
                        }
                        if (!datasets.some((d) => d.dataset_id === item.datasetId)) {
                          return { ok: false, reason: "Not in the Backtester dataset list for this account." };
                        }
                        if (item.kind === "training") {
                          return {
                            ok: true,
                            reason: "Training dataset — not an independent test if this model was trained on it.",
                          };
                        }
                        return { ok: true };
                      }}
                      compatibilityBadge={(item) => {
                        if (item.category !== "dataset" || !resolvedModel) return null;
                        const row = item.datasetId ? datasets.find((d) => d.dataset_id === item.datasetId) : undefined;
                        const evalRes = evaluateModelDatasetCompatibility(resolvedModel, {
                          datasetId: item.datasetId,
                          kind: item.kind,
                          symbols: row?.symbols ?? item.symbols,
                          timeframe: row?.timeframe ?? item.timeframe,
                          useCandles: row?.use_candles ?? null,
                          timespanUnit: row?.timespan_unit ?? item.timespanUnit,
                          timespanCount: row?.timespan_count ?? item.timespanCount,
                          imageDimension: row?.image_dimension ?? null,
                          useSma: row?.use_sma ?? null,
                          smaLength: row?.sma_length ?? null,
                          takeProfitFraction: row?.take_profit_fraction ?? item.takeProfit,
                          stopLossFraction: row?.stop_loss_fraction ?? item.stopLoss,
                          horizonBars: row?.horizon_bars ?? item.horizonBars,
                          periodStart: row?.period_start ?? item.periodStart,
                          periodEnd: row?.period_end ?? item.periodEnd,
                          priceAdjustment: row?.price_adjustment ?? null,
                        });
                        if (evalRes.status === "compatible") {
                          return { status: "compatible", label: "Compatible" };
                        }
                        if (evalRes.status === "incompatible") {
                          return {
                            status: "incompatible",
                            label: "Incompatible",
                            detail: evalRes.hardMismatches.map((m) => m.detail).join("; "),
                          };
                        }
                        return { status: "insufficient_metadata", label: "Unverified" };
                      }}
                      onSelect={(item) => {
                        if (item.category !== "dataset" || !item.datasetId) return;
                        handleDatasetPicked(item.datasetId);
                      }}
                      emptyLabel="No registered datasets found."
                    />

                    {/* Subordinate manual folder fallback (secondary to research library picker) */}
                    {datasets.length > 0 || (!pilot && testdataRunsFromActivity.length > 0) ? (
                      <details className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2">
                        <summary className="cursor-pointer text-[12px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]/80">
                          Manual folder selector
                        </summary>
                        <div className="mt-3 space-y-3 border-t border-[#2E2E2E] pt-3">
                          {datasets.length > 0 ? (
                            <Field
                              label="Registered dataset folder"
                              tip="Direct technical folder selector for resilience when bypassing the research library."
                            >
                              <div className="flex items-center gap-2">
                                <select
                                  value={pickedDatasetId}
                                  onChange={(e) => handleDatasetPicked(e.target.value)}
                                  className={`${fieldClass} min-w-0 flex-1`}
                                >
                                  <option value="">Select an existing folder…</option>
                                  {testFolders.length > 0 && (
                                    <optgroup label="Test sets (for backtesting)">
                                      {testFolders.map((d) => (
                                        <option key={d.dataset_id} value={d.dataset_id} title={`Dataset id ${d.dataset_id}`}>
                                          {datasetListLabel(d)}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  {otherFolders.length > 0 && (
                                    <optgroup
                                      label={
                                        otherFolders.some((d) => d.kind === "training")
                                          ? "Training datasets (not an independent test)"
                                          : "Other datasets"
                                      }
                                    >
                                      {otherFolders.map((d) => (
                                        <option key={d.dataset_id} value={d.dataset_id} title={`Dataset id ${d.dataset_id}`}>
                                          {datasetListLabel(d)}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                </select>
                                <button
                                  type="button"
                                  onClick={() => void loadDatasets()}
                                  title="Refresh folder list"
                                  aria-label="Refresh folder list"
                                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/12 bg-white/[0.04] text-white/60 transition hover:bg-white/[0.08]"
                                >
                                  <RefreshCw className="h-4 w-4" aria-hidden />
                                </button>
                              </div>
                            </Field>
                          ) : null}

                          {!pilot && testdataRunsFromActivity.length > 0 ? (
                            <Field label="Completed test-data run" tip="Completed test-dataset generator runs.">
                              <select
                                value={activityTestdataRunId}
                                onChange={(e) => void handleActivityTestdataPicked(e.target.value)}
                                className={fieldClass}
                              >
                                <option value="">Select a completed test-data run…</option>
                                {testdataRunsFromActivity.map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {runLabel(r)} · {formatRunStamp(r.updated_at)}
                                  </option>
                                ))}
                              </select>
                            </Field>
                          ) : null}
                        </div>
                      </details>
                    ) : null}

                    {(testDataRunId || testDataResult || testDataError || testDataAssignmentWarning) && (
                      <div className={`space-y-3 p-3.5 ${toolUI.inset}`}>
                        {testDataError ? <Note tone="bad">{testDataError}</Note> : null}
                        {testDataAssignmentWarning ? <Note tone="warn">{testDataAssignmentWarning}</Note> : null}
                        {testDataBusy ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-[12.5px]">
                              <span className="text-white/75">{testDataStatus?.message || "Generating test charts…"}</span>
                              <span className="tabular-nums text-white/45">{Math.round(testDataShown * 100)}%</span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full rounded-full bg-white transition-[width] duration-300 ease-out"
                                style={{ width: `${Math.min(100, Math.max(3, testDataShown * 100))}%` }}
                              />
                            </div>
                          </div>
                        ) : null}
                        {testDataResult ? (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-start gap-2 min-w-0">
                              <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A6ECC8]" aria-hidden />
                              <div className="min-w-0">
                                <p className="truncate text-[13.5px] font-medium text-[#FAFAFA]">
                                  {testDataResult.dataset_name || "Test dataset"} ready
                                </p>
                                <p className="text-[12px] text-[#FAFAFA]/60">
                                  {testDataResult.summary.total_images.toLocaleString("en-US")} charts
                                  {testDataResult.summary.start_date && testDataResult.summary.end_date
                                    ? ` · ${testDataResult.summary.start_date} → ${testDataResult.summary.end_date}`
                                    : ""}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={handleContinueWithGeneratedDataset}
                              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#FAFAFA] px-3.5 py-2 text-[13px] font-semibold text-[#050505] transition hover:bg-white"
                            >
                              Continue to Backtester
                              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </StepSection>
                </div>
                </NextRequiredTarget>
              </>
            ) : (
              <>
                <NextRequiredTarget id="model">
                <div id="backtest-model">
                <StepSection
                  step={1}
                  title="Model"
                  status={hasModel ? "done" : "todo"}
                  description="Drop a local .keras file. This replaces any library model selection."
                >
                  {pilot ? <div className="mb-3">{sourceSwitch}</div> : null}
                  <ModelUploader
                    compact
                    onModelUploaded={handleModelUploaded}
                    onModelRemoved={handleModelRemoved}
                    uploadedModel={uploadedModel}
                  />
                </StepSection>
                </div>
                </NextRequiredTarget>

                <NextRequiredTarget id="dataset">
                <div id="backtest-data">
                <StepSection
                  step={2}
                  title="Test data"
                  status={hasDataset ? "done" : "todo"}
                  description="ZIP of labelled chart images (folders for labels 0 / 1)."
                >
                  <DatasetUploader
                    compact
                    onDatasetUploaded={handleDatasetUploaded}
                    onDatasetRemoved={handleDatasetRemoved}
                    uploadedDataset={datasetFromUpload ? uploadedDataset : null}
                  />
                </StepSection>
                </div>
                </NextRequiredTarget>
              </>
            )}
            </StepGrid>
            <StepSection
              step={3}
              title="Strategy"
              description="How signals become simulated trades: threshold, exits, capital, risk and costs."
              aside={
                <button
                  type="button"
                  onClick={() => (showParamsSourcePicker ? setShowParamsSourcePicker(false) : openTrainingParamsPicker())}
                  title="Copy TP / SL / image size from any model's training metadata, including when you uploaded files and need to look up the matching trained model."
                  className={toolUI.secondaryBtn}
                >
                  Use same parameters as for training
                </button>
              }
            >
              <div className="space-y-5">
                {paramsSourceLabel && !showParamsSourcePicker ? (
                  <p className="text-[12px] text-emerald-200/80">
                    Settings copied from <span className="font-medium text-emerald-100">{paramsSourceLabel}</span>
                    {" · "}
                    <button type="button" onClick={openTrainingParamsPicker} className="underline-offset-2 hover:underline">
                      Change
                    </button>
                  </p>
                ) : null}

                {showParamsSourcePicker ? (
                  <div className={`space-y-3 p-3.5 ${toolUI.inset}`}>
                    <div>
                      <p className="text-[13px] font-medium text-white">Find the training model</p>
                      <p className={toolUI.hint}>This only fills settings — it does not replace your uploaded / selected backtest model.</p>
                    </div>
                    <div className="flex flex-col gap-2 lg:flex-row lg:items-end">
                      <Field
                        className="flex-1"
                        label="Reference model"
                        tip="Pick the trained or saved model whose TP, SL, and image size should be copied into the fields below."
                      >
                        <select
                          value={paramsSourceKey}
                          onChange={(e) => {
                            setParamsSourceKey(e.target.value);
                            setParamsSourceError(null);
                          }}
                          className={fieldClass}
                        >
                          <option value="">Select a model with training metadata…</option>
                          {uploadedModel ? (
                            <option value="active-uploaded">
                              Your upload · {uploadedModel.original_filename || uploadedModel.model_id}
                            </option>
                          ) : null}
                          {sourceMode === "library" && selectedInternalModel ? (
                            <option value="active-library">Active library model · {activeModelName}</option>
                          ) : null}
                          {internalModels.length > 0 ? (
                            <optgroup label="Workspace models">
                              {internalModels.map((m) => (
                                <option
                                  key={`params-${m.kind}:${m.model_id}`}
                                  value={m.kind === "trained" ? `trainer:${m.training_run_id || m.model_id}` : `uploaded:${m.model_id}`}
                                >
                                  {m.kind === "trained" ? "Trained" : "Uploaded"} · {modelListLabel(m)}
                                  {lifecycleSuffix(m)}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                          {trainerRunsFromActivity.length > 0 ? (
                            <optgroup label="Trainer runs (activity)">
                              {trainerRunsFromActivity.map((r) => (
                                <option key={`params-trainer-${r.id}`} value={`trainer:${r.id}`}>
                                  {runLabel(r, modelNamesByRun)} · {formatRunStamp(r.updated_at)}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                        </select>
                      </Field>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void applyTrainingParamsFromPicker()}
                          disabled={applyingTrainingParams || !paramsSourceKey}
                          className="accent-btn convolve-press inline-flex h-10 items-center justify-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition disabled:opacity-45"
                        >
                          {applyingTrainingParams ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                          Apply settings
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowParamsSourcePicker(false);
                            setParamsSourceError(null);
                          }}
                          className="h-10 rounded-lg border border-white/15 px-3 text-[12px] font-medium text-white/70 transition hover:bg-white/[0.06]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    {paramsSourceError ? <p className="text-[12px] text-rose-200">{paramsSourceError}</p> : null}
                  </div>
                ) : null}

                {datasetIdForCaps ? (
                  datasetCapsLoading ? (
                    <Note>Checking dataset…</Note>
                  ) : datasetCapsError ? (
                    <Note tone={capsFatalError ? "bad" : "warn"}>
                      Could not check which engine this dataset supports ({datasetCapsError}).
                      {capsFatalError ? " Fix or retry before starting." : " The server will decide when the run starts."}
                    </Note>
                  ) : capsUnsupported ? (
                    <Note tone="bad" title="This test dataset cannot be backtested">
                      {datasetCaps?.reason}
                    </Note>
                  ) : isV2 ? (
                    <Note title="Price-based simulation (v2)">
                      Entries at the next bar's open, exits on stored OHLC bars. Exits follow the dataset's label definition
                      {labelDef
                        ? `: take profit ${((labelDef.tp_frac ?? 0) * 100).toFixed(2)}%, stop loss ${((labelDef.sl_frac ?? 0) * 100).toFixed(2)}%, ${labelDef.horizon_bars} ${labelDef.timeframe ?? ""} bars`
                        : ""}
                      .
                    </Note>
                  ) : (
                    <Note tone="warn" title="Legacy label-payoff estimate — not a price-based trading simulation.">
                      {datasetCaps?.reason}
                    </Note>
                  )
                ) : null}

                <FieldGroup title="Signal and exits" cols={3}>
                  <Field label="Sample size" tip="Use every chart in the test folder, or cap the sample for a faster smoke run.">
                    <div className="flex h-10 items-center gap-2">
                      <Segmented<"all" | "custom">
                        ariaLabel="Sample size"
                        value={typeof config.sampleSize === "number" ? "custom" : "all"}
                        onChange={(v) => setConfig({ ...config, sampleSize: v === "all" ? "all" : 1000 })}
                        options={[
                          { value: "all", label: "All" },
                          { value: "custom", label: "Custom" },
                        ]}
                      />
                      {typeof config.sampleSize === "number" ? (
                        <FreeNumberField
                          value={config.sampleSize}
                          onChange={(n) => setConfig({ ...config, sampleSize: Math.max(1, Math.round(n)) })}
                          className={`${fieldClass} min-w-0 flex-1`}
                        />
                      ) : null}
                    </div>
                  </Field>

                  {isV2 ? (
                    <Field
                      label="Threshold"
                      tip="Validation: chosen on the model's recorded validation split (max F1 for label 1), then locked before the test set is scored. Fixed: the value below; the run is labelled exploratory."
                    >
                      <select
                        value={config.thresholdMode}
                        onChange={(e) => setConfig({ ...config, thresholdMode: e.target.value as BacktesterConfig["thresholdMode"] })}
                        className={fieldClass}
                      >
                        <option value="validation">Select on validation data (recommended)</option>
                        <option value="fixed">Use a fixed value</option>
                      </select>
                    </Field>
                  ) : null}

                  {!isV2 || config.thresholdMode === "fixed" ? (
                    <Field
                      data-help="bt-threshold"
                      data-tour="bt-threshold"
                      label="Confidence threshold (0–1)"
                      tip="Minimum model confidence required before a trade is opened."
                    >
                      <FreeNumberField
                        value={config.confidenceThreshold}
                        onChange={(n) => setConfig({ ...config, confidenceThreshold: n })}
                        className={fieldClass}
                      />
                    </Field>
                  ) : null}

                  <Field
                    data-help="take-profit"
                    label="Take profit %"
                    tip={isV2 ? "Fixed by the dataset's label definition so trades and labels use the same exit rule." : "Exit target as a percent of entry price for each simulated trade."}
                  >
                    {isV2 ? (
                      <div className={`${fieldClass} flex items-center text-white/55`} aria-readonly>
                        {labelDef?.tp_frac != null ? `${(labelDef.tp_frac * 100).toFixed(2)} (from dataset)` : "From dataset"}
                      </div>
                    ) : (
                      <FreeNumberField value={config.tpPct} onChange={(n) => setConfig({ ...config, tpPct: n })} className={fieldClass} />
                    )}
                  </Field>

                  <Field
                    data-help="stop-loss"
                    label="Stop loss %"
                    tip={isV2 ? "Fixed by the dataset's label definition." : "Stop distance as a percent of entry price."}
                  >
                    {isV2 ? (
                      <div className={`${fieldClass} flex items-center text-white/55`} aria-readonly>
                        {labelDef?.sl_frac != null ? `${(labelDef.sl_frac * 100).toFixed(2)} (from dataset)` : "From dataset"}
                      </div>
                    ) : (
                      <FreeNumberField value={config.slPct} onChange={(n) => setConfig({ ...config, slPct: n })} className={fieldClass} />
                    )}
                  </Field>

                  <Field label="Image size (px)" tip="Must match the size the model was trained on (usually 224).">
                    <FreeNumberField
                      value={config.imgSize}
                      onChange={(n) => setConfig({ ...config, imgSize: Math.max(1, Math.round(n)) })}
                      className={fieldClass}
                    />
                  </Field>
                </FieldGroup>

                <div className="grid gap-5 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <FieldGroup title="Capital and risk" cols={3}>
                    <Field data-help="bt-capital" label="Starting capital" tip="Simulated account equity at the start of the backtest.">
                      <FreeNumberField
                        value={config.startingCapital}
                        onChange={(n) => setConfig({ ...config, startingCapital: n })}
                        className={fieldClass}
                      />
                    </Field>
                    <Field data-help="bt-position" label="Position size % of capital" tip="Fraction of current equity allocated per open trade.">
                      <FreeNumberField
                        value={config.positionSizePct}
                        onChange={(n) => setConfig({ ...config, positionSizePct: n })}
                        className={fieldClass}
                      />
                    </Field>
                    <Field
                      data-help="max-drawdown"
                      label="Max drawdown % (stop trading)"
                      tip="Halt new trades once equity drawdown from peak exceeds this percent."
                    >
                      <FreeNumberField
                        value={config.maxDrawdownPct}
                        onChange={(n) => setConfig({ ...config, maxDrawdownPct: n })}
                        className={fieldClass}
                      />
                    </Field>
                    {showV2PortfolioControls ? (
                      <>
                        <Field label="Max gross exposure %" tip="New entries are skipped when open positions would exceed this share of prior-close equity.">
                          <FreeNumberField value={config.maxExposurePct} onChange={(n) => setConfig({ ...config, maxExposurePct: n })} className={fieldClass} />
                        </Field>
                        <Field
                          label="Max open positions"
                          tip="Maximum simultaneous open trading lots across the portfolio (counts individual lots, not unique symbols)."
                        >
                          <FreeNumberField
                            value={config.maxConcurrentPositions}
                            onChange={(n) => setConfig({ ...config, maxConcurrentPositions: Math.max(1, Math.round(n)) })}
                            className={fieldClass}
                          />
                        </Field>
                        {config.positionPolicy === POSITION_POLICY_MULTIPLE ? (
                          <Field
                            label="Per-asset cap (optional)"
                            tip="Optional limit on simultaneous open lots within a single asset. Leave blank to use the global max open positions."
                          >
                            <input
                              type="number"
                              min={1}
                              step={1}
                              placeholder={`Global (${config.maxConcurrentPositions})`}
                              value={config.maxPositionsPerSymbol ?? ""}
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                if (!raw) {
                                  setConfig({ ...config, maxPositionsPerSymbol: null });
                                  return;
                                }
                                const parsed = Math.round(Number(raw));
                                if (Number.isFinite(parsed) && parsed >= 1) {
                                  setConfig({ ...config, maxPositionsPerSymbol: parsed });
                                }
                              }}
                              className={fieldClass}
                            />
                          </Field>
                        ) : null}
                      </>
                    ) : null}
                  </FieldGroup>

                  <FieldGroup title="Trading costs" cols={2} data-help="bt-costs">
                    <Field label="Commission % per trade" tip="Fee as a percent of trade notional (any value, e.g. 0.1 for 0.1%).">
                      <FreeNumberField
                        value={config.commissionPct}
                        onChange={(n) => setConfig({ ...config, commissionPct: n })}
                        className={fieldClass}
                      />
                    </Field>
                    <Field label="Slippage % per trade" tip="Assumed adverse fill slippage as a percent (any value).">
                      <FreeNumberField
                        value={config.slippagePct}
                        onChange={(n) => setConfig({ ...config, slippagePct: n })}
                        className={fieldClass}
                      />
                    </Field>
                  </FieldGroup>
                </div>

                {showV2PortfolioControls ? (
                  <div className="rounded-lg border border-white/[0.08] bg-[#0D0D0D] p-4 space-y-3" data-testid="bt-position-policy">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <p className="text-[13px] font-medium text-[#FAFAFA]">Position policy</p>
                        <p className="mt-0.5 text-[12px] text-white/55">
                          Controls whether overlapping signals on the same asset can open independent trading lots.
                        </p>
                      </div>
                      <span className="font-digits text-[11.5px] text-white/45">
                        {config.positionSizePct}% / lot · max {config.maxConcurrentPositions} lots · {config.maxExposurePct}% cap
                      </span>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2" role="radiogroup" aria-label="Position policy">
                      {POSITION_POLICY_OPTIONS.map((opt) => {
                        const active = config.positionPolicy === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() =>
                              setConfig({
                                ...config,
                                positionPolicy: opt.value,
                                maxPositionsPerSymbol:
                                  opt.value === POSITION_POLICY_SINGLE ? null : config.maxPositionsPerSymbol,
                              })
                            }
                            className={`rounded-md border px-3.5 py-2.5 text-left transition ${
                              active
                                ? "border-[#A6ECC8]/60 bg-[#141414] text-[#FAFAFA]"
                                : "border-white/[0.08] bg-[#090909] text-white/70 hover:border-white/20 hover:text-white"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium">{opt.label}</span>
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  active ? "bg-[#A6ECC8]" : "border border-white/25 bg-transparent"
                                }`}
                              />
                            </div>
                            <p className="mt-1 text-[12px] leading-relaxed text-white/55">{opt.description}</p>
                          </button>
                        );
                      })}
                    </div>
                    <p className="rounded-md border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[12px] leading-relaxed text-white/70">
                      {describePortfolioPolicyInteraction({
                        policy: config.positionPolicy,
                        positionSizePct: config.positionSizePct,
                        maxConcurrentPositions: config.maxConcurrentPositions,
                        maxExposurePct: config.maxExposurePct,
                        maxPositionsPerSymbol: config.maxPositionsPerSymbol,
                        selectedSymbols: Array.isArray(pickedDataset?.symbols)
                          ? pickedDataset.symbols
                          : typeof pickedDataset?.symbols === "string"
                            ? pickedDataset.symbols
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean)
                            : [],
                      })}
                    </p>
                  </div>
                ) : null}
              </div>
            </StepSection>
            {pilot ? (
              <RecentBacktestsPanel title="Recent backtests" />
            ) : null}
            </div>

            {pilot ? (
              <ConfigSide action={runControls}>
                <div className="space-y-4">
                  <div className="hidden lg:block">
                    <h2 className="text-[15px] font-semibold leading-7 text-[#FAFAFA]">Review</h2>
                    <p className="text-[12.5px] leading-relaxed text-white/50">Compatibility and integrity summary of exactly what will be simulated.</p>
                  </div>
                  <CheckList items={readiness} />
                  <ExperimentSelector
                    value={experimentFolderId}
                    onChange={setExperimentFolderId}
                    sourceRefs={[
                      selectedInternalModel?.kind === "trained"
                        ? {
                            kind: "run",
                            asset_id: selectedInternalModel.training_run_id || selectedInternalModel.model_id,
                          }
                        : selectedInternalModel
                          ? { kind: "model", asset_id: selectedInternalModel.model_id }
                          : null,
                      pickedDatasetId ? { kind: "dataset", asset_id: pickedDatasetId } : null,
                    ].filter(Boolean) as { kind: string; asset_id: string }[]}
                  />
                </div>
              </ConfigSide>
            ) : (
            <StepSection
              step={4}
              title="Review and run"
              status={hasModel && hasDataset ? "todo" : "locked"}
              lockedReason={missingReason ?? undefined}
              description="Compatibility and integrity summary of exactly what will be simulated."
            >
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(16rem,1fr)]">
                <div className="space-y-4">
                  <CheckList items={readiness} />
                  <ExperimentSelector
                    value={experimentFolderId}
                    onChange={setExperimentFolderId}
                    sourceRefs={[
                      selectedInternalModel?.kind === "trained"
                        ? {
                            kind: "run",
                            asset_id: selectedInternalModel.training_run_id || selectedInternalModel.model_id,
                          }
                        : selectedInternalModel
                          ? { kind: "model", asset_id: selectedInternalModel.model_id }
                          : null,
                      pickedDatasetId ? { kind: "dataset", asset_id: pickedDatasetId } : null,
                    ].filter(Boolean) as { kind: string; asset_id: string }[]}
                  />
                </div>
                <div className="flex flex-col justify-end gap-2.5 lg:border-l lg:border-white/[0.07] lg:pl-5" data-tour="bt-run">
                  <SubmissionUncertainty tool="backtester" resultsPath={backtestResultsPath} />
                  <OperationConflictNotice
                    conflict={operationConflict}
                    existingRunHref={operationConflict?.existingRunId ? backtestResultsPath(operationConflict.existingRunId) : null}
                    onRetryFresh={() => void submitBacktest(true)}
                    onDismiss={() => setOperationConflict(null)}
                    busy={isSubmitting}
                  />
                  {error ? <Note tone="bad">{error}</Note> : null}
                  {disabledReasonNotice}
                  <NextRequiredTarget id="cta">
                  <button
                    type="submit"
                    data-help="bt-run"
                    disabled={!canRun}
                    className={`${toolUI.primaryBtn} w-full border border-white/25`}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Starting…
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4" />
                        Run backtest <RunCost tool="backtester" params={pricingParams} />
                      </>
                    )}
                  </button>
                  </NextRequiredTarget>
                  <RunCostHint tool="backtester" params={pricingParams} className="text-center" />
                </div>
              </div>
            </StepSection>
            )}

            {!pilot ? (
            <RecentBacktestsPanel
              title="Recent backtests"
              hrefFor={(href) => scopedPath(false, href)}
            />
            ) : null}
        </form>

      <TestDataGeneratorModal
        isOpen={isTestDataModalOpen}
        onClose={() => setIsTestDataModalOpen(false)}
        onGenerationStarted={handleTestDataGenerationStarted}
        uploadedModel={
          uploadedModel ??
          (selectedInternalModel?.kind === "uploaded"
            ? {
                model_id: selectedInternalModel.model_id,
                original_filename:
                  selectedInternalModel.display_name ||
                  selectedInternalModel.name ||
                  `${selectedInternalModel.model_id}.keras`,
              }
            : null)
        }
        defaultSourceKey={
          selectedInternalModel?.kind === "trained"
            ? `trainer:${selectedInternalModel.training_run_id || selectedInternalModel.model_id}`
            : selectedInternalModel?.kind === "uploaded" || uploadedModel
              ? "uploaded-model"
              : undefined
        }
        selectedModelName={activeModelName || null}
        experimentFolderId={experimentFolderId || null}
        experimentName={experimentFolderId ? experimentNameById.get(experimentFolderId) ?? null : null}
      />
      {assistance ? <BacktestAssistance context={assistance} /> : null}
    </div>
    </NextRequiredProvider>
  );
}
