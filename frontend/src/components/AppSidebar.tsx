import { useEffect, useState } from "react";
// Dashboard is a Home, not a LayoutDashboard: that glyph is a 2x2 panel split,
// near-identical to LayoutGrid beside it, and collapsed to icons the two were
// indistinguishable. Home and Grid share no silhouette.
import { Home } from "lucide-react";
import { NavLink } from "@/components/NavLink";
import { useLocation } from "react-router-dom";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { findSectionByPath, getDefaultSection, resolveStoredSection, ACTIVE_MODULE_STORAGE_KEY, MenuSection } from "@/lib/navigation";
import { useAuth } from "@/contexts/AuthContext";

// Overrides the shadcn SidebarMenuButton's default active styling
// (data-[active=true]:bg-sidebar-accent — a faint tint) with the intended
// active chip. Passed as `className` so tailwind-merge resolves the conflicting
// data-[active=true]:bg-*/text-* utilities in our favor.
//
// On the light rail the chip is white: against a #DDEBF9 ground, white is the
// only value that reads as raised, and unlike a block of brand colour it leaves
// the blue free to mark the icon and label sitting inside it.
//
// The icon is set separately from the label — one step brighter — because
// collapsed there is no label beside it, and a glyph at label weight
// disappeared into the chip.
const ACTIVE_ITEM_OVERRIDE = [
  "data-[active=true]:bg-sidebar-primary",
  "data-[active=true]:text-sidebar-primary-foreground",
  "data-[active=true]:hover:bg-sidebar-primary",
  "data-[active=true]:hover:text-sidebar-primary-foreground",
  "data-[active=true]:[&>svg]:text-sidebar-primary-icon",
  // Same weight as a resting item. The variant this replaces sets font-medium
  // on the active row only; listed here so tailwind-merge drops it rather than
  // leaving two font-weight rules to be settled by sheet order.
  "data-[active=true]:font-semibold",
].join(" ");

// The icon colouring above, expressed for the NavLink's own activeClassName.
// Both paths style the same element (SidebarMenuButton renders the NavLink via
// asChild), so both have to agree or the winner depends on merge order.
const ACTIVE_LINK = [
  "bg-sidebar-primary",
  "text-sidebar-primary-foreground",
  "font-semibold",
  "hover:bg-sidebar-primary",
  "[&>svg]:text-sidebar-primary-icon",
].join(" ");

// The resting appearance of a nav item: full-strength ink rather than the
// foreground at 80%. On the navy rail the fade read as "secondary"; on a pale
// ground it just read as low contrast.
//
// font-semibold, and the active row matches it. At the regular weight the names
// sat lighter than the section heading above them and thinned out badly in the
// collapsed rail, where they are set at 10px. Weight carries the rail here —
// the active row is marked by its chip, not by being the only bold thing on it.
const IDLE_LINK =
  "flex items-center gap-3 px-3 py-2.5 rounded-nav font-semibold text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors";

// Collapsed/icon-only overrides for nav items, applied to the SidebarMenuButton's
// className so tailwind-merge (via the button's cn(...)) drops the shadcn variant's
// collapsed `!size-8`/`!p-2`, letting ours win deterministically — source order
// can't be relied on for two equal-specificity !important rules.
// Scoped entirely to `group-data-[collapsible=icon]:` so the expanded
// appearance is untouched.
//
// The collapsed rail is a NARROW MENU, not an icon strip: glyph on top, name
// underneath. Icons alone are legible only to someone who already knows the
// app — Wallet, Landmark and Receipt are three money glyphs with nothing to
// tell them apart until the rail is expanded. Keeping the name makes this a
// menu rather than a memory test, which is how Zoho, Xero and QuickBooks all
// do it. The whole cell is the target, so it is TALLER than the 44x44 square
// it replaced, not smaller.
const COLLAPSED_ICON_CELL = [
  // h-auto, not a fixed square: the cell is sized by the glyph plus the label
  // beneath it. w-full lets it fill the rail so the whole row is clickable.
  "group-data-[collapsible=icon]:!h-auto",
  "group-data-[collapsible=icon]:!w-full",
  "group-data-[collapsible=icon]:!min-w-0",
  "group-data-[collapsible=icon]:!max-w-full",
  "group-data-[collapsible=icon]:!flex-col",
  "group-data-[collapsible=icon]:!items-center",
  "group-data-[collapsible=icon]:!justify-center",
  "group-data-[collapsible=icon]:!gap-1",
  "group-data-[collapsible=icon]:!px-1",
  "group-data-[collapsible=icon]:!py-2",
  "group-data-[collapsible=icon]:shrink-0",
  "group-data-[collapsible=icon]:rounded-nav",
  // The glyph stays size-5 in both states. It no longer carries the item on
  // its own, so it must not be oversized to compensate — 24px over a 10px
  // caption reads top-heavy.
  "group-data-[collapsible=icon]:[&>svg]:!size-5",
  "group-data-[collapsible=icon]:[&>svg]:shrink-0",
  // SidebarMenuButton forces `[&>span:last-child]:truncate`, and truncate
  // implies nowrap — "Purchase Billing" would cut mid-word to "Purch".
  // Normal wrapping breaks at the space instead.
  "group-data-[collapsible=icon]:[&>span:last-child]:!whitespace-normal",
].join(" ");

/**
 * The label under the glyph in the collapsed rail.
 *
 * line-clamp-1, not 2: at two lines the cells grew tall enough that a
 * mid-sized module ran off the bottom of the rail, and the stack read as a
 * paragraph per item rather than a menu. The full name is on the tooltip.
 */
const COLLAPSED_LABEL = [
  "flex-1",
  "group-data-[collapsible=icon]:flex-none",
  "group-data-[collapsible=icon]:w-full",
  "group-data-[collapsible=icon]:text-center",
  "group-data-[collapsible=icon]:text-[10px]",
  "group-data-[collapsible=icon]:leading-tight",
  "group-data-[collapsible=icon]:line-clamp-1",
].join(" ");

// Trims the group/footer horizontal padding in collapsed mode so the full-width
// cell keeps a hair of clear space either side of the rail. Collapsed-only.
const COLLAPSED_GROUP_PAD = "group-data-[collapsible=icon]:px-1";

export function AppSidebar() {
  const { state, toggleSidebar, isMobile, setOpenMobile } = useSidebar();
  const collapsed = state === "collapsed";
  const location = useLocation();
  // §5.1 — the rail only ever offers what this role may open.
  const { staffRole, modules } = useAuth();
  const [activeSection, setActiveSection] = useState<MenuSection | null>(null);

  // Determine active section based on route + localStorage
  useEffect(() => {
    // Priority 1: Deep-link match — but treat the dashboard home route ("/") as
    // section-neutral so it never resets the user's active module. We fall through
    // to the persisted value instead and keep showing whatever module they were in.
    if (location.pathname !== "/") {
      const pathSection = findSectionByPath(location.pathname, staffRole, modules);
      if (pathSection) {
        setActiveSection(pathSection);
        localStorage.setItem(ACTIVE_MODULE_STORAGE_KEY, pathSection.label);
        return;
      }
    }

    // Priority 2: Persisted value
    const stored = localStorage.getItem(ACTIVE_MODULE_STORAGE_KEY);
    if (stored) {
      const foundSection = resolveStoredSection(stored, staffRole, modules);
      if (foundSection) {
        setActiveSection(foundSection);
        return;
      }
    }

    // Priority 3: Default
    setActiveSection(getDefaultSection(staffRole, modules));
  }, [location.pathname, staffRole, modules]);

  const handleNavClick = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <Sidebar collapsible="icon" className="border-r-sidebar-border group-data-[collapsible=icon]:overflow-hidden">
      {/* No rule under the brand. The divider below Dashboard is the one that
          earns its keep — it separates the pinned shortcut from the module's
          own pages. A second line directly above it boxed Dashboard into a
          one-item band of its own, which is not a grouping that means
          anything. */}
      <button
        type="button"
        onClick={toggleSidebar}
        className="mb-0 flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:px-1"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        <span className="min-w-0 truncate text-base font-semibold text-sidebar-foreground group-data-[collapsible=icon]:hidden">
          Vimala Vision
        </span>
      </button>

      {/* The vendored SidebarContent sets overflow-hidden once collapsed, so a
          module with more areas than fit the rail had the rest clipped off the
          bottom with no way to reach them. overflow-y is forced back on with
          `!` because the shorthand it is fighting sets both axes, and which
          rule lands last in the sheet is not something to depend on. Sideways
          still cannot scroll — there is nothing out there to see.

          No scrollbar is drawn: eco-noscrollbar hides it in every engine, and
          on a 56px rail a gutter would take a tenth of the width. The icons
          themselves show there is more, the way a phone list does. */}
      <SidebarContent className="group-data-[collapsible=icon]:!overflow-y-auto group-data-[collapsible=icon]:overscroll-contain eco-noscrollbar">
        {/* Part B: Pinned Shortcuts */}
        <SidebarGroup className={COLLAPSED_GROUP_PAD}>
          <SidebarGroupContent>
            <SidebarMenu>
              {/* Dashboard */}
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === "/"}
                  className={`${ACTIVE_ITEM_OVERRIDE} ${COLLAPSED_ICON_CELL}`}
                >
                  <NavLink
                    to="/"
                    end
                    onClick={handleNavClick}
                    className={IDLE_LINK}
                    activeClassName={ACTIVE_LINK}
                  >
                    {/* Was an emoji, which rendered in a different family from
                        every other item and shifted with the platform's font. */}
                    <Home className="h-5 w-5 shrink-0" />
                    <span className={COLLAPSED_LABEL}>Dashboard</span>
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>

            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Divider */}
        <div className="mx-3 my-2 h-px bg-sidebar-border" />

        {/* Part C: Active Section */}
        {activeSection && (
          <SidebarGroup className={COLLAPSED_GROUP_PAD}>
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] uppercase tracking-wider text-sidebar-muted font-semibold px-3">
                {activeSection.label}
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu>
                {activeSection.items.map((item) => {
                  const active = location.pathname === item.url;
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton asChild isActive={active} className={`${ACTIVE_ITEM_OVERRIDE} ${COLLAPSED_ICON_CELL}`}>
                        <NavLink
                          to={item.url}
                          end
                          onClick={handleNavClick}
                          className={IDLE_LINK}
                          activeClassName={ACTIVE_LINK}
                        >
                          <item.icon className="h-5 w-5 shrink-0" />
                          <span className={COLLAPSED_LABEL}>{item.title}</span>
                        </NavLink>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      {/* Settings used to be pinned here. It has moved to the header, beside
          the notification bell: it belongs to no module, and holding the
          bottom edge of the rail it took a permanent slot away from the ones
          that do — the reason a long module ran out of room. */}
    </Sidebar>
  );
}
