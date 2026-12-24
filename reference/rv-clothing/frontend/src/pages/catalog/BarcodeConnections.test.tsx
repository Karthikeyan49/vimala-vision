import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const apiDeleteMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools, business: { name: "RV Clothing" } },
    loading: false,
    business: { name: "RV Clothing" },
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
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: vi.fn().mockResolvedValue(true),
}));

import { GrnDrawer } from "@/pages/purchase/GoodsReceipts";
import Items, { ItemDrawer } from "@/pages/inventory/Items";
import { RollDrawer } from "@/pages/cutting/Rolls";
import { SetDrawer } from "@/pages/sales/Sets";
import { CutDrawer } from "@/pages/cutting/Cutting";
import Labels from "./Labels";
import { RollTab } from "./LabelTabs";

const perms = [
  "labels.print",
  "masters.view",
  "masters.manage",
  "purchase.view",
  "purchase.receive",
  "cutting.view",
  "cutting.manage",
  "stock.view",
  "stock.transfer",
  "production.manage",
] as const;

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

function Harness({ children, path = "/" }: { children: ReactNode; path?: string }) {
  return (
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...scopeUser, permissions: [...perms] },
          permissions: [...perms],
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>
          {children}
          <LocationProbe />
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("BC-6 Barcode connections", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiDeleteMock.mockReset();
  });

  it("GRN drawer shows existing label job link (no duplicate POST), piece codes link, and only one Roll labels button", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/45") {
        return Promise.resolve({
          data: {
            id: 45,
            grn_no: "GRN-00045",
            po_id: null,
            po_no: null,
            direct: true,
            supplier_id: 1,
            supplier_name: "Arvind",
            location_id: 1,
            location_name: "Karur Warehouse",
            receipt_date: "2026-12-05",
            supplier_bill_no: null,
            status: "accepted",
            remarks: null,
            created_by_name: "Owner",
            roll_count: 2,
            rolls: [],
            piece_barcode_count: 4,
            label_jobs: [{ id: 8, job_no: "LBJ-00008", status: "printed", labels: 4 }],
            cancel_reason: null,
            cancelled_by_name: null,
            cancelled_at: null,
            cancel_blockers: [],
            landed_costs: [],
            landed_total: 0,
            bills: [],
            differences: [],
            returns: [],
            lines: [
              {
                id: 1, po_line_id: null, variant_id: 10, variant_sku: "SH-30", size: "30", item_name: "Shirt",
                item_type: "garment", barcode_per_piece: true, label: "Shirt · 30", uom: "pc", lot_no: "",
                qty_received: 4, qty_accepted: 4, qty_rejected: 0, qty_returned: 0, actual_metres: null,
                qc_status: "passed", rate: 200, tax_rate: 5, landed_amount: 0, landed_rate: 200,
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/purchase/receipts/45">
        <GrnDrawer id={45} onClose={() => {}} />
      </Harness>,
    );

    expect(await screen.findByText(/LBJ-00008 · printed/)).toBeInTheDocument();
    expect(screen.getAllByText(/Roll labels/)).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Piece codes \(4\)/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Label job LBJ-00008/i }));
    expect(apiPostMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("loc")).toHaveTextContent("/inventory/labels/jobs/8");
  });

  it("RollTab filter chip shows GRN number instead of raw numeric receipt ID", async () => {
    apiGetMock.mockResolvedValue({
      data: [
        {
          id: 1, roll_no: "RL-00001", barcode: "RL-00001", variant_id: 10, fabric_name: "Navy Suiting",
          variant_sku: "FAB-1", lot_no: "RL-00001", supplier_lot: null, grn_no: "GRN-00043", ledger_state: "held",
          metres_received: 40, metres_left: 0, metres_held: 40, width_in: 58, shade: "Navy", location_name: "Warehouse",
        },
      ],
      pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
      summary: { grn_no: "GRN-00043" },
    });

    render(
      <Harness path="/inventory/labels?tab=rolls&grn_id=45">
        <Routes>
          <Route path="/inventory/labels" element={<RollTab basket={{}} setBasket={() => {}} />} />
        </Routes>
      </Harness>,
    );

    expect(await screen.findByRole("button", { name: /GRN-00043 rolls/i })).toBeInTheDocument();
    expect(screen.getByText("QC hold")).toBeInTheDocument();
    expect(screen.queryByText(/Receipt #45/)).not.toBeInTheDocument();
  });

  it("Item drawer filters Labels to that item and supports Add/Remove on Barcodes tab", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/items/77") {
        return Promise.resolve({
          data: {
            item: {
              id: 77, sku: "CORP-SHIRT", name: "Corporate Shirt", item_type: "garment", sourcing: "purchased",
              category: "shirt", uom: "pc", colour: "White", section: null, floor: null, school_id: null,
              school_name: null, party_id: null, client_name: null, wearer: null, class_range: null,
              base_rate: 500, tax_rate: 5, stock_tracked: true, customizable: false, barcode_per_piece: false,
              is_active: true, variant_count: 1, sizes: "32", barcodes: null, on_hand: 10,
              hsn_code: null, fabric_width: null, gsm: null, kit_fabric_variant_id: null, kit_metres: null,
              kit_fabric_label: null, has_movements: false, version: 1,
            },
            variants: [{ id: 771, variant_sku: "CORP-SHIRT-32", size: "32", colour: "White", tier: null, rate: 500, barcode: "2000000007711", is_active: true, on_hand: 10, available: 10, sort_order: 0 }],
            stock: [],
            barcodes: [{ id: 501, variant_sku: "CORP-SHIRT-32", barcode: "SUP-999", kind: "supplier", pack_qty: 1, supplier_name: "Arvind" }],
            suppliers: [],
            boms: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/inventory/items/77">
        <ItemDrawer id={77} manage onClose={() => {}} onChanged={() => {}} onEdit={() => {}} />
      </Harness>,
    );

    expect(await screen.findByText("Corporate Shirt")).toBeInTheDocument();
    const bcTab = screen.getByRole("tab", { name: /Barcodes/i });
    fireEvent.mouseDown(bcTab);
    fireEvent.click(bcTab);
    expect(await screen.findByRole("button", { name: /Add barcode/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove SUP-999" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Labels$/i }));
    expect(screen.getByTestId("loc")).toHaveTextContent("/inventory/labels?tab=print&mode=garments&item_id=77");
  });

  it("Roll, Set, and Cut drawers expose Print label and Make bundle tags buttons", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/rolls/5") {
        return Promise.resolve({
          data: {
            id: 5, roll_no: "RL-00005", barcode: "RL-00005", variant_id: 10, lot_no: "RL-00005",
            supplier_lot: "MILL-1", fabric_name: "Navy Fabric", variant_sku: "FAB-1", colour: "Navy",
            metres_received: 50, metres_left: 42, width_in: 58, shade: "A", status: "in_stock",
            state: "in_stock", location_id: 1, location_name: "Karur Warehouse", home_location_id: 1,
            home_location_name: "Karur Warehouse", created_at: "2026-12-01", movements: [], cuts: [], places: [],
          },
        });
      }
      if (path === "/bundles/9") {
        return Promise.resolve({
          data: {
            id: 9, code: "SET-09", name: "Hostel Standard Set", kind: "package", tier: "standard",
            school_id: null, school_name: null, size: null, barcode: "2500000000091", price: 1200,
            is_active: true, part_count: 1, parts_text: null, version: 1, parts: [], parts_value: 1300,
          },
        });
      }
      if (path === "/cut-orders/3") {
        return Promise.resolve({
          data: {
            id: 3, cut_no: "CUT-00003", cut_date: "2026-12-05", location_id: 1, location_name: "Karur Warehouse",
            location_type: "warehouse", school_name: "Green Park", output_name: "GP Shirt", fabric_name: "Shirting",
            purpose: "production", wo_no: "WO-00003", pieces_sets: 20, metres_before: 50, metres_pieces: 38,
            metres_wastage: 1, metres_remnant: 11, metres_scrapped: 0, metres_used: 39, wastage_pct: 2.5,
            size_mix: "30 × 20", roll_count: 1, status: "posted", created_by_name: "Owner", plan_mode: "roll",
            variance_note: null, notes: null, output_sku: "GP-SH", fabric_sku: "FAB-1",
            rolls: [], components: [], parts: [],
            lines: [{ id: 1, variant_id: 101, size: "30", variant_sku: "GP-SH-30", barcode: null, pack_sets: 20, packs: 1, qty_sets: 20, metres_per_set: 1.9, metres: 38 }],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    const r1 = render(
      <Harness path="/inventory/rolls/5">
        <RollDrawer id={5} onClose={() => {}} onCut={() => {}} />
      </Harness>,
    );
    expect(await screen.findByRole("button", { name: /Print label/i })).toBeInTheDocument();
    r1.unmount();

    const r2 = render(
      <Harness path="/sales/sets/9">
        <SetDrawer id={9} onClose={() => {}} onEdit={() => {}} />
      </Harness>,
    );
    expect(await screen.findByRole("button", { name: /Print label/i })).toBeInTheDocument();
    r2.unmount();

    render(
      <Harness path="/production/cutting/3">
        <CutDrawer id={3} onClose={() => {}} onChanged={() => {}} />
      </Harness>,
    );
    expect(await screen.findByRole("button", { name: /Make bundle tags/i })).toBeInTheDocument();
  });
});

describe("BC-11 Links that filter target lists via ?q=", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiDeleteMock.mockReset();
  });

  it("per-piece Item → Labels opens Piece codes already filtered by item SKU", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/items/30") {
        return Promise.resolve({
          data: {
            item: {
              id: 30, sku: "CORP-KMH-SCRB", name: "KMH Scrubs", item_type: "garment", sourcing: "purchased",
              category: "scrub", uom: "pc", colour: "Teal", section: null, floor: null, school_id: null,
              school_name: null, party_id: null, client_name: null, wearer: null, class_range: null,
              base_rate: 680, tax_rate: 5, stock_tracked: true, customizable: false, barcode_per_piece: true,
              is_active: true, variant_count: 1, sizes: "M", barcodes: null, on_hand: 2,
              hsn_code: null, fabric_width: null, gsm: null, kit_fabric_variant_id: null, kit_metres: null,
              kit_fabric_label: null, has_movements: false, version: 1,
            },
            variants: [{ id: 301, variant_sku: "CORP-KMH-SCRB-M", size: "M", colour: "Teal", tier: null, rate: 680, barcode: null, is_active: true, on_hand: 2, available: 2, sort_order: 0 }],
            stock: [], barcodes: [], suppliers: [], boms: [],
          },
        });
      }
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/piece-barcodes") return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 50, total_pages: 1 } });
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/inventory/items/30">
        <Routes>
          <Route path="/inventory/items/:id" element={<ItemDrawer id={30} manage onClose={() => {}} onChanged={() => {}} onEdit={() => {}} />} />
          <Route path="/inventory/labels" element={<Labels />} />
        </Routes>
      </Harness>,
    );

    expect(await screen.findByText("KMH Scrubs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Labels$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/inventory/labels?tab=print&mode=pieces&q=CORP-KMH-SCRB");
    });
    expect(screen.getByPlaceholderText(/Search piece code/i)).toHaveValue("CORP-KMH-SCRB");
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/piece-barcodes", expect.objectContaining({ search: "CORP-KMH-SCRB" }));
    });
  });

  it("Garments → Piece codes link opens Piece codes already filtered by variant SKU", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/labels/variants") {
        return Promise.resolve({
          data: [
            {
              variant_id: 96, variant_sku: "UNI-VV-SHRT-30", item_id: 10, item_sku: "UNI-VV-SHRT",
              item_name: "Vidya Vikas shirt, white", item_type: "garment", uom: "pc", size: "30",
              colour: "White", tier: null, barcode: null, barcode_per_piece: true, school_id: 1,
              school_name: "Vidya Vikas", label: "Vidya Vikas shirt, white · 30", price: 420,
              on_hand: 4, preparation: 0, stock_to_label: 4,
            },
          ],
          pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      if (path === "/piece-barcodes") return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 50, total_pages: 1 } });
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/inventory/labels?tab=print&mode=garments">
        <Routes>
          <Route path="/inventory/labels" element={<Labels />} />
        </Routes>
      </Harness>,
    );

    const link = await screen.findByRole("link", { name: /Piece codes/i });
    expect(link).toHaveAttribute("href", "/inventory/labels?tab=print&mode=pieces&q=UNI-VV-SHRT-30");
    fireEvent.click(link);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Search piece code/i)).toHaveValue("UNI-VV-SHRT-30");
    });
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/piece-barcodes", expect.objectContaining({ search: "UNI-VV-SHRT-30" }));
    });
  });

  it("Cutting → Make bundle tags toast action opens Bundle tags already filtered by cut number", async () => {
    const toastSpy = vi.spyOn(toast, "success");
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/cut-orders/3") {
        return Promise.resolve({
          data: {
            id: 3, cut_no: "CUT-00001", cut_date: "2026-12-05", location_id: 1, location_name: "Karur Warehouse",
            location_type: "warehouse", school_name: "Green Park", output_name: "GP Shirt", fabric_name: "Shirting",
            purpose: "production", wo_no: "WO-00003", pieces_sets: 20, metres_before: 50, metres_pieces: 38,
            metres_wastage: 1, metres_remnant: 11, metres_scrapped: 0, metres_used: 39, wastage_pct: 2.5,
            size_mix: "30 × 20", roll_count: 1, status: "posted", created_by_name: "Owner", plan_mode: "roll",
            variance_note: null, notes: null, output_sku: "GP-SH", fabric_sku: "FAB-1",
            rolls: [], components: [], parts: [],
            lines: [{ id: 1, variant_id: 101, size: "30", variant_sku: "GP-SH-30", barcode: null, pack_sets: 20, packs: 1, qty_sets: 20, metres_per_set: 1.9, metres: 38 }],
          },
        });
      }
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/bundle-tags") return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { open: 0, received: 0, opened: 0 } } });
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({ data: { id: 9 }, message: "1 bundle tag made" });

    render(
      <Harness path="/production/cutting/3">
        <Routes>
          <Route path="/production/cutting/:id" element={<CutDrawer id={3} onClose={() => {}} onChanged={() => {}} />} />
          <Route path="/inventory/labels" element={<Labels />} />
        </Routes>
      </Harness>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Make bundle tags/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Make tags$/i }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/bundle-tags", expect.objectContaining({ source_ref: "CUT-00001" }), expect.any(Object));
    });

    const callWithAction = toastSpy.mock.calls.find((c) => Boolean((c[1] as { action?: { onClick?: () => void } } | undefined)?.action));
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(callWithAction).toBeTruthy();
    expect(callWithAction![0]).toBe("1 bundle tag made");
    const action = (callWithAction![1] as { action: { label: string; onClick: () => void } }).action;
    expect(action.label).toBe("Open bundle tags");
    act(() => {
      action.onClick();
    });

    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/inventory/labels?tab=tags&q=CUT-00001");
    });
    expect(await screen.findByPlaceholderText(/Tag, item, work card or dispatch/i)).toHaveValue("CUT-00001");
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/bundle-tags", expect.objectContaining({ search: "CUT-00001" }));
    });
    toastSpy.mockRestore();
  });

  it("legacy ?tab=codes&search=… redirects to /inventory/items?q=… already filtered", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/items") return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { all: 0 } } });
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/inventory/labels?tab=codes&search=SUP-999">
        <Routes>
          <Route path="/inventory/labels" element={<Labels />} />
          <Route path="/inventory/items" element={<Items />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/inventory/items?q=SUP-999");
    });
    expect(await screen.findByPlaceholderText(/Name, SKU, style or barcode/i)).toHaveValue("SUP-999");
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/items", expect.objectContaining({ search: "SUP-999" }));
    });
  });

  it("prefills and creates bundle tags for ALL sizes cut on a multi-size CutDrawer", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/cut-orders/4") {
        return Promise.resolve({
          data: {
            id: 4, cut_no: "CUT-00004", cut_date: "2026-12-05", location_id: 1, location_name: "Karur Warehouse",
            location_type: "warehouse", school_name: "Green Park", output_name: "GP Shirt", fabric_name: "Shirting",
            purpose: "production", wo_no: "WO-00004", pieces_sets: 35, metres_before: 60, metres_pieces: 50,
            metres_wastage: 1, metres_remnant: 9, metres_scrapped: 0, metres_used: 51, wastage_pct: 1.9,
            size_mix: "30 × 20, 32 × 15", roll_count: 1, status: "posted", created_by_name: "Owner", plan_mode: "mixed",
            variance_note: null, notes: null, output_sku: "GP-SH", fabric_sku: "FAB-1",
            rolls: [], components: [], parts: [],
            lines: [
              { id: 1, variant_id: 101, size: "30", variant_sku: "GP-SH-30", barcode: null, pack_sets: 20, packs: 1, qty_sets: 20, metres_per_set: 1.4, metres: 28 },
              { id: 2, variant_id: 102, size: "32", variant_sku: "GP-SH-32", barcode: null, pack_sets: 15, packs: 1, qty_sets: 15, metres_per_set: 1.5, metres: 22.5 },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({ data: [{ id: 1 }], message: "Bundle tag created" });

    render(
      <Harness path="/production/cutting/4">
        <Routes>
          <Route path="/production/cutting/:id" element={<CutDrawer id={4} onClose={() => {}} onChanged={() => {}} />} />
        </Routes>
      </Harness>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Make bundle tags/i }));
    expect(await screen.findByText("All sizes from cut (2 sizes)")).toBeInTheDocument();
    expect(screen.getByText("GP Shirt · 30")).toBeInTheDocument();
    expect(screen.getByText("GP Shirt · 32")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Make tags$/i }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/bundle-tags", expect.objectContaining({ variant_id: 101, qty: 20, count: 1, source_ref: "CUT-00004" }), expect.any(Object));
      expect(apiPostMock).toHaveBeenCalledWith("/bundle-tags", expect.objectContaining({ variant_id: 102, qty: 15, count: 1, source_ref: "CUT-00004" }), expect.any(Object));
    });
  });
});
