import { useEffect, useRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { settleDialog } from "@/lib/confirm";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeUser } from "@/test/scopeFixtures";
import PurchaseOrderDetail from "./PurchaseOrderDetail";
import type { PoDetail } from "./poTypes";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}));

vi.mock("@/lib/api/files", () => ({
  filesApi: { list: vi.fn().mockResolvedValue([]) },
}));

vi.mock("@/lib/workspaceTabs", () => ({
  setTabTitle: vi.fn(),
}));

vi.mock("./AttachmentsPanel", () => ({
  AttachmentsPanel: () => null,
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: scopeLocations,
    locations: scopeLocations,
    refresh: vi.fn(),
  }),
}));

function makePendingPo(createdBy: number): PoDetail {
  return {
    id: 9,
    po_no: "PO-0009",
    po_date: "2026-12-06",
    expected_date: "2026-12-20",
    status: "pending_approval",
    supplier_id: 4,
    supplier_name: "Lakshmi Mills",
    supplier_gstin: null,
    supplier_mobile: null,
    lead_days: 7,
    location_id: 1,
    location_name: "Karur Warehouse",
    payment_mode: "credit",
    credit_days: 30,
    advance_pct: null,
    payment_terms: null,
    freight: 0,
    tax_amount: 1200,
    subtotal: 24000,
    total: 25200,
    notes: null,
    cancel_reason: null,
    created_by: createdBy,
    created_by_name: "Karthi Owner",
    created_at: "2026-12-06 10:00:00",
    overdue: false,
    version: 1,
    revision: 0,
    approval_id: 99,
    approved_by_name: null,
    approved_at: null,
    approved_total: null,
    reject_note: null,
    approval_limit: 5000,
    needs_approval: true,
    rfq_id: null,
    rfq_no: null,
    rate_warnings: [],
    lines: [
      {
        id: 1,
        variant_id: 501,
        item_name: "Navy Shirting Fabric",
        size: null,
        variant_sku: "FAB-01",
        uom: "m",
        item_type: "fabric",
        qty: 200,
        rate: 120,
        discount_pct: 0,
        tax_rate: 5,
        received_qty: 0,
        rejected_qty: 0,
        balance_qty: 200,
        amount: 24000,
        req_no: null,
        req_id: null,
        plan_id: null,
        plan_no: null,
        so_id: null,
        so_no: null,
      },
    ],
    receipts: [],
    bills: [],
    returns: [],
  };
}

function UrlProbe() {
  const loc = useLocation();
  return <div data-testid="current-url">{`${loc.pathname}${loc.search}`}</div>;
}

// As UnsavedChangesGuard does in the app (it needs the app's data router): an address change closes an open pop-up.
function ClosesDialogsOnNavigation() {
  const loc = useLocation();
  const previous = useRef(loc.pathname + loc.search);
  useEffect(() => {
    const next = loc.pathname + loc.search;
    if (previous.current !== next) settleDialog(null);
    previous.current = next;
  }, [loc.pathname, loc.search]);
  return null;
}

function mountPo(
  role: typeof scopeUser.role,
  userId: number,
  perms: PermissionKey[],
  initialUrl = "/purchase/orders/9",
) {
  const user = { ...scopeUser, user_id: userId, role, permissions: perms };
  return render(
    <MemoryRouter initialEntries={[initialUrl]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          role,
          permissions: perms,
          can: (req) => hasPermission(perms, req),
        }}
      >
        <UrlProbe />
        <ClosesDialogsOnNavigation />
        <Routes>
          <Route path="/purchase/orders/:id" element={<PurchaseOrderDetail />} />
          <Route path="/purchase/receipts/new" element={<div>New receipt</div>} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("OA-4: PurchaseOrderDetail self-approval visibility", () => {
  beforeEach(() => {
    apiGetMock.mockResolvedValue({ data: makePendingPo(1) });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows Approve and Reject for owner on own pending PO and hides them for non-owner", async () => {
    mountPo("owner", 1, ["purchase.view", "purchase.manage", "purchase.approve"]);
    expect(await screen.findByRole("button", { name: /^Approve$/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Reject$/ })).toBeEnabled();
    expect(screen.getByText(/As the owner, you can approve it yourself\./)).toBeInTheDocument();

    cleanup();
    mountPo("purchase", 1, ["purchase.view", "purchase.manage", "purchase.approve"]);
    expect(await screen.findByText(/It is placed once someone other than/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Approve$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reject$/ })).toBeNull();
  });
});

describe("Purchase order receipt quantities", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows accepted, awaiting QC and still due before opening Receive", async () => {
    const po = makePendingPo(1);
    po.status = "part_received";
    po.lines[0] = {
      ...po.lines[0], received_qty: 10, balance_qty: 190, pending_qc_qty: 60, still_due_qty: 130,
    };
    apiGetMock.mockResolvedValue({ data: po });
    mountPo("owner", 1, ["purchase.view", "purchase.receive"]);

    const row = within(await screen.findByRole("row", { name: /Navy Shirting Fabric/ }));
    expect(screen.getByRole("columnheader", { name: "Awaiting QC" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Still due" })).toBeInTheDocument();
    expect(row.getByRole("cell", { name: /^10 m/ })).toBeInTheDocument();
    expect(row.getByRole("cell", { name: "60 m" })).toBeInTheDocument();
    expect(row.getByRole("cell", { name: "130 m" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Receive goods" }));
    await waitFor(() => expect(screen.getByTestId("current-url")).toHaveTextContent("/purchase/receipts/new?po=9&from=po"));
  });
});

function makeDraftPo(overrides: Partial<PoDetail> = {}): PoDetail {
  return {
    ...makePendingPo(1),
    id: 34,
    po_no: "PO-00034",
    status: "draft",
    supplier_name: "Sri Murugan Textile Mills",
    total: 50068,
    approval_id: null,
    needs_approval: false,
    plan_id: 3,
    plan_no: "SPP-0003",
    ...overrides,
  };
}

describe("CF-2: PurchaseOrderDetail ?confirm=place, next= bar, and School Job Card back link", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens Place PO pop-up once on ?confirm=place, strips confirm from URL, and places on confirm", async () => {
    const draft = makeDraftPo();
    const ordered = makeDraftPo({ status: "ordered" });
    let placed = false;
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/purchase-orders/34") return Promise.resolve({ data: placed ? ordered : draft });
      return Promise.resolve({ data: draft });
    });
    apiPostMock.mockImplementation(() => {
      placed = true;
      return Promise.resolve({ data: ordered, message: "Purchase order placed" });
    });

    mountPo("owner", 1, ["purchase.view", "purchase.manage"], "/purchase/orders/34?confirm=place");

    // Pop-up opens automatically with the exact wording
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Place PO-00034?")).toBeInTheDocument();
    expect(within(dialog).getByText(/Sri Murugan Textile Mills will be placed or sent for approval\./)).toBeInTheDocument();

    // The pop-up stays open (an address change would close it), and confirm=place stays until it closes
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByTestId("current-url").textContent).toBe("/purchase/orders/34?confirm=place");

    // Confirming calls /place, then confirm=place is stripped from the URL
    fireEvent.click(within(dialog).getByRole("button", { name: "Place order" }));
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/purchase-orders/34/place", {});
    });
    await waitFor(() => {
      expect(screen.getByTestId("current-url").textContent).toBe("/purchase/orders/34");
    });

    // Back link to School Job Card is shown
    const planLink = await screen.findByRole("link", { name: "SPP-0003" });
    expect(planLink).toHaveAttribute("href", "/production/plans/3");
    expect(screen.getByText(/From School Job Card/)).toBeInTheDocument();
  });

  it("leaves PO as draft when Cancel is clicked on the ?confirm=place pop-up", async () => {
    apiGetMock.mockResolvedValue({ data: makeDraftPo() });
    mountPo("owner", 1, ["purchase.view", "purchase.manage"], "/purchase/orders/34?confirm=place");

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(apiPostMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Place order/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("current-url").textContent).toBe("/purchase/orders/34");
    });
  });

  it("does not open pop-up for an already placed PO or a user without purchase.manage", async () => {
    // 1. Placed PO
    apiGetMock.mockResolvedValue({ data: makeDraftPo({ status: "ordered" }) });
    mountPo("owner", 1, ["purchase.view", "purchase.manage"], "/purchase/orders/34?confirm=place");
    expect(await screen.findByRole("heading", { name: "PO-00034" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("link", { name: "SPP-0003" })).toHaveAttribute("href", "/production/plans/3");

    // 2. Draft PO without purchase.manage
    cleanup();
    apiGetMock.mockResolvedValue({ data: makeDraftPo({ status: "draft" }) });
    mountPo("production", 2, ["purchase.view"], "/purchase/orders/34?confirm=place");
    expect(await screen.findByRole("heading", { name: "PO-00034" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows the blue next bar after pop-up closes and advances to the next draft with ?confirm=place&next=", async () => {
    const po34 = makeDraftPo({ id: 34, po_no: "PO-00034" });
    const po35 = makeDraftPo({ id: 35, po_no: "PO-00035" });
    const po36 = makeDraftPo({ id: 36, po_no: "PO-00036" });
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/purchase-orders/34") return Promise.resolve({ data: po34 });
      if (path === "/purchase-orders/35") return Promise.resolve({ data: po35 });
      if (path === "/purchase-orders/36") return Promise.resolve({ data: po36 });
      return Promise.resolve({ data: po34 });
    });

    mountPo("owner", 1, ["purchase.view", "purchase.manage"], "/purchase/orders/34?confirm=place&next=35,36");

    // First pop-up opens for PO-00034; blue next bar waits until it closes
    const dlg1 = await screen.findByRole("alertdialog");
    expect(within(dlg1).getByText("Place PO-00034?")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "More draft purchase orders" })).toBeNull();

    fireEvent.click(within(dlg1).getByRole("button", { name: "Cancel" }));

    // Blue bar appears with both remaining PO numbers
    const bar = await screen.findByRole("region", { name: "More draft purchase orders" });
    await waitFor(() => {
      expect(bar).toHaveTextContent("2 more draft POs from SPP-0003: PO-00035, PO-00036");
    });

    // Click Next -> opens PO-00035 with ?confirm=place&next=36 and pops up Place PO-00035?
    fireEvent.click(within(bar).getByRole("button", { name: "Next →" }));
    const dlg2 = await screen.findByRole("alertdialog");
    expect(within(dlg2).getByText("Place PO-00035?")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByTestId("current-url").textContent).toBe("/purchase/orders/35?confirm=place&next=36");
    fireEvent.click(within(dlg2).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.getByTestId("current-url").textContent).toBe("/purchase/orders/35?next=36");
    });
  });
});
