import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import type { PosCatalog, PosDevice } from "@/lib/pos/store";
import { BillScreen } from "./billing/BillScreen";
import { entry, total } from "./posTestUtils";

const apiGet = vi.fn();
const apiPost = vi.fn();
const mockConfirm = vi.fn();
const toastError = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
  },
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: (...a: unknown[]) => mockConfirm(...a),
}));

vi.mock("./ShiftBar", () => ({ ShiftBar: () => null }));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: (...a: unknown[]) => toastError(...a),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const device: PosDevice = {
  id: 1,
  device_code: "KS1",
  name: "Counter 1",
  location_id: 2,
  location_name: "Karur Shop",
  location_type: "shop",
  receipt_prefix: "KS1",
  printer_type: "thermal_80",
  printer_name: null,
  offline_policy: "allow_review",
  last_receipt_no: "KS1-000021",
};

const manualCatalog: PosCatalog = {
  device,
  channel: "shop",
  items: [
    // Multi-size shirt (general, 3 sizes)
    {
      id: 201,
      variant_sku: "SHIRT-24",
      size: "24",
      colour: "White",
      tier: null,
      barcode: "SHIRT-24",
      item_id: 20,
      sku: "SHIRT",
      name: "White Uniform Shirt",
      item_type: "garment",
      uom: "pc",
      category: "Shirt",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "White Uniform Shirt · 24",
      available: 6,
      rate: 320,
      price_rule_id: 1,
      tax_included: true,
      discount_cap: null,
    },
    {
      id: 202,
      variant_sku: "SHIRT-28",
      size: "28",
      colour: "White",
      tier: null,
      barcode: "SHIRT-28",
      item_id: 20,
      sku: "SHIRT",
      name: "White Uniform Shirt",
      item_type: "garment",
      uom: "pc",
      category: "Shirt",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "White Uniform Shirt · 28",
      available: 4,
      rate: 360,
      price_rule_id: 2,
      tax_included: true,
      discount_cap: null,
    },
    {
      id: 203,
      variant_sku: "SHIRT-32",
      size: "32",
      colour: "White",
      tier: null,
      barcode: "SHIRT-32",
      item_id: 20,
      sku: "SHIRT",
      name: "White Uniform Shirt",
      item_type: "garment",
      uom: "pc",
      category: "Shirt",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "White Uniform Shirt · 32",
      available: 0,
      rate: 400,
      price_rule_id: 3,
      tax_included: true,
      discount_cap: null,
    },
    // Single-variant garment for School 1
    {
      id: 204,
      variant_sku: "PANT-GP",
      size: "28",
      colour: "Navy",
      tier: null,
      barcode: "PANT-GP",
      item_id: 21,
      sku: "PANT-GP",
      name: "Green Park Pant",
      item_type: "garment",
      uom: "pc",
      category: "Pant",
      school_id: 1,
      tax_rate: 5,
      stock_tracked: true,
      label: "Green Park Pant · 28",
      available: 8,
      rate: 450,
      price_rule_id: 4,
      tax_included: true,
      discount_cap: null,
    },
    // Another school's item (School 2)
    {
      id: 205,
      variant_sku: "SKIRT-SV",
      size: "26",
      colour: "Grey",
      tier: null,
      barcode: "SKIRT-SV",
      item_id: 22,
      sku: "SKIRT-SV",
      name: "Sun Valley Skirt",
      item_type: "garment",
      uom: "pc",
      category: "Skirt",
      school_id: 2,
      tax_rate: 5,
      stock_tracked: true,
      label: "Sun Valley Skirt · 26",
      available: 5,
      rate: 410,
      price_rule_id: 5,
      tax_included: true,
      discount_cap: null,
    },
    // Fabric by the metre
    {
      id: 206,
      variant_sku: "FAB-WHT",
      size: null,
      colour: "White",
      tier: null,
      barcode: null,
      item_id: 23,
      sku: "FAB-WHT",
      name: "Cotton Shirting Fabric",
      item_type: "fabric",
      uom: "m",
      category: "Shirting",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "Cotton Shirting Fabric",
      available: 25,
      rate: 180,
      price_rule_id: 6,
      tax_included: true,
      discount_cap: null,
    },
    // Hostel essential (no barcode)
    {
      id: 207,
      variant_sku: "TOWEL-01",
      size: null,
      colour: null,
      tier: null,
      barcode: null,
      item_id: 24,
      sku: "TOWEL",
      name: "Bath Towel",
      item_type: "essential",
      uom: "pc",
      category: "Hostel",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "Bath Towel",
      available: 0,
      rate: 220,
      price_rule_id: 7,
      tax_included: true,
      discount_cap: null,
    },
    // Unpriced item (0 rate, empty price_breaks)
    {
      id: 208,
      variant_sku: "BELT-NOPRICE",
      size: null,
      colour: null,
      tier: null,
      barcode: "BELT-NP",
      item_id: 25,
      sku: "BELT-NP",
      name: "Unpriced School Belt",
      item_type: "garment",
      uom: "pc",
      category: "Belt",
      school_id: null,
      tax_rate: 5,
      stock_tracked: true,
      label: "Unpriced School Belt",
      available: 12,
      rate: 0,
      price_breaks: [],
      price_rule_id: null,
      tax_included: true,
      discount_cap: null,
    },
  ],
  bundles: [
    {
      id: 50,
      code: "GP-SET",
      name: "Green Park Full Set",
      kind: "set",
      tier: null,
      school_id: 1,
      size: null,
      barcode: "GP-SET",
      price: 750,
      available: 7,
      parts: [
        { variant_id: 201, qty: 1 },
        { variant_id: 204, qty: 1 },
      ],
    },
  ],
  schools: [
    { id: 1, name: "Green Park", group_id: null },
    { id: 2, name: "Sun Valley", group_id: null },
  ],
  piece_barcodes: [],
  policy: {
    allow_split_tender: true,
    offline_policy: "allow_review",
    can_discount: true,
    can_void: true,
    can_return: true,
    can_collect_advance: true,
    require_open_shift: false,
  },
  business: { name: "RV Clothing", address: null, phone: null, gstin: null, footer: null },
  generated_at: "2026-12-05T10:00:00Z",
};

function renderBill(catalog: PosCatalog = manualCatalog, dev: PosDevice = device) {
  const permissions: PermissionKey[] = ["pos.use", "pos.discount", "advances.collect"];
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          user: {
            user_id: 1,
            name: "QA Owner",
            email: "qa.owner@test.local",
            phone: null,
            role: "owner",
            role_label: "Owner",
            all_locations: true,
            locations: [],
            pos_allowed: true,
            approver_level: 1,
            permissions,
          },
          permissions,
          can: (p) => (Array.isArray(p) ? p.some((k) => hasPermission(permissions, k)) : hasPermission(permissions, p)),
        }}
      >
        <BillScreen device={dev} catalog={catalog} cashier="QA Owner" online onCatalog={vi.fn()} onQueued={vi.fn()} />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

const line = (name: RegExp) => screen.findByRole("listitem", { name });
const getLine = (name: RegExp) => screen.getByRole("listitem", { name });
const queryLine = (name: RegExp) => screen.queryByRole("listitem", { name });
const count = (of: HTMLElement) => (within(of).getByLabelText(/^Quantity of/) as HTMLInputElement).value;

describe("the tiles of the counter", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    apiGet.mockReset();
    apiPost.mockReset();
    mockConfirm.mockReset();
    toastError.mockReset();
    mockConfirm.mockResolvedValue(true);
  });

  afterEach(cleanup);

  it("switches to the tiles, keeps them per counter, and Alt+G brings the sheet back", () => {
    const first = renderBill();
    expect(screen.queryByLabelText("Manual item picker")).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Items on this bill" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tiles" }));
    expect(screen.getByLabelText("Manual item picker")).toBeInTheDocument();
    expect(screen.getByText("Tap an item to add it")).toBeInTheDocument();
    expect(localStorage.getItem(`rv_pos_mode_${device.id}`)).toBe("manual");

    // The same counter opens with its tiles again.
    first.unmount();
    renderBill();
    expect(screen.getByLabelText("Manual item picker")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "g", altKey: true });
    expect(screen.queryByLabelText("Manual item picker")).not.toBeInTheDocument();
    expect(localStorage.getItem(`rv_pos_mode_${device.id}`)).toBe("scanner");
  });

  it("filters cards by type chips, school choice, and scan box search", () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    renderBill({ ...manualCatalog, stall_school_id: 1 });

    const picker = screen.getByLabelText("Manual item picker");

    // School 1 is active: School 2's skirt is hidden, and its empty "Skirt" chip is hidden too.
    expect(within(picker).getByText("Green Park Pant")).toBeInTheDocument();
    expect(within(picker).getByText("Green Park Full Set")).toBeInTheDocument();
    expect(within(picker).queryByText("Sun Valley Skirt")).not.toBeInTheDocument();
    expect(within(picker).queryByRole("radio", { name: "Skirt" })).not.toBeInTheDocument();

    // Type chips filter cards.
    fireEvent.click(within(picker).getByRole("radio", { name: "Shirt" }));
    expect(within(picker).getByText("White Uniform Shirt")).toBeInTheDocument();
    expect(within(picker).queryByText("Green Park Pant")).not.toBeInTheDocument();
    expect(within(picker).queryByText("Cotton Shirting Fabric")).not.toBeInTheDocument();

    fireEvent.click(within(picker).getByRole("radio", { name: "Sets & packages" }));
    expect(within(picker).getByText("Green Park Full Set")).toBeInTheDocument();
    expect(within(picker).getByText("7 can be made")).toBeInTheDocument();
    expect(within(picker).queryByText("White Uniform Shirt")).not.toBeInTheDocument();

    fireEvent.click(within(picker).getByRole("radio", { name: "Fabric" }));
    expect(within(picker).getByText("Cotton Shirting Fabric")).toBeInTheDocument();
    expect(within(picker).queryByText("Bath Towel")).not.toBeInTheDocument();

    fireEvent.click(within(picker).getByRole("radio", { name: "Hostel items" }));
    expect(within(picker).getByText("Bath Towel")).toBeInTheDocument();
    expect(within(picker).getByText("0 here")).toBeInTheDocument();
    expect(within(picker).queryByText("White Uniform Shirt")).not.toBeInTheDocument();

    // Switch back to All and filter with scan box text.
    fireEvent.click(within(picker).getByRole("radio", { name: "All" }));
    const scanBox = screen.getByLabelText("Barcode or item");
    fireEvent.change(scanBox, { target: { value: "towel" } });
    expect(within(picker).getByText("Bath Towel")).toBeInTheDocument();
    expect(within(picker).queryByText("White Uniform Shirt")).not.toBeInTheDocument();

    fireEvent.change(scanBox, { target: { value: "zzzz-no-such-item" } });
    expect(within(picker).getByText("No items match")).toBeInTheDocument();
  });

  it("opens size picker on multi-size card tap, shows stock per size, and adds chosen size with right price", async () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    renderBill({ ...manualCatalog, stall_school_id: 1 });

    const picker = screen.getByLabelText("Manual item picker");
    const shirtCard = within(picker).getByRole("button", { name: /White Uniform Shirt/i });
    expect(shirtCard).toHaveTextContent("24–32 · 3 sizes");
    expect(shirtCard).toHaveTextContent("10 pcs here");

    fireEvent.click(shirtCard);

    // SizePickDialog opens with size buttons showing stock.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("6 pcs here")).toBeInTheDocument();
    expect(within(dialog).getByText("4 pcs here")).toBeInTheDocument();
    expect(within(dialog).getByText("0 here")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /28/ }));

    const row = await line(/White Uniform Shirt · 28/);
    expect(row).toHaveTextContent("₹360.00");
    expect(within(picker).getByRole("button", { name: /White Uniform Shirt/i })).toHaveTextContent("on bill: 1");
  });

  it("adds single-variant card at once, adds set row on set tap, opens metres dialog for fabric, and disables unpriced cards", async () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    renderBill({ ...manualCatalog, stall_school_id: 1 });

    const picker = screen.getByLabelText("Manual item picker");

    // Unpriced card is disabled with reason tooltip.
    const beltCard = within(picker).getByRole("button", { name: /Unpriced School Belt/i });
    expect(beltCard).toBeDisabled();
    expect(beltCard).toHaveTextContent("No price");
    expect(beltCard).toHaveAttribute("title", expect.stringMatching(/no price/i));

    // Single-variant garment added at once.
    fireEvent.click(within(picker).getByRole("button", { name: /Green Park Pant/i }));
    const pantRow = await line(/Green Park Pant/);
    expect(pantRow).toHaveTextContent("₹450.00");

    // Set card adds set row.
    fireEvent.click(within(picker).getByRole("button", { name: /Green Park Full Set/i }));
    const setRow = await line(/Green Park Full Set/);
    expect(setRow).toHaveTextContent("₹750.00");

    // Fabric card opens MetresDialog.
    fireEvent.click(within(picker).getByRole("button", { name: /Cotton Shirting Fabric/i }));
    const metresDialog = await screen.findByRole("dialog");
    expect(within(metresDialog).getByText(/Cut Cotton Shirting Fabric/i)).toBeInTheDocument();
    fireEvent.click(within(metresDialog).getByRole("button", { name: "1.5 m" }));
    fireEvent.click(within(metresDialog).getByRole("button", { name: /Add 1\.5 m/i }));

    const fabRow = await line(/Cotton Shirting Fabric/);
    expect(count(fabRow)).toBe("1.5");
  });

  it("changes bill quantities with +/− buttons in Manual mode, steps fabric by 0.5 m, removes at 1, and hides buttons in Scanner mode", async () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    renderBill({ ...manualCatalog, stall_school_id: 1 });

    const picker = screen.getByLabelText("Manual item picker");

    // Add single-variant garment and test + then − twice (removes at 1).
    fireEvent.click(within(picker).getByRole("button", { name: /Green Park Pant/i }));
    const morePant = await screen.findByRole("button", { name: "More Green Park Pant · 28" });
    const lessPant = screen.getByRole("button", { name: "Less Green Park Pant · 28" });

    fireEvent.click(morePant);
    expect(count(getLine(/Green Park Pant/))).toBe("2");
    expect(getLine(/Green Park Pant/)).toHaveTextContent("₹900.00");

    fireEvent.click(lessPant);
    expect(count(getLine(/Green Park Pant/))).toBe("1");

    fireEvent.click(lessPant);
    expect(queryLine(/Green Park Pant/)).not.toBeInTheDocument();

    // Add set and test + then − twice (removes at 1).
    fireEvent.click(within(picker).getByRole("button", { name: /Green Park Full Set/i }));
    const moreSet = await screen.findByRole("button", { name: "More Green Park Full Set" });
    const lessSet = screen.getByRole("button", { name: "Less Green Park Full Set" });
    fireEvent.click(moreSet);
    expect(getLine(/Green Park Full Set/)).toHaveTextContent("₹1,500.00");
    fireEvent.click(lessSet);
    expect(getLine(/Green Park Full Set/)).toHaveTextContent("₹750.00");
    fireEvent.click(lessSet);
    expect(queryLine(/Green Park Full Set/)).not.toBeInTheDocument();

    // Add fabric and verify +/− steps by 0.5 m.
    fireEvent.click(within(picker).getByRole("button", { name: /Cotton Shirting Fabric/i }));
    const metresDialog = await screen.findByRole("dialog");
    fireEvent.click(within(metresDialog).getByRole("button", { name: /Add 1 m/i }));

    const moreFab = await screen.findByRole("button", { name: "More Cotton Shirting Fabric" });
    const lessFab = screen.getByRole("button", { name: "Less Cotton Shirting Fabric" });
    fireEvent.click(moreFab);
    expect(count(getLine(/Cotton Shirting Fabric/))).toBe("1.5");
    fireEvent.click(lessFab);
    expect(count(getLine(/Cotton Shirting Fabric/))).toBe("1");

    // Switching to Scanner mode removes the touch +/− buttons from the bill.
    fireEvent.click(screen.getByRole("button", { name: "Sheet" }));
    expect(screen.queryByRole("button", { name: "More Cotton Shirting Fabric" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Less Cotton Shirting Fabric" })).not.toBeInTheDocument();
  });

  it("never takes the keyboard to the search box with the tiles, always to the empty line on the sheet", async () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    const manual = renderBill({ ...manualCatalog, stall_school_id: 1 });
    const tile = within(screen.getByLabelText("Manual item picker")).getByRole("button", { name: /Green Park Pant/i });
    tile.focus();
    fireEvent.click(tile);
    await line(/Green Park Pant/);
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(entry()).not.toHaveFocus();
    manual.unmount(); localStorage.clear();

    renderBill({ ...manualCatalog, stall_school_id: 1 });
    await waitFor(() => expect(entry()).toHaveFocus());
    screen.getByRole("button", { name: "New bill" }).focus();
    fireEvent.change(entry(), { target: { value: "PANT-GP" } });
    fireEvent.keyDown(entry(), { key: "Enter" });
    await waitFor(() => expect(entry()).toHaveFocus());
    expect(entry()).toHaveAccessibleName("Item name, line 2");
  });

  it("takes 3* before a tap, and on a phone shows the bill as cards with one pair of + and − each", async () => {
    localStorage.setItem(`rv_pos_mode_${device.id}`, "manual");
    const wide = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });

    try {
      renderBill({ ...manualCatalog, stall_school_id: 1 });
      const scanBox = screen.getByLabelText("Barcode or item");
      fireEvent.change(scanBox, { target: { value: "3*" } });
      fireEvent.click(within(screen.getByLabelText("Manual item picker")).getByRole("button", { name: /Green Park Pant/i }));

      const row = await line(/Green Park Pant/);
      expect(count(row)).toBe("3");
      expect(row).toHaveTextContent("₹1,350.00");

      // Only one pair of +/− buttons in the DOM even at phone width (rendered under item name).
      const moreBtn = screen.getByRole("button", { name: "More Green Park Pant · 28" });
      fireEvent.click(moreBtn);
      expect(count(getLine(/Green Park Pant/))).toBe("4");

      // At the bottom only the payment with its amount and one row; the rest is under More.
      const bar = within(screen.getByRole("toolbar", { name: "Keys" }));
      expect(bar.getAllByRole("button").map((b) => b.textContent)).toEqual(["Customer", "Hold", "More ", "Pay and save ₹1,800.00"]);
      fireEvent.keyDown(bar.getByRole("button", { name: "More for this bill" }), { key: "Enter" });
      expect((await screen.findAllByRole("menuitem")).map((b) => b.textContent)).toEqual(["New bill", "Size", "Discount", "Held", "Last bill", "Return / exchange", "Order for later", "Quick items"]);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: wide });
    }
  });
});
