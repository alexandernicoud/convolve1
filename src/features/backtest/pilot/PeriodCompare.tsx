import { EvaluationPeriodStatus } from "@/features/backtest/EvaluationPeriodStatus";

/** Chronological comparison of recorded date spans. Missing ends are not invented. */
export function PeriodCompare({
  trainingStart,
  trainingEnd,
  validationStart,
  validationEnd,
  testStart,
  testEnd,
  lookbackDays,
  horizonDays,
  horizonBars,
  timeframe,
  trainingDataset,
  requireValidation,
}: {
  trainingStart?: string | null;
  trainingEnd?: string | null;
  validationStart?: string | null;
  validationEnd?: string | null;
  testStart?: string | null;
  testEnd?: string | null;
  lookbackDays?: number | null;
  horizonDays?: number | null;
  horizonBars?: number | null;
  timeframe?: string | null;
  trainingDataset?: boolean;
  requireValidation?: boolean;
}) {
  if (!trainingStart && !trainingEnd && !testStart && !testEnd) return null;
  return (
    <EvaluationPeriodStatus
      trainingStart={trainingStart}
      trainingEnd={trainingEnd}
      validationStart={validationStart}
      validationEnd={validationEnd}
      testStart={testStart}
      testEnd={testEnd}
      lookbackDays={lookbackDays}
      horizonDays={horizonDays}
      horizonBars={horizonBars}
      timeframe={timeframe}
      trainingDataset={trainingDataset}
      requireValidation={requireValidation}
    />
  );
}
