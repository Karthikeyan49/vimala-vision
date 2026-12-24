import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormRoute } from "@/components/erp/formSurface";
import { ScopeHarness, scopeLocations, scopeReference } from "@/test/scopeFixtures";
import type { RefLocation } from "@/types/common";
import { PoForm } from "./PoForm";
import { ReceiveDialog } from "./ReceiveDialog";
import { DirectReceiptDialog, GrnDrawer } from "./GoodsReceipts";
import { SUPPLIER_DOC_RULE } from "./PurchaseLocations";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const locations: RefLocation[] = [
  ...scopeLocations,
  { ...scopeLocations[0], id: 11, code: "UNIT", type: "unit", name: "Karur Sewing Unit" },
  { ...scopeLocations[0], id: 12, code: "JW", type: "unit", party_id: 15, name: "Erode Job Worker" },
  { ...scopeLocations[0], id: 13, code: "SCHOOL", type: "school", name: "Green Park School Stockroom" },
];

vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ ...scopeReference, locations }) }));
vi.mock("@/lib/api/admin", () => ({ api: { get, post }, listFetcher: (path: string) => (params: unknown) => get(path, params) }));
vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));

describe("Purchase destinations", () => {
  beforeEach(() => {
    get.mockReset().mockImplementation((path: string, params?: { location_id?: number }) => {
      const data = path === "/goods-receipts/work-cards" && (params?.location_id === 11 || params?.location_id === 12)
        ? [{ id: 37, wo_no: "WO-37", style_name: "Shirt" }] : [];
      return Promise.resolve({ data, pagination: { total: data.length, page: 1, total_pages: 1 } });
    });
    post.mockReset().mockResolvedValue({ data: { id: 78 } });
  });

  it("offers both units and job workers together in the PO location picker", async () => {
    const setForm = vi.fn();
    render(<ScopeHarness><PoForm form={{ location_id: null, lines: [], po_date: "2026-12-05", expected_date: "2026-12-31" }} setForm={setForm} onDone={vi.fn()} onCancel={vi.fn()} /></ScopeHarness>);
    fireEvent.click(screen.getByRole("combobox", { name: /Deliver to/ }));
    const group = await screen.findByRole("group", { name: "Units & job workers" });
    expect(within(group).getByRole("option", { name: /Karur Sewing Unit/ })).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("option", { name: /Erode Job Worker/ }));
    expect(setForm).toHaveBeenCalledWith(expect.objectContaining({ location_id: 12 }));
  });

  it("requires a card at a unit, clears it on location change and submits the selected card", async () => {
    render(<ScopeHarness path="/purchase/receipts/new?po=17">
      <FormRoute backTo="/purchase/receipts" backLabel="Goods Receipts">
        <ReceiveDialog po={{ id: 17, po_no: "PO-17", supplier_name: "Mill", location_id: 11, lines: [{
          id: 82, variant_id: 51, item_id: 50, item_name: "Elastic", item_type: "accessory", size: null, variant_sku: "EL-01", uom: "m", qty: 15, received_qty: 0, balance_qty: 15, rate: 3, tax_rate: 5,
        }] }} onClose={vi.fn()} onDone={vi.fn()} />
      </FormRoute>
    </ScopeHarness>);
    const submit = screen.getByRole("button", { name: "Post receipt" });
    const location = screen.getByRole("combobox", { name: /Receiving location/ });
    expect(screen.queryByTestId("fabric-receive-block")).not.toBeInTheDocument();
    const selectCard = async () => {
      const card = screen.getByRole("combobox", { name: /Work card/ });
      fireEvent.click(card);
      fireEvent.click(await screen.findByRole("option", { name: /WO-37/ }));
    };
    expect(submit).toBeDisabled();
    await selectCard();
    expect(submit).toBeEnabled();
    expect(get).toHaveBeenCalledWith("/goods-receipts/work-cards", expect.objectContaining({ location_id: 11 }));

    const selectLocation = async (name: string) => {
      location.focus();
      fireEvent.click(location);
      const option = await screen.findByRole("option", { name });
      fireEvent.click(option);
      await waitFor(() => expect(location).toHaveTextContent(name));
    };
    await selectLocation("Green Park School Stockroom");
    expect(screen.queryByRole("combobox", { name: /Work card/ })).not.toBeInTheDocument();
    await selectLocation("Karur Sewing Unit");
    expect(submit).toBeDisabled();

    await selectCard();
    fireEvent.click(submit);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/goods-receipts", expect.objectContaining({ location_id: 11, work_order_id: 37 }), expect.anything()));
  });

  it("shows the supplier bill/DC rule on PO receive and direct receive at a job worker", async () => {
    const { unmount } = render(<ScopeHarness path="/purchase/receipts/new?po=18">
      <FormRoute backTo="/purchase/receipts" backLabel="Goods Receipts">
        <ReceiveDialog po={{ id: 18, po_no: "PO-18", supplier_name: "Mill", location_id: 12, lines: [{
          id: 83, variant_id: 51, item_id: 50, item_name: "Elastic", item_type: "accessory", size: null, variant_sku: "EL-01", uom: "m", qty: 15, received_qty: 0, balance_qty: 15, rate: 3, tax_rate: 5,
        }] }} onClose={vi.fn()} onDone={vi.fn()} />
      </FormRoute>
    </ScopeHarness>);

    expect(screen.getByText(SUPPLIER_DOC_RULE)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Post receipt" });
    fireEvent.click(screen.getByRole("combobox", { name: /Work card/ }));
    fireEvent.click(await screen.findByRole("option", { name: /WO-37/ }));
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: /Supplier bill no/ }), { target: { value: "INV-12" } });
    expect(submit).toBeDisabled();
    const billDate = screen.getByLabelText("Supplier bill date");
    fireEvent.change(billDate, { target: { value: "2026-12-05" } });
    expect(submit).toBeEnabled();
    unmount();

    render(<ScopeHarness path="/purchase/receipts/direct/new">
      <FormRoute backTo="/purchase/receipts" backLabel="Goods Receipts">
        <DirectReceiptDialog onClose={vi.fn()} onDone={vi.fn()} />
      </FormRoute>
    </ScopeHarness>);
    expect(screen.queryByText(SUPPLIER_DOC_RULE)).not.toBeInTheDocument();
    const loc = screen.getByRole("combobox", { name: /Receiving location/ });
    fireEvent.click(loc);
    fireEvent.click(await screen.findByRole("option", { name: /Erode Job Worker/ }));
    expect(await screen.findByText(SUPPLIER_DOC_RULE)).toBeInTheDocument();
  });

  it("shows the linked job-work challan on the goods receipt detail view", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/goods-receipts/78") {
        return Promise.resolve({
          data: {
            id: 78, grn_no: "GRN-00078", po_id: null, po_no: null, direct: true, supplier_id: 5, supplier_name: "Lakshmi Mills",
            location_id: 12, location_name: "Erode Job Worker", receipt_date: "2026-12-05",
            supplier_bill_no: "INV-78", supplier_bill_date: "2026-12-05", status: "accepted", remarks: null, created_by_name: "Owner",
            work_order_id: 37, work_order_no: "WO-37",
            challans: [{ id: 19, challan_no: "JWC-00019", issue_date: "2026-12-05", status: "issued", value: 450 }],
            cancel_reason: null, cancelled_by_name: null, cancelled_at: null, cancel_blockers: [],
            landed_costs: [], landed_total: 0, bills: [], differences: [], lines: [], returns: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
    render(<ScopeHarness path="/purchase/receipts/78"><GrnDrawer id={78} onClose={vi.fn()} /></ScopeHarness>);
    expect(await screen.findByText("Job-work challan:")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "JWC-00019" })).toHaveAttribute("href", "/production/challans/19");
  });
});
