import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { DialogHost } from "@/components/erp/DialogHost";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import MeasurementFormPage from "./MeasurementFormPage";

const data = vi.hoisted(() => ({ garments: [] as unknown[] }));
vi.mock("@/lib/api/admin", () => ({
  api: { get: vi.fn(async (path: string) => {
    const person = { id: 42, name: "Arun K", kind: "student", school_name: "Green Park" };
    return { data: path === "/students/lookup" ? [person] : { person, garments: data.garments, records: [] } };
  }) },
}));

it("opens the selected measurement form without treating the search as unsaved work", async () => {
  const router = createMemoryRouter([{
    path: "/sales/measurements/new",
    element: <><UnsavedChangesGuard /><DialogHost /><MeasurementFormPage /></>,
  }], { initialEntries: ["/sales/measurements/new"] });
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Mobile, ID or name" }), { target: { value: "Arun K" } });
  fireEvent.click(await screen.findByRole("button", { name: /Arun K/ }));
  expect(await screen.findByRole("heading", { name: "Measure Arun K" })).toBeInTheDocument();
  expect(router.state.location.search).toBe("?customer=42");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("offers suggested sizes first for a shared garment and keeps trial choices available", async () => {
  data.garments = [{
    item_id: 8, name: "Shared skirt", sku: "SKIRT", fields: [], sizes: [{ id: 81, size: "26" }, { id: 82, size: "28" }],
    pattern_id: 101, patterns: [
      { id: 101, name: "Junior girls", suggested_size_ids: [82] },
      { id: 102, name: "Junior alternate", suggested_size_ids: [81] },
    ],
  }];
  const router = createMemoryRouter([{ path: "/sales/measurements/new", element: <MeasurementFormPage /> }],
    { initialEntries: ["/sales/measurements/new?customer=42"] });
  render(<RouterProvider router={router} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /Shared skirt/ }));
  const trial = screen.getByLabelText("Trial size");
  fireEvent.click(trial);
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual(["28 · Suggested", "26"]);
  fireEvent.click(options[1]);
  fireEvent.click(screen.getByLabelText("Pattern"));
  fireEvent.click(await screen.findByRole("option", { name: "Junior alternate" }));
  fireEvent.click(trial);
  expect(await screen.findByRole("option", { name: "26 · Suggested" })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("option", { name: /^28$/ }));
  expect(trial).toHaveTextContent("28");
  expect(screen.getByLabelText("Final size")).toHaveTextContent("26 · Suggested");
});
