import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools } from "@/test/scopeFixtures";
import CutPlanner from "./CutPlanner";
import { CutDrawer } from "./Cutting";

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    schools: scopeSchools,
    options: () => [],
  }),
}));

const perms: PermissionKey[] = ["cutting.view", "cutting.manage"];

const standardData = {
  item: { id: 10, sku: "CUT-SHIRT", name: "Shirt Cut Piece", item_type: "cut_kit", uom: "set", school_id: null, kit_fabric_variant_id: 20, kit_metres: 1.5 },
  school_id: null,
  pattern: { id: 1, code: "SH-01", name: "Shirt Pattern" },
  fabric_variant_id: 20,
  fabric_label: "White Poplin",
  sizes: [{ variant_id: 101, size: "28", variant_sku: "CUT-SHIRT-28", bom_id: 1, version_no: 1, school_specific: false, metres_per_pc: 1.5, wastage_pct: 2, slabs: [], fabric_variant_id: 20 }],
  components: [],
};

const planData = {
  mode: "roll",
  standard: standardData,
  missing: [],
  settings: { end_loss: 0, min_usable: 0.5 },
  result: {
    length: 30,
    end_loss: 0,
    usable_length: 30,
    min_usable: 0.5,
    single: [{ key: 101, label: "28", metres_per_set: 1.5, packs: [{ pack_sets: 1, pieces: 20, sets: 20, metres_used: 30, left: 0, left_usable: false, wastage: 0, wastage_pct: 0 }] }],
    mixed: { lines: [{ key: 101, label: "28", sets: 20, metres_per_set: 1.5, metres: 30 }], sets: 20, metres_used: 30, left: 0, left_usable: false, wastage: 0, wastage_pct: 0 },
    balanced: { lines: [{ key: 101, label: "28", sets: 20, metres_per_set: 1.5, metres: 30 }], sets: 20, metres_used: 30, left: 0, left_usable: false, wastage: 0, wastage_pct: 0 },
  },
};

function renderPlanner() {
  return render(
    <MemoryRouter initialEntries={["/production/cutting/new?item=10"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, permissions: perms, can: (p) => hasPermission(perms, p) }}>
        <CutPlanner />
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("CutPlanner cutter field and CutDrawer display (QA2-D2 / K21b)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    Element.prototype.scrollIntoView = vi.fn();
    apiGet.mockImplementation((path: string, params?: Record<string, unknown>) => {
      if (path === "/boms/standard") return Promise.resolve({ data: standardData });
      if (path === "/rolls") return Promise.resolve({ data: [{ id: 5, roll_no: "RL-00010", lot_no: "RL-00010", variant_id: 20, fabric_name: "White Poplin", location_id: 1, location_name: "Karur Warehouse", metres_left: 30 }] });
      if (path === "/staff/options") {
        const q = String(params?.q ?? "").toLowerCase();
        const rows = q.includes("no-such")
          ? []
          : [{ id: 77, name: "Selvam Master", role_title: "Cutter", department: "production" }];
        return Promise.resolve({ data: rows, pagination: { total: rows.length, page: 1, per_page: 30, total_pages: 1 } });
      }
      if (path === "/items") return Promise.resolve({ data: [standardData.item], pagination: { total: 1, page: 1, per_page: 30, total_pages: 1 } });
      if (path === "/patterns") {
        return Promise.resolve({
          data: [
            { id: 1, code: "SH-01", name: "Shirt Pattern" },
            { id: 2, code: "SH-02", name: "Winter Shirt Pattern" },
          ],
          pagination: { total: 2, page: 1, per_page: 30, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [] });
    });
    apiPost.mockImplementation((path: string) => {
      if (path === "/cutting/plan") return Promise.resolve({ data: planData });
      if (path === "/cut-orders") return Promise.resolve({ data: { id: 88, cut_no: "CUT-00088" }, message: "Posted" });
      return Promise.resolve({ data: {} });
    });
  });

  it("provides a validated Cutter staff picker instead of a cutter note, refuses unknown names, and posts cutter_id", async () => {
    renderPlanner();
    fireEvent.click(await screen.findByText("RL-00010"));
    const cutBtns = await screen.findAllByRole("button", { name: "Cut this" });
    fireEvent.click(cutBtns[0]);

    const noteInput = screen.getByLabelText("Note");
    expect(noteInput).toHaveAttribute("placeholder", "Table, batch note…");

    const cutterTrigger = screen.getByRole("combobox", { name: /Cutter/ });
    fireEvent.click(cutterTrigger);
    const search = await screen.findByPlaceholderText("Type to search…");
    fireEvent.change(search, { target: { value: "no-such-cutter" } });
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith("/staff/options", expect.objectContaining({ q: "no-such-cutter" })),
    );
    expect(screen.queryByRole("option", { name: /no-such-cutter/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Selvam Master/ })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "Selvam" } });
    fireEvent.click(await screen.findByRole("option", { name: /Selvam Master/ }));

    fireEvent.click(screen.getByRole("button", { name: "Post cut" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Post cut" }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        "/cut-orders",
        expect.objectContaining({ cutter_id: 77 }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
  });

  it("selects a roll for the plan and adds a second roll to the cut using camera reads", async () => {
    const existingGet = apiGet.getMockImplementation()!;
    apiGet.mockImplementation((path: string, params?: { code?: string }) => {
      if (path !== "/rolls/lookup") return existingGet(path, params);
      const code = params?.code;
      return Promise.resolve({ data: {
        id: code === "RL-00010" ? 5 : 6, roll_no: code, lot_no: code, variant_id: 20,
        fabric_name: "White Poplin", location_id: 1, location_name: "Karur Warehouse", metres_left: 30,
        places: [{ location_id: 1, on_hand: 30 }],
      } });
    });

    renderPlanner();
    await screen.findByLabelText("Scan the roll label");
    readCamera("RL-00010");
    fireEvent.click((await screen.findAllByRole("button", { name: "Cut this" }))[0]);
    await screen.findByPlaceholderText("Add a roll — scan, Enter");
    readCamera("RL-00011");
    expect(await screen.findByRole("row", { name: /RL-00011/ })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith("/rolls/lookup", { code: "RL-00010" });
    expect(apiGet).toHaveBeenCalledWith("/rolls/lookup", { code: "RL-00011" });
  });

  it("shows the recorded cutter on the cut detail view", async () => {
    apiGet.mockResolvedValueOnce({
      data: {
        id: 88, cut_no: "CUT-00088", cut_date: "2026-12-05", location_id: 1, location_name: "Karur Warehouse", location_type: "warehouse",
        school_name: null, output_name: "Shirt Cut Piece", fabric_name: "White Poplin", purpose: "sale", wo_no: null,
        pieces_sets: 20, metres_before: 30, metres_pieces: 30, metres_wastage: 0, metres_remnant: 0, metres_scrapped: 0, metres_used: 30,
        wastage_pct: 0, size_mix: "28 × 20", roll_count: 1, status: "posted", created_by_name: "Owner", plan_mode: "mixed",
        variance_note: null, notes: null, cutter_id: 77, cutter_name: "Selvam Master",
        output_sku: "CUT-SHIRT", fabric_sku: "FAB-1", rolls: [], components: [], parts: [], lines: [],
      },
    });
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, permissions: perms, can: (p) => hasPermission(perms, p) }}>
          <CutDrawer id={88} onClose={() => {}} onChanged={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Selvam Master")).toBeInTheDocument();
  });

  it("threads selected pattern_id to /boms/standard, /cutting/plan, and /cut-orders", async () => {
    renderPlanner();
    fireEvent.click(await screen.findByText("RL-00010"));

    const patternTrigger = screen.getByRole("combobox", { name: /Pattern/ });
    fireEvent.click(patternTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /Winter Shirt Pattern/ }));

    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith("/boms/standard", expect.objectContaining({ output_item_id: 10, pattern_id: 2 }));
    });
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith("/cutting/plan", expect.objectContaining({ output_item_id: 10, pattern_id: 2 }));
    });

    const cutBtns = await screen.findAllByRole("button", { name: "Cut this" });
    fireEvent.click(cutBtns[0]);
    fireEvent.click(screen.getByRole("button", { name: "Post cut" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Post cut" }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        "/cut-orders",
        expect.objectContaining({ pattern_id: 2 }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
  });

  it("filters Work card picker to open cut_pieces work cards when linking a cut to a work card", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/boms/standard") return Promise.resolve({ data: standardData });
      if (path === "/rolls") return Promise.resolve({ data: [{ id: 5, roll_no: "RL-00010", lot_no: "RL-00010", variant_id: 20, fabric_name: "White Poplin", location_id: 1, location_name: "Karur Warehouse", metres_left: 30 }] });
      if (path === "/work-orders") {
        return Promise.resolve({
          data: [
            { id: 301, wo_no: "WO-FAB-1", style_name: "Fabric Card", unit_name: "Unit 1", status: "released", issue_kind: "fabric" },
            { id: 302, wo_no: "WO-CUT-1", style_name: "Cut Sets Card", unit_name: "Unit 1", status: "released", issue_kind: "cut_pieces" },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderPlanner();
    fireEvent.click(await screen.findByText("RL-00010"));
    const cutBtns = await screen.findAllByRole("button", { name: "Cut this" });
    fireEvent.click(cutBtns[0]);

    fireEvent.click(screen.getByRole("radio", { name: "Work card" }));
    const woSelect = await screen.findByRole("combobox", { name: /Work card/ });
    expect(woSelect).toBeInTheDocument();
    fireEvent.click(woSelect);
    expect(await screen.findByRole("option", { name: /WO-CUT-1/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /WO-FAB-1/ })).not.toBeInTheDocument();
  });
});
