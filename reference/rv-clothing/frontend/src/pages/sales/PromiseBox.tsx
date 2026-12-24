import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";

export interface PromiseLine {
  variant_id: number;
  label: string;
  short: number;
  source: "stock" | "production" | "purchase";
  fabric_date: string | null;
  fabric_source: "po" | "lead_days" | "default" | null;
  po_no?: string | null;
  remaining_short?: number;
  remaining_uom?: string;
  production_days: number;
  working_days?: number | null;
  queued_pcs: number;
  capacity_per_day: number | null;
  units_count?: number;
}

export interface PromiseResult {
  earliest: string;
  buffer_days?: number;
  reasons: string[];
  all_in_stock: boolean;
  capacity_known?: boolean;
  lines?: PromiseLine[];
}

function fabricNote(l: PromiseLine): string {
  const more = l.remaining_short && l.remaining_short > 0.0005 ? ` (+ ${qty(l.remaining_short, l.remaining_uom)} more to buy)` : "";
  if (l.source === "purchase") {
    if (l.fabric_source === "po" && l.fabric_date) return `on ${l.po_no ?? "open PO"} due ${formatDate(l.fabric_date)}${more}`;
    if (l.fabric_source === "lead_days" && l.fabric_date) return `supplier lead until ${formatDate(l.fabric_date)}`;
    return l.fabric_date ? `default lead until ${formatDate(l.fabric_date)}` : "to purchase";
  }
  if (l.fabric_source === "po" && l.fabric_date) return `fabric on ${l.po_no ?? "open PO"} due ${formatDate(l.fabric_date)}${more}`;
  if (l.fabric_source === "lead_days" && l.fabric_date) return `fabric supplier lead until ${formatDate(l.fabric_date)}`;
  if (l.fabric_source === "default" && l.fabric_date) return `fabric default lead until ${formatDate(l.fabric_date)}`;
  return "fabric in stock";
}

function lineBreakdown(l: PromiseLine, capacityKnown: boolean): string {
  if (l.source === "purchase") {
    return `${l.label} — ${qty(l.short)} to purchase: ${fabricNote(l)}`;
  }
  const prod =
    capacityKnown && l.capacity_per_day
      ? `${qty(l.queued_pcs, "pc")} queued${l.units_count ? ` at ${l.units_count} unit${l.units_count === 1 ? "" : "s"}` : ""} (${qty(l.capacity_per_day)}/day)${l.working_days ? ` → ${l.working_days} working day${l.working_days === 1 ? "" : "s"}` : ""}${l.production_days ? ` (${l.production_days} calendar days)` : ""}`
      : `~${l.production_days} days production (unit capacity not set)`;
  return `${l.label} — ${qty(l.short)} to make: ${prod}; ${fabricNote(l)}`;
}

/** Compact FR-040 / BR-11 delivery-promise breakdown shown near the order's required date. */
export function PromiseBox({ promise, requiredDate }: { promise: PromiseResult; requiredDate: string }) {
  const early = requiredDate < promise.earliest;
  const lines = promise.lines ?? [];
  const capacityKnown = promise.capacity_known !== false && lines.some((l) => l.capacity_per_day !== null);
  const extraReasons = lines.length > 0
    ? promise.reasons.filter((r) => r.includes("a transfer is faster") || r.includes("unit capacity not set") || r.includes("no BOM yet"))
    : promise.reasons;
  const bufferNote = promise.buffer_days !== undefined ? `+ ${promise.buffer_days} days buffer` : null;

  return (
    <div className={`flex-1 rounded-lg border p-2 text-xs ${early ? "border-warning/35 bg-warning/10 text-warning" : "border-success/35 bg-success/5 text-success"}`}>
      <span>
        Can be ready by: <strong>{formatDate(promise.earliest)}</strong>
        {promise.all_in_stock ? " — all in stock" : ""}
        {bufferNote ? ` (${bufferNote})` : ""}
      </span>
      {lines.map((l) => (
        <span key={l.variant_id} className="block">• {lineBreakdown(l, capacityKnown)}</span>
      ))}
      {extraReasons.map((r) => (
        <span key={r} className="block">• {r}</span>
      ))}
    </div>
  );
}
