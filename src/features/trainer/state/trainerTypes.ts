import type { GlobalRun } from "@/lib/api";
import { DEFAULT_ARCHITECTURE } from "@/features/trainer/architecture";

export interface TrainerConfig {
  use_standard_config: boolean;
  folder_name?: string;
  dataset_id?: string;
  model_name: string;
  image_height?: number;
  image_width?: number;
  batch_size?: number;
  epochs?: number;
  val_split?: number;
  random_seed?: number;
  architecture: string;
  accelerator: "cpu" | "gpu";
}

export interface UploadedDataset {
  dataset_id: string;
  extracted_path: string;
  summary: {
    total_images: number;
    label_distribution: Record<string, number>;
    example_filenames: string[];
  };
}

export const defaultConfig: TrainerConfig = {
  use_standard_config: true,
  folder_name: "",
  model_name: "",
  image_height: 224,
  image_width: 224,
  batch_size: 16,
  epochs: 30,
  val_split: 0.2,
  random_seed: 7,
  architecture: DEFAULT_ARCHITECTURE,
  accelerator: "cpu",
};

/** Values the server uses when "Standard configuration" is ticked (trainer_runner.py). */
export const STANDARD = { image: 224, batch: 16, epochs: 30, val_split: 0.2, seed: 7 };

export const sessionPath = (id: string) => `/tools/trainer/runs/${encodeURIComponent(id)}`;
export const isLive = (r: GlobalRun) => r.tool === "trainer" && (r.status === "running" || r.status === "queued");
export const runStatus = (s: string) => (s === "done" ? "succeeded" : s);

/** Seed, validation split and epochs the run will actually use (STANDARD when the standard configuration is ticked). */
export function effectiveTrainerValues(config: TrainerConfig): { effSeed: number; effValSplit: number; effEpochs: number } {
  return {
    effSeed: config.use_standard_config ? STANDARD.seed : config.random_seed ?? STANDARD.seed,
    effValSplit: config.use_standard_config ? STANDARD.val_split : config.val_split ?? STANDARD.val_split,
    effEpochs: config.use_standard_config ? STANDARD.epochs : config.epochs ?? STANDARD.epochs,
  };
}
