import { lazy } from "react";
import type { RouteDef } from "./types";

const StockOverview = lazy(() => import("@/pages/inventory/StockOverview"));
const StockCardDetailPage = lazy(() => import("@/pages/inventory/StockOverview").then((module) => ({ default: module.StockCardDetailPage })));
const MaterialIssueFormPage = lazy(() => import("@/pages/inventory/MaterialIssueFormPage"));
const Items = lazy(() => import("@/pages/inventory/Items"));
const ItemFormPage = lazy(() => import("@/pages/inventory/ItemFormPage"));
const Locations = lazy(() => import("@/pages/inventory/Locations"));
const LocationFormPage = lazy(() => import("@/pages/inventory/LocationFormPage"));
const Transfers = lazy(() => import("@/pages/inventory/Transfers"));
const TransferFormPage = lazy(() => import("@/pages/inventory/TransferFormPage"));
const TransferEditPage = lazy(() => import("@/pages/inventory/TransferEditPage"));
const Replenishment = lazy(() => import("@/pages/inventory/Replenishment"));
const StockCounts = lazy(() => import("@/pages/inventory/StockCounts"));
const StockCountFormPage = lazy(() => import("@/pages/inventory/StockCountFormPage"));
const StockCountEditPage = lazy(() => import("@/pages/inventory/StockCountEditPage"));
const StockValuation = lazy(() => import("@/pages/inventory/StockValuation"));
const OpeningStock = lazy(() => import("@/pages/inventory/OpeningStock"));
const CountSheetPrint = lazy(() => import("@/pages/inventory/CountSheetPrint"));
const MaterialIssuePrint = lazy(() => import("@/pages/inventory/MaterialIssuePrint"));
const TransferNotePrint = lazy(() => import("@/pages/inventory/TransferNotePrint"));

const ItemDetailPage = lazy(() => import("@/pages/inventory/ItemDetailPage"));

const LocationDetailPage = lazy(() => import("@/pages/inventory/LocationDetailPage"));

const TransferDetailPage = lazy(() => import("@/pages/inventory/TransferDetailPage"));

const StockCountDetailPage = lazy(() => import("@/pages/inventory/StockCountDetailPage"));

const StockValuationDetailPage = lazy(() => import("@/pages/inventory/StockValuationDetailPage"));

const MaterialIssueDetailPage = lazy(() => import("@/pages/inventory/MaterialIssueDetailPage"));

export const routes: RouteDef[] = [
  { path: "/inventory/stock", element: StockOverview, permission: ["stock.view", "replenish.view", "cutting.view"], hub: "inventory" },
  { path: "/inventory/stock/:id", element: StockCardDetailPage, permission: "stock.view", hub: "inventory" },
  { path: "/inventory/stock/issues/:id", element: MaterialIssueDetailPage, permission: "stock.view", hub: "inventory" },
  { path: "/inventory/stock/issue/new", element: MaterialIssueFormPage, permission: "stock.adjust", hub: "inventory" },
  { path: "/inventory/items", element: Items, permission: ["masters.view", "stock.view", "purchase.view", "sales.view"], hub: "inventory" },
  { path: "/inventory/items/:id", element: ItemDetailPage, permission: ["masters.view", "stock.view", "purchase.view", "sales.view"], hub: "inventory" },
  { path: "/inventory/items/new", element: ItemFormPage, permission: "masters.manage", hub: "inventory" },
  { path: "/inventory/items/:id/edit", element: ItemFormPage, permission: "masters.manage", hub: "inventory" },
  { path: "/inventory/transfers", element: Transfers, permission: ["stock.view", "stock.transfer", "stock.receive"], hub: "inventory" },
  { path: "/inventory/transfers/:id", element: TransferDetailPage, permission: ["stock.view", "stock.transfer", "stock.receive"], hub: "inventory" },
  { path: "/inventory/transfers/:id/edit", element: TransferEditPage, permission: "stock.transfer", hub: "inventory" },
  { path: "/inventory/transfers/new", element: TransferFormPage, permission: "stock.transfer", hub: "inventory" },
  { path: "/inventory/replenishment", element: Replenishment, permission: "replenish.view", hub: "inventory" },
  { path: "/inventory/counts", element: StockCounts, permission: ["stock.count", "stock.adjust"], hub: "inventory" },
  { path: "/inventory/counts/:id", element: StockCountDetailPage, permission: ["stock.count", "stock.adjust"], hub: "inventory" },
  { path: "/inventory/counts/:id/edit", element: StockCountEditPage, permission: "stock.adjust", hub: "inventory" },
  { path: "/inventory/counts/new", element: StockCountFormPage, permission: "stock.adjust", hub: "inventory" },
  { path: "/inventory/valuation", element: StockValuation, permission: "stock.valuation", hub: "inventory" },
  { path: "/inventory/valuation/:id", element: StockValuationDetailPage, permission: "stock.valuation", hub: "inventory" },
  { path: "/inventory/opening", element: OpeningStock, permission: "stock.adjust", hub: "inventory" },
  { path: "/inventory/locations", element: Locations, permission: ["masters.view", "users.manage"], hub: "inventory" },
  { path: "/inventory/locations/:id", element: LocationDetailPage, permission: ["masters.view", "users.manage"], hub: "inventory" },
  { path: "/inventory/locations/new", element: LocationFormPage, permission: "masters.manage", hub: "inventory" },
  { path: "/inventory/locations/:id/edit", element: LocationFormPage, permission: "masters.manage", hub: "inventory" },
  { path: "/print/counts/:id", element: CountSheetPrint, permission: ["stock.count", "stock.adjust"], layout: "print" },
  { path: "/print/material-issues/:id", element: MaterialIssuePrint, permission: "stock.view", layout: "print" },
  { path: "/print/transfers/:id", element: TransferNotePrint, permission: ["stock.view", "stock.transfer", "stock.receive"], layout: "print" },
];
