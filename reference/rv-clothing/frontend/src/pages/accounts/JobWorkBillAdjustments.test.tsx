import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { FormRoute } from "@/components/erp/formSurface";
import { RecordRoute } from "@/components/erp/recordSurface";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { DocumentDrawer, JobWorkBillForm, newJobWorkBill } from "./Invoices";

const get = vi.fn();
const post = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
  },
  listFetcher: () => async () => ({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } }),
}));
vi.mock("@/components/erp/Pickers", () => ({
  PartyPicker: ({ selectedLabel }: { selectedLabel?: string }) => <span>{selectedLabel ?? "Pick worker"}</span>,
}));

const permissions: PermissionKey[] = ["accounts.view", "accounts.manage"];

function FormHarness() {
  const [form, setForm] = useState<Record<string, any> | null>(() =>
    newJobWorkBill({ worker: { id: 10, name: "Ravi Tailors" }, taxRate: "5" }),
  );
  if (!form) return null;
  return (
    <FormRoute backTo="/accounts/invoices?tab=bills" backLabel="Invoices" code="AC-01" dirty={false}>
      <JobWorkBillForm form={form} setForm={setForm} onDone={() => {}} />
    </FormRoute>
  );
}

describe("Accounts job-work billing with rework adjustments", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it("lists receipts with selectable adjustments, shows deductions in danger tone, refuses net <= 0, and submits net total", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/job-work-bills/pending") {
        return {
          data: {
            receipts: [
              {
                receipt_id: 101,
                receipt_no: "WOR-00001",
                received_date: "2026-11-12",
                pcs: 20,
                wo_id: 17,
                wo_no: "WO-00017",
                rate: 50,
                amount: 1000,
                item_name: "School Shirt",
                unit_name: "Ravi Tailors",
              },
            ],
            adjustments: [
              {
                adjustment_id: 201,
                wo_id: 17,
                wo_no: "WO-00017",
                variant_id: 501,
                size: "M",
                variant_sku: "SH-M",
                rework_event_id: 11,
                event: "rework_good",
                event_date: "2026-11-14",
                note: null,
                pcs: 4,
                rate: 50,
                amount: 200,
                item_name: "School Shirt",
                unit_name: "Ravi Tailors",
              },
              {
                adjustment_id: 202,
                wo_id: 17,
                wo_no: "WO-00017",
                variant_id: 501,
                size: "M",
                variant_sku: "SH-M",
                rework_event_id: 12,
                event: "rework_seconds",
                event_date: "2026-11-15",
                note: null,
                pcs: -3,
                rate: 50,
                amount: -150,
                item_name: "School Shirt",
                unit_name: "Ravi Tailors",
              },
            ],
            total: 1050,
            without_rate: 0,
          },
        };
      }
      return { data: {} };
    });
    post.mockResolvedValue({ data: { id: 55 }, message: "Job-work bill recorded" });

    render(
      <MemoryRouter initialEntries={["/accounts/invoices/bills/job-work/new"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}>
          <FormHarness />
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("WOR-00001")).toBeInTheDocument();
    expect(screen.getByText("Rework good")).toBeInTheDocument();
    expect(screen.getByText("Rework seconds")).toBeInTheDocument();

    const negPcs = screen.getByText("-3");
    const negAmt = screen.getByText("-₹150.00");
    expect(negPcs.className).toContain("text-destructive");
    expect(negAmt.className).toContain("text-destructive");

    // Selecting only the deduction leaves net taxable <= 0, shows warning and disables submit.
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Rework seconds WO-00017/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Deductions are more than the receipts on this bill");
    expect(screen.getByRole("button", { name: /Record job-work bill \(-₹150.00\)/ })).toBeDisabled();

    // Also selecting receipt (+1,000) and positive adjustment (+200) yields net 1,050 + 52.50 GST = 1,102.50.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select receipt WOR-00001" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Rework good WO-00017/ }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("₹1,050.00")).toBeInTheDocument();
    expect(screen.getByText("₹52.50")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Record job-work bill (₹1,102.50)" });
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Record job-work bill (₹1,102.50)" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/supplier-bills/from-job-work",
        expect.objectContaining({
          supplier_id: 10,
          receipt_ids: [101],
          adjustment_ids: [202, 201],
          tax_rate: 5,
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
  });

  it("renders rework adjustment lines on the supplier bill detail page", async () => {
    get.mockResolvedValue({
      data: {
        id: 55,
        bill_no: "JWB-00055",
        bill_type: "job_work",
        supplier_id: 10,
        supplier_name: "Ravi Tailors",
        bill_date: "2026-11-16",
        due_date: "2026-12-01",
        credit_days: 15,
        po_no: null,
        grn_no: null,
        taxable: 1050,
        tax_amount: 52.5,
        freight: 0,
        total: 1102.5,
        paid: 0,
        due: 1102.5,
        status: "unpaid",
        itc_eligible: true,
        tds_rate: null,
        tds_section: null,
        remarks: null,
        receipts: [{ receipt_id: 101, wo_id: 17, receipt_no: "WOR-00001", wo_no: "WO-00017", pcs: 20, rate: 50, amount: 1000 }],
        adjustments: [
          { adjustment_id: 201, wo_id: 17, wo_no: "WO-00017", variant_id: 501, size: "M", variant_sku: "SH-M", rework_event_id: 11, event: "rework_good", event_date: "2026-11-14", pcs: 4, rate: 50, amount: 200 },
          { adjustment_id: 202, wo_id: 17, wo_no: "WO-00017", variant_id: 501, size: "M", variant_sku: "SH-M", rework_event_id: 12, event: "rework_seconds", event_date: "2026-11-15", pcs: -3, rate: 50, amount: -150 },
        ],
        payments: [],
        settlements: [],
      },
    });

    render(
      <MemoryRouter initialEntries={["/accounts/invoices/bills/55"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}>
          <RecordRoute backTo="/accounts/invoices?tab=bills" backLabel="Supplier Bills" code="AC-01">
            <DocumentDrawer id={55} isBill onClose={() => {}} />
          </RecordRoute>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Rework Adjustments (2)")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("+₹200.00")).toBeInTheDocument();
    expect(screen.getByText("-3").className).toContain("text-destructive");
    expect(screen.getByText("-₹150.00").className).toContain("text-destructive");
  });
});
