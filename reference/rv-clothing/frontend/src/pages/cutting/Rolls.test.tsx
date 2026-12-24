import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordRoute } from "@/components/erp/recordSurface";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { ApiError } from "@/lib/api/errors";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { RollDrawer, RollsPanel } from "./Rolls";

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

vi.mock("@/lib/api/admin", () => ({
  api: { get, put, post: vi.fn() },
  listFetcher: (path: string) => (params: Record<string, string>) => get(path, params),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    locations: scopeLocations,
    stockLocations: scopeLocations,
    posLocations: scopeLocations,
    schools: scopeSchools,
    options: () => [],
    label: (_: string, value: string) => value,
  }),
}));

function wrap(ui: React.ReactNode) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true }}>
        <ScopeProvider>{ui}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Fabric Rolls quality specs and custody states (QA2-D3)", () => {
  it("uses a camera read as the roll list search", async () => {
    get.mockResolvedValue({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } });
    wrap(<RollsPanel embedded />);
    readCamera("RL-00002");
    expect(screen.getByPlaceholderText(/Scan a roll, or search/)).toHaveValue("RL-00002");
    await waitFor(() => expect(get).toHaveBeenCalledWith("/rolls", expect.objectContaining({ search: "RL-00002" })));
  });

  it("shows custody state tabs including In transit and Returned", async () => {
    get.mockResolvedValue({
      data: [],
      pagination: { page: 1, per_page: 25, total: 0, total_pages: 0 },
      summary: {
        counts: { in_stock: 4, in_transit: 1, held: 2, returned_to_supplier: 1, consumed: 3, scrapped: 0, all: 11 },
        metres_in_stock: 200,
      },
    });
    wrap(<RollsPanel embedded />);
    expect(await screen.findByRole("tab", { name: /In transit/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Returned/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /QC hold/i })).toBeInTheDocument();
  });

  it("displays GSM, shrinkage and defect notes and saves updates via PUT /rolls/{id}", async () => {
    get.mockResolvedValue({
      data: {
        id: 2, roll_no: "RL-00002", barcode: "RL-00002", variant_id: 1, lot_no: "RL-00002", supplier_lot: "MILL-2",
        fabric_name: "White Shirting", variant_sku: "FAB-1", colour: "White", metres_received: 50, metres_left: 50,
        metres_held: 0, metres_in_transit: 0, width_in: 58, shade: "A1", gsm: 160, shrinkage_pct: 2.5, defect_notes: "Minor edge mark",
        status: "active", state: "in_stock", location_id: 1, location_name: "Karur WH", home_location_id: 1, home_location_name: "Karur WH",
        created_at: "2026-12-05", cuts: [], movements: [], places: [{ location_id: 1, location_name: "Karur WH", location_type: "warehouse", on_hand: 50 }],
      },
    });
    put.mockResolvedValue({ data: { id: 2 }, message: "Roll specifications saved" });

    wrap(
      <RecordRoute backTo="/inventory/rolls" backLabel="Rolls" code="IN-04">
        <RollDrawer id={2} onClose={() => {}} onCut={() => {}} />
      </RecordRoute>,
    );

    expect(await screen.findByText("160")).toBeInTheDocument();
    expect(screen.getByText("2.5%")).toBeInTheDocument();
    expect(screen.getByText("Minor edge mark")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Edit specs/i }));
    fireEvent.change(screen.getByLabelText("GSM"), { target: { value: "185" } });
    fireEvent.change(screen.getByLabelText("Shrinkage %"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Defect notes"), { target: { value: "Edge shade slight" } });
    fireEvent.click(screen.getByRole("button", { name: "Save specs" }));

    await waitFor(() => {
      expect(put).toHaveBeenCalledWith(
        "/rolls/2",
        expect.objectContaining({ gsm: 185, shrinkage_pct: 3, defect_notes: "Edge shade slight" }),
      );
    });
  });

  it("submits shrinkage over 100% so the backend refusal displays on the field", async () => {
    get.mockResolvedValue({
      data: {
        id: 2, roll_no: "RL-00002", barcode: "RL-00002", variant_id: 1, lot_no: "RL-00002", supplier_lot: null,
        fabric_name: "White Shirting", variant_sku: "FAB-1", colour: "White", metres_received: 50, metres_left: 50,
        metres_held: 0, width_in: null, shade: null, gsm: null, shrinkage_pct: null, defect_notes: null,
        status: "active", state: "in_stock", location_id: 1, location_name: "Karur WH", home_location_id: 1, home_location_name: "Karur WH",
        created_at: "2026-12-05", cuts: [], movements: [], places: [],
      },
    });
    put.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "validation_error",
        message: "Shrinkage must be between 0 and 100",
        errors: { shrinkage_pct: "Shrinkage must be between 0 and 100" },
      }),
    );

    wrap(
      <RecordRoute backTo="/inventory/rolls" backLabel="Rolls" code="IN-04">
        <RollDrawer id={2} onClose={() => {}} onCut={() => {}} />
      </RecordRoute>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Edit specs/i }));
    fireEvent.change(screen.getByLabelText("Shrinkage %"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Save specs" }));

    await waitFor(() => expect(put).toHaveBeenCalledWith("/rolls/2", expect.objectContaining({ shrinkage_pct: 120 })));
    expect((await screen.findAllByText("Shrinkage must be between 0 and 100")).length).toBeGreaterThanOrEqual(1);
  });
});
