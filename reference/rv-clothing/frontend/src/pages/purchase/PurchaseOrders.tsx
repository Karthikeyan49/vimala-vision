import { useEffect } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Eye, PackageCheck, Pencil, Plus, Printer } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { LocationSelect, PartyPicker } from "@/components/erp/Pickers";
import { StageDots, StageRow } from "@/components/erp/StageRow";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { EXPORTS } from "@/lib/exportColumns";
import { days, formatDate, inr } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CountsSummary } from "@/types/common";

interface PoRow {
  id: number; revision: number; po_no: string; po_date: string; expected_date: string; status: string; total: number;
  supplier_id: number; supplier_name: string; location_name: string; line_count: number; ordered_qty: number; received_qty: number;
  uoms: string | null; overdue: boolean; days_to_eta: number;
  payment_mode?: "credit" | "advance" | "on_delivery";
  credit_days?: number | null;
  next_due_date?: string | null;
  payment_state?: "not_billed" | "due" | "overdue" | "paid" | "advance_due";
  overdue_days?: number;
  advance_due?: number;
}

/** The way of every order, as the API counts it. */
const STAGES = [
  { value: "draft", label: "Draft" },
  { value: "approval", label: "Waiting for approval" },
  { value: "awaiting", label: "Waiting for goods" },
  { value: "part_received", label: "Part received" },
  { value: "closed", label: "Received or closed" },
];
const STAGE_OF: Record<string, number> = { draft: 0, pending_approval: 1, ordered: 2, part_received: 3, received: 4, closed: 4 };
const oneUnit = (uoms: string | null) => (uoms?.includes(",") ? null : uoms);

/** How and when the order is paid, in a few words under its value. */
function payment(r: PoRow): { text: string; late?: boolean } {
  const mode = r.payment_mode === "on_delivery" ? "Pay on delivery" : r.credit_days !== null && r.credit_days !== undefined ? `${days(r.credit_days)} credit` : "On credit";
  if (r.payment_state === "overdue") return { text: `Payment ${days(r.overdue_days ?? 0)} late`, late: true };
  if (r.payment_state === "advance_due") return { text: `Advance due ${inr(r.advance_due ?? 0)}`, late: true };
  if (r.payment_state === "paid") return { text: "Paid" };
  if (r.payment_state === "due") return { text: r.next_due_date ? `Pay by ${formatDate(r.next_due_date)}` : mode };
  return { text: `Not billed · ${mode}` };
}

/** PU-01 Purchase Orders — order fabrics and other stock from suppliers, with 60-day fabric lead-time visibility. A PO opens on its own page (PurchaseOrderDetail). */
export default function PurchaseOrders() {
  const { can } = useAuth();
  const manage = can("purchase.manage");
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const list = useServerList<PoRow, CountsSummary>(listFetcher("/purchase-orders"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "supplier_id", "location_id"], tabKeys: ["status"] });
  const counts = list.summary?.counts;
  const supplier = Number(list.filters.supplier_id) || null;

  // Older links (?open=<id>) land on the PO's page.
  useEffect(() => {
    const id = Number(params.get("open"));
    if (id > 0) navigate(`/purchase/orders/${id}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // A prefilled "Create PO" sent here (older links): the form is its own page now.
  useEffect(() => {
    const st = location.state as { prefillPo?: unknown; prefillSupplier?: unknown } | null;
    if (manage && (st?.prefillPo || st?.prefillSupplier)) navigate("/purchase/orders/new", { replace: true, state: st });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const columns: Column<PoRow>[] = [
    { key: "no", label: "Order", sortKey: "date", render: (r) => <div data-list-cell=""><p><strong>{r.po_no}</strong><small>{formatDate(r.po_date)}{r.revision > 0 ? ` · revision ${r.revision}` : ""}</small></p></div> },
    { key: "supplier", label: "Supplier", sortKey: "supplier", render: (r) => <span className="font-medium">{r.supplier_name}</span> },
    { key: "location", label: "Deliver to", render: (r) => r.location_name },
    { key: "eta", label: "Expected", sortKey: "eta", render: (r) => <div data-list-cell="quiet"><p>{formatDate(r.expected_date)}{["ordered", "part_received"].includes(r.status) && <small className={r.overdue ? "!font-medium !text-destructive" : ""}>{r.overdue ? `${days(-r.days_to_eta)} late` : r.days_to_eta === 0 ? "today" : `in ${days(r.days_to_eta)}`}</small>}</p></div> },
    { key: "ordered", label: "Quantity", align: "right", render: (r) => <>{qty(r.ordered_qty, oneUnit(r.uoms))}{r.received_qty > 0 && <small className="block text-xs text-muted-foreground">{qty(r.received_qty, oneUnit(r.uoms))} came</small>}</> },
    { key: "value", label: "Total", sortKey: "total", align: "right", render: (r) => { const p = payment(r); return <><span className="font-semibold">{inr(r.total)}</span><small className={cn("block text-xs", p.late ? "font-medium text-destructive" : "text-muted-foreground")}>{p.text}</small></>; } },
    { key: "status", label: "Stage", sortKey: "status", render: (r) => <span className="inline-flex items-center gap-2">{r.status !== "cancelled" && <StageDots at={STAGE_OF[r.status] ?? 0} of={STAGES.length} />}<StatusBadge value={r.status} /></span> },
  ];

  return (
    <Screen code="PU-01" title="Purchase Orders" subtitle="From the order to the supplier's bill" description="Order fabric and other stock from suppliers, and see what is still to come."
      actions={<>
        <ListExport spec={EXPORTS.purchaseOrders} list={list} />
        {manage && <Button onClick={() => navigate("/purchase/orders/new")}><Plus className="h-4 w-4" /> New order</Button>}
      </>}>
      <StageRow title="How every order moves" stages={STAGES.map((s) => ({ ...s, count: counts?.[s.value] ?? (counts ? 0 : undefined) }))} value={list.filters.status ?? ""} onChange={(v) => list.setFilter("status", v)} />
      <ListShell list={list} columns={columns} searchPlaceholder="Order number, supplier or item…" rowHref={(r) => `/purchase/orders/${r.id}`} rowLabel={(r) => r.po_no} itemLabel="orders" empty="No purchase orders here"
        mainFilter={<PartyPicker aria-label="Supplier" role="supplier" placeholder="All suppliers" value={supplier} clearLabel="All suppliers" create={false}
          selectedLabel={list.rows.find((r) => r.supplier_id === supplier)?.supplier_name} onChange={(p) => list.setFilter("supplier_id", p ? String(p.id) : "")} />}
        moreFilters={<LocationSelect aria-label="Location" placeholder="All locations" value={Number(list.filters.location_id) || null}
          onChange={(id) => list.setFilter("location_id", id ? String(id) : "")} mine includeInactive create={false} />}
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(`/purchase/orders/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {manage && r.status === "draft" && <DropdownMenuItem onSelect={() => navigate(`/purchase/orders/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
          {can("purchase.receive") && ["ordered", "part_received"].includes(r.status) && <DropdownMenuItem onSelect={() => navigate(`/purchase/receipts/new?po=${r.id}&from=po`)}><PackageCheck className="h-4 w-4" /> Receive goods</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => openPrintPreview(`/print/purchase-orders/${r.id}`, r.po_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>
        </>} />
    </Screen>
  );
}
