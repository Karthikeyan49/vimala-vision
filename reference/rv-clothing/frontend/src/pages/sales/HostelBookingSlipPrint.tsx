import { useParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";
import { DocFooter, Letterhead, type DocBusiness } from "./TaxDocument";

interface SlipStudent {
  id: number;
  student_code: string | null;
  admission_no: string | null;
  dhobi_no: string | null;
  name: string;
  gender: string | null;
  class_name: string | null;
  section: string | null;
  parent_name: string | null;
  phone: string | null;
  school_id: number | null;
  school_name: string | null;
}

interface SlipLine {
  id: number;
  variant_id: number;
  variant_sku: string;
  item_name: string;
  size: string | null;
  uom: string;
  qty: number;
  rate: number;
  discount_pct: number;
  amount: number;
  dhobi_mark: string;
}

interface SlipJob {
  id: number;
  job_no: string;
  method: string;
  status: string;
  dhobi_no: string;
  instruction: string;
  qty: number;
  uom: string;
  location_name: string;
}

interface SlipReceipt {
  id: number;
  receipt_no: string;
  kind: string;
  method: string;
  amount: number;
  created_at: string;
  location_name: string;
  by_name: string | null;
}

interface HostelSlipData {
  id: number;
  so_id: number;
  so_no: string;
  dhobi_no: string | null;
  business: DocBusiness;
  student: SlipStudent | null;
  order: {
    id: number;
    so_no: string;
    order_date: string;
    required_date: string;
    collect_from: string | null;
    origin_location_name: string | null;
    collect_location_name: string | null;
    school_name: string | null;
    notes: string | null;
    subtotal: number;
    tax_amount: number;
    total: number;
  };
  lines: SlipLine[];
  marking_jobs: SlipJob[];
  payment: {
    total: number;
    advance: number;
    paid: number;
    received: number;
    balance: number;
    receipts: SlipReceipt[];
  };
}

/** Printable hostel booking & dhobi marking slip (`/print/hostel-bookings/:id`). */
export default function HostelBookingSlipPrint() {
  const { id } = useParams();
  const { data: d, loading, error } = useLoad(() => api.get<HostelSlipData>(`/hostel-bookings/${id}/slip`), [id]);
  const o = d?.order;
  const st = d?.student;
  // The student's own advance pays part of a booking without a receipt of its own; without this line "Paid so far" does not add up.
  const fromHeld = d ? Math.max(0, d.payment.received - d.payment.receipts.reduce((n, r) => n + r.amount, 0)) : 0;

  return (
    <PrintLayout title={d ? `Hostel slip · ${d.so_no}` : "Hostel booking slip"} paper="A5" orientation="portrait" backTo="/sales/dispatch?view=collections" loading={loading} error={error}>
      {d && o && (
        <div className="space-y-3 text-xs">
          <Letterhead business={d.business} title="Hostel booking slip">
            <p>Booking <strong>{o.so_no}</strong></p>
            <p>Booked {formatDate(o.order_date)}</p>
            <p>Collect from <strong>{formatDate(o.collect_from ?? o.required_date)}</strong></p>
            {o.collect_location_name && <p>Pickup: <strong>{o.collect_location_name}</strong></p>}
          </Letterhead>

          <div className="grid grid-cols-3 gap-3 rounded border p-2.5">
            <div className="col-span-2 space-y-0.5">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Student & parent</p>
              <p className="text-sm font-bold">{st?.name ?? "—"}</p>
              <p>{[st?.school_name ?? o.school_name, st?.class_name ? `Class ${st.class_name}${st.section ? `-${st.section}` : ""}` : null, st?.admission_no ? `Adm ${st.admission_no}` : null].filter(Boolean).join(" · ") || "—"}</p>
              {(st?.parent_name || st?.phone) && <p>{[st.parent_name ? `Parent: ${st.parent_name}` : null, st.phone].filter(Boolean).join(" · ")}</p>}
              {o.origin_location_name && <p className="text-[11px] text-muted-foreground">Booked at {o.origin_location_name}</p>}
            </div>
            <div className="flex flex-col items-end justify-center border-l pl-3 text-right">
              <span className="text-[10px] font-semibold uppercase text-muted-foreground">Dhobi no.</span>
              <span className="font-mono text-2xl font-bold tracking-wider">{d.dhobi_no ?? st?.dhobi_no ?? "—"}</span>
            </div>
          </div>

          <table className="w-full border-collapse rounded border">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-2 py-1">#</th>
                <th className="px-2 py-1">Item</th>
                <th className="px-2 py-1">Marking</th>
                <th className="px-2 py-1 text-right">Qty</th>
                <th className="px-2 py-1 text-right">Rate</th>
                <th className="px-2 py-1 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={l.id} className="border-b last:border-0">
                  <td className="px-2 py-1 text-muted-foreground">{i + 1}</td>
                  <td className="px-2 py-1 font-medium">{l.item_name}{l.size ? ` · ${l.size}` : ""}</td>
                  <td className="px-2 py-1">{l.dhobi_mark && l.dhobi_mark !== "none" ? statusLabel(l.dhobi_mark) : "None"}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{qty(l.qty, l.uom)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{inr(l.rate)}</td>
                  <td className="px-2 py-1 text-right tabular-nums font-medium">{inr(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {d.marking_jobs.length > 0 && (
            <div className="rounded border p-2">
              <p className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">Dhobi marking queued ({o.collect_location_name ?? d.marking_jobs[0].location_name})</p>
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-0.5 pr-2">Job</th>
                    <th className="py-0.5 pr-2">Method</th>
                    <th className="py-0.5 pr-2">Instruction</th>
                    <th className="py-0.5 text-right">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {d.marking_jobs.map((j) => (
                    <tr key={j.id} className="border-b last:border-0">
                      <td className="py-0.5 pr-2 font-mono">{j.job_no}</td>
                      <td className="py-0.5 pr-2">{statusLabel(j.method)}</td>
                      <td className="py-0.5 pr-2">{j.instruction}</td>
                      <td className="py-0.5 text-right tabular-nums">{qty(j.qty, j.uom)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 rounded border p-2.5">
            <div className="space-y-0.5">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Payments received</p>
              {d.payment.receipts.length === 0 ? fromHeld <= 0.5 && (
                <p className="text-muted-foreground">No advance taken at booking</p>
              ) : d.payment.receipts.map((r) => (
                <p key={r.id}>{r.receipt_no} · {r.method.toUpperCase()} · <strong>{inr(r.amount)}</strong> <span className="text-muted-foreground">({r.location_name}, {formatDateTime(r.created_at)})</span></p>
              ))}
              {fromHeld > 0.5 && <p>From the advance already held · <strong>{inr(fromHeld)}</strong></p>}
              {o.notes && <p className="pt-1 text-[11px] text-muted-foreground">Notes: {o.notes}</p>}
            </div>
            <div className="space-y-0.5 border-l pl-3 text-right tabular-nums">
              <p><span className="text-muted-foreground">Booking total: </span><strong>{inr(d.payment.total)}</strong></p>
              <p><span className="text-muted-foreground">Paid so far: </span><strong>{inr(d.payment.received)}</strong></p>
              <p className="border-t pt-1 text-sm"><span className="text-muted-foreground">Balance on collection: </span><strong>{inr(d.payment.balance)}</strong></p>
            </div>
          </div>

          <DocFooter business={d.business} showBank={false} />
        </div>
      )}
    </PrintLayout>
  );
}
