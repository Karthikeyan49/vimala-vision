import type { KeyboardEvent, ReactNode } from "react";
import { Minus, Plus, ScanBarcode, Trash2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { formatQty, inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EditBox } from "./EditBox";
import type { BillRow } from "./rows";

export const ENTRY_ID = "bill-entry";
const step = "inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input bg-card hover:border-primary/60 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** One box to type or scan into, for the phone and for the tiles. */
export function EntryBox({ text, pendingQty, onText, onKey, children }: { text: string; pendingQty: number | null; onText: (t: string) => void; onKey: (e: KeyboardEvent<HTMLInputElement>) => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input id={ENTRY_ID} aria-label="Barcode or item" autoComplete="off" className={cn("h-11 pl-10 text-base", pendingQty !== null && "pr-20")} placeholder="Type or scan an item" value={text} onChange={(e) => onText(e.target.value)} onKeyDown={onKey} />
        {pendingQty !== null && <span className="absolute right-3 top-1/2 -translate-y-1/2 rounded bg-primary px-2 py-0.5 text-xs font-bold text-primary-foreground">× {formatQty(pendingQty)}</span>}
        {!!text && pendingQty === null && <button type="button" aria-label="Clear" onClick={() => onText("")} className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>}
      </div>
      {children}
    </div>
  );
}

/** The bill as cards: for a phone, and beside the tiles, where fingers do the work. */
export function BillCards({ rows, selected, empty, onSelect, onStep, onQty, onCode, onSize, onRemove }: {
  rows: BillRow[]; selected: number; empty: string; onSelect: (r: number) => void; onStep: (r: number, dir: 1 | -1) => void; onQty: (r: number, text: string) => boolean; onCode: (code: string) => void; onSize: (r: number) => void; onRemove: (r: number) => void;
}) {
  if (!rows.length) return <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul aria-label="Items on this bill" className="divide-y rounded-lg border bg-card">
      {rows.map((x, r) => (
        <li key={r} aria-label={x.label} data-bill-line="" onClick={() => onSelect(r)} className={cn("space-y-2 px-3 py-2.5", r === selected && "bg-primary/[0.06]")}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{x.name}</p>
              <p className="text-xs tabular-nums text-muted-foreground">{[`${inr(x.rate)} a ${x.uom === "m" ? "metre" : x.uom === "set" ? "set" : "piece"}`, x.colour, x.sku, ...x.tags].filter(Boolean).join(" · ")}</p>
              {x.off > 0.004 && <p className="text-xs text-success">Discount −{inr(x.off)}{x.pct ? ` (${x.pct}%)` : ""}</p>}
            </div>
            <p className="shrink-0 text-right text-sm font-semibold tabular-nums">{inr(x.amount)}</p>
          </div>
          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            {/* One less than one takes the item off the bill. */}
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className={step} aria-label={`Less ${x.label}`} onClick={() => { onSelect(r); onStep(r, -1); }}><Minus className="h-4 w-4" /></button>
              <EditBox aria-label={`Quantity of ${x.label}`} inputMode="decimal" readOnly={x.single} value={formatQty(x.qty)} onCommit={(text) => onQty(r, text)} onCode={onCode}
                className={cn("h-10 w-14 rounded-md border border-input bg-field px-1 text-center text-sm font-semibold tabular-nums outline-none focus:ring-2 focus:ring-ring", x.short > 0 && "text-destructive")} />
              <button type="button" className={step} aria-label={`More ${x.label}`} onClick={() => { onSelect(r); onStep(r, 1); }}><Plus className="h-4 w-4" /></button>
            </span>
            {x.sizes > 1 && <button type="button" onClick={() => { onSelect(r); onSize(r); }} className="min-h-10 min-w-0 truncate rounded-md border border-input bg-card px-3 text-sm hover:border-primary/60">{x.size || "Size"}</button>}
            <button type="button" className={cn(step, "ml-auto text-muted-foreground hover:text-destructive")} aria-label={`Remove ${x.label}`} onClick={() => onRemove(r)}><Trash2 className="h-4 w-4" /></button>
          </div>
        </li>
      ))}
    </ul>
  );
}
