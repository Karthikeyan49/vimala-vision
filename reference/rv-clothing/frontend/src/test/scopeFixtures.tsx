/* eslint-disable react-refresh/only-export-components -- Shared fixtures are used only by tests. */
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import type { ReferenceContextValue } from "@/contexts/ReferenceDataContext";
import type { RefLocation, RefSchool, ReferenceData, User } from "@/types/common";

export const scopeLocations: RefLocation[] = [
  { id: 1, code: "WH", name: "Karur Warehouse", type: "warehouse", is_active: true, tracks_stock: true, pos_enabled: false, parent_id: null, stall_start: null, stall_end: null },
  { id: 2, code: "SHOP", name: "Karur Shop", type: "shop", is_active: true, tracks_stock: true, pos_enabled: true, parent_id: null, stall_start: null, stall_end: null },
  { id: 3, code: "CLOSED", name: "Closed stall", type: "stall", is_active: false, tracks_stock: true, pos_enabled: false, parent_id: null, stall_start: null, stall_end: null },
];
export const scopeSchools: RefSchool[] = [
  { id: 5, code: "GP", name: "Green Park Public School", is_active: true, season: "2026", party_id: null },
  { id: 6, code: "OLD", name: "Old school", is_active: false, season: "2025", party_id: null },
];
export const scopeUser: User = { user_id: 7, name: "Test owner", email: null, phone: null, role: "owner", role_label: "Owner", all_locations: true, pos_allowed: true, approver_level: 0, locations: scopeLocations.filter((l) => l.is_active), permissions: ["stock.view", "sales.view", "production.view"] };
export const scopeReference = {
  data: { locations: scopeLocations, schools: scopeSchools } as ReferenceData,
  loading: false, locations: scopeLocations, schools: scopeSchools,
  label: (_list: string, value: string) => value,
} as ReferenceContextValue;

export function ScopeHarness({ children, path = "/inventory/stock", user = scopeUser }: { children: ReactNode; path?: string; user?: User | null }) {
  return <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthContext.Provider value={{ ...defaultAuthValue, user }}><ScopeProvider>{children}</ScopeProvider></AuthContext.Provider></MemoryRouter>;
}
