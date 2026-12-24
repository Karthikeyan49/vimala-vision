import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ItemPicker, LocationSelect, StaffSelect, VariantPicker } from "./Pickers";

const apiGet = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: [
      { id: 1, code: "WH1", name: "Karur Warehouse", type: "warehouse", parent_id: null, party_id: null, school_id: null, tracks_stock: true, pos_enabled: false, is_active: true, stall_start: null, stall_end: null },
      { id: 2, code: "SH1", name: "Karur Shop", type: "shop", parent_id: null, party_id: null, school_id: null, tracks_stock: true, pos_enabled: true, is_active: true, stall_start: null, stall_end: null },
      { id: 3, code: "U1", name: "Ravi Unit", type: "unit", parent_id: null, party_id: 77, school_id: null, tracks_stock: true, pos_enabled: false, is_active: true, stall_start: null, stall_end: null },
      { id: 4, code: "U2", name: "Inhouse Unit", type: "unit", parent_id: null, party_id: null, school_id: null, tracks_stock: true, pos_enabled: false, is_active: true, stall_start: null, stall_end: null },
    ],
    schools: [],
    options: () => [],
  }),
}));

describe("Cascading shared pickers", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } });
  });

  it("passes department, location_id and exclude_id to /staff/options", async () => {
    render(
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
        <StaffSelect value={null} onChange={() => {}} department="production" locationId={1} excludeId={9} create={false} />
      </AuthContext.Provider>,
    );
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/staff/options",
        expect.objectContaining({ department: "production", location_id: 1, exclude_id: 9 }),
      ),
    );
  });

  it("passes school_id, include_general and category to /items in ItemPicker", async () => {
    render(
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
        <ItemPicker value={null} onChange={() => {}} schoolId={5} category="Shirts" types={["garment"]} create={false} />
      </AuthContext.Provider>,
    );
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/items",
        expect.objectContaining({ school_id: 5, include_general: "1", category: "Shirts", type: "garment" }),
      ),
    );
  });

  it("passes item_id and category to /variants/search in VariantPicker", async () => {
    render(
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
        <VariantPicker value={null} onChange={() => {}} itemId={12} category="Fabric" create={false} />
      </AuthContext.Provider>,
    );
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/variants/search",
        expect.objectContaining({ item_id: 12, category: "Fabric" }),
      ),
    );
  });

  it("filters LocationSelect by excludeIds and partyId", () => {
    const first = render(
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
        <LocationSelect value={null} onChange={() => {}} types={["warehouse", "shop"]} excludeIds={[1]} create={false} aria-label="Dest" />
      </AuthContext.Provider>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Dest" }));
    expect(screen.queryByText("Karur Warehouse")).not.toBeInTheDocument();
    expect(screen.getByText("Karur Shop")).toBeInTheDocument();
    first.unmount();

    render(
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
        <LocationSelect value={null} onChange={() => {}} types={["unit"]} partyId={77} create={false} aria-label="Unit" />
      </AuthContext.Provider>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Unit" }));
    expect(screen.getByText("Ravi Unit")).toBeInTheDocument();
    expect(screen.queryByText("Inhouse Unit")).not.toBeInTheDocument();
  });
});
