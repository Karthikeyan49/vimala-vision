import { lazy } from "react";
import type { RouteDef } from "./types";

const SalesOrders = lazy(() => import("@/pages/sales/SalesOrders"));
const SalesOrderFormPage = lazy(() => import("@/pages/sales/SalesOrderFormPage"));
const CustomerFormPage = lazy(() => import("@/pages/sales/CustomerFormPage"));
const Pos = lazy(() => import("@/pages/sales/pos/Pos"));
const PosBillsRedirect = lazy(() => import("@/pages/sales/pos/Pos").then((m) => ({ default: m.PosBillsRedirect })));
const Dispatch = lazy(() => import("@/pages/sales/Dispatch"));
const BillPrint = lazy(() => import("@/pages/sales/pos/BillPrint"));
const Customers = lazy(() => import("@/pages/sales/Customers"));
const Targets = lazy(() => import("@/pages/sales/Targets"));
const TargetFormPage = lazy(() => import("@/pages/sales/TargetFormPage"));
const SalesOrderPrint = lazy(() => import("@/pages/sales/SalesOrderPrint"));
const DispatchChallanPrint = lazy(() => import("@/pages/sales/DispatchChallanPrint"));
const Measurements = lazy(() => import("@/pages/sales/Measurements"));
const MeasurementFormPage = lazy(() => import("@/pages/sales/MeasurementFormPage"));
const MeasurementEditPage = lazy(() => import("@/pages/sales/MeasurementEditPage"));
const OrderTracking = lazy(() => import("@/pages/sales/OrderTracking"));
const JobSheetPrint = lazy(() => import("@/pages/sales/JobSheetPrint"));
const Offers = lazy(() => import("@/pages/sales/Offers"));
const PriceRules = lazy(() => import("@/pages/sales/PriceRules"));
const Collections = lazy(() => import("@/pages/sales/Collections"));
const StitchSheetPrint = lazy(() => import("@/pages/sales/Collections").then((m) => ({ default: m.StitchSheetPrint })));
const HostelBookingSlipPrint = lazy(() => import("@/pages/sales/HostelBookingSlipPrint"));
const MarkingBatchPrint = lazy(() => import("@/pages/sales/MarkingBatchPrint"));
const CollectionReceiptPrint = lazy(() => import("@/pages/sales/CollectionReceiptPrint"));
const OrderPackingListPrint = lazy(() => import("@/pages/sales/PackingListPrint").then((m) => ({ default: m.OrderPackingListPrint })));
const DispatchPackingListPrint = lazy(() => import("@/pages/sales/PackingListPrint").then((m) => ({ default: m.DispatchPackingListPrint })));
const CustomerPrint = lazy(() => import("@/pages/sales/CustomerPrint"));

const PriceRuleFormPage = lazy(() => import("@/pages/sales/PriceRuleFormPage"));
const OfferFormPage = lazy(() => import("@/pages/sales/OfferFormPage"));
const CustomerDetailPage = lazy(() => import("@/pages/sales/CustomerDetailPage"));
const SalesOrderDetailPage = lazy(() => import("@/pages/sales/SalesOrderDetailPage"));
const DispatchDetailPage = lazy(() => import("@/pages/sales/DispatchDetailPage"));
const SalesReturnDetailPage = lazy(() => import("@/pages/sales/SalesReturnDetailPage"));
const MeasurementDetailPage = lazy(() => import("@/pages/sales/MeasurementDetailPage"));
const OfferDetailPage = lazy(() => import("@/pages/sales/OfferDetailPage"));
const CollectionDetailPage = lazy(() => import("@/pages/sales/CollectionDetailPage"));

const HostelBookingPage = lazy(() => import("@/pages/sales/HostelBookingPage"));

const PackFormPage = lazy(() => import("@/pages/sales/PackFormPage"));
export const routes: RouteDef[] = [
  { path: "/sales/customers", element: Customers, permission: ["sales.view", "accounts.view", "students.view"], hub: "sales" },
  { path: "/sales/customers/new", element: CustomerFormPage, permission: ["contacts.manage", "masters.manage"], hub: "sales" },
  { path: "/sales/customers/:id/edit", element: CustomerFormPage, permission: ["contacts.manage", "masters.manage"], hub: "sales" },
  { path: "/sales/customers/:id", element: CustomerDetailPage, permission: ["sales.view", "accounts.view"], hub: "sales" },
  { path: "/sales/orders", element: SalesOrders, permission: "sales.view", hub: "sales" },
  { path: "/sales/orders/new", element: SalesOrderFormPage, permission: "sales.manage", hub: "sales" },
  { path: "/sales/orders/:id/edit", element: SalesOrderFormPage, permission: "sales.manage", hub: "sales" },
  { path: "/sales/orders/:id", element: SalesOrderDetailPage, permission: "sales.view", hub: "sales" },
  { path: "/sales/pos", element: Pos, permission: "pos.use", hub: "sales" },
  { path: "/sales/bills", element: PosBillsRedirect, permission: "pos.use", hub: "sales" },
  { path: "/sales/dispatch", element: Dispatch, permission: ["sales.view", "sales.dispatch", "pos.use"], hub: "sales" },
  { path: "/sales/dispatch/pack/:soId", element: PackFormPage, permission: "sales.dispatch", hub: "sales" },
  { path: "/sales/dispatch/returns/:id", element: SalesReturnDetailPage, permission: ["sales.view", "pos.return"], hub: "sales" },
  { path: "/sales/dispatch/:id", element: DispatchDetailPage, permission: "sales.view", hub: "sales" },
  { path: "/sales/targets", element: Targets, permission: ["sales.view", "targets.manage"], hub: "sales" },
  { path: "/sales/targets/new", element: TargetFormPage, permission: "targets.manage", hub: "sales" },
  { path: "/sales/targets/:id/edit", element: TargetFormPage, permission: "targets.manage", hub: "sales" },
  { path: "/sales/measurements", element: Measurements, permission: "measurements.view", hub: "sales" },
  { path: "/sales/measurements/new", element: MeasurementFormPage, permission: "measurements.manage", hub: "sales" },
  { path: "/sales/measurements/:id", element: MeasurementDetailPage, permission: "measurements.view", hub: "sales" },
  { path: "/sales/measurements/:id/edit", element: MeasurementEditPage, permission: "measurements.manage", hub: "sales" },
  { path: "/sales/tracking", element: OrderTracking, permission: "sales.view", hub: "sales" },
  { path: "/sales/offers", element: Offers, permission: ["prices.view", "offers.manage"], hub: "sales" },
  { path: "/sales/prices", element: PriceRules, permission: ["prices.view", "prices.manage", "offers.manage", "masters.view"], hub: "sales" },
  { path: "/sales/prices/new", element: PriceRuleFormPage, permission: "prices.manage", hub: "sales" },
  { path: "/sales/prices/:id/edit", element: PriceRuleFormPage, permission: "prices.manage", hub: "sales" },
  { path: "/sales/offers/new", element: OfferFormPage, permission: "offers.manage", hub: "sales" },
  { path: "/sales/offers/:id/edit", element: OfferFormPage, permission: "offers.manage", hub: "sales" },
  { path: "/sales/offers/:id", element: OfferDetailPage, permission: ["prices.view", "offers.manage"], hub: "sales" },
  { path: "/sales/collections", element: Collections, permission: ["pos.use", "sales.view", "sales.dispatch"], hub: "sales" },
  { path: "/sales/collections/book", element: HostelBookingPage, permission: ["pos.use", "sales.manage"], hub: "sales" },
  { path: "/sales/collections/:id", element: CollectionDetailPage, permission: ["pos.use", "sales.view", "sales.dispatch"], hub: "sales" },
  { path: "/print/stitch-sheet", element: StitchSheetPrint, permission: ["pos.use", "sales.view", "stock.view"], layout: "print" },
  { path: "/print/hostel-bookings/:id", element: HostelBookingSlipPrint, permission: ["pos.use", "sales.view", "sales.manage", "sales.dispatch"], layout: "print" },
  { path: "/print/marking-batches/:batchNo", element: MarkingBatchPrint, permission: ["pos.use", "sales.view", "sales.dispatch", "stock.view"], layout: "print" },
  { path: "/print/collections/:id", element: CollectionReceiptPrint, permission: ["pos.use", "sales.view", "sales.dispatch"], layout: "print" },
  { path: "/print/sales-orders/:id/packing-list", element: OrderPackingListPrint, permission: ["sales.view", "measurements.view", "production.view"], layout: "print" },
  { path: "/print/dispatches/:id/packing-list", element: DispatchPackingListPrint, permission: ["sales.view", "measurements.view", "sales.dispatch"], layout: "print" },
  { path: "/print/customers/:id", element: CustomerPrint, permission: ["sales.view", "accounts.view"], layout: "print" },
  { path: "/print/job-sheets/:id", element: JobSheetPrint, permission: ["sales.view", "measurements.view", "production.view"], layout: "print" },
  { path: "/print/pos-bills/:id", element: BillPrint, permission: ["pos.use", "accounts.view"], layout: "print" },
  { path: "/print/sales-orders/:id", element: SalesOrderPrint, permission: "sales.view", layout: "print" },
  { path: "/print/dispatches/:id", element: DispatchChallanPrint, permission: "sales.view", layout: "print" },
];
