import { useState } from "react";
import { useParams } from "react-router-dom";
import { FileCheck2 } from "lucide-react";
import { PrintLayout } from "@/components/PrintLayout";
import { FormDialog } from "@/components/erp/FormDialog";
import { CodeInput, DateInput, DateTimeInput, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import {
  Copies, DocFooter, HsnSummary, InWords, Letterhead, LinesTable, PartyBlocks, TotalsBlock, TransportBlock,
  type DocBusiness, type DocBuyer, type DocHsn, type DocLine, type DocTotals, type DocTransport,
} from "@/pages/sales/TaxDocument";
import { versionOf } from "@/lib/editVersion";

interface PrintData {
  invoice: {
    id: number; invoice_no: string; doc_type: "sales" | "credit_note" | "debit_note"; invoice_date: string; due_date: string | null; status: string; so_no: string | null; customer_po_ref: string | null;
    dispatch_no: string | null; original: { id: number; invoice_no: string; invoice_date: string } | null; reason: string | null;
    irn: string | null; ack_no: string | null; ack_date: string | null; ewb_no: string | null; ewb_date: string | null;
    place_of_supply: string; place_of_supply_label: string; intra_state: boolean; reverse_charge: string;
  };
  business: DocBusiness; buyer: DocBuyer; transport: DocTransport | null; lines: DocLine[]; hsn_summary: DocHsn[];
  totals: DocTotals & { order_discount: number; adjustment: number; paid_at_counter?: number; invoice_total: number; round_off: number; grand_total: number; paid: number; balance: number };
}

/** The GST tax invoice / credit note (SL-d): CGST + SGST within Tamil Nadu, IGST to another state, HSN summary, IRN when made on the portal. */
export default function InvoicePrint() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: d, loading, error, reload } = useLoad(() => api.get<PrintData>(`/invoices/${id}/print-data`), [id]);
  const [copies, setCopies] = useState<number | null>(null);
  const [einvoice, setEinvoice] = useState(false);
  const inv = d?.invoice;
  const credit = inv?.doc_type === "credit_note";
  const debit = inv?.doc_type === "debit_note";
  const title = credit ? "Credit note" : debit ? "Debit note" : "Tax invoice";
  const n = copies ?? (credit || debit ? 1 : d?.business.copies ?? 1);
  return (
    <PrintLayout title={inv ? `${title} · ${inv.invoice_no}` : "Invoice"} backTo="/accounts/invoices" loading={loading} error={error}
      actions={d && <>
        <div className="flex items-center gap-1.5 text-xs">Copies
          <SegmentedControl size="sm" fullWidth={false} ariaLabel="Copies" value={String(n) as "1" | "2" | "3"} onChange={(v) => setCopies(Number(v))} options={[{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }]} />
        </div>
        {can("accounts.manage") && !credit && <Button size="sm" variant="outline" onClick={() => setEinvoice(true)}><FileCheck2 className="h-4 w-4" /> {inv?.irn ? "E-invoice details" : "Record e-invoice"}</Button>}
      </>}>
      {d && inv && (
        <Copies count={n}>
          {(label) => (
            <div className="space-y-3 text-sm">
              <Letterhead business={d.business} title={title} copyLabel={label}>
                <p>No. <strong>{inv.invoice_no}</strong></p>
                <p>Date {formatDate(inv.invoice_date)}</p>
                {inv.due_date && !credit && !debit && <p>Due {formatDate(inv.due_date)}</p>}
                <p>Place of supply: {inv.place_of_supply_label} ({inv.place_of_supply})</p>
                <p>Reverse charge: {inv.reverse_charge}</p>
              </Letterhead>
              {inv.irn && (
                <div className="rounded border px-3 py-1.5 text-[11px]">
                  <p>IRN <span className="break-all font-mono">{inv.irn}</span></p>
                  <p>Ack no. <span className="font-mono">{inv.ack_no}</span>{inv.ack_date ? ` · ${formatDate(inv.ack_date)}` : ""}</p>
                </div>
              )}
              {(credit || debit) && (
                <p className="rounded bg-muted px-3 py-1.5 text-xs">
                  {inv.original ? <>Against invoice <strong>{inv.original.invoice_no}</strong> dated {formatDate(inv.original.invoice_date)}. </> : null}
                  {inv.reason ? <>Reason: {inv.reason}</> : null}
                </p>
              )}
              <PartyBlocks buyer={d.buyer} extra={<div className="mt-1 space-y-0.5">
                {inv.so_no && <p>Order {inv.so_no}</p>}{inv.customer_po_ref && <p>Your PO {inv.customer_po_ref}</p>}{inv.dispatch_no && <p>Dispatch {inv.dispatch_no}</p>}
              </div>} />
              <TransportBlock t={d.transport ? { ...d.transport, ewb_no: inv.ewb_no ?? d.transport.ewb_no, ewb_date: inv.ewb_date ?? d.transport.ewb_date } : null} />
              <LinesTable lines={d.lines} intra={inv.intra_state} />
              <div className="grid grid-cols-5 gap-4">
                <div className="col-span-3 space-y-2">
                  <HsnSummary rows={d.hsn_summary} intra={inv.intra_state} />
                  <InWords amount={d.totals.grand_total} />
                  {!inv.intra_state && <p className="text-[11px] text-muted-foreground">Inter-state supply: IGST charged.</p>}
                </div>
                <div className="col-span-2">
                  <TotalsBlock rows={[
                    ["Value of goods", d.totals.gross],
                    ["Discount", d.totals.discount + d.totals.order_discount > 0 ? -(d.totals.discount + d.totals.order_discount) : null],
                    ["Taxable value", d.totals.taxable],
                    ...(inv.intra_state ? [["CGST", d.totals.cgst], ["SGST", d.totals.sgst]] as [string, number][] : [["IGST", d.totals.igst]] as [string, number][]),
                    ["Adjustment", Math.abs(d.totals.adjustment) >= 0.01 ? d.totals.adjustment : null],
                    ["Paid at counter", d.totals.paid_at_counter && d.totals.paid_at_counter > 0.004 ? -d.totals.paid_at_counter : null],
                    ["Round off", Math.abs(d.totals.round_off) >= 0.01 ? d.totals.round_off : null],
                    [credit ? "Credit note total" : debit ? "Debit note total" : "Invoice total", d.totals.grand_total, "bold"],
                    ...(!credit && !debit && d.totals.paid > 0 ? [["Received", -d.totals.paid, "muted"], ["Balance due", d.totals.balance, "muted"]] as [string, number, "muted"][] : []),
                  ]} />
                </div>
              </div>
              <DocFooter business={d.business} showBank={!credit} />
            </div>
          )}
        </Copies>
      )}
      {einvoice && inv && <EinvoiceDialog id={inv.id} current={inv} onClose={() => setEinvoice(false)} onDone={() => void reload()} />}
    </PrintLayout>
  );
}

function EinvoiceDialog({ id, current, onClose, onDone }: { id: number; current: PrintData["invoice"]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ irn: current.irn ?? "", ack_no: current.ack_no ?? "", ack_date: current.ack_date ? current.ack_date.slice(0, 16).replace(" ", "T") : "", ewb_no: current.ewb_no ?? "", ewb_date: current.ewb_date ?? "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`E-invoice for ${current.invoice_no}`} description="Generate the e-invoice on the GST portal, then record its IRN here so the printed invoice carries it." size="md" onFieldErrors={setErrors}
      onSubmit={async () => {
        const r = await api.put(`/invoices/${id}/einvoice`, { version: versionOf(current), irn: f.irn.trim(), ack_no: f.ack_no.trim(), ack_date: f.ack_date ? f.ack_date.replace("T", " ") + (f.ack_date.length === 16 ? ":00" : "") : null, ewb_no: f.ewb_no.trim() || null, ewb_date: f.ewb_date || null });
        onDone();
        return r;
      }}>
      <Field label="IRN" required error={errors.irn} hint="64 characters, from the portal"><Input className="font-mono" value={f.irn} onChange={(e) => setF({ ...f, irn: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Acknowledgement no." required error={errors.ack_no}><CodeInput digitsOnly value={f.ack_no} onChange={(v) => setF({ ...f, ack_no: v })} placeholder="112010036563310" /></Field>
        <Field label="Acknowledgement date" required error={errors.ack_date}><DateTimeInput value={f.ack_date} onChange={(v) => setF({ ...f, ack_date: v })} /></Field>
        <Field label="E-way bill no." error={errors.ewb_no} hint="12 digits, if made with the e-invoice"><CodeInput digitsOnly length={12} value={f.ewb_no} onChange={(v) => setF({ ...f, ewb_no: v })} placeholder="331009876543" /></Field>
        <Field label="E-way bill date" error={errors.ewb_date}><DateInput value={f.ewb_date} onChange={(v) => setF({ ...f, ewb_date: v })} presets={["today", "yesterday"]} /></Field>
      </div>
    </FormDialog>
  );
}
