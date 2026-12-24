import React, { useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import { PrintPreviewHost } from "@/components/PrintPreviewDialog";
import { KeyboardProvider } from "@/lib/keyboard/KeyboardProvider";
import { TopNavbar } from "@/components/TopNavbar";
import { ModulesDialog } from "@/components/ModulesDialog";
import { DashboardLayoutContext } from "@/contexts/DashboardLayoutContext";

/**
 * The shell every signed-in page renders in: sidebar, top bar
 * with workspace tabs, and one scroll container — <main>. Pages never render
 * their own sidebar or top bar, and never make themselves a second scroller.
 */
export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [modulesDialogOpen, setModulesDialogOpen] = useState(false);
  // <main> is the one scroller, so without this a new page opens wherever the last
  // one was scrolled to (a record opened from a link landed mid-form). A filter or
  // search changes only the query string and keeps the place.
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useLayoutEffect(() => { if (mainRef.current) mainRef.current.scrollTop = 0; }, [pathname]);
  // The counter needs the width: opening it folds the menu to icons, and leaving it brings the menu back as the
  // person had it. Opened by hand at the counter, it stays open until the counter is opened again.
  const counter = pathname === "/sales/pos";
  const [menuOpen, setMenuOpen] = useState(true);
  const [counterMenuOpen, setCounterMenuOpen] = useState(false);
  useLayoutEffect(() => { if (!counter) setCounterMenuOpen(false); }, [counter]);

  return (
    // 5.25rem collapsed rail (not shadcn's 3rem) so each item keeps a readable
    // label under its glyph. `h-svh overflow-hidden` leaves <main> as the only
    // scroll container — no second window scrollbar.
    <SidebarProvider open={counter ? counterMenuOpen : menuOpen} onOpenChange={counter ? setCounterMenuOpen : setMenuOpen}
      style={{ "--sidebar-width-icon": "5.25rem" } as React.CSSProperties} className="h-svh overflow-hidden">
      <DashboardLayoutContext.Provider value={{ modulesDialogOpen, setModulesDialogOpen }}>
        <div className="h-full overflow-hidden flex w-full">
          <AppSidebar />
          <div className="flex-1 flex flex-col min-w-0">
            <TopNavbar />
            <main ref={mainRef} className="flex-1 overflow-auto p-4 md:p-6">{children}</main>
          </div>
        </div>
        <ModulesDialog open={modulesDialogOpen} onOpenChange={setModulesDialogOpen} />
        {/* Asks before a half-filled form is thrown away. Forms register with
            useUnsavedChanges(); with nothing dirty this renders nothing. */}
        <UnsavedChangesGuard />
        <PrintPreviewHost />
        <KeyboardProvider />
      </DashboardLayoutContext.Provider>
    </SidebarProvider>
  );
}
