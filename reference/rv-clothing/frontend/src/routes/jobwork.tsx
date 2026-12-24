import { lazy } from "react";
import type { RouteDef } from "./types";

const JobCardPrint = lazy(() => import("@/pages/jobwork/JobCardPrint"));
const UnitHome = lazy(() => import("@/pages/jobwork/UnitHome"));
const UnitJobs = lazy(() => import("@/pages/jobwork/UnitJobs"));
const UnitJobDetail = lazy(() => import("@/pages/jobwork/UnitJobDetail"));
const UnitMe = lazy(() => import("@/pages/jobwork/UnitMe"));

/** jobwork module routes — unit phone app (/unit-app) and printable job card (/print/job-cards/:id). */
export const routes: RouteDef[] = [
  { path: "/print/job-cards/:id", element: JobCardPrint, permission: "production.view", layout: "print" },
  { path: "/unit-app", element: UnitHome, layout: "phone", app: "unit", permission: ["production.stage", "production.view"] },
  { path: "/unit-app/jobs", element: UnitJobs, layout: "phone", app: "unit", permission: ["production.stage", "production.view"] },
  { path: "/unit-app/jobs/:id", element: UnitJobDetail, layout: "phone", app: "unit", permission: ["production.stage", "production.view"] },
  { path: "/unit-app/me", element: UnitMe, layout: "phone", app: "unit", permission: ["production.stage", "production.view"] },
];
