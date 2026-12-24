import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { ApiError } from "@/lib/api/errors";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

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
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/components/erp/Pickers", async () => {
  const actual = await vi.importActual<typeof import("@/components/erp/Pickers")>("@/components/erp/Pickers");
  return {
    ...actual,
    PartyPicker: ({ onChange, role }: { onChange: (p: { id: number; name: string } | null) => void; role?: string }) => (
      <button type="button" onClick={() => onChange({ id: 10, name: "Kaveri Mills" })}>
        {role === "supplier" ? "Pick supplier" : "Pick agent"}
      </button>
    ),
    LocationSelect: ({ onChange }: { onChange: (id: number | null) => void }) => (
      <button type="button" onClick={() => onChange(1)}>
        Pick location
      </button>
    ),
    VariantPicker: ({ onChange, selectedLabel }: { onChange: (v: { id: number; item_id: number; label: string; uom: string; tax_rate: number } | null) => void; selectedLabel?: string }) => (
      <button
        type="button"
        onClick={() => onChange({ id: 501, item_id: 50, label: "Raymond PV Suiting", uom: "m", tax_rate: 5 })}
      >
        {selectedLabel || "Pick fabric"}
      </button>
    ),
  };
});

import { DirectReceiptDialog } from "./GoodsReceipts";
import { ReceiveDialog } from "./ReceiveDialog";
import type { PoForReceipt } from "./receiptHelpers";

const basePerms: readonly PermissionKey[] = ["purchase.view", "purchase.receive"];
const pricingPerms: readonly PermissionKey[] = ["purchase.view", "purchase.receive", "prices.manage"];

function Harness({ children, perms = basePerms }: { children: ReactNode; perms?: readonly PermissionKey[] }) {
  return (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...scopeUser, permissions: [...perms] },
          permissions: [...perms],
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>{children}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

const makeFabricPo = (balance = 700): PoForReceipt => ({
  id: 21,
  po_no: "PO-00021",
  supplier_name: "Kaveri Mills",
  location_id: 1,
  lines: [
    {
      id: 91,
      variant_id: 501,
      item_id: 50,
      item_name: "Raymond PV Suiting",
      size: null,
      variant_sku: "FAB-1",
      uom: "m",
      qty: balance,
      received_qty: 0,
      balance_qty: balance,
      rate: 120,
      tax_rate: 5,
    },
  ],
});

async function chooseQc(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "QC" }));
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

describe("Compact fabric receive line", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/defaults") return Promise.resolve({ data: { default_margin_pct: null, transporters: [] } });
      if (path === "/goods-receipts/variant-info") return Promise.resolve({ data: { item_id: 50, sort_order: 1, mrp: null, default_margin_pct: null, last_purchase: null } });
      if (path === "/purchase-orders/open-lines") return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({ data: { id: 99, grn_no: "GRN-00099" } });
  });

  it("shows the QC split and posts only the pieces still due by default", async () => {
    const po = makeFabricPo(100);
    po.lines = [{
      ...po.lines[0], item_name: "School shirt", item_type: "garment", uom: "pc",
      received_qty: 10, balance_qty: 90, pending_qc_qty: 60, still_due_qty: 30,
    }];
    render(<Harness><ReceiveDialog po={po} onClose={() => {}} onDone={() => {}} /></Harness>);

    expect(screen.getByRole("columnheader", { name: "Awaiting QC" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "10 pcs" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "60 pcs" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "30 pcs" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith(
      "/goods-receipts",
      expect.objectContaining({ lines: [expect.objectContaining({ qty_received: "30", qty_accepted: "30", qty_billed: 30 })] }),
      expect.anything(),
    ));
  });

  it("shows only Rolls, Mill lot, Shade, Width (in) and QC by default in exact order", () => {
    render(
      <Harness>
        <ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    expect(screen.getByText("Raymond PV Suiting")).toBeInTheDocument();
    expect(screen.getByText("700 m to receive")).toBeInTheDocument();
    expect(screen.queryByTestId("fabric-live-figure")).not.toBeInTheDocument();

    const rolls = screen.getByLabelText("Rolls");
    const millLot = screen.getByLabelText("Mill lot");
    const shade = screen.getByLabelText("Shade");
    const width = screen.getByLabelText("Width (in)");
    const qc = screen.getByRole("combobox", { name: "QC" });

    expect(millLot).toHaveAttribute("title", "the lot number printed on the fabric / packing slip");
    expect(rolls).toHaveAttribute("placeholder", "Roll metres, or 14x50, then Enter");
    expect(qc).toHaveTextContent("Passed");

    // Both footer actions are rendered as buttons sharing one footer row.
    const noRollsBtn = screen.getByRole("button", { name: /Don't know the roll lengths\? Enter total metres/i });
    const moreBtn = screen.getByRole("button", { name: "More", expanded: false });
    expect(noRollsBtn.parentElement).toBe(moreBtn.parentElement);

    // Verify DOM order: Rolls -> Mill lot -> Shade -> Width (in)
    expect(rolls.compareDocumentPosition(millLot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(millLot.compareDocumentPosition(shade) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(shade.compareDocumentPosition(width) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Removed & closed-by-default boxes are absent
    expect(screen.queryByText("Lot (no rolls)")).not.toBeInTheDocument();
    expect(screen.queryByText("Actual m / roll")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Qty received")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Accepted")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Rejected metres")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Total metres")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Bale / lot no.")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("On the bill")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Design no.")).not.toBeInTheDocument();
  });

  it("handles QC states: Part rejected shows Rejected metres, Failed hides Rolls, QC pending labels Rolls received", async () => {
    render(
      <Harness>
        <ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    await chooseQc("Part rejected");
    expect(screen.getByLabelText("Rolls accepted")).toBeInTheDocument();
    expect(screen.getByLabelText("Rejected metres")).toBeInTheDocument();

    await chooseQc("Failed");
    expect(screen.queryByLabelText(/^Rolls/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Don't know the roll lengths/i })).not.toBeInTheDocument();
    const rejBox = screen.getByLabelText("Rejected metres");
    fireEvent.change(rejBox, { target: { value: "50" } });
    expect(screen.getByTestId("fabric-live-figure")).toHaveTextContent("50 m rejected");

    await chooseQc("QC pending");
    expect(screen.queryByLabelText("Rejected metres")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Rolls received")).toBeInTheDocument();
  });

  it("switches to Total metres + Bale / lot no. and back to Enter rolls instead", () => {
    render(
      <Harness>
        <ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Don't know the roll lengths\? Enter total metres/i }));
    expect(screen.queryByLabelText("Rolls")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mill lot")).not.toBeInTheDocument();

    const totalMetres = screen.getByLabelText("Total metres") as HTMLInputElement;
    const baleLot = screen.getByLabelText("Bale / lot no.");
    expect(totalMetres.value).toBe("700");
    expect(screen.getByText(/No rolls listed — enters stock as loose metres/)).toBeInTheDocument();

    fireEvent.change(baleLot, { target: { value: "GP-27-B" } });
    expect(screen.getByText(/No rolls listed — stock enters under lot GP-27-B/)).toBeInTheDocument();
    expect(screen.getByTestId("fabric-live-figure")).toHaveTextContent("700 m · no rolls");

    fireEvent.click(screen.getByRole("button", { name: /Enter rolls instead/i }));
    expect(screen.getByLabelText("Rolls")).toBeInTheDocument();
    expect(screen.getByLabelText("Mill lot")).toBeInTheDocument();
    expect(screen.queryByLabelText("Total metres")).not.toBeInTheDocument();
  });

  it("sizes received, rejected and billed metres for seven digits and decimals", async () => {
    render(<Harness><ReceiveDialog po={makeFabricPo(1234567.5)} onClose={() => {}} onDone={() => {}} /></Harness>);
    await chooseQc("Part rejected");
    fireEvent.click(screen.getByRole("button", { name: /Don't know the roll lengths\? Enter total metres/i }));
    fireEvent.click(screen.getByRole("button", { name: "More", expanded: false }));

    for (const label of ["Total metres", "Rejected metres", "On the bill"]) {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value: "1234567.50" } });
      expect(input).toHaveValue("1234567.50");
      expect(input.closest('[data-kind="stepper"]')?.parentElement).toHaveClass("w-44", "max-w-full");
    }
  });

  it("keeps More closed by default even with default selling-price margin, and opens by itself when On the bill differs", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/defaults") return Promise.resolve({ data: { default_margin_pct: 40, transporters: [] } });
      if (path === "/purchase-orders/open-lines") return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness perms={pricingPerms}>
        <ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    // The pricing section starts closed; its heading still says that prices will change, and opening it shows the switch on.
    fireEvent.click(screen.getByRole("button", { name: /More details/, expanded: false }));
    const pricing = screen.getByRole("button", { name: /Counter & wholesale pricing/, expanded: false });
    await waitFor(() => expect(pricing).toHaveTextContent("Selling prices WILL be updated from this receipt"));
    fireEvent.click(pricing);
    expect(screen.getByRole("switch", { name: /Set selling prices from this receipt/i })).toHaveAttribute("aria-checked", "true");

    const moreBtn = screen.getByRole("button", { name: "More", expanded: false });
    expect(screen.queryByLabelText("On the bill")).not.toBeInTheDocument();

    const rollBox = screen.getByLabelText("Rolls");
    fireEvent.change(rollBox, { target: { value: "14x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });
    expect(moreBtn).toHaveAttribute("aria-expanded", "false");

    // Open More and change On the bill to differ from 700 -> shows Short message and stays open.
    fireEvent.click(moreBtn);
    expect(moreBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Selling ₹ (incl. GST)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("On the bill"), { target: { value: "750" } });
    expect(screen.getByText("Short 50 m — waits for the supplier")).toBeInTheDocument();
    expect(moreBtn).toHaveAttribute("aria-expanded", "true");
  });

  it("opens More automatically on a 422 field error inside More and maps 422 errors to the exact boxes", async () => {
    apiPostMock.mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: "validation_error",
        errors: {
          "lines.0.rolls": "Rolls must match PO balance",
          "lines.0.rolls.0.supplier_lot": "Mill lot too long",
          "lines.0.qty_billed": "Invalid billed quantity",
        },
      }),
    );

    render(
      <Harness>
        <ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    const rollBox = screen.getByLabelText("Rolls");
    fireEvent.change(rollBox, { target: { value: "14x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

    await waitFor(() => {
      expect(screen.getAllByText("Rolls must match PO balance").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Mill lot too long").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "More", expanded: true })).toBeInTheDocument();
    expect(screen.getAllByText("Invalid billed quantity").length).toBeGreaterThan(0);
  });

  it("keeps non-fabric table rows cleanly alongside compact fabric blocks in mixed POs", () => {
    const mixedPo: PoForReceipt = {
      id: 22,
      po_no: "PO-00022",
      supplier_name: "Kaveri Mills",
      location_id: 1,
      lines: [
        ...makeFabricPo(700).lines,
        {
          id: 92,
          variant_id: 601,
          item_id: 60,
          item_name: "School Shirt",
          size: "30",
          variant_sku: "SH-30",
          uom: "pc",
          qty: 50,
          received_qty: 0,
          balance_qty: 50,
          rate: 200,
          tax_rate: 5,
        },
      ],
    };

    render(
      <Harness>
        <ReceiveDialog po={mixedPo} onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    expect(screen.getAllByTestId("fabric-receive-block")).toHaveLength(1);
    expect(screen.getByText("School Shirt · 30")).toBeInTheDocument();
    expect(screen.getByText("Lot / batch")).toBeInTheDocument();
    expect(screen.queryByText("Lot (no rolls)")).not.toBeInTheDocument();
    expect(screen.queryByText("Actual m / roll")).not.toBeInTheDocument();
  });

  describe("Payload parity across all 7 fabric receive scenarios", () => {
    it("1. rolls passed", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      fireEvent.change(screen.getByLabelText("Mill lot"), { target: { value: "GP-27-A" } });
      fireEvent.change(screen.getByLabelText("Shade"), { target: { value: "White" } });
      fireEvent.change(screen.getByLabelText("Width (in)"), { target: { value: "58" } });
      const rollBox = screen.getByLabelText("Rolls");
      fireEvent.change(rollBox, { target: { value: "14x50" } });
      fireEvent.keyDown(rollBox, { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "700",
          qty_accepted: "700",
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "passed",
          rolls: Array(14).fill({ metres: 50, supplier_lot: "GP-27-A", width_in: 58, shade: "White" }),
          qty_billed: 700,
          design_no: null,
        },
      ]);
    });

    it("2. rolls + part rejected", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      await chooseQc("Part rejected");
      fireEvent.change(screen.getByLabelText("Mill lot"), { target: { value: "ML-2" } });
      const rollBox = screen.getByLabelText("Rolls accepted");
      fireEvent.change(rollBox, { target: { value: "12x50" } });
      fireEvent.keyDown(rollBox, { key: "Enter" });
      fireEvent.change(screen.getByLabelText("Rejected metres"), { target: { value: "50" } });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "650",
          qty_accepted: "600",
          qty_rejected: "50",
          actual_metres: null,
          qc_status: "partial",
          rolls: Array(12).fill({ metres: 50, supplier_lot: "ML-2", width_in: null, shade: null }),
          qty_billed: 650,
          design_no: null,
        },
      ]);
    });

    it("3. failed (no rolls box, received metres = rejected metres)", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      await chooseQc("Failed");
      fireEvent.change(screen.getByLabelText("Rejected metres"), { target: { value: "50" } });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "50",
          qty_accepted: 0,
          qty_rejected: "50",
          actual_metres: null,
          qc_status: "failed",
          rolls: [],
          qty_billed: 50,
          design_no: null,
        },
      ]);
    });

    it("4. QC pending with rolls", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(300)} onClose={() => {}} onDone={() => {}} /></Harness>);
      await chooseQc("QC pending");
      const rollBox = screen.getByLabelText("Rolls received");
      fireEvent.change(rollBox, { target: { value: "3x100" } });
      fireEvent.keyDown(rollBox, { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "300",
          qty_accepted: 0,
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "pending",
          rolls: Array(3).fill({ metres: 100, supplier_lot: null, width_in: null, shade: null }),
          qty_billed: 300,
          design_no: null,
        },
      ]);
    });

    it("5. total metres with a bale lot", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      fireEvent.click(screen.getByRole("button", { name: /Don't know the roll lengths\? Enter total metres/i }));
      fireEvent.change(screen.getByLabelText("Total metres"), { target: { value: "650" } });
      fireEvent.change(screen.getByLabelText("Bale / lot no."), { target: { value: "GP-27-B" } });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "GP-27-B",
          qty_received: "650",
          qty_accepted: "650",
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "passed",
          rolls: [],
          qty_billed: 650,
          design_no: null,
        },
      ]);
    });

    it("6. two mill lots (+ Another mill lot)", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      fireEvent.change(screen.getByLabelText("Mill lot"), { target: { value: "LOT-A" } });
      fireEvent.change(screen.getByLabelText("Shade"), { target: { value: "Navy" } });
      fireEvent.change(screen.getByLabelText("Width (in)"), { target: { value: "58" } });
      const rollBox1 = screen.getByLabelText("Rolls");
      fireEvent.change(rollBox1, { target: { value: "10x50" } });
      fireEvent.keyDown(rollBox1, { key: "Enter" });

      fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
      const lots = screen.getAllByLabelText("Mill lot");
      const shades = screen.getAllByLabelText("Shade");
      fireEvent.change(lots[1], { target: { value: "LOT-B" } });
      fireEvent.change(shades[1], { target: { value: "Sky" } });
      const rollBox2 = screen.getByPlaceholderText(/14x50/);
      fireEvent.change(rollBox2, { target: { value: "4x50" } });
      fireEvent.keyDown(rollBox2, { key: "Enter" });

      const statuses = screen.getAllByTestId("roll-target-status");
      expect(statuses[0]).toHaveTextContent("500 of 500 m listed · complete");
      expect(statuses[1]).toHaveTextContent("200 of 200 m listed · complete");

      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));
      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "500",
          qty_accepted: "500",
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "passed",
          rolls: Array(10).fill({ metres: 50, supplier_lot: "LOT-A", width_in: 58, shade: "Navy" }),
          qty_billed: 500,
          design_no: null,
        },
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "200",
          qty_accepted: "200",
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "passed",
          rolls: Array(4).fill({ metres: 50, supplier_lot: "LOT-B", width_in: 58, shade: "Sky" }),
          qty_billed: 200,
          design_no: null,
        },
      ]);
    });

    it("7. On the bill different from received", async () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      const rollBox = screen.getByLabelText("Rolls");
      fireEvent.change(rollBox, { target: { value: "13x50" } });
      fireEvent.keyDown(rollBox, { key: "Enter" });

      fireEvent.click(screen.getByRole("button", { name: "More", expanded: false }));
      fireEvent.change(screen.getByLabelText("On the bill"), { target: { value: "700" } });
      expect(screen.getByText("Short 50 m — waits for the supplier")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));
      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          po_line_id: 91,
          lot_no: "",
          qty_received: "650",
          qty_accepted: "650",
          qty_rejected: 0,
          actual_metres: null,
          qc_status: "passed",
          rolls: Array(13).fill({ metres: 50, supplier_lot: null, width_in: null, shade: null }),
          qty_billed: 700,
          design_no: null,
        },
      ]);
    });

    it("DirectReceiptDialog supports Failed and Total metres with bale lot cleanly", async () => {
      render(<Harness><DirectReceiptDialog onClose={() => {}} onDone={() => {}} /></Harness>);
      fireEvent.click(screen.getByRole("button", { name: "Pick supplier" }));
      fireEvent.click(screen.getByRole("button", { name: "Pick location" }));
      fireEvent.click(screen.getByRole("button", { name: "Pick fabric" }));
      await screen.findByLabelText("Mill lot");

      fireEvent.click(screen.getByRole("button", { name: /Don't know the roll lengths\? Enter total metres/i }));
      fireEvent.change(screen.getByLabelText("Total metres"), { target: { value: "400" } });
      fireEvent.change(screen.getByLabelText("Bale / lot no."), { target: { value: "BALE-9" } });
      fireEvent.change(screen.getByLabelText("Rate ₹"), { target: { value: "125" } });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          variant_id: 501,
          qty_received: "400",
          qty_rejected: 0,
          qty_accepted: 400,
          rate: "125",
          discount_pct: null,
          tax_rate: "5",
          lot_no: "BALE-9",
          design_no: null,
          qc_status: "passed",
          rolls: [],
          qty_billed: null,
        },
      ]);
    });

    it("DirectReceiptDialog supports Failed QC without rolls box", async () => {
      render(<Harness><DirectReceiptDialog onClose={() => {}} onDone={() => {}} /></Harness>);
      fireEvent.click(screen.getByRole("button", { name: "Pick supplier" }));
      fireEvent.click(screen.getByRole("button", { name: "Pick location" }));
      fireEvent.click(screen.getByRole("button", { name: "Pick fabric" }));
      await screen.findByLabelText("Mill lot");

      await chooseQc("Failed");
      expect(screen.queryByLabelText(/^Rolls/i)).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Rejected metres"), { target: { value: "45" } });
      fireEvent.change(screen.getByLabelText("Rate ₹"), { target: { value: "100" } });
      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
      const body = apiPostMock.mock.calls[0][1];
      expect(body.lines).toEqual([
        {
          variant_id: 501,
          qty_received: "45",
          qty_rejected: 45,
          qty_accepted: 0,
          rate: "100",
          discount_pct: null,
          tax_rate: "5",
          lot_no: "",
          design_no: null,
          qc_status: "failed",
          rolls: [],
          qty_billed: null,
        },
      ]);
    });
  });

  describe("Grouped mill lots and entered header total", () => {
    it("groups Lot 2 and Lot 3 inside one card without repeating name, cost, or last bought, and supports Remove", () => {
      const po: PoForReceipt = {
        ...makeFabricPo(1000),
        lines: [
          {
            ...makeFabricPo(1000).lines[0],
            rate: 100,
            last_purchase: {
              rate: 92,
              receipt_date: "2026-10-21",
              supplier_name: "Sri Murugan Textile Mills",
            },
          },
        ],
      };

      render(<Harness><ReceiveDialog po={po} onClose={() => {}} onDone={() => {}} /></Harness>);

      fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
      fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));

      // All three lots sit inside one card and never repeat fabric name, net cost, or last bought.
      expect(screen.getAllByTestId("fabric-receive-block")).toHaveLength(1);
      expect(screen.getAllByTestId("fabric-lot-row")).toHaveLength(3);
      expect(screen.getByText("Lot 2")).toBeInTheDocument();
      expect(screen.getByText("Lot 3")).toBeInTheDocument();
      expect(screen.getAllByText("Raymond PV Suiting")).toHaveLength(1);
      expect(screen.getAllByText(/net cost ₹100\.00/)).toHaveLength(1);
      expect(screen.getAllByText(/Last bought at ₹92\.00/)).toHaveLength(1);

      // Each extra lot keeps its own QC, rolls, mill lot, shade, width, More, and Remove button.
      expect(screen.getAllByRole("combobox", { name: "QC" })).toHaveLength(3);
      expect(screen.getAllByLabelText("Mill lot")).toHaveLength(3);
      expect(screen.getAllByLabelText("Shade")).toHaveLength(3);
      expect(screen.getAllByLabelText("Width (in)")).toHaveLength(3);
      expect(screen.getAllByRole("button", { name: "More", expanded: false })).toHaveLength(3);
      const removeButtons = screen.getAllByRole("button", { name: /Remove/i });
      expect(removeButtons).toHaveLength(2);

      // Removing Lot 2 keeps Lot 1 and shifts the remaining extra lot to Lot 2.
      fireEvent.click(removeButtons[0]);
      expect(screen.getAllByTestId("fabric-lot-row")).toHaveLength(2);
      expect(screen.getByText("Lot 2")).toBeInTheDocument();
      expect(screen.queryByText("Lot 3")).not.toBeInTheDocument();
    });

    it("shows entered total across all lots in the header coloured for short, complete, and over", () => {
      render(<Harness><ReceiveDialog po={makeFabricPo(1000)} onClose={() => {}} onDone={() => {}} /></Harness>);

      const rollBox1 = screen.getByLabelText("Rolls");
      fireEvent.change(rollBox1, { target: { value: "20x40" } });
      fireEvent.keyDown(rollBox1, { key: "Enter" });

      // Short: 800 of 1000 m entered, with a warning and a single roll count.
      let totalEl = screen.getByTestId("fabric-group-total");
      expect(totalEl).toHaveTextContent("800 of 1000 m entered");
      expect(totalEl).toHaveClass("text-warning");
      expect(screen.queryByTestId("fabric-live-figure")).not.toBeInTheDocument();

      // Add Lot 2 with 200 m to complete the total.
      fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
      const rollBox2 = screen.getByPlaceholderText(/14x50/);
      fireEvent.change(rollBox2, { target: { value: "20x10" } });
      fireEvent.keyDown(rollBox2, { key: "Enter" });

      totalEl = screen.getByTestId("fabric-group-total");
      expect(totalEl).toHaveTextContent("1000 of 1000 m entered");
      expect(totalEl).toHaveClass("text-success");

      // Add 100 m more to Lot 2 -> over (destructive).
      fireEvent.change(rollBox2, { target: { value: "100" } });
      fireEvent.keyDown(rollBox2, { key: "Enter" });

      totalEl = screen.getByTestId("fabric-group-total");
      expect(totalEl).toHaveTextContent("1100 of 1000 m entered");
      expect(totalEl).toHaveClass("text-destructive");
    });

    it("opens More on Lot 2 independently when a 422 error targets lines.1", async () => {
      apiPostMock.mockRejectedValueOnce(
        new ApiError({
          status: 422,
          code: "validation_error",
          errors: {
            "lines.1.rolls.0.supplier_lot": "Lot 2 mill lot invalid",
            "lines.1.qty_billed": "Lot 2 billed mismatch",
          },
        }),
      );

      render(<Harness><ReceiveDialog po={makeFabricPo(700)} onClose={() => {}} onDone={() => {}} /></Harness>);
      const rollBox1 = screen.getByLabelText("Rolls");
      fireEvent.change(rollBox1, { target: { value: "10x50" } });
      fireEvent.keyDown(rollBox1, { key: "Enter" });

      fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
      const rollBox2 = screen.getByPlaceholderText(/14x50/);
      fireEvent.change(rollBox2, { target: { value: "4x50" } });
      fireEvent.keyDown(rollBox2, { key: "Enter" });

      fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

      await waitFor(() => {
        expect(screen.getAllByText("Lot 2 mill lot invalid").length).toBeGreaterThan(0);
      });
      expect(screen.getAllByText("Lot 2 billed mismatch").length).toBeGreaterThan(0);

      expect(screen.getAllByRole("button", { name: "More", expanded: false })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "More", expanded: true })).toHaveLength(1);
      const lotRows = screen.getAllByTestId("fabric-lot-row");
      expect(lotRows[0].querySelector('button[aria-expanded="false"]')).not.toBeNull();
      expect(lotRows[1].querySelector('button[aria-expanded="true"]')).not.toBeNull();
    });
  });
});
