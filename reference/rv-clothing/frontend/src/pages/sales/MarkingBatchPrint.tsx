import { useParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";

interface BatchParty {
  id: number;
  code: string;
  name: string;
  contact_person: string | null;
  mobile: string | null;
  address: string | null;
  city: string | null;
}

interface BatchJob {
  id: number;
  job_no: string;
  method: string;
  status: string;
  dhobi_no: string;
  instruction: string;
  item_name: string;
  label: string;
  uom: string;
  qty: number;
  sent_qty: number | null;
  returned_qty: number;
  rate: number | null;
  cost: number | null;
  student_name: string | null;
  school_name: string | null;
  so_no: string | null;
}

interface BatchSlipData {
  batch_no: string;
  location_id: number;
  location_name: string;
  party: BatchParty | null;
  sent_at: string | null;
  sent_by_name: string | null;
  expected_back: string | null;
  jobs: BatchJob[];
  totals: { jobs: number; qty: number; sent_qty: number; returned_qty: number; cost: number };
}

/** Outside dhobi marking batch handover slip (`/print/marking-batches/:batchNo`). */
export default function MarkingBatchPrint() {
  const { batchNo } = useParams();
  const { data: d, loading, error } = useLoad(
    () => api.get<BatchSlipData>(`/stitch-jobs/batches/${encodeURIComponent(batchNo ?? "")}`),
    [batchNo],
  );

  return (
    <PrintLayout
      title={d ? `Marking batch · ${d.batch_no}` : "Marking batch"}
      paper="A4"
      orientation="portrait"
      backTo="/sales/dispatch?view=collections&tab=stitching"
      loading={loading}
      error={error}
    >
      {d && (
        <div className="space-y-4 text-xs">
          <div className="flex items-start justify-between border-b-2 border-foreground pb-3">
            <div>
              <h1 className="text-xl font-bold">Outside dhobi marking batch</h1>
              <p className="text-muted-foreground">Branch: <strong className="text-foreground">{d.location_name}</strong></p>
              {d.sent_by_name && <p className="text-muted-foreground">Sent by {d.sent_by_name}{d.sent_at ? ` on ${formatDateTime(d.sent_at)}` : ""}</p>}
            </div>
            <div className="text-right">
              <p className="text-base font-bold font-mono">{d.batch_no}</p>
              {d.expected_back && <p>Expected back: <strong>{formatDate(d.expected_back)}</strong></p>}
            </div>
          </div>

          {d.party && (
            <div className="rounded border p-3">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Outside marking shop / job worker</p>
              <p className="text-sm font-semibold">{d.party.name} <span className="font-mono text-xs text-muted-foreground">({d.party.code})</span></p>
              <p>{[d.party.contact_person, d.party.mobile, d.party.address, d.party.city].filter(Boolean).join(" · ") || "—"}</p>
            </div>
          )}

          <table className="w-full border-collapse rounded border">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-2 py-1.5">Job</th>
                <th className="px-2 py-1.5">Dhobi no.</th>
                <th className="px-2 py-1.5">Method</th>
                <th className="px-2 py-1.5">Item & instruction</th>
                <th className="px-2 py-1.5">Student / Order</th>
                <th className="px-2 py-1.5 text-right">Sent</th>
                <th className="px-2 py-1.5 text-right">Back</th>
                <th className="px-2 py-1.5 text-right">Rate</th>
                <th className="px-2 py-1.5 text-center">☐</th>
              </tr>
            </thead>
            <tbody>
              {d.jobs.map((j) => (
                <tr key={j.id} className="border-b last:border-0">
                  <td className="px-2 py-1.5 font-mono">{j.job_no}</td>
                  <td className="px-2 py-1.5 font-mono text-base font-bold">{j.dhobi_no}</td>
                  <td className="px-2 py-1.5 font-medium">{statusLabel(j.method)}</td>
                  <td className="px-2 py-1.5">
                    <span className="font-medium">{j.instruction}</span>
                    <span className="block text-[11px] text-muted-foreground">{j.label}</span>
                  </td>
                  <td className="px-2 py-1.5">{[j.student_name, j.school_name, j.so_no].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{qty(j.sent_qty ?? j.qty, j.uom)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{qty(j.returned_qty, j.uom)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{j.rate !== null ? inr(j.rate) : "—"}</td>
                  <td className="px-2 py-1.5 text-center">☐</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="flex flex-wrap items-center justify-between rounded border bg-muted/30 px-3 py-2 font-medium tabular-nums">
            <span>Jobs: {d.totals.jobs}</span>
            <span>Sent pieces: {d.totals.sent_qty}</span>
            <span>Returned: {d.totals.returned_qty}</span>
            <span>Cost billed: {inr(d.totals.cost)}</span>
          </div>

          <div className="grid grid-cols-3 gap-6 pt-8">
            <p className="border-t pt-1">Sent by</p>
            <p className="border-t pt-1">Received by marking shop</p>
            <p className="border-t pt-1">Checked back in</p>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
