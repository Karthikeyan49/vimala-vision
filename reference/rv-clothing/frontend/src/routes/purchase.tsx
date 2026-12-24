import { lazy } from "react";
import type { RouteDef } from "./types";

const PurchaseOrders = lazy(() => import("@/pages/purchase/PurchaseOrders"));
const PurchaseOrderDetail = lazy(() => import("@/pages/purchase/PurchaseOrderDetail"));
const PurchaseOrderForm = lazy(() => import("@/pages/purchase/PurchaseOrderForm"));
const GoodsReceipts = lazy(() => import("@/pages/purchase/GoodsReceipts"));
const PurchaseOrderPrint = lazy(() => import("@/pages/purchase/PurchaseOrderPrint"));
const Vendors = lazy(() => import("@/pages/purchase/Vendors"));
const VendorDetail = lazy(() => import("@/pages/purchase/VendorDetail"));
const VendorRfqPage = lazy(() => import("@/pages/purchase/vendor/VendorRfqPage"));
const Requisitions = lazy(() => import("@/pages/purchase/Requisitions"));
const Rfqs = lazy(() => import("@/pages/purchase/Rfqs"));
const PurchaseReturns = lazy(() => import("@/pages/purchase/PurchaseReturns"));
const RfqPrint = lazy(() => import("@/pages/purchase/RfqPrint"));
const GoodsReceiptPrint = lazy(() => import("@/pages/purchase/GoodsReceiptPrint"));
const PurchaseReturnPrint = lazy(() => import("@/pages/purchase/PurchaseReturnPrint"));
const DebitNotePrint = lazy(() => import("@/pages/purchase/DebitNotePrint"));

const RequisitionFormPage = lazy(() => import("@/pages/purchase/RequisitionFormPage"));
const RequisitionDetailPage = lazy(() => import("@/pages/purchase/RequisitionDetailPage"));
const RfqFormPage = lazy(() => import("@/pages/purchase/RfqFormPage"));
const RfqDetailPage = lazy(() => import("@/pages/purchase/RfqDetailPage"));
const GoodsReceiptDetailPage = lazy(() => import("@/pages/purchase/GoodsReceiptDetailPage"));
const GoodsReceiptEditPage = lazy(() => import("@/pages/purchase/GoodsReceiptEditPage"));
const PurchaseReturnFormPage = lazy(() => import("@/pages/purchase/PurchaseReturnFormPage"));
const PurchaseReturnEditPage = lazy(() => import("@/pages/purchase/PurchaseReturnEditPage"));
const PurchaseReturnDetailPage = lazy(() => import("@/pages/purchase/PurchaseReturnDetailPage"));
const DebitNoteFormPage = lazy(() => import("@/pages/purchase/DebitNoteFormPage"));
const DebitNoteDetailPage = lazy(() => import("@/pages/purchase/DebitNoteDetailPage"));
const ReceiveFormPage = lazy(() => import("@/pages/purchase/ReceiveFormPage"));
const DirectReceiptFormPage = lazy(() => import("@/pages/purchase/DirectReceiptFormPage"));
const VendorFormPage = lazy(() => import("@/pages/purchase/VendorFormPage"));

export const routes: RouteDef[] = [
  { path: "/purchase/vendors", element: Vendors, permission: ["purchase.view", "contacts.manage"], hub: "purchase" },
  { path: "/purchase/vendors/:id", element: VendorDetail, permission: ["purchase.view", "contacts.manage"], hub: "purchase" },
  { path: "/purchase/vendors/:id/rfq/new", element: VendorRfqPage, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/vendors/new", element: VendorFormPage, permission: ["contacts.manage", "masters.manage"], hub: "purchase" },
  { path: "/purchase/vendors/:id/edit", element: VendorFormPage, permission: ["contacts.manage", "masters.manage"], hub: "purchase" },
  { path: "/purchase/requisitions", element: Requisitions, permission: ["purchase.view", "purchase.requisition"], hub: "purchase" },
  { path: "/purchase/requisitions/new", element: RequisitionFormPage, permission: ["purchase.requisition", "purchase.manage"], hub: "purchase" },
  { path: "/purchase/requisitions/:id/edit", element: RequisitionFormPage, permission: ["purchase.requisition", "purchase.manage"], hub: "purchase" },
  { path: "/purchase/requisitions/:id", element: RequisitionDetailPage, permission: ["purchase.view", "purchase.requisition"], hub: "purchase" },
  { path: "/purchase/rfqs", element: Rfqs, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/rfqs/new", element: RfqFormPage, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/rfqs/:id/edit", element: RfqFormPage, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/rfqs/:id", element: RfqDetailPage, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/orders", element: PurchaseOrders, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/orders/new", element: PurchaseOrderForm, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/orders/:id", element: PurchaseOrderDetail, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/orders/:id/edit", element: PurchaseOrderForm, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/receipts", element: GoodsReceipts, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/receipts/new", element: ReceiveFormPage, permission: "purchase.receive", hub: "purchase" },
  { path: "/purchase/receipts/direct/new", element: DirectReceiptFormPage, permission: "purchase.receive", hub: "purchase" },
  { path: "/purchase/receipts/:id", element: GoodsReceiptDetailPage, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/receipts/:id/edit", element: GoodsReceiptEditPage, permission: "purchase.receive", hub: "purchase" },
  { path: "/purchase/returns", element: PurchaseReturns, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/returns/new", element: PurchaseReturnFormPage, permission: ["purchase.receive", "purchase.manage"], hub: "purchase" },
  { path: "/purchase/returns/debit-notes/new", element: DebitNoteFormPage, permission: "purchase.manage", hub: "purchase" },
  { path: "/purchase/returns/debit-notes/:id", element: DebitNoteDetailPage, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/returns/:id", element: PurchaseReturnDetailPage, permission: "purchase.view", hub: "purchase" },
  { path: "/purchase/returns/:id/edit", element: PurchaseReturnEditPage, permission: ["purchase.receive", "purchase.manage"], hub: "purchase" },
  { path: "/print/purchase-orders/:id", element: PurchaseOrderPrint, permission: "purchase.view", layout: "print" },
  { path: "/print/goods-receipts/:id", element: GoodsReceiptPrint, permission: "purchase.view", layout: "print" },
  { path: "/print/rfqs/:id", element: RfqPrint, permission: "purchase.view", layout: "print" },
  { path: "/print/purchase-returns/:id", element: PurchaseReturnPrint, permission: "purchase.view", layout: "print" },
  { path: "/print/debit-notes/:id", element: DebitNotePrint, permission: ["purchase.view", "accounts.view"], layout: "print" },
];
