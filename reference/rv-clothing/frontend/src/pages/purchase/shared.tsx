import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Step } from "@/components/erp/Pipeline";
import { PartyPicker } from "@/components/erp/Pickers";
import { qty } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/admin";

/** `?open=<id>` opens that record's drawer (the Approvals inbox and other screens link like that); the param is then dropped. */
export function useOpenParam(open: (id: number) => void): void {
  const [params, setParams] = useSearchParams();
  const raw = params.get("open");
  useEffect(() => {
    const id = Number(raw);
    if (raw && id > 0) {
      open(id);
      const next = new URLSearchParams(params);
      next.delete("open");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);
}

/** A WhatsApp link to an Indian mobile number with the text filled in. */
export function waLink(phone: string | null | undefined, text: string): string {
  const digits = (phone ?? "").replace(/\D/g, "").slice(-10);
  return `https://wa.me/${digits ? `91${digits}` : ""}?text=${encodeURIComponent(text)}`;
}

export const PRIORITY_LABEL: Record<string, string> = { normal: "Normal", urgent: "Urgent" };

/** A paged sub-list of a record (a vendor's orders, bills …): rows, page controls, reload. */
export function usePagedFetch<T>(path: string | null, params: Record<string, string | number | undefined> = {}) {
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<T[]>([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(params);
  useEffect(() => { setPage(1); }, [path, key]);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setLoading(true);
    api.get<T[]>(path, { ...params, page, per_page: 25 })
      .then((r) => { if (!live) return; setRows(r.data ?? []); setPages((r as unknown as { pagination?: { total_pages: number } }).pagination?.total_pages ?? 1); setTotal((r as unknown as { pagination?: { total: number } }).pagination?.total ?? (r.data ?? []).length); })
      .catch(() => { if (live) setRows([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key, page, nonce]);
  return { rows, page, setPage, pages, total, loading, reload: () => setNonce((n) => n + 1) };
}

/** Previous / next under a MiniTable. */
export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (pages <= 1) return total ? <p className="text-xs text-muted-foreground">{total} in all</p> : null;
  return (
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      <span>Page {page} of {pages} · {total} in all</span>
      <span className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} title={page <= 1 ? "Already on first page" : undefined} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="outline" disabled={page >= pages} title={page >= pages ? "Already on last page" : undefined} onClick={() => onPage(page + 1)}>Next</Button>
      </span>
    </div>
  );
}

/** Keep the same supplier filter across purchase lists. */
export function SupplierFilter({ value, onChange }: { value?: string; onChange: (value: string) => void }) {
  return <PartyPicker aria-label="Supplier" role="supplier" placeholder="All suppliers" clearLabel="All suppliers"
    value={Number(value) || null} onChange={(p) => onChange(p ? String(p.id) : "")} create={false} />;
}

/** Build the common progress steps for records with a linear workflow. */
// eslint-disable-next-line react-refresh/only-export-components
export function purchaseSteps(titles: string[], current: number, stopped = false): Step[] {
  return titles.map((title, index) => ({
    key: title, title,
    state: index < current ? "done" : index === current ? (stopped ? "stopped" : "current") : "todo",
  }));
}

// eslint-disable-next-line react-refresh/only-export-components
export function lineQuantity<T extends { uom: string }>(lines: T[], value: (line: T) => number) {
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.uom, (totals.get(line.uom) ?? 0) + value(line));
  return [...totals].map(([uom, total]) => qty(total, uom)).join(" / ") || "0";
}
