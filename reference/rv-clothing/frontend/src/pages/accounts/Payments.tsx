import { useCallback, useEffect, useRef, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowDownToLine, ArrowUpFromLine, Ban, CalendarDays, CheckCircle2, HandCoins, IndianRupee, Landmark, LockKeyhole, MapPin, Pencil, Percent, Printer, ReceiptText, RotateCcw, ShieldCheck, Wallet } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { MiniTable } from "@/components/erp/MiniTable";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { LocationSelect, PartyPicker, RefSelect } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, DateRangeInput, FieldGroup, MoneyInput } from "@/components/forms";
import { FormSummary } from "@/components/erp/FormSections";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { EXPORTS, pickValue, type ExportSpec } from "@/lib/exportColumns";
import { days, formatDate, formatDateTime, humanise, inr, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { modeWord } from "@/pages/accounts/words";

interface OpenDoc {
  id: number;
  doc_type: "invoice" | "supplier_bill" | "payment";
  doc_no: string;
  doc_date: string;
  due_date: string | null;
  total: number;
  paid: number;
  balance: number;
  party_id: number;
  party_name: string;
  side: string;
  direction?: "in" | "out";
  method?: string;
  overdue_days: number;
  ageing: string;
  credit_days?: number | null;
  po_id?: number | null;
  po_no?: string | null;
  due_in_days?: number | null;
  taxable?: number;
  tds_rate?: number | null;
  tds_section?: string | null;
  tds_done?: number;
}

interface Pay {
  id: number;
  payment_no: string;
  direction: "in" | "out";
  party_id: number;
  party_name: string;
  payment_date: string;
  amount: number;
  tds_amount?: number;
  unallocated?: number;
  method: string;
  reference: string | null;
  account_id?: number | null;
  account_name?: string | null;
  location_name?: string | null;
  status: string;
  documents: string | null;
  purpose?: string | null;
  purpose_label?: string | null;
  refund_of_id?: number | null;
  refund_of_no?: string | null;
  created_by_name: string | null;
  void_reason: string | null;
}

interface PaymentDetail extends Pay {
  tds_rate: number | null;
  tds_section: string | null;
  notes: string | null;
  allocations: { id: number; doc_type: string; doc_id: number; doc_no: string; amount: number }[];
  refunds: { id: number; payment_no: string; payment_date: string; amount: number; method: string; status: string }[];
  tds: { id: number; doc_id: number; bill_no: string; amount: number; status: string; tds_section?: string | null; tds_rate?: number | null; historical_tds_unknown?: boolean }[];
  order_receipt?: { id: number; receipt_no: string; so_id: number; so_no: string; reference: string | null } | null;
  cheque: { id: number; cheque_no: string; bank_name: string | null; cheque_date: string; status: string; bounce_reason: string | null } | null;
}

const paymentExport: ExportSpec = {
  key: "payments-register",
  title: "Payments register",
  date: { label: "Payment date", key: "payment_date" },
  columns: [
    ["payment_no", "Payment"], ["payment_date", "Payment date"], ["direction", "Direction"], ["party_name", "Party"], ["method", "Method"],
    ["location_name", "Location"], ["reference", "Reference"], ["status", "Status"], ["amount", "Amount"], ["unallocated", "Unallocated"],
    ["tds_amount", "TDS"], ["documents", "Documents"], ["refund_of_no", "Refund of"],
  ].map(([key, label]) => ({ key, label, value: (row) => {
    const value = pickValue(row, key);
    return typeof value === "string" || typeof value === "number" ? value : null;
  } })),
};

function paymentExportTotals(rows: Pay[], columns: { key: string }[]) {
  const totals = { in: 0, out: 0 };
  for (const row of rows) totals[row.direction] += Math.round(row.amount * 100);
  const amountIndex = columns.findIndex((column) => column.key === "amount");
  const valueIndex = amountIndex >= 0 ? amountIndex : 1;
  const labelIndex = valueIndex === 0 ? 1 : 0;
  return ([["Total incoming", totals.in / 100], ["Total outgoing", totals.out / 100]] as const).map(([label, amount]) =>
    columns.length === 1 ? [`${label} ${inr(amount)}`] : columns.map((_, i) => i === labelIndex ? label : i === valueIndex ? amount : ""),
  );
}

interface MoneyAccountOption {
  id: number;
  code: string;
  name: string;
  type: "cash" | "bank" | "upi" | "card";
  is_active: boolean;
}

interface Settlement {
  id: number;
  location_name: string;
  business_date: string;
  shift: string;
  opening_cash: number;
  expected_cash: number;
  cash_counted: number;
  expected_upi: number;
  upi_total: number;
  card_other: number;
  variance: number;
  variance_reason: string | null;
  status: string;
  closed_by: number;
  closed_by_name: string;
  approved_by_name: string | null;
}

interface UpiBill {
  id: number;
  bill_no: string;
  billed_at: string;
  location_name: string;
  upi_amount: number;
  upi_ref: string | null;
  offline: boolean;
  cashier_name: string;
}

/** Somebody who only closes the shop day may not read the lists: they are not asked for, so no refusal pops up. */
const notAsked = async () => ({ success: true as const, message: "", data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1, sort: "", dir: "asc" as const } });

/** AC-02 Payments & Outstanding — collections, supplier dues, on-account advances, TDS and shop / stall settlement. */
export default function Payments() {
  const { can, user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? (can("accounts.view") ? "receivables" : "pos");
  const setTab = (t: string) => {
    const p = new URLSearchParams(params);
    p.set("tab", t);
    p.delete("page");
    p.delete("sort");
    p.delete("dir");
    if (t !== "payables") p.delete("due");
    setParams(p, { replace: true });
  };

  const openTabParam = tab === "payables" ? "payables" : tab === "on_account" ? "on_account" : "receivables";
  const open = useServerList<
    OpenDoc,
    { totals: { receivable: number; payable: number; overdue?: number; due_7_days?: number; on_account_in?: number; on_account_out?: number; upi_unverified: number } }
  >(can("accounts.view") ? listFetcher("/outstanding", { tab: openTabParam }) : notAsked, {
    defaultSort: tab === "on_account" ? "date" : "due",
    defaultDir: tab === "on_account" ? "desc" : "asc",
    filterKeys: tab === "payables" ? ["due"] : [],
  });

  const pays = useServerList<Pay, { counts?: { on_account?: number } }>(can("accounts.view") ? listFetcher("/payments") : notAsked, {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["direction", "method", "on_account", "status", "from", "to", "location_id"],
  });

  const navigate = useNavigate();
  const [voidPay, setVoidPay] = useState<Pay | null>(null);
  useOpenRedirect((id) => `/accounts/payments/${id}`);

  const reloadAll = useCallback(() => {
    open.reload();
    pays.reload();
  }, [open, pays]);

  const totals = open.summary?.totals;
  const onAccountCount = pays.summary?.counts?.on_account;

  const small = "block text-xs text-muted-foreground";
  const soon = (r: OpenDoc) => r.due_in_days !== null && r.due_in_days !== undefined && r.due_in_days >= 0 && r.due_in_days <= 7;
  const openCols: Column<OpenDoc>[] = [
    {
      key: "party", label: tab === "payables" ? "Supplier" : tab === "receivables" ? "Customer" : "Party", sortKey: "party",
      render: (r) => <><span className="font-medium">{r.party_name}</span>{tab === "on_account" && <small className={small}>{r.direction === "in" ? "Advance from customer" : "Advance to supplier"}</small>}</>,
    },
    {
      key: "doc", label: tab === "on_account" ? "Payment" : tab === "payables" ? "Bill" : "Invoice",
      render: (r) => <><strong>{r.doc_no}</strong>{r.po_id && r.po_no ? <small className={small}><Link className="text-primary hover:underline" to={`/purchase/orders/${r.po_id}`} onClick={(e) => e.stopPropagation()}>{r.po_no}</Link></small> : null}</>,
    },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.doc_date) },
    tab === "on_account"
      ? { key: "method", label: "Mode", render: (r) => <StatusBadge value={r.method} /> }
      : {
          key: "due", label: "Due", sortKey: "due",
          render: (r) => (
            <>
              <span className={r.overdue_days > 0 ? "font-semibold text-destructive" : soon(r) ? "font-medium text-warning" : ""}>{formatDate(r.due_date)}</span>
              <small className={cn(small, r.overdue_days > 0 && "text-destructive")}>{r.ageing}{tab === "payables" && r.credit_days !== null && r.credit_days !== undefined ? ` · ${days(r.credit_days)} credit` : ""}</small>
            </>
          ),
        },
    { key: "total", label: "Total", align: "right", render: (r) => inr(r.total) },
    { key: "paid", label: tab === "on_account" ? "Used" : tab === "payables" ? "Paid" : "Received", align: "right", render: (r) => inr(r.paid) },
    { key: "bal", label: tab === "on_account" ? "Not used yet" : tab === "payables" ? "To pay" : "To collect", sortKey: "balance", align: "right", render: (r) => <strong>{inr(r.balance)}</strong> },
  ];

  const payCols: Column<Pay>[] = [
    {
      key: "no",
      label: "Payment",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.payment_no}</strong>
            <small>
              {r.direction === "in" ? "Received" : "Paid"}
              {r.account_name ? ` · ${r.account_name}` : ""}
            </small>
          </p>
        </div>
      ),
    },
    { key: "party", label: "Party", render: (r) => <span className="font-medium">{r.party_name}</span> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.payment_date) },
    {
      key: "method",
      label: "Mode",
      render: (r) => (
        <span>
          <StatusBadge value={r.method} />
          {r.reference && <span className="block text-xs text-muted-foreground">{r.reference}</span>}
        </span>
      ),
    },
    {
      key: "docs",
      label: "Pays",
      render: (r) => (
        <div className="text-xs">
          {r.documents ? <span>{r.documents}</span> : r.refund_of_no ? <span>Refund of {r.refund_of_no}</span> : <span className="text-muted-foreground">On account</span>}
          {r.purpose_label && <span className="block text-xs text-muted-foreground">For: {r.purpose_label}</span>}
          {(r.tds_amount ?? 0) > 0 && <span className="block text-xs text-muted-foreground">+ TDS {inr(r.tds_amount ?? 0)}</span>}
        </div>
      ),
    },
    {
      key: "amount",
      label: "Amount",
      sortKey: "amount",
      align: "right",
      render: (r) => (
        <div>
          <strong className={r.direction === "in" ? "text-success" : ""}>{inr(r.amount)}</strong>
          {(r.unallocated ?? 0) > 0.004 && (
            <span className="block text-xs text-warning">On a/c: {inr(r.unallocated ?? 0)}</span>
          )}
        </div>
      ),
    },
    {
      key: "status",
      label: "Status",
      render: (r) => (
        <span>
          <StatusBadge value={r.status} />
          {r.void_reason && <span className="block text-xs text-muted-foreground">{r.void_reason}</span>}
        </span>
      ),
    },
  ];

  return (
    <Screen
      code="AC-02"
      title="Payments & Outstanding"
      subtitle="Money to collect, money to pay, and every payment" description="Collect from customers, pay suppliers, use advances, and close each shop's cash and UPI."
      actions={
        <>
          {tab === "payments" ? <ListExport spec={paymentExport} list={pays} footerRows={paymentExportTotals} /> : tab !== "pos" && <ListExport spec={EXPORTS.outstanding} list={open} />}
          {can("payments.record") && (
            <Button onClick={() => navigate("/accounts/payments/new?direction=in")}>
              <ArrowDownToLine className="h-4 w-4" /> Receive payment
            </Button>
          )}
          {can("payments.record") && (
            <Button variant="outline" onClick={() => navigate("/accounts/payments/new?direction=out")}>
              <ArrowUpFromLine className="h-4 w-4" /> Pay supplier
            </Button>
          )}
        </>
      }
    >
      {totals && can("accounts.view") && (
        <FigureRow
          items={[
            { label: "To collect", value: inr(totals.receivable), tone: "warn" },
            { label: "To pay suppliers", value: inr(totals.payable) },
            {
              label: "Advances not used",
              value: inr(totals.on_account_in ?? 0),
              sub: `from customers · ${inr(totals.on_account_out ?? 0)} with suppliers`,
            },
            { label: "UPI to check", value: totals.upi_unverified, tone: totals.upi_unverified ? "warn" : "good" },
          ]}
        />
      )}
      <div>
        <ListTabs
          ariaLabel="View"
          value={tab}
          onValueChange={setTab}
          tabs={[
            ...(can("accounts.view")
              ? [
                  { value: "receivables", label: "To collect" },
                  { value: "payables", label: "To pay" },
                  { value: "on_account", label: "Advances", count: onAccountCount },
                ]
              : []),
            ...(can(["settlements.close", "accounts.view"]) ? [{ value: "pos", label: "Shop day close" }] : []),
            ...(can("accounts.view") ? [{ value: "payments", label: "All payments" }] : []),
          ]}
        />
        {(tab === "receivables" || tab === "payables") && (
          <ListShell
            list={open}
            columns={openCols}
            searchPlaceholder={tab === "payables" ? "Search supplier, bill or PO…" : "Search party or document…"}
            itemLabel="open documents"
            mainFilter={tab === "payables" ? (
              <NativeSelect aria-label="Due" value={open.filters.due || "all"} onChange={(v) => open.setFilter("due", v || "all")} options={[
                { value: "all", label: "Any due date" }, { value: "overdue", label: "Late" }, { value: "week", label: "Due in 7 days" },
                { value: "month", label: "Due in 30 days" }, { value: "not_due", label: "Not due yet" },
              ]} />
            ) : undefined}
            rowHref={(r) => (r.doc_type === "supplier_bill" ? `/accounts/invoices/bills/${r.id}` : `/accounts/invoices/${r.id}`)}
            rowLabel={(r) => r.doc_no}
            rowActions={(r) =>
              can("payments.record") ? (
                <DropdownMenuItem
                  onSelect={() =>
                    navigate(`/accounts/payments/new?direction=${r.doc_type === "invoice" ? "in" : "out"}`, {
                      state: { party: { id: r.party_id, name: r.party_name }, docId: r.id },
                    })
                  }
                >
                  {r.doc_type === "invoice" ? "Receive payment" : "Pay supplier"}
                </DropdownMenuItem>
              ) : null
            }
          />
        )}
        {tab === "on_account" && (
          <ListShell
            list={open}
            columns={openCols}
            searchPlaceholder="Search party or payment no…"
            itemLabel="on-account payments"
            rowHref={(r) => `/accounts/payments/${r.id}`}
          />
        )}
        {tab === "payments" && (
          <ListShell
            list={pays}
            columns={payCols}
            searchPlaceholder="Search payment, party or reference…"
            itemLabel="payments"
            rowHref={(r) => `/accounts/payments/${r.id}`}
            mainFilter={<>
              <NativeSelect aria-label="Received or paid" value={pays.filters.direction ?? ""} onChange={(v) => pays.setFilter("direction", v)} placeholder="Received and paid"
                options={[{ value: "in", label: "Received" }, { value: "out", label: "Paid" }]} />
              <DateRangeInput from={pays.filters.from ?? ""} to={pays.filters.to ?? ""} presets={["today", "month", "fy"]} onChange={(from, to) => pays.setFilters({ from, to })} />
            </>}
            moreFilters={<>
              <NativeSelect aria-label="Payment status" value={pays.filters.status ?? ""} onChange={(v) => pays.setFilter("status", v)} placeholder="All statuses"
                options={[{ value: "posted", label: "Posted" }, { value: "void", label: "Void" }]} />
              <RefSelect list="payment_methods" aria-label="Payment method" value={pays.filters.method ?? ""} onChange={(v) => pays.setFilter("method", v)} placeholder="All modes" />
              <LocationSelect aria-label="Payment location" mine create={false} value={Number(pays.filters.location_id) || null} onChange={(id) => pays.setFilter("location_id", id ? String(id) : "")} placeholder="All locations" />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={pays.filters.on_account === "1"} onCheckedChange={(v) => pays.setFilter("on_account", v ? "1" : "")} />
                <span>Only with an advance not used yet</span>
              </label>
            </>}
            rowLabel={(r) => r.payment_no}
            rowActions={(r) =>
              r.status === "posted" && (can("payments.record") || can("payments.void")) ? (
                <>
                  {can("payments.record") && (
                    <DropdownMenuItem onSelect={() => navigate(`/accounts/payments/${r.id}/edit`)}>
                      <Pencil className="h-4 w-4" /> Edit references
                    </DropdownMenuItem>
                  )}
                  {can("payments.void") && (
                    <DropdownMenuItem onSelect={() => setVoidPay(r)}>
                      <Ban className="h-4 w-4" /> Void payment
                    </DropdownMenuItem>
                  )}
                </>
              ) : null
            }
          />
        )}
        {tab === "pos" && <PosSettlements myId={user?.user_id ?? 0} />}
      </div>
      <Checks
        items={[
          "A payment can settle several documents, or stay on account to be allocated or refunded later.",
          "When paying a supplier with a TDS rate, net cash paid + TDS deducted settles the supplier bill.",
          "Offline UPI is marked pending verification until reconciled.",
        ]}
      />
      {voidPay && (
        <ReasonDialog
          title={`Void ${voidPay.payment_no}`}
          submit="Void payment"
          onClose={() => setVoidPay(null)}
          onSubmit={async (reason) => {
            const r = await api.post(`/payments/${voidPay.id}/void`, { reason });
            reloadAll();
            return r;
          }}
        />
      )}
    </Screen>
  );
}

export function PaymentDrawer({
  paymentId,
  onClose,
  onAllocate,
  onRefund,
  onVoid,
  onChanged,
}: {
  paymentId: number | null;
  onClose: () => void;
  onAllocate?: (p: PaymentDetail) => void;
  onRefund?: (p: PaymentDetail) => void;
  onVoid?: (p: Pay) => void;
  onChanged?: () => void;
}) {
  const { can } = useAuth();
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allocateTarget, setAllocateTarget] = useState<PaymentDetail | null>(null);
  const [refundTarget, setRefundTarget] = useState<PaymentDetail | null>(null);
  const [voidTarget, setVoidTarget] = useState<Pay | null>(null);

  const loadDetail = useCallback((id: number) => {
    setLoading(true);
    setError(null);
    api
      .get<PaymentDetail>(`/payments/${id}`)
      .then((r) => setDetail(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!paymentId) {
      setDetail(null);
      return;
    }
    loadDetail(paymentId);
  }, [paymentId, loadDetail]);

  const unalloc = detail?.unallocated ?? 0;
  const orderReceipt = detail?.order_receipt;
  const settled = detail ? detail.allocations.reduce((s, a) => s + a.amount, 0) : 0;
  const step: NextStep | null = !detail ? null
    : detail.status !== "posted" ? { title: "Payment is void", detail: detail.void_reason ?? "It counts nowhere.", action: null, done: true }
      : unalloc > 0.004 ? { title: `${inr(unalloc)} is not set against any ${detail.direction === "in" ? "invoice" : "bill"}`, detail: "It stays as an advance until it is used or given back.", action: "allocate" }
        : { title: "This payment is fully used", detail: "Nothing more to do.", action: null, done: true };

  return (
    <RecordDrawer
      open={paymentId !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      title={detail?.payment_no ?? "Payment"}
      subtitle={detail?.party_name}
      eyebrow={detail ? (detail.direction === "in" ? "Money received" : "Money paid") : undefined}
      badge={detail && <StatusBadge value={detail.status} />}
      icon={HandCoins}
      facts={detail ? [
        { icon: CalendarDays, label: "Date", value: formatDate(detail.payment_date) },
        { icon: Landmark, label: "Money account", value: detail.account_name || "Default" },
        ...(detail.location_name ? [{ icon: MapPin, label: "Location", value: detail.location_name }] : []),
      ] : undefined}
      figures={detail ? [
        { label: "Amount", value: inr(detail.amount), sub: modeWord(detail.method), icon: IndianRupee },
        { label: detail.direction === "in" ? "Set against invoices" : "Set against bills", value: inr(settled), sub: `${detail.allocations.length} document${detail.allocations.length === 1 ? "" : "s"}`, icon: ReceiptText },
        { label: "TDS", value: inr(detail.tds_amount ?? 0), sub: (detail.tds_amount ?? 0) > 0 ? "kept back from the supplier" : "none", icon: Percent },
        { label: "Not used yet", value: inr(unalloc), sub: unalloc > 0.004 ? "stays as an advance" : "all used", icon: Wallet, tone: unalloc > 0.004 ? "warn" : "default" },
      ] : undefined}
      next={detail && step ? <NextStepBanner step={step} action={step.action && can("payments.record") ? (
        <Button onClick={() => (onAllocate ? onAllocate(detail) : setAllocateTarget(detail))}><CheckCircle2 className="h-4 w-4" /> {detail.direction === "in" ? "Set against invoices" : "Set against bills"}</Button>
      ) : undefined} /> : undefined}
      side={detail ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Party", <Link key="p" to={`/accounts/statements/${detail.party_id}`} className="font-medium text-primary hover:underline">{detail.party_name}</Link>],
            ["Reference", detail.reference],
            ["For", detail.purpose ? (detail.purpose_label ?? detail.purpose) : null],
            ["Order receipt", orderReceipt && <span key="order-receipt">
              {can("sales.view") ? <Link className="font-medium text-primary hover:underline" to={`/sales/orders/${orderReceipt.so_id}#order-receipt-${orderReceipt.id}`}>{orderReceipt.receipt_no}</Link> : orderReceipt.receipt_no}
              {" · "}{orderReceipt.so_no}{orderReceipt.reference ? ` · ${orderReceipt.reference}` : ""}
            </span>],
            ["Refund of", detail.refund_of_id && detail.refund_of_no ? <Link key="ro" to={`/accounts/payments/${detail.refund_of_id}`} className="font-medium text-primary hover:underline">{detail.refund_of_no}</Link> : detail.refund_of_no],
            ["Why void", detail.void_reason],
          ]} />
        </Panel>
        {detail.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{detail.notes}</p></Panel>}
      </> : undefined}
      actions={
        detail && (
          <>
            {can("payments.record") && (detail.status === "posted" ? <Button size="sm" variant="outline" asChild><Link to={`/accounts/payments/${detail.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button> : <Button size="sm" variant="outline" disabled title="Voided payments cannot be edited. Re-enter the payment."><Pencil className="h-4 w-4" /> Edit</Button>)}
            <Button size="sm" variant="outline" className="print:hidden" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
            {can("payments.record") && detail.status === "posted" && unalloc > 0.004 && (
              <>
                <Button size="sm" variant="outline" onClick={() => (onRefund ? onRefund(detail) : setRefundTarget(detail))}>
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Give the balance back
                </Button>
              </>
            )}
            {can("payments.void") && detail.status === "posted" && (
              <Button size="sm" variant="destructive" onClick={() => (onVoid ? onVoid(detail) : setVoidTarget(detail))}>
                <Ban className="mr-1.5 h-3.5 w-3.5" /> Void payment
              </Button>
            )}
          </>
        )
      }
    >
      {detail && (
        <>
          {detail.cheque && (
            <DrawerSection title="Cheque">
              <Facts
                cols={4}
                items={[
                  ["Cheque No", detail.cheque.cheque_no],
                  ["Cheque Date", formatDate(detail.cheque.cheque_date)],
                  ["Bank", detail.cheque.bank_name || "—"],
                  ["Status", <StatusBadge key="cs" value={detail.cheque.status} />],
                ]}
              />
            </DrawerSection>
          )}

          <DrawerSection title={detail.direction === "in" ? "Invoices it pays" : "Bills it pays"}>
            <MiniTable
              rows={detail.allocations}
              empty="None yet. The money stays as an advance."
              columns={[
                {
                  label: "Document",
                  render: (a) => {
                    const to =
                      a.doc_type === "supplier_bill"
                        ? `/accounts/invoices/bills/${a.doc_id}`
                        : a.doc_type === "invoice"
                          ? `/accounts/invoices/${a.doc_id}`
                          : null;
                    return to ? (
                      <Link to={to} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {a.doc_no}
                      </Link>
                    ) : (
                      <span className="font-mono text-xs font-semibold">{a.doc_no}</span>
                    );
                  },
                },
                { label: "Type", render: (a) => humanise(a.doc_type) },
                { label: "Amount", align: "right", render: (a) => inr(a.amount) },
              ]}
            />
          </DrawerSection>

          {detail.tds.length > 0 && (
            <DrawerSection title="TDS kept back">
              <MiniTable
                rows={detail.tds}
                columns={[
                  {
                    label: "Supplier Bill",
                    render: (t) => (
                      <Link to={`/accounts/invoices/bills/${t.doc_id}`} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {t.bill_no}
                      </Link>
                    ),
                  },
                  { label: "TDS", align: "right", render: (t) => inr(t.amount) },
                  { label: "Section / Rate", render: (t) => t.historical_tds_unknown ? "Historical rate unavailable" : [t.tds_section, t.tds_rate == null ? null : `${t.tds_rate}%`].filter(Boolean).join(" · ") },
                  { label: "Status", render: (t) => <StatusBadge value={t.status} /> },
                ]}
              />
            </DrawerSection>
          )}

          {detail.refunds.length > 0 && (
            <DrawerSection title="Given back">
              <MiniTable
                rows={detail.refunds}
                columns={[
                  {
                    label: "Refund No",
                    render: (rf) => (
                      <Link to={`/accounts/payments/${rf.id}`} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {rf.payment_no}
                      </Link>
                    ),
                  },
                  { label: "Date", render: (rf) => formatDate(rf.payment_date) },
                  { label: "Method", render: (rf) => <StatusBadge value={rf.method} /> },
                  { label: "Amount (₹)", align: "right", render: (rf) => inr(rf.amount) },
                  { label: "Status", render: (rf) => <StatusBadge value={rf.status} /> },
                ]}
              />
            </DrawerSection>
          )}
        </>
      )}
      {allocateTarget && (
        <AllocatePaymentDialog
          payment={allocateTarget}
          onClose={() => setAllocateTarget(null)}
          onDone={() => {
            setAllocateTarget(null);
            if (paymentId) loadDetail(paymentId);
            onChanged?.();
          }}
        />
      )}
      {refundTarget && (
        <RefundPaymentDialog
          payment={refundTarget}
          onClose={() => setRefundTarget(null)}
          onDone={() => {
            setRefundTarget(null);
            if (paymentId) loadDetail(paymentId);
            onChanged?.();
          }}
        />
      )}
      {voidTarget && (
        <ReasonDialog
          title={`Void ${voidTarget.payment_no}`}
          submit="Void payment"
          onClose={() => setVoidTarget(null)}
          onSubmit={async (reason) => {
            const r = await api.post(`/payments/${voidTarget.id}/void`, { reason });
            if (paymentId) loadDetail(paymentId);
            onChanged?.();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

/** A new payment as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newPayment = (over: Record<string, unknown> = {}): Record<string, any> => ({
  direction: "in" as "in" | "out",
  party: null as { id: number; name: string } | null,
  docIds: [] as number[],
  alloc: {} as Record<number, string>,
  tdsMap: {} as Record<number, string>,
  customAmount: "",
  payment_date: todayIso(),
  method: "upi",
  reference: "",
  account_id: "",
  location_id: null as number | null,
  cheque_date: todayIso(),
  cheque_bank: "",
  notes: "",
  ...over,
});

/** Record a payment (with allocations & TDS): on its own page from AC-02 (PaymentFormPage); FormDialog draws it as a page there. */
export function PaymentReferenceFields({ form, setForm, section = "both", readonlyReference = false }: { form: Record<string, any>; setForm: (f: Record<string, any>) => void; section?: "reference" | "notes" | "both"; readonlyReference?: boolean }) {
  return <>
    {section !== "notes" && <Field label={form.method === "cheque" ? "Cheque number" : "UPI / bank reference"} required={form.method !== "cash" && form.method !== "card"} hint={readonlyReference ? "This reference identifies an advance or cheque. Edit narration only, or void and re-enter." : undefined}>
      <Input className="max-w-xs" readOnly={readonlyReference} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
    </Field>}
    {section !== "reference" && <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>}
  </>;
}

export function PaymentForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const direction: "in" | "out" = form.direction === "out" ? "out" : "in";
  const party: { id: number; name: string } | null = form.party ?? null;
  const alloc: Record<number, string> = form.alloc ?? {};
  const tdsMap: Record<number, string> = form.tdsMap ?? {};
  const docIds: number[] = Array.isArray(form.docIds) ? form.docIds : form.docId ? [Number(form.docId)] : [];

  const docs = useFetch<OpenDoc[]>(party ? "/outstanding" : null, {
    tab: direction === "in" ? "receivables" : "payables",
    party_id: party?.id,
    per_page: 200,
  });
  const accountsRes = useFetch<MoneyAccountOption[]>("/money-accounts", { active: 1 });

  const calcDefaultTds = (d: OpenDoc): number => {
    if (direction !== "out" || !d.tds_rate || d.tds_rate <= 0 || !d.taxable) return 0;
    const cap = Math.ceil((d.taxable * d.tds_rate) / 100);
    const remCap = Math.max(0, cap - (d.tds_done ?? 0));
    const rawTds = Math.round(d.taxable * d.tds_rate) / 100 - (d.tds_done ?? 0);
    return Math.max(0, Math.min(d.balance, remCap, Math.round(rawTds * 100) / 100));
  };

  const prefilledKey = useRef("");
  const docIdsKey = docIds.join(",");
  useEffect(() => {
    if (!docIdsKey || !docs.data || prefilledKey.current === docIdsKey) return;
    const nextAlloc: Record<number, string> = { ...alloc };
    const nextTds: Record<number, string> = { ...tdsMap };
    let matched = false;
    for (const id of docIds) {
      const d = docs.data.find((x) => x.id === id);
      if (!d) continue;
      matched = true;
      const defTds = calcDefaultTds(d);
      if (defTds > 0) nextTds[d.id] = String(defTds);
      nextAlloc[d.id] = String(Math.max(0, Math.round((d.balance - defTds) * 100) / 100));
    }
    prefilledKey.current = docIdsKey;
    if (matched) setForm({ ...form, alloc: nextAlloc, tdsMap: nextTds });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs.data, docIdsKey]);

  const allocSum = Math.round(Object.values(alloc).reduce((s, v) => s + Number(v || 0), 0) * 100) / 100;
  const tdsSum = Math.round(Object.values(tdsMap).reduce((s, v) => s + Number(v || 0), 0) * 100) / 100;
  const finalAmount = form.customAmount !== "" ? Number(form.customAmount || 0) : allocSum;
  const onAccountLeft = Math.max(0, Math.round((finalAmount - allocSum) * 100) / 100);

  const vendorTdsInfo =
    direction === "out" && docs.data?.length && docs.data[0].tds_rate
      ? `TDS ${docs.data[0].tds_section || ""} ${docs.data[0].tds_rate}%`.replace("  ", " ")
      : null;

  const { options } = useReference();
  const paymentMethodOptions = options("payment_methods");
  const matchingAccounts = (accountsRes.data ?? []).filter((a) =>
    form.method === "cash" ? a.type === "cash" : a.type !== "cash",
  );

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={direction === "in" ? "Receive payment" : "Pay supplier"} confirmSubmit={{ title: (direction === "in" ? "Receive payment" : "Pay supplier") + "?", body: `${inr(finalAmount)} ${direction === "in" ? "from" : "to"} ${party?.name ?? "the selected party"} will be recorded in the selected money account.`, confirmLabel: `Record ${inr(finalAmount)}` }}
      size="lg"
      submitLabel={`Record ${inr(finalAmount)}`}
      summary={<FormSummary rows={[
        { label: direction === "in" ? "Set against invoices" : "Set against bills", value: inr(allocSum) },
        ...(tdsSum > 0 ? [{ label: "TDS kept back", value: inr(tdsSum) }] : []),
        ...(onAccountLeft > 0 ? [{ label: "Stays as an advance", value: inr(onAccountLeft) }] : []),
        { label: direction === "in" ? "Received now" : "Paid now", value: inr(finalAmount), strong: true },
      ]}>{allocSum > finalAmount + 0.004 && <p className="mt-3 text-sm text-destructive">More is ticked than the amount. Raise the amount or untick something.</p>}</FormSummary>}
      disabled={!party || finalAmount <= 0 || allocSum > finalAmount + 0.004}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>(
          "/payments",
          {
            direction,
            party_id: party?.id,
            payment_date: form.payment_date,
            method: form.method,
            reference: form.reference || null,
            account_id: form.account_id ? Number(form.account_id) : undefined,
            location_id: form.location_id ?? undefined,
            cheque_date: form.method === "cheque" ? form.cheque_date : undefined,
            cheque_bank: form.method === "cheque" && form.cheque_bank ? form.cheque_bank : undefined,
            notes: form.notes || null,
            amount: finalAmount.toFixed(2),
            allocations: Object.entries(alloc)
              .filter(([, v]) => Number(v) > 0)
              .map(([id, v]) => ({
                doc_type: direction === "in" ? "invoice" : "supplier_bill",
                doc_id: Number(id),
                amount: Number(v).toFixed(2),
                tds: direction === "out" && Number(tdsMap[Number(id)] || 0) > 0 ? Number(tdsMap[Number(id)]).toFixed(2) : undefined,
              })),
          },
          { idempotencyKey },
        );
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title={direction === "in" ? "Money received" : "Money paid"} icon={HandCoins}>
        <Field label={direction === "in" ? "Customer" : "Supplier or job worker"} required>
          <PartyPicker
            value={party?.id}
            selectedLabel={party?.name}
            role={direction === "in" ? "customers" : undefined}
            onChange={(p) => setForm({ ...form, party: p ? { id: p.id, name: p.name } : null, docIds: [], alloc: {}, tdsMap: {} })}
          />
        </Field>
        <Field label="Amount" required hint={form.customAmount === "" && allocSum > 0 ? "The total of what is ticked below. Type to change it." : undefined}>
          <MoneyInput
            placeholder={allocSum > 0 ? String(allocSum) : "0.00"}
            value={form.customAmount}
            onChange={(v) => set("customAmount", v)}
          />
        </Field>
        <Field label="Mode" required className="sm:col-span-2">
          <ChoiceChips
            value={form.method}
            onChange={(v) => setForm({ ...form, method: String(v), account_id: "" })}
            options={paymentMethodOptions}
          />
        </Field>
        <PaymentReferenceFields form={form} setForm={setForm} section="reference" />
        <Field label="Date" required>
          <DateInput value={form.payment_date} onChange={(v) => set("payment_date", v)} presets={["today", "yesterday"]} />
        </Field>
        {form.method === "cheque" && (
          <>
            <Field label="Cheque date" required>
              <DateInput value={form.cheque_date} onChange={(v) => set("cheque_date", v)} presets={["today"]} />
            </Field>
            <Field label="Bank name">
              <Input value={form.cheque_bank} onChange={(e) => set("cheque_bank", e.target.value)} placeholder="HDFC Bank" />
            </Field>
          </>
        )}
        <Field label="Money account">
          <NativeSelect
            value={form.account_id}
            onChange={(v) => set("account_id", v)}
            placeholder="Usual account for this mode"
            options={matchingAccounts.map((a) => ({ value: String(a.id), label: `${a.name} (${a.code})` }))}
          />
        </Field>
      </FieldGroup>

      <FieldGroup title={direction === "in" ? "Invoices it pays" : "Bills it pays"} icon={ReceiptText} cols={1}
        hint={vendorTdsInfo ? `${vendorTdsInfo}. What you pay plus TDS settles the bill.` : "Tick what this money is for. Without a tick it stays as an advance."}>
        <MiniTable
          rows={docs.data ?? []}
          empty={party ? `No open ${direction === "in" ? "invoice" : "bill"}. The money stays as an advance.` : direction === "in" ? "Choose the customer first" : "Choose the supplier first"}
          columns={[
            {
              label: "",
              render: (d) => (
                <Checkbox
                  aria-label={`Pay ${d.doc_no}`}
                  checked={alloc[d.id] !== undefined}
                  onCheckedChange={(v) => {
                    const n = { ...alloc };
                    const t = { ...tdsMap };
                    if (v) {
                      const defTds = calcDefaultTds(d);
                      if (defTds > 0) t[d.id] = String(defTds);
                      n[d.id] = String(Math.max(0, Math.round((d.balance - defTds) * 100) / 100));
                    } else {
                      delete n[d.id];
                      delete t[d.id];
                    }
                    setForm({ ...form, alloc: n, tdsMap: t });
                  }}
                />
              ),
            },
            { label: direction === "in" ? "Invoice" : "Bill", render: (d) => <><strong>{d.doc_no}</strong><small className="block text-xs text-muted-foreground">{formatDate(d.doc_date)}</small></> },
            ...(direction === "out"
              ? [{ label: "Before GST", align: "right" as const, render: (d: OpenDoc) => inr(d.taxable ?? 0) }]
              : []),
            { label: "Balance", align: "right", render: (d) => inr(d.balance) },
            ...(direction === "out"
              ? [
                  {
                    label: "TDS",
                    width: "w-36",
                    align: "right" as const,
                    render: (d: OpenDoc) => (
                      <MoneyInput
                        className="h-8"
                        disabled={alloc[d.id] === undefined || !(d.tds_rate && d.tds_rate > 0)}
                        value={tdsMap[d.id] ?? ""}
                        onChange={(v) => {
                          const net = Math.max(0, Math.round((d.balance - Number(v || 0)) * 100) / 100);
                          setForm({ ...form, tdsMap: { ...tdsMap, [d.id]: v }, alloc: { ...alloc, [d.id]: String(net) } });
                        }}
                      />
                    ),
                  },
                ]
              : []),
            {
              label: direction === "out" ? "Pay now" : "Receive now",
              width: "w-36",
              align: "right",
              render: (d) => (
                <MoneyInput
                  className="h-8"
                  max={d.balance}
                  disabled={alloc[d.id] === undefined}
                  value={alloc[d.id] ?? ""}
                  onChange={(v) => set("alloc", { ...alloc, [d.id]: v })}
                />
              ),
            },
          ]}
        />
      </FieldGroup>

      <FieldGroup title="More details" collapsible summary={[form.notes && "Note", form.location_id && "Location"].filter(Boolean).join(" · ") || undefined}>
        {form.method !== "cheque" && (
          <Field label="Location">
            <LocationSelect value={form.location_id} onChange={(id) => set("location_id", id)} mine placeholder="Your usual location" />
          </Field>
        )}
        <PaymentReferenceFields form={form} setForm={setForm} section="notes" />
      </FieldGroup>
    </FormDialog>
  );
}

function AllocatePaymentDialog({
  payment,
  onClose,
  onDone,
}: {
  payment: PaymentDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const docs = useFetch<OpenDoc[]>("/outstanding", {
    tab: payment.direction === "in" ? "receivables" : "payables",
    party_id: payment.party_id,
    per_page: 200,
  });
  const [alloc, setAlloc] = useState<Record<number, string>>({});
  const [tdsMap, setTdsMap] = useState<Record<number, string>>({});
  const { options } = useReference();
  const paymentMethodOptions = options("payment_methods");
  const available = payment.unallocated ?? 0;
  const totalAlloc = Math.round(Object.values(alloc).reduce((s, v) => s + Number(v || 0), 0) * 100) / 100;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Allocate ${payment.payment_no} · ${payment.party_name}`} confirmSubmit={{ title: (`Allocate ${payment.payment_no} · ${payment.party_name}`) + "?", body: "This payment will be applied to the selected invoices and their outstanding balances will change.", confirmLabel: `Allocate ${inr(totalAlloc)}` }}
      description={`Unallocated on account: ${inr(available)} · Selected now: ${inr(totalAlloc)}`}
      size="lg"
      submitLabel={`Allocate ${inr(totalAlloc)}`}
      disabled={totalAlloc <= 0 || totalAlloc > available + 0.004}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/payments/${payment.id}/allocate`,
          {
            allocations: Object.entries(alloc)
              .filter(([, v]) => Number(v) > 0)
              .map(([id, v]) => ({
                doc_type: payment.direction === "in" ? "invoice" : "supplier_bill",
                doc_id: Number(id),
                amount: Number(v).toFixed(2),
                tds: payment.direction === "out" && Number(tdsMap[Number(id)] || 0) > 0 ? Number(tdsMap[Number(id)]).toFixed(2) : undefined,
              })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <MiniTable
        rows={docs.data ?? []}
        empty="No open documents for this party."
        columns={[
          {
            label: "",
            render: (d) => (
              <Checkbox
                checked={alloc[d.id] !== undefined}
                onCheckedChange={(v) => {
                  const n = { ...alloc };
                  if (v) {
                    const rem = Math.max(0, Math.round((available - totalAlloc) * 100) / 100);
                    n[d.id] = String(Math.min(d.balance, rem > 0 ? rem : d.balance));
                  } else {
                    delete n[d.id];
                  }
                  setAlloc(n);
                }}
              />
            ),
          },
          { label: "Document", render: (d) => d.doc_no },
          { label: "Date", render: (d) => formatDate(d.doc_date) },
          { label: "Due Balance", align: "right", render: (d) => inr(d.balance) },
          ...(payment.direction === "out"
            ? [
                {
                  label: "TDS (₹)",
                  width: "w-36",
                  align: "right" as const,
                  render: (d: OpenDoc) => (
                    <MoneyInput
                      className="h-8"
                      disabled={alloc[d.id] === undefined || !(d.tds_rate && d.tds_rate > 0)}
                      value={tdsMap[d.id] ?? ""}
                      onChange={(v) => setTdsMap({ ...tdsMap, [d.id]: v })}
                    />
                  ),
                },
              ]
            : []),
          {
            label: "Allocate (₹)",
            width: "w-36",
            align: "right",
            render: (d) => (
              <MoneyInput
                className="h-8"
                max={d.balance}
                disabled={alloc[d.id] === undefined}
                value={alloc[d.id] ?? ""}
                onChange={(v) => setAlloc({ ...alloc, [d.id]: v })}
              />
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function RefundPaymentDialog({
  payment,
  onClose,
  onDone,
}: {
  payment: PaymentDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { options } = useReference();
  const paymentMethodOptions = options("payment_methods");
  const available = payment.unallocated ?? 0;
  const [amount, setAmount] = useState(String(available));
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState(payment.method === "advance" ? "cash" : payment.method);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState(`Refund of ${payment.payment_no}`);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Refund ${payment.payment_no}`} confirmSubmit={{ title: (`Refund ${payment.payment_no}`) + "?", body: "The refund will return the entered amount to this party from the selected money account.", confirmLabel: `Refund ${inr(Number(amount || 0))}` }}
      description={`Return unallocated balance (up to ${inr(available)}) to ${payment.party_name}.`}
      size="md"
      submitLabel={`Refund ${inr(Number(amount || 0))}`}
      disabled={Number(amount) <= 0 || Number(amount) > available + 0.004}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/payments/${payment.id}/refund`,
          {
            amount: Number(amount).toFixed(2),
            payment_date: date,
            method,
            reference: reference || undefined,
            notes: notes || undefined,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Refund amount (₹)" required>
          <MoneyInput min={0.01} max={available} value={amount} onChange={setAmount} />
        </Field>
        <Field label="Refund date" required>
          <DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Method" required className="col-span-2">
          <ChoiceChips value={method} onChange={(v) => setMethod(String(v))} options={paymentMethodOptions} />
        </Field>
        <Field label="Reference" required={["upi", "bank", "cheque"].includes(method)}>
          <Input className="max-w-xs" value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Field label="Notes" className="col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </FormDialog>
  );
}

function PosSettlements({ myId }: { myId: number }) {
  const { can, user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const [nonce, setNonce] = useState(0);
  const list = useFetch<Settlement[]>("/pos-settlements", { per_page: 50, n: nonce });
  const upi = useFetch<UpiBill[]>(can(["payments.record", "settlements.approve"]) ? "/pos/bills" : null, { tab: "upi", per_page: 100, n: nonce });
  const [close, setClose] = useState(false);
  const act = async (path: string, body: object = {}) => {
    if (!(await confirmAction({ title: path.endsWith("/approve") ? "Approve this POS settlement?" : "Verify this UPI payment?", body: "The counted settlement or customer payment will be accepted in the accounts.", confirmLabel: path.endsWith("/approve") ? "Approve" : "Verify UPI" }))) return;
    try {
      const r = await api.post(path, body);
      toast.success(r.message ?? "Done");
      setNonce((n) => n + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div data-list-card="" className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
      {can("settlements.close") && (
        <Button onClick={() => setClose(true)}>
          <LockKeyhole className="h-4 w-4" /> Close POS day
        </Button>
      )}
      <MiniTable
        rows={list.data ?? []}
        defaultSort="business_date"
        defaultDir="desc"
        empty="No days closed yet"
        columns={[
          { label: "Day", sortKey: "business_date", render: (s) => `${formatDate(s.business_date)} · ${s.shift}` },
          { label: "Location", render: (s) => s.location_name },
          { label: "Cash expected / counted", align: "right", render: (s) => `${inr(s.expected_cash)} / ${inr(s.cash_counted)}` },
          { label: "UPI expected / total", align: "right", render: (s) => `${inr(s.expected_upi)} / ${inr(s.upi_total)}` },
          {
            label: "Variance",
            align: "right",
            render: (s) => (
              <span className={s.variance ? "font-semibold text-destructive" : "text-success"}>
                {inr(s.variance)}
                {s.variance_reason && <span className="block text-xs font-normal text-muted-foreground">{s.variance_reason}</span>}
              </span>
            ),
          },
          {
            label: "Closed by",
            render: (s) => (
              <span className="text-xs">
                {s.closed_by_name}
                {s.approved_by_name ? <span className="block text-muted-foreground">✓ {s.approved_by_name}</span> : null}
              </span>
            ),
          },
          {
            label: "Status",
            render: (s) => (
              <StatusBadge
                value={s.status === "closed" ? "pending" : "approved"}
                label={s.status === "closed" ? "Variance to approve" : "Balanced / approved"}
              />
            ),
          },
          {
            label: "",
            render: (s) =>
              s.status === "closed" && can("settlements.approve") && (s.closed_by !== myId || isOwner) ? (
                <Button size="sm" variant="outline" onClick={() => act(`/pos-settlements/${s.id}/approve`)}>
                  <ShieldCheck className="h-4 w-4" /> Approve
                </Button>
              ) : null,
          },
        ]}
      />
      {upi.data && (
        <>
          <h3 className="pt-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">UPI receipts to verify</h3>
          <MiniTable
            rows={upi.data}
            defaultSort="billed_at"
            defaultDir="desc"
            empty="Every UPI receipt is reconciled"
            columns={[
              {
                label: "Bill",
                render: (b) => (
                  <span>
                    {b.bill_no}
                    {b.offline && <span className="ml-1 text-xs text-warning">offline</span>}
                  </span>
                ),
              },
              { label: "When", sortKey: "billed_at", render: (b) => formatDateTime(b.billed_at) },
              { label: "Location", render: (b) => b.location_name },
              { label: "UPI", align: "right", render: (b) => inr(b.upi_amount) },
              { label: "Reference", render: (b) => b.upi_ref ?? "—" },
              {
                label: "",
                render: (b) => (
                  <Button size="sm" variant="outline" onClick={() => act(`/pos/bills/${b.id}/verify-upi`)}>
                    <CheckCircle2 className="h-4 w-4" /> Verified
                  </Button>
                ),
              },
            ]}
          />
        </>
      )}
      {close && <CloseDayDialog onClose={() => setClose(false)} onDone={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

function CloseDayDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<Record<string, any>>({
    location_id: null,
    business_date: todayIso(),
    shift: "day",
    opening_cash: "",
    cash_counted: "",
    upi_total: "",
    card_other: "",
    variance_reason: "",
  });
  const exp = useFetch<{
    bills: number;
    cash_sales: number;
    upi_sales: number;
    pos_cash_sales?: number;
    pos_upi_sales?: number;
    cash_refunds: number;
    upi_pending_verification: number;
    closed: boolean;
    advance_cash?: number;
    advance_refund_cash?: number;
    advance_upi?: number;
    advance_refund_upi?: number;
    expected_cash_extra?: number;
    expected_upi?: number;
    expected_card?: number;
    card_sales?: number;
    discounts?: number;
    order_payments?: { cash: number; upi: number; card: number };
    overnight_shifts?: boolean;
    open_shifts?: string[];
    from_shifts?: { shifts: number; opening_cash: number; cash_counted: number; upi_total: number; card_other: number } | null;
  }>(f.location_id ? "/pos-settlements/expected" : null, { location_id: f.location_id, date: f.business_date });
  const e = exp.data;
  // The same sums the server uses (ShiftController::dayClose): advances and the shifts' paid in / out / drops count too.
  const expectedCash = Number(f.opening_cash || 0) + (e?.cash_sales ?? 0) - (e?.cash_refunds ?? 0) + (e?.advance_cash ?? 0) - (e?.advance_refund_cash ?? 0) + (e?.expected_cash_extra ?? 0);
  const expectedUpi = e?.expected_upi ?? ((e?.upi_sales ?? 0) + (e?.advance_upi ?? 0) - (e?.advance_refund_upi ?? 0));
  const expectedCard = e?.expected_card ?? e?.card_sales ?? 0;
  const variance =
    Number(f.cash_counted || 0) - expectedCash + (Number(f.upi_total || 0) - expectedUpi) + (Number(f.card_other || 0) - expectedCard);
  // The day starts from what the closed shifts counted, so the drawer is not counted twice (the manager checks it).
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  useEffect(() => {
    const fs = e?.from_shifts;
    const key = `${f.location_id}|${f.business_date}`;
    if (!fs || filledFrom === key) return;
    setF((cur) => ({ ...cur, opening_cash: String(fs.opening_cash), cash_counted: String(fs.cash_counted), upi_total: String(fs.upi_total), card_other: String(fs.card_other) }));
    setFilledFrom(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e?.from_shifts, f.location_id, f.business_date]);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Close POS day" confirmSubmit={{ title: ("Close POS day") + "?", body: "The POS day will be closed using the entered cash and payment totals.", confirmLabel: "Close day" }}
      size="lg"
      submitLabel="Close day"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          "/pos-settlements",
          {
            ...f,
            opening_cash: f.opening_cash || 0,
            card_other: f.card_other || 0,
            variance_reason: f.variance_reason || null,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-3 gap-3">
        <Field label="Location / shift" required>
          <LocationSelect value={f.location_id} onChange={(v) => setF({ ...f, location_id: v })} types={["shop", "stall"]} mine />
        </Field>
        <Field label="Business date" required>
          <DateInput value={f.business_date} onChange={(v) => setF({ ...f, business_date: v })} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Shift">
          <Input className="max-w-[10rem]" value={f.shift} onChange={(e) => setF({ ...f, shift: e.target.value })} />
        </Field>
      </div>
      {exp.data && (
        <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
          {exp.data.bills} bills · cash sales {inr(exp.data.pos_cash_sales ?? exp.data.cash_sales)} · cash refunds {inr(exp.data.cash_refunds)} · UPI{" "}
          {inr(exp.data.pos_upi_sales ?? exp.data.upi_sales)}
          {exp.data.discounts ? ` · discounts ${inr(exp.data.discounts)}` : ""}
          {exp.data.order_payments && ` · order cash ${inr(exp.data.order_payments.cash)} · order UPI ${inr(exp.data.order_payments.upi)} · order card ${inr(exp.data.order_payments.card)}`}
          {exp.data.upi_pending_verification ? ` · ${exp.data.upi_pending_verification} offline UPI to verify` : ""}
          {exp.data.closed ? " · already closed once today" : ""}
        </p>
      )}
      {e?.open_shifts && e.open_shifts.length > 0 && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">Close shift{e.open_shifts.length > 1 ? "s" : ""} {e.open_shifts.join(", ")} first (Sales → Shifts &amp; Cash).</p>
      )}
      {e?.overnight_shifts && <p className="text-xs text-muted-foreground">A shift crosses this business day. Enter the count for the selected day.</p>}
      {e?.from_shifts && filledFrom === `${f.location_id}|${f.business_date}` && (
        <p className="text-xs text-muted-foreground">Filled in from the {e.from_shifts.shifts} closed shift{e.from_shifts.shifts > 1 ? "s" : ""} of the day — check against the drawer and change if needed.</p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Opening cash">
          <MoneyInput value={f.opening_cash} onChange={(v) => setF({ ...f, opening_cash: v })} />
        </Field>
        <Field label="Cash counted" required hint={`Expected ${inr(expectedCash)}`}>
          <MoneyInput value={f.cash_counted} onChange={(v) => setF({ ...f, cash_counted: v })} />
        </Field>
        <Field label="UPI total" required hint={`Expected ${inr(expectedUpi)}`}>
          <MoneyInput value={f.upi_total} onChange={(v) => setF({ ...f, upi_total: v })} />
        </Field>
        <Field label="Card / other" hint={`Expected ${inr(expectedCard)}`}>
          <MoneyInput value={f.card_other} onChange={(v) => setF({ ...f, card_other: v })} />
        </Field>
      </div>
      <p className={`text-sm font-semibold ${Math.abs(variance) > 0.004 ? "text-destructive" : "text-success"}`}>
        Variance {inr(variance)}
      </p>
      {Math.abs(variance) > 0.004 && (
        <Field label="Variance reason" required>
          <Textarea rows={2} value={f.variance_reason} onChange={(e) => setF({ ...f, variance_reason: e.target.value })} />
        </Field>
      )}
    </FormDialog>
  );
}
