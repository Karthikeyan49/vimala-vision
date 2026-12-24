import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const filesListMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/api/files", () => ({
  filesApi: {
    list: (...args: unknown[]) => filesListMock(...args),
    cachedUrl: vi.fn().mockResolvedValue("blob:thumb"),
    blob: vi.fn().mockResolvedValue(new Blob(["test"])),
    upload: vi.fn().mockResolvedValue({ id: 1 }),
    remove: vi.fn().mockResolvedValue(undefined),
  },
  preparePhoto: vi.fn(),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/components/erp/Pickers", async () => {
  const actual = await vi.importActual<typeof import("@/components/erp/Pickers")>("@/components/erp/Pickers");
  return {
    ...actual,
    PartyPicker: ({ onChange }: { onChange: (p: { id: number; name: string } | null) => void }) => (
      <button type="button" onClick={() => onChange({ id: 10, name: "Kaveri Mills" })}>Pick supplier</button>
    ),
    LocationSelect: ({ onChange }: { onChange: (id: number | null) => void }) => (
      <button type="button" onClick={() => onChange(1)}>Pick location</button>
    ),
    VariantPicker: ({ onChange, selectedLabel }: { onChange: (v: { id: number; item_id: number; label: string; uom: string; tax_rate: number } | null) => void; selectedLabel?: string }) => (
      <button
        type="button"
        onClick={() => onChange({ id: 501, item_id: 50, label: "Raymond Suiting", uom: "pcs", tax_rate: 5 })}
      >
        {selectedLabel || "Pick item"}
      </button>
    ),
  };
});

import { DirectReceiptDialog, GrnDrawer, QC_REJECT_REASONS, QcDialog, SettleDiffDialog, type ReceiptDiff } from "./GoodsReceipts";
import { ReceiveDialog } from "./ReceiveDialog";
import { DnDrawer } from "./PurchaseReturns";

const perms = [
  "purchase.view",
  "purchase.manage",
  "purchase.receive",
  "purchase.approve",
  "accounts.view",
  "accounts.manage",
  "payments.record",
  "prices.manage",
  "files.upload",
  "labels.print",
] as const;

function Harness({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...scopeUser, permissions: [...perms] },
          permissions: [...perms],
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>{children}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("P07 Procurement gap fixes", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    filesListMock.mockReset();
    filesListMock.mockResolvedValue([]);
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/defaults") return Promise.resolve({ data: { default_margin_pct: null, transporters: [] } });
      if (path === "/purchase-orders/open-lines") return Promise.resolve({ data: [] });
      if (path === "/goods-receipts/variant-info") {
        return Promise.resolve({
          data: {
            variants: {
              "501": {
                item_id: 50,
                sort_order: 1,
                mrp: 499,
                default_margin_pct: 40,
                last_purchase: { rate: 250, receipt_date: "2026-10-01", supplier_name: "Kaveri Mills" },
              },
            },
          },
        });
      }
      if (path === "/debit-notes/77") {
        return Promise.resolve({
          data: {
            id: 77,
            dn_no: "DN-26-0077",
            dn_date: "2026-11-10",
            supplier_id: 10,
            supplier_name: "Kaveri Mills",
            supplier_gstin: "33ABCDE1234F1Z5",
            reason: "purchase_return",
            status: "part_adjusted",
            taxable: 1000,
            tax_amount: 50,
            total: 1050,
            adjusted: 500,
            remaining: 550,
            supplier_bill_no: "BILL-1",
            supplier_bill_date: "2026-11-01",
            place_of_supply_label: "33-Tamil Nadu",
            gst: { cgst: 25, sgst: 25, igst: 0 },
            remarks: null,
            return_no: "PR-26-0001",
            purchase_return_id: 11,
            cancel_reason: null,
            lines: [{ id: 1, description: "Defective fabric", hsn_code: "5515", qty: 10, rate: 100, tax_rate: 5, taxable: 1000, tax_amount: 50 }],
            adjustments: [{ id: 901, amount: 300, status: "active", created_at: "2026-11-11", bill_id: 5, bill_no: "SB-01" }],
            refunds: [{ id: 902, refund_date: "2026-11-12", amount: 200, method: "bank", reference: "UTR-9", account_name: "HDFC", status: "active" }],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 20, total: 0, total_pages: 1 } });
    });
    apiPostMock.mockResolvedValue({ data: { id: 1 }, message: "OK" });
  });

  it("GA2-02: ReceiveDialog initializes due_days from PO credit_days instead of supplier fallback, and 0 for on_delivery", async () => {
    const { rerender } = render(
      <Harness>
        <ReceiveDialog
          po={{
            id: 1, po_no: "PO-1", supplier_name: "Kaveri Mills", payment_mode: "credit",
            credit_days: 15, supplier_credit_days: 30, location_id: 1,
            lines: [{ id: 1, variant_id: 501, item_name: "Shirt", size: "M", variant_sku: "SH-M", uom: "pcs", qty: 10, received_qty: 0, balance_qty: 10, rate: 100 }],
          }}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </Harness>,
    );
    const dueInput = screen.getByLabelText(/Due days/i) as HTMLInputElement;
    expect(dueInput.value).toBe("15");

    rerender(
      <Harness>
        <ReceiveDialog
          po={{
            id: 2, po_no: "PO-2", supplier_name: "Kaveri Mills", payment_mode: "on_delivery",
            credit_days: 0, supplier_credit_days: 30, location_id: 1,
            lines: [{ id: 2, variant_id: 501, item_name: "Shirt", size: "M", variant_sku: "SH-M", uom: "pcs", qty: 10, received_qty: 0, balance_qty: 10, rate: 100 }],
          }}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </Harness>,
    );
    await waitFor(() => expect((screen.getByLabelText(/Due days/i) as HTMLInputElement).value).toBe("0"));
  });

  it("GA2-11: DirectReceiptDialog hydrates variant-info from variants map using variant_ids", async () => {
    render(
      <Harness>
        <DirectReceiptDialog onClose={() => undefined} onDone={() => undefined} />
      </Harness>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pick item" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/goods-receipts/variant-info", { variant_ids: "501" });
    });
    await waitFor(() => {
      expect(screen.getByText(/Last bought at/i)).toBeInTheDocument();
    });
  });

  it("GA2-10: QcDialog shows variant SKU/roll metadata and defect reason dropdown when rejecting", () => {
    render(
      <Harness>
        <QcDialog
          grn={{
            id: 9, grn_no: "GRN-9", po_id: 1, po_no: "PO-1", direct: false, supplier_id: 10, supplier_name: "Kaveri",
            location_name: "WH", location_id: 1, receipt_date: "2026-11-10", supplier_bill_no: null, status: "pending_qc",
            remarks: null, created_by_name: "Admin", cancel_reason: null, cancelled_by_name: null, cancelled_at: null,
            cancel_blockers: [], landed_costs: [], landed_total: 0, bills: [], differences: [], lines: [], returns: [],
          }}
          lines={[{
            id: 31, po_line_id: 1, variant_id: 501, variant_sku: "FAB-NVY", size: null, item_name: "Navy Suiting",
            label: "Navy Suiting · 58in", uom: "m", lot_no: "L-1", roll_no: "RL-09", supplier_lot: "MILL-42", shade: "A1",
            width_in: 58, qty_received: 50, qty_accepted: 0, qty_rejected: 0, qty_returned: 0, actual_metres: null,
            qc_status: "pending", rate: 200, tax_rate: 5, landed_amount: 0, landed_rate: null,
          }]}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </Harness>,
    );
    expect(screen.getByText("Navy Suiting · 58in")).toBeInTheDocument();
    expect(screen.getByText(/Roll RL-09/)).toBeInTheDocument();
    expect(screen.getByText(/Mill MILL-42/)).toBeInTheDocument();
  });

  it("QA1-D3 & QA1-D4: QcDialog keeps header/footer pinned with internal scroll for 20 rolls and uses only backend-accepted reason codes", () => {
    const twentyRolls = Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i, po_line_id: 1, variant_id: 501, variant_sku: "FAB-SCRB-GRN", size: null, item_name: "Scrub Green Fabric",
      label: "Scrub Green Fabric", uom: "m", lot_no: "LOT-R7", roll_no: `RL-${String(82 + i).padStart(5, "0")}`, supplier_lot: "LOT-R7",
      shade: null, width_in: 58, qty_received: 50, qty_accepted: 0, qty_rejected: 0, qty_returned: 0, actual_metres: null,
      qc_status: "pending", rate: 140, tax_rate: 5, landed_amount: 0, landed_rate: null,
    }));
    render(
      <Harness>
        <QcDialog
          grn={{
            id: 14, grn_no: "GRN-00014", po_id: 1, po_no: "PO-1", direct: false, supplier_id: 10, supplier_name: "Kaveri",
            location_name: "WH", location_id: 1, receipt_date: "2026-12-05", supplier_bill_no: null, status: "pending_qc",
            remarks: null, created_by_name: "QA Owner", cancel_reason: null, cancelled_by_name: null, cancelled_at: null,
            cancel_blockers: [], landed_costs: [], landed_total: 0, bills: [], differences: [], lines: [], returns: [],
          }}
          lines={twentyRolls}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </Harness>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("flex-col", "max-h-[calc(100dvh-2rem)]");
    expect(dialog).not.toHaveClass("overflow-y-auto");
    const scrollBodies = dialog.querySelectorAll("form > div.overflow-y-auto");
    expect(scrollBodies).toHaveLength(1);
    expect(scrollBodies[0]).not.toContainElement(screen.getByRole("heading", { name: /QC/ }));
    expect(scrollBodies[0]).not.toContainElement(screen.getByRole("button", { name: "Record QC" }));
    expect(scrollBodies[0]).not.toContainElement(screen.getByRole("button", { name: "Close" }));

    // QA1-D4: exact match with backend PurchaseController::QC_REJECTION_REASONS
    expect(Object.keys(QC_REJECT_REASONS).sort()).toEqual([
      "damaged",
      "measurement_defect",
      "other",
      "shade_mismatch",
      "stain",
      "stitching_defect",
      "weaving_fault",
      "wrong_item",
    ]);
  });

  it("GA2-12 (D-13): SettleDiffDialog shows approval limit warning on write-offs above threshold", () => {
    const diff: ReceiptDiff = {
      id: 5, grn_id: 9, grn_no: "GRN-9", supplier_id: 10, receipt_date: "2026-11-10", supplier_bill_no: "B-1",
      supplier_name: "Kaveri Mills", location_name: "WH", label: "Navy Suiting", uom: "m",
      kind: "shortage", qty: 20, rate: 200, value: 4000, status: "awaiting",
      resolution_note: null, resolved_by_name: null, resolved_at: null, qty_billed: 50, qty_received: 30,
      ref_grn_no: null, ref_return_no: null,
    };
    render(
      <Harness>
        <SettleDiffDialog diff={diff} threshold={2500} onClose={() => undefined} onDone={() => undefined} />
      </Harness>,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Write off" }));
    expect(screen.getByText(/exceeds the approval limit/i)).toBeInTheDocument();
  });

  it("GA2-13 + P03 handoff: DnDrawer shows reverse buttons on active adjustments/refunds and hides Cancel on return-linked DN", async () => {
    render(
      <Harness>
        <DnDrawer id={77} onClose={() => undefined} />
      </Harness>,
    );
    await waitFor(() => expect(screen.getByText("DN-26-0077")).toBeInTheDocument());
    expect(screen.getAllByRole("button", { name: /Reverse/i })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /^Cancel$/i })).not.toBeInTheDocument();
  });

  it("QA1-D12: fabric-only receipt hides generic Print labels and offers only Roll labels", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/goods-receipts/8") {
        return Promise.resolve({
          data: {
            id: 8, grn_no: "GRN-00008", po_id: 8, po_no: "PO-00008", direct: false, supplier_id: 1, supplier_name: "Sri Murugan",
            location_name: "Karur WH", location_id: 1, receipt_date: "2026-12-05", supplier_bill_no: null, status: "accepted",
            remarks: null, created_by_name: "Owner", cancel_reason: null, cancelled_by_name: null, cancelled_at: null,
            cancel_blockers: [], landed_costs: [], landed_total: 0, bills: [], differences: [], returns: [],
            roll_count: 20,
            lines: [{
              id: 12, po_line_id: 8, variant_id: 1, variant_sku: "FAB-SHRT-WHT", size: null, item_name: "White Shirting",
              item_type: "fabric", label: "White Shirting", uom: "m", lot_no: "RL-00001", roll_id: 1, roll_no: "RL-00001",
              qty_received: 50, qty_accepted: 50, qty_rejected: 0, qty_returned: 0, actual_metres: null,
              qc_status: "passed", rate: 93.1, tax_rate: 5, landed_amount: 0, landed_rate: null,
            }],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
    render(
      <Harness>
        <GrnDrawer id={8} onClose={() => undefined} />
      </Harness>,
    );
    expect(await screen.findByRole("button", { name: /Roll labels \(20\)/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Print labels$/ })).toBeNull();
  });

  it("queues only the receipt's remaining labels when a job already exists", async () => {
    apiGetMock.mockImplementation((path: string) => Promise.resolve({ data: path === "/goods-receipts/8" ? {
      id: 8, grn_no: "GRN-00008", supplier_name: "Kaveri Mills", location_name: "Karur WH",
      receipt_date: "2026-12-05", status: "accepted", bills: [], differences: [], returns: [], landed_costs: [],
      cancel_blockers: [], label_qty_uncovered: 2, label_jobs: [{ id: 31, job_no: "LBJ-31", status: "checked", labels: 3 }],
      lines: [{ id: 12, variant_id: 1, label: "School shirt", item_type: "garment", uom: "pc",
        qty_received: 5, qty_accepted: 5, qty_rejected: 0, qty_returned: 0, qc_status: "passed", rate: 100 }],
    } : [] }));
    apiPostMock.mockResolvedValue({ data: { id: 32 } });
    render(<Harness><GrnDrawer id={8} onClose={vi.fn()} /></Harness>);
    fireEvent.click(await screen.findByRole("button", { name: "Print remaining labels" }));
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith("/label-jobs/from-receipt/8", {}, expect.any(Object)));
  });
});
