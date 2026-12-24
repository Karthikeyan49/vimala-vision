import { lazy } from "react";
import type { RouteDef } from "./types";

const Cutting = lazy(() => import("@/pages/cutting/Cutting"));
const CutPlanner = lazy(() => import("@/pages/cutting/CutPlanner"));
const Rolls = lazy(() => import("@/pages/cutting/Rolls"));
const RollsMeasurePage = lazy(() => import("@/pages/cutting/RollsMeasurePage"));

/** Meeting 2 cutting: PR-03 Cutting & Yield (+ the planner) and IN-04 Fabric Rolls. PR-01 stays in production.tsx. */
const RollDetailPage = lazy(() => import("@/pages/cutting/RollDetailPage"));

const CutDetailPage = lazy(() => import("@/pages/cutting/CutDetailPage"));

export const routes: RouteDef[] = [
  { path: "/production/cutting", element: Cutting, permission: "cutting.view", hub: "production" },
  { path: "/production/cutting/:id", element: CutDetailPage, permission: "cutting.view", hub: "production" },
  { path: "/production/cutting/new", element: CutPlanner, permission: "cutting.view", hub: "production" },
  { path: "/inventory/rolls", element: Rolls, permission: ["stock.view", "cutting.view"], hub: "inventory" },
  { path: "/inventory/rolls/:id", element: RollDetailPage, permission: ["stock.view", "cutting.view"], hub: "inventory" },
  { path: "/inventory/rolls/new", element: RollsMeasurePage, permission: ["stock.adjust", "purchase.receive", "cutting.manage"], hub: "inventory" },
];
