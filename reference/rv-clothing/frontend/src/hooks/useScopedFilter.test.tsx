import { act, renderHook } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { useScope } from "@/contexts/ScopeContext";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { ScopeHarness, scopeReference } from "@/test/scopeFixtures";

vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => scopeReference }));
beforeEach(() => localStorage.setItem("rv_erp_scope:7", JSON.stringify({ location_id: "1", school_id: "5" })));

it("custom-fetch panels follow changes and write back to the shared choice", () => {
  const { result } = renderHook(() => ({ filter: useScopedFilter("location_id"), scope: useScope() }), { wrapper: ScopeHarness });
  expect(result.current.filter[0]).toBe("1");
  act(() => result.current.scope.set("location_id", "2"));
  expect(result.current.filter[0]).toBe("2");
  act(() => result.current.filter[1]("all"));
  expect(result.current.scope.scope.location_id).toBe("");
});

it("adopts custom-list deep links and preserves other query parameters", () => {
  const { result } = renderHook(() => ({ filter: useScopedFilter("location_id"), scope: useScope(), location: useLocation() }), {
    wrapper: ({ children }) => <ScopeHarness path="/inventory/replenishment?location_id=2&view=rules">{children}</ScopeHarness>,
  });
  expect(result.current.filter[0]).toBe("2");
  expect(result.current.scope.scope.location_id).toBe("2");
  expect(result.current.location.search).toBe("?view=rules");
});

it("keeps ordinary local state outside the three hubs", () => {
  const { result } = renderHook(() => ({ filter: useScopedFilter("location_id", "2"), scope: useScope() }), {
    wrapper: ({ children }) => <ScopeHarness path="/reports/stock">{children}</ScopeHarness>,
  });
  expect(result.current.filter[0]).toBe("2");
  act(() => result.current.filter[1]("all"));
  expect(result.current.filter[0]).toBe("");
  expect(result.current.scope.scope.location_id).toBe("1");
});
