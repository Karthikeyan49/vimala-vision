import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { VendorFormDialog } from "@/components/VendorFormDialog";
import { vendorApi } from "@/lib/api/mptv/vendors";
import { cn } from "@/lib/utils";
import type { Vendor } from "@/types/mptv/vendors";

/**
 * Who the goods were bought from — chosen from the vendor list, or added here.
 *
 * The supplier used to be a free-text box, which is why "Sun Cables" and
 * "SUN CABLES " became two suppliers and nobody could be asked what MP TV had
 * bought from either. It is a record now.
 *
 * Adding one is offered inside the dropdown rather than as a button beside it,
 * for the same reason the goods picker offers a new item there: the moment you
 * discover the vendor is missing is the moment you are looking for it, and a
 * separate button is somewhere else to go. Whatever was typed while searching
 * seeds the new vendor's name, so nothing is retyped.
 *
 * The vendor is created on the server immediately — unlike a new stock item,
 * which travels with the purchase and is created in the same transaction. A
 * vendor is a master record worth keeping even if the bill it was raised for is
 * abandoned, and the picker needs a real id to select.
 */
export function VendorPicker({ value, onChange, disabled, id, className }: {
  /** Selected vendor id as a string, or "" for none. */
  value: string;
  onChange: (next: { id: string; name: string }) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}) {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [open, setOpen]       = useState(false);
  const [term, setTerm]       = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [seedName, setSeed]   = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const load = () => {
    vendorApi.list({ per_page: "all" })
      .then((res) => setVendors(res.data ?? []))
      .catch(() => toast.error("Could not load the vendor list"));
  };

  useEffect(() => { load(); }, []);

  const selected = useMemo(
    () => vendors.find((v) => String(v.id) === value) ?? null,
    [vendors, value],
  );

  /*
   * Inactive vendors are hidden unless one is already selected on this record.
   * A retired supplier should not be offered for a new bill, but a purchase
   * that already names them must not silently lose the name on its next save.
   */
  const listed = useMemo(() => {
    const rows = vendors.filter((v) => v.status === "active" || String(v.id) === value);
    return rows;
  }, [vendors, value]);

  const typed = term.trim();
  const exists = vendors.some((v) => v.name.toLowerCase() === typed.toLowerCase());

  const choose = (vendor: Vendor) => {
    onChange({ id: String(vendor.id), name: vendor.name });
    setTerm("");
    setOpen(false);
  };

  const openAdd = () => {
    setSeed(typed);
    setOpen(false);
    setAddOpen(true);
  };

  return (
    <>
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
              {selected ? selected.name : "Select a vendor"}
              {selected?.vendor_code && (
                <span className="text-muted-foreground"> · {selected.vendor_code}</span>
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>

        <PopoverContent
          className="w-[--radix-popover-trigger-width] p-0"
          align="start"
          /*
           * Focus the search box by hand. preventDefault cancels Radix's own
           * "focus the first tabbable node" — without cancelling it, a click on
           * an option reaches the surrounding dialog; without focusing by hand
           * afterwards, opening the dropdown and typing does nothing.
           */
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchRef.current?.focus();
          }}
        >
          <Command>
            <CommandInput
              ref={searchRef}
              placeholder="Search vendors…"
              className="h-10"
              value={term}
              onValueChange={setTerm}
            />
            <CommandList className="max-h-64 overflow-y-auto">
              <CommandEmpty className="py-6 text-center text-sm text-muted-foreground">
                No vendor matches. Add one below.
              </CommandEmpty>

              <CommandGroup>
                {listed.map((v) => (
                  <CommandItem
                    key={v.id}
                    // cmdk filters on this string, not on what is rendered, so
                    // the code and phone have to be in it to be searchable.
                    value={`${v.name} ${v.vendor_code} ${v.phone}`}
                    onSelect={() => choose(v)}
                    className="gap-2"
                  >
                    <Check className={cn("h-4 w-4 shrink-0", String(v.id) === value ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{v.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[v.vendor_code, v.city, v.phone].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>

              <CommandSeparator />
              <CommandGroup>
                {/* Always offered, not only when the search comes up empty: the
                    vendor may be missing before anybody has typed anything. */}
                {/* The typed term is IN the value on purpose. cmdk filters
                    CommandItems by their `value`, not by what they render, so a
                    fixed sentinel would be filtered out by the very search that
                    found nothing — the add option vanishing at exactly the
                    moment it is needed. Including the term keeps it matching. */}
                <CommandItem
                  value={`__add_vendor__ ${typed}`}
                  onSelect={openAdd}
                  className="gap-2 text-primary"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {typed && !exists ? `Add “${typed}” as a new vendor` : "Add a new vendor…"}
                  </span>
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      <VendorFormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        initialName={seedName}
        onSaved={(created) => {
          // Into the local list AND selected, so the purchase carries on
          // without a round trip the typist has to wait for.
          setVendors((prev) => [...prev.filter((v) => v.id !== created.id), created]);
          onChange({ id: String(created.id), name: created.name });
          setTerm("");
        }}
      />
    </>
  );
}

export default VendorPicker;
