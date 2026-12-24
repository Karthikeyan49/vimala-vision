import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const soMock = {
  so_no: "SO-00010",
  customer_name: "Green Park School",
  school_id: 1,
  fulfil_location_id: 1,
  lines: [
    {
      id: 101,
      item_name: "Green Park shirt, white",
      size: "28",
      uom: "pc",
      qty: 5,
      reserved_qty: 0,
      dispatched_qty: 0,
    },
    {
      id: 102,
      item_name: "Green Park shorts",
      size: "30",
      uom: "pc",
      qty: 5,
      reserved_qty: 2,
      dispatched_qty: 0,
    },
  ],
};

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    options: () => [],
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: vi.fn(),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [] }),
}));

vi.mock("@/hooks/useRecord", () => ({
  useRecord: () => ({ data: soMock, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

import { PackDialog } from "./Dispatch";

function renderPack() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...scopeUser, permissions: [...PERMISSIONS] },
          permissions: [...PERMISSIONS],
          can: (req) => hasPermission([...PERMISSIONS], req),
        }}
      >
        <PackDialog soId={10} onClose={vi.fn()} onDone={vi.fn()} />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("PackDialog zero-available default prefill", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiGetMock.mockImplementation(async (path: string) => {
      if (path.startsWith("/dispatches/pack-context")) {
        return {
          data: {
            lines: [
              {
                so_line_id: 101,
                variant_id: 201,
                variant_sku: "GP-SH-28",
                variant_barcode: null,
                item_name: "Green Park shirt, white",
                size: "28",
                open_qty: 5,
                packable_now: 0,
                blocked_reason: "Zero available stock",
                piece_tracked: false,
                available_pieces: [],
              },
              {
                so_line_id: 102,
                variant_id: 202,
                variant_sku: "GP-SR-30",
                variant_barcode: null,
                item_name: "Green Park shorts",
                size: "30",
                open_qty: 5,
                packable_now: 2,
                blocked_reason: null,
                piece_tracked: true,
                available_pieces: [{ id: 1, code: "PC-30", status: "in_stock" }],
              },
            ],
          },
        };
      }
      return { data: [] };
    });
  });

  afterEach(cleanup);

  it("packs the line for a camera-scanned piece", async () => {
    renderPack();
    await screen.findByText("Zero available stock");
    readCamera("PC-30");
    expect(await screen.findByRole("button", { name: "1 scanned · clear" })).toHaveAttribute("title", "PC-30");
    const row = screen.getByText("Green Park shorts · 30").closest("tr")!;
    expect(row.querySelector("input")).toHaveValue("1");
  });

  it("QA3-D7: defaults Pack now to 0 when line has zero available stock instead of qty - dispatched_qty", async () => {
    renderPack();

    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith(expect.stringContaining("/dispatches/pack-context")));
    await waitFor(() => expect(screen.getByText("Zero available stock")).toBeInTheDocument());

    const shirtRow = screen.getByText("Green Park shirt, white · 28").closest("tr")!;
    const shirtInput = shirtRow.querySelector("input") as HTMLInputElement;
    expect(shirtInput.value).toBe("0");

    const shortsRow = screen.getByText("Green Park shorts · 30").closest("tr")!;
    const shortsInput = shortsRow.querySelector("input") as HTMLInputElement;
    expect(shortsInput.value).toBe("2");
  });
});
