import { lazy } from "react";
import type { RouteDef } from "./types";

const Checklists = lazy(() => import("@/pages/teams/Checklists"));
const ChecklistFormPage = lazy(() => import("@/pages/teams/ChecklistFormPage"));
const Staff = lazy(() => import("@/pages/teams/Staff"));
const StaffFormPage = lazy(() => import("@/pages/teams/StaffFormPage"));
const Field = lazy(() => import("@/pages/teams/Field"));
const FieldTripDetailPage = lazy(() => import("@/pages/teams/FieldTripDetailPage"));
const FieldTripEditPage = lazy(() => import("@/pages/teams/FieldTripEditPage"));
const Leads = lazy(() => import("@/pages/teams/Leads"));
const LeadFormPage = lazy(() => import("@/pages/teams/LeadFormPage"));
const QuotationFormPage = lazy(() => import("@/pages/teams/QuotationFormPage"));
const SeasonOpportunityFormPage = lazy(() => import("@/pages/teams/SeasonOpportunityFormPage"));
const QuotationPrint = lazy(() => import("@/pages/teams/QuotationPrint"));
const ProductDev = lazy(() => import("@/pages/teams/ProductDev"));
const ProductDevFormPage = lazy(() => import("@/pages/teams/ProductDevFormPage"));
const SampleKits = lazy(() => import("@/pages/teams/SampleKits"));
const SampleKitFormPage = lazy(() => import("@/pages/teams/SampleKitFormPage"));
const SampleKitEditPage = lazy(() => import("@/pages/teams/SampleKitEditPage"));
const StaffToday = lazy(() => import("@/pages/teams/StaffToday"));
const StaffTasks = lazy(() => import("@/pages/teams/StaffTasks"));
const StaffVisits = lazy(() => import("@/pages/teams/StaffVisits"));
const StaffLeads = lazy(() => import("@/pages/teams/StaffLeads"));
const StaffMe = lazy(() => import("@/pages/teams/StaffMe"));
const Attendance = lazy(() => import("@/pages/teams/Attendance"));
const Leave = lazy(() => import("@/pages/teams/Leave"));
const LeaveFormPage = lazy(() => import("@/pages/teams/LeaveFormPage"));
const LeaveEditPage = lazy(() => import("@/pages/teams/LeaveEditPage"));
const Payroll = lazy(() => import("@/pages/teams/Payroll"));
const SalaryAdvanceFormPage = lazy(() => import("@/pages/teams/SalaryAdvanceFormPage"));
const SalaryAdvanceEditPage = lazy(() => import("@/pages/teams/SalaryAdvanceEditPage"));
const SalarySlipPrint = lazy(() => import("@/pages/teams/SalarySlipPrint"));
const Tasks = lazy(() => import("@/pages/teams/Tasks"));
const TaskFormPage = lazy(() => import("@/pages/teams/TaskFormPage"));
const WorkRequestFormPage = lazy(() => import("@/pages/teams/WorkRequestFormPage"));
const WorkRequestEditPage = lazy(() => import("@/pages/teams/WorkRequestEditPage"));
const WorkRequestDetailPage = lazy(() => import("@/pages/teams/WorkRequestDetailPage"));
const TeamReports = lazy(() => import("@/pages/teams/TeamReports"));
const HeadReportFormPage = lazy(() => import("@/pages/teams/HeadReportFormPage"));
const HeadReportEditPage = lazy(() => import("@/pages/teams/HeadReportEditPage"));
const MeetingFormPage = lazy(() => import("@/pages/teams/MeetingFormPage"));
const MeetingEditPage = lazy(() => import("@/pages/teams/MeetingEditPage"));

/** teams module routes — TM-01..TM-09 (incl. tasks, reports/meetings, attendance, leave, payroll), quotation and salary-slip prints, and the Staff phone app (lib/phoneApps.ts). */
const ChecklistRunDetailPage = lazy(() => import("@/pages/teams/ChecklistRunDetailPage"));

const PayrollRunDetailPage = lazy(() => import("@/pages/teams/PayrollRunDetailPage"));

const SalaryAdvanceDetailPage = lazy(() => import("@/pages/teams/SalaryAdvanceDetailPage"));

const LeadDetailPage = lazy(() => import("@/pages/teams/LeadDetailPage"));

const QuotationDetailPage = lazy(() => import("@/pages/teams/QuotationDetailPage"));

const SeasonOpportunityDetailPage = lazy(() => import("@/pages/teams/SeasonOpportunityDetailPage"));

const ProductDevDetailPage = lazy(() => import("@/pages/teams/ProductDevDetailPage"));

const SampleKitDetailPage = lazy(() => import("@/pages/teams/SampleKitDetailPage"));

const TaskDetailPage = lazy(() => import("@/pages/teams/TaskDetailPage"));

const HeadReportDetailPage = lazy(() => import("@/pages/teams/HeadReportDetailPage"));

const MeetingDetailPage = lazy(() => import("@/pages/teams/MeetingDetailPage"));

const LeaveDetailPage = lazy(() => import("@/pages/teams/LeaveDetailPage"));

const FieldDayDetailPage = lazy(() => import("@/pages/teams/FieldDayDetailPage"));

const AttendanceDetailPage = lazy(() => import("@/pages/teams/AttendanceDetailPage"));

export const routes: RouteDef[] = [
  { path: "/teams/checklists", element: Checklists, permission: ["checklists.manage", "checklists.verify"], hub: "teams" },
  { path: "/teams/checklists/:id", element: ChecklistRunDetailPage, permission: ["checklists.manage", "checklists.verify"], hub: "teams" },
  { path: "/teams/checklists/new", element: ChecklistFormPage, permission: "checklists.manage", hub: "teams" },
  { path: "/teams/checklists/:id/edit", element: ChecklistFormPage, permission: "checklists.manage", hub: "teams" },
  { path: "/teams/staff", element: Staff, permission: "staff.manage", hub: "teams" },
  { path: "/teams/staff/new", element: StaffFormPage, permission: "staff.manage", hub: "teams" },
  { path: "/teams/staff/:id/edit", element: StaffFormPage, permission: "staff.manage", hub: "teams" },
  { path: "/teams/field", element: Field, permission: ["leads.view", "field.log"], hub: "teams" },
  { path: "/teams/field/:id", element: FieldDayDetailPage, permission: ["leads.view", "field.log"], hub: "teams" },
  { path: "/teams/field/trips/:id", element: FieldTripDetailPage, permission: ["leads.view", "field.log"], hub: "teams" },
  { path: "/teams/field/trips/:id/edit", element: FieldTripEditPage, permission: "field.log", hub: "teams" },
  { path: "/teams/leads", element: Leads, permission: "leads.view", hub: "teams" },
  { path: "/teams/leads/opportunities/:id", element: SeasonOpportunityDetailPage, permission: "leads.view", hub: "teams" },
  { path: "/teams/leads/quotations/:id", element: QuotationDetailPage, permission: "leads.view", hub: "teams" },
  { path: "/teams/leads/:id", element: LeadDetailPage, permission: "leads.view", hub: "teams" },
  { path: "/teams/leads/new", element: LeadFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/leads/quotations/new", element: QuotationFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/leads/quotations/:id/edit", element: QuotationFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/leads/opportunities/new", element: SeasonOpportunityFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/leads/opportunities/:id/edit", element: SeasonOpportunityFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/leads/:id/edit", element: LeadFormPage, permission: "leads.manage", hub: "teams" },
  { path: "/teams/product-dev", element: ProductDev, permission: "productdev.view", hub: "teams" },
  { path: "/teams/product-dev/:id", element: ProductDevDetailPage, permission: "productdev.view", hub: "teams" },
  { path: "/teams/product-dev/new", element: ProductDevFormPage, permission: "productdev.manage", hub: "teams" },
  { path: "/teams/product-dev/:id/edit", element: ProductDevFormPage, permission: "productdev.manage", hub: "teams" },
  { path: "/teams/sample-kits", element: SampleKits, permission: "samples.view", hub: "teams" },
  { path: "/teams/sample-kits/:id", element: SampleKitDetailPage, permission: "samples.view", hub: "teams" },
  { path: "/teams/sample-kits/:id/edit", element: SampleKitEditPage, permission: "samples.manage", hub: "teams" },
  { path: "/teams/sample-kits/new", element: SampleKitFormPage, permission: "samples.manage", hub: "teams" },
  { path: "/print/quotations/:id", element: QuotationPrint, permission: "leads.view", layout: "print" },
  // People (HR): attendance, leave, payroll and salary slips.
  { path: "/teams/attendance", element: Attendance, permission: ["attendance.manage", "payroll.view"], hub: "teams" },
  { path: "/teams/attendance/:id", element: AttendanceDetailPage, permission: ["attendance.manage", "payroll.view"], hub: "teams" },
  { path: "/teams/leave", element: Leave, permission: ["leave.approve", "attendance.manage"], hub: "teams" },
  { path: "/teams/leave/:id", element: LeaveDetailPage, permission: ["leave.approve", "attendance.manage"], hub: "teams" },
  { path: "/teams/leave/:id/edit", element: LeaveEditPage, permission: ["leave.request", "leave.approve", "attendance.manage"], hub: "teams" },
  { path: "/teams/leave/new", element: LeaveFormPage, permission: ["leave.request", "leave.approve", "attendance.manage"], hub: "teams" },
  { path: "/teams/payroll", element: Payroll, permission: "payroll.view", hub: "teams" },
  { path: "/teams/payroll/advances/:id", element: SalaryAdvanceDetailPage, permission: "payroll.view", hub: "teams" },
  { path: "/teams/payroll/advances/:id/edit", element: SalaryAdvanceEditPage, permission: "payroll.manage", hub: "teams" },
  { path: "/teams/payroll/:id", element: PayrollRunDetailPage, permission: "payroll.view", hub: "teams" },
  { path: "/teams/payroll/advances/new", element: SalaryAdvanceFormPage, permission: "payroll.manage", hub: "teams" },
  { path: "/teams/tasks", element: Tasks, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/tasks/:id", element: TaskDetailPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/tasks/requests/new", element: WorkRequestFormPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/tasks/requests/:id", element: WorkRequestDetailPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/tasks/requests/:id/edit", element: WorkRequestEditPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/tasks/new", element: TaskFormPage, permission: ["tasks.manage", "checklists.verify"], hub: "teams" },
  { path: "/teams/tasks/:id/edit", element: TaskFormPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports", element: TeamReports, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/meetings/:id", element: MeetingDetailPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/meetings/:id/edit", element: MeetingEditPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/head/:id", element: HeadReportDetailPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/head/:id/edit", element: HeadReportEditPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/head/new", element: HeadReportFormPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/teams/reports/meetings/new", element: MeetingFormPage, permission: ["tasks.do", "tasks.manage"], hub: "teams" },
  { path: "/print/salary-slips/:id", element: SalarySlipPrint, permission: "payroll.view", layout: "print" },
  { path: "/print/salary-slips", element: SalarySlipPrint, permission: "payroll.view", layout: "print" },
  // Staff phone app: floor staff, supervisors and field marketing agents.
  { path: "/staff-app", element: StaffToday, layout: "phone", app: "staff", permission: ["checklists.do", "checklists.verify", "tasks.do", "field.log", "leads.view", "attendance.mark", "leave.request"] },
  { path: "/staff-app/tasks", element: StaffTasks, layout: "phone", app: "staff", permission: ["checklists.do", "checklists.verify", "tasks.do"] },
  { path: "/staff-app/visits", element: StaffVisits, layout: "phone", app: "staff", permission: "field.log" },
  { path: "/staff-app/trips/:id", element: FieldTripDetailPage, layout: "phone", app: "staff", permission: "field.log" },
  { path: "/staff-app/trips/:id/edit", element: FieldTripEditPage, layout: "phone", app: "staff", permission: "field.log" },
  { path: "/staff-app/leave/new", element: LeaveFormPage, layout: "phone", app: "staff", permission: "leave.request" },
  { path: "/staff-app/leave/:id", element: LeaveDetailPage, layout: "phone", app: "staff", permission: "leave.request" },
  { path: "/staff-app/leave/:id/edit", element: LeaveEditPage, layout: "phone", app: "staff", permission: "leave.request" },
  { path: "/staff-app/leads", element: StaffLeads, layout: "phone", app: "staff", permission: "leads.view" },
  { path: "/staff-app/me", element: StaffMe, layout: "phone", app: "staff", permission: ["checklists.do", "checklists.verify", "field.log", "leads.view", "attendance.mark", "leave.request"] },
];
