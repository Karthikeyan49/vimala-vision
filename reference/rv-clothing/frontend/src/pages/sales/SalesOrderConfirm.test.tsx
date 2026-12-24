import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ApiError } from "@/lib/api/errors";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiPostMock = vi.fn();
const confirmMock = vi.fn();
const soDetailState = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    options: () => [{ value: "school", label: "School" }],
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: { freight_tax_rate: 12, patterns: [] } }),
    post: (...args: unknown[]) => apiPostMock(...args),
    put: vi.fn(),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [] }),
}));

vi.mock("@/hooks/useRecord", () => ({
  useRecord: () => ({ data: soDetailState.current, loading: false, error: null, reload: vi.fn() }),
  useFetch: () => ({ data: null, loading: false, error: null, reload: vi.fn() }),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: (...args: unknown[]) => confirmMock(...args),
}));

import { SoDrawer } from "./SalesOrders";
import { api } from "@/lib/api/admin";
import { useLocation } from "react-router-dom";

describe("SoDrawer confirm early-date promise warning", () => {
  beforeEach(() => {
    apiPostMock.mockReset();
    confirmMock.mockReset();
    soDetailState.current = {
      id: 7,
      so_no: "SO-00007",
      channel: "school",
      party_id: 1,
      customer_name: "Green Park School",
      customer_mobile: null,
      customer_gstin: null,
      school_id: 1,
      school_name: "Green Park",
      ship_to: "Karur",
      fulfil_location_id: 1,
      location_name: "Karur Warehouse",
      order_date: "2026-12-05",
      required_date: "2026-12-12",
      discount_amount: 0,
      delivery_method: null,
      advance_amount: 0,
      customer_po_ref: null,
      notes: null,
      subtotal: 1000,
      tax_amount: 50,
      total: 1050,
      status: "draft",
      external_order_id: null,
      source: "manual",
      cancel_reason: null,
      created_by_name: "Sales",
      version: 1,
      overdue: false,
      short_qty: 5,
      measured_people: 0,
      collect_location_id: null,
      collect_location_name: null,
      collect_from: null,
      salesperson_id: null,
      salesperson_name: null,
      revision_no: 0,
      revised_at: null,
      hold_note: null,
      credit_overridden: false,
      credit: null,
      credit_approval: null,
      student_id: null,
      student_name: null,
      student_code: null,
      student_advance: null,
      pipeline: { reserved: 0, ordered: 0, made: 0, ready: 0, dispatched: 0, total: 5 },
      progress: { stage: "Draft — to confirm", with: [], pending_qty: 5, open_cards: 0 },
      lines: [
        {
          id: 10,
          variant_id: 20,
          item_id: 3,
          item_name: "Green Park shirt, white",
          size: "28",
          variant_sku: "GP-SH-28",
          uom: "pc",
          qty: 5,
          rate: 210,
          discount_pct: 0,
          override_reason: null,
          tax_rate: 5,
          tax_included: true,
          reserved_qty: 0,
          dispatched_qty: 0,
          short_qty: 5,
          customizable: false,
          printed_name: null,
          role_title: null,
          logo_ref: null,
          placement: null,
          preview_ref: null,
          proof_approved: false,
          fulfilment: "make",
          fit_type: "standard",
          line_note: null,
          pattern_id: null,
        },
      ],
      tracking: [],
      work_orders: [],
      purchase_orders: [],
      dispatches: [],
      invoices: [],
      reservation_log: [],
      revisions: [],
    };
  });

  afterEach(cleanup);

  it("QA3-D4: prompts specifically on 409 promise_warning when confirming a draft and retries with accept_date", async () => {
    confirmMock.mockResolvedValue(true);
    apiPostMock
      .mockRejectedValueOnce(
        new ApiError({
          status: 409,
          code: "promise_warning",
          message:
            "The required date is earlier than stock and production allow (earliest 26 Dec 2026). Confirm the promised date to continue.",
        }),
      )
      .mockResolvedValueOnce({ data: { id: 7, status: "confirmed" }, message: "Order confirmed" });

    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            user: { ...scopeUser, permissions: [...PERMISSIONS] },
            permissions: [...PERMISSIONS],
            can: (req) => hasPermission([...PERMISSIONS], req),
          }}
        >
          <SoDrawer id={7} onClose={vi.fn()} onChanged={vi.fn()} onEdit={vi.fn()} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const confirmBtn = await screen.findByRole("button", { name: /^Confirm$/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2));
    expect(apiPostMock).toHaveBeenNthCalledWith(1, "/sales-orders/7/confirm", {});
    expect(apiPostMock).toHaveBeenNthCalledWith(2, "/sales-orders/7/confirm", { accept_date: true });
    expect(confirmMock).toHaveBeenCalledTimes(2);
    expect(String(confirmMock.mock.calls[1][0].body)).toContain("26 Dec 2026");
  });

  it("opens a work card with the chosen pattern and exact same-size order line", async () => {
    const lines = [
      { so_line_id: 10, variant_id: 20, item_id: 3, item_name: "Uniform shirt", size: "28", to_make: 5, blocked: null, fulfilment: "make", pattern_id: 31, pattern_name: "Junior", fit_type: "custom" },
      { so_line_id: 11, variant_id: 20, item_id: 3, item_name: "Uniform shirt", size: "28", to_make: 3, blocked: null, fulfilment: "make", pattern_id: 32, pattern_name: "Senior", fit_type: "alteration" },
    ];
    vi.mocked(api.get).mockResolvedValueOnce({ success: true, data: { school_id: 1, lines } });
    const visited = vi.fn();
    function CurrentRoute() {
      const location = useLocation();
      if (location.pathname === "/production/work-orders") visited(location.state.prefillWo);
      return null;
    }
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, can: () => true }}>
          <SoDrawer id={7} onClose={vi.fn()} onChanged={vi.fn()} onEdit={vi.fn()} />
          <CurrentRoute />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "New work card" }));
    expect(await screen.findByText("Senior · Alteration · 28: 3")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Create work card" })[1]);
    expect(visited).toHaveBeenCalledWith(expect.objectContaining({
      pattern_id: 32, fit_type: "alteration", issue_kind: "goods",
      lines: [{ so_line_id: 11, variant_id: 20, size: "28", qty: 3 }],
    }));
  });
});
