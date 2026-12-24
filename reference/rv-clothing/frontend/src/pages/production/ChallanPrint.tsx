import { useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, type PrintPaper } from "@/components/PrintLayout";
import { CHALLAN_COPY_LABELS } from "@/hooks/useBusinessProfile";
import { SegmentedControl } from "@/components/forms";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, formatQty, inr } from "@/lib/format";

interface ChallanPrintData {
  id: number;
  challan_no: string;
  wo_no: string;
  unit_name: string;
  unit_code?: string | null;
  issue_date: string;
  purpose: "job_work" | "rework";
  source?: "own_stock" | "supplier_direct";
  grn_id?: number | null;
  grn_no?: string | null;
  supplier_doc_no?: string | null;
  supplier_doc_date?: string | null;
  transporter: string | null;
  vehicle_no: string | null;
  ewb_no: string | null;
  value: number;
  notes: string | null;
  status: string;
  void_reason: string | null;
  replacement_no: string | null;
  replaces_no: string | null;
  dispatch_locations: string[];
  work_order_source: string | null;
  work_order_source_address: string | null;
  consignor: {
    name: string;
    gstin: string | null;
    address: string | null;
    phone: string | null;
    state: string | null;
    state_label: string | null;
    signatory: string | null;
  };
  job_worker: {
    id: number;
    name: string;
    gstin: string | null;
    pan: string | null;
    state: string | null;
    state_label: string | null;
    address: string | null;
    city: string | null;
    pin: string | null;
    mobile: string | null;
  };
  supplier?: {
    id: number;
    name: string;
    gstin: string | null;
    pan: string | null;
    state: string | null;
    state_label: string | null;
    address: string | null;
    city: string | null;
    pin: string | null;
    mobile: string | null;
  } | null;
  lines: {
    id: number;
    description: string;
    hsn_code: string | null;
    qty: number;
    uom: string;
    uqc: string;
    rate: number;
    value: number;
    tax_rate: number | null;
    reference_tax: number | null;
  }[];
}

/** Printable Delivery Challan for Job Work (CGST Rule 45 / Rule 55). */
export default function ChallanPrint() {
  const { id } = useParams();
  const [paper, setPaper] = useState<PrintPaper>("A4");
  const { data: c, loading, error } = useRecord<ChallanPrintData>("/challans", id ? Number(id) : null);

  return (
    <PrintLayout
      title={c ? `Delivery Challan · ${c.challan_no}` : "Delivery Challan"}
      paper={paper}
      backTo="/production/challans"
      loading={loading}
      error={error}
      copies={CHALLAN_COPY_LABELS}
      actions={
        <SegmentedControl
          size="sm"
          fullWidth={false}
          ariaLabel="Paper size"
          value={paper}
          onChange={setPaper}
          options={[
            { value: "A4", label: "A4" },
            { value: "A5", label: "A5" },
          ]}
        />
      }
    >
      {c && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="Delivery Challan for Job Work" />

          {c.status === "cancelled" && (
            <p className="rounded border border-destructive p-2 text-center font-semibold uppercase">
              Voided · {c.void_reason}{c.replacement_no ? ` · Replacement ${c.replacement_no}` : ""}
            </p>
          )}
          {c.replaces_no && <p className="text-xs">Replaces challan {c.replaces_no}</p>}

          <div className="rounded border border-amber-500/40 bg-amber-50/50 px-3 py-1.5 text-center text-xs font-semibold uppercase tracking-wide">
            Goods sent for job work, not a sale · Under Section 143 &amp; Rule 45 / 55 of CGST Rules
          </div>

          <div className="grid grid-cols-2 gap-4 rounded border p-3 text-xs">
            <div className="space-y-1 border-r pr-3">
              <p className="font-semibold uppercase tracking-wider text-muted-foreground">Consignor (Principal)</p>
              <p className="text-sm font-bold">{c.consignor.name}</p>
              {c.consignor.address && <p>{c.consignor.address}</p>}
              <p>
                <strong>GSTIN:</strong> {c.consignor.gstin || "—"}
              </p>
              <p>
                <strong>State:</strong> {c.consignor.state_label || c.consignor.state || "—"}
              </p>
              {c.consignor.phone && (
                <p>
                  <strong>Phone:</strong> {c.consignor.phone}
                </p>
              )}
            </div>

            <div className="space-y-1 pl-1">
              <p className="font-semibold uppercase tracking-wider text-muted-foreground">Consignee (Job Worker)</p>
              <p className="text-sm font-bold">{c.job_worker.name}</p>
              {(c.job_worker.address || c.job_worker.city) && (
                <p>{[c.job_worker.address, c.job_worker.city, c.job_worker.pin].filter(Boolean).join(", ")}</p>
              )}
              <p>
                <strong>GSTIN:</strong> {c.job_worker.gstin || "Unregistered"}
              </p>
              <p>
                <strong>State:</strong> {c.job_worker.state_label || c.job_worker.state || "—"}
              </p>
              {c.job_worker.mobile && (
                <p>
                  <strong>Phone:</strong> {c.job_worker.mobile}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 rounded border p-3 text-xs">
            <div>
              <p>
                <strong>Challan No:</strong> {c.challan_no}
              </p>
              <p>
                <strong>Challan Date:</strong> {formatDate(c.issue_date)}
              </p>
            </div>
            <div>
              <p>
                <strong>Work Card No:</strong> {c.wo_no}
              </p>
              <p>
                <strong>Job-Work Unit:</strong> {c.unit_name}{c.unit_code ? ` (${c.unit_code})` : ""}
              </p>
              <p>
                <strong>Nature of Processing:</strong> {c.purpose === "rework" ? "Rework / Alteration" : "Stitching / Job Work"}
              </p>
            </div>
            <div>
              <p>
                <strong>Transporter:</strong> {c.transporter || "—"}
              </p>
              <p>
                <strong>Vehicle No:</strong> {c.vehicle_no || "—"}
              </p>
              <p>
                <strong>E-Way Bill No:</strong> {c.ewb_no || "—"}
              </p>
            </div>
          </div>

          <div className="rounded border p-3 text-xs space-y-1">
            {c.source === "supplier_direct" && c.supplier ? (
              <>
                <p>
                  <strong>Dispatched from</strong> · Sent directly by the supplier
                </p>
                <p className="text-sm font-bold">{c.supplier.name}</p>
                {(c.supplier.address || c.supplier.city || c.supplier.pin) && (
                  <p>{[c.supplier.address, c.supplier.city, c.supplier.pin].filter(Boolean).join(", ")}</p>
                )}
                <p>
                  <strong>GSTIN:</strong> {c.supplier.gstin || "Unregistered"}
                  {c.supplier.state_label ? ` · ${c.supplier.state_label}` : ""}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 pt-0.5">
                  {c.supplier_doc_no && (
                    <p>
                      <strong>Supplier bill / DC:</strong> {c.supplier_doc_no}
                      {c.supplier_doc_date ? ` dated ${formatDate(c.supplier_doc_date)}` : ""}
                    </p>
                  )}
                  {c.grn_no && (
                    <p>
                      <strong>Our receipt:</strong> {c.grn_no}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <>
                <strong>{c.dispatch_locations?.length ? "Dispatched from" : "Work card warehouse"}</strong>
                <p>{c.dispatch_locations?.length ? c.dispatch_locations.join(" / ") : [c.work_order_source, c.work_order_source_address].filter(Boolean).join(" · ") || "—"}</p>
              </>
            )}
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-y bg-muted/30">
                  <th className="py-1.5 text-left">#</th>
                  <th className="py-1.5 text-left">Description of Goods</th>
                  <th className="py-1.5 text-left">HSN</th>
                  <th className="py-1.5 text-right">Quantity</th>
                  <th className="py-1.5 text-left pl-2">UQC</th>
                  <th className="py-1.5 text-right">Rate (₹)</th>
                  <th className="py-1.5 text-right">Taxable Value (₹)</th>
                  <th className="py-1.5 text-right">GST rate</th>
                  <th className="py-1.5 text-right">Reference GST</th>
                </tr>
              </thead>
              <tbody>
                {c.lines.map((l, idx) => (
                  <tr key={l.id} className="border-b">
                    <td className="py-1.5">{idx + 1}</td>
                    <td className="py-1.5 font-medium">{l.description}</td>
                    <td className="py-1.5">{l.hsn_code || "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatQty(l.qty)}</td>
                    <td className="py-1.5 pl-2">{l.uqc}</td>
                    <td className="py-1.5 text-right tabular-nums">{inr(l.rate)}</td>
                    <td className="py-1.5 text-right tabular-nums">{inr(l.value)}</td>
                    <td className="py-1.5 text-right tabular-nums">{l.tax_rate == null ? "—" : `${l.tax_rate}%`}</td>
                    <td className="py-1.5 text-right tabular-nums">{l.reference_tax == null ? "—" : inr(l.reference_tax)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-b font-semibold">
                  <td colSpan={6} className="py-2 text-right">
                    Total Consignment Value (Not a Sale)
                  </td>
                  <td className="py-2 text-right tabular-nums">{inr(c.value)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground">GST figures are for reference. The challan records a job-work movement.</p>

          {c.notes && (
            <p className="text-xs">
              <strong>Notes / Reference:</strong> {c.notes}
            </p>
          )}

          <p className="text-[11px] text-muted-foreground">
            Note: Goods dispatched under this challan remain the property of {c.consignor.name} and must be returned after job work within one year under Rule 45 of the CGST Rules, 2017.
          </p>

          <div className="grid grid-cols-3 gap-6 pt-10 text-xs">
            <div className="border-t pt-1">
              For {c.consignor.name} ({c.consignor.signatory || "Authorised Signatory"})
            </div>
            <div className="border-t pt-1 text-center">Transporter / Carrier Signature</div>
            <div className="border-t pt-1 text-right">Received by Job Worker ({c.job_worker.name})</div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
