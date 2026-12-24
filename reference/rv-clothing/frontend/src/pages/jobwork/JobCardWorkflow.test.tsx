import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { RecordRoute } from "@/components/erp/recordSurface";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { JobCardDrawer } from "./JobCardDrawer";

const get = vi.fn(); const post = vi.fn(); const toastError = vi.fn(); const toastSuccess = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/erp/Pickers", () => ({ LocationSelect: () => <span>Karur warehouse</span>, StaffSelect: () => null, VariantPicker: () => null }));
vi.mock("./JobPickers", async (importOriginal) => ({
  ...await importOriginal<typeof import("./JobPickers")>(),
  UnitSelect: ({ onChange, onSelectUnit }: { onChange: (id: number) => void; onSelectUnit: (unit: { party_id: number }) => void }) =>
    <button type="button" onClick={() => { onChange(9); onSelectUnit({ party_id: 40 }); }}>Choose outside unit</button>,
}));
const permissions: PermissionKey[] = ["production.view", "production.receive", "production.approve"];
const wo = {
  id: 17, wo_no: "WO-17", status: "completed", issue_kind: "fabric", work_type: "in_house", style_name: "Shirt", unit_name: "Erode", source_name: "Karur", receipt_location_name: "Karur", receipt_location_id: 1,
  planned_pcs: 10, planned_metres: 10, metres_per_pc: 1, pending_pcs: 0, current_stage: "cutting", next_stage: "stitching", variance_status: "none", job_rate: null, job_charge: null,
  lines: [{ id: 1, variant_id: 501, size: "M", variant_sku: "SH-M", planned_qty: 10, good_qty: 10, rejected_qty: 0 }],
  stages: [], issues: [], receipts: [], age_days: null, age_tone: null, expected_days: null, days_left: null, expected_return_date: null,
  reconciliation: { issued_metres: 10, used_metres: 9, returned_metres: 0, scrap_metres: 0, remaining_metres: 1, good_pcs: 10, rejected_pcs: 0, actual_m_per_pc: 0.9, issued_sets: 0, used_sets: 0, returned_sets: 0, lost_sets: 0, remaining_sets: 0, material_difference_m: 1, material_difference_sets: 0 },
  trims: { source_location_id: 1, short: 0, outstanding: 0, lines: [{ variant_id: 701, label: "Button", uom: "pc", required: 20, issued: 20, returned: 0, consumed: 18, at_unit: 2, to_issue: 0, available: 0, short: 0 }] },
};
function mount(perms = permissions) { return render(<MemoryRouter initialEntries={["/production/work-orders/17"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthContext.Provider value={{ ...defaultAuthValue, permissions: perms, can: (p) => hasPermission(perms, p) }}><RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02"><JobCardDrawer id={17} onClose={() => {}} onChanged={() => {}} /></RecordRoute><DialogHost /></AuthContext.Provider></MemoryRouter>); }

const releasedCard = {
  ...wo,
  status: "released",
  fabric_variant_id: 201,
  fabric_source_location_id: 1,
  planned_metres: 30,
  reconciliation: { ...wo.reconciliation, issued_metres: 0, remaining_metres: 0 },
  trims: undefined,
};

async function openIssueDialog() {
  mount([...permissions, "production.issue"]);
  const next = await screen.findByRole("region", { name: "Next step" });
  fireEvent.click(within(next).getByRole("button", { name: /Issue material/i }));
  return within(await screen.findByRole("dialog", { name: /Issue material — WO-17/i }));
}

const roll = { id: 11, roll_no: "RL-00011", variant_id: 201, lot_no: "RL-00011", supplier_lot: "M1", width_in: 58, shade: "W1", metres_left: 20 };

describe("Work card material actions", () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); toastError.mockReset(); toastSuccess.mockReset(); get.mockResolvedValue({ data: wo }); post.mockResolvedValue({ data: wo, message: "Saved" }); });
  it("reconciles completed cards with a material-only receipt and explicit zero consumption", async () => {
    mount();
    const next = await screen.findByRole("region", { name: "Next step" });
    fireEvent.click(within(next).getByRole("button", { name: "Reconcile material" }));
    const dialog = screen.getByRole("dialog", { name: "Receive finished — WO-17" });
    expect(within(dialog).queryByText("Good pieces received")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: /^Actual used metres/ })).toHaveValue("0");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Fabric returned metres" }), { target: { value: "1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Post receipt" }));
    const confirmation = await screen.findByRole("alertdialog");
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Post receipt" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/17/receive", expect.objectContaining({ used_metres: "0", returned_metres: "1", lines: [expect.objectContaining({ good_qty: "0", rejected_qty: 0 })] }), expect.objectContaining({ idempotencyKey: expect.any(String) })));
  });
  it("can return unused trims even after all required trims have already been issued", async () => {
    mount();
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Materials & progress" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("button", { name: "Return unused trims" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Issue trims" })).not.toBeInTheDocument();
  });
  it("lets a reconciled card return its unused trims on close instead of consuming them", async () => {
    get.mockResolvedValue({ data: { ...wo, reconciliation: { ...wo.reconciliation, remaining_metres: 0, used_metres: 10, material_difference_m: 0 } } });
    mount();
    const next = await screen.findByRole("region", { name: "Next step" });
    fireEvent.click(within(next).getByRole("button", { name: "Close work card" }));
    const dialog = screen.getByRole("dialog", { name: "Close WO-17" });
    fireEvent.click(within(dialog).getByRole("switch", { name: "Return all unused fabric, cut pieces and trims to the source" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close work card" }));
    const confirmation = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmation).getByRole("button", { name: "Close work card" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/17/close", { note: null, write_off_remaining: false, return_remaining: true }, expect.objectContaining({ idempotencyKey: expect.any(String) })));
  });
  describe("counts of the next receipt", () => {
    const openCard = (rework?: object, line: object = {}) => {
      get.mockResolvedValue({ data: { ...wo, status: "part_received", planned_pcs: 3, current_stage: "qc", rework, lines: [{ ...wo.lines[0], planned_qty: 3, good_qty: 0, ...line }] } });
      mount();
    };
    const boxes = async () => {
      fireEvent.click((await screen.findAllByRole("button", { name: "Receive finished" }))[0]);
      const dialog = within(screen.getByRole("dialog", { name: "Receive finished — WO-17" }));
      return { good: dialog.getByRole("textbox", { name: "Good M" }), rejected: dialog.getByRole("textbox", { name: "Rejected M" }) };
    };
    it("does not offer a piece that is still at the unit for rework as a new good piece", async () => {
      openCard({ pending: 1, seconds_pending: 0, lines: [{ variant_id: 501, size: "M", variant_sku: "SH-M", pending: 1 }] }, { good_qty: 1, rejected_qty: 1 });
      const { good, rejected } = await boxes();
      expect(good).toHaveValue("1");
      fireEvent.change(rejected, { target: { value: "1" } });
      expect(good).toHaveValue("0");
    });
    it("takes a rejected piece off the good count, and leaves a typed count alone", async () => {
      openCard();
      const { good, rejected } = await boxes();
      expect(good).toHaveValue("3");
      fireEvent.change(rejected, { target: { value: "1" } });
      expect(good).toHaveValue("2");
      fireEvent.change(rejected, { target: { value: "" } });
      expect(good).toHaveValue("3");
      fireEvent.change(good, { target: { value: "1" } });
      fireEvent.change(rejected, { target: { value: "1" } });
      expect(good).toHaveValue("1");
    });
  });
  it("explains that rework good pieces return to preparation when the item needs labelling", async () => {
    get.mockResolvedValue({
      data: {
        ...wo,
        needs_labelling: true,
        rework: { pending: 1, seconds_pending: 0, scrap: 0, lines: [{ variant_id: 501, size: "M", variant_sku: "SH-M", pending: 1, rework_qty: 1, rework_done: 0, seconds_qty: 0, seconds_cleared: 0, scrap_pcs: 0 }] },
      },
    });
    mount();
    const next = await screen.findByRole("region", { name: "Next step" });
    fireEvent.click(within(next).getByRole("button", { name: "Receive rework" }));
    const dialog = screen.getByRole("dialog", { name: "Receive reworked pieces — WO-17" });
    expect(within(dialog).getByText("Now good (into preparation)")).toBeInTheDocument();
    expect(within(dialog).queryByText("Now good (into sellable stock)")).not.toBeInTheDocument();
    expect(within(dialog).getByText(/return to preparation/i)).toBeInTheDocument();
  });
  it("opens seconds resolution from the close dialog", async () => {
    get.mockResolvedValue({ data: {
      ...wo,
      reconciliation: { ...wo.reconciliation, remaining_metres: 0, used_metres: 10, material_difference_m: 0 },
      rework: { pending: 0, seconds_pending: 2, lines: [{ variant_id: 501, size: "M", seconds_qty: 2, seconds_cleared: 0 }] },
    } });
    mount();
    const next = await screen.findByRole("region", { name: "Next step" });
    fireEvent.click(within(next).getByRole("button", { name: "Close work card" }));
    const dialog = within(screen.getByRole("dialog", { name: "Close WO-17" }));
    expect(dialog.getByText("2 seconds are still in quarantine.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Close work card" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("button", { name: "Resolve seconds" }));
    expect(await screen.findByRole("dialog", { name: /resolve seconds/i })).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });
  it("includes the new outside unit's agreed rate when splitting", async () => {
    get.mockResolvedValue({ data: { ...releasedCard, unit_location_id: 2, lines: [{ ...wo.lines[0], good_qty: 0 }] } });
    mount([...permissions, "production.manage"]);
    const menu = await screen.findByRole("button", { name: "Record actions" });
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Split / reassign unit" }));
    const dialog = within(await screen.findByRole("dialog", { name: /Split \/ reassign/ }));
    fireEvent.click(dialog.getByRole("button", { name: "Choose outside unit" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Job rate per piece" }), { target: { value: "34" } });
    fireEvent.change(dialog.getByRole("textbox", { name: /^Reason for split/ }), { target: { value: "Move this size" } });
    fireEvent.click(dialog.getByRole("button", { name: "Move remaining work" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Split Work Card" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/work-orders/17/split", expect.objectContaining({ unit_location_id: 9, job_rate: "34" }),
      expect.objectContaining({ idempotencyKey: expect.any(String) })));
  });

  it("K21a: picks a camera-scanned roll and rejects a repeat from the keyboard", async () => {
    get.mockImplementation((url: string) => {
      if (url === "/work-orders/17") return Promise.resolve({ data: releasedCard });
      if (url === "/rolls/lookup") {
        return Promise.resolve({ data: { ...roll, places: [{ location_id: 1, on_hand: 20 }] } });
      }
      if (url === "/rolls") return Promise.resolve({ data: { items: [] } });
      if (url === "/stock/balance") return Promise.resolve({ data: { totals: { available: 50 }, lots: [] } });
      return Promise.resolve({ data: [] });
    });

    const dialog = await openIssueDialog();
    const scanInput = dialog.getByPlaceholderText(/Scan or type roll barcode/i);

    readCamera("RL-00011", dialog);
    expect(await dialog.findByText(/Selected 1 roll: 20 m/i)).toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith("Added roll RL-00011 (20 m)");

    fireEvent.change(scanInput, { target: { value: "RL-00011" } });
    fireEvent.click(dialog.getByRole("button", { name: /Add roll/i }));
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith("Roll RL-00011 is already added to this issue");
    });
    expect(dialog.getByText(/Selected 1 roll: 20 m/i)).toBeInTheDocument();
  });

  it("uses only the metres on hand at the issue location for listed and scanned rolls", async () => {
    const partial = { ...roll, id: 12, roll_no: "RL-00012", lot_no: "RL-00012", metres_left: 10 };
    get.mockImplementation((url: string, params?: { code: string }) => {
      if (url === "/work-orders/17") return Promise.resolve({ data: releasedCard });
      if (url === "/rolls") return Promise.resolve({ data: { items: [roll, partial] } });
      if (url === "/stock/balance") return Promise.resolve({ data: {
        totals: { available: 4 },
        lots: [{ lot_no: roll.lot_no, on_hand: 0 }, { lot_no: partial.lot_no, on_hand: 4 }],
      } });
      if (url === "/rolls/lookup") {
        return Promise.resolve({ data: params?.code === roll.roll_no
          ? { ...roll, places: [{ location_id: 2, on_hand: 20 }, { location_id: 1, on_hand: 0 }] }
          : { ...partial, places: [{ location_id: 2, on_hand: 6 }, { location_id: 1, on_hand: 4 }] } });
      }
      return Promise.resolve({ data: [] });
    });

    const dialog = await openIssueDialog();
    const scanInput = dialog.getByPlaceholderText(/Scan or type roll barcode/i);
    fireEvent.change(scanInput, { target: { value: roll.roll_no } });
    fireEvent.click(dialog.getByRole("button", { name: /Add roll/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Roll RL-00011 has no metres at the issue location"));
    expect(dialog.queryByRole("textbox", { name: "Issue metres for RL-00011" })).toBeNull();

    const row = within(dialog.getByRole("row", { name: /RL-00012/ }));
    expect(row.getByText("4 m")).toBeInTheDocument();
    fireEvent.change(scanInput, { target: { value: partial.roll_no } });
    fireEvent.click(dialog.getByRole("button", { name: /Add roll/i }));
    expect(await dialog.findByText("Selected 1 roll: 4 m")).toBeInTheDocument();
    expect(row.getByRole("textbox", { name: "Issue metres for RL-00012" })).toHaveValue("4");
  });

  it("shows Released in the work card header when material can be issued", async () => {
    get.mockResolvedValue({ data: releasedCard });
    mount([...permissions, "production.issue"]);
    const heading = await screen.findByRole("heading", { name: "WO-17" });
    expect(within(heading.closest<HTMLElement>("[data-profile]")!).getByText("Released")).toBeInTheDocument();
    const next = screen.getByRole("region", { name: "Next step" });
    expect(within(next).getByRole("button", { name: "Issue material" })).toBeInTheDocument();
  });

  it("shows Direct from supplier tag and GRN link on supplier-direct challans in the work card drawer", async () => {
    get.mockResolvedValue({
      data: {
        ...wo,
        work_type: "job_work",
        challans: [{
          id: 14, challan_no: "JWC-00014", issue_date: "2026-11-20", value: 900, status: "issued", purpose: "job_work",
          source: "supplier_direct", grn_id: 52, grn_no: "GRN-00052", supplier_name: "Lakshmi Mills",
          ewb_no: null, pending_qty: 20, age_days: 5, days_left: 360, flag: "ok", needs_ewb: false,
        }],
      },
    });
    mount();
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Materials & progress" }), { button: 0, ctrlKey: false });
    expect(await screen.findByText("Direct from supplier")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "GRN-00052" })).toHaveAttribute("href", "/purchase/receipts/52");
    expect(screen.getByRole("link", { name: /JWC-00014/ })).toHaveAttribute("href", "/production/challans/14");
  });
});
