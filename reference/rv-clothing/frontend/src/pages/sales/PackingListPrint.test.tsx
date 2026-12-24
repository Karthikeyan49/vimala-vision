import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { OrderPackingListPrint } from "./PackingListPrint";

const packing = {
  order: { id: 4, so_no: "SO-00004", order_date: "2026-12-20", required_date: "2026-12-30", party_name: "Green Park Trust", school_name: "Green Park" },
  dispatch: null,
  partial_lines: [],
  groups: [
    {
      class_name: "2 A",
      student_count: 1,
      total_qty: 2,
      rows: [{ record_id: 1, record_no: "MEA-1", customer_id: 10, student_name: "Arun", student_code: "ST-1", admission_no: "A1", dhobi_no: null, class_name: "2 A", class_label: "2", section: "A", gender: "male", item_name: "Shirt", pattern_name: "Regular", size: "28", fit_type: "custom", measurement_text: "Chest 28", qty: 2, instructions: "Loose" }],
    },
  ],
  rows: [],
  totals: { students: 1, pieces: 2 },
};

vi.mock("@/lib/api/admin", () => ({ api: { get: vi.fn(async () => ({ data: packing })) } }));
vi.mock("@/hooks/useBusinessProfile", () => ({ useBusinessProfile: () => null }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ business: { name: "RV Clothing", address: "Main Road", phone: "9842000000", gstin: null } }) }));

it("renders the packing list grouped by class with tick box and CSV button", async () => {
  const router = createMemoryRouter([{ path: "/print/sales-orders/:id/packing-list", element: <OrderPackingListPrint /> }], { initialEntries: ["/print/sales-orders/4/packing-list"] });
  render(<RouterProvider router={router} />);
  expect(await screen.findByText("Class 2 A")).toBeInTheDocument();
  expect(screen.getByText("Arun")).toBeInTheDocument();
  expect(screen.getByText("Chest 28")).toBeInTheDocument();
  expect(screen.getByText("☐")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Download CSV/i })).toBeInTheDocument();
});
