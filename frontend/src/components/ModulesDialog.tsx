import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import { BarChart3, ChevronRight, LayoutDashboard, MessageSquare, Search, Settings, Store, Ticket, UserCog, Users, Wallet, BookOpen } from "lucide-react";
import { ACTIVE_MODULE_STORAGE_KEY, sectionsForRole, type MenuItem, type MenuSection } from "@/lib/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { ACCENTS } from "@/lib/accents";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface ModulesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Sections carry no icon of their own, so each gets a representative one. */
export const sectionIcons: Record<string, LucideIcon> = {
  Dashboard: LayoutDashboard,
  Customers: Users,
  Tickets: Ticket,
  Recharge: Wallet,
  Store: Store,
  Accounts: BookOpen,
  Staff: UserCog,
  Messages: MessageSquare,
  Reports: BarChart3,
  Settings: Settings,
};

// "Areas" is a page of this system, so a module's entries are counted as pages.
const areas = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

type SearchResult = { kind: "module"; section: MenuSection } | { kind: "item"; item: MenuItem; parent: MenuSection };

/** The module switcher: modules on the left, that module's pages on the right. */
export function ModulesDialog({ open, onOpenChange }: ModulesDialogProps) {
  const { staffRole, modules } = useAuth();
  const navigate = useNavigate();

  const [query, setQuery] = useState("");
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Overview is a single page, not a module to browse into.
  const displaySections = useMemo(
    () => sectionsForRole(staffRole, modules).filter((s) => s.label !== "Dashboard" && s.items.length > 0),
    [staffRole, modules],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveLabel(displaySections[0]?.label ?? null);
    }
  }, [open, displaySections]);

  const handleItemClick = (url: string, sectionLabel: string) => {
    try {
      localStorage.setItem(ACTIVE_MODULE_STORAGE_KEY, sectionLabel);
    } catch {
      // Not remembering the module is harmless.
    }
    navigate(url);
    onOpenChange(false);
  };

  const activeSection = displaySections.find((s) => s.label === activeLabel) ?? displaySections[0];

  const onRowKeyDown = (e: React.KeyboardEvent, idx: number, section: MenuSection) => {
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(idx + 1, displaySections.length - 1);
    else if (e.key === "ArrowUp") next = Math.max(idx - 1, 0);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (section.items[0]) handleItemClick(section.items[0].url, section.label);
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      rowRefs.current[next]?.focus();
      setActiveLabel(displaySections[next].label);
    }
  };

  const results = useMemo<SearchResult[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out: SearchResult[] = [];
    for (const section of displaySections) {
      if (section.label.toLowerCase().includes(q)) out.push({ kind: "module", section });
    }
    for (const section of displaySections) {
      for (const item of section.items) {
        if (item.title.toLowerCase().includes(q)) out.push({ kind: "item", item, parent: section });
      }
    }
    return out;
  }, [query, displaySections]);

  const searching = query.trim().length > 0;
  // Every module in the app's own navy, like the buttons and the sidebar.
  const a = ACCENTS.brand;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl h-[85vh] flex flex-col overflow-hidden overflow-y-hidden">
        <DialogHeader>
          <DialogTitle>Select a module</DialogTitle>
          <DialogDescription>Choose a module to show in the side menu</DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search modules and pages…"
            className="pl-9"
            aria-label="Search modules and pages"
          />
        </div>

        {searching ? (
          <div className="flex-1 min-h-0 overflow-y-auto py-2 space-y-0.5 eco-float-scroll">
            {results.map((r) => {
              const isModule = r.kind === "module";
              const section = isModule ? r.section : r.parent;
              const Icon = isModule ? sectionIcons[section.label] ?? section.items[0]?.icon ?? LayoutDashboard : r.item.icon;
              const label = isModule ? section.label : r.item.title;
              const url = isModule ? section.items[0]?.url : r.item.url;
              return (
                <button
                  key={`${r.kind}-${label}-${url}`}
                  type="button"
                  onClick={() => url && handleItemClick(url, section.label)}
                  title={!isModule ? r.item.title : undefined}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-muted/40 transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", a.tile)}>
                    <Icon className={cn("h-4 w-4", a.icon)} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm", isModule ? "font-medium text-foreground" : "text-card-foreground")}>{label}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {isModule ? `Module · ${areas(section.items.length)}` : `in ${section.label}`}
                    </span>
                  </span>
                </button>
              );
            })}
            {results.length === 0 && (
              <p className="px-3 py-8 text-center text-sm text-muted-foreground">No module or page matches “{query.trim()}”</p>
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-[minmax(200px,1fr)_1.4fr] gap-4 py-4 overflow-hidden">
            <div className="space-y-1 overflow-y-auto min-h-0 pr-1 eco-float-scroll">
              {displaySections.map((section, idx) => {
                const Icon = sectionIcons[section.label] ?? section.items[0]?.icon ?? LayoutDashboard;
                const isActive = activeSection?.label === section.label;
                return (
                  <button
                    key={section.label}
                    type="button"
                    ref={(el) => {
                      rowRefs.current[idx] = el;
                    }}
                    onMouseEnter={() => setActiveLabel(section.label)}
                    onFocus={() => setActiveLabel(section.label)}
                    onClick={() => {
                      const hasHover = window.matchMedia("(hover: hover)").matches;
                      if (hasHover || isActive) {
                        if (section.items[0]) handleItemClick(section.items[0].url, section.label);
                      } else {
                        setActiveLabel(section.label);
                      }
                    }}
                    onKeyDown={(e) => onRowKeyDown(e, idx, section)}
                    aria-current={isActive}
                    title={`Open ${section.label}`}
                    className={cn(
                      "w-full flex items-center gap-3 p-3 rounded-xl text-left transition-colors border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                      isActive ? cn(a.tile, a.border) : "border-transparent hover:bg-muted/40",
                    )}
                  >
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", isActive ? "bg-primary" : a.tile)}>
                      <Icon className={cn("h-5 w-5", isActive ? "text-primary-foreground" : a.icon)} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block truncate text-sm font-medium", isActive ? a.icon : "text-foreground")}>{section.label}</span>
                      <span className="block text-xs text-muted-foreground">{areas(section.items.length)}</span>
                    </span>
                    <ChevronRight className={cn("h-4 w-4 shrink-0", isActive ? a.icon : "text-muted-foreground/50")} />
                  </button>
                );
              })}
            </div>

            <div className="rounded-xl border bg-muted/20 p-2 overflow-y-auto min-h-0 self-start max-h-full eco-float-scroll">
              {activeSection && (
                <>
                  <button
                    type="button"
                    onClick={() => activeSection.items[0] && handleItemClick(activeSection.items[0].url, activeSection.label)}
                    className="group flex w-full cursor-pointer items-center justify-between rounded px-3 pb-2 pt-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    title={`Open ${activeSection.label}`}
                  >
                    <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground transition-colors group-hover:text-primary">{activeSection.label}</span>
                    <span className="text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100">Open →</span>
                  </button>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                    {activeSection.items.map((item) => {
                      const ItemIcon = item.icon;
                      return (
                        <button
                          key={item.url}
                          type="button"
                          onClick={() => handleItemClick(item.url, activeSection.label)}
                          title={item.title}
                          className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm text-card-foreground bg-card hover:bg-muted/40 hover:text-primary transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                        >
                          <ItemIcon className={cn("h-4 w-4 shrink-0", a.icon)} />
                          <span className="truncate">{item.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
