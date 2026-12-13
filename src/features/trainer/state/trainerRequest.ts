import type { TrainerRunRequest } from "@/lib/api";
import { DEFAULT_ARCHITECTURE } from "@/features/trainer/architecture";
import { optionsRequest, type AdvancedOptions } from "@/features/trainer/options";
import type { TrainerConfig, UploadedDataset } from "./trainerTypes";

export interface BuildTrainerRunRequestParams {
  config: TrainerConfig;
  opts: AdvancedOptions;
  /** Dataset the run trains on; when null the server trains on `config.folder_name`. */
  trainingDataset: UploadedDataset | null;
  /** Research workspace folder; empty string for none. */
  experimentFolderId: string;
  /**
   * Chart-generator run the training dataset descends from (the hook's `lineageGeneratorRunId`), so the model links
   * back to it. Not the raw `generatorDatasetRunId` state: uploads and library datasets resolve differently.
   */
  lineageGeneratorRunId: string | undefined;
}

/** Body for `trainerApi.run`. Default options, architecture and CPU are omitted; the server fills and records them. */
export function buildTrainerRunRequest({
  config,
  opts,
  trainingDataset,
  experimentFolderId,
  lineageGeneratorRunId,
}: BuildTrainerRunRequestParams): TrainerRunRequest {
  const { architecture, accelerator, ...base } = config;
  return {
    ...base,
    ...optionsRequest(opts),
    architecture: architecture !== DEFAULT_ARCHITECTURE ? architecture : undefined,
    accelerator: accelerator === "gpu" ? accelerator : undefined,
    dataset_id: trainingDataset?.dataset_id,
    folder_name: trainingDataset ? undefined : config.folder_name,
    generator_run_id: lineageGeneratorRunId,
    experiment_folder_id: experimentFolderId || undefined,
  };
}
