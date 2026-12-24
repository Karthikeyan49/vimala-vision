import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { OfferForm, type OfferDetail } from "./Offers";
import PriceRules from "./PriceRules";
import { newOrder, SoForm } from "./SalesOrders";
import { SetDrawer } from "./Sets";

const { get, post, put } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({
  api: { get, post, put },
  listFetcher: (path: string) => (params: unknown) => get(path, params),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ data: {}, loading: false, locations: scopeLocations, stockLocations: scopeLocations, schools: scopeSchools, options: () => [{ value: "school", label: "School" }], label: (_key: string, value: string) => value }),
}));
vi.mock("@/components/erp/Pickers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/erp/Pickers")>();
  return {
    ...actual,
    ItemPicker: ({ onChange }: { onChange: (item: { id: number; name: string; uom: string }) => void }) => <button type="button" onClick={() => onChange({ id: 8, name: "Uniform shirt", uom: "pc" })}>Select uniform shirt</button>,
    VariantPicker: ({ selectedLabel, disabled }: { selectedLabel?: string; disabled?: boolean }) => <button type="button" disabled={disabled}>{selectedLabel ?? "Select SKU"}</button>,
    LocationSelect: ({ onChange }: { onChange: (id: number) => void }) => <button type="button" onClick={() => onChange(1)}>Select warehouse</button>,
  };
});

function Harness({ children, permissions, path = "/sales/prices" }: { children: ReactNode; permissions: PermissionKey[]; path?: string }) {
  const user = { ...scopeUser, permissions };
  return <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user, permissions, isAuthenticated: true, can: (needed) => hasPermission(permissions, needed) }}>
      <ScopeProvider>{children}</ScopeProvider>
    </AuthContext.Provider>
  </MemoryRouter>;
}

afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("Sales order pricing and fulfilment", () => {
  it("adds priced sizes as separate rows and keeps the existing custom fulfilment", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/items/8") return Promise.resolve({ data: {
        item: { name: "Uniform shirt", uom: "pc", is_active: true, customizable: false },
        variants: [{ id: 15, variant_sku: "UNI-28", size: "28", colour: "Blue", is_active: true, available: 80 }, { id: 16, variant_sku: "UNI-30", size: "30", is_active: true, available: 20 }],
        stock: [{ location_id: 1, variant_sku: "UNI-28", available: 5 }],
      } });
      if (path === "/price-rules/preview") return Promise.resolve({ data: { price: { rate: 425, tax_rate: 5, tax_included: true } } });
      if (path === "/sales-orders/options") return Promise.resolve({ data: { freight_tax_rate: 12, patterns: [] } });
      return Promise.resolve({ data: [] });
    });
    post.mockResolvedValue({ data: { id: 21 } });
    function Form() {
      const [form, setForm] = useState(newOrder(1, { party_id: 3, confirm: false, lines: [{ variant_id: 15, label: "Custom shirt", qty: "1", rate: "450", fulfilment: "make", fit_type: "custom" }] }));
      return <SoForm form={form} setForm={(next) => { if (next) setForm(next); }} onDone={vi.fn()} />;
    }
    render(<Harness permissions={["sales.view", "sales.manage"]}><Form /></Harness>);
    fireEvent.click(screen.getByRole("button", { name: "Add garment (all sizes)" }));
    fireEvent.click(screen.getByRole("button", { name: "Select uniform shirt" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Size 28 · Blue" }), { target: { value: "6" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Size 30" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add sizes" }));
    expect(await screen.findByRole("button", { name: "Uniform shirt · 30" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/price-rules/preview", expect.objectContaining({ variant_id: 15, qty: "6", party_id: 3, channel: "school" }));
    expect(screen.getByText("Default (12%)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/sales-orders", expect.objectContaining({ lines: [
      expect.objectContaining({ variant_id: 15, qty: "1", fulfilment: "make", fit_type: "custom" }),
      expect.objectContaining({ variant_id: 15, qty: "6", rate: "425", fulfilment: null }),
      expect.objectContaining({ variant_id: 16, qty: "2", rate: "425" }),
    ] }), expect.any(Object)));
  });

  it("shows the total the saved order will have when the order discount lowers the GST", async () => {
    get.mockImplementation((path: string) => Promise.resolve({ data: path === "/sales-orders/options" ? { freight_tax_rate: 18, garment_gst: { limit: 2500, above: 18 }, patterns: [] } : [] }));
    function Form() {
      const [form, setForm] = useState(newOrder(1, { party_id: 3, lines: [{ variant_id: 15, label: "Blazer", qty: "1", rate: "2600", item_type: "garment", item_tax_rate: 5, tax_rate: 5, tax_included: false }] }));
      return <SoForm form={form} setForm={(next) => { if (next) setForm(next); }} onDone={vi.fn()} />;
    }
    render(<Harness permissions={["sales.view", "sales.manage"]}><Form /></Harness>);
    expect(await screen.findByText("₹3,068.00")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Order discount" }), { target: { value: "118" } });
    expect(await screen.findByText("₹2,625.00")).toBeInTheDocument();
  });

  it("commits the previewed versions and requires a new preview after rate inputs change", async () => {
    const rule = { id: 17, name: "School rate", item_name: "Shirt", channel: "school", version: 3, rate: 10, valid_from: "2026-01-01", is_active: true, is_current: true };
    get.mockImplementation((path) => Promise.resolve({ data: path === "/price-rules" ? [rule] : [], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } }));
    post.mockImplementation((path) => Promise.resolve(path === "/price-rules/bulk-preview"
      ? { data: { rows: [{ id: 17, version: 3, name: "School rate", item: "Shirt", old_rate: 10, new_rate: 11, delta: 1 }] } }
      : { data: { updated: 1 } }));
    render(<Harness permissions={["prices.view", "prices.manage"]}><PriceRules /></Harness>);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select School rate" }));
    fireEvent.click(screen.getByRole("button", { name: "Bulk update (1)" }));
    const update = screen.getByRole("button", { name: "Update rates" });
    const preview = screen.getByRole("button", { name: "Preview changes" });
    fireEvent.change(screen.getByPlaceholderText("New season price list"), { target: { value: "New school year" } });
    expect(update).toBeDisabled();
    fireEvent.click(preview);
    await waitFor(() => expect(update).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Change (%)"), { target: { value: "10" } });
    expect(update).toBeDisabled();
    fireEvent.click(preview);
    await waitFor(() => expect(update).toBeEnabled());
    fireEvent.click(update);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/price-rules/bulk", expect.objectContaining({ ids: [17], percent: 10, versions: { 17: 3 } }), expect.any(Object)));
  }, 30_000);

  it("exposes counter offer channels and keeps a billed offer's item locked", async () => {
    get.mockResolvedValue({ data: [] });
    const offer = {
      id: 6, name: "Billed offer", type: "amount", amount: 10, locked: true, channels: ["retail", "online"],
      starts_on: "2026-01-01", items: [{ id: 2, role: "buy", variant_id: 15, variant_label: "Uniform shirt · 28" }],
    } as OfferDetail;
    render(<Harness permissions={["offers.manage"]}><OfferForm init={offer} onClose={vi.fn()} onDone={vi.fn()} /></Harness>);
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    expect(await screen.findByRole("checkbox", { name: "Shops" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Stalls" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "School counters" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /online/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Uniform shirt · 28" })).toBeDisabled();
  });

  it("reads package component availability before enabling assembly", async () => {
    get.mockImplementation((path) => Promise.resolve({ data: path === "/bundles/5" ? {
      id: 5, name: "Hostel pack", price: 200, kind: "package", is_active: true, stocked: true, parts_value: 250, parts: [], stock: [], builds: [],
    } : { location_id: 1, max_assemble: 2, max_unpack: 0, estimated_unit_cost: 100, parts: [{ variant_id: 15, label: "Hostel towel", uom: "pc", available: 4, qty_per_package: 2 }] } }));
    render(<Harness permissions={["prices.view", "packages.build"]}><SetDrawer id={5} onClose={vi.fn()} onEdit={vi.fn()} /></Harness>);
    fireEvent.click(await screen.findByRole("button", { name: "Assemble / unpack" }));
    expect(screen.getByRole("button", { name: "Assemble" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Select warehouse" }));
    expect(await screen.findByText("Hostel towel")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/bundles/5/availability", { location_id: 1 });
    expect(screen.getByRole("button", { name: "Assemble" })).toBeEnabled();
    fireEvent.change(screen.getByRole("textbox", { name: /^Packages/ }), { target: { value: "3" } });
    expect(screen.getByRole("button", { name: "Assemble" })).toBeDisabled();
  });

  it("explains why a package with piece codes cannot be built or unpacked", async () => {
    get.mockImplementation((path) => Promise.resolve({ data: path === "/bundles/5" ? {
      id: 5, name: "Hostel pack", price: 200, kind: "package", is_active: true, stocked: true, parts_value: 250, parts: [], stock: [], builds: [],
    } : { location_id: 1, max_assemble: 0, max_unpack: 0, build_block: "Shirt uses individual barcodes. This package cannot be assembled or unpacked.", parts: [] } }));
    render(<Harness permissions={["prices.view", "packages.build"]}><SetDrawer id={5} onClose={vi.fn()} onEdit={vi.fn()} /></Harness>);
    fireEvent.click(await screen.findByRole("button", { name: "Assemble / unpack" }));
    fireEvent.click(screen.getByRole("button", { name: "Select warehouse" }));
    expect(await screen.findByText(/uses individual barcodes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Assemble" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Unpack" }));
    expect(screen.getByRole("button", { name: "Unpack" })).toBeDisabled();
  });
});
