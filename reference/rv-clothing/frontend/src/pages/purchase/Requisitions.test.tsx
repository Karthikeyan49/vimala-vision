import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { RecordRoute } from "@/components/erp/recordSurface";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeUser } from "@/test/scopeFixtures";
import { ReqDrawer } from "./Requisitions";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
  listFetcher: () => vi.fn(),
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

vi.mock("@/components/erp/Pickers", () => ({
  PartyPicker: ({
    value,
    onChange,
  }: {
    value?: number | null;
    onChange: (p: { id: number; name: string; lead_days?: number } | null) => void;
  }) => (
    <select
      aria-label="Supplier"
      value={value ?? ""}
      onChange={(e) => {
        const id = e.target.value ? Number(e.target.value) : null;
        onChange(id ? { id, name: "Sri Murugan Textile Mills", lead_days: 7 } : null);
      }}
    >
      <option value="">Choose vendor…</option>
      <option value="4">Sri Murugan Textile Mills</option>
    </select>
  ),
  VariantPicker: () => null,
  LocationSelect: ({ value, onChange }: { value: number | null; onChange: (id: number | null) => void }) => (
    <select aria-label="Deliver to" value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="1">Karur Warehouse</option>
    </select>
  ),
}));

function PoRouteProbe() {
  const loc = useLocation();
  return <div data-testid="po-route">{`${loc.pathname}${loc.search}`}</div>;
}

describe("CF-2: Requisition Create PO redirects with ?confirm=place", () => {
  const perms: PermissionKey[] = ["purchase.view", "purchase.manage", "purchase.requisition"];

  beforeEach(() => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/requisitions/7") {
        return Promise.resolve({
          data: {
            id: 7,
            req_no: "REQ-0007",
            location_id: 1,
            location_name: "Karur Warehouse",
            location_type: "warehouse",
            needed_by: "2026-12-25",
            priority: "normal",
            status: "approved",
            source: "production_plan",
            notes: "For SPP-0003",
            approval_id: null,
            reject_note: null,
            close_reason: null,
            requested_by: 1,
            requested_by_name: "Owner",
            created_at: "2026-12-06 10:00:00",
            version: 1,
            est_value: 5000,
            lines: [
              {
                id: 71,
                variant_id: 501,
                label: "Blue Check Fabric",
                uom: "m",
                qty: 50,
                ordered_qty: 0,
                closed_qty: 0,
                covered_qty: 0,
                pending_qty: 50,
                est_rate: 100,
                notes: "SPP-0003",
                covered_by_transfer_no: null,
                stock_elsewhere: [],
              },
            ],
            pos: [],
            rfqs: [],
          },
        });
      }
      if (path === "/vendor-rates") {
        return Promise.resolve({
          data: {
            rates: {
              "501": {
                suggested: { rate: 100, discount_pct: 0, tax_rate: 5, source: "last_po" },
                last_po: { po_no: "PO-0001" },
                best_quote: null,
              },
            },
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockResolvedValue({
      data: { po: { id: 44, po_no: "PO-00044", status: "draft" } },
      message: "Draft PO created from REQ-0007",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("navigates to /purchase/orders/{id}?confirm=place after creating a draft PO", async () => {
    const user = { ...scopeUser, user_id: 1, role: "owner" as const, permissions: perms };
    render(
      <MemoryRouter initialEntries={["/purchase/requisitions/7"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            user,
            role: "owner",
            permissions: perms,
            can: (req) => hasPermission(perms, req),
          }}
        >
          <Routes>
            <Route
              path="/purchase/requisitions/:id"
              element={
                <RecordRoute backTo="/purchase/requisitions" backLabel="Requisitions" code="PU-03">
                  <ReqDrawer id={7} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} />
                </RecordRoute>
              }
            />
            <Route path="/purchase/orders/:id" element={<PoRouteProbe />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const createPoBtn = await screen.findByRole("button", { name: /Create PO/i });
    fireEvent.click(createPoBtn);

    const heading = await screen.findByRole("heading", { name: /Create PO from/ });
    const form = heading.closest("form") as HTMLFormElement;
    fireEvent.change(within(form).getByLabelText("Supplier"), { target: { value: "4" } });
    const submitBtn = within(form).getByRole("button", { name: "Create draft PO" });
    await waitFor(() => expect(submitBtn).toBeEnabled());
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/requisitions/7/to-po",
        expect.objectContaining({ supplier_id: 4 }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    expect(await screen.findByTestId("po-route")).toHaveTextContent("/purchase/orders/44?confirm=place");
  });
});
