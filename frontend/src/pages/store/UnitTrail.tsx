import { Link } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/StatusBadge";
import { useFetch } from "@/hooks/useRecord";
import { formatDateTime } from "@/lib/format";

export interface UnitEvent { id: number | string; what: string; ref: string; note: string; done_by: string; created_at: string; staff: string | null; customer_name: string | null; customer_id: number | null }
const WHAT: Record<string, string> = { received: "Came into the store", issued: "Given to staff", installed: "Installed at the customer", taken_back: "Taken back from the customer", handed_back: "Back in the store, not used", to_service: "Sent to service", back_in_stock: "Back in stock", exchanged: "Exchanged with the supplier", scrapped: "Scrapped", sold: "Sold" };
export const unitStatus = (s: string) => ({ in_stock: "In the store", issued: "With staff", active: "At a customer", returned: "Return pending", under_repair: "In service", scrapped: "Scrapped", exchanged: "Exchanged" })[s] ?? s;

/** The way of one ONT or router, newest first. */
export function UnitTrail({ events }: { events: UnitEvent[] }) {
  if (!events.length) return <p className="text-sm text-muted-foreground">Nothing written down yet</p>;
  return <ol className="space-y-3 border-l-2 border-primary/20 pl-4 text-sm">{events.map((e) => (
    <li key={e.id} className="relative"><span aria-hidden className="absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-primary" /><p className="font-medium">{WHAT[e.what] ?? e.what}{e.staff && ` · ${e.staff}`}{e.customer_name && ` · ${e.customer_name}`}</p><p className="text-xs text-muted-foreground">{[formatDateTime(e.created_at), e.ref, e.note, e.done_by].filter(Boolean).join(" · ")}</p></li>))}</ol>;
}

/** Everything about one MAC, from the stock list. */
export function UnitDialog({ id, customers, onClose }: { id: number; /** This login may open the customer. */ customers: boolean; onClose: () => void }) {
  const { data: u, error } = useFetch<{ name: string; make: string; mac: string; code: string; status: string; customer_id: number | null; customer_name: string | null; staff: string | null; service: string | null; user_ref: string | null; history: UnitEvent[] }>(`/admin/products/units/${id}`);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}><DialogContent className="max-w-lg"><DialogTitle>{u?.mac ?? "ONT or router"}</DialogTitle><DialogDescription>{u ? `${u.name} · ${u.make}` : error ?? "Loading…"}</DialogDescription>
      {u && <div className="max-h-[65dvh] space-y-4 overflow-y-auto"><p className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge value={u.status} label={unitStatus(u.status)} />{u.staff}{u.customer_name && (customers && u.customer_id ? <Link className="text-primary hover:underline" to={`/customers/${u.customer_id}`}>{u.customer_name}, {u.service} {u.user_ref}</Link> : `${u.customer_name}, ${u.service ?? ""} ${u.user_ref ?? ""}`)}</p><UnitTrail events={u.history} /></div>}
    </DialogContent></Dialog>
  );
}
