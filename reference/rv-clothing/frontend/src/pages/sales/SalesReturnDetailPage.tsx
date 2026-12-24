import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarClock, MapPin, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { byUnit, qty } from "@/lib/units";

interface ReturnLine { id: number; variant_id: number; variant_sku: string; item_name: string; size: string | null; uom: string; qty: number; restocked_qty: number; written_off_qty: number; pending_qty: number; rate: number }
interface SalesReturn {
  id: number; return_no: string; source_type: "dispatch" | "pos_bill"; source_id: number; source_no: string | null; so_id: number | null; so_no: string | null;
  customer_name: string | null; customer_mobile: string | null; location_name: string; return_date: string; reason: string; condition_code: string | null; allowed_by?: string | null; barcode_present?: number | boolean | null; status: string;
  refund_type: string; refund_amount: number; credit_note_id: number | null; credit_note_no: string | null; credit_note_total: number | null; notes: string | null; created_by_name: string | null; lines: ReturnLine[];
  voucher?: { id: number; code: string; amount: number } | null;
}

/** SL-03 — one sales return (/sales/dispatch/returns/:id): what came back, from which bill or delivery, what was refunded, and what is still waiting to be checked. */
export default function SalesReturnDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const { can } = useAuth();
  const { data: r, loading, error, reload } = useRecord<SalesReturn>("/sales-returns", id);
  const back = "/sales/dispatch?tab=returns";

  const settle = async (how: "restock" | "write-off") => {
    if (!r) return;
    try {
      const res = await api.post(`/sales-returns/${r.id}/${how}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message ?? "Done");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const source = r?.source_type === "pos_bill" ? { label: "Counter bill", to: `/print/pos-bills/${r.source_id}` } : r ? { label: "Dispatch", to: `/sales/dispatch/${r.source_id}` } : null;
  const voucherLabel = r?.voucher ? `Credit voucher ${r.voucher.code} · ${inr(r.voucher.amount)}` : null;
  const waiting = r?.status === "quarantined";
  const canRestock = Boolean(waiting && can(["sales.return", "stock.adjust"]));
  const canWriteOff = Boolean(waiting && can("stock.approve"));
  const restock = <Button onClick={() => void settle("restock")}><RotateCcw className="h-4 w-4" /> Restock checked items</Button>;
  const writeOff = <Button variant="destructiveOutline" onClick={() => void settle("write-off")}>Write off damaged items</Button>;
  return (
    <RecordRoute backTo={back} backLabel="Dispatch & Collections · Returns" code="SL-03">
      <RecordDrawer open onOpenChange={(o) => !o && navigate(back)} loading={loading} error={error} wide
        title={r?.return_no ?? "Sales return"} badge={r && <StatusBadge value={r.status} />}
        icon={RotateCcw} eyebrow={r?.created_by_name ? `Taken by ${r.created_by_name}` : undefined}
        subtitle={r && (r.customer_name ?? "Walk-in")}
        facts={r ? [
          { label: "Return date", icon: CalendarClock, value: formatDate(r.return_date) },
          { label: "Location", icon: MapPin, value: r.location_name },
        ] : undefined}
        figures={r ? [
          { label: "Returned", value: byUnit(r.lines, (line) => line.qty, (line) => line.uom) },
          { label: "Still to check", value: byUnit(r.lines, (line) => line.pending_qty, (line) => line.uom), tone: waiting ? "warn" : undefined },
          { label: "Restocked", value: byUnit(r.lines, (line) => line.restocked_qty, (line) => line.uom) },
          { label: "Refund", value: inr(r.voucher?.amount ?? r.refund_amount ?? 0) },
        ] : undefined}
        next={r && <NextStepBanner step={waiting ? { title: "Check the returned items", detail: "", action: "check" }
          : { title: "Return settled", detail: "", action: null, done: true }}
          action={canRestock ? restock : canWriteOff ? writeOff : null} />}
        actions={canRestock && canWriteOff ? writeOff : undefined}>
        {r && (
          <>
            <Facts cols={3} items={[
              ["Mobile", r.customer_mobile],
              [source?.label ?? "Source", source ? (r.source_type === "pos_bill"
                ? <a className="text-primary hover:underline" href={source.to} target="_blank" rel="noreferrer">{r.source_no}</a>
                : <Link className="text-primary hover:underline" to={source.to}>{r.source_no}</Link>) : "—"],
              ["Order", r.so_id ? <Link className="text-primary hover:underline" to={`/sales/orders/${r.so_id}`}>{r.so_no}</Link> : "—"],
              ["Reason", statusLabel(r.reason)], ["Condition", r.condition_code ? statusLabel(r.condition_code) : "—"],
              ["Allowed by", r.allowed_by ?? "—"], ["Barcode on it", r.barcode_present == null ? "Not noted" : Number(r.barcode_present) ? "Yes" : "No, label it again"],
              ["Refund / credit", r.voucher && voucherLabel
                ? (can(["pos.use", "vouchers.manage"]) ? <Link className="text-primary hover:underline" to={`/sales/vouchers/${r.voucher.id}`}>{voucherLabel}</Link> : voucherLabel)
                : `${statusLabel(r.refund_type)}${r.refund_amount ? ` ${inr(r.refund_amount)}` : ""}`],
              ["Credit note", r.credit_note_id ? <a className="text-primary hover:underline" href={`/print/invoices/${r.credit_note_id}`} target="_blank" rel="noreferrer">{r.credit_note_no} · {inr(r.credit_note_total ?? 0)}</a> : "—"],
            ]} />
            <Pipeline title="Return progress" label="Return progress" steps={[
              { key: "received", title: "Received", state: "done", detail: formatDate(r.return_date) },
              { key: "checked", title: "Checked", state: waiting ? "current" : "done" },
              { key: "settled", title: "Settled", state: waiting ? "todo" : "done" },
            ]} />
            <DrawerSection title="Returned items">
              <MiniTable rows={r.lines} empty="No lines" columns={[
                { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}<span className="block font-mono text-xs text-muted-foreground">{l.variant_sku}</span></span> },
                { label: "Returned", align: "right", render: (l) => qty(l.qty, l.uom) },
                { label: "Restocked", align: "right", render: (l) => qty(l.restocked_qty, l.uom) },
                { label: "Written off", align: "right", render: (l) => qty(l.written_off_qty, l.uom) },
                { label: "Still to check", align: "right", render: (l) => (l.pending_qty > 0 ? <strong className="text-warning">{qty(l.pending_qty, l.uom)}</strong> : "—") },
                { label: "Rate", align: "right", render: (l) => inr(l.rate) },
              ]} />
            </DrawerSection>
            {r.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{r.notes}</p></DrawerSection>}
          </>
        )}
      </RecordDrawer>
    </RecordRoute>
  );
}
