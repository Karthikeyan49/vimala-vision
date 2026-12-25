import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useFormTouch } from "@/components/erp/useTouchedForm";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DialogPopoverContainer } from "@/components/ui/dialog";
import { useFieldAria } from "@/lib/fieldLabel";
import { cn } from "@/lib/utils";

/**
 * A select you can type into, for picking one record out of many.
 *
 * A plain <Select> is fine for six statuses and useless for seven hundred
 * customers — you cannot find "Nithya V" by scrolling, and the code and phone
 * number people actually search by are not in the label at all.
 *
 * Note the `value` given to CommandItem. cmdk runs its own filter over that
 * string, not over what is rendered, so anything meant to be searchable has to
 * be in it — label, code and phone together. Setting it to the record id (the
 * obvious thing) makes every search return nothing.
 */
export interface ComboOption {
  /** The value stored in the form — usually a record id as a string. */
  value: string;
  label: string;
  /** Code shown beside the name and included in the search text. */
  hint?: string | null;
  /** Second line — phone, area, hub. Also searchable. */
  meta?: string | null;
  /** Optional grouping heading. Options sharing one are rendered together. */
  group?: string;
  /** Small tag on the right of the row — which KIND of record this is. */
  badge?: string;
  /** A figure on the right of the row, such as what is left in stock. */
  aside?: string | null;
  disabled?: boolean;
}

export function RecordCombobox({
  value, onChange, options, placeholder = "Select…", searchPlaceholder = "Type to search…",
  emptyText = "Nothing matches", disabled = false, id, className, onSearch, loading = false, selectedOption, action, searchable = true,
  "aria-label": ariaLabel, onLoadMore, hasMore = false, total, loadedCount, resetOnClose = false,
}: {
  /** Empty the search box when the list closes, so it opens fresh next time. */
  resetOnClose?: boolean;
  /** For a dropdown with no Field around it (a cell of a line table). Inside a Field the Field's label names it. */
  "aria-label"?: string;
  value: string;
  onChange: (value: string) => void;
  options: ComboOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  /**
   * Hand the typed term to the parent and let the SERVER find the matches.
   *
   * Without this the parent must load every candidate up front and cmdk filters
   * the lot on each keystroke. At forty records that is invisible; at thousands of
   * customers it is a frozen list, which reads as "the
   * dropdown doesn't scroll" rather than as "the dropdown is busy".
   *
   * When supplied, cmdk's own filtering is switched OFF — otherwise it would
   * filter the server's results a second time, against a term the server has
   * already matched more broadly, and hide rows that legitimately matched.
   */
  onSearch?: (term: string) => void;
  loading?: boolean;
  /** Optional server paging; existing local comboboxes need none of these. */
  onLoadMore?: () => void;
  hasMore?: boolean;
  total?: number;
  /** When options also contain a local entry such as "Nobody yet". */
  loadedCount?: number;
  /** What to show for `value` when a server search has moved `options` on and the chosen record is no longer among them. */
  selectedOption?: ComboOption | null;
  /** A short list needs no search box: the options are the whole choice. */
  searchable?: boolean;
  /** The first line of the list, e.g. "New supplier": closes the list, then runs with what was typed. */
  action?: {
    label: string; icon?: ReactNode; onSelect: (term: string) => void;
    /** It acts on the typed term: pressed with nothing typed, it keeps the list open and puts the caret in the search box. */
    needsTerm?: boolean;
  };
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const dialogContainer = useContext(DialogPopoverContainer);
  // Set when "+ New …" closes the list to open something else (a dialog): focus must not jump back to this box.
  const actionOpened = useRef(false);
  const touch = useFormTouch();
  // Named by the Field around it plus its own text (the chosen value), unless given a label (lib/fieldLabel.ts).
  const autoId = useId();
  const triggerId = id ?? autoId;
  const valueId = `${triggerId}-value`;
  const fieldAria = useFieldAria({ "aria-label": ariaLabel }, valueId);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // A state-held element, not a ref: the popover's content mounts a render after `open` turns true, so an effect keyed on `open` would find no sentinel yet.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const selected = useMemo(
    () => options.find((o) => o.value === value) ?? (selectedOption && selectedOption.value === value ? selectedOption : undefined),
    [options, value, selectedOption],
  );
  const serverSide = typeof onSearch === "function";
  const canLoadMore = hasMore && !!onLoadMore;
  useEffect(() => {
    if (open || !resetOnClose || !term) return;
    setTerm("");
    onSearch?.("");
  }, [open, resetOnClose, term, onSearch]);
  useEffect(() => {
    if (!canLoadMore || loading || !sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore?.();
    }, { root: listRef.current, rootMargin: "0px 0px 80px 0px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, canLoadMore, loading, onLoadMore, options.length]);

  // Group headings, in the order the groups first appear.
  const groups = useMemo(() => {
    const out = new Map<string, ComboOption[]>();
    for (const o of options) {
      const key = o.group ?? "";
      if (!out.has(key)) out.set(key, []);
      out.get(key)!.push(o);
    }
    return [...out.entries()];
  }, [options]);

  /** `needsTerm` takes the typed words as the value, here and now; any other action opens something of its own once the list has closed. */
  const runAction = () => {
    if (!action) return;
    if (action.needsTerm) {
      // A dead click reads as a broken dropdown: with nothing typed, send the caret to the box to type in.
      if (!term.trim()) { searchRef.current?.focus(); return; }
      touch();
      action.onSelect(term);
      setOpen(false);
      return;
    }
    actionOpened.current = true;
    setOpen(false);
    setTimeout(() => action.onSelect(term), 0);
  };

  return (
    // A picker inside a form dialog shares its scroll scope, so the next click can reach another field.
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (v && !serverSide) setTerm(""); }} modal={!dialogContainer}>
      <PopoverTrigger asChild>
        <button
          id={triggerId}
          aria-label={ariaLabel}
          {...fieldAria}
          type="button"
          role="combobox"
          aria-expanded={open}
          data-placeholder={selected ? undefined : ""}
          disabled={disabled}
          className={cn(
            "flex h-10 w-full cursor-pointer items-center justify-between rounded-md border border-input bg-field px-3 py-2 text-sm transition-colors",
            "hover:border-primary/60 ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
            "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-input",
            className,
          )}
        >
          {/* A long name cut off in a narrow box shows in full on hover. */}
          <span id={valueId} title={selected && typeof selected.label === "string" ? [selected.label, selected.hint, selected.meta].filter((x) => typeof x === "string" && x).join(" · ") : (placeholder || undefined)}
            className={cn("min-w-0 truncate text-left", !selected && "text-muted-foreground")}>
            {selected ? (
              <>
                {selected.label}
                {selected.hint && <span className="text-muted-foreground"> · {selected.hint}</span>}
                {selected.meta && <span className="text-muted-foreground"> · {selected.meta}</span>}
              </>
            ) : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        container={dialogContainer?.current}
        className="min-w-[--radix-popover-trigger-width] w-auto max-w-[min(26rem,calc(100vw-1rem))] p-0"
        align="start"
        /*
         * Put the caret in the search box, by hand.
         *
         * `preventDefault` cancels Radix's own "focus the first tabbable node",
         * which is what kept a click on an option from reaching the surrounding
         * dialog. Cancelling it also left focus on the trigger button, and the
         * input's `autoFocus` did not survive the popover's mount — so opening
         * the dropdown and typing did nothing until you clicked the search box
         * a second time. Focus it outright instead: click once, then type.
         */
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
        // Closing returns focus to this box, except after "+ New …": the dialog it opens keeps the focus (QA1-S1).
        onCloseAutoFocus={(event) => {
          if (actionOpened.current) { event.preventDefault(); actionOpened.current = false; }
        }}
      >
        <Command shouldFilter={!serverSide} onKeyDownCapture={(event) => {
          // Nothing in the list fits what was typed: Enter takes the "New …" line.
          if (event.key === "Enter" && action && term.trim() && !loading && event.target === searchRef.current && !listRef.current?.querySelector("[cmdk-item]")) {
            event.preventDefault();
            event.stopPropagation();
            runAction();
            return;
          }
          if (event.key !== "ArrowDown" || !canLoadMore) return;
          const items = listRef.current?.querySelectorAll<HTMLElement>('[cmdk-item]:not([aria-disabled="true"])');
          const last = items?.[items.length - 1];
          if (last?.getAttribute("aria-selected") === "true") {
            // Keep the last result selected instead of wrapping to the top while another page arrives.
            event.preventDefault();
            event.stopPropagation();
            if (!loading) onLoadMore?.();
          }
        }}>
          {searchable && <CommandInput
            ref={searchRef}
            placeholder={searchPlaceholder}
            className="h-10"
            value={serverSide ? term : undefined}
            onValueChange={(v) => { setTerm(v); onSearch?.(v); }}
          />}
          {/* "New …" is the first line, under the search box (owner, 28.09.2026) — a button,
              not a list row, so typing still highlights the first match and Enter picks it. */}
          {action && (
            <button
              type="button"
              onClick={runAction}
              className="flex w-full cursor-pointer items-center gap-2 border-b px-3 py-2.5 text-left text-sm font-medium text-primary transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            >
              {action.icon}
              {action.label}
            </button>
          )}
          <CommandList ref={listRef} className="max-h-72 overflow-y-auto" aria-busy={loading}>
            {loading ? (
              <div className="py-6 text-center text-sm text-muted-foreground">Searching…</div>
            ) : (
              <CommandEmpty className="py-6 text-center text-sm text-muted-foreground">{emptyText}</CommandEmpty>
            )}
            {/* While the server searches, the last term's rows would read as this term's answer. */}
            {!(loading && serverSide && !canLoadMore) && groups.map(([heading, items]) => (
              <CommandGroup key={heading || "_"} heading={heading || undefined}>
                {items.map((o) => (
                  <CommandItem
                    key={o.value}
                    // Searchable text, not the id — see the note above. Ignored
                    // when the server is doing the filtering.
                    value={[o.label, o.hint, o.meta].filter(Boolean).join(" ")}
                    disabled={o.disabled}
                    onSelect={() => { if (o.value !== value) touch(); onChange(o.value); setOpen(false); }}
                    // Belt and suspenders: with server-side filtering (shouldFilter=false)
                    // cmdk can miss a pointer selection, so a plain click selects too.
                    // onChange with the same value and closing twice are both harmless.
                    onClick={() => { if (!o.disabled) { if (o.value !== value) touch(); onChange(o.value); setOpen(false); } }}
                    className="gap-2"
                  >
                    <Check className={cn("h-4 w-4 shrink-0", o.value === value ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words leading-snug" title={typeof o.label === "string" ? [o.label, typeof o.hint === "string" ? o.hint : ""].filter(Boolean).join(" · ") : undefined}>
                        {o.label}
                        {o.hint && <span className="text-muted-foreground"> · {o.hint}</span>}
                      </span>
                      {o.meta && <span className="block truncate text-xs text-muted-foreground" title={typeof o.meta === "string" ? o.meta : undefined}>{o.meta}</span>}
                    </span>
                    {o.aside && <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">{o.aside}</span>}
                    {o.badge && (
                      <span className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                        {o.badge}
                      </span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {canLoadMore && (
              <div className="border-t px-3 py-2">
                <div ref={setSentinel} aria-hidden="true" className="h-px" />
                <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
                  Showing {loadedCount ?? options.length} of {total ?? options.length} — type to narrow
                </p>
                <button type="button" disabled={loading} onClick={() => onLoadMore?.()}
                  className="mt-1 w-full rounded px-2 py-1.5 text-left text-sm font-medium text-primary hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50">
                  Show more
                </button>
              </div>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
