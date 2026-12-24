import {
  Wrench,
  LayoutDashboard,
  Users,
  Building2,
  Cable,
  Radio,
  Boxes,
  Ticket,
  Stethoscope,
  MapPin,
  HardDrive,
  ArrowLeftRight,
  ClipboardList,
  IndianRupee,
  BarChart3,
  UserCog,
  CalendarClock,
  CalendarDays,
  MapPinned,
  BadgeIndianRupee,
  Wallet,
  Settings,
  FileText,
  Headset,
  Car,
  Package,
  PackageMinus,
  PackageCheck,
  FilePlus2,
  CalendarCheck,
  Factory,
  UserRound,
} from "lucide-react";

export type MenuItem = { title: string; url: string; icon: typeof LayoutDashboard };
export type MenuSection = { label: string; items: MenuItem[] };

/**
 * MP TV navigation.
 * Sections follow how the business is actually run (req.md):
 *   CRM        §1  — Operators and Customers, the two masters
 *   Operations §2  — tickets and the hub network that serves them
 *   Inventory  §6  — machines, movements and purchase requests
 *   Billing    §8  — recharge only (there is no Finance module)
 *   Field Team §3  — technicians and their GPS attendance
 *   Reports    §10
 */
export const sections: MenuSection[] = [
  {
    label: "Overview",
    items: [{ title: "Dashboard", url: "/", icon: LayoutDashboard }],
  },
  {
    label: "CRM",
    items: [
      { title: "Operators", url: "/operators", icon: Building2 },
      { title: "Customers", url: "/customers", icon: Users },
      // The backbone between hubs. It sits under CRM beside the other two
      // "who/what a ticket is about" masters, because that is what it is —
      // a fault is raised against a trunk exactly as it is against an operator.
      { title: "Trunk Links", url: "/trunk-links", icon: Cable },
    ],
  },
  {
    label: "Operations",
    items: [
      // First, because the desk lives in this module all day and every other
      // entry here is a list you have to already know how to filter.
      { title: "Overview", url: "/operations", icon: LayoutDashboard },
      { title: "Tickets", url: "/tickets", icon: Ticket },
      // §6 — the lifecycle is done by two different people, so it gets two
      // entries. Both resolve to the Tickets module; which of them a role can
      // usefully open is decided by the ticket verbs, not by the menu.
      { title: "Work Board", url: "/tickets/workspace", icon: Stethoscope },
      { title: "Hubs",    url: "/hubs",    icon: MapPin },
      // v2 §9.5 — sits with Hubs because a patrol is a walk around them.
      { title: "Patrol Days", url: "/patrols", icon: CalendarCheck },
    ],
  },
  {
    // Buying runs before the stock pages it feeds: you buy, then you hold.
    // Vendors sits with Purchase Order — the only place it is used — rather
    // than being stranded between Purchases and the stock pages. Items no
    // longer lives here; the catalogue moved to Inventory, which is what it
    // describes.
    label: "Purchase",
    items: [
      { title: "Vendors",           url: "/vendors",             icon: Factory },
      // Migration 207 — two stages, two grants: somebody asks for goods, and
      // somebody else confirms that as an order and sends it to the vendor.
      { title: "Purchase Requests", url: "/purchase-requests",   icon: FilePlus2 },
      { title: "Purchase Orders",   url: "/inventory/purchases", icon: ClipboardList },
    ],
  },
  {
    // What we hold. Items — the catalogue every stock row, asset and vehicle
    // names — leads, because the page that defines an item belongs ahead of the
    // pages that consume it. Then the three holdings pages (Stock, Assets,
    // Vehicles), which answer the same question about different things, and the
    // movement log.
    label: "Inventory",
    items: [
      // The whole lifecycle on one page, and the only place that answers
      // "which ones, held by whom, since when".
      { title: "Overview",          url: "/inventory/dashboard", icon: LayoutDashboard },
      { title: "Items",             url: "/inventory/items",     icon: Package },
      // Stock, Assets and Vehicles are three pages, not one. They answer to
      // different people: Stock is what goes out to an operator, Assets is what
      // MP TV owns and keeps, Vehicles is what it drives.
      { title: "Stock",             url: "/inventory/stock",     icon: Boxes },
      { title: "Assets",            url: "/inventory/assets",    icon: HardDrive },
      // A sold unit back with a problem: received, sent to a service centre,
      // back, and where it ends up — with the serial checked at every turn.
      { title: "Returns & Service", url: "/inventory/service",   icon: Wrench },
      // What technicians recorded on their jobs, waiting for whoever looks
      // after the stock to approve it out of inventory (migration 208).
      { title: "Material approvals", url: "/inventory/material-approvals", icon: PackageCheck },
      { title: "Vehicles",          url: "/vehicles",            icon: Car },
    ],
  },
  {
    // Selling to an operator is its own module. The order runs Sales Order →
    // Confirm → Invoice → Close; what is still owed lands on Operator Dues, and
    // the swap register sits alongside.
    label: "Sales",
    items: [
      { title: "Sales Order",   url: "/sales",      icon: IndianRupee },
      // Operators AND direct customers — the page carries a tab for each,
      // so naming it after one of them was half the truth.
      { title: "Dues", url: "/sales/dues", icon: Wallet },
      // The swap register. It sits under Sales rather than Inventory because
      // the money half — cash paid when there was no box to give — lands on the
      // operator's ledger, and that ledger is on the page above this one.
      { title: "Box Adjustments", url: "/sales/replacements", icon: ArrowLeftRight },
    ],
  },
  {
    label: "Billing",
    items: [
      { title: "Recharge", url: "/recharges", icon: IndianRupee },
      { title: "Wallet", url: "/wallet", icon: Wallet },
    ],
  },
  {
    label: "Human Resources",
    items: [
      // Payroll and Advances were removed with migration 149, along with the
      // tables behind them.
      { title: "Employees",  url: "/employees",     icon: UserCog },
      { title: "Attendance", url: "/hr/attendance", icon: CalendarClock },
      // The register the leave endpoints have been filling for a while with
      // nothing to read it. Under HR beside Attendance, because a day off and a
      // day worked are two answers to one question and get asked together.
      { title: "Leave Register", url: "/hr/leave", icon: CalendarDays },
    ],
  },
  {
    label: "Intelligence",
    items: [
      { title: "Reports", url: "/reports", icon: BarChart3 },
    ],
  },
  {
    label: "System",
    items: [
      // One screen for logins and access, not two. User Management creates the
      // login and sets what that person may open; there is no second page to
      // visit and no second place for the answer to live.
      { title: "User Management", url: "/user-management", icon: Radio },
      { title: "Settings",        url: "/settings",        icon: Settings },
    ],
  },
];

/**
 * The §5.2/§5.3 roles (migration 129). Declared here rather than imported from
 * `@/types/mptv/*` because this module is loaded by the shell before any page,
 * and the two lists must be kept in step by hand.
 */
export type StaffRole =
  | "admin"
  | "l1_helpdesk"
  | "l2_technical"
  | "l3_lead"
  | "account_manager"
  | "field_technician";

export const STAFF_ROLE_TITLES: Record<StaffRole, string> = {
  admin:            "Admin",
  l1_helpdesk:      "L1 Help Desk",
  l2_technical:     "L2 Technical",
  l3_lead:          "L3 Lead",
  account_manager:  "Account Manager",
  field_technician: "Field Technician",
};

/**
 * The module key behind each menu item — matches StaffAccess::MODULES on the
 * server, which is what the owner ticks in Access Control.
 *
 * The sidebar is drawn from the caller's granted modules (see
 * `sectionsForRole`), so there is no second copy of the permission rules living
 * in the browser to drift out of step with the server's.
 */
export const MODULE_BY_PATH: Record<string, string> = {
  "/":                  "dashboard",
  "/operators":         "operators",
  "/customers":         "customers",
  "/tickets":           "tickets",
  // The Operations overview and the Work Board are two more ways of reading
  // the ticket queue, and each is its own menu entry — so each is its own
  // grant, shown and hidden per page like everything else in the picker.
  //
  // Neither has an API of its own: both call /admin/tickets, which answers to
  // the Tickets module. So these two keys decide whether the page is SHOWN,
  // and the server caps them at whatever Tickets is (StaffAccess::PAGE_OF) —
  // there is no arrangement of them that opens a ticket to somebody Tickets
  // refuses. What L1 and L2 may each DO once inside is a separate verb rule
  // (StaffAccess::TICKET_ACTIONS), enforced on every call.
  "/operations":        "operations_overview",
  "/tickets/workspace": "tickets_workspace",
  "/hubs":              "hubs",
  // The links BETWEEN hubs. Its own grant since migration 190 — the fibre
  // backbone is read by people who have no business in the hub register, and
  // the reverse. Mapped here because canOpenPath() runs before the route: an
  // unmapped path is denied outright.
  "/trunk-links":       "trunk_links",
  "/products":          "products",
  "/purchase-requests": "purchase_requests",
  // Job material waiting to be approved out of stock — the inventory
  // manager's own grant, not Tickets (migration 208).
  "/inventory/material-approvals": "material_approvals",
  // The supplier master. It had no grant of its own and opened with
  // Purchases; it has one now, because who may see a vendor's terms and
  // credit limit is not the same question as who may raise a request.
  "/vendors":           "vendors",
  // Purchase ORDERS (migration 207): confirming a request, sending it to the
  // vendor, receiving and paying. Its own grant, separate from raising one.
  "/inventory/purchases": "purchase_orders",
  // The catalogue, counted. Same records and same API as Items, so this grant
  // decides whether the Stock page is shown and is capped at Products; the
  // issues it writes (/admin/stock-issues) follow it down.
  "/inventory/stock":     "stock",
  // Returns & Service is its own grant (migration 204 seeds it from Stock).
  "/inventory/service":   "service_returns",
  // The catalogue front door. Governed by Products because that is what it
  // mostly maintains and what /products and /inventory/stock already answer to.
  // It can also create an asset or a vehicle, and the SERVER gates each of
  // those writes on its own module — opening this page grants a form, never
  // the right to save through it.
  "/inventory/items":     "products",
  // Governed by the Machines module, which is the grant every inventory role
  // already holds — the page is the same units under a different name.
  "/inventory/assets":    "machines",
  "/sales":               "sales",
  // Both had to be granted by opening Sales, which meant showing somebody
  // every order to let them chase a balance. Their own grants now.
  "/sales/dues":          "operator_dues",
  "/sales/replacements":  "box_replacements",
  // The Machines list page is gone, but the path still resolves — to a redirect
  // to Assets. It has to stay mapped: canOpenPath() runs before the route does,
  // so an unmapped path is denied and the redirect never happens.
  "/machines":            "machines",
  // Reads across machines, vehicles, stock and purchases through one endpoint
  // of its own, so hiding this page closes its data too rather than only
  // taking it out of the menu. Still capped at Machines, the grant it used to
  // ride on and the thing it mostly summarises.
  "/inventory/dashboard": "inventory_overview",
  "/recharges":         "recharges",
  "/wallet":            "wallet",
  "/vehicles":          "vehicles",
  "/patrols":           "patrols",
  "/employees":         "employees",
  "/hr/attendance":     "hr_attendance",
  // Its own grant. The two are the same people and the same month, but a
  // leave register carries reasons a person gave for being away, and that is
  // not something everybody who checks a punch clock should read.
  "/hr/leave":          "hr_leave",
  "/reports":           "reports",
  "/user-management":   "user_management",
  "/settings":          "settings",
};

/**
 * The fallback answer to "what may this role open" — req.md §5.1.
 *
 * Only used before /admin/me has answered, or if it fails. Once the server has
 * reported this login's granted modules those win, because the owner may have
 * changed them in Access Control since this file was written.
 *
 * The server is what actually enforces any of it; a link hidden here is still a
 * URL anybody can type.
 */
const ROLE_ROUTES: Record<Exclude<StaffRole, "admin">, string[]> = {
  // §5.2 — L1 raises and keeps the masters current. "Inventory in and out
  // marking" is Movements and Stock Issues.
  l1_helpdesk: [
    "/", "/operators", "/customers", "/operations", "/tickets", "/hubs", "/trunk-links", "/patrols",
    "/products", "/inventory/items", "/machines", "/inventory/assets",
  ],
  // Everything L1 reaches plus the field work. The ticket difference is a verb
  // rule enforced server-side, not a missing menu entry — L2 opens the same
  // Tickets page and finds the Raise button absent.
  l2_technical: [
    "/", "/operators", "/customers", "/operations", "/tickets", "/tickets/workspace", "/hubs", "/trunk-links", "/patrols",
    "/products", "/inventory/items", "/machines", "/inventory/assets",
    "/purchase-requests", "/vehicles",
  ],
  l3_lead: [
    "/", "/operators", "/customers", "/operations", "/tickets", "/tickets/workspace",
    "/hubs", "/trunk-links", "/patrols",
    "/products", "/inventory/items", "/machines", "/inventory/assets",
    "/inventory/dashboard", "/inventory/purchases", "/inventory/stock", "/inventory/service",
    "/purchase-requests", "/vehicles",
    "/recharges", "/employees", "/hr/attendance", "/hr/leave", "/reports",
  ],
  // The back office. No tickets, no CRM — money and the things money buys.
  account_manager: [
    "/", "/products", "/inventory/items", "/sales", "/sales/dues", "/sales/replacements",
    "/purchase-requests", "/machines", "/inventory/assets",
    "/inventory/dashboard", "/inventory/purchases", "/inventory/stock", "/inventory/service",
    "/recharges", "/employees",
    "/reports", "/settings", "/vehicles",
  ],
  // A Field Technician no longer reaches this shell at all — App.tsx sends the
  // role to the /tech portal before DashboardLayout renders. Kept because it is
  // the honest answer to "what may this role open", and because deleting it
  // would silently grant everything the day somebody routes them back here.
  field_technician: [
    "/", "/customers", "/tickets", "/hubs", "/trunk-links", "/machines", "/inventory/assets",
    "/purchase-requests", "/hr/attendance",
    "/vehicles",
  ],
};

/**
 * The set of paths this login may open.
 *
 * `modules` is what the server said in /admin/me. When it is present it is the
 * answer — including when it is deliberately narrow, which is why an empty array
 * and a missing one have to mean different things. `null` means "not asked yet",
 * and only then does the hardcoded fallback apply.
 */
function allowedPaths(role: StaffRole | null, modules: string[] | null): Set<string> {
  if (modules) {
    return new Set(
      Object.entries(MODULE_BY_PATH)
        .filter(([, key]) => modules.includes(key))
        .map(([path]) => path),
    );
  }
  return new Set(role && role !== "admin" ? ROLE_ROUTES[role] : Object.keys(MODULE_BY_PATH));
}

/** The sidebar this login gets. Sections left with no items drop out entirely. */
export function sectionsForRole(role: StaffRole | null, modules: string[] | null = null): MenuSection[] {
  if (!modules && (!role || role === "admin")) return sections;
  const allowed = allowedPaths(role, modules);
  return sections
    .map((s) => ({ ...s, items: s.items.filter((i) => allowed.has(i.url)) }))
    .filter((s) => s.items.length > 0);
}

/**
 * May this role open this path? Detail pages inherit their list's permission —
 * /tickets/42 is a ticket page, and the ticket endpoints already decide whether
 * this person may read it.
 */
export function canOpenPath(
  role: StaffRole | null,
  pathname: string,
  modules: string[] | null = null,
): boolean {
  if (!modules && (!role || role === "admin")) return true;
  const path = normalise(pathname);
  // Reached from the header, not from a module — everybody may ask for help.
  if (path === "/contact") return true;
  // Your own login. Not a module the owner grants: everybody signed in has
  // exactly one account, and somebody granted nothing at all still has a
  // password to change. The server agrees — /admin/me is in
  // StaffAccess::ALWAYS_ALLOWED for the same reason.
  if (path === "/profile") return true;
  const allowed = allowedPaths(role, modules);
  return [...allowed].some((url) => path === url || (url !== "/" && path.startsWith(url + "/")));
}

/**
 * The module a path belongs to, and the list page that module lives on.
 *
 * Longest prefix wins, so /inventory/purchases resolves to purchase_requests
 * rather than to whatever shorter path happens to also match. Returns null for
 * a path outside the map — canOpenPath() has already refused those.
 */
export function moduleForPath(pathname: string): { key: string; url: string } | null {
  const path = normalise(pathname);
  let best: { key: string; url: string } | null = null;
  for (const [url, key] of Object.entries(MODULE_BY_PATH)) {
    const hit = path === url || (url !== "/" && path.startsWith(url + "/"));
    if (hit && (!best || url.length > best.url.length)) best = { key, url };
  }
  return best;
}

/**
 * Is this the address of a page whose whole purpose is to change something?
 *
 * Every add and edit in this app is its own page rather than a dialog, and they
 * all end in /new or /edit — /customers/new, /purchase-requests/12/edit. That
 * convention is what lets one guard cover all of them: without it a read-only
 * login could open the create form, fill in twenty fields and only discover on
 * Save that the server was never going to accept it.
 *
 * A detail page is NOT a write path. Reading a record is exactly what `view`
 * is for.
 */
export function isWritePath(pathname: string): boolean {
  const last = normalise(pathname).split("/").pop() ?? "";
  return last === "new" || last === "edit";
}

/**
 * Routes the sidebar has no entry for — detail pages, mostly.
 *
 * The tab strip names every page you open, including ones you can only reach by
 * clicking a row, so these need names too or a detail tab reads as a bare slug.
 */
const EXTRA_ROUTE_TITLES: Record<string, string> = {
  "/contact":         "Contact",
  "/profile":         "My Profile",
  "/user-management": "User Management",
};

const EXTRA_ROUTE_ICONS: Record<string, typeof LayoutDashboard> = {
  "/contact":         Headset,
  "/profile":         UserRound,
  "/user-management": Radio,
};

/** Trailing slashes are the same page; "/" itself is not a trailing slash. */
function normalise(pathname: string): string {
  return pathname !== "/" && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/** Turn a URL slug into something readable, as a last resort. */
function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * What to call a route in the workspace tab strip.
 *
 * The sidebar is the authority wherever it has an entry, so a tab and its menu
 * item can never disagree about a page's name. Everything else falls through to
 * the table above, then to the slug.
 */
export function routeTitle(pathname: string): string {
  const path = normalise(pathname);

  for (const section of sections) {
    for (const item of section.items) {
      if (item.url === path) return item.title;
    }
  }
  if (EXTRA_ROUTE_TITLES[path]) return EXTRA_ROUTE_TITLES[path];

  // Detail pages are named by their record, so two open at once are told apart
  // — "Operator" twice in the strip would be no help at all. The id is all the
  // strip has synchronously; the page corrects the label once it has loaded.
  const detail = path.match(/^\/(operators|customers|tickets|vendors)\/(.+)$/);
  if (detail) {
    const singular = {
      operators: "Operator", customers: "Customer", tickets: "Ticket", vendors: "Vendor",
    }[detail[1]]!;
    return `${singular} ${decodeURIComponent(detail[2])}`;
  }

  // A Returns & Service case (migration 204). The page shows its SRV code.
  const serviceCase = path.match(/^\/inventory\/service\/(\d+)$/);
  if (serviceCase) return `Service case ${serviceCase[1]}`;

  const last = path.split("/").filter(Boolean).pop();
  return last ? titleCaseSlug(last) : "Dashboard";
}

/**
 * The glyph a route wears in the tab strip.
 *
 * Same rule as routeTitle: the sidebar wins wherever it has an entry, so a tab
 * and its menu item can't end up wearing different icons. A detail page borrows
 * its list's icon — a ticket is a ticket whether you are looking at all of them
 * or one. FileText is the fallback; a tab with no icon in a row of tabs with
 * icons reads as broken.
 */
export function routeIcon(pathname: string): MenuItem["icon"] {
  const path = normalise(pathname);

  for (const section of sections) {
    for (const item of section.items) {
      if (item.url === path) return item.icon;
    }
  }
  if (EXTRA_ROUTE_ICONS[path]) return EXTRA_ROUTE_ICONS[path];

  if (/^\/vendors\//.test(path))   return Factory;
  if (/^\/operators\//.test(path)) return Building2;
  if (/^\/customers\//.test(path)) return Users;
  if (/^\/tickets\//.test(path))   return Ticket;

  return FileText;
}

// The three lookups below all take the role so the sidebar can never offer a
// section this person has no items in — landing a Field Technician on an empty
// "CRM" rail reads as a broken app rather than as a permission boundary.

export function findSectionByPath(
  pathname: string,
  role: StaffRole | null = null,
  modules: string[] | null = null,
): MenuSection | null {
  for (const section of sectionsForRole(role, modules)) {
    for (const item of section.items) {
      if (item.url === pathname) return section;
    }
  }
  return null;
}

/**
 * The section to open on, for a login that has not chosen one.
 *
 * ALWAYS returns a section, and that is the point.
 *
 * The signature said `MenuSection` and the body could return `undefined`: a
 * role granted NO modules produces an empty `visible`, and `visible[0]` on an
 * empty array is undefined. An empty array is truthy, so `allowedPaths` takes
 * the "the server told us the modules" branch, filters every path away and
 * hands back an empty set — nothing falls back to the role defaults.
 *
 * TypeScript could not catch it (the return type was simply wrong) and
 * TopNavbar reads `.items[0]` off the result on the next line, so a user whose
 * Access Control ticks had all been cleared did not get an empty sidebar — the
 * entire admin shell threw and rendered nothing at all. Not a corner case
 * either: it is exactly what a half-configured new role looks like.
 */
export function getDefaultSection(
  role: StaffRole | null = null,
  modules: string[] | null = null,
): MenuSection {
  const visible = sectionsForRole(role, modules);
  // CRM for anyone who has it; otherwise whatever their first real section is.
  return visible.find((s) => s.label === "CRM") ?? visible[1] ?? visible[0] ?? EMPTY_SECTION;
}

/**
 * What a login with no modules sees.
 *
 * A real section object with no items, so every caller's `.label` and
 * `.items` are safe. It carries the Dashboard link because "/" is reachable by
 * everyone — an account with nothing granted should land somewhere that
 * explains itself, not on a blank frame.
 */
export const EMPTY_SECTION: MenuSection = {
  label: "Overview",
  items: [{ title: "Dashboard", url: "/", icon: LayoutDashboard }],
};

export const ACTIVE_MODULE_STORAGE_KEY = "erp_active_module_section";

/**
 * Sections renamed during the MP TV build. Anyone whose browser still has an old
 * label in localStorage lands on the right section instead of an empty sidebar.
 */
const LEGACY_SECTION_LABELS: Record<string, string> = {
  Delivery:  "Operations",
  Knowledge: "Operations",
  Finance:   "Billing",
  Growth:    "Intelligence",
  Team:      "Field Team",
  Catalog:   "Inventory",
};

export function resolveStoredSection(
  stored: string,
  role: StaffRole | null = null,
  modules: string[] | null = null,
): MenuSection | undefined {
  const label = LEGACY_SECTION_LABELS[stored] ?? stored;
  return sectionsForRole(role, modules).find((s) => s.label === label);
}
