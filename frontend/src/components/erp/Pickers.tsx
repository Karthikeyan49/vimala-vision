import { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { api, type Params } from "@/lib/api/admin";
import { QUICK, QuickCreateDialog, useQuickCreate, type QuickKind } from "./QuickCreate";

/** The records a dropdown can offer: GET /admin/lookup/{kind}. */
export type LookupKind = "customer" | "connection" | "staff" | "area" | "plan" | "supplier" | "item" | "ticket" | "unit" | "account";

/** One line of a dropdown, with whatever else the server sends for that kind (a plan's price, a customer's address). */
export type LookupOption = ComboOption & Record<string, any>;

const NAMES: Record<LookupKind, string> = {
  customer: "Name, mobile or user ID…", connection: "User ID, landline, mobile or name…", staff: "Name…", area: "Area…", plan: "Plan…",
  supplier: "Supplier…", item: "Item name…", ticket: "Ticket number or customer…", unit: "MAC or serial number…", account: "Account…",
};

/** Debounced, paged search on the server: 30 at a time, more on scrolling. */
function useLookup(kind: LookupKind, params: Params | undefined, off: boolean) {
  const [rows, setRows] = useState<LookupOption[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const at = useRef({ term: "", page: 0 });
  const timer = useRef<number>();
  const key = JSON.stringify(params ?? {});

  const load = useCallback((term: string, page: number) => {
    const mine = ++seq.current;
    at.current = { term, page };
    setLoading(true);
    api.get<LookupOption[]>(`/admin/lookup/${kind}`, { ...JSON.parse(key), search: term, page })
      .then((r) => { if (mine !== seq.current) return; setRows((old) => (page === 1 ? r.data : [...old, ...r.data])); setTotal(r.pagination?.total ?? r.data.length); })
      .catch(() => { if (mine === seq.current && page === 1) { setRows([]); setTotal(0); } })
      .finally(() => { if (mine === seq.current) setLoading(false); });
  }, [kind, key]);

  useEffect(() => {
    if (off) return;
    load("", 1);
    return () => { seq.current++; window.clearTimeout(timer.current); };
  }, [load, off]);

  const search = useCallback((term: string) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => load(term, 1), 220);
  }, [load]);
  return { rows, total, loading, search, more: () => load(at.current.term, at.current.page + 1), reload: () => load("", 1) };
}

/** What a chosen record is called when it is not among the loaded lines (an edit form, a filter from the address). */
function useChosen(kind: LookupKind, value: string, known: boolean) {
  const [found, setFound] = useState<LookupOption | null>(null);
  useEffect(() => {
    if (!value || known) return;
    let live = true;
    api.get<LookupOption | null>(`/admin/lookup/${kind}`, { id: value, all: 1 }).then((r) => { if (live) setFound(r.data); }).catch(() => undefined);
    return () => { live = false; };
  }, [kind, value, known]);
  return found?.value === value ? found : null;
}

/**
 * A dropdown of records with search. Inside a form it offers "New …" on top for the kinds that can be added from
 * there: the popup saves, the new record is chosen, and what was typed in the form stays.
 */
export function RecordPicker({ kind, value, onChange, params, placeholder = "Choose…", clearLabel, create = true, disabled, className, "aria-label": ariaLabel, selected }: {
  kind: LookupKind;
  value: string | number | null | undefined;
  /** The whole line, or null when cleared. */
  onChange: (option: LookupOption | null) => void;
  params?: Params;
  placeholder?: string;
  /** Adds a first line that empties the choice ("All areas"). */
  clearLabel?: string;
  create?: boolean;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  /** The chosen record, when the page knows it already. */
  selected?: LookupOption | null;
}) {
  const current = value === null || value === undefined || value === "" ? "" : String(value);
  const list = useLookup(kind, params, !!disabled);
  const [added, setAdded] = useState<LookupOption | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const known = list.rows.find((r) => r.value === current) ?? (added?.value === current ? added : null) ?? (selected?.value === current ? selected : null);
  const chosen = useChosen(kind, current, !!known);
  const quick = (kind in QUICK ? kind : null) as QuickKind | null;
  const offer = useQuickCreate(quick, !create);
  const options: ComboOption[] = [...(clearLabel && current ? [{ value: "", label: clearLabel }] : []), ...list.rows];
  return (
    <>
      <RecordCombobox
        value={current} options={options} selectedOption={known ?? chosen} placeholder={clearLabel ?? placeholder} searchPlaceholder={NAMES[kind]} disabled={disabled} className={className} aria-label={ariaLabel}
        onSearch={list.search} loading={list.loading} total={list.total} loadedCount={list.rows.length} hasMore={list.rows.length < list.total} onLoadMore={list.more} resetOnClose
        onChange={(v) => onChange(v ? list.rows.find((r) => r.value === v) ?? known ?? null : null)}
        action={offer && quick ? { label: QUICK[quick].label, icon: <Plus className="h-4 w-4" />, onSelect: setTyped } : undefined}
      />
      {typed !== null && quick && (
        <QuickCreateDialog kind={quick} typed={typed} params={params} onClose={() => setTyped(null)}
          onCreated={(o) => { setAdded(o); setTyped(null); onChange(o); list.reload(); }} />
      )}
    </>
  );
}

/** One or two people for a job. */
export function StaffPair({ value, onChange }: { value: (number | string)[]; onChange: (ids: number[]) => void }) {
  const [a, b] = value.map(Number);
  const set = (x?: number, y?: number) => onChange([x, y].filter((n): n is number => !!n && n > 0).filter((n, i, all) => all.indexOf(n) === i));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <RecordPicker kind="staff" params={{ role: "technician" }} value={a || ""} clearLabel={a ? "Nobody yet" : undefined} placeholder="First person" aria-label="First person" onChange={(o) => set(o ? Number(o.value) : undefined, b)} />
      <RecordPicker kind="staff" params={{ role: "technician" }} value={b || ""} clearLabel={b ? "Nobody" : undefined} placeholder="Second person" aria-label="Second person" disabled={!a} onChange={(o) => set(a, o ? Number(o.value) : undefined)} />
    </div>
  );
}

/** A word from Settings, Lists. */
export function WordSelect({ list, value, onChange, placeholder = "Choose…", clearable = false, "aria-label": ariaLabel }: { list: string; value: string; onChange: (v: string) => void; placeholder?: string; /** The first line empties the choice ("All types"). */ clearable?: boolean; "aria-label"?: string }) {
  const [words, setWords] = useState<string[]>([]);
  useEffect(() => { let live = true; api.get<string[]>(`/admin/options/${list}`).then((r) => { if (live) setWords(r.data); }).catch(() => undefined); return () => { live = false; }; }, [list]);
  const options = [...(clearable && value ? [{ value: "", label: placeholder }] : []), ...[...new Set([...words, ...(value ? [value] : [])])].map((w) => ({ value: w, label: w }))];
  return <RecordCombobox value={value} options={options} onChange={onChange} placeholder={placeholder} searchable={options.length > 6} aria-label={ariaLabel} />;
}
