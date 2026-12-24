import { useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, type PrintPaper } from "@/components/PrintLayout";
import { SegmentedControl } from "@/components/forms";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, formatQty, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";
import { STAGES, STAGE_LABEL, stageLabel, type JobDetail } from "./jobwork";

/** Printable job card (A4 or A5) handed to an in-house unit or job worker with the fabric or cut pieces. */
export default function JobCardPrint() {
  const { id } = useParams();
  const { user, can } = useAuth();
  const canCommercial = user?.role !== "job_worker" && can(["costing.view", "accounts.view"]);
  const canCost = user?.role !== "job_worker" && can("costing.view");
  const [paper, setPaper] = useState<PrintPaper>("A4");
  const { data: wo, loading, error } = useRecord<JobDetail>("/work-orders", id ? Number(id) : null);
  const rec = wo?.reconciliation;
  const stageIdx = wo?.current_stage ? STAGES.indexOf(wo.current_stage) : -1;

  return (
    <PrintLayout
      title={wo ? `Work card · ${wo.wo_no}` : "Work card"}
      paper={paper}
      backTo="/production/work-orders"
      loading={loading}
      error={error}
      actions={
        <SegmentedControl
          size="sm"
          fullWidth={false}
          ariaLabel="Paper size"
          value={paper}
          onChange={setPaper}
          options={[{ value: "A4", label: "A4" }, { value: "A5", label: "A5" }]}
        />
      }
    >
      {wo && rec && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="Work Card" />

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-0.5">
              <p className="text-xs text-muted-foreground">Unit / Job worker</p>
              <p className="text-base font-semibold">{wo.unit_name}</p>
              <p className="text-xs text-muted-foreground">
                {wo.work_type === "job_work" ? "Job work" : "In-house"}
                {wo.job_worker_name ? ` · ${wo.job_worker_name}` : ""}
              </p>
              {wo.school_name && (
                <p className="pt-1">
                  <strong>School:</strong> {wo.school_name}
                  {wo.batch_no ? ` (${wo.batch_no}${wo.batch_season ? ` · ${wo.batch_season}` : ""})` : ""}
                </p>
              )}
              <p>
                <strong>Garment:</strong> {wo.style_name} <span className="text-xs text-muted-foreground">({wo.style_sku})</span>
              </p>
              {wo.pattern_name && (
                <p>
                  <strong>Pattern:</strong> {wo.pattern_name}
                </p>
              )}
            </div>

            <div className="space-y-0.5 text-right">
              <p className="text-lg font-bold">{wo.wo_no}</p>
              <p>
                Status: <strong>{statusLabel(wo.status)}</strong> · Stage: <strong>{stageLabel(wo.current_stage)}</strong>
              </p>
              <p>Start date: {formatDate(wo.start_date)}</p>
              {wo.first_issued_on && <p>First issued: {formatDate(wo.first_issued_on)}</p>}
              <p>
                Expected back: <strong>{formatDate(wo.expected_return_date)}</strong>
              </p>
              <p>Deliver finished goods to: {wo.receipt_location_name}</p>
              {canCommercial && wo.job_rate !== null && <p>Job rate: {inr(wo.job_rate)} / pc</p>}
              {canCost && wo.work_type === "in_house" && wo.wages && wo.wages.total > 0 && (
                <p>Recorded stage wages: {inr(wo.wages.total)}</p>
              )}
            </div>
          </div>

          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Size mix — pieces to make</p>
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-y bg-muted/30">
                  <th className="py-1.5 text-left">Size</th>
                  <th className="py-1.5 text-left">SKU</th>
                  <th className="py-1.5 text-right">Planned pcs</th>
                  <th className="py-1.5 text-right">Received good</th>
                  <th className="py-1.5 text-right">Rejected</th>
                  <th className="py-1.5 text-right">Pending</th>
                </tr>
              </thead>
              <tbody>
                {wo.lines.map((l) => (
                  <tr key={l.id} className="border-b">
                    <td className="py-1 font-medium">{l.size ?? "—"}</td>
                    <td className="py-1 text-muted-foreground">{l.variant_sku}</td>
                    <td className="py-1 text-right tabular-nums">{l.planned_qty}</td>
                    <td className="py-1 text-right tabular-nums">{l.good_qty || "—"}</td>
                    <td className="py-1 text-right tabular-nums">{l.rejected_qty || "—"}</td>
                    <td className="py-1 text-right tabular-nums">{Math.max(0, l.planned_qty - l.good_qty)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-b font-semibold">
                  <td colSpan={2} className="py-1.5">Total</td>
                  <td className="py-1.5 text-right tabular-nums">{wo.planned_pcs}</td>
                  <td className="py-1.5 text-right tabular-nums">{rec.good_pcs || "—"}</td>
                  <td className="py-1.5 text-right tabular-nums">{rec.rejected_pcs || "—"}</td>
                  <td className="py-1.5 text-right tabular-nums">{wo.pending_pcs}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Material ({wo.issue_kind === "cut_pieces" ? "Cut pieces in sets" : wo.issue_kind === "goods" ? "Bought goods (pieces)" : `${wo.fabric_name ?? "Fabric"} · plan ${qty(wo.planned_metres, "m")} (${qty(wo.metres_per_pc, "m")}/pc)`})
            </p>
            {wo.issues.length > 0 ? (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y bg-muted/30">
                    <th className="py-1 text-left">Issue no</th>
                    <th className="py-1 text-left">Date</th>
                    <th className="py-1 text-left">Material</th>
                    <th className="py-1 text-left">Lot / Roll</th>
                    <th className="py-1 text-left">From</th>
                    <th className="py-1 text-left">Challan</th>
                    <th className="py-1 text-right">Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {wo.issues.map((i) => (
                    <tr key={i.id} className="border-b">
                      <td className="py-1 font-medium">{i.issue_no}</td>
                      <td className="py-1">{formatDate(i.issue_date)}</td>
                      <td className="py-1">{i.kind === "cut_pieces" || i.kind === "goods" ? i.variant_label : (wo.fabric_name ?? "Fabric")}</td>
                      <td className="py-1">
                        {i.lots?.length
                          ? i.lots.map((l) => [l.roll_no ?? l.lot_no, l.supplier_lot, l.shade, l.width_in ? `${l.width_in}"` : null, qty(l.qty, "m")].filter(Boolean).join(" / ")).join(", ")
                          : (i.lot_no || "—")}
                      </td>
                      <td className="py-1">{i.from_name}</td>
                      <td className="py-1">{i.challan ?? "—"}</td>
                      <td className="py-1 text-right tabular-nums">
                        {i.kind === "cut_pieces" ? qty(i.sets, "set") : i.kind === "goods" ? qty(i.sets, "pc") : qty(i.metres, "m")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-xs text-muted-foreground">No material issued yet (source: {wo.source_name}).</p>
            )}
          </div>

          {!!wo.trims?.lines.length && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Trims requirement</p>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y bg-muted/30">
                    <th className="py-1 text-left">Trim</th>
                    <th className="py-1 text-right">Required</th>
                    <th className="py-1 text-right">Issued</th>
                    <th className="py-1 text-right">At unit</th>
                    <th className="py-1 text-right">Consumed</th>
                  </tr>
                </thead>
                <tbody>
                  {wo.trims.lines.map((t) => (
                    <tr key={t.variant_id} className="border-b">
                      <td className="py-1 font-medium">{t.label}</td>
                      <td className="py-1 text-right tabular-nums">{qty(t.required, t.uom)}</td>
                      <td className="py-1 text-right tabular-nums">{qty(t.issued, t.uom)}</td>
                      <td className="py-1 text-right tabular-nums">{qty(t.at_unit, t.uom)}</td>
                      <td className="py-1 text-right tabular-nums">{qty(t.consumed, t.uom)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!!wo.measurements?.length && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Made-to-measure specifications</p>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y bg-muted/30">
                    <th className="py-1 text-left">Record</th>
                    <th className="py-1 text-left">Person</th>
                    <th className="py-1 text-left">Class</th>
                    <th className="py-1 text-left">Size / Fit</th>
                    <th className="py-1 text-right">Qty</th>
                    <th className="py-1 text-left">Measurements & instructions</th>
                  </tr>
                </thead>
                <tbody>
                  {wo.measurements.map((m) => (
                    <tr key={m.id} className="border-b">
                      <td className="py-1 font-medium">{m.record_no}</td>
                      <td className="py-1">{m.person_name}</td>
                      <td className="py-1">{m.class_name ?? "—"}</td>
                      <td className="py-1">{[m.final_size, m.fit_type].filter(Boolean).join(" · ")}</td>
                      <td className="py-1 text-right tabular-nums">{m.qty}</td>
                      <td className="py-1">{[m.measurement_text, m.instructions].filter(Boolean).join(" — ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Process stages</p>
            <div className="grid grid-cols-6 gap-1.5 text-center text-xs">
              {STAGES.map((s, i) => {
                const done = stageIdx >= 0 && (i < stageIdx || (wo.current_stage === "done" && i === stageIdx));
                const here = i === stageIdx && wo.current_stage !== "done";
                return (
                  <div key={s} className="rounded border p-1.5">
                    <p className="font-semibold">{STAGE_LABEL[s]}</p>
                    <p className="text-[11px] text-muted-foreground">{done ? "✓ Done" : here ? "In progress" : "Pending"}</p>
                  </div>
                );
              })}
            </div>
            {!!wo.stage_progress?.some((p) => p.done_total !== null) && (
              <table className="mt-2 w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y bg-muted/30">
                    <th className="py-1 text-left">Stage</th>
                    <th className="py-1 text-right">Done / Expected</th>
                    <th className="py-1 text-left pl-2">By size</th>
                  </tr>
                </thead>
                <tbody>
                  {wo.stage_progress
                    .filter((p) => p.done_total !== null || p.finished)
                    .map((p) => (
                      <tr key={p.stage} className="border-b">
                        <td className="py-1 font-medium">{p.label}</td>
                        <td className="py-1 text-right tabular-nums">
                          {p.done_total === null ? "—" : formatQty(p.done_total)} / {formatQty(p.expected_total)}
                        </td>
                        <td className="py-1 pl-2 text-muted-foreground">
                          {p.per_size ? p.lines.map((l) => `${l.size}: ${l.done ?? 0}/${l.expected}`).join(" · ") : (p.by_name ?? "Summary count")}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}
          </div>

          {wo.instructions && (
            <p className="whitespace-pre-line text-xs">
              <strong>Instructions:</strong> {wo.instructions}
            </p>
          )}

          <div className="grid grid-cols-3 gap-6 pt-8 text-xs">
            <div className="border-t pt-1">Issued by ({wo.source_name})</div>
            <div className="border-t pt-1 text-center">Received by ({wo.unit_name})</div>
            <div className="border-t pt-1 text-right">Checked on return (QC)</div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
