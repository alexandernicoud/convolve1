import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Play, Loader2, Zap, RefreshCw } from "lucide-react";
import ModelUploader from "@/components/ModelUploader";
import DatasetUploader from "@/components/DatasetUploader";
import TestDataGeneratorModal from "@/components/TestDataGeneratorModal";
import {
  trainerApi,
  ApiError,
  internalModelsApi,
  datasetsApi,
  testDataGeneratorApi,
  type InternalModel,
  type DatasetListItem,
} from "@/lib/api";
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
import { cn } from "@/lib/utils";
import { datasetListLabel, modelListLabel } from "@/features/review/lib/naming";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import {
  ExperimentContextBar,
  parseExperimentId,
  rememberRunExperimentOrigin,
  withExperimentDestination,
} from "@/features/research/laboratory";

type UploadedModel = {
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
};

type UploadedDataset = {
  dataset_id: string;
  extracted_path: string;
  summary: {
    total_images: number;
    label_distribution: Record<string, number>;
    example_filenames: string[];
  };
};

export default function AnalysisTechnical() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Model selection: internal (trained/uploaded registry) OR a freshly uploaded .keras
  const [internalModels, setInternalModels] = useState<InternalModel[]>([]);
  const [selectedInternalModel, setSelectedInternalModel] = useState<InternalModel | null>(null);
  const [uploadedModel, setUploadedModel] = useState<UploadedModel | null>(null);

  // Test folder: existing dataset picked from the registry, an uploaded ZIP, or a freshly generated set
  const [datasets, setDatasets] = useState<DatasetListItem[]>([]);
  const [pickedDatasetId, setPickedDatasetId] = useState<string>("");
  const [uploadedDataset, setUploadedDataset] = useState<UploadedDataset | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [experimentFolderId, setExperimentFolderId] = useState(
    () => parseExperimentId(searchParams.get("experiment")) || parseExperimentId(searchParams.get("experiment_folder_id")) || "",
  );

  // Quick test-folder generation
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [testDataRunId, setTestDataRunId] = useState<string | null>(null);
  const [testGenPhase, setTestGenPhase] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const runRef = useRef<{ runId: string; analysisId: string } | null>(null);

  const clearPoll = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => () => clearPoll(), []);

  const loadDatasets = useCallback(async () => {
    try {
      const { datasets: list } = await datasetsApi.list();
      setDatasets(list);
    } catch {
      /* non-fatal — the uploader and generator still work */
    }
  }, []);

  useEffect(() => {
    void internalModelsApi
      .list()
      .then(({ models }) => {
        setInternalModels(models);
        const wanted =
          searchParams.get("model")?.trim() ||
          searchParams.get("modelId")?.trim() ||
          searchParams.get("modelRunId")?.trim();
        if (!wanted) return;
        const match =
          models.find((m) => `${m.kind}:${m.model_id}` === wanted) ||
          models.find((m) => m.model_id === wanted) ||
          models.find((m) => m.training_run_id === wanted) ||
          null;
        if (match) {
          setSelectedInternalModel(match);
          setUploadedModel(null);
        }
      })
      .catch(() => {});
    void loadDatasets();
  }, [loadDatasets, searchParams]);

  useEffect(() => {
    const exp =
      parseExperimentId(searchParams.get("experiment")) ||
      parseExperimentId(searchParams.get("experiment_folder_id"));
    if (exp) setExperimentFolderId((prev) => prev || exp);
  }, [searchParams]);

  // Resolve the active test-folder dataset id (upload wins, then picker)
  const resolvedDataset = uploadedDataset
    ? { dataset_id: uploadedDataset.dataset_id }
    : pickedDatasetId
      ? { dataset_id: pickedDatasetId }
      : null;

  const hasModel = Boolean(selectedInternalModel || uploadedModel);

  const handleInternalModelSelected = (value: string) => {
    if (!value) {
      setSelectedInternalModel(null);
      return;
    }
    const model = internalModels.find((m) => `${m.kind}:${m.model_id}` === value) ?? null;
    setSelectedInternalModel(model);
    if (model) setUploadedModel(null);
  };

  const handleDatasetPicked = (value: string) => {
    setPickedDatasetId(value);
    if (value) setUploadedDataset(null);
  };

  // ---- Quick test-folder generation (reuses the shared modal + fitting params) ----
  const modalUploadedModel = uploadedModel
    ? { model_id: uploadedModel.model_id, original_filename: uploadedModel.original_filename }
    : null;
  const modalSourceKey =
    selectedInternalModel?.kind === "trained" && selectedInternalModel.training_run_id
      ? `trainer:${selectedInternalModel.training_run_id}`
      : uploadedModel
        ? "uploaded-model"
        : undefined;

  const handleTestGenerationStarted = (runId: string) => {
    setTestDataRunId(runId);
    setTestGenPhase("Starting…");
  };

  useEffect(() => {
    if (!testDataRunId) return;
    let active = true;
    let interval: ReturnType<typeof setInterval> | null = null;
    const poll = async () => {
      try {
        const status = await testDataGeneratorApi.getStatus(testDataRunId);
        if (!active) return;
        setTestGenPhase(status.message || status.stage || "Generating…");
        if (status.status === "succeeded") {
          const result = await testDataGeneratorApi.getResult(testDataRunId);
          if (!active) return;
          setUploadedDataset(null);
          setPickedDatasetId(result.dataset_id);
          setTestGenPhase(null);
          setTestDataRunId(null);
          await loadDatasets();
          if (interval) clearInterval(interval);
        } else if (status.status === "failed") {
          setTestGenPhase(null);
          setError(status.message || "Test folder generation failed");
          setTestDataRunId(null);
          if (interval) clearInterval(interval);
        }
      } catch (err) {
        if (!active) return;
        setTestGenPhase(null);
        setError(err instanceof Error ? err.message : "Failed to track test folder generation");
        setTestDataRunId(null);
        if (interval) clearInterval(interval);
      }
    };
    void poll();
    interval = setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      if (interval) clearInterval(interval);
    };
  }, [testDataRunId, loadDatasets]);

  const pollOnce = useCallback(async () => {
    const ids = runRef.current;
    if (!ids) return;
    try {
      const s = await trainerApi.getAnalysisStatus(ids.runId, ids.analysisId);
      setPhase(s.progress?.message ?? s.progress?.phase ?? "Running…");
      if (s.status === "done") {
        clearPoll();
        setRunning(false);
        navigate(
          withExperimentDestination(`/products/trainer/analysis/${ids.runId}/${ids.analysisId}`, experimentFolderId),
          { replace: true },
        );
      } else if (s.status === "failed") {
        clearPoll();
        setRunning(false);
        setError("Analysis failed. Check run logs or try another image sample.");
      }
    } catch {
      clearPoll();
      setRunning(false);
      setError("Lost connection while waiting for analysis.");
    }
  }, [navigate, experimentFolderId]);

  const handleRun = async (forceFreshOperation = false) => {
    if (!hasModel) {
      setError("Select a model from this workspace or upload a .keras file.");
      return;
    }
    if (!resolvedDataset) {
      setError("Pick a test folder, upload a ZIP, or generate one first.");
      return;
    }
    const modelRef =
      selectedInternalModel?.kind === "trained" && selectedInternalModel.training_run_id
        ? { trainer_run_id: selectedInternalModel.training_run_id }
        : selectedInternalModel
          ? { model_id: selectedInternalModel.model_id }
          : { model_id: uploadedModel!.model_id };
    const analysisPayload = {
      ...modelRef,
      dataset_id: resolvedDataset.dataset_id,
      experiment_folder_id: experimentFolderId || undefined,
    };

    setOperationConflict(null);
    if (!(await confirmRun("analysis", {}, { payload: analysisPayload, forceFreshOperation }))) return;
    setError(null);
    setRunning(true);
    setPhase("Starting…");
    clearPoll();
    try {
      const { run_id, analysis_id } = await trainerApi.startStandaloneAnalysis(analysisPayload);
      const route = withExperimentDestination(`/products/trainer/analysis/${run_id}/${analysis_id}`, experimentFolderId);
      resolveRunStartAccepted("analysis", run_id, route);
      chargeRunCredits("analysis");
      rememberRunExperimentOrigin(run_id, experimentFolderId);
      runRef.current = { runId: run_id, analysisId: analysis_id };
      await pollOnce();
      pollRef.current = setInterval(() => void pollOnce(), 1200);
    } catch (e) {
      setRunning(false);
      setPhase(null);
      const dupId = duplicateSubmissionRunId(e);
      if (isDuplicateSubmission(e) && dupId) {
        resolveRunStartAccepted("analysis", dupId);
        chargeRunCredits("analysis");
        navigate("/tools/run-log");
        return;
      }
      if (isOperationPayloadMismatch(e)) {
        const conflict = operationConflictFromError(e);
        resolveRunStartConflict("analysis", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        return;
      }
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        resolveRunStartRejected("analysis");
      }
      const msg = e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Could not start analysis";
      setError(msg);
    }
  };

  const canRun = hasModel && Boolean(resolvedDataset) && !running;
  const modelSelectValue = selectedInternalModel ? `${selectedInternalModel.kind}:${selectedInternalModel.model_id}` : "";
  const testFolders = datasets.filter((d) => d.kind === "test");
  const otherFolders = datasets.filter((d) => d.kind !== "test");

  return (
    <div className="pb-8">
      <div className="tech-surface space-y-8 p-5 sm:p-6 md:p-7">
        <ExperimentContextBar experimentFolderId={experimentFolderId || null} className="mb-1" />
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/45">Analysis</p>
          <h1 className="mt-1 text-lg font-semibold text-white">Model &amp; test folder</h1>
          <p className="mt-1 text-sm text-white/55">
            Pick a trained model, attach or generate a matching test folder, then run CNN analysis.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Model */}
          <div className="min-w-0 rounded-2xl border border-white/12 bg-white/[0.04] p-5 md:p-6">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-white/45">1 · Model</p>
            {internalModels.length > 0 && (
              <div className="mb-3">
                <select
                  value={modelSelectValue}
                  onChange={(e) => handleInternalModelSelected(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[#0a0a0a]/70 h-10 px-3 text-[13px] text-white focus:border-white/30 focus:ring-1 focus:ring-white/40"
                >
                  <option value="">Select a model from this workspace…</option>
                  {internalModels.map((m) => (
                    <option key={`${m.kind}:${m.model_id}`} value={`${m.kind}:${m.model_id}`}>
                      {m.kind === "trained" ? "Trained" : "Uploaded"} · {modelListLabel(m)}
                      {m.symbols ? ` · ${m.symbols}` : ""}
                      {m.timeframe ? ` · ${m.timeframe}` : ""}
                    </option>
                  ))}
                </select>
                {selectedInternalModel ? (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs">
                    <span className="truncate text-white/85">
                      {modelListLabel(selectedInternalModel)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedInternalModel(null)}
                      className="shrink-0 text-white/50 underline-offset-2 hover:text-white/80 hover:underline"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <p className="mt-1 text-[10px] text-white/35">or upload a .keras file below</p>
                )}
              </div>
            )}
            {!selectedInternalModel && (
              <ModelUploader
                compact
                uploadedModel={uploadedModel}
                onModelUploaded={setUploadedModel}
                onModelRemoved={() => setUploadedModel(null)}
              />
            )}
          </div>

          {/* Test folder */}
          <div className="min-w-0 rounded-2xl border border-white/12 bg-white/[0.04] p-5 md:p-6">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/45">2 · Test folder</p>
              <button
                type="button"
                onClick={() => setIsTestModalOpen(true)}
                disabled={Boolean(testDataRunId)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50"
              >
                {testDataRunId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Zap className="h-3.5 w-3.5" aria-hidden />
                )}
                {testDataRunId ? "Generating…" : "Generate fitting test folder"}
              </button>
            </div>

            {datasets.length > 0 && (
              <div className="mb-3">
                <div className="flex items-center gap-2">
                  <select
                    value={pickedDatasetId}
                    onChange={(e) => handleDatasetPicked(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-[#0a0a0a]/70 h-10 px-3 text-[13px] text-white focus:border-white/30 focus:ring-1 focus:ring-white/40"
                  >
                    <option value="">Select an existing folder…</option>
                    {testFolders.length > 0 && (
                      <optgroup label="Test folders">
                        {testFolders.map((d) => (
                          <option key={d.dataset_id} value={d.dataset_id} title={`Dataset id ${d.dataset_id}`}>
                            {datasetListLabel(d)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {otherFolders.length > 0 && (
                      <optgroup label="Other datasets">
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
                    className="shrink-0 rounded-lg border border-white/12 bg-white/[0.04] p-2.5 text-white/60 transition hover:bg-white/[0.08]"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                {pickedDatasetId ? (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs">
                    <span className="truncate text-white/85">
                      {datasets.find((d) => d.dataset_id === pickedDatasetId)?.name ?? pickedDatasetId}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPickedDatasetId("")}
                      className="shrink-0 text-white/50 underline-offset-2 hover:text-white/80 hover:underline"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <p className="mt-1 text-[10px] text-white/35">or drop a ZIP below</p>
                )}
              </div>
            )}

            {!pickedDatasetId && (
              <DatasetUploader
                compact
                uploadedDataset={uploadedDataset}
                onDatasetUploaded={setUploadedDataset}
                onDatasetRemoved={() => setUploadedDataset(null)}
              />
            )}
            {testGenPhase ? (
              <p className="mt-2 text-[11px] tabular-nums text-white/45">{testGenPhase}</p>
            ) : null}
          </div>
        </div>

        <SubmissionUncertainty tool="analysis" />
        <OperationConflictNotice
          conflict={operationConflict}
          existingRunHref={operationConflict?.existingRunId ? "/tools/run-log" : null}
          onRetryFresh={() => void handleRun(true)}
          onDismiss={() => setOperationConflict(null)}
          busy={running}
        />

        {error ? (
          <p className="text-sm text-rose-300/90" role="alert">
            {error}
          </p>
        ) : null}

        <div className="max-w-md">
          <ExperimentSelector
            value={experimentFolderId}
            onChange={setExperimentFolderId}
            sourceRefs={[
              selectedInternalModel?.kind === "trained" && selectedInternalModel.training_run_id
                ? { kind: "run", asset_id: selectedInternalModel.training_run_id }
                : selectedInternalModel
                  ? { kind: "model", asset_id: selectedInternalModel.model_id }
                  : null,
              resolvedDataset ? { kind: "dataset", asset_id: resolvedDataset.dataset_id } : null,
            ].filter(Boolean) as { kind: string; asset_id: string }[]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto">
            <button
              type="button"
              disabled={!canRun}
              onClick={() => void handleRun()}
              className={cn(
                "inline-flex w-full items-center justify-center gap-2 rounded-xl px-8 py-3.5 text-base font-semibold transition sm:w-auto",
                canRun
                  ? "accent-btn convolve-press shadow-[0_0_24px_rgba(255,255,255,0.12)]"
                  : "cursor-not-allowed bg-white/20 text-white/40",
              )}
            >
              {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
              {running ? (
                "Running…"
              ) : (
                <>
                  Run analysis <RunCost tool="analysis" />
                </>
              )}
            </button>
            <RunCostHint tool="analysis" className="text-center sm:text-left" />
          </div>
          {running && phase ? <span className="text-[12px] tabular-nums text-white/45">{phase}</span> : null}
        </div>
      </div>

      <TestDataGeneratorModal
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
        onGenerationStarted={handleTestGenerationStarted}
        uploadedModel={modalUploadedModel}
        defaultSourceKey={modalSourceKey}
      />
    </div>
  );
}
