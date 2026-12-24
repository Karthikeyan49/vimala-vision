import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import VendorFormPage from "../VendorFormPage";

const state = vi.hoisted(() => ({ editId: null as number | null }));
vi.mock("@/components/erp/formSurface", async (original) => {
  const actual = await original<typeof import("@/components/erp/formSurface")>();
  return { ...actual, useRouteForm: () => ({ editId: state.editId, form: { id: state.editId, name: "Cotton Mill" }, dirty: false, error: null, setForm: vi.fn() }) };
});
vi.mock("../Vendors", () => ({
  blankVendor: vi.fn(), vendorToForm: vi.fn(),
  VendorForm: ({ setForm, onDone }: { setForm: (f: null) => void; onDone: (id: number) => void }) => <>
    <button onClick={() => { onDone(42); setForm(null); }}>Save vendor</button>
    <button onClick={() => setForm(null)}>Cancel</button>
  </>,
}));
vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));

function Destination() { const l = useLocation(); return <output>{l.pathname}{l.search}</output>; }
function page(editId: number | null) {
  state.editId = editId;
  render(<MemoryRouter initialEntries={[editId ? `/purchase/vendors/${editId}/edit` : "/purchase/vendors/new"]}>
    <Routes><Route path="/purchase/vendors/new" element={<VendorFormPage />} /><Route path="/purchase/vendors/:id/edit" element={<VendorFormPage />} /><Route path="*" element={<Destination />} /></Routes>
  </MemoryRouter>);
}

describe("vendor form return navigation", () => {
  it("opens the saved vendor after the form closes, including after creating a new vendor", () => {
    page(null); fireEvent.click(screen.getByRole("button", { name: "Save vendor" }));
    expect(screen.getByRole("status")).toHaveTextContent("/purchase/vendors/42");
  });
  it("opens the saved record after editing without the close callback overriding it", () => {
    page(17); fireEvent.click(screen.getByRole("button", { name: "Save vendor" }));
    expect(screen.getByRole("status")).toHaveTextContent("/purchase/vendors/42");
  });
  it("Cancel returns to the current vendor page", () => {
    page(17); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("status")).toHaveTextContent("/purchase/vendors/17");
  });
});
