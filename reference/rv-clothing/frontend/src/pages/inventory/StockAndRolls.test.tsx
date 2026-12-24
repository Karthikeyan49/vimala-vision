import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const apiPutMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    put: (...args: unknown[]) => apiPutMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/components/erp/Pickers", async () => {
  const actual = await vi.importActual<typeof import("@/components/erp/Pickers")>("@/components/erp/Pickers");
  return {
    ...actual,
    VariantPicker: ({ onChange }: { onChange: (v: { id: number } | null) => void }) => (
      <button type="button" onClick={() => onChange({ id: 501 })}>
        Select mock fabric
      </button>
    ),
  };
});

import StockOverview from "./StockOverview";
import { SplitDialog } from "../cutting/Rolls";

const fullUser = {
  ...scopeUser,
  permissions: ["stock.view", "replenish.view", "stock.adjust", "cutting.view"] as const,
};

function Harness({ children, path = "/inventory/stock" }: { children: ReactNode; path?: string }) {
  return (
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...fullUser, permissions: [...fullUser.permissions] },
          permissions: [...fullUser.permissions],
          can: (req) => hasPermission(fullUser.permissions, req),
        }}
      >
        <ScopeProvider>{children}</ScopeProvider>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("StockOverview and SplitDialog flows", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    localStorage.clear();
  });

  it("renders grouped Stock/Activity tabs, red Needs replenishing badge, and switches Fabric view to By roll", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/stock") return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 } });
      if (path === "/replenishment") return Promise.resolve({ data: { rows: [], counts: { low: 2 } } });
      if (path === "/rolls") {
        return Promise.resolve({
          data: [],
          meta: { total: 0, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { in_stock: 4, all: 4 }, metres_in_stock: 200 },
        });
      }
      return Promise.resolve({ data: [], meta: {} });
    });

    const { container } = render(
      <Harness path="/inventory/stock">
        <Routes>
          <Route path="/inventory/stock" element={<StockOverview />} />
        </Routes>
      </Harness>,
    );

    const captions = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(captions).toEqual(["Stock", "Activity"]);

    await waitFor(() => {
      const replTab = screen.getByRole("tab", { name: /Needs replenishing/ });
      const badge = replTab.querySelector("[data-list-tab-count]");
      expect(badge?.getAttribute("data-tone")).toBe("danger");
      expect(badge?.textContent).toBe("2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Item type" }));
    fireEvent.click(screen.getByRole("option", { name: "Fabric (m)" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const byRoll = await screen.findByRole("radio", { name: "By roll" });
    fireEvent.click(byRoll);

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/rolls", expect.objectContaining({ status: "in_stock" }));
    });
    expect(screen.getByText("Rolls in stock")).toBeInTheDocument();
    expect(screen.getByText("Metres on rolls")).toBeInTheDocument();
  });

  it("populates SplitDialog From selector from /rolls/unrolled, enforces available limit, and sends from_lot + supplier_lot", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/rolls/unrolled") {
        return Promise.resolve({
          data: { loose: 0, lots: [{ lot_no: "UNROLLED-LOT-A", metres: 500 }] },
        });
      }
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({ data: [{ id: 1 }], message: "10 rolls made" });

    render(
      <Harness path="/inventory/stock">
        <SplitDialog onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Select mock fabric" }));

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/rolls/unrolled", { variant_id: 501, location_id: 1 });
    });

    const fromSelect = await screen.findByRole("combobox", { name: /^From\b/ });
    fireEvent.click(fromSelect);
    expect(await screen.findByRole("option", { name: /Loose metres \(no lot\) — 0 m/ })).toBeInTheDocument();
    const lotOption = screen.getByRole("option", { name: /Lot UNROLLED-LOT-A — 500 m/ });
    fireEvent.click(lotOption);

    expect(screen.getAllByText(/Lot UNROLLED-LOT-A here:/).length).toBeGreaterThan(0);

    const millLot = screen.getByPlaceholderText("MILL-88");
    fireEvent.change(millLot, { target: { value: "MILL-Z9" } });

    const rollBox = screen.getByPlaceholderText(/Length in metres/);
    fireEvent.change(rollBox, { target: { value: "12x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });

    expect(screen.getByText(/100 m over limit/)).toBeInTheDocument();
    const saveBtn = screen.getByRole("button", { name: /Make 12 rolls/ });
    expect(saveBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Remove 12 rolls of 50 m" }));
    fireEvent.change(rollBox, { target: { value: "10x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });

    const readyBtn = screen.getByRole("button", { name: /Make 10 rolls/ });
    expect(readyBtn).not.toBeDisabled();
    fireEvent.click(readyBtn);

    // Making rolls asks first (the app's confirm pop-up); nothing is sent until it is confirmed.
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent(/Measure fabric into rolls\?/);
    expect(apiPostMock).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: /Make 10 rolls/ }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/rolls/split",
        expect.objectContaining({
          variant_id: 501,
          location_id: 1,
          from_lot: "UNROLLED-LOT-A",
          rolls: Array(10).fill({ metres: 50, supplier_lot: "MILL-Z9", width_in: null, shade: null }),
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
  });

  it("marks only the displayed checked job's quantity ready", async () => {
    apiGetMock.mockImplementation((path: string) => Promise.resolve({
      data: path === "/stock/preparation" ? {
        total: 6, recent: [], waiting: [{
          variant_id: 10, location_id: 1, lot_no: "MILL-9", label: "White shirt", qty: 6, uom: "pc",
          location_name: "Karur Warehouse", label_job: { id: 42, job_no: "LBJ-42", status: "checked", labels: 2, ready_qty: 2 },
        }],
      } : [],
    }));
    apiPostMock.mockResolvedValue({ data: { id: 1 }, message: "2 pieces ready" });

    render(<Harness path="/inventory/stock?tab=prepare"><StockOverview /></Harness>);
    fireEvent.click(await screen.findByRole("button", { name: "Mark ready" }));
    const form = await screen.findByRole("dialog", { name: /Mark ready/ });
    expect(within(form).getByText(/2 pcs checked in LBJ-42/)).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: "Mark ready" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Mark ready" }));
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith("/stock/preparation", expect.objectContaining({
      variant_id: 10, location_id: 1, lot_no: "MILL-9", label_job_id: 42, qty: 2,
    }), expect.anything()));
  });

  it("queries /stock/movements with bill, GRN or work card numbers from the Movements search box", async () => {
    apiGetMock.mockImplementation((path: string, params?: Record<string, unknown>) => {
      if (path === "/stock/movements") {
        const rows = params?.search === "BILL-8841"
          ? [
              {
                id: 501,
                moved_at: "2026-11-21 12:00:00",
                variant_id: 10,
                variant_sku: "SH-30",
                size: "30",
                item_name: "White Shirt",
                uom: "pc",
                location_id: 1,
                location_name: "Karur Warehouse",
                lot_no: "",
                bucket: "on_hand",
                qty: 20,
                movement_type: "grn_receipt",
                movement_label: "Goods receipt",
                source_type: "goods_receipt",
                source_id: 88,
                source_no: "GRN-00088",
                created_by_name: "Owner",
              },
            ]
          : [];
        return Promise.resolve({ data: rows });
      }
      if (path === "/replenishment") return Promise.resolve({ data: { rows: [], counts: { low: 0 } } });
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 } });
    });

    render(
      <Harness path="/inventory/stock?tab=movements">
        <Routes>
          <Route path="/inventory/stock" element={<StockOverview />} />
        </Routes>
      </Harness>,
    );

    const searchInput = await screen.findByPlaceholderText(/Search movements/i);
    expect(searchInput.getAttribute("placeholder")).toMatch(/bill, invoice, GRN, PO, WO/i);
    fireEvent.change(searchInput, { target: { value: "BILL-8841" } });

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith(
        "/stock/movements",
        expect.objectContaining({ search: "BILL-8841" }),
      );
    });
    expect(await screen.findByText("GRN-00088")).toBeInTheDocument();
  });

  it("K21c: RollDrawer displays GSM, shrinkage, defect notes and allows editing via PUT /rolls/{id}", async () => {
    const rollDetail = {
      id: 9,
      roll_no: "RL-00009",
      barcode: "RL-00009",
      variant_id: 501,
      lot_no: "RL-00009",
      supplier_lot: "MILL-9",
      fabric_name: "Navy Suiting",
      variant_sku: "FAB-NAVY",
      colour: "Navy",
      metres_received: 50,
      metres_left: 40,
      metres_held: 0,
      width_in: 58,
      shade: "A1",
      gsm: 140,
      shrinkage_pct: 2.5,
      defect_notes: "Minor weave slub",
      status: "active",
      state: "in_stock",
      location_id: 1,
      location_name: "Karur Warehouse",
      home_location_id: 1,
      home_location_name: "Karur Warehouse",
      grn_no: "GRN-00009",
      supplier_name: "Karur Mills",
      created_at: "2026-12-01 10:00:00",
      places: [],
      cuts: [],
      movements: [],
    };
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/rolls/9") return Promise.resolve({ data: rollDetail });
      if (path === "/rolls") return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { in_stock: 1, in_transit: 1, held: 0, consumed: 0, returned_to_supplier: 1, scrapped: 0, all: 3 }, metres_in_stock: 40 } });
      return Promise.resolve({ data: [] });
    });
    apiPutMock.mockResolvedValue({ data: { ...rollDetail, gsm: 155, shrinkage_pct: 4, defect_notes: "Edge mark" }, message: "Saved" });

    const { RollDrawer, RollsPanel } = await import("../cutting/Rolls");
    const { rerender } = render(
      <Harness path="/inventory/rolls">
        <RollsPanel />
      </Harness>,
    );

    expect(await screen.findByRole("tab", { name: /In transit/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Returned to supplier/i })).toBeInTheDocument();

    rerender(
      <Harness path="/inventory/rolls/9">
        <RollDrawer id={9} onClose={() => undefined} onCut={() => undefined} />
      </Harness>,
    );
    expect(await screen.findByText("140")).toBeInTheDocument();
    expect(screen.getByText("2.5%")).toBeInTheDocument();
    expect(screen.getByText("Minor weave slub")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Edit specs/i }));
    const dlg = await screen.findByRole("dialog", { name: /Edit specs — RL-00009/i });
    fireEvent.change(within(dlg).getByLabelText(/^GSM$/i), { target: { value: "155" } });
    fireEvent.change(within(dlg).getByLabelText(/^Defect notes$/i), { target: { value: "Edge mark" } });
    fireEvent.click(within(dlg).getByRole("button", { name: /Save specs/i }));

    await waitFor(() => {
      expect(apiPutMock).toHaveBeenCalledWith(
        "/rolls/9",
        expect.objectContaining({ gsm: 155, shrinkage_pct: 2.5, defect_notes: "Edge mark" }),
      );
    });
  });
});
