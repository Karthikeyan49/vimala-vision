import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Ban, CalendarClock, CalendarDays, Eraser, FilePlus2, HandCoins, Hammer, IndianRupee, Paperclip, Pencil, Percent, Printer, Receipt, ReceiptText, RotateCcw, Truck, UserRound, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { Screen } from "@/components/erp/Screen";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { DateFilter } from "@/components/raymond/DateFilter";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";
import { EXPORTS } from "@/lib/exportColumns";
import { addDaysIso, formatDate, formatQty, humanise, inr, todayIso } from "@/lib/format";
import { modeWord } from "@/pages/accounts/words";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CountsSummary, FileRow } from "@/types/common";

interface InvRow {
  id: number;
  invoice_no: string;
  doc_type: string;
  party_name: string | null;
  source_type: string;
  source_no: string | null;
  so_no: string | null;
  invoice_date: string;
  due_date: string | null;
  total: number;
  paid: number;
  due: number;
  status: string;
}

interface BillRow {
  id: number;
  bill_no: string;
  bill_type?: string;
  supplier_name: string;
  po_no: string | null;
  grn_no: string | null;
  bill_date: string;
  due_date: string | null;
  credit_days?: number | null;
  due_in_days?: number | null;
  taxable: number;
  tax_amount: number;
  freight: number;
  total: number;
  paid: number;
  due: number;
  status: string;
  remarks: string | null;
}

interface InvoiceDetail {
  id: number;
  invoice_no: string;
  doc_type: string;
  party_id: number | null;
  party_name: string | null;
  party_gstin: string | null;
  source_type: string;
  so_no: string | null;
  pos_bill?: { id: number; bill_no: string } | null;
  invoice_date: string;
  due_date: string | null;
  taxable: number;
  tax_amount: number;
  total: number;
  paid: number;
  status: string;
  remarks: string | null;
  lines: { variant_sku: string; item_name: string; size: string | null; uom: string; qty: number; rate: number; tax_rate: number }[];
  payments: { id: number; payment_no: string; payment_date: string; method: string; amount: number; status: string }[];
  settlements: { id: number; source_type: string; source_no: string | null; amount: number; status: string; note: string | null }[];
}

interface BillDetail extends BillRow {
  supplier_id: number;
  po_id: number | null;
  grn_id: number | null;
  receipt_matches?: { grn_id: number; grn_line_id: number; grn_no: string; variant_sku: string; qty: number; taxable: number; tax_amount: number }[];
  itc_eligible: boolean;
  tds_rate: number | null;
  tds_section: string | null;
  receipts: { receipt_id: number; wo_id?: number; receipt_no: string; wo_no: string; pcs: number; rate: number; amount: number }[];
  adjustments?: { adjustment_id: number; wo_id: number; wo_no: string; variant_id: number; size: string | null; variant_sku: string; rework_event_id: number; event: string; event_date: string; pcs: number; rate: number; amount: number }[];
  payments: { id: number; payment_no: string; payment_date: string; method: string; amount: number; status: string }[];
  settlements: { id: number; source_type: string; amount: number; status: string; note: string | null; historical_tds_unknown?: boolean }[];
}

interface PendingJobWorkReceipt {
  receipt_id: number;
  receipt_no: string;
  received_date: string;
  pcs: number;
  wo_id: number;
  wo_no: string;
  rate: number | null;
  amount: number;
  item_name: string;
  unit_name: string;
}

interface PendingJobWorkAdjustment {
  adjustment_id: number;
  wo_id: number;
  wo_no: string;
  variant_id: number;
  size: string | null;
  variant_sku: string;
  rework_event_id: number;
  event: string;
  event_date: string;
  work_status?: string;
  note: string | null;
  pcs: number;
  rate: number | null;
  amount: number;
  item_name: string;
  unit_name: string;
}

const STATUS_TABS = [{ value: "", label: "All" }, { value: "unpaid", label: "Unpaid" }, { value: "part_paid", label: "Part paid" }, { value: "paid", label: "Paid" }, { value: "cancelled", label: "Cancelled" }];
const withCount = (label: string, n: number | undefined) => (n === undefined ? label : `${label} (${n})`);

/** AC-01 Invoices & Supplier Bills — sales invoices auto-created from completed sales; supplier & job-work bills matched against receipts. */
export default function Invoices() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "sales";
  const setTab = (t: string) => {
    const p = new URLSearchParams(params);
    if (t === "sales") p.delete("tab");
    else p.set("tab", t);
    p.delete("page");
    setParams(p, { replace: true });
  };

  const invTabParam = tab === "credit_notes" ? "credit_notes" : tab === "debit_notes" ? "debit_notes" : "sales";
  const invoices = useServerList<InvRow, CountsSummary>(listFetcher("/invoices", { tab: invTabParam }), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "from", "to"],
    tabKeys: ["status"],
  });
  const bills = useServerList<BillRow, CountsSummary>(listFetcher("/supplier-bills"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "from", "to"],
    tabKeys: ["status"],
  });

  const navigate = useNavigate();
  const [cancel, setCancel] = useState<BillRow | null>(null);
  const [writeOffInv, setWriteOffInv] = useState<{ id: number; invoice_no: string; due: number } | null>(null);
  useOpenRedirect((id) => (tab === "bills" ? `/accounts/invoices/bills/${id}` : `/accounts/invoices/${id}`));

  const counts = (tab === "bills" ? bills.summary?.counts : invoices.summary?.counts) ?? {};

  /** What is still open, and by when: under the amount paid so far. */
  const open = (r: { due: number; paid: number; due_date: string | null; status: string }) => {
    const late = r.due > 0 && !!r.due_date && r.due_date < todayIso() && r.status !== "cancelled";
    return r.due > 0 ? (
      <>
        <span className="font-semibold">{inr(r.due)}</span>
        {r.due_date && <small className={cn("block text-xs", late ? "font-medium text-destructive" : "text-muted-foreground")}>{late ? "Was due" : "Due"} {formatDate(r.due_date)}</small>}
      </>
    ) : <span className="text-muted-foreground">—</span>;
  };
  const twoLines = (first: ReactNode, second: ReactNode) => <div data-list-cell=""><p><strong>{first}</strong><small>{second}</small></p></div>;

  const invCols: Column<InvRow>[] = [
    { key: "no", label: "Document", sortKey: "no", render: (r) => twoLines(r.invoice_no, [r.so_no, r.source_no].filter(Boolean).join(" · ") || humanise(r.source_type)) },
    { key: "party", label: "Customer", sortKey: "party", render: (r) => <span className="font-medium">{r.party_name ?? "—"}</span> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.invoice_date) },
    { key: "amount", label: "Amount", sortKey: "total", align: "right", render: (r) => <span className="font-semibold">{inr(r.total)}</span> },
    { key: "paid", label: tab === "credit_notes" ? "Used" : "Received", align: "right", render: (r) => inr(r.paid) },
    { key: "due", label: tab === "credit_notes" ? "Not used yet" : "To collect", sortKey: "due", align: "right", render: open },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const billCols: Column<BillRow>[] = [
    { key: "no", label: "Bill", sortKey: "no", render: (r) => twoLines(r.bill_no, [r.po_no, r.grn_no].filter(Boolean).join(" · ") || (r.bill_type === "job_work" ? "Job-work receipts" : r.bill_type && r.bill_type !== "goods" ? humanise(r.bill_type) : "No order linked")) },
    { key: "party", label: "Supplier", sortKey: "party", render: (r) => <><span className="font-medium">{r.supplier_name}</span>{r.bill_type === "job_work" && <small className="block text-xs text-muted-foreground">Job worker</small>}</> },
    { key: "date", label: "Bill date", sortKey: "date", render: (r) => formatDate(r.bill_date) },
    { key: "amount", label: "Amount", sortKey: "total", align: "right", render: (r) => <span className="font-semibold">{inr(r.total)}</span> },
    { key: "paid", label: "Paid", align: "right", render: (r) => inr(r.paid) },
    { key: "due", label: "To pay", sortKey: "due", align: "right", render: open },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const shown = tab === "bills" ? bills : invoices;
  const typeAndDates = (
    <>
      <NativeSelect aria-label="Type" value={tab} onChange={setTab} options={[
        { value: "sales", label: withCount("Sales invoices", counts.sales) },
        { value: "bills", label: withCount("Supplier bills", counts.bills) },
        { value: "credit_notes", label: withCount("Credit notes", counts.credit_notes) },
        { value: "debit_notes", label: withCount("Debit notes", counts.debit_notes) },
      ]} />
      <DateFilter label="From" value={shown.filters.from} onChange={(v) => shown.setFilter("from", v)} />
      <DateFilter label="To" value={shown.filters.to} onChange={(v) => shown.setFilter("to", v)} />
    </>
  );

  const printInvoiceOrNote = (r: { id: number; invoice_no: string; doc_type: string; source_type?: string }) => {
    if (r.source_type !== "sales_return" && (r.doc_type === "credit_note" || r.doc_type === "debit_note")) {
      openPrintPreview(`/print/notes/${r.id}`, r.invoice_no);
    } else {
      openPrintPreview(`/print/invoices/${r.id}`, r.invoice_no);
    }
  };

  return (
    <Screen
      code="AC-01"
      title="Invoices & Supplier Bills"
      description="Sales invoices auto-created from completed sales; supplier & job-work bills matched against receipts."
      actions={
        <>
          <ListExport spec={tab === "bills" ? EXPORTS.bills : EXPORTS.invoices} list={tab === "bills" ? (bills as never) : (invoices as never)} />
          {can("accounts.manage") && (
            <>
              <Button variant="outline" onClick={() => navigate("/accounts/invoices/bills/job-work/new")}>
                <Hammer className="h-4 w-4" /> Bill from job work
              </Button>
              <Button onClick={() => navigate("/accounts/invoices/bills/new")}>
                <FilePlus2 className="h-4 w-4" /> Record supplier bill
              </Button>
            </>
          )}
        </>
      }
    >
      <div>
        <ListTabs ariaLabel="Status" value={shown.filters.status ?? ""} onValueChange={(v) => shown.setFilter("status", v)} tabs={STATUS_TABS.filter((t) => t.value !== "cancelled" || tab === "bills")} />
        {tab === "bills" ? (
          <ListShell
            list={bills}
            columns={billCols}
            searchPlaceholder="Bill, supplier, PO or GRN…" rowLabel={(r) => r.bill_no}
            itemLabel="bills"
            rowHref={(r) => `/accounts/invoices/bills/${r.id}`}
            mainFilter={typeAndDates}
            rowActions={(r) =>
              can("accounts.manage") && r.status !== "cancelled" ? (
                <>
                  <DropdownMenuItem onSelect={() => setCancel(r)}>
                    <Ban className="h-4 w-4" /> Cancel bill
                  </DropdownMenuItem>
                  <label className="relative flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent">
                    <Paperclip className="h-4 w-4" /> Attach bill copy
                    <input
                      type="file"
                      className="hidden"
                      accept=".pdf,image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          await filesApi.upload({ entityType: "supplier_bill", entityId: r.id, kind: "voucher", file: f });
                          toast.success("Attached");
                        } catch (err) {
                          toast.error(errorMessage(err));
                        }
                      }}
                    />
                  </label>
                </>
              ) : null
            }
          />
        ) : (
          <ListShell
            list={invoices}
            columns={invCols}
            searchPlaceholder="Document, customer or order…" rowLabel={(r) => r.invoice_no}
            itemLabel="documents"
            rowHref={(r) => `/accounts/invoices/${r.id}`}
            mainFilter={typeAndDates}
            rowActions={(r) => (
              <>
                <DropdownMenuItem onSelect={() => printInvoiceOrNote(r)}>
                  <Printer className="h-4 w-4" /> View / PDF
                </DropdownMenuItem>
                {can("accounts.manage") && r.status !== "cancelled" && (
                  <DropdownMenuItem onSelect={() => navigate(`/accounts/invoices/${r.id}/edit`)}>
                    <Pencil className="h-4 w-4" /> Edit notes
                  </DropdownMenuItem>
                )}
                {can("accounts.manage") && (r.doc_type === "sales" || r.doc_type === "debit_note") && r.due > 0 && (
                  <DropdownMenuItem onSelect={() => setWriteOffInv({ id: r.id, invoice_no: r.invoice_no, due: r.due })}>
                    <Eraser className="h-4 w-4" /> Write off balance
                  </DropdownMenuItem>
                )}
              </>
            )}
          />
        )}
      </div>
      <Checks
        items={[
          "One sale creates one invoice even after retry.",
          "Warn on duplicate supplier invoice no + party.",
          "Each job-work receipt or rework adjustment can be billed on at most one supplier bill.",
          "Correct posted sales by return / credit note, not manual deletion.",
        ]}
      />
      {cancel && (
        <ReasonDialog
          title={`Cancel bill ${cancel.bill_no}`}
          submit="Cancel bill"
          onClose={() => setCancel(null)}
          onSubmit={async (reason) => {
            const r = await api.post(`/supplier-bills/${cancel.id}/cancel`, { reason });
            bills.reload();
            return r;
          }}
        />
      )}
      {writeOffInv && (
        <WriteOffDialog
          inv={writeOffInv}
          onClose={() => setWriteOffInv(null)}
          onDone={() => {
            setWriteOffInv(null);
            invoices.reload();
          }}
        />
      )}
    </Screen>
  );
}

export function DocumentDrawer({
  id,
  isBill,
  onClose,
  onPrint,
  onWriteOff,
  onCancelBill,
  onUpdated,
}: {
  id: number | null;
  isBill: boolean;
  onClose: () => void;
  onPrint?: (r: { id: number; invoice_no: string; doc_type: string }) => void;
  onWriteOff?: (r: { id: number; invoice_no: string; due: number }) => void;
  onCancelBill?: (r: BillRow) => void;
  onUpdated?: () => void;
}) {
  const { can } = useAuth();
  const [inv, setInv] = useState<InvoiceDetail | null>(null);
  const [bill, setBill] = useState<BillDetail | null>(null);
  const [attachments, setAttachments] = useState<FileRow[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writeOffTarget, setWriteOffTarget] = useState<{ id: number; invoice_no: string; due: number } | null>(null);
  const [reverseTarget, setReverseTarget] = useState<{ id: number; kind: string; ref: string; amount: number } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<BillRow | null>(null);
  const [disputeAmount, setDisputeAmount] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState("");

  const loadDoc = useCallback((docId: number, billMode: boolean) => {
    setLoading(true);
    setError(null);
    if (billMode) {
      api
        .get<BillDetail>(`/supplier-bills/${docId}`)
        .then((r) => setBill(r.data))
        .catch((e) => setError(errorMessage(e)))
        .finally(() => setLoading(false));
    } else {
      api
        .get<InvoiceDetail>(`/invoices/${docId}`)
        .then((r) => setInv(r.data))
        .catch((e) => setError(errorMessage(e)))
        .finally(() => setLoading(false));
    }
  }, []);

  useEffect(() => {
    if (!id) {
      setInv(null);
      setBill(null);
      return;
    }
    loadDoc(id, isBill);
  }, [id, isBill, loadDoc]);

  useEffect(() => {
    if (!id || !isBill) return;
    let current = true;
    filesApi.list("supplier_bill", id).then((rows) => { if (current) { setAttachments(rows); setAttachmentError(null); } })
      .catch((e) => { if (current) { setAttachments([]); setAttachmentError(errorMessage(e)); } });
    return () => { current = false; };
  }, [id, isBill]);

  const handlePrint = (r: InvoiceDetail) => {
    if (onPrint) {
      onPrint(r);
      return;
    }
    if (r.source_type !== "sales_return" && (r.doc_type === "credit_note" || r.doc_type === "debit_note")) {
      openPrintPreview(`/print/notes/${r.id}`, r.invoice_no);
    } else {
      openPrintPreview(`/print/invoices/${r.id}`, r.invoice_no);
    }
  };

  const invDue = inv ? Math.max(0, Math.round((inv.total - inv.paid) * 100) / 100) : 0;
  const billParty = bill && can("purchase.view") ? <Link className="text-primary hover:underline" to={`/purchase/vendors/${bill.supplier_id}`}>{bill.supplier_name}</Link> : bill?.supplier_name;
  const late = (due: number, on: string | null) => due > 0 && !!on && on < todayIso();
  const dueText = (on: string | null, isLate: boolean) => (on ? `${isLate ? "It was due on" : "Due on"} ${formatDate(on)}.` : "No due date.");

  // The one thing this document waits for, with its button.
  let step: NextStep | null = null;
  let stepButton: ReactNode = null;
  if (isBill && bill) {
    if (bill.status === "cancelled") step = { title: "Bill cancelled", detail: "Nothing more to do.", action: null, done: true };
    else if (bill.due > 0) {
      step = { title: `Pay ${bill.supplier_name} ${inr(bill.due)}`, detail: dueText(bill.due_date, late(bill.due, bill.due_date)), action: "pay" };
      if (can("payments.record")) stepButton = <Button asChild><Link to="/accounts/payments/new?direction=out" state={{ party: { id: bill.supplier_id, name: bill.supplier_name }, docId: bill.id }}>Pay supplier</Link></Button>;
    } else step = { title: "This bill is settled", detail: "Nothing is left to pay.", action: null, done: true };
  } else if (inv && (inv.doc_type === "sales" || inv.doc_type === "debit_note")) {
    if (inv.status === "cancelled") step = { title: "Invoice cancelled", detail: "Nothing more to do.", action: null, done: true };
    else if (invDue > 0) {
      step = { title: `Collect ${inr(invDue)}${inv.party_name ? ` from ${inv.party_name}` : ""}`, detail: dueText(inv.due_date, late(invDue, inv.due_date)), action: "collect" };
      if (can("payments.record") && inv.party_id) stepButton = <Button asChild><Link to="/accounts/payments/new?direction=in" state={{ party: { id: inv.party_id, name: inv.party_name }, docId: inv.id }}>Receive payment</Link></Button>;
    } else step = { title: "This invoice is paid", detail: "Nothing is left to collect.", action: null, done: true };
  }
  const note = !!inv && inv.doc_type === "credit_note";

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loading}
      error={error}
      title={
        isBill
          ? bill
            ? bill.bill_no
            : "Supplier bill"
          : inv
            ? inv.invoice_no
            : "Invoice"
      }
      subtitle={
        isBill
          ? bill
            ? bill.supplier_name
            : undefined
          : inv
            ? inv.party_name ?? "Walk-in customer"
            : undefined
      }
      badge={isBill ? bill && <StatusBadge value={bill.status} /> : inv && <StatusBadge value={inv.status} />}
      icon={isBill ? Receipt : ReceiptText}
      eyebrow={isBill ? (bill?.bill_type === "job_work" ? "Job-work bill" : "Supplier bill") : inv ? (inv.doc_type === "sales" ? "Sales invoice" : humanise(inv.doc_type)) : undefined}
      facts={isBill
        ? bill ? [
            { icon: CalendarDays, label: "Bill date", value: formatDate(bill.bill_date) },
            { icon: CalendarClock, label: "Due", value: bill.due_date ? <span className={late(bill.due, bill.due_date) ? "font-semibold text-destructive" : ""}>{formatDate(bill.due_date)}</span> : "No due date" },
          ] : undefined
        : inv ? [
            { icon: CalendarDays, label: "Date", value: formatDate(inv.invoice_date) },
            ...(inv.due_date ? [{ icon: CalendarClock, label: "Due", value: <span className={late(invDue, inv.due_date) ? "font-semibold text-destructive" : ""}>{formatDate(inv.due_date)}</span> }] : []),
            ...(inv.party_gstin ? [{ icon: UserRound, label: "GSTIN", value: inv.party_gstin }] : []),
          ] : undefined}
      figures={isBill
        ? bill ? [
            { label: "Bill total", value: inr(bill.total), sub: bill.freight > 0 ? `${inr(bill.freight)} freight inside` : "with GST", icon: IndianRupee },
            { label: "GST", value: inr(bill.tax_amount), sub: bill.itc_eligible ? "Input credit allowed" : "No input credit", icon: Percent },
            { label: "Paid", value: inr(bill.paid), sub: "payments and debit notes", icon: HandCoins },
            { label: "To pay", value: inr(bill.due), sub: bill.due > 0 ? dueText(bill.due_date, late(bill.due, bill.due_date)) : "nothing left", icon: Wallet, tone: bill.due > 0 ? "warn" : "default" },
          ] : undefined
        : inv ? [
            { label: "Total", value: inr(inv.total), sub: "with GST", icon: IndianRupee },
            { label: "GST", value: inr(inv.tax_amount), sub: `on ${inr(inv.taxable)}`, icon: Percent },
            { label: note ? "Used" : "Received", value: inr(inv.paid), sub: note ? "set against invoices" : "payments and credit notes", icon: HandCoins },
            { label: note ? "Not used yet" : "To collect", value: inr(invDue), sub: invDue > 0 ? (note ? "still open" : dueText(inv.due_date, late(invDue, inv.due_date))) : "nothing left", icon: Wallet, tone: invDue > 0 && !note ? "warn" : "default" },
          ] : undefined}
      next={step ? <NextStepBanner step={step} action={stepButton} /> : undefined}
      side={isBill
        ? bill ? <>
            <Panel title="Details">
              <Facts cols={2} items={[
                ["Supplier", billParty],
                ["Credit days", bill.credit_days !== null && bill.credit_days !== undefined ? `${bill.credit_days} days` : null],
                ["Before GST", inr(bill.taxable)],
                ["Order", bill.po_id && can("purchase.view") ? <Link className="text-primary hover:underline" to={`/purchase/orders/${bill.po_id}`}>{bill.po_no}</Link> : bill.po_no],
                ["Goods receipt", bill.grn_id && can("purchase.view") ? <Link className="text-primary hover:underline" to={`/purchase/receipts/${bill.grn_id}`}>{bill.grn_no}</Link> : bill.grn_no],
                ["TDS", bill.tds_rate ? `${bill.tds_rate}%${bill.tds_section ? ` · ${bill.tds_section}` : ""}` : null],
              ]} />
            </Panel>
            {bill.remarks && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{bill.remarks}</p></Panel>}
          </> : undefined
        : inv ? <>
            <Panel title="Details">
              <Facts cols={2} items={[
                [inv.doc_type === "sales" ? "Customer" : "Party", inv.party_id && inv.party_name ? <Link to={`/accounts/statements/${inv.party_id}`} className="font-medium text-primary hover:underline">{inv.party_name}</Link> : inv.party_name],
                ["GSTIN", inv.party_gstin || "Unregistered"],
                ["Sales order", inv.so_no],
                ["Counter bill", inv.pos_bill?.bill_no],
              ]} />
            </Panel>
            {inv.remarks && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{inv.remarks}</p></Panel>}
          </> : undefined}
      actions={
        isBill && bill ? (
          <>
            {can("purchase.manage") && bill.status !== "cancelled" && <Button size="sm" variant="outline" onClick={() => { setDisputeReason(""); setDisputeAmount(""); }}>Dispute bill</Button>}
            {can("purchase.view") && (bill.grn_id || bill.po_id) && <Button size="sm" variant="outline" asChild><Link to={bill.grn_id ? `/purchase/receipts/${bill.grn_id}` : `/purchase/orders/${bill.po_id}`}>Open source</Link></Button>}
            {can("accounts.manage") && bill.status !== "cancelled" && bill.paid === 0 && (
              <Button size="sm" variant="destructive" onClick={() => (onCancelBill ? onCancelBill(bill) : setCancelTarget(bill))}>
                <Ban className="mr-1.5 h-3.5 w-3.5" /> Cancel bill
              </Button>
            )}
          </>
        ) : inv ? (
          <>
            {can("accounts.manage") && (inv.status !== "cancelled" ? <Button size="sm" variant="outline" asChild><Link to={`/accounts/invoices/${inv.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button> : <Button size="sm" variant="outline" disabled title="Cancelled invoices are retained as evidence. Use a new document."><Pencil className="h-4 w-4" /> Edit</Button>)}
            <Button size="sm" variant="outline" onClick={() => handlePrint(inv)}>
              <Printer className="mr-1.5 h-3.5 w-3.5" /> View / PDF
            </Button>
            {inv.pos_bill && <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/pos-bills/${inv.pos_bill?.id}`, inv.pos_bill?.bill_no)}>Original POS bill</Button>}
            {can("accounts.manage") && (inv.doc_type === "sales" || inv.doc_type === "debit_note") && invDue > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  onWriteOff
                    ? onWriteOff({ id: inv.id, invoice_no: inv.invoice_no, due: invDue })
                    : setWriteOffTarget({ id: inv.id, invoice_no: inv.invoice_no, due: invDue })
                }
              >
                <Eraser className="mr-1.5 h-3.5 w-3.5" /> Write off ({inr(invDue)})
              </Button>
            )}
          </>
        ) : null
      }
    >
      {isBill && bill && (
        <>
          {bill.receipts.length > 0 && (
            <DrawerSection title={`Job-Work Receipts Billed (${bill.receipts.length})`}>
              <MiniTable
                rows={bill.receipts}
                columns={[
                  { label: "Receipt No", render: (r) => <span className="font-mono text-xs font-semibold">{r.receipt_no}</span> },
                  {
                    label: "Work Card",
                    render: (r) =>
                      r.wo_id ? (
                        <Link className="font-mono text-xs text-primary hover:underline" to={`/production/work-orders/${r.wo_id}`}>{r.wo_no}</Link>
                      ) : (
                        <span className="font-mono text-xs">{r.wo_no}</span>
                      ),
                  },
                  { label: "Good Pcs", align: "right", render: (r) => r.pcs },
                  { label: "Job Rate (₹)", align: "right", render: (r) => inr(r.rate) },
                  { label: "Amount (₹)", align: "right", render: (r) => inr(r.amount) },
                ]}
              />
            </DrawerSection>
          )}
          {!!bill.adjustments?.length && (
            <DrawerSection title={`Rework Adjustments (${bill.adjustments.length})`}>
              <MiniTable
                rows={bill.adjustments}
                columns={[
                  { label: "Date", render: (a) => formatDate(a.event_date) },
                  {
                    label: "Work Card",
                    render: (a) => (
                      <Link className="font-mono text-xs text-primary hover:underline" to={`/production/work-orders/${a.wo_id}`}>{a.wo_no}</Link>
                    ),
                  },
                  { label: "Size", render: (a) => a.size ?? a.variant_sku },
                  { label: "Event", render: (a) => <StatusBadge value={a.event} label={humanise(a.event)} /> },
                  {
                    label: "Pieces",
                    align: "right",
                    render: (a) => (
                      <span className={a.pcs < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                        {a.pcs > 0 ? `+${formatQty(a.pcs)}` : formatQty(a.pcs)}
                      </span>
                    ),
                  },
                  { label: "Job Rate (₹)", align: "right", render: (a) => inr(a.rate) },
                  {
                    label: "Amount (₹)",
                    align: "right",
                    render: (a) => (
                      <span className={a.amount < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                        {a.amount > 0 ? `+${inr(a.amount)}` : inr(a.amount)}
                      </span>
                    ),
                  },
                ]}
              />
            </DrawerSection>
          )}
          <DrawerSection title="Files" aside>
            {attachmentError && <p role="alert" className="text-sm text-destructive">{attachmentError}</p>}
            <MiniTable rows={attachments} empty="No files attached." columns={[
              { label: "File", render: (f) => f.original_name },
              { label: "Open", render: (f) => <Button size="sm" variant="outline" onClick={async () => {
                try {
                  const url = URL.createObjectURL(await filesApi.blob(f.id));
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = f.original_name;
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
                } catch (e) { toast.error(errorMessage(e)); }
              }}>Download</Button> },
            ]} />
          </DrawerSection>
          {bill.bill_type === "goods" && <DrawerSection title="Receipt match">
            <MiniTable rows={bill.receipt_matches ?? []} empty="No receipt quantities matched to this bill." columns={[
              { label: "Receipt", render: (r) => can("purchase.view") ? <Link to={`/purchase/receipts/${r.grn_id}`} className="text-primary hover:underline">{r.grn_no}</Link> : r.grn_no },
              { label: "SKU", render: (r) => r.variant_sku },
              { label: "Billed quantity", align: "right", render: (r) => formatQty(r.qty) },
              { label: "Taxable", align: "right", render: (r) => inr(r.taxable) },
              { label: "GST", align: "right", render: (r) => inr(r.tax_amount) },
            ]} />
          </DrawerSection>}
          <DrawerSection title="Payments and settlements">
            <MiniTable
              rows={[
                ...bill.payments.map((p) => ({ kind: `Payment (${modeWord(p.method)})`, ref: p.payment_no, paymentId: p.id as number | null, settlementId: null as number | null, sourceType: "payment", amount: p.amount, status: p.status })),
                ...bill.settlements.map((s) => ({ kind: humanise(s.source_type), ref: s.note || (s.historical_tds_unknown ? "Historical rate unavailable" : "Settlement"), paymentId: null as number | null, settlementId: s.id, sourceType: s.source_type, amount: s.amount, status: s.status })),
              ]}
              empty="No payments or settlements recorded yet."
              columns={[
                { label: "Type", render: (x) => x.kind },
                {
                  label: "Reference / Note",
                  render: (x) =>
                    x.paymentId ? (
                      <Link to={`/accounts/payments/${x.paymentId}`} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {x.ref}
                      </Link>
                    ) : (
                      x.ref
                    ),
                },
                { label: "Amount (₹)", align: "right", render: (x) => inr(x.amount) },
                { label: "Status", render: (x) => <StatusBadge value={x.status} /> },
                {
                  label: "",
                  align: "right",
                  render: (x) =>
                    can(["accounts.manage", "purchase.manage"]) && x.settlementId && x.status === "active" && x.sourceType === "debit_note" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setReverseTarget({ id: x.settlementId!, kind: x.kind, ref: x.ref, amount: x.amount })}
                      >
                        <RotateCcw className="mr-1 h-3 w-3" /> Reverse
                      </Button>
                    ) : null,
                },
              ]}
            />
          </DrawerSection>
        </>
      )}

      {!isBill && inv && (
        <>
          {inv.lines.length > 0 && (
            <DrawerSection title="Items">
              <MiniTable
                rows={inv.lines}
                columns={[
                  { label: "Item", render: (l) => `${l.item_name}${l.size ? ` · ${l.size}` : ""}` },
                  { label: "Qty", align: "right", render: (l) => `${l.qty} ${l.uom}` },
                  { label: "Rate", align: "right", render: (l) => inr(l.rate) },
                  { label: "GST %", align: "right", render: (l) => `${l.tax_rate}%` },
                ]}
              />
            </DrawerSection>
          )}
          <DrawerSection title="Payments and settlements">
            <MiniTable
              rows={[
                ...inv.payments.map((p) => ({ kind: `Payment (${modeWord(p.method)})`, ref: p.payment_no, paymentId: p.id as number | null, settlementId: null as number | null, sourceType: "payment", amount: p.amount, status: p.status })),
                ...inv.settlements.map((s) => ({
                  kind: humanise(s.source_type),
                  ref: s.source_no || s.note || "Settlement",
                  paymentId: null as number | null,
                  settlementId: s.id,
                  sourceType: s.source_type,
                  amount: s.amount,
                  status: s.status,
                })),
              ]}
              empty="No payments or credit notes applied yet."
              columns={[
                { label: "Type", render: (x) => x.kind },
                {
                  label: "Reference",
                  render: (x) =>
                    x.paymentId ? (
                      <Link to={`/accounts/payments/${x.paymentId}`} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {x.ref}
                      </Link>
                    ) : (
                      x.ref
                    ),
                },
                { label: "Amount (₹)", align: "right", render: (x) => inr(x.amount) },
                { label: "Status", render: (x) => <StatusBadge value={x.status} /> },
                {
                  label: "",
                  align: "right",
                  render: (x) =>
                    can("accounts.manage") && x.settlementId && x.status === "active" && (x.sourceType === "write_off" || x.sourceType === "credit_note") ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setReverseTarget({ id: x.settlementId!, kind: x.kind, ref: x.ref, amount: x.amount })}
                      >
                        <RotateCcw className="mr-1 h-3 w-3" /> {x.sourceType === "write_off" ? "Reverse write-off" : "Reverse"}
                      </Button>
                    ) : null,
                },
              ]}
            />
          </DrawerSection>
        </>
      )}

      {cancelTarget && (
        <ReasonDialog
          title={`Cancel bill ${cancelTarget.bill_no}`}
          submit="Cancel bill"
          onClose={() => setCancelTarget(null)}
          onSubmit={async (reason) => {
            const r = await api.post(`/supplier-bills/${cancelTarget.id}/cancel`, { reason });
            if (id) loadDoc(id, isBill);
            onUpdated?.();
            return r;
          }}
        />
      )}

      {bill && disputeAmount !== null && <FormDialog open onOpenChange={(open) => !open && setDisputeAmount(null)} title={`Dispute bill ${bill.bill_no}`} submitLabel="Raise debit note"
        disabled={Number(disputeAmount) <= 0 || !disputeReason.trim()}
        onSubmit={async ({ idempotencyKey }) => {
          const result = await api.post<{ id: number }>("/debit-notes", { supplier_id: bill.supplier_id, bill_id: bill.id, reason: "other", lines: [{ taxable: disputeAmount, description: disputeReason }] }, { idempotencyKey });
          setDisputeAmount(null);
          openPrintPreview(`/print/debit-notes/${result.data.id}`, bill.bill_no);
          return result;
        }}>
        <Field label="Disputed amount" required><MoneyInput value={disputeAmount} onChange={(value) => setDisputeAmount(String(value ?? ""))} /></Field>
        <Field label="Reason" required><Textarea maxLength={160} value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} /></Field>
      </FormDialog>}

      {writeOffTarget && (
        <WriteOffDialog
          inv={writeOffTarget}
          onClose={() => setWriteOffTarget(null)}
          onDone={() => {
            setWriteOffTarget(null);
            if (id) loadDoc(id, isBill);
            onUpdated?.();
          }}
        />
      )}

      {reverseTarget && (
        <ReasonDialog
          title={`Reverse ${reverseTarget.kind.toLowerCase()} (${inr(reverseTarget.amount)})`}
          description={`Reversing ${reverseTarget.ref} restores ${inr(reverseTarget.amount)} to the open balance with an audited reversal entry.`}
          label="Reason for reversal"
          submit="Reverse settlement"
          onClose={() => setReverseTarget(null)}
          onSubmit={async (reason) => {
            const r = await api.post(`/settlements/${reverseTarget.id}/reverse`, { reason: reason.trim() });
            setReverseTarget(null);
            if (id) loadDoc(id, isBill);
            onUpdated?.();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

/** A new supplier bill as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newSupplierBill = (over: Record<string, unknown> = {}): Record<string, any> => ({
  supplier_id: null,
  supplier_name: "",
  bill_no: "",
  bill_date: todayIso(),
  bill_type: "goods",
  po_id: "",
  grn_id: "",
  grn_ids: [],
  location_id: null,
  due_date: "",
  taxable: "",
  tax_amount: "",
  freight: "",
  round_off: "",
  difference_reason: "",
  freight_to_cost: true,
  itc_eligible: true,
  remarks: "",
  ...over,
});

/** Record a supplier bill: on its own page from AC-01 (SupplierBillFormPage); FormDialog draws it as a page there. */
export function BillForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [manualDue, setManualDue] = useState(Boolean(form.due_date));
  const grns = useFetch<{ id: number; grn_no: string; po_id: number | null; po_no: string | null; location_id: number; status: string; receipt_date: string; supplier_bill_no?: string | null; supplier_bill_date?: string | null; due_days?: number | null; accepted: number }[]>(
    form.supplier_id && form.bill_type === "goods" ? "/goods-receipts" : null,
    { per_page: 100, supplier_id: form.supplier_id },
  );
  const po = useFetch<{ id: number; po_no: string; payment_mode?: string; credit_days?: number | null; payment?: { mode: string; credit_days: number | null } }>(
    form.po_id ? `/purchase-orders/${form.po_id}` : null,
  );
  const poData = po.data && po.data.id === Number(form.po_id) ? po.data : null;
  const poMode = poData?.payment?.mode ?? poData?.payment_mode;
  const poCreditDays = poData ? (poMode === "on_delivery" ? 0 : (poData.payment?.credit_days ?? poData.credit_days ?? null)) : null;
  const selectedGrn = (grns.data ?? []).find((x) => String(x.id) === String(form.grn_id));
  const extraGrns: number[] = form.grn_ids ?? [];
  const receiptKey = (form.grn_id ? [Number(form.grn_id), ...extraGrns] : []).join(",");
  const [receiptMatch, setReceiptMatch] = useState<{ key: string; lines: ReceiptMatchLine[]; error?: string } | null>(null);
  const currentMatch = receiptMatch?.key === receiptKey ? receiptMatch : null;
  const quantities: Record<number, string> = form.receiptQuantities ?? {};
  useEffect(() => {
    if (!receiptKey) return;
    let current = true;
    Promise.all(receiptKey.split(",").map((id) => api.get<{ grn_no: string; lines: ReceiptMatchLine[] }>(`/goods-receipts/${id}`)))
      .then((responses) => {
        if (current) {
          const lines = responses.flatMap(({ data }) => data.lines
            .filter((l) => l.remaining_billable_qty > 0)
            .map((l) => ({ ...l, grn_no: data.grn_no })));
          setReceiptMatch({ key: receiptKey, lines });
        }
      })
      .catch((e) => { if (current) setReceiptMatch({ key: receiptKey, lines: [], error: errorMessage(e) }); });
    return () => { current = false; };
  }, [receiptKey]);
  const resolvedCreditDays = selectedGrn?.due_days ?? poCreditDays;
  const poNo = poData?.po_no ?? (selectedGrn?.po_no ?? "");

  // Apply receipt defaults together before the first click on "Use receipt amounts".
  // A later write of the old form can otherwise undo the amounts or the linked order.
  useLayoutEffect(() => {
    const order = form.po_id || (selectedGrn?.po_id ? String(selectedGrn.po_id) : form.po_id);
    const due = !manualDue && form.bill_date && resolvedCreditDays !== null
      ? addDaysIso(form.bill_date, resolvedCreditDays) ?? ""
      : form.due_date;
    if (order !== form.po_id || due !== form.due_date) {
      setForm({ ...form, po_id: order, due_date: due });
    }
  }, [form, setForm, selectedGrn?.po_id, resolvedCreditDays, manualDue]);

  const total = Number(form.taxable || 0) + Number(form.tax_amount || 0) + Number(form.freight || 0) + Number(form.round_off || 0);
  const hasLineQuantities = Object.keys(quantities).length > 0;
  const matchLines = (currentMatch?.lines ?? []).map((line) => {
    const qty = hasLineQuantities ? Number(quantities[line.id] ?? 0) : line.remaining_billable_qty;
    const taxable = Math.round(qty * line.rate * 100) / 100;
    return { line, qty, taxable, tax: Math.round(taxable * line.tax_rate) / 100 };
  });
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title="Record supplier bill" confirmSubmit={{ title: ("Record supplier bill") + "?", body: `A supplier bill of ${inr(total)} will be posted to the selected supplier account.`, confirmLabel: "Record bill" }}
      size="lg"
      summary={<FormSummary rows={[
        { label: "Taxable value", value: inr(Number(form.taxable || 0)) },
        { label: "Tax", value: inr(Number(form.tax_amount || 0)) },
        { label: "Freight", value: inr(Number(form.freight || 0)) },
        { label: "Round-off", value: inr(Number(form.round_off || 0)) },
        { label: "Invoice total", value: inr(total), strong: true },
      ]} />}
      submitLabel="Record bill"
      disabled={!!receiptKey && matchLines.length === 0}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        const r = await api.post<{ id: number }>(
          "/supplier-bills",
          {
            ...form,
            po_id: form.po_id || null,
            grn_id: form.grn_id || null,
            grn_ids: form.grn_id ? extraGrns : [],
            receipt_lines: hasLineQuantities ? matchLines.filter((x) => x.qty > 0).map((x) => ({ grn_line_id: x.line.id, qty: x.qty })) : [],
            due_date: form.due_date || null,
            tax_amount: form.tax_amount || 0,
            freight: form.freight || 0,
            round_off: form.round_off || 0,
            difference_reason: form.difference_reason || null,
            freight_to_cost: !!form.freight_to_cost && Number(form.freight || 0) > 0 && !!form.grn_id,
            confirm_duplicate: confirmed,
          },
          { idempotencyKey },
        );
        if (file) {
          try {
            await filesApi.upload({ entityType: "supplier_bill", entityId: r.data.id, kind: "voucher", file });
          } catch (e) {
            toast.error(`Bill saved; attachment failed: ${errorMessage(e)}`);
          }
        }
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Supplier bill" icon={ReceiptText}>
        <Field label="Supplier" required className="sm:col-span-2">
          <PartyPicker
            value={form.supplier_id}
            selectedLabel={form.supplier_name}
            role="supplier"
            onChange={(p) => {
              setManualDue(false);
              setForm({ ...form, supplier_id: p?.id ?? null, supplier_name: p?.name ?? "", grn_id: "", grn_ids: [], receiptQuantities: {}, po_id: "", due_date: "" });
            }}
          />
        </Field>
        <Field label="Bill number" required>
          <Input autoFocus className="max-w-xs" value={form.bill_no} onChange={(e) => setForm({ ...form, bill_no: e.target.value })} />
        </Field>
        <Field label="Bill date" required>
          <DateInput value={form.bill_date} onChange={(v) => setForm({ ...form, bill_date: v })} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Bill type" required className="sm:col-span-2">
          <ChoiceChips
            value={form.bill_type}
            onChange={(v) => {
              setManualDue(false);
              setForm({ ...form, bill_type: String(v), grn_id: "", grn_ids: [], receiptQuantities: {}, po_id: "", due_date: "" });
            }}
            options={[
              { value: "goods", label: "Goods (from a receipt)" },
              { value: "service", label: "Service bill" },
              { value: "expense", label: "Expense bill" },
            ]}
          />
        </Field>
        {!form.grn_id && !form.po_id && form.bill_type !== "goods" && <Field label="Location" hint="Leave blank for a company-wide bill.">
          <LocationSelect mine value={form.location_id} onChange={(location_id) => setForm({ ...form, location_id })} />
        </Field>}
      </FieldGroup>
      {(form.bill_type === "goods" || !!receiptKey) && <FieldGroup title="Order or receipt" icon={Truck}>
        {form.bill_type === "goods" && (
          <Field label="Order or goods receipt" required className="sm:col-span-2">
            <NativeSelect
              value={form.grn_id}
              disabled={!form.supplier_id}
              onChange={(v) => {
                const g = (grns.data ?? []).find((x) => String(x.id) === v);
                setManualDue(false);
                setForm({
                  ...form,
                  grn_id: v,
                  grn_ids: [],
                  receiptQuantities: {},
                  po_id: g ? (g.po_id ? String(g.po_id) : "") : form.po_id,
                  bill_no: form.bill_no || g?.supplier_bill_no || "",
                  bill_date: g?.supplier_bill_date || form.bill_date,
                  due_date: "",
                });
              }}
              placeholder={form.supplier_id ? "Choose the goods receipt" : "Choose a supplier first"}
              options={(grns.data ?? []).filter((g) => g.status === "accepted" && g.accepted > 0).map((g) => ({ value: g.id, label: `${g.grn_no} · ${g.po_no ?? "Direct"} · ${formatDate(g.receipt_date)}` }))}
            />
          </Field>
        )}
        {selectedGrn && <Field label="Additional goods receipts" className="sm:col-span-2" hint="One invoice may cover receipts of several orders or places.">
          <NativeSelect value="" onChange={(value) => value && setForm({ ...form, grn_ids: [...extraGrns, Number(value)], receiptQuantities: {} })} placeholder="Add a goods receipt"
            options={(grns.data ?? []).filter((g) => g.id !== selectedGrn.id && !extraGrns.includes(g.id) && g.status === "accepted" && g.accepted > 0)
              .map((g) => ({ value: g.id, label: g.grn_no }))} />
          <div className="mt-2 flex flex-wrap gap-2">{extraGrns.map((id) => <Button type="button" size="sm" variant="destructiveOutline" key={id}
            onClick={() => setForm({ ...form, grn_ids: extraGrns.filter((value) => value !== id), receiptQuantities: {} })}>Remove {grns.data?.find((g) => g.id === id)?.grn_no ?? id}</Button>)}</div>
        </Field>}
        {receiptKey && <div className="sm:col-span-2 min-w-0 space-y-2">
          {currentMatch?.error && <p role="alert" className="text-sm text-destructive">{currentMatch.error}</p>}
          <MiniTable rows={matchLines} empty={currentMatch ? "No billable receipt lines." : "Loading receipt lines…"} columns={[
            { label: "Receipt / SKU / Roll", render: ({ line }) => [line.grn_no, line.variant_sku, line.roll_no].filter(Boolean).join(" · ") },
            { label: "Left to bill", align: "right", render: ({ line }) => qty(line.remaining_billable_qty, line.uom) },
            { label: "Bill quantity", render: ({ line, qty }) => <NumberStepper aria-label={`Bill quantity for ${line.roll_no ?? line.variant_sku}`} value={qty} min={0} max={line.remaining_billable_qty} uom={line.uom} step={line.uom === "pc" ? 1 : 0.001}
              onChange={(value) => setForm({ ...form, receiptQuantities: { ...Object.fromEntries(matchLines.map((x) => [x.line.id, x.qty])), [line.id]: value } })} /> },
            { label: "Taxable", align: "right", render: (r) => inr(r.taxable) },
            { label: "GST", align: "right", render: (r) => inr(r.tax) },
          ]} />
          {matchLines.length > 0 && <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form,
            taxable: matchLines.reduce((sum, x) => sum + x.taxable, 0).toFixed(2), tax_amount: matchLines.reduce((sum, x) => sum + x.tax, 0).toFixed(2) })}>Use receipt amounts ({inr(matchLines.reduce((sum, x) => sum + x.taxable, 0))} + GST {inr(matchLines.reduce((sum, x) => sum + x.tax, 0))})</Button>}
        </div>}
      </FieldGroup>}
      <FieldGroup title="Amounts" icon={IndianRupee}>
        <Field label="Taxable value ₹" required>
          <MoneyInput value={form.taxable} onChange={(v) => setForm({ ...form, taxable: v })} />
        </Field>
        <Field label="Tax ₹">
          <MoneyInput value={form.tax_amount} onChange={(v) => setForm({ ...form, tax_amount: v })} />
        </Field>
        <Field label="Freight ₹">
          <MoneyInput value={form.freight} onChange={(v) => setForm({ ...form, freight: v })} />
        </Field>
        <Field label="Round-off ₹" hint="As printed, for example 0.45 or -0.20">
          <Input className="max-w-32" inputMode="decimal" value={form.round_off} onChange={(e) => setForm({ ...form, round_off: e.target.value })} />
        </Field>
        {form.grn_id && Number(form.freight || 0) > 0 && <div className="sm:col-span-2"><SwitchRow label="Add the freight to the cost of these goods" checked={Boolean(form.freight_to_cost)} onChange={(v) => setForm({ ...form, freight_to_cost: v })} /></div>}
        {form.grn_id && <Field label="Reason for the difference" className="sm:col-span-2" hint="Only when the invoice price really is different from what was agreed. The cost of the goods is corrected.">
          <Input value={form.difference_reason} onChange={(e) => setForm({ ...form, difference_reason: e.target.value })} />
        </Field>}
        <Field
          label="Due date"
          hint={
            selectedGrn?.due_days != null
              ? `${selectedGrn.due_days} days credit from ${selectedGrn.grn_no}`
              : poCreditDays !== null
                ? poCreditDays === 0
                  ? `Payment on delivery from ${poNo || "PO"}`
                  : `${poCreditDays} days credit from ${poNo || "PO"}`
                : "Blank: bill date + supplier credit days"
          }
        >
          <DateInput
            value={form.due_date}
            onChange={(v) => {
              setManualDue(true);
              setForm({ ...form, due_date: v });
            }}
            presets={["today", "+15", "+30"]}
          />
        </Field>
        <div className="sm:col-span-2">
          <SwitchRow label="Eligible for GST Input Tax Credit (ITC)" checked={Boolean(form.itc_eligible)} onChange={(v) => setForm({ ...form, itc_eligible: v })} />
        </div>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={[file && file.name, form.remarks && "Remarks"].filter(Boolean).join(" · ") || "Attachment and remarks"}>
        <Field label="Attachment">
          <Input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="Remarks" className="sm:col-span-2">
          <Textarea rows={2} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

interface ReceiptMatchLine {
  id: number;
  grn_no: string;
  variant_sku: string;
  roll_no: string | null;
  uom: string;
  rate: number;
  tax_rate: number;
  remaining_billable_qty: number;
}

/** A new job-work bill as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newJobWorkBill = (over: Record<string, unknown> = {}): Record<string, any> => ({
  worker: null as { id: number; name: string } | null,
  pickedIds: [] as number[],
  pickedAdjIds: [] as number[],
  billNo: "",
  billDate: todayIso(),
  taxRate: "5",
  dueDate: "",
  remarks: "",
  ...over,
});

type PendingJobWorkRow =
  | { kind: "receipt"; key: string; date: string; wo_no: string; item_name: string; pcs: number; rate: number | null; amount: number; receipt: PendingJobWorkReceipt }
  | { kind: "adjustment"; key: string; date: string; wo_no: string; item_name: string; pcs: number; rate: number | null; amount: number; adjustment: PendingJobWorkAdjustment };

/** Supplier bill from job-work receipts: on its own page from AC-01 (JobWorkBillFormPage); FormDialog draws it as a page there. */
export function JobWorkBillForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const worker: { id: number; name: string } | null = form.worker ?? null;
  const pickedIds: number[] = form.pickedIds ?? [];
  const pickedAdjIds: number[] = form.pickedAdjIds ?? [];
  const pendingRes = useFetch<{ receipts: PendingJobWorkReceipt[]; adjustments?: PendingJobWorkAdjustment[]; total: number; without_rate: number; deductions_remaining?: number }>(
    worker ? "/job-work-bills/pending" : null,
    { worker_id: worker?.id },
  );

  const receipts = pendingRes.data?.receipts ?? [];
  const adjustments = pendingRes.data?.adjustments ?? [];
  const pendingRows: PendingJobWorkRow[] = [
    ...receipts.map((r) => ({ kind: "receipt" as const, key: `r-${r.receipt_id}`, date: r.received_date, wo_no: r.wo_no, item_name: r.item_name, pcs: r.pcs, rate: r.rate, amount: r.amount, receipt: r })),
    ...adjustments.map((a) => ({ kind: "adjustment" as const, key: `a-${a.adjustment_id}`, date: a.event_date, wo_no: a.wo_no, item_name: `${a.item_name}${a.size ? ` (${a.size})` : ""}`, pcs: a.pcs, rate: a.rate, amount: a.amount, adjustment: a })),
  ];
  const selectedRows = receipts.filter((r) => pickedIds.includes(r.receipt_id));
  const selectedAdjs = adjustments.filter((a) => pickedAdjIds.includes(a.adjustment_id));
  const hasSelection = selectedRows.length > 0 || selectedAdjs.length > 0;
  const taxable = Math.round((selectedRows.reduce((s, r) => s + r.amount, 0) + selectedAdjs.reduce((s, a) => s + a.amount, 0)) * 100) / 100;
  const tax = taxable > 0 ? Math.round((taxable * Number(form.taxRate || 0)) * 100) / 10000 : 0;
  const total = taxable > 0 ? Math.round((taxable + tax) * 100) / 100 : taxable;
  const settleDeductions = can("purchase.manage") && selectedRows.length === 0 && selectedAdjs.length > 0 && selectedAdjs.every((a) => a.amount < 0 && ["completed", "closed"].includes(a.work_status ?? ""));
  const submitLabel = settleDeductions ? "Raise supplier debit note" : `Record job-work bill (${inr(total)})`;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title="Supplier bill from job-work receipts" confirmSubmit={{ title: `${submitLabel}?`, body: settleDeductions ? `A debit note of ${inr(-taxable)} will settle the selected deductions.` : `A job-work bill of ${inr(total)} will be posted for the selected receipts and adjustments.`, confirmLabel: submitLabel }}
      description="Select unbilled work-order receipts and rework adjustments for a job worker. Net pieces × job rate = taxable value."
      size="lg"
      summary={<FormSummary rows={[
        { label: "Picked", value: selectedRows.length + selectedAdjs.length },
        { label: "Net taxable", value: <span className={taxable < 0 ? "text-destructive" : undefined}>{inr(taxable)}</span> },
        { label: `GST ${form.taxRate || 0}%`, value: inr(tax) },
        { label: "Total bill", value: <span className={total < 0 ? "text-destructive" : undefined}>{inr(total)}</span>, strong: true },
      ]} />}
      submitLabel={submitLabel}
      disabled={!worker || !hasSelection || (taxable <= 0 && !settleDeductions)}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post<{ id: number; debit_note_id?: number }>(
          "/supplier-bills/from-job-work",
          {
            supplier_id: worker?.id,
            receipt_ids: pickedIds,
            adjustment_ids: pickedAdjIds,
            settle_deductions: settleDeductions,
            bill_no: String(form.billNo || "").trim() || undefined,
            bill_date: form.billDate,
            tax_rate: Number(form.taxRate || 0),
            due_date: form.dueDate || undefined,
            remarks: String(form.remarks || "").trim() || undefined,
          },
          { idempotencyKey },
        );
        if (res.data.debit_note_id) navigate(`/purchase/returns/debit-notes/${res.data.debit_note_id}`);
        else onDone(res.data.id);
        return res;
      }}
    >
      <FieldGroup title="Job worker and bill" icon={Hammer}>
        <Field label="Job worker" required className="sm:col-span-2">
          <PartyPicker
            role="job_worker"
            value={worker?.id}
            selectedLabel={worker?.name}
            onChange={(p) => setForm({ ...form, worker: p ? { id: p.id, name: p.name } : null, pickedIds: [], pickedAdjIds: [] })}
          />
        </Field>
        <Field label="Bill number" hint="Blank: the next JWB number">
          <Input className="max-w-xs" value={form.billNo} onChange={(e) => set("billNo", e.target.value)} placeholder="Auto JWB-…" />
        </Field>
        <Field label="Bill date" required>
          <DateInput value={form.billDate} onChange={(v) => set("billDate", v)} presets={["today", "yesterday"]} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Receipts and rework to bill" icon={Truck} cols={1}>
      {pendingRes.data && pendingRes.data.without_rate > 0 && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">
          {pendingRes.data.without_rate} line(s) belong to work cards without a job rate — set the job rate on the work card before billing them.
        </p>
      )}

      <Field label="Unbilled job-work receipts & rework adjustments" required>
        <MiniTable
          rows={pendingRows}
          empty={worker ? "No unbilled job-work receipts or rework adjustments for this worker." : "Choose a job worker first."}
          columns={[
            {
              label: "",
              render: (row) => {
                const checked = row.kind === "receipt" ? pickedIds.includes(row.receipt.receipt_id) : pickedAdjIds.includes(row.adjustment.adjustment_id);
                const label =
                  row.kind === "receipt"
                    ? `Select receipt ${row.receipt.receipt_no}`
                    : `Select ${humanise(row.adjustment.event)} ${row.wo_no}${row.adjustment.size ? ` ${row.adjustment.size}` : ""}`;
                return (
                  <Checkbox
                    aria-label={label}
                    disabled={!row.rate || row.rate <= 0}
                    checked={checked}
                    onCheckedChange={(v) => {
                      if (row.kind === "receipt") {
                        const rid = row.receipt.receipt_id;
                        set("pickedIds", v ? [...pickedIds, rid] : pickedIds.filter((id) => id !== rid));
                      } else {
                        const aid = row.adjustment.adjustment_id;
                        set("pickedAdjIds", v ? [...pickedAdjIds, aid] : pickedAdjIds.filter((id) => id !== aid));
                      }
                    }}
                  />
                );
              },
            },
            {
              label: "Receipt / event",
              render: (row) =>
                row.kind === "receipt" ? (
                  <span className="font-mono text-xs font-semibold">{row.receipt.receipt_no}</span>
                ) : (
                  <StatusBadge value={row.adjustment.event} label={humanise(row.adjustment.event)} />
                ),
            },
            { label: "Date", render: (row) => formatDate(row.date) },
            { label: "Work card / item", render: (row) => `${row.wo_no} · ${row.item_name}` },
            {
              label: "Pieces",
              align: "right",
              render: (row) =>
                row.kind === "receipt" ? (
                  formatQty(row.pcs)
                ) : (
                  <span className={row.pcs < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                    {row.pcs > 0 ? `+${formatQty(row.pcs)}` : formatQty(row.pcs)}
                  </span>
                ),
            },
            {
              label: "Job rate",
              align: "right",
              render: (row) => (row.rate && row.rate > 0 ? inr(row.rate) : <span className="text-xs text-destructive">No rate</span>),
            },
            {
              label: "Amount",
              align: "right",
              render: (row) =>
                row.kind === "receipt" ? (
                  inr(row.amount)
                ) : (
                  <span className={row.amount < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                    {row.amount > 0 ? `+${inr(row.amount)}` : inr(row.amount)}
                  </span>
                ),
            },
          ]}
        />
      </Field>

      {!!pendingRes.data?.deductions_remaining && <p className="text-sm text-muted-foreground">Deductions remaining {inr(pendingRes.data.deductions_remaining)}</p>}
      {hasSelection && taxable <= 0 && !settleDeductions && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          Deductions are more than the receipts on this bill — add receipts, or leave the deduction to the next bill (or raise a debit note against the job worker).
        </p>
      )}

      </FieldGroup>

      <FieldGroup title="GST and due date" icon={Percent}>
        <Field label="GST rate (%)" className="sm:col-span-2">
          <SegmentedControl
            value={form.taxRate}
            onChange={(v) => set("taxRate", v)}
            options={[
              { value: "0", label: "0% (Nil)" },
              { value: "5", label: "5% GST" },
              { value: "12", label: "12% GST" },
              { value: "18", label: "18% GST" },
            ]}
          />
        </Field>
        <Field label="Due date">
          <DateInput value={form.dueDate} onChange={(v) => set("dueDate", v)} presets={["today", "+15", "+30"]} />
        </Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={form.remarks ? "Remarks" : undefined}>
        <Field label="Remarks" className="sm:col-span-2">
          <Textarea rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function WriteOffDialog({
  inv,
  onClose,
  onDone,
}: {
  inv: { id: number; invoice_no: string; due: number };
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(String(inv.due));
  const [reason, setReason] = useState("Small balance write-off");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Write off ${inv.invoice_no}`} confirmSubmit={{ title: (`Write off ${inv.invoice_no}`) + "?", body: "The entered unpaid balance will be written off and its ledger settlement recorded.", confirmLabel: "Write off balance", destructive: true }}
      description={`Open due balance: ${inr(inv.due)}`}
      size="sm"
      submitLabel="Write off balance"
      successMessage={(r) => (r as { message?: string } | null)?.message || "Invoice balance written off"}
      disabled={Number(amount) <= 0 || Number(amount) > inv.due + 0.004 || !reason.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/invoices/${inv.id}/write-off`, { amount: Number(amount), reason: reason.trim() }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <Field label="Amount to write off (₹)" required>
        <MoneyInput min={0.01} max={inv.due} value={amount} onChange={setAmount} />
      </Field>
      <Field label="Reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
