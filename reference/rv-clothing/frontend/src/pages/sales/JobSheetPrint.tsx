import { useParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";

interface Person { id: number; record_no: string; person_name: string; phone: string | null; class_name: string | null; gender: string | null; trial_size: string | null; final_size: string | null; fit_type: string; qty: number; measurement_text: string; instructions: string | null }
interface Sheet {
  so_no: string; order_date: string; required_date: string; status: string; party_name: string; school_name: string | null; person_name: string | null; person_phone: string | null;
  lines: { id: number; item_name: string; size: string | null; pattern_name: string | null; qty: number; fulfilment: string; fit_type: string; line_note: string | null; people: Person[] }[];
  job_cards: { wo_no: string; status: string; current_stage: string | null; unit_name: string; assigned_name: string | null; department: string | null; due_date: string }[];
}
const METHOD: Record<string, string> = { stock: "From stock", buy: "Buy and sell", buy_process: "Buy, then send for work", make: "Make" };
const FIT: Record<string, string> = { standard: "Standard size", alteration: "Standard + alteration", custom: "Custom-measured" };

/** The order's job sheet (requiremt2.md 6.3 §5): each line's method and fit, and the people on it with their sizes, measurements and instructions — for the cutter and the tailor. */
export default function JobSheetPrint() {
  const { id } = useParams();
  const { data: d, loading, error } = useLoad(() => api.get<Sheet>(`/sales-orders/${id}/measurements`), [id]);
  return (
    <PrintLayout title={d ? `Job sheet · ${d.so_no}` : "Job sheet"} backTo="/sales/orders" loading={loading} error={error}>
      {d && (
        <div className="space-y-4 text-sm">
          <div className="flex items-start justify-between border-b-2 border-foreground pb-2">
            <div><h1 className="text-xl font-bold">Job sheet</h1><p>{d.person_name ? `${d.person_name}${d.person_phone ? ` · ${d.person_phone}` : ""}` : d.school_name ?? d.party_name}</p>{d.school_name && <p className="text-xs">Billed to {d.party_name}</p>}</div>
            <div className="text-right"><p>Order <strong>{d.so_no}</strong></p><p>Ordered {formatDate(d.order_date)}</p><p>Deliver by <strong>{formatDate(d.required_date)}</strong></p></div>
          </div>
          {d.lines.map((l) => (
            <section key={l.id} className="break-inside-avoid rounded border">
              <header className="flex flex-wrap items-baseline justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
                <strong>{l.item_name} · size {l.size ?? "—"}{l.pattern_name ? ` · pattern ${l.pattern_name}` : ""}</strong>
                <span>{l.qty} pcs · {FIT[l.fit_type] ?? l.fit_type} · {METHOD[l.fulfilment] ?? l.fulfilment}</span>
              </header>
              {l.line_note && <p className="px-3 py-1 text-xs italic">{l.line_note}</p>}
              {l.people.length > 0 && (
                <table className="w-full text-xs">
                  <thead><tr className="border-b text-left"><th className="px-3 py-1">Person</th><th className="px-3 py-1">Class</th><th className="px-3 py-1">Trial → final</th><th className="px-3 py-1">Measurements</th><th className="px-3 py-1">Instructions</th><th className="px-3 py-1 text-right">Pcs</th><th className="px-3 py-1">Done</th></tr></thead>
                  <tbody>{l.people.map((p) => (
                    <tr key={p.id} className="border-b last:border-0 align-top">
                      <td className="px-3 py-1"><strong>{p.person_name}</strong><span className="block text-[10px]">{p.record_no}</span></td>
                      <td className="px-3 py-1">{[p.class_name, p.gender === "male" ? "Boy" : p.gender === "female" ? "Girl" : null].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="px-3 py-1">{p.trial_size ?? "—"} → <strong>{p.final_size ?? "—"}</strong></td>
                      <td className="px-3 py-1">{p.measurement_text || "—"}</td><td className="px-3 py-1">{p.instructions ?? "—"}</td>
                      <td className="px-3 py-1 text-right">{p.qty}</td><td className="px-3 py-1">☐</td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
            </section>
          ))}
          {d.job_cards.length > 0 && (
            <div><p className="font-semibold">Work cards</p>
              <ul className="text-xs">{d.job_cards.map((c) => <li key={c.wo_no}>{c.wo_no} — {c.assigned_name ?? c.unit_name}{c.department ? ` · ${c.department}` : ""} · {c.current_stage ?? c.status} · due {formatDate(c.due_date)}</li>)}</ul>
            </div>
          )}
          <div className="grid grid-cols-3 gap-6 pt-8 text-xs"><p className="border-t pt-1">Measured / checked by</p><p className="border-t pt-1">Cut / stitched by</p><p className="border-t pt-1">Trial and QC</p></div>
        </div>
      )}
    </PrintLayout>
  );
}
