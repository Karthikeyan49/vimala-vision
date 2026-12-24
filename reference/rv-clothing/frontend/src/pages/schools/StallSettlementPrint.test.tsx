// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import StallSettlementPrint from "./StallSettlementPrint";

const { get, apiBlob } = vi.hoisted(() => ({ get: vi.fn(), apiBlob: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get } }));
vi.mock("@/lib/api/client", () => ({ apiBlob }));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ business: { name: "RV Clothing", address: "Karur", phone: "9999999999", gstin: "33ABCDE1234F1Z5" } }),
}));
vi.mock("@/hooks/useBusinessProfile", () => ({
  useBusinessProfile: () => null,
}));

describe("StallSettlementPrint", () => {
  it("renders server settlement figures and exports CSV from the same endpoint", async () => {
    get.mockResolvedValue({
      data: {
        event: {
          id: 9,
          event_no: "STL-0009",
          status: "closed",
          school_name: "Govt Higher Sec School",
          school_code: "GHS",
          location_name: "GHS stall",
          location_code: "STL-0009",
          location_address: "Karur campus",
          open_date: "2026-12-20",
          close_date: "2026-12-22",
          closed_at: "2026-12-22 18:00:00",
          opened_by_name: "Anand",
          closed_by_name: "Ravi",
          return_transfer_no: "TR-0044",
          close_note: "Two shirts missing",
        },
        window: { from: "2026-12-20 00:00:00", to: "2026-12-22 18:00:00" },
        ledger_ok: true,
        rows: [
          {
            variant_id: 101,
            label: "Shirt · 30",
            item_name: "Shirt",
            size: "30",
            variant_sku: "SH-30",
            uom: "pc",
            opening: 0,
            sent_in: 30,
            sold: 6,
            returned: 1,
            cut_out: 0,
            cut_in: 0,
            trial: 2,
            damaged: 1,
            damaged_at_close: 1,
            sent_back: 22,
            other_adj: 0,
            should_be_there: 25,
            counted: 22,
            difference: -2,
          },
        ],
        totals: [
          {
            uom: "pc",
            opening: 0,
            sent_in: 30,
            sold: 6,
            returned: 1,
            cut_out: 0,
            cut_in: 0,
            trial: 2,
            damaged: 1,
            sent_back: 22,
            other_adj: 0,
            should_be_there: 25,
            counted: 22,
            difference: -2,
          },
        ],
        sales: {
          totals: { bills: 2, net: 2400, returns: 400, return_docs: 1, net_after_returns: 2000, tender_diff: 0 },
          modes: [
            { key: "cash", label: "Cash", amount: 1600 },
            { key: "upi", label: "UPI", amount: 800 },
          ],
        },
        cash: {
          shifts_count: 1,
          opening_float: 500,
          expected_cash: 1700,
          counted_cash: 1700,
          drops: 0,
          paid_in: 0,
          paid_out: 0,
          cash_handed_over: 1700,
          variance: 0,
          shifts: [],
        },
        people: {
          opened_by_name: "Anand",
          counted_by_name: "Ravi",
          checked_by_name: "Meena",
          approval_request_no: "APR-0012",
          approval_status: "approved",
          approval_decided_at: "2026-12-22 18:00:00",
        },
        printed_at: "2026-12-22 18:05:00",
        printed_by: "Meena",
      },
    });
    apiBlob.mockResolvedValue(new Blob(["Stall settlement sheet"], { type: "text/csv" }));
    // jsdom has no object URLs.
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:mock"), revokeObjectURL: vi.fn() });

    render(
      <MemoryRouter initialEntries={["/print/stalls/9/settlement"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/print/stalls/:id/settlement" element={<StallSettlementPrint />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Shirt · 30")).toBeTruthy();
    expect(screen.getByText("Ravi")).toBeTruthy();
    expect(screen.getByText("Meena")).toBeTruthy();
    expect(screen.getByText("TR-0044")).toBeTruthy();
    expect(screen.getByText("Two shirts missing")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => expect(apiBlob).toHaveBeenCalledWith("/stalls/9/settlement?format=csv"));
  });
});
