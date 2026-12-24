import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command as CommandPrimitive } from "cmdk";
import {
  Barcode, BookOpen, Boxes, ClipboardCheck, ClipboardList, FileText, IndianRupee, ListTodo, Package, PackageCheck, Receipt, Scale, Scissors, School, ScrollText,
  Loader2, Search, ShoppingCart, Truck, Undo2, UserRound, Wallet, type LucideIcon,
} from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { pagesForUser } from "@/lib/navigation";
import { isAbortError } from "@/lib/api/client";
import { SEARCH_MIN_CHARS, searchApi, type SearchHit } from "@/lib/api/search";

const EMPTY: SearchHit[] = [];

/** One glyph per group the server answers with (backend SearchController). */
const GROUP_ICON: Record<string, LucideIcon> = {
  Items: Package, "Piece barcodes": Barcode, "Fabric rolls": ScrollText, Customers: UserRound, Suppliers: Truck, Schools: School, Approvals: ClipboardCheck,
  "Purchase orders": ShoppingCart, "Goods receipts": PackageCheck, RFQs: Scale, "Purchase returns": Undo2, Requisitions: ClipboardList, "Sales orders": ClipboardList,
  Dispatches: Truck, "Sales returns": Undo2, "Work cards": Scissors, "School job cards": BookOpen, Transfers: Truck, "Stock counts": Boxes,
  "Counter bills": Receipt, Invoices: FileText, "Supplier bills": FileText, Payments: IndianRupee, "Debit notes": FileText, Expenses: Wallet, Tasks: ListTodo,
};
/** The server sends customers and suppliers together as "Contacts"; the page a row opens tells which it is. */
const groupOf = (h: SearchHit) => (h.group !== "Contacts" ? h.group : h.url.startsWith("/sales/") ? "Customers" : "Suppliers");
/** Every typed word has to be in the row; near-misses only get in the way. */
const matches = (value: string, typed: string): number => (typed.toLowerCase().split(/\s+/).every((w) => value.toLowerCase().includes(w)) ? 1 : 0);
const ROW = "cursor-pointer gap-3 rounded-md px-2.5 py-2 data-[selected='true']:bg-primary/10";
const HEADING = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide";

/**
 * Search from the header (Ctrl+K, lib/keyboard): an SKU, barcode, item or party name, a
 * mobile number or a document number (PO-, WO-, SO-, TR-, bill) in one request
 * to /search; the pages the user can open are listed underneath. The popup opens on the search bar itself.
 */
export function GlobalSearch({ compact = false }: { compact?: boolean }) {
  const { permissions } = useAuth();
  const searchesRecords = permissions.length > 0;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scanned, setScanned] = useState<{ code: string } | null>(null);
  const [result, setResult] = useState<SearchHit[]>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const navigate = useNavigate();
  const pages = useMemo(() => pagesForUser(permissions), [permissions]);
  const go = useCallback((url: string) => {
    setOpen(false);
    navigate(url);
  }, [navigate]);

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

  // Debounced; every superseded request is aborted so a slow early answer can
  // never overwrite a newer one.
  useEffect(() => {
    const q = query.trim();
    if (!searchesRecords || q.length < SEARCH_MIN_CHARS) {
      setResult(EMPTY);
      setLoading(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const timer = window.setTimeout(() => {
      searchApi
        .global(q, controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return;
          if (scanned?.code === q && next.length === 1) go(next[0].url);
          else setResult(next);
        })
        .catch((error: unknown) => {
          if (isAbortError(error) || controller.signal.aborted) return;
          setResult(EMPTY);
          setFailed(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchesRecords, scanned, go]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setScanned(null);
      setResult(EMPTY);
      setFailed(false);
    }
  }, [open]);

  const typed = query.trim();
  const tooShort = searchesRecords && typed.length > 0 && typed.length < SEARCH_MIN_CHARS;
  const placeholder = "Search items, schools, customers, orders, bills…";
  const supportedHint = "Also finds exact numbers and barcodes: SKU, 2G piece, RL- roll, PO-, REQ-, RFQ-, GRN-, PRN-, SO-, DC-, WO-, SPP-, TR-, SC-, INV-, PAY-, DN-, EXP-, APR-, TSK-.";
  const groups = useMemo(() => {
    const by = new Map<string, SearchHit[]>();
    for (const h of result) by.set(groupOf(h), [...(by.get(groupOf(h)) ?? []), h]);
    return [...by];
  }, [result]);
  const modules = useMemo(() => {
    const by = new Map<string, typeof pages>();
    for (const p of pages) by.set(p.group, [...(by.get(p.group) ?? []), p]);
    return [...by];
  }, [pages]);
  const pageRow = (p: (typeof pages)[number], withModule: boolean) => (
    <CommandItem key={p.url} value={`go ${p.group} ${p.title} ${p.code ?? ""}`} onSelect={() => go(p.url)} className={ROW}>
      <p.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate text-foreground">{p.title}</span>
      {withModule && <span className="shrink-0 text-xs text-muted-foreground">{p.group}</span>}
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
          <span className="flex-1 truncate text-left">{placeholder}</span>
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
                <CommandPrimitive.Input value={query} onValueChange={(value) => { setScanned(null); setQuery(value); }} placeholder={placeholder}
                  className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground" />
                {searchesRecords && <CameraScanButton onScan={(code) => { setScanned({ code }); setQuery(code); }} />}
                <DialogPrimitive.Close className="shrink-0 cursor-pointer rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground" aria-label="Close search">Esc</DialogPrimitive.Close>
              </div>
              <CommandList className="eco-float-scroll max-h-[min(60vh,26rem)] scroll-py-2 p-1.5 text-muted-foreground">
                {typed.length < SEARCH_MIN_CHARS && <p className="px-2.5 pb-1 pt-2 text-[11px] text-muted-foreground">{supportedHint}</p>}
                {loading && <div className="flex items-center gap-2 px-2.5 py-3 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</div>}
                {failed && !loading && <p className="px-2.5 py-3 text-sm text-destructive">Search is not available right now.</p>}
                {!loading && !failed && <CommandEmpty>{tooShort ? `Type at least ${SEARCH_MIN_CHARS} characters.` : "Nothing matches that."}</CommandEmpty>}
                {groups.map(([group, rows]) => {
                  const Icon = GROUP_ICON[group] ?? Search;
                  return (
                    <CommandGroup key={group} heading={group} className={HEADING}>
                      {rows.map((hit) => (
                        // The typed text is part of the value: the server already decided this row
                        // matches, so cmdk's own filter must not hide it again.
                        <CommandItem key={`${hit.url}-${hit.title}`} value={`${group} ${hit.url} ${hit.title} ${hit.subtitle} ${typed}`} onSelect={() => go(hit.url)} className={ROW}>
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span>
                          <div className="min-w-0 flex-1">
                            <p className="flex items-center gap-1.5 text-sm font-medium text-foreground" title={hit.title}>
                              <span className="truncate">{hit.title}</span>
                              {hit.exact && <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">Exact</span>}
                            </p>
                            <p className="truncate text-xs text-muted-foreground" title={hit.subtitle}>{hit.subtitle}</p>
                          </div>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  );
                })}
                {typed ? <CommandGroup heading="Pages" className={HEADING}>{pages.map((p) => pageRow(p, true))}</CommandGroup>
                  : modules.map(([name, list]) => <CommandGroup key={name} heading={name} className={HEADING}>{list.map((p) => pageRow(p, false))}</CommandGroup>)}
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
