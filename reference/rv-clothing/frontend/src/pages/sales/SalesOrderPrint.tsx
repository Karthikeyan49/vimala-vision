import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { Button } from "@/components/ui/button";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import { DocFooter, HsnSummary, InWords, Letterhead, LinesTable, PartyBlocks, TotalsBlock, type DocBusiness, type DocBuyer, type DocHsn, type DocLine, type DocTotals } from "./TaxDocument";

interface PrintData {
  type: "confirmation" | "proforma"; title: string;
  order: {
    id: number; so_no: string; status: string; channel: string; order_date: string; required_date: string; customer_po_ref: string | null; delivery_method: string | null; notes: string | null;
    location_name: string; school_name: string | null; student_name: string | null; revision_no: number; revised_at: string | null; revision_reason: string | null;
    place_of_supply: string; place_of_supply_label: string; intra_state: boolean; salesperson: string | null; prepared_by: string | null;
  };
  business: DocBusiness; buyer: DocBuyer; lines: DocLine[]; hsn_summary: DocHsn[];
  totals: DocTotals & { order_discount: number; freight_charge?: number; freight_tax_rate?: number; freight_tax_amount?: number; order_total: number; round_off: number; grand_total: number; advance_received: number; student_advance_applied: number; balance_due: number; on_account_with_us: number; advance_requested: number };
}

/** Order confirmation, or the same order as a proforma invoice to collect an advance (SL-e). `?type=proforma`. */
export default function SalesOrderPrint() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const type = params.get("type") === "proforma" ? "proforma" : "confirmation";
  const { data: d, loading, error } = useLoad(() => api.get<PrintData>(`/sales-orders/${id}/print-data`, { type }), [id, type]);
  const o = d?.order;
  const proforma = d?.type === "proforma";
  return (
    <PrintLayout title={o ? `${d!.title} · ${o.so_no}` : "Sales order"} backTo="/sales/orders" loading={loading} error={error}
      actions={<Button size="sm" variant="outline" onClick={() => setParams({ type: proforma ? "confirmation" : "proforma" }, { replace: true })}>{proforma ? "Order confirmation" : "Proforma invoice"}</Button>}>
      {d && o && (
        <div className="space-y-3 text-sm">
          <Letterhead business={d.business} title={d.title}>
            <p>Order <strong>{o.so_no}</strong>{o.revision_no ? ` · revision ${o.revision_no}` : ""}</p>
            <p>Date {formatDate(o.order_date)}</p>
            <p>Delivery by {formatDate(o.required_date)}</p>
            <p>Place of supply: {o.place_of_supply_label} ({o.place_of_supply})</p>
          </Letterhead>
          {o.revision_no > 0 && <p className="rounded bg-muted px-3 py-1.5 text-xs">Revised {o.revised_at ? formatDate(o.revised_at) : ""}{o.revision_reason ? `: ${o.revision_reason}` : ""}. This replaces every earlier copy of the order.</p>}
          <PartyBlocks buyer={d.buyer} shipLabel="Deliver to" extra={<div className="mt-1 space-y-0.5">
            {o.school_name && <p>School {o.school_name}</p>}{o.student_name && <p>Student {o.student_name}</p>}
            {o.customer_po_ref && <p>Your PO {o.customer_po_ref}</p>}{o.delivery_method && <p>Delivery {o.delivery_method}</p>}{o.salesperson && <p>Salesperson {o.salesperson}</p>}
          </div>} />
          <LinesTable lines={d.lines} intra={o.intra_state} />
          <div className="grid grid-cols-5 gap-4">
            <div className="col-span-3 space-y-2">
              <HsnSummary rows={d.hsn_summary} intra={o.intra_state} />
              <InWords amount={proforma ? d.totals.advance_requested : d.totals.grand_total} label={proforma ? "Amount to pay now" : "Order value in words"} />
              <p className="text-[11px] text-muted-foreground">{proforma ? "This proforma invoice is a request for payment, not a tax invoice. The tax invoice is issued when the goods are delivered." : "Tax shown is an estimate; the tax invoice is issued with each delivery for what is delivered."}</p>
              {o.notes && <p className="whitespace-pre-line text-xs"><span className="text-muted-foreground">Notes: </span>{o.notes}</p>}
            </div>
            <div className="col-span-2">
              <TotalsBlock rows={[
                ["Value of goods", d.totals.gross],
                ["Discount", d.totals.discount + d.totals.order_discount > 0 ? -(d.totals.discount + d.totals.order_discount) : null],
                ["Freight / shipping", (d.totals.freight_charge ?? 0) > 0 ? d.totals.freight_charge! : null],
                ["Taxable value", d.totals.taxable],
                ...(o.intra_state ? [["CGST (estimated)", d.totals.cgst], ["SGST (estimated)", d.totals.sgst]] as [string, number][] : [["IGST (estimated)", d.totals.igst]] as [string, number][]),
                ["Round off", Math.abs(d.totals.round_off) >= 0.01 ? d.totals.round_off : null],
                ["Order total", d.totals.grand_total, "bold"],
                ["Advance received", d.totals.advance_received > 0 ? -d.totals.advance_received : null, "muted"],
                ...(proforma ? [["Amount to pay now", d.totals.advance_requested, "bold"]] as [string, number, "bold"][] : [["Balance on delivery", d.totals.balance_due, "muted"]] as [string, number, "muted"][]),
              ]} />
            </div>
          </div>
          <DocFooter business={d.business} />
        </div>
      )}
    </PrintLayout>
  );
}
