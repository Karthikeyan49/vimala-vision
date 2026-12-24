import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, FileText, IndianRupee, Plus, Search, ShoppingCart, Wallet } from "lucide-react";
import { toast } from "sonner";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormGrid, FormRow } from "@/components/FormGrid";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { downloadSaleInvoicePdf, type InvoiceKind } from "@/lib/mptvInvoicePdf";
import { useServerList } from "@/hooks/useServerList";
import { saleApi } from "@/lib/api/mptv/sales";
import { settingsApi } from "@/lib/api/settings";
import { dash, formatDate, humanise, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Sale, SalePaymentStatus } from "@/types/mptv/sales";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Sales — an ONT or a set-top box going to a customer.
 *
 * A sale is of a SPECIFIC unit, not of a quantity, so "which box does this
 * customer have" can be answered years later.
 *
 * PAYMENT IS NOT ONE WORD. Payments are lines, one per note and per method,
 * and cash or credit falls out of the arithmetic. Anything still owed stays in
 * the customer's dues until it is paid, here or on the Customer dues page.
 */
export default function Sales() {
  const navigate = useNavigate();
  const [paying, setPaying]       = useState<Sale | null>(null);
  const [printing, setPrinting]   = useState<{ sale: Sale; kind: InvoiceKind } | null>(null);

  const fetchSales = useCallback((params: Record<string, string>) => saleApi.list(params), []);
  const list = useServerList<Sale>(fetchSales, {
    defaultSort: "sold_on",
    defaultDir: "desc",
    filterKeys: ["payment_status", "status"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<Sale>> = [
    { key: "sale", label: "Sale", value: (r) => r.sale_code },
    { key: "bill", label: "Bill number", value: (r) => r.bill_number },
    { key: "customer", label: "Customer", value: (r) => r.party_name },
    { key: "code", label: "Customer code", value: (r) => r.party_code, offByDefault: true },
    { key: "date", label: "Date", value: (r) => r.sold_on },
    { key: "total", label: "Total", value: (r) => Number(r.total_amount ?? 0) },
    { key: "gross", label: "Gross", value: (r) => Number(r.gross_amount ?? r.total_amount ?? 0), offByDefault: true },
    { key: "discount", label: "Discount", value: (r) => Number(r.discount_amount ?? 0) },
    { key: "gst", label: "GST included", value: (r) => Number(r.gst_amount ?? 0) },
    { key: "paid", label: "Paid", value: (r) => Number(r.paid_amount ?? 0) },
    { key: "due", label: "Due", value: (r) => Number(r.amount_due ?? 0) },
    { key: "payment", label: "Payment", value: (r) => r.payment_status },
    { key: "status", label: "Status", value: (r) => r.status },

    /*
     * The rest of the sale. One row per sale, so item columns stay in the
     * Sales report, where a row is a line.
     */
    { key: "terms",    label: "Terms",    value: (r) => humanise(r.payment_mode), offByDefault: true },
    { key: "invoice_kind", label: "Invoice type", value: (r) => (r.invoice_kind ? humanise(r.invoice_kind) : ""), offByDefault: true },
    { key: "invoice_no",   label: "Invoice no",   value: (r) => r.invoice_no ?? "", offByDefault: true },
    { key: "confirmed_at", label: "Confirmed",    value: (r) => r.confirmed_at ?? "", offByDefault: true },
    { key: "invoiced_at",  label: "Invoiced",     value: (r) => r.invoiced_at ?? "", offByDefault: true },
    { key: "closed_at",    label: "Closed",       value: (r) => r.closed_at ?? "", offByDefault: true },
    { key: "voided_at",    label: "Voided",       value: (r) => r.voided_at ?? "", offByDefault: true },
    { key: "void_reason",  label: "Void reason",  value: (r) => r.void_reason ?? "", offByDefault: true },
    { key: "notes",        label: "Notes",        value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at",   label: "Recorded",     value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  const total = list.pagination?.total ?? list.rows.length;
  // Voided sales are shown but never counted — the money did not happen.
  const live  = list.rows.filter((s) => s.status !== "void");
  const value = live.reduce((sum, s) => sum + s.total_amount, 0);
  // Summed from what is actually OWED, not from sales whose mode says
  // "credit". A part-paid sale is credit for the unpaid half only, and the old
  // sum counted the whole thing — overstating the debt by everything the
  // customer had already handed over.
  const owed  = live.reduce((sum, s) => sum + s.amount_due, 0);
  const paid  = live.reduce((sum, s) => sum + s.paid_amount, 0);

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Sales Orders</h1>
          <p className="text-sm text-muted-foreground mt-1">
            ONTs and set-top boxes sold to customers — order, confirm, invoice, close.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/sales/new")}>
            <Plus className="h-4 w-4" /> New sales order
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More sales actions" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Orders" value={total.toLocaleString("en-IN")}
                  subtitle="on this page" icon={ShoppingCart} />
        <StatCard title="Value" value={inr(value)}
                  subtitle={paid > 0 ? `${inr(paid)} collected` : "voided sales excluded"}
                  icon={IndianRupee} accent="emerald" />
        <StatCard title="Still owed" value={inr(owed)}
                  subtitle={owed > 0 ? "on the customers' dues" : "nothing outstanding here"}
                  icon={Wallet} accent="amber" subtitleColor={owed > 0 ? "primary" : "muted"} />
      </div>

      <PrintInvoiceDialog
        target={printing}
        onOpenChange={(v) => { if (!v) setPrinting(null); }}
      />

      <TakePaymentDialog
        sale={paying}
        onOpenChange={(v) => { if (!v) setPaying(null); }}
        onSuccess={() => { setPaying(null); list.reload(); }}
      />


      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">
            {total.toLocaleString("en-IN")} sales
          </h2>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64" placeholder="Sale, bill or buyer…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.payment_status || "all"}
                    onValueChange={(v) => list.setFilter("payment_status", v)}>
              <SelectTrigger className="w-full sm:w-40"><SelectValue placeholder="All payments" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All payments</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
                <SelectItem value="part">Part paid</SelectItem>
                <SelectItem value="unpaid">Unpaid</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Sale"     sortKey="code"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Customer" sortKey="operator" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Date"     sortKey="sold_on"  activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-right py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Amount</th>
                <th className="text-right py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Paid</th>
                <th className="text-right py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Still owed</th>
                <SortableHeader label="Stage"    sortKey="status"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Payment</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground"></th>
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 9 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={9} message="No sales orders yet" />
              )}

              {!list.loading && list.rows.map((s) => (
                <tr key={s.id}
                    className={cn("border-b hover:bg-muted/30 transition-colors cursor-pointer",
                                  s.status === "void" && "opacity-55")}
                    onClick={() => navigate(`/sales/${s.id}`)}>
                  <td className="py-3 px-4 font-medium text-card-foreground">{s.sale_code}</td>
                  <td className="py-3 px-4 text-card-foreground">
                    <div data-list-cell="">
                      <ListAvatar name={s.party_name} id={s.customer_id ?? 0} />
                      <p>
                        <strong>{dash(s.party_name)}</strong>
                        <small>{s.party_code}</small>
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{formatDate(s.sold_on)}</td>
                  <td className="py-3 px-4 text-right text-card-foreground tabular-nums">{inr(s.total_amount)}</td>
                  <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                    {s.paid_amount > 0 ? inr(s.paid_amount) : "—"}
                  </td>
                  <td className={cn("py-3 px-4 text-right tabular-nums font-medium",
                                    s.amount_due > 0 ? "text-warning" : "text-muted-foreground")}>
                    {s.amount_due > 0 ? inr(s.amount_due) : "—"}
                  </td>
                  <td className="py-3 px-4"><SaleStageBadge status={s.status} /></td>
                  <td className="py-3 px-4"><PaymentStatusBadge status={s.payment_status} /></td>
                  <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1">
                      {/* A void order still prints — somebody has to be shown what
                          was cancelled — and the document says VOID across it.
                          Confirm, invoice, close and payments live on the order. */}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" title="Print"
                                  aria-label={`Print ${s.sale_code}`}>
                            <FileText className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => setPrinting({ sale: s, kind: "invoice" })}>
                            Invoice
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setPrinting({ sale: s, kind: "tax-invoice" })}>
                            Tax invoice
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Button variant="ghost" size="icon" title="Open order"
                              aria-label={`Open ${s.sale_code}`}
                              onClick={() => navigate(`/sales/${s.id}`)}>
                        <ArrowRight className="h-4 w-4 text-muted-foreground" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        {list.pagination && list.pagination.total_pages > 0 && (
          <div className="px-4 pb-4">
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel="sales"
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-sales"
        title="Sales"
        filename={`sales-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
        dateRange={{ label: "Sold on", value: (r) => r.sold_on }}
      />
    </RecordListPage>
  );
}

const PAYMENT_STATUS_STYLE: Record<SalePaymentStatus, string> = {
  paid:   "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20",
  part:   "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20",
  unpaid: "bg-red-50 text-red-600 border-red-200 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/20",
  void:   "bg-gray-100 text-gray-500 border-gray-200 dark:bg-gray-500/10 dark:text-gray-400 dark:border-gray-500/20",
  draft:  "bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-500/10 dark:text-slate-400 dark:border-slate-500/20",
};

const PAYMENT_STATUS_LABEL: Record<SalePaymentStatus, string> = {
  paid: "Paid", part: "Part paid", unpaid: "Unpaid", void: "Void", draft: "—",
};

function PaymentStatusBadge({ status }: { status: SalePaymentStatus }) {
  return (
    <Badge className={cn("border", PAYMENT_STATUS_STYLE[status] ?? "bg-muted text-muted-foreground")}>
      {PAYMENT_STATUS_LABEL[status] ?? status}
    </Badge>
  );
}

/** The order's stage in the pipeline: draft -> confirmed -> invoiced -> closed. */
export const SALE_STAGE_STYLE: Record<string, string> = {
  draft:     "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-500/10 dark:text-slate-300 dark:border-slate-500/20",
  confirmed: "bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/20",
  invoiced:  "bg-violet-50 text-violet-600 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-500/20",
  closed:    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20",
  void:      "bg-gray-100 text-gray-500 border-gray-200 dark:bg-gray-500/10 dark:text-gray-400 dark:border-gray-500/20",
};

export const SALE_STAGE_LABEL: Record<string, string> = {
  draft: "Sales Order", confirmed: "Confirmed", invoiced: "Invoiced", closed: "Closed", void: "Void",
};

export function SaleStageBadge({ status }: { status: string }) {
  return (
    <Badge className={cn("border capitalize", SALE_STAGE_STYLE[status] ?? "bg-muted text-muted-foreground")}>
      {SALE_STAGE_LABEL[status] ?? status}
    </Badge>
  );
}

/**
 * Printing one.
 *
 * The list row carries no line items — the endpoint that lists sales has no
 * business sending every line of every sale — so the document is built from a
 * fresh detail read. That read is also where the GSTIN and each
 * line's HSN come from, and a tax invoice without them is not a tax invoice.
 *
 * The inclusive/exclusive question is answered in Settings, not here.
 *
 * Getting it backwards changes every figure on the document by the GST rate,
 * and the answer is a property of how this office quotes rather than of this
 * sale — the same for every invoice the business will ever print. It used to be a
 * checkbox on this dialog, remembered in the clerk's own browser, which meant
 * two desks could print the same tax invoice with two different totals and
 * neither would know. It is one company-wide setting now, and this dialog
 * simply reports what it says.
 */

export function PrintInvoiceDialog({ target, onOpenChange }: {
  target: { sale: Sale; kind: InvoiceKind } | null;
  onOpenChange: (v: boolean) => void;
}) {
  // Defaults to inclusive while the setting loads, matching the server's own
  // default — a print started before the read lands still comes out right.
  const [inclusive, setInclusive] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    settingsApi.get()
      .then((cfg) => setInclusive(cfg.mptv_prices_include_gst !== false))
      .catch(() => undefined);
  }, [target]);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target) return;
    setBusy(true);
    try {
      // The full sale, with its lines, its payments and the tax fields.
      const full = await saleApi.get(target.sale.id);
      await downloadSaleInvoicePdf(full.data, {
        kind: target.kind,
        pricesIncludeGst: inclusive,
      });
      toast.success(target.kind === "tax-invoice" ? "Tax invoice downloaded" : target.kind === "order" ? "Sales order downloaded" : "Invoice downloaded");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not build the document");
    } finally {
      setBusy(false);
    }
  };

  const taxed = target?.kind === "tax-invoice";

  return (
    <FormDialogWrapper
      open={!!target}
      onOpenChange={onOpenChange}
      title={taxed ? `Tax invoice for ${target?.sale.sale_code ?? ""}`
        : target?.kind === "order" ? `Sales order ${target?.sale.sale_code ?? ""}`
        : `Invoice for ${target?.sale.sale_code ?? ""}`}
      saving={busy}
      onSubmit={run}
      submitLabel={busy ? "Building…" : "Download PDF"}
    >
      <p className="text-sm text-muted-foreground">
        {taxed
          ? "Carries both GSTINs, the HSN and rate on every line, and the tax split by state. Lines with no rate of their own use the tenant default from Settings."
          : target?.kind === "order"
            ? "The order as agreed, on the letterhead with the terms — for the customer to check before it is invoiced."
            : "A plain counter bill — what was sold and what it came to. No tax fields."}
      </p>

      {/* Reported, not asked. Nothing to decide here — the answer is the same
          for every invoice this company prints, and it lives in Settings. */}
      {taxed && (
        <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
          {inclusive
            ? "Prices on this sale are treated as GST-inclusive, so the tax is worked back out of each amount and the total matches what the customer pays."
            : "Prices on this sale are treated as GST-exclusive, so the tax is added to each amount and the total comes out higher than the figures typed on the sale."}
          {" "}Change this in Settings.
        </p>
      )}
    </FormDialogWrapper>
  );
}

/**
 * Money arriving against a sale after the fact.
 *
 * This is the other half of part-payment: the ₹3,400 that went on the
 * customer's account in March turns up in April, sometimes in pieces. Each
 * payment posts its own credit to their ledger, so the balance falls the day
 * the money arrives rather than the day somebody remembers to settle it.
 */
export function TakePaymentDialog({ sale, onOpenChange, onSuccess }: {
  sale: Sale | null;
  onOpenChange: (v: boolean) => void;
  onSuccess: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Cash");
  const [reference, setRef] = useState("");
  const [date, setDate]     = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sale) return;
    // Pre-filled with the whole outstanding amount, because settling in full is
    // the common case and typing it again is just a chance to typo it.
    setAmount(sale.amount_due > 0 ? sale.amount_due.toFixed(2) : "");
    setMethod("Cash"); setRef(""); setDate(new Date().toISOString().slice(0, 10));
  }, [sale]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sale) return;
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) { toast.error("Amount has to be more than zero"); return; }
    if (value - sale.amount_due > 0.005) {
      toast.error(`Only ${inr(sale.amount_due)} is outstanding on ${sale.sale_code}`);
      return;
    }
    if (!method.trim()) { toast.error("Say how it was paid"); return; }

    setSaving(true);
    try {
      await saleApi.addPayment(sale.id, {
        amount: value, method: method.trim(), reference: reference.trim(), paid_on: date,
      });
      const left = Math.round((sale.amount_due - value) * 100) / 100;
      toast.success(left > 0.005
        ? `${inr(value)} recorded — ${inr(left)} still owed`
        : `${inr(value)} recorded — ${sale.sale_code} is settled`);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the payment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialogWrapper
      open={!!sale}
      onOpenChange={onOpenChange}
      title={`Payment against ${sale?.sale_code ?? ""}`}
      saving={saving}
      onSubmit={submit}
      submitLabel="Record payment"
    >
      <FormGrid>
        <FormRow
          label="Amount (₹)"
          required
          htmlFor="sp-amount"
          hint={sale ? `${inr(sale.amount_due)} of ${inr(sale.total_amount)} is still outstanding.` : undefined}
        >
          <Input id="sp-amount" type="number" min={0} step="0.01" className="sm:w-48"
                 value={amount} onChange={(e) => setAmount(e.target.value)} />
        </FormRow>

        <FormRow label="Method" required>
          <CreatableCombobox
            optionsKey="mptv_payment_method"
            value={method}
            onChange={setMethod}
            placeholder="Cash, UPI, cheque…"
            className="sm:w-56"
          />
        </FormRow>

        <FormRow label="Reference" htmlFor="sp-ref" hint="UTR, cheque number — whatever identifies the transfer.">
          <Input id="sp-ref" value={reference} onChange={(e) => setRef(e.target.value)} />
        </FormRow>

        <FormRow label="Date" htmlFor="sp-date">
          <Input id="sp-date" type="date" className="sm:w-48"
                 value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
      </FormGrid>

      {sale && sale.payments.length > 0 && (
        <div className="rounded-lg border p-3">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
            Already paid
          </p>
          <ul className="space-y-1 text-sm">
            {sale.payments.map((p) => (
              <li key={p.id} className="flex justify-between gap-3">
                <span className="text-muted-foreground truncate">
                  {formatDate(p.paid_on)} · {p.method}{p.reference ? ` · ${p.reference}` : ""}
                </span>
                <span className="tabular-nums text-card-foreground shrink-0">{inr(p.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </FormDialogWrapper>
  );
}
