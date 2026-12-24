import { act, renderHook, waitFor } from "@testing-library/react";
import { useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScope } from "@/contexts/ScopeContext";
import { useServerList, type ServerListOptions } from "@/hooks/useServerList";
import { ScopeHarness, scopeReference } from "@/test/scopeFixtures";

vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => scopeReference }));
const fetcher = vi.fn(async (_params: Record<string, string>) => ({ success: true, data: [] as { id: number }[] }));
const defaults: ServerListOptions = { defaultSort: "name", filterKeys: ["location_id", "school_id", "status", "tab"], defaultFilters: { status: "active", tab: "open" }, tabKeys: ["tab"] };

function renderList(options = defaults, path = "/inventory/stock") {
  return renderHook(() => ({ list: useServerList(fetcher, options), scope: useScope(), location: useLocation(), navigate: useNavigate() }), {
    wrapper: ({ children }) => <ScopeHarness path={path}>{children}</ScopeHarness>,
  });
}
beforeEach(() => {
  fetcher.mockClear();
  localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" }));
});
afterEach(async () => { await act(async () => {}); });

describe("useServerList working scope", () => {
  it("uses shared defaults only for the keys this list declares", async () => {
    const { result } = renderList({ defaultSort: "name", filterKeys: ["school_id"] });
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    expect(result.current.list.filters).toEqual({ school_id: "5" });
    expect(fetcher.mock.lastCall?.[0]).toMatchObject({ school_id: "5" });
    expect(fetcher.mock.lastCall?.[0]).not.toHaveProperty("location_id");
  });

  it("a page dropdown changes scope, removes its URL value, and resets pagination", async () => {
    const { result } = renderList(defaults, "/inventory/stock?page=4&status=closed");
    act(() => result.current.list.setFilter("location_id", "2"));
    await waitFor(() => expect(result.current.list.filters.location_id).toBe("2"));
    expect(result.current.scope.scope.location_id).toBe("2");
    expect(result.current.location.search).toBe("?status=closed");
    expect(fetcher.mock.lastCall?.[0]).toMatchObject({ location_id: "2", page: "1", status: "closed" });
    act(() => result.current.list.setFilter("location_id", "all"));
    expect(result.current.scope.scope.location_id).toBe("");
  });

  it("changes both scope keys and local filters atomically", () => {
    const { result } = renderList();
    act(() => result.current.list.setFilters({ location_id: "2", school_id: "all", status: "closed" }));
    expect(result.current.scope.scope).toEqual({ location_id: "2", school_id: "" });
    expect(result.current.location.search).toBe("?status=closed");
    expect(result.current.list.filters).toMatchObject({ location_id: "2", school_id: "", status: "closed" });
  });

  it("adopts an arriving URL once, preserving unrelated filters and preventing stale URL overrides", () => {
    const { result } = renderList(defaults, "/inventory/stock?location_id=2&school_id=5&q=shirt&tab=closed");
    expect(result.current.scope.scope).toEqual({ location_id: "2", school_id: "5" });
    expect(result.current.location.search).toBe("?q=shirt&tab=closed");
    act(() => result.current.scope.set("location_id", "1"));
    expect(result.current.list.filters.location_id).toBe("1");
  });

  it("an All tab on a filter with its own default stays on All and asks the API for everything", async () => {
    // Cutting Standards "Versions" and Patterns "All": status defaults to active, so dropping the key brought it back.
    const { result } = renderList(defaults);
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    act(() => result.current.list.setFilters({ status: "all", tab: "all" }));
    await waitFor(() => expect(result.current.list.filters.status).toBe("all"));
    expect(result.current.list.filters.tab).toBe("all");
    expect(result.current.location.search).toBe("?status=all&tab=all");
    await waitFor(() => expect(fetcher.mock.lastCall?.[0]).toMatchObject({ status: "all", tab: "all" }));
    act(() => result.current.list.setFilter("status", ""));
    expect(result.current.list.filters.status).toBe("all");
    act(() => result.current.list.setFilter("status", "active"));
    await waitFor(() => expect(result.current.list.filters.status).toBe("active"));
    await waitFor(() => expect(fetcher.mock.lastCall?.[0]).toMatchObject({ status: "active" }));
  });

  it("an all value on a filter without a default is dropped, not sent", async () => {
    const { result } = renderList({ defaultSort: "name", filterKeys: ["kind"] }, "/reports/x");
    act(() => result.current.list.setFilter("kind", "all"));
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    expect(result.current.location.search).toBe("");
    expect(fetcher.mock.lastCall?.[0]).not.toHaveProperty("kind");
  });

  it("treats an explicit all URL value as clearing the shared value", () => {
    const { result } = renderList(defaults, "/inventory/stock?location_id=all");
    expect(result.current.scope.scope.location_id).toBe("");
    expect(result.current.list.filters.location_id).toBe("");
    expect(result.current.location.search).toBe("");
  });

  it("clearFilters clears only this page's shared keys, search and local filters, keeping tabs and defaults", () => {
    const { result } = renderList({ ...defaults, filterKeys: ["location_id", "status", "tab"] }, "/inventory/stock?q=shirt&status=closed&tab=done&page=3");
    expect(result.current.list.isFiltered).toBe(true);
    act(() => result.current.list.clearFilters());
    expect(result.current.scope.scope).toEqual({ location_id: "", school_id: "5" });
    expect(result.current.list.filters).toEqual({ location_id: "", status: "active", tab: "done" });
    expect(result.current.list.search).toBe("");
    expect(result.current.list.isFiltered).toBe(false);
    expect(result.current.location.search).toBe("?tab=done");
  });

  it("counts a shared selection even when it equals a page default, with no filtered-state flicker on adoption", () => {
    const states: boolean[] = [];
    renderHook(() => {
      const list = useServerList(fetcher, { defaultSort: "name", filterKeys: ["location_id"], defaultFilters: { location_id: "1" } });
      states.push(list.isFiltered);
    }, { wrapper: ({ children }) => <ScopeHarness path="/inventory/stock?location_id=1">{children}</ScopeHarness> });
    expect(states.length).toBeGreaterThan(1);
    expect(states.every(Boolean)).toBe(true);
  });

  it("opt-out keeps a mandatory desk's default and setters in the URL without changing scope", () => {
    const { result } = renderList({ defaultSort: "name", filterKeys: ["location_id"], scope: false, defaultFilters: { location_id: "2" } }, "/sales/collections");
    expect(result.current.list.filters.location_id).toBe("2");
    expect(result.current.list.isFiltered).toBe(false);
    act(() => result.current.list.setFilter("location_id", "1"));
    expect(result.current.location.search).toBe("?location_id=1");
    expect(result.current.scope.scope.location_id).toBe("1");
    act(() => result.current.list.setFilter("location_id", "2"));
    expect(result.current.scope.scope.location_id).toBe("1");
    act(() => result.current.list.clearFilters());
    expect(result.current.list.filters.location_id).toBe("2");
    expect(result.current.scope.scope.school_id).toBe("5");
  });

  it("can follow school while keeping location local", () => {
    const { result } = renderList({ ...defaults, scope: ["school_id"] }, "/inventory/stock?location_id=2");
    expect(result.current.list.filters).toMatchObject({ location_id: "2", school_id: "5" });
    expect(result.current.location.search).toBe("?location_id=2");
    act(() => result.current.list.setFilter("location_id", "all"));
    expect(result.current.scope.scope.location_id).toBe("1");
  });

  it("outside scoped hubs preserves URL/default behaviour and does not re-fetch when scope changes", async () => {
    const { result } = renderList({ ...defaults, defaultFilters: { location_id: "2" } }, "/purchase/orders?school_id=5");
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    expect(result.current.scope.active).toBe(false);
    expect(result.current.list.filters.location_id).toBe("2");
    const calls = fetcher.mock.calls.length;
    act(() => result.current.scope.set("location_id", "2"));
    expect(fetcher).toHaveBeenCalledTimes(calls);
    act(() => result.current.list.setFilter("school_id", "all"));
    expect(result.current.scope.scope.school_id).toBe("5");
  });

  it("header or cross-tab changes fetch page one immediately and exports use the same scope", async () => {
    const { result } = renderList(defaults, "/inventory/stock?page=7");
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    fetcher.mockClear();
    act(() => result.current.scope.set("location_id", "2"));
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    expect(fetcher.mock.calls.every(([params]) => params.location_id === "2" && params.page === "1")).toBe(true);
    expect(result.current.location.search).toBe("");
    await act(async () => { await result.current.list.fetchAll(); });
    expect(fetcher.mock.lastCall?.[0]).toMatchObject({ location_id: "2", school_id: "5", per_page: "200" });
  });

  it.each(["unit_id", "print_location_id"])("maps %s to shared location without changing the API query name", (alias) => {
    const { result } = renderList({ defaultSort: "name", filterKeys: [alias], scopeAliases: { [alias]: "location_id" } }, "/production/work-orders?location_id=2");
    expect(result.current.list.filters[alias]).toBe("2");
    expect(fetcher.mock.lastCall?.[0]).toMatchObject({ [alias]: "2" });
    expect(fetcher.mock.lastCall?.[0]).not.toHaveProperty("location_id");
    act(() => result.current.list.setFilter(alias, "1"));
    expect(result.current.scope.scope.location_id).toBe("1");
  });

  it("an alias that only fits one kind of location follows the working location only when it fits", () => {
    // The fixture's working location 1 is a warehouse.
    const fits = renderList({ defaultSort: "name", filterKeys: ["unit_id"], scopeAliases: { unit_id: "location_id" }, scopeAliasTypes: { unit_id: ["warehouse"] } }, "/production/work-orders");
    expect(fits.result.current.list.filters.unit_id).toBe("1");
    const misfit = renderList({ defaultSort: "name", filterKeys: ["unit_id"], scopeAliases: { unit_id: "location_id" }, scopeAliasTypes: { unit_id: ["unit"] } }, "/production/work-orders");
    expect(misfit.result.current.list.filters.unit_id).toBe("");
    expect(fetcher.mock.lastCall?.[0]).not.toHaveProperty("unit_id");
  });

  it("clearing an alias filter that was not applied leaves the working location alone", () => {
    const { result } = renderList({ defaultSort: "name", filterKeys: ["unit_id"], scopeAliases: { unit_id: "location_id" }, scopeAliasTypes: { unit_id: ["unit"] } }, "/production/work-orders");
    act(() => result.current.list.setFilter("unit_id", ""));
    expect(result.current.scope.scope.location_id).toBe("1");
    act(() => result.current.list.setFilter("unit_id", "2"));
    expect(result.current.scope.scope.location_id).toBe("2");
  });

  it("keeps the scope across list navigation and ignores stale URL ids", () => {
    const { result } = renderList(defaults, "/inventory/stock?location_id=999");
    expect(result.current.list.filters.location_id).toBe("");
    act(() => result.current.scope.set("location_id", "2"));
    act(() => result.current.navigate("/sales/students"));
    expect(result.current.list.filters).toMatchObject({ location_id: "2", school_id: "5" });
  });
});
