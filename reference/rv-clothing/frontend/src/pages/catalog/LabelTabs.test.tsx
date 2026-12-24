import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { scopeLocations, scopeSchools } from "@/test/scopeFixtures";
import { GarmentTab, PieceTab, RollTab, SetTab, type Basket } from "./LabelTabs";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get }, listFetcher: (path: string) => (params: unknown) => get(path, params) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({
  locations: scopeLocations, stockLocations: scopeLocations, schools: scopeSchools, loading: false,
}) }));

function Tab({ mode, initialUrl = "/" }: { mode: "garment" | "piece"; initialUrl?: string }) {
  const [basket, setBasket] = useState<Basket>({});
  const Content = mode === "garment" ? GarmentTab : PieceTab;
  return <MemoryRouter initialEntries={[initialUrl]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Content basket={basket} setBasket={setBasket} />
    <output aria-label="Basket copies">{Object.values(basket).reduce((sum, row) => sum + row.copies, 0)}</output>
  </MemoryRouter>;
}

it("includes waiting preparation in Copies = stock and can filter to waiting items", async () => {
  get.mockImplementation((path: string) => Promise.resolve(path === "/labels/variants" ? { data: [{
    variant_id: 17, variant_sku: "SHIRT-17", item_name: "School shirt", item_type: "garment", label: "School shirt", size: "24", uom: "pc", on_hand: 2, preparation: 5, stock_to_label: 7,
  }] } : { data: { variants: { "17": {} } } }));
  render(<Tab mode="garment" />);

  expect(await screen.findByText("+5 pcs to label")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch", { name: "Copies = stock" }));
  fireEvent.click(screen.getByRole("button", { name: /Pick shown/ }));
  expect(screen.getByRole("status", { name: "Basket copies" })).toHaveTextContent("7");
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  fireEvent.click(screen.getByRole("switch", { name: /Waiting in preparation/ }));
  await waitFor(() => expect(get).toHaveBeenCalledWith("/labels/variants", expect.objectContaining({ to_label: "1" })));
});

it("renders historical piece origin and sends both origin and unprinted filters", async () => {
  get.mockResolvedValue({ data: [{ id: 9, code: "PC-9", variant_sku: "SHIRT-17", item_name: "School shirt", status: "in_stock", grn_no: "GRN-27", location_name: "Shop", origin_location_name: "Warehouse", created_at: "2026-11-19", printed_at: null }] });
  render(<Tab mode="piece" />);

  expect(await screen.findByText("Origin: Warehouse")).toBeInTheDocument();
  expect(screen.getByText("GRN-27")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  fireEvent.click(screen.getByRole("radio", { name: /^GRN$/ }));
  fireEvent.click(screen.getByRole("switch", { name: "Unprinted only" }));
  await waitFor(() => expect(get).toHaveBeenCalledWith("/piece-barcodes", expect.objectContaining({ origin: "grn", unprinted: "1" })));
});

it("gives a five-digit barcode count room for the number, unit and arrows", async () => {
  get.mockImplementation((path: string) => Promise.resolve(path === "/labels/variants" ? { data: [{
    variant_id: 18, variant_sku: "SHIRT-18", item_name: "School shirt", item_type: "garment", label: "School shirt", size: "24", uom: "pc", on_hand: 12345,
  }] } : { data: { variants: { "18": {} } } }));
  render(<Tab mode="garment" />);

  await screen.findByText("School shirt");
  fireEvent.click(screen.getByRole("switch", { name: "Copies = stock" }));
  fireEvent.click(screen.getByRole("button", { name: /Pick shown/ }));
  const copies = screen.getByRole("textbox", { name: "Copies" });
  expect(copies).toHaveValue("12345");
  expect(copies.closest('[data-kind="stepper"]')?.parentElement).toHaveClass("w-32");
  fireEvent.click(screen.getByRole("switch", { name: "Copies = stock" }));
  fireEvent.change(copies, { target: { value: "12340" } });
  fireEvent.blur(copies);
  expect(copies).toHaveValue("12340");
});

it("shows the exact Work Card receipt from a label link and can clear its source", async () => {
  get.mockResolvedValue({ data: [] });
  render(<Tab mode="piece" initialUrl="/inventory/labels?tab=pieces&wo_id=7&wo_receipt_id=31" />);
  await waitFor(() => expect(get).toHaveBeenLastCalledWith("/piece-barcodes", expect.objectContaining({ wo_id: "7", wo_receipt_id: "31" })));
  fireEvent.click(screen.getByRole("button", { name: "Clear source filter" }));
  await waitFor(() => expect(get).toHaveBeenLastCalledWith("/piece-barcodes", expect.not.objectContaining({ wo_receipt_id: "31" })));
});

it("BC-12: SetTab links package name to /sales/sets/:id and RollTab/SetTab use singular counts for 1", async () => {
  get.mockImplementation((path: string) => {
    if (path === "/bundles") {
      return Promise.resolve({
        data: [{ id: 14, code: "SET-0002", name: "Hostel package — basic", kind: "package", tier: "basic", size: null, school_name: null, barcode: "2500000000027", price: 1500 }],
        pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
      });
    }
    if (path === "/rolls") {
      return Promise.resolve({
        data: [{ id: 5, roll_no: "RL-00005", barcode: "RL-00005", variant_id: 10, fabric_name: "Navy Fabric", variant_sku: "FAB-1", lot_no: "RL-00005", supplier_lot: null, metres_received: 50, metres_left: 42, width_in: 58, shade: "Navy", location_name: "Warehouse" }],
        pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
      });
    }
    return Promise.resolve({ data: [] });
  });

  const r1 = render(
    <MemoryRouter initialEntries={["/inventory/labels?tab=print&mode=sets"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SetTab basket={{}} setBasket={() => {}} />
    </MemoryRouter>,
  );
  const setLink = await screen.findByRole("link", { name: "Hostel package — basic" });
  expect(setLink).toHaveAttribute("href", "/sales/sets/14");
  expect(screen.getByText("1 set or package")).toBeInTheDocument();
  r1.unmount();

  render(
    <MemoryRouter initialEntries={["/inventory/labels?tab=print&mode=rolls"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <RollTab basket={{}} setBasket={() => {}} />
    </MemoryRouter>,
  );
  expect(await screen.findByText("1 roll")).toBeInTheDocument();
});
