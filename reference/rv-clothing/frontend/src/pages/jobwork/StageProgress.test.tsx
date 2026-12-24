import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { StageDialog } from "./JobCardDrawer";
import { StageProgressTables } from "./StageProgress";
import { StageStepper, type JobDetail, type StageProgress } from "./jobwork";
import UnitJobDetail from "./UnitJobDetail";

const get = vi.fn();
const post = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) } }));
vi.mock("@/components/erp/Pickers", () => ({ LocationSelect: () => null, StaffSelect: () => null, VariantPicker: () => null }));

const progress: StageProgress = {
  stage: "cutting", label: "Cutting", expected_total: 16, done_total: 0, short: 0, finished: false, per_size: false, finished_at: null, by_name: null,
  lines: [{ variant_id: 28, size: "28", expected: 10, done: 0 }, { variant_id: 30, size: "30", expected: 6, done: 0 }],
};
const wo = {
  id: 12, wo_no: "WO-00012", status: "in_progress", work_type: "in_house", issue_kind: "fabric", current_stage: "cutting", next_stage: "stitching", planned_pcs: 16, planned_metres: 16,
  unit_name: "Unit One", style_name: "Shirt", style_sku: "SH", source_name: "Warehouse", receipt_location_name: "Warehouse", expected_return_date: "2026-12-01", pending_pcs: 16,
  age_days: 1, age_tone: "ok", expected_days: 10, days_left: 9, stage_progress: [progress],
  lines: [{ id: 1, variant_id: 28, variant_sku: "SH-28", size: "28", planned_qty: 10, good_qty: 0, rejected_qty: 0 }, { id: 2, variant_id: 30, variant_sku: "SH-30", size: "30", planned_qty: 6, good_qty: 0, rejected_qty: 0 }],
  stages: [], issues: [], receipts: [], reconciliation: { good_pcs: 0, rejected_pcs: 0, issued_metres: 16, used_metres: 0, remaining_metres: 16, issued_sets: 0, remaining_sets: 0 },
} as JobDetail;

function mountDialog(card = wo, initial: "stitching" | "finishing" = "stitching") {
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><StageDialog wo={card} initial={initial} onClose={() => {}} onDone={() => {}} /><DialogHost /></MemoryRouter>);
}

function mountUnit(permissions: PermissionKey[] = ["production.view", "production.stage"]) {
  return render(<MemoryRouter initialEntries={["/unit-app/jobs/12"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}>
      <Routes><Route path="/unit-app/jobs/:id" element={<UnitJobDetail />} /></Routes><DialogHost />
    </AuthContext.Provider>
  </MemoryRouter>);
}

beforeEach(() => { get.mockReset(); post.mockReset(); get.mockResolvedValue({ data: wo }); post.mockResolvedValue({ data: wo, message: "Stage updated" }); });

describe("Work-card stage quantities", () => {
  it("shows a row per size, prefills expected, names the finished stage and resets shortages", () => {
    mountDialog();
    const dialog = screen.getByRole("dialog", { name: "Cutting done — move WO-00012 to Stitching" });
    const table = within(dialog).getByRole("table", { name: "Cutting size progress" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByRole("columnheader", { name: "Expected" })).toBeInTheDocument();
    const size28 = screen.getByRole("textbox", { name: "Cutting done, size 28" });
    expect(size28).toHaveValue("10");
    expect(screen.getByRole("textbox", { name: "Cutting done, size 30" })).toHaveValue("6");
    expect(screen.getByText("Done 16 of 16 expected")).toBeInTheDocument();
    fireEvent.change(size28, { target: { value: "8" } });
    expect(screen.getByRole("status")).toHaveTextContent("Done 14 of 16 expected");
    expect(screen.getByRole("status").className).toContain("bg-warning/10");
    expect(screen.getByText("2 short — add a note explaining the shortage.")).toBeInTheDocument();
    expect(screen.getByText("Suggested: explain why fewer pieces were finished.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All done as expected" }));
    expect(size28).toHaveValue("10");
    expect(screen.getByRole("status").className).not.toContain("bg-warning/10");
  });

  it("submits the size lines and optional shortage note instead of a general quantity", async () => {
    mountDialog();
    fireEvent.change(screen.getByRole("textbox", { name: "Cutting done, size 30" }), { target: { value: "4" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Two pieces need recutting" } });
    fireEvent.click(screen.getByRole("button", { name: "Move to Stitching" }));
    const confirmation = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmation).getByRole("button", { name: "Move to Stitching" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/12/stage", { stage: "stitching", lines: [{ variant_id: 28, qty: 10 }, { variant_id: 30, qty: 4 }], note: "Two pieces need recutting" }, { idempotencyKey: expect.any(String) }));
  });

  it("asks why wages were skipped before jumping a paid stage", async () => {
    mountDialog({ ...wo, paid_stages: ["stitching"] }, "finishing");
    const move = screen.getByRole("button", { name: "Move to Finishing" });
    expect(move).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: /^Reason for skipping wages/ }), { target: { value: "These pieces were already stitched." } });
    fireEvent.click(move);
    const confirmation = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmation).getByRole("button", { name: "Move to Finishing" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/12/stage", expect.objectContaining({
      stage: "finishing", warning_reason: "These pieces were already stitched.",
    }), { idempotencyKey: expect.any(String) }));
  });

  it("uses upstream expectations and requires a valid whole quantity for every size", () => {
    const upstream = { ...progress, expected_total: 14, lines: [{ ...progress.lines[0], expected: 8, expected_from_stage: "cutting" as const }, progress.lines[1]] };
    mountDialog({ ...wo, stage_progress: [upstream] });
    const input = screen.getByRole("textbox", { name: "Cutting done, size 28" });
    expect(input).toHaveValue("8");
    expect(screen.getByText(/Expected pieces follow/)).toBeInTheDocument();
    // P08 (GA1-02): more than expected is allowed, but only with a reason; the number is kept (not cut back) and the move stays blocked until the reason is written.
    fireEvent.change(input, { target: { value: "9" } });
    expect(screen.getByRole("button", { name: "Move to Stitching" })).toBeDisabled();
    expect(screen.getByText(/add an overrun reason below/)).toBeInTheDocument();
    fireEvent.blur(input);
    expect(input).toHaveValue("9");
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Move to Stitching" })).toBeDisabled();
  });

  it("shows per-size expected, done, shortage, date and person, plus stepper counts", () => {
    const finished = { ...progress, done_total: 14, short: 2, finished: true, per_size: true, finished_at: "2026-11-18 10:00:00", by_name: "Ravi", lines: [{ ...progress.lines[0], done: 8 }, { ...progress.lines[1], done: 6 }] };
    const current = { ...progress, stage: "stitching" as const, label: "Stitching", expected_total: 14 };
    render(<><StageProgressTables progress={[finished]} /><StageStepper current="stitching" progress={[finished, current]} /></>);
    const section = screen.getByRole("region", { name: "Cutting progress" });
    expect(within(section).getByText("Done 14 of 16 expected · 2 short")).toBeInTheDocument();
    expect(within(section).getByText(/Ravi/)).toBeInTheDocument();
    expect(within(section).getByRole("columnheader", { name: "Short" })).toBeInTheDocument();
    expect(screen.getByLabelText("Cutting: 14 of 16 expected")).toBeInTheDocument();
    expect(screen.getByLabelText("Stitching: 0 of 14 expected")).toBeInTheDocument();
  });

  it("keeps unknown historical size quantities distinct from zero", () => {
    const legacy = { ...progress, finished: true, done_total: 14, short: 2, lines: progress.lines.map((l) => ({ ...l, done: null })) };
    render(<StageProgressTables progress={[legacy]} />);
    expect(screen.getByText("Size quantities were not recorded for this stage.")).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(4);
  });
});

describe("Unit phone stage entry", () => {
  it("uses size cards with the same totals, reset button and line payload, without money", async () => {
    get.mockResolvedValue({ data: { ...wo, wages: { total: 99, stages: [] }, job_rate: 5, job_charge: 80 } });
    mountUnit(["production.view", "production.stage", "costing.view"]);
    const size28 = await screen.findByRole("textbox", { name: "Cutting done, size 28" });
    expect(size28).toHaveValue("10");
    expect(screen.getByText("Size 28", { selector: "strong" })).toBeInTheDocument();
    expect(size28.closest('[data-kind="stepper"]')?.className).toContain("min-h-12");
    fireEvent.change(size28, { target: { value: "7" } });
    expect(screen.getByRole("status")).toHaveTextContent("Done 13 of 16 expected");
    expect(screen.getByRole("status").className).toContain("bg-warning/10");
    fireEvent.click(screen.getByRole("button", { name: "All done as expected" }));
    expect(size28).toHaveValue("10");
    fireEvent.change(size28, { target: { value: "9" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Mark cutting done" })[0]);
    const confirmation = await screen.findByRole("alertdialog");
    expect(within(confirmation).getByText(/Done 15 of 16 expected/)).toBeInTheDocument();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Move stage" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/12/stage", { stage: "stitching", lines: [{ variant_id: 28, qty: 9 }, { variant_id: 30, qty: 6 }], note: null }, { idempotencyKey: expect.any(String) }));
    expect(screen.queryByText(/₹|Wages|Job charge/)).not.toBeInTheDocument();
  });

  it("shows progress without stage edit controls when permission is absent", async () => {
    mountUnit(["production.view"]);
    expect(await screen.findByRole("region", { name: "Cutting progress" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All done as expected" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Cutting done, size 28" })).not.toBeInTheDocument();
  });

  it("preserves an entered stage draft when acknowledging material reloads the same stage", async () => {
    get.mockResolvedValueOnce({ data: { ...wo, status: "fabric_issued" } }).mockResolvedValue({ data: { ...wo } });
    mountUnit();
    const input = await screen.findByRole("textbox", { name: "Cutting done, size 28" });
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Stage note" }), { target: { value: "One still to cut" } });
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge material and start" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge material and start" })).not.toBeInTheDocument());
    expect(input).toHaveValue("9");
    expect(screen.getByRole("textbox", { name: "Stage note" })).toHaveValue("One still to cut");
  });

  it("reports only the pieces not yet received on the phone: rework is left out and a rejected piece lowers Good", async () => {
    get.mockResolvedValue({ data: { ...wo, status: "part_received", next_stage: null,
      lines: [{ ...wo.lines[0], good_qty: 7, rejected_qty: 1 }, wo.lines[1]],
      rework: { pending: 1, seconds_pending: 0, events: [], lines: [{ variant_id: 28, size: "28", variant_sku: "SH-28", pending: 1 }] } } });
    mountUnit(["production.view", "production.receive"]);
    fireEvent.click(await screen.findByRole("button", { name: "Report finished pieces" }));
    const [good, rejected] = screen.getAllByRole("textbox", { name: "Size 28" });
    expect(good).toHaveValue("2");
    fireEvent.change(rejected, { target: { value: "1" } });
    expect(good).toHaveValue("1");
    expect(screen.getAllByRole("textbox", { name: "Size 30" })[0]).toHaveValue("6");
  });
});
