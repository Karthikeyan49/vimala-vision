import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { RecordRoute } from "@/components/erp/recordSurface";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { JobCardDrawer } from "./JobCardDrawer";

const get = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => get(...a), post: vi.fn() } }));
vi.mock("@/components/erp/Pickers", () => ({ LocationSelect: () => <span>Karur warehouse</span>, StaffSelect: () => null, VariantPicker: () => null }));

const permissions: PermissionKey[] = ["production.view", "accounts.view"];

const baseWo = {
  id: 17,
  wo_no: "WO-00017",
  status: "part_received",
  issue_kind: "fabric",
  work_type: "job_work",
  style_name: "School Shirt",
  style_sku: "SH-01",
  unit_location_id: 5,
  unit_name: "Ravi Tailors",
  job_worker_name: "Ravi Tailors",
  job_worker_id: 10,
  source_name: "Karur Warehouse",
  fabric_source_location_id: 1,
  receipt_location_id: 1,
  receipt_location_name: "Karur Warehouse",
  output_item_id: 1,
  planned_pcs: 100,
  planned_metres: 100,
  metres_per_pc: 1,
  pending_pcs: 15,
  current_stage: "qc",
  next_stage: "packed",
  variance_status: "none",
  start_date: "2026-11-10",
  due_date: "2026-11-30",
  buffer_days: 7,
  priority: "normal",
  job_rate: 50,
  job_charge: 4250,
  billed_job_charge: 4400,
  unbilled_job_charge: -150,
  job_billing_difference: 0,
  job_adjustments: [
    {
      id: 1,
      wo_id: 17,
      variant_id: 501,
      size: "M",
      variant_sku: "SH-M",
      rework_event_id: 11,
      event: "rework_good",
      event_date: "2026-11-14",
      pcs: 8,
      rate: 50,
      amount: 400,
      bill_id: 20,
      bill_no: "JWB-00002",
      bill_date: "2026-11-15",
    },
    {
      id: 2,
      wo_id: 17,
      variant_id: 501,
      size: "M",
      variant_sku: "SH-M",
      rework_event_id: 12,
      event: "rework_seconds",
      event_date: "2026-11-16",
      pcs: -3,
      rate: 50,
      amount: -150,
      bill_id: null,
      bill_no: null,
      bill_date: null,
    },
  ],
  job_bills: [
    { id: 19, bill_no: "JWB-00001", bill_date: "2026-11-12", status: "paid", card_amount: 4000, total: 4000, paid: 4000, bill_due: 0 },
    { id: 20, bill_no: "JWB-00002", bill_date: "2026-11-15", status: "unpaid", card_amount: 400, total: 420, paid: 0, bill_due: 420 },
  ],
  lines: [{ id: 1, variant_id: 501, size: "M", variant_sku: "SH-M", planned_qty: 100, good_qty: 85, rejected_qty: 15 }],
  stages: [],
  issues: [],
  receipts: [],
  age_days: 6,
  age_tone: "ok",
  expected_days: 20,
  days_left: 14,
  expected_return_date: "2026-11-30",
  late: false,
  reconciliation: {
    issued_metres: 100,
    used_metres: 100,
    returned_metres: 0,
    scrap_metres: 0,
    remaining_metres: 0,
    good_pcs: 85,
    rejected_pcs: 15,
    actual_m_per_pc: 1.18,
    issued_sets: 0,
    used_sets: 0,
    returned_sets: 0,
    lost_sets: 0,
    remaining_sets: 0,
    material_difference_m: 0,
    material_difference_sets: 0,
  },
};

function mount() {
  return render(
    <MemoryRouter initialEntries={["/production/work-orders/17"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}>
        <RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
          <JobCardDrawer id={17} onClose={() => {}} onChanged={() => {}} />
        </RecordRoute>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("Work card rework billing section", () => {
  beforeEach(() => {
    get.mockReset();
  });

  it("shows rework adjustments, bill link, negative unbilled deduction pending, and hides legacy warning when reconciled", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/work-orders/17") return { data: baseWo };
      return { data: null };
    });
    mount();
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Costs & receipts" }), { button: 0, ctrlKey: false });

    const heading = await screen.findByText("Rework adjustments");
    const adjSection = heading.parentElement!;
    expect(within(adjSection).getByText("+8")).toBeInTheDocument();
    expect(within(adjSection).getByText("+₹400.00")).toBeInTheDocument();
    const negPcs = within(adjSection).getByText("-3");
    const negAmt = within(adjSection).getByText("-₹150.00");
    expect(negPcs.className).toContain("text-destructive");
    expect(negAmt.className).toContain("text-destructive");

    expect(screen.getByText("-₹150.00 (deduction pending)").className).toContain("text-destructive");
    expect(within(adjSection).getByRole("link", { name: "JWB-00002" })).toHaveAttribute("href", "/accounts/invoices/bills/20");
    expect(within(adjSection).getByText("Pending")).toBeInTheDocument();
    expect(screen.queryByText(/Before rework adjustments were tracked/)).not.toBeInTheDocument();
  });

  it("labels untracked pre-migration billing differences clearly", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/work-orders/17") {
        return {
          data: {
            ...baseWo,
            unbilled_job_charge: 0,
            job_billing_difference: 350,
            job_adjustments: [],
          },
        };
      }
      return { data: null };
    });
    mount();
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Costs & receipts" }), { button: 0, ctrlKey: false });

    expect(await screen.findByText(/Before rework adjustments were tracked:/)).toBeInTheDocument();
    expect(screen.getByText("No rework billing adjustments yet")).toBeInTheDocument();
  });
});
