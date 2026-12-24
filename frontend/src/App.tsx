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
import { TechLayout } from "@/components/TechLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { VersionWatcher } from "@/components/VersionWatcher";
import NotFound from "./pages/NotFound";
import { NotBuilt } from "@/components/NotBuilt";

// Core
const Dashboard    = lazy(() => import("./pages/Dashboard"));
const SettingsPage = lazy(() => import("./pages/Settings"));
const Login        = lazy(() => import("./pages/Login"));
// Reached from the Headset icon in the header, not from a module.
const Contact      = lazy(() => import("./pages/Contact"));
const MyProfile    = lazy(() => import("./pages/MyProfile"));

// CRM — req.md §1
const Operators      = lazy(() => import("./pages/Operators"));
const OperatorDetail = lazy(() => import("./pages/OperatorDetail"));
const OperatorForm   = lazy(() => import("./pages/OperatorForm"));
const Customers      = lazy(() => import("./pages/Customers"));
const CustomerForm   = lazy(() => import("./pages/CustomerForm"));
const CustomerDetail = lazy(() => import("./pages/CustomerDetail"));

// Operations — req.md §2, §9
const Tickets      = lazy(() => import("./pages/Tickets"));
const TicketDetail = lazy(() => import("./pages/TicketDetail"));
const TrunkLinks = lazy(() => import("./pages/TrunkLinks"));
const TrunkLinkForm = lazy(() => import("./pages/TrunkLinkForm"));
const TrunkLinkDetail = lazy(() => import("./pages/TrunkLinkDetail"));
const InventoryItemsPage = lazy(() => import("./pages/InventoryItemsPage"));
const InventoryItemForm = lazy(() => import("./pages/InventoryItemForm"));
const MachineFormPage = lazy(() => import("./pages/MachineFormPage"));
const StockFormPage = lazy(() => import("./pages/StockFormPage"));
const InventoryStock = lazy(() => import("./pages/InventoryStock"));
const ServiceCases = lazy(() => import("./pages/ServiceCases"));
const ServiceCaseDetail = lazy(() => import("./pages/ServiceCaseDetail"));
const InventoryAssets = lazy(() => import("./pages/InventoryAssets"));
const SalesPage      = lazy(() => import("./pages/Sales"));
const SalesOrderDetail = lazy(() => import("./pages/SalesOrderDetail"));
const SalesOrderForm = lazy(() => import("./pages/SalesOrderForm"));
const OperatorDues   = lazy(() => import("./pages/OperatorDues"));
const OperatorDuesDetail = lazy(() => import("./pages/OperatorDuesDetail"));
const BoxReplacements = lazy(() => import("./pages/BoxReplacements"));
const LeaveRegister  = lazy(() => import("./pages/LeaveRegister"));
const TicketWorkspace = lazy(() => import("./pages/TicketWorkspace"));
const TicketFormPage = lazy(() => import("./pages/TicketForm"));
const Hubs         = lazy(() => import("./pages/Hubs"));
const HubDetail    = lazy(() => import("./pages/HubDetail"));
const HubForm      = lazy(() => import("./pages/HubForm"));

// Inventory — req.md §6, §7
// The Machines list page is gone — it split into Assets and Stock. The module
// still exports MachineForm, which both of those and MachineDetail use.
const MachineDetail    = lazy(() => import("./pages/MachineDetail"));
const InventoryItemDetail = lazy(() => import("./pages/InventoryItemDetail"));
const InventoryDashboard = lazy(() => import("./pages/InventoryDashboard"));
const PurchaseRequests = lazy(() => import("./pages/PurchaseRequests"));
const PurchaseOrders = lazy(() => import("./pages/PurchaseOrders"));
const MaterialApprovals = lazy(() => import("./pages/MaterialApprovals"));
const Vendors        = lazy(() => import("./pages/Vendors"));
const VendorForm = lazy(() => import("./pages/VendorForm"));
const VendorDetail   = lazy(() => import("./pages/VendorDetail"));
const PurchaseRequestForm = lazy(() => import("./pages/PurchaseRequestForm"));
const PurchaseRequestDetail = lazy(() => import("./pages/PurchaseRequestDetail"));
const Products         = lazy(() => import("./pages/Products"));
const ProductForm      = lazy(() => import("./pages/ProductForm"));
const ProductDetail    = lazy(() => import("./pages/ProductDetail"));

// Billing — req.md §8 (recharge tracking only; there is no Finance module)
const Recharges = lazy(() => import("./pages/Recharges"));
const RechargeFormPage = lazy(() => import("./pages/Recharges").then((m) => ({ default: m.RechargeFormPage })));
const Wallet = lazy(() => import("./pages/Wallet"));
const RechargeDetail = lazy(() => import("./pages/RechargeDetail"));

// v2 — §3.5 vehicles, §7.3 stock issues, §9.5 patrol days
const Vehicles    = lazy(() => import("./pages/Vehicles"));
const VehicleForm = lazy(() => import("./pages/VehicleForm"));
const VehicleDetail = lazy(() => import("./pages/VehicleDetail"));
const Patrols     = lazy(() => import("./pages/Patrols"));
const PatrolDetail = lazy(() => import("./pages/PatrolDetail"));
const PatrolForm  = lazy(() => import("./pages/PatrolForm"));

// Field Team — req.md §3
const Employees  = lazy(() => import("./pages/Employees"));
const EmployeeFormPage = lazy(() => import("./pages/Employees").then((module) => ({ default: module.EmployeeFormPage })));
const EmployeeDetail = lazy(() => import("./pages/EmployeeDetail"));
// JobVisits / JobVisitDetail are deliberately not routed. The owner asked for
// the Job Visits page to be folded into the ticket — a visit is evidence
// attached to a ticket, not a record with a screen of its own — so approving or
// sending back the proof photo happens on TicketDetail instead.
// HR — the daily register, distinct from the §3.1 per-ticket GPS session.
const HrAttendance = lazy(() => import("./pages/HrAttendance"));
const HrAttendanceDetail = lazy(() => import("./pages/HrAttendanceDetail"));

// Intelligence — req.md §10
const Reports = lazy(() => import("./pages/Reports"));

// System — req.md §5.1
const UserManagement = lazy(() => import("./pages/UserManagement"));

// Field Technician portal — req.md §3 / §5.1
const OperationsDashboard = lazy(() => import("./pages/OperationsDashboard"));
const TechJobs      = lazy(() => import("./pages/tech/TechJobs"));
const TechJobDetail = lazy(() => import("./pages/tech/TechJobDetail"));
const TechMachines  = lazy(() => import("./pages/tech/TechMachines"));
const TechMe        = lazy(() => import("./pages/tech/TechMe"));
const TechAttendance = lazy(() => import("./pages/tech/TechAttendance"));
const TechFinished  = lazy(() => import("./pages/tech/TechFinished"));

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
 * Field Technician portal routes — req.md §3.
 *
 * Its own tree because the shell a technician needs is not the admin one. They
 * are staff who could see a filtered version of it, and did — nine menu items
 * and a tab strip, on a phone, at a customer's door. This gives them the four
 * screens the job actually runs on instead.
 *
 * Access is unchanged and still enforced server-side: the same route guards in
 * AdminMiddleware and the same row scoping in Mptv::scopeToOwnEmployee. Moving
 * someone to a friendlier shell is not a permission model.
 */
function TechRoutes() {
  return (
    <TechLayout>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/tech"           element={<TechJobs />} />
          <Route path="/tech/jobs/:id"  element={<TechJobDetail />} />
          {/* Finished work took Machines' place in the bottom bar. The old
              address still resolves, so a bookmark or a link in a message does
              not 404 — it just is not offered any more. */}
          <Route path="/tech/finished"  element={<TechFinished />} />
          <Route path="/tech/machines"  element={<TechMachines />} />
          {/* Check in / check out, on the bar between Finished and Me. */}
          <Route path="/tech/attendance" element={<TechAttendance />} />
          <Route path="/tech/me"        element={<TechMe />} />
          {/* "My login" is no longer a screen of its own — the account form it
              held is rendered directly on Me. The address stays so a bookmark
              from the version that had it lands on the page that now holds it,
              rather than being swallowed by the catch-all and dumped on the job
              list. Before the catch-all below, for exactly that reason. */}
          <Route path="/tech/profile"   element={<Navigate to="/tech/me" replace />} />
          {/* Old bookmarks and any typed URL land back on the job list rather
              than on a 404 or, worse, an admin page that would only 403. */}
          <Route path="*"               element={<Navigate to="/tech" replace />} />
        </Routes>
      </Suspense>
    </TechLayout>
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

  // §3 — a Field Technician gets the phone portal. staffRole is resolved before
  // the session is marked authenticated (AuthContext awaits /admin/me on login
  // and on restore), so this never renders the admin shell for a frame first.
  if (staffRole === "field_technician") return <TechRoutes />;

  return (
    <DashboardLayout>
      <Suspense fallback={<PageLoader />}>
        <RoleRoute>
        <Routes>
          <Route path="/"                     element={<Dashboard />} />
          {/* CRM — §1 */}
          <Route path="/operators"            element={<Operators />} />
          <Route path="/operators/new"        element={<OperatorForm />} />
          <Route path="/operators/:id/edit"   element={<OperatorForm />} />
          <Route path="/operators/:id"        element={<OperatorDetail />} />
          <Route path="/customers"            element={<Customers />} />
          {/* /new before /:id — otherwise "new" is captured as an id. */}
          <Route path="/customers/new"        element={<CustomerForm />} />
          <Route path="/customers/:id/edit"   element={<CustomerForm />} />
          <Route path="/customers/:id"        element={<CustomerDetail />} />
          {/* Operations — §2 / §9 */}
          {/* The Operations module's front page — see OperationsDashboard. */}
          <Route path="/operations" element={<OperationsDashboard />} />
          <Route path="/tickets"              element={<Tickets />} />
          {/* §6 — raising and resolving are two jobs done by two people, so
              they are two pages. Both sit under /tickets, so the permission
              module resolves the same way for each. */}
          <Route path="/tickets/workspace"    element={<TicketWorkspace />} />
          {/* Job material waiting for the inventory manager (migration 208).
              The old Operations path forwards, for bookmarks. */}
          <Route path="/inventory/material-approvals" element={<MaterialApprovals />} />
          <Route path="/tickets/materials"    element={<Navigate to="/inventory/material-approvals" replace />} />
          {/* /new before /:id — otherwise "new" is captured as a ticket id. */}
          <Route path="/tickets/new"          element={<TicketFormPage />} />
          <Route path="/tickets/:id"          element={<TicketDetail />} />
          <Route path="/areas"                 element={<Hubs />} />
          {/* §6.1 — a hub is a record, so creating and editing one is a
              route with an address, not a popup over the list. */}
          <Route path="/areas/new"             element={<HubForm />} />
          <Route path="/areas/:id/edit"        element={<HubForm />} />
          <Route path="/areas/:id"             element={<HubDetail />} />
          {/* Inventory — §6 / §7 */}
          {/* Kept as a redirect rather than deleted: the dashboard, the tab
              strip and anybody's bookmarks still point here, and a 404 is a
              worse answer than the page that replaced it. */}
          <Route path="/machines"             element={<Navigate to="/inventory/assets" replace />} />
          {/* An item is a kind plus a reference: a product id for stock, the
              group name for an asset or a vehicle, which is what the Items
              list groups by. */}
          <Route path="/inventory/items/:kind/:ref" element={<InventoryItemDetail />} />
          <Route path="/machines/:id"         element={<MachineDetail />} />
          {/* §8 — Inventory grouped by the question being asked. Both are
              frontend groupings over endpoints that already exist, so the
              permission modules resolve exactly as before. */}
          <Route path="/inventory/dashboard"  element={<InventoryDashboard />} />
          {/* Purchase ORDERS (migration 207): the to-confirm queue, confirmed
              orders, a direct order, confirming a request, editing an order.
              Static before dynamic. The detail page is shared with requests —
              it shows what the record's stage allows. */}
          <Route path="/inventory/purchases"             element={<PurchaseOrders />} />
          <Route path="/inventory/purchases/new"         element={<PurchaseRequestForm />} />
          <Route path="/inventory/purchases/:id/confirm" element={<PurchaseRequestForm />} />
          <Route path="/inventory/purchases/:id/edit"    element={<PurchaseRequestForm />} />
          <Route path="/inventory/purchases/:id"         element={<PurchaseRequestDetail />} />
          {/* The catalogue every purchase line names — see InventoryItemsPage. */}
          {/* CRM — the named fibre runs faults are raised against. */}
          <Route path="/trunk-links"          element={<TrunkLinks />} />
          {/* /new above /:id — "new" would otherwise be read as an id. */}
          <Route path="/trunk-links/new"      element={<TrunkLinkForm />} />
          <Route path="/trunk-links/:id/edit" element={<TrunkLinkForm />} />
          <Route path="/trunk-links/:id"      element={<TrunkLinkDetail />} />
          <Route path="/inventory/items"      element={<InventoryItemsPage />} />
          {/* Adding and editing an item are both a page, not a popup over the
              list — see InventoryItemForm. The edit path carries the kind
              because the three ids come from three different sequences. */}
          <Route path="/inventory/items/new"           element={<InventoryItemForm />} />
          <Route path="/inventory/items/:kind/:id/edit" element={<InventoryItemForm />} />
          <Route path="/inventory/stock"      element={<InventoryStock />} />
          {/* Stock adds quantity to an existing item; it does not create an
              item definition or pretend a purchase exists. */}
          <Route path="/inventory/stock/new"  element={<StockFormPage />} />
          {/* Returns & Service — a sold unit back, out to service and home (migration 204). */}
          <Route path="/inventory/service"     element={<ServiceCases />} />
          <Route path="/inventory/service/:id" element={<ServiceCaseDetail />} />
          <Route path="/inventory/assets"     element={<InventoryAssets />} />
          <Route path="/inventory/assets/new" element={<MachineFormPage />} />
          <Route path="/sales"                element={<SalesPage />} />
          <Route path="/sales/new"            element={<SalesOrderForm />} />
          <Route path="/sales/:id/edit"       element={<SalesOrderForm />} />
          <Route path="/sales/dues"           element={<OperatorDues />} />
          <Route path="/sales/dues/:id"       element={<OperatorDuesDetail />} />
          <Route path="/sales/:id"            element={<SalesOrderDetail />} />
          <Route path="/sales/replacements"   element={<BoxReplacements />} />
          <Route path="/purchase-requests"    element={<PurchaseRequests />} />
          {/* Migration 156 — who MP TV buys from. Both create and edit are
          the same dialog: a vendor is small, and the purchase form opens
              that dialog inline when a bill arrives from somebody new. */}
          <Route path="/vendors"              element={<Vendors />} />
          {/* /new above /:id — "new" would otherwise be read as an id. */}
          <Route path="/vendors/new"          element={<VendorForm />} />
          <Route path="/vendors/:id/edit"     element={<VendorForm />} />
          <Route path="/vendors/:id"          element={<VendorDetail />} />
          {/* A purchase is a table of line items, so it gets a page.
              Static before dynamic — /new must not be read as an id. */}
          <Route path="/purchase-requests/new"      element={<PurchaseRequestForm />} />
          <Route path="/purchase-requests/:id/edit" element={<PurchaseRequestForm />} />
          <Route path="/purchase-requests/:id" element={<PurchaseRequestDetail />} />
          <Route path="/products"             element={<Products />} />
          {/* /new above /:id — "new" would otherwise be read as an id. */}
          <Route path="/products/new"         element={<ProductForm />} />
          <Route path="/products/:id/edit"    element={<ProductForm />} />
          <Route path="/products/:id"         element={<ProductDetail />} />
          {/* Billing — §8 */}
          <Route path="/recharges"            element={<Recharges />} />
          {/* /new above /:id — "new" would otherwise be read as an id. */}
          <Route path="/recharges/new"        element={<RechargeFormPage />} />
          <Route path="/recharges/:id/edit"   element={<RechargeFormPage />} />
          <Route path="/recharges/:id"        element={<RechargeDetail />} />
          <Route path="/wallet"               element={<Wallet />} />
          {/* v2 */}
          <Route path="/vehicles"             element={<Vehicles />} />
          {/* /new above /:id — "new" would otherwise be read as an id. */}
          <Route path="/vehicles/new"         element={<VehicleForm />} />
          <Route path="/vehicles/:id/edit"    element={<VehicleForm />} />
          <Route path="/vehicles/:id"         element={<VehicleDetail />} />
          <Route path="/patrols"              element={<Patrols />} />
          {/* Planning a round and changing one are the same form, and both
              choose which hubs are on it — hence a route, not a popup. */}
          <Route path="/patrols/new"          element={<PatrolForm />} />
          <Route path="/patrols/:id/edit"     element={<PatrolForm />} />
          <Route path="/patrols/:id"          element={<PatrolDetail />} />
          {/* Field Team — §3 */}
          <Route path="/employees"            element={<Employees />} />
          <Route path="/employees/new"        element={<EmployeeFormPage />} />
          <Route path="/employees/:id/edit"   element={<EmployeeFormPage />} />
          <Route path="/employees/:id"        element={<EmployeeDetail />} />
          {/* Human Resources */}
          <Route path="/hr/attendance"        element={<HrAttendance />} />
          <Route path="/hr/attendance/new"    element={<HrAttendance />} />
          <Route path="/hr/leave"             element={<LeaveRegister />} />
          <Route path="/hr/attendance/:id"    element={<HrAttendanceDetail />} />
          {/* Bookmarks from before the split — /attendance meant job visits. */}
          {/* Visit evidence moved onto the ticket, so old /attendance links land there. */}
          <Route path="/attendance"           element={<Navigate to="/tickets" replace />} />
          {/* Intelligence — §10 */}
          <Route path="/reports"              element={<Reports />} />
          {/* The operator portal was removed — operators no longer sign in at
              all. Old bookmarks land on the dashboard rather than a 404, which
              is the honest answer: the pages are gone, not misplaced. */}
          <Route path="/operator/*"           element={<Navigate to="/" replace />} />
          {/* /tech/* is handled by TechRoutes for a technician, and there is
              nothing for anybody else to land on. */}
          <Route path="/tech/*"               element={<Navigate to="/" replace />} />
          {/* System — §5.1 */}
          <Route path="/user-management"      element={<UserManagement />} />
          <Route path="/settings"             element={<SettingsPage />} />
          <Route path="/contact"              element={<Contact />} />
          {/* On the menu, not built yet. */}
          {sections.flatMap((s) => s.items).filter((i) => i.notBuilt).map((i) => (
            <Route key={i.url} path={i.url} element={<NotBuilt title={i.title} />} />
          ))}
          {/* Your own account. Outside the module map on purpose — everybody
              signed in has exactly one, including somebody granted nothing. */}
          <Route path="/profile"              element={<MyProfile />} />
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

/*
 * No QueryClientProvider.
 *
 * Every module page fetches with useEffect + useState (§11), and `apiFetch`
 * carries the caching react-query used to provide here: GET responses are held
 * ~60s, in-flight requests are deduped, and any write clears the whole cache.
 * The provider was the last reference to @tanstack/react-query in the app, so
 * keeping it would ship the library to every visitor to configure a cache
 * nothing reads.
 */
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
