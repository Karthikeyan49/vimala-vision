import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** P10 — what the dispatch screen offers for undoing a dispatch and for settling a short delivery. */

const state = vi.hoisted(() => ({ d: null as Record<string, unknown> | null, posts: [] as { url: string; body: Record<string, unknown> }[] }));

vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));
vi.mock("@/hooks/useRecord", () => ({
  useRecord: () => ({ data: state.d, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => true, user: { user_id: 1, role: "owner" } }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ data: {}, loading: false, locations: [], stockLocations: [], posLocations: [], schools: [], options: () => [], label: (_: string, v: string) => v }),
}));
vi.mock("@/lib/api/admin", () => ({
  api: {
    get: async () => ({ data: [], message: "" }),
    post: async (url: string, body: Record<string, unknown>) => {
      state.posts.push({ url, body });
      return { data: {}, message: "ok" };
    },
  },
  listFetcher: () => async () => ({ data: [], meta: {} }),
}));

import { DispatchDrawer } from "./Dispatch";

const line = { id: 11, variant_sku: "SKU-1", size: "30", item_name: "Shirt", uom: "pcs", qty: 10, received_qty: null, short_qty: 0, returned_qty: 0, printed_name: null };

function dispatch(over: Record<string, unknown>) {
  return {
    id: 5, dispatch_no: "DSP-0005", so_id: 1, so_no: "SO-0001", channel: "school", ship_to: null, customer_name: "Green School", customer_mobile: null,
    school_id: 1, school_name: "Green School", location_id: 1, location_name: "Warehouse", location_type: "warehouse", status: "packed",
    check_status: "not_checked", barcode_status: "barcoded", received_by_name: null, checked_by_name: null, checked_at: null, check_note: null,
    packed_by_name: "Ravi", packed_at: "2026-11-22 10:00:00", dispatch_date: null, carrier: null, tracking_no: null, delivery_note: null, delivered_at: null,
    delivery_proof: null, invoice_id: 9, invoice_no: "INV-9", invoice_total: 4200, transporter_id: null, transporter_name: null, vehicle_no: null, lr_no: null,
    lr_date: null, distance_km: null, ewb_no: null, ewb_date: null, lines: [line], ...over,
  };
}

function open() {
  render(<MemoryRouter><DispatchDrawer id={5} onClose={() => {}} /></MemoryRouter>);
}

beforeEach(() => { state.posts = []; });
afterEach(cleanup);

describe("Dispatch drawer — undoing a dispatch", () => {
  it("lets a packed dispatch be cancelled with a reason alone", async () => {
    state.d = dispatch({ status: "packed" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: /cancel this dispatch/i }));
    expect(screen.queryByLabelText(/custody proof/i)).toBeNull();
    fireEvent.change(await screen.findByLabelText(/^why/i), { target: { value: "Packed against the wrong order" } });
    fireEvent.click(screen.getByRole("button", { name: /^cancel the dispatch$/i }));
    await waitFor(() => expect(state.posts.length).toBe(1));
    expect(state.posts[0].url).toBe("/dispatches/5/cancel");
    expect(state.posts[0].body).toEqual({ reason: "Packed against the wrong order" });
  });

  it("asks for custody proof once the goods are on the road", async () => {
    state.d = dispatch({ status: "in_transit" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: /reverse \(on the road\)/i }));
    expect(await screen.findByLabelText(/custody proof/i)).toBeTruthy();
  });

  it("offers no undo for a delivery the school has counted, and says a reversal is waiting for approval", async () => {
    state.d = dispatch({ status: "delivered", check_status: "checked" });
    open();
    await screen.findByText("DSP-0005");
    expect(screen.queryByRole("button", { name: /cancel this dispatch|reverse \(on the road\)/i })).toBeNull();
    cleanup();
    state.d = dispatch({ status: "in_transit", cancel_reason: "Truck turned back", cancel_approval: { id: 3, request_no: "APR-3", status: "pending", reason: null, decision_note: null } });
    open();
    expect(await screen.findByText(/waiting for a second person to approve/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /reverse \(on the road\)/i })).toBeNull();
  });
});

describe("Dispatch drawer — settling a shortage", () => {
  it("shows the settle button only for a short delivery and shows what each short line became", async () => {
    state.d = dispatch({
      status: "delivered", check_status: "short",
      lines: [{ ...line, received_qty: 7, short_qty: 3, shortage_resolved_qty: 0 }, { ...line, id: 12, size: "32", received_qty: 4, short_qty: 6, shortage_resolved_qty: 6, shortage_action: "credit_note", shortage_credit_note_no: "CN-77" }],
    });
    open();
    expect(await screen.findByRole("button", { name: /settle the shortage/i })).toBeTruthy();
    expect(screen.getByText(/not settled yet/i)).toBeTruthy();
    expect(screen.getByText(/CN-77/)).toBeTruthy();
  });

  it("sends only the lines the person chose, with the action and count", async () => {
    state.d = dispatch({ status: "delivered", check_status: "short", lines: [{ ...line, received_qty: 7, short_qty: 3, shortage_resolved_qty: 0 }] });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /settle the shortage/i }));
    const pick = await screen.findByLabelText(/settle shirt by/i);
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole("option", { name: "Credit note" }));
    fireEvent.click(screen.getByRole("button", { name: /^settle$/i }));
    await waitFor(() => expect(state.posts.length).toBe(1));
    expect(state.posts[0].url).toBe("/dispatches/5/resolve-shortage");
    expect(state.posts[0].body.lines).toEqual([{ dispatch_line_id: 11, action: "credit_note", qty: 3 }]);
  });
});
