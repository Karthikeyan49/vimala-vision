import React, { useState, createContext } from "react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { KeyboardProvider } from "@/lib/keyboard/KeyboardProvider";
import { RelatedTabs } from "@/components/RelatedTabs";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import { TopNavbar } from "@/components/TopNavbar";
import { ModulesDialog } from "@/components/ModulesDialog";
import { DialogHost } from "@/components/erp/DialogHost";

interface DashboardLayoutContextType {
  modulesDialogOpen: boolean;
  setModulesDialogOpen: (open: boolean) => void;
}

export const DashboardLayoutContext = createContext<DashboardLayoutContextType | undefined>(
  undefined
);

export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [modulesDialogOpen, setModulesDialogOpen] = useState(false);

  // The wheel used to be hijacked over any wide table: scrolling down with the
  // pointer over a table moved it sideways instead, so the page stopped
  // scrolling wherever a table happened to be under the cursor. The wheel now
  // does one thing — move the page up and down. Sideways is the floating
  // scrollbar's job, which is a control you aim at deliberately.

  /* --sidebar-width-icon: a deliberate override of shadcn's 3rem collapsed rail.
     5.25rem (84px) is sized to the longest single word a nav label can
     contain — "Compliance", "Components" at 10px — so the collapsed rail
     shows a whole word under each glyph rather than clipping one.
     Narrower and the names lose their tails; wider and it stops being a
     rail. Do not revert it to the default.
     Set here rather than in ui/sidebar.tsx, which is a vendored file. */
  return (
      <SidebarProvider
        style={{ "--sidebar-width-icon": "5.25rem" } as React.CSSProperties}
        /*
         * `h-svh overflow-hidden` on the wrapper, overriding the vendored
         * `min-h-svh`.
         *
         * This is the second scrollbar. The wrapper was min-height only, so it
         * could grow past the viewport, and the box inside it was sized in `vh`
         * while the wrapper was sized in `svh`. Those two units are equal only
         * when the browser is drawing no collapsible chrome; the moment they
         * differ — mobile toolbars, some zoom levels — the 100vh child is taller
         * than the 100svh wrapper, the wrapper stretches to fit, and the WINDOW
         * gains a scrollbar of its own alongside the one on <main>. Two bars,
         * the outer one moving the page by only the few pixels of difference.
         *
         * Clamping the wrapper to the same unit as its child leaves exactly one
         * scroll container: <main>.
         */
        className="h-svh overflow-hidden"
      >
        <DashboardLayoutContext.Provider value={{ modulesDialogOpen, setModulesDialogOpen }}>
          {/* h-full + overflow-hidden makes <main> the scroll container (not the
              window), so sticky/floating sidebars inside pages actually pin, and
              the top navbar + app sidebar stay fixed while content scrolls.
              h-full, not h-screen — see the unit note on SidebarProvider above. */}
          <div className="h-full overflow-hidden flex w-full">
            <AppSidebar />
            <div className="flex-1 flex flex-col min-w-0">
              <TopNavbar />
              <main className="flex-1 overflow-auto p-4 md:p-6">
                <RelatedTabs />
                {children}
              </main>
            </div>
          </div>
          <ModulesDialog open={modulesDialogOpen} onOpenChange={setModulesDialogOpen} />
          {/* Mounted once, above the routes: the dialog that asks before a
              half-filled form is thrown away. Forms register their dirty state
              with useUnsavedChanges() and call useDiscardConfirm() at their
              exits; with nothing dirty this renders nothing and costs nothing. */}
          <UnsavedChangesGuard />
          <DialogHost />
          <KeyboardProvider />
        </DashboardLayoutContext.Provider>
      </SidebarProvider>
  );
}
