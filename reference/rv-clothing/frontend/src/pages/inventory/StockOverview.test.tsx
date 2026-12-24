import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import CountSheetPrint from "./CountSheetPrint";
import OpeningStock from "./OpeningStock";
import { ReplenishPanel } from "./Replenishment";
import { AdjustDialog, MaterialIssueForm, newMaterialIssueForm } from "./StockOverview";
import StockValuation, { VariantValuationDrawer } from "./StockValuation";
import { Screen } from "@/components/erp/Screen";
import { DateRangeInput } from "@/components/forms/inputs";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => true, user: null }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ stockLocations: [{ id: 1, code: "KRR-WH", name: "Karur Warehouse", type: "warehouse" }] }),
}));
vi.mock("@/lib/api/admin", () => ({
  api: { get, post },
  listFetcher: (path: string) => (params: Record<string, string>) => get(path, params),
}));
vi.mock("@/hooks/useScopedFilter", () => ({ useScopedFilter: () => ["", vi.fn()] }));
vi.mock("@/components/erp/Pickers", async () => {
  const real = await vi.importActual<typeof import("@/components/erp/Pickers")>("@/components/erp/Pickers");
  return { ...real, VariantPicker: () => <span>SKU picker</span>, LocationSelect: () => <span>Location picker</span> };
});
vi.mock("@/components/erp/FormDialog", () => ({
  FormDialog: ({ children, submitLabel, onSubmit }: {
    children: ReactNode;
    submitLabel: string;
    onSubmit: (args: { idempotencyKey: string }) => Promise<unknown>;
  }) => (
    <form onSubmit={(e) => { e.preventDefault(); void onSubmit({ idempotencyKey: "test-key" }); }}>
      {children}<button type="submit">{submitLabel}</button>
    </form>
  ),
}));

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ success: true, data: [] });
  post.mockReset();
  post.mockResolvedValue({ success: true, data: { id: 1 } });
});

it("takes adjustment and issue reason defaults from active directional codes", async () => {
  get.mockImplementation((path: string) => Promise.resolve({ data: path === "/stock/reason-codes" ? [
    { code: "found", label: "Found", direction: "in", is_active: true },
    { code: "count_correction", label: "Count correction", direction: "both", is_active: true },
    { code: "internal_use", label: "Internal use", direction: "out", is_active: true },
    { code: "obsolete", label: "Obsolete", direction: "out", is_active: false },
  ] : { lots: [{ lot_no: "", on_hand: 10 }] } }));
  function Issue() {
    const [form, setForm] = useState(newMaterialIssueForm(1));
    return <MaterialIssueForm form={form} setForm={(next) => { if (next) setForm(next); }} onDone={vi.fn()} />;
  }
  render(<MemoryRouter>
    <AdjustDialog init={{ location_id: 1, variant: { id: 4, uom: "pc", label: "White shirt" } }} onClose={vi.fn()} onDone={vi.fn()} />
    <Issue />
  </MemoryRouter>);
  expect(await screen.findByText("Count correction")).toBeInTheDocument();
  expect(await screen.findByText("Internal use")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Post adjustment" }));
  fireEvent.click(screen.getByRole("button", { name: "Post material issue" }));
  const [, adjust] = post.mock.calls[0];
  expect(adjust.reason_code).toBe("count_correction");
  expect(adjust).not.toHaveProperty("reason");
  expect(post).toHaveBeenCalledWith("/stock/material-issues", expect.objectContaining({ reason_code: "internal_use" }), expect.anything());
});

it("keeps opening validation attached to the original grid row and sends a blank cost", async () => {
  post.mockResolvedValue({ data: { as_of: "2026-11-21", totals: { rows: 1, ok: 0, errors: 1, value: 0, qty_by_uom: {} },
    rows: [{ row: 3, errors: ["Give the cost per unit."], warnings: [], resolved: null }] } });
  render(<MemoryRouter><OpeningStock /></MemoryRouter>);
  const skuInputs = screen.getAllByPlaceholderText("Or type SKU");
  fireEvent.change(skuInputs[2], { target: { value: "SH-24" } });
  fireEvent.click(screen.getByRole("button", { name: "Check preview" }));
  const row = skuInputs[2].closest("tr");
  expect(row).not.toBeNull();
  expect(await within(row!).findByText("Give the cost per unit.")).toBeInTheDocument();
  expect(post).toHaveBeenCalledWith("/stock/opening/preview", expect.objectContaining({
    rows: [expect.objectContaining({ row: 3, sku: "SH-24", unit_cost: null })],
  }));
});

it("prints progress totals and identifies unknown variance costs", async () => {
  get.mockResolvedValue({ data: {
    count: { id: 3, count_no: "CNT-3", location_name: "Karur Warehouse", scope: "category", category: "essential", status: "in_review", blind: false,
      progress: { counted: 2, lines: 3, with_variance: 2, short_value: -80, excess_value: 25, net_value: -55, no_cost: 1 } },
    location: { name: "Karur Warehouse" }, blind: false, printed_at: "2026-11-21 09:00:00", printed_by: "Owner",
    lines: [{ id: 1, sku: "ES-1", label: "Pillow", uom: "pc", book_qty: 3, counted_qty: 2, variance: -1, unit_cost: null, variance_value: 0 }],
  } });
  render(<MemoryRouter initialEntries={["/print/counts/3?variance=1"]}>
    <Routes><Route path="/print/counts/:id" element={<CountSheetPrint />} /></Routes>
  </MemoryRouter>);
  expect(await screen.findByText("2 / 3 (2 variances)")).toBeInTheDocument();
  expect(screen.getByText("Unknown cost")).toBeInTheDocument();
  expect(screen.getByText(/excluded from the value totals/)).toBeInTheDocument();
});

it("shows metres and pieces in valuation bucket columns", async () => {
  get.mockResolvedValue({ success: true, data: [
    { id: 1, name: "Karur Warehouse", skus: 2, uom: "", qty: null, on_hand_by_uom: { m: 3.5, pc: 2 }, in_transit_by_uom: {},
      preparation_by_uom: { pc: 4 }, quarantine_by_uom: { m: 1 }, qty_by_uom: { m: 3.5, pc: 6 }, no_cost: false, cost: null, value: 160 },
  ] });
  render(<MemoryRouter initialEntries={["/inventory/valuation?group_by=location"]}><StockValuation /></MemoryRouter>);
  expect(await screen.findByRole("columnheader", { name: "To label" })).toBeInTheDocument();
  expect(await screen.findByText("3.5 m · 2 pcs")).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Quarantine / QC" })).toBeInTheDocument();
  expect(screen.getByText("4 pcs")).toBeInTheDocument();
});

it("shows the work card number on the final cost adjustment", async () => {
  get.mockResolvedValue({ data: {
    variant: { label: "White shirt", sku: "SH-24", uom: "pc" }, as_of: "2026-12-06",
    qty: 10, avg_cost: 120, value: 1200, lines: [], locations: [], in_qty: 10, in_value: 1000,
    cost_adjustments: [{ id: 1, adj_date: "2026-12-06", source_type: "wo_final_cost", source_id: 16, wo_no: "WO-15",
      qty_basis: 10, amount: 200, location_name: "Karur Warehouse" }],
  } });
  render(<MemoryRouter><VariantValuationDrawer variantId={4} asOf="" onClose={vi.fn()} /></MemoryRouter>);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: /Extra costs and changes/ }), { button: 0, ctrlKey: false });
  expect(screen.getByText("Final work card cost · WO-15")).toBeInTheDocument();
});

it("shows preparation beside free stock and prefills only the available warehouse quantity", async () => {
  get.mockImplementation((path: string) => Promise.resolve({ success: true, data: path === "/replenishment" ? {
    rows: [{ id: "4-2", variant_id: 4, location_id: 2, location_name: "School stockroom", item_id: 5, item_name: "Shirt", variant_sku: "SH-24",
      uom: "pc", available: 0, min_qty: 5, suggested_qty: 7, action_qty: 2, source_location_id: 1, uncovered_after_action: 5,
      proposed_action: "transfer", note: "Karur Warehouse has 2 pc free", days_cover: null, supply_in_progress: { preparation: 3, total: 3 } }],
    counts: { low: 1 },
  } : [] }));
  function Draft() { return <pre>{JSON.stringify(useLocation().state)}</pre>; }
  render(<MemoryRouter initialEntries={["/inventory/replenishment"]}>
    <Routes>
      <Route path="/inventory/replenishment" element={<ReplenishPanel />} />
      <Route path="/inventory/transfers/new" element={<Draft />} />
    </Routes>
  </MemoryRouter>);
  expect(await screen.findByText("3 pcs to label")).toBeInTheDocument();
  expect(screen.getByText("5 pcs still needed")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Create transfer · 2 pcs/ }));
  await waitFor(() => expect(screen.getByText(/"from":1,"to":2/)).toHaveTextContent(/"qty":2/));
});

it("QA1-D21: Screen action rows and DateRangeInput wrap on narrow 390px viewports without shrink-0 overflow", () => {
  render(
    <MemoryRouter>
      <Screen
        code="IN-01"
        title="Stock Overview"
        description="One live ledger"
        actions={
          <>
            <button type="button">Export</button>
            <button type="button">Material issue</button>
            <button type="button">Adjust stock</button>
            <button type="button">Transfer</button>
          </>
        }
      >
        <DateRangeInput from="2026-05-01" to="2026-05-12" onChange={() => undefined} presets={[]} />
      </Screen>
    </MemoryRouter>,
  );

  const exportBtn = screen.getByRole("button", { name: "Export" });
  const actionsWrap = exportBtn.parentElement!;
  expect(actionsWrap.className).toContain("flex-wrap");
  expect(actionsWrap.className).toContain("max-w-full");
  expect(actionsWrap.className).not.toContain("shrink-0");

  const fromInput = screen.getByLabelText("From");
  expect(fromInput.closest(".flex-wrap")).not.toBeNull();
  expect(fromInput.closest(".shrink-0")).toBeNull();
});
