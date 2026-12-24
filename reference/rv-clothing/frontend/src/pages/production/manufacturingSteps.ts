import type { Step } from "@/components/erp/Pipeline";
import type { NextStep } from "@/components/erp/NextStepBanner";
import { qty } from "@/lib/units";
import type { JobDetail } from "@/pages/jobwork/jobwork";
import { stageLabel, STAGES } from "@/pages/jobwork/jobwork";
import type { PlanDetail } from "./planTypes";

export type { NextStep };

export function workCardNextStep(wo: JobDetail): NextStep {
  const r = wo.reconciliation;
  if (wo.status === "cancelled") return { title: "Work Card cancelled", detail: "Unused material and remaining reservations have been returned. The issue history is kept.", action: null };
  if (wo.status === "closed") return { title: "Work Card closed", detail: `${qty(r.good_pcs, "pc")} received. Material is reconciled; the history and charges are kept.`, action: null };
  if (wo.status === "draft") return { title: "Release this Work Card", detail: `Check the sizes and ${wo.unit_name} before releasing. Material is issued from the released card.`, action: "release" };
  if (wo.status === "released") return { title: `Issue ${wo.issue_kind === "fabric" ? "fabric" : wo.issue_kind === "goods" ? "goods" : "cut pieces"} to ${wo.unit_name}`, detail: wo.issue_kind === "fabric" ? `${qty(Math.max(0, wo.planned_metres - r.issued_metres), "m")} still to issue · ${qty(wo.planned_metres, "m")} planned.` : `${qty(Math.max(0, wo.planned_pcs - r.issued_sets), wo.issue_kind === "goods" ? "pc" : "set")} still to issue.`, action: "issue" };
  if (wo.variance_status === "pending" && wo.variance_recount) {
    return { title: "Recount the yield variance", detail: wo.variance_note ? `Returned for recount: ${wo.variance_note}` : "Recount finished output and material consumption and resend for approval.", action: "recount" };
  }
  if (wo.variance_status === "pending") return { title: "Approve the yield variance", detail: `${qty(r.good_pcs, "pc")} received against ${qty(wo.planned_pcs, "pc")} planned${r.issued_metres > 0 ? ` · ${qty(r.used_metres + r.scrap_metres, "m")} used / scrapped against ${qty(wo.planned_metres, "m")} planned` : ""}. Approval is required before closing.`, action: "variance" };
  if ((r.material_difference_m ?? 0) < -0.0005 || (r.material_difference_sets ?? 0) < -0.0005) return { title: "Review the material discrepancy before closing", detail: `More material is accounted for than issued: ${qty(r.material_difference_m ?? 0, "m")} · ${qty(r.material_difference_sets ?? 0, wo.issue_kind === "goods" ? "pc" : "set")}. Check the issue and receipt history.`, action: "history" };
  if ((wo.unclassified_rejects ?? []).some((l) => l.qty > 0)) return { title: "Classify the rejected pieces", detail: "Record whether the rejected pieces need rework, are seconds, or are scrap. They are listed separately until QC decides.", action: "rejects" };
  if ((wo.rework?.pending ?? 0) > 0) return { title: `Receive rework — ${qty(wo.rework!.pending, "pc")} at ${wo.unit_name}`, detail: "Record good pieces, seconds or scrap before closing the card.", action: "rework_receive" };
  if (wo.status === "completed") {
    const material = [r.remaining_metres > 0 ? qty(r.remaining_metres, "m") : null, r.remaining_sets > 0 ? qty(r.remaining_sets, wo.issue_kind === "goods" ? "pc" : "set") : null].filter(Boolean).join(" and ");
    if (material) return { title: `Reconcile ${material} still at the unit before closing`, detail: "Receive unused material back, record its actual use, or record an agreed loss when closing.", action: "reconcile" };
    return { title: "Close this Work Card", detail: (wo.trims?.lines ?? []).some((t) => t.at_unit > 0) ? "Return any unused trims first. Closing records the remaining issued trims as consumed." : "All planned good pieces are back and issued material is reconciled.", action: "close" };
  }
  if (wo.status === "fabric_issued" && !wo.acknowledgment) return { title: `Acknowledge material at ${wo.unit_name}`, detail: "The material has been issued. The unit can acknowledge it and start, or report its next stage.", action: "start" };
  if (wo.status === "part_received" || ["qc", "packed", "done"].includes(wo.current_stage ?? "")) return { title: `Receive finished — ${qty(wo.pending_pcs, "pc")} of ${qty(wo.planned_pcs, "pc")} pending`, detail: `At ${wo.unit_name}: ${stageLabel(wo.current_stage)}. Enter real consumption and any returned material.`, action: "receive" };
  return { title: `At ${wo.unit_name}: ${stageLabel(wo.current_stage)}`, detail: wo.stage_age_days == null ? "The unit reports each process as it happens; finished output is received separately." : `In this stage for ${wo.stage_age_days} day${wo.stage_age_days === 1 ? "" : "s"}. Report the next stage or receive output.`, action: wo.next_stage ? "stage" : "receive" };
}

export function workCardPipeline(wo: JobDetail): Step[] {
  const r = wo.reconciliation;
  const issued = r.issued_metres > 0 || r.issued_sets > 0;
  const ended = ["closed", "cancelled"].includes(wo.status);
  const reported = ended ? wo.stages[wo.stages.length - 1]?.stage ?? (wo.issue_kind === "fabric" ? "cutting" : "stitching") : wo.current_stage ?? "cutting";
  const stageAt = STAGES.indexOf(reported);
  const state = (done: boolean, current: boolean): Step["state"] => done ? "done" : ended ? "stopped" : current ? "current" : "todo";
  const reconciled = issued && Math.abs(r.material_difference_m ?? r.remaining_metres) < 0.0005 && Math.abs(r.material_difference_sets ?? r.remaining_sets) < 0.0005 && !(wo.trims?.lines ?? []).some((t) => t.at_unit > 0);
  return [
    { key: "release", title: "Released", state: state(wo.status !== "draft" && wo.status !== "cancelled" || issued, wo.status === "draft"), detail: wo.status === "draft" ? "Draft — no material dispatched" : "Work assigned to the unit" },
    { key: "issue", title: "Material issued", state: state(issued, wo.status === "released"), detail: [r.issued_metres > 0 ? qty(r.issued_metres, "m") : null, r.issued_sets > 0 ? qty(r.issued_sets, wo.issue_kind === "goods" ? "pc" : "set") : null].filter(Boolean).join(" · ") || "No issue recorded" },
    { key: "cut", title: "Cutting", state: wo.issue_kind !== "fabric" ? "skipped" : state(issued && stageAt > 0, issued && stageAt === 0), detail: wo.issue_kind === "cut_pieces" ? "Cut before this card" : wo.issue_kind === "goods" ? "Bought goods sent for work" : issued && stageAt > 0 ? "Unit reported cutting finished" : "Awaiting cutting progress" },
    { key: "process", title: "Unit stages", state: state(issued && reported === "done", issued && stageAt > 0), detail: issued ? `Last reported: ${stageLabel(reported)}` : "Not started" },
    { key: "receipt", title: "Finished received", state: state(r.good_pcs >= wo.planned_pcs && r.good_pcs > 0, r.good_pcs > 0), detail: `${qty(r.good_pcs, "pc")} of ${qty(wo.planned_pcs, "pc")}` },
    { key: "reconcile", title: "Reconciled", state: state(reconciled, issued && !reconciled && r.good_pcs > 0), detail: reconciled ? "Issued − used − returned − losses = 0" : [r.remaining_metres > 0 ? qty(r.remaining_metres, "m") : null, r.remaining_sets > 0 ? qty(r.remaining_sets, wo.issue_kind === "goods" ? "pc" : "set") : null, (wo.trims?.lines ?? []).some((t) => t.at_unit > 0) ? "trims" : null].filter(Boolean).join(" · ") || "No reconciled issue yet" },
    { key: "close", title: "Closed", state: wo.status === "closed" ? "done" : wo.status === "cancelled" ? "stopped" : "todo", detail: wo.status === "closed" ? wo.close_note || "Closed after reconciliation" : wo.status === "cancelled" ? "Cancelled; unused material returned" : "Close after material and yield checks" },
  ];
}

export function poConfirmUrl(ids: number[]): string {
  const unique = Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
  if (unique.length === 0) return "/purchase/orders";
  const [first, ...rest] = unique;
  return `/purchase/orders/${first}?confirm=place${rest.length > 0 ? `&next=${rest.join(",")}` : ""}`;
}

export function draftPosOf(plan: PlanDetail): { id: number; po_no: string }[] {
  const byId = new Map<number, string>();
  for (const p of plan.purchase_orders ?? []) {
    if (p.status === "draft" && p.id > 0) byId.set(p.id, p.po_no);
  }
  for (const f of plan.fabrics ?? []) {
    for (const p of f.pos ?? []) {
      if (p.status === "draft" && p.po_id > 0 && !byId.has(p.po_id)) {
        byId.set(p.po_id, p.po_no);
      }
    }
  }
  return Array.from(byId.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([id, po_no]) => ({ id, po_no }));
}

export function schoolCardNextStep(plan: PlanDetail, options?: { isOwner?: boolean }): NextStep {
  const t = plan.totals;
  if (["closed", "cancelled"].includes(plan.status)) return { title: `School Job Card ${plan.status}`, detail: "Its approved revisions and work-card history are kept.", action: null };
  if (plan.status === "draft") return { title: plan.revision > 0 ? "Review this revision and send it for approval" : "Review the quota and send it for approval", detail: "Check student strength, last season's sales and the formula. Adjust any size with a reason.", action: "submit" };
  if (plan.status === "pending_approval") return { title: "Approve this School Job Card", detail: options?.isOwner ? "Review and approve the quota. The submitted calculation is locked while waiting." : "A second person checks the quota. The submitted calculation is locked while waiting.", action: "approve" };
  const drafts = draftPosOf(plan);
  if (drafts.length > 0) {
    const list = drafts.map((d) => d.po_no).join(", ");
    return {
      title: `Draft ${list} waiting for your confirmation`,
      detail:
        drafts.length === 1
          ? "Open the PO to confirm and place it. Drafts are not sent to the supplier yet."
          : `${drafts.length} draft POs are waiting. Confirm each one on its PO page to place it.`,
      action: "confirm_draft_po",
    };
  }
  const ready = plan.release_ready?.pieces ?? 0;
  if (ready > 0) return { title: `Release work cards — material in hand for ${qty(ready, "pc")}`, detail: `Fabric and trims checked${plan.release_ready?.source_name ? ` at ${plan.release_ready.source_name}` : ""}. Release selected sizes; the balance stays pending.`, action: "release" };
  if (t.fabric_to_purchase > 0.0005) return { title: `Raise a requisition or make a PO for ${qty(t.fabric_to_purchase, "m")}`, detail: "Pick what to buy in Fabric & purchase. Open requisitions and linked POs are already deducted.", action: "purchase" };
  if (t.pending_release > 0) return { title: `Waiting for material for ${qty(t.pending_release, "pc")}`, detail: t.fabric_on_order > 0 ? `${qty(t.fabric_on_order, "m")} on order. Receive it, then release the next work cards.` : "Check fabric and trims at the issuing warehouse; every material must be available.", action: "fabric" };
  if (t.in_production > 0) return { title: `Waiting for ${qty(t.in_production, "pc")} at units`, detail: "Open the linked work cards for stage updates, expected return dates and receipts.", action: "jobs" };
  return { title: t.to_make === 0 ? "The quota is covered by finished stock" : "Production received — review and close", detail: `${qty(t.completed, "pc")} made · ${qty(t.from_stock, "pc")} from stock. Work cards must still reconcile their materials.`, action: "close" };
}
