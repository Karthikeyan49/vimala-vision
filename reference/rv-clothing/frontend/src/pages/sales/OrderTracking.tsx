import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Ruler, Search, SlidersHorizontal } from "lucide-react";
import { CardTable } from "@/components/erp/CardTable";
import { FigureRow } from "@/components/erp/Screen";
import { Checks } from "@/components/erp/RecordDrawer";
import { RefSelect, SchoolSelect } from "@/components/erp/Pickers";
import { NativeSelect } from "@/components/raymond/Field";
import { PaginationBar } from "@/components/PaginationBar";
import { StatusBadge } from "@/components/StatusBadge";
import { SortableHeader } from "@/components/SortableHeader";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SwitchRow } from "@/components/forms";
import { useClientSort } from "@/hooks/useClientSort";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import { useFetch } from "@/hooks/useRecord";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { formatDate, inr } from "@/lib/format";
import { cn } from "@/lib/utils";

interface BoardRow {
  id: number; so_no: string; status: string; channel: string; order_date: string; required_date: string; total: number; customer_name: string; school_name: string | null; person_name: string | null;
  days_late: number; stage: string; part_dispatched?: boolean; remaining_stage?: string | null; with: string[]; pending_qty: number; open_cards: number; methods: string[]; ordered_qty: number; people: number; measured: boolean;
}
const METHOD: Record<string, string> = { stock: "Stock", buy: "Buy", buy_process: "Buy + work", make: "Make" };
const STAGES = ["Draft — to confirm", "Pending approval", "Credit hold", "Purchasing", "To start production", "In production", "Quality check", "Waiting for stock", "Ready to dispatch", "Part dispatched"];

/**
 * SL-10 Order tracking (requiremt2.md 6.3 §7): every open order on one board — its stage (read from its lines, POs and
 * job cards, never typed), who has it (the unit, person or department of its job cards, the supplier of its POs), the
 * pieces still to deliver and how late it is. A ready-stock order goes straight to "Ready to dispatch"; a measured
 * school or corporate order passes through purchasing, production and QC.
 */
export function OrderTrackingPanel() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("search") ?? params.get("q") ?? "");
  const [schoolFilter, setSchoolFilter] = useScopedFilter("school_id", params.get("school_id") ?? "");
  const school = Number(schoolFilter) || null;
  const stage = params.get("stage") ?? "";
  const channel = params.get("channel") ?? "";
  const method = params.get("method") ?? "";
  const late = params.get("overdue") === "1";
  const filterCount = [stage, channel, method, late].filter(Boolean).length;
  const page = Math.max(1, Number(params.get("page") || 1) || 1);
  const perPage = Math.max(10, Number(params.get("per_page") || 50) || 50);
  const navigate = useNavigate();
  const activeSearch = params.get("search") ?? params.get("q") ?? "";
  const { data, loading } = useFetch<{
    rows: BoardRow[];
    counts: Record<string, number>;
    pagination?: { total: number; page: number; per_page: number; total_pages: number };
  }>("/sales-orders/tracking", {
    school_id: school,
    stage: stage || undefined,
    channel: channel || undefined,
    method: method || undefined,
    overdue: late ? 1 : undefined,
    search: activeSearch || undefined,
    page,
    per_page: perPage,
  });
  const set = (k: string, v: string | null) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v); else n.delete(k);
    if (k === "search") n.delete("q");
    if (k !== "page" && k !== "per_page") n.delete("page");
    setParams(n, { replace: true });
  };
  const rows = data?.rows ?? [];
  const counts = data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const pg = data?.pagination ?? { total, page, per_page: perPage, total_pages: 1 };
  const urlSort = params.get("sort");
  const urlDir = params.get("dir");
  const { rows: sortedRows, sort, dir, toggleSort, setOrder } = useClientSort(rows, {
    defaultSort: "required_date",
    defaultDir: "asc",
    initialSort: urlSort && ["order_date", "customer", "pending_qty", "required_date"].includes(urlSort) ? urlSort : undefined,
    initialDir: urlDir === "asc" || urlDir === "desc" ? urlDir : undefined,
    accessors: {
      order_date: (r) => r.order_date,
      customer: (r) => r.person_name ?? r.customer_name,
      pending_qty: (r) => r.pending_qty,
      required_date: (r) => r.required_date,
    },
    tieBreaker: (r) => r.id,
  });
  const syncSortUrl = (nextSort: string, nextDir: "asc" | "desc") => {
    const n = new URLSearchParams(params);
    n.set("sort", nextSort);
    n.set("dir", nextDir);
    setParams(n, { replace: true });
  };
  const handleOrder = (key: string, nextDir: "asc" | "desc") => {
    setOrder(key, nextDir);
    syncSortUrl(key, nextDir);
  };
  const handleToggleSort = (key: string) => {
    const nextDir = sort === key ? (dir === "desc" ? "asc" : "desc") : "asc";
    toggleSort(key);
    syncSortUrl(key, nextDir);
  };
  return (
    <div className="space-y-4">
      <FigureRow items={[{ label: "Open orders", value: total }, { label: "Purchasing", value: counts["Purchasing"] ?? 0 }, { label: "In production / QC", value: (counts["In production"] ?? 0) + (counts["Quality check"] ?? 0) }, { label: "Ready to dispatch", value: counts["Ready to dispatch"] ?? 0, tone: "good" }]} />
      <div data-list-card="" className="min-w-0 rounded-lg border bg-card">
      <div data-list-filters="" className="flex flex-wrap items-center gap-2 border-b p-3">
        <div className="w-fit min-w-44 max-w-full"><SchoolSelect aria-label="School" create={false} value={school} onChange={(v) => { setSchoolFilter(v ? String(v) : ""); set("page", null); }} placeholder="All schools" /></div>
        <div className="relative w-full sm:min-w-52 sm:flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search orders" data-own-enter="" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") set("search", q.trim() || null); }} onBlur={() => set("search", q.trim() || null)} placeholder="Order number, customer or person" /></div>
        <Popover>
          <PopoverTrigger asChild><Button variant="field" size="sm" type="button" aria-label={filterCount ? `Filters, ${filterCount} on` : "Filters"}>
            <SlidersHorizontal className="h-4 w-4" /> Filters {filterCount > 0 && <span className="rounded-full bg-primary px-1.5 text-primary-foreground">{filterCount}</span>}
          </Button></PopoverTrigger>
          <PopoverContent align="end" aria-label="Filters" className="w-72 max-w-[calc(100vw-1.5rem)] space-y-3">
            <NativeSelect aria-label="Stage" value={stage} onChange={(v) => set("stage", v || null)} placeholder="All stages" options={STAGES.map((s) => ({ value: s, label: `${s}${counts[s] ? ` (${counts[s]})` : ""}` }))} />
            <RefSelect aria-label="Channel" list="order_channels" value={channel} onChange={(v) => set("channel", v || null)} placeholder="All channels" />
            <NativeSelect aria-label="How it is supplied" value={method} onChange={(v) => set("method", v || null)} placeholder="Stock, buy or make" options={Object.entries(METHOD).map(([k, l]) => ({ value: k, label: l }))} />
            <SwitchRow label="Late only" checked={late} onChange={(v) => set("overdue", v ? "1" : null)} />
            {filterCount > 0 && <Button type="button" size="sm" variant="outline" onClick={() => {
              const next = new URLSearchParams(params);
              for (const key of ["stage", "channel", "method", "overdue", "page"]) next.delete(key);
              setParams(next, { replace: true });
            }}>Clear filters</Button>}
          </PopoverContent>
        </Popover>
        {rows.length > 1 && (
          <div className="ml-auto">
            <ListSortControl columns={[{ label: "Order date", sortKey: "order_date" }, { label: "Customer", sortKey: "customer" }, { label: "Pending", sortKey: "pending_qty", align: "right" }, { label: "Deliver by", sortKey: "required_date" }]} sort={sort ?? ""} dir={dir} onSort={handleOrder} />
          </div>
        )}
      </div>
      <CardTable columns={7} className="rounded-none border-0">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
            <SortableHeader label="Order" sortKey="order_date" activeSort={sort} dir={dir} onSort={handleToggleSort} className="px-3 py-2" />
            <SortableHeader label="Customer" sortKey="customer" activeSort={sort} dir={dir} onSort={handleToggleSort} className="px-3 py-2" />
            <th className="px-3 py-2 text-left">Stage</th><th className="px-3 py-2 text-left">With</th>
            <th className="px-3 py-2 text-left">How</th>
            <SortableHeader label="Pending" sortKey="pending_qty" activeSort={sort} dir={dir} onSort={handleToggleSort} align="right" className="px-3 py-2" />
            <SortableHeader label="Deliver by" sortKey="required_date" activeSort={sort} dir={dir} onSort={handleToggleSort} className="px-3 py-2" />
          </tr></thead>
          <tbody>
            {sortedRows.map((r) => (
              <tr key={r.id} tabIndex={0} className="cursor-pointer border-t align-top hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
                onClick={() => navigate(`/sales/orders/${r.id}`)} onKeyDown={(e) => { if (e.key === "Enter") navigate(`/sales/orders/${r.id}`); }}>
                <td className="px-3 py-2"><span className="font-semibold text-primary">{r.so_no}</span><span className="block text-xs text-muted-foreground">{formatDate(r.order_date)} · {inr(r.total)}</span></td>
                <td className="px-3 py-2">{r.person_name ?? r.customer_name}<span className="block text-xs text-muted-foreground">{[r.school_name, r.channel].filter(Boolean).join(" · ")}</span></td>
                <td className="px-3 py-2"><StatusBadge value={r.stage === "Ready to dispatch" ? "ready" : r.stage.startsWith("Draft") ? "draft" : r.stage === "Pending approval" ? "pending_approval" : r.stage === "Credit hold" ? "credit_hold" : "in_progress"} label={r.stage} />
                  {r.part_dispatched && r.remaining_stage && <span className="mt-1 block text-xs text-muted-foreground">Remaining: {r.remaining_stage}</span>}
                  {r.measured && <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Ruler className="h-3 w-3" /> {r.people} measured</span>}</td>
                <td className="px-3 py-2 text-xs">{r.with.length ? r.with.map((w) => <span key={w} className="block">{w}</span>) : <span className="text-muted-foreground">—</span>}</td>
                <td className="px-3 py-2 text-xs">{r.methods.map((m) => METHOD[m] ?? m).join(", ")}</td>
                <td className="px-3 py-2 text-right tabular-nums"><strong>{r.pending_qty}</strong><span className="block text-xs text-muted-foreground">of {r.ordered_qty}</span></td>
                <td className={cn("px-3 py-2", r.days_late > 0 && "text-destructive")}>{formatDate(r.required_date)}{r.days_late > 0 && <span className="flex items-center gap-1 text-xs"><AlertTriangle className="h-3 w-3" /> {r.days_late} day{r.days_late === 1 ? "" : "s"} late</span>}</td>
              </tr>
            ))}
            {!loading && !rows.length && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No open orders here.</td></tr>}
          </tbody>
        </table>
      </CardTable>
      {pg.total > 0 && (
        <PaginationBar page={pg.page} totalPages={pg.total_pages} total={pg.total} perPage={pg.per_page} loading={loading} itemLabel="orders"
          onPage={(p) => set("page", p > 1 ? String(p) : null)}
          onPerPage={(s) => { const n = new URLSearchParams(params); n.set("per_page", String(s)); n.delete("page"); setParams(n, { replace: true }); }} />
      )}
      </div>
      <Checks items={["A ready-stock order goes straight to dispatch. A made-to-order item goes through production and quality checks.", "The With column shows the people, units and suppliers working on the order."]} />
    </div>
  );
}

/** Legacy `/sales/tracking` URL: forwards into SL-01 Sales Orders → Tracking while preserving query filters. */
export default function OrderTracking() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("view", "tracking");
  return <Navigate to={`/sales/orders?${next.toString()}`} replace />;
}
