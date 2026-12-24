// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api/admin";
import { StallDrawer } from "./Stalls";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ stockLocations: [], refresh: vi.fn() }) }));
vi.mock("@/lib/api/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/admin")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn().mockResolvedValue({
        data: {
          event: { id: 7, event_no: "ST-7", location_id: 42, status: "open", open_date: "2026-12-06" },
          window: { from: "2026-12-06 09:00:00", to: "2026-12-06 12:00:00" },
          reconciliation: { rows: [], totals: [], ledger_ok: true },
          sales: { days: [], totals: {} },
          transfers: [],
          staff: [],
          can_close: true,
          preparation_pending: true,
        },
      }),
    },
  };
});

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}{location.search}</span>;
}

describe("stall closing", () => {
  it("takes the user to preparation while labelling blocks closure", async () => {
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><StallDrawer id={7} onClose={vi.fn()} /><LocationProbe /></MemoryRouter>);
    expect(await screen.findByText(/Finish labelling or write off/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close stall & return stock" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Open stock to prepare" }));
    expect(screen.getByTestId("location").textContent).toBe("/inventory/stock?tab=prepare&location_id=42");
  });
  it.each([
    ["Some pieces are damaged. Approve it, or ask for a new count.", { diffs: [], damaged: [{ variant_id: 1, label: "Shirt · 26", uom: "pc", book_qty: 5, damaged_qty: 1 }] }],
    ["The count differs from the book. Approve it, or ask for a new count.", { diffs: [{ variant_id: 1, label: "Shirt · 26", uom: "pc", book_qty: 5, counted_qty: 4, diff_qty: -1 }], damaged: [] }],
  ])("says why the close waits: %s", async (words, payload) => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: {
      event: { id: 7, event_no: "ST-7", location_id: 42, status: "closing", open_date: "2026-12-06" }, window: { from: "2026-12-06 09:00:00", to: "2026-12-06 12:00:00" },
      reconciliation: { rows: [], totals: [], ledger_ok: true }, sales: { days: [], totals: {} }, transfers: [], staff: [], can_close: false, preparation_pending: false,
      approval: { id: 3, request_no: "APR-3", status: "pending_approval", reason: "ST-7", payload, requested_by: 1, requested_by_name: "Asha", decided_by_name: null, decision_note: null, created_at: "2026-12-06 12:00:00", decided_at: null, can_decide: true },
    } } as never);
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><StallDrawer id={7} onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText(words)).toBeTruthy();
  });
});
