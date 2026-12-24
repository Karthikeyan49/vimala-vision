import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import ManufacturingSetup, { CostingRedirect, PatternsRedirect, StandardsRedirect } from "./ManufacturingSetup";
import WorkCardsHome, { ChallansRedirect } from "./WorkCardsHome";

vi.mock("./Boms", () => ({ default: ({ embedded }: { embedded?: boolean }) => <div data-testid="standards">Standards {String(embedded)}</div> }));
vi.mock("./Patterns", () => ({ default: ({ embedded }: { embedded?: boolean }) => <div data-testid="patterns">Patterns {String(embedded)}</div> }));
vi.mock("./Costing", () => ({ default: ({ embedded }: { embedded?: boolean }) => <div data-testid="costing">Costing {String(embedded)}</div> }));
vi.mock("./WorkOrders", () => ({ default: ({ embedded }: { embedded?: boolean }) => <div data-testid="cards">Cards {String(embedded)}</div> }));
vi.mock("./Challans", () => ({ default: ({ embedded }: { embedded?: boolean }) => <div data-testid="challans">Challans {String(embedded)}</div> }));
const all: PermissionKey[] = ["production.view", "production.plan", "production.manage", "costing.view"];
function Probe() { const l = useLocation(); return <output>{l.pathname}{l.search} · {l.state?.keep}</output>; }
function mount(child: React.ReactNode, path: string, permissions = all) {
  return render(<MemoryRouter initialEntries={[{ pathname: path.split("?")[0], search: path.includes("?") ? `?${path.split("?")[1]}` : "", state: { keep: "prefill" } }]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, can: (p) => hasPermission(permissions, p), permissions }}>{child}<Probe /></AuthContext.Provider>
  </MemoryRouter>);
}
describe("Manufacturing grouped registers", () => {
  it("embeds standards, patterns and costing under their setup tabs", () => {
    mount(<ManufacturingSetup />, "/production/setup?section=patterns");
    expect(screen.getByTestId("patterns")).toHaveTextContent("true");
    fireEvent.click(screen.getByRole("tab", { name: "Costing" }));
    expect(screen.getByTestId("costing")).toHaveTextContent("true");
    fireEvent.click(screen.getByRole("tab", { name: "Cutting Standards" }));
    expect(screen.getByTestId("standards")).toHaveTextContent("true");
  });
  it("filters setup tabs for cost-only roles even on a disallowed section query", () => {
    mount(<ManufacturingSetup />, "/production/setup?section=standards", ["costing.view"]);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "Costing" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Stage wages" })).toBeInTheDocument();
    expect(screen.getByTestId("costing")).toBeInTheDocument();
    expect(screen.queryByTestId("standards")).not.toBeInTheDocument();
  });
  it("keeps Job-Work Challans beside the daily work-card register", () => {
    mount(<WorkCardsHome />, "/production/work-orders");
    expect(screen.getByTestId("cards")).toHaveTextContent("true");
    fireEvent.click(screen.getByRole("tab", { name: "Job-Work Challans" }));
    expect(screen.getByTestId("challans")).toHaveTextContent("true");
    expect(screen.getByRole("status")).toHaveTextContent("section=challans");
  });
  it.each([
    ["/production/bom", <StandardsRedirect />, "/production/setup", "standards"],
    ["/production/patterns", <PatternsRedirect />, "/production/setup", "patterns"],
    ["/production/costing", <CostingRedirect />, "/production/setup", "costing"],
    ["/production/challans", <ChallansRedirect />, "/production/work-orders", "challans"],
  ])("preserves open, filter and prefill context from legacy %s", (path, redirect, to, section) => {
    mount(<Routes><Route path={String(path)} element={redirect} /><Route path={String(to)} element={<div>Destination</div>} /></Routes>, `${path}?open=42&school_id=7`);
    expect(screen.getByRole("status")).toHaveTextContent(`${to}?open=42&school_id=7&section=${section} · prefill`);
  });
});
