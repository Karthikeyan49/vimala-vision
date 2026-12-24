import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { GlobalSearch } from "./GlobalSearch";

const { search } = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("@/lib/api/search", () => ({ SEARCH_MIN_CHARS: 2, searchApi: { global: search } }));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

const roll = { group: "Rolls", title: "Roll RL-00012", subtitle: "White poplin", url: "/inventory/rolls/12", exact: true };

function openSearch() {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions: ["stock.view"] }}>
        <Routes>
          <Route path="/" element={<GlobalSearch compact />} />
          <Route path="/inventory/rolls/12" element={<h1>Opened roll</h1>} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Search everything" }));
}

beforeEach(() => search.mockReset());

it("runs the regular barcode lookup and opens a single camera match", async () => {
  search.mockResolvedValue([roll]);
  openSearch();
  readCamera("RL-00012");
  expect(await screen.findByRole("heading", { name: "Opened roll" })).toBeInTheDocument();
  expect(search).toHaveBeenCalledWith("RL-00012", expect.any(AbortSignal));
});

it("shows the scanned search results for the user to pick when several match", async () => {
  search.mockResolvedValue([roll, { ...roll, title: "Other roll", url: "/inventory/rolls/13" }]);
  openSearch();
  readCamera("RL-00012");
  expect(await screen.findByRole("option", { name: /Roll RL-00012/ })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /Other roll/ })).toBeInTheDocument();
  expect(screen.getByRole("combobox")).toHaveValue("RL-00012");
});

it("lists customers and suppliers apart, though the server sends them together", async () => {
  search.mockResolvedValue([
    { group: "Contacts", title: "Anbu", subtitle: "C-1", url: "/sales/customers/1" },
    { group: "Contacts", title: "Anand Mills", subtitle: "S-1", url: "/purchase/vendors/2" },
  ]);
  openSearch();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "an" } });
  expect(await screen.findByText("Customers")).toBeInTheDocument();
  expect(screen.getByText("Suppliers", { selector: "[cmdk-group-heading]" })).toBeInTheDocument();
  expect(screen.queryByText("Contacts")).not.toBeInTheDocument();
});

it("opens and closes once on the keyboard shortcut's event", () => {
  // jsdom answers false to every media query, so the phone's icon is the one in view.
  render(<MemoryRouter><AuthContext.Provider value={{ ...defaultAuthValue, permissions: ["stock.view"] }}><GlobalSearch /><GlobalSearch compact /></AuthContext.Provider></MemoryRouter>);
  act(() => { window.dispatchEvent(new Event("erp-keyboard-search")); });
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
  act(() => { window.dispatchEvent(new Event("erp-keyboard-search")); });
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});
