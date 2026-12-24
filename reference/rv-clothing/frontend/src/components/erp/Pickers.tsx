import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { NativeSelect } from "@/components/raymond/Field";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api, type Params } from "@/lib/api/admin";
import { formatQty } from "@/lib/format";
import type { ItemType, LocationType } from "@/types/common";
import { QUICK, QuickCreateDialog, useQuickCreate, type QuickKind, type QuickRecord } from "./QuickCreate";

/**
 * "New …" as the first line of a picker's list: opens a form (a popup) with what was typed, to add the missing record.
 * Inside a form the pickers offer it by themselves (QuickCreate: the record's full form); `create` replaces that
 * with the caller's own form, and `create={false}` switches it off.
 */
export interface CreateOption { label: string; onCreate: (typed: string) => void }
const createAction = (c?: CreateOption | false) => (c ? { label: c.label, icon: <Plus className="h-4 w-4" />, onSelect: c.onCreate } : undefined);

/** The picker's own "+ New …": the caller's `create`, else the built-in full form when allowed. */
function useCreate(kind: QuickKind | null, create: CreateOption | false | undefined, label?: string) {
  const auto = useQuickCreate(kind, create === false || !!create);
  const [typed, setTyped] = useState<string | null>(null);
  const action = create ? createAction(create) : auto && kind ? createAction({ label: label ?? QUICK[kind].label, onCreate: (t) => setTyped(t) }) : undefined;
  return { action, typed, close: () => setTyped(null) };
}

/**
 * The name of a record that is chosen but not in the loaded rows and not handed over by the page (a filter read from
 * the address): asked for once.
 */
function useChosenLabel(path: string | null, toOption: (data: any) => ComboOption | null): ComboOption | null {
  const [found, setFound] = useState<{ path: string; option: ComboOption | null } | null>(null);
  const read = useRef(toOption);
  read.current = toOption;
  useEffect(() => {
    if (!path) return;
    let live = true;
    Promise.resolve(api.get(path)).then((r) => { if (live && r?.data) setFound({ path, option: read.current(r.data) }); }).catch(() => undefined);
    return () => { live = false; };
  }, [path]);
  return found && found.path === path ? found.option : null;
}

/** A variant as /variants/search returns it — the picker hands the whole row back. */
export interface VariantHit {
  id: number;
  variant_sku: string;
  size: string | null;
  colour: string | null;
  barcode: string | null;
  item_id: number;
  sku: string;
  name: string;
  item_type: ItemType;
  uom: "m" | "pc" | "set";
  label: string;
  customizable: boolean;
  tax_rate: number | null;
  school_id: number | null;
  stock?: { on_hand: number; reserved: number; available: number; in_transit: number; quarantine: number };
  price?: { rate: number; rule_id: number | null; rule_name: string | null; tax_included: boolean; discount_cap: number | null } | null;
}

export const PICKER_PAGE_SIZE = 30;
export interface PickerPage<T> { rows: T[]; total: number }

/** ListQuery uses 50-row server pages; expose exact 30-option windows without losing the overlap. */
async function listOptionWindow<T>(path: string, params: Params, offset: number, size: number): Promise<PickerPage<T>> {
  const perPage = 50;
  const firstPage = Math.floor(offset / perPage) + 1;
  const first = await api.get<T[]>(path, { ...params, per_page: perPage, page: firstPage });
  const total = first.pagination?.total ?? first.data?.length ?? 0;
  const end = Math.min(offset + size, total);
  const lastPage = Math.max(firstPage, Math.ceil(end / perPage));
  const rest = await Promise.all(Array.from({ length: lastPage - firstPage }, (_, i) =>
    api.get<T[]>(path, { ...params, per_page: perPage, page: firstPage + i + 1 })));
  return { rows: [first, ...rest].flatMap((r) => r.data ?? []).slice(offset % perPage, offset % perPage + size), total };
}

/** The existing list or search envelope, adapted to the picker's 30-row batches. */
// eslint-disable-next-line react-refresh/only-export-components
export async function pickerPage<T>(path: string, params: Params, page: number, limitKey: "per_page" | "limit" = "per_page"): Promise<PickerPage<T>> {
  if (limitKey === "per_page") return listOptionWindow<T>(path, params, (page - 1) * PICKER_PAGE_SIZE, PICKER_PAGE_SIZE);
  const r = await api.get<T[]>(path, { ...params, limit: PICKER_PAGE_SIZE, page });
  return { rows: r.data ?? [], total: r.pagination?.total ?? r.data?.length ?? 0 };
}

/** Disjoint list filters (item types or workflow statuses) share one continuous option window. */
// eslint-disable-next-line react-refresh/only-export-components
export async function combinedPickerPage<T>(path: string, filters: Params[], page: number): Promise<PickerPage<T>> {
  if (filters.length === 1) return pickerPage<T>(path, filters[0], page);
  const lists = await Promise.all(filters.map((params) => api.get<T[]>(path, { ...params, per_page: 50, page: 1 })));
  let skip = (page - 1) * PICKER_PAGE_SIZE;
  let remaining = PICKER_PAGE_SIZE;
  const windows: Promise<PickerPage<T>>[] = [];
  lists.forEach((list, i) => {
    const count = list.pagination?.total ?? list.data?.length ?? 0;
    if (skip >= count) { skip -= count; return; }
    const take = Math.min(remaining, count - skip);
    if (take > 0) windows.push(skip + take <= 50
      ? Promise.resolve({ rows: (list.data ?? []).slice(skip, skip + take), total: count })
      : listOptionWindow<T>(path, filters[i], skip, take));
    remaining -= take;
    skip = 0;
  });
  return { rows: (await Promise.all(windows)).flatMap((r) => r.rows), total: lists.reduce((n, l) => n + (l.pagination?.total ?? l.data?.length ?? 0), 0) };
}

/** Debounced, paged server search. Invalidate as soon as a term changes, including during the debounce. */
// eslint-disable-next-line react-refresh/only-export-components
export function useAsyncOptions<T>(load: (term: string, page: number) => Promise<PickerPage<T>>, deps: unknown[]) {
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const loader = useRef(load);
  loader.current = load;
  const seq = useRef(0);
  const timer = useRef<number | null>(null);
  const busy = useRef(false);
  const current = useRef({ term: "", page: 0, count: 0, total: 0 });
  const fetchPage = useCallback(async (term: string, page: number, mine: number) => {
    busy.current = true;
    setLoading(true);
    try {
      const next = await loader.current(term, page);
      if (mine !== seq.current) return;
      const count = (page === 1 ? 0 : current.current.count) + next.rows.length;
      current.current = { term, page, count, total: next.total };
      setRows((old) => page === 1 ? next.rows : [...old, ...next.rows]);
      setTotal(next.total);
      setHasMore(next.rows.length > 0 && count < next.total);
    } catch {
      if (mine !== seq.current) return;
      if (page === 1) { setRows([]); setTotal(0); setHasMore(false); }
      // A failed later page keeps the existing options and the retry button.
    } finally {
      if (mine === seq.current) { busy.current = false; setLoading(false); }
    }
  }, []);
  const search = useCallback((term: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const mine = ++seq.current;
    busy.current = true;
    current.current = { term, page: 0, count: 0, total: 0 };
    setRows([]);
    setTotal(0);
    setHasMore(false);
    setLoading(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void fetchPage(term, 1, mine);
    }, 200);
  }, [fetchPage]);
  const loadMore = useCallback(() => {
    const state = current.current;
    if (busy.current || state.page === 0 || state.count >= state.total) return;
    void fetchPage(state.term, state.page + 1, seq.current);
  }, [fetchPage]);
  const filterKey = JSON.stringify(deps);
  const cancel = useCallback(() => {
    ++seq.current;
    if (timer.current !== null) window.clearTimeout(timer.current);
    busy.current = false;
  }, []);
  useEffect(() => {
    search("");
    return cancel;
  }, [search, filterKey, cancel]);
  return { rows, loading, search, loadMore, hasMore, total };
}

/** A record picker backed by an existing list endpoint, retaining the selected row across searches. */
export function PagedRecordCombobox<T>({ path, params = {}, toOption, emptyOption, limitKey = "per_page", ...props }: Omit<ComponentProps<typeof RecordCombobox>, "options" | "onSearch" | "loading" | "onLoadMore" | "hasMore" | "total"> & {
  path: string | null;
  params?: Params;
  toOption: (row: T) => ComboOption;
  emptyOption?: ComboOption;
  limitKey?: "per_page" | "limit";
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<T>(
    (term, page) => path ? pickerPage<T>(path, { ...params, [limitKey === "limit" ? "q" : "search"]: term }, page, limitKey) : Promise.resolve({ rows: [], total: 0 }),
    [path, JSON.stringify(params), limitKey],
  );
  const [picked, setPicked] = useState<ComboOption | null>(null);
  const options = rows.map(toOption);
  return <RecordCombobox {...props} options={emptyOption ? [emptyOption, ...options] : options}
    selectedOption={picked?.value === props.value ? picked : props.selectedOption} loading={loading} onSearch={search}
    onLoadMore={loadMore} hasMore={hasMore} total={total} loadedCount={rows.length}
    onChange={(value) => { setPicked(options.find((o) => o.value === value) ?? null); props.onChange(value); }} />;
}

/**
 * Item / size / colour picker (and barcode target): exact barcode or SKU first.
 * With `locationId` each row shows what is available there; with `channel`, the
 * price the engine gives.
 */
export function VariantPicker({
  value, onChange, locationId, channel, types, schoolId, partyId, itemId, category, placeholder = "Search item, SKU or barcode…", emptyText, disabled, selectedLabel, id, create, "aria-label": ariaLabel,
}: {
  create?: CreateOption | false;
  /** For a picker with no Field around it (a cell of a line table). */
  "aria-label"?: string;
  value: number | null | undefined;
  onChange: (variant: VariantHit | null) => void;
  locationId?: number | null;
  channel?: string;
  types?: ItemType[];
  schoolId?: number | null;
  partyId?: number | null;
  itemId?: number | null;
  category?: string | null;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  /** Label of the chosen variant when it is not among the current results (an edit form). */
  selectedLabel?: string | null;
  id?: string;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<VariantHit>(
    (q, page) => pickerPage<VariantHit>("/variants/search", { q, location_id: locationId ?? undefined, channel, type: types?.join(","), school_id: schoolId ?? undefined, party_id: partyId ?? undefined, item_id: itemId ?? undefined, category: category || undefined }, page, "limit"),
    [locationId, channel, types?.join(","), schoolId, partyId, itemId, category],
  );
  const [picked, setPicked] = useState<VariantHit | null>(null);
  // With the item already chosen the thing that can be missing is a size of it.
  const [owner, setOwner] = useState<{ id: number; sku: string; item_type: string; colour?: string | null } | null>(null);
  const quick = useCreate(itemId ? "size" : "item", create, !itemId && types?.length === 1 && types[0] === "fabric" ? "New fabric" : undefined);
  const askSize = !!itemId && quick.typed !== null;
  useEffect(() => {
    if (!askSize || !itemId || owner?.id === itemId) return;
    api.get<{ item: { id: number; sku: string; item_type: string; colour: string | null } }>(`/items/${itemId}`).then((r) => setOwner(r.data.item)).catch(() => toast.error("This item could not be opened."));
  }, [askSize, itemId, owner?.id]);
  const sizeAdded = async (rec: QuickRecord) => {
    const sku = String(rec.variant_sku ?? "");
    const hits = (await api.get<VariantHit[]>("/variants/search", { q: sku, location_id: locationId ?? undefined, channel, item_id: itemId ?? undefined, limit: 25 })).data ?? [];
    const mine = hits.find((h) => h.id === rec.id);
    if (mine) { setPicked(mine); onChange(mine); } else search(sku);
  };
  const added = async (rec: QuickRecord) => {
    const sku = String(rec.sku ?? rec.name ?? "");
    const hits = (await api.get<VariantHit[]>("/variants/search", { q: sku, location_id: locationId ?? undefined, channel, school_id: schoolId ?? undefined, party_id: partyId ?? undefined, limit: 25 })).data ?? [];
    const mine = hits.filter((h) => h.item_id === rec.id);
    if (mine.length === 1) { setPicked(mine[0]); onChange(mine[0]); return; }
    search(sku);
    toast.info(`${rec.name ?? sku} is added — choose its size in the list.`);
  };
  const options: ComboOption[] = rows.map((v) => ({
    value: String(v.id),
    label: v.label,
    hint: v.variant_sku,
    meta: [v.stock ? `${formatQty(v.stock.available)} ${v.uom} free` : v.uom, v.price ? `₹${v.price.rate}` : null, v.barcode].filter(Boolean).join(" · "),
    badge: v.item_type === "cut_kit" ? "kit" : v.item_type === "fabric" ? "m" : undefined,
  }));
  const current = value ? String(value) : "";
  const selectedOption = picked && String(picked.id) === current ? { value: current, label: picked.label, hint: picked.variant_sku } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  return (
    <>
      <RecordCombobox
        id={id}
        aria-label={ariaLabel}
        value={current}
        options={options}
        onSearch={search}
        onLoadMore={loadMore}
        hasMore={hasMore}
        total={total}
        loading={loading}
        selectedOption={selectedOption}
        placeholder={placeholder}
        emptyText={emptyText}
        disabled={disabled}
        action={quick.action}
        onChange={(v) => {
          const hit = rows.find((r) => String(r.id) === v) ?? null;
          setPicked(hit);
          onChange(hit);
        }}
      />
      {quick.typed !== null && !itemId && <QuickCreateDialog kind="item" typed={quick.typed} itemTypes={types} onClose={quick.close} onCreated={(rec) => void added(rec)} />}
      {quick.typed !== null && itemId && owner?.id === itemId && <QuickCreateDialog kind="size" typed={quick.typed} item={owner} onClose={quick.close} onCreated={(rec) => void sizeAdded(rec)} />}
    </>
  );
}

export interface PartyHit {
  id: number;
  code: string;
  name: string;
  mobile: string | null;
  city: string | null;
  gstin: string | null;
  lead_days: number | null;
  credit_days: number | null;
  payment_terms: string | null;
}

/** Contact picker; `role` narrows to suppliers, customers (incl. schools / institutions) or job workers. */
export function PartyPicker({ value, onChange, role, placeholder = "Search contact…", disabled, selectedLabel, id, create, clearLabel, "aria-label": ariaLabel }: {
  /** As a list filter: a first row that takes the choice away ("All suppliers"). */
  clearLabel?: string;
  create?: CreateOption | false;
  "aria-label"?: string;
  value: number | null | undefined;
  onChange: (party: PartyHit | null) => void;
  role?: "supplier" | "customers" | "job_worker" | "school" | "institution";
  placeholder?: string;
  disabled?: boolean;
  selectedLabel?: string | null;
  id?: string;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<PartyHit>((q, page) => pickerPage<PartyHit>("/parties/search", { q, role }, page, "limit"), [role]);
  const [picked, setPicked] = useState<PartyHit | null>(null);
  const kind: QuickKind | null = role === "supplier" ? "supplier" : role === "job_worker" ? "job_worker" : role === "customers" ? "customer" : role === "institution" ? "institution" : role === "school" ? null : "contact";
  const quick = useCreate(kind, create);
  const current = value ? String(value) : "";
  const known = picked && String(picked.id) === current ? { value: current, label: picked.name, hint: picked.code } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  const asked = useChosenLabel(current && !known ? `/parties/${current}` : null, (d) => (d.party ? { value: String(d.party.id), label: d.party.name, hint: d.party.code } : null));
  const selectedOption = known ?? asked;
  return (
    <>
      <RecordCombobox
        id={id}
        aria-label={ariaLabel}
        value={current}
        options={[...(clearLabel && current ? [{ value: "", label: clearLabel }] : []), ...rows.map((p) => ({ value: String(p.id), label: p.name, hint: p.code, meta: [p.mobile, p.city, p.gstin].filter(Boolean).join(" · ") }))]}
        onSearch={search}
        onLoadMore={loadMore}
        hasMore={hasMore}
        total={total}
        loading={loading}
        loadedCount={rows.length}
        selectedOption={selectedOption}
        placeholder={placeholder}
        disabled={disabled}
        action={quick.action}
        onChange={(v) => {
          const hit = rows.find((r) => String(r.id) === v) ?? null;
          setPicked(hit);
          onChange(hit);
        }}
      />
      {quick.typed !== null && kind && <QuickCreateDialog kind={kind} typed={quick.typed} onClose={quick.close} onCreated={(rec) => { const hit = rec as unknown as PartyHit; setPicked(hit); onChange(hit); }} />}
    </>
  );
}

export interface ItemHit { id: number; sku: string; name: string; item_type: ItemType; uom: string; sizes: string | null; school_name: string | null; category?: string | null; colour?: string | null; base_rate?: number | null; tax_rate?: number | null }

/** Item (not variant) picker — BOM output, price rules, school links. */
export function ItemPicker({ value, onChange, types, schoolId, includeGeneral = true, category, placeholder = "Search item…", emptyText, disabled, selectedLabel, id, create, "aria-label": ariaLabel }: {
  create?: CreateOption | false;
  "aria-label"?: string;
  value: number | null | undefined;
  onChange: (item: ItemHit | null) => void;
  types?: ItemType[];
  schoolId?: number | null;
  /** When schoolId is given, also include general (non-school) items by default. Pass false to list only that school's items. */
  includeGeneral?: boolean;
  category?: string | null;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  selectedLabel?: string | null;
  id?: string;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<ItemHit>(
    async (q, page) => {
      const filters = [...new Set(types?.length ? types : [undefined])];
      const params = {
        search: q,
        status: "active",
        sort: "name",
        dir: "asc",
        school_id: schoolId ?? undefined,
        include_general: schoolId && includeGeneral ? "1" : undefined,
        category: category || undefined,
      };
      return combinedPickerPage<ItemHit>("/items", filters.map((type) => ({ ...params, type })), page);
    },
    [types?.join(","), schoolId, includeGeneral, category],
  );
  const [picked, setPicked] = useState<ItemHit | null>(null);
  const quick = useCreate("item", create, types?.length === 1 && types[0] === "fabric" ? "New fabric" : undefined);
  const current = value ? String(value) : "";
  const known = picked && String(picked.id) === current ? { value: current, label: picked.name, hint: picked.sku } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  const asked = useChosenLabel(current && !known ? `/items/${current}` : null, (d) => (d.item ? { value: String(d.item.id), label: d.item.name, hint: d.item.sku } : null));
  const selectedOption = known ?? asked;
  return (
    <>
      <RecordCombobox
        id={id}
        aria-label={ariaLabel}
        value={current}
        options={rows.map((i) => ({ value: String(i.id), label: i.name, hint: i.sku, meta: [i.colour, i.sizes, i.school_name].filter(Boolean).join(" · ") }))}
        onSearch={search}
        onLoadMore={loadMore}
        hasMore={hasMore}
        total={total}
        loading={loading}
        selectedOption={selectedOption}
        placeholder={placeholder}
        emptyText={emptyText}
        disabled={disabled}
        action={quick.action}
        onChange={(v) => {
          const hit = rows.find((r) => String(r.id) === v) ?? null;
          setPicked(hit);
          onChange(hit);
        }}
      />
      {quick.typed !== null && <QuickCreateDialog kind="item" typed={quick.typed} itemTypes={types} onClose={quick.close} onCreated={(rec) => { const hit = { sizes: null, school_name: null, ...rec } as unknown as ItemHit; setPicked(hit); onChange(hit); }} />}
    </>
  );
}

/**
 * A location dropdown from reference data. `mine` keeps it to where this user
 * works (the server enforces the same — Scope).
 */
export function LocationSelect({ value, onChange, types, mine = false, stockOnly = false, groupUnits = false, excludeIds, partyId, schoolId, placeholder = "Choose location…", includeInactive = false, id, disabled, create, "aria-label": ariaLabel }: {
  "aria-label"?: string;
  /** false: no "New location" line (it shows inside forms for people who may add locations). */
  create?: false;
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  types?: LocationType[];
  mine?: boolean;
  stockOnly?: boolean;
  groupUnits?: boolean;
  excludeIds?: number[];
  partyId?: number | null;
  schoolId?: number | null;
  placeholder?: string;
  includeInactive?: boolean;
  id?: string;
  disabled?: boolean;
}) {
  const { locations } = useReference();
  const { user } = useAuth();
  const mineIds = useMemo(() => new Set((user?.locations ?? []).map((l) => l.id)), [user]);
  const excluded = useMemo(() => new Set(excludeIds ?? []), [excludeIds]);
  const options = locations
    .filter((l) => (includeInactive || l.is_active)
      && (!types || types.includes(l.type))
      && (!stockOnly || l.tracks_stock)
      && (!mine || user?.all_locations || mineIds.has(l.id))
      && !excluded.has(l.id)
      && (!partyId || l.party_id === partyId)
      && (!schoolId || l.school_id === schoolId || l.school_id == null))
    .map((l) => ({ value: l.id, label: `${l.name}${l.is_active ? "" : " (closed)"}`, group: groupUnits && l.type === "unit" ? "Units & job workers" : undefined }));
  const quick = useCreate("location", disabled ? false : create);
  return (
    <>
      <NativeSelect id={id} aria-label={ariaLabel} value={value ?? ""} onChange={(v) => onChange(v ? Number(v) : null)} options={options} placeholder={placeholder} disabled={disabled} action={quick.action} />
      {quick.typed !== null && <QuickCreateDialog kind="location" typed={quick.typed} locationTypes={types} onClose={quick.close} onCreated={(r) => onChange(r.id)} />}
    </>
  );
}

/** A staff member (job card's tailor, cutter or supervisor): the active staff list. */
export function StaffSelect({ value, onChange, department, locationId, excludeId, placeholder = "Nobody yet", emptyText, id, create, disabled, "aria-label": ariaLabel }: {
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  department?: string | null;
  locationId?: number | null;
  excludeId?: number | null;
  placeholder?: string;
  emptyText?: string;
  id?: string;
  create?: false;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<{ id: number; name: string; role_title: string | null; department: string | null }>(
    (q, page) => pickerPage("/staff/options", { q, department: department || undefined, location_id: locationId ?? undefined, exclude_id: excludeId ?? undefined }, page, "limit"),
    [department, locationId, excludeId],
  );
  const [picked, setPicked] = useState<ComboOption | null>(null);
  const quick = useCreate("staff", disabled ? false : create);
  const options = rows.map((s) => ({ value: String(s.id), label: [s.name, s.role_title ?? s.department].filter(Boolean).join(" · ") }));
  useEffect(() => {
    if (!value) return;
    let live = true;
    api.get<{ id: number; name: string; role_title: string | null; department: string | null }[]>("/staff/options", { id: value, limit: 1 }).then((r) => {
      const staff = r.data?.[0];
      if (live && staff) setPicked({ value: String(staff.id), label: [staff.name, staff.role_title ?? staff.department].filter(Boolean).join(" · ") });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [value]);
  return (
    <>
      <RecordCombobox id={id} aria-label={ariaLabel} disabled={disabled} emptyText={emptyText} action={quick.action} value={value ? String(value) : ""} onChange={(v) => { setPicked(options.find((o) => o.value === v) ?? null); onChange(v ? Number(v) : null); }} placeholder={placeholder}
    selectedOption={picked} options={[{ value: "", label: placeholder }, ...options]} onSearch={search} loading={loading} onLoadMore={loadMore} hasMore={hasMore} total={total} loadedCount={rows.length} />
      {quick.typed !== null && <QuickCreateDialog kind="staff" typed={quick.typed} onClose={quick.close} onCreated={(r) => { setPicked({ value: String(r.id), label: String(r.name ?? "") }); search(""); onChange(r.id); }} />}
    </>
  );
}

/** A school from reference data; `placeholder` says what an empty choice means ("General", "Any school"). */
export function SchoolSelect({ value, onChange, placeholder = "Any school", id, create, disabled, "aria-label": ariaLabel }: { disabled?: boolean; value: number | null | undefined; onChange: (id: number | null) => void; placeholder?: string; id?: string; create?: false; "aria-label"?: string }) {
  const { schools } = useReference();
  const quick = useCreate("school", disabled ? false : create);
  return (
    <>
      <NativeSelect id={id} aria-label={ariaLabel} disabled={disabled} value={value ?? ""} onChange={(v) => onChange(v ? Number(v) : null)} options={schools.filter((s) => s.is_active).map((s) => ({ value: s.id, label: s.name }))} placeholder={placeholder} action={quick.action} />
      {quick.typed !== null && <QuickCreateDialog kind="school" typed={quick.typed} onClose={quick.close} onCreated={(r) => onChange(r.id)} />}
    </>
  );
}

/** A fixed option list from reference data (`order_channels`, `adjustment_reasons` …). */
export function RefSelect({ list, value, onChange, placeholder = "Choose…", id, "aria-label": ariaLabel }: {
  "aria-label"?: string;
  list: "item_types" | "uoms" | "location_types" | "price_channels" | "order_channels" | "payment_methods" | "adjustment_reasons" | "return_reasons" | "roles" | "movement_types";
  value: string | null | undefined;
  onChange: (v: string) => void;
  placeholder?: string;
  id?: string;
}) {
  const { options } = useReference();
  return <NativeSelect id={id} aria-label={ariaLabel} value={value ?? ""} onChange={onChange} options={options(list)} placeholder={placeholder} />;
}
