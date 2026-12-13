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
} from "lucide-react";
import { useRunsStore } from "@/state/runsStore";
import { scopedPath } from "@/features/research/pilotRoutes";
import { confirmRun, chargeRunCredits } from "@/state/creditsStore";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import {
  realtimeBacktesterApi,
  testDataGeneratorApi,
  internalModelsApi,
  datasetsApi,
  getTrainerModelMetadata,
  getUploadedModelMetadata,
  type InternalModel,
  type DatasetListItem,
  type BacktestStatusResponse,
  type BacktestDatasetCapabilities,
  type BacktestRunRequest,
  type TestDataGeneratorStatusResponse,
  type TestDataGeneratorResultResponse,
  type GlobalRun,
  type ModelTrainingMetadata,
} from "@/lib/api";
import { candidatesLast, lifecycleSuffix } from "@/lib/modelLifecycle";
import ModelUploader from "@/components/ModelUploader";
import DatasetUploader from "@/components/DatasetUploader";
import TestDataGeneratorModal from "@/components/TestDataGeneratorModal";
import RecentRunsBlock from "@/components/RecentRunsBlock";
import StepSection from "@/components/generator/StepSection";
import { CheckList, Field, FieldGroup, Note, Segmented, StepGrid, ToolIntro, toolUI, type CheckItem } from "@/components/workspace/ToolUI";
import { datasetListLabel, modelListLabel } from "@/features/review/lib/naming";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { modelTestCompatibility } from "@/features/backtest/compatibility";
import { NumericInput } from "@/components/forms/NumericInput";
import { PeriodCompare } from "@/features/backtest/pilot/PeriodCompare";
import { ConfigSide, configGridClass, configMainClass, useConfigViewport } from "@/features/workspace/layout";
import { BacktestAssistance, configAssistance } from "@/features/backtest/pilot/backtestAssistance";
import { useWorkflowPage } from "@/features/workflow/provider";
import { WorkflowCue } from "@/features/workflow/navigator";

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
  const [searchParams] = useSearchParams();
  const { registerRun } = useRunsStore();
  const runsById = useRunsStore((s) => s.runsById);
  const [experimentFolderId, setExperimentFolderId] = useState(() => searchParams.get("experiment") || "");

  const [uploadedModel, setUploadedModel] = useState<UploadedModel | null>(null);
  const [internalModels, setInternalModels] = useState<InternalModel[]>([]);
  const [selectedInternalModel, setSelectedInternalModel] = useState<InternalModel | null>(null);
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
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<BacktestStatusResponse | null>(null);
  const [runLogs, setRunLogs] = useState<string>("");
  const [pollingInterval, setPollingInterval] = useState<NodeJS.Timeout | null>(null);
  const pollingTokenRef = useRef(0);
  const logsEndRef = useRef<HTMLDivElement>(null);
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
  const backtestShown = useSmoothProgress(runStatus?.progress ?? 0, {
    key: currentRunId ?? undefined,
    done: runStatus?.status === "succeeded",
    active: runStatus?.status === "running",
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
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [datasetCaps, setDatasetCaps] = useState<BacktestDatasetCapabilities | null>(null);
  const [datasetCapsError, setDatasetCapsError] = useState<string | null>(null);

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
    } catch {
      /* best-effort */
    }
  }, []);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  const applyDatasetSelection = useCallback(
    (datasetId: string, extras?: { total_images?: number; example_filenames?: string[] }) => {
      if (!datasetId) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setDatasetFromUpload(false);
        setConfig((prev) => ({ ...prev, datasetId: undefined }));
        return;
      }
      const row = datasets.find((d) => d.dataset_id === datasetId);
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
    },
    [datasets],
  );

  const applyDatasetAsTestSet = useCallback(
    (result: TestDataGeneratorResultResponse) => {
      applyDatasetSelection(result.dataset_id, {
        total_images: result.summary?.total_images ?? 0,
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
        const wantedRun = searchParams.get("modelRunId");
        const wantedModel = searchParams.get("modelId");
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
          const match = models.find((m) => m.model_id === wantedModel);
          if (match) {
            setSourceMode("library");
            setSelectedInternalModel(match);
            setUploadedModel(null);
          }
        }
      } catch (e) {
        console.warn("Failed to load internal model list:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep-link datasetId once the registry is available
  useEffect(() => {
    const wanted = searchParams.get("datasetId");
    if (!wanted || datasets.length === 0) return;
    if (pickedDatasetId === wanted) return;
    applyDatasetSelection(wanted);
  }, [searchParams, datasets, pickedDatasetId, applyDatasetSelection]);

  useEffect(() => {
    const q = searchParams.get("runId");
    if (!q) return;
    const run = useRunsStore.getState().runsById[q];
    if (run?.tool === "backtester" && (run.status === "running" || run.status === "queued")) {
      setCurrentRunId(q);
    }
    if (run?.tool === "testdata") {
      setTestDataRunId(q);
      setActivityTestdataRunId(q);
    }
  }, [searchParams]);

  useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [runLogs]);

  useEffect(() => {
    if (!currentRunId) return;

    let interval: ReturnType<typeof setInterval> | null = null;
    let failures = 0;
    const pollStatus = async () => {
      try {
        const status = await realtimeBacktesterApi.getStatus(currentRunId);
        failures = 0;
        setRunStatus(status);
        setRunLogs(status.log_tail);
        useRunsStore.getState().updateRun(currentRunId, {
          status: status.status === "interrupted" || status.status === "cancelled" ? "failed" : status.status,
          progress: status.progress,
          stage: status.status || "running",
          message: status.message || "Running",
        });

        const terminal = status.terminal ?? ["succeeded", "failed", "cancelled", "interrupted"].includes(status.status);
        if (terminal && interval) clearInterval(interval);
        if (status.status === "succeeded") {
          navigate(scopedPath(pilot, `/tools/backtester/runs/${currentRunId}`));
        }
      } catch (err) {
        console.warn("Backtest status poll failed:", err);
        failures += 1;
        if (failures >= 5 && interval) {
          clearInterval(interval);
          setError("Lost contact with the server while polling this backtest. Open it from Recent backtests to check its status.");
        }
      }
    };

    void pollStatus();
    const token = ++pollingTokenRef.current;
    interval = setInterval(pollStatus, 1000);
    setPollingInterval(interval);

    return () => {
      if (interval) clearInterval(interval);
      if (token === pollingTokenRef.current) {
        pollingTokenRef.current += 1;
      }
    };
  }, [currentRunId, navigate, pilot]);

  useEffect(() => {
    return () => {
      if (pollingInterval) clearInterval(pollingInterval);
    };
  }, [pollingInterval]);

  const handleModelUploaded = (model: UploadedModel) => {
    setSourceMode("upload");
    setUploadedModel(model);
    setSelectedInternalModel(null);
    setActivityTrainerRunId("");
    setConfig((prev) => ({ ...prev, modelId: model.model_id }));
    setError(null);
  };

  const handleModelRemoved = () => {
    setUploadedModel(null);
    setModelMetadata(null);
    setConfig((prev) => ({ ...prev, modelId: undefined }));
  };

  const selectInternalModel = (model: InternalModel | null) => {
    setSelectedInternalModel(model);
    if (model) {
      setSourceMode("library");
      setUploadedModel(null);
      setConfig((prev) => ({ ...prev, modelId: undefined }));
      if (model.kind === "trained" && model.training_run_id) {
        setActivityTrainerRunId(model.training_run_id);
      } else if (model.kind === "trained") {
        setActivityTrainerRunId(model.model_id);
      } else {
        setActivityTrainerRunId("");
      }
    }
  };

  const switchSourceMode = (mode: SourceMode) => {
    if (mode === sourceMode) return;
    setSourceMode(mode);
    setError(null);
    if (mode === "library") {
      setUploadedModel(null);
      if (datasetFromUpload) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setDatasetFromUpload(false);
        setActivityTestdataRunId("");
        setConfig((prev) => ({ ...prev, datasetId: undefined, modelId: undefined }));
      } else {
        setConfig((prev) => ({ ...prev, modelId: undefined }));
      }
    } else {
      setSelectedInternalModel(null);
      setActivityTrainerRunId("");
      setModelMetadata(null);
      setMetadataError(null);
      if (!datasetFromUpload) {
        setUploadedDataset(null);
        setPickedDatasetId("");
        setActivityTestdataRunId("");
        setConfig((prev) => ({ ...prev, datasetId: undefined }));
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
        } else if (sourceMode === "library" && selectedInternalModel?.kind === "trained") {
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
  }, [selectedInternalModel, uploadedModel, resolveModelMetadata, sourceMode]);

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
    if (model?.kind === "trained" && !uploadedDataset && !pickedDatasetId) {
      setIsTestDataModalOpen(true);
    }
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
    if (!uploadedDataset && !pickedDatasetId) {
      setIsTestDataModalOpen(true);
    }
  };

  const handleDatasetUploaded = (dataset: UploadedDataset) => {
    setSourceMode("upload");
    setUploadedDataset(dataset);
    setPickedDatasetId(dataset.dataset_id);
    setDatasetFromUpload(true);
    setActivityTestdataRunId("");
    setConfig((prev) => ({ ...prev, datasetId: dataset.dataset_id }));
    setError(null);
    void loadDatasets();
  };

  const handleDatasetRemoved = () => {
    setUploadedDataset(null);
    setPickedDatasetId("");
    setDatasetFromUpload(false);
    setActivityTestdataRunId("");
    setConfig((prev) => ({ ...prev, datasetId: undefined }));
  };
  const handleDatasetPicked = (datasetId: string) => {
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

  const handleTestDataGenerationStarted = (runId: string) => {
    setTestDataRunId(runId);
    setTestDataResult(null);
    setTestDataStatus(null);
    setTestDataError(null);
    setTestDataBannerMessage("Generating test dataset…");
    setShowTestDataBanner(true);
  };

  useEffect(() => {
    if (!testDataRunId) return;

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
          const result = await testDataGeneratorApi.getResult(testDataRunId);
          if (!isActive) return;
          setTestDataResult(result);
          applyDatasetAsTestSet(result);
          setShowTestDataBanner(false);
          if (interval) clearInterval(interval);
        } else if (status.status === "failed") {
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
  }, [testDataRunId, applyDatasetAsTestSet]);

  const testFolders = datasets.filter((d) => d.kind === "test");
  const otherFolders = datasets.filter((d) => d.kind !== "test");
  const hasModel =
    sourceMode === "library" ? Boolean(selectedInternalModel) : Boolean(uploadedModel);
  const hasDataset = Boolean(uploadedDataset);
  const datasetIdForCaps = uploadedDataset?.dataset_id ?? null;
  useEffect(() => {
    setDatasetCaps(null);
    setDatasetCapsError(null);
    if (!datasetIdForCaps) return;
    let alive = true;
    realtimeBacktesterApi
      .getDatasetCapabilities(datasetIdForCaps)
      .then((c) => alive && setDatasetCaps(c))
      .catch((e) => alive && setDatasetCapsError(e instanceof Error ? e.message : "Could not read dataset capabilities"));
    return () => {
      alive = false;
    };
  }, [datasetIdForCaps]);
  const isV2 = datasetCaps?.engine === "v2";
  const labelDef = datasetCaps?.label_definition ?? null;

  const marketDataMissing = datasetCaps?.market_data_missing ?? [];
  const canRun =
    hasModel &&
    hasDataset &&
    !isSubmitting &&
    marketDataMissing.length === 0 &&
    (!datasetIdForCaps || datasetCaps != null || datasetCapsError != null);

  const pricingParams = useMemo(
    () => ({
      dataset_images: uploadedDataset?.summary?.total_images ?? null,
      sample_size: config.sampleSize,
      engine: isV2 ? "v2" : "v1",
    }),
    [uploadedDataset, config.sampleSize, isV2],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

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

    if (!(await confirmRun("backtester", pricingParams))) return;

    setIsSubmitting(true);
    setError(null);
    setCurrentRunId(null);
    setRunStatus(null);
    setRunLogs("");

    try {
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
            experiment_folder_id: experimentFolderId || undefined,
          }
        : {
            ...common,
            engine: datasetCaps ? "v1" : "auto",
            tp_pct: config.tpPct,
            sl_pct: config.slPct,
            experiment_folder_id: experimentFolderId || undefined,
          };

      const response = await realtimeBacktesterApi.startRun(requestData);
      const runId = response.run_id;
      chargeRunCredits("backtester");

      registerRun({
        id: runId,
        tool: "backtester",
        status: "running",
        progress: 0,
        stage: "starting",
        message: "Initializing backtester...",
        route: `/tools/backtester/runs/${runId}`,
      });

      setCurrentRunId(runId);
    } catch (err) {
      console.error("Failed to start backtester:", err);
      setError(err instanceof Error ? err.message : "Failed to start backtest");
    } finally {
      setIsSubmitting(false);
    }
  };

  const modelSelectValue = selectedInternalModel
    ? `${selectedInternalModel.kind}:${selectedInternalModel.model_id}`
    : "";

  const pickedDataset = datasets.find((d) => d.dataset_id === pickedDatasetId);
  const activeDatasetName =
    pickedDataset?.display_name || pickedDataset?.name || testDataResult?.dataset_name || uploadedDataset?.dataset_id || "";
  const activeModelName = selectedInternalModel
    ? modelListLabel(selectedInternalModel)
    : uploadedModel
      ? uploadedModel.original_filename || uploadedModel.model_id
      : "";
  const testDataBusy = Boolean(testDataRunId && !testDataResult && !testDataError);
  const pct = (n: number) => `${Number(n.toFixed(3))}%`;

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
              : modelMetadata
                ? "Training metadata linked"
                : undefined
        : undefined,
    },
    {
      label: "Test data",
      state: !hasDataset ? "pending" : pickedDataset?.kind === "training" ? "warn" : "ok",
      value: hasDataset
        ? `${activeDatasetName}${uploadedDataset?.summary.total_images ? ` · ${uploadedDataset.summary.total_images} images` : ""}`
        : "Not selected",
      detail:
        pickedDataset?.kind === "training"
          ? "Training dataset: not an independent test if the model was trained on it."
          : undefined,
    },
    {
      label: "Compatibility",
      ...modelTestCompatibility({
        modelDatasetId: selectedInternalModel?.dataset_id,
        modelSymbols: selectedInternalModel?.symbols,
        modelTimeframe: selectedInternalModel?.timeframe,
        testDatasetId: hasDataset ? uploadedDataset?.dataset_id : null,
        testSymbols: pickedDataset?.symbols,
        testTimeframe: pickedDataset?.timeframe,
      }),
    },
    {
      label: "Engine",
      state: !datasetIdForCaps
        ? "pending"
        : datasetCapsError
          ? "warn"
          : !datasetCaps
            ? "pending"
            : marketDataMissing.length > 0
              ? "bad"
              : isV2
                ? "ok"
                : "warn",
      value: !datasetIdForCaps
        ? "Checked after test data"
        : datasetCapsError
          ? "Decided by the server at start"
          : !datasetCaps
            ? "Checking dataset…"
            : marketDataMissing.length > 0
              ? "Cannot be backtested"
              : isV2
                ? "Price-based simulation (v2)"
                : "Legacy label-payoff estimate",
      detail:
        datasetCaps && marketDataMissing.length > 0
          ? datasetCaps.reason
          : datasetCaps && !isV2
            ? "Not a price-based trading simulation."
            : undefined,
    },
    {
      label: "Threshold",
      state: isV2 ? (config.thresholdMode === "validation" ? "ok" : "warn") : "info",
      value: isV2
        ? config.thresholdMode === "validation"
          ? "Selected on validation data"
          : `Fixed ${config.confidenceThreshold} (exploratory)`
        : `Fixed ${config.confidenceThreshold}`,
      detail: isV2 && config.thresholdMode === "validation" ? "Locked before the test set is scored." : undefined,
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
    },
  ];

  const missingReason = !hasModel
    ? sourceMode === "library"
      ? "Pick a library model."
      : "Upload a .keras model."
    : !hasDataset
      ? sourceMode === "library"
        ? "Generate or pick a test dataset."
        : "Upload a test dataset ZIP."
      : marketDataMissing.length > 0
        ? "This test dataset cannot be backtested."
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
  const runControls = (
    <div className="flex flex-col gap-2.5" data-tour="bt-run">
      {error ? <Note tone="bad">{error}</Note> : null}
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
  });

  return (
    <div className={pilot ? "cv-workspace relative flex min-h-0 flex-1 flex-col gap-3 text-[#FAFAFA] lg:overflow-hidden" : "relative pb-8 text-white"}>
        {pilot ? (
          <PeriodCompare
            trainingStart={modelMetadata?.training_period_start}
            trainingEnd={modelMetadata?.training_period_end}
            testStart={pickedDataset?.period_start ?? testDataResult?.summary.start_date}
            testEnd={pickedDataset?.period_end ?? testDataResult?.summary.end_date}
            trainingDataset={pickedDataset?.kind === "training"}
          />
        ) : null}
        {pilot && showTestDataBanner ? (
          <div className="shrink-0">
            <Note>{testDataBannerMessage}</Note>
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
                <StepSection
                  step={1}
                  title="Model"
                  status={hasModel ? "done" : "todo"}
                  description="A workspace model or a completed trainer run. The file on disk is used directly."
                >
                  {pilot ? <WorkflowCue active={!hasModel}>Choose a trained model.</WorkflowCue> : null}
                  {pilot ? <div className="mb-3">{sourceSwitch}</div> : null}
                  <div className="space-y-3">
                    {internalModels.length > 0 ? (
                      <Field label="Workspace models" tip="Models already on this server from training or earlier uploads.">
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

                    {trainerRunsFromActivity.length > 0 ? (
                      <Field
                        label={
                          <>
                            Or a trainer run
                            <Link
                              to={scopedPath(pilot, "/tools/run-log")}
                              className="ml-auto text-[11px] font-normal text-white/45 underline-offset-2 hover:text-white/80 hover:underline"
                            >
                              Open run log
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
                    ) : (
                      <p className={toolUI.hint}>
                        No trainer runs in activity yet.{" "}
                        <button
                          type="button"
                          onClick={() => switchSourceMode("upload")}
                          className="text-white/80 underline underline-offset-2 hover:text-white"
                        >
                          Switch to Upload
                        </button>{" "}
                        or train a model first.
                      </p>
                    )}

                    {selectedInternalModel ? (
                      <Note tone="ok">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-medium text-emerald-50">
                              Ready · {activeModelName}
                              {researchEpoch != null ? ` · research e${researchEpoch}` : ""}
                            </p>
                            <p className="text-[12px] text-emerald-100/70">
                              {researchEpoch != null
                                ? `Research checkpoint epoch ${researchEpoch}${researchCriterion ? ` · ${researchCriterion}` : ""} will be materialised for this backtest.`
                                : selectedInternalModel.kind === "trained"
                                  ? "Runs from the trainer artifact (no .keras upload)."
                                  : "Runs from the saved upload on this server."}
                              {selectedInternalModel.symbols ? ` · ${selectedInternalModel.symbols}` : ""}
                              {selectedInternalModel.timeframe ? ` · ${selectedInternalModel.timeframe}` : ""}
                            </p>
                            {researchEpoch != null ? (
                              <button
                                type="button"
                                className="mt-1 text-[12px] text-emerald-100/70 underline underline-offset-2 hover:text-emerald-50"
                                onClick={() => {
                                  setResearchEpoch(null);
                                  setResearchCriterion(null);
                                }}
                              >
                                Use primary saved model instead
                              </button>
                            ) : null}
                            {metadataLoading ? (
                              <p className="text-[12px] text-emerald-100/55">Loading training metadata…</p>
                            ) : modelMetadata ? (
                              <>
                                <p className="text-[12px] text-emerald-100/55">
                                  Metadata linked
                                  {modelMetadata.methodology_card ? ` · ${modelMetadata.methodology_card}` : ""}
                                  {modelMetadata.prediction_threshold != null
                                    ? ` · thr ${modelMetadata.prediction_threshold}`
                                    : ""}
                                  {modelMetadata.takeProfitFraction != null
                                    ? ` · TP ${(modelMetadata.takeProfitFraction * 100).toFixed(2)}%`
                                    : ""}
                                  {modelMetadata.stopLossFraction != null
                                    ? ` · SL ${(modelMetadata.stopLossFraction * 100).toFixed(2)}%`
                                    : ""}
                                  {modelMetadata.imageDimension != null ? ` · ${modelMetadata.imageDimension}px` : ""}
                                </p>
                                <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-100/45">
                                  Inherited labeling / threshold / cost fields come from training or research identity.
                                  They prefill the backtest form; the test dataset and observation period remain an
                                  independent out-of-sample configuration and are not the validation split.
                                </p>
                              </>
                            ) : metadataError ? (
                              <p className="text-[12px] text-amber-200/80">{metadataError}</p>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              selectInternalModel(null);
                              setActivityTrainerRunId("");
                            }}
                            className="shrink-0 text-[12px] text-emerald-100/60 underline-offset-2 hover:text-emerald-50 hover:underline"
                          >
                            Clear
                          </button>
                        </div>
                      </Note>
                    ) : null}
                  </div>
                </StepSection>

                <StepSection
                  step={2}
                  title="Test data"
                  status={hasDataset ? "done" : "todo"}
                  description="Out-of-sample charts the model has not seen: generate a fitting set or pick an existing one."
                >
                  {pilot ? <WorkflowCue active={hasModel && !hasDataset}>Select compatible evaluation data.</WorkflowCue> : null}
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() => setIsTestDataModalOpen(true)}
                      disabled={!selectedInternalModel || testDataBusy}
                      className={`${toolUI.secondaryBtn} h-10 w-full`}
                    >
                      {testDataBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Zap className="h-4 w-4" aria-hidden />}
                      {!selectedInternalModel ? "Pick a model first" : testDataBusy ? "Generating…" : "Generate fitting test set"}
                    </button>

                    {datasets.length > 0 ? (
                      <Field
                        label="Or pick an existing folder"
                        tip="Test sets are generated for backtesting. Training datasets are listed separately: a model scored on data it was trained on is not an independent test."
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
                              <optgroup label={otherFolders.some((d) => d.kind === "training") ? "Training datasets (not an independent test)" : "Other datasets"}>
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
                        {pickedDataset?.kind === "training" ? (
                          <p className="mt-2 text-[12px] leading-relaxed text-amber-200/80">
                            This is a training dataset. If the model was trained on it, results will look better than on new data and the backtest will not
                            count as an independent test. Prefer a generated test set from a later period.
                          </p>
                        ) : null}
                      </Field>
                    ) : null}

                    {testdataRunsFromActivity.length > 0 ? (
                      <Field label="Or a test-data run" tip="Completed test-dataset generator runs.">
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

                    {pickedDatasetId && uploadedDataset ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-[12px]">
                        <span className="truncate text-white/85">
                          Active: {activeDatasetName}
                          {uploadedDataset.summary.total_images ? ` · ${uploadedDataset.summary.total_images} imgs` : ""}
                        </span>
                        <button
                          type="button"
                          onClick={handleDatasetRemoved}
                          className="shrink-0 text-white/50 underline-offset-2 hover:text-white/80 hover:underline"
                        >
                          Clear
                        </button>
                      </div>
                    ) : null}

                    {(testDataRunId || testDataResult || testDataError) && (
                      <div className={`space-y-3 p-3 ${toolUI.inset}`}>
                        {testDataError ? <Note tone="bad">{testDataError}</Note> : null}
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
                          <div className="flex items-start gap-2">
                            <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                            <div className="min-w-0">
                              <p className="text-[13px] font-medium text-white">{testDataResult.dataset_name || "Test dataset"} attached</p>
                              <p className="text-[12px] text-white/55">
                                {testDataResult.summary.total_images} images
                                {testDataResult.summary.start_date && testDataResult.summary.end_date
                                  ? ` · ${testDataResult.summary.start_date} → ${testDataResult.summary.end_date}`
                                  : ""}
                              </p>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </StepSection>
              </>
            ) : (
              <>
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
                  datasetCapsError ? (
                    <Note>Could not check which engine this dataset supports ({datasetCapsError}). The server will decide when the run starts.</Note>
                  ) : !datasetCaps ? (
                    <Note>Checking dataset…</Note>
                  ) : marketDataMissing.length > 0 ? (
                    <Note tone="bad" title="This test dataset cannot be backtested">
                      {datasetCaps.reason}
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
                      {datasetCaps.reason}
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
                    {isV2 ? (
                      <>
                        <Field label="Max gross exposure %" tip="New entries are skipped when open positions would exceed this share of equity.">
                          <FreeNumberField value={config.maxExposurePct} onChange={(n) => setConfig({ ...config, maxExposurePct: n })} className={fieldClass} />
                        </Field>
                        <Field label="Max open positions" tip="Maximum simultaneous positions; one position per symbol at a time.">
                          <FreeNumberField
                            value={config.maxConcurrentPositions}
                            onChange={(n) => setConfig({ ...config, maxConcurrentPositions: Math.max(1, Math.round(n)) })}
                            className={fieldClass}
                          />
                        </Field>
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
              </div>
            </StepSection>
            {pilot ? (
              <RecentRunsBlock tool="backtester" title="Recent backtests" />
            ) : null}
            </div>

            {pilot ? (
              <ConfigSide action={runControls}>
                <div className="space-y-4">
                  <div className="hidden lg:block">
                    <h2 className="text-[15px] font-semibold leading-7 text-[#FAFAFA]">Review</h2>
                    <p className="text-[12.5px] leading-relaxed text-white/50">Compatibility and integrity summary of exactly what will be simulated.</p>
                  </div>
                  {missingReason ? <p className="text-[13px] leading-relaxed text-[#FCD34D]">{missingReason}</p> : null}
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
                  {error ? <Note tone="bad">{error}</Note> : null}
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
                  <RunCostHint tool="backtester" params={pricingParams} className="text-center" />
                </div>
              </div>
            </StepSection>
            )}

            {currentRunId && runStatus ? (
              <div className={`${toolUI.card} p-5 ${span} ${pilot ? "lg:max-h-[min(24rem,40vh)] lg:overflow-y-auto" : ""}`}>
                <div className="mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    {runStatus.status === "running" ? <Loader2 className="h-5 w-5 animate-spin text-white/70" /> : null}
                    {runStatus.status === "succeeded" ? <CheckCircle className="h-5 w-5 text-emerald-400" /> : null}
                    {runStatus.status === "failed" ? <XCircle className="h-5 w-5 text-red-400" /> : null}
                    <h3 className="text-[15px] font-medium text-white">
                      Backtest{" "}
                      {runStatus.status === "running" ? "Running" : runStatus.status === "succeeded" ? "Completed" : "Failed"}
                    </h3>
                  </div>
                  <div className="text-[12px] text-white/45">Run ID: {currentRunId.slice(-8)}</div>
                </div>

                <div className="mb-4">
                  <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-black/40">
                    <div
                      className="h-2 rounded-full bg-white transition-[width] duration-300 ease-out"
                      style={{ width: `${Math.max(3, Math.min(100, backtestShown * 100))}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-white/70">{runStatus.message}</span>
                    <span className="text-white/45">{Math.round(backtestShown * 100)}%</span>
                  </div>
                </div>

                <div className="max-h-48 overflow-y-auto rounded-lg border border-white/15 bg-black/40 p-4">
                  <div className="whitespace-pre-wrap font-mono text-xs text-white/70">
                    {runLogs || "Waiting for logs..."}
                    <div ref={logsEndRef} />
                  </div>
                </div>

                {runStatus.status === "failed" ? (
                  <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-4">
                    <div className="mb-2 flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-red-400" />
                      <span className="font-medium text-red-300">Backtest failed</span>
                    </div>
                    <p className="text-sm text-red-200">{runStatus.message}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentRunId(null);
                        setRunStatus(null);
                        setRunLogs("");
                      }}
                      className="mt-3 rounded-lg border border-red-500/30 bg-red-500/20 px-4 py-2 text-sm text-red-200 transition hover:bg-red-500/30"
                    >
                      Try again
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {!pilot ? (
            <RecentRunsBlock
              tool="backtester"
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
      />
      {assistance ? <BacktestAssistance context={assistance} /> : null}
    </div>
  );
}
