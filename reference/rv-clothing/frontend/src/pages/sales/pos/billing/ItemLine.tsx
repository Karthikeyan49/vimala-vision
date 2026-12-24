import type { ReactNode } from "react";
import { BadgePercent, IndianRupee, PackageOpen, UserRound, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatQty, inr } from "@/lib/format";
import { inCart, type CartView } from "@/lib/pos/priceCart";
import { lineTaxRate, type BillLine } from "@/lib/pos/store";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { BillRow } from "./rows";

const Fact = ({ label, children, bad }: { label: string; children: ReactNode; bad?: boolean }) => <span className="whitespace-nowrap">{label} <strong className={cn("font-semibold text-foreground", bad && "text-destructive")}>{children}</strong></span>;

/** One line about the chosen item: what is here, what stays after this bill, the godown, the rack and its GST, and what can be done to the line. */
export function ItemLine({ row, lines, view, busy, salesperson, canBring, canChild, onBring, onSwap, onDiscount, onPrice, onSales, onChild }: {
  row: BillRow | undefined; lines: BillLine[]; view: CartView; busy: boolean; salesperson: string | null; canBring: boolean; canChild: boolean;
  onBring: (n: number) => void; onSwap: (part: number, to: number) => void; onDiscount: () => void; onPrice: () => void; onSales: () => void; onChild: () => void;
}) {
  const strip = "flex min-h-9 flex-wrap items-center gap-x-5 gap-y-1.5 border-y bg-muted/40 px-4 py-1.5 text-sm text-muted-foreground";
  if (!row) return <div className={strip} aria-live="polite">Type a few letters or scan, Enter takes the item. Enter on an empty line goes to the customer, then payment.</div>;
  const { item, line, set } = row;
  const godown = item?.godown_available ?? 0;
  const bring = Math.min(item?.uom === "m" ? row.short : Math.ceil(row.short), godown);
  const bundle = set && view.bundles.find((b) => b.id === set.bundle_id);
  const loyalty = line?.loyalty_discount ?? 0;
  const seller = row.parts[0]?.salesperson_name ?? null, child = row.parts[0]?.student_name ?? null;
  return (
    <div className={strip} aria-live="polite" data-item-line="">
      <strong className="font-semibold text-foreground">{row.label}</strong>
      {item && (row.short > 0 ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-destructive">Only {qty(Math.max(0, item.available), item.uom)} in this shop, {qty(row.short, item.uom)} short.</span>
          <span>{godown > 0 ? `The godown has ${qty(godown, item.uom)}.` : "The godown has none."}</span>
          {canBring && bring > 0 && <Button type="button" size="sm" className="h-7" disabled={busy} onClick={() => onBring(bring)}><PackageOpen className="h-4 w-4" /> Bring {qty(bring, item.uom)}</Button>}
        </span>
      ) : <>
        <Fact label="In shop">{formatQty(item.available)}</Fact>
        <Fact label="After this bill">{formatQty(+(item.available - inCart(lines, item.id)).toFixed(3))}</Fact>
        <Fact label="Godown">{formatQty(godown)}</Fact>
      </>)}
      {item?.rack && <Fact label="Rack">{item.rack}</Fact>}
      {line && <span className="whitespace-nowrap">GST {lineTaxRate(line, line.qty * line.rate - row.off)}%</span>}
      {loyalty > 0.004 && <span className="text-success">Loyalty −{inr(loyalty)}</span>}
      {!!line?.promo_discount && <span className="text-success">{line.promotion_name ?? "Offer"} −{inr(line.promo_discount)}</span>}
      {line?.discount_reason && <span>{line.discount_reason}</span>}
      {set && <>
        {bundle && <Fact label="Can be made here" bad={bundle.available < set.qty}>{bundle.available}</Fact>}
        {(bundle?.parts ?? []).map((p) => {
          const own = view.items.find((i) => i.id === p.variant_id);
          const sizes = own ? view.items.filter((i) => i.item_id === own.item_id && i.tier === own.tier && i.colour === own.colour && i.size) : [];
          if (!own || sizes.length < 2) return null;
          return (
            <label key={p.variant_id} className="inline-flex items-center gap-1.5">{own.short_name || own.name}
              <select data-set-size="" aria-label={`Size of ${own.name} in ${row.name}`} className="h-7 rounded-md border border-input bg-card px-1.5 text-sm text-foreground max-sm:h-10" value={set.swaps?.[p.variant_id] ?? p.variant_id} onChange={(e) => onSwap(p.variant_id, Number(e.target.value))}>
                {sizes.map((i) => <option key={i.id} value={i.id}>{i.size} ({qty(i.available, i.uom)})</option>)}
              </select>
            </label>
          );
        })}
      </>}
      <span className="ml-auto flex flex-wrap gap-1.5">
        {line && <Tool onClick={onDiscount} title="Discount on this line (Alt+D)" icon={<BadgePercent />}>Discount</Tool>}
        {line && <Tool onClick={onPrice} title="Change the price of this line (Alt+P)" icon={<IndianRupee />}>Price</Tool>}
        {(view.catalog.salespeople ?? []).length > 0 && <Tool onClick={onSales} on={!!seller} title="Sales person of this line (Alt+S)" icon={<Users />}>{seller ?? salesperson ?? "Sales person"}</Tool>}
        {canChild && <Tool onClick={onChild} on={!!child} title="These pieces are for another child" icon={<UserRound />}>{child ? `For ${child}` : "Other child"}</Tool>}
      </span>
    </div>
  );
}

const Tool = ({ onClick, title, icon, on, children }: { onClick: () => void; title: string; icon: ReactNode; on?: boolean; children: ReactNode }) => (
  <button type="button" tabIndex={-1} title={title} onClick={onClick} className={cn("inline-flex h-7 max-w-44 cursor-pointer items-center gap-1 rounded-md border bg-card px-2 text-xs text-foreground transition-colors hover:border-primary/60 hover:text-primary max-sm:h-10 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0", on && "border-primary/50 bg-primary/10 font-medium text-primary")}>{icon}<span className="truncate">{children}</span></button>
);
