import { lazy } from "react";
import type { RouteDef } from "./types";

const School360 = lazy(() => import("@/pages/schools/School360"));
const Agreements = lazy(() => import("@/pages/schools/Agreements"));
const AgreementDetailPage = lazy(() => import("@/pages/schools/AgreementDetailPage"));
const AgreementFormPage = lazy(() => import("@/pages/schools/AgreementFormPage"));
const AgreementPrint = lazy(() => import("@/pages/schools/AgreementPrint"));
const Schools = lazy(() => import("@/pages/schools/Schools"));
const SchoolDetailPage = lazy(() => import("@/pages/schools/SchoolDetailPage"));
const SchoolFormPage = lazy(() => import("@/pages/schools/SchoolFormPage"));
const Stalls = lazy(() => import("@/pages/schools/Stalls"));
const StallDetailPage = lazy(() => import("@/pages/schools/StallDetailPage"));
const StallFormPage = lazy(() => import("@/pages/schools/StallFormPage"));
const StallEditPage = lazy(() => import("@/pages/schools/StallEditPage"));
const StallSettlementPrint = lazy(() => import("@/pages/schools/StallSettlementPrint"));
const StudentStrength = lazy(() => import("@/pages/schools/StudentStrength"));
const StallHome = lazy(() => import("@/pages/schools/stall-app/StallHome"));
const StallReceive = lazy(() => import("@/pages/schools/stall-app/StallReceive"));
const StallStock = lazy(() => import("@/pages/schools/stall-app/StallStock"));
const StallMe = lazy(() => import("@/pages/schools/stall-app/StallMe"));

/** schools module: School 360, Schools & Sizes (MD-02), agreements, strength, stalls (hub "schools"), and the Stall phone app (lib/phoneApps.ts). */
export const routes: RouteDef[] = [
  { path: "/schools", element: School360, permission: "schools.view", hub: "schools" },
  { path: "/schools/setup", element: Schools, permission: ["masters.view", "sales.view"], hub: "schools" },
  { path: "/schools/setup/new", element: SchoolFormPage, permission: "masters.manage", hub: "schools" },
  { path: "/schools/setup/:id/edit", element: SchoolFormPage, permission: "masters.manage", hub: "schools" },
  { path: "/schools/setup/:id", element: SchoolDetailPage, permission: ["masters.view", "sales.view"], hub: "schools" },
  { path: "/schools/agreements", element: Agreements, permission: "schools.view", hub: "schools" },
  { path: "/schools/agreements/new", element: AgreementFormPage, permission: "schools.manage", hub: "schools" },
  { path: "/schools/agreements/:id/edit", element: AgreementFormPage, permission: "schools.manage", hub: "schools" },
  { path: "/schools/agreements/:id", element: AgreementDetailPage, permission: "schools.view", hub: "schools" },
  { path: "/print/school-agreements/:id", element: AgreementPrint, permission: "schools.view", layout: "print" },
  { path: "/schools/stalls", element: Stalls, permission: ["stalls.manage", "schools.view"], hub: "schools" },
  { path: "/schools/stalls/new", element: StallFormPage, permission: "stalls.manage", hub: "schools" },
  { path: "/schools/stalls/:id", element: StallDetailPage, permission: ["stalls.manage", "schools.view"], hub: "schools" },
  { path: "/schools/stalls/:id/edit", element: StallEditPage, permission: "stalls.manage", hub: "schools" },
  { path: "/print/stalls/:id/settlement", element: StallSettlementPrint, permission: ["stalls.manage", "schools.view"], layout: "print" },
  { path: "/schools/strength", element: StudentStrength, permission: ["schools.view", "production.plan"], hub: "schools" },
  // The Stall app: whoever works a stall counter — its manager receives stock, a cashier looks at stock.
  { path: "/stall-app", element: StallHome, layout: "phone", app: "stall", permission: ["stock.view", "pos.use", "stalls.manage"] },
  { path: "/stall-app/receive", element: StallReceive, layout: "phone", app: "stall", permission: "stock.receive" },
  { path: "/stall-app/stock", element: StallStock, layout: "phone", app: "stall", permission: ["stock.view", "pos.use", "stalls.manage"] },
  { path: "/stall-app/me", element: StallMe, layout: "phone", app: "stall", permission: ["stock.view", "pos.use", "stalls.manage"] },
];
