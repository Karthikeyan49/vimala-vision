/* eslint-disable react-refresh/only-export-components -- the money pages' small shared pieces live together */
import { useEffect, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { NativeSelect } from "@/components/list/Field";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDateTime } from "@/lib/format";
import { sections } from "@/lib/navigation";

export interface AccountOption { id: number; name: string; kind: "cash" | "bank"; opening_on: string | null }
export interface People { made_by: string | null; made_at: string | null; cancel_reason: string; cancelled_by: string | null; cancelled_at: string | null }
export interface GstSplit { taxable: number; cgst: number; sgst: number; igst: number; total: number }
export interface EntrySummary { posted: number; cancelled: number; amount: number }

/** "Paid from" and "Received in". The list comes from the form's own address, so its own permission opens it. */
export function AccountSelect({ page, value, onChange, exclude, "aria-label": ariaLabel }: { page: string; value: string; onChange: (id: string) => void; /** The other side of a move. */ exclude?: string; "aria-label"?: string }) {
  const { data } = useFetch<AccountOption[]>(`/admin/${page}/accounts`);
  const options = (data ?? []).filter((a) => String(a.id) !== exclude);
  // One account: nothing to choose.
  const only = options.length === 1 ? String(options[0].id) : "";
  useEffect(() => { if (only && !value) onChange(only); }, [only, value, onChange]);
  return <NativeSelect aria-label={ariaLabel ?? "Account"} value={value} placeholder="Choose an account" onChange={onChange} options={options.map((a) => ({ value: a.id, label: a.name }))} />;
}

/** Something that must be decided or known first, with the button that does it. */
export function Notice({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <section role="note" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3">
      <AlertTriangle aria-hidden className="h-5 w-5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 basis-64 text-sm"><p className="font-semibold text-foreground">{title}</p>{children && <div className="text-muted-foreground">{children}</div>}</div>
      {action && <div className="flex flex-wrap gap-2">{action}</div>}
    </section>
  );
}

/** Asks why, cancels, and says so. True when it was cancelled. */
export async function cancelEntry(path: string, title: string): Promise<boolean> {
  const reason = await askReason({ title, body: "It stays in the list as cancelled, with your reason. Every total is corrected.", submit: "Cancel entry", destructive: true });
  if (!reason) return false;
  try { const r = await api.post(`${path}/cancel`, { reason }); toast.success(r.message ?? "Cancelled"); return true; } catch (e) { toast.error(errorMessage(e)); return false; }
}

export const madeBy = (p: People): [string, ReactNode][] => [
  ["Saved by", p.made_by], ["Saved on", formatDateTime(p.made_at)], ...(p.cancelled_at ? [["Cancelled by", p.cancelled_by], ["Cancelled on", formatDateTime(p.cancelled_at)], ["Reason", p.cancel_reason]] as [string, ReactNode][] : []),
];

export const entryTabs = (s: { posted: number; cancelled: number } | null | undefined) => [{ value: "posted", label: "Saved", count: s?.posted }, { value: "cancelled", label: "Cancelled", count: s?.cancelled }];

/** A page that is on the menu and built. Links to a page that is not there yet are left out. */
const isBuilt = (url: string) => sections.some((s) => s.items.some((i) => !i.notBuilt && (i.url === url || i.related?.some((r) => r.url === url))));

/** The record behind a line of the cash book or a register. */
export function recordUrl(src: string, id: number): string | null {
  const at: Record<string, [string, string]> = {
    collection: ["/collections", `/collections/${id}`], sale: ["/sales", `/sales/${id}`], dues: ["/sales/dues", `/sales/dues/${id}`], income: ["/other-income", `/other-income/${id}`], expense: ["/expenses", `/expenses/${id}`],
    supplier: ["/supplier-payments", "/supplier-payments"], provider: ["/provider-share", "/provider-share?tab=payments"], goods: ["/goods-receipt", `/goods-receipt/${id}`],
  };
  const hit = at[src];
  return hit && isBuilt(hit[0]) ? hit[1] : null;
}
