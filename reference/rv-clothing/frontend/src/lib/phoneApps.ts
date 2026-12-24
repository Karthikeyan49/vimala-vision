import type { LucideIcon } from "lucide-react";
import { ClipboardCheck, Factory, Home, MapPinned, PackageOpen, Boxes, Target, UserRound } from "lucide-react";
import { hasPermission, type PermissionRequirement } from "@/lib/permissions";

/**
 * The phone apps (diamond-fencing's branch-app structure): a coloured top bar, a bottom tab bar
 * on the main screens, full-width rows. Each app is one entry here; its pages are ordinary routes
 * with `layout: "phone"` and `app: <key>` in their module's route file, and App.tsx wraps them in
 * <PhoneShell>. The ERP's enterprise skin is not applied under these paths (lib/uiSkin.ts).
 *
 *   staff  shop staff and field agents: today's checklist, field trips and visits, leads
 *   unit   a job-work or in-house unit: its job cards, stage updates, output
 *   stall  a school stall: stock sent, receive, return to the warehouse
 */
export type PhoneAppKey = "staff" | "unit" | "stall";

export interface PhoneTab {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Who sees the tab. Omit for everyone who can open the app. */
  permission?: PermissionRequirement;
}

export interface PhoneApp {
  key: PhoneAppKey;
  title: string;
  base: string;
  tabs: PhoneTab[];
}

export const PHONE_APPS: Record<PhoneAppKey, PhoneApp> = {
  staff: {
    key: "staff",
    title: "RV Staff",
    base: "/staff-app",
    tabs: [
      { path: "/staff-app", label: "Today", icon: Home },
      { path: "/staff-app/tasks", label: "Tasks", icon: ClipboardCheck, permission: ["checklists.do", "checklists.verify", "tasks.do"] },
      { path: "/staff-app/visits", label: "Visits", icon: MapPinned, permission: "field.log" },
      { path: "/staff-app/leads", label: "Leads", icon: Target, permission: "leads.view" },
      { path: "/staff-app/me", label: "Me", icon: UserRound },
    ],
  },
  unit: {
    key: "unit",
    title: "RV Unit",
    base: "/unit-app",
    tabs: [
      { path: "/unit-app", label: "Home", icon: Home },
      { path: "/unit-app/jobs", label: "Work cards", icon: Factory },
      { path: "/unit-app/me", label: "Me", icon: UserRound },
    ],
  },
  stall: {
    key: "stall",
    title: "RV Stall",
    base: "/stall-app",
    tabs: [
      { path: "/stall-app", label: "Home", icon: Home },
      { path: "/stall-app/receive", label: "Receive", icon: PackageOpen, permission: "stock.receive" },
      { path: "/stall-app/stock", label: "Stock", icon: Boxes },
      { path: "/stall-app/me", label: "Me", icon: UserRound },
    ],
  },
};

const norm = (p: string) => (p !== "/" && p.endsWith("/") ? p.slice(0, -1) : p);

/** The app a path belongs to (null for the ERP). */
export function phoneAppAt(pathname: string): PhoneApp | null {
  const p = norm(pathname);
  return Object.values(PHONE_APPS).find((a) => p === a.base || p.startsWith(`${a.base}/`)) ?? null;
}

/** The tabs of `app` this login sees. */
export function phoneTabsFor(app: PhoneAppKey, permissions: readonly string[] | null | undefined): PhoneTab[] {
  return PHONE_APPS[app].tabs.filter((t) => hasPermission(permissions, t.permission));
}

/** A main (tab) screen shows the bottom bar; an opened record or form has its back arrow instead. */
export function isPhoneTab(pathname: string): boolean {
  const p = norm(pathname);
  return Object.values(PHONE_APPS).some((a) => a.tabs.some((t) => t.path === p));
}
