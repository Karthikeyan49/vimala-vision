import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { MiniTable } from "@/components/erp/MiniTable";
import { Screen } from "@/components/erp/Screen";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDateTime, formatQty } from "@/lib/format";

interface Waiting { id: number; item_name: string; quantity: number; uom: string; on_hand: number; ticket_id: number | null; job_id: number | null; job_kind: string | null; number: string | null; customer_name: string | null; staff: string | null; recorded_at: string; mine: boolean }

/** What staff used on a job without having it issued first. The stock goes down only when it is approved here. */
export default function MaterialApprovals() {
  const { data, error, reload } = useFetch<Waiting[]>("/admin/ticket-materials/pending");
  const { canEdit, modules } = useAuth();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const edit = canEdit("material_approvals");
  const rows = useMemo(() => { const q = search.trim().toLowerCase(); return (data ?? []).filter((r) => !q || [r.item_name, r.number, r.customer_name, r.staff].some((v) => v?.toLowerCase().includes(q))); }, [data, search]);
  const act = async (r: Waiting, what: "approve" | "reject") => {
    const reason = what === "reject" ? await askReason({ title: `Send back ${r.item_name}?`, submit: "Send back" }) : "";
    if (reason === null) return;
    setBusy(r.id);
    try { const x = await api.post(`/admin/ticket-materials/${r.id}/${what}`, { reason }); toast.success(what === "approve" ? "Approved. The stock is reduced." : x.message); await reload(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  return (
    <Screen code="SR-11" title="Material approvals" description="Items staff used on a job that were not issued to them first. Approve them to take them out of the stock.">
      <div className="rounded-xl border bg-card">
        <div className="border-b p-2.5"><SearchInput containerClassName="w-full" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Item, ticket, customer or staff…" /></div>
        {error && <p className="p-4 text-sm text-destructive">{error}</p>}
        <MiniTable rows={rows} empty={data ? "Nothing waiting" : "Loading…"} onRowClick={!modules || modules.includes("tickets") ? (r) => navigate(r.ticket_id ? `/tickets/${r.ticket_id}` : `/${r.job_kind === "shifting" ? "shifting" : "new-connections"}/${r.job_id}`) : undefined} columns={[
          { label: "Item", render: (r) => <span className="font-medium text-foreground">{r.item_name}</span> }, { label: "Quantity", align: "right", render: (r) => `${formatQty(r.quantity)} ${r.uom}` }, { label: "In the store", align: "right", render: (r) => <span className={r.quantity > r.on_hand ? "font-medium text-destructive" : ""}>{formatQty(r.on_hand)}</span> },
          { label: "Ticket or job", render: (r) => <>{r.number}<small className="block text-xs text-muted-foreground">{r.customer_name}</small></> }, { label: "Used by", render: (r) => <>{r.staff ?? "—"}<small className="block text-xs text-muted-foreground">{formatDateTime(r.recorded_at)}</small></> },
          ...(edit ? [{ label: "Actions", align: "right" as const, render: (r: Waiting) => (
            <span className="inline-flex flex-wrap justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void act(r, "reject")}><Undo2 className="h-4 w-4" /> Send back</Button>
              <Button size="sm" disabled={busy !== null || r.mine} title={r.mine ? "Somebody else approves what you used" : undefined} onClick={() => void act(r, "approve")}><Check className="h-4 w-4" /> Approve</Button>
            </span>) }] : []),
        ]} />
      </div>
    </Screen>
  );
}
