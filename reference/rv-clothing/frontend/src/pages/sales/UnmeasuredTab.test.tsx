import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { UnmeasuredTab } from "./UnmeasuredTab";

const mockRows = [
  { id: "1:10", customer_id: 1, student_code: "ST-1", person_name: "Divya", class_name: "4", section: "B", gender: "female", phone: "9842012345", item_id: 10, item_name: "Shirt", season: "2026-27" },
];

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ schools: [{ id: 3, name: "Green Park", is_active: true }] }) }));
vi.mock("@/hooks/useServerList", () => ({
  useServerList: () => ({
    rows: mockRows,
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1, sort: "name", dir: "asc" },
    summary: { total: 1, students_count: 1, classes: ["4"], sections: ["B"], garments: [{ item_id: 10, item_name: "Shirt" }], season: "2026-27" },
    loading: false,
    initialLoading: false,
    search: "",
    setSearch: vi.fn(),
    filters: { class: "", section: "", item_id: "", gender: "" },
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    sort: "name",
    dir: "asc",
    toggleSort: vi.fn(),
    setSort: vi.fn(),
    page: 1,
    setPage: vi.fn(),
    perPage: 25,
    setPerPage: vi.fn(),
    reload: vi.fn(),
    fetchAll: vi.fn(async () => mockRows),
    isFiltered: false,
    clearFilters: vi.fn(),
    activeFilters: [],
    resetFilters: vi.fn(),
  }),
}));

it("shows unmeasured student with class, section, garment and measure link", () => {
  const router = createMemoryRouter([
    { path: "/sales/measurements", element: <UnmeasuredTab schoolId="3" season="2026-27" onSchoolChange={vi.fn()} onSeasonChange={vi.fn()} /> },
  ], { initialEntries: ["/sales/measurements"] });
  render(<RouterProvider router={router} />);
  expect(screen.getByText("Divya")).toBeInTheDocument();
  expect(screen.getByText("Shirt")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Measure/i })).toHaveAttribute("href", "/sales/measurements/new?customer=1&item_id=10");
});
