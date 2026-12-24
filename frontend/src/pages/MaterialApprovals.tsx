import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Loader2, PackageMinus, X } from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { canOpenPath } from "@/lib/navigation";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { ticketMaterialApi } from "@/lib/api/mptv/ticketMaterials";
import { dash, formatDateTime, mayApproveMaterials } from "@/lib/mptv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import type { TicketMaterial } from "@/types/mptv/ticketMaterials";

const KIND_LABEL: Record<string, string> = { asset: "Asset", serial: "Stock (units)", stock: "Stock" };

/**
 * Every material line waiting for the inventory manager, across all jobs.
 *
 * A technician records what they used on the job; nothing leaves stock until
 * whoever looks after the inventory approves it (the Material Approvals grant,
 * migration 208 — admins always hold it). Until there was a queue the only way
 * to find those lines was to open each ticket in turn, so a line recorded on a
 * job nobody reopened sat pending for ever and the shelf never moved.
 *
 * Approving here is the same call as approving on the ticket — the stock moves
 * on approval, and "Send back" tells the technician why on their phone. A line
 * you recorded yourself is approved by somebody else.
 */
export default function MaterialApprovals() {
  const navigate = useNavigate();
  const auth = useAuth();
  const canApprove = mayApproveMaterials(auth);
  // The row opens its ticket only for somebody who may read tickets; the
  // inventory manager may well not.
  const canOpenTickets = canOpenPath(auth.staffRole, "/tickets", auth.modules);

  const [rows, setRows]       = useState<TicketMaterial[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch]   = useState("");
  const [busy, setBusy]       = useState<number | null>(null);
  const [rejectFor, setRejectFor] = useState<TicketMaterial | null>(null);
  const [reason, setReason]   = useState("");

  const load = useCallback(async () => {
    try {
      const res = await ticketMaterialApi.pending();
      setRows(res.data ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the queue");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useDataRefresh(["tickets", "stock", "inventory"], load);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) => [r.ticket_number, r.ticket_subject, r.item_name, r.product_sku, r.recorded_by_name]
      .some((v) => v?.toLowerCase().includes(term)));
  }, [rows, search]);

  const act = async (row: TicketMaterial, action: () => Promise<unknown>, done: string) => {
    setBusy(row.id);
    try {
      await action();
      toast.success(done);
      publishDataChange("tickets", "stock", "inventory");
      await load();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That did not work");
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <RecordListPage>
      <PageHeader
        title="Material approvals"
        subtitle="What technicians recorded on their jobs. Stock comes out only when a line is approved."
      />

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-card-foreground">
            Waiting for approval{!loading && ` · ${rows.length}`}
          </h2>
          <SearchInput
            containerClassName="w-full sm:w-72"
            placeholder="Ticket, operator, item, technician…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Ticket", "For", "Item", "Quantity", "Recorded by", ""].map((h, i) => (
                  <th key={h || i} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}
              {!loading && shown.length === 0 && (
                <EmptyTableRow colSpan={6} message={rows.length === 0 ? "Nothing is waiting — every recorded line has been ruled on." : "No line matches that search."} />
              )}
              {!loading && shown.map((r) => (
                <tr key={r.id}
                    className={canOpenTickets ? ROW_OPEN_CLASS : "border-b"}
                    {...(canOpenTickets ? rowOpenProps(() => navigate(`/tickets/${r.ticket_id}`)) : {})}>
                  <td className="py-3 px-4 font-medium text-card-foreground">{dash(r.ticket_number)}</td>
                  <td className="py-3 px-4 text-card-foreground">{dash(r.ticket_subject)}</td>
                  <td className="py-3 px-4">
                    <p className="text-card-foreground">{dash(r.item_name ?? r.product_name)}</p>
                    <p className="text-xs text-muted-foreground">
                      {KIND_LABEL[r.item_kind ?? "stock"] ?? "Stock"}{r.product_sku ? ` · ${r.product_sku}` : ""}
                    </p>
                  </td>
                  <td className="py-3 px-4 tabular-nums text-card-foreground">{r.quantity} {r.uom}</td>
                  <td className="py-3 px-4">
                    <p className="text-card-foreground">{dash(r.recorded_by_name)}</p>
                    <p className="text-xs text-muted-foreground">{formatDateTime(r.recorded_at)}</p>
                    {r.notes && <p className="text-xs text-muted-foreground mt-0.5">{r.notes}</p>}
                  </td>
                  {/* Ruling on a line is not "open the ticket". */}
                  <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                    {canApprove && r.recorded_by_me ? (
                      <span className="text-xs text-muted-foreground">You recorded this — somebody else approves it</span>
                    ) : canApprove ? (
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Button size="sm" disabled={busy !== null}
                                onClick={() => void act(r, () => ticketMaterialApi.approve(r.id),
                                  `Approved — ${r.quantity} ${r.uom} ${r.item_name ?? ""} taken out of stock`)}>
                          {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy !== null}
                                onClick={() => { setReason(""); setRejectFor(r); }}>
                          <X className="h-4 w-4" /> Send back
                        </Button>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">The inventory manager approves</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        <p className="flex items-start gap-1.5 border-t px-4 py-3 text-xs text-muted-foreground">
          <PackageMinus className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Approving takes the line out of stock: units are marked issued, quantity items are
          written to the stock ledger. A wrong approval can be reversed from the ticket, which
          puts the stock back.
        </p>
      </div>

      <FormDialogWrapper
        open={!!rejectFor}
        onOpenChange={(v) => { if (!v && busy === null) setRejectFor(null); }}
        title="Send this line back?"
        saving={busy !== null}
        submitLabel="Send back"
        onSubmit={(e) => {
          e.preventDefault();
          const row = rejectFor;
          if (!row) return;
          if (!reason.trim()) { toast.error("Say why it is being sent back"); return; }
          void act(row, () => ticketMaterialApi.reject(row.id, reason.trim()), "Line sent back")
            .then((ok) => { if (ok) setRejectFor(null); });
        }}
      >
        <p className="text-sm text-muted-foreground">
          {rejectFor ? `${rejectFor.quantity} ${rejectFor.uom} ${rejectFor.item_name ?? ""} on ${rejectFor.ticket_number}. ` : ""}
          The technician sees the reason on their job screen.
        </p>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder="Wrong item, wrong quantity, already counted…" />
      </FormDialogWrapper>
    </RecordListPage>
  );
}
