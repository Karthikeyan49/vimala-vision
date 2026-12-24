import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools, business: { name: "RV Clothing" } },
    loading: false,
    business: { name: "RV Clothing" },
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

import { BundleTagsTab, JobDrawer, NewJobDialog, PrintLogTab, QueueTab } from "./LabelJobs";

const perms = ["labels.print", "stock.view", "production.view"] as const;

function Harness({ children, path = "/inventory/labels?tab=queue" }: { children: ReactNode; path?: string }) {
  return (
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("LabelJobs work card picker and display", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    localStorage.clear();
  });

  it("picks a work card, prefills its per-size garment lines and locations, and posts work_order_id", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/label-jobs/work-cards") {
        return Promise.resolve({
          data: [
            {
              id: 42,
              wo_no: "WO-00042",
              status: "in_progress",
              style_name: "Green Park Shirt",
              style_sku: "GP-SHIRT",
              school_name: "Green Park School",
              unit_name: "Namakkal Unit 1",
              unit_location_id: 3,
              receipt_location_id: 1,
              planned_pcs: 16,
              good_pcs: 14,
              size_mix: "28 × 10, 30 × 6",
              due_date: "2026-12-01",
            },
          ],
          pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      if (path === "/label-jobs/work-cards/42") {
        return Promise.resolve({
          data: {
            id: 42,
            wo_no: "WO-00042",
            status: "in_progress",
            style_name: "Green Park Shirt",
            receipt_location_id: 1,
            unit_location_id: 3,
            planned_pcs: 16,
            good_pcs: 14,
            lines: [
              { variant_id: 101, variant_sku: "GP-SH-28", size: "28", label: "Green Park Shirt · 28", planned_qty: 10, good_qty: 9, qty: 9 },
              { variant_id: 102, variant_sku: "GP-SH-30", size: "30", label: "Green Park Shirt · 30", planned_qty: 6, good_qty: 5, qty: 5 },
            ],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 50, total_pages: 1 } });
    });
    apiPostMock.mockResolvedValue({ data: { id: 99 }, message: "LJ-00099 sent to the print queue" });
    const onDone = vi.fn();

    render(
      <Harness>
        <NewJobDialog onClose={() => {}} onDone={onDone} />
      </Harness>,
    );

    const woCombo = await screen.findByRole("combobox", { name: /^Work card/i });
    fireEvent.click(woCombo);
    const option = await screen.findByText(/WO-00042 · Green Park Shirt/);
    fireEvent.click(option);

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/label-jobs/work-cards/42");
    });

    await waitFor(() => {
      expect(screen.getByText("Green Park Shirt · 28")).toBeInTheDocument();
      expect(screen.getByText("Green Park Shirt · 30")).toBeInTheDocument();
    });

    const submit = screen.getByRole("button", { name: /Send to the print queue/i });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: /Send to the print queue/i }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/label-jobs",
        expect.objectContaining({
          work_order_id: 42,
          source_type: "job_card",
          source_id: 42,
          print_location_id: 1,
          goods_location_id: 1,
          lines: [
            { variant_id: 101, qty: 9 },
            { variant_id: 102, qty: 5 },
          ],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    expect(onDone).toHaveBeenCalledWith(99);
  });

  it("shows the work card number in the queue list and links to it in the job detail", async () => {
    const jobRow = {
      id: 7,
      job_no: "LJ-00007",
      status: "requested",
      source_type: "job_card",
      source_id: 42,
      source_ref: "WO-00042",
      work_order_id: 42,
      work_order_no: "WO-00042",
      note: "From card",
      created_at: "2026-11-21 10:00:00",
      print_location_id: 1,
      print_location_name: "Karur Warehouse",
      goods_location_name: "Karur Warehouse",
      dest_location_name: null,
      requested_by_name: "Owner",
      printed_by_name: null,
      printed_at: null,
      attached_by_name: null,
      attached_at: null,
      checked_by_name: null,
      checked_at: null,
      labels: 14,
      printed: 0,
      line_count: 2,
      cancel_reason: null,
      lines: [],
      prints: [],
    };
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/label-jobs") {
        return Promise.resolve({
          data: [jobRow],
          pagination: { total: 1, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { open: 1, printed: 0, attached: 0, done: 0 } },
        });
      }
      if (path === "/label-jobs/7") return Promise.resolve({ data: jobRow });
      return Promise.resolve({ data: [] });
    });

    const { unmount } = render(
      <Harness>
        <Routes>
          <Route path="/inventory/labels" element={<QueueTab onLoad={() => {}} />} />
        </Routes>
      </Harness>,
    );

    expect(await screen.findByText(/Work card WO-00042/)).toBeInTheDocument();
    unmount();

    render(
      <Harness path="/inventory/labels/jobs/7">
        <JobDrawer id={7} onClose={() => {}} onChanged={() => {}} onLoad={() => {}} />
      </Harness>,
    );

    const link = await screen.findByRole("link", { name: /Work card WO-00042/ });
    expect(link).toHaveAttribute("href", "/production/work-orders/42");
  });

  it("BC-4: prints a label job in place with Pipeline & lines on first view, then reloads so Labels on is next", async () => {
    let status = "requested";
    let printed = 0;
    const makeJob = () => ({
      id: 11,
      job_no: "LBJ-00011",
      status,
      source_type: "receipt",
      source_id: 55,
      source_ref: "GRN-00055",
      work_order_id: null,
      work_order_no: null,
      note: null,
      created_at: "2026-12-05 09:00:00",
      print_location_id: 1,
      print_location_name: "Karur Warehouse",
      goods_location_name: "Karur Warehouse",
      dest_location_name: null,
      requested_by_name: "Owner",
      printed_by_name: status === "printed" ? "Owner" : null,
      printed_at: status === "printed" ? "2026-12-05 09:05:00" : null,
      attached_by_name: null,
      attached_at: null,
      checked_by_name: null,
      checked_at: null,
      labels: 2,
      printed,
      line_count: 1,
      cancel_reason: null,
      cost_code_enabled: true,
      lines: [
        {
          id: 101,
          variant_id: 201,
          qty: 2,
          printed_qty: printed,
          variant_sku: "SHIRT-30",
          barcode: "2000000000201",
          size: "30",
          item_name: "School Shirt",
          brand: "RV",
          label: "School Shirt · 30",
          price: 450,
          cost_code: "EFA",
          barcode_per_piece: true,
          piece_codes: [
            { id: 1, code: "PC-1001", status: "preparation", printed_at: "2026-12-05 08:00:00" },
            { id: 2, code: "PC-1002", status: "preparation", printed_at: null },
          ],
        },
      ],
      prints: [],
      preparation_summary: { waiting_qty: 2, uom: "pc", can_mark_ready: false },
    });

    apiGetMock.mockImplementation((path: string) => {
      if (path === "/label-jobs/11") return Promise.resolve({ data: makeJob() });
      return Promise.resolve({ data: [] });
    });
    apiPostMock.mockImplementation((path: string) => {
      if (path === "/label-jobs/11/print") {
        status = "printed";
        printed = 2;
        return Promise.resolve({ data: makeJob(), message: "2 labels printed" });
      }
      return Promise.resolve({ data: {} });
    });

    const onChanged = vi.fn();
    render(
      <Harness path="/inventory/labels/jobs/11">
        <JobDrawer id={11} onClose={() => {}} onChanged={onChanged} />
      </Harness>,
    );

    // Stage bar (Pipeline) and lines table are shown on the first view.
    expect(await screen.findByRole("list", { name: "Label job stages" })).toBeInTheDocument();
    expect(screen.getByText("School Shirt · 30")).toBeInTheDocument();
    expect(screen.getByText("PC-1001, PC-1002")).toBeInTheDocument();

    // Clicking Print opens the Print preview dialog right on the job page.
    fireEvent.click(screen.getByRole("button", { name: /^Print$/ }));
    const previewTitle = await screen.findByText(/Print LBJ-00011/);
    const dialog = previewTitle.closest('[role="dialog"]') as HTMLElement;
    expect(within(dialog).getByTitle("Print preview")).toBeInTheDocument();

    // Clicking Print inside the preview calls /label-jobs/11/print and reloads in place.
    fireEvent.click(within(dialog).getByRole("button", { name: /^Print$/ }));
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/label-jobs/11/print",
        expect.objectContaining({ reprint: false, piece_codes: ["PC-1001", "PC-1002"] }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    expect(onChanged).toHaveBeenCalled();

    // After reload, "Labels on" is immediately the next button and the preview dialog closed.
    expect(await screen.findByRole("button", { name: /Labels on/i })).toBeInTheDocument();
    expect(screen.queryByTitle("Print preview")).not.toBeInTheDocument();
  });

  it("BC-7: PrintLogTab shows piece/roll/tag codes, clickable job link, wrapping Note column, search, and Switch for Reprints only", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/label-prints") {
        return Promise.resolve({
          data: [
            {
              id: 1,
              job_id: 7,
              job_no: "LBJ-00007",
              label: "Green Park Shirt · 30",
              piece_code: "2G00012",
              roll_no: null,
              tag_no: null,
              qty: 1,
              reprint: true,
              reason: "Damaged sticker during packing",
              printed_at: "2026-12-05 11:00:00",
              location_name: "Karur Warehouse",
              printed_by_name: "Owner",
            },
          ],
          pagination: { total: 1, page: 1, per_page: 25, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <Harness path="/inventory/labels?tab=log">
        <PrintLogTab />
      </Harness>,
    );

    expect(await screen.findByText("2G00012")).toBeInTheDocument();
    const jobLink = screen.getByRole("link", { name: "LBJ-00007" });
    expect(jobLink).toHaveAttribute("href", "/inventory/labels/jobs/7");
    expect(screen.getByText("Note")).toBeInTheDocument();
    const note = screen.getByText(/Reprint: Damaged sticker during packing/);
    expect(note).toHaveClass("whitespace-normal", "break-words");
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    expect(screen.getByRole("switch", { name: /Reprints only/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("1 print")).toBeInTheDocument();
  });

  it("BC-12: Bundle tag actions use one menu and lists use singular for one row", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/bundle-tags") {
        return Promise.resolve({
          data: [
            {
              id: 3, tag_no: "BT-00003", variant_id: 101, label: "Green Park shirt · 30", uom: "pc", qty: 20,
              school_name: "Green Park", location_name: "Karur Warehouse", source_type: "cut", source_ref: "CUT-00001",
              source_id: 1, dispatch_ref: null, status: "open", handwritten: false, created_at: "2026-12-05 10:00:00", prints: 0,
            },
          ],
          pagination: { total: 1, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { open: 1, received: 0, opened: 0 } },
        });
      }
      if (path === "/label-jobs") {
        return Promise.resolve({
          data: [
            {
              id: 12, job_no: "LBJ-00012", status: "requested", source_type: "manual", source_id: null, source_ref: null,
              work_order_id: null, work_order_no: null, note: null, created_at: "2026-12-05 09:00:00",
              print_location_id: 1, print_location_name: "Karur Warehouse", goods_location_name: "Karur Shop",
              dest_location_name: null, requested_by_name: "Owner", printed_by_name: null, printed_at: null,
              attached_by_name: null, attached_at: null, checked_by_name: null, checked_at: null,
              labels: 1, printed: 0, line_count: 1, cancel_reason: null,
            },
          ],
          pagination: { total: 1, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { open: 1, printed: 0, attached: 0, done: 0 } },
        });
      }
      if (path === "/label-jobs/12") {
        return Promise.resolve({
          data: {
            id: 12, job_no: "LBJ-00012", status: "requested", source_type: "manual", source_id: null, source_ref: null,
            work_order_id: null, work_order_no: null, note: null, created_at: "2026-12-05 09:00:00",
            print_location_id: 1, print_location_name: "Karur Warehouse", goods_location_name: "Karur Shop",
            dest_location_name: null, requested_by_name: "Owner", printed_by_name: null, printed_at: null,
            attached_by_name: null, attached_at: null, checked_by_name: null, checked_at: null,
            labels: 1, printed: 0, line_count: 1, cancel_reason: null, lines: [], prints: [],
          },
        });
      }
      return Promise.resolve({ data: { waiting: [], total: 0 } });
    });

    const r1 = render(
      <Harness path="/inventory/labels?tab=tags">
        <BundleTagsTab />
      </Harness>,
    );
    const tagActions = await screen.findByRole("button", { name: /Actions for/ });
    fireEvent.keyDown(tagActions, { key: "Enter" });
    const actionsMenu = await screen.findByRole("menu");
    expect(within(actionsMenu).getByRole("menuitem", { name: "Received" })).toBeInTheDocument();
    expect(within(actionsMenu).getByRole("menuitem", { name: "Opened" })).toBeInTheDocument();
    expect(within(actionsMenu).getByRole("menuitem", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByText("1 bundle tag")).toBeInTheDocument();
    r1.unmount();

    const r2 = render(
      <Harness path="/inventory/labels?tab=queue">
        <QueueTab />
      </Harness>,
    );
    expect(await screen.findByText("1 label job")).toBeInTheDocument();
    r2.unmount();

    render(
      <Harness path="/inventory/labels/jobs/12">
        <JobDrawer id={12} onClose={() => {}} onChanged={() => {}} />
      </Harness>,
    );
    expect(await screen.findByText(/^1 label to print at Karur Warehouse/)).toBeInTheDocument();
    // The count and the print location now stand in the header: a number card and a fact.
    expect(screen.getByText("asked for").parentElement).toHaveTextContent(/Labels\s*1/);
    expect(screen.getByText("Karur Warehouse")).toBeInTheDocument();
  });
});
