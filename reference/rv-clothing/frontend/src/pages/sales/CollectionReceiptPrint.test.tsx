import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import CollectionReceiptPrint from "./CollectionReceiptPrint";

const receipt = {
  business: { name: "RV Clothing", trade_name: "RV Clothing", address: "Main Road", phone: "9842000000", email: null, website: null, gstin: "33ABCDE1234F1Z5", pan: null, state_code: "33", state_label: "Tamil Nadu", bank: { name: null, account: null, ifsc: null, branch: null }, upi_id: null, terms: null, declaration: null, signatory: null, footer: "Thank you", copies: 1, paper: "A5" },
  handover: { id: 12, dispatch_no: "DSP-00012", date: "2026-12-24", delivered_at: "2026-12-24 11:30:00", location_id: 2, location_name: "Karur Shop", location_address: "Bus Stand Road", handed_over_by_name: "Meena", unpaid_allowed: null, unpaid_reason: null, unpaid_allowed_by_name: null, so_id: 5, so_no: "SO-00005", so_status: "part_dispatched" },
  customer: { name: "Kumar", mobile: "9842012345" },
  student: { id: 9, name: "Arun", phone: "9842012345", dhobi_no: "1234", class_name: "5 A", section: "A", school_name: "Green Park" },
  items: [{ id: 1, variant_id: 10, item_name: "Shirt", size: "30", uom: "pc", qty: 2 }],
  payment: {
    total: 1000, credited: 0, paid_before: 300,
    paid_before_items: [{ id: 1, receipt_no: "ORP-00001", kind: "advance", method: "cash", amount: 300, reference: null, location_name: "Namakkal Shop", by_name: "Ravi", created_at: "2026-12-20 10:00:00" }],
    student_credit: 0, legacy_advance: 0, other_allocated: 0,
    paid_now: [
      { id: 2, receipt_no: "ORP-00002", kind: "balance", method: "cash", amount: 200, reference: null, location_name: "Karur Shop", by_name: "Meena", created_at: "2026-12-24 11:30:00" },
      { id: 3, receipt_no: "ORP-00003", kind: "balance", method: "upi", amount: 300, reference: "UPI-55", location_name: "Karur Shop", by_name: "Meena", created_at: "2026-12-24 11:30:00" },
    ],
    paid_now_by_mode: [{ method: "cash", amount: 200 }, { method: "upi", amount: 300 }],
    paid_now_total: 500, balance_after: 200, current_balance: 200,
  },
};

vi.mock("@/lib/api/admin", () => ({ api: { get: vi.fn(async () => ({ data: receipt })) } }));
vi.mock("@/hooks/useBusinessProfile", () => ({ useBusinessProfile: () => null }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ business: { name: "RV Clothing", address: "Main Road", phone: "9842000000", gstin: null } }) }));

it("renders the collection receipt and switches between A5 and 80 mm", async () => {
  const router = createMemoryRouter([{ path: "/print/collections/:id", element: <CollectionReceiptPrint /> }], { initialEntries: ["/print/collections/12"] });
  render(<RouterProvider router={router} />);
  expect(await screen.findByText("DSP-00012")).toBeInTheDocument();
  expect(screen.getByText("Arun")).toBeInTheDocument();
  expect(screen.getByText(/UPI-55/)).toBeInTheDocument();
  expect(screen.getByText("Meena")).toBeInTheDocument();
  expect(screen.getByText("Receiver's signature")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "80 mm" }));
  expect(screen.getByText("Received by")).toBeInTheDocument();
  expect(screen.getByText("Handed over by")).toBeInTheDocument();
});
