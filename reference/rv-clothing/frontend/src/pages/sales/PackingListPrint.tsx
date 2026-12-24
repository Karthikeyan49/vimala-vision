import { useParams } from "react-router-dom";
import { Download } from "lucide-react";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { Button } from "@/components/ui/button";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { downloadCsv, type ExportColumn } from "@/lib/exportCsv";
import { formatDate } from "@/lib/format";

interface PackingRow {
  record_id: number;
  record_no: string;
  customer_id: number;
  student_name: string;
  student_code: string | null;
  admission_no: string | null;
  dhobi_no: string | null;
  class_name: string;
  class_label: string;
  section: string;
  gender: string | null;
  item_name: string;
  pattern_name: string | null;
  size: string | null;
  fit_type: string;
  measurement_text: string;
  qty: number;
  instructions: string | null;
}

interface PackingGroup {
  class_name: string;
  student_count: number;
  total_qty: number;
  rows: PackingRow[];
}

interface PackingListData {
  order: { id: number; so_no: string; order_date: string; required_date: string; party_name: string; school_name: string | null };
  dispatch: { id: number; dispatch_no: string; dispatch_date: string | null; status: string; location_name: string } | null;
  partial_lines: { item_name: string; size: string | null; dispatched_qty: number; ordered_qty: number }[];
  groups: PackingGroup[];
  rows: PackingRow[];
  totals: { students: number; pieces: number };
}

const CSV_COLUMNS: ExportColumn<PackingRow>[] = [
  { key: "class_name", label: "Class", value: (r) => r.class_name },
  { key: "student_name", label: "Student", value: (r) => r.student_name },
  { key: "student_code", label: "Student ID", value: (r) => r.student_code ?? "" },
  { key: "item_name", label: "Garment", value: (r) => r.item_name },
  { key: "pattern_name", label: "Pattern", value: (r) => r.pattern_name ?? "" },
  { key: "size", label: "Size", value: (r) => r.size ?? "" },
  { key: "fit_type", label: "Fit", value: (r) => r.fit_type },
  { key: "measurement_text", label: "Measurements", value: (r) => r.measurement_text },
  { key: "qty", label: "Qty", value: (r) => r.qty },
  { key: "instructions", label: "Instructions", value: (r) => r.instructions ?? "" },
  { key: "packed", label: "Packed", value: () => "" },
];

/** Printable A4 packing list per student grouped by class, with CSV download. */
export function PackingListPrint({ mode }: { mode: "order" | "dispatch" }) {
  const { id } = useParams();
  const path = mode === "dispatch" ? `/dispatches/${id}/packing-list` : `/sales-orders/${id}/packing-list`;
  const backTo = mode === "dispatch" ? `/sales/dispatch/${id}` : `/sales/orders/${id}`;
  const { data: d, loading, error } = useLoad(() => api.get<PackingListData>(path), [path]);
  const docLabel = d?.dispatch ? d.dispatch.dispatch_no : d?.order.so_no;

  const exportCsv = () => {
    if (!d) return;
    downloadCsv(`packing-list-${docLabel ?? id}`, CSV_COLUMNS, d.rows);
  };

  return (
    <PrintLayout
      title={docLabel ? `Packing list · ${docLabel}` : "Packing list"}
      paper="A4"
      orientation="portrait"
      backTo={backTo}
      loading={loading}
      error={error}
    >
      {d && (
        <div className="space-y-4 text-xs text-foreground">
          <div className="flex justify-end print:hidden">
            <Button size="sm" variant="outline" onClick={exportCsv}>
              <Download className="h-4 w-4" /> Download CSV
            </Button>
          </div>

          <PrintShopHeader heading="Packing list per student">
            {d.dispatch && <p>Dispatch <strong>{d.dispatch.dispatch_no}</strong></p>}
            <p>Order <strong>{d.order.so_no}</strong></p>
            <p>Ordered {formatDate(d.order.order_date)}</p>
            {d.dispatch?.dispatch_date ? <p>Date {formatDate(d.dispatch.dispatch_date)}</p> : <p>Required {formatDate(d.order.required_date)}</p>}
          </PrintShopHeader>

          <div className="flex flex-wrap items-baseline justify-between gap-2 rounded border p-2.5">
            <div>
              <p className="text-sm font-bold">{d.order.school_name ?? d.order.party_name}</p>
              {d.order.school_name && <p className="text-muted-foreground">Customer: {d.order.party_name}</p>}
              {d.dispatch && <p className="text-muted-foreground">From {d.dispatch.location_name}</p>}
            </div>
            <p className="tabular-nums">
              <strong>{d.totals.students}</strong> student{d.totals.students === 1 ? "" : "s"} · <strong>{d.totals.pieces}</strong> pcs
            </p>
          </div>

          {d.partial_lines.length > 0 && (
            <p className="rounded border border-warning/40 bg-warning/10 px-3 py-1.5 text-xs text-warning">
              Partial dispatch: {d.partial_lines.map((l) => `${l.item_name}${l.size ? ` ${l.size}` : ""} (${l.dispatched_qty} of ${l.ordered_qty})`).join(", ")}. Check quantities when packing each student.
            </p>
          )}

          {d.groups.length === 0 ? (
            <p className="rounded border border-dashed px-4 py-8 text-center text-muted-foreground">
              No student measurements are linked to this {mode === "dispatch" ? "dispatch" : "order"}.
            </p>
          ) : (
            d.groups.map((g) => (
              <section key={g.class_name} className="print-avoid-break overflow-hidden rounded border">
                <header className="flex items-baseline justify-between border-b bg-muted/50 px-3 py-1.5">
                  <strong className="text-sm">{g.class_name === "No class" ? g.class_name : `Class ${g.class_name}`}</strong>
                  <span className="tabular-nums text-muted-foreground">{g.student_count} student{g.student_count === 1 ? "" : "s"} · {g.total_qty} pcs</span>
                </header>
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b text-left text-[11px] text-muted-foreground">
                      <th className="px-2 py-1">Student</th>
                      <th className="px-2 py-1">Class</th>
                      <th className="px-2 py-1">Garment</th>
                      <th className="px-2 py-1">Size / measure</th>
                      <th className="px-2 py-1 text-right">Qty</th>
                      <th className="w-12 px-2 py-1 text-center">Pack</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((r) => (
                      <tr key={r.record_id} className="border-b last:border-0 align-top">
                        <td className="px-2 py-1.5">
                          <strong>{r.student_name}</strong>
                          {(r.admission_no || r.student_code) && <span className="block text-[10px] text-muted-foreground">{r.admission_no ?? r.student_code}</span>}
                        </td>
                        <td className="px-2 py-1.5">{r.class_name}</td>
                        <td className="px-2 py-1.5">
                          {r.item_name}
                          {r.pattern_name && <span className="block text-[10px] text-muted-foreground">{r.pattern_name}</span>}
                        </td>
                        <td className="px-2 py-1.5">
                          {r.size ? <strong>{r.size}</strong> : "—"}
                          {r.measurement_text && <span className="block text-[11px]">{r.measurement_text}</span>}
                          {r.instructions && <span className="block text-[10px] italic text-muted-foreground">{r.instructions}</span>}
                        </td>
                        <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{r.qty}</td>
                        <td className="px-2 py-1.5 text-center text-base leading-none">☐</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))
          )}

          <div className="grid grid-cols-2 gap-6 pt-6 text-[11px]">
            <div>
              <p className="mt-10 border-t px-4 pt-1 text-center">Packed by</p>
            </div>
            <PrintSignatory label="Checked by" />
          </div>
        </div>
      )}
    </PrintLayout>
  );
}

export function OrderPackingListPrint() {
  return <PackingListPrint mode="order" />;
}

export function DispatchPackingListPrint() {
  return <PackingListPrint mode="dispatch" />;
}

export default PackingListPrint;
