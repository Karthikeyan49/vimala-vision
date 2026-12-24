import type { ComponentType, LazyExoticComponent } from "react";
import type { PermissionKey } from "@/lib/permissions";
import type { HubKey } from "@/lib/hubs";
import type { PhoneAppKey } from "@/lib/phoneApps";

/**
 * One route, declared in its module's file (`src/routes/<module>.tsx`).
 *
 * A module engineer adds or changes routes ONLY in their own module file;
 * `src/routes/index.ts` collects every module and App.tsx renders them, so no
 * shared file needs editing.
 */
export interface RouteDef {
  /** Absolute path, e.g. "/orders/:id". Print routes start with "/print/". */
  path: string;
  /** Always `lazy(() => import("@/pages/<module>/<Page>"))` so each page is its own chunk. */
  element: LazyExoticComponent<ComponentType<any>>;
  /**
   * Who may open it. An array means ANY one of them. Omit for every signed-in
   * user. Without it the route shows a "No access" card instead of the page.
   * Keep it identical to the matching item in `src/lib/navigation.ts`.
   */
  permission?: PermissionKey | PermissionKey[];
  /**
   * "print" renders without the sidebar/header (wrap the page in <PrintLayout>). "phone" renders
   * inside the phone app named by `app` (bottom tabs, no sidebar). Default "dashboard".
   */
  layout?: "dashboard" | "print" | "phone";
  /** For `layout: "phone"`: which phone app (lib/phoneApps.ts) the page belongs to. */
  app?: PhoneAppKey;
  /**
   * The page is one tab of this hub: the hub's tab strip is drawn above it (src/lib/hubs.ts).
   * A factory step lists two — the Factory's Production and the Store's Factory Status —
   * and the first one the login has the page in is drawn.
   */
  hub?: HubKey | HubKey[];
}
