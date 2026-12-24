import { describe, expect, it } from "vitest";
import { activeTab, hubFor, hubTabsFor, screenCode } from "./hubs";
import { canOpenPath, routeTitle } from "./navigation";
import { PERMISSIONS } from "./permissions";

describe("Inventory 7-tab hub consolidation and deep links", () => {
  it("exposes exactly 7 Inventory tabs to owner without duplicate roll/replenish/opening tabs", () => {
    const tabs = hubTabsFor("inventory", PERMISSIONS);
    expect(tabs.map((t) => t.code)).toEqual(["IN-01", "MD-01", "IN-02", "IN-06", "IN-05", "IN-07", "MD-04"]);
    expect(tabs.map((t) => t.title)).toEqual([
      "Stock Overview",
      "Items & Variants",
      "Stock Transfers",
      "Stock Count",
      "Barcode Labels",
      "Stock Valuation",
      "Locations",
    ]);
  });

  it("preserves legacy deep links via hubFor, activeTab, screenCode, and canOpenPath without extra tabs", () => {
    const ownerTabs = hubTabsFor("inventory", PERMISSIONS);

    expect(hubFor(["purchase", "inventory"], PERMISSIONS, "/inventory/rolls")).toBe("inventory");
    expect(hubFor(["purchase", "inventory"], PERMISSIONS, "/inventory/replenishment")).toBe("inventory");
    expect(hubFor(["purchase", "inventory"], PERMISSIONS, "/inventory/opening")).toBe("inventory");

    expect(activeTab(ownerTabs, "/inventory/rolls")?.code).toBe("IN-01");
    expect(activeTab(ownerTabs, "/inventory/rolls/42")?.code).toBe("IN-01");
    expect(activeTab(ownerTabs, "/inventory/replenishment")?.code).toBe("IN-01");
    expect(activeTab(ownerTabs, "/inventory/opening")?.code).toBe("IN-06");

    expect(screenCode("/inventory/rolls")).toBe("IN-04");
    expect(screenCode("/inventory/replenishment")).toBe("IN-03");
    expect(screenCode("/inventory/opening")).toBe("IN-08");
    expect(routeTitle("/inventory/opening")).toBe("Opening Stock");

    // Custom roles without stock.view still retain access to embedded Stock Overview & legacy deep links
    expect(canOpenPath(["cutting.view"], "/inventory/stock")).toBe(true);
    expect(canOpenPath(["replenish.view"], "/inventory/stock")).toBe(true);
    expect(canOpenPath(["cutting.view"], "/inventory/rolls/12")).toBe(true);
    expect(canOpenPath(["replenish.view"], "/inventory/replenishment")).toBe(true);
    expect(canOpenPath(["stock.adjust"], "/inventory/opening")).toBe(true);
    expect(canOpenPath(["pos.use"], "/inventory/stock")).toBe(false);
    expect(hubTabsFor("inventory", ["cutting.view"]).map((t) => t.code)).toEqual(["IN-01"]);
  });
});

describe("Sales 8-tab hub consolidation and deep links", () => {
  it("exposes exactly 8 Sales tabs to owner with the 7 folded screens moved to EXTRA_HUB_PAGES", () => {
    const tabs = hubTabsFor("sales", PERMISSIONS);
    expect(tabs.map((t) => t.code)).toEqual([
      "SL-01",
      "SL-05",
      "SL-02",
      "SL-07",
      "SL-03",
      "MD-05",
      "SL-06",
      "SL-09",
    ]);
    expect(tabs.map((t) => t.title)).toEqual([
      "Sales Orders",
      "Customers",
      "Retail Bill",
      "Counter & Cash",
      "Dispatch & Collections",
      "Pricing",
      "Sales Targets",
      "Measurements",
    ]);
  });

  it("maps legacy Sales deep links to their host tabs and preserves codes and titles", () => {
    const ownerTabs = hubTabsFor("sales", PERMISSIONS);

    for (const legacy of [
      "/sales/tracking",
      "/sales/students",
      "/sales/vouchers",
      "/sales/advances",
      "/sales/collections",
      "/sales/offers",
      "/sales/sets",
    ]) {
      expect(hubFor(["purchase", "sales"], PERMISSIONS, legacy)).toBe("sales");
    }

    expect(activeTab(ownerTabs, "/sales/tracking")?.code).toBe("SL-01");
    expect(activeTab(ownerTabs, "/sales/students")?.code).toBe("SL-05");
    expect(activeTab(ownerTabs, "/sales/students/9")?.code).toBe("SL-05");
    expect(activeTab(ownerTabs, "/sales/vouchers")?.code).toBe("SL-07");
    expect(activeTab(ownerTabs, "/sales/vouchers/7")?.code).toBe("SL-07");
    expect(activeTab(ownerTabs, "/sales/advances")?.code).toBe("SL-07");
    expect(activeTab(ownerTabs, "/sales/collections")?.code).toBe("SL-03");
    expect(activeTab(ownerTabs, "/sales/collections/3")?.code).toBe("SL-03");
    expect(activeTab(ownerTabs, "/sales/collections/book")?.code).toBe("SL-03");
    expect(activeTab(ownerTabs, "/sales/offers")?.code).toBe("MD-05");
    expect(activeTab(ownerTabs, "/sales/offers/4")?.code).toBe("MD-05");
    expect(activeTab(ownerTabs, "/sales/sets")?.code).toBe("MD-05");

    expect(screenCode("/sales/tracking")).toBe("SL-10");
    expect(routeTitle("/sales/tracking")).toBe("Order Tracking");
    expect(screenCode("/sales/students")).toBe("MD-07");
    expect(routeTitle("/sales/students")).toBe("Students & Customers");
    expect(screenCode("/sales/vouchers")).toBe("SL-08");
    expect(routeTitle("/sales/vouchers")).toBe("Credit Vouchers");
    expect(screenCode("/sales/advances")).toBe("SL-04");
    expect(routeTitle("/sales/advances")).toBe("Advances & Refunds");
    expect(screenCode("/sales/collections")).toBe("SL-12");
    expect(routeTitle("/sales/collections")).toBe("Collections");
    expect(screenCode("/sales/offers")).toBe("SL-11");
    expect(routeTitle("/sales/offers")).toBe("Offers");
    expect(screenCode("/sales/sets")).toBe("MD-06");
    expect(routeTitle("/sales/sets")).toBe("Sets & Packages");
  });

  it("gates host tabs and legacy deep links accurately across cashier, sales, accounts, and masters roles", () => {
    const cashierPerms = [
      "dashboard.view",
      "pos.use",
      "stock.view",
      "students.view",
      "advances.collect",
      "measurements.view",
      "settlements.close",
      "ai.use",
    ] as const;
    expect(hubTabsFor("sales", [...cashierPerms]).map((t) => t.code)).toEqual([
      "SL-05",
      "SL-02",
      "SL-07",
      "SL-03",
      "SL-09",
    ]);
    expect(canOpenPath([...cashierPerms], "/sales/students")).toBe(true);
    expect(canOpenPath([...cashierPerms], "/sales/advances")).toBe(true);
    expect(canOpenPath([...cashierPerms], "/sales/collections")).toBe(true);
    expect(canOpenPath([...cashierPerms], "/sales/orders")).toBe(false);

    const salesPerms = [
      "sales.view",
      "sales.manage",
      "students.view",
      "advances.collect",
      "measurements.view",
      "prices.view",
      "targets.manage",
    ] as const;
    expect(hubTabsFor("sales", [...salesPerms]).map((t) => t.code)).toEqual([
      "SL-01",
      "SL-05",
      "SL-07",
      "SL-03",
      "MD-05",
      "SL-06",
      "SL-09",
    ]);
    expect(canOpenPath([...salesPerms], "/sales/advances")).toBe(true);
    expect(canOpenPath([...salesPerms], "/sales/shifts")).toBe(true);

    expect(hubTabsFor("sales", ["masters.view"]).map((t) => t.code)).toEqual(["MD-05"]);
    expect(canOpenPath(["masters.view"], "/sales/prices")).toBe(true);
    expect(canOpenPath(["masters.view"], "/sales/sets")).toBe(true);
    expect(canOpenPath(["masters.view"], "/sales/offers")).toBe(false);

    expect(hubTabsFor("sales", ["accounts.view", "settlements.approve", "refunds.approve"]).map((t) => t.code)).toEqual([
      "SL-05",
      "SL-07",
    ]);
  });
});
