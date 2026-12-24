import { formatQty } from "@/lib/format";

/**
 * BR-03: every quantity carries its own unit — fabric in metres, uniforms in
 * pieces, kits in sets — and is never added to another unit's.
 */
export const UOM_SHORT: Record<string, string> = { m: "m", pc: "pcs", set: "sets" };
export const UOM_LONG: Record<string, string> = { m: "Metres", pc: "Pieces", set: "Sets" };

/** `qty(12.5, "m")` → "12.5 m"; `qty(20, "pc")` → "20 pcs". */
export function qty(value: number | string | null | undefined, uom?: string | null): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = formatQty(value);
  return uom ? `${n} ${UOM_SHORT[uom] ?? uom}` : n;
}

/** Totals by unit for a set of rows, e.g. "120 m · 340 pcs". */
export function byUnit<T>(rows: T[], qtyOf: (r: T) => number, uomOf: (r: T) => string): string {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(uomOf(r), (totals.get(uomOf(r)) ?? 0) + qtyOf(r));
  return [...totals].map(([u, n]) => qty(n, u)).join(" · ") || "—";
}

/** Whole numbers for pieces and sets; up to 3 decimals for metres. */
export function stepFor(uom?: string | null): string {
  return uom === "m" ? "0.001" : "1";
}
