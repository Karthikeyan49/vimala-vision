import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import Challans, { ChallanDrawer } from "./Challans";
import ChallanPrint from "./ChallanPrint";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get }, listFetcher: vi.fn() }));
vi.mock("@/hooks/useServerList", () => ({ useServerList: () => ({ filters: { tab: "open" }, rows: [], setFilters: vi.fn() }) }));
vi.mock("@/components/raymond/ListShell", () => ({ ListShell: () => <div>Challan register</div> }));
vi.mock("@/components/raymond/ListExport", () => ({ ListExport: () => null }));
vi.mock("@/components/erp/Pickers", () => ({ PartyPicker: () => null, LocationSelect: () => null }));

describe("Challans", () => {
  it("renders physical ITC-04 totals and separates external challans from ERP receipts", async () => {
    get.mockResolvedValue({ data: { table4: [], table5a: [
      { challan_id: 1, challan_no: "JWC-1", challan_date: "2023-07-03", return_date: "2023-07-10", job_worker: "Outside unit", receipt_no: "WOR-1",
        return_challan_no: "EXT-2", return_challan_date: "2023-07-09", description: "School shirts", qty: 8, uqc: "PCS", value: 300, nature: "Manufactured goods received back" },
    ], totals: { table4_rows: 2, table4_value: 250, table5a_rows: 1, table5a_value: 300 } } });
    render(<MemoryRouter><Challans /></MemoryRouter>);
    fireEvent.click(screen.getByRole("tab", { name: "ITC-04 (GST)" }));
    expect(await screen.findByText("Table 4 lines (Goods sent)")).toBeInTheDocument();
    expect(screen.getByText("Table 5A lines (Received back)")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    const row = screen.getByRole("row", { name: /EXT-2/ });
    expect(within(row).getByText("WOR-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export Table 5A CSV" })).toBeEnabled();
  });

  it("uses job_worker.name in the ChallanDrawer heading and never shows undefined", async () => {
    get.mockResolvedValueOnce({
      data: {
        id: 6, challan_no: "JWC-00006", work_order_id: 1, wo_no: "WO-00001", party_id: 4, party_gstin: null,
        unit_location_id: 3, unit_name: "Namakkal Unit 1", issue_date: "2026-12-05", purpose: "job_work",
        transporter: null, vehicle_no: null, ewb_no: null, value: 500, status: "issued", pending_qty: 10,
        sent_text: "10 m", age_days: 0, days_left: 365, flag: "ok", needs_ewb: false, notes: null,
        finished_pcs: 0, standard_metres: 0, lines: [], returns: [],
        job_worker: { id: 4, name: "Namakkal Tailors", gstin: null, pan: null, state: null, state_label: null, address: null, city: null, pin: null, mobile: null },
        consignor: { name: "RV Clothing", gstin: "", address: "", phone: "", state: null, state_label: null, signatory: "" },
        dispatch_locations: [],
      },
    });
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, permissions: ["production.view"], can: () => true }}>
          <ChallanDrawer id={6} onClose={() => {}} onChanged={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    const heading = await screen.findByRole("heading", { name: /JWC-00006/ });
    expect(heading).toHaveTextContent("JWC-00006 · Namakkal Tailors");
    expect(heading.textContent).not.toContain("undefined");
  });

  it("K23: ChallanPrint renders the job-work unit code and warehouse dispatch details", async () => {
    get.mockImplementation((url: string) => {
      if (url === "/challans/6") {
        return Promise.resolve({
          data: {
            id: 6,
            challan_no: "JWC-00006",
            wo_no: "WO-00001",
            unit_name: "Namakkal Unit 1",
            unit_code: "NMK-U1",
            issue_date: "2026-12-05",
            purpose: "job_work",
            transporter: null,
            vehicle_no: null,
            ewb_no: null,
            value: 500,
            notes: null,
            status: "issued",
            void_reason: null,
            replacement_no: null,
            replaces_no: null,
            dispatch_locations: ["Karur Warehouse & Office · Karur"],
            work_order_source: "Karur Warehouse",
            work_order_source_address: "Karur",
            consignor: { name: "RV Clothing", gstin: "33AAAA0000A1Z5", address: "Karur", phone: "9999999999", state: "33", state_label: "Tamil Nadu", signatory: "Owner" },
            job_worker: { id: 4, name: "Namakkal Tailors", gstin: null, pan: null, state: "33", state_label: "Tamil Nadu", address: "Namakkal", city: "Namakkal", pin: null, mobile: null },
            lines: [
              { id: 1, description: "White Shirting", hsn_code: "5208", qty: 20, uom: "m", uqc: "MTR", rate: 100, value: 2000, tax_rate: 5, reference_tax: 100 },
            ],
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    render(
      <MemoryRouter initialEntries={["/print/challans/6"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/print/challans/:id" element={<ChallanPrint />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Namakkal Unit 1 \(NMK-U1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Karur Warehouse & Office · Karur/)).toBeInTheDocument();
  });

  it("shows supplier-direct origin on ChallanDrawer, ChallanPrint and ITC-04 Table 4", async () => {
    const directChallan = {
      id: 9, challan_no: "JWC-00009", work_order_id: 2, wo_no: "WO-00002", party_id: 4, party_gstin: "33JW00001234F1Z5",
      unit_location_id: 3, unit_name: "Namakkal Unit 1", unit_code: "NMK-U1", issue_date: "2026-11-20", purpose: "job_work",
      source: "supplier_direct", supplier_id: 8, supplier_name: "Lakshmi Mills", grn_id: 44, grn_no: "GRN-00044",
      supplier_doc_no: "INV-881", supplier_doc_date: "2026-11-19",
      transporter: null, vehicle_no: null, ewb_no: null, value: 4500, status: "issued", pending_qty: 100,
      sent_text: "100 m", age_days: 16, days_left: 349, flag: "ok", needs_ewb: false, notes: null,
      void_reason: null, replacement_no: null, replaces_no: null, work_order_source: "Karur Warehouse", work_order_source_address: "Karur",
      finished_pcs: 0, standard_metres: 0, dispatch_locations: [], returns: [],
      lines: [{ id: 1, variant_id: 10, description: "White Shirting", hsn_code: "5208", qty: 100, uom: "m", uqc: "MTR", rate: 45, value: 4500, tax_rate: 5, reference_tax: 225, consumed_qty: 0, returned_qty: 0, scrap_qty: 0, pending: 100 }],
      job_worker: { id: 4, name: "Namakkal Tailors", gstin: "33JW00001234F1Z5", pan: null, state: "33", state_label: "Tamil Nadu", address: "Namakkal", city: "Namakkal", pin: null, mobile: null },
      supplier: { id: 8, name: "Lakshmi Mills", gstin: "33SUPP1234F1Z5", pan: null, state: "33", state_label: "Tamil Nadu", address: "12 Mill Road", city: "Erode", pin: "638001", mobile: null },
      consignor: { name: "RV Clothing", gstin: "33AAAA0000A1Z5", address: "Karur", phone: "9999999999", state: "33", state_label: "Tamil Nadu", signatory: "Owner" },
    };
    get.mockResolvedValueOnce({ data: directChallan });
    const { unmount } = render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, permissions: ["production.view"], can: () => true }}>
          <ChallanDrawer id={9} onClose={() => {}} onChanged={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Sent directly by the supplier")).toBeInTheDocument();
    expect(screen.getByText("Lakshmi Mills")).toBeInTheDocument();
    expect(screen.getByText(/33SUPP1234F1Z5/)).toBeInTheDocument();
    expect(screen.getByText(/12 Mill Road, Erode, 638001/)).toBeInTheDocument();
    expect(screen.getByText(/INV-881/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "GRN-00044" })).toHaveAttribute("href", "/purchase/receipts/44");
    unmount();

    get.mockImplementation((url: string) => {
      if (url === "/challans/9") return Promise.resolve({ data: directChallan });
      if (url === "/challans/itc04") {
        return Promise.resolve({
          data: {
            table4: [{
              challan_id: 9, challan_no: "JWC-00009", issue_date: "2026-11-20", wo_no: "WO-00002", purpose: "job_work",
              source: "supplier_direct", supplier_name: "Lakshmi Mills", sent_from: "Supplier direct: Lakshmi Mills",
              supplier_doc_no: "INV-881", supplier_doc_date: "2026-11-19", supplier_doc: "INV-881 dated 2026-11-19",
              job_worker: "Namakkal Tailors", job_worker_gstin: "33JW00001234F1Z5", job_worker_state: "33", job_worker_state_label: "Tamil Nadu",
              description: "White Shirting", hsn_code: "5208", uqc: "MTR", qty: 100, taxable_value: 4500, goods_type: "Inputs", tax_rate: 5, ewb_no: null,
            }],
            table5a: [],
            totals: { table4_rows: 1, table4_value: 4500, table5a_rows: 0, table5a_value: 0 },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const p = render(
      <MemoryRouter initialEntries={["/print/challans/9"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route path="/print/challans/:id" element={<ChallanPrint />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Sent directly by the supplier/)).toBeInTheDocument();
    expect(screen.getByText("Lakshmi Mills")).toBeInTheDocument();
    expect(screen.getByText(/33SUPP1234F1Z5/)).toBeInTheDocument();
    expect(screen.getByText(/INV-881/)).toBeInTheDocument();
    expect(screen.getByText(/GRN-00044/)).toBeInTheDocument();
    expect(screen.getAllByText("RV Clothing").length).toBeGreaterThan(0);
    expect(screen.getByText("Namakkal Tailors")).toBeInTheDocument();
    p.unmount();

    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Challans /></MemoryRouter>);
    fireEvent.click(screen.getByRole("tab", { name: "ITC-04 (GST)" }));
    expect(await screen.findByText("Supplier direct: Lakshmi Mills")).toBeInTheDocument();
    expect(screen.getByText(/INV-881/)).toBeInTheDocument();
  });
});
