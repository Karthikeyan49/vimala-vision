import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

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
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: vi.fn().mockResolvedValue(true),
}));

import Labels from "./Labels";
import { NewJobDialog } from "./LabelJobs";
import { confirmAction } from "@/lib/confirm";

const perms = ["labels.print", "stock.view"] as const;

describe("Labels RollTab roll metadata", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    localStorage.clear();
  });

  it("renders roll labels with all three, some blank, and none of Lot/Shade/Width", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") {
        return Promise.resolve({
          data: {
            cost_code_letters: "",
            variants: {
              "201": { print_name: null, short_name: null, brand: null, last_cost: 250, design_no: null, supplier_code: null },
              "202": { print_name: null, short_name: null, brand: null, last_cost: 250, design_no: null, supplier_code: null },
            },
          },
        });
      }
      if (path === "/rolls") {
        return Promise.resolve({
          data: [
            {
              id: 1,
              roll_no: "RL-00001",
              barcode: "RL-00001",
              variant_id: 10,
              fabric_name: "Raymond Suiting",
              variant_sku: "FAB-1",
              lot_no: "RL-00001",
              supplier_lot: "MILL-88",
              metres_received: 50,
              metres_left: 50,
              width_in: 58,
              shade: "Navy",
              location_name: "Main Warehouse",
            },
            {
              id: 2,
              roll_no: "RL-00002",
              barcode: "RL-00002",
              variant_id: 10,
              fabric_name: "Raymond Shirting",
              variant_sku: "FAB-2",
              lot_no: "RL-00002",
              supplier_lot: null,
              metres_received: 40,
              metres_left: 40,
              width_in: null,
              shade: "Sky",
              location_name: "Main Warehouse",
            },
            {
              id: 3,
              roll_no: "RL-00003",
              barcode: "RL-00003",
              variant_id: 10,
              fabric_name: "Plain Lining",
              variant_sku: "FAB-3",
              lot_no: "RL-00003",
              supplier_lot: null,
              metres_received: 30,
              metres_left: 30,
              width_in: null,
              shade: null,
              location_name: "Main Warehouse",
            },
          ],
          meta: { total: 3, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [], meta: {} });
    });

    render(
      <MemoryRouter initialEntries={["/inventory/labels?tab=rolls"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
            <Routes>
              <Route path="/inventory/labels" element={<Labels />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await screen.findByText("Raymond Suiting");
    fireEvent.click(screen.getByRole("button", { name: /Pick shown/i }));
    fireEvent.click(screen.getByRole("button", { name: /Preview & print/i }));

    await waitFor(() => {
      expect(screen.getByTitle("Print preview")).toBeInTheDocument();
    });

    const iframe = screen.getByTitle("Print preview") as HTMLIFrameElement;
    const html = iframe.getAttribute("srcdoc") ?? "";
    const parts = html.split("<div class=\"lb\">").slice(1);
    expect(parts).toHaveLength(3);

    // Roll 1: all three present
    expect(parts[0]).toContain("<span>Lot: MILL-88</span>");
    expect(parts[0]).toContain("<span>Shade: Navy</span>");
    expect(parts[0]).toContain("<span>Width: 58 in</span>");
    expect(parts[0]).toContain("height:7.5mm");

    // Roll 2: only shade present
    expect(parts[1]).not.toContain("Lot:");
    expect(parts[1]).toContain("<span>Shade: Sky</span>");
    expect(parts[1]).not.toContain("Width:");
    expect(parts[1]).toContain("height:7.5mm");

    // Roll 3: none present
    expect(parts[2]).not.toContain("class=\"specs\"");
    expect(parts[2]).not.toContain("Lot:");
    expect(parts[2]).not.toContain("Shade:");
    expect(parts[2]).not.toContain("Width:");
    expect(parts[2]).toContain("height:7.5mm");
  });

  it("QA1-D13: switching from Fabric rolls to Garments & items previews only visible garment selections", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") {
        return Promise.resolve({
          data: {
            cost_code_letters: "",
            variants: {
              "201": { print_name: null, short_name: null, brand: null, last_cost: 250, design_no: null, supplier_code: null },
              "202": { print_name: null, short_name: null, brand: null, last_cost: 250, design_no: null, supplier_code: null },
            },
          },
        });
      }
      if (path === "/rolls") {
        return Promise.resolve({
          data: [
            {
              id: 1, roll_no: "RL-00001", barcode: "RL-00001", variant_id: 10, fabric_name: "White Shirting",
              variant_sku: "FAB-1", lot_no: "RL-00001", supplier_lot: null, metres_received: 50, metres_left: 50,
              width_in: 58, shade: "White", location_name: "Main Warehouse",
            },
          ],
          meta: { total: 1, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      if (path === "/labels/variants") {
        return Promise.resolve({
          data: [
            {
              variant_id: 201, variant_sku: "GP-SHRT-26", item_id: 20, item_sku: "GP-SHRT", item_name: "Green Park Shirt",
              item_type: "garment", uom: "pc", size: "26", colour: null, tier: null, barcode: "RV201",
              school_id: 1, school_name: "Green Park", label: "Green Park Shirt · 26",
              price: 400, on_hand: 10, preparation: 0, stock_to_label: 10,
            },
            {
              variant_id: 202, variant_sku: "GP-SHRT-30", item_id: 20, item_sku: "GP-SHRT", item_name: "Green Park Shirt",
              item_type: "garment", uom: "pc", size: "30", colour: null, tier: null, barcode: "RV202",
              school_id: 1, school_name: "Green Park", label: "Green Park Shirt · 30",
              price: 400, on_hand: 10, preparation: 0, stock_to_label: 10,
            },
          ],
          pagination: { total: 2, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [], meta: {} });
    });

    render(
      <MemoryRouter initialEntries={["/inventory/labels?tab=rolls"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
            <Routes>
              <Route path="/inventory/labels" element={<Labels />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await screen.findByText("White Shirting");
    fireEvent.click(screen.getByRole("button", { name: /Pick shown/i }));

    // Switch to Garments sub-mode; hidden roll selection must NOT be shown in the slim print bar.
    fireEvent.click(screen.getByRole("radio", { name: /^Garments$/i }));
    await screen.findByText("RV201");
    expect(screen.queryByRole("region", { name: "Picked labels" })).not.toBeInTheDocument();

    // Tick both garment sizes and set row copies = 3 each -> exactly 6 labels (no hidden top multiplier!).
    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    const copyInputs = screen.getAllByRole("textbox", { name: "Copies" });
    fireEvent.change(copyInputs[0], { target: { value: "3" } });
    fireEvent.blur(copyInputs[0]);
    fireEvent.change(copyInputs[1], { target: { value: "3" } });
    fireEvent.blur(copyInputs[1]);
    expect(screen.getByRole("region", { name: "Picked labels" })).toHaveTextContent("6 labels picked");
    fireEvent.click(screen.getByRole("button", { name: /Preview & print/i }));

    await waitFor(() => {
      expect(screen.getByText(/6 labels on/i)).toBeInTheDocument();
    });
    const iframe = screen.getByTitle("Print preview") as HTMLIFrameElement;
    const parts = (iframe.getAttribute("srcdoc") ?? "").split("<div class=\"lb\">").slice(1);
    expect(parts).toHaveLength(6);
    // No Copies per piece control on Garments preview; no confirmAction when barcodes already exist.
    expect(screen.queryByLabelText("Copies per piece")).not.toBeInTheDocument();
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it("BC-5: renders 4 top tabs, handles legacy tab links including ?tab=codes redirect, and stacks job lines on mobile", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/stock/preparation") return Promise.resolve({ data: { waiting: [], total: 0 } });
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 50, total_pages: 1 } });
    });

    const authValue = {
      ...defaultAuthValue,
      isAuthenticated: true,
      user: { ...scopeUser, permissions: [...perms] },
      permissions: [...perms],
      can: (req: Parameters<typeof hasPermission>[1]) => hasPermission(perms, req),
    };

    // 1. 4 top tabs + legacy ?tab=pieces opens Piece codes mode inside Print.
    const r1 = render(
      <MemoryRouter initialEntries={["/inventory/labels?tab=pieces"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={authValue}>
          <ScopeProvider>
            <Routes>
              <Route path="/inventory/labels" element={<Labels />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    const tabs = screen.getAllByRole("tab").map((el) => el.textContent?.trim());
    expect(tabs).toEqual(["Print", "Print queue", "Bundle tags", "Print log"]);
    expect(screen.getByRole("radio", { name: "Piece codes" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("region", { name: "Picked labels" })).not.toBeInTheDocument();
    r1.unmount();

    // 2. Legacy ?tab=codes redirects to /inventory/items.
    const r2 = render(
      <MemoryRouter initialEntries={["/inventory/labels?tab=codes"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={authValue}>
          <ScopeProvider>
            <Routes>
              <Route path="/inventory/labels" element={<Labels />} />
              <Route path="/inventory/items" element={<div>Items page reached</div>} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Items page reached")).toBeInTheDocument();
    r2.unmount();

    // 3. Label job form line row stacks on phones (grid-cols-1 + sm:grid-cols-[1fr_9rem_2rem]).
    render(
      <MemoryRouter initialEntries={["/inventory/labels/jobs/new"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={authValue}>
          <ScopeProvider>
            <NewJobDialog onClose={() => {}} onDone={() => {}} />
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    const removeBtn = await screen.findByRole("button", { name: "Remove" });
    const row = removeBtn.closest(".grid");
    expect(row).toHaveClass("grid-cols-1", "sm:grid-cols-[1fr_9rem_2rem]");
  });

  it("BC-12: Clear asks 'Clear the picked labels?' with 'Clear' button and keeps 4 tabs on one row on 390px phone with picked badge", async () => {
    vi.mocked(confirmAction).mockClear();
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/piece-barcodes/label-meta") return Promise.resolve({ data: { cost_code_enabled: false, variants: {} } });
      if (path === "/labels/variants") {
        return Promise.resolve({
          data: [
            {
              variant_id: 201, variant_sku: "GP-SHRT-26", item_id: 20, item_sku: "GP-SHRT", item_name: "Green Park Shirt",
              item_type: "garment", uom: "pc", size: "26", colour: null, tier: null, barcode: "RV201",
              school_id: 1, school_name: "Green Park", label: "Green Park Shirt · 26",
              price: 400, on_hand: 10, preparation: 0, stock_to_label: 10,
            },
          ],
          pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 50, total_pages: 1 } });
    });

    render(
      <MemoryRouter initialEntries={["/inventory/labels?tab=print&mode=garments"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
            <Routes>
              <Route path="/inventory/labels" element={<Labels />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await screen.findByText("RV201");
    expect(screen.getByText("1 item to label")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: /Label Green Park Shirt/i }));
    expect(screen.getByRole("region", { name: "Picked labels" })).toHaveTextContent("1 label picked");

    // Picked-count badge appears on Print tab, and wrapper enforces single-row non-wrapping layout on phones.
    const tablist = screen.getByRole("tablist", { name: "Barcode label sections" });
    expect(tablist.querySelector("[data-list-tab-count]")).toHaveTextContent("1");
    const stripWrapper = tablist.closest("[data-list-tabs]")?.parentElement;
    expect(stripWrapper).toHaveClass(
      "max-sm:[&_[role=tablist]]:!flex-nowrap",
      "max-sm:[&_[role=tab]]:!px-2",
      "max-sm:[&_[role=tab]]:whitespace-nowrap",
    );

    // Clear opens the "Clear the picked labels?" / "Clear" confirmation and clears selection.
    fireEvent.click(screen.getByRole("button", { name: /^Clear$/i }));
    await waitFor(() => {
      expect(confirmAction).toHaveBeenCalledWith(expect.objectContaining({
        title: "Clear the picked labels?",
        confirmLabel: "Clear",
      }));
    });
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Picked labels" })).not.toBeInTheDocument();
    });
  });
});
