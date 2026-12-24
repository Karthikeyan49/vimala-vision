import { useEffect, useMemo, useState } from "react";
import { Package } from "lucide-react";
import { ChoiceChips, type Choice } from "@/components/forms";
import { inr } from "@/lib/format";
import { bundleLines, posPrice, type BillLine, type PosBundle, type PosItem } from "@/lib/pos/store";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";

export type ManualHit =
  | { kind: "item"; itemId: number; variants: PosItem[] }
  | { kind: "set"; bundle: PosBundle };

type StyleCard = {
  kind: "item";
  key: string;
  itemId: number;
  name: string;
  subtitle: string;
  category: string;
  isFabric: boolean;
  isHostel: boolean;
  variants: PosItem[];
  hasPrice: boolean;
  priceLabel: string;
  stockLabel: string;
  outOfStock: boolean;
  onBill: number;
  uom: string;
  searchText: string;
};

type SetCard = {
  kind: "set";
  key: string;
  bundle: PosBundle;
  name: string;
  subtitle: string;
  hasPrice: boolean;
  priceLabel: string;
  stockLabel: string;
  outOfStock: boolean;
  onBill: number;
  searchText: string;
};

type PickerCard = StyleCard | SetCard;

const isHostelVariant = (v: PosItem) => v.item_type === "essential" || (!v.barcode && v.item_type === "accessory");

function sizeSummary(vs: PosItem[], isFabric: boolean): string {
  if (vs.length === 1) {
    const v = vs[0];
    if (isFabric) return "By the metre";
    const parts = [v.size && `Size ${v.size}`, v.colour, v.tier && v.tier[0].toUpperCase() + v.tier.slice(1)].filter(Boolean);
    return parts.length ? parts.join(" · ") : v.category || v.variant_sku;
  }
  const tiers = [...new Set(vs.map((v) => v.tier).filter(Boolean) as string[])];
  if (tiers.length > 1) return `${tiers.length} qualities`;
  const sizes = [...new Set(vs.map((v) => v.size).filter(Boolean) as string[])];
  if (sizes.length >= 2) return `${sizes[0]}–${sizes[sizes.length - 1]} · ${vs.length} sizes`;
  if (sizes.length === 1) return `${sizes[0]} · ${vs.length} options`;
  return `${vs.length} options`;
}

function formatOnBill(n: number, uom: string): string {
  const clean = +n.toFixed(3);
  return uom === "m" ? `on bill: ${qty(clean, "m")}` : `on bill: ${clean}`;
}

export function ManualPicker({
  items,
  bundles,
  offerSchool,
  search,
  qtyForPrice,
  lines,
  sets,
  onPick,
}: {
  items: PosItem[];
  bundles: PosBundle[];
  offerSchool: number | null;
  search: string;
  qtyForPrice: number;
  lines: BillLine[];
  sets: { ref: string; bundle_id: number; qty: number }[];
  onPick: (hit: ManualHit) => void;
}) {
  const [chip, setChip] = useState<string>("all");

  const { styleCards, setCards, chipOptions } = useMemo(() => {
    const byItem = new Map<number, PosItem[]>();
    for (const item of items) {
      if (offerSchool && item.school_id && item.school_id !== offerSchool) continue;
      const list = byItem.get(item.item_id);
      if (list) list.push(item);
      else byItem.set(item.item_id, [item]);
    }

    const styles: StyleCard[] = [];
    for (const [itemId, raw] of byItem) {
      const sorted = [...raw].sort((a, b) =>
        (a.size ?? a.tier ?? a.label).localeCompare(b.size ?? b.tier ?? b.label, undefined, { numeric: true }),
      );
      const isFabric = sorted.some((v) => v.uom === "m");
      const isHostel = !isFabric && sorted.some(isHostelVariant);
      const category = !isFabric && !isHostel ? (sorted[0].category?.trim() ?? "") : "";
      // As the typed search does: the variant with this school's rate; adding works the price out again.
      const pricedVariants = sorted.map((v) => ({ ...v, rate: posPrice(v, offerSchool, qtyForPrice)?.rate ?? 0 }));
      const rates = sorted
        .map((v) => posPrice(v, offerSchool, qtyForPrice))
        .filter((p): p is NonNullable<typeof p> => Boolean(p && p.rate > 0))
        .map((p) => p.rate);
      const hasPrice = rates.length > 0;
      const lo = hasPrice ? Math.min(...rates) : 0;
      const hi = hasPrice ? Math.max(...rates) : 0;
      const basePrice = !hasPrice ? "No price" : lo === hi ? inr(lo) : `${inr(lo, 0)}–${inr(hi, 0)}`;
      const priceLabel = hasPrice && isFabric ? `${basePrice} / m` : basePrice;
      const totalAvail = sorted.reduce((s, v) => s + Math.max(0, v.available), 0);
      const uom = sorted[0].uom;
      const variantIds = new Set(sorted.map((v) => v.id));
      const onBill = lines
        .filter((l) => !l.bundle_ref && variantIds.has(l.variant_id))
        .reduce((s, l) => s + l.qty, 0);
      const searchText = sorted
        .flatMap((v) => [v.name, v.label, v.short_name ?? "", v.sku, v.variant_sku, v.barcode ?? "", v.category])
        .join(" ")
        .toLowerCase();

      styles.push({
        kind: "item",
        key: `i-${itemId}`,
        itemId,
        name: sorted[0].name,
        subtitle: sizeSummary(sorted, isFabric),
        category,
        isFabric,
        isHostel,
        variants: pricedVariants,
        hasPrice,
        priceLabel,
        stockLabel: totalAvail > 0 ? `${qty(totalAvail, uom)} here` : "0 here",
        outOfStock: totalAvail <= 0,
        onBill,
        uom,
        searchText,
      });
    }
    styles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const bundleCards: SetCard[] = bundles.map((bundle) => {
      const stockedItem = bundle.stocked && bundle.variant_id ? items.find((i) => i.id === bundle.variant_id) : undefined;
      const hasPrice = bundle.stocked && bundle.variant_id
        ? Boolean(stockedItem && posPrice(stockedItem, offerSchool, qtyForPrice))
        : bundle.price > 0 && bundleLines(bundle, Math.max(1, Math.round(qtyForPrice)), items, "preview", offerSchool).length > 0;
      const onBill = bundle.stocked && bundle.variant_id
        ? lines.filter((l) => !l.bundle_ref && l.variant_id === bundle.variant_id).reduce((s, l) => s + l.qty, 0)
        : sets.filter((s) => s.bundle_id === bundle.id).reduce((sum, s) => sum + s.qty, 0);
      const subParts = [bundle.kind === "set" ? "Set" : "Package", bundle.tier, `${bundle.parts.length} pieces`].filter(Boolean);
      return {
        kind: "set",
        key: `s-${bundle.id}`,
        bundle,
        name: bundle.name,
        subtitle: subParts.join(" · "),
        hasPrice,
        priceLabel: hasPrice ? inr(bundle.price) : "No price",
        stockLabel: `${bundle.available} can be made`,
        outOfStock: bundle.available <= 0,
        onBill,
        searchText: `${bundle.name} ${bundle.code} ${bundle.barcode ?? ""}`.toLowerCase(),
      };
    });

    const categories = [...new Set(styles.map((s) => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const hasFabric = styles.some((s) => s.isFabric);
    const hasHostel = styles.some((s) => s.isHostel);

    const options: Choice<string>[] = [{ value: "all", label: "All" }];
    for (const c of categories) options.push({ value: `cat:${c}`, label: c });
    if (bundleCards.length > 0) options.push({ value: "sets", label: "Sets & packages" });
    if (hasFabric) options.push({ value: "fabric", label: "Fabric" });
    if (hasHostel) options.push({ value: "hostel", label: "Hostel items" });

    return { styleCards: styles, setCards: bundleCards, chipOptions: options };
  }, [items, bundles, offerSchool, qtyForPrice, lines, sets]);

  const activeChip = chipOptions.some((o) => o.value === chip) ? chip : "all";
  useEffect(() => {
    if (activeChip !== chip) setChip(activeChip);
  }, [activeChip, chip]);

  const visible = useMemo<PickerCard[]>(() => {
    let list: PickerCard[];
    if (activeChip === "all") list = [...styleCards, ...setCards];
    else if (activeChip === "sets") list = setCards;
    else if (activeChip === "fabric") list = styleCards.filter((s) => s.isFabric);
    else if (activeChip === "hostel") list = styleCards.filter((s) => s.isHostel);
    else if (activeChip.startsWith("cat:")) {
      const cat = activeChip.slice(4);
      list = styleCards.filter((s) => s.category === cat);
    } else list = [];

    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => c.searchText.includes(q));
  }, [activeChip, styleCards, setCards, search]);

  return (
    <div className="space-y-2 rounded-lg border bg-muted/15 p-2.5" aria-label="Manual item picker">
      <ChoiceChips
        ariaLabel="Item type"
        value={activeChip}
        onChange={(v) => setChip(String(v))}
        options={chipOptions}
        className="[&>button]:min-h-10 sm:[&>button]:min-h-8"
      />
      <div className="max-h-[22rem] overflow-y-auto pr-0.5">
        {visible.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No items match</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {visible.map((c) => {
              const disabledReason = c.hasPrice ? undefined : "No price for this school and quantity";
              return (
                <button
                  key={c.key}
                  type="button"
                  disabled={!c.hasPrice}
                  title={disabledReason ?? c.name}
                  onClick={() => {
                    if (!c.hasPrice) return;
                    if (c.kind === "set") onPick({ kind: "set", bundle: c.bundle });
                    else onPick({ kind: "item", itemId: c.itemId, variants: c.variants });
                  }}
                  className={cn(
                    "relative flex min-h-[5.5rem] flex-col justify-between gap-1.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    !c.hasPrice
                      ? "cursor-not-allowed border-border bg-muted/40 opacity-55"
                      : cn(
                          "cursor-pointer bg-card hover:border-primary/60 hover:bg-primary/[0.04]",
                          c.onBill > 0 ? "border-primary/60 ring-1 ring-primary/20" : "border-input",
                        ),
                  )}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-start justify-between gap-1">
                      <span className="line-clamp-2 text-sm font-semibold leading-snug text-foreground">
                        {c.kind === "set" && <Package className="mr-1 inline h-3.5 w-3.5 text-violet-600" />}
                        {c.name}
                      </span>
                    </div>
                    <span className="block truncate text-xs text-muted-foreground" title={c.subtitle}>
                      {c.subtitle}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-end justify-between gap-1 pt-0.5">
                    <span className={cn("text-sm font-bold tabular-nums", !c.hasPrice && "text-muted-foreground")}>
                      {c.priceLabel}
                    </span>
                    <span className={cn("text-[11px] tabular-nums", c.outOfStock ? "font-semibold text-red-600" : "text-muted-foreground")}>
                      {c.stockLabel}
                    </span>
                  </div>
                  {c.onBill > 0 && (
                    <span className="inline-flex w-fit rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground">
                      {formatOnBill(c.onBill, c.kind === "item" ? c.uom : "set")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
