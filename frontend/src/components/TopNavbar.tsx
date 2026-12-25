import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
// Headset, not LifeBuoy: the ring-and-spokes life ring reads as a wheel or a
// target at 20px, which is not "talk to someone".
import { CalendarClock, ChevronDown, Headset, Keyboard, LogOut, Maximize2, Minimize2, Settings, UserRound } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/contexts/AuthContext";
import {
  ACTIVE_MODULE_STORAGE_KEY,
  STAFF_ROLE_TITLES,
  canOpenPath,
  findSectionByPath,
  getDefaultSection,
  resolveStoredSection,
} from "@/lib/navigation";
import { useDashboardLayout } from "@/hooks/useDashboardLayout";
import { WorkspaceTabs } from "@/components/WorkspaceTabs";
import { ServiceSwitcher } from "@/components/ServiceSwitcher";
import { GlobalSearch } from "@/components/GlobalSearch";
import { NotificationBell } from "@/components/NotificationBell";
import { sectionIcons } from "@/components/ModulesDialog";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { keyboardEvent } from "@/lib/keyboard/map";
import { cn } from "@/lib/utils";

function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return (parts.map((p) => p[0]).join("").slice(0, 2) || "?").toUpperCase();
}

const ICON = "cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted";
const MENU_ROW = "flex w-full cursor-pointer items-center gap-2 border-b px-3 py-2.5 text-sm text-card-foreground transition-colors hover:bg-muted";

/**
 * The header: module · service · search in the centre · bell · shortcuts · settings · full screen · support ·
 * account, with the open pages as tabs underneath. What does not fit a narrow screen sits in the account menu.
 */
export function TopNavbar() {
  const { adminEmail, userName, staffRole, modules, logout } = useAuth();
  const { setModulesDialogOpen } = useDashboardLayout();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const isSettings = location.pathname.startsWith("/settings");
  const isContact = location.pathname.startsWith("/contact");
  // The same grant as the Settings menu item, so the icon and the menu never disagree.
  const seesSettings = canOpenPath(staffRole, "/settings", modules);

  const activeModule = useMemo(() => {
    const direct = findSectionByPath(location.pathname, staffRole, modules);
    // The dashboard belongs to no module: the header names the one the side menu keeps showing.
    if (direct && direct.label !== "Dashboard") return direct;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(ACTIVE_MODULE_STORAGE_KEY);
    } catch {
      stored = null;
    }
    return (stored && resolveStoredSection(stored, staffRole, modules)) || getDefaultSection(staffRole, modules);
  }, [location.pathname, staffRole, modules]);
  const ActiveModuleIcon = sectionIcons[activeModule.label] ?? activeModule.items[0]?.icon;

  // Track the browser's full screen state, including Esc (which fires no click).
  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch((err) => console.warn("Fullscreen request failed:", err));
    } else {
      void document.exitFullscreen();
    }
  };

  const fullscreenLabel = isFullscreen ? "Exit full screen" : "Full screen";
  const FullscreenIcon = isFullscreen ? Minimize2 : Maximize2;

  return (
    <header className="shrink-0 border-b bg-card shadow-sm">
      {/* Equal sides keep the search in the middle of the header, whatever sits left and right of it. */}
      <div className="flex h-14 items-center justify-between gap-2 bg-gradient-to-r from-primary/[0.09] via-primary/[0.03] to-transparent px-3 md:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_clamp(12rem,calc(100%-54rem),34rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 items-center gap-2 md:gap-3">
          <SidebarTrigger className="shrink-0 lg:hidden" />
          <button
            type="button"
            onClick={() => setModulesDialogOpen(true)}
            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-card-foreground shadow-sm transition-colors hover:bg-muted"
            title={`Switch module — currently ${activeModule.label}`}
            aria-label={`Switch module — currently ${activeModule.label}`}
          >
            {ActiveModuleIcon && <ActiveModuleIcon className="h-5 w-5 text-primary" />}
            <span className="hidden max-w-40 truncate lg:inline">{activeModule.label}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          </button>
          <ServiceSwitcher />
        </div>

        <div className="hidden min-w-0 flex-1 sm:block">
          <GlobalSearch />
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1">
          <div className="sm:hidden">
            <GlobalSearch compact />
          </div>

          <NotificationBell />

          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" onClick={() => keyboardEvent("help")} aria-label="Keyboard shortcuts (F1)" className={cn(ICON, "hidden lg:block")}>
                <Keyboard className="h-5 w-5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Keyboard shortcuts (F1)</TooltipContent>
          </Tooltip>

          {seesSettings && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Link to="/settings" aria-label="Settings" className={cn(ICON, "hidden sm:block", isSettings && "bg-primary/10 text-primary")}>
                  <Settings className="h-5 w-5" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="bottom">Settings</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" onClick={toggleFullscreen} aria-label={fullscreenLabel} className={cn(ICON, "hidden xl:block")}>
                <FullscreenIcon className="h-5 w-5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{fullscreenLabel}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Link to="/contact" aria-label="Contact and support" className={cn(ICON, "hidden xl:block", isContact && "bg-primary/10 text-primary")}>
                <Headset className="h-5 w-5" />
              </Link>
            </TooltipTrigger>
            <TooltipContent side="bottom">Contact &amp; support</TooltipContent>
          </Tooltip>

          <div className="hidden h-6 w-px shrink-0 bg-border md:block" />

          <Popover open={accountOpen} onOpenChange={setAccountOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={adminEmail ? `Account — signed in as ${adminEmail}` : "Account"}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-brand-ink text-xs font-semibold uppercase text-brand-ink-foreground transition-all hover:opacity-90 hover:ring-2 hover:ring-primary/40"
              >
                {initialsOf(userName || adminEmail)}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-0">
              <div className="border-b p-3">
                <p className="truncate text-sm font-medium text-card-foreground">{userName || "Signed in"}</p>
                {adminEmail && <p className="mt-0.5 truncate text-xs text-muted-foreground" title={adminEmail}>{adminEmail}</p>}
                {staffRole && (
                  <span className="mt-2 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                    {STAFF_ROLE_TITLES[staffRole] ?? staffRole}
                  </span>
                )}
              </div>
              <button type="button" onClick={() => { setAccountOpen(false); navigate("/profile"); }} className={MENU_ROW}>
                <UserRound className="h-4 w-4 text-muted-foreground" /> My profile
              </button>
              {staffRole && staffRole !== "admin" && modules?.includes("dashboard_attendance") && (
                <Link to="/my-attendance" onClick={() => setAccountOpen(false)} className={MENU_ROW}><CalendarClock className="h-4 w-4 text-muted-foreground" /> My attendance</Link>
              )}
              {seesSettings && (
                <Link to="/settings" onClick={() => setAccountOpen(false)} className={cn(MENU_ROW, "sm:hidden")}>
                  <Settings className="h-4 w-4 text-muted-foreground" /> Settings
                </Link>
              )}
              <button type="button" onClick={() => { setAccountOpen(false); toggleFullscreen(); }} className={cn(MENU_ROW, "xl:hidden")}>
                <FullscreenIcon className="h-4 w-4 text-muted-foreground" /> {fullscreenLabel}
              </button>
              <Link to="/contact" onClick={() => setAccountOpen(false)} className={cn(MENU_ROW, "xl:hidden")}>
                <Headset className="h-4 w-4 text-muted-foreground" /> Contact &amp; support
              </Link>
              <button
                type="button"
                onClick={() => { setAccountOpen(false); confirmDiscard(() => { void logout(); }); }}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-sm text-destructive transition-colors hover:bg-destructive/10"
              >
                <LogOut className="h-4 w-4" /> Sign out
              </button>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <WorkspaceTabs />
    </header>
  );
}
