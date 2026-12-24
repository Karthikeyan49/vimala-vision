// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { CloseStallDialog } from "./Stalls";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { role: "store_manager" }, role: "store_manager", can: () => true }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ stockLocations: [], refresh: vi.fn() }),
}));
vi.mock("@/lib/api/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/admin")>();
  return { ...actual, api: { ...actual.api, post: vi.fn() } };
});

describe("CloseStallDialog damaged limit", () => {
  it("warns before saving when damaged pieces exceed the limit and blocks values above book", () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <CloseStallDialog
          detail={{
            event: {
              id: 5,
              event_no: "STL-0005",
              location_id: 20,
              location_name: "Test stall",
              location_code: "STL-0005",
              location_active: true,
              location_created: true,
              school_id: 1,
              school_name: "Demo school",
              school_code: "DS",
              open_date: "2026-12-20",
              close_date: "2026-12-22",
              status: "open",
              notes: null,
              opened_by_name: null,
              closed_by_name: null,
              closed_at: null,
              return_transfer_id: null,
              return_transfer_no: null,
              close_note: null,
              version: 1,
            },
            window: { from: "2026-12-20 00:00:00", to: "2026-12-22 18:00:00" },
            reconciliation: {
              rows: [
                {
                  variant_id: 10,
                  label: "Shirt · 30",
                  variant_sku: "SH-30",
                  size: "30",
                  item_name: "Shirt",
                  uom: "pc",
                  item_type: "garment",
                  opening: 0,
                  sent_in: 10,
                  sold: 2,
                  cut_out: 0,
                  cut_in: 0,
                  returned: 0,
                  other: 0,
                  on_hand: 8,
                  reserved: 0,
                  in_transit: 0,
                  quarantine: 0,
                  expected: 8,
                  ledger_diff: 0,
                },
              ],
              totals: [],
              ledger_ok: true,
            },
            sales: { days: [], totals: { bills: 0, net: 0, returns: 0, return_docs: 0, net_after_returns: 0, tender_diff: 0, cash: 0, upi: 0, card: 0, voucher: 0, advance: 0, exchange: 0, on_account: 0 } },
            transfers: [],
            approval: null,
            return_transfer: null,
            can_close: true,
            preparation_pending: false,
            damage_approval_limit: 2,
          }}
          onClose={vi.fn()}
          onDone={vi.fn()}
        />
      </MemoryRouter>,
    );

    const countedInput = screen.getByRole("textbox", { name: "Counted (good) for Shirt · 30" });
    const damagedInput = screen.getByRole("textbox", { name: "Damaged for Shirt · 30" });
    // Marking a piece damaged takes it off the good count, so the two still add up to the book.
    fireEvent.change(damagedInput, { target: { value: "1" } });
    expect(countedInput).toHaveValue("7");
    fireEvent.change(damagedInput, { target: { value: "0" } });
    expect(countedInput).toHaveValue("8");
    fireEvent.change(countedInput, { target: { value: "5" } });
    fireEvent.change(damagedInput, { target: { value: "3" } });

    expect(screen.getByText(/Damaged pieces \(3\) are above the limit of 2/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Request close approval" })).toBeTruthy();

    fireEvent.change(damagedInput, { target: { value: "9" } });
    expect(screen.getByText(/Damaged cannot be more than what is left at the stall/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Request close approval" }).hasAttribute("disabled")).toBe(true);
  });
});
