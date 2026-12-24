import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import SalesReturnDetailPage from "./SalesReturnDetailPage";

const get = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...args: unknown[]) => get(...args) } }));

it("shows the credit voucher and its original amount on the return", async () => {
  get.mockResolvedValue({
    data: {
      id: 10, return_no: "SRN-00008", source_type: "pos_bill", source_id: 12, source_no: "POS-00012", location_name: "Karur Shop",
      return_date: "2026-12-05", status: "restocked", reason: "Colour", lines: [],
      refund_type: "none", refund_amount: 0, voucher: { id: 3, code: "CV-XCTE", amount: 70, status: "redeemed" },
    },
  });
  render(<MemoryRouter initialEntries={["/sales/dispatch/returns/10"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, can: () => true }}>
      <Routes><Route path="/sales/dispatch/returns/:id" element={<SalesReturnDetailPage />} /></Routes>
    </AuthContext.Provider>
  </MemoryRouter>);
  const link = await screen.findByRole("link", { name: /Credit voucher CV-XCTE · ₹70/ });
  expect(link).toHaveAttribute("href", "/sales/vouchers/3");
  expect(screen.getByText("Refund / credit")).toBeInTheDocument();
});
