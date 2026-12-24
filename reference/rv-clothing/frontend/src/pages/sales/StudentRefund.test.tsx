import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeLocations, scopeUser } from "@/test/scopeFixtures";
import { MoneyDialog, type StudentDetail } from "./Students";

const { get, post } = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue({ data: [{ id: 16, so_no: "SO-00016", order_date: "2026-12-05" }], pagination: { total: 1 } }),
  post: vi.fn().mockResolvedValue({ data: {} }),
}));

vi.mock("@/lib/api/admin", () => ({ api: { get, post } }));
vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ locations: scopeLocations, stockLocations: scopeLocations }),
}));

it("sends the selected student order and UPI reference with a refund request", async () => {
  const student = { id: 42, name: "Arun K", balance: 700 } as StudentDetail;
  render(<MemoryRouter><AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true } }}>
    <MoneyDialog kind="refund" student={student} onClose={vi.fn()} onDone={vi.fn()} />
  </AuthContext.Provider></MemoryRouter>);

  fireEvent.click(screen.getByRole("combobox", { name: /Sales order/ }));
  fireEvent.click(await screen.findByText("SO-00016"));
  expect(get).toHaveBeenCalledWith("/students/42/orders", expect.objectContaining({ page: 1 }));
  fireEvent.click(screen.getByRole("radio", { name: "UPI" }));
  fireEvent.change(screen.getByLabelText("Payment reference"), { target: { value: "UPI-REF-104" } });
  fireEvent.change(screen.getByRole("textbox", { name: /Reason/ }), { target: { value: "Admission cancelled" } });
  fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/students/42/refund-request",
    expect.objectContaining({ sales_order_id: 16, reference: "UPI-REF-104", method: "upi" }),
    expect.objectContaining({ idempotencyKey: expect.any(String) })));
});
