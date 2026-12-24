import { describe, expect, it } from "vitest";
import { activeTab, hubTabsFor, screenCode } from "@/lib/hubs";
import { canOpenPath, routeTitle } from "@/lib/navigation";
import { PERMISSIONS } from "@/lib/permissions";

describe("Manufacturing six-home map", () => {
  it("puts daily work before setup and preserves each old screen's identity", () => {
    const tabs = hubTabsFor("production", PERMISSIONS);
    expect(tabs.map((t) => t.title)).toEqual(["Overview", "School Job Cards", "Work Cards", "Cutting", "Material Planning", "Setup"]);
    for (const [path, code, host, title] of [["/production/bom", "PR-01", "PR-11", "Cutting Standards"], ["/production/patterns", "PR-08", "PR-11", "Patterns"], ["/production/costing", "PR-07", "PR-11", "Costing"], ["/production/challans", "PR-06", "PR-02", "Job-Work Challans"]]) {
      expect(screenCode(path)).toBe(code);
      expect(activeTab(tabs, `${path}/42`)?.code).toBe(host);
      expect(routeTitle(path)).toBe(title);
      expect(canOpenPath(PERMISSIONS, path)).toBe(true);
    }
  });
  it("keeps cost-only and cutting-only roles within their authorized homes", () => {
    expect(hubTabsFor("production", ["costing.view"]).map((t) => t.code)).toEqual(["PR-10", "PR-11"]);
    expect(canOpenPath(["costing.view"], "/production/setup")).toBe(true);
    expect(canOpenPath(["costing.view"], "/production/costing/42")).toBe(true);
    expect(canOpenPath(["costing.view"], "/production/bom")).toBe(false);
    expect(hubTabsFor("production", ["cutting.view"]).map((t) => t.code)).toEqual(["PR-10", "PR-03", "PR-11"]);
    expect(canOpenPath(["production.plan"], "/production/patterns")).toBe(true);
    expect(canOpenPath(["production.plan"], "/production/challans")).toBe(false);
    expect(canOpenPath(["pos.use"], "/production/overview")).toBe(false);
  });
});
