import { useEffect, useMemo, useRef, useState } from "react";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { customerApi } from "@/lib/api/mptv/customers";
import type { Customer } from "@/types/mptv/customers";

/**
 * Who a ticket or a return is about.
 *
 * Searching happens on the SERVER, 20 rows at a time, so the list never has to
 * be loaded whole into the popover.
 */

export interface TicketSubject {
  type: "customer";
  id: number;
}

/** How many to show. Enough to choose from, few enough to scan. */
const PER_SEARCH = 20;

export function TicketSubjectPicker({
  value,
  onChange,
  id,
}: {
  value: TicketSubject | null;
  /** The chosen record travels with the id so the form can fill area + technician. */
  onChange: (subject: TicketSubject | null, record?: Customer | null) => void;
  id?: string;
}) {
  const [term, setTerm]           = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading]     = useState(false);

  /**
   * The chosen record, kept aside from the search results.
   *
   * Without this the trigger goes blank the moment a new search returns without
   * the selected row in it — the value is still set, but there is no option to
   * read the label off, so the box says "Search…" while holding a selection.
   */
  const [selectedOption, setSelectedOption] = useState<ComboOption | null>(null);

  // Guards against a slow early request landing after a fast later one and
  // overwriting newer results with older ones.
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    const t = setTimeout(() => {
      setLoading(true);
      const params = { status: "active", per_page: String(PER_SEARCH) } as Record<string, string>;
      if (term.trim()) params.search = term.trim();

      customerApi.list(params)
        .catch(() => ({ data: [] as Customer[] }))
        .then((res) => {
          if (mine === seq.current) setCustomers((res.data as Customer[]) ?? []);
        })
        .finally(() => {
          if (mine === seq.current) setLoading(false);
        });
    }, 250);

    return () => clearTimeout(t);
  }, [term]);

  const options = useMemo<ComboOption[]>(() => {
    const list: ComboOption[] = customers.map((c) => ({
      value: String(c.id),
      label: c.name,
      // The office code; the system id stands in only for a customer
      // nobody has coded yet. The picker searches the hint.
      hint: c.code?.trim() || c.customer_code,
      meta: [c.phone, c.area, c.hub_name].filter(Boolean).join(" · "),
    }));

    // Keep the current selection present even when it is not in the latest
    // results, or the box would forget what it is showing.
    const key = value ? String(value.id) : "";
    if (selectedOption && key && !list.some((o) => o.value === key)) {
      list.unshift(selectedOption);
    }
    return list;
  }, [customers, value, selectedOption]);

  return (
    <RecordCombobox
      id={id}
      value={value ? String(value.id) : ""}
      onChange={(v) => {
        if (!v) { onChange(null); setSelectedOption(null); return; }
        const numericId = Number(v);
        setSelectedOption(options.find((o) => o.value === v) ?? null);
        onChange({ type: "customer", id: numericId }, customers.find((c) => c.id === numericId) ?? null);
      }}
      options={options}
      onSearch={setTerm}
      loading={loading}
      placeholder="Search a customer"
      searchPlaceholder="Name, code or phone…"
      emptyText={term.trim() ? "Nothing matches that" : "Start typing a name, code or phone"}
    />
  );
}

export default TicketSubjectPicker;
