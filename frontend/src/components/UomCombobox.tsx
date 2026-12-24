import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { dropdownOptionsApi } from "@/lib/api/dropdownOptions";

/**
 * The unit a purchase line is bought in.
 *
 * ## Why this exists rather than the generic CreatableCombobox
 *
 * Two problems with the generic one on this field:
 *
 * 1. `mptv_uom` had no entry in that component's BUILT_IN_FALLBACKS, so the
 *    list was EMPTY until the API answered — and stayed empty for good if that
 *    call failed. A dropdown with nothing in it reads as "there are no units",
 *    which is what was reported.
 *
 * 2. The list the server seeds is ten short abbreviations, and the desk is
 *    reading units off a supplier's bill: "Mtr", "Metre", "R.Mtr", "Nos",
 *    "No's", "Coil", "Drum". Anything not offered gets typed, and the same unit
 *    then exists three ways.
 *
 * So this one ships the full list as a constant — visible on first paint, with
 * no request in the way — and merges whatever the server adds on top. Anything
 * still missing is added inline and is then there for everyone.
 *
 * ## Why the units are grouped
 *
 * Eleven items is a list; forty is a wall. Grouping by what is being measured
 * means the eye goes to the right third before it starts reading.
 */

/** Grouped by what they measure — see the note above. */
const UNIT_GROUPS: Array<{ label: string; units: string[] }> = [
  {
    label: "Count",
    units: ["nos", "pcs", "set", "pair", "box", "packet", "bundle", "coil", "drum", "roll", "sheet", "unit"],
  },
  {
    label: "Length",
    units: ["mtr", "km", "ft", "inch", "cm", "mm", "yard", "rmt"],
  },
  {
    label: "Weight",
    units: ["kg", "gm", "quintal", "ton"],
  },
  {
    label: "Volume",
    units: ["ltr", "ml"],
  },
  {
    label: "Other",
    units: ["hour", "day", "month", "job", "lot", "service"],
  },
];

const BUILT_IN = UNIT_GROUPS.flatMap((g) => g.units);

export function UomCombobox({
  value, onChange, disabled = false, id,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);

  // Anything this tenant has added beyond the built-in list. Failing quietly is
  // deliberate: the built-in list is already usable, and an error toast on
  // every line of a ten-line purchase would be worse than a shorter list.
  useEffect(() => {
    let alive = true;
    dropdownOptionsApi.list("mptv_uom")
      .then((rows) => {
        if (!alive) return;
        const known = new Set(BUILT_IN.map((u) => u.toLowerCase()));
        setExtra(rows.map((r) => r.value).filter((v) => v && !known.has(v.toLowerCase())));
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const groups = useMemo(() => {
    const all = extra.length ? [...UNIT_GROUPS, { label: "Added here", units: extra }] : UNIT_GROUPS;
    const q = term.trim().toLowerCase();
    if (!q) return all;
    return all
      .map((g) => ({ ...g, units: g.units.filter((u) => u.toLowerCase().includes(q)) }))
      .filter((g) => g.units.length > 0);
  }, [extra, term]);

  // Offered only when what was typed is not already on the list — otherwise
  // "Add nos" sits under the nos that is right there.
  const typed = term.trim();
  const canAdd = typed !== ""
    && ![...BUILT_IN, ...extra].some((u) => u.toLowerCase() === typed.toLowerCase());

  const choose = (unit: string) => {
    onChange(unit);
    setTerm("");
    setOpen(false);
  };

  const addTyped = async () => {
    choose(typed);
    // Saved for everyone, best-effort. The line already has its unit either
    // way, so a failure here costs the next person a re-type, not this one a
    // lost value.
    try {
      await dropdownOptionsApi.add("mptv_uom", typed);
      setExtra((cur) => (cur.includes(typed) ? cur : [...cur, typed]));
    } catch {
      /* not fatal — see above */
    }
  };

  return (
    // modal: inside a dialog the popover is portaled out of react-remove-scroll's
    // subtree and the wheel does nothing without it.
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
          )}
        >
          <span className={cn("truncate text-left", !value && "text-muted-foreground")}>
            {value || "Unit"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        className="w-56 p-0"
        align="start"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <Command shouldFilter={false}>
          <CommandInput
            ref={searchRef}
            placeholder="Search units…"
            className="h-10"
            value={term}
            onValueChange={setTerm}
          />
          <CommandList className="max-h-64 overflow-y-auto">
            {groups.length === 0 && !canAdd && (
              <CommandEmpty className="py-6 text-center text-sm text-muted-foreground">
                No unit matches
              </CommandEmpty>
            )}

            {groups.map((group) => (
              <CommandGroup key={group.label} heading={group.label}>
                {group.units.map((unit) => (
                  <CommandItem key={unit} value={unit} onSelect={() => choose(unit)} className="gap-2">
                    <Check className={cn("h-4 w-4 shrink-0", unit === value ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{unit}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}

            {canAdd && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value={`__add_${typed}`} onSelect={() => void addTyped()} className="gap-2 text-primary">
                    <Plus className="h-4 w-4 shrink-0" />
                    <span className="truncate">Use “{typed}”</span>
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
