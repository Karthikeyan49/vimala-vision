import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import TallyExport from "./TallyExport";

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get, put }, listFetcher: vi.fn() }));
vi.mock("@/hooks/useServerList", () => ({ useServerList: () => ({ reload: vi.fn() }) }));

const preview = {
  count: 0, amount: 0, warnings: [], skipped: [], previous_exports: [], sample: [], by_type: {},
  money_reconciliation: { accounts: [{ account_id: 1, account: "Counter cash", book_in: 5, export_in: 0, difference_in: 5, book_out: 0, export_out: 0, difference_out: 0 }] },
};
const mapping = {
  company: "", ledgers: [{ key: "sales", label: "Sales", ledger_name: "Custom sales", default: "Sales", group: "Sales Accounts" }],
  accounts: [], categories: [], versions: { sales: 2 },
};

it("shows bridge reconciliation and saves a blank mapping as a reset", async () => {
  let reset = false;
  put.mockImplementation(async () => { reset = true; return { data: {} }; });
  get.mockImplementation(async (path: string) => ({ data: path === "/tally/preview" ? preview : {
    ...mapping, can_manage: true, ledgers: reset ? [{ ...mapping.ledgers[0], ledger_name: "Sales" }] : mapping.ledgers,
  } }));
  render(<MemoryRouter><TallyExport /></MemoryRouter>);
  expect(await screen.findByText("Money account reconciliation")).toBeInTheDocument();
  expect(screen.getByText("Counter cash")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Ledger names" }));
  const sales = await screen.findByRole("textbox", { name: "Sales" });
  expect(sales).toHaveValue("Custom sales");
  fireEvent.change(sales, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save ledger names" }));
  await waitFor(() => expect(put).toHaveBeenCalledWith("/tally/ledgers", expect.objectContaining({
    map: { sales: "" }, versions: { sales: 2 },
  })));
  await waitFor(() => expect(sales).toHaveValue("Sales"));
});

it("renders read-only ledger names when the API disallows edits", async () => {
  get.mockImplementation(async (path: string) => ({ data: path === "/tally/preview" ? preview : { ...mapping, can_manage: false } }));
  render(<MemoryRouter><TallyExport /></MemoryRouter>);
  fireEvent.click(screen.getByRole("tab", { name: "Ledger names" }));
  expect(await screen.findByText("Custom sales")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Sales" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save ledger names" })).toBeNull();
});
