import type { Step } from "@/components/erp/Pipeline";
import { formatDate } from "@/lib/format";
import { statusLabel } from "@/lib/status";

/**
 * The progress steps of a lead, season opportunity, quotation, product idea, sample kit or task: every step before the one it is on
 * is done. A stage that is not on the path (lost, dropped, declined, cancelled) ends the line as a stopped step.
 */
export function pathSteps(path: readonly string[], stage: string, { events = [], stopped, labels = {} }: {
  events?: { to_stage: string | null; at: string }[];
  /** Why it stopped, in words. */
  stopped?: string | null;
  labels?: Record<string, string>;
} = {}): Step[] {
  const on = (s: string) => events.filter((e) => e.to_stage === s).map((e) => e.at).sort().pop();
  const at = path.indexOf(stage);
  const reached = at >= 0 ? at : Math.max(0, ...events.map((e) => path.indexOf(e.to_stage ?? "")));
  const steps: Step[] = path.map((s, i) => {
    const day = on(s);
    const state = i < reached || (i === reached && (at < 0 || i === path.length - 1)) ? "done" : i === reached ? "current" : "todo";
    return { key: s, title: labels[s] ?? statusLabel(s), state, detail: day ? formatDate(day) : undefined };
  });
  if (at < 0) steps.push({ key: stage, title: labels[stage] ?? statusLabel(stage), state: "stopped", detail: stopped || undefined });
  return steps;
}
