/** Finding an item from a few typed letters of its name, school, size, colour or SKU, in the item list saved on the counter. */
import type { CartView } from "./priceCart";
import type { PosBundle, PosItem } from "./store";

export type Hit = { kind: "item"; item: PosItem } | { kind: "set"; bundle: PosBundle };
interface Entry { hit: Hit; words: string[]; codes: string[]; stock: boolean }

const wordsOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

/** One entry for each size and each set this bill may take; made once for an item list, so every key press is a quick look. */
export function itemIndex(view: CartView): Entry[] {
  const schools = new Map(view.catalog.schools.map((s) => [s.id, s.name]));
  const mine = view.items.filter((i) => !view.school || !i.school_id || i.school_id === view.school);
  const stocked = new Set(mine.filter((i) => i.available > 0).map((i) => i.item_id));
  return [
    ...view.bundles.map((bundle): Entry => ({
      hit: { kind: "set", bundle }, stock: bundle.available > 0,
      words: wordsOf([bundle.name, bundle.size, bundle.tier, bundle.school_id ? schools.get(bundle.school_id) : null, bundle.kind].filter(Boolean).join(" ")),
      codes: [bundle.code, bundle.barcode].filter(Boolean).map((c) => c!.toLowerCase()),
    })),
    ...mine.map((item): Entry => ({
      hit: { kind: "item", item }, stock: stocked.has(item.item_id),
      words: wordsOf([item.name, item.label, item.short_name, item.print_name, item.size, item.colour, item.tier, item.category, item.school_id ? schools.get(item.school_id) : null].filter(Boolean).join(" ")),
      codes: [item.variant_sku, item.sku, item.barcode].filter(Boolean).map((c) => c!.toLowerCase()),
    })),
  ];
}

/** Every typed word must be found; a whole word counts most, then the start of one, then letters inside one. 0 = no match. */
function score(entry: Entry, typed: string, parts: string[]): number {
  if (entry.codes.includes(typed)) return 1000;
  const code = entry.codes.some((c) => c.startsWith(typed)) ? 50 : 0;
  let sum = code;
  for (const part of parts) {
    const best = entry.words.reduce((m, w) => Math.max(m, w === part ? 6 : w.startsWith(part) ? 4 : w.includes(part) ? 1 : 0), entry.codes.some((c) => c.includes(part)) ? 1 : 0);
    if (!best) return code;
    sum += best;
  }
  return sum;
}

/** The best matches first; among equals what is here, then as the item list has them: by name, sizes in the order the shop gave them. */
export function findItems(index: Entry[], typed: string, limit = 40): Hit[] {
  const text = typed.trim().toLowerCase();
  if (text.length < 2) return [];
  const parts = wordsOf(text);
  return index.map((entry) => ({ entry, s: score(entry, text, parts) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || Number(b.entry.stock) - Number(a.entry.stock))
    .slice(0, limit).map((x) => x.entry.hit);
}

/** The sizes (and qualities or colours) one item is sold in, in the order the shop gave them. */
export const sizesOf = (view: CartView, item: Pick<PosItem, "item_id">): PosItem[] =>
  view.items.filter((i) => i.item_id === item.item_id);
