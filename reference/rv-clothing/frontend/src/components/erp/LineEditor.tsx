import { Fragment, useId, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTableCards } from "@/hooks/useTableCards";
import { FieldLabelContext } from "@/lib/fieldLabel";
import { cn } from "@/lib/utils";
import "@/styles/card-table.css";

export interface LineColumn<L> {
  label: string;
  /** Tailwind width, e.g. "w-28"; the item column is usually left to grow. */
  width?: string;
  align?: "right";
  render: (line: L, update: (patch: Partial<L>) => void, index: number) => ReactNode;
}

/**
 * The "SKU / size / qty" grid of a form (PO lines, transfer lines, order lines,
 * work-order size mix). Rows are plain objects owned by the form. Where the boxes do not fit beside each other
 * (a phone, a form with a summary) each line becomes a card: the item on top, its boxes under it.
 */
/** The growing column (the item): it takes the room that is left, and a long name goes on two lines instead of pushing the rate out of sight. */
const GROW = "min-w-[12rem] max-w-0 [[data-cards]_&]:min-w-0 [[data-cards]_&]:max-w-none [&_[role=combobox]]:h-auto [&_[role=combobox]]:min-h-10 [&_[role=combobox]]:min-w-0 [&_[role=combobox]>span]:line-clamp-2 [&_[role=combobox]>span]:whitespace-normal";
const grows = (width?: string) => !/(^|\s)w-/.test(width ?? "");

export function LineEditor<L>({ lines, onChange, columns, blank, addLabel = "Add line", footer, minRows = 1, below }: {
  lines: L[];
  onChange: (lines: L[]) => void;
  columns: LineColumn<L>[];
  blank?: () => L;
  addLabel?: string;
  footer?: ReactNode;
  minRows?: number;
  /** A full-width row under a line (a size grid for the item on it); nothing when it returns null. */
  below?: (line: L, update: (patch: Partial<L>) => void, index: number) => ReactNode;
}) {
  const update = (i: number, patch: Partial<L>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  // Each cell's controls are named by their column heading ("Qty", "Rate ₹"), as a Field's label names its control.
  const uid = useId();
  const headId = (ci: number) => `${uid}-col${ci}`;
  const { box, cards } = useTableCards(columns.length, true);
  const growing = columns.findIndex((c) => c.align !== "right" && grows(c.width));
  return (
    <div className="space-y-2">
      <div ref={box} data-card-table="" data-line-table="" data-cards={cards ? "" : undefined} className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              {columns.map((c, ci) => <th key={ci} id={c.label ? headId(ci) : undefined} className={cn("whitespace-nowrap px-2 py-2 text-left text-xs font-medium text-muted-foreground", c.width, c.align === "right" && "text-right")}>{c.label}</th>)}
              {blank && <th className="w-10" />}
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const extra = below?.(l, (p) => update(i, p), i);
              return (
                <Fragment key={i}>
                  <tr className="border-t align-top">
                    {columns.map((c, ci) => (
                      <td key={ci} data-label={c.label || undefined} data-control={c.label ? undefined : ""} className={cn("px-2 py-1.5", ci === growing && GROW, c.width, c.align === "right" && "text-right")}>
                        <FieldLabelContext.Provider value={c.label ? { labelId: headId(ci), descId: null } : null}>{c.render(l, (p) => update(i, p), i)}</FieldLabelContext.Provider>
                      </td>
                    ))}
                    {blank && (
                      <td data-control="" data-line-remove="" className="px-1 py-1.5">
                        <Button
                          type="button"
                          data-form-edit=""
                          size="icon"
                          variant="destructiveOutline"
                          className="h-8 w-8"
                          disabled={lines.length <= minRows}
                          title={lines.length <= minRows ? `At least ${minRows} ${minRows === 1 ? "line" : "lines"} required` : "Remove line"}
                          onClick={() => onChange(lines.filter((_, j) => j !== i))}
                          aria-label="Remove line"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    )}
                  </tr>
                  {extra ? <tr><td colSpan={columns.length + (blank ? 1 : 0)} className="px-2 pb-2">{extra}</td></tr> : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {blank ? <Button type="button" data-form-edit="" size="sm" variant="outline" onClick={() => onChange([...lines, blank()])}><Plus className="h-4 w-4" /> {addLabel}</Button> : <span />}
        {footer}
      </div>
    </div>
  );
}

export default LineEditor;
