import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeLocations, scopeSchools } from "@/test/scopeFixtures";
import { ChecklistForm, type TemplateForm } from "./Checklists";
import { NewMeetingDialog } from "./TeamReports";
import { TaskFormDialog } from "./Tasks";
import type { StaffOption } from "./shared";

const apiGet = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), post: vi.fn(), put: vi.fn() },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    schools: scopeSchools,
    options: () => [],
  }),
}));

const staffFixtures: StaffOption[] = [
  { id: 10, code: "S10", name: "Ramesh (Prod)", role_title: "Tailor", department: "production", location_id: 1, user_id: 10 },
  { id: 20, code: "S20", name: "Kavya (Sales)", role_title: "Cashier", department: "sales", location_id: 2, user_id: 20 },
  { id: 30, code: "S30", name: "Meena (All)", role_title: "Manager", department: "production", location_id: null, user_id: 30 },
];

function ChecklistHarness() {
  const [form, setForm] = useState<TemplateForm>({
    name: "Opening",
    kind: "opening",
    due_time: "", weekday: "1",
    location_id: 1,
    is_active: true,
    items: [{ task: "Sweep floor", needs_photo: false }],
    staff_ids: [10, 30],
  });
  return <ChecklistForm form={form} setForm={(next) => next && setForm(next)} onSaved={() => {}} />;
}

describe("Teams cascading filters", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockImplementation((path: string, params?: Record<string, unknown>) => {
      if (path === "/staff/options") {
        let rows = staffFixtures;
        if (params?.department) rows = rows.filter((s) => s.department === params.department);
        if (params?.location_id) rows = rows.filter((s) => s.location_id === Number(params.location_id) || s.location_id === null);
        return Promise.resolve({ data: rows });
      }
      return Promise.resolve({ data: [] });
    });
  });

  it("clears staff from another shop when Checklist shop changes", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <ChecklistHarness />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Ramesh \(Prod\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Kavya \(Sales\)/)).not.toBeInTheDocument();

    // Switch shop from Karur Warehouse (1) to Karur Shop (2): Ramesh disappears, Kavya appears
    fireEvent.click(screen.getByRole("combobox", { name: /^Shop/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Karur Shop/ }));

    await waitFor(() => expect(screen.queryByText(/Ramesh \(Prod\)/)).not.toBeInTheDocument());
    expect(screen.getByText(/Kavya \(Sales\)/)).toBeInTheDocument();
    expect(screen.getByText(/Meena \(All\)/)).toBeInTheDocument();
  });

  it("filters Task helpers and StaffSelect by Department and uses SegmentedControl for Repeats", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <TaskFormDialog open onOpenChange={() => {}} task={null} parentTask={null} staff={staffFixtures} onSaved={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("radiogroup", { name: "Repeats" })).toBeInTheDocument();
    expect(screen.getByText("Kavya (Sales)")).toBeInTheDocument();

    // Choose Department = Production -> Kavya disappears from helpers, StaffSelect requests department=production
    fireEvent.click(screen.getByRole("combobox", { name: /Department/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Production" }));

    await waitFor(() => expect(screen.queryByText("Kavya (Sales)")).not.toBeInTheDocument());
    expect(screen.getByText("Ramesh (Prod)")).toBeInTheDocument();
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/staff/options",
        expect.objectContaining({ department: "production" }),
      ),
    );
  });

  it("filters Meeting attendees and Chair/Owner pickers by Department", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <NewMeetingDialog open onOpenChange={() => {}} staff={staffFixtures} defaultChairId={20} onCreated={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("Kavya (Sales)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("combobox", { name: /Department/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Production" }));

    await waitFor(() => expect(screen.queryByText("Kavya (Sales)")).not.toBeInTheDocument());
    expect(screen.getByText("Ramesh (Prod)")).toBeInTheDocument();
  });
});
