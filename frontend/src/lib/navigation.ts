import {
  AlertTriangle, ArrowLeftRight, BadgeIndianRupee, BarChart3, BookOpen, Boxes, Building2, CalendarClock, Camera,
  ClipboardList, FilePlus2, FileSpreadsheet, FileText, Gauge, Headset, IndianRupee, LayoutDashboard, List,
  MapPin, MapPinned, MessageSquare, Package, PackageCheck, PackagePlus, PackageSearch, Radio, ReceiptText, Send,
  Settings, Stethoscope, Ticket, Truck, Undo2, Upload, UserCog, UserPlus, UserRound, Users, UserX, Wallet, Wrench,
} from "lucide-react";

/** A page that lives under a menu entry and is reached from the links on top of it. */
export type RelatedPage = { title: string; url: string };
export type MenuItem = {
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  /** Listed in the plan but not built: the page says so and shows no data. */
  notBuilt?: boolean;
  related?: RelatedPage[];
};
export type MenuSection = { label: string; items: MenuItem[] };

/** The modules and pages of docs/VIMALA-VISION-PLAN.md, section 5. */
export const sections: MenuSection[] = [
  {
    label: "Dashboard",
    items: [{ title: "Dashboard", url: "/", icon: LayoutDashboard }],
  },
  {
    label: "Customers",
    items: [
      { title: "Customers",          url: "/customers",          icon: Users },
      { title: "New connections",    url: "/new-connections",    icon: UserPlus, notBuilt: true },
      { title: "Shifting",           url: "/shifting",           icon: ArrowLeftRight, notBuilt: true },
      { title: "Daily upload",       url: "/daily-upload",       icon: Upload, notBuilt: true },
      { title: "Inactive customers", url: "/inactive-customers", icon: UserX, notBuilt: true },
    ],
  },
  {
    label: "Tickets",
    items: [
      { title: "All tickets", url: "/tickets", icon: Ticket, related: [{ title: "Overview", url: "/operations" }] },
      { title: "Work board",  url: "/tickets/workspace", icon: Stethoscope },
      { title: "Recovery",    url: "/recovery", icon: Undo2, notBuilt: true },
      { title: "Areas",       url: "/areas", icon: MapPin },
    ],
  },
  {
    label: "Recharge",
    items: [
      { title: "Due and expired", url: "/due", icon: AlertTriangle, notBuilt: true },
      { title: "Collections",     url: "/recharges", icon: IndianRupee, related: [{ title: "Wallet", url: "/wallet" }] },
      { title: "Cash handover",   url: "/cash-handover", icon: Wallet, notBuilt: true },
      { title: "Plans",           url: "/plans", icon: List, notBuilt: true },
    ],
  },
  {
    label: "Store",
    items: [
      { title: "Items", url: "/inventory/items", icon: Package },
      {
        title: "Stock", url: "/inventory/stock", icon: Boxes,
        related: [
          { title: "Assets", url: "/inventory/assets" },
          { title: "Material approvals", url: "/inventory/material-approvals" },
          { title: "Sales", url: "/sales" },
          { title: "Customer dues", url: "/sales/dues" },
          { title: "Overview", url: "/inventory/dashboard" },
        ],
      },
      { title: "Indents",         url: "/indents", icon: PackagePlus, notBuilt: true },
      { title: "Returns",         url: "/inventory/service", icon: Wrench },
      { title: "Purchase orders", url: "/inventory/purchases", icon: ClipboardList, related: [{ title: "Purchase requests", url: "/purchase-requests" }] },
      { title: "Goods receipt",   url: "/goods-receipt", icon: PackageCheck, notBuilt: true },
      { title: "Suppliers",       url: "/vendors", icon: Truck },
    ],
  },
  {
    label: "Accounts",
    items: [
      { title: "Cash and bank",     url: "/cash-bank", icon: BookOpen, notBuilt: true },
      { title: "Expenses",          url: "/expenses", icon: ReceiptText, notBuilt: true },
      { title: "Other income",      url: "/other-income", icon: FilePlus2, notBuilt: true },
      { title: "Provider share",    url: "/provider-share", icon: Building2, notBuilt: true },
      { title: "Supplier payments", url: "/supplier-payments", icon: BadgeIndianRupee, notBuilt: true },
      { title: "GST",               url: "/gst", icon: FileSpreadsheet, notBuilt: true },
      { title: "Profit & Loss",     url: "/profit-loss", icon: BarChart3, notBuilt: true },
    ],
  },
  {
    label: "Staff",
    items: [
      { title: "Employees",   url: "/employees", icon: UserCog },
      { title: "Attendance",  url: "/hr/attendance", icon: CalendarClock, related: [{ title: "Leave", url: "/hr/leave" }] },
      { title: "Live map",    url: "/live-map", icon: MapPinned, notBuilt: true },
      { title: "Performance", url: "/performance", icon: Gauge, notBuilt: true },
    ],
  },
  {
    label: "Messages",
    items: [
      { title: "Send to area",  url: "/send-message", icon: Send, notBuilt: true },
      { title: "Sent messages", url: "/sent-messages", icon: MessageSquare, notBuilt: true },
    ],
  },
  {
    label: "Reports",
    items: [{ title: "Reports", url: "/reports", icon: BarChart3 }],
  },
  {
    label: "Settings",
    items: [
      { title: "Business",        url: "/settings", icon: Settings },
      { title: "Users and roles", url: "/user-management", icon: Radio },
      { title: "Lists",           url: "/lists", icon: PackageSearch, notBuilt: true },
      { title: "Photo clean-up",  url: "/photo-cleanup", icon: Camera, notBuilt: true },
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
  "/": "dashboard",
  "/customers": "customers",
  "/new-connections": "customers",
  "/shifting": "customers",
  "/daily-upload": "customers",
  "/inactive-customers": "customers",
  "/tickets": "tickets",
  // Two more ways of reading the ticket queue, each with its own grant. The
  // server caps them at whatever Tickets is (StaffAccess::PAGE_OF).
  "/operations": "operations_overview",
  "/tickets/workspace": "tickets_workspace",
  "/recovery": "tickets",
  "/areas": "hubs",
  "/due": "recharges",
  "/recharges": "recharges",
  "/cash-handover": "recharges",
  "/plans": "recharges",
  "/wallet": "wallet",
  "/inventory/items": "products",
  "/products": "products",
  "/inventory/stock": "stock",
  "/inventory/assets": "machines",
  // The old Machines list is a redirect to Assets. It stays mapped because
  // canOpenPath() runs before the route does.
  "/machines": "machines",
  "/inventory/material-approvals": "material_approvals",
  "/inventory/dashboard": "inventory_overview",
  "/inventory/service": "service_returns",
  "/indents": "stock",
  "/goods-receipt": "purchase_orders",
  "/inventory/purchases": "purchase_orders",
  "/purchase-requests": "purchase_requests",
  "/vendors": "vendors",
  "/sales": "sales",
  "/sales/dues": "operator_dues",
  // Money pages that are not built yet: shown to whoever holds the wallet.
  "/cash-bank": "wallet",
  "/expenses": "wallet",
  "/other-income": "wallet",
  "/provider-share": "wallet",
  "/supplier-payments": "wallet",
  "/gst": "wallet",
  "/profit-loss": "wallet",
  "/employees": "employees",
  "/hr/attendance": "hr_attendance",
  "/hr/leave": "hr_leave",
  "/live-map": "hr_attendance",
  "/performance": "hr_attendance",
  "/send-message": "settings",
  "/sent-messages": "settings",
  "/reports": "reports",
  "/user-management": "user_management",
  "/settings": "settings",
  "/lists": "settings",
  "/photo-cleanup": "settings",
};

/**
 * The fallback answer to "what may this role open", used only before
 * /admin/me has answered, or if it fails. The server enforces the real rules.
 */
const TICKET_PAGES = ["/", "/customers", "/operations", "/tickets", "/recovery", "/areas"];
const STORE_PAGES = ["/products", "/inventory/items", "/machines", "/inventory/assets"];

const ROLE_ROUTES: Record<Exclude<StaffRole, "admin">, string[]> = {
  l1_helpdesk: [...TICKET_PAGES, ...STORE_PAGES],
  l2_technical: [...TICKET_PAGES, "/tickets/workspace", ...STORE_PAGES, "/purchase-requests"],
  l3_lead: [
    ...TICKET_PAGES, "/tickets/workspace", ...STORE_PAGES, "/inventory/dashboard", "/inventory/purchases",
    "/inventory/stock", "/inventory/service", "/purchase-requests", "/recharges", "/employees",
    "/hr/attendance", "/hr/leave", "/reports",
  ],
  account_manager: [
    "/", ...STORE_PAGES, "/sales", "/sales/dues", "/purchase-requests", "/inventory/dashboard", "/inventory/purchases",
    "/inventory/stock", "/inventory/service", "/recharges", "/employees", "/reports", "/settings",
  ],
  // Technicians get the phone app (/tech), not this shell.
  field_technician: [
    "/", "/customers", "/tickets", "/areas", "/machines", "/inventory/assets", "/purchase-requests", "/hr/attendance",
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
    .map((s) => ({
      ...s,
      items: s.items.flatMap((item) => {
        const related = item.related?.filter((r) => allowed.has(r.url));
        if (allowed.has(item.url)) return [{ ...item, related }];
        // Somebody granted only a page under this entry still needs a way to it.
        const first = related?.[0];
        return first ? [{ ...item, title: first.title, url: first.url, related }] : [];
      }),
    }))
    .filter((s) => s.items.length > 0);
}

/** How long a match the menu entry is for this path: 0 is no match. */
function matchLength(item: MenuItem, path: string): number {
  const urls = [item.url, ...(item.related ?? []).map((r) => r.url)];
  return Math.max(0, ...urls.map((url) => (path === url || (url !== "/" && path.startsWith(url + "/")) ? url.length : 0)));
}

/** The menu entry a path belongs to. Longest match wins. */
export function activeItemUrl(pathname: string, items: MenuItem[]): string | null {
  const path = normalise(pathname);
  let best: MenuItem | null = null;
  for (const item of items) {
    if (matchLength(item, path) > (best ? matchLength(best, path) : 0)) best = item;
  }
  return best?.url ?? null;
}

/** The links shown on top of a list page that has pages under it. Empty elsewhere. */
export function relatedPages(
  pathname: string,
  role: StaffRole | null = null,
  modules: string[] | null = null,
): RelatedPage[] {
  const path = normalise(pathname);
  for (const section of sectionsForRole(role, modules)) {
    for (const item of section.items) {
      if (!item.related?.length) continue;
      const pages = [{ title: item.title, url: item.url }, ...item.related.filter((r) => r.url !== item.url)];
      if (pages.length > 1 && pages.some((p) => p.url === path)) return pages;
    }
  }
  return [];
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
  "/contact": "Contact",
  "/profile": "My profile",
};

const EXTRA_ROUTE_ICONS: Record<string, typeof LayoutDashboard> = {
  "/contact": Headset,
  "/profile": UserRound,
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
      const related = item.related?.find((r) => r.url === path);
      if (related) return related.title;
    }
  }
  if (EXTRA_ROUTE_TITLES[path]) return EXTRA_ROUTE_TITLES[path];

  // Detail pages are named by their record, so two open at once are told apart.
  const detail = path.match(/^\/(customers|tickets|vendors|areas)\/(.+)$/);
  if (detail) {
    const singular = { customers: "Customer", tickets: "Ticket", vendors: "Supplier", areas: "Area" }[detail[1]]!;
    return `${singular} ${decodeURIComponent(detail[2])}`;
  }

  const serviceCase = path.match(/^\/inventory\/service\/(\d+)$/);
  if (serviceCase) return `Return ${serviceCase[1]}`;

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

  for (const section of sections) {
    const url = activeItemUrl(path, section.items);
    const item = section.items.find((i) => i.url === url);
    if (item && url !== "/") return item.icon;
  }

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
  const path = normalise(pathname);
  let best: MenuSection | null = null;
  let length = 0;
  for (const section of sectionsForRole(role, modules)) {
    for (const item of section.items) {
      const n = matchLength(item, path);
      if (n > length) { best = section; length = n; }
    }
  }
  return best;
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
  // Customers for anyone who has it; otherwise their first real section.
  return visible.find((s) => s.label === "Customers") ?? visible.find((s) => s.label !== "Dashboard") ?? visible[0] ?? EMPTY_SECTION;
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
  label: "Dashboard",
  items: [{ title: "Dashboard", url: "/", icon: LayoutDashboard }],
};

export const ACTIVE_MODULE_STORAGE_KEY = "erp_active_module_section";

export function resolveStoredSection(
  stored: string,
  role: StaffRole | null = null,
  modules: string[] | null = null,
): MenuSection | undefined {
  return sectionsForRole(role, modules).find((s) => s.label === stored);
}
