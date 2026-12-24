import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeUser } from "@/test/scopeFixtures";
import { CountDrawer } from "./StockCounts";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { page: 1, total: 0, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: scopeLocations,
    locations: scopeLocations,
    refresh: vi.fn(),
  }),
}));

function makePendingCount(createdBy: number) {
  return {
    id: 15,
    count_no: "CNT-0015",
    location_id: 1,
    location_name: "Karur Warehouse",
    scope: "all",
    category: null,
    status: "pending_approval",
    blind: true,
    notes: "Annual audit",
    created_at: "2026-12-06 10:00:00",
    created_by_name: "Karthi Owner",
    lines_total: 1,
    lines_counted: 1,
    flag_min_qty: 1,
    flag_pct: 5,
    uncounted_policy: "zero",
    cancel_reason: null,
    approval_id: 88,
    created_by: createdBy,
    posted_by: null,
    posted_by_name: null,
    review_at: "2026-12-06 11:00:00",
    book_hidden: false,
    progress: {
      lines: 1, pending: 0, counted: 1, recount: 0, extra: 0, flagged: 0,
      with_variance: 1, no_cost: 0, short_value: -500, excess_value: 0, net_value: -500, abs_value: 500,
    },
    approval: { id: 88, request_no: "APR-00088", status: "pending_approval", amount: 500, decision_note: null },
    approval_limit: 100,
  };
}

function mountDrawer(role: typeof scopeUser.role, userId: number, perms: PermissionKey[]) {
  const user = { ...scopeUser, user_id: userId, role, permissions: perms };
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          role,
          permissions: perms,
          can: (req) => hasPermission(perms, req),
        }}
      >
        <CountDrawer id={15} onClose={() => undefined} onChanged={() => undefined} />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("OA-4: StockCounts self-approval visibility", () => {
  beforeEach(() => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/stock/counts/15") return Promise.resolve({ data: makePendingCount(1) });
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 50, total: 0, total_pages: 1 } });
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows Approve & post for owner on own pending stock count and hides it for non-owner", async () => {
    mountDrawer("owner", 1, ["stock.count", "stock.adjust", "stock.approve"]);
    expect(await screen.findByRole("button", { name: /Approve & post/i })).toBeEnabled();

    cleanup();
    mountDrawer("warehouse", 1, ["stock.count", "stock.adjust", "stock.approve"]);
    expect(await screen.findByText(/Waiting for approval/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve & post/i })).toBeNull();
  });

  it("records a camera barcode as a stock count scan", async () => {
    const count = { ...makePendingCount(1), status: "counting" };
    apiGetMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url === "/stock/counts/15" ? count : [] }));
    apiPostMock.mockResolvedValue({ data: { results: [], progress: count.progress } });
    mountDrawer("owner", 1, ["stock.count"]);
    await screen.findByRole("textbox", { name: /Scan barcode, SKU or roll label/ });
    readCamera("8901234567890");
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith("/stock/counts/15/entries", {
      entries: [{ code: "8901234567890", lot_no: undefined, mode: "add", qty: 1, source: "scan" }],
    }, { idempotencyKey: expect.any(String) }));
  });
});
