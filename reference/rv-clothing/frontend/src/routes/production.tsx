import { lazy } from "react";
import type { RouteDef } from "./types";

const Boms = lazy(() => import("@/pages/production/ManufacturingSetup").then((m) => ({ default: m.StandardsRedirect })));
const ManufacturingOverview = lazy(() => import("@/pages/production/ManufacturingOverview"));
const ManufacturingSetup = lazy(() => import("@/pages/production/ManufacturingSetup"));
const TrimBomFormPage = lazy(() => import("@/pages/production/TrimBomFormPage"));
const BomFormPage = lazy(() => import("@/pages/production/BomFormPage"));
const StandardFormPage = lazy(() => import("@/pages/production/StandardFormPage"));
const WorkOrders = lazy(() => import("@/pages/production/WorkCardsHome"));
const WorkOrderFormPage = lazy(() => import("@/pages/production/WorkOrderFormPage"));
const WorkOrderEditPage = lazy(() => import("@/pages/production/WorkOrderEditPage"));
const Costing = lazy(() => import("@/pages/production/ManufacturingSetup").then((m) => ({ default: m.CostingRedirect })));
const NewJobCardsPage = lazy(() => import("@/pages/jobwork/NewJobCardsPage"));
const CostSheetFormPage = lazy(() => import("@/pages/production/CostSheetFormPage"));
const Mrp = lazy(() => import("@/pages/production/Mrp"));
const Challans = lazy(() => import("@/pages/production/WorkCardsHome").then((m) => ({ default: m.ChallansRedirect })));
const ChallanPrint = lazy(() => import("@/pages/production/ChallanPrint"));
const CostSheetPrint = lazy(() => import("@/pages/production/CostSheetPrint"));
const Patterns = lazy(() => import("@/pages/production/ManufacturingSetup").then((m) => ({ default: m.PatternsRedirect })));
const PatternFormPage = lazy(() => import("@/pages/production/PatternFormPage"));
const ProductionPlans = lazy(() => import("@/pages/production/ProductionPlans"));
const ProductionPlanFormPage = lazy(() => import("@/pages/production/ProductionPlanFormPage"));
const ProductionPlanEditPage = lazy(() => import("@/pages/production/ProductionPlanEditPage"));
const ProductionPlanDetail = lazy(() => import("@/pages/production/ProductionPlanDetail"));
const ProductionPlanPrint = lazy(() => import("@/pages/production/ProductionPlanPrint"));

const MrpRunDetailPage = lazy(() => import("@/pages/production/MrpRunDetailPage"));

const CostSheetDetailPage = lazy(() => import("@/pages/production/CostSheetDetailPage"));

const ChallanDetailPage = lazy(() => import("@/pages/production/ChallanDetailPage"));
const ChallanEditPage = lazy(() => import("@/pages/production/ChallanEditPage"));

const JobCardDetailPage = lazy(() => import("@/pages/jobwork/JobCardDetailPage"));

export const routes: RouteDef[] = [
  { path: "/production/overview", element: ManufacturingOverview, permission: ["production.view", "production.plan", "production.approve", "cutting.view", "costing.view"], hub: "production" },
  { path: "/production/setup", element: ManufacturingSetup, permission: ["production.view", "cutting.view", "production.plan", "costing.view"], hub: "production" },
  { path: "/production/bom", element: Boms, permission: ["production.view", "cutting.view"], hub: "production" },
  { path: "/production/bom/new", element: BomFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/bom/:id/edit", element: BomFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/bom/standard", element: StandardFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/bom/trims/new", element: TrimBomFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/bom/trims/:id/edit", element: TrimBomFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/work-orders", element: WorkOrders, permission: "production.view", hub: "production" },
  { path: "/production/work-orders/:id", element: JobCardDetailPage, permission: "production.view", hub: "production" },
  { path: "/production/work-orders/:id/edit", element: WorkOrderEditPage, permission: "production.manage", hub: "production" },
  { path: "/production/work-orders/new", element: WorkOrderFormPage, permission: "production.manage", hub: "production" },
  { path: "/production/work-orders/batch/new", element: NewJobCardsPage, permission: "production.manage", hub: "production" },
  { path: "/production/costing", element: Costing, permission: "costing.view", hub: "production" },
  { path: "/production/costing/:id", element: CostSheetDetailPage, permission: "costing.view", hub: "production" },
  { path: "/production/costing/new", element: CostSheetFormPage, permission: "costing.view", hub: "production" },
  { path: "/production/costing/:id/edit", element: CostSheetFormPage, permission: "costing.manage", hub: "production" },
  { path: "/production/mrp", element: Mrp, permission: "production.plan", hub: "production" },
  { path: "/production/mrp/:id", element: MrpRunDetailPage, permission: "production.plan", hub: "production" },
  // School production planning (docs/SCHOOL-PRODUCTION-PLAN.md)
  { path: "/production/patterns", element: Patterns, permission: ["production.view", "cutting.view", "production.plan"], hub: "production" },
  { path: "/production/patterns/new", element: PatternFormPage, permission: ["production.manage", "cutting.manage"], hub: "production" },
  { path: "/production/patterns/:id/edit", element: PatternFormPage, permission: ["production.view", "cutting.view", "production.plan"], hub: "production" },
  { path: "/production/plans", element: ProductionPlans, permission: ["production.view", "production.plan"], hub: "production" },
  { path: "/production/plans/new", element: ProductionPlanFormPage, permission: "production.plan", hub: "production" },
  { path: "/production/plans/:id", element: ProductionPlanDetail, permission: ["production.view", "production.plan"], hub: "production" },
  { path: "/production/plans/:id/edit", element: ProductionPlanEditPage, permission: "production.plan", hub: "production" },
  { path: "/production/challans", element: Challans, permission: "production.view", hub: "production" },
  { path: "/production/challans/:id", element: ChallanDetailPage, permission: "production.view", hub: "production" },
  { path: "/production/challans/:id/edit", element: ChallanEditPage, permission: ["production.issue", "production.manage"], hub: "production" },
  { path: "/print/challans/:id", element: ChallanPrint, permission: "production.view", layout: "print" },
  { path: "/print/cost-sheets/:id", element: CostSheetPrint, permission: "costing.view", layout: "print" },
  { path: "/print/production-plans/:id", element: ProductionPlanPrint, permission: ["production.view", "production.plan"], layout: "print" },
];
