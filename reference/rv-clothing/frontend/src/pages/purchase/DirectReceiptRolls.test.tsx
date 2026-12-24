import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission } from "@/lib/permissions";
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

const perms = ["purchase.view", "purchase.receive"] as const;

function Harness({ children }: { children: ReactNode }) {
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

describe("DirectReceiptDialog and ReceiveDialog shared FabricRollEditor parity", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/defaults") return Promise.resolve({ data: { default_margin_pct: null, transporters: [] } });
      if (path === "/goods-receipts/variant-info") return Promise.resolve({ data: { item_id: 50, sort_order: 1, mrp: null, default_margin_pct: null, last_purchase: null } });
      if (path === "/purchase-orders/open-lines") return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({ data: { id: 88, grn_no: "GRN-00088" } });
  });

  it("captures shorthand roll lengths, expected target, mill lot, width, shade and + Another mill lot on DirectReceiptDialog", async () => {
    const onDone = vi.fn();
    render(
      <Harness>
        <DirectReceiptDialog onClose={() => {}} onDone={onDone} />
      </Harness>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pick supplier" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick location" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick fabric" }));

    await screen.findByLabelText("Mill lot");

    // Open More and enter On the bill = 1000 to verify expected target across mill lots.
    fireEvent.click(screen.getByRole("button", { name: "More", expanded: false }));
    fireEvent.change(screen.getByLabelText("On the bill"), { target: { value: "1000" } });

    fireEvent.change(screen.getByLabelText("Mill lot"), { target: { value: "MILL-D1" } });
    fireEvent.change(screen.getByLabelText("Width (in)"), { target: { value: "58" } });
    fireEvent.change(screen.getByLabelText("Shade"), { target: { value: "Navy" } });

    const rollBox = screen.getByPlaceholderText(/14x50/);
    fireEvent.change(rollBox, { target: { value: "10x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });

    expect(screen.getByText("10 × 50 m")).toBeInTheDocument();
    expect(screen.queryByTestId("fabric-live-figure")).not.toBeInTheDocument();
    expect(screen.getByText(/10 rolls/)).toBeInTheDocument();
    expect(screen.getByTestId("fabric-group-total")).toHaveTextContent("500 of 1000 m entered");
    expect(screen.getByTestId("roll-target-status")).toHaveTextContent("500 of 1,000 m listed · 500 m to go");

    // Add another mill lot row inside the same card.
    fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
    await screen.findByText("Lot 2");
    expect(screen.getAllByTestId("fabric-receive-block")).toHaveLength(1);
    expect(screen.getAllByLabelText("Rate ₹")).toHaveLength(1);

    const lotInputs = screen.getAllByLabelText("Mill lot");
    const shadeInputs = screen.getAllByLabelText("Shade");
    expect(lotInputs).toHaveLength(2);

    fireEvent.change(lotInputs[1], { target: { value: "MILL-D2" } });
    fireEvent.change(shadeInputs[1], { target: { value: "Sky" } });
    const rollBox2 = screen.getByPlaceholderText(/14x50/);
    fireEvent.change(rollBox2, { target: { value: "10x50" } });
    fireEvent.keyDown(rollBox2, { key: "Enter" });

    expect(screen.getByTestId("fabric-group-total")).toHaveTextContent("1000 of 1000 m entered");
    const statuses = screen.getAllByTestId("roll-target-status");
    expect(statuses[0]).toHaveTextContent("500 of 500 m listed · complete");
    expect(statuses[1]).toHaveTextContent("500 of 500 m listed · complete");

    fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/goods-receipts/direct",
        expect.objectContaining({
          supplier_id: 10,
          location_id: 1,
          lines: [
            expect.objectContaining({
              variant_id: 501,
              qty_received: "500",
              qty_accepted: 500,
              rolls: Array(10).fill({ metres: 50, supplier_lot: "MILL-D1", width_in: 58, shade: "Navy" }),
            }),
            expect.objectContaining({
              variant_id: 501,
              qty_received: "500",
              qty_accepted: 500,
              rolls: Array(10).fill({ metres: 50, supplier_lot: "MILL-D2", width_in: 58, shade: "Sky" }),
            }),
          ],
        }),
        expect.any(Object),
      );
    });
    expect(onDone).toHaveBeenCalledWith(88);
  });

  it("uses the same shared FabricRollEditor on PO ReceiveDialog", async () => {
    const onDone = vi.fn();
    render(
      <Harness>
        <ReceiveDialog
          onClose={() => {}}
          onDone={onDone}
          po={{
            id: 15,
            po_no: "PO-00015",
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
                qty: 1000,
                received_qty: 0,
                balance_qty: 1000,
                rate: 120,
                tax_rate: 5,
              },
            ],
          }}
        />
      </Harness>,
    );

    fireEvent.change(screen.getByLabelText("Mill lot"), { target: { value: "MILL-PO" } });
    fireEvent.change(screen.getByLabelText("Width (in)"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Shade"), { target: { value: "Charcoal" } });

    const rollBox = screen.getByPlaceholderText(/14x50/);
    fireEvent.change(rollBox, { target: { value: "20x50" } });
    fireEvent.keyDown(rollBox, { key: "Enter" });

    expect(screen.queryByTestId("fabric-live-figure")).not.toBeInTheDocument();
    expect(screen.getByText(/20 rolls/)).toBeInTheDocument();
    expect(screen.getByTestId("fabric-group-total")).toHaveTextContent("1000 of 1000 m entered");
    expect(screen.getByTestId("roll-target-status")).toHaveTextContent("1,000 of 1,000 m listed · complete");
    fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/goods-receipts",
        expect.objectContaining({
          po_id: 15,
          lines: [
            expect.objectContaining({
              po_line_id: 91,
              qty_received: "1000",
              rolls: Array(20).fill({ metres: 50, supplier_lot: "MILL-PO", width_in: 60, shade: "Charcoal" }),
            }),
          ],
        }),
        expect.any(Object),
      );
    });
    expect(onDone).toHaveBeenCalled();
  });

  it("syncs shared Rate ₹ across grouped DirectReceiptDialog lots and promotes Lot 2 if Lot 1 is removed", async () => {
    render(
      <Harness>
        <DirectReceiptDialog onClose={() => {}} onDone={() => {}} />
      </Harness>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pick supplier" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick location" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick fabric" }));
    await screen.findByLabelText("Mill lot");

    fireEvent.click(screen.getByRole("button", { name: /Another mill lot/i }));
    await screen.findByText("Lot 2");

    // Rate is shared once at the card level and syncs down to Lot 2 when edited later.
    expect(screen.getAllByLabelText("Rate ₹")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Rate ₹"), { target: { value: "145" } });

    const rollBoxes = screen.getAllByLabelText("Rolls");
    fireEvent.change(rollBoxes[0], { target: { value: "4x50" } });
    fireEvent.keyDown(rollBoxes[0], { key: "Enter" });

    fireEvent.change(rollBoxes[1], { target: { value: "7x50" } });
    fireEvent.keyDown(rollBoxes[1], { key: "Enter" });

    expect(screen.getByTestId("fabric-group-total")).toHaveTextContent("550 m entered");

    // Remove Lot 1 -> Lot 2 promotes to become the primary lot and keeps its rolls & synced rate.
    const removeButtons = screen.getAllByRole("button", { name: /Remove/i });
    fireEvent.click(removeButtons[0]);
    expect(screen.queryByText("Lot 2")).not.toBeInTheDocument();
    expect(screen.getByText("7 × 50 m")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Post receipt" }));
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/goods-receipts/direct",
        expect.objectContaining({
          lines: [
            expect.objectContaining({
              variant_id: 501,
              qty_received: "350",
              rate: "145",
              rolls: Array(7).fill({ metres: 50, supplier_lot: null, width_in: null, shade: null }),
            }),
          ],
        }),
        expect.any(Object),
      );
    });
  });
});
