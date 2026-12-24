import { EXPORTS, pickValue, type ExportSpec } from "@/lib/exportColumns";
import { statusLabel } from "@/lib/status";

/** The Items export with where each item comes from (made, bought, both) — the shared spec predates sourcing. */
export const ITEM_EXPORT: ExportSpec = {
  ...EXPORTS.items,
  columns: [
    ...EXPORTS.items.columns.slice(0, 3),
    { key: "print_name", label: "Print name", value: (row: unknown) => String(pickValue(row, "print_name") ?? "") },
    { key: "short_name", label: "Short name", value: (row: unknown) => String(pickValue(row, "short_name") ?? "") },
    { key: "type_label", label: "Type", value: (row: unknown) => String(pickValue(row, "type_label") ?? "") },
    { key: "item_group", label: "Group", value: (row: unknown) => String(pickValue(row, "item_group") ?? "") },
    { key: "section_group", label: "Section group", value: (row: unknown) => String(pickValue(row, "section_group") ?? "") },
    { key: "sourcing", label: "Sourcing", value: (row: unknown) => statusLabel(String(pickValue(row, "sourcing") ?? "")) },
    { key: "section", label: "Section", value: (row: unknown) => String(pickValue(row, "section") ?? "") },
    { key: "floor", label: "Floor", value: (row: unknown) => String(pickValue(row, "floor") ?? "") },
    { key: "fabric_composition", label: "Fabric composition / blend", value: (row: unknown) => String(pickValue(row, "fabric_composition") ?? ""), offByDefault: true },
    { key: "wash_care", label: "Wash care", value: (row: unknown) => String(pickValue(row, "wash_care") ?? ""), offByDefault: true },
    { key: "season", label: "Season", value: (row: unknown) => String(pickValue(row, "season") ?? ""), offByDefault: true },
    { key: "shrinkage_pct", label: "Shrinkage %", value: (row: unknown) => String(pickValue(row, "shrinkage_pct") ?? ""), offByDefault: true },
    { key: "defect_notes", label: "Defect notes", value: (row: unknown) => String(pickValue(row, "defect_notes") ?? ""), offByDefault: true },
    ...EXPORTS.items.columns.slice(3),
    { key: "default_margin_pct", label: "Default margin %", value: (row: unknown) => String(pickValue(row, "default_margin_pct") ?? "") },
    { key: "sales_discount_pct", label: "Counter discount %", value: (row: unknown) => String(pickValue(row, "sales_discount_pct") ?? "") },
    { key: "lock_discount", label: "Lock discount", value: (row: unknown) => (pickValue(row, "lock_discount") ? "Yes" : "No") },
    { key: "loyalty_discount_pct", label: "Loyalty discount %", value: (row: unknown) => String(pickValue(row, "loyalty_discount_pct") ?? "") },
    { key: "incentive_type", label: "Incentive type", value: (row: unknown) => String(pickValue(row, "incentive_type") ?? "") },
    { key: "incentive_value", label: "Incentive value", value: (row: unknown) => String(pickValue(row, "incentive_value") ?? "") },
  ],
};
