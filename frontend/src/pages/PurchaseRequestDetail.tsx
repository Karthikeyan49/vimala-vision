import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, Ban, Boxes, ClipboardCheck, Download, Factory, FileText, IndianRupee, Loader2, Mail, PackageCheck, Pencil, Receipt, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Textarea } from "@/components/ui/textarea";
import { PurchasePipeline } from "@/components/PurchasePipeline";
import { PurchasePaymentSummary } from "@/components/PurchasePaymentSummary";
import { ReceiveStockDialog } from "@/components/ReceiveStockDialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/contexts/AuthContext";
import { goodsReceiptApi } from "@/lib/api/mptv/goodsReceipts";
import { purchaseOrderApi, purchaseRequestApi } from "@/lib/api/mptv/purchases";
import { getCompanyProfile, loadCompanyProfile } from "@/lib/companyProfile";
import { publishDataChange } from "@/lib/dataRefresh";
import { downloadPurchaseOrderPdf } from "@/lib/mptvPurchaseOrderPdf";
import { dash, formatDate, formatDateTime, humanise, inr, statusClass } from "@/lib/mptv";
import { canOpenPath } from "@/lib/navigation";
import { isPurchaseOrder, purchaseStatusClass, purchaseStatusLabel } from "@/lib/purchaseStage";
import { cn } from "@/lib/utils";
import type { PurchaseRequestDetail as PRDetailType } from "@/types/mptv/purchases";

/**
 * One purchase, at whichever stage it is — req.md §6.8, split by migration 207.
 *
 * A REQUEST (draft / submitted / sent back) belongs to whoever raised it: they
 * edit, submit, withdraw or reopen it. The purchasing desk reviews a submitted
 * request and either confirms it as a PO — usually after fixing the vendor or
 * the rates — or sends it back with a reason.
 *
 * An ORDER (it has a PO number) belongs to the purchasing desk: send it to the
 * vendor, correct it, receive the goods, pay for it, or cancel it while nothing
 * has arrived and nothing has been paid.
 *
 * The same page answers at /purchase-requests/:id and /inventory/purchases/:id;
 * which actions it offers depends on the record's stage and on what this login
 * may open, never on which list it was reached from.
 */
export default function PurchaseRequestDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { staffRole, modules } = useAuth();
  const orderSide = pathname.startsWith("/inventory/purchases");
  const base = orderSide ? "/inventory/purchases" : "/purchase-requests";
  // Two grants, two desks. The server enforces both; these only decide which
  // buttons are worth showing.
  const mayRequest = canOpenPath(staffRole, "/purchase-requests", modules);
  const mayOrder   = canOpenPath(staffRole, "/inventory/purchases", modules);

  const [pr, setPr]           = useState<PRDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy]       = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  /** "send_back" for a submitted request, "cancel" for an order. */
  const [rejectMode, setRejectMode] = useState<"send_back" | "cancel" | null>(null);
  const [reason, setReason]   = useState("");
  const [defaultTerms, setDefaultTerms] = useState(() => getCompanyProfile().purchaseTerms);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = orderSide ? await purchaseOrderApi.get(id) : await purchaseRequestApi.get(id);
      setPr(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Purchase not found");
      navigate(base);
    } finally {
      setLoading(false);
    }
  }, [id, navigate, orderSide, base]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useEffect(() => {
    loadCompanyProfile().then((p) => setDefaultTerms(p.purchaseTerms)).catch(() => undefined);
  }, []);

  const run = async (action: () => Promise<{ message?: string }>, done: string) => {
    setBusy(true);
    try {
      const res = await action();
      toast.success(res.message ?? done);
      publishDataChange("purchases", "inventory", "stock", "payables", "ledger");
      await load();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const advance = (status: string, done: string) =>
    run(() => purchaseRequestApi.setStatus(pr!.id, status), done);

  const downloadPdf = async (target: PRDetailType | null = pr) => {
    if (!target) return;
    setPdfBusy(true);
    try {
      await downloadPurchaseOrderPdf(target);
      toast.success("Purchase order PDF downloaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not build the purchase order PDF");
    } finally {
      setPdfBusy(false);
    }
  };

  /** Record that it went to the vendor, and hand over the PDF that goes with it. */
  const sendToVendor = async () => {
    if (!pr) return;
    const ok = await run(() => purchaseOrderApi.send(pr.id), "Marked as sent to the vendor");
    if (ok) await downloadPdf();
  };

  const submitReject = async () => {
    if (!pr || !rejectMode) return;
    if (!reason.trim()) { toast.error("Say why"); return; }
    const ok = await run(() => purchaseOrderApi.reject(pr.id, reason.trim()),
      rejectMode === "cancel" ? "Order cancelled" : "Sent back to the requester");
    if (ok) setRejectMode(null);
  };

  /**
   * Undo a delivery that was booked in by mistake.
   *
   * Refused by the server once the goods have moved on — a machine that has
   * been issued cannot be un-received, and stock that has been consumed cannot
   * be taken back off the shelf. The message says which.
   */
  const voidReceipt = async (receiptId: number) => {
    setBusy(true);
    try {
      const res = await goodsReceiptApi.void(receiptId);
      toast.success(res.message ?? "Receipt voided");
      publishDataChange("purchases", "inventory", "stock", "products", "machines", "vehicles");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not void the receipt");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <PageLoadingSkeleton />;
  if (!pr) return null;

  const items = pr.items ?? [];
  const receipts = pr.receipts ?? [];
  const liveReceipts = receipts.filter((r) => r.status !== "void").length;
  const isOrder = isPurchaseOrder(pr);
  const cancelled = isOrder && pr.status === "rejected";
  // A purchase that has been confirmed still owes goods until every line is in.
  const outstandingLines = items.filter((i) => (i.outstanding ?? 0) > 0).length;
  const open = pr.status === "approved" || pr.status === "partially_received";
  const canReceive = isOrder && open && outstandingLines > 0 && mayOrder;
  const paidSoFar = Number(pr.payment_phases?.paid_total ?? 0);
  const canCancel = isOrder && pr.status === "approved" && liveReceipts === 0 && !(paidSoFar > 0) && mayOrder;
  const number = pr.po_number || pr.pr_number;
  // Maker-checker (migration 208): whoever raised a request does not confirm
  // it. The server refuses it; the buttons are not offered.
  const raisedByMe = !!pr.raised_by_me;
  const changes = pr.confirm_changes ?? [];
  const termsText = pr.terms ?? defaultTerms;

  return (
    <RecordDetailPage>
      {/* A purchase is asked about by its order and its money: who supplies it,
          under what number, for how much, over how many lines. */}
      <RecordProfileHeader
        backTo={base}
        backLabel={orderSide ? "Purchase Orders" : "Purchase Requests"}
        crumb={number}
        icon={FileText}
        eyebrow={isOrder ? "Purchase order" : "Purchase request"}
        status={<Badge className={cn("border", purchaseStatusClass(pr))}>{purchaseStatusLabel(pr)}</Badge>}
        title={number}
        subtitle={isOrder && pr.origin !== "order"
          ? `From request ${pr.pr_number} · ${formatDate(pr.request_date)}`
          : formatDate(pr.request_date)}
        facts={[
          { icon: Factory, label: "Supplier", value: pr.vendor_name ?? pr.vendor ?? "" },
          { icon: Receipt, label: isOrder ? "Supplier bill" : "Needed by",
            value: isOrder ? (pr.bill_no || "") : (pr.needed_by ? formatDate(pr.needed_by) : "") },
          { icon: IndianRupee, label: "Total", value: inr(pr.estimated_total) },
          { icon: Boxes, label: "Line items", value: pr.item_count != null ? String(pr.item_count) : "" },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isOrder && (
              <Button variant="outline" disabled={pdfBusy} onClick={() => void downloadPdf()}>
                {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Download PDF
              </Button>
            )}

            {/* ── Request stage: the requester's buttons ── */}
            {!isOrder && mayRequest && pr.status === "draft" && (
              <>
                <Button variant="outline" disabled={busy} onClick={() => navigate(`/purchase-requests/${pr.id}/edit`)}>
                  <Pencil className="h-4 w-4" /> Edit
                </Button>
                <Button disabled={busy} onClick={() => void advance("submitted", "Submitted to the purchasing desk")}>
                  <ArrowRight className="h-4 w-4" /> Submit
                </Button>
              </>
            )}
            {!isOrder && mayRequest && pr.status === "submitted" && (
              <Button variant="outline" disabled={busy} onClick={() => void advance("draft", "Withdrawn to draft")}>
                <Undo2 className="h-4 w-4" /> Withdraw
              </Button>
            )}
            {!isOrder && mayRequest && pr.status === "rejected" && (
              <Button variant="outline" disabled={busy} onClick={() => void advance("draft", "Reopened as a draft")}>
                <Undo2 className="h-4 w-4" /> Reopen as draft
              </Button>
            )}

            {/* ── Request stage: the purchasing desk's buttons ── */}
            {!isOrder && mayOrder && pr.status === "submitted" && raisedByMe && (
              <span className="text-xs text-muted-foreground">You raised this — somebody else confirms it</span>
            )}
            {!isOrder && mayOrder && pr.status === "submitted" && !raisedByMe && (
              <>
                <Button variant="outline" disabled={busy} onClick={() => { setReason(""); setRejectMode("send_back"); }}>
                  <Undo2 className="h-4 w-4" /> Send back
                </Button>
                <Button disabled={busy} onClick={() => navigate(`/inventory/purchases/${pr.id}/confirm`)}>
                  <ClipboardCheck className="h-4 w-4" /> Review &amp; confirm
                </Button>
              </>
            )}

            {/* ── Order stage ── */}
            {isOrder && open && mayOrder && !(raisedByMe && pr.origin !== "order") && (
              <Button variant="outline" disabled={busy} onClick={() => navigate(`/inventory/purchases/${pr.id}/edit`)}>
                <Pencil className="h-4 w-4" /> Edit order
              </Button>
            )}
            {isOrder && open && mayOrder && (
              <Button variant={pr.sent_at ? "outline" : "default"} disabled={busy || pdfBusy} onClick={() => void sendToVendor()}>
                <Mail className="h-4 w-4" /> {pr.sent_at ? "Send again" : "Send to vendor"}
              </Button>
            )}
            {/* The stage that can be half done, so it is a button rather than
                a status change: what arrived is entered line by line. */}
            {canReceive && (
              <Button disabled={busy} onClick={() => setReceiveOpen(true)}>
                <PackageCheck className="h-4 w-4" /> Receive goods
              </Button>
            )}
            {canCancel && (
              <Button variant="outline" disabled={busy} onClick={() => { setReason(""); setRejectMode("cancel"); }}>
                <Ban className="h-4 w-4" /> Cancel order
              </Button>
            )}
          </div>
        }
      />

      {pr.status === "rejected" && pr.review_note && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p className="font-medium text-destructive">{cancelled ? "Order cancelled" : "Sent back by the purchasing desk"}</p>
          <p className="mt-1 text-card-foreground whitespace-pre-line">{pr.review_note}</p>
        </div>
      )}

      <PurchasePipeline
        status={pr.status}
        receiptCount={liveReceipts}
        outstandingLines={outstandingLines}
        sent={!!pr.sent_at}
        cancelled={cancelled}
      />

      <FormDialogWrapper
        open={!!rejectMode}
        onOpenChange={(v) => { if (!v && !busy) setRejectMode(null); }}
        title={rejectMode === "cancel" ? `Cancel ${number}?` : `Send ${pr.pr_number} back?`}
        saving={busy}
        submitLabel={rejectMode === "cancel" ? "Cancel order" : "Send back"}
        onSubmit={(e) => { e.preventDefault(); void submitReject(); }}
      >
        <p className="text-sm text-muted-foreground">
          {rejectMode === "cancel"
            ? "The order is closed and its payable is taken off the supplier's ledger. If it was already sent, tell the supplier too."
            : `It goes back to ${pr.requested_by_name ?? "the requester"} to fix and resubmit.`}
        </p>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500}
                  placeholder={rejectMode === "cancel" ? "Why the order is cancelled" : "Why — e.g. wrong item, quantity too high, already in stock"} />
      </FormDialogWrapper>

      <ReceiveStockDialog
        pr={pr}
        open={receiveOpen}
        onOpenChange={setReceiveOpen}
        onReceived={() => { void load(); }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title={isOrder ? "Order" : "Request"}>
            <DetailFieldGrid>
              {isOrder && <InlineField label="PO number" value={pr.po_number ?? null} />}
              <InlineField label={pr.origin === "order" ? "Raised as" : "Request number"}
                           display={pr.origin === "order" ? "Direct order" : pr.pr_number} />
              <InlineField label="Requested by"   value={pr.requested_by_name ?? null} />
              <InlineField label="Request date"   display={formatDate(pr.request_date)} />
              <InlineField label="Needed by"      display={pr.needed_by ? formatDate(pr.needed_by) : "—"} />
              <InlineField label="Status"         display={purchaseStatusLabel(pr)} />
              {isOrder && <InlineField label="Confirmed" display={pr.confirmed_at ? `${formatDateTime(pr.confirmed_at)} · ${dash(pr.confirmed_by_name)}` : "—"} />}
              {isOrder && <InlineField label="Sent to vendor" display={pr.sent_at ? `${formatDateTime(pr.sent_at)} · ${dash(pr.sent_by_name)}` : "Not yet"} />}
              {/* The vendor's own bill number arrives with the goods — it is
                  entered on the goods receipt, not when the order is raised. */}
              {isOrder && <InlineField label="Supplier bill" display={pr.bill_no || "Entered when the goods arrive"} />}
              {pr.review_note && pr.status !== "rejected" && <InlineField label="Confirmer's remark" value={pr.review_note} />}
              <InlineField label="Line items"     value={pr.item_count} />
              {/* The bill split the way a GST return needs it read. */}
              <InlineField label="Taxable value"  display={inr(pr.taxable_total ?? 0)} />
              <InlineField label="Tax"            display={inr(pr.tax_total ?? 0)} />
              <InlineField label="Total"          display={inr(pr.estimated_total)} />
              <InlineField label="Created"        display={formatDateTime(pr.created_at)} />
              <InlineField label="Last changed"   display={formatDateTime(pr.updated_at)} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Line items" bodyPadding="">
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Description of goods", "SKU", "Qty", "Received", "Outstanding", "Rate", "Amount", "GST %", "Tax", "Total", "Notes"].map((h) => (
                      <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 && <EmptyTableRow colSpan={11} message="No line items on this request" />}
                  {items.map((it, i) => (
                    <tr key={it.id ?? i} className="border-b">
                      <td className="py-3 px-4 text-card-foreground">
                        {dash(it.product_name)}
                        {it.item_kind === "machine" && (
                          <span className="block text-xs text-muted-foreground">
                            Asset · {humanise(it.machine_status ?? "on order")}
                          </span>
                        )}
                        {it.item_kind === "vehicle" && (
                          <span className="block text-xs text-muted-foreground">
                            Vehicle · {humanise(it.vehicle_status ?? "on order")}
                          </span>
                        )}
                        {it.item_kind !== "machine" && it.item_kind !== "vehicle" && it.is_serialised && (
                          <span className="block text-xs text-muted-foreground">
                            Received as serialised assets
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(it.sku)}</td>
                      <td className="py-3 px-4 text-card-foreground">
                        {it.quantity} {it.uom ?? it.unit ?? ""}
                      </td>
                      {/* Summed from the receipts that are not void, so voiding
                          one puts the goods back on order here immediately. */}
                      <td className="py-3 px-4 text-muted-foreground">{it.qty_received ?? 0}</td>
                      <td className={cn(
                        "py-3 px-4 font-medium",
                        (it.outstanding ?? 0) > 0 ? "text-warning" : "text-muted-foreground",
                      )}>
                        {it.outstanding ?? 0}
                      </td>
                      {/* Price of one unit, then the taxable value as printed
                          on the bill, then the tax on it. The total is amount
                          plus tax and is never stored. */}
                      <td className="py-3 px-4 text-muted-foreground tabular-nums">
                        {it.rate == null ? "—" : inr(it.rate)}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground tabular-nums">{inr(it.amount)}</td>
                      {/* One rate, the way the bill states it. The CGST/SGST
                          split is still stored and still what the GST returns
                          read — it is just not two columns to read here. */}
                      <td className="py-3 px-4 text-muted-foreground tabular-nums">
                        {it.gst_rate == null ? "—" : `${it.gst_rate}%`}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground tabular-nums">
                        {inr(it.cgst + it.sgst + it.igst)}
                      </td>
                      <td className="py-3 px-4 font-medium text-card-foreground">
                        {inr(it.line_total ?? it.amount + it.cgst + it.sgst + it.igst)}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(it.notes)}</td>
                    </tr>
                  ))}
                  {items.length > 0 && (
                    <tr className="bg-muted/30">
                      <td colSpan={9} className="py-3 px-4 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Total
                      </td>
                      <td className="py-3 px-4 font-semibold text-card-foreground">{inr(pr.estimated_total)}</td>
                      <td />
                    </tr>
                  )}
                </tbody>
              </table>
            </ScrollableX>
          </SectionCard>

          {/*
            One purchase, many deliveries. Void receipts are listed too: a
            struck-through GRN is the record of a mistake being corrected, and
            hiding it makes the numbering look like it has holes in it.
          */}
          {receipts.length > 0 && (
            <SectionCard
              title="Goods receipts"
              subtitle="Every delivery booked in against this purchase"
              bodyPadding=""
            >
              <ScrollableX>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      {["GRN", "Received on", "Supplier bill", "Lines", "Quantity", "Status", ""].map((h, i) => (
                        <th key={h || i} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => (
                      <tr key={r.id} className={cn("border-b", r.status === "void" && "opacity-60")}>
                        <td className={cn("py-3 px-4 font-medium text-card-foreground", r.status === "void" && "line-through")}>
                          {r.grn_number}
                        </td>
                        <td className="py-3 px-4 text-muted-foreground">{formatDate(r.received_on)}</td>
                        <td className="py-3 px-4 text-card-foreground">{dash(r.supplier_bill_no)}</td>
                        <td className="py-3 px-4 text-card-foreground">{r.line_count ?? 0}</td>
                        <td className="py-3 px-4 text-card-foreground">{r.total_quantity ?? 0}</td>
                        <td className="py-3 px-4">
                          <Badge className={cn("border capitalize", statusClass(r.status))}>{r.status}</Badge>
                        </td>
                        <td className="py-3 px-4">
                          {r.status !== "void" && (
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button variant="ghost" size="sm" disabled={busy}>Void</Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Void {r.grn_number}?</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    The goods on this receipt go back to being outstanding, and the stock,
                                    assets or vehicles it brought in are taken back out. The receipt is
                                    kept and struck through rather than deleted. This is refused if any of
                                    those goods have already moved on.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction onClick={() => voidReceipt(r.id)}>Void receipt</AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableX>
            </SectionCard>
          )}

          {isOrder && pr.origin !== "order" && (
            <SectionCard
              title="Changed when confirmed"
              subtitle={pr.confirmed_by_name ? `By ${pr.confirmed_by_name}, from what ${pr.requested_by_name ?? "the requester"} asked for` : undefined}
            >
              {changes.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing — confirmed exactly as requested.</p>
              ) : (
                <ul className="list-disc space-y-1 pl-5 text-sm text-card-foreground">
                  {changes.map((c, i) => <li key={i}>{c}</li>)}
                </ul>
              )}
            </SectionCard>
          )}

          {pr.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{pr.notes}</p>
            </SectionCard>
          )}

          {isOrder && (
            <SectionCard
              title="Terms & conditions"
              subtitle={pr.terms ? "Set for this order" : "The default from Settings — edit the order to change it for this one"}
            >
              {termsText.trim()
                ? <p className="text-sm text-card-foreground whitespace-pre-line">{termsText}</p>
                : <p className="text-sm text-muted-foreground">No terms. Set default purchase terms in Settings, or add them to this order.</p>}
            </SectionCard>
          )}
        </div>

        <div className="space-y-6">
          {/* Where Progress used to be. That card repeated the pipeline already
              running across the top of this page, so it was the same journey
              drawn twice — and payment, which nothing else showed, had no
              place of its own. */}
          {/* Paying is done against an ORDER — a request has nothing agreed to pay. */}
          {isOrder ? (
            <SectionCard title="Payment" subtitle="Bill, paid and what's left">
              <PurchasePaymentSummary
                prId={pr.id}
                plan={pr.payment_phases}
                total={pr.estimated_total ?? 0}
                hasVendor={!!pr.vendor_id}
                onChange={(plan) => setPr((cur) => (cur ? { ...cur, payment_phases: plan } : cur))}
                readOnly={pr.status === "rejected" || !mayOrder}
              />
            </SectionCard>
          ) : (
            <SectionCard title="What happens next">
              <p className="text-sm text-muted-foreground">
                {pr.status === "draft" && "Submit it when it is ready. The purchasing desk then picks the vendor, checks the rates and confirms it as a purchase order."}
                {pr.status === "submitted" && "With the purchasing desk. They may adjust the vendor, rates or quantities when they confirm it, or send it back with a reason."}
                {pr.status === "rejected" && "Sent back. Reopen it as a draft, fix what was asked, and submit it again — or delete it if it is no longer needed."}
              </p>
            </SectionCard>
          )}
        </div>
      </div>
    </RecordDetailPage>
  );
}
