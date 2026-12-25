/* The shell's surfaces. Applied from here because the sidebar, the top bar
   and the layout are all on the never-touch list — see the file itself. */
import "@/styles/app-shell.css";
import "@/styles/enterprise.css";
import { applySkin } from "@/lib/uiSkin";
import { lazy, Suspense, useEffect } from "react";
import { RouterProvider, createBrowserRouter, Route, Routes, Navigate, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { useIsMobile } from "@/hooks/use-mobile";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { canOpenPath, isWritePath, moduleForPath, sections } from "@/lib/navigation";
import { DashboardLayout } from "@/components/DashboardLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { VersionWatcher } from "@/components/VersionWatcher";
import NotFound from "./pages/NotFound";
import { NotBuilt } from "@/components/NotBuilt";

/** A page, loaded when it is first opened. `name` picks one of several pages kept in the same file. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a page takes no props
const page = <M extends Record<string, any>>(load: () => Promise<M>, name: keyof M & string = "default") => lazy(() => load().then((m) => ({ default: m[name] as React.ComponentType })));

const Dashboard = page(() => import("./pages/dashboard/Dashboard"));
const Login = page(() => import("./pages/Login"));
const Contact = page(() => import("./pages/Contact"));
const MyProfile = page(() => import("./pages/MyProfile"));

// Customers
const Customers = page(() => import("./pages/customers/Customers"));
const InactiveCustomers = page(() => import("./pages/customers/InactiveCustomers"));
const CustomerForm = page(() => import("./pages/customers/CustomerForm"));
const CustomerDetail = page(() => import("./pages/customers/CustomerDetail"));

const NewConnections = page(() => import("./pages/jobs/Jobs"));
const Shifting = page(() => import("./pages/jobs/Jobs"), "Shifting");
const NewConnectionForm = page(() => import("./pages/jobs/JobForms"), "NewConnectionForm");
const ShiftingForm = page(() => import("./pages/jobs/JobForms"), "ShiftingForm");
const NewConnectionPage = page(() => import("./pages/jobs/JobPage"));
const ShiftingPage = page(() => import("./pages/jobs/JobPage"), "ShiftingPage");
const Uploads = page(() => import("./pages/uploads/Uploads"));
const UploadForm = page(() => import("./pages/uploads/UploadForm"));
const UploadPage = page(() => import("./pages/uploads/UploadPage"));

// Tickets
const Tickets = page(() => import("./pages/tickets/Tickets"));
const TicketDetail = page(() => import("./pages/tickets/TicketDetail"));
const TicketForm = page(() => import("./pages/tickets/TicketForm"));
const WorkBoard = page(() => import("./pages/tickets/WorkBoard"));
const Recovery = page(() => import("./pages/tickets/Recovery"));
const Areas = page(() => import("./pages/areas/Areas"));
const AreaDetail = page(() => import("./pages/areas/Areas"), "AreaDetailPage");
const AreaForm = page(() => import("./pages/areas/Areas"), "AreaFormPage");

// Recharge
const Plans = page(() => import("./pages/recharge/Plans"));

const Due = page(() => import("./pages/recharge/Due"));
const Collections = page(() => import("./pages/recharge/Collections"));
const CollectForm = page(() => import("./pages/recharge/Collections"), "CollectForm");
const BillPage = page(() => import("./pages/recharge/Collections"), "BillPage");
const Handovers = page(() => import("./pages/recharge/Handover"));
const HandoverForm = page(() => import("./pages/recharge/Handover"), "HandoverForm");
const HandoverPage = page(() => import("./pages/recharge/Handover"), "HandoverPage");

// Store
const Items = page(() => import("./pages/store/Items"));
const ItemForm = page(() => import("./pages/store/Items"), "ItemFormPage");
const ItemDetail = page(() => import("./pages/store/Items"), "ItemDetailPage");
const Indents = page(() => import("./pages/store/Indents"));
const IndentForm = page(() => import("./pages/store/Indents"), "IndentForm");
const IndentPage = page(() => import("./pages/store/Indents"), "IndentPage");
const Returns = page(() => import("./pages/store/Returns"));
const ReturnForm = page(() => import("./pages/store/Returns"), "ReturnForm");
const ReturnPage = page(() => import("./pages/store/Returns"), "ReturnPage");
const Stock = page(() => import("./pages/store/Stock"));
const PurchaseOrders = page(() => import("./pages/store/Purchases"));
const PurchaseRequests = page(() => import("./pages/store/Purchases"), "PurchaseRequests");
const PurchaseForm = page(() => import("./pages/store/PurchaseForm"));
const PurchaseDetail = page(() => import("./pages/store/PurchaseDetail"));
const GoodsReceipts = page(() => import("./pages/store/GoodsReceipt"));
const GoodsReceiptForm = page(() => import("./pages/store/GoodsReceipt"), "GoodsReceiptForm");
const GoodsReceiptDetail = page(() => import("./pages/store/GoodsReceipt"), "GoodsReceiptDetailPage");
const Suppliers = page(() => import("./pages/store/Suppliers"));
const SupplierForm = page(() => import("./pages/store/Suppliers"), "SupplierFormPage");
const SupplierDetail = page(() => import("./pages/store/Suppliers"), "SupplierDetailPage");
const Sales = page(() => import("./pages/store/Sales"));
const SaleForm = page(() => import("./pages/store/Sales"), "SaleForm");
const SaleDetail = page(() => import("./pages/store/Sales"), "SaleDetail");
const CustomerDues = page(() => import("./pages/store/Dues"));
const CustomerDuesDetail = page(() => import("./pages/store/Dues"), "CustomerDuesDetail");
const Assets = page(() => import("./pages/store/Assets"));
const AssetForm = page(() => import("./pages/store/Assets"), "AssetFormPage");
const AssetDetail = page(() => import("./pages/store/Assets"), "AssetDetailPage");
const StoreOverview = page(() => import("./pages/store/Overview"));
const MaterialApprovals = page(() => import("./pages/store/Approvals"));

// Staff
const Employees = page(() => import("./pages/staff/Employees"));
const EmployeeForm = page(() => import("./pages/staff/Employees"), "EmployeeFormPage");
const EmployeeDetail = page(() => import("./pages/staff/Employees"), "EmployeeDetailPage");

const Reports = page(() => import("./pages/reports/Reports"));

// Accounts, messages, photo clean-up
const CashBank = page(() => import("./pages/accounts/CashBank"));
const Expenses = page(() => import("./pages/accounts/Expenses"));
const ExpenseForm = page(() => import("./pages/accounts/Expenses"), "ExpenseFormPage");
const ExpenseDetail = page(() => import("./pages/accounts/Expenses"), "ExpenseDetailPage");
const OtherIncome = page(() => import("./pages/accounts/OtherIncome"));
const OtherIncomeForm = page(() => import("./pages/accounts/OtherIncome"), "OtherIncomeFormPage");
const OtherIncomeDetail = page(() => import("./pages/accounts/OtherIncome"), "OtherIncomeDetailPage");
const ProviderShare = page(() => import("./pages/accounts/ProviderShare"));
const SupplierPayments = page(() => import("./pages/accounts/SupplierPayments"));
const SupplierPaymentForm = page(() => import("./pages/accounts/SupplierPayments"), "SupplierPaymentFormPage");
const Gst = page(() => import("./pages/accounts/Gst"));
const ProfitLoss = page(() => import("./pages/accounts/ProfitLoss"));
const SendToArea = page(() => import("./pages/messages/SendToArea"));
const SentMessages = page(() => import("./pages/messages/SentMessages"));
const SentMessageDetail = page(() => import("./pages/messages/SentMessages"), "SentMessageDetailPage");
const PhotoCleanup = page(() => import("./pages/settings/PhotoCleanup"));

// Settings
const Attendance = page(() => import("./pages/staff/Attendance"));
const AttendancePage = page(() => import("./pages/staff/Attendance"), "AttendancePage");
const Leave = page(() => import("./pages/staff/Leave"));
const MyAttendance = page(() => import("./pages/staff/MyAttendance"));
const LiveMap = page(() => import("./pages/staff/LiveMap"));
const RoutePage = page(() => import("./pages/staff/LiveMap"), "RoutePage");
const Performance = page(() => import("./pages/staff/Performance"));
const PerformancePage = page(() => import("./pages/staff/Performance"), "PerformancePage");
const Business = page(() => import("./pages/settings/Business"));
const Users = page(() => import("./pages/settings/Users"));
const Lists = page(() => import("./pages/settings/Lists"));

// The technician's phone
const PhoneApp = page(() => import("./pages/phone/PhoneApp"));

function PageLoader() {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    </div>
  );
}

/**
 * Keeps a staff member out of a page their role has no business on — req.md §5.1.
 *
 * Cosmetic only. Every endpoint behind these pages enforces the same rule in
 * AdminMiddleware, so this exists to show an honest redirect instead of a page
 * of failed requests when someone types or bookmarks a URL.
 */
function RoleRoute({ children }: { children: React.ReactNode }) {
  const { staffRole, modules, canEdit } = useAuth();
  const location = useLocation();

  /*
   * Read-only means the add and edit PAGES are closed too.
   *
   * `view` was enforced on every endpoint and nowhere on the way in, so a
   * read-only login could still reach /tickets/new, fill the whole form and
   * meet the 403 at Save — twenty fields of work thrown away to learn something
   * the app knew before the first keystroke. The list itself stays open, which
   * is the whole point of the level.
   *
   * Sent back to that module's own list rather than to the dashboard: they are
   * allowed to be here, just not to be filling this in.
   */
  const module = moduleForPath(location.pathname);
  const blockedWrite = !!module && isWritePath(location.pathname) && !canEdit(module.key);

  useEffect(() => {
    if (blockedWrite) toast.error("You have read-only access to this. Ask an administrator to make changes.");
  }, [blockedWrite]);

  if (!canOpenPath(staffRole, location.pathname, modules)) return <Navigate to="/" replace />;
  if (blockedWrite) return <Navigate to={module!.url} replace />;
  return <>{children}</>;
}

/** Every page of the office side: its address, and the page. Who may open it is decided in lib/navigation.ts and on the server. */
const PAGES: [path: string, page: React.ComponentType][] = [
  ["/customers", Customers], ["/customers/new", CustomerForm], ["/customers/:id/edit", CustomerForm], ["/customers/:id", CustomerDetail],
  ["/inactive-customers", InactiveCustomers],
  ["/new-connections", NewConnections], ["/new-connections/new", NewConnectionForm], ["/new-connections/:id", NewConnectionPage], ["/shifting", Shifting], ["/shifting/new", ShiftingForm], ["/shifting/:id", ShiftingPage],
  ["/daily-upload", Uploads], ["/daily-upload/new", UploadForm], ["/daily-upload/:id", UploadPage],
  ["/tickets", Tickets], ["/tickets/new", TicketForm], ["/tickets/:id/edit", TicketForm], ["/tickets/:id", TicketDetail], ["/work-board", WorkBoard], ["/recovery", Recovery],
  ["/areas", Areas], ["/areas/new", AreaForm], ["/areas/:id/edit", AreaForm], ["/areas/:id", AreaDetail],
  ["/due", Due], ["/collections", Collections], ["/collections/new", CollectForm], ["/collections/:id", BillPage], ["/cash-handover", Handovers], ["/cash-handover/new", HandoverForm], ["/cash-handover/:id", HandoverPage], ["/plans", Plans],
  ["/inventory/items", Items], ["/inventory/items/new", ItemForm], ["/inventory/items/:id/edit", ItemForm], ["/inventory/items/:id", ItemDetail],
  ["/indents", Indents], ["/indents/new", IndentForm], ["/indents/:id", IndentPage], ["/returns", Returns], ["/returns/new", ReturnForm], ["/returns/:id", ReturnPage],
  ["/inventory/stock", Stock], ["/inventory/dashboard", StoreOverview], ["/inventory/material-approvals", MaterialApprovals],
  ["/inventory/assets", Assets], ["/inventory/assets/new", AssetForm], ["/inventory/assets/:id/edit", AssetForm], ["/machines/:id", AssetDetail],
  ["/inventory/purchases", PurchaseOrders], ["/inventory/purchases/new", PurchaseForm], ["/inventory/purchases/:id/edit", PurchaseForm], ["/inventory/purchases/:id/confirm", PurchaseForm], ["/inventory/purchases/:id", PurchaseDetail],
  ["/purchase-requests", PurchaseRequests], ["/purchase-requests/new", PurchaseForm], ["/purchase-requests/:id/edit", PurchaseForm], ["/purchase-requests/:id", PurchaseDetail],
  ["/goods-receipt", GoodsReceipts], ["/goods-receipt/new", GoodsReceiptForm], ["/goods-receipt/:id", GoodsReceiptDetail],
  ["/vendors", Suppliers], ["/vendors/new", SupplierForm], ["/vendors/:id/edit", SupplierForm], ["/vendors/:id", SupplierDetail],
  ["/sales", Sales], ["/sales/new", SaleForm], ["/sales/dues", CustomerDues], ["/sales/dues/:id", CustomerDuesDetail], ["/sales/:id/edit", SaleForm], ["/sales/:id", SaleDetail],
  ["/employees", Employees], ["/employees/new", EmployeeForm], ["/employees/:id/edit", EmployeeForm], ["/employees/:id", EmployeeDetail],
  ["/hr/attendance", Attendance], ["/hr/attendance/:id", AttendancePage], ["/hr/leave", Leave], ["/my-attendance", MyAttendance], ["/live-map", LiveMap], ["/live-map/:id", RoutePage], ["/performance", Performance], ["/performance/:id", PerformancePage],
  ["/reports", Reports], ["/settings", Business], ["/user-management", Users], ["/lists", Lists],
  ["/contact", Contact], ["/profile", MyProfile],
  // Accounts, messages, photo clean-up
  ["/cash-bank", CashBank], ["/expenses", Expenses], ["/expenses/new", ExpenseForm], ["/expenses/:id/edit", ExpenseForm], ["/expenses/:id", ExpenseDetail],
  ["/other-income", OtherIncome], ["/other-income/new", OtherIncomeForm], ["/other-income/:id/edit", OtherIncomeForm], ["/other-income/:id", OtherIncomeDetail],
  ["/provider-share", ProviderShare], ["/supplier-payments", SupplierPayments], ["/supplier-payments/new", SupplierPaymentForm], ["/gst", Gst], ["/profit-loss", ProfitLoss],
  ["/send-message", SendToArea], ["/sent-messages", SentMessages], ["/sent-messages/:id", SentMessageDetail], ["/photo-cleanup", PhotoCleanup],
];

function ProtectedRoutes() {
  const { isAuthenticated, loading, staffRole } = useAuth();

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">Loading…</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  // A technician gets the phone app and nothing else. The role is known before the session counts as signed in.
  if (staffRole === "field_technician") return <Suspense fallback={<PageLoader />}><PhoneApp /></Suspense>;

  return (
    <DashboardLayout>
      <Suspense fallback={<PageLoader />}>
        <RoleRoute>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          {/* A page's own address (/new) stands above /:id, or "new" would be read as a number. */}
          {PAGES.map(([path, Page]) => <Route key={path} path={path} element={<Page />} />)}
          {/* Old addresses, kept for bookmarks. */}
          <Route path="/machines" element={<Navigate to="/inventory/assets" replace />} />
          <Route path="/tech/*" element={<Navigate to="/" replace />} />
          {/* On the menu, not built yet. */}
          {sections.flatMap((s) => s.items).filter((i) => i.notBuilt).map((i) => (
            <Route key={i.url} path={`${i.url}/*`} element={<NotBuilt title={i.title} />} />
          ))}
          <Route path="*"                     element={<NotFound />} />
        </Routes>
        </RoleRoute>
      </Suspense>
    </DashboardLayout>
  );
}

function LoginRoute() {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return null;
  if (isAuthenticated) return <Navigate to="/" replace />;
  return <Login />;
}

/**
 * Everything that used to sit inside <BrowserRouter>, unchanged.
 *
 * It is lifted into its own component so it can be the element of a DATA
 * router — see the note on `router` below. The nested <Routes> underneath keep
 * working exactly as they did; only the router that owns the history changes.
 */
function AppShell() {
  const { pathname } = useLocation();
  useEffect(() => { applySkin(pathname); }, [pathname]);

  return (
    <AuthProvider>
      <VersionWatcher />
      <ErrorBoundary>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            {/* Login stays top-level — never inside the layout wrapper. */}
            <Route path="/login"   element={<LoginRoute />} />
            <Route path="/*"       element={<ProtectedRoutes />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </AuthProvider>
  );
}

/**
 * A data router, so a half-filled form can stop a navigation.
 *
 * `useBlocker` — the only supported way to intercept an in-app navigation —
 * refuses to run under <BrowserRouter>. Without it UnsavedChangesGuard could
 * only cover the exits it had been wired into by hand (a form's own Back and
 * Cancel), so clicking anything in the sidebar, a tab, or a row while a form
 * was half filled threw the work away silently.
 *
 * The whole app is ONE catch-all route rather than a converted route table:
 * blocking happens at the history level, so a single data route is enough to
 * cover every navigate() beneath it, and the ~100 nested <Routes> stay as they
 * are. Created at module scope because a router rebuilt on render loses its
 * history — and with it the browser's Back button.
 */
const router = createBrowserRouter([{ path: "*", element: <AppShell /> }]);

/**
 * Where a toast appears.
 *
 * Sonner's default is bottom-right, which is right on a desktop — out of the
 * way, near nothing you are about to click. On a phone it is the worst place
 * in the window: the Field Technician portal fixes its tab bar to the bottom,
 * so every confirmation landed ON the navigation, covering the thing somebody
 * was about to tap and hiding itself behind it. "Checked in for today" is the
 * one message in that app that must be seen, and it was the one being covered.
 *
 * Top-centre on a phone, because a phone has no spare corner and the top is
 * the only edge nothing is anchored to.
 */
function AppToaster() {
  const isMobile = useIsMobile();
  return <Sonner position={isMobile ? "top-center" : "bottom-right"} />;
}

const App = () => (
  <TooltipProvider>
    <Toaster />
    <AppToaster />
    <RouterProvider router={router} />
  </TooltipProvider>
);

export default App;
