import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search, ChevronRight, LayoutDashboard, Users, Ticket, HardDrive,
  IndianRupee, UserCog, BarChart3, Settings, CalendarClock,
  ShoppingCart,
  ClipboardList,
} from "lucide-react";
import { sectionsForRole, ACTIVE_MODULE_STORAGE_KEY } from "@/lib/navigation";
import { useAuth } from "@/contexts/AuthContext";
import type { MenuItem, MenuSection } from "@/lib/navigation";
import { ACCENTS, MODULE } from "@/lib/accents";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface ModulesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Sections carry no icon of their own, so each gets a representative one. */
export const sectionIcons: Record<string, typeof LayoutDashboard> = {
  Overview:     LayoutDashboard,
  CRM:          Users,
  Operations:   Ticket,
  Inventory:    HardDrive,
  Purchase:     ClipboardList,
  Sales:        ShoppingCart,
  Billing:      IndianRupee,
  "Field Team": UserCog,
  "Human Resources": CalendarClock,
  Intelligence: BarChart3,
  System:       Settings,
};

/**
 * What each page is for, in the words someone would use to look for it.
 *
 * Shown as the row's tooltip. Titles alone are ambiguous once there are two
 * Dashboards and both a Sales Billing and a Purchase Billing.
 */
const pageDescriptions: Record<string, string> = {
  "/":                  "Pending follow-ups, ticket load and recharge collection",
  "/operators":         "The Local Cable Operators MP TV serves — each with their own customer list",
  "/customers":         "Every subscriber, Direct or via an Operator, with hub and connection type",
  "/tickets":           "Faults raised by technicians and operators, with escalation timers",
  "/hubs":              "Coverage areas and their radius — the map behind technician assignment",
  "/inventory/assets":  "Headend equipment and technician kit — what MP TV owns and who is carrying it",
  "/purchase-requests": "Ask for goods — what is needed and by when. Somebody else confirms it as an order",
  "/inventory/purchases": "Confirm requests as purchase orders, send them to the vendor, receive and pay",
  "/inventory/material-approvals": "Material technicians used on jobs, waiting for the inventory manager to approve it out of stock",
  "/products":          "Sales items — set-top boxes, modems, cable",
  "/sales":             "ONTs and boxes going out to operators, one numbered unit at a time",
  "/sales/dues":        "What operators owe for credit sales, and cash paid in place of a box",
  "/inventory/stock":   "ONTs and boxes with their own numbers, and material measured rather than counted",
  "/recharges":         "Who has recharged this month and who has not, Direct and Operator",
  "/employees":         "The staff master — role, hub, statutory identifiers and bank details",
  "/hr/attendance":     "Daily attendance register — who was in, late, on leave or absent",
  "/reports":           "Technician, Operator, Direct Customer and Hub reports",
  "/user-management":   "Logins and role-based access across every module",
  "/settings":          "Company details, bill terms & conditions and ticket escalation timers",
};

type SearchResult =
  | { kind: "module"; section: MenuSection }
  | { kind: "item"; item: MenuItem; parent: MenuSection };

export function ModulesDialog({ open, onOpenChange }: ModulesDialogProps) {
  const { staffRole, modules } = useAuth();
  const navigate = useNavigate();

  const [query, setQuery] = useState("");
  /** The module whose areas fill the right pane, by label. */
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Overview is a single page, not a module to browse into.
  const displaySections = useMemo(
    () => sectionsForRole(staffRole, modules).filter((s) => s.label !== "Overview" && s.items.length > 0),
    [staffRole, modules],
  );

  // Default the right pane to the first module so it is never empty, and clear
  // a stale query so reopening does not show the last search.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveLabel(displaySections[0]?.label ?? null);
    }
  }, [open, displaySections]);

  const handleItemClick = (url: string, sectionLabel: string) => {
    localStorage.setItem(ACTIVE_MODULE_STORAGE_KEY, sectionLabel);
    navigate(url);
    onOpenChange(false);
  };

  const activeSection =
    displaySections.find((s) => s.label === activeLabel) ?? displaySections[0];

  /** Arrows move between module rows; Enter opens the focused one. */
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

  /** Searches module names and page names, so either way in works. */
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
  const accentOfSection = (label: string) => ACCENTS[MODULE[label] ?? "slate"];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* overflow-y-hidden is not redundant beside overflow-hidden: DialogContent
          sets overflow-y-auto on itself, and tailwind-merge treats `overflow`
          and `overflow-y` as separate groups, so only a same-axis class can
          override it. Without this the panel and the list both scroll. */}
      <DialogContent className="max-w-4xl h-[85vh] flex flex-col overflow-hidden overflow-y-hidden">
        <DialogHeader>
          <DialogTitle>Select a module</DialogTitle>
          <DialogDescription>Choose an area to load in the sidebar</DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search modules and areas…"
            className="pl-9"
            aria-label="Search modules and areas"
          />
        </div>

        {searching ? (
          // A flat list while searching: two panes would make you pick a module
          // before seeing whether the thing you typed is in it.
          <div className="flex-1 min-h-0 overflow-y-auto py-2 space-y-0.5 eco-float-scroll">
            {results.map((r) => {
              const isModule = r.kind === "module";
              const section = isModule ? r.section : r.parent;
              const a = accentOfSection(section.label);
              const Icon = isModule
                ? (sectionIcons[section.label] ?? section.items[0]?.icon ?? LayoutDashboard)
                : r.item.icon;
              const label = isModule ? section.label : r.item.title;
              const url = isModule ? section.items[0]?.url : r.item.url;
              return (
                <button
                  key={`${r.kind}-${label}-${url}`}
                  onClick={() => url && handleItemClick(url, section.label)}
                  title={!isModule ? pageDescriptions[r.item.url] ?? r.item.title : undefined}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-muted/40 transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", a.tile)}>
                    <Icon className={cn("h-4 w-4", a.icon)} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className={cn("block text-sm truncate", isModule ? "font-medium text-foreground" : "text-card-foreground")}>
                      {label}
                    </span>
                    <span className="block text-xs text-muted-foreground truncate">
                      {isModule
                        ? `Module · ${section.items.length} areas`
                        : (pageDescriptions[r.item.url] ?? `in ${section.label}`)}
                    </span>
                  </span>
                </button>
              );
            })}
            {results.length === 0 && (
              <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                No module or area matches “{query.trim()}”
              </p>
            )}
          </div>
        ) : (
          // Two panes: modules left, that module's areas right. The left list
          // never reflows — hovering a module only swaps the right pane — so
          // the row you are aiming at cannot move out from under the pointer.
          <div className="flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-[minmax(200px,1fr)_1.4fr] gap-4 py-4 overflow-hidden">
            <div className="space-y-1 overflow-y-auto min-h-0 pr-1 eco-float-scroll">
              {displaySections.map((section, idx) => {
                const a = accentOfSection(section.label);
                const Icon = sectionIcons[section.label] ?? section.items[0]?.icon ?? LayoutDashboard;
                const count = section.items.length;
                const isActive = activeSection?.label === section.label;
                return (
                  <button
                    key={section.label}
                    ref={(el) => { rowRefs.current[idx] = el; }}
                    onMouseEnter={() => setActiveLabel(section.label)}
                    onFocus={() => setActiveLabel(section.label)}
                    // With a pointer, one click opens the module. On touch there
                    // is no hover to preview with, so the first tap reveals the
                    // areas and a second opens.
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
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", a.tile)}>
                      <Icon className={cn("h-5 w-5", a.icon)} />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium text-foreground truncate">{section.label}</span>
                      <span className="block text-xs text-muted-foreground">
                        {count} {count === 1 ? "area" : "areas"}
                      </span>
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
                    onClick={() => activeSection.items[0] && handleItemClick(activeSection.items[0].url, activeSection.label)}
                    className="w-full flex items-center justify-between px-3 pt-1.5 pb-2 group focus-visible:outline-none"
                    title={`Open ${activeSection.label}`}
                  >
                    <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground group-hover:text-primary transition-colors">
                      {activeSection.label}
                    </span>
                    <span className="text-xs text-primary opacity-0 group-hover:opacity-100 transition-opacity">
                      Open →
                    </span>
                  </button>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                    {activeSection.items.map((item) => {
                      const ItemIcon = item.icon;
                      const a = accentOfSection(activeSection.label);
                      return (
                        <button
                          key={item.url}
                          onClick={() => handleItemClick(item.url, activeSection.label)}
                          title={pageDescriptions[item.url] ?? item.title}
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
