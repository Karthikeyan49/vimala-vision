import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode, ComponentType } from "react";
import ProductionPlanEditPage from "./production/ProductionPlanEditPage";
import PurchaseReturnEditPage from "./purchase/PurchaseReturnEditPage";
import ChallanEditPage from "./production/ChallanEditPage";
import MeasurementEditPage from "./sales/MeasurementEditPage";
import HeadReportEditPage from "./teams/HeadReportEditPage";
import ExpenseEditPage from "./accounts/ExpenseEditPage";
import WorkOrderEditPage from "./production/WorkOrderEditPage";
import StallEditPage from "./schools/StallEditPage";
import SampleKitEditPage from "./teams/SampleKitEditPage";
import MeetingEditPage from "./teams/MeetingEditPage";
import LeaveEditPage from "./teams/LeaveEditPage";
import SalaryAdvanceEditPage from "./teams/SalaryAdvanceEditPage";
import LabelJobEditPage from "./catalog/LabelJobEditPage";
import WorkRequestEditPage from "./teams/WorkRequestEditPage";
import FieldTripEditPage from "./teams/FieldTripEditPage";
import TransferEditPage from "./inventory/TransferEditPage";
import StockCountEditPage from "./inventory/StockCountEditPage";
import GoodsReceiptEditPage from "./purchase/GoodsReceiptEditPage";
import InvoiceEditPage from "./accounts/InvoiceEditPage";
import PaymentEditPage from "./accounts/PaymentEditPage";
import { DocumentDrawer } from "./accounts/Invoices";
import { PaymentDrawer } from "./accounts/Payments";
import ProductionPlanDetail from "./production/ProductionPlanDetail";
import { ReturnDrawer } from "./purchase/PurchaseReturns";
import { ChallanDrawer } from "./production/Challans";
import { RecordView } from "./sales/Measurements";
import { ReportDrawer, MeetingDrawer } from "./teams/TeamReports";
import { ExpenseDrawer } from "./accounts/Expenses";
import { JobCardDrawer } from "./jobwork/JobCardDrawer";
import { StallDrawer } from "./schools/Stalls";
import { KitDrawer } from "./teams/SampleKits";
import { RequestDrawer } from "./teams/Leave";
import { AdvanceDrawer } from "./teams/Payroll";
import { JobDrawer } from "./catalog/LabelJobs";
import WorkRequestDetailPage from "./teams/WorkRequestDetailPage";
import FieldTripDetailPage from "./teams/FieldTripDetailPage";
import { TransferDrawer } from "./inventory/Transfers";
import { CountDrawer } from "./inventory/StockCounts";
import { GrnDrawer } from "./purchase/GoodsReceipts";
import { routes as purchaseRoutes } from "@/routes/purchase";
import { routes as productionRoutes } from "@/routes/production";
import { routes as salesRoutes } from "@/routes/sales";
import { routes as teamRoutes } from "@/routes/teams";
import { routes as schoolRoutes } from "@/routes/schools";
import { routes as accountRoutes } from "@/routes/accounts";
import { routes as catalogRoutes } from "@/routes/catalog";
import { routes as inventoryRoutes } from "@/routes/inventory";
import { api } from "@/lib/api/admin";

const state = vi.hoisted(() => ({ allowed: true, record: {} as Record<string, any> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ can: () => state.allowed, user: { user_id: 1, role: "owner", all_locations: true }, role: "owner" }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ stockLocations: [{ id: 1, name: "Warehouse", type: "warehouse" }], locations: [], refresh: vi.fn() }) }));
vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/files", () => ({ filesApi: { list: async () => [], upload: vi.fn() }, preparePhoto: vi.fn() }));
vi.mock("@/components/erp/RecordDrawer", () => ({
  RecordDrawer: ({ actions }: { actions?: ReactNode }) => <div data-testid="record-actions">{actions}</div>,
  Facts: () => null, MiniTable: () => null, DrawerSection: () => null, Checks: () => null,
}));
vi.mock("@/components/erp/Pickers", () => {
  const Picker = () => <span data-testid="picker" />;
  return { LocationSelect: Picker, SchoolSelect: Picker, PartyPicker: Picker, StaffSelect: Picker, VariantPicker: Picker, ItemPicker: Picker, StudentPicker: Picker, PagedRecordCombobox: Picker,
    pickerPage: vi.fn(), combinedPickerPage: vi.fn(), useAsyncOptions: () => ({ rows: [], search: vi.fn(), loadMore: vi.fn(), loading: false, hasMore: false, total: 0 }) };
});
// Keep each real record form and its submit callback. The form surface itself is covered by G1's guard tests.
vi.mock("@/components/erp/FormDialog", () => ({ FormDialog: (p: { title: ReactNode; children: ReactNode; submitLabel?: string; disabled?: boolean; onSubmit: (x: { idempotencyKey: string }) => Promise<unknown>; onOpenChange: (o: boolean) => void }) => <section>
  <h1>{p.title}</h1>{p.children}<button disabled={p.disabled} onClick={async () => { await p.onSubmit({ idempotencyKey: "edit-test-key-123" }); p.onOpenChange(false); }}>{p.submitLabel ?? "Save"}</button>
</section> }));
vi.mock("@/hooks/useRecord", () => ({
  useRecord: (path: string) => ({ data: path === "/stalls" ? { event: state.record, reconciliation: { rows: [], totals: [], ledger_ok: true }, window: {}, sales: { totals: { bills: 0 }, days: [] }, transfers: [] } : state.record, loading: false, error: null, reload: vi.fn() }),
  useFetch: (path: string | null) => {
    let data: unknown = [];
    if (path?.startsWith("/measurements/person/")) data = { person: { id: 1, name: "Student", kind: "student", school_name: "School" }, garments: [{ item_id: 1, name: "Shirt", sizes: [], patterns: [], fields: [], pattern_id: 1 }], records: [] };
    if (path === "/planning-formulas") data = { formulas: [{ id: 1, name: "Quota", is_default: true, is_active: true }] };
    if (path?.startsWith("/items/")) data = { item: { item_type: "garment" }, variants: [] };
    if (path === "/leave/balances") data = { rows: [] };
    if (path && /^\/(measurements|salary-advances|leave\/requests|label-jobs)\/1$/.test(path)) data = state.record;
    return { data, loading: false, error: null, reload: vi.fn() };
  },
}));
vi.mock("@/lib/api/admin", async (original) => {
  const actual = await original<typeof import("@/lib/api/admin")>();
  return { ...actual, api: {
    get: vi.fn(async (path: string) => {
      if (path === "/purchase-returns/candidates") return { data: { grn: { supplier_id: 1 }, lines: [{ ...state.record.lines[0], rejected_left: 10, accepted_left: 0 }] } };
      if (path === "/leave/preview") return { data: { ok: true, days: 1, dates: [], skipped: [], balance: 10, insufficient: false } };
      return { data: path.startsWith("/stalls/") ? { event: state.record } : state.record };
    }),
    put: vi.fn(async () => ({ data: { id: 1 }, message: "Saved" })),
    post: vi.fn(async () => ({ data: { fabrics: [], missing: [], lines: [] } })),
  } };
});

type EditCase = { name: string; base: string; endpoint: string; Page: ComponentType; open: string; closed?: string; reason?: RegExp };
const cases: EditCase[] = [
  { name: "production plan", base: "/production/plans", endpoint: "/production-plans", Page: ProductionPlanEditPage, open: "draft", closed: "approved", reason: /Use Revise/ },
  { name: "purchase return", base: "/purchase/returns", endpoint: "/purchase-returns", Page: PurchaseReturnEditPage, open: "draft", closed: "dispatched", reason: /Only a draft return/ },
  { name: "challan header", base: "/production/challans", endpoint: "/challans", Page: ChallanEditPage, open: "issued" },
  { name: "measurement", base: "/sales/measurements", endpoint: "/measurements", Page: MeasurementEditPage, open: "draft", closed: "approved", reason: /Measure again/ },
  { name: "head report", base: "/teams/reports/head", endpoint: "/team-reports", Page: HeadReportEditPage, open: "draft", closed: "submitted", reason: /Submitted reports/ },
  { name: "expense", base: "/accounts/expenses", endpoint: "/expenses", Page: ExpenseEditPage, open: "draft", closed: "posted", reason: /Posted expenses/ },
  { name: "work order", base: "/production/work-orders", endpoint: "/work-orders", Page: WorkOrderEditPage, open: "draft", closed: "closed", reason: /Closed work cards cannot be edited/ },
  { name: "stall", base: "/schools/stalls", endpoint: "/stalls", Page: StallEditPage, open: "planned", closed: "open", reason: /Only a planned stall/ },
  { name: "sample kit", base: "/teams/sample-kits", endpoint: "/sample-kits", Page: SampleKitEditPage, open: "ready", closed: "out", reason: /never been issued/ },
  { name: "meeting", base: "/teams/reports/meetings", endpoint: "/meetings", Page: MeetingEditPage, open: "open", closed: "closed", reason: /Closed meetings/ },
  { name: "leave", base: "/teams/leave", endpoint: "/leave/requests", Page: LeaveEditPage, open: "pending_approval", closed: "approved", reason: /pending request/ },
  { name: "salary advance", base: "/teams/payroll/advances", endpoint: "/salary-advances", Page: SalaryAdvanceEditPage, open: "pending_approval", closed: "active", reason: /pending salary advance/ },
  { name: "label job", base: "/inventory/labels/jobs", endpoint: "/label-jobs", Page: LabelJobEditPage, open: "requested", closed: "printed", reason: /already been printed/ },
  { name: "work request", base: "/teams/tasks/requests", endpoint: "/work-requests", Page: WorkRequestEditPage, open: "pending", closed: "approved", reason: /pending request/ },
  { name: "field trip", base: "/teams/field/trips", endpoint: "/field/trips", Page: FieldTripEditPage, open: "open", closed: "closed", reason: /Closed trips/ },
  { name: "transfer", base: "/inventory/transfers", endpoint: "/transfers", Page: TransferEditPage, open: "requested", closed: "dispatched", reason: /Dispatched transfers/ },
  { name: "stock count", base: "/inventory/counts", endpoint: "/stock/counts", Page: StockCountEditPage, open: "draft", closed: "posted", reason: /draft count setup/ },
  { name: "receipt header", base: "/purchase/receipts", endpoint: "/goods-receipts", Page: GoodsReceiptEditPage, open: "accepted", closed: "cancelled", reason: /Cancelled receipts/ },
  { name: "invoice notes", base: "/accounts/invoices", endpoint: "/invoices", Page: InvoiceEditPage, open: "unpaid", closed: "cancelled", reason: /Cancelled invoices/ },
  { name: "payment reference", base: "/accounts/payments", endpoint: "/payments", Page: PaymentEditPage, open: "posted", closed: "void", reason: /Voided payments/ },
];

function record(status: string) {
  return { id: 1, status, can_edit: true, version: 7, updated_at: "2026-11-15 10:00:00", edit_token: "receipt-snapshot", created_by: 1, invoice_no: "INV-001", payment_no: "PAY-001", invoice_date: "2026-11-15", payment_date: "2026-11-15", reference: "BANK-1", allocations: [], refunds: [], tds: [], payments: [], settlements: [], applied_to: [], doc_type: "sales", cheque: null,
    plan_no: "PLAN-001", return_no: "RET-001", challan_no: "CH-001", record_no: "MEAS-001", report_no: "RPT-001", exp_no: "EXP-001", wo_no: "WO-001", event_no: "STALL-001", kit_no: "KIT-001", meeting_no: "MT-001", req_no: "LV-001", adv_no: "ADV-001", job_no: "LBL-001", request_no: "WR-001", transfer_no: "TR-001", count_no: "COUNT-001", grn_no: "GRN-001",
    name: "Sample kit", title: "Weekly review", description: "Travel", school_id: 1, school_name: "School", school_code: "SCH", season: "2026-27", formula_id: 1, buffer_pct: 10, growth_pct: 0, extra_qty: 0, stock_location_ids: [1],
    supplier_id: 1, supplier_name: "Mill", grn_id: 1, location_id: 1, location_created: true, location_version: 1, location_name: "Stall", location_address: "Campus", location_code: "LOC", return_date: "2026-11-15", settlement: "credit", reason: "defect", notes: "Initial notes", remarks: "Received", transporter: "", lr_no: "", vehicle_no: "", ewb_no: "",
    customer_id: 1, item_id: 1, pattern_id: 1, trial_variant_id: 1, final_variant_id: 1, fit_type: "standard", qty: 3, measured_by: "Tailor", measured_on: "2026-11-15", measurements: {}, instructions: "",
    department: "sales", period: "week", period_start: "2026-11-09", period_end: "2026-11-15", comments: "Initial comments", head_staff_id: 1,
    expense_date: "2026-11-15", category_id: 1, taxable: 100, tax_amount: 5, method: "cash", itc_eligible: true, account_id: 1,
    output_item_id: 1, work_type: "job_work", unit_location_id: 1, fabric_source_location_id: 1, receipt_location_id: 1, start_date: "2026-11-15", due_date: "2026-11-30", buffer_days: 7, priority: "normal", job_rate: 10, metres_per_pc: 2,
    open_date: "2026-11-20", close_date: "2026-11-25", custodian_staff_id: 1, expected_return_date: "2026-11-25", items: [], moves: [],
    held_on: "2026-11-15 10:30:00", chair_staff_id: 1, attendees: [], actions: [],
    staff_id: 1, leave_type_id: 1, from_date: "2026-11-20", to_date: "2026-11-20", half_day: false, amount: 1000, instalment: 100, given_on: "2026-11-15",
    print_location_id: 1, goods_location_id: 1, dest_location_id: 2, printed: 0, type: "material", task_id: 1, task_no: "TK-001", required_by: "2026-11-20", impact: "Delay",
    start_km: 200, vehicle: "Car", purpose: "Visits", from_location_id: 1, to_location_id: 2, required_date: "2026-11-20", scope: "all", category: "garment", blind: false, flag_min_qty: 5, flag_pct: 10,
    lines: [{ id: 1, grn_line_id: 1, variant_id: 1, label: "Shirt", item_name: "Shirt", uom: "pc", size: "30", planned_qty: 3, requested_qty: 3, qty: 3, lot_no: "", rate: 100, tax_rate: 5, from_bucket: "rejected" }],
  };
}

function Destination() { return <output data-testid="destination">{useLocation().pathname}</output>; }
function page(c: EditCase) {
  render(<MemoryRouter initialEntries={[`${c.base}/1/edit`]}><Routes><Route path={`${c.base}/:id/edit`} element={<c.Page />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
}
beforeEach(() => { state.allowed = true; vi.clearAllMocks(); });

describe.each(cases)("$name edit route", (c) => {
  it("loads the existing create form, saves changes, and returns to the record", async () => {
    state.record = record(c.open);
    const allRoutes = [...purchaseRoutes, ...productionRoutes, ...salesRoutes, ...teamRoutes, ...schoolRoutes, ...accountRoutes, ...catalogRoutes, ...inventoryRoutes];
    expect(allRoutes.find((r) => r.path === `${c.base}/:id/edit`)?.permission).toBeTruthy();
    page(c);
    const save = await screen.findByRole("button", { name: "Save changes" });
    expect(api.get).toHaveBeenCalledWith(`${c.endpoint}/1`);
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(api.put).toHaveBeenCalled());
    expect(vi.mocked(api.put).mock.calls[0][0]).toBe(`${c.endpoint}/1`);
    await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent(`${c.base}/1`));
  });
  it("denies a direct edit URL without edit permission", async () => {
    state.record = record(c.open); state.allowed = false;
    page(c);
    expect(await screen.findByText("You do not have permission to edit this record.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to record/ })).toHaveAttribute("href", `${c.base}/1`);
  });
  if (c.closed) it("explains the locked status and links back without showing an edit form", async () => {
    state.record = { ...record(c.closed!), can_edit: false };
    page(c);
    expect(await screen.findByText(c.reason!)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to record/ })).toHaveAttribute("href", `${c.base}/1`);
  });
});

it("never resubmits receipt stock, rates or credit terms when saving references", async () => {
  state.record = record("accepted"); page(cases[17]);
  fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(api.put).toHaveBeenCalled());
  const body = vi.mocked(api.put).mock.calls[0][1] as Record<string, unknown>;
  expect(body.edit_token).toBe("receipt-snapshot");
  for (const key of ["lines", "supplier_id", "location_id", "receipt_date", "due_days", "agent_pct"]) expect(body).not.toHaveProperty(key);
});

it("saves purchase return edits as drafts and sends the loaded version", async () => {
  state.record = record("draft"); page(cases[1]);
  const save = await screen.findByRole("button", { name: "Save changes" });
  await waitFor(() => expect(save).toBeEnabled()); fireEvent.click(save);
  await waitFor(() => expect(api.put).toHaveBeenCalled());
  expect(vi.mocked(api.put).mock.calls[0][1]).toMatchObject({ dispatch: false, version: 7, lines: [expect.objectContaining({ qty: "3" })] });
});

const noOp = () => undefined;
const headers: ComponentType[] = [
  ProductionPlanDetail,
  () => <ReturnDrawer id={1} onClose={noOp} />,
  () => <ChallanDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <RecordView id={1} onClose={noOp} onMeasure={noOp} />,
  () => <ReportDrawer reportId={1} onClose={noOp} myStaffId={1} canReview={state.allowed} onChanged={noOp} />,
  () => <ExpenseDrawer id={1} onClose={noOp} />,
  () => <JobCardDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <StallDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <KitDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <MeetingDrawer meetingId={1} onClose={noOp} onChanged={noOp} />,
  () => <RequestDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <AdvanceDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <JobDrawer id={1} onClose={noOp} onChanged={noOp} onLoad={noOp} />,
  WorkRequestDetailPage,
  FieldTripDetailPage,
  () => <TransferDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <CountDrawer id={1} onClose={noOp} onChanged={noOp} />,
  () => <GrnDrawer id={1} onClose={noOp} />,
  () => <DocumentDrawer id={1} isBill={false} onClose={noOp} />,
  () => <PaymentDrawer paymentId={1} onClose={noOp} />,
];
function detail(c: EditCase, i: number) {
  const Header = headers[i];
  state.record = { ...state.record, lines: [], prints: [], job_worker: { name: "Worker", gstin: null, state_label: "Tamil Nadu" }, steps: [], stages: [], fabrics: [], patterns: [], work_orders: [], revisions: [], warnings: [], totals: {}, strength: { rows: [], totals: {} }, gst: { cgst: 0, sgst: 0, igst: 0 }, replacement_grns: [], bills: [], landed_costs: [], cancel_blockers: [], returns: [], tasks: [], visits: [], history: [], progress: { lines: 0, counted: 0, pending: 0, flagged: 0, net_value: 0 }, reconciliation: { good_pcs: 0, issued_metres: 0, issued_sets: 0, remaining_metres: 0, remaining_sets: 0, material_difference_m: 0, material_difference_sets: 0 } };
  render(<MemoryRouter initialEntries={[`${c.base}/1`]}><Routes><Route path={`${c.base}/:id`} element={<Header />} /></Routes></MemoryRouter>);
}
/** Everyday buttons show; the others wait under "More". */
const openMore = () => { const more = screen.queryByRole("button", { name: "More actions" }); if (more && more.getAttribute("aria-expanded") !== "true") fireEvent.click(more); };
describe.each(cases.map((c, i) => ({ ...c, i })))("$name detail Edit action", (c) => {
  it("offers Edit in the allowed state", async () => {
    state.record = record(c.open); detail(c, c.i);
    await waitFor(() => { openMore(); expect(screen.queryByRole("link", { name: "Edit" }) ?? screen.queryByRole("button", { name: "Edit" })).toBeInTheDocument(); });
    const edit = (screen.queryByRole("link", { name: "Edit" }) ?? screen.getByRole("button", { name: "Edit" }))!;
    expect(edit).not.toBeDisabled();
    if (edit.tagName === "A") expect(edit).toHaveAttribute("href", `${c.base}/1/edit`);
  });
  it("does not offer an actionable Edit without permission", async () => {
    state.allowed = false; state.record = { ...record(c.open), can_edit: false }; detail(c, c.i);
    // Wait for the async expense/count loaders as well as hooks returning synchronously.
    await waitFor(() => expect(screen.queryByText(/Loading/)).not.toBeInTheDocument());
    openMore();
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    const edit = screen.queryByRole("button", { name: "Edit" });
    if (edit) expect(edit).toBeDisabled();
  });
  if (c.closed) it("disables Edit with a reason when the document is locked", async () => {
    state.record = { ...record(c.closed), can_edit: false }; detail(c, c.i);
    const edit = await screen.findByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled(); expect(edit.getAttribute("title")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
  });
});

it("keeps an advance or cheque's source reference read-only while allowing narration", async () => {
  state.record = { ...record("posted"), method: "advance", reference: "STU:77" }; page(cases[19]);
  await screen.findByRole("button", { name: "Save changes" });
  expect(screen.getByDisplayValue("STU:77")).toHaveAttribute("readonly");
  expect(screen.getByRole("textbox", { name: "Notes" })).not.toHaveAttribute("readonly");
});

it("submits invoice notes only without sending financial fields", async () => {
  state.record = { ...record("unpaid"), total: 500, taxable: 450, tax_amount: 50, party_id: 9 };
  page(cases[18]);
  fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/invoices/1", { remarks: "Received", version: 7 }, { idempotencyKey: "edit-test-key-123" }));
});

it("submits payment reference and narration only without money or party fields", async () => {
  state.record = { ...record("posted"), method: "bank", reference: "NEFT-88", notes: "Initial note", amount: 500, party_id: 9 };
  page(cases[19]);
  fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/payments/1", { reference: "NEFT-88", notes: "Initial note", edit_token: "receipt-snapshot" }, { idempotencyKey: "edit-test-key-123" }));
});

it("shows the load error and links back to the record when fetching fails", async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error("Record fetch failed"));
  page(cases[0]);
  expect(await screen.findByText("Record fetch failed")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Back to record/ })).toHaveAttribute("href", "/production/plans/1");
});

it("allows draft head report edit via created_by/can_edit on ReportDrawer", async () => {
  state.allowed = true;
  state.record = { ...record("draft"), head_staff_id: 99, created_by: 1, can_edit: true };
  render(<MemoryRouter initialEntries={["/teams/reports/head/1"]}><Routes><Route path="/teams/reports/head/:id" element={<ReportDrawer reportId={1} onClose={noOp} myStaffId={1} canReview={false} onChanged={noOp} />} /></Routes></MemoryRouter>);
  const edit = await screen.findByRole("link", { name: "Edit" });
  expect(edit).toHaveAttribute("href", "/teams/reports/head/1/edit");
});

it("loads cut_pieces draft work card with zero metres_per_pc without failing submit", async () => {
  state.record = { ...record("draft"), issue_kind: "cut_pieces", metres_per_pc: 0, fabric_variant_id: null };
  page(cases[6]);
  const save = await screen.findByRole("button", { name: "Save changes" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(api.put).toHaveBeenCalled());
  const body = vi.mocked(api.put).mock.calls[0][1] as Record<string, unknown>;
  expect(body.metres_per_pc).toBeNull();
});

it("keeps phone edit back links inside the staff phone app", async () => {
  state.record = { ...record("open"), can_edit: true };
  const first = render(<MemoryRouter initialEntries={["/staff-app/trips/1/edit"]}><Routes><Route path="/staff-app/trips/:id/edit" element={<FieldTripEditPage />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
  const save = await screen.findByRole("button", { name: "Save changes" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent("/staff-app/trips/1"));
  first.unmount();

  state.record = { ...record("pending_approval"), can_edit: false };
  render(<MemoryRouter initialEntries={["/staff-app/leave/1/edit"]}><Routes><Route path="/staff-app/leave/:id/edit" element={<LeaveEditPage />} /></Routes></MemoryRouter>);
  expect(await screen.findByText(/pending request/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Back to record/ })).toHaveAttribute("href", "/staff-app/leave/1");
});
