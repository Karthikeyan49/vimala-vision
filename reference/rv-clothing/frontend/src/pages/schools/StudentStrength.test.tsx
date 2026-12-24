import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import StudentStrength from "./StudentStrength";

const get = vi.fn();
const put = vi.fn();
const del = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => get(...a),
    put: (...a: unknown[]) => put(...a),
    delete: (...a: unknown[]) => del(...a),
  },
  listFetcher: () => () => Promise.resolve({ data: [], summary: { seasons: [] }, pagination: { page: 1, per_page: 25, total: 0, pages: 1 } }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => true, user: { user_id: 1, role: "owner" } }),
}));

vi.mock("@/contexts/ReferenceContext", () => ({
  useReference: () => ({ schools: [{ id: 5, name: "Green Park School", code: "GP", is_active: true }] }),
}));

vi.mock("@/components/UnsavedChangesGuard", () => ({
  useUnsavedChanges: () => ({ markClean: vi.fn() }),
}));

vi.mock("@/components/erp/Pickers", () => ({
  SchoolSelect: ({ value }: { value: number | null }) => <div data-testid="school-select">{value ?? ""}</div>,
}));

describe("StudentStrength — AN-37 season normalization and Promote", () => {
  beforeEach(() => {
    get.mockReset();
    put.mockReset();
    del.mockReset();
  });

  it("enables Promote against the typed target season, keeps Pre-KG → Nursery → LKG distinct, and saves normalized season", async () => {
    const grid2627 = {
      school_id: 5,
      season: "2026-27",
      rows: [
        { class_label: "PREKG", class_name: "Pre-KG", boys: 20, girls: 15, source: "typed", versions: { boys: 1, girls: 1 } },
        { class_label: "NURSERY", class_name: "Nursery", boys: 25, girls: 20, source: "typed", versions: { boys: 1, girls: 1 } },
        { class_label: "LKG", class_name: "LKG", boys: 30, girls: 25, source: "typed", versions: { boys: 1, girls: 1 } },
        { class_label: "12", class_name: "12", boys: 10, girls: 10, source: "typed", versions: { boys: 1, girls: 1 } },
      ],
      totals: { boys: 85, girls: 70, students: 155 },
      seasons: [{ season: "2026-27", students: 155, updated_at: "2026-06-01 10:00:00" }],
      pattern_classes: ["PREKG", "NURSERY", "LKG", "UKG"],
    };

    get.mockImplementation((path: string) => {
      if (path === "/school-strength") return Promise.resolve({ data: grid2627 });
      return Promise.resolve({ data: [] });
    });

    put.mockResolvedValue({
      data: { ...grid2627, season: "2027-28" },
      message: "Strength saved",
    });

    render(
      <MemoryRouter initialEntries={["/schools/strength?school_id=5&season=2026-27"]}>
        <Routes>
          <Route path="/schools/strength" element={<StudentStrength />} />
        </Routes>
      </MemoryRouter>,
    );

    // Wait for 2026-27 grid to load
    expect(await screen.findByText("Pre-KG")).toBeInTheDocument();

    // No Promote button yet because 2026-27 is the only season on file and target season is 2026-27
    expect(screen.queryByRole("button", { name: /Promote 2026-27/i })).not.toBeInTheDocument();

    // Type "2027–2028" (en-dash, full end year) into Season box -> Promote 2026-27 appears!
    const seasonInput = screen.getByPlaceholderText("2027-28");
    fireEvent.change(seasonInput, { target: { value: "2027–2028" } });

    const promoteBtn = await screen.findByRole("button", { name: /Promote 2026-27 \(\+1 class\)/i });
    await waitFor(() => expect(promoteBtn).not.toBeDisabled());
    fireEvent.click(promoteBtn);

    // Verify Pre-KG -> Nursery (20B/15G), Nursery -> LKG (25B/20G), LKG -> UKG (30B/25G), Class 12 dropped!
    expect(screen.queryByText("Pre-KG")).not.toBeInTheDocument();
    expect(screen.getByText("Nursery")).toBeInTheDocument();
    expect(screen.getAllByText("LKG")).toHaveLength(1);
    expect(screen.getByText("UKG")).toBeInTheDocument();
    expect(screen.queryByText("12")).not.toBeInTheDocument();

    // Save submits normalized season "2027-28" and distinct Nursery / LKG / UKG rows
    fireEvent.click(screen.getByRole("button", { name: /Save strength/i }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith(
      "/school-strength",
      expect.objectContaining({
        school_id: 5,
        season: "2027-28",
        rows: [
          { class_label: "NURSERY", boys: 20, girls: 15 },
          { class_label: "LKG", boys: 25, girls: 20 },
          { class_label: "UKG", boys: 30, girls: 25 },
        ],
      }),
    );
  });
});
