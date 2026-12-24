import { lazy } from "react";
import type { RouteDef } from "./types";

const UsersAccess = lazy(() => import("@/pages/settings/UsersAccess"));
const UserFormPage = lazy(() => import("@/pages/settings/UserFormPage"));
const Integrations = lazy(() => import("@/pages/settings/Integrations"));
const ChannelFormPage = lazy(() => import("@/pages/settings/ChannelFormPage"));
const DeviceFormPage = lazy(() => import("@/pages/settings/DeviceFormPage"));
const BusinessProfile = lazy(() => import("@/pages/settings/BusinessProfile"));
const Roles = lazy(() => import("@/pages/settings/Roles"));
const RoleFormPage = lazy(() => import("@/pages/settings/RoleFormPage"));
const Approvals = lazy(() => import("@/pages/settings/Approvals"));
const ApprovalDetailPage = lazy(() => import("@/pages/settings/ApprovalDetailPage"));
const DataTools = lazy(() => import("@/pages/settings/DataTools"));
const PlanningFormulas = lazy(() => import("@/pages/settings/PlanningFormulas"));
const PlanningFormulaFormPage = lazy(() => import("@/pages/settings/PlanningFormulaFormPage"));
const Transporters = lazy(() => import("@/pages/settings/Transporters"));
const SetupChecklist = lazy(() => import("@/pages/settings/SetupChecklist"));

/** settings module routes — ST-01..ST-10. */
export const routes: RouteDef[] = [
  { path: "/settings/business", element: BusinessProfile, permission: "settings.manage", hub: "settings" },
  { path: "/settings/setup", element: SetupChecklist, permission: ["settings.manage", "masters.manage", "data.import"], hub: "settings" },
  { path: "/settings/users", element: UsersAccess, permission: ["users.manage", "audit.view"], hub: "settings" },
  { path: "/settings/users/new", element: UserFormPage, permission: "users.manage", hub: "settings" },
  { path: "/settings/users/:id/edit", element: UserFormPage, permission: "users.manage", hub: "settings" },
  { path: "/settings/roles", element: Roles, permission: ["roles.manage", "users.manage"], hub: "settings" },
  { path: "/settings/roles/new", element: RoleFormPage, permission: "roles.manage", hub: "settings" },
  { path: "/settings/approvals", element: Approvals, permission: ["purchase.approve", "stock.approve", "sales.credit_override", "expenses.approve", "leave.approve", "payroll.manage", "refunds.approve", "stalls.manage", "production.approve", "settlements.approve", "refunds.request", "purchase.manage", "purchase.requisition", "stock.count", "stock.adjust", "stock.transfer", "sales.manage", "expenses.record", "leave.request"], hub: "settings" },
  { path: "/settings/approvals/:id", element: ApprovalDetailPage, permission: ["purchase.approve", "stock.approve", "sales.credit_override", "expenses.approve", "leave.approve", "payroll.manage", "refunds.approve", "stalls.manage", "production.approve", "settlements.approve", "refunds.request", "purchase.manage", "purchase.requisition", "stock.count", "stock.adjust", "stock.transfer", "sales.manage", "expenses.record", "leave.request"], hub: "settings" },
  { path: "/settings/integrations", element: Integrations, permission: ["integrations.manage", "sync.resolve", "settings.manage"], hub: "settings" },
  { path: "/settings/integrations/channels/new", element: ChannelFormPage, permission: "integrations.manage", hub: "settings" },
  { path: "/settings/integrations/channels/:id/edit", element: ChannelFormPage, permission: "integrations.manage", hub: "settings" },
  { path: "/settings/integrations/devices/new", element: DeviceFormPage, permission: "integrations.manage", hub: "settings" },
  { path: "/settings/integrations/devices/:id/edit", element: DeviceFormPage, permission: "integrations.manage", hub: "settings" },
  { path: "/settings/data", element: DataTools, permission: ["data.import", "data.backup"], hub: "settings" },
  { path: "/settings/planning-formulas", element: PlanningFormulas, permission: ["production.plan", "production.approve", "settings.manage"], hub: "settings" },
  { path: "/settings/planning-formulas/new", element: PlanningFormulaFormPage, permission: ["production.approve", "settings.manage"], hub: "settings" },
  { path: "/settings/planning-formulas/:id/edit", element: PlanningFormulaFormPage, permission: ["production.approve", "settings.manage"], hub: "settings" },
  { path: "/settings/transporters", element: Transporters, permission: ["sales.dispatch", "sales.manage"], hub: "settings" },
];
