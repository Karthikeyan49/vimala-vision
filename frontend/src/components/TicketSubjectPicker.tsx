import { useEffect, useMemo, useRef, useState } from "react";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { customerApi } from "@/lib/api/mptv/customers";
import { operatorApi } from "@/lib/api/mptv/operators";
import type { Customer } from "@/types/mptv/customers";
import type { Operator } from "@/types/mptv/operators";

/**
 * Who a ticket is about — one box over both operators and customers.
 *
 * The Help Desk answers a phone. Whoever is on the other end is either an
 * operator or a direct customer, and the person taking the call does not know
 * which before they have the name. Two separate pickers, or a "type" radio
 * asked first, both make the caller wait while staff work out which list to
 * look in. One box, grouped and badged, matches how the call actually goes.
 *
 * Searching happens on the SERVER, 20 rows per kind. There are 555 operators
 * and the list is growing; loading them all into the popover so cmdk can filter
 * them was what made the old picker feel like it had stopped responding.
 */

export interface TicketSubject {
  type: "customer" | "operator";
  id: number;
}

/** How many of each kind to show. Enough to choose from, few enough to scan. */
const PER_KIND = 20;

export function TicketSubjectPicker({
  kind,
  value,
  onChange,
  id,
}: {
  /**
   * Which list to search. The owner asked for the kind to be chosen FIRST and
   * the list to follow from it: a Help Desk taking a call knows whether they
   * are talking to an operator or a direct subscriber before they know the
   * name, and searching one list of 555 beats scanning two.
   */
  kind: TicketSubject["type"];
  value: TicketSubject | null;
  /** The chosen record travels with the id so the form can fill hub + technician. */
  onChange: (subject: TicketSubject | null, record?: Operator | Customer | null) => void;
  id?: string;
}) {
  const [term, setTerm]           = useState("");
  const [operators, setOperators] = useState<Operator[]>([]);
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
      const params = { status: "active", per_page: String(PER_KIND) } as Record<string, string>;
      if (term.trim()) params.search = term.trim();

      const fetcher = kind === "operator"
        ? operatorApi.list(params).catch(() => ({ data: [] as Operator[] }))
        : customerApi.list(params).catch(() => ({ data: [] as Customer[] }));

      Promise.resolve(fetcher).then((res) => {
        if (mine !== seq.current) return;
        if (kind === "operator") { setOperators((res.data as Operator[]) ?? []); setCustomers([]); }
        else                     { setCustomers((res.data as Customer[]) ?? []); setOperators([]); }
      }).finally(() => {
        if (mine === seq.current) setLoading(false);
      });
    }, 250);

    return () => clearTimeout(t);
  }, [term, kind]);

  const options = useMemo<ComboOption[]>(() => {
    const list: ComboOption[] = [
      ...operators.map((o) => ({
        value: `operator:${o.id}`,
        label: o.name,
        // TCCL ID (operators.code) is the operator's real primary key on the
        // client's sheet — it leads here so the desk recognises the caller by
        // the number they quote. The internal OPR- code is not shown at all.
        hint: o.code || o.operator_code,
        meta: [o.phone, o.area, o.hub_name].filter(Boolean).join(" · "),
        group: "Operators",
        badge: "Operator",
      })),
      ...customers.map((c) => ({
        value: `customer:${c.id}`,
        label: c.name,
        // The office code; the system id stands in only for a customer
        // nobody has coded yet. The picker searches the hint.
        hint: c.code?.trim() || c.customer_code,
        meta: [c.phone, c.area, c.hub_name].filter(Boolean).join(" · "),
        group: "Customers",
        badge: "Customer",
      })),
    ];

    // Keep the current selection present even when it is not in the latest
    // results, or the box would forget what it is showing.
    const key = value ? `${value.type}:${value.id}` : "";
    if (selectedOption && key && !list.some((o) => o.value === key)) {
      list.unshift(selectedOption);
    }
    return list;
  }, [operators, customers, value, selectedOption]);

  return (
    <RecordCombobox
      id={id}
      value={value ? `${value.type}:${value.id}` : ""}
      onChange={(v) => {
        if (!v) { onChange(null); setSelectedOption(null); return; }
        const [type, rawId] = v.split(":");
        const numericId = Number(rawId);
        setSelectedOption(options.find((o) => o.value === v) ?? null);
        const record = type === "operator"
          ? operators.find((o) => o.id === numericId) ?? null
          : customers.find((c) => c.id === numericId) ?? null;
        onChange({ type: type as TicketSubject["type"], id: numericId }, record);
      }}
      options={options}
      onSearch={setTerm}
      loading={loading}
      placeholder={kind === "operator" ? "Search by TCCL ID, name or phone" : "Search a customer"}
      searchPlaceholder={kind === "operator" ? "TCCL ID, name or phone…" : "Name, code or phone…"}
      emptyText={term.trim() ? "Nothing matches that" : (kind === "operator" ? "Start typing a TCCL ID, name or phone" : "Start typing a name, code or phone")}
    />
  );
}

export default TicketSubjectPicker;
