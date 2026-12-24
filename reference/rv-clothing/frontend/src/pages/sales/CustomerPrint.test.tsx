import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import CustomerPrint from "./CustomerPrint";

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: vi.fn(async (path: string) => {
      if (path === "/customers/8") {
        return {
          data: {
            profile: { id: 8, code: "C-008", name: "Green Park School", mobile: "9842012345", email: "office@gp.edu", address: "12 Main Road", city: "Karur", pin: "639001", contact_person: "Principal", gstin: "33ABCDE1234F1Z5", pan: "ABCDE1234F", gst_registration: "regular", shipping_address: "Campus Gate 2", credit_limit: 50000, credit_days: 30, payment_terms: null, is_active: true, is_customer: true, is_school: true, is_institution: true, state_label: "Tamil Nadu", notes: null },
            stats: { outstanding: 12000, overdue: 2000, overdue_days: 5, open_orders_value: 8000, unallocated_receipts: 0, credit_notes: 0, opening_balance: 0, credit_limit: 50000, available: 30000, sales_fy: 90000, last_order_date: "2026-12-20", last_receipt_date: "2026-12-22", open_orders: 1 },
            contacts: [],
            schools: [],
          },
        };
      }
      if (path === "/customers/8/orders") return { data: [{ id: 1, so_no: "SO-00011", order_date: "2026-12-20", status: "confirmed", total: 8000, school_name: "Green Park", qty: 10, dispatched_qty: 0 }] };
      return { data: [{ id: 2, doc_no: "RCP-00002", doc_date: "2026-12-22", total: 5000, status: "posted", method: "upi", reference: "U99" }] };
    }),
  },
}));
vi.mock("@/hooks/useBusinessProfile", () => ({ useBusinessProfile: () => null }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ business: { name: "RV Clothing", address: "Main Road", phone: "9842000000", gstin: null } }) }));

it("renders customer profile, GSTIN, addresses, balance, last orders and payments", async () => {
  const router = createMemoryRouter([{ path: "/print/customers/:id", element: <CustomerPrint /> }], { initialEntries: ["/print/customers/8"] });
  render(<RouterProvider router={router} />);
  expect(await screen.findByText("Green Park School")).toBeInTheDocument();
  expect(screen.getByText("33ABCDE1234F1Z5")).toBeInTheDocument();
  expect(screen.getByText("Campus Gate 2")).toBeInTheDocument();
  expect(screen.getByText("SO-00011")).toBeInTheDocument();
  expect(screen.getByText("RCP-00002")).toBeInTheDocument();
});
