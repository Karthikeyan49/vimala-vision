import {
  AlertTriangle, ArrowLeftRight, BadgeIndianRupee, BarChart3, BookOpen, Boxes, Building2, CalendarClock, CalendarDays, Camera,
  ClipboardCheck, ClipboardList, FilePlus2, FileSpreadsheet, FileText, Gauge, HandCoins, Headset, IndianRupee, LayoutDashboard, List,
  MapPin, MapPinned, MessageSquare, Package, PackageCheck, PackagePlus, ReceiptText, Router, Send,
  Settings, ShieldCheck, ShoppingCart, SquareKanban, Tags, Ticket, Truck, Undo2, Upload, UserCog, UserPlus, UserRound, Users, UserX, Wallet, Wrench,
} from "lucide-react";

/** A page that lives under a menu entry and is reached from the links on top of it. */
export type RelatedPage = { title: string; url: string; module: string; icon?: typeof LayoutDashboard };
export type MenuItem = {
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  /** The permission behind the page. The server checks the same one: PATH_MAP in backend/helpers/StaffAccess.php. */
  module: string;
  /** Listed in the plan but not built: the page says so and shows no data. */
  notBuilt?: boolean;
  related?: RelatedPage[];
};
export type MenuSection = { label: string; items: MenuItem[] };

/** The modules and pages of docs/VIMALA-VISION-PLAN.md, section 5. */
export const sections: MenuSection[] = [
  { label: "Dashboard", items: [{ title: "Dashboard", url: "/", icon: LayoutDashboard, module: "dashboard" }] },
  {
    label: "Customers",
    items: [
      { title: "Customers", url: "/customers", icon: Users, module: "customers" },
      { title: "New connections", url: "/new-connections", icon: UserPlus, module: "new_connections", notBuilt: true },
      { title: "Shifting", url: "/shifting", icon: ArrowLeftRight, module: "shifting", notBuilt: true },
      { title: "Daily upload", url: "/daily-upload", icon: Upload, module: "daily_upload", notBuilt: true },
      { title: "Inactive customers", url: "/inactive-customers", icon: UserX, module: "inactive_customers" },
    ],
  },
  {
    label: "Tickets",
    items: [
      { title: "All tickets", url: "/tickets", icon: Ticket, module: "tickets" },
      { title: "Work board", url: "/work-board", icon: SquareKanban, module: "tickets_workspace" },
      { title: "Recovery", url: "/recovery", icon: Undo2, module: "recovery", notBuilt: true },
      { title: "Areas", url: "/areas", icon: MapPin, module: "hubs" },
    ],
  },
  {
    label: "Recharge",
    items: [
      { title: "Due and expired", url: "/due", icon: AlertTriangle, module: "recharge_due", notBuilt: true },
      { title: "Collections", url: "/collections", icon: IndianRupee, module: "collections", notBuilt: true },
      { title: "Cash handover", url: "/cash-handover", icon: Wallet, module: "cash_handover", notBuilt: true },
      { title: "Plans", url: "/plans", icon: List, module: "plans" },
    ],
  },
  {
    label: "Store",
    items: [
      { title: "Items", url: "/inventory/items", icon: Package, module: "products" },
      {
        title: "Stock", url: "/inventory/stock", icon: Boxes, module: "stock",
        related: [
          { title: "Assets", url: "/inventory/assets", module: "machines", icon: Router },
          { title: "Material approvals", url: "/inventory/material-approvals", module: "material_approvals", icon: ClipboardCheck },
          { title: "Sales", url: "/sales", module: "sales", icon: ShoppingCart },
          { title: "Customer dues", url: "/sales/dues", module: "operator_dues", icon: HandCoins },
          { title: "Overview", url: "/inventory/dashboard", module: "inventory_overview", icon: BarChart3 },
        ],
      },
      { title: "Indents", url: "/indents", icon: PackagePlus, module: "indents", notBuilt: true },
      { title: "Returns", url: "/returns", icon: Wrench, module: "returns", notBuilt: true },
      { title: "Purchase orders", url: "/inventory/purchases", icon: ClipboardList, module: "purchase_orders", related: [{ title: "Purchase requests", url: "/purchase-requests", module: "purchase_requests" }] },
      { title: "Goods receipt", url: "/goods-receipt", icon: PackageCheck, module: "goods_receipt", notBuilt: true },
      { title: "Suppliers", url: "/vendors", icon: Truck, module: "vendors" },
    ],
  },
  {
    label: "Accounts",
    items: [
      { title: "Cash and bank", url: "/cash-bank", icon: BookOpen, module: "cash_bank", notBuilt: true },
      { title: "Expenses", url: "/expenses", icon: ReceiptText, module: "expenses", notBuilt: true },
      { title: "Other income", url: "/other-income", icon: FilePlus2, module: "other_income", notBuilt: true },
      { title: "Provider share", url: "/provider-share", icon: Building2, module: "provider_share", notBuilt: true },
      { title: "Supplier payments", url: "/supplier-payments", icon: BadgeIndianRupee, module: "supplier_payments", notBuilt: true },
      { title: "GST", url: "/gst", icon: FileSpreadsheet, module: "gst", notBuilt: true },
      { title: "Profit & Loss", url: "/profit-loss", icon: BarChart3, module: "profit_loss", notBuilt: true },
    ],
  },
  {
    label: "Staff",
    items: [
      { title: "Employees", url: "/employees", icon: UserCog, module: "employees" },
      { title: "Attendance", url: "/hr/attendance", icon: CalendarClock, module: "hr_attendance", related: [{ title: "Leave", url: "/hr/leave", module: "hr_leave", icon: CalendarDays }] },
      { title: "Live map", url: "/live-map", icon: MapPinned, module: "live_map", notBuilt: true },
      { title: "Performance", url: "/performance", icon: Gauge, module: "performance", notBuilt: true },
    ],
  },
  {
    label: "Messages",
    items: [
      { title: "Send to area", url: "/send-message", icon: Send, module: "messages", notBuilt: true },
      { title: "Sent messages", url: "/sent-messages", icon: MessageSquare, module: "messages", notBuilt: true },
    ],
  },
  { label: "Reports", items: [{ title: "Reports", url: "/reports", icon: BarChart3, module: "reports" }] },
  {
    label: "Settings",
    items: [
      { title: "Business", url: "/settings", icon: Settings, module: "settings" },
      { title: "Users and roles", url: "/user-management", icon: ShieldCheck, module: "user_management" },
      { title: "Lists", url: "/lists", icon: Tags, module: "lists" },
      { title: "Photo clean-up", url: "/photo-cleanup", icon: Camera, module: "photo_cleanup", notBuilt: true },
    ],
  },
];

/** The five roles of the plan. An owner may add more in Users and roles; those carry their own names. */
export type StaffRole = "admin" | "office" | "store" | "accounts" | "field_technician" | (string & {});

export const STAFF_ROLE_TITLES: Record<string, string> = {
  admin: "Owner",
  office: "Office staff",
  store: "Store",
  accounts: "Accounts",
  field_technician: "Technician",
};

/** Page address → permission. Record pages belong to their list. */
const MODULE_BY_PATH: Record<string, string> = Object.fromEntries([
  ...sections.flatMap((s) => s.items.flatMap((i) => [[i.url, i.module], ...(i.related ?? []).map((r) => [r.url, r.module])])),
  ["/machines", "machines"],
]);

/** Everybody signed in has these: their own login, and help. */
const FOR_EVERYONE = new Set(["/contact", "/profile"]);

/** The owner sees everything; anybody else sees what the server says they may open. Not known yet: nothing. */
const mayOpen = (role: StaffRole | null, module: string, modules: string[] | null) =>
  modules ? modules.includes(module) : !role || role === "admin";

/** The sidebar this login gets. Sections left with no items drop out entirely. */
export function sectionsForRole(role: StaffRole | null, modules: string[] | null = null): MenuSection[] {
  return sections
    .map((s) => ({
      ...s,
      items: s.items.flatMap((item) => {
        const related = item.related?.filter((r) => mayOpen(role, r.module, modules));
        if (mayOpen(role, item.module, modules)) return [{ ...item, related }];
        // Somebody granted only a page under this entry still needs a way to it.
        const first = related?.[0];
        return first ? [{ ...item, title: first.title, url: first.url, module: first.module, icon: first.icon ?? item.icon, related }] : [];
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
  for (const item of items) if (matchLength(item, path) > (best ? matchLength(best, path) : 0)) best = item;
  return best?.url ?? null;
}

/** The links shown on top of a list page that has pages under it. Empty elsewhere. */
export function relatedPages(pathname: string, role: StaffRole | null = null, modules: string[] | null = null): RelatedPage[] {
  const path = normalise(pathname);
  for (const section of sectionsForRole(role, modules)) {
    for (const item of section.items) {
      if (!item.related?.length) continue;
      const pages = [{ title: item.title, url: item.url, module: item.module }, ...item.related.filter((r) => r.url !== item.url)];
      if (pages.length > 1 && pages.some((p) => p.url === path)) return pages;
    }
  }
  return [];
}

/** The permission of a page, with the list it belongs to. */
export function moduleForPath(pathname: string): { key: string; url: string } | null {
  const path = normalise(pathname);
  let best: { key: string; url: string } | null = null;
  for (const [url, key] of Object.entries(MODULE_BY_PATH)) {
    const hit = path === url || (url !== "/" && path.startsWith(url + "/"));
    if (hit && (!best || url.length > best.url.length)) best = { key, url };
  }
  return best;
}

/** Only for showing a page or not: the server checks every request itself. */
export function canOpenPath(role: StaffRole | null, pathname: string, modules: string[] | null = null): boolean {
  const path = normalise(pathname);
  if (FOR_EVERYONE.has(path)) return true;
  if (!modules && (!role || role === "admin")) return true;
  const at = moduleForPath(path);
  return !!at && mayOpen(role, at.key, modules);
}

/** An add or edit page: closed to somebody who may only look. */
export function isWritePath(pathname: string): boolean {
  const last = normalise(pathname).split("/").pop() ?? "";
  return last === "new" || last === "edit";
}

const EXTRA_ROUTE_TITLES: Record<string, string> = { "/contact": "Contact", "/profile": "My profile" };
const EXTRA_ROUTE_ICONS: Record<string, typeof LayoutDashboard> = { "/contact": Headset, "/profile": UserRound };

/** Trailing slashes are the same page; "/" itself is not a trailing slash. */
function normalise(pathname: string): string {
  return pathname !== "/" && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/** What one record of a list is called, for its tab until the record's own name is known. */
const SINGULAR: Record<string, string> = {
  "/customers": "Customer", "/new-connections": "New connection", "/shifting": "Shifting", "/daily-upload": "Upload", "/tickets": "Ticket", "/recovery": "Recovery", "/areas": "Area", "/collections": "Bill",
  "/cash-handover": "Handover", "/plans": "Plan", "/inventory/items": "Item", "/inventory/stock": "Stock", "/inventory/assets": "Asset", "/machines": "Asset", "/sales": "Sale", "/sales/dues": "Customer dues",
  "/indents": "Indent", "/returns": "Return", "/inventory/purchases": "Purchase order", "/purchase-requests": "Purchase request", "/goods-receipt": "Goods receipt", "/vendors": "Supplier",
  "/expenses": "Expense", "/other-income": "Other income", "/employees": "Employee", "/live-map": "Route", "/performance": "Performance", "/hr/attendance": "Attendance",
};

/** The name of a page for its tab. A record page sets its own name when it has loaded (setTabTitle). */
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
  const parent = Object.keys(SINGULAR).filter((u) => path.startsWith(u + "/")).sort((a, b) => b.length - a.length)[0];
  if (!parent) return "Page";
  const last = path.split("/").pop();
  return last === "new" ? `New ${SINGULAR[parent].toLowerCase()}` : last === "edit" ? `Edit ${SINGULAR[parent].toLowerCase()}` : SINGULAR[parent];
}

/** The icon of a page, or of the list a record belongs to. */
export function routeIcon(pathname: string): MenuItem["icon"] {
  const path = normalise(pathname);
  if (EXTRA_ROUTE_ICONS[path]) return EXTRA_ROUTE_ICONS[path];
  let best: MenuItem["icon"] = FileText;
  let length = 0;
  for (const item of sections.flatMap((s) => s.items)) {
    for (const p of [item, ...(item.related ?? [])]) {
      if ((path === p.url || (p.url !== "/" && path.startsWith(p.url + "/"))) && p.url.length > length) { best = p.icon ?? item.icon; length = p.url.length; }
    }
  }
  return best;
}

export function findSectionByPath(pathname: string, role: StaffRole | null = null, modules: string[] | null = null): MenuSection | null {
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

/** For a login with nothing to open: the dashboard entry alone. */
export const EMPTY_SECTION: MenuSection = sections[0];

/** Customers for anyone who has it; otherwise their first real section. */
export function getDefaultSection(role: StaffRole | null = null, modules: string[] | null = null): MenuSection {
  const visible = sectionsForRole(role, modules);
  return visible.find((s) => s.label === "Customers") ?? visible.find((s) => s.label !== "Dashboard") ?? visible[0] ?? EMPTY_SECTION;
}

export const ACTIVE_MODULE_STORAGE_KEY = "erp_active_module_section";

export function resolveStoredSection(stored: string, role: StaffRole | null = null, modules: string[] | null = null): MenuSection | undefined {
  return sectionsForRole(role, modules).find((s) => s.label === stored);
}
