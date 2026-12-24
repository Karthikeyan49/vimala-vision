import { Link, useNavigate } from "react-router-dom";
import { MapPin } from "lucide-react";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import type { ServerList } from "@/hooks/useServerList";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";

export interface OnHoldRow {
  id: string;
  variant_id: number;
  location_id: number;
  lot_no: string;
  location_name: string;
  item_type: string;
  label: string;
  uom: string;
  qty: number;
  kind: "awaiting_qc" | "failed_qc" | "returns" | "seconds" | "transfer_damage" | "other";
  kind_label: string;
  since: string | null;
  source_type: string | null;
  source_id: number | null;
  source_no: string | null;
  supplier_name: string | null;
  receipt_id: number | null;
}

export interface OnHoldSummary { counts: Record<string, number>; total: number }

const KIND_STATUS = { awaiting_qc: "pending_qc", failed_qc: "failed", returns: "quarantined", seconds: "seconds", transfer_damage: "quarantined", other: "normal" };
const KINDS = [
  { value: "all", label: "All" }, { value: "awaiting_qc", label: "Awaiting QC" },
  { value: "failed_qc", label: "Failed QC" }, { value: "returns", label: "Customer returns" },
  { value: "seconds", label: "Seconds" }, { value: "transfer_damage", label: "Damaged in transit" },
  { value: "other", label: "Other" },
];

/** One read-only register for every quantity that is physically here but held for checking. */
export function OnHoldPanel({ list }: { list: ServerList<OnHoldRow, OnHoldSummary> }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const returnHref = (r: OnHoldRow) => `/sales/dispatch?tab=returns${r.source_no ? `&q=${encodeURIComponent(r.source_no)}` : ""}`;
  const sourceHref = (r: OnHoldRow) => {
    if (r.source_type === "goods_receipt" && r.receipt_id && can("purchase.view")) return `/purchase/receipts/${r.receipt_id}`;
    if (r.source_type === "sales_return" && can("sales.view")) return returnHref(r);
    if (r.source_type === "work_order" && r.source_id && can("production.view")) return `/production/work-orders/${r.source_id}`;
    if (r.source_type === "stock_transfer" && r.source_id && can(["stock.view", "stock.transfer", "stock.receive"])) return `/inventory/transfers/${r.source_id}`;
    return null;
  };
  const columns: Column<OnHoldRow>[] = [
    { key: "item", label: "Item", sortKey: "item", render: (r) => <div><strong>{r.label}</strong>{r.lot_no && <small className="block text-muted-foreground">Lot {r.lot_no}</small>}</div> },
    { key: "location", label: "Location", sortKey: "location", render: (r) => r.location_name },
    { key: "qty", label: "Qty held", sortKey: "qty", align: "right", className: "whitespace-nowrap", render: (r) => <strong>{qty(r.qty, r.uom)}</strong> },
    { key: "kind", label: "Why held", sortKey: "kind", render: (r) => <StatusBadge value={KIND_STATUS[r.kind]} label={r.kind_label} /> },
    { key: "source", label: "From", sortKey: "source", render: (r) => {
      const href = sourceHref(r);
      return <div>{r.supplier_name && <span className="block">{r.supplier_name}</span>}{href
        ? <Link className="text-primary hover:underline" to={href}>{r.source_no ?? "Source"}</Link>
        : <span>{r.source_no ?? (r.source_type ? r.source_type.replace(/_/g, " ") : "—")}</span>}</div>;
    } },
    { key: "since", label: "Since", sortKey: "since_date", className: "whitespace-nowrap", render: (r) => r.since ? formatDate(r.since) : "—" },
  ];
  return (
    <div className="mt-2 space-y-2">
      <ListTabs ariaLabel="Why held" value={list.filters.kind || "all"} onValueChange={(v) => list.setFilter("kind", v)}
        tabs={KINDS.map((k) => ({ ...k, count: list.summary?.counts[k.value] }))} />
      <ListShell list={list} columns={columns} searchPlaceholder="Search item, lot, supplier or document…" empty="Nothing is on hold." itemLabel="held stock rows"
        mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)} allLabel="All locations"
          options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
        rowLabel={(r) => `${r.label} — ${r.kind_label}`}
        rowActions={(r) => {
          const finish = r.kind === "awaiting_qc" && r.receipt_id && can("purchase.view") && can("purchase.receive");
          const sendBack = r.kind === "failed_qc" && r.receipt_id && can(["purchase.receive", "purchase.manage"]);
          const settle = r.kind === "returns" && can("sales.view") && can(["sales.return", "stock.adjust", "stock.approve"]);
          const workCard = r.kind === "seconds" && r.source_id && can("production.view");
          const resolveDamage = r.kind === "transfer_damage" && r.source_id && can(["stock.approve", "stock.adjust", "stock.receive"]);
          const rolls = r.item_type === "fabric" && can(["stock.view", "cutting.view", "labels.print"]);
          if (!finish && !sendBack && !settle && !workCard && !resolveDamage && !rolls) return null;
          return <>
            {finish && <DropdownMenuItem onSelect={() => navigate(`/purchase/receipts/${r.receipt_id}`)}>Finish QC</DropdownMenuItem>}
            {sendBack && <DropdownMenuItem onSelect={() => navigate(`/purchase/returns/new?grn_id=${r.receipt_id}`)}>Return to supplier</DropdownMenuItem>}
            {settle && <DropdownMenuItem onSelect={() => navigate(returnHref(r))}>Restock or write off</DropdownMenuItem>}
            {workCard && <DropdownMenuItem onSelect={() => navigate(`/production/work-orders/${r.source_id}`)}>Open work card</DropdownMenuItem>}
            {resolveDamage && <DropdownMenuItem onSelect={() => navigate(`/inventory/transfers/${r.source_id}`)}>Resolve damaged</DropdownMenuItem>}
            {rolls && <DropdownMenuItem onSelect={() => navigate("/inventory/stock?category=fabric&view=rolls&status=held")}>View rolls</DropdownMenuItem>}
          </>;
        }} />
    </div>
  );
}
