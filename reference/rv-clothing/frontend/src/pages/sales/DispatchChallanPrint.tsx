import { useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { PrintLayout } from "@/components/PrintLayout";
import { Checkbox } from "@/components/ui/checkbox";
import { CHALLAN_COPY_LABELS } from "@/hooks/useBusinessProfile";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { Copies, DocFooter, InWords, Letterhead, LinesTable, PartyBlocks, TotalsBlock, TransportBlock, type DocBusiness, type DocBuyer, type DocHsn, type DocLine, type DocTotals, type DocTransport } from "./TaxDocument";

interface PrintData {
  dispatch: {
    id: number; dispatch_no: string; status: string; packed_at: string | null; dispatch_date: string | null; so_no: string; customer_po_ref: string | null; invoice_no: string | null; invoice_id: number | null;
    school_name: string | null; delivery_note: string | null; packed_by_name: string | null; place_of_supply: string; place_of_supply_label: string; intra_state: boolean;
    is_replacement?: boolean; replacement_for_dispatch_id?: number | null; replacement_for_dispatch_no?: string | null;
  };
  from: { name: string; address: string | null };
  business: DocBusiness; buyer: DocBuyer; transport: DocTransport | null; lines: DocLine[]; hsn_summary: DocHsn[];
  totals: DocTotals & { invoice_total: number; ewb_required: boolean; ewb_threshold: number };
  ewb_warning: string | null;
}

/** Delivery challan / packing list of a dispatch (SL-c): items with HSN, quantities and value, transporter, vehicle, LR and e-way bill. */
export default function DispatchChallanPrint() {
  const { id } = useParams();
  const { data: d, loading, error } = useLoad(() => api.get<PrintData>(`/dispatches/${id}/print-data`), [id]);
  const [packing, setPacking] = useState(false);
  const x = d?.dispatch;
  const title = packing ? "Packing list" : "Delivery challan";
  return (
    <PrintLayout title={x ? `${title} · ${x.dispatch_no}` : "Delivery challan"} backTo="/sales/dispatch" loading={loading} error={error}
      actions={<label className="flex cursor-pointer items-center gap-1.5 text-xs"><Checkbox checked={packing} onCheckedChange={(c) => setPacking(Boolean(c))} /> Packing list (no values)</label>}>
      {d && x && (
        <Copies count={packing ? 1 : 2} labels={CHALLAN_COPY_LABELS}>
          {(label) => (
            <div className="space-y-3 text-sm">
              <Letterhead business={d.business} title={title} copyLabel={label}>
                <p>No. <strong>{x.dispatch_no}</strong></p>
                <p>Date {formatDate(x.dispatch_date ?? x.packed_at)}</p>
                <p>Order {x.so_no}{x.invoice_no ? ` · Invoice ${x.invoice_no}` : ""}</p>
                {!packing && <p>Place of supply: {x.place_of_supply_label} ({x.place_of_supply})</p>}
              </Letterhead>
              {x.is_replacement && (
                <p className="rounded border bg-muted px-3 py-1.5 text-xs font-medium text-foreground">
                  No-charge shortage replacement{x.replacement_for_dispatch_no ? ` for ${x.replacement_for_dispatch_no}` : ""} — not billed separately.
                </p>
              )}
              {!packing && d.ewb_warning && <p className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 print:hidden"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{d.ewb_warning}</p>}
              <PartyBlocks buyer={d.buyer} billLabel="Consignee" shipLabel="Deliver to" extra={<div className="mt-1 space-y-0.5">
                <p>Despatched from {d.from.name}{d.from.address ? `, ${d.from.address}` : ""}</p>
                {x.school_name && <p>School {x.school_name}</p>}{x.customer_po_ref && <p>Your PO {x.customer_po_ref}</p>}
              </div>} />
              <TransportBlock t={d.transport} />
              <LinesTable lines={d.lines} intra={x.intra_state} valueColumns={!packing} receivedColumn={packing && d.lines.some((l) => l.received_qty !== null && l.received_qty !== undefined)} />
              <div className="grid grid-cols-5 gap-4">
                <div className="col-span-3 space-y-2 text-xs">
                  <p><span className="text-muted-foreground">Total pieces: </span><strong>{d.totals.qty}</strong>{x.packed_by_name ? <> · <span className="text-muted-foreground">Packed by</span> {x.packed_by_name}</> : null}</p>
                  {!packing && <InWords amount={d.totals.invoice_total} label="Value in words" />}
                  {x.delivery_note && <p className="whitespace-pre-line"><span className="text-muted-foreground">Note: </span>{x.delivery_note}</p>}
                  {!packing && d.totals.ewb_required && !d.transport?.ewb_no && <p className="font-semibold text-amber-800">Value over {inr(d.totals.ewb_threshold, 0)}: an e-way bill is needed before the goods move.</p>}
                </div>
                {!packing && (
                  <div className="col-span-2">
                    <TotalsBlock rows={[["Taxable value", d.totals.taxable], ...(x.intra_state ? [["CGST", d.totals.cgst], ["SGST", d.totals.sgst]] as [string, number][] : [["IGST", d.totals.igst]] as [string, number][]), ["Value of goods", d.totals.invoice_total, "bold"]]} />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4 pt-6 text-[11px]">
                <div><p className="text-muted-foreground">Received the above goods in good condition</p><p className="pt-10"><span className="border-t px-6 pt-1">Receiver's signature, name and seal</span></p></div>
                <DocFooter business={d.business} showBank={false} declaration={null} />
              </div>
            </div>
          )}
        </Copies>
      )}
    </PrintLayout>
  );
}
