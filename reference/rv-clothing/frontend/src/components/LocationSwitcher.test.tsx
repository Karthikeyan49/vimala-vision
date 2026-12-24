import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocationSwitcher } from "@/components/LocationSwitcher";
import { ScopeHarness, scopeReference, scopeUser } from "@/test/scopeFixtures";

vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => scopeReference }));
vi.mock("@/components/ui/popover", async () => {
  const React = await import("react");
  const Context = React.createContext({ open: false, show: () => {} });
  return {
    Popover: ({ children }: { children: ReactNode }) => {
      const [open, setOpen] = React.useState(false);
      return <Context.Provider value={{ open, show: () => setOpen(true) }}>{children}</Context.Provider>;
    },
    PopoverTrigger: ({ children }: { children: ReactElement }) => {
      const { show } = React.useContext(Context);
      return React.cloneElement(children, { onClick: show });
    },
    PopoverContent: ({ children }: { children: ReactNode }) => React.useContext(Context).open ? <div>{children}</div> : null,
  };
});
// The button owns selection and visibility; the shared picker's modal/focus code
// is outside this unit test. Keep its value/onChange/options contract intact.
vi.mock("@/components/raymond/Field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => <label>{label}{children}</label>,
  NativeSelect: ({ value, onChange, options, placeholder, "aria-label": label }: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; placeholder: string; "aria-label": string }) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}><option value="">{placeholder}</option>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
  ),
}));
beforeEach(() => localStorage.clear());

const button = () => screen.getByRole("button", { name: /^Working in:/ });

describe("LocationSwitcher", () => {
  it.each(["/reports/stock", "/purchase/orders", "/schools/setup", "/"])("stays on pages that do not use the choice and says so (%s)", (path) => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "" }));
    render(<ScopeHarness path={path}><LocationSwitcher /></ScopeHarness>);
    expect(button()).toHaveTextContent("Not used on this page");
    fireEvent.click(button());
    expect(screen.getByText(/This page is not filtered by location or school/)).toBeInTheDocument();
  });

  it("names both all-values, with nothing to clear", () => {
    render(<ScopeHarness><LocationSwitcher /></ScopeHarness>);
    expect(button()).toHaveAccessibleName("Working in: All locations · All schools");
    expect(button()).not.toHaveTextContent("Not used on this page");
    fireEvent.click(button());
    expect(screen.queryByRole("button", { name: "Show everything" })).not.toBeInTheDocument();
  });

  it("shows the chosen names and clears both choices", () => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" }));
    render(<ScopeHarness><LocationSwitcher /></ScopeHarness>);
    expect(button()).toHaveAccessibleName("Working in: Karur Warehouse · Green Park Public School");
    fireEvent.click(button());
    fireEvent.click(screen.getByRole("button", { name: "Show everything" }));
    expect(button()).toHaveAccessibleName("Working in: All locations · All schools");
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "", school_id: "" });
  });

  it("writes the chosen location and school, and All locations takes the location back", () => {
    render(<ScopeHarness><LocationSwitcher /></ScopeHarness>);
    fireEvent.click(button());
    expect(screen.getByText(/Lists on this page/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "Karur Warehouse warehouse" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Working school" }), { target: { value: "5" } });
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "1", school_id: "5" });
    fireEvent.click(screen.getByRole("option", { name: /^All locations/ }));
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "", school_id: "5" });
  });

  it("offers only active locations this user may use", () => {
    render(<ScopeHarness user={{ ...scopeUser, all_locations: false, locations: [scopeUser.locations[1]] }}><LocationSwitcher /></ScopeHarness>);
    fireEvent.click(button());
    expect(screen.getByRole("option", { name: "Karur Shop shop" })).toBeInTheDocument();
    expect(screen.queryByText("Karur Warehouse")).not.toBeInTheDocument();
    expect(screen.queryByText("Closed stall")).not.toBeInTheDocument();
  });
});
