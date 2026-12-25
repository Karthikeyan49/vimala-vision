import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Boxes, Columns3, IndianRupee, SlidersHorizontal, Ticket, UserCog, Users, type LucideIcon } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ChoiceChips, DateRangeInput, FieldGroup } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { PaginationBar } from "@/components/PaginationBar";
import { SearchInput } from "@/components/SearchInput";
import { SortableHeader } from "@/components/SortableHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { useFetch } from "@/hooks/useRecord";
import { ACCENTS, type Accent } from "@/lib/accents";
import { api, qs } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, formatQty, inr } from "@/lib/format";
import { useService } from "@/lib/service";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";

type Kind = "text" | "number" | "money" | "percent" | "date" | "datetime" | "enum" | "bool";
interface Column { key: string; label: string; type: Kind; role: "field" | "group" | "measure" }
interface Filter { field: string; op: string; value: unknown }
interface Definition { dataset: string; columns?: string[]; group_by?: string[]; measures?: string[]; filters?: Filter[]; date_field?: string; range?: string; from?: string; to?: string; sort?: string; dir?: "asc" | "desc"; page?: number; per_page?: number | "all" }
interface Subject { key: string; label: string; blurb: string; fields: { key: string; label: string; type: Kind; options: string[] | null }[]; date_fields: { key: string; label: string }[]; default_date: string; default_columns: string[] }
interface Preset { key: string; name: string; category: string; why: string; definition: Definition }
interface Library { categories: Record<string, string>; subjects: Subject[]; presets: Preset[] }
type Row = Record<string, string | number | boolean | null>;
interface Result { columns: Column[]; rows: Row[]; totals: Row | null; applied: { sort: string; dir: "asc" | "desc" }; pagination: { page: number; per_page: number; total: number; total_pages: number } }

const LOOK: Record<string, { icon: LucideIcon; accent: Accent }> = { customers: { icon: Users, accent: "brand" }, recharge: { icon: IndianRupee, accent: "emerald" }, tickets: { icon: Ticket, accent: "amber" }, store: { icon: Boxes, accent: "violet" }, staff: { icon: UserCog, accent: "sky" } };
const RANGES = [["today", "Today"], ["yesterday", "Yesterday"], ["last_7_days", "Last 7 days"], ["this_month", "This month"], ["last_month", "Last month"], ["last_90_days", "Last 90 days"], ["this_year", "This year"], ["all_time", "All dates"], ["custom", "From and to…"]].map(([value, label]) => ({ value, label }));

/** Reports: choose one, change its dates, filters and columns, and save it as Excel. */
export default function Reports() {
  const { data, error } = useFetch<Library>("/admin/reports");
  const [params] = useSearchParams();
  const open = params.get("report");
  const found = useMemo(() => {
    if (!data || !open) return null;
    const p = data.presets.find((x) => x.key === open);
    if (p) return { name: p.name, why: p.why, definition: p.definition, subject: data.subjects.find((s) => s.key === p.definition.dataset)! };
    const s = data.subjects.find((x) => `list-${x.key}` === open);
    return s ? { name: `${s.label}: full list`, why: s.blurb, definition: { dataset: s.key, columns: s.default_columns, date_field: s.default_date, range: "all_time" } as Definition, subject: s } : null;
  }, [data, open]);
  if (error) return <Screen code="RP-01" title="Reports" description=""><p className="text-sm text-destructive">{error}</p></Screen>;
  if (open && found) return <OneReport key={open} reportKey={open} {...found} />;
  return <LibraryPage data={data} />;
}

function LibraryPage({ data }: { data: Library | null }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const cards = [...(data?.presets ?? []).map((p) => ({ key: p.key, name: p.name, why: p.why, category: p.category })), ...(data?.subjects ?? []).map((s) => ({ key: `list-${s.key}`, name: `${s.label}: full list`, why: s.blurb, category: "lists" }))].filter((c) => !q || `${c.name} ${c.why}`.toLowerCase().includes(q));
  const groups = [...Object.entries(data?.categories ?? {}), ["lists", "Full lists"]].map(([key, label]) => ({ key, label, cards: cards.filter((c) => c.category === key) })).filter((g) => g.cards.length);
  return (
    <Screen code="RP-01" title="Reports" description="Every report can be saved as Excel. GST and Profit & Loss are under Accounts.">
      <SearchInput containerClassName="w-full max-w-md" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a report…" />
      <div className="mt-5 space-y-6">
        {groups.map((g) => {
          const { icon: Icon, accent } = LOOK[g.key] ?? { icon: Columns3, accent: "slate" as Accent };
          return (
            <section key={g.key}>
              <h2 className="mb-2.5 text-sm font-semibold text-foreground">{g.label}</h2>
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {g.cards.map((c) => (
                  <li key={c.key}>
                    <button type="button" onClick={() => navigate(`/reports?report=${c.key}`)} className="flex h-full w-full cursor-pointer items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", ACCENTS[accent].tile, ACCENTS[accent].icon)}><Icon className="h-[1.1rem] w-[1.1rem]" aria-hidden /></span>
                      <span className="min-w-0"><span className="block font-medium text-foreground">{c.name}</span><span className="mt-0.5 block text-sm text-muted-foreground">{c.why}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {data && !groups.length && <p className="text-sm text-muted-foreground">No report with that name</p>}
      </div>
    </Screen>
  );
}

const isNumber = (t: Kind) => t === "number" || t === "money" || t === "percent";
const MONTH = /^\d{4}-\d{2}$/;
function text(v: Row[string], t: Kind): string {
  if (v === null || v === undefined || v === "") return "—";
  if (t === "money") return inr(Number(v));
  if (t === "number" || t === "percent") return `${formatQty(Number(v))}${t === "percent" ? "%" : ""}`;
  if (t === "bool") return Number(v) || v === true ? "Yes" : "No";
  if (t === "enum") return statusLabel(String(v));
  if (MONTH.test(String(v))) return `${String(v).slice(5)}-${String(v).slice(0, 4)}`;
  return t === "date" ? formatDate(String(v)) : t === "datetime" ? formatDateTime(String(v)) : String(v);
}

function OneReport({ reportKey, name, why, definition, subject }: { reportKey: string; name: string; why: string; definition: Definition; subject: Subject }) {
  const service = useService();
  const [def, setDef] = useState<Definition>({ per_page: 25, page: 1, ...definition });
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<"filters" | "columns" | null>(null);
  const change = (p: Partial<Definition>) => setDef((d) => ({ ...d, page: 1, ...p }));
  const run = (d: Definition) => api.post<Result>(`/admin/reports/run${qs({ service: subject.fields.some((f) => f.key === "service") ? service : "" })}`, d);
  useEffect(() => {
    if (def.range === "custom" && !(def.from && def.to)) return;
    let live = true;
    setLoading(true);
    run(def).then((r) => { if (live) { setResult(r.data); setError(null); } }).catch((e) => { if (live) setError(errorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def, service]);
  const cols = result?.columns ?? [];
  const p = result?.pagination;
  const active = (def.filters ?? []).length;
  return (
    <Screen code="RP-02" title={name} description={why} backTo="/reports" backLabel="Reports"
      actions={<ListExport<Row> rows={result?.rows} list={result ? { rows: result.rows, pagination: p as never, fetchAll: async () => (await run({ ...def, page: 1, per_page: "all" })).data.rows } : undefined}
        spec={{ key: reportKey, title: name, columns: cols.map((c) => [c.key, c.label, (r) => (isNumber(c.type) ? Number(r[c.key] ?? 0) : text(r[c.key], c.type) === "—" ? "" : text(r[c.key], c.type))]) }} />}>
      <div className="rounded-xl border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b p-2.5">
          <NativeSelect aria-label="Dates" className="w-full sm:w-44" value={def.range} onChange={(range) => change({ range })} options={RANGES} />
          {def.range === "custom" && <DateRangeInput from={def.from} to={def.to} presets={[]} onChange={(from, to) => change({ from, to })} />}
          <span className="hidden flex-1 text-sm text-muted-foreground sm:block">{subject.date_fields.find((d) => d.key === def.date_field)?.label}</span>
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setDialog("filters")}><SlidersHorizontal className="h-4 w-4" /> Filters{active > 0 && ` (${active})`}</Button>
          {def.columns && <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setDialog("columns")}><Columns3 className="h-4 w-4" /> Columns</Button>}
        </div>
        {error ? <p className="p-4 text-sm text-destructive">{error}</p> : (
          <ScrollableX>
            <table className={cn("w-full text-sm", loading && "opacity-60")}>
              <thead><tr className="border-b bg-muted/60">{cols.map((c) => <SortableHeader key={c.key} label={c.label} sortKey={c.key} activeSort={result?.applied.sort ?? ""} dir={result?.applied.dir ?? "asc"} align={isNumber(c.type) ? "right" : "left"} onSort={(sort) => change({ sort, dir: result?.applied.sort === sort && result.applied.dir === "asc" ? "desc" : "asc" })} />)}</tr></thead>
              <tbody>
                {result?.rows.map((r, i) => <tr key={i} className="border-b">{cols.map((c) => <td key={c.key} className={cn("px-3 py-2.5 align-top", isNumber(c.type) ? "whitespace-nowrap text-right tabular-nums" : c.type === "text" ? "min-w-[8rem]" : "whitespace-nowrap")}>{c.type === "enum" && c.key !== "service" && r[c.key] ? <StatusBadge value={String(r[c.key])} /> : text(r[c.key], c.type)}</td>)}</tr>)}
                {result && !result.rows.length && <tr><td colSpan={Math.max(1, cols.length)} className="px-4 py-10 text-center text-muted-foreground">Nothing in these dates</td></tr>}
              </tbody>
              {!!result?.totals && result.rows.length > 0 && <tfoot><tr className="bg-muted/40 font-semibold">{cols.map((c, i) => <td key={c.key} className={cn("px-3 py-2.5", isNumber(c.type) && "text-right tabular-nums")}>{c.role === "measure" ? text(result.totals![c.key], c.type) : i === 0 ? "Total" : ""}</td>)}</tr></tfoot>}
            </table>
          </ScrollableX>
        )}
        {p && <PaginationBar page={p.page} totalPages={p.total_pages} total={p.total} itemLabel="rows" perPage={p.per_page} onPerPage={(per_page) => change({ per_page })} onPage={(page) => setDef((d) => ({ ...d, page }))} />}
      </div>
      {dialog === "filters" && <Filters def={def} subject={subject} onClose={() => setDialog(null)} onSave={(d) => change(d)} />}
      {dialog === "columns" && <Columns def={def} subject={subject} onClose={() => setDialog(null)} onSave={(columns) => change({ columns })} />}
    </Screen>
  );
}

/** A dropdown for every column with fixed words, and "contains" for the names people look for. */
function Filters({ def, subject, onClose, onSave }: { def: Definition; subject: Subject; onClose: () => void; onSave: (d: Partial<Definition>) => void }) {
  const [filters, setFilters] = useState<Filter[]>(def.filters ?? []);
  const [date, setDate] = useState(def.date_field ?? subject.default_date);
  const fields = subject.fields.filter((f) => f.options || f.type === "bool" || ["name", "area", "staff", "item", "supplier", "plan"].includes(f.key));
  const valueOf = (key: string) => { const f = filters.find((x) => x.field === key); if (!f) return ""; return typeof f.value === "boolean" ? (f.value ? "1" : "0") : Array.isArray(f.value) ? (f.value.length === 1 ? String(f.value[0]) : "+") : String(f.value); };
  const put = (key: string, f: Filter | null) => setFilters((all) => [...all.filter((x) => x.field !== key), ...(f ? [f] : [])]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Filters" submitLabel="Show" size="md" onSubmit={async () => { onSave({ filters: filters.filter((f) => f.value !== ""), date_field: date }); return { message: "" }; }}>
      <FieldGroup>
        {subject.date_fields.length > 1 && <Field label="Dates are" className="sm:col-span-2"><NativeSelect value={date} onChange={setDate} options={subject.date_fields.map((d) => ({ value: d.key, label: d.label }))} /></Field>}
        {fields.map((f) => (
          <Field key={f.key} label={f.label}>
            {f.options ? <NativeSelect value={valueOf(f.key)} placeholder="All" onChange={(v) => put(f.key, v ? { field: f.key, op: "eq", value: v } : null)} options={[...(valueOf(f.key) === "+" ? [{ value: "+", label: (filters.find((x) => x.field === f.key)!.value as string[]).map(statusLabel).join(", ") }] : []), ...f.options.filter(Boolean).map((o) => ({ value: o, label: statusLabel(o) }))]} />
              : f.type === "bool" ? <NativeSelect value={valueOf(f.key)} placeholder="All" onChange={(v) => put(f.key, v ? { field: f.key, op: "eq", value: v === "1" } : null)} options={[{ value: "1", label: "Yes" }, { value: "0", label: "No" }]} />
                : <SearchInput containerClassName="w-full" placeholder="Contains…" value={valueOf(f.key)} onChange={(e) => put(f.key, e.target.value ? { field: f.key, op: "contains", value: e.target.value } : null)} />}
          </Field>
        ))}
      </FieldGroup>
    </FormDialog>
  );
}

function Columns({ def, subject, onClose, onSave }: { def: Definition; subject: Subject; onClose: () => void; onSave: (columns: string[]) => void }) {
  const [chosen, setChosen] = useState<string[]>(def.columns ?? subject.default_columns);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Columns" submitLabel="Show" size="md" disabled={!chosen.length} onSubmit={async () => { onSave(chosen); return { message: "" }; }}>
      <ChoiceChips ariaLabel="Columns" multiple value={chosen} onChange={(v) => setChosen(Array.isArray(v) ? v : [v])} options={subject.fields.map((f) => ({ value: f.key, label: f.label }))} />
    </FormDialog>
  );
}
