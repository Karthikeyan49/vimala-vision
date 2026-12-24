import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { LinkItemDialog } from "./Schools";

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    put: vi.fn(),
    delete: vi.fn(),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: [],
    locations: [],
    schools: [{ id: 7, name: "Green Park School" }],
    options: () => [],
    refresh: vi.fn(),
  }),
}));

vi.mock("@/components/erp/Pickers", () => ({
  SchoolSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <button type="button" onClick={() => onChange(7)}>
      {value ? `School ${value}` : "Choose school…"}
    </button>
  ),
  ItemPicker: ({ value, onChange }: { value: number | null; onChange: (item: { id: number; name: string } | null) => void }) => (
    <div>
      <button type="button" onClick={() => onChange({ id: 42, name: "Boys Shirt" })}>
        Pick Boys Shirt
      </button>
      <button type="button" onClick={() => onChange({ id: 43, name: "Unisex Belt" })}>
        Pick Unisex Belt
      </button>
      <span>{value ? `Item ${value}` : "No item"}</span>
    </div>
  ),
  PartyPicker: () => <div />,
}));

describe("School uniform form (SJ-3)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiPost.mockResolvedValue({ data: { id: 1 }, message: "Uniform linked" });
  });

  it("shows class pickers, limits gender by garment wearer, defaults season to null and submits structured fields", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/items/42") {
        return Promise.resolve({ data: { item: { id: 42, name: "Boys Shirt", wearer: "boys" }, variants: [] } });
      }
      if (path === "/items/43") {
        return Promise.resolve({ data: { item: { id: 43, name: "Unisex Belt", wearer: "unisex" }, variants: [] } });
      }
      return Promise.resolve({ data: [] });
    });

    const onDone = vi.fn();
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, can: () => true }}>
          <LinkItemDialog init={{ school_id: 7 }} onClose={vi.fn()} onDone={onDone} />
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    // Pick a boys' garment -> Worn by limits to Boys only and defaults to Boys
    fireEvent.click(screen.getByRole("button", { name: "Pick Boys Shirt" }));
    const wornBy = await screen.findByRole("radiogroup", { name: "Worn by" });
    await waitFor(() => {
      expect(within(wornBy).getByRole("radio", { name: "Boys" })).toBeChecked();
      expect(within(wornBy).queryByRole("radio", { name: "Girls" })).not.toBeInTheDocument();
      expect(within(wornBy).queryByRole("radio", { name: "Both" })).not.toBeInTheDocument();
    });

    // Pick classes using the class picker chips
    fireEvent.click(screen.getByRole("checkbox", { name: "LKG" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "2" }));

    // Set sets per student to 2, leave season empty (always / null)
    const setsInput = screen.getByLabelText(/^Sets per student/);
    fireEvent.change(setsInput, { target: { value: "2" } });

    fireEvent.click(screen.getByRole("button", { name: "Link item" }));

    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith("/school-items", {
        school_id: 7,
        item_id: 42,
        classes: ["LKG", "1", "2"],
        gender: "boys",
        sets_per_student: 2,
        buy_pct: 100,
        season: null,
        last_season: null,
      });
    });
    expect(onDone).toHaveBeenCalled();
  });
});
