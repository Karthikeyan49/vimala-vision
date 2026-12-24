import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { QuickCreateDialog, useQuickCreate } from "@/components/erp/QuickCreate";
import { Field } from "@/components/raymond/Field";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { SizeQtyGrid } from "@/components/forms";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import type { UnitSummary } from "./jobwork";

/** The units to give a job card to, each marked as in-house or as a job worker's. */
export function UnitSelect({ value, onChange, onSelectUnit, excludeIds, id, create }: {
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  onSelectUnit?: (u: UnitSummary | null) => void;
  excludeIds?: number[];
  id?: string;
  /** false: no "New unit" line. */
  create?: false;
}) {
  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  const excluded = useMemo(() => new Set(excludeIds ?? []), [excludeIds]);
  const list = (units.data ?? []).filter((u) => !excluded.has(u.id));
  const options = list.map((u) => ({
    value: String(u.id),
    label: u.name,
    hint: u.worker_name ? `job worker: ${u.worker_name}` : "in-house",
  }));
  const mayAdd = useQuickCreate("location", create === false);
  const [typed, setTyped] = useState<string | null>(null);
  // A unit just added is known in full (its job worker) once the list has been read again.
  const [fresh, setFresh] = useState<number | null>(null);
  useEffect(() => {
    const made = fresh ? units.data?.find((u) => u.id === fresh) : undefined;
    if (made) { setFresh(null); onSelectUnit?.(made); }
  }, [fresh, units.data, onSelectUnit]);
  return (
    <>
    <RecordCombobox
      id={id}
      action={mayAdd ? { label: "New unit", icon: <Plus className="h-4 w-4" />, onSelect: setTyped } : undefined}
      value={value ? String(value) : ""}
      onChange={(v) => {
        const pickedId = v ? Number(v) : null;
        onChange(pickedId);
        onSelectUnit?.(pickedId ? list.find((u) => u.id === pickedId) ?? null : null);
      }}
      options={options}
      placeholder="Choose unit…"
      searchPlaceholder="Search unit or job worker…"
    />
    {typed !== null && <QuickCreateDialog kind="location" typed={typed} locationTypes={["unit"]} onClose={() => setTyped(null)} onCreated={(r) => { onChange(r.id); setFresh(r.id); void units.reload(); }} />}
    </>
  );
}

/** The units as a list filter: beside each name, how much work it holds now. `value` is a location id, "" for all. */
export function UnitFilter({ value, onChange, units }: { value: string | undefined; onChange: (v: string) => void; units: UnitSummary[] | null | undefined }) {
  return (
    <RecordCombobox
      aria-label="Unit"
      value={value ?? ""}
      onChange={onChange}
      placeholder="All units"
      searchPlaceholder="Search unit or job worker…"
      options={[{ value: "", label: "All units" }, ...(units ?? []).map((u) => ({
        value: String(u.id),
        label: u.name,
        meta: [u.worker_name ?? "In-house", u.open_cards ? `${u.open_cards} open` : "nothing open", u.overdue_cards ? `${u.overdue_cards} late` : null, u.pending_pcs ? `${u.pending_pcs} pcs to come` : null].filter(Boolean).join(" · "),
      }))]}
    />
  );
}

interface KitItem { id: number; name: string; sku: string; school_name?: string | null }
interface KitStock { variant_id: number; item_id: number; item_name: string; size: string | null; variant_sku: string; available: number; school_name: string | null }

/** Which cut-piece kit, and how many sets of each size. Sets are keyed by cut-kit variant id. */
export interface CutPick { itemId: number | null; sets: Record<string, string> }
export const EMPTY_CUT: CutPick = { itemId: null, sets: {} };

/**
 * Cut pieces to hand a unit: searches cut-kit items via server pagination (`per_page: 30`), then loads
 * the chosen kit's available sizes at `locationId`. `planBySize` pre-fills sets from the card plan.
 */
export function CutPiecesPicker({ locationId, value, onChange, planBySize = {}, label = "Cut pieces to issue" }: {
  locationId: number | null; value: CutPick; onChange: (v: CutPick) => void; planBySize?: Record<string, number>; label?: string;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<KitItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadPage = useCallback(async (term: string, p: number, append: boolean) => {
    setLoading(true);
    try {
      const res = await api.get<KitItem[]>("/items", { type: "cut_kit", status: "active", search: term || undefined, page: p, per_page: 30 });
      const rows = res.data ?? [];
      setItems((prev) => (append ? [...prev, ...rows.filter((r) => !prev.some((x) => x.id === r.id))] : rows));
      setTotal(res.pagination?.total ?? rows.length);
      setPage(p);
    } catch {
      if (!append) setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void loadPage(search, 1, false); }, 150);
    return () => clearTimeout(t);
  }, [search, loadPage]);

  const stock = useFetch<KitStock[]>(locationId && value.itemId ? "/stock" : null, {
    category: "cut_kit",
    location_id: locationId,
    search: items.find((k) => k.id === value.itemId)?.sku ?? undefined,
    per_page: 100,
  });

  const kitRows = useMemo(
    () => (stock.data ?? []).filter((r) => r.item_id === value.itemId && r.available > 0),
    [stock.data, value.itemId],
  );

  const selectedKit = items.find((k) => k.id === value.itemId);
  const selectedOption: ComboOption | null = selectedKit
    ? { value: String(selectedKit.id), label: selectedKit.name, hint: selectedKit.sku }
    : value.itemId ? { value: String(value.itemId), label: `Cut kit #${value.itemId}` } : null;

  const pick = async (id: number | null) => {
    if (!id || !locationId) {
      onChange({ itemId: id, sets: {} });
      return;
    }
    const chosen = items.find((x) => x.id === id);
    const res = await api.get<KitStock[]>("/stock", { category: "cut_kit", location_id: locationId, search: chosen?.sku ?? undefined, per_page: 100 }).catch(() => null);
    const rows = (res?.data ?? []).filter((r) => r.item_id === id && r.available > 0);
    const sets: Record<string, string> = {};
    for (const r of rows) {
      const want = planBySize[r.size ?? ""] ?? 0;
      if (want > 0) sets[r.variant_id] = String(Math.min(want, Math.floor(r.available)));
    }
    onChange({ itemId: id, sets });
  };

  return (
    <div className="space-y-2">
      <Field label={label} hint={!locationId ? "Choose where the cut pieces are" : value.itemId && !kitRows.length && !stock.loading ? "No cut pieces in stock for this kit at the source location" : undefined}>
        <RecordCombobox
          value={value.itemId ? String(value.itemId) : ""}
          onChange={(v) => { void pick(v ? Number(v) : null); }}
          onSearch={setSearch}
          loading={loading}
          hasMore={items.length < total}
          total={total}
          onLoadMore={() => { void loadPage(search, page + 1, true); }}
          selectedOption={selectedOption}
          placeholder="Choose cut-piece kit…"
          searchPlaceholder="Search cut-piece kit…"
          options={items.map((k) => ({ value: String(k.id), label: k.name, hint: k.sku, meta: k.school_name ?? undefined }))}
        />
      </Field>
      {kitRows.length > 0 && <SizeQtyGrid uom="set" showStock sizes={kitRows.map((r) => ({ key: String(r.variant_id), label: r.size ?? r.variant_sku, stock: r.available }))}
        values={value.sets} onChange={(sets) => onChange({ ...value, sets })} />}
    </div>
  );
}

/** The [{variant_id, sets}] lines of a pick, positive sets only. */
export const cutLines = (c: CutPick) => Object.entries(c.sets).filter(([, q]) => Number(q) > 0).map(([id, q]) => ({ variant_id: Number(id), sets: Number(q) }));
