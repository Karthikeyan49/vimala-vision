import { DrawerSection, MiniTable } from "@/components/erp/RecordDrawer";
import { useAuth } from "@/contexts/AuthContext";
import { formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import type { JobDetail } from "./jobwork";

export function WorkCardWages({ wo }: { wo: JobDetail }) {
  const { can } = useAuth();
  if (!can("costing.view")) return null;
  const workerEvents = (wo.wage_events ?? []).filter((e) => e.worker_name || e.is_batch);
  return <DrawerSection title="Wages">
    {wo.work_type === "job_work" ? <p className="text-sm">Job charge {wo.job_charge == null ? "—" : inr(wo.job_charge)} (rate {wo.job_rate == null ? "—" : inr(wo.job_rate)} × {qty(wo.reconciliation.good_pcs, "pc")}).</p> : <>
      <MiniTable rows={wo.wages?.stages ?? []} empty="No stage quantities recorded yet" columns={[
        { label: "Stage", render: (s) => s.label },
        { label: "Pieces", align: "right", render: (s) => qty(s.pieces, "pc") },
        { label: "Rate / pc", align: "right", render: (s) => s.rate === null ? (s.amount > 0 ? "Mixed" : "—") : inr(s.rate) },
        { label: "Amount", align: "right", render: (s) => s.rate === null && s.amount <= 0 ? "—" : inr(s.amount) },
      ]} />
      {workerEvents.length > 0 && (
        <div className="space-y-1.5 pt-2">
          <h4 className="text-xs font-medium text-muted-foreground">Recorded by worker / batch</h4>
          <MiniTable rows={workerEvents} columns={[
            { label: "When", render: (e) => formatDateTime(e.created_at) },
            { label: "Worker", render: (e) => e.worker_name ?? "—" },
            { label: "Stage", render: (e) => `${e.label}${e.is_batch ? " (batch)" : ""}` },
            { label: "Pieces", align: "right", render: (e) => qty(e.pieces, "pc") },
            { label: "Rate / pc", align: "right", render: (e) => e.rate === null ? "—" : inr(e.rate) },
            { label: "Amount", align: "right", render: (e) => e.rate === null ? "—" : inr(e.amount) },
          ]} />
        </div>
      )}
      <p className="text-sm font-semibold">Total wages so far: {inr(wo.wages?.total ?? 0)}</p>
      <p className="text-xs text-muted-foreground">A dash means no wage rate was recorded. Set rates in Manufacturing → Setup → Stage wages for future completed stages.</p>
    </>}
  </DrawerSection>;
}
