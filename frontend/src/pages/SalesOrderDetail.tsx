import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeftRight, CalendarDays, CheckCircle2, FileText, IndianRupee, Loader2, Pencil, Receipt, Undo2, UserRound, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { InlineField } from "@/components/InlineField";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { saleApi } from "@/lib/api/mptv/sales";
import { getCompanyProfile } from "@/lib/companyProfile";
import { RecordReturnDialog } from "@/components/ServiceDialogs";
import { publishDataChange } from "@/lib/dataRefresh";
import { dash, formatDate, formatDateTime, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { InvoiceKind } from "@/lib/mptvInvoicePdf";
import type { Sale } from "@/types/mptv/sales";
import type { ReturnableUnit } from "@/types/mptv/serviceCases";
import {
  SaleStageBadge, PrintInvoiceDialog, TakePaymentDialog,
} from "@/pages/Sales";

/**
 * A sales order, end to end — modelled on the purchase-request detail page.
 *
 * The order runs a pipeline: Sales Order (draft) -> Confirmed -> Invoiced ->
 * Closed. Each step is a button here, and each is the only place its action can
 * be taken:
 *   - Confirm moves the stock and posts the amount to the operator's ledger.
 *   - Raise invoice asks whether it is a TAX invoice or a plain one, stamps a
 *     number, and moves the order to Invoiced.
 *   - Close is the end of the line.
 * Payments are recorded here too, once the order is confirmed — never on the
 * list, and never on a draft.
 */

/** The four stages, in order, for the stepper. `void` is off to the side. */
const FLOW: Array<{ key: Sale["status"]; label: string }> = [
  { key: "draft",     label: "Sales Order" },
  { key: "confirmed", label: "Confirmed" },
  { key: "invoiced",  label: "Invoiced" },
  { key: "closed",    label: "Closed" },
];

function Pipeline({ status }: { status: Sale["status"] }) {
  if (status === "void") {
    return (
      <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        This order was voided — the units went back into stock and the ledger was reversed.
      </div>
    );
  }
  const current = FLOW.findIndex((f) => f.key === status);
  return (
    <div className="flex items-center gap-2 overflow-x-auto rounded-xl border bg-card p-4 shadow-sm">
      {FLOW.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <div key={step.key} className="flex items-center gap-2 shrink-0">
            <div className={cn(
              "flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold",
              done ? "bg-primary/15 text-primary"
                : active ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground",
            )}>
              {done ? <CheckCircle2 className="h-4 w-4" /> : i + 1}
            </div>
            <span className={cn("text-sm", active ? "font-semibold text-foreground" : "text-muted-foreground")}>
              {step.label}
            </span>
            {i < FLOW.length - 1 && <span className="mx-1 h-px w-6 bg-border" />}
          </div>
        );
      })}
    </div>
  );
}

export default function SalesOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [sale, setSale] = useState<Sale | null>(null);
  const [loading, setLoading] = useState(true);
  // A unit on this order coming back with a problem (Returns & Service).
  const [returnFor, setReturnFor] = useState<ReturnableUnit | null>(null);
  const [busy, setBusy] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [paying, setPaying] = useState<Sale | null>(null);
  const [reverting, setReverting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelWhy, setCancelWhy]   = useState("Cancelled before confirming");
  const [printing, setPrinting] = useState<{ sale: Sale; kind: InvoiceKind } | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await saleApi.get(id);
      setSale(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the sales order");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  async function runConfirm() {
    if (!sale) return;
    setBusy(true);
    try {
      const res = await saleApi.confirm(sale.id);
      setSale(res.data);
      publishDataChange("sales", "stock", "machines", "operator-dues", "ledger");
      toast.success("Order confirmed — the stock has moved to the operator");
      setConfirmOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not confirm the order");
    } finally {
      setBusy(false);
    }
  }

  async function runInvoice(kind: "tax" | "normal") {
    if (!sale) return;
    setBusy(true);
    try {
      const res = await saleApi.invoice(sale.id, kind);
      setSale(res.data);
      toast.success(`${kind === "tax" ? "Tax invoice" : "Invoice"} ${res.data.invoice_no ?? ""} raised`);
      setInvoiceOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not raise the invoice");
    } finally {
      setBusy(false);
    }
  }

  async function runClose() {
    if (!sale) return;
    setBusy(true);
    try {
      const res = await saleApi.close(sale.id);
      setSale(res.data);
      toast.success("Sales order closed");
      setCloseOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not close the order");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Cancel a draft outright.
   *
   * Void was taken off this page when Revert arrived, which was right for a
   * confirmed order — stepping one back beats destroying it — but it left a
   * DRAFT with no way out at all: Revert refuses on a draft, because there is
   * nothing behind it to step back to.
   *
   * That became a real trap once a draft started holding its units. A unit on
   * an order is no longer offered on the next one, which is what stops the
   * same box being sold twice — so an order raised by mistake was keeping
   * stock off the shelf with no button anywhere to release it. This is that
   * button. The units are freed because the order reads `void` and the claim
   * goes with it.
   */
  async function runCancel() {
    if (!sale) return;
    const why = cancelWhy.trim();
    if (!why) { toast.error("Say why the order is being cancelled"); return; }
    setBusy(true);
    try {
      const res = await saleApi.void(sale.id, why);
      setSale(res.data);
      toast.success(`${sale.sale_code} cancelled — anything it was holding is back on the shelf`);
      publishDataChange("sales", "stock", "machines", "products", "inventory", "operator-dues", "ledger");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not cancel this order");
    } finally {
      setBusy(false);
      setCancelling(false);
    }
  }

  /** Open the cancel dialog with a reason that fits where the order stands. */
  function beginCancel() {
    setCancelWhy(sale?.status === "draft"
      ? "Cancelled before confirming"
      : "Order cancelled and reversed");
    setCancelling(true);
  }

  /**
   * One step back down the pipeline.
   *
   * This replaced Void. Void cancels the order outright, which is the right
   * answer to "this sale should never have happened" and the wrong one to "I
   * confirmed it a row too early" — and it was the only way back there was, so
   * a mis-click meant destroying the order and keying it again.
   *
   * Stepping confirmed -> draft returns the units to stock and reverses the
   * amount owed, which is why every list that reads either is refreshed here
   * and not just this page.
   */
  async function runRevert() {
    if (!sale) return;
    setBusy(true);
    try {
      const res = await saleApi.revert(sale.id);
      setSale(res.data);
      toast.success(res.message || "Order stepped back");
      publishDataChange("sales", "stock", "machines", "products", "inventory", "operator-dues", "ledger");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not step this order back");
    } finally {
      setBusy(false);
      setReverting(false);
    }
  }

  if (loading || !sale) {
    return <PageLoadingSkeleton />;
  }

  const st = sale.status;
  /*
   * Anything past draft that still owes money can take one.
   *
   * This used to stop at "invoiced", so an order CLOSED with money still
   * outstanding — which is normal; closing says the goods and the bill went
   * out, not that the money came in — had no way to record the payment at all.
   * The Payment card sat there reading "Remaining ₹1,000.00" with no button
   * under it.
   */
  const canPay = st !== "draft" && st !== "void" && sale.amount_due > 0.005;

  /** Draft has nowhere to go back to, and a voided order is not coming back. */
  const canRevert = st !== "draft" && st !== "void";

  /**
   * Cancel is available at every live stage now, not just draft.
   *
   * A draft was the only order you could cancel, but a confirmed order is
   * exactly the one whose units are stuck: confirming moved them to the
   * operator, so an order raised in error was holding stock off the shelf with
   * only a step-by-step Revert to free it. Cancel voids outright at any stage —
   * the server returns the units, reverses the dues, and undoes the invoice and
   * any payment in one transaction (and refuses if the sale was settled from
   * elsewhere). Only an already-void order has nothing left to cancel.
   */
  const canCancel = st !== "void";

  /** What Cancel does at THIS stage, said before it is pressed. */
  const cancelBlurb = st === "draft"
    ? "Nothing has left the shelf yet, and every unit it was holding goes back on offer for the next order."
    : st === "invoiced" || st === "closed"
      ? "Every unit on it returns to stock, the invoice is withdrawn and its number retired, any payment taken is reversed, and the amount owed is cleared from the party's dues."
      : "Every unit on it returns to stock and goes back on offer, and the whole amount owed is reversed on the party's dues.";

  /** What one press of Revert actually does, said before it is pressed. */
  const revertBlurb = st === "closed"
    ? "The order reopens at Invoiced. Nothing else moves."
    : st === "invoiced"
      ? "The invoice is withdrawn and its number released. The order goes back to Confirmed."
      : "The order goes back to a draft: every unit on it returns to stock, the material drawn for it "
        + "goes back on the shelf, and the amount owed is reversed on the party's dues.";

  const actions = (
    <>
      {(st === "draft" || st === "confirmed") && (
        <Button variant="outline" onClick={() => navigate(`/sales/${sale.id}/edit`)}>
          <Pencil className="h-4 w-4" /> Edit order
        </Button>
      )}
      {(st === "draft" || st === "confirmed") && (
        <Button variant="outline" onClick={() => setPrinting({ sale, kind: "order" })}>
          <FileText className="h-4 w-4" /> Print order
        </Button>
      )}
      {st === "draft" && (
        <Button onClick={() => setConfirmOpen(true)}>
          <CheckCircle2 className="h-4 w-4" /> Confirm order
        </Button>
      )}
      {st === "confirmed" && (
        <Button onClick={() => setInvoiceOpen(true)}>
          <Receipt className="h-4 w-4" /> Raise invoice
        </Button>
      )}
      {st === "invoiced" && (
        <>
          <Button variant="outline" onClick={() => setPrinting({ sale, kind: sale.invoice_kind === "tax" ? "tax-invoice" : "invoice" })}>
            <FileText className="h-4 w-4" /> Print {sale.invoice_kind === "tax" ? "tax invoice" : "invoice"}
          </Button>
          <Button onClick={() => setCloseOpen(true)}>
            <CheckCircle2 className="h-4 w-4" /> Close order
          </Button>
        </>
      )}
      {st === "closed" && (
        <Button variant="outline" onClick={() => setPrinting({ sale, kind: sale.invoice_kind === "tax" ? "tax-invoice" : "invoice" })}>
          <FileText className="h-4 w-4" /> Print {sale.invoice_kind === "tax" ? "tax invoice" : "invoice"}
        </Button>
      )}
      {canPay && (
        <Button variant="outline" onClick={() => setPaying(sale)}>
          <Wallet className="h-4 w-4" /> Record payment
        </Button>
      )}
      {canRevert && (
        <Button variant="ghost" onClick={() => setReverting(true)} disabled={busy}>
          <Undo2 className="h-4 w-4" /> Revert
        </Button>
      )}
      {canCancel && (
        <Button variant="ghost" onClick={beginCancel} disabled={busy}>
          <XCircle className="h-4 w-4 text-destructive" /> Cancel order
        </Button>
      )}
    </>
  );

  return (
    <RecordDetailPage>
      {/* What is asked about an order: who it is for, what it comes to, how
          much of that has landed, and how they are paying. All four were a
          scroll away in the cards below. */}
      <RecordProfileHeader
        backTo="/sales"
        backLabel="Sales Order"
        crumb={sale.sale_code}
        icon={Receipt}
        eyebrow={sale.sale_code}
        status={<SaleStageBadge status={sale.status} />}
        title={sale.sale_code}
        subtitle={
          <>
            <UserRound className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(sale.party_name ?? sale.operator_name)}</span>
            {(sale.party_tccl ?? sale.party_code ?? sale.operator_code) && (
              <>
                <span aria-hidden>·</span>
                <span>{sale.party_tccl ?? sale.party_code ?? sale.operator_code}</span>
              </>
            )}
          </>
        }
        facts={[
          {
            icon: UserRound,
            label: sale.party_type === "customer" ? "Customer" : "Operator",
            value: (sale.party_name ?? sale.operator_name) ?? "",
          },
          { icon: IndianRupee, label: "Order total", value: inr(sale.total_amount) },
          { icon: Receipt, label: "Bill number", value: sale.bill_number },
          {
            icon: Wallet, label: sale.amount_due > 0 ? "Still due" : "Paid",
            value: sale.amount_due > 0 ? inr(sale.amount_due) : inr(sale.paid_amount),
          },
          { icon: CalendarDays, label: "Order date", value: formatDate(sale.sold_on) },
        ]}
        actions={actions}
      />

      <Pipeline status={sale.status} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="What is going out" subtitle={`${sale.items.length} line${sale.items.length === 1 ? "" : "s"}`} bodyPadding="">
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Item", "Serial / SKU", "Qty", "Rate", "GST %", "GST included", "Amount"].map((h, i) => (
                      <th key={h} className={cn(
                        "py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground",
                        i >= 2 ? "text-right" : "text-left",
                      )}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sale.items.length === 0 && <EmptyTableRow colSpan={7} message="No lines on this order" />}
                  {sale.items.map((li) => (
                    <tr key={li.id} className="border-b">
                      <td className="py-3 px-4 text-card-foreground">
                        {li.product_name ?? [li.item_type, li.model].filter(Boolean).join(" ") ?? "Unit"}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">
                        {li.serial_no ?? li.machine_id ?? li.sku ?? "—"}
                        {/* A unit that came back after this sale is no longer the
                            buyer's; one still with them can be taken back. */}
                        {li.unit_id && li.released_at && (
                          <Badge className="ml-2 border bg-gray-100 text-gray-600 border-gray-200">Returned</Badge>
                        )}
                        {li.unit_id && !li.released_at && li.unit_status === "under_repair" && (
                          <Badge className="ml-2 border bg-status-processing/10 text-status-processing border-status-processing/20">In service</Badge>
                        )}
                        {li.unit_id && !li.released_at && (li.unit_status === "issued" || li.unit_status === "active")
                          && sale.status !== "draft" && sale.status !== "void" && (
                          <Button type="button" size="sm" variant="link" className="ml-1 h-auto p-0 text-xs"
                                  onClick={() => setReturnFor({
                                    id: li.unit_id as number,
                                    machine_id: li.machine_id ?? "",
                                    item_name: li.product_name ?? li.item_type ?? li.model ?? "",
                                    serial_no: li.serial_no,
                                    mac_address: li.mac_address ?? "",
                                    status: li.unit_status ?? "issued",
                                    holder: {
                                      party_type: sale.party_type ?? (sale.customer_id ? "customer" : "operator"),
                                      customer_id: sale.customer_id ?? null,
                                      operator_id: sale.operator_id,
                                      party_name: sale.party_name ?? sale.customer_name ?? sale.operator_name ?? null,
                                      sale_id: sale.id,
                                      sale_code: sale.sale_code,
                                      via: "sale",
                                    },
                                  })}>
                            <Undo2 className="h-3.5 w-3.5" /> Return
                          </Button>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">{li.quantity}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">{inr(li.unit_price)}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                        {li.gst_rate == null ? "—" : `${li.gst_rate}%`}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                        {inr(li.gst_rate && li.gst_rate > 0
                          ? li.amount - li.amount / (1 + li.gst_rate / 100)
                          : 0)}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-card-foreground">{inr(li.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t bg-muted/20">
                    <td colSpan={6} className="py-2 px-4 text-right text-muted-foreground">Gross value</td>
                    <td className="py-2 px-4 text-right tabular-nums text-card-foreground">{inr(sale.gross_amount)}</td>
                  </tr>
                  {sale.discount_amount > 0 && (
                    <tr className="bg-muted/20">
                      <td colSpan={6} className="py-2 px-4 text-right text-muted-foreground">Discount</td>
                      <td className="py-2 px-4 text-right tabular-nums text-destructive">−{inr(sale.discount_amount)}</td>
                    </tr>
                  )}
                  <tr className="bg-muted/20">
                    <td colSpan={6} className="py-2 px-4 text-right text-muted-foreground">GST included</td>
                    <td className="py-2 px-4 text-right tabular-nums text-muted-foreground">{inr(sale.gst_amount)}</td>
                  </tr>
                  <tr className="bg-muted/30">
                    <td colSpan={6} className="py-3 px-4 text-right font-medium text-muted-foreground">Net total</td>
                    <td className="py-3 px-4 text-right font-semibold tabular-nums text-card-foreground">{inr(sale.total_amount)}</td>
                  </tr>
                </tfoot>
              </table>
            </ScrollableX>
          </SectionCard>

          {sale.payments.length > 0 && (
            <SectionCard title="Payments" subtitle="Recorded against this order">
              <ul className="space-y-2 text-sm">
                {sale.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                    <span className="text-muted-foreground">
                      {formatDate(p.paid_on)} · {p.method}{p.reference ? ` · ${p.reference}` : ""}
                    </span>
                    <span className="tabular-nums font-medium text-card-foreground">{inr(p.amount)}</span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}

          {sale.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{sale.notes}</p>
            </SectionCard>
          )}

          {/* Migration 207 — what prints at the foot of this order's invoice. */}
          <SectionCard
            title="Terms & conditions"
            subtitle={sale.terms ? "Set for this order" : "The default from Settings — edit the order to change it for this one"}
          >
            {(sale.terms ?? getCompanyProfile().salesTerms).trim()
              ? <p className="text-sm text-card-foreground whitespace-pre-line">{sale.terms ?? getCompanyProfile().salesTerms}</p>
              : <p className="text-sm text-muted-foreground">No terms. Set default sales terms in Settings, or add them to this order.</p>}
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title={sale.party_type === "customer" ? "Customer" : "Operator"}>
            <DetailFieldGrid>
              <InlineField label="Name" display={dash(sale.party_name ?? sale.operator_name)} />
              <InlineField label={sale.party_type === "customer" ? "Customer code" : "TCCL ID"} display={dash(sale.party_type === "customer" ? (sale.party_code ?? sale.operator_code) : (sale.party_tccl ?? sale.party_code ?? sale.operator_code))} />
              <InlineField label="Phone" display={dash(sale.party_phone ?? sale.operator_phone)} />
              {(sale.party_gstin ?? sale.operator_gstin) ? <InlineField label="GSTIN" display={(sale.party_gstin ?? sale.operator_gstin) as string} /> : null}
              <InlineField label="Order date" display={formatDate(sale.sold_on)} />
              <InlineField label="Bill number" display={sale.bill_number} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Payment" subtitle="Bill, paid and what's left">
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: "Bill amount", value: sale.total_amount, tone: "text-card-foreground" },
                  { label: "Paid", value: sale.paid_amount, tone: sale.paid_amount > 0 ? "text-emerald-600" : "text-muted-foreground" },
                  { label: "Remaining", value: sale.amount_due, tone: sale.amount_due > 0.005 ? "text-warning" : "text-muted-foreground" },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg border p-3">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{s.label}</p>
                    <p className={cn("mt-1 text-sm font-semibold tabular-nums", s.tone)}>{inr(s.value)}</p>
                  </div>
                ))}
              </div>
              {st === "draft" && (
                <p className="text-xs text-muted-foreground">
                  Nothing is owed yet — confirm the order to move the stock and post the amount to the operator's dues.
                </p>
              )}
              {canPay && (
                <Button variant="outline" size="sm" className="w-full gap-1.5" onClick={() => setPaying(sale)}>
                  <Wallet className="h-4 w-4" /> Record payment
                </Button>
              )}
            </div>
          </SectionCard>

          <SectionCard title="Invoice">
            <DetailFieldGrid>
              <InlineField label="Type" display={sale.invoice_kind ? (sale.invoice_kind === "tax" ? "Tax invoice" : "Invoice") : "Not raised"} />
              <InlineField label="Number" display={dash(sale.invoice_no)} />
              {sale.invoiced_at ? <InlineField label="Raised" display={formatDateTime(sale.invoiced_at)} /> : null}
              {sale.closed_at ? <InlineField label="Closed" display={formatDateTime(sale.closed_at)} /> : null}
            </DetailFieldGrid>
          </SectionCard>
        </div>
      </div>

      {/* Confirm */}
      <AlertDialog open={confirmOpen} onOpenChange={(v) => { if (!busy) setConfirmOpen(v); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm this order?</AlertDialogTitle>
            <AlertDialogDescription>
              The units on this order become the operator's and come off the shelf, and the whole
              {" "}{inr(sale.total_amount)} posts to their dues. This cannot be undone except by voiding the order.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void runConfirm(); }} disabled={busy}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Confirming…</> : "Confirm order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Close */}
      <AlertDialog open={closeOpen} onOpenChange={(v) => { if (!busy) setCloseOpen(v); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this order?</AlertDialogTitle>
            <AlertDialogDescription>
              The order is invoiced and done. Closing it marks the end of the line.
              {sale.amount_due > 0.005 && ` Note: ${inr(sale.amount_due)} is still owed and will remain on the operator's dues.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void runClose(); }} disabled={busy}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Closing…</> : "Close order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Invoice kind popup */}
      <Dialog open={invoiceOpen} onOpenChange={(v) => { if (!busy) setInvoiceOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Raise an invoice</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Which invoice does the operator get? A tax invoice shows GST and the operator's GSTIN; a plain
            invoice is a simple bill.
          </p>
          <div className="grid grid-cols-2 gap-3 py-2">
            <button type="button" disabled={busy}
                    onClick={() => void runInvoice("tax")}
                    className="rounded-xl border p-4 text-left hover:border-primary/50 hover:bg-muted/40 transition-colors disabled:opacity-60">
              <Receipt className="h-5 w-5 text-primary" />
              <p className="mt-2 text-sm font-semibold text-card-foreground">Tax invoice</p>
              <p className="text-xs text-muted-foreground">GST shown, numbered INV-</p>
            </button>
            <button type="button" disabled={busy}
                    onClick={() => void runInvoice("normal")}
                    className="rounded-xl border p-4 text-left hover:border-primary/50 hover:bg-muted/40 transition-colors disabled:opacity-60">
              <FileText className="h-5 w-5 text-muted-foreground" />
              <p className="mt-2 text-sm font-semibold text-card-foreground">Normal invoice</p>
              <p className="text-xs text-muted-foreground">Plain bill, numbered BILL-</p>
            </button>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvoiceOpen(false)} disabled={busy}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PrintInvoiceDialog target={printing} onOpenChange={(v) => { if (!v) setPrinting(null); }} />
      <TakePaymentDialog
        sale={paying}
        onOpenChange={(v) => { if (!v) setPaying(null); }}
        onSuccess={() => { setPaying(null); publishDataChange("operator-dues", "ledger"); void load(); }}
      />
      <AlertDialog open={reverting} onOpenChange={(v) => { if (!v && !busy) setReverting(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Step {sale.sale_code} back?</AlertDialogTitle>
            <AlertDialogDescription>{revertBlurb}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              // Held open while the request is in flight: closing on click
              // would report the outcome onto a screen that has moved on.
              onClick={(e) => { e.preventDefault(); void runRevert(); }}
            >
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Stepping back…</> : "Revert"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={cancelling} onOpenChange={(v) => { if (!v && !busy) setCancelling(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel {sale.sale_code}?</AlertDialogTitle>
            <AlertDialogDescription>
              The order is voided rather than deleted, so it stays on the list with its reason.
              {" "}{cancelBlurb}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="cancel-why">Reason</Label>
            <Input id="cancel-why" value={cancelWhy} onChange={(e) => setCancelWhy(e.target.value)} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => { e.preventDefault(); void runCancel(); }}
            >
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Cancelling…</> : "Cancel order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <ArrowLeftRight className="h-3.5 w-3.5" />
        Order created {formatDateTime(sale.created_at)}
      </div>
      <RecordReturnDialog
        open={!!returnFor}
        preset={returnFor}
        onOpenChange={(v) => { if (!v) setReturnFor(null); }}
        onDone={(created) => { setReturnFor(null); navigate(`/inventory/service/${created.id}`); }}
      />
    </RecordDetailPage>
  );
}
