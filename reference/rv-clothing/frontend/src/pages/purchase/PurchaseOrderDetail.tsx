import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { poNextStep } from "@/lib/nextSteps";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, Ban, CalendarDays, CheckCircle2, FilePenLine, HandCoins, IndianRupee, ListChecks, Lock, MapPin, MessageCircle, Package, PackageCheck, Pencil, Phone, Printer, Receipt, Send, ThumbsDown, ThumbsUp, Truck } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Panel } from "@/components/erp/Panel";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { LineEditor } from "@/components/erp/LineEditor";
import { VariantPicker } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";
import { days, formatDate, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { setTabTitle } from "@/lib/workspaceTabs";
import { defaultPoPaymentPurpose, formatApprovedSampleLine, PO_PAYMENT_PURPOSES, poPaymentPurposeLabel, unbilledPoReceipts, type PoDetail, type PoPaymentMode, type PoPaymentPurpose } from "./poTypes";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { waLink } from "./shared";

/**
 * PU-01 — one purchase order on its own page: where it stands in the purchase pipeline
 * (requisition → quotation → order → goods → bill → payment), its lines, and every document that
 * followed it, each a link to that document.
 */
export default function PurchaseOrderDetail() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const { can, user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const { data: po, loading, error, reload } = useRecord<PoDetail>("/purchase-orders", id);
  const [amend, setAmend] = useState(false);
  const [reject, setReject] = useState(false);
  const [advanceOpen, setAdvanceOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [reasonFor, setReasonFor] = useState<"cancel" | "close" | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [releaseAdvance, setReleaseAdvance] = useState(false);
  const navigate = useNavigate();
  const refresh = useCallback(() => { void reload(); }, [reload]);
  const location = useLocation();
  const { pathname } = location;
  const [searchParams, setSearchParams] = useSearchParams();
  const confirmParam = searchParams.get("confirm");
  const nextParam = searchParams.get("next") ?? "";
  const nextIds = useMemo(
    () =>
      Array.from(
        new Set(
          nextParam
            .split(",")
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n > 0 && n !== id),
        ),
      ),
    [nextParam, id],
  );
  const stateNextPos = (location.state as { nextPos?: { id: number; po_no: string }[] } | null)?.nextPos;
  const [nextLabels, setNextLabels] = useState<Record<number, string>>({});
  const requestedNextRef = useRef<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const autoPromptedRef = useRef<number | null>(null);
  const locationRef = useRef(location);
  locationRef.current = location;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => { if (po?.po_no) setTabTitle(pathname, po.po_no); }, [pathname, po?.po_no]);

  useEffect(() => {
    if (!stateNextPos?.length) return;
    setNextLabels((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of stateNextPos) {
        if (item.id && item.po_no && next[item.id] !== item.po_no) {
          next[item.id] = item.po_no;
          requestedNextRef.current.add(item.id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [stateNextPos]);

  useEffect(() => {
    if (!nextIds.length) return;
    const missing = nextIds.filter((nid) => !nextLabels[nid] && !requestedNextRef.current.has(nid));
    if (!missing.length) return;
    for (const nid of missing) requestedNextRef.current.add(nid);
    let cancelled = false;
    void Promise.allSettled(
      missing.map(async (nid) => {
        const res = await api.get<{ id: number; po_no?: string }>(`/purchase-orders/${nid}`);
        return { id: nid, po_no: res?.data?.po_no ?? null };
      }),
    ).then((results) => {
      if (cancelled) return;
      setNextLabels((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const r of results) {
          if (r.status === "fulfilled" && r.value.po_no && next[r.value.id] !== r.value.po_no) {
            next[r.value.id] = r.value.po_no;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [nextIds, nextLabels]);

  const placeOrder = useCallback(async (target: PoDetail) => {
    setConfirmOpen(true);
    try {
      if (!(await confirmAction({
        title: `Place ${target.po_no}?`,
        body: `${inr(target.total)} with ${target.supplier_name} will be placed or sent for approval.`,
        confirmLabel: "Place order",
      }))) return;
      try {
        const r = await api.post(`/purchase-orders/${target.id}/place`, {});
        toast.success(r.message ?? "Placed");
        refresh();
      } catch (e) {
        toast.error(errorMessage(e));
      }
    } finally {
      setConfirmOpen(false);
    }
  }, [refresh]);

  useEffect(() => {
    if (!po || po.id !== id) return;
    if (confirmParam !== "place") return;
    if (po.status !== "draft" || !can("purchase.manage")) return;
    if (autoPromptedRef.current === po.id) return;
    autoPromptedRef.current = po.id;
    // Drop ?confirm only once the pop-up has closed: an address change while it is open closes it as cancelled
    // (UnsavedChangesGuard). If the user has moved to another page meanwhile, leave that page's address alone.
    const openedAt = location.pathname;
    void placeOrder(po).finally(() => {
      const now = locationRef.current;
      const params = new URLSearchParams(now.search);
      if (!mountedRef.current || now.pathname !== openedAt || params.get("confirm") !== "place") return;
      params.delete("confirm");
      setSearchParams(params, { replace: true, state: now.state });
    });
  }, [po, id, confirmParam, can, setSearchParams, location.pathname, placeOrder]);

  if (!po) {
    return (
      <RecordRoute backTo="/purchase/orders" backLabel="Purchase Orders" code="PU-01">
        <RecordDrawer open onOpenChange={() => undefined} title="Purchase order" loading={loading || (!!id && !error)} error={error ?? "This purchase order was not found."} />
      </RecordRoute>
    );
  }

  const place = () => void placeOrder(po);
  const planLink =
    po.plan_id && po.plan_no
      ? { id: po.plan_id, plan_no: po.plan_no }
      : (() => {
          const line = po.lines.find((l) => l.plan_id && l.plan_no);
          return line?.plan_id && line.plan_no ? { id: line.plan_id, plan_no: line.plan_no } : null;
        })();
  const awaitingAutoConfirm = confirmParam === "place" && po.status === "draft" && can("purchase.manage");
  const approve = async () => { if (!(await confirmAction({ title: `Approve ${po.po_no}?`, body: `${inr(po.total)} with ${po.supplier_name} will be approved for purchasing.`, confirmLabel: "Approve" }))) return; try { const r = await api.post(`/approvals/${po.approval_id}/approve`, {}); toast.success(r.message ?? "Approved"); refresh(); } catch (e) { toast.error(errorMessage(e)); } };
  const open = ["ordered", "part_received"].includes(po.status);
  const waText = `Purchase order ${po.po_no}${po.revision ? ` (revision ${po.revision})` : ""} from RV Clothing\n${po.lines.map((l, i) => `${i + 1}. ${l.item_name}${l.size ? ` ${l.size}` : ""} - ${qty(l.qty, l.uom)} @ ${inr(l.rate)}`).join("\n")}\nTotal ${inr(po.total)} incl. GST. Deliver by ${formatDate(po.expected_date)} to ${po.location_name}.${po.payment_terms ? `\nPayment: ${po.payment_terms}` : ""}`;
  const billsLink = can("accounts.view");
  const liveBills = po.bills.filter((b) => b.status !== "cancelled");
  const billed = liveBills.reduce((s, b) => s + b.total, 0);
  const paid = liveBills.reduce((s, b) => s + b.paid, 0);
  const pay = po.payment;
  const advancePaid = pay?.advance_paid ?? 0;
  const paidTotal = pay?.paid_total ?? advancePaid;
  const payableCeiling = pay?.payable_ceiling ?? po.total;
  const remainingPayable = pay?.remaining_payable ?? Math.max(0, payableCeiling - paidTotal);
  const unallocAdvance = pay?.unallocated_advance ?? 0;
  const canReleaseAdvance = can("purchase.approve") || can("accounts.manage");
  const canRecordPayment = can("payments.record") && ["ordered", "part_received", "received", "closed"].includes(po.status) && remainingPayable > 0.004;
  const unbilledGrns = unbilledPoReceipts(po.receipts, po.bills);
  const targetGrn = unbilledGrns[0] ?? null;
  const canRecordBill = can("accounts.manage") && ["part_received", "received", "closed"].includes(po.status);
  const recordSupplierBill = () => {
    const dueDays = targetGrn?.due_days ?? (po.payment_mode === "on_delivery" ? 0 : (pay?.credit_days ?? po.credit_days ?? null));
    navigate("/accounts/invoices/bills/new", {
      state: {
        from: "po",
        supplier_id: po.supplier_id,
        supplier_name: po.supplier_name,
        po_id: String(po.id),
        grn_id: targetGrn ? String(targetGrn.id) : "",
        bill_no: targetGrn?.supplier_bill_no ?? "",
        bill_date: todayIso(),
        due_days: dueDays,
      },
    });
  };
  const mayApprove = po.status === "pending_approval" && !!po.approval_id && can("purchase.approve") && (po.created_by !== user?.user_id || isOwner);
  const receiveButton = open && can("purchase.receive") ? (main: boolean) => <Button size="sm" variant={main ? "default" : "outline"} onClick={() => navigate(`/purchase/receipts/new?po=${po.id}&from=po`)}><PackageCheck className="h-4 w-4" /> Receive goods</Button> : null;
  const billButton = canRecordBill ? (main: boolean) => <Button size="sm" variant={main ? "default" : "outline"} onClick={recordSupplierBill}><Receipt className="h-4 w-4" /> Record supplier bill</Button> : null;
  // Whoever cannot enter bills (the store) is shown the goods still to come, not the accountant's step.
  const step = poNextStep(po, { unbilledReceipt: canRecordBill || po.status !== "part_received" ? targetGrn?.grn_no : null, toPay: Math.max(0, billed - paidTotal) });
  const payBill = liveBills.find((b) => b.total - b.paid > 0.5);
  const stepButton = step.action === "place" && can("purchase.manage") ? <Button size="sm" onClick={place}><Send className="h-4 w-4" /> Place order</Button>
    : step.action === "approve" && mayApprove ? <Button size="sm" onClick={approve}><ThumbsUp className="h-4 w-4" /> Approve</Button>
    : step.action === "receive" ? receiveButton?.(true) ?? null
    : step.action === "bill" ? billButton?.(true) ?? null
    : step.action === "pay" && payBill && can("payments.record") ? <Button size="sm" asChild><Link to="/accounts/payments/new?direction=out" state={{ party: { id: po.supplier_id, name: po.supplier_name }, docId: payBill.id }}>Pay supplier</Link></Button> : null;

  const ordered = po.lines.reduce((n, l) => n + l.qty, 0);
  const got = po.lines.reduce((n, l) => n + l.received_qty, 0);
  const uoms = [...new Set(po.lines.map((l) => l.uom))];
  const amount = (n: number) => (uoms.length === 1 ? qty(n, uoms[0]) : `${Math.round(n * 1000) / 1000}`);
  const anyQc = po.lines.some((l) => (l.pending_qc_qty ?? 0) > 0);
  const anyRejected = po.lines.some((l) => l.rejected_qty > 0);
  const placed = !["draft", "pending_approval", "cancelled"].includes(po.status);

  return (
    <>
      <RecordRoute backTo="/purchase/orders" backLabel="Purchase Orders" code="PU-01">
        <RecordDrawer open onOpenChange={() => undefined} title={po.po_no} icon={Truck}
          eyebrow={`Made by ${po.created_by_name ?? "the office"}`}
          badge={<><StatusBadge value={po.status} />{po.revision > 0 && <span className="rounded border px-1.5 py-0.5 text-xs">Revision {po.revision}</span>}</>}
          subtitle={<Link className="hover:text-primary hover:underline" to={`/purchase/vendors/${po.supplier_id}`}>{po.supplier_name}</Link>}
          facts={[
            { icon: MapPin, label: "Deliver to", value: po.location_name },
            { icon: CalendarDays, label: "Expected", value: <span className={po.overdue ? "font-semibold text-destructive" : ""}>{formatDate(po.expected_date)}</span> },
            { icon: Phone, label: "Supplier", value: po.supplier_mobile, href: po.supplier_mobile ? `tel:${po.supplier_mobile.replace(/\s/g, "")}` : undefined },
            ...(planLink ? [{ icon: ListChecks, label: "From School Job Card", value: planLink.plan_no, href: `/production/plans/${planLink.id}` }] : []),
          ]}
          actions={<>
            {po.status === "draft" && can("purchase.manage") && <Button size="sm" variant="outline" onClick={() => navigate(`/purchase/orders/${po.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
            {mayApprove && <Button data-keep="" size="sm" variant="outline" onClick={() => setReject(true)}><ThumbsDown className="h-4 w-4" /> Reject</Button>}
            {step.action !== "receive" && receiveButton?.(false)}
            {step.action !== "bill" && billButton?.(false)}
            <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/purchase-orders/${po.id}`, po.po_no)}><Printer className="h-4 w-4" /> Print</Button>
            {po.status !== "draft" && po.status !== "cancelled" && <Button size="sm" variant="outline" asChild><a href={waLink(po.supplier_mobile, waText)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> WhatsApp</a></Button>}
            {open && can("purchase.manage") && <Button size="sm" variant="outline" onClick={() => setAmend(true)}><FilePenLine className="h-4 w-4" /> Amend</Button>}
            {po.status === "part_received" && can("purchase.manage") && <Button size="sm" variant="outline" onClick={() => setReasonFor("close")}><Lock className="h-4 w-4" /> Close balance</Button>}
            {["draft", "ordered", "pending_approval"].includes(po.status) && can("purchase.manage") && <Button size="sm" variant="destructiveOutline" onClick={() => setReasonFor("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
          </>}
          figures={[
            { label: "Order total", value: inr(po.total), sub: `${inr(po.tax_amount)} GST inside`, icon: IndianRupee },
            { label: "Supplier's bill", value: liveBills.length ? inr(billed) : "Not yet", sub: liveBills.length ? (liveBills.length === 1 ? `Bill ${liveBills[0].bill_no}` : `${liveBills.length} bills`) : "after the goods come", icon: Receipt },
            { label: "Paid", value: inr(paidTotal), sub: po.status === "cancelled" ? "order cancelled" : remainingPayable > 0.5 ? `${inr(remainingPayable)} left` : "nothing left to pay", icon: HandCoins },
            { label: "Received", value: amount(got), sub: `of ${amount(ordered)} ordered`, icon: Package },
          ]}
          next={<NextStepBanner step={step} action={<>
            {stepButton}
            {planLink && ["received", "closed", "part_received"].includes(po.status) && <Button size="sm" variant="outline" asChild><Link to={`/production/plans/${planLink.id}`}>Make the garments: {planLink.plan_no}</Link></Button>}
          </>} />}
          side={<>
            <Panel title="Details">
              <Facts cols={2} items={[
                ["Order date", formatDate(po.po_date)],
                ["Payment terms", pay?.terms ?? po.payment_terms],
                ["Payment due", pay?.next_due_date ? <span className={pay.overdue ? "font-semibold text-destructive" : ""}>{formatDate(pay.next_due_date)}{pay.overdue ? " · late" : ""}</span> : pay?.expected_due_date ? formatDate(pay.expected_due_date) : null],
                ["Lead time", po.lead_days ? `${po.lead_days} days` : null],
                ["Approved", po.approved_by_name ? `${po.approved_by_name}, ${formatDate(po.approved_at)}` : null],
                ["Quotation", po.rfq_id ? <Link className="text-primary hover:underline" to={`/purchase/rfqs?open=${po.rfq_id}`}>{po.rfq_no}</Link> : null],
                ["Supplier GSTIN", po.supplier_gstin],
                ["Place of supply", po.place_of_supply_label || null],
                ["Credit limit", po.vendor_credit?.limit !== null && po.vendor_credit?.limit !== undefined ? `${inr(po.vendor_credit.used, 0)} used of ${inr(po.vendor_credit.limit, 0)}` : null],
              ]} />
            </Panel>
            {po.notes && <Panel title="Notes"><p className="whitespace-pre-line text-sm">{po.notes}</p></Panel>}
            <Panel title="Files"><AttachmentsPanel entityType="purchase_order" entityId={po.id} compact /></Panel>
            {po.revision > 0 && (
              <Panel title="Changes" subtitle={`Now revision ${po.revision}`} action={<Button size="sm" variant="outline" onClick={() => setHistory(!history)}>{history ? "Hide" : "Show"}</Button>}>
                {history ? <Revisions poId={po.id} /> : <p className="text-xs text-muted-foreground">Every change keeps the order as it was before, with the reason.</p>}
              </Panel>
            )}
            <Checks items={["A part receipt leaves the order open with what is still due.", "Quantities follow the item: metres or pieces."]} />
          </>}>
          {nextIds.length > 0 && !confirmOpen && !awaitingAutoConfirm && (
        <div
          role="region"
          aria-label="More draft purchase orders"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-sm"
        >
          <span>
            {nextIds.length} more draft PO{nextIds.length === 1 ? "" : "s"}
            {planLink ? ` from ${planLink.plan_no}` : ""}:{" "}
            {nextIds.map((nid) => nextLabels[nid] ?? `PO #${nid}`).join(", ")}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const [first, ...rest] = nextIds;
              const nextQs = rest.length ? `&next=${rest.join(",")}` : "";
              const remainingNextPos = rest
                .filter((rid) => Boolean(nextLabels[rid]))
                .map((rid) => ({ id: rid, po_no: nextLabels[rid] }));
              navigate(`/purchase/orders/${first}?confirm=place${nextQs}`, {
                state: remainingNextPos.length ? { nextPos: remainingNextPos } : undefined,
              });
            }}
          >
            Next →
          </Button>
        </div>
          )}
          {po.status === "pending_approval" && <p className="flex items-center gap-2 rounded border border-primary/25 bg-primary/5 px-3 py-2 text-sm"><CheckCircle2 className="h-4 w-4 shrink-0" /> This PO is {po.vendor_credit?.over_credit_limit && (po.approval_limit <= 0 || po.total <= po.approval_limit) ? "over this supplier's credit limit" : `above the approval limit of ${inr(po.approval_limit, 0)}`}. {po.created_by === user?.user_id && isOwner ? "As the owner, you can approve it yourself." : `It is placed once someone other than ${po.created_by_name ?? "the person who made it"} approves it.`} <Link className="underline" to="/settings/approvals">Approvals inbox</Link></p>}
      {po.status === "draft" && po.reject_note && <p className="rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">Not approved: {po.reject_note}</p>}
      {po.status === "draft" && po.needs_approval && <p className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">This PO is {po.vendor_credit?.over_credit_limit && (po.approval_limit <= 0 || po.total <= po.approval_limit) ? "over this supplier's credit limit" : `above the approval limit of ${inr(po.approval_limit, 0)}`}, so placing it sends it for approval.</p>}
      {!!po.rate_warnings?.length && (
        <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div><p className="font-medium">Priced above this supplier's last rate:</p><ul className="mt-1 list-disc pl-4 text-xs">{po.rate_warnings.map((w) => <li key={w.variant_id}>{w.label}: {inr(w.rate)} now, {inr(w.last_rate)} on {w.last_po_no}{w.increase_pct !== null ? ` (+${w.increase_pct}%)` : ""}</li>)}</ul></div>
        </div>
      )}
      {po.cancel_reason && <p className="rounded-lg bg-muted px-3 py-2 text-sm">{po.status === "cancelled" ? "Cancelled" : "Closed"}: {po.cancel_reason}</p>}
          <Pipeline title="Order progress" label="Purchase pipeline" steps={pipeline(po, billsLink)} />

          <DrawerSection title="Items" subtitle={`${po.lines.length} ${po.lines.length === 1 ? "line" : "lines"}`}>
            <MiniTable rows={po.lines} columns={[
              { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}<span className="block font-mono text-[11px] text-muted-foreground">{l.variant_sku}{l.hsn_code ? ` · HSN ${l.hsn_code}` : ""}{l.req_no ? ` · from ${l.req_no}` : ""}</span>{l.rfq_sample && l.rfq_sample.status === "approved" && <span className="block text-[11px] text-success">{(formatApprovedSampleLine(l.rfq_sample) ?? "").split(" · ").map((part, i) => <span key={i}>{i ? " · " : ""}<span className="whitespace-nowrap">{part}</span></span>)}</span>}{l.plan_id && <Link className="block text-[11px] text-primary hover:underline" to={`/production/plans/${l.plan_id}`}>For school job card {l.plan_no}</Link>}{l.so_id && <Link className="block text-[11px] text-primary hover:underline" to={`/sales/orders?open=${l.so_id}`}>For sales order {l.so_no}</Link>}</span> },
              { label: "Ordered", align: "right", render: (l) => qty(l.qty, l.uom) },
              ...(placed ? [
                { label: "Accepted", align: "right" as const, render: (l: PoDetail["lines"][number]) => <span className={l.received_qty > 0 && l.received_qty < l.qty ? "font-medium text-warning" : l.received_qty > 0 ? "text-success" : ""}>{l.received_qty > 0 ? qty(l.received_qty, l.uom) : "—"}{(l.roll_count ?? 0) > 0 && <span className="block text-[11px] text-muted-foreground">{l.roll_count} roll{l.roll_count === 1 ? "" : "s"}</span>}</span> },
                ...(anyRejected ? [{ label: "Rejected", align: "right" as const, render: (l: PoDetail["lines"][number]) => (l.rejected_qty ? qty(l.rejected_qty, l.uom) : "—") }] : []),
                ...(anyQc ? [{ label: "Awaiting QC", align: "right" as const, render: (l: PoDetail["lines"][number]) => qty(l.pending_qc_qty ?? 0, l.uom) }] : []),
                { label: "Still due", align: "right" as const, render: (l: PoDetail["lines"][number]) => { const due = l.still_due_qty ?? l.balance_qty; return due > 0 ? <span className="font-medium">{qty(due, l.uom)}</span> : <span className="text-success">All in</span>; } },
              ] : []),
              { label: "Rate", align: "right", render: (l) => <>{inr(l.rate)}{l.discount_pct > 0 && <span className="block text-[11px] text-muted-foreground">less {l.discount_pct}%</span>}</> },
              { label: "GST", align: "right", render: (l) => `${l.tax_rate}%` },
              { label: "Amount", align: "right", render: (l) => <span className="font-medium">{inr(l.amount)}</span> },
            ]}
            footer={[
              { label: "Subtotal", value: inr(po.subtotal) },
              ...(po.gst ? (po.gst.intra ? [{ label: "CGST", value: inr(po.gst.cgst) }, { label: "SGST", value: inr(po.gst.sgst) }] : [{ label: "IGST", value: inr(po.gst.igst) }]) : [{ label: "GST", value: inr(po.tax_amount) }]),
              ...(po.freight > 0 ? [{ label: "Freight", value: inr(po.freight) }] : []),
              { label: "Total", value: inr(po.total), strong: true },
            ]} />
          </DrawerSection>
          <DrawerSection title="Goods receipts">
            <MiniTable rows={po.receipts} empty="Nothing received yet" columns={[
              { label: "GRN", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/purchase/receipts?open=${r.id}`}>{r.grn_no}</Link> },
              { label: "Date", render: (r) => formatDate(r.receipt_date) },
              {
                label: "Supplier bill no",
                render: (r) => {
                  const linked = po.bills.find((b) => b.status !== "cancelled" && b.grn_id === r.id);
                  const billId = r.bill_id ?? linked?.id ?? null;
                  const billNo = r.bill_no ?? linked?.bill_no ?? null;
                  if (billNo) {
                    return billsLink && billId
                      ? <Link className="font-medium text-primary hover:underline" to={`/accounts/invoices?tab=bills&open=${billId}`}>{billNo}</Link>
                      : <span className="font-medium">{billNo}</span>;
                  }
                  if (r.status === "cancelled") return <span className="text-muted-foreground">—</span>;
                  return r.supplier_bill_no
                    ? <span>{r.supplier_bill_no} <span className="text-xs text-muted-foreground">(no bill yet)</span></span>
                    : <span className="text-xs text-muted-foreground">no bill yet</span>;
                },
              },
              { label: "Accepted", align: "right", render: (r) => <span>{r.accepted}{(r.roll_count ?? 0) > 0 && <span className="block text-[11px] text-muted-foreground">{r.roll_count} roll{r.roll_count === 1 ? "" : "s"}</span>}</span> }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
            ]} />
          </DrawerSection>
          <DrawerSection title="Supplier bills" action={canRecordBill && step.action !== "bill" ? <Button size="sm" variant="outline" onClick={recordSupplierBill}>Record supplier bill</Button> : undefined}>
              <MiniTable rows={po.bills} empty="No supplier bill recorded yet" columns={[
                { label: "Bill", render: (b) => (billsLink ? <Link className="font-medium text-primary hover:underline" to={`/accounts/invoices?tab=bills&open=${b.id}`}>{b.bill_no}</Link> : b.bill_no) },
                { label: "Date", render: (b) => formatDate(b.bill_date) },
                { label: "Due date", render: (b) => (b.due_date ? <span className={b.overdue_days && b.overdue_days > 0 ? "font-semibold text-destructive" : ""}>{formatDate(b.due_date)}</span> : "—") },
                { label: "Total", align: "right", render: (b) => inr(b.total) },
                { label: "Paid", align: "right", render: (b) => inr(b.paid) },
                { label: "Balance", align: "right", render: (b) => <span className={(b.balance ?? b.total - b.paid) > 0.5 ? "font-semibold" : "text-muted-foreground"}>{inr(b.balance ?? Math.max(0, b.total - b.paid))}</span> },
                { label: "Status", render: (b) => <StatusBadge value={b.status} /> },
              ]} />
          </DrawerSection>
          <DrawerSection title="Payments" action={canRecordPayment ? <Button size="sm" variant="outline" onClick={() => setAdvanceOpen(true)}>Record payment</Button> : undefined}>
            <MiniTable rows={pay?.advances ?? []} empty={(pay?.mode ?? po.payment_mode) === "advance" && pay && pay.advance_required > pay.advance_paid ? `An advance of ${inr(pay.advance_required)}${pay.advance_pct ? ` (${pay.advance_pct}%)` : ""} is agreed; nothing is paid yet` : liveBills.length && paid > 0.004 ? "Paid against the bills above" : "Nothing paid yet"} columns={[
                  { label: "Payment", render: (a) => (billsLink ? <Link className="font-medium text-primary hover:underline" to={`/accounts/payments?open=${a.id}`}>{a.payment_no}</Link> : a.payment_no) },
                  { label: "Date", render: (a) => formatDate(a.date) },
                  { label: "For", render: (a) => poPaymentPurposeLabel(a.purpose, a.purpose_label) },
                  { label: "Method", render: (a) => <StatusBadge value={a.method} /> },
                  { label: "Amount", align: "right", render: (a) => inr(a.amount) },
                  { label: "Allocated", align: "right", render: (a) => inr(a.allocated) },
            ]}
            footer={pay && pay.advance_required > 0 && pay.advances.length ? [{ label: "Advance agreed", value: inr(pay.advance_required) }, { label: "Advance paid", value: inr(pay.advance_paid) }] : undefined} />
          </DrawerSection>
          {!!po.returns.length && (
            <DrawerSection title="Returned to the supplier">
              <MiniTable rows={po.returns} columns={[
                { label: "Return", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/purchase/returns?open=${r.id}`}>{r.return_no}</Link> },
                { label: "Date", render: (r) => formatDate(r.return_date) }, { label: "Value", align: "right", render: (r) => (r.value !== null ? inr(r.value) : "—") },
                { label: "Debit note", render: (r) => (r.debit_note_id ? <Link className="text-primary hover:underline" to={`/purchase/returns?tab=debit_notes&open=${r.debit_note_id}`}>{r.dn_no}</Link> : "—") },
                { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
              ]} />
            </DrawerSection>
          )}
        </RecordDrawer>
      </RecordRoute>

      {advanceOpen && <RecordAdvanceDialog po={po} onClose={() => setAdvanceOpen(false)} onDone={refresh} />}
      {amend && <AmendDialog po={po} onClose={() => setAmend(false)} onDone={refresh} />}
      {reject && <ReasonDialog title={`Reject ${po.po_no}`} submit="Reject" label="Why is it not approved?" onClose={() => setReject(false)} onSubmit={async (note) => { const x = await api.post(`/approvals/${po.approval_id}/reject`, { note }); refresh(); return x; }} />}
      {reasonFor === "cancel" && unallocAdvance > 0.004 && (
        <FormDialog
          open
          onOpenChange={(o) => { if (!o) { setReasonFor(null); setCancelReason(""); setReleaseAdvance(false); } }}
          title={`Cancel ${po.po_no}`}
          description={`This PO has ${inr(unallocAdvance)} in unallocated advance payments. ${canReleaseAdvance ? "Check the option below to move that advance to the supplier's on-account credit, or refund it from Accounts first." : "Ask an approver or accounts manager to release or refund the advance before cancelling."}`}
          submitLabel="Cancel PO"
          destructive
          onSubmit={async () => {
            if (!cancelReason.trim()) {
              toast.error("Enter a reason for cancelling this PO");
              return false;
            }
            const payload = releaseAdvance
              ? { reason: cancelReason.trim(), release_unallocated_advance: true }
              : { reason: cancelReason.trim() };
            const r = await api.post(`/purchase-orders/${po.id}/cancel`, payload);
            toast.success(r.message ?? "Cancelled");
            setReasonFor(null);
            setCancelReason("");
            setReleaseAdvance(false);
            refresh();
          }}
        >
          <Field label="Reason" required>
            <Textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} rows={3} placeholder="Why is this purchase order being cancelled?" />
          </Field>
          {canReleaseAdvance && (
            <div className="mt-2">
              <SwitchRow
                label={`Transfer ${inr(unallocAdvance)} unallocated PO advance to ${po.supplier_name}'s on-account supplier credit`}
                hint="Moves the paid advance to supplier credit on cancel"
                checked={releaseAdvance}
                onChange={setReleaseAdvance}
              />
            </div>
          )}
        </FormDialog>
      )}
      {reasonFor && !(reasonFor === "cancel" && unallocAdvance > 0.004) && (
        <ReasonDialog
          title={reasonFor === "cancel" ? `Cancel ${po.po_no}` : `Close ${po.po_no} with its balance`}
          destructive={reasonFor === "cancel"}
          submit={reasonFor === "cancel" ? "Cancel PO" : "Close PO"}
          onClose={() => setReasonFor(null)}
          description={reasonFor === "close" ? "What was received stays in stock; the unreceived balance is no longer expected." : undefined}
          onSubmit={async (why) => {
            const r = await api.post(`/purchase-orders/${po.id}/${reasonFor}`, { reason: why });
            refresh();
            return r;
          }}
        />
      )}
    </>
  );
}

// ── The pipeline ────────────────────────────────────────────────────────────────────────────────

/** Where the PO stands, step by step, from what the API already returns about it. */
function pipeline(po: PoDetail, billsLink: boolean): Step[] {
  const cancelled = po.status === "cancelled";
  const reqs = [...new Map(po.lines.filter((l) => l.req_id).map((l) => [l.req_id, l.req_no])).entries()];
  const grns = po.receipts.filter((r) => r.status !== "cancelled");
  const returns = po.returns.filter((r) => r.status !== "cancelled");
  const bills = po.bills.filter((b) => b.status !== "cancelled");
  const units = [...new Set(po.lines.map((l) => l.uom))];
  const ordered = po.lines.reduce((s, l) => s + l.qty, 0);
  const got = po.lines.reduce((s, l) => s + Math.min(l.received_qty, l.qty), 0);
  const amount = (n: number) => (units.length === 1 ? qty(n, units[0]) : `${Math.round(n * 100) / 100}`);
  const receivedValue = po.lines.reduce((s, l) => s + l.received_qty * l.rate * (1 - l.discount_pct / 100) * (1 + l.tax_rate / 100), 0);
  const billed = bills.reduce((s, b) => s + b.total, 0);
  const paid = bills.reduce((s, b) => s + b.paid, 0);
  const late = po.overdue ? ` · ${days(Math.max(1, Math.round((Date.now() - new Date(po.expected_date).getTime()) / 86400000)))} late` : "";

  const order: Step = po.status === "draft"
    ? { key: "order", title: "Order", state: "current", detail: po.reject_note ? `Sent back: ${po.reject_note}` : "Draft, not sent to the supplier yet" }
    : po.status === "pending_approval"
      ? { key: "order", title: "Order", state: "current", detail: po.vendor_credit?.over_credit_limit && (po.approval_limit <= 0 || po.total <= po.approval_limit) ? "Waiting for approval (over credit limit)" : `Waiting for approval (above ${inr(po.approval_limit, 0)})` }
      : cancelled
        ? { key: "order", title: "Order", state: "stopped", detail: `Cancelled${po.cancel_reason ? `: ${po.cancel_reason}` : ""}` }
        : { key: "order", title: "Order", state: "done", detail: `Placed ${formatDate(po.po_date)}${po.approved_by_name ? `, approved by ${po.approved_by_name}` : ""}` };

  let goods: Step;
  if (cancelled) goods = { key: "goods", title: "Goods received", state: "skipped", detail: "Not ordered" };
  else if (["draft", "pending_approval"].includes(po.status)) goods = { key: "goods", title: "Goods received", state: "todo", detail: `Expected ${formatDate(po.expected_date)} once placed` };
  else if (po.status === "received") goods = { key: "goods", title: "Goods received", state: "done", detail: `All ${amount(ordered)} received` };
  else if (po.status === "closed") goods = { key: "goods", title: "Goods received", state: "done", detail: `Closed with ${amount(got)} of ${amount(ordered)}; the rest is not expected` };
  else goods = { key: "goods", title: "Goods received", state: "current", detail: got > 0 ? `${amount(got)} of ${amount(ordered)} received${late}` : `Expected ${formatDate(po.expected_date)}${late}` };
  goods.docs = [
    ...grns.map((g) => ({ label: g.grn_no, to: `/purchase/receipts?open=${g.id}` })),
    ...returns.map((r) => ({ label: `${r.return_no} returned`, to: `/purchase/returns?open=${r.id}` })),
  ];

  // What the supplier should bill: everything once it is all in (or closed), else the order total.
  const toBill = ["received", "closed"].includes(po.status) ? receivedValue + po.freight : po.total;
  let bill: Step;
  if (cancelled) bill = { key: "bill", title: "Supplier bill", state: "skipped", detail: "Nothing to bill" };
  else if (!bills.length) bill = grns.length ? { key: "bill", title: "Supplier bill", state: "current", detail: "Goods are in; no supplier bill entered yet" } : { key: "bill", title: "Supplier bill", state: "todo", detail: "After the goods arrive" };
  else if (billed + 1 >= toBill) bill = { key: "bill", title: "Supplier bill", state: "done", detail: `${inr(billed)} billed` };
  else bill = { key: "bill", title: "Supplier bill", state: "current", detail: `${inr(billed)} of ${inr(toBill)} billed` };
  bill.docs = bills.map((b) => ({ label: b.bill_no, to: billsLink ? `/accounts/invoices?tab=bills&open=${b.id}` : undefined }));

  let pay: Step;
  const advancePaid = po.payment?.advance_paid ?? 0;
  const paidTotal = po.payment?.paid_total ?? advancePaid;
  if (cancelled) pay = { key: "pay", title: "Payment", state: "skipped", detail: "Nothing to pay" };
  else if (!bills.length) {
    if (paidTotal > 0) {
      const onlyAdv = Math.abs(paidTotal - advancePaid) <= 0.004;
      pay = { key: "pay", title: "Payment", state: "current", detail: `${inr(paidTotal)} ${onlyAdv ? "advance paid" : "paid"}; awaits bill` };
    } else {
      pay = { key: "pay", title: "Payment", state: "todo", detail: "After the bill" };
    }
  }
  else if (paid + 0.5 >= billed) pay = { key: "pay", title: "Payment", state: bill.state === "done" ? "done" : "current", detail: bill.state === "done" ? `${inr(paid)} paid in full` : `${inr(paid)} paid; more to be billed` };
  else pay = { key: "pay", title: "Payment", state: "current", detail: `${inr(billed - paid)} still to pay${paid > 0 ? ` (${inr(paid)} paid)` : ""}` };

  return [
    reqs.length
      ? { key: "req", title: "Requisition", state: "done", detail: `Asked for on ${reqs.length === 1 ? "a requisition" : `${reqs.length} requisitions`}`, docs: reqs.map(([rid, no]) => ({ label: no ?? `#${rid}`, to: `/purchase/requisitions?open=${rid}` })) }
      : { key: "req", title: "Requisition", state: "skipped", detail: "Ordered directly" },
    po.rfq_id
      ? { key: "rfq", title: "Quotation", state: "done", detail: "Awarded from a quotation round", docs: [{ label: po.rfq_no ?? `RFQ #${po.rfq_id}`, to: `/purchase/rfqs?open=${po.rfq_id}` }] }
      : { key: "rfq", title: "Quotation", state: "skipped", detail: "No quotation round" },
    order, goods, bill, pay,
  ];
}

// ── Revisions and amendments ──────────────────────────────────────────────────────────────────

interface Revision { id: number; revision: number; reason: string; total_before: number; total_after: number; created_at: string; created_by_name: string | null; snapshot: { lines: { label: string; uom: string; qty: number; rate: number; discount_pct: number }[] } }

/** Each amendment's "before" picture: who, why, the total change and the lines as they were. */
function Revisions({ poId }: { poId: number }) {
  const { data } = useFetch<{ revisions: Revision[] }>(`/purchase-orders/${poId}/revisions`);
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <ol className="space-y-3">
      {data.revisions.map((r) => (
        <li key={r.id} className="rounded border px-3 py-2 text-sm">
          <p className="flex flex-wrap items-baseline justify-between gap-2"><strong>Revision {r.revision} → {r.revision + 1}</strong><span className="text-xs text-muted-foreground">{formatDate(r.created_at)}{r.created_by_name ? ` · ${r.created_by_name}` : ""}</span></p>
          <p>{r.reason}</p>
          <p className="text-xs text-muted-foreground">Total {inr(r.total_before)} → {inr(r.total_after)}</p>
          <details className="mt-1 text-xs"><summary className="cursor-pointer text-primary">The order as it was</summary>
            <ul className="mt-1 list-disc pl-4">{r.snapshot.lines.map((l, i) => <li key={i}>{l.label}: {qty(l.qty, l.uom)} @ {inr(l.rate)}{l.discount_pct ? ` less ${l.discount_pct}%` : ""}</li>)}</ul>
          </details>
        </li>
      ))}
    </ol>
  );
}

interface ALine { id?: number; variant_id: number | null; label?: string; uom?: string; qty: string; rate: string; discount_pct: string; tax_rate: string; received: number; lockedTerms?: boolean }

/** Amend a placed PO: quantity not below what arrived, a received line's terms stay locked (D-42: split unreceived to change terms). */
function AmendDialog({ po, onClose, onDone }: { po: PoDetail; onClose: () => void; onDone: () => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [eta, setEta] = useState(po.expected_date);
  const [freight, setFreight] = useState(String(po.freight || ""));
  const [paymentMode, setPaymentMode] = useState<PoPaymentMode>(po.payment_mode ?? "credit");
  const [creditDays, setCreditDays] = useState(po.credit_days != null ? String(po.credit_days) : "");
  const [advancePct, setAdvancePct] = useState(po.advance_pct != null ? String(po.advance_pct) : "");
  const [paymentTerms, setPaymentTerms] = useState(po.payment_terms ?? "");
  const [lines, setLines] = useState<ALine[]>(po.lines.map((l) => ({
    id: l.id, variant_id: l.variant_id, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, uom: l.uom,
    qty: String(l.qty), rate: String(l.rate), discount_pct: l.discount_pct ? String(l.discount_pct) : "", tax_rate: String(l.tax_rate),
    received: l.received_qty, lockedTerms: l.received_qty > 0 || l.rejected_qty > 0,
  })));
  const sub = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100), 0);
  const tax = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100) * Number(l.tax_rate || 0) / 100, 0);
  const total = sub + tax + Number(freight || 0);
  const above = po.approval_limit > 0 && total > po.approval_limit && total > (po.approved_total ?? 0);
  const splitUnreceived = (idx: number) => {
    const src = lines[idx];
    if (!src || !src.lockedTerms) return;
    const rem = Math.round((Number(src.qty || 0) - src.received) * 1000) / 1000;
    if (rem <= 0) return;
    const next = [...lines];
    next[idx] = { ...src, qty: String(src.received) };
    next.splice(idx + 1, 0, {
      variant_id: src.variant_id, label: src.label, uom: src.uom,
      qty: String(rem), rate: src.rate, discount_pct: src.discount_pct, tax_rate: src.tax_rate,
      received: 0, lockedTerms: false,
    });
    setLines(next);
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Amend ${po.po_no}`} confirmSubmit={{ title: (`Amend ${po.po_no}`) + "?", body: "A new revision will change the supplier's placed order and preserve its previous version.", confirmLabel: "Save amendment" }} size="xl" submitLabel="Save amendment" onFieldErrors={setErrors}
      description={`This becomes revision ${po.revision + 1}. The order as it is now is kept in the history.`}
      footerNote={above ? <span className="text-warning">Above the approval limit and above the approved total, so it will wait for approval.</span> : undefined}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          reason, expected_date: eta, freight: freight || 0, version: po.version,
          payment_mode: paymentMode,
          credit_days: paymentMode === "on_delivery" ? 0 : (creditDays !== "" ? Number(creditDays) : undefined),
          advance_pct: paymentMode === "advance" && advancePct !== "" ? Number(advancePct) : undefined,
          payment_terms: paymentTerms.trim() || null,
          lines: lines.filter((l) => l.variant_id).map((l) => ({ id: l.id, variant_id: l.variant_id, qty: l.qty, rate: l.rate, discount_pct: l.discount_pct || 0, tax_rate: l.tax_rate || 0 })),
        };
        const r = await api.post(`/purchase-orders/${po.id}/amend`, body, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Field label="Why is it changing?" required error={errors.reason} className="sm:col-span-2"><Textarea rows={2} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Supplier revised the rate / we need more" /></Field>
        <Field label="Expected date" error={errors.expected_date}><DateInput value={eta} onChange={setEta} presets={["today", "+7", "+30"]} /></Field>
        <Field label="Freight ₹"><MoneyInput value={freight} onChange={setFreight} /></Field>
      </div>
      <div className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-4">
        <Field label="Payment mode" className="sm:col-span-2">
          <SegmentedControl
            size="sm"
            ariaLabel="Payment mode"
            value={paymentMode}
            onChange={(v) => setPaymentMode(v as PoPaymentMode)}
            options={[
              { value: "credit", label: "Credit" },
              { value: "advance", label: "Advance" },
              { value: "on_delivery", label: "On delivery" },
            ]}
          />
        </Field>
        {paymentMode !== "on_delivery" && (
          <Field label="Credit days" error={errors.credit_days}>
            <NumberStepper uom="days" min={0} max={365} value={creditDays} onChange={setCreditDays} />
          </Field>
        )}
        {paymentMode === "advance" && (
          <Field label="Advance %" error={errors.advance_pct}>
            <PercentInput max={100} value={advancePct} onChange={setAdvancePct} />
          </Field>
        )}
        <Field label="Payment terms" className={paymentMode === "on_delivery" ? "sm:col-span-3" : paymentMode === "credit" ? "sm:col-span-2" : ""}>
          <Input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="Leave blank to auto-generate" />
        </Field>
      </div>
      <LineEditor<ALine> lines={lines} onChange={setLines} blank={() => ({ variant_id: null, qty: "", rate: "", discount_pct: "", tax_rate: "5", received: 0 })} addLabel="Add item"
        columns={[
          { label: "Item", render: (l, u, i) => (l.id ? (
            <div className="py-1.5 text-sm">
              <span>{l.label}</span>
              {l.lockedTerms && (
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <span>{qty(l.received, l.uom)} received · rate/GST locked</span>
                  {Number(l.qty || 0) > l.received + 0.0005 && (
                    <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => splitUnreceived(i)}>
                      Split unreceived ({qty(Math.round((Number(l.qty || 0) - l.received) * 1000) / 1000, l.uom)})
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : <VariantPicker value={l.variant_id} selectedLabel={l.label} onChange={(v) => u({ variant_id: v?.id ?? null, label: v?.label, uom: v?.uom, tax_rate: v?.tax_rate != null ? String(v.tax_rate) : l.tax_rate })} />) },
          { label: "Qty", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={l.received} value={l.qty} onChange={(v) => u({ qty: v })} /> },
          { label: "Rate ₹", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <MoneyInput className="h-9" value={l.rate} disabled={l.lockedTerms} onChange={(v) => u({ rate: v })} /> },
          { label: "Disc %", width: "w-24 min-w-[6rem]", align: "right", render: (l, u) => <PercentInput value={l.discount_pct} disabled={l.lockedTerms} onChange={(v) => u({ discount_pct: v })} /> },
          { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (l, u) => <NativeSelect value={String(l.tax_rate ?? "")} disabled={l.lockedTerms} onChange={(v) => u({ tax_rate: v })} options={["0", "5", "12", "18"].map((g) => ({ value: g, label: `${g}%` }))} /> },
          { label: "Amount", width: "w-28 min-w-[7rem]", align: "right", render: (l) => <span className="whitespace-nowrap tabular-nums">{inr(Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100))}</span> },
        ]}
        footer={<p className="text-sm">Was {inr(po.total)} · now <strong>{inr(total)}</strong></p>} />
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
    </FormDialog>
  );
}

function RecordAdvanceDialog({ po, onClose, onDone }: { po: PoDetail; onClose: () => void; onDone: () => void }) {
  const alreadyPaid = po.payment?.paid_total ?? po.payment?.advance_paid ?? 0;
  const advAlreadyPaid = po.payment?.advance_paid ?? 0;
  const advanceReq = po.payment?.advance_required ?? 0;
  const ceiling = po.payment?.payable_ceiling ?? po.total;
  const remainingMax = Math.max(0.01, Math.round((po.payment?.remaining_payable ?? (ceiling - alreadyPaid)) * 100) / 100);
  const initialPurpose = defaultPoPaymentPurpose(po);
  const suggested =
    initialPurpose === "advance" && advanceReq > advAlreadyPaid
      ? Math.min(remainingMax, Math.round((advanceReq - advAlreadyPaid) * 100) / 100)
      : "";
  const [purpose, setPurpose] = useState<PoPaymentPurpose>(initialPurpose);
  const [amount, setAmount] = useState(suggested ? String(suggested) : "");
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState<"cash" | "upi" | "bank" | "cheque" | "card">("bank");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Record payment for ${po.po_no}`} confirmSubmit={{ title: (`Record payment for ${po.po_no}`) + "?", body: "The entered payment will be recorded against this supplier purchase order.", confirmLabel: "Record payment" }}
      description={`PO total ${inr(po.total)}${alreadyPaid > 0 ? ` · ${inr(alreadyPaid)} already paid` : ""}`}
      size="sm"
      submitLabel="Record payment"
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/purchase-orders/${po.id}/advance`,
          {
            amount: Number(amount),
            method,
            purpose,
            date,
            reference: reference.trim() || null,
            notes: notes.trim() || null,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <div className="mb-3">
        <Field label="Payment for" required error={errors.purpose}>
          <SegmentedControl size="sm" ariaLabel="Payment for" value={purpose} onChange={(v) => setPurpose(v as PoPaymentPurpose)} options={PO_PAYMENT_PURPOSES} />
        </Field>
      </div>
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label="Amount ₹"
            required
            error={errors.amount}
            hint={advanceReq > 0 ? `Advance term: ${inr(advanceReq)} (max ${inr(remainingMax)})` : `Remaining PO amount: ${inr(remainingMax)}`}
          >
            <MoneyInput min={0.01} max={remainingMax} value={amount} onChange={setAmount} />
          </Field>
          <Field label="Date" required error={errors.date}>
            <DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} />
          </Field>
        </div>
        <Field label="Method" required error={errors.method}>
          <ChoiceChips
            value={method}
            onChange={(v) => setMethod(v as typeof method)}
            options={[
              { value: "cash", label: "Cash" },
              { value: "upi", label: "UPI" },
              { value: "bank", label: "Bank" },
              { value: "cheque", label: "Cheque" },
              { value: "card", label: "Card" },
            ]}
          />
        </Field>
        <Field label={method === "cheque" ? "Cheque number" : "Reference"} required={["upi", "bank", "cheque"].includes(method)} error={errors.reference}>
          <Input className="max-w-xs" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={["upi", "bank", "cheque"].includes(method) ? "UTR / cheque / bank ref" : "Optional"} />
        </Field>
        <Field label="Notes" error={errors.notes}>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </FormDialog>
  );
}
