import { stageLabel, type JobDetail, type StageProgress } from "./jobwork";

export function currentStageProgress(wo: JobDetail): StageProgress {
  return wo.stage_progress?.find((p) => p.stage === wo.current_stage) ?? {
    stage: wo.current_stage ?? "cutting", label: stageLabel(wo.current_stage), expected_total: wo.planned_pcs,
    done_total: 0, short: 0, finished_at: null, by_name: null, finished: false, per_size: false,
    lines: wo.lines.map((l) => ({ variant_id: l.variant_id, size: l.size ?? l.variant_sku, expected: l.planned_qty, done: 0 })),
  };
}

export type StageQuantities = Record<number, string>;
export const expectedQuantities = (progress: StageProgress): StageQuantities =>
  Object.fromEntries(progress.lines.map((l) => [l.variant_id, String(l.remaining ?? Math.max(0, l.expected - (l.done ?? 0)))]));
export const stageDoneTotal = (values: StageQuantities) => Object.values(values).reduce((sum, n) => sum + (Number(n) || 0), 0);
export const stageOverruns = (progress: StageProgress, values: StageQuantities) =>
  progress.lines.filter((l) => (l.done ?? 0) + (Number(values[l.variant_id]) || 0) > l.expected);
export const validStageQuantities = (
  progress: StageProgress,
  values: StageQuantities,
  options?: { allowOverrun?: boolean; requirePositiveTotal?: boolean },
) => {
  if (!progress.lines.length) return false;
  const allValid = progress.lines.every((l) => {
    const value = values[l.variant_id];
    if (value === undefined || value.trim() === "") return false;
    const num = Number(value);
    if (!Number.isInteger(num) || num < 0) return false;
    if (!options?.allowOverrun && (l.done ?? 0) + num > l.expected) return false;
    return true;
  });
  if (!allValid) return false;
  if (options?.requirePositiveTotal && stageDoneTotal(values) <= 0) return false;
  return true;
};
export const stagePayloadLines = (progress: StageProgress, values: StageQuantities) => progress.lines.map((l) => ({ variant_id: l.variant_id, qty: Number(values[l.variant_id]) }));
