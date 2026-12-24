import { NumberStepper } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { formatDateTime, formatQty } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { StageProgress } from "./jobwork";
import { expectedQuantities, stageDoneTotal, stageOverruns, type StageQuantities } from "./stageQuantities";

/** Shared by the ERP action dialog and the unit phone app. No rates or amounts belong here. */
export function StageSizeEntry({ progress, values, onChange, mobile = false, disabled = false }: {
  progress: StageProgress; values: StageQuantities; onChange: (values: StageQuantities) => void; mobile?: boolean; disabled?: boolean;
}) {
  const total = stageDoneTotal(values);
  const priorDone = progress.lines.reduce((sum, l) => sum + (l.done ?? 0), 0);
  const cumulative = priorDone + total;
  const hasPriorDone = priorDone > 0;
  const short = Math.max(0, progress.expected_total - cumulative);
  const overruns = stageOverruns(progress, values);
  const doneInput = (l: StageProgress["lines"][number]) => (
    <NumberStepper
      uom="pc"
      min={0}
      value={values[l.variant_id] ?? ""}
      disabled={disabled}
      aria-label={`${progress.label} done, size ${l.size}`}
      onChange={(n) => onChange({ ...values, [l.variant_id]: n })}
      className={mobile ? "min-h-12" : undefined}
    />
  );
  return <div className="space-y-3">
    <p className="text-sm font-medium">Pieces finished in {progress.label}</p>
    {progress.lines.some((l) => l.expected_from_stage) && <p className="text-xs text-muted-foreground">Expected pieces follow the quantities finished in earlier stages, up to the planned size quantities.</p>}
    {mobile ? <div className="space-y-2">
      {progress.lines.map((l) => {
        const prev = l.done ?? 0;
        const rem = l.remaining ?? Math.max(0, l.expected - prev);
        return <div key={l.variant_id} className="space-y-2 rounded-lg border bg-card p-3">
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <strong>Size {l.size}</strong>
            <span>Expected {formatQty(l.expected)}{hasPriorDone ? ` · Done ${formatQty(prev)} · Left ${formatQty(rem)}` : ""}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm">Done</span>{doneInput(l)}</div>
        </div>;
      })}
    </div> : <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm" aria-label={`${progress.label} size progress`}>
        <thead className="bg-muted/40">
          <tr>
            <th className="p-2 text-left">Size</th>
            <th className="p-2 text-right">Expected</th>
            {hasPriorDone && <th className="p-2 text-right">Already done</th>}
            {hasPriorDone && <th className="p-2 text-right">Remaining</th>}
            <th className="w-36 min-w-[9rem] p-2 text-right">Done</th>
          </tr>
        </thead>
        <tbody>{progress.lines.map((l) => {
          const prev = l.done ?? 0;
          const rem = l.remaining ?? Math.max(0, l.expected - prev);
          return <tr key={l.variant_id} className="border-t">
            <th scope="row" className="p-2 text-left font-medium">{l.size}</th>
            <td className="p-2 text-right tabular-nums">{formatQty(l.expected)}</td>
            {hasPriorDone && <td className="p-2 text-right tabular-nums">{formatQty(prev)}</td>}
            {hasPriorDone && <td className="p-2 text-right tabular-nums">{formatQty(rem)}</td>}
            <td className="p-2">{doneInput(l)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    <p role="status" aria-live="polite" className={cn("rounded-lg border p-3 text-sm font-semibold tabular-nums", overruns.length > 0 || short > 0 ? "border-warning/50 bg-warning/10 text-foreground" : "bg-muted/30")}>
      Done {formatQty(cumulative)} of {formatQty(progress.expected_total)} expected{hasPriorDone ? ` (${formatQty(priorDone)} earlier + ${formatQty(total)} now)` : ""}
      {overruns.length > 0 && <span className="block text-xs font-normal">Over expected on size {overruns.map((l) => `${l.size} (${(l.done ?? 0) + (Number(values[l.variant_id]) || 0)} vs ${l.expected})`).join(", ")} — add an overrun reason below.</span>}
      {overruns.length === 0 && short > 0 && <span className="block text-xs font-normal">{formatQty(short)} short — add a note explaining the shortage.</span>}
    </p>
    <Button type="button" variant="outline" className={mobile ? "min-h-12 w-full" : undefined} disabled={disabled} onClick={() => onChange(expectedQuantities(progress))}>All done as expected</Button>
  </div>;
}

export function StageProgressTables({ progress }: { progress: StageProgress[] }) {
  return <div className="space-y-4">{progress.map((p) => <section key={p.stage} aria-label={`${p.label} progress`} className="space-y-2 rounded-lg border p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
      <h4 className="font-semibold">{p.label}{!p.finished ? " · In progress" : ""}</h4>
      <span className={cn("tabular-nums", (p.short ?? 0) > 0 && "font-semibold text-warning")}>
        Done {p.done_total === null ? "—" : formatQty(p.done_total)} of {formatQty(p.expected_total)} expected
        {p.finished && p.short !== null ? ` · ${formatQty(p.short)} short` : !p.finished && p.remaining_total != null ? ` · ${formatQty(p.remaining_total)} remaining` : ""}
      </span>
    </div>
    {p.finished_at && <p className="text-xs text-muted-foreground">{formatDateTime(p.finished_at)}{p.by_name ? ` · ${p.by_name}` : ""}</p>}
    {p.finished && !p.per_size && <p className="text-xs text-muted-foreground">Size quantities were not recorded for this stage.</p>}
    <MiniTable rows={p.lines} columns={[
      { label: "Size", render: (l) => l.size },
      { label: "Expected", align: "right", render: (l) => formatQty(l.expected) },
      { label: "Done", align: "right", render: (l) => l.done === null ? "—" : formatQty(l.done) },
      p.finished
        ? { label: "Short", align: "right", render: (l) => l.done !== null ? formatQty(Math.max(0, l.expected - l.done)) : "—" }
        : { label: "Remaining", align: "right", render: (l) => l.done === null ? "—" : formatQty(l.remaining ?? Math.max(0, l.expected - l.done)) },
    ]} />
  </section>)}</div>;
}
