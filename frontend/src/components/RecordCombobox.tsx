import { useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  disabled?: boolean;
}

export function RecordCombobox({
  value, onChange, options, placeholder = "Select…", searchPlaceholder = "Type to search…",
  emptyText = "Nothing matches", disabled = false, id, className, onSearch, loading = false,
  createLabel, onCreate,
}: {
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
   * the lot on each keystroke. At forty records that is invisible; at the eight
   * hundred operators the business has it is a frozen list, which reads as "the
   * dropdown doesn't scroll" rather than as "the dropdown is busy".
   *
   * When supplied, cmdk's own filtering is switched OFF — otherwise it would
   * filter the server's results a second time, against a term the server has
   * already matched more broadly, and hide rows that legitimately matched.
   */
  onSearch?: (term: string) => void;
  loading?: boolean;
  /**
   * The "New …" line at the top of the list, e.g. "New supplier". The parent opens the record's
   * pop-up, saves and selects it, so nothing already typed on the form is lost.
   */
  createLabel?: string;
  onCreate?: (term: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);
  const serverSide = typeof onSearch === "function";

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

  return (
    /*
     * modal, because this box is used inside dialogs.
     *
     * A Radix Dialog wraps its content in react-remove-scroll, which blocks
     * wheel events everywhere except the subtree it is guarding. PopoverContent
     * is portaled to <body>, i.e. OUTSIDE that subtree — so the options list
     * scrolled by dragging its bar or by keyboard, but the mouse wheel over it
     * did nothing at all. With 555 operators behind this picker that made the
     * list feel frozen.
     *
     * A modal Popover mounts its own scroll manager for its content, which
     * registers the list as a legitimate scroll target and lets the wheel
     * through. It costs nothing outside a dialog.
     */
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "flex h-10 w-full items-center justify-between rounded-md border border-input bg-field px-3 py-2 text-sm",
            "ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className={cn("truncate text-left", !selected && "text-muted-foreground")}>
            {selected ? (
              <>
                {selected.label}
                {selected.hint && <span className="text-muted-foreground"> · {selected.hint}</span>}
              </>
            ) : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[--radix-popover-trigger-width] p-0"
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
      >
        <Command shouldFilter={!serverSide}>
          <CommandInput
            ref={searchRef}
            placeholder={searchPlaceholder}
            className="h-10"
            value={term}
            onValueChange={(v) => { setTerm(v); onSearch?.(v); }}
          />
          <CommandList className="max-h-64 overflow-y-auto">
            {onCreate && createLabel && (
              <CommandGroup>
                {/* The typed text is in the value so cmdk's filter never hides this line. */}
                <CommandItem value={`__new__ ${term}`} onSelect={() => { setOpen(false); onCreate(term.trim()); }} className="gap-2 text-primary">
                  <Plus className="h-4 w-4 shrink-0" /> {createLabel}
                </CommandItem>
              </CommandGroup>
            )}
            {loading ? (
              <div className="py-6 text-center text-sm text-muted-foreground">Searching…</div>
            ) : (
              <CommandEmpty className="py-6 text-center text-sm text-muted-foreground">{emptyText}</CommandEmpty>
            )}
            {groups.map(([heading, items]) => (
              <CommandGroup key={heading || "_"} heading={heading || undefined}>
                {items.map((o) => (
                  <CommandItem
                    key={o.value}
                    // Searchable text, not the id — see the note above. Ignored
                    // when the server is doing the filtering.
                    value={[o.label, o.hint, o.meta].filter(Boolean).join(" ")}
                    disabled={o.disabled}
                    onSelect={() => { onChange(o.value); setOpen(false); }}
                    className="gap-2"
                  >
                    <Check className={cn("h-4 w-4 shrink-0", o.value === value ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {o.label}
                        {o.hint && <span className="text-muted-foreground"> · {o.hint}</span>}
                      </span>
                      {o.meta && <span className="block truncate text-xs text-muted-foreground">{o.meta}</span>}
                    </span>
                    {o.badge && (
                      <span className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                        {o.badge}
                      </span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
