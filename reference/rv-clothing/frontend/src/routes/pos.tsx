import { lazy } from "react";
import type { RouteDef } from "./types";

const Sets = lazy(() => import("@/pages/sales/Sets"));
const Students = lazy(() => import("@/pages/sales/Students"));
const Advances = lazy(() => import("@/pages/pos/Advances"));
const Shifts = lazy(() => import("@/pages/sales/Shifts"));
const Vouchers = lazy(() => import("@/pages/sales/Vouchers"));
const VoucherFormPage = lazy(() => import("@/pages/sales/VoucherFormPage"));
const ShiftReportPrint = lazy(() => import("@/pages/sales/pos/ShiftReportPrint"));
const VoucherPrint = lazy(() => import("@/pages/sales/pos/VoucherPrint"));

/** Counter module: sets & packages, students & customers, advances, shifts & cash, credit vouchers and their prints (all in the Sales hub). The POS itself is in sales.tsx. */
const StudentFormPage = lazy(() => import("@/pages/sales/StudentFormPage"));
const StudentDetailPage = lazy(() => import("@/pages/sales/StudentDetailPage"));
const ShiftDetailPage = lazy(() => import("@/pages/sales/ShiftDetailPage"));
const VoucherDetailPage = lazy(() => import("@/pages/sales/VoucherDetailPage"));

const SetFormPage = lazy(() => import("@/pages/sales/SetFormPage"));
const SetDetailPage = lazy(() => import("@/pages/sales/SetDetailPage"));

export const routes: RouteDef[] = [
  { path: "/sales/sets", element: Sets, permission: ["masters.view", "prices.view"], hub: "sales" },
  { path: "/sales/sets/:id", element: SetDetailPage, permission: ["masters.view", "prices.view"], hub: "sales" },
  { path: "/sales/sets/new", element: SetFormPage, permission: ["masters.manage", "prices.manage"], hub: "sales" },
  { path: "/sales/sets/:id/edit", element: SetFormPage, permission: ["masters.manage", "prices.manage"], hub: "sales" },
  { path: "/sales/students", element: Students, permission: "students.view", hub: "sales" },
  { path: "/sales/students/new", element: StudentFormPage, permission: "students.manage", hub: "sales" },
  { path: "/sales/students/:id/edit", element: StudentFormPage, permission: "students.manage", hub: "sales" },
  { path: "/sales/students/:id", element: StudentDetailPage, permission: "students.view", hub: "sales" },
  { path: "/sales/advances", element: Advances, permission: ["students.view", "advances.collect", "refunds.approve"], hub: "sales" },
  { path: "/sales/shifts", element: Shifts, permission: ["pos.use", "settlements.close", "settlements.approve", "vouchers.manage", "students.view", "advances.collect", "refunds.approve"], hub: "sales" },
  { path: "/sales/shifts/:id", element: ShiftDetailPage, permission: ["pos.use", "settlements.close", "settlements.approve"], hub: "sales" },
  { path: "/sales/vouchers", element: Vouchers, permission: ["pos.use", "vouchers.manage"], hub: "sales" },
  { path: "/sales/vouchers/new", element: VoucherFormPage, permission: "vouchers.manage", hub: "sales" },
  { path: "/sales/vouchers/:id", element: VoucherDetailPage, permission: ["pos.use", "vouchers.manage"], hub: "sales" },
  { path: "/print/z-report/:id", element: ShiftReportPrint, permission: ["pos.use", "settlements.close", "settlements.approve", "reports.view"], layout: "print" },
  { path: "/print/vouchers/:id", element: VoucherPrint, permission: ["pos.use", "vouchers.manage"], layout: "print" },
];
