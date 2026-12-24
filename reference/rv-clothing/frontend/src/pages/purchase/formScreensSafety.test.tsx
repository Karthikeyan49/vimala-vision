import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, Link, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import { DialogHost } from "@/components/erp/DialogHost";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { VendorForm, blankVendor } from "./Vendors";
import { RulesTab } from "../teams/Attendance";

const mocks = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn(), reload: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { post: mocks.post, put: mocks.put, get: vi.fn(async () => ({ data: [] })) } }));
vi.mock("@/hooks/useRecord", () => ({ useFetch: () => ({ data: { weekly_off_day: 0, work_start_time: "09:00", late_after_minutes: 15, weekdays: ["Sunday", "Monday"], overrides: [] }, reload: mocks.reload }) }));

function VendorPage() {
  const [form, setForm] = useState(blankVendor);
  const nav = useFormRouteNav("/vendors");
  return <><UnsavedChangesGuard /><DialogHost /><Link to="/other">Sidebar</Link>
    <FormRoute backTo="/vendors" backLabel="Vendors"><VendorForm form={form} setForm={(next) => { if (next) setForm(next); else nav.close(); }} onDone={nav.saved} /></FormRoute>
  </>;
}
function WorkPage() { return <><UnsavedChangesGuard /><Link to="/other">Sidebar</Link><RulesTab /></>; }
function renderPage(element: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element }, { path: "/other", element: <p>Other screen</p> }, { path: "/vendors", element: <p>Vendor saved</p> }]);
  render(<RouterProvider router={router} />);
  return router;
}
beforeEach(() => {
  mocks.post.mockReset().mockResolvedValue({ data: { id: 42, name: "Cotton Mill" } });
  mocks.put.mockReset().mockResolvedValue({ data: {} });
});
describe("real record form and work-screen draft safety", () => {
  it("keeps a real vendor form intact after refusing sidebar navigation, then saves without a discard question", async () => {
    const router = renderPage(<VendorPage />);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Cotton Mill" } });
    fireEvent.change(screen.getByLabelText(/Mobile/), { target: { value: "9876543210" } });
    fireEvent.click(screen.getByText("Sidebar")); fireEvent.click(await screen.findByText("Keep editing"));
    expect(screen.getByLabelText(/^Name/)).toHaveValue("Cotton Mill");
    fireEvent.click(screen.getByRole("button", { name: "Add supplier" }));
    expect(await screen.findByText("Vendor saved")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?open=42"); expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.post).toHaveBeenCalledWith("/parties", expect.objectContaining({ name: "Cotton Mill", mobile: "9876543210" }));
  });
  it("protects the actual attendance rules editor and clears it after saving", async () => {
    renderPage(<WorkPage />);
    fireEvent.change(screen.getByLabelText("Work starts at"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByText("Sidebar")); fireEvent.click(await screen.findByText("Keep editing"));
    expect(screen.getByLabelText("Work starts at")).toHaveValue("10:00");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith("/attendance/config", expect.objectContaining({ work_start_time: "10:00" })));
    fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByText("Other screen")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
