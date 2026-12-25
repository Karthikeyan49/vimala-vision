import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Check, Minus, Route, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Panel } from "./Panel";

/** `part`: a later step that has already begun while an earlier one is still open. The line sets it by itself. */
export type StepState = "done" | "current" | "part" | "todo" | "skipped" | "stopped";
export interface Step { key: string; title: string; state: StepState; detail?: ReactNode; docs?: { label: string; to?: string }[] }
const STATE_WORD: Record<StepState, string> = { done: "Done", current: "In progress", part: "Part done", todo: "Not yet", skipped: "Not used", stopped: "Stopped" };

const DOT: Record<StepState, string> = {
  done: "border-primary/60 bg-primary/10 text-primary",
  current: "border-primary bg-primary text-primary-foreground",
  part: "border-primary/40 bg-card text-primary",
  stopped: "border-destructive bg-destructive/10 text-destructive",
  skipped: "border-dashed border-border text-muted-foreground",
  todo: "border-border text-muted-foreground",
};

/** A record waits at one place: the first step that is not finished. What has begun after it is "part done". */
// eslint-disable-next-line react-refresh/only-export-components
export function oneCurrent(steps: Step[]): Step[] {
  if (!steps.some((s) => s.state === "current")) return steps;
  const at = steps.findIndex((s) => s.state === "current" || s.state === "todo");
  return steps.map((s, i) => (i === at ? { ...s, state: "current" } : s.state === "current" ? { ...s, state: "part" } : s));
}

/**
 * Where a record is on its way: ticked steps behind it, the filled one it is on, outlined ones ahead. Under the line,
 * what happened at each step with its documents, and last the next step with its button (`next`, a NextStepBanner:
 * RecordDrawer puts it here by itself).
 */
export function Pipeline({ steps: given, label, title = "Progress", next }: { steps: Step[]; label: string; title?: string; next?: ReactNode }) {
  const steps = oneCurrent(given);
  const told = steps.filter((s) => s.docs?.length || (s.detail && !["todo", "skipped"].includes(s.state)));
  return (
    <Panel title={title} icon={Route}>
      <ol data-steps="" aria-label={label} className="flex flex-wrap items-start gap-y-3">
        {steps.map((s, i) => (
          <li key={s.key} className="flex items-start" aria-current={s.state === "current" ? "step" : undefined}>
            {i > 0 && <span aria-hidden className={cn("mx-1 mt-[0.95rem] h-0.5 w-4 shrink-0 sm:w-6", ["done", "current"].includes(s.state) ? "bg-primary/60" : "bg-border")} />}
            <div className="flex w-[5.5rem] flex-col items-center gap-1 text-center" title={typeof s.detail === "string" ? s.detail : undefined}>
              <span className={cn("grid h-8 w-8 place-items-center rounded-full border-2", DOT[s.state])}>
                {s.state === "done" ? <Check className="h-4 w-4" /> : s.state === "current" ? <span className="h-2.5 w-2.5 rounded-full bg-primary-foreground" /> : s.state === "part" ? <span className="h-2 w-2 rounded-full bg-primary/40" /> : s.state === "stopped" ? <X className="h-4 w-4" /> : s.state === "skipped" ? <Minus className="h-3.5 w-3.5" /> : null}
              </span>
              <span className={cn("text-xs leading-tight", s.state === "current" ? "font-semibold text-foreground" : s.state === "stopped" ? "font-semibold text-destructive" : "text-muted-foreground")}>{s.title}</span>
              <span className="sr-only">: {STATE_WORD[s.state]}</span>
            </div>
          </li>
        ))}
      </ol>
      {told.length > 0 && (
        <ul aria-label={`${label} details`} className="flex flex-wrap gap-x-6 gap-y-1.5 border-t pt-3 text-xs text-muted-foreground">
          {told.map((s) => (
            <li key={s.key} className="min-w-0">
              <span className="font-medium text-card-foreground">{s.title}:</span> <span className={s.state === "stopped" ? "text-destructive" : undefined}>{s.detail}</span>
              {s.docs?.map((d) => (d.to
                ? <Link key={d.label} to={d.to} className="ml-1.5 font-medium text-primary hover:underline">{d.label}</Link>
                : <span key={d.label} className="ml-1.5 font-medium text-card-foreground">{d.label}</span>))}
            </li>
          ))}
        </ul>
      )}
      {next && <div className="border-t pt-3">{next}</div>}
    </Panel>
  );
}
