import { useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory, type PrintPaper } from "@/components/PrintLayout";
import { SegmentedControl } from "@/components/forms";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, humanise } from "@/lib/format";
import { qty } from "@/lib/units";
import { GENDER_LABEL, type PlanDetail } from "./planTypes";

const n = (x: number | null | undefined) => (x === null || x === undefined ? "—" : String(Math.round(x * 1000) / 1000));
const m = (x: number | null | undefined) => (x === null || x === undefined ? "—" : qty(Math.round(x * 1000) / 1000, "m"));

/** Printable School Job Card summary (PR-09). */
export default function ProductionPlanPrint() {
  const { id } = useParams();
  const planId = id ? Number(id) : null;
  const [paper, setPaper] = useState<PrintPaper>("A4");
  const { data: plan, loading, error } = useRecord<PlanDetail>("/production-plans", planId);

  return (
    <PrintLayout
      title={plan ? `School Job Card · ${plan.plan_no}` : "School Job Card"}
      paper={paper}
      backTo={planId ? `/production/plans/${planId}` : "/production/plans"}
      loading={loading}
      error={error}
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
      {plan && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="School Job Card">
            <p><strong>{plan.plan_no}</strong> · Rev {plan.revision} ({humanise(plan.status)})</p>
            <p>Season {plan.season}</p>
          </PrintShopHeader>

          <div className="grid grid-cols-2 gap-3 rounded border p-3 text-xs sm:grid-cols-3">
            <div>
              <p className="text-muted-foreground">School</p>
              <p className="font-semibold">{plan.school_name} ({plan.school_code})</p>
            </div>
            <div>
              <p className="text-muted-foreground">Formula</p>
              <p className="font-semibold">{plan.formula_name}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Agreement</p>
              <p className="font-semibold">{plan.agreement_no ?? "—"}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Students / Quota</p>
              <p className="font-semibold">{plan.totals.students} students · {n(plan.revision > 0 ? plan.totals.approved : plan.totals.working)} pcs</p>
            </div>
            <div>
              <p className="text-muted-foreground">From Stock / To Make</p>
              <p className="font-semibold">{n(plan.totals.from_stock)} stock · {n(plan.totals.to_make)} make</p>
            </div>
            <div>
              <p className="text-muted-foreground">Released / Made</p>
              <p className="font-semibold">{n(plan.totals.released)} released · {n(plan.totals.completed)} made</p>
            </div>
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b-2 border-foreground text-left">
                  <th className="py-1.5 pr-2">Garment · Classes</th>
                  <th className="py-1.5 pr-2">Size</th>
                  <th className="py-1.5 pr-2 text-right">Quota</th>
                  <th className="py-1.5 pr-2 text-right">Stock</th>
                  <th className="py-1.5 pr-2 text-right">To make</th>
                  <th className="py-1.5 pr-2 text-right">Released</th>
                  <th className="py-1.5 text-right">Made</th>
                </tr>
              </thead>
              <tbody>
                {plan.lines.map((l) => (
                  <tr key={l.id} className="border-b">
                    <td className="py-1 pr-2">
                      <strong>{l.pattern_name}</strong>
                      <span className="ml-1 text-muted-foreground">· {l.group_label ?? GENDER_LABEL[l.gender]}</span>
                    </td>
                    <td className="py-1 pr-2 font-medium">{l.size ?? "Std"}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{n(plan.revision > 0 ? l.approved_qty : l.working_qty)}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{n(l.stock_allocated)}</td>
                    <td className="py-1 pr-2 text-right font-semibold tabular-nums">{n(l.to_make)}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{n(l.released_qty)}</td>
                    <td className="py-1 text-right tabular-nums">{n(l.completed_qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {plan.fabrics.length > 0 && (
            <div className="overflow-x-auto print:overflow-visible">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Fabric summary</p>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-1 pr-2">Fabric</th>
                    <th className="py-1 pr-2 text-right">Required</th>
                    <th className="py-1 pr-2 text-right">Held</th>
                    <th className="py-1 pr-2 text-right">On PO</th>
                    <th className="py-1 text-right">To buy</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.fabrics.map((f) => (
                    <tr key={f.id} className="border-b">
                      <td className="py-1 pr-2">{f.label} ({f.sku})</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{m(f.required_m)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{m(f.held_m)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{m(f.on_order_m)}</td>
                      <td className="py-1 text-right font-semibold tabular-nums">{m(f.to_purchase_m)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {plan.trims && plan.trims.length > 0 && (
            <div className="overflow-x-auto print:overflow-visible">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Trims summary</p>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-1 pr-2">Trim</th>
                    <th className="py-1 pr-2 text-right">Required</th>
                    <th className="py-1 pr-2 text-right">Pending</th>
                    <th className="py-1 pr-2 text-right">Free WH</th>
                    <th className="py-1 text-right">Short</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.trims.map((tr) => (
                    <tr key={tr.variant_id} className="border-b">
                      <td className="py-1 pr-2">{tr.label} ({tr.sku})</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{qty(tr.required_qty, tr.uom)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{qty(tr.pending_qty, tr.uom)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{qty(tr.free_warehouse_qty, tr.uom)}</td>
                      <td className="py-1 text-right font-semibold tabular-nums">{qty(tr.short_qty, tr.uom)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {plan.work_orders.length > 0 && (
            <div className="overflow-x-auto print:overflow-visible">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Linked work cards</p>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-1 pr-2">Work card</th>
                    <th className="py-1 pr-2">Pattern</th>
                    <th className="py-1 pr-2">Unit</th>
                    <th className="py-1 pr-2 text-right">Planned</th>
                    <th className="py-1 pr-2 text-right">Made</th>
                    <th className="py-1 pr-2">Due</th>
                    <th className="py-1">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.work_orders.map((w) => (
                    <tr key={w.id} className="border-b">
                      <td className="py-1 pr-2 font-medium">{w.wo_no}</td>
                      <td className="py-1 pr-2">{w.pattern_name ?? "—"}</td>
                      <td className="py-1 pr-2">{w.unit_name}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{n(w.planned_pcs)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{n(w.good_pcs)}</td>
                      <td className="py-1 pr-2">{formatDate(w.due_date)}</td>
                      <td className="py-1">{humanise(w.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <PrintSignatory className="pt-4" />
        </div>
      )}
    </PrintLayout>
  );
}
