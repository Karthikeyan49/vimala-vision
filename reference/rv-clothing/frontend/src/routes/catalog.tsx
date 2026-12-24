import { lazy } from "react";
import type { RouteDef } from "./types";

const Labels = lazy(() => import("@/pages/catalog/Labels"));

/** Catalog module — barcode labels (IN-05). Items & Variants (MD-01) are in inventory.tsx. */
const LabelJobNewPage = lazy(() => import("@/pages/catalog/LabelJobNewPage"));
const LabelJobDetailPage = lazy(() => import("@/pages/catalog/LabelJobDetailPage"));
const LabelJobEditPage = lazy(() => import("@/pages/catalog/LabelJobEditPage"));

export const routes: RouteDef[] = [
  { path: "/inventory/labels", element: Labels, permission: "labels.print", hub: "inventory" },
  { path: "/inventory/labels/jobs/new", element: LabelJobNewPage, permission: ["labels.print", "purchase.receive", "stock.transfer", "production.manage"], hub: "inventory" },
  { path: "/inventory/labels/jobs/:id", element: LabelJobDetailPage, permission: ["labels.print", "stock.view", "stock.receive", "stock.approve"], hub: "inventory" },
  { path: "/inventory/labels/jobs/:id/edit", element: LabelJobEditPage, permission: ["labels.print", "purchase.receive", "stock.transfer", "production.manage"], hub: "inventory" },
];
