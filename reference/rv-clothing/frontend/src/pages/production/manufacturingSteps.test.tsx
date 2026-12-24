import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JobDetail } from "@/pages/jobwork/jobwork";
import type { PlanDetail } from "./planTypes";
import { workCardNextStep, workCardPipeline, schoolCardNextStep, poConfirmUrl } from "./manufacturingSteps";
import { NextStepBanner } from "@/components/erp/NextStepBanner";

const card = (patch: Partial<JobDetail> = {}): JobDetail => ({
  id: 1, wo_no: "WO-1", status: "draft", issue_kind: "fabric", unit_name: "Erode Unit", current_stage: "cutting", next_stage: "stitching", planned_pcs: 50, planned_metres: 152,
  pending_pcs: 50, stages: [], variance_status: "none", acknowledgment: null, stage_age_days: null,
  reconciliation: { issued_metres: 0, issued_sets: 0, used_metres: 0, returned_metres: 0, scrap_metres: 0, remaining_metres: 0, good_pcs: 0, rejected_pcs: 0, actual_m_per_pc: null, used_sets: 0, returned_sets: 0, lost_sets: 0, remaining_sets: 0 },
  ...patch,
} as JobDetail);
const plan = (patch: Partial<PlanDetail> = {}): PlanDetail => ({
  status: "approved", revision: 1, totals: { pending_release: 0, in_production: 0, to_make: 50, completed: 0, from_stock: 0, fabric_to_purchase: 0, fabric_on_order: 0 },
  release_ready: { pieces: 0, source_location_id: null, source_name: null }, ...patch,
} as PlanDetail);

describe("Work card next steps and factual pipeline", () => {
  it("does not imply cutting or issue is done on a draft or merely released card", () => {
    const draft = card();
    expect(workCardNextStep(draft).action).toBe("release");
    expect(workCardPipeline(draft).find((s) => s.key === "cut")?.state).toBe("todo");
    expect(workCardPipeline(draft).find((s) => s.key === "issue")?.state).toBe("todo");
    expect(workCardNextStep(card({ status: "released" })).title).toBe("Issue fabric to Erode Unit");
    expect(workCardNextStep(card({ status: "released" })).detail).toContain("152 m");
  });
  it("uses real issue and stage events, with acknowledgment and elapsed stage days", () => {
    const wo = card({ status: "fabric_issued", reconciliation: { ...card().reconciliation, issued_metres: 152, remaining_metres: 152 } });
    expect(workCardNextStep(wo).action).toBe("start");
    expect(workCardPipeline(wo).find((s) => s.key === "issue")?.state).toBe("done");
    expect(workCardPipeline(wo).find((s) => s.key === "cut")?.state).toBe("current");
    const stitching = { ...wo, status: "in_progress", current_stage: "stitching", stage_age_days: 3 } as JobDetail;
    expect(workCardNextStep(stitching).title).toBe("At Erode Unit: Stitching");
    expect(workCardNextStep(stitching).detail).toContain("3 days");
    expect(workCardPipeline(stitching).find((s) => s.key === "cut")?.state).toBe("done");
  });
  it("keeps partial receipts pending and reconciles completed output before closing", () => {
    const wo = card({ status: "part_received", pending_pcs: 40 });
    expect(workCardNextStep(wo).title).toContain("40 pcs of 50 pcs pending");
    const completed = card({ status: "completed", pending_pcs: 0, reconciliation: { ...wo.reconciliation, good_pcs: 50, issued_metres: 152, used_metres: 150, remaining_metres: 2, material_difference_m: 2 } });
    expect(workCardNextStep(completed).action).toBe("reconcile");
    expect(workCardNextStep(completed).title).toContain("2 m still at the unit");
    expect(workCardPipeline(completed).find((s) => s.key === "reconcile")?.state).toBe("current");
    expect(workCardNextStep({ ...completed, reconciliation: { ...completed.reconciliation, remaining_metres: 0, material_difference_m: 0 } }).action).toBe("close");
  });
  it("puts pending variance, QC rejects and rework ahead of closure", () => {
    expect(workCardNextStep(card({ status: "completed", variance_status: "pending" })).action).toBe("variance");
    expect(workCardNextStep(card({ status: "part_received", unclassified_rejects: [{ variant_id: 1, size: "M", qty: 2 }] })).action).toBe("rejects");
    expect(workCardNextStep(card({ status: "part_received", rework: { pending: 2 } as JobDetail["rework"] })).action).toBe("rework_receive");
  });
  it("shows signed legacy discrepancies and sends the user to the material history", () => {
    const wo = card({ status: "completed", reconciliation: { ...card().reconciliation, material_difference_m: -2 } });
    expect(workCardNextStep(wo).action).toBe("history");
    expect(workCardNextStep(wo).detail).toContain("-2 m");
    expect(workCardPipeline(wo).find((s) => s.key === "reconcile")?.state).not.toBe("done");
  });
  it("keeps a short close separate from unreported process stages and supports bought goods", () => {
    const wo = card({ status: "closed", current_stage: "done", stages: [], reconciliation: { ...card().reconciliation, issued_metres: 10, returned_metres: 10 } });
    expect(workCardPipeline(wo).find((s) => s.key === "cut")?.state).toBe("stopped");
    expect(workCardPipeline(wo).find((s) => s.key === "close")?.state).toBe("done");
    expect(workCardNextStep(wo).action).toBeNull();
    expect(workCardPipeline(card({ issue_kind: "goods" })).find((s) => s.key === "cut")?.state).toBe("skipped");
    expect(workCardNextStep(card({ issue_kind: "goods", status: "released" })).title).toBe("Issue goods to Erode Unit");
    expect(workCardNextStep(card({ status: "cancelled" })).action).toBeNull();
  });
  it("renders a next-step banner with its reviewable action", () => {
    render(<NextStepBanner step={workCardNextStep(card({ status: "released" }))} action={<button>Issue material</button>} />);
    expect(screen.getByRole("region", { name: "Next step" })).toHaveTextContent("Issue fabric to Erode Unit");
    expect(screen.getByRole("button", { name: "Issue material" })).toBeInTheDocument();
  });
});

describe("School Job Card next steps", () => {
  it("asks for quota approval, then a second approver", () => {
    expect(schoolCardNextStep(plan({ status: "draft", revision: 0 })).action).toBe("submit");
    expect(schoolCardNextStep(plan({ status: "pending_approval" })).action).toBe("approve");
  });
  it("uses all-material readiness before purchase or waiting queues", () => {
    expect(schoolCardNextStep(plan({ release_ready: { pieces: 420, source_name: "Karur", source_location_id: 1 } })).title).toContain("420 pcs");
    const p = plan();
    expect(schoolCardNextStep({ ...p, totals: { ...p.totals, fabric_to_purchase: 1382 } }).title).toBe("Raise a requisition or make a PO for 1382 m");
    expect(schoolCardNextStep({ ...p, totals: { ...p.totals, pending_release: 50, fabric_on_order: 100 } }).action).toBe("fabric");
  });
  it("shows pieces at units, then review/close and terminal history", () => {
    const p = plan();
    expect(schoolCardNextStep({ ...p, totals: { ...p.totals, in_production: 557 } }).title).toContain("557 pcs at units");
    expect(schoolCardNextStep({ ...p, totals: { ...p.totals, completed: 50 } }).action).toBe("close");
    expect(schoolCardNextStep(plan({ status: "closed" })).action).toBeNull();
    expect(schoolCardNextStep(plan({ status: "cancelled" })).action).toBeNull();
  });
  it("highlights draft POs waiting for confirmation and builds confirm URLs", () => {
    const withOne = plan({
      purchase_orders: [{ id: 34, po_no: "PO-00034", status: "draft" }],
    });
    const stepOne = schoolCardNextStep(withOne);
    expect(stepOne.action).toBe("confirm_draft_po");
    expect(stepOne.title).toBe("Draft PO-00034 waiting for your confirmation");

    const withTwo = plan({
      purchase_orders: [
        { id: 35, po_no: "PO-00035", status: "draft" },
        { id: 34, po_no: "PO-00034", status: "draft" },
      ],
    });
    const stepTwo = schoolCardNextStep(withTwo);
    expect(stepTwo.action).toBe("confirm_draft_po");
    expect(stepTwo.title).toBe("Draft PO-00034, PO-00035 waiting for your confirmation");
    expect(poConfirmUrl([34])).toBe("/purchase/orders/34?confirm=place");
    expect(poConfirmUrl([34, 35, 36])).toBe("/purchase/orders/34?confirm=place&next=35,36");
  });
});
