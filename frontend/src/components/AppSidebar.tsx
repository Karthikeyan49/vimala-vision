import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { BrandLogo } from "@/components/BrandLogo";
import { NavLink } from "@/components/NavLink";
import { BRAND } from "@/brand";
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
import {
  ACTIVE_MODULE_STORAGE_KEY,
  activeItemUrl,
  findSectionByPath,
  getDefaultSection,
  resolveStoredSection,
  type MenuSection,
} from "@/lib/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { LayoutDashboard } from "lucide-react";

// Overrides shadcn's faint active tint with the intended active chip. Passed as
// `className` so tailwind-merge resolves the conflicting data-[active=true]
// utilities in our favour.
const ACTIVE_ITEM_OVERRIDE = [
  "data-[active=true]:bg-sidebar-primary",
  "data-[active=true]:text-sidebar-primary-foreground",
  "data-[active=true]:hover:bg-sidebar-primary",
  "data-[active=true]:hover:text-sidebar-primary-foreground",
  "data-[active=true]:[&>svg]:text-sidebar-primary-icon",
  "data-[active=true]:font-semibold",
].join(" ");

// The same colouring for NavLink's own activeClassName — both style one element.
const ACTIVE_LINK = [
  "bg-sidebar-primary",
  "text-sidebar-primary-foreground",
  "font-semibold",
  "hover:bg-sidebar-primary",
  "[&>svg]:text-sidebar-primary-icon",
].join(" ");

const IDLE_LINK =
  "flex items-center gap-3 px-3 py-2.5 rounded-nav font-semibold text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors";

// Collapsed, the rail is a NARROW MENU — glyph on top, name underneath — not an
// icon strip. Scoped to `group-data-[collapsible=icon]:` so expanded is untouched.
const COLLAPSED_ICON_CELL = [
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
  "group-data-[collapsible=icon]:[&>svg]:!size-5",
  "group-data-[collapsible=icon]:[&>svg]:shrink-0",
  "group-data-[collapsible=icon]:[&>span:last-child]:!whitespace-normal",
].join(" ");

const COLLAPSED_LABEL = [
  "flex-1",
  "group-data-[collapsible=icon]:flex-none",
  "group-data-[collapsible=icon]:w-full",
  "group-data-[collapsible=icon]:text-center",
  "group-data-[collapsible=icon]:text-[10px]",
  "group-data-[collapsible=icon]:leading-tight",
  "group-data-[collapsible=icon]:line-clamp-1",
].join(" ");

const COLLAPSED_GROUP_PAD = "group-data-[collapsible=icon]:px-1";

function readStoredSection(): string | null {
  try {
    return localStorage.getItem(ACTIVE_MODULE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeSection(label: string): void {
  try {
    localStorage.setItem(ACTIVE_MODULE_STORAGE_KEY, label);
  } catch {
    // Not remembering the module is harmless.
  }
}

export function AppSidebar() {
  const { state, toggleSidebar, isMobile, setOpenMobile } = useSidebar();
  // One module at a time: the sidebar lists only the chosen module's pages.
  const collapsed = state === "collapsed" && !isMobile;
  const location = useLocation();
  const { staffRole, modules } = useAuth();
  const [activeSection, setActiveSection] = useState<MenuSection | null>(null);
  const home = { title: "Dashboard", url: "/", icon: LayoutDashboard };
  const HomeIcon = home.icon;

  useEffect(() => {
    // The home page is section-neutral: it keeps whichever module was open.
    if (location.pathname !== home.url) {
      const pathSection = findSectionByPath(location.pathname, staffRole, modules);
      if (pathSection && pathSection.label !== "Dashboard") {
        setActiveSection(pathSection);
        storeSection(pathSection.label);
        return;
      }
    }
    const stored = readStoredSection();
    const found = stored ? resolveStoredSection(stored, staffRole, modules) : undefined;
    setActiveSection(found && found.label !== "Dashboard" ? found : getDefaultSection(staffRole, modules));
  }, [location.pathname, staffRole, modules, home.url]);

  const handleNavClick = () => {
    if (isMobile) setOpenMobile(false);
  };

  const activeUrl = activeSection ? activeItemUrl(location.pathname, activeSection.items) : null;
  const showSection = !!activeSection && activeSection.label !== "Dashboard";

  // The page you are on stays in sight: on arrival, and when the window changes size.
  useEffect(() => {
    const show = () => document.querySelector<HTMLElement>('[data-sidebar="content"] [data-active="true"]')?.scrollIntoView({ block: "nearest" });
    const timer = window.setTimeout(show, 150);
    window.addEventListener("resize", show);
    return () => { window.clearTimeout(timer); window.removeEventListener("resize", show); };
  }, [location.pathname]);

  return (
    <Sidebar collapsible="icon" className="border-r-sidebar-border group-data-[collapsible=icon]:overflow-hidden">
      <button
        type="button"
        onClick={toggleSidebar}
        className="mb-0 flex h-14 w-full shrink-0 cursor-pointer items-center px-3 text-left transition-colors hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-1"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {/* The logo carries the name; folded, the mark stands in for it. */}
        {collapsed ? <span aria-label={BRAND.name} className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">VV</span> : <BrandLogo className="text-xl" />}
      </button>

      <SidebarContent className="group-data-[collapsible=icon]:!overflow-y-auto group-data-[collapsible=icon]:overscroll-contain eco-noscrollbar">
        <SidebarGroup className={`${COLLAPSED_GROUP_PAD} pt-3`}>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === home.url}
                  className={`${ACTIVE_ITEM_OVERRIDE} ${COLLAPSED_ICON_CELL}`}
                >
                  <NavLink to={home.url} end onClick={handleNavClick} className={IDLE_LINK} activeClassName={ACTIVE_LINK}>
                    <HomeIcon className="h-5 w-5 shrink-0" />
                    <span className={COLLAPSED_LABEL}>{home.title}</span>
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {showSection && (
          <>
            <div className="mx-3 my-2 h-px bg-sidebar-border" />
            <SidebarGroup className={COLLAPSED_GROUP_PAD}>
              {!collapsed && (
                <SidebarGroupLabel className="text-[10px] uppercase tracking-wider text-sidebar-muted font-semibold px-3">
                  {activeSection.label}
                </SidebarGroupLabel>
              )}
              <SidebarGroupContent>
                <SidebarMenu>
                  {activeSection.items.map((item) => (
                    <SidebarMenuItem key={item.url}>
                      <SidebarMenuButton
                        asChild
                        isActive={item.url === activeUrl}
                        className={`${ACTIVE_ITEM_OVERRIDE} ${COLLAPSED_ICON_CELL}`}
                      >
                        <NavLink
                          to={item.url}
                          end
                          onClick={handleNavClick}
                          className={IDLE_LINK}
                          activeClassName={ACTIVE_LINK}
                          title={collapsed ? item.title : undefined}
                        >
                          <item.icon className="h-5 w-5 shrink-0" />
                          <span className={COLLAPSED_LABEL}>{item.title}</span>
                        </NavLink>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </>
        )}
      </SidebarContent>
    </Sidebar>
  );
}
