import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import PatternFormPage from "./PatternFormPage";

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPut = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    put: (...args: unknown[]) => apiPut(...args),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: [],
    locations: [],
    schools: [{ id: 7, name: "Green Park School" }],
    options: () => [],
    refresh: vi.fn(),
  }),
}));

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, can: () => true }}>
        <Routes>
          <Route path="/production/patterns/new" element={<PatternFormPage />} />
          <Route path="/production/patterns/:id/edit" element={<PatternFormPage />} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("PatternForm wearer gender limits and uniform prefill (SJ-1, SJ-3)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiPut.mockReset();
    apiPost.mockResolvedValue({ data: { id: 99 }, message: "Saved" });
  });

  it("limits group gender choices to Boys only for a boys' garment and defaults new groups to Boys", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/items/12") {
        return Promise.resolve({
          data: {
            item: { id: 12, name: "Boys Shirt", wearer: "boys" },
            variants: [{ id: 101, size: "24", is_active: true }],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mountAt("/production/patterns/new?school_id=7&item_id=12&classes=1%E2%80%935&sets=2");

    const wornBy = await screen.findByRole("radiogroup", { name: "Worn by" });
    expect(within(wornBy).getByRole("radio", { name: "Boys" })).toBeChecked();
    expect(within(wornBy).queryByRole("radio", { name: "Girls" })).not.toBeInTheDocument();
    expect(within(wornBy).queryByRole("radio", { name: "Both" })).not.toBeInTheDocument();

    // Clicking "+ Add class group" also defaults the new group to Boys only
    fireEvent.click(screen.getByRole("button", { name: /Add class group/ }));
    await waitFor(() => {
      expect(screen.getAllByRole("radiogroup", { name: "Worn by" })).toHaveLength(2);
    });
    const second = screen.getAllByRole("radiogroup", { name: "Worn by" })[1];
    expect(within(second).getByRole("radio", { name: "Boys" })).toBeChecked();
    expect(within(second).queryByRole("radio", { name: "Girls" })).not.toBeInTheDocument();
  });

  it("prefills school, garment, classes, gender and sets from uniform coverage link", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/items/18") {
        return Promise.resolve({
          data: {
            item: { id: 18, name: "Girls Skirt", wearer: "girls" },
            variants: [
              { id: 201, size: "26", is_active: true },
              { id: 202, size: "28", is_active: true },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mountAt("/production/patterns/new?school_id=7&item_id=18&classes=6%E2%80%9310&gender=girls&sets=2");

    const wornBy = await screen.findByRole("radiogroup", { name: "Worn by" });
    expect(within(wornBy).getByRole("radio", { name: "Girls" })).toBeChecked();
    expect(within(wornBy).queryByRole("radio", { name: "Boys" })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("6–10")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Sets per student/)).toHaveValue("2");
  });

  it("offers Boys, Girls and Both for a unisex garment", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/items/20") {
        return Promise.resolve({
          data: {
            item: { id: 20, name: "School Tie", wearer: "unisex" },
            variants: [{ id: 301, size: "Std", is_active: true }],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mountAt("/production/patterns/new?school_id=7&item_id=20&classes=1%E2%80%935&gender=both&sets=1");

    // Unisex + gender=both prefills one group per gender (boys and girls), each offering Boys / Girls / Both
    await waitFor(() => {
      expect(screen.getAllByRole("radiogroup", { name: "Worn by" })).toHaveLength(2);
    });
    const first = screen.getAllByRole("radiogroup", { name: "Worn by" })[0];
    expect(within(first).getByRole("radio", { name: "Boys" })).toBeChecked();
    expect(within(first).getByRole("radio", { name: "Girls" })).toBeInTheDocument();
    expect(within(first).getByRole("radio", { name: "Both" })).toBeInTheDocument();
  });
});
