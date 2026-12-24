import { useRef, useState } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { parseRollLengths } from "./rollLengthHelpers";

type ChipRun = { length: number; start: number; count: number };

function groupRollRuns(values: number[]): ChipRun[] {
  const runs: ChipRun[] = [];
  for (let i = 0; i < values.length; i++) {
    const length = values[i];
    const last = runs[runs.length - 1];
    if (last && last.length === length) last.count += 1;
    else runs.push({ length, start: i, count: 1 });
  }
  return runs;
}

/**
 * Roll lengths typed one after another ("100 ⏎ 98.5 ⏎") or via shorthand ("20x50 ⏎").
 * Each Enter, comma, or blur adds rolls; Backspace on an empty box removes the last roll.
 */
export function RollLengths({ value, onChange, autoFocus, className, placeholder = "Length in metres or 20x50", expected }: {
  value: number[]; onChange: (v: number[]) => void; autoFocus?: boolean; className?: string; placeholder?: string; expected?: number;
}) {
  const [draft, setDraft] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const add = () => {
    const parts = parseRollLengths(draft);
    if (parts.length) {
      onChange([...value, ...parts]);
      setDraft("");
    } else if (!draft.trim()) {
      setDraft("");
    }
  };
  const fmtM = (n: number) => (Math.round(n * 1000) / 1000).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  const total = Math.round(value.reduce((s, n) => s + n, 0) * 1000) / 1000;
  const runs = groupRollRuns(value);
  const hasExpected = expected != null && Number.isFinite(expected) && expected > 0;
  const diff = hasExpected ? Math.round((expected - total) * 1000) / 1000 : 0;
  const statusTone = diff === 0 ? "text-success" : diff > 0 ? "text-warning" : "text-destructive";
  const statusText = diff === 0 ? "complete" : diff > 0 ? `${fmtM(diff)} m to go` : `${fmtM(Math.abs(diff))} m over`;

  return (
    <div className={cn("flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-card px-2 py-1", className)} onClick={() => box.current?.focus()}>
      {runs.map((run) =>
        run.count > 6 ? (
          <span key={`run-${run.start}`} className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium tabular-nums text-primary">
            <span>{run.count} × {run.length} m</span>
            <button type="button" tabIndex={-1} aria-label={`Remove ${run.count} rolls of ${run.length} m`}
              className="cursor-pointer rounded p-0.5 transition-colors hover:bg-primary/20"
              onClick={(e) => { e.stopPropagation(); onChange(value.filter((_, idx) => idx < run.start || idx >= run.start + run.count)); }}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ) : (
          Array.from({ length: run.count }, (_, offset) => {
            const idx = run.start + offset;
            return (
              <span key={`roll-${idx}`} className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium tabular-nums text-primary">
                {run.length} m
                <button type="button" tabIndex={-1} aria-label={`Remove roll ${idx + 1}`}
                  className="cursor-pointer rounded p-0.5 transition-colors hover:bg-primary/20"
                  onClick={(e) => { e.stopPropagation(); onChange(value.filter((_, j) => j !== idx)); }}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })
        ),
      )}
      <Input data-own-enter="" ref={box} autoFocus={autoFocus} value={draft} placeholder={value.length ? "" : placeholder}
        className={cn("h-7 border-0 px-1 shadow-none focus-visible:ring-0", value.length ? "min-w-[8rem] flex-1" : "w-full min-w-0 flex-1")}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.\s,xX×*]/g, ""))}
        onKeyUp={(e) => { if (e.key === ",") add(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); add(); }
          else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={add} />
      {value.length > 0 && (
        <span className="ml-auto flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{value.length} roll{value.length === 1 ? "" : "s"} · <strong className="text-foreground tabular-nums">{fmtM(total)} m</strong></span>
          {hasExpected && (
            <span data-testid="roll-target-status" className={cn("font-medium tabular-nums", statusTone)}>
              {fmtM(total)} of {fmtM(expected)} m listed · {statusText}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export default RollLengths;
