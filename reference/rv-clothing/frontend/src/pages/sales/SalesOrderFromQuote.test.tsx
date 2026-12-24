import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, PERMISSIONS, type PermissionKey } from "@/lib/permissions";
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
    options: (list: string) =>
      list === "order_channels"
        ? [{ value: "school", label: "School" }, { value: "wholesale", label: "Wholesale" }]
        : [{ value: "school", label: "School" }],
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

import type { QuotationV2 } from "@/pages/teams/Leads";
import SalesOrderDetailPage from "./SalesOrderDetailPage";
import SalesOrderFormPage from "./SalesOrderFormPage";
import type { SoDetail } from "./SalesOrders";

function makeSo(over: Partial<SoDetail> = {}): SoDetail {
  return {
    id: 55,
    so_no: "SO-2026-0055",
    channel: "school",
    party_id: 10,
    customer_name: "Sri Vidya Mandir",
    customer_mobile: "9876543210",
    customer_gstin: null,
    school_id: 1,
    school_name: "Green Park",
    ship_to: "Karur",
    fulfil_location_id: 1,
    location_name: "Main Warehouse",
    order_date: "2026-05-01",
    required_date: "2026-06-01",
    discount_amount: 0,
    delivery_method: "Transport",
    advance_amount: 0,
    customer_po_ref: null,
    notes: null,
    subtotal: 1000,
    tax_amount: 50,
    total: 1050,
    status: "confirmed",
    external_order_id: null,
    source: "manual",
    cancel_reason: null,
    created_by_name: "Owner",
    version: 1,
    overdue: false,
    short_qty: 0,
    collect_location_id: null,
    collect_location_name: null,
    collect_from: null,
    salesperson_id: null,
    salesperson_name: null,
    quotation_id: null,
    quotation_no: null,
    revision_no: 0,
    revised_at: null,
    hold_note: null,
    credit_overridden: false,
    credit: null,
    credit_approval: null,
    revisions: [],
    student_id: null,
    student_name: null,
    student_code: null,
    student_advance: null,
    pipeline: { goods: [], money: { total: 1050, advance: 0, paid: 0, balance: 1050 }, collect: { location_id: null, location_name: null, from: null } },
    reservation_log: [],
    lines: [],
    work_orders: [],
    tracking: [],
    progress: { stage: "Confirmed", with: [], pending_qty: 0, open_cards: 0 },
    purchase_orders: [],
    measured_people: 0,
    dispatches: [],
    invoices: [],
    ...over,
  };
}

function Harness({
  children,
  path,
  state,
  perms = [...PERMISSIONS],
}: {
  children: ReactNode;
  path: string;
  state?: unknown;
  perms?: PermissionKey[];
}) {
  const user = { ...scopeUser, permissions: perms };
  return (
    <MemoryRouter initialEntries={state ? [{ pathname: path.split("?")[0], search: path.includes("?") ? `?${path.split("?")[1]}` : "", state }] : [path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          permissions: perms,
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>{children}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

it("adds a sales order's lines to a draft PO chosen for the same supplier and location", async () => {
  const so = makeSo({ tracking: [{
    id: 71, variant_id: 5, label: "Shirt M", item_name: "Shirt", size: "M", qty: 3, reserved_qty: 0, dispatched_qty: 0,
    fulfilment: "buy", method_label: "Buy and sell", fit_type: "standard", line_note: null, pattern_name: null,
    po_qty: 0, po_received: 0, po_nos: null, wo_planned: 0, wo_good: 0, wo_rejected: 0, wo_nos: null, people: 0, pending_qty: 3, state: "To buy",
  }] });
  apiGetMock.mockImplementation(async (url: string) => {
    if (url === "/sales-orders/55") return { data: so };
    if (url === "/parties/search") return { data: [{ id: 14, code: "V-14", name: "Uniform Supplier" }], pagination: { total: 1 } };
    if (url === "/purchase-orders") return { data: [{ id: 8, po_no: "PO-00008", expected_date: "2026-05-31" }], pagination: { total: 1 } };
    return { data: [] };
  });
  apiPostMock.mockResolvedValue({ data: { po: { id: 8 }, order: so } });
  render(<Harness path="/sales/orders/55"><Routes><Route path="/sales/orders/:id" element={<SalesOrderDetailPage />} /></Routes></Harness>);

  fireEvent.click(await screen.findByRole("button", { name: "New purchase order" }));
  const draft = screen.getByRole("combobox", { name: /Purchase order/ });
  expect(draft).toBeDisabled();
  fireEvent.click(screen.getByRole("combobox", { name: /^Supplier/ }));
  fireEvent.click(await screen.findByRole("option", { name: /Uniform Supplier/ }));
  // The draft list loads for the chosen supplier; the picker opens once it is enabled.
  await waitFor(() => expect(draft).not.toBeDisabled());
  fireEvent.click(draft);
  fireEvent.click(await screen.findByRole("option", { name: /PO-00008/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add to this purchase order" }));

  expect(apiGetMock).toHaveBeenCalledWith("/purchase-orders", expect.objectContaining({ status: "draft", supplier_id: 14, location_id: 1 }));
  await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith("/sales-orders/55/purchase", expect.objectContaining({
    supplier_id: 14, po_id: 8, lines: [{ so_line_id: 71, qty: 3, rate: null }],
  }), expect.any(Object)));
});

describe("Sales Order header 'From quote' link (SL1 rec. 3)", () => {
  beforeEach(() => {
    cleanup();
    apiGetMock.mockReset();
    apiPostMock.mockReset();
  });

  it("shows a 'From quote Q-…' link to the quotation when the SO came from a Teams quotation", async () => {
    apiGetMock.mockResolvedValue({
      data: makeSo({ quotation_id: 42, quotation_no: "Q-2026-0042" }),
    });

    render(
      <Harness path="/sales/orders/55">
        <Routes>
          <Route path="/sales/orders/:id" element={<SalesOrderDetailPage />} />
        </Routes>
      </Harness>,
    );

    const quoteLink = await screen.findByRole("link", { name: "Q-2026-0042" });
    expect(quoteLink).toHaveAttribute("href", "/teams/leads/quotations/42");
    expect(quoteLink.parentElement?.textContent).toContain("From quote Q-2026-0042");
  });

  it("shows plain 'From quote' text without a link when the user lacks leads.view, and omits it when not converted", async () => {
    apiGetMock.mockResolvedValue({
      data: makeSo({ quotation_id: 42, quotation_no: "Q-2026-0042" }),
    });

    render(
      <Harness path="/sales/orders/55" perms={["sales.view"]}>
        <Routes>
          <Route path="/sales/orders/:id" element={<SalesOrderDetailPage />} />
        </Routes>
      </Harness>,
    );

    expect(await screen.findByText(/From quote/)).toHaveTextContent("From quote Q-2026-0042");
    expect(screen.queryByRole("link", { name: "Q-2026-0042" })).not.toBeInTheDocument();

    cleanup();
    apiGetMock.mockResolvedValue({ data: makeSo({ quotation_id: null, quotation_no: null }) });
    render(
      <Harness path="/sales/orders/55">
        <Routes>
          <Route path="/sales/orders/:id" element={<SalesOrderDetailPage />} />
        </Routes>
      </Harness>,
    );

    await screen.findByRole("heading", { name: "SO-2026-0055" });
    expect(screen.queryByText(/From quote/)).not.toBeInTheDocument();
  });

  it("QA2-D7: prefills school_id and channel=school on SalesOrderFormPage from prefillQuotation state", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/sales-orders/options") {
        return Promise.resolve({ data: { freight_tax_rate: 18 } });
      }
      return Promise.resolve({ data: [] });
    });
    const quote: Partial<QuotationV2> = {
      id: 42,
      quote_no: "Q-2026-0042",
      lead_id: 7,
      opportunity_id: null,
      lead_org_type: "school",
      party_id: 10,
      party_name: "Green Park Educational Trust",
      school_id: 5,
      customer_name: "Green Park Educational Trust",
      customer_city: "Karur",
      customer_address: "Main Road",
      notes: "Quoted rates",
      lines: [
        {
          id: 1,
          variant_id: 201,
          item_id: 20,
          description: "Uniform Shirt · 30",
          uom: "pc",
          qty: 50,
          rate: 432,
          tax_rate: 5,
          amount: 21600,
        },
      ],
    };

    render(
      <Harness path="/sales/orders/new" state={{ prefillQuotation: quote }}>
        <Routes>
          <Route path="/sales/orders/new" element={<SalesOrderFormPage />} />
        </Routes>
      </Harness>,
    );

    const channelTrigger = await screen.findByLabelText(/Channel/i);
    const schoolTrigger = screen.getByRole("combobox", { name: /^School\b/ });
    expect(channelTrigger).toHaveTextContent("School");
    expect(schoolTrigger).toHaveTextContent("Green Park Public School");
    expect(screen.getByDisplayValue("432")).toBeInTheDocument();
  });

  it("QA2-D7: hydrates school_id and channel=school from ?quotation_id= query param", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/quotations/42") {
        return Promise.resolve({
          data: {
            id: 42,
            quote_no: "Q-2026-0042",
            lead_id: 7,
            opportunity_id: null,
            lead_org_type: "school",
            party_id: 10,
            party_name: "Green Park Educational Trust",
            school_id: 5,
            customer_name: "Green Park Educational Trust",
            customer_city: "Karur",
            customer_address: null,
            notes: "Won quote",
            lines: [
              {
                id: 2,
                variant_id: 202,
                item_id: 20,
                description: "Uniform Shirt · 32",
                uom: "pc",
                qty: 40,
                rate: 432,
                tax_rate: 5,
                amount: 17280,
              },
            ],
          },
        });
      }
      if (url === "/sales-orders/options") {
        return Promise.resolve({ data: { freight_tax_rate: 18 } });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/sales/orders/new?party_id=10&quotation_id=42">
        <Routes>
          <Route path="/sales/orders/new" element={<SalesOrderFormPage />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/quotations/42");
    });

    const channelTrigger = await screen.findByLabelText(/Channel/i);
    const schoolTrigger = screen.getByRole("combobox", { name: /^School\b/ });
    expect(channelTrigger).toHaveTextContent("School");
    expect(schoolTrigger).toHaveTextContent("Green Park Public School");
    expect(await screen.findByDisplayValue("432")).toBeInTheDocument();
  });
});
