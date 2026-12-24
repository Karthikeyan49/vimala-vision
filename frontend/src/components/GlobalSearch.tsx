import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command as CommandPrimitive } from "cmdk";
import { Boxes, Loader2, Search } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { sectionsForRole, type MenuItem } from "@/lib/navigation";
import { globalSearch, MIN_QUERY, type SearchGroup } from "@/lib/api/globalSearch";

/** Every typed word has to be in the row; near-misses only get in the way. */
const matches = (value: string, typed: string): number => (typed.toLowerCase().split(/\s+/).every((w) => value.toLowerCase().includes(w)) ? 1 : 0);
const ROW = "cursor-pointer gap-3 rounded-md px-2.5 py-2 data-[selected='true']:bg-primary/10";
const HEADING = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide";
const PLACEHOLDER = "Search customers, tickets, items, staff and pages…";

/**
 * Search from the header (Ctrl+K, lib/keyboard). Records come from one request to /admin/search;
 * the pages this login can open are listed underneath. The popup opens on the search bar itself.
 */
export function GlobalSearch({ compact = false }: { compact?: boolean }) {
  const { staffRole, modules: granted } = useAuth();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const navigate = useNavigate();
  const sections = sectionsForRole(staffRole, granted);
  const go = (url: string) => {
    setOpen(false);
    navigate(url);
  };

  const trigger = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  // On the search bar itself; on a phone it takes the width of the screen.
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const r = compact ? undefined : trigger.current?.getBoundingClientRect();
      const width = r ? Math.min(Math.max(r.width, 600), window.innerWidth - 32) : window.innerWidth - 24;
      const middle = r ? r.left + r.width / 2 : window.innerWidth / 2;
      setPlace({ width, left: Math.max(12, Math.min(middle - width / 2, window.innerWidth - width - 12)), top: r ? Math.max(8, r.top - 4) : 12 });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, compact]);

  useEffect(() => {
    // The bar and the phone's icon are both on the page; only the one in view answers the shortcut.
    const onOpen = () => { if (window.matchMedia("(min-width: 640px)").matches !== compact) setOpen((v) => !v); };
    window.addEventListener("erp-keyboard-search", onOpen);
    return () => window.removeEventListener("erp-keyboard-search", onOpen);
  }, [compact]);

  // Debounced; every superseded request is aborted so a slow early answer never overwrites a newer one.
  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_QUERY) {
      setGroups([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const timer = window.setTimeout(() => {
      globalSearch(q, controller.signal)
        .then((next) => { if (!controller.signal.aborted) setGroups(next); })
        .catch(() => {
          if (controller.signal.aborted) return;
          setGroups([]);
          setFailed(true);
        })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);

  useEffect(() => {
    if (!open) { setQuery(""); setGroups([]); setFailed(false); }
  }, [open]);

  const typed = query.trim();
  const tooShort = typed.length > 0 && typed.length < MIN_QUERY;
  const pageRow = (item: MenuItem, module: string, withModule: boolean) => (
    <CommandItem key={`${module}-${item.url}`} value={`go ${module} ${item.title}`} onSelect={() => go(item.url)} className={ROW}>
      <item.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate text-foreground">{item.title}</span>
      {withModule && <span className="shrink-0 text-xs text-muted-foreground">{module}</span>}
    </CommandItem>
  );

  return (
    <>
      {compact ? (
        <button ref={trigger} type="button" onClick={() => setOpen(true)} title="Search (Ctrl+K)" aria-label="Search everything"
          className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Search className="h-5 w-5" />
        </button>
      ) : (
        <button ref={trigger} type="button" onClick={() => setOpen(true)} title="Search (Ctrl+K)" aria-label="Search everything"
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-input bg-field px-3 py-2 text-sm text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground">
          <Search className="h-4 w-4 shrink-0" />
          <span className="flex-1 truncate text-left">{PLACEHOLDER}</span>
          <kbd className="hidden shrink-0 rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium lg:inline">Ctrl K</kbd>
        </button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPortal>
          <DialogOverlay />
          <DialogPrimitive.Content aria-describedby={undefined} style={place}
            className="fixed z-50 overflow-hidden rounded-lg border border-border bg-popover shadow-2xl duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-2">
            <DialogPrimitive.Title className="sr-only">Search everything</DialogPrimitive.Title>
            <Command filter={matches} loop className="h-auto rounded-none">
              <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
                <Search className="h-[18px] w-[18px] shrink-0 text-primary" />
                <CommandPrimitive.Input value={query} onValueChange={(value) => { setQuery(value); }} placeholder={PLACEHOLDER}
                  className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground" />
                <DialogPrimitive.Close className="shrink-0 cursor-pointer rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground" aria-label="Close search">Esc</DialogPrimitive.Close>
              </div>
              <CommandList className="eco-float-scroll max-h-[min(60vh,26rem)] scroll-py-2 p-1.5 text-muted-foreground">
                {loading && <div className="flex items-center gap-2 px-2.5 py-3 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</div>}
                {failed && !loading && <p className="px-2.5 py-3 text-sm text-destructive">Search is not available right now.</p>}
                {!loading && !failed && <CommandEmpty>{tooShort ? `Type at least ${MIN_QUERY} characters.` : "Nothing matches that."}</CommandEmpty>}
                {groups.map((group) => (
                  <CommandGroup key={group.type} heading={group.label} className={HEADING}>
                    {group.items.map((hit) => (
                      // The typed text is part of the value: the server already decided this row
                      // matches, so cmdk's own filter must not hide it again.
                      <CommandItem key={`${group.type}-${hit.id}`} value={`${group.type} ${hit.id} ${hit.title} ${hit.subtitle} ${typed}`} onSelect={() => go(hit.url)} className={ROW}>
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><Boxes className="h-4 w-4" /></span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground" title={hit.title}>{hit.title}</p>
                          <p className="truncate text-xs text-muted-foreground" title={hit.subtitle}>{hit.subtitle}</p>
                        </div>
                        {hit.meta && <span className="shrink-0 text-xs text-muted-foreground">{hit.meta}</span>}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
                {typed ? (
                  <CommandGroup heading="Pages" className={HEADING}>{sections.flatMap((s) => s.items.map((i) => pageRow(i, s.label, true)))}</CommandGroup>
                ) : (
                  sections.map((s) => <CommandGroup key={s.label} heading={s.label} className={HEADING}>{s.items.map((i) => pageRow(i, s.label, false))}</CommandGroup>)
                )}
              </CommandList>
              <div className="hidden items-center gap-4 border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground sm:flex">
                {[["↑ ↓", "Move"], ["Enter", "Open"], ["Esc", "Close"]].map(([k, what]) => (
                  <span key={k} className="flex items-center gap-1.5"><kbd className="rounded border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium">{k}</kbd> {what}</span>
                ))}
              </div>
            </Command>
          </DialogPrimitive.Content>
        </DialogPortal>
      </Dialog>
    </>
  );
}
