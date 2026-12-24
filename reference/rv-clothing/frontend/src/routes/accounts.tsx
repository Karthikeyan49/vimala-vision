import { lazy } from "react";
import type { RouteDef } from "./types";

const FinanceSummary = lazy(() => import("@/pages/accounts/FinanceSummary"));
const Invoices = lazy(() => import("@/pages/accounts/Invoices"));
const InvoiceDetailPage = lazy(() => import("@/pages/accounts/InvoiceDetailPage"));
const InvoiceEditPage = lazy(() => import("@/pages/accounts/InvoiceEditPage"));
const SupplierBillDetailPage = lazy(() => import("@/pages/accounts/SupplierBillDetailPage"));
const SupplierBillFormPage = lazy(() => import("@/pages/accounts/SupplierBillFormPage"));
const JobWorkBillFormPage = lazy(() => import("@/pages/accounts/JobWorkBillFormPage"));
const Notes = lazy(() => import("@/pages/accounts/Notes"));
const NoteDetailPage = lazy(() => import("@/pages/accounts/NoteDetailPage"));
const NoteFormPage = lazy(() => import("@/pages/accounts/NoteFormPage"));
const Payments = lazy(() => import("@/pages/accounts/Payments"));
const PaymentDetailPage = lazy(() => import("@/pages/accounts/PaymentDetailPage"));
const PaymentFormPage = lazy(() => import("@/pages/accounts/PaymentFormPage"));
const PaymentEditPage = lazy(() => import("@/pages/accounts/PaymentEditPage"));
const Statements = lazy(() => import("@/pages/accounts/Statements"));
const StatementDetailPage = lazy(() => import("@/pages/accounts/StatementDetailPage"));
const Expenses = lazy(() => import("@/pages/accounts/Expenses"));
const ExpenseDetailPage = lazy(() => import("@/pages/accounts/ExpenseDetailPage"));
const ExpenseFormPage = lazy(() => import("@/pages/accounts/ExpenseFormPage"));
const ExpenseEditPage = lazy(() => import("@/pages/accounts/ExpenseEditPage"));
const RecurringExpenseFormPage = lazy(() => import("@/pages/accounts/RecurringExpenseFormPage"));
const CashBank = lazy(() => import("@/pages/accounts/CashBank"));
const MoneyAccountFormPage = lazy(() => import("@/pages/accounts/MoneyAccountFormPage"));
const ContraFormPage = lazy(() => import("@/pages/accounts/ContraFormPage"));
const GstReturns = lazy(() => import("@/pages/accounts/GstReturns"));
const TallyExport = lazy(() => import("@/pages/accounts/TallyExport"));
const ReportsHub = lazy(() => import("@/pages/accounts/ReportsHub"));
const ReportView = lazy(() => import("@/pages/accounts/ReportView"));
const InvoicePrint = lazy(() => import("@/pages/accounts/InvoicePrint"));
const NotePrint = lazy(() => import("@/pages/accounts/NotePrint"));
const StatementPrint = lazy(() => import("@/pages/accounts/StatementPrint"));

export const routes: RouteDef[] = [
  { path: "/accounts/summary", element: FinanceSummary, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/invoices", element: Invoices, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/invoices/bills/new", element: SupplierBillFormPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/invoices/bills/job-work/new", element: JobWorkBillFormPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/invoices/bills/:id", element: SupplierBillDetailPage, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/invoices/:id", element: InvoiceDetailPage, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/invoices/:id/edit", element: InvoiceEditPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/notes", element: Notes, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/notes/new", element: NoteFormPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/notes/:id", element: NoteDetailPage, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/payments", element: Payments, permission: ["accounts.view", "settlements.close"], hub: "accounts" },
  { path: "/accounts/payments/new", element: PaymentFormPage, permission: "payments.record", hub: "accounts" },
  { path: "/accounts/payments/:id", element: PaymentDetailPage, permission: ["accounts.view", "settlements.close"], hub: "accounts" },
  { path: "/accounts/payments/:id/edit", element: PaymentEditPage, permission: "payments.record", hub: "accounts" },
  { path: "/accounts/statements", element: Statements, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/statements/:id", element: StatementDetailPage, permission: "accounts.view", hub: "accounts" },
  { path: "/accounts/expenses", element: Expenses, permission: ["expenses.record", "accounts.view"], hub: "accounts" },
  { path: "/accounts/expenses/new", element: ExpenseFormPage, permission: ["expenses.record", "accounts.manage"], hub: "accounts" },
  { path: "/accounts/expenses/recurring/new", element: RecurringExpenseFormPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/expenses/recurring/:id/edit", element: RecurringExpenseFormPage, permission: "accounts.manage", hub: "accounts" },
  { path: "/accounts/expenses/:id", element: ExpenseDetailPage, permission: ["expenses.record", "accounts.view"], hub: "accounts" },
  { path: "/accounts/expenses/:id/edit", element: ExpenseEditPage, permission: ["expenses.record", "accounts.manage"], hub: "accounts" },
  { path: "/accounts/cash-bank", element: CashBank, permission: ["banking.manage", "accounts.view"], hub: "accounts" },
  { path: "/accounts/cash-bank/accounts/new", element: MoneyAccountFormPage, permission: "banking.manage", hub: "accounts" },
  { path: "/accounts/cash-bank/accounts/:id/edit", element: MoneyAccountFormPage, permission: "banking.manage", hub: "accounts" },
  { path: "/accounts/cash-bank/contra/new", element: ContraFormPage, permission: "banking.manage", hub: "accounts" },
  { path: "/accounts/gst", element: GstReturns, permission: "gst.view", hub: "accounts" },
  { path: "/accounts/tally", element: TallyExport, permission: "accounts.export", hub: "accounts" },
  { path: "/reports", element: ReportsHub, permission: ["reports.view", "reports.financial"], hub: "accounts" },
  { path: "/reports/:key", element: ReportView, permission: ["reports.view", "reports.financial"] },
  { path: "/print/invoices/:id", element: InvoicePrint, permission: ["accounts.view", "sales.view"], layout: "print" },
  { path: "/print/notes/:id", element: NotePrint, permission: ["accounts.view", "sales.view"], layout: "print" },
  { path: "/print/statements/:partyId", element: StatementPrint, permission: "accounts.view", layout: "print" },
];
