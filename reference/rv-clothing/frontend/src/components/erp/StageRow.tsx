import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface Stage { value: string; label: string; count?: number }

/**
 * "How every order moves": the stages a document passes through, each with how many are there now. Pressing one shows
 * only those, pressing it again shows all: it stands above the list instead of status tabs.
 */
export function StageRow({ title, stages, value, onChange }: { title: string; stages: Stage[]; value: string; onChange: (value: string) => void }) {
  return (
    <section data-stage-row="" aria-label={title} className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {value && <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>Show all</Button>}
      </div>
      <ol className="mt-2">
        {stages.map((s, i) => {
          const on = s.value === value;
          return (
            <li key={s.value} className="flex min-w-40 flex-1 items-stretch gap-1">
              <button type="button" aria-pressed={on} onClick={() => onChange(on ? "" : s.value)}
                className={cn("flex-1 cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  on ? "border-primary bg-primary/10" : s.count ? "bg-card" : "bg-muted/40")}>
                <span className={cn("block text-lg font-semibold tabular-nums", s.count ? "text-primary" : "text-muted-foreground")}>{s.count ?? "–"}</span>
                <span className="block text-xs text-muted-foreground">{s.label}</span>
              </button>
              {i < stages.length - 1 && <ChevronRight className="h-4 w-4 shrink-0 self-center text-muted-foreground/50" aria-hidden />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The same way in small, beside the status in a list: one dot per stage, filled up to where the document is. */
export function StageDots({ at, of }: { at: number; of: number }) {
  return (
    <span aria-hidden className="inline-flex shrink-0 gap-1">
      {Array.from({ length: of }, (_, i) => <span key={i} className={cn("h-1.5 w-1.5 rounded-full", i <= at ? "bg-primary" : "bg-border")} />)}
    </span>
  );
}
