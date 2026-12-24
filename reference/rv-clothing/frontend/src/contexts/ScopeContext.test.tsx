import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useScope } from "@/contexts/ScopeContext";
import { ScopeHarness, scopeReference, scopeUser } from "@/test/scopeFixtures";
import { isScopedPath } from "@/lib/scope";

vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => scopeReference }));

function Probe() {
  const state = useScope();
  return <><output>{JSON.stringify(state.scope)}</output><button onClick={() => state.setMany({ location_id: "1", school_id: "5" })}>Choose</button></>;
}
beforeEach(() => localStorage.clear());

describe("ScopeProvider", () => {
  it("persists both choices and restores them on reload", () => {
    const view = render(<ScopeHarness><Probe /></ScopeHarness>);
    fireEvent.click(screen.getByText("Choose"));
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "1", school_id: "5" });
    view.unmount();
    render(<ScopeHarness><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"1","school_id":"5"');
  });

  it("clears the previous user's choice on switch and reads only the new user's key", () => {
    const view = render(<ScopeHarness><Probe /></ScopeHarness>);
    fireEvent.click(screen.getByText("Choose"));
    localStorage.setItem("rv_erp_scope:8", JSON.stringify({ location_id: "2", school_id: "" }));
    view.rerender(<ScopeHarness user={{ ...scopeUser, user_id: 8 }}><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"2","school_id":""');
    expect(localStorage.getItem("rv_erp_scope:7")).toBeNull();
  });

  it("drops memory and storage on logout and does not restore them on a later login", () => {
    const view = render(<ScopeHarness><Probe /></ScopeHarness>);
    fireEvent.click(screen.getByText("Choose"));
    view.rerender(<ScopeHarness user={null}><Probe /></ScopeHarness>);
    expect(localStorage.getItem("rv_erp_scope:7")).toBeNull();
    view.rerender(<ScopeHarness><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"","school_id":""');
  });

  it.each([
    ["3", "6"], ["999", "999"], ["all", "-1"], [1, null],
  ])("ignores closed, missing and malformed ids (%s, %s)", (location, school) => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: location, school_id: school }));
    render(<ScopeHarness><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"","school_id":""');
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "", school_id: "" });
  });

  it("ignores a location outside the signed-in user's locations", () => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" }));
    render(<ScopeHarness user={{ ...scopeUser, all_locations: false, locations: [scopeUser.locations[1]] }}><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"","school_id":"5"');
  });

  it("stays in step across tabs, including clearing storage", () => {
    render(<ScopeHarness><Probe /></ScopeHarness>);
    act(() => {
      localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "2", school_id: "5" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "rv_erp_scope:7" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"2","school_id":"5"');
    act(() => { localStorage.clear(); window.dispatchEvent(new StorageEvent("storage", { key: null })); });
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"","school_id":""');
  });

  it("still works when browser storage is blocked", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<ScopeHarness><Probe /></ScopeHarness>);
    fireEvent.click(screen.getByText("Choose"));
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"1","school_id":"5"');
    get.mockRestore(); set.mockRestore();
  });

  it("waits for references without losing stored ids and keeps choices during revalidation", () => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" }));
    const data = scopeReference.data;
    scopeReference.data = null;
    const view = render(<ScopeHarness><Probe /></ScopeHarness>);
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!).location_id).toBe("1");
    scopeReference.data = data;
    scopeReference.loading = true;
    view.rerender(<ScopeHarness><Probe /></ScopeHarness>);
    expect(screen.getByRole("status")).toHaveTextContent('"location_id":"1","school_id":"5"');
    scopeReference.loading = false;
  });

  it("persists an explicit clear while reference data is unavailable", () => {
    localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" }));
    const data = scopeReference.data;
    scopeReference.data = null;
    function Clear() { const { clear } = useScope(); return <button onClick={clear}>Clear</button>; }
    render(<ScopeHarness><Clear /></ScopeHarness>);
    fireEvent.click(screen.getByText("Clear"));
    expect(JSON.parse(localStorage.getItem("rv_erp_scope:7")!)).toEqual({ location_id: "", school_id: "" });
    scopeReference.data = data;
  });
});

describe("scoped paths belong to their hub", () => {
  it.each(["/inventory/stock", "/inventory/rolls/4", "/inventory/labels/jobs/3", "/production/cutting", "/production/work-orders/2", "/production/challans", "/sales/advances", "/sales/students"])("includes %s", (path) => expect(isScopedPath(path)).toBe(true));
  it.each(["/", "/reports/stock", "/accounts/summary", "/schools", "/purchase/orders", "/unit-app/jobs", "/inventoryish", "/print/job-cards/2"])("excludes %s", (path) => expect(isScopedPath(path)).toBe(false));
});
