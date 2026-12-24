import type { DraftSet, PosDraft } from "@/lib/pos/draft";
import { cartRows, inCart, sizeCount, type CartRow, type CartView } from "@/lib/pos/priceCart";
import { billTotals, lineTotal, type BillLine, type PosItem } from "@/lib/pos/store";
import { inr } from "@/lib/format";

/** One row of the bill, ready to be shown: a line, or a whole set. The table and the phone cards show the same rows. */
export interface BillRow {
  row: CartRow; line: BillLine | null; set: DraftSet | null; parts: BillLine[]; item: PosItem | undefined;
  label: string; sku: string; name: string; size: string; colour: string; qty: number; uom: string; rate: number; pct: number | null; off: number; gst: number; amount: number; hsn: string;
  /** Pieces of it on this bill beyond what is here. */
  short: number;
  tags: string[];
  /** The quantity stays 1 (a marked piece). */
  single: boolean; locked: boolean; sizes: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** What tells the variants of an item apart: its size, or its quality (Basic, Premium) when it has no size. */
export const sizeName = (i: Pick<PosItem, "size" | "tier"> | undefined): string => i?.size || (i?.tier ? cap(i.tier) : "");
/** The item without its size: "Bath towel", "Shirt · Premium" when a size stands beside it. */
export const plainName = (i: Pick<PosItem, "name" | "print_name" | "size" | "tier">): string => [i.print_name?.trim() || i.name, i.size && i.tier && cap(i.tier)].filter(Boolean).join(" · ");

export function billRows(d: PosDraft, view: CartView): BillRow[] {
  const byId = new Map(view.items.map((i) => [i.id, i]));
  return cartRows(d.lines).map((row): BillRow => {
    if (row.kind === "set") {
      const parts = d.lines.filter((l) => l.bundle_ref === row.ref);
      const set = d.sets.find((s) => s.ref === row.ref) ?? null;
      const bundle = view.bundles.find((b) => b.id === set?.bundle_id);
      const name = set?.name ?? parts[0]?.bundle_name ?? "Set", n = set?.qty ?? 1;
      const amount = r2(parts.reduce((s, l) => s + lineTotal(l), 0));
      return {
        row, line: null, set, parts, item: undefined, label: name, sku: bundle?.code ?? "", name, size: bundle?.size ?? "", colour: "", qty: n, uom: "set", rate: set?.price ?? r2(amount / n), pct: null, off: 0,
        gst: billTotals(parts, 0).tax, amount, hsn: [...new Set(parts.map((p) => byId.get(p.variant_id)?.hsn_code).filter(Boolean))].join(", "),
        short: Math.max(0, ...parts.map((p) => { const i = byId.get(p.variant_id); return i ? inCart(d.lines, i.id) - i.available : 0; })),
        tags: [parts.map((p) => p.label).join(" + "), parts[0]?.student_name ? `For ${parts[0].student_name}` : ""].filter(Boolean), single: false, locked: true, sizes: 0,
      };
    }
    const l = d.lines[row.index], item = byId.get(l.variant_id);
    return {
      row, line: l, set: null, parts: [l], item, label: l.label, sku: item?.variant_sku ?? "", name: item ? plainName(item) : l.print_name?.trim() || l.label,
      size: sizeName(item), colour: item?.colour ?? "", qty: l.qty, uom: l.uom, rate: l.rate, pct: l.discount_pct ?? null, off: r2(l.discount + (l.promo_discount ?? 0)),
      gst: billTotals([l], 0).tax, amount: lineTotal(l), hsn: item?.hsn_code ?? l.hsn_code ?? "",
      short: item ? Math.max(0, +(inCart(d.lines, item.id) - item.available).toFixed(3)) : 0,
      tags: [l.piece_code ?? "", l.roll_no ? `Roll ${l.roll_no}` : "", l.note ?? "", l.student_name ? `For ${l.student_name}` : "", l.promo_discount ? l.promotion_name ?? "Offer" : "", l.original_rate != null ? `was ${inr(l.original_rate)}` : ""].filter(Boolean),
      single: !!l.piece_code, locked: Boolean(l.lock_discount || item?.lock_discount), sizes: item && !l.piece_code ? sizeCount(view, item) : 0,
    };
  });
}
