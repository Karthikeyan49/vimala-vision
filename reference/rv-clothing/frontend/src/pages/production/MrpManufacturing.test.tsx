import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import Mrp, { MrpRunDrawer } from "./Mrp";

const get = vi.fn();
const post = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, listFetcher: (path: string) => (params: object) => get(path, params) }));
vi.mock("@/components/erp/Pickers", () => ({
  SchoolSelect: () => <span>All schools</span>,
  PagedRecordCombobox: () => <span>Choose an order</span>,
  LocationSelect: ({ types, onChange, "aria-label": ariaLabel }: { types: string[]; onChange: (n: number) => void; "aria-label"?: string }) => (
    <button type="button" aria-label={ariaLabel} onClick={() => onChange(types.length === 1 ? 9 : 1)}>
      Choose {types.join("/")}
    </button>
  ),
}));
const perms: PermissionKey[] = ["production.plan", "production.manage"];
const make = { variant_id: 501, item_id: 50, item_name: "Shirt", size: "M", label: "Shirt M", uom: "pc", demand_orders: 10, demand_agreements: 0, demand_reorder: 0, demand: 10, free_stock: 0, in_jobcards: 0, to_make: 10, schools: [], metres: 20, fabric_variant_id: 601, fabric_label: "Cotton", no_standard: false, production_plans: [] };
const result = { params: { sources: ["orders"], sales_order_id: 19, until: null, school_id: null, agreement_id: null }, make: [make], materials: [], warnings: [], totals: { demand_pcs: 10, to_make_pcs: 10, material_lines: 0, short_lines: 0 } };
function mount(path = "/production/mrp?sources=orders&sales_order_id=19") { return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthContext.Provider value={{ ...defaultAuthValue, permissions: perms, can: (p) => hasPermission(perms, p) }}><Mrp /><DialogHost /></AuthContext.Provider></MemoryRouter>); }
describe("MRP to work cards", () => {
  beforeEach(() => {
    get.mockReset(); post.mockReset();
    get.mockImplementation((path: string) => Promise.resolve(path === "/mrp/run" ? { data: result } : path === "/mrp/orders" ? { data: [{ id: 19, so_no: "SO-19" }] } : { data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }));
    post.mockResolvedValue({ data: { work_orders: [{ id: 26, wo_no: "WO-26" }] }, message: "Work card created" });
  });
  it("keeps the order context and submits all selected sizes through one reserving transaction", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Create work cards (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose unit" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose warehouse/unit" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose warehouse/shop" }));
    fireEvent.click(screen.getByRole("button", { name: "Create 1 work card" }));
    const confirmation = await screen.findByRole("alertdialog");
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Create 1 work card" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/mrp/work-orders", expect.objectContaining({ sources: ["orders"], sales_order_id: 19, unit_location_id: 9, source_location_id: 1, receipt_location_id: 1, lines: [{ variant_id: 501, qty: 10 }] }), expect.objectContaining({ idempotencyKey: expect.any(String) })));
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("/mrp/run", expect.objectContaining({ sources: "orders", sales_order_id: 19, until: undefined }));
  });
  it("links seasonal quota to its School Job Card and excludes it from independent creation", async () => {
    get.mockImplementation((path: string) => Promise.resolve(path === "/mrp/run" ? { data: { ...result, make: [{ ...make, production_plans: [{ id: 8, plan_no: "SPP-8" }] }] } } : { data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }));
    mount();
    expect(await screen.findByRole("link", { name: "SPP-8 — release here" })).toHaveAttribute("href", "/production/plans/8");
    expect(screen.getByRole("button", { name: "Create work cards (0)" })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });
  it("opens independent work card creation for the pieces above the school quota", async () => {
    get.mockImplementation((path: string) => Promise.resolve(path === "/mrp/run" ? {
      data: { ...result, make: [{ ...make, mrp_to_make: 6, production_plans: [{ id: 8, plan_no: "SPP-8", qty: 4 }] }] },
    } : { data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }));
    mount();
    expect(await screen.findByRole("link", { name: "SPP-8 — 4 pcs" })).toHaveAttribute("href", "/production/plans/8");
    fireEvent.click(screen.getByRole("button", { name: "Create work cards (1)" }));
    expect(within(screen.getByRole("dialog")).getByDisplayValue("6")).toBeInTheDocument();
  });
  it("waits for an order when arriving from Start production instead of planning every order", async () => {
    mount("/production/mrp?sources=orders&choose_order=1");
    expect(screen.getByRole("status")).toHaveTextContent("Choose the order that is short");
    expect(screen.getByRole("button", { name: "Run plan" })).toBeDisabled();
    await waitFor(() => expect(get).toHaveBeenCalledWith("/mrp/runs", expect.any(Object)));
    expect(get.mock.calls.some(([path]) => path === "/mrp/run")).toBe(false);
  });

  it("warns about changed inputs before loading a saved plan", async () => {
    const saved = { run_no: "MRP-5", created_at: "2026-12-06", sources: "orders", to_make_pcs: 10, short_lines: 0, result, inputs_changed: true };
    const load = vi.fn();
    get.mockResolvedValue({ data: saved });
    render(<MemoryRouter><MrpRunDrawer id={5} onClose={vi.fn()} onLoad={load} /></MemoryRouter>);
    expect(await screen.findByText(/have changed since/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load into planner" }));
    expect(load).toHaveBeenCalledWith(saved);
  });

  it("renders D-09 stock & requisition splits and posts per-item units and outside job rates", async () => {
    const multiResult = {
      params: { sources: ["orders"], sales_order_id: null, until: null, school_id: null, agreement_id: null },
      make: [
        { ...make, item_id: 50, item_name: "Shirt", variant_id: 501, default_unit_location_id: 9, default_job_rate: 65 },
        { ...make, item_id: 51, item_name: "Skirt", variant_id: 502, label: "Skirt M", default_unit_location_id: 10, default_job_rate: null },
      ],
      materials: [
        {
          variant_id: 601,
          kind: "fabric",
          label: "Blue Cotton",
          uom: "m",
          needed: 100,
          at_warehouse: 30,
          at_units: 10,
          available: 40,
          preparation: 5,
          on_order: 21,
          approved_requisitions: 15,
          submitted_requisitions: 10,
          draft_pos: 12,
          pipeline: 22,
          short: 25,
          next_expected: null,
        },
      ],
      units: [
        { id: 9, name: "Outside Unit", party_id: 44, work_type: "job_work" },
        { id: 10, name: "In-house Unit", party_id: null, work_type: "in_house" },
      ],
      warnings: [],
      totals: { demand_pcs: 20, to_make_pcs: 20, material_lines: 1, short_lines: 1 },
    };
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/mrp/run"
          ? { data: multiResult }
          : { data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } },
      ),
    );
    post.mockResolvedValue({ data: { work_orders: [{ id: 88, wo_no: "WO-0088" }] }, message: "Created" });
    mount("/production/mrp?sources=orders");

    expect(await screen.findByText("30 m")).toBeInTheDocument();
    expect(screen.getByText("15 m")).toBeInTheDocument();
    expect(screen.getByText("22 m")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create work cards (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("In-house (stage wages)")).toBeInTheDocument();
    expect((within(dialog).getByRole("textbox", { name: "Job-work rate for Shirt" }) as HTMLInputElement).value).toBe("65");

    const qtyInput = within(dialog).getByRole("textbox", { name: "Qty for Shirt M" });
    fireEvent.change(qtyInput, { target: { value: "6" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Choose warehouse/unit" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Choose warehouse/shop" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create 2 work cards" }));
    const confirmDlg = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmDlg).getByRole("button", { name: "Create 2 work cards" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/mrp/work-orders",
        expect.objectContaining({
          unit_by_item: { "50": 9, "51": 10 },
          job_rate_by_item: { "50": 65 },
          lines: [
            { variant_id: 501, qty: 6 },
            { variant_id: 502, qty: 10 },
          ],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
    expect(await screen.findByRole("link", { name: "WO-0088" })).toHaveAttribute("href", "/production/work-orders/88");
  });
});
