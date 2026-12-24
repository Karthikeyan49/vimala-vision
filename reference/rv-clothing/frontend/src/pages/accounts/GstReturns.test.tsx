import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import GstReturns from "./GstReturns";

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get, put } }));

it("submits a period and tax head without applying pending worksheet credit", async () => {
  const month = "2023-06";
  const zero = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const liability = { ...zero, igst: 100 };
  let saved = false;
  put.mockImplementation(async () => { saved = true; return { message: "Worksheet input submitted for review" }; });
  get.mockImplementation(async (path: string) => {
    if (path === "/gst/gstr1") return { data: { month, sections: {}, net: zero, warnings: [], tool_columns: {} } };
    if (path === "/gst/purchase-register") return { data: { rows: [], warnings: [] } };
    return { data: {
      month, output_tax: 100, input_tax: 0, warnings: [],
      outward: { a_taxable: liability, b_zero_rated: zero, c_nil_exempt: zero, d_reverse_charge: zero, e_non_gst: zero },
      inter_state_unregistered: [],
      itc: { a5_all_other: zero, b2_reversed_others: zero, c_net: zero, d_ineligible: zero },
      tax_payable: { liability, cash: liability, cash_total: 100, itc_used: { igst: zero, cgst: zero, sgst: zero }, itc_carried: zero },
      worksheet: {
        inputs: saved ? { igst: { opening_itc: 80, adjustment: -10, reason: "Previous period", version: 1, entered_by: 7, pending: true } } : {},
        document_itc: zero, adjusted_itc: zero, can_manage: true, user_id: 7, pending_review: saved ? 1 : 0,
      },
    } };
  });
  render(<MemoryRouter initialEntries={[`/accounts/gst?month=${month}`]}><GstReturns /></MemoryRouter>);
  fireEvent.click(screen.getByRole("tab", { name: /GSTR-3B/ }));
  fireEvent.change(await screen.findByLabelText("IGST opening ITC"), { target: { value: "80" } });
  fireEvent.change(screen.getByLabelText("IGST adjustment"), { target: { value: "-10" } });
  fireEvent.change(screen.getByLabelText(/IGST reason/), { target: { value: "Previous period" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Submit for review" })[0]);
  await waitFor(() => expect(put).toHaveBeenCalledWith("/gst/gstr3b/worksheet", {
    month, tax_head: "igst", action: "submit", version: 0, opening_itc: 80, adjustment: -10, reason: "Previous period",
  }));
  expect(await screen.findByText(/Pending review: 1/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Approve IGST" })).toBeNull();
});
