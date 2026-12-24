import type { LucideIcon } from "lucide-react";
import { BarChart3, FileText, Headset, Home, UserRound } from "lucide-react";
import { hasPermission, type PermissionRequirement } from "@/lib/permissions";
import { ALL_HUB_TABS, EXTRA_HUB_PAGES, HUBS, hubPermission, hubTabsFor, matchLength, type HubKey } from "@/lib/hubs";

/**
 * Navigation — the sidebar, the module pop-up, the header search's "Go to"
 * list and the workspace tab names all read from here (chennis-raymondshop's
 * navigation model). The Dashboard stays global; each module loads its short
 * list of screens into the sidebar (blueprint page 02).
 */
export type MenuItem = {
  title: string;
  url: string;
  icon: LucideIcon;
  permission?: PermissionRequirement;
  description?: string;
  hub?: HubKey;
  urls?: string[];
  /** Blueprint screen code (MD-01 …). */
  code?: string;
};

export type MenuSection = { label: string; tagline?: string; items: MenuItem[] };

const hubItem = (hub: HubKey): MenuItem => ({
  title: HUBS[hub].title,
  url: HUBS[hub].tabs[0].url,
  icon: HUBS[hub].tabs[0].icon,
  permission: hubPermission(hub),
  description: HUBS[hub].tagline,
  hub,
});

const MODULE_ORDER: HubKey[] = ["purchase", "inventory", "production", "schools", "sales", "accounts", "teams", "intelligence", "settings"];

export const sections: MenuSection[] = [
  {
    label: "Overview",
    items: [{ title: "Dashboard", url: "/", icon: Home, permission: "dashboard.view", code: "DB-01", description: "KPIs, stock alerts, pending orders and quick links" }],
  },
  ...MODULE_ORDER.map((h): MenuSection => ({ label: HUBS[h].title, tagline: HUBS[h].tagline, items: [hubItem(h)] })),
];

/** The module the sidebar shows, remembered between visits (chosen in the header's module pop-up). */
export const ACTIVE_MODULE_STORAGE_KEY = "rv_erp_active_module";

/** What a login with no page at all is given, so every caller's `.items[0]` is safe. */
export const EMPTY_SECTION: MenuSection = {
  label: "Account",
  items: [{ title: "My Profile", url: "/profile", icon: UserRound }],
};

const ALWAYS_OPEN = new Set(["/profile", "/contact"]);

const ALL_PAGES: { title: string; url: string; icon: LucideIcon; permission?: PermissionRequirement; code?: string }[] = [
  ...sections.flatMap((s) => s.items).filter((i) => !i.hub),
  ...ALL_HUB_TABS,
  ...EXTRA_HUB_PAGES,
];

function normalise(pathname: string): string {
  const path = pathname.split("?")[0].split("#")[0] || "/";
  return path !== "/" && path.endsWith("/") ? path.slice(0, -1) : path;
}

function pagesAt(pathname: string) {
  const path = normalise(pathname);
  let best: (typeof ALL_PAGES)[number][] = [];
  let len = -1;
  for (const p of ALL_PAGES) {
    const l = matchLength(p.url, path);
    if (l > len) { best = [p]; len = l; }
    else if (l === len && l >= 0) best.push(p);
  }
  return best;
}

/** The sidebar this login gets: each module lists the screens the login may open. */
export function sectionsForUser(permissions: readonly string[] | null | undefined): MenuSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.flatMap((item) => {
        if (!item.hub) return hasPermission(permissions, item.permission) ? [item] : [];
        const tabs = hubTabsFor(item.hub, permissions);
        const paths = HUBS[item.hub].paths ?? [];
        return tabs.map((t, i): MenuItem => ({
          title: t.title, url: t.url, icon: t.icon, permission: t.permission, description: t.description, code: t.code,
          urls: [t.url, ...(t.also ?? []), ...(i === tabs.length - 1 ? paths.filter((p) => !tabs.some((x) => x.url === p)) : [])],
        }));
      }),
    }))
    .filter((section) => section.items.length > 0);
}

/** Every page this login can open by name — the header search's "Go to" list. */
export function pagesForUser(permissions: readonly string[] | null | undefined): { group: string; title: string; url: string; icon: LucideIcon; code?: string }[] {
  return sectionsForUser(permissions).flatMap((s) => s.items.map((item) => ({ group: s.label, title: item.title, url: item.url, icon: item.icon, code: item.code })));
}

/** May this login open the page `pathname` belongs to? */
export function canOpenPath(permissions: readonly string[] | null | undefined, pathname: string): boolean {
  const path = normalise(pathname);
  if (ALWAYS_OPEN.has(path)) return true;
  return pagesAt(path).some((page) => hasPermission(permissions, page.permission));
}

/** Which sidebar entry to highlight for `pathname`. */
export function activeItemUrl(pathname: string, items: readonly MenuItem[]): string | null {
  const path = normalise(pathname);
  let best: string | null = null;
  let len = -1;
  for (const item of items) {
    for (const url of item.urls ?? [item.url]) {
      const l = matchLength(url, path);
      if (l > len) { best = item.url; len = l; }
    }
  }
  return best;
}

/** The module a page belongs to, for this login. */
export function findSectionByPath(pathname: string, permissions: readonly string[] | null | undefined): MenuSection | null {
  const path = normalise(pathname);
  let found: MenuSection | null = null;
  let length = -1;
  for (const section of sectionsForUser(permissions)) {
    for (const item of section.items) {
      for (const url of item.urls ?? [item.url]) {
        const l = matchLength(url, path);
        if (l > length) { found = section; length = l; }
      }
    }
  }
  return found;
}

/** The module to open on when none is chosen: the first module after the Dashboard. */
export function getDefaultSection(permissions: readonly string[] | null | undefined): MenuSection {
  const visible = sectionsForUser(permissions);
  return visible.find((s) => s.label !== "Overview") ?? visible[0] ?? EMPTY_SECTION;
}

export function resolveStoredSection(stored: string, permissions: readonly string[] | null | undefined): MenuSection | undefined {
  return sectionsForUser(permissions).find((s) => s.label === stored);
}

/** The pinned link at the top of the rail: Dashboard, else the first page this login has. */
export function homeItem(permissions: readonly string[] | null | undefined): MenuItem {
  if (hasPermission(permissions, "dashboard.view")) return sections[0].items[0];
  return sectionsForUser(permissions)[0]?.items[0] ?? EMPTY_SECTION.items[0];
}

/**
 * Where this login lands after signing in. A login without the dashboard that works from a
 * phone app opens on that app: a job-work unit on its job cards, a field agent or shop staff
 * on the Staff app (lib/phoneApps.ts).
 */
export function homePath(permissions: readonly string[] | null | undefined): string {
  if (!hasPermission(permissions, "dashboard.view")) {
    if (hasPermission(permissions, "production.stage") && !hasPermission(permissions, "production.manage")) return "/unit-app";
    if (hasPermission(permissions, "field.log")) return "/staff-app";
    if (hasPermission(permissions, "checklists.do") && sectionsForUser(permissions).length === 0) return "/staff-app";
  }
  return homeItem(permissions).url;
}

// ── Tab titles and icons ───────────────────────────────────────────────────

const EXTRA_TITLES: Record<string, string> = { "/contact": "Contact", "/profile": "My Profile" };
const EXTRA_ICONS: Record<string, LucideIcon> = { "/contact": Headset, "/profile": UserRound };

function titleCaseSlug(slug: string): string {
  return decodeURIComponent(slug).split(/[-_]/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** What to call a route in the workspace tab strip. */
export function routeTitle(pathname: string): string {
  const path = normalise(pathname);
  const exact = ALL_PAGES.find((p) => p.url === path);
  if (exact) return exact.title;
  if (EXTRA_TITLES[path]) return EXTRA_TITLES[path];
  const report = path.match(/^\/reports\/([^/]+)$/);
  if (report) return titleCaseSlug(report[1]);
  // A record's own page, until it names its tab (setTabTitle) with the document number.
  if (/^\/purchase\/orders\/\d+$/.test(path)) return "Purchase order";
  if (path === "/purchase/orders/new") return "New PO";
  if (/^\/purchase\/orders\/\d+\/edit$/.test(path)) return "Edit PO";
  if (/^\/production\/plans\/\d+$/.test(path)) return "School job card";
  if (/^\/sales\/dispatch\/pack\/(\d+|new)$/.test(path)) return "Pick & pack";
  // A screen's New / Edit page (docs/UI-COMPONENT-GUIDE.md §7): "Sales Orders · New", until the page names its tab.
  const form = path.match(/^(.*?)(?:\/(\d+))?\/(new|edit)$/);
  if (form) {
    const parent = pagesAt(form[1])[0] ?? ALL_PAGES.find((p) => p.url === form[1]);
    if (parent) return `${parent.title} · ${form[3] === "new" ? "New" : "Edit"}`;
  }
  const last = path.split("/").filter(Boolean).pop();
  return last ? titleCaseSlug(last) : "Dashboard";
}

/** The glyph a route wears in the tab strip. */
export function routeIcon(pathname: string): LucideIcon {
  const path = normalise(pathname);
  const exact = ALL_PAGES.find((p) => p.url === path);
  if (exact) return exact.icon;
  if (EXTRA_ICONS[path]) return EXTRA_ICONS[path];
  if (path.startsWith("/reports/")) return BarChart3;
  return pagesAt(path)[0]?.icon ?? FileText;
}
