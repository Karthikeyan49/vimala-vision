import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import Targets from "./Targets";

const apiGet = vi.fn();
const mockDownloadXlsx = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/lib/exportCsv", async (orig) => {
  const actual = await orig<typeof import("@/lib/exportCsv")>();
  return {
    ...actual,
    downloadXlsx: (...a: unknown[]) => mockDownloadXlsx(...a),
  };
});

const permissions: PermissionKey[] = ["sales.view", "targets.manage"];

function renderTargets(url = "/sales/targets?period=2026-11&dim=salesperson") {
  return render(
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}>
        <Targets />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("Sales Targets attribution, range validation, drill-down and export (GA3-31)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    mockDownloadXlsx.mockReset();
  });

  it("shows D-15 basis, unattributed sales notice, opens breakdown drawer on row click, and exports totals", async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === "/targets") {
        return {
          data: {
            period: "2026-11",
            to_period: "2026-11",
            basis: "D-15 basis: per-line POS salesperson net of voucher & exchange returns.",
            unattributed: { salesperson: { amount: 1500, qty: 3, docs: 2 } },
            summary: { salesperson: { target: 20000, achieved: 12000, pct: 60 } },
            month: { days: 30, elapsed: 21, pace_pct: 70 },
            rows: [
              {
                id: 11,
                period: "2026-11",
                dimension: "salesperson",
                ref_id: 5,
                ref_value: null,
                ref_name: "Karthik Sales",
                target_amount: 20000,
                target_qty: 40,
                notes: "Peak season",
                achieved_amount: 12000,
                achieved_qty: 24,
                remaining: 8000,
                pct: 60,
                qty_pct: 60,
              },
            ],
          },
        };
      }
      if (path === "/targets/11/breakdown") {
        return {
          data: {
            target: { id: 11, ref_name: "Karthik Sales", dimension: "salesperson", period: "2026-11", target_amount: 20000, achieved_amount: 12000 },
            period: "2026-11",
            to_period: "2026-11",
            basis: "D-15 basis: per-line POS salesperson net of voucher & exchange returns.",
            documents: [
              { doc_date: "2026-11-10", kind: "POS bill", doc_no: "KRR-000101", party: "Divya", location: "Karur Shop", qty: 2, amount: 1000, url: "/print/pos-bills/101" },
              { doc_date: "2026-11-12", kind: "POS return (voucher)", doc_no: "RET-000005", party: "Divya", location: "Karur Shop", qty: -1, amount: -500, url: "/sales/dispatch?tab=returns&q=RET-000005" },
            ],
            totals: { amount: 12000, qty: 24, count: 2 },
          },
        };
      }
      return { data: {} };
    });

    renderTargets();

    expect(await screen.findByText("Karthik Sales")).toBeInTheDocument();
    expect(screen.getByTestId("unattributed-notice")).toHaveTextContent("1,500");
    expect(screen.getByText(/per-line POS salesperson/i)).toBeInTheDocument();

    // Export button passes structured Total footer
    fireEvent.click(screen.getByRole("button", { name: /Excel/i }));
    expect(mockDownloadXlsx).toHaveBeenCalledTimes(1);
    expect(mockDownloadXlsx.mock.calls[0][4]?.footerRows).toEqual([
      ["Total", "2026-11", 20000, 12000, 60, 8000, "", "", ""],
    ]);

    // Click row to drill down
    fireEvent.click(screen.getByRole("row", { name: /Karthik Sales/i }));
    expect(await screen.findByText("KRR-000101")).toBeInTheDocument();
    expect(screen.getByText("RET-000005")).toBeInTheDocument();
  });

  it("rejects an end month earlier than the start month without sending an invalid request", async () => {
    apiGet.mockResolvedValue({
      data: {
        period: "2026-11",
        summary: {},
        month: { days: 30, elapsed: 21, pace_pct: 70 },
        rows: [],
      },
    });

    renderTargets("/sales/targets?period=2026-11&to_period=2026-09&dim=salesperson");
    expect(await screen.findByRole("alert")).toHaveTextContent("End month must be on or after the start month");
    expect(apiGet).not.toHaveBeenCalled();
  });
});
