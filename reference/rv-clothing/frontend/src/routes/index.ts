import type { RouteDef } from "./types";
import { routes as dashboard } from "./dashboard";
import { routes as purchase } from "./purchase";
import { routes as inventory } from "./inventory";
import { routes as production } from "./production";
import { routes as sales } from "./sales";
import { routes as accounts } from "./accounts";
import { routes as settings } from "./settings";
// Meeting 2 modules (docs/IMPLEMENTATION-PLAN.md) — each owns its file.
import { routes as cutting } from "./cutting";
import { routes as pos } from "./pos";
import { routes as catalog } from "./catalog";
import { routes as jobwork } from "./jobwork";
import { routes as schools } from "./schools";
import { routes as teams } from "./teams";
import { routes as intelligence } from "./intelligence";
import { routes as messages } from "./messages";
import { routes as moved } from "./moved";

export type { RouteDef } from "./types";

/**
 * Every module's routes — one file per module (chennis-raymondshop convention).
 * React Router ranks by specificity, so order does not matter.
 */
export const appRoutes: RouteDef[] = [
  ...dashboard, ...purchase, ...inventory, ...production, ...sales, ...accounts, ...settings,
  ...cutting, ...pos, ...catalog, ...jobwork, ...schools, ...teams, ...intelligence, ...messages, ...moved,
];

export const dashboardRoutes: RouteDef[] = appRoutes.filter((route) => (route.layout ?? "dashboard") === "dashboard");
export const printRoutes: RouteDef[] = appRoutes.filter((route) => route.layout === "print");
export const phoneRoutes: RouteDef[] = appRoutes.filter((route) => route.layout === "phone");
