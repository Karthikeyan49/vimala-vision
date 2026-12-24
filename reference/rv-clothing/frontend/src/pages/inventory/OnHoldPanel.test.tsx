import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import type { OnHoldRow } from "./OnHoldPanel";

const get = vi.fn();
vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => get(...args) },
  listFetcher: (path: string) => (params: Record<string, string>) => get(path, params),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ data: { locations: scopeLocations, schools: scopeSchools }, locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active), schools: scopeSchools, loading: false }),
}));

import StockOverview from "./StockOverview";

const fullPermissions: PermissionKey[] = ["stock.view", "replenish.view", "purchase.view", "purchase.receive", "sales.view", "sales.return", "production.view"];
const kinds = ["awaiting_qc", "failed_qc", "returns", "seconds", "other"] as const;
const labels = ["Awaiting QC", "Failed QC", "Customer returns", "Seconds", "Other"];
const rows: OnHoldRow[] = kinds.map((kind, i) => ({
  id: `row-${i}`, variant_id: 501 + i, location_id: 1, lot_no: `LOT-${i}`, label: `Held item ${i}`, item_type: "garment", uom: "pc", qty: 12 + i,
  location_name: "Karur Warehouse", kind, kind_label: labels[i], since: "2026-11-16 10:00:00", supplier_name: i < 2 ? "Vendor One" : null,
  receipt_id: i < 2 ? 71 + i : null, source_type: i < 2 ? "goods_receipt" : i === 2 ? "sales_return" : i === 3 ? "work_order" : "opening",
  source_id: 71 + i, source_no: i < 2 ? `GRN-${71 + i}` : i === 2 ? "SR-73" : i === 3 ? "WO-74" : null,
}));

function CurrentUrl() {
  const location = useLocation();
  return <output data-testid="url">{location.pathname}{location.search}</output>;
}

function mount(path = "/inventory/stock?tab=hold", permissions = fullPermissions) {
  return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, permissions }, isAuthenticated: true,
      permissions, can: (req) => hasPermission(permissions, req) }}>
      <ScopeProvider><Routes><Route path="/inventory/stock" element={<StockOverview />} /><Route path="*" element={<div>Target page</div>} /></Routes><CurrentUrl /></ScopeProvider>
    </AuthContext.Provider>
  </MemoryRouter>);
}

async function openActions(label: string) {
  const trigger = await screen.findByRole("button", { name: label });
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.findByRole("menu");
}

describe("Stock Overview On hold", () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset();
    get.mockImplementation((path: string, params: Record<string, string> = {}) => {
      if (path === "/stock/on-hold") {
        const filtered = params.kind && params.kind !== "all" ? rows.filter((r) => r.kind === params.kind) : rows;
        return Promise.resolve({ success: true, data: filtered, pagination: { page: 1, per_page: 25, total: filtered.length, total_pages: 1 },
          summary: { counts: { all: 5, awaiting_qc: 1, failed_qc: 1, returns: 1, seconds: 1, other: 1 }, total: 5 } });
      }
      if (path === "/replenishment") return Promise.resolve({ data: { counts: { low: 2 } } });
      return Promise.resolve({ data: [], summary: { counts: {}, totals: [] } });
    });
  });

  it("renders the Stock tab after Needs replenishing, its warning badge, all kind badges and sortable headings", async () => {
    const { container } = mount();
    const tab = await screen.findByRole("tab", { name: "On hold 5" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    const stockTabs = [...container.querySelectorAll('[data-list-tab-group="Stock"] [role="tab"]')];
    expect(stockTabs.slice(-2).map((t) => t.textContent)).toEqual(["Needs replenishing2", "On hold5"]);
    expect(tab.querySelector("[data-list-tab-count]")).toHaveTextContent("5");
    expect(container.querySelector('[class*="bg-warning/15"]')).toBeInTheDocument();
    for (const label of labels) expect(screen.getByText(label, { selector: "[data-list-status]" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Qty held/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Since/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Since" })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("button", { name: "Qty held" })).toHaveAttribute("aria-sort", "none");
    expect(get).toHaveBeenCalledWith("/stock/on-hold", expect.objectContaining({ sort: "since_date", dir: "desc" }));
    expect(screen.getByRole("link", { name: "GRN-71" })).toHaveAttribute("href", "/purchase/receipts/71");
    expect(screen.getByRole("link", { name: "SR-73" })).toHaveAttribute("href", "/sales/dispatch?tab=returns&q=SR-73");
    expect(screen.getByRole("link", { name: "WO-74" })).toHaveAttribute("href", "/production/work-orders/74");
  });

  it("kind tabs change the server request while preserving the full badge counts", async () => {
    mount();
    await screen.findByText("Held item 0");
    fireEvent.click(screen.getByRole("tab", { name: "Failed QC 1" }));
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("/stock/on-hold", expect.objectContaining({ kind: "failed_qc" })));
    await waitFor(() => expect(screen.queryByText("Held item 0")).not.toBeInTheDocument());
    expect(screen.getByText("Held item 1")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Awaiting QC 1" })).toBeInTheDocument();
    expect(screen.getByTestId("url")).toHaveTextContent("tab=hold&kind=failed_qc");
  });

  it.each([
    [0, "Finish QC", "/purchase/receipts/71"],
    [1, "Return to supplier", "/purchase/returns/new?grn_id=72"],
    [2, "Restock or write off", "/sales/dispatch?tab=returns&q=SR-73"],
    [3, "Open work card", "/production/work-orders/74"],
  ])("opens the right action for kind %s", async (i, action, target) => {
    mount();
    const menu = await openActions(`Actions for Held item ${i} — ${labels[i]}`);
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.click(within(menu).getByRole("menuitem", { name: action }));
    expect(await screen.findByText("Target page")).toBeInTheDocument();
    expect(screen.getByTestId("url").textContent).toBe(target);
  });

  it("hides workflow actions and source links without their target permissions", async () => {
    mount("/inventory/stock?tab=hold", ["stock.view"]);
    await screen.findByText("Held item 0");
    expect(screen.queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /GRN-|SR-|WO-/ })).not.toBeInTheDocument();
    expect(screen.getByText("GRN-71")).toBeInTheDocument();
  });

  it("offers View rolls for held fabric and keeps the existing held-roll link", async () => {
    get.mockImplementation((path: string) => Promise.resolve(path === "/stock/on-hold"
      ? { data: [{ ...rows[0], item_type: "fabric", uom: "m" }], summary: { counts: { all: 1 } } } : { data: [], summary: { counts: {} } }));
    mount("/inventory/stock?tab=hold", ["stock.view"]);
    const menu = await openActions("Actions for Held item 0 — Awaiting QC");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "View rolls" }));
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/inventory/stock?category=fabric&view=rolls&status=held"));
  });

  it("shows the exact empty state with no zero top-level badge", async () => {
    get.mockImplementation(() => Promise.resolve({ data: [], summary: { counts: { all: 0 }, totals: [] } }));
    mount();
    expect(await screen.findByText("Nothing is on hold.")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "On hold" }).querySelector("[data-list-tab-count]")).toBeNull();
  });

  it("links a quarantine quantity to the held item and location, and keeps that context in the request", async () => {
    get.mockImplementation((path: string) => Promise.resolve(path === "/stock" ? { data: [{ id: "501:1", variant_id: 501, location_id: 1,
      variant_sku: "SKU-501", item_name: "Test fabric", item_type: "fabric", uom: "m", location_name: "Karur Warehouse", on_hand: 0, reserved: 0,
      available: 0, in_transit: 0, quarantine: 9, min_qty: null }], summary: { counts: {}, totals: [] } }
      : { data: [], summary: { counts: { all: 0 } } }));
    mount("/inventory/stock", ["stock.view"]);
    const link = await screen.findByRole("link", { name: "9 m" });
    expect(link).toHaveAttribute("href", "/inventory/stock?tab=hold&variant_id=501&location_id=1");
    fireEvent.click(link);
    await waitFor(() => expect(get).toHaveBeenCalledWith("/stock/on-hold", expect.objectContaining({ variant_id: "501", location_id: "1" })));
    expect(await screen.findByText("Nothing is on hold.")).toBeInTheDocument();
  });

  it("does not request held stock or offer its tab without stock.view", async () => {
    mount("/inventory/stock", ["replenish.view"]);
    await waitFor(() => expect(get).toHaveBeenCalledWith("/replenishment", expect.anything()));
    expect(screen.queryByRole("tab", { name: /On hold/ })).not.toBeInTheDocument();
    expect(get.mock.calls.some(([path]) => path === "/stock/on-hold")).toBe(false);
  });

  it("links transfer damage to the transfer and offers disposition to authorized staff", async () => {
    get.mockImplementation((path: string) => Promise.resolve(path === "/stock/on-hold"
      ? { data: [{ ...rows[4], label: "Damaged uniform", kind: "transfer_damage", kind_label: "Damaged in transit", source_type: "stock_transfer", source_id: 84, source_no: "TR-84" }], summary: { counts: { all: 1, transfer_damage: 1 } } }
      : { data: [], summary: { counts: {} } }));
    mount("/inventory/stock?tab=hold&kind=transfer_damage", ["stock.view", "stock.receive"]);
    expect(await screen.findByRole("link", { name: "TR-84" })).toHaveAttribute("href", "/inventory/transfers/84");
    expect(screen.getByRole("tab", { name: "Damaged in transit 1" })).toHaveAttribute("aria-selected", "true");
    const menu = await openActions("Actions for Damaged uniform — Damaged in transit");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Resolve damaged" }));
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/inventory/transfers/84"));
  });
});
