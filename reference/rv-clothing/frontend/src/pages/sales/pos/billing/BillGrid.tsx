import { type KeyboardEvent } from "react";
import { Trash2 } from "lucide-react";
import { formatQty } from "@/lib/format";
import { UOM_SHORT } from "@/lib/units";
import { cn } from "@/lib/utils";
import { EditBox } from "./EditBox";
import type { BillRow } from "./rows";

export type Col = "sku" | "name" | "size" | "qty" | "rate" | "dp" | "da";
/** The boxes of a line from left to right, as the arrows walk them. */
// eslint-disable-next-line react-refresh/only-export-components
export const COLS: Col[] = ["sku", "name", "size", "qty", "rate", "dp", "da"];
/** What is being typed to find an item (`sku`, `name`) or a size. */
export interface Typing { row: number; col: "sku" | "name" | "size"; text: string }
// eslint-disable-next-line react-refresh/only-export-components
export const cellId = (row: number, col: Col) => `bill-${row}-${col}`;
// eslint-disable-next-line react-refresh/only-export-components
export function goTo(row: number, col: Col): boolean {
  const el = document.getElementById(cellId(row, col)) as HTMLInputElement | null;
  if (!el) return false;
  el.focus(); el.select(); el.scrollIntoView({ block: "nearest", inline: "nearest" });
  return true;
}

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const HEADS: [string, string][] = [["No", "w-10 text-center"], ["SKU", "w-40"], ["Item name", "min-w-52"], ["Size", "w-20"], ["Colour", "w-24"], ["Qty", "w-20 text-right"], ["Unit", "w-12"], ["Rate", "w-24 text-right"], ["Dis %", "w-16 text-right"],
  ["Dis amt", "w-20 text-right"], ["GST", "w-20 text-right"], ["Amount", "w-28 text-right"], ["HSN", "w-20"], ["", "w-9"]];
const td = "h-7 border-b border-r px-2 py-0 last:border-r-0 whitespace-nowrap";
const box = "h-7 w-full min-w-0 bg-transparent px-1.5 text-sm outline-none focus:bg-primary/10 focus:ring-2 focus:ring-inset focus:ring-primary";
const num = "text-right tabular-nums";

/** The bill as a sheet: every line a row, an empty row under them to type or scan the next item into, and blank lines to the bottom. */
export function BillGrid({ billId, rows, cursor, typing, pendingQty, blankRows, canPrice, canOff, onTyping, onLook, onKey, onCommit, onCode, onCursor, onSize, onRemove, totals }: {
  billId: string; rows: BillRow[]; cursor: number; typing: Typing | null; pendingQty: number | null; blankRows: number; canPrice: boolean; canOff: (r: BillRow) => boolean;
  onTyping: (t: Typing) => void; onLook: () => void; onKey: (e: KeyboardEvent<HTMLInputElement>, row: number, col: Col) => void; onCommit: (row: number, col: Col, text: string) => boolean; onCode: (code: string) => void;
  onCursor: (row: number) => void; onSize: (row: number) => void; onRemove: (row: number) => void; totals: { qty: string; off: number; gst: number; amount: number };
}) {
  const find = (r: number, col: Typing["col"], value: string, label: string, extra?: string) => (
    <input id={cellId(r, col)} aria-label={`${label}, line ${r + 1}`} autoComplete="off" spellCheck={false} className={cn(box, extra)} role="combobox" aria-expanded={typing?.row === r && typing.col === col} aria-autocomplete="list"
      placeholder={r === 0 && !rows.length && col === "name" ? "Type or scan an item" : undefined}
      value={typing?.row === r && typing.col === col ? typing.text : value} onChange={(e) => onTyping({ row: r, col, text: e.target.value })}
      onFocus={(e) => { onCursor(r); e.currentTarget.select(); }} onBlur={onLook} onClick={col === "size" ? () => onSize(r) : undefined} onKeyDown={(e) => onKey(e, r, col)} />
  );
  const edit = (r: number, col: Col, value: string, label: string, extra: string, more?: { readOnly?: boolean; placeholder?: string; title?: string }) => (
    <EditBox id={cellId(r, col)} aria-label={`${label}, line ${r + 1}`} inputMode="decimal" className={cn(box, num, extra, more?.readOnly && "cursor-default")} value={value}
      onCommit={(text) => onCommit(r, col, text)} onCode={onCode} onKey={(e) => onKey(e, r, col)} onFocus={() => onCursor(r)} {...more} />
  );
  const last = rows.length;
  return (
    <div className="min-h-[14rem] flex-1 overflow-auto bg-card">
      <table data-bill-grid="" aria-label="Items on this bill" className="w-full min-w-[72rem] border-collapse text-sm">
        <thead className="sticky top-0 z-10"><tr>{HEADS.map(([h, w], i) => <th key={i} scope="col" className={cn("h-8 whitespace-nowrap border-b border-r bg-muted px-2 text-left text-[11px] font-semibold text-muted-foreground last:border-r-0", w)}>{h || <span className="sr-only">Remove</span>}</th>)}</tr></thead>
        <tbody>
          {rows.map((x, r) => (
            <tr key={`${billId}-${r}`} aria-label={x.label} data-bill-line="" onMouseDown={() => onCursor(r)} className={cn(r === cursor && "bg-primary/[0.04]")}>
              <td className={cn(td, "text-center text-xs text-muted-foreground")}>{r + 1}</td>
              <td className={cn(td, "p-0")}>{find(r, "sku", x.sku, "SKU", "text-xs tabular-nums")}</td>
              <td className={cn(td, "p-0")}><span className="flex min-w-0 items-center">{find(r, "name", x.name, "Item name", "min-w-24 flex-1 truncate font-medium")}{x.tags.length > 0 && <span className="max-w-[55%] shrink-0 truncate pr-1.5 text-[11px] text-muted-foreground" title={x.tags.join(" · ")}>{x.tags.join(" · ")}</span>}</span></td>
              <td className={cn(td, "p-0")}>{x.sizes > 1 ? find(r, "size", x.size || "Size", "Size", "cursor-pointer") : <span className="px-1.5">{x.size}</span>}</td>
              <td className={td}>{x.colour}</td>
              <td className={cn(td, "p-0")}>{edit(r, "qty", formatQty(x.qty), "Quantity", cn("font-semibold", x.short > 0 && "bg-destructive/10 text-destructive"), { readOnly: x.single })}</td>
              <td className={cn(td, "text-xs text-muted-foreground")}>{UOM_SHORT[x.uom] ?? x.uom}</td>
              <td className={cn(td, "p-0")}>{edit(r, "rate", money(x.rate), "Rate", "", { readOnly: !canPrice || !x.line, title: x.line ? "Change the price (Alt+P)" : "A set has one price" })}</td>
              <td className={cn(td, "p-0")}>{edit(r, "dp", x.pct ? String(x.pct) : "", "Discount per cent", "", { readOnly: !canOff(x), placeholder: "0", title: x.locked && x.line ? "No discount on this item" : undefined })}</td>
              <td className={cn(td, "p-0")}>{edit(r, "da", x.off > 0.004 ? money(x.off) : "", "Discount amount", "", { readOnly: !canOff(x), placeholder: "0.00", title: x.locked && x.line ? "No discount on this item" : undefined })}</td>
              <td className={cn(td, num)}>{money(x.gst)}</td>
              <td className={cn(td, num, "font-semibold")}>{money(x.amount)}</td>
              <td className={cn(td, "max-w-20 truncate tabular-nums")} title={x.hsn}>{x.hsn}</td>
              <td className={cn(td, "p-0 text-center")}><button type="button" tabIndex={-1} aria-label={`Remove ${x.label}`} title="Ctrl+Delete" onClick={() => onRemove(r)} className="rounded p-1 text-muted-foreground hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button></td>
            </tr>
          ))}
          {/* Its key never changes, so the box keeps the keyboard while scanned lines come in above it. */}
          <tr key={`${billId}-next`} data-bill-next="" className={cn(cursor === last && "bg-primary/[0.04]")}>
            <td className={cn(td, "text-center text-xs text-muted-foreground")}>{last + 1}</td>
            <td className={cn(td, "p-0")}>{find(last, "sku", "", "SKU", "tabular-nums")}</td>
            <td className={cn(td, "p-0")}>{find(last, "name", "", "Item name", "font-medium")}</td>
            {HEADS.slice(3).map((_, i) => <td key={i} className={td}>{i === 2 && pendingQty !== null && <span className="block text-right font-semibold text-primary">× {formatQty(pendingQty)}</span>}</td>)}
          </tr>
          {Array.from({ length: Math.max(0, blankRows - last - 1) }, (_, i) => (
            <tr key={`${billId}-blank-${i}`} aria-hidden onMouseDown={(e) => { e.preventDefault(); goTo(last, "name"); }}>{HEADS.map((_, c) => <td key={c} className={td}>{c === 0 && <span className="block text-center text-xs text-muted-foreground/40">{last + i + 2}</span>}</td>)}</tr>
          ))}
        </tbody>
        <tfoot className="sticky bottom-0 bg-muted text-sm font-semibold"><tr>
          <td className="h-8 border-t px-4 font-normal text-muted-foreground" colSpan={5}>{last} {last === 1 ? "item" : "items"}</td>
          <td className={cn("border-t px-2", num)}>{totals.qty}</td><td className="border-t" colSpan={3} /><td className={cn("border-t px-2", num)}>{money(totals.off)}</td>
          <td className={cn("border-t px-2", num)}>{money(totals.gst)}</td><td className={cn("border-t px-2", num)}>{money(totals.amount)}</td><td className="border-t" colSpan={2} />
        </tr></tfoot>
      </table>
    </div>
  );
}
