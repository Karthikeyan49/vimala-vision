"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Check, ChevronsUpDown, Plus, X, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dropdownOptionsApi, type DropdownOption } from "@/lib/api/dropdownOptions";

// Built-in fallback options shown immediately, before API responds
const BUILT_IN_FALLBACKS: Record<string, string[]> = {
  marketplace:              ["amazon", "flipkart", "meesho", "other"],
  /*
   * MP TV's own places, seeded from the spellings already on the hub records.
   *
   * These lists exist because the free-text versions had drifted: the same
   * taluk is on file as "Arakkonam" and "ARAKKONAM", the same district as
   * "Kanchipuram" and "KANCHEEPURAM", and Tiruvannamalai also appears as
   * "TV MALAI" — which is three or four places to anything that groups by them.
   * Seeded rather than left empty so the first person to open the field has the
   * real answers in front of them; anything missing is added inline and is then
   * there for everyone.
   *
   * Existing records keep whatever spelling they were saved with. Nothing here
   * rewrites data — it only decides what the next person is offered.
   */
  mptv_taluk:               ["Arakkonam", "Arcot", "Cheyyar", "Chittoor", "Kalavai", "Kanchipuram",
                             "Katpadi", "Konavattam", "Nemili", "Nemili North", "Pallipet",
                             "Sholinghur", "Sriperumbudhur", "Thiruvallur", "Tiruttani",
                             "Vembakkam", "Walajah", "Walajapet"],
  mptv_district:            ["Chittoor", "Kanchipuram", "Ranipet", "Tirupathi", "Tiruvallur",
                             "Tiruvannamalai", "Vellore"],
  mptv_state:               ["Tamil Nadu", "Andhra Pradesh"],
  customer_type:            ["b2b", "b2c"],
  vendor_type:              ["manufacturer", "distributor", "wholesaler", "retailer", "importer", "other"],
  expense_category:         ["Shipping", "Marketplace Commission", "Packaging", "Advertising", "Other"],
  product_category:         ["Electronics", "Clothing", "Accessories", "Books", "Home", "Other"],
  product_unit:             ["pcs", "kg", "g", "L", "mL", "box", "pair", "set", "roll", "sheet"],
  payment_method:           ["cash", "bank_transfer", "upi", "cheque", "card", "other"],
  statement_type:           ["sales", "purchase", "all"],
  settlement_status:        ["pending", "received", "disputed"],
  invoice_status:           ["pending", "processing", "review", "approved", "rejected", "error"],
  order_status:             ["completed", "pending", "cancelled", "returned"],
  expense_marketplace:      ["amazon", "flipkart", "meesho", "other", "none"],
  // General module keys
  expense_payment_mode:     ["Cash", "Bank Transfer", "UPI", "Cheque", "Card"],
  general_expense_category: ["Office Stationery", "Employee Welfare", "Rent", "Fuel & Transport",
                              "Food & Hospitality", "Maintenance & Repairs", "Professional Services",
                              "IT & Software", "Miscellaneous", "Other"],
  employee_department:      ["Engineering", "Sales", "Marketing", "Finance", "HR", "Operations",
                              "Warehouse", "Customer Support", "Management", "Other"],
  crm_lead_source:          ["Website", "Referral", "Cold Call", "Social Media", "Exhibition",
                              "Advertisement", "Email Campaign", "Walk-in", "Other"],
  product_catalog_category: ["Electronics", "Clothing", "Accessories", "Books", "Home",
                              "Sports", "Toys", "Food", "Health", "Other"],
  inventory_unit:           ["pcs", "kg", "g", "L", "mL", "box", "pair", "set", "roll", "sheet",
                              "mt", "ft", "cm", "dozen", "bag", "carton"],
  invoice_payment_status:   ["paid", "unpaid", "partial", "overdue", "refunded"],
  // MP TV (req.md §1.10, §1.11, §7.1, §6.7). Namespaced mptv_* so they never
  // collide with the invoice module's own `customer_type` (b2b/b2c) above.
  mptv_customer_type:       ["Cable", "Internet", "Others"],
  // Asked only of an Internet customer, so the internet lines lead. Kept in
  // step with AdminDropdownOptionsController::builtInMap() — this list is only
  // what shows before the API answers.
  mptv_customer_sub_type:   ["RailWire", "BSNL", "TIC", "TCCL"],
  mptv_sales_item:          ["MP TV Set-top Box", "Modem", "Cable"],
  mptv_machine_category:    ["Set-top Box", "Modem", "Amplifier", "Node",
                              "Optical Receiver", "Router", "Switch", "Other"],
  mptv_machine_make:        ["Sunrise", "Skyworth", "Catvision", "DEN",
                              "Syrotech", "Tenda", "TP-Link", "Other"],
  mptv_defect_category:     ["Water bottle", "Manual cut", "Animal bite", "Cable cut",
                              "Connector fault", "Power failure", "Signal loss",
                              "Equipment failure", "Weather damage", "Other"],
  mptv_ticket_type:         ["Complaint", "Installation", "Maintenance", "Inspection"],
  mptv_ticket_work:         ["Cable repair", "Splicing", "Replacement", "Configuration"],
  mptv_item_type:           ["Machine", "ONT", "EDL", "Battery", "Transformer",
                              "Set-top Box", "Modem", "Cable", "Connector", "Other"],
  indian_state:             ["Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh",
                              "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand",
                              "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur",
                              "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab",
                              "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura",
                              "Uttar Pradesh", "Uttarakhand", "West Bengal",
                              "Delhi", "Jammu & Kashmir", "Ladakh", "Puducherry"],
};

/**
 * CreatableCombobox — searchable dropdown that lets users add new options.
 *
 * Props:
 *   optionsKey   — name of the dropdown (e.g. "marketplace") — persisted to DB per tenant
 *   value        — currently selected value string
 *   onChange     — called with the new string value when selection changes
 *   placeholder  — text shown when nothing is selected (default: "Select…")
 *   className    — optional className for the trigger button
 *   disabled     — disables the combobox
 *
 * Behaviour:
 *   - Options loaded once per mount from /admin/dropdown-options/{key}
 *   - Typing filters existing options (case-insensitive)
 *   - The "+ Add" row is always at the bottom, so the dropdown shows up front
 *     that it takes new values. It reads "+ Add new…" until something addable
 *     is typed, then "+ Add '{typed}'"
 *   - Pressing Enter or clicking "+ Add" saves to DB and selects it immediately
 *   - Custom options show an × to delete them (built-ins cannot be deleted)
 */
export interface CreatableComboboxProps {
  optionsKey: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export function CreatableCombobox({
  optionsKey,
  value,
  onChange,
  placeholder = "Select…",
  className,
  disabled = false,
}: CreatableComboboxProps) {
  const [open, setOpen] = useState(false);
  // Seed with built-in fallbacks immediately so the dropdown is never empty
  const [options, setOptions] = useState<DropdownOption[]>(() =>
    (BUILT_IN_FALLBACKS[optionsKey] ?? []).map((v) => ({ value: v, is_custom: false }))
  );
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  /**
   * The inline "new option" row, opened by clicking "+ Add new…".
   *
   * Before this existed the row's no-typing branch called `inputRef.focus()`,
   * and the search box it focused was ALREADY focused — the popover puts the
   * caret there on open. So clicking "Add new…" did nothing observable: no new
   * field, no message, no change of any kind. The row advertised that these
   * dropdowns take new values and then appeared broken to anyone who clicked it
   * rather than guessing they were meant to type first.
   */
  const [addOpen, setAddOpen] = useState(false);
  const [addDraft, setAddDraft] = useState("");
  const loadedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);

  const loadOptions = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    try {
      const opts = await dropdownOptionsApi.list(optionsKey);
      // API returned options — replace fallbacks with the full server list
      if (opts.length > 0) setOptions(opts);
    } catch {
      // API unavailable — built-in fallbacks already shown, user can still type to add
    } finally {
      setLoading(false);
    }
  }, [optionsKey]);

  useEffect(() => {
    if (!loadedRef.current) {
      loadedRef.current = true;
      loadOptions();
    }
  }, [loadOptions]);

  const filtered = options.filter((o) =>
    o.value.toLowerCase().includes(query.toLowerCase())
  );

  // Trimmed on both sides: "BSNL " is the option BSNL, not a new one to save.
  const exactMatch = options.some(
    (o) => o.value.toLowerCase() === query.trim().toLowerCase()
  );
  // Whether what's typed is actually addable — non-empty and not already there.
  const canAddTyped = query.trim().length > 0 && !exactMatch;
  // The add row itself is always drawn, even before anything is typed. Hiding
  // it until the query missed meant nobody could tell these dropdowns accepted
  // new values: you had to type a word that wasn't in the list to discover the
  // feature. With the row always present, "add" reads as something the
  // dropdown offers rather than something it happens to do.

  const handleSelect = (val: string) => {
    onChange(val);
    closeAll();
  };

  /** Close the popover and reset both entry paths, so it reopens clean. */
  const closeAll = () => {
    setQuery("");
    setAddDraft("");
    setAddOpen(false);
    setOpen(false);
  };

  /**
   * Save one new option and select it.
   *
   * Takes the value rather than reading `query`, because there are now two
   * boxes it can come from: the search box (type a word that misses, then
   * "Add …") and the inline new-option row.
   */
  const handleAdd = async (raw: string = query) => {
    const trimmed = raw.trim();
    if (!trimmed || adding) return;
    // Typing an existing option into the add row selects it instead of saving a
    // duplicate the server would reject anyway.
    const already = options.find((o) => o.value.toLowerCase() === trimmed.toLowerCase());
    if (already) { onChange(already.value); closeAll(); return; }
    setAdding(true);
    try {
      const updated = await dropdownOptionsApi.add(optionsKey, trimmed);
      /*
       * Merged with what is already on screen, never swapped for it.
       *
       * The reply is the server's whole list — its built-ins plus everything
       * this tenant has added. Where a key has no built-ins on the server, that
       * whole list is the one value just typed, and assigning it straight in
       * was the bug: add one district and the seven already offered vanished,
       * leaving a dropdown that could no longer choose any of them. The
       * server's list leads, and anything visible that it does not mention is
       * kept behind it, so adding an option can only ever grow the list.
       */
      setOptions((previous) => {
        const merged = updated.length > 0 ? [...updated] : [...previous];
        const seen = new Set(merged.map((option) => option.value.toLowerCase()));
        for (const option of previous) {
          if (seen.has(option.value.toLowerCase())) continue;
          seen.add(option.value.toLowerCase());
          merged.push(option);
        }
        if (!seen.has(trimmed.toLowerCase())) merged.push({ value: trimmed, is_custom: true });
        return merged;
      });
      onChange(trimmed);
      closeAll();
    } catch {
      // Fail silently — option just won't persist but can still be used this session
      onChange(trimmed);
      setOptions((prev) => [...prev, { value: trimmed, is_custom: true }]);
      closeAll();
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, opt: DropdownOption) => {
    e.preventDefault();
    e.stopPropagation();
    if (!opt.is_custom) return; // built-ins are protected
    try {
      await dropdownOptionsApi.remove(optionsKey, opt.value);
      setOptions((prev) => prev.filter((o) => o.value !== opt.value));
      if (value === opt.value) onChange("");
    } catch {
      // Ignore
    }
  };

  const displayValue = value
    ? (options.find((o) => o.value.toLowerCase() === value.toLowerCase())?.value ?? value)
    : "";

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setAddOpen(false); setAddDraft(""); } }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center justify-between rounded-md border border-input bg-field px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
        >
          <span className={displayValue ? "text-foreground" : "text-muted-foreground"}>
            {displayValue || placeholder}
          </span>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : (
            <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        className="w-[--radix-popover-trigger-width] p-0"
        align="start"
        onInteractOutside={(e) => {
          // Allow interaction with items inside the popover itself
          const target = e.target as HTMLElement;
          if (target.closest("[data-combobox-popover]")) e.preventDefault();
        }}
      >
        <Command shouldFilter={false} data-combobox-popover>
          <CommandInput
            ref={inputRef}
            placeholder={`Search or type to add…`}
            value={query}
            onValueChange={setQuery}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAddTyped) {
                e.preventDefault();
                handleAdd();
              }
            }}
          />
          <CommandList>
            {filtered.length === 0 && !canAddTyped && (
              <CommandEmpty className="py-3 text-center text-sm text-muted-foreground">
                {loading ? "Loading…" : "No options found"}
              </CommandEmpty>
            )}

            {filtered.length > 0 && (
              <CommandGroup>
                {filtered.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={opt.value}
                    onSelect={() => handleSelect(opt.value)}
                    className="flex items-center justify-between group"
                  >
                    <div className="flex items-center gap-2">
                      <Check
                        className={cn(
                          "h-4 w-4 shrink-0",
                          value.toLowerCase() === opt.value.toLowerCase()
                            ? "opacity-100 text-primary"
                            : "opacity-0"
                        )}
                      />
                      <span className="capitalize">{opt.value}</span>
                    </div>
                    {opt.is_custom && (
                      <button
                        type="button"
                        onClick={(e) => handleDelete(e, opt)}
                        className="ml-2 opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-destructive p-0.5 rounded"
                        title="Remove custom option"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {!addOpen && (
            <>
              {filtered.length > 0 && <CommandSeparator />}
              <CommandGroup>
                <CommandItem
                  value={`__add__${query}`}
                  onSelect={() => {
                    // Typed something addable: save it directly, as before.
                    if (canAddTyped) { handleAdd(); return; }
                    // Nothing addable typed. This used to focus the search box —
                    // which the popover had already focused — so the click did
                    // nothing at all. Open a real field for the new value
                    // instead, seeded with whatever was typed.
                    setAddDraft(query.trim());
                    setAddOpen(true);
                    // After the row renders. Focus cannot move to an element
                    // that does not exist yet.
                    requestAnimationFrame(() => addInputRef.current?.focus());
                  }}
                  className="text-primary"
                >
                  {adding ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4 mr-2" />
                  )}
                  {canAddTyped
                    ? <>Add &ldquo;{query.trim()}&rdquo;</>
                    : "Add new…"}
                </CommandItem>
              </CommandGroup>
            </>
            )}
          </CommandList>
        </Command>

        {/*
          The new-option field, opened by "+ Add new…".

          A sibling of <Command>, not a child: cmdk claims arrow keys, Enter and
          Escape for list navigation, and an input inside it cannot be typed in
          normally. Out here the field behaves like any other text box.
        */}
        {addOpen && (
          <div className="flex items-center gap-2 border-t p-2" data-combobox-popover>
            <Input
              ref={addInputRef}
              value={addDraft}
              onChange={(e) => setAddDraft(e.target.value)}
              placeholder="New option"
              className="h-8 flex-1"
              maxLength={100}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); void handleAdd(addDraft); }
                if (e.key === "Escape") { e.preventDefault(); setAddOpen(false); setAddDraft(""); }
              }}
            />
            <Button
              type="button"
              size="sm"
              className="h-8"
              disabled={!addDraft.trim() || adding}
              onClick={() => void handleAdd(addDraft)}
            >
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8"
              onClick={() => { setAddOpen(false); setAddDraft(""); }}
            >
              Cancel
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
