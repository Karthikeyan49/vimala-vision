import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
  Route,
  Ruler,
  Shapes,
  Sigma,
  ListChecks,
  MessageSquareText,
  Barcode,
  Bot,
  BrainCircuit,
  Building2,
  CalendarRange,
  ClipboardCheck,
  Cylinder,
  HandCoins,
  Lightbulb,
  MapPinned,
  Package,
  Scissors,
  Settings2,
  Tent,
  Users,
  UsersRound,
  Handshake,
  BadgeIndianRupee,
  BarChart3,
  Boxes,
  ClipboardList,
  Factory,
  FileText,
  GraduationCap,
  Layers,
  MapPin,
  PackageCheck,
  PlugZap,
  Receipt,
  ShoppingCart,
  Store,
  Tags,
  TrendingDown,
  Truck,
  UserCog,
  Briefcase,
  Scale,
  Undo2,
  ScanLine,
  Coins,
  PackagePlus,
  Calculator,
  Workflow,
  ScrollText,
  CircleUserRound,
  Clock,
  Ticket,
  Target,
  Gauge,
  ReceiptText,
  BookOpen,
  Wallet,
  Landmark,
  BadgePercent,
  FileOutput,
  CalendarCheck,
  CalendarDays,
  IndianRupee,
  Building,
  ShieldCheck,
  Inbox,
  DatabaseBackup,
  Megaphone,
  ListTodo,
} from "lucide-react";
import { hasPermission, type PermissionKey, type PermissionRequirement } from "@/lib/permissions";

/**
 * The modules and their screens — the Simplified Standard UI Blueprint V3
 * (page 03 "Quick index"). One page owns each workflow; receiving, issuing,
 * returns and approvals open as dialogs or drawers on that page, never as
 * pages of their own.
 *
 * Master data sits in the module that owns it, as SAP, Odoo and ERPNext do:
 * items and locations in Inventory, schools in Schools, customers, students,
 * prices and sets in Sales, suppliers in Purchase, staff in Teams. The record
 * itself is still one shared row (one item, one party). Settings → Setup
 * Checklist lists them all in go-live order. The blueprint codes (MD-01 …)
 * are kept so the screens still trace to the blueprint.
 *
 * Every module is a `pages` hub (chennis-raymondshop ADR-19): its screens are
 * the sidebar entries under the module's heading, in the order the work
 * happens. backend/ai/screens.json describes the same screens for the AI
 * assistant; `node scripts/ai-sync.mjs` checks the two agree.
 */
export type HubKey = "purchase" | "inventory" | "production" | "schools" | "sales" | "accounts" | "teams" | "intelligence" | "settings";

export interface HubTab {
  /** Blueprint screen code (MD-01 …). */
  code: string;
  title: string;
  url: string;
  icon: LucideIcon;
  /** Who sees it. The route in src/routes allows exactly this. */
  permission?: PermissionRequirement;
  description?: string;
  /** Other addresses that light this entry. */
  also?: string[];
}

export interface Hub {
  key: HubKey;
  title: string;
  /** The one-line purpose shown in the module pop-up (blueprint page 02). */
  tagline: string;
  tabs: HubTab[];
  paths?: string[];
  hiddenFor?: PermissionKey;
  pages?: boolean;
}

export const HUBS: Record<HubKey, Hub> = {
  purchase: {
    key: "purchase",
    pages: true,
    title: "Purchase",
    tagline: "order → receive → stock",
    tabs: [
      { code: "PU-06", title: "Suppliers", url: "/purchase/vendors", icon: Briefcase, permission: ["purchase.view", "contacts.manage"], description: "Suppliers and job workers: KYC, payables, open orders, rates and delivery performance" },
      { code: "PU-03", title: "Requisitions", url: "/purchase/requisitions", icon: ClipboardList, permission: ["purchase.view", "purchase.requisition"], description: "Shops, warehouse and units ask for items; approved requests become POs or transfers" },
      { code: "PU-04", title: "RFQs & Quotes", url: "/purchase/rfqs", icon: Scale, permission: "purchase.view", description: "Ask several suppliers for rates, compare them side by side, award the PO" },
      { code: "PU-01", title: "Purchase Orders", url: "/purchase/orders", icon: ShoppingCart, permission: "purchase.view", description: "Order fabric and stock with 60-day lead-time visibility" },
      { code: "PU-02", title: "Goods Receipts", url: "/purchase/receipts", icon: PackageCheck, permission: "purchase.view", description: "Receive against a PO, record roll / lot metres, QC and supplier returns" },
      { code: "PU-05", title: "Purchase Returns", url: "/purchase/returns", icon: Undo2, permission: "purchase.view", description: "Send goods back to the supplier and raise debit notes against their bills" },
    ],
  },
  inventory: {
    key: "inventory",
    pages: true,
    title: "Inventory",
    tagline: "one ledger, every location",
    tabs: [
      { code: "IN-01", title: "Stock Overview", url: "/inventory/stock", icon: Layers, permission: ["stock.view", "replenish.view", "cutting.view"], description: "One live ledger for fabric (by fabric or roll), uniforms, cut kits and low-stock replenishment by location", also: ["/inventory/replenishment", "/inventory/rolls"] },
      { code: "MD-01", title: "Items & Variants", url: "/inventory/items", icon: Boxes, permission: ["masters.view", "stock.view", "purchase.view", "sales.view"], description: "One catalog for fabrics (metres), uniforms (pieces) and cut-piece kits (sets)" },
      { code: "IN-02", title: "Stock Transfers", url: "/inventory/transfers", icon: ArrowLeftRight, permission: ["stock.view", "stock.transfer", "stock.receive"], description: "Warehouse to shop, stall or unit — request, dispatch, receive" },
      { code: "IN-06", title: "Stock Count", url: "/inventory/counts", icon: ScanLine, permission: ["stock.count", "stock.adjust"], description: "Stock-take by location (plus one-time opening stock): scan or type counts, review the difference, post it", also: ["/inventory/opening"] },
      { code: "IN-05", title: "Barcode Labels", url: "/inventory/labels", icon: Barcode, permission: "labels.print", description: "Give every garment, set and roll a barcode and print labels" },
      { code: "IN-07", title: "Stock Valuation", url: "/inventory/valuation", icon: Coins, permission: "stock.valuation", description: "Stock value at moving average cost by location, type and SKU" },
      { code: "MD-04", title: "Locations", url: "/inventory/locations", icon: MapPin, permission: ["masters.view", "users.manage"], description: "Karur warehouse, shops, production units and temporary school stalls" },
    ],
  },
  production: {
    key: "production",
    pages: true,
    title: "Manufacturing",
    tagline: "plan → issue → track → receive",
    tabs: [
      { code: "PR-10", title: "Overview", url: "/production/overview", icon: Gauge, permission: ["production.view", "production.plan", "production.approve", "cutting.view", "costing.view"], description: "What to do now: approval, material, release, issues, units, receipts, yield and pending challans" },
      { code: "PR-09", title: "School Job Cards", url: "/production/plans", icon: ListChecks, permission: ["production.view", "production.plan"], description: "Strength + last season's sales + formulas → quota → approval → stock → fabric → purchase → work cards in stages" },
      { code: "PR-02", title: "Work Cards", url: "/production/work-orders", icon: Factory, permission: "production.view", description: "Work cards and Job-Work Challans: issue, stages, ageing, receipts, charges and reconciliation", also: ["/production/challans"] },
      { code: "PR-03", title: "Cutting", url: "/production/cutting", icon: Scissors, permission: "cutting.view", description: "How many sets a roll gives with the least waste, then cut: pieces in, fabric out, waste recorded" },
      { code: "PR-05", title: "Material Planning", url: "/production/mrp", icon: Workflow, permission: "production.plan", description: "Orders and agreement plans → pieces to make → fabric and trims short → requisitions" },
      { code: "PR-11", title: "Setup", url: "/production/setup", icon: Settings2, permission: ["production.view", "cutting.view", "production.plan", "costing.view"], description: "Cutting Standards, Patterns and Costing together", also: ["/production/bom", "/production/patterns", "/production/costing"] },
    ],
  },
  schools: {
    key: "schools",
    pages: true,
    title: "Schools",
    tagline: "agreements, stalls and the school view",
    tabs: [
      { code: "SC-01", title: "School 360", url: "/schools", icon: Building2, permission: "schools.view", description: "Pick a school: agreement, orders, work cards, stock, deliveries, stall sales and advances" },
      { code: "MD-02", title: "Schools & Sizes", url: "/schools/setup", icon: GraduationCap, permission: ["masters.view", "sales.view"], description: "School-wise uniforms, season and size-chart variations together" },
      { code: "SC-02", title: "Agreements", url: "/schools/agreements", icon: Handshake, permission: "schools.view", description: "3-month to 5-year school agreements: items, agreed rates and expected strength" },
      { code: "SC-04", title: "Student Strength", url: "/schools/strength", icon: UsersRound, permission: ["schools.view", "production.plan"], description: "Students per class, boys and girls, each season; last seasons' sales imported from before this system" },
      { code: "SC-03", title: "Stalls & Live Counters", url: "/schools/stalls", icon: Tent, permission: ["stalls.manage", "schools.view"], description: "Open a stall, see sent / sold / cut / returned live, close it back to the warehouse" },
    ],
  },
  sales: {
    key: "sales",
    pages: true,
    title: "Sales",
    tagline: "orders and fast POS",
    tabs: [
      { code: "SL-01", title: "Sales Orders", url: "/sales/orders", icon: FileText, permission: "sales.view", description: "One order queue for school wholesale, hospital B2B, online B2C and bulk — plus live order tracking and backorders", also: ["/sales/tracking"] },
      { code: "SL-05", title: "Customers", url: "/sales/customers", icon: CircleUserRound, permission: ["sales.view", "accounts.view", "students.view"], description: "Institutions and businesses (outstanding, credit limit, orders, statements) plus students, staff and regular buyers", also: ["/sales/students"] },
      { code: "SL-02", title: "Retail Bill", url: "/sales/pos", icon: Store, permission: "pos.use", description: "Fast billing for Karur / Namakkal shops and school stalls, including offline" },
      { code: "SL-07", title: "Counter & Cash", url: "/sales/shifts", icon: Clock, permission: ["pos.use", "settlements.close", "settlements.approve", "vouchers.manage", "students.view", "advances.collect", "refunds.approve"], description: "Counter shifts, cash in / out, credit vouchers and student advances & refunds", also: ["/sales/vouchers", "/sales/advances"] },
      { code: "SL-03", title: "Dispatch & Collections", url: "/sales/dispatch", icon: Truck, permission: ["sales.view", "sales.dispatch", "pos.use"], description: "Pack, deliver straight to schools, receipt checks, returns and the counter collection desk with dhobi marking", also: ["/sales/collections"] },
      { code: "MD-05", title: "Pricing", url: "/sales/prices", icon: Tags, permission: ["prices.view", "prices.manage", "offers.manage", "masters.view"], description: "Price rules, counter offers and sets & packages in one pricing home", also: ["/sales/offers", "/sales/sets"] },
      { code: "SL-06", title: "Sales Targets", url: "/sales/targets", icon: Target, permission: ["sales.view", "targets.manage"], description: "Monthly targets per salesperson, school and channel, with achievement" },
      { code: "SL-09", title: "Measurements", url: "/sales/measurements", icon: Ruler, permission: "measurements.view", description: "Trial and final sizes, alterations and custom measurements per person; summaries by class, size and fit; into an order" },
    ],
  },
  accounts: {
    key: "accounts",
    pages: true,
    title: "Accounts & Reports",
    tagline: "one ledger and clear reports",
    paths: ["/reports"],
    tabs: [
      { code: "AC-04", title: "Finance Summary", url: "/accounts/summary", icon: Gauge, permission: "accounts.view", description: "Receivables, payables, cash and bank, sales and collections at a glance" },
      { code: "AC-01", title: "Invoices & Supplier Bills", url: "/accounts/invoices", icon: Receipt, permission: "accounts.view", description: "Sales invoices from completed sales; supplier bills matched to receipts" },
      { code: "AC-08", title: "Credit & Debit Notes", url: "/accounts/notes", icon: ReceiptText, permission: "accounts.view", description: "Customer credit and debit notes, supplier debit notes, write-offs" },
      { code: "AC-02", title: "Payments & Outstanding", url: "/accounts/payments", icon: BadgeIndianRupee, permission: ["accounts.view", "settlements.close"], description: "Collections, supplier dues and shop / stall cash and UPI settlement" },
      { code: "AC-05", title: "Statements", url: "/accounts/statements", icon: BookOpen, permission: "accounts.view", description: "Statement of account for any customer or supplier, with opening balance and ageing" },
      { code: "AC-06", title: "Expenses", url: "/accounts/expenses", icon: Wallet, permission: ["expenses.record", "accounts.view"], description: "Shop and office expenses by category, paid from cash or bank, with bills" },
      { code: "AC-07", title: "Cash & Bank", url: "/accounts/cash-bank", icon: Landmark, permission: ["banking.manage", "accounts.view"], description: "Cash and bank books, deposits and withdrawals, cheques and reconciliation" },
      { code: "AC-09", title: "GST Returns", url: "/accounts/gst", icon: BadgePercent, permission: "gst.view", description: "GSTR-1, GSTR-3B and HSN summary for the month, ready for the offline tool" },
      { code: "AC-10", title: "Tally Export", url: "/accounts/tally", icon: FileOutput, permission: "accounts.export", description: "Sales, purchase, receipt, payment and expense vouchers as a Tally import file" },
      { code: "AC-03", title: "Reports Hub", url: "/reports", icon: BarChart3, permission: ["reports.view", "reports.financial"], description: "Sales, stock, production and accounts reports with shared filters" },
    ],
  },
  teams: {
    key: "teams",
    pages: true,
    title: "Teams",
    tagline: "checklists, field work and design",
    tabs: [
      { code: "TM-01", title: "Daily Checklists", url: "/teams/checklists", icon: ClipboardCheck, permission: ["checklists.manage", "checklists.verify"], description: "Opening / closing tasks assigned to staff, ticked in the Staff app, verified by a supervisor" },
      { code: "TM-02", title: "Field Marketing", url: "/teams/field", icon: MapPinned, permission: ["leads.view", "field.log"], description: "Agents' trips (km), client visits with GPS, and the day's route" },
      { code: "TM-03", title: "Leads & Quotations", url: "/teams/leads", icon: CalendarRange, permission: "leads.view", description: "Schools, hospitals and hostels from first contact to quotation and order" },
      { code: "TM-04", title: "Product Development", url: "/teams/product-dev", icon: Lightbulb, permission: "productdev.view", description: "Design / e-commerce: sample making, cataloguing and bulk inquiries" },
      { code: "TM-10", title: "Sample Kits & Stock", url: "/teams/sample-kits", icon: PackagePlus, permission: "samples.view", description: "Sample room stock, kit readiness checklists, issue/return, school-kept pieces and write-offs" },
      { code: "TM-11", title: "Campaigns & Consent", url: "/teams/campaigns", icon: Megaphone, permission: ["campaigns.view", "campaigns.manage", "campaigns.approve"], description: "D12 marketing opt-in / service opt-out preferences and segmented WhatsApp & SMS campaigns" },
      { code: "MD-08", title: "Staff", url: "/teams/staff", icon: Users, permission: "staff.manage", description: "Salespeople (commission) and shop staff who get daily checklists" },
      { code: "TM-05", title: "Attendance", url: "/teams/attendance", icon: CalendarCheck, permission: ["attendance.manage", "payroll.view"], description: "Check-ins from the Staff app, the monthly register, holidays and weekly off" },
      { code: "TM-06", title: "Leave", url: "/teams/leave", icon: CalendarDays, permission: ["leave.approve", "attendance.manage"], description: "Leave requests, approvals and balances by type" },
      { code: "TM-07", title: "Payroll", url: "/teams/payroll", icon: IndianRupee, permission: "payroll.view", description: "Monthly salary from attendance, commission and advances; salary slips" },
      { code: "TM-08", title: "My Work & Tasks", url: "/teams/tasks", icon: ListChecks, permission: ["tasks.do", "tasks.manage"], description: "My checklists and assigned tasks, team task board, recurring jobs and work requests" },
      { code: "TM-09", title: "Head Reports & Meetings", url: "/teams/reports", icon: FileText, permission: ["tasks.do", "tasks.manage"], description: "Department head reports with live ERP numbers and meeting decisions and actions" },
    ],
  },
  intelligence: {
    key: "intelligence",
    pages: true,
    title: "Intelligence",
    tagline: "ask the business, get insights",
    tabs: [
      { code: "AI-01", title: "AI Chat", url: "/intelligence/chat", icon: Bot, permission: "ai.use", description: "Ask about stock, sales, schools and work cards; answers with figures, charts and links" },
      { code: "AI-02", title: "Insights", url: "/intelligence/insights", icon: BrainCircuit, permission: ["ai.use", "reports.view"], description: "What needs attention today, written from the live figures" },
      { code: "AI-03", title: "AI Settings", url: "/intelligence/settings", icon: Settings2, permission: "ai.manage", description: "AI providers and keys (Gemini, OpenAI, Claude, Groq), stored encrypted" },
    ],
  },
  settings: {
    key: "settings",
    pages: true,
    title: "Settings",
    tagline: "access and integrations",
    tabs: [
      { code: "ST-04", title: "Business Profile", url: "/settings/business", icon: Building, permission: "settings.manage", description: "Legal name, GSTIN, state, bank, logo and invoice terms printed on every document" },
      { code: "ST-10", title: "Setup Checklist", url: "/settings/setup", icon: ListTodo, permission: ["settings.manage", "masters.manage", "data.import"], description: "Every master to set up before go-live, in order, with how many each has and where it lives" },
      { code: "ST-01", title: "Users & Access", url: "/settings/users", icon: UserCog, permission: ["users.manage", "audit.view"], description: "Access by job role and location; every stock and payment edit is audited" },
      { code: "ST-05", title: "Roles & Permissions", url: "/settings/roles", icon: ShieldCheck, permission: ["roles.manage", "users.manage"], description: "Copy a role, choose its permissions by module, and assign it" },
      { code: "ST-08", title: "Approvals", url: "/settings/approvals", icon: Inbox, permission: ["purchase.approve", "stock.approve", "sales.credit_override", "expenses.approve", "leave.approve", "payroll.manage", "refunds.approve", "stalls.manage", "production.approve", "settlements.approve", "refunds.request", "purchase.manage", "purchase.requisition", "stock.count", "stock.adjust", "stock.transfer", "sales.manage", "expenses.record", "leave.request"], description: "Every request waiting for your decision, in one inbox" },
      { code: "ST-02", title: "Website Sync & POS Devices", url: "/settings/integrations", icon: PlugZap, permission: ["integrations.manage", "sync.resolve", "settings.manage"], description: "Website order intake, POS devices, sync errors and business rules" },
      { code: "ST-03", title: "Messages", url: "/settings/messages", icon: MessageSquareText, permission: "settings.manage", description: "WhatsApp / SMS to customers and parents: bills, advance receipts, refunds, school deliveries" },
      { code: "ST-06", title: "Data Import & Backup", url: "/settings/data", icon: DatabaseBackup, permission: ["data.import", "data.backup"], description: "Import suppliers, customers, students, student strength and old sales from files; download a full backup" },
      { code: "ST-09", title: "Planning Formulas", url: "/settings/planning-formulas", icon: Sigma, permission: ["production.plan", "production.approve", "settings.manage"], description: "The business's own formulas for a school's quota, tested with sample figures" },
      { code: "ST-11", title: "Transporters", url: "/settings/transporters", icon: Truck, permission: ["sales.dispatch", "sales.manage"], description: "Carriers and GSTIN / TRANSIN numbers used on dispatches and e-way bills" },
    ],
  },
};

export const ALL_HUB_TABS: HubTab[] = Object.values(HUBS).flatMap((h) => h.tabs);

/** Screens kept reachable at their original URLs after folding into a host page. */
export const EXTRA_HUB_PAGES: HubTab[] = [
  { code: "PR-01", title: "Cutting Standards", url: "/production/bom", icon: ClipboardList, permission: ["production.view", "cutting.view"], description: "Fabric and trims per piece inside Manufacturing Setup" },
  { code: "PR-08", title: "Patterns", url: "/production/patterns", icon: Shapes, permission: ["production.view", "cutting.view", "production.plan"], description: "School patterns inside Manufacturing Setup" },
  { code: "PR-07", title: "Costing", url: "/production/costing", icon: Calculator, permission: "costing.view", description: "Cost sheets inside Manufacturing Setup" },
  { code: "PR-06", title: "Job-Work Challans", url: "/production/challans", icon: ScrollText, permission: "production.view", description: "Job-Work Challans tab inside Work Cards" },
  { code: "IN-03", title: "Replenishment Planner", url: "/inventory/replenishment", icon: TrendingDown, permission: "replenish.view", description: "Needs replenishing view inside Stock Overview" },
  { code: "IN-04", title: "Fabric Rolls", url: "/inventory/rolls", icon: Cylinder, permission: ["stock.view", "cutting.view"], description: "By-roll fabric ledger inside Stock Overview" },
  { code: "IN-08", title: "Opening Stock", url: "/inventory/opening", icon: PackagePlus, permission: "stock.adjust", description: "One-time opening quantities and costs under Stock Count" },
  { code: "SL-10", title: "Order Tracking", url: "/sales/tracking", icon: Route, permission: "sales.view", description: "Tracking view inside Sales Orders" },
  { code: "MD-07", title: "Students & Customers", url: "/sales/students", icon: UsersRound, permission: "students.view", description: "Students & people view inside Customers" },
  { code: "SL-08", title: "Credit Vouchers", url: "/sales/vouchers", icon: Ticket, permission: ["pos.use", "vouchers.manage"], description: "Credit vouchers tab inside Counter & Cash" },
  { code: "SL-04", title: "Advances & Refunds", url: "/sales/advances", icon: HandCoins, permission: ["students.view", "advances.collect", "refunds.approve"], description: "Advances & refunds tab inside Counter & Cash" },
  { code: "SL-12", title: "Collections", url: "/sales/collections", icon: PackageCheck, permission: ["pos.use", "sales.view", "sales.dispatch"], description: "Collection desk tab inside Dispatch & Collections" },
  { code: "SL-11", title: "Offers", url: "/sales/offers", icon: BadgePercent, permission: ["prices.view", "offers.manage"], description: "Offers tab inside Pricing" },
  { code: "MD-06", title: "Sets & Packages", url: "/sales/sets", icon: Package, permission: ["masters.view", "prices.view"], description: "Sets & packages tab inside Pricing" },
];

/** The tabs of `hub` this login may open, in order. */
export function hubTabsFor(hub: HubKey, permissions: readonly string[] | null | undefined): HubTab[] {
  const def = HUBS[hub];
  if (def.hiddenFor && hasPermission(permissions, def.hiddenFor)) return [];
  return def.tabs.filter((t) => hasPermission(permissions, t.permission));
}

export function hubFor(hubs: HubKey | readonly HubKey[], permissions: readonly string[] | null | undefined, path: string): HubKey {
  const list: readonly HubKey[] = typeof hubs === "string" ? [hubs] : hubs;
  return list.find((h) => hubTabsFor(h, permissions).some((t) => [t.url, ...(t.also ?? [])].some((u) => matchLength(u, path) >= 0))) ?? list[0];
}

/** Any one tab of the hub is enough to show the hub. */
export function hubPermission(hub: HubKey): PermissionKey[] {
  const keys = new Set<PermissionKey>();
  for (const t of HUBS[hub].tabs) {
    const p = t.permission;
    if (!p) continue;
    for (const k of typeof p === "string" ? [p] : p) keys.add(k);
  }
  return [...keys];
}

/** Does `pathname` sit on `url` (exactly, or under it)? "/" only matches itself. Returns the match length, or -1. */
export function matchLength(url: string, pathname: string): number {
  return url === pathname || (url !== "/" && pathname.startsWith(`${url}/`)) ? url.length : -1;
}

/** The tab `pathname` belongs to — the longest match across `url` and `also` wins. */
export function activeTab(tabs: readonly HubTab[], pathname: string): HubTab | null {
  let best: HubTab | null = null;
  let len = -1;
  for (const t of tabs) {
    for (const u of [t.url, ...(t.also ?? [])]) {
      const l = matchLength(u, pathname);
      if (l > len) { best = t; len = l; }
    }
  }
  return best;
}

/** The blueprint code of the screen at `pathname` (for the AI assistant and page headers). */
export function screenCode(pathname: string): string | null {
  let best: HubTab | null = null;
  let len = -1;
  for (const t of [...ALL_HUB_TABS, ...EXTRA_HUB_PAGES]) {
    const l = matchLength(t.url, pathname);
    if (l > len) { best = t; len = l; }
  }
  return best?.code ?? activeTab(ALL_HUB_TABS, pathname)?.code ?? (pathname === "/" ? "DB-01" : null);
}
