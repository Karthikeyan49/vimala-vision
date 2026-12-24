import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeftRight, ArrowRight, FileText, IndianRupee, Loader2, Plus, Search, ShoppingCart, Trash2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { operatorOption } from "@/lib/operatorOption";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { downloadSaleInvoicePdf, type InvoiceKind } from "@/lib/mptvInvoicePdf";
import { useServerList } from "@/hooks/useServerList";
import { useAuth } from "@/contexts/AuthContext";
import { ReplacementDialog } from "@/pages/OperatorDues";
import { machineApi } from "@/lib/api/mptv/machines";
import { operatorApi } from "@/lib/api/mptv/operators";
import { productApi } from "@/lib/api/mptv/products";
import { saleApi } from "@/lib/api/mptv/sales";
import { settingsApi } from "@/lib/api/settings";
import { dash, formatDate, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { Operator } from "@/types/mptv/operators";
import type { Product } from "@/types/mptv/products";
import type { Sale, SalePaymentInput, SalePaymentStatus } from "@/types/mptv/sales";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Sales — an ONT or a set-top box going to an operator.
 *
 * A sale is of a SPECIFIC unit, not of a quantity. "Which box does this
 * operator have" has to be answerable years later, when the warranty claim
 * arrives, and a count cannot answer it.
 *
 * PAYMENT IS NOT ONE WORD. The old form asked "cash or credit" and most days
 * the honest answer is neither: the operator hands over ₹2,000 of a ₹5,400
 * sale, some of it in notes and some by UPI, and the rest goes on their
 * account. Recording that as "cash" loses the ₹3,400 debt; recording it as
 * "credit" loses the ₹2,000 already collected.
 *
 * So payments are LINES, like the units are — one per note and per method —
 * and cash/credit is what falls out of the arithmetic rather than a question
 * anybody is asked. Anything still owed posts to the operator's ledger and
 * stays in their balance until it is paid, here or on the Dues page.
 */
export default function Sales() {
  const navigate = useNavigate();
  const location = useLocation();
  const creatingOnPage = location.pathname === "/sales/new";
  const { modules } = useAuth();
  const canBoxAdjust = modules === null || modules.includes("box_replacements");
  const [operators, setOperators] = useState<Operator[]>([]);
  const [boxAdjustOpen, setBoxAdjustOpen] = useState(false);
  const [formOpen, setFormOpen]   = useState(false);
  const [paying, setPaying]       = useState<Sale | null>(null);
  const [printing, setPrinting]   = useState<{ sale: Sale; kind: InvoiceKind } | null>(null);

  const fetchSales = useCallback((params: Record<string, string>) => saleApi.list(params), []);
  const list = useServerList<Sale>(fetchSales, {
    defaultSort: "sold_on",
    defaultDir: "desc",
    filterKeys: ["payment_status", "status", "operator_id"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<Sale>> = [
    { key: "sale", label: "Sale", value: (r) => r.sale_code },
    { key: "bill", label: "Bill number", value: (r) => r.bill_number },
    { key: "operator", label: "Sold to", value: (r) => r.party_name ?? r.operator_name },
    { key: "code", label: "Code", value: (r) => r.party_tccl ?? r.party_code ?? r.operator_code, offByDefault: true },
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
     * ── The rest of the sale ───────────────────────────────────────────────
     *
     * The Sales report and this export answer at DIFFERENT GRAINS, and that is
     * deliberate: the report is one row per LINE — item, serial, quantity,
     * rate — and this is one row per sale. A three-line sale cannot be written
     * onto one row without either repeating the sale three times or silently
     * dropping two of its lines, so the item columns stay in the report where
     * a row means a line.
     *
     * What the report offers ABOUT THE SALE, though, belongs here too, and did
     * not exist on this list: where the buyer is, the terms, and the invoice
     * trail. All of it is already on the row.
     */
    { key: "party_type", label: "Buyer type", value: (r) => humanise(r.party_type ?? "operator"), offByDefault: true },
    { key: "tccl",     label: "TCCL ID",  value: (r) => r.party_tccl ?? "", offByDefault: true },
    { key: "area",     label: "Area",     value: (r) => r.operator_area ?? "", offByDefault: true },
    { key: "hub",      label: "Hub",      value: (r) => r.hub_name ?? "", offByDefault: true },
    { key: "district", label: "District", value: (r) => r.hub_district ?? "", offByDefault: true },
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

  useEffect(() => {
    operatorApi.list({ status: "active", per_page: "all" })
      .then((r) => setOperators(r.data ?? [])).catch(() => undefined);
  }, []);

  const total = list.pagination?.total ?? list.rows.length;
  // Voided sales are shown but never counted — the money did not happen.
  const live  = list.rows.filter((s) => s.status !== "void");
  const value = live.reduce((sum, s) => sum + s.total_amount, 0);
  // Summed from what is actually OWED, not from sales whose mode says
  // "credit". A part-paid sale is credit for the unpaid half only, and the old
  // sum counted the whole thing — overstating the debt by everything the
  // operator had already handed over.
  const owed  = live.reduce((sum, s) => sum + s.amount_due, 0);
  const paid  = live.reduce((sum, s) => sum + s.paid_amount, 0);

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Sales Orders</h1>
          <p className="text-sm text-muted-foreground mt-1">
            ONTs and set-top boxes going out to operators — order, confirm, invoice, close.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canBoxAdjust && (
            <Button variant="outline" onClick={() => setBoxAdjustOpen(true)}>
              <ArrowLeftRight className="h-4 w-4" /> Box adjustment
            </Button>
          )}
          <Button onClick={() => navigate("/sales/new")}>
            <Plus className="h-4 w-4" /> New sales order
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More sales actions" />
        </div>
      </div>

      {/* The box-adjustment feature, reachable from Sales too — a swap or a cash
          payout, the same register as under Sales › Box Adjustments. Shown only
          when this login can use it. */}
      <ReplacementDialog
        open={boxAdjustOpen}
        onOpenChange={setBoxAdjustOpen}
        operators={operators}
        onSuccess={() => { setBoxAdjustOpen(false); toast.success("Recorded"); }}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Orders" value={total.toLocaleString("en-IN")}
                  subtitle="on this page" icon={ShoppingCart} />
        <StatCard title="Value" value={inr(value)}
                  subtitle={paid > 0 ? `${inr(paid)} collected` : "voided sales excluded"}
                  icon={IndianRupee} accent="emerald" />
        <StatCard title="Still owed" value={inr(owed)}
                  subtitle={owed > 0 ? "on the operators' ledgers" : "nothing outstanding here"}
                  icon={Wallet} accent="amber" subtitleColor={owed > 0 ? "primary" : "muted"} />
      </div>

      <SaleForm
        open={creatingOnPage || formOpen}
        pageMode={creatingOnPage}
        onOpenChange={(open) => {
          if (open) return;
          if (creatingOnPage) navigate("/sales", { replace: true });
          else setFormOpen(false);
        }}
        operators={operators}
        onSuccess={() => {
          if (creatingOnPage) navigate("/sales", { replace: true });
          else setFormOpen(false);
          list.reload();
        }}
      />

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
                <SortableHeader label="Operator" sortKey="operator" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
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
                      <ListAvatar name={s.party_name ?? s.operator_name} id={s.operator_id ?? s.customer_id ?? 0} />
                      <p>
                        <strong>{dash(s.party_name ?? s.operator_name)}</strong>
                        <small>{s.party_tccl ?? s.party_code ?? s.operator_code}</small>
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
        filename={`mptv-sales-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
        dateRange={{ label: "Sold on", value: (r) => r.sold_on }}
      />
    </RecordListPage>
  );
}

/**
 * One line of a sale being drafted.
 *
 * Two kinds, and they behave differently: a serialised unit IS one thing, so
 * it has no quantity, and a catalogue item is measured, so it must have one.
 * Both come off stock when the sale is recorded — the unit by its status, the
 * item by a closed issue written against it.
 */
type Line =
  | { kind: "unit"; unit_id: number; label: string; uom: string; unit_price: string; gst: string }
  | {
      kind: "product"; product_id: number; label: string; unit: string;
      quantity: string; unit_price: string;
      /** What can go out today. Ordering more than this is allowed — see below. */
      on_hand: number;
      /** Counted in boxes with serials, rather than measured off a reel. */
      serialised: boolean;
      gst: string;
    }
  | {
      /*
       * Out of stock, ordered anyway against a serial we do not physically
       * hold yet — a TEMPORARY placeholder. It becomes a real on_order unit on
       * save, shows as temporary in inventory, counts toward no stock figure,
       * and cannot be confirmed until a received box takes its place.
       */
      kind: "temp"; product_id: number; label: string; serial: string;
      uom: string; unit_price: string; gst: string;
    };

/** The unit of measure shown per line — a box is sold "per unit". */
const uomOf = (l: Line): string =>
  l.kind === "product" ? (l.unit || "unit") : (l.uom || "unit");

/** GST rate on a line, as a number. */
const gstPctOf = (l: Line): number => Number(l.gst) || 0;

/**
 * What is available to sell of a catalogue item, right now.
 *
 * A serialised item's shelf is its UNITS — boxes in `machines` — and
 * `on_hand` cannot see them: that figure is `stock_qty` minus issues, which
 * describes cable measured off a reel and says nothing about how many modems
 * are on the rack. `serialised_free` is the count of units nobody has put on
 * an order yet, which is the only number that answers "can I sell one".
 */
const availableOf = (p: Product): number =>
  p.is_serialised
    ? (p.serialised_free ?? p.serialised_in_stock ?? 0)
    : (p.on_hand ?? p.stock_qty ?? 0);

/** One payment being drafted. Amounts stay strings until they are sent. */
type PayLine = { key: number; amount: string; method: string; reference: string; paid_on: string };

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

function SaleForm({ open, onOpenChange, operators, onSuccess, pageMode = false }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  operators: Operator[];
  onSuccess: () => void;
  pageMode?: boolean;
}) {
  const [operatorId, setOperatorId] = useState("");
  const [soldOn, setSoldOn]         = useState(new Date().toISOString().slice(0, 10));
  const [pays, setPays]             = useState<PayLine[]>([]);
  const [notes, setNotes]           = useState("");
  const [lines, setLines]           = useState<Line[]>([]);
  const [available, setAvailable]   = useState<Machine[]>([]);
  const [items, setItems]           = useState<Product[]>([]);
  const [picking, setPicking]       = useState("");
  const [pickingItem, setPickItem]  = useState("");
  const [tempProduct, setTempProduct] = useState("");
  const [tempSerial, setTempSerial]   = useState("");
  const [saving, setSaving]         = useState(false);

  useEffect(() => {
    if (!open) return;
    setOperatorId(""); setSoldOn(new Date().toISOString().slice(0, 10));
    setPays([]); setNotes(""); setLines([]); setPicking(""); setPickItem("");
    setTempProduct(""); setTempSerial("");
    // Only units still in stock AND not already on somebody's order. A unit
    // stays in_stock while it sits on a draft order, so status alone offered
    // the same box twice and the clash only surfaced at the second confirm.
    // Voiding that order — or reverting it and dropping the line — puts the box
    // back on this list.
    machineApi.list({ inventory_class: "stock", status: "in_stock", sellable: "1", per_page: "all" })
      .then((r) => setAvailable(r.data ?? []))
      .catch(() => setAvailable([]));
    // The unserialised half — cable, connectors, splitters. Sold by the metre
    // and by the handful, and now taken off the shelf when they are.
    productApi.list({ is_active: "1", per_page: "all" })
      .then((r) => setItems(r.data ?? []))
      .catch(() => setItems([]));
  }, [open]);

  const chosen = useMemo(
    () => new Set(lines.filter((l) => l.kind === "unit").map((l) => l.unit_id)),
    [lines],
  );

  const unitOptions: ComboOption[] = useMemo(
    () => available
      .filter((m) => !chosen.has(m.id))
      .map((m) => ({
        value: String(m.id),
        label: `${m.machine_id} · ${m.item_type || m.model}`,
        sublabel: [m.serial_no && `SN ${m.serial_no}`, m.mac_address].filter(Boolean).join(" · "),
      })),
    [available, chosen],
  );

  const itemOptions: ComboOption[] = useMemo(
    () => items.map((p) => {
      const free = availableOf(p);
      return {
        value: String(p.id),
        label: p.name,
        sublabel: [p.sku, p.category].filter(Boolean).join(" · ") || undefined,
        // Shown so the desk can see the shelf while it picks. Not a limit:
        // ordering more than is there is the ordinary way round — the order is
        // what the purchase gets made against.
        meta: free > 0
          ? `${free} ${p.is_serialised ? "on the shelf" : p.unit + " on hand"}`
          : "none on the shelf — to be bought",
      };
    }),
    [items],
  );

  const addLine = (id: string) => {
    const m = available.find((x) => String(x.id) === id);
    if (!m) return;
    setLines((ls) => [...ls, {
      kind: "unit",
      unit_id: m.id,
      label: `${m.machine_id} · ${m.item_type || m.model}${m.serial_no ? ` · SN ${m.serial_no}` : ""}`,
      uom: "unit",
      // Price and GST are the box's own, off the stock record. Both stay
      // editable on this order for discounts and negotiated rates.
      unit_price: m.unit_price ? String(m.unit_price) : "",
      gst: m.gst_rate != null ? String(m.gst_rate) : "",
    }]);
    setPicking("");
  };

  const addItem = (id: string) => {
    const p = items.find((x) => String(x.id) === id);
    if (!p) return;
    setLines((ls) => [...ls, {
      kind: "product",
      product_id: p.id,
      label: `${p.name}${p.sku ? ` · ${p.sku}` : ""}`,
      unit: p.unit,
      quantity: "1",
      unit_price: p.unit_price ? String(p.unit_price) : "",
      // The shelf, not everything ever received. This read `p.stock_qty`, which
      // counts stock already out in a van: the picker offered 17 GPON Modems
      // while 13 were on the shelf. A serialised item is counted off its units
      // instead — see availableOf().
      on_hand: availableOf(p),
      serialised: !!p.is_serialised,
      gst: p.gst_rate != null ? String(p.gst_rate) : "",
    }]);
    setPickItem("");
  };

  /*
   * A serialised item ordered against a serial we do not physically hold —
   * the temporary line. It names the catalogue product and a typed serial;
   * the server turns it into an on_order placeholder unit on save.
   */
  const addTemp = () => {
    const p = items.find((x) => String(x.id) === tempProduct);
    const serial = tempSerial.trim();
    if (!p) { toast.error("Pick the item first"); return; }
    if (!p.is_serialised) { toast.error(`${p.name} is not serial-tracked — add it by quantity instead`); return; }
    if (!serial) { toast.error("Type the temporary serial"); return; }
    setLines((ls) => [...ls, {
      kind: "temp",
      product_id: p.id,
      label: `${p.name}${p.sku ? ` · ${p.sku}` : ""} · SN ${serial}`,
      serial,
      uom: "unit",
      unit_price: p.unit_price ? String(p.unit_price) : "",
      gst: p.gst_rate != null ? String(p.gst_rate) : "",
    }]);
    setTempProduct(""); setTempSerial("");
  };

  const patchLine = (i: number, patch: Partial<Extract<Line, { kind: "product" }>> & { unit_price?: string; gst?: string }) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } as Line : l)));

  // unit_price and gst live on every kind of line, so their setters are not
  // limited to product lines the way quantity is.
  const setField = (i: number, key: "unit_price" | "gst", v: string) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [key]: v } as Line : l)));
  const setPrice = (i: number, v: string) => setField(i, "unit_price", v);
  const setGst   = (i: number, v: string) => setField(i, "gst", v);

  /** How much of a line the shelf cannot cover yet. Zero when it can. */
  const shortBy = (l: Line): number =>
    l.kind === "product"
      ? Math.max(0, Math.round(((Number(l.quantity) || 0) - l.on_hand) * 1000) / 1000)
      : 0;

  /** A box (serial or temporary) is one thing; an item is a quantity at a price. */
  const lineAmount = (l: Line) =>
    l.kind === "product"
      ? (Number(l.quantity) || 0) * (Number(l.unit_price) || 0)
      : Number(l.unit_price) || 0;

  /** GST worked out on the line amount, at the line's own rate. */
  const gstAmount = (l: Line) => Math.round(lineAmount(l) * gstPctOf(l)) / 100;

  // The order value MP TV records is the ex-GST sum, unchanged: the ledger and
  // dues track that, and the invoice applies GST at print time per the company
  // setting. GST is shown here so the desk sees the tax and the with-tax total,
  // but what is saved and what payments net against is still the ex-GST figure.
  const total    = Math.round(lines.reduce((s, l) => s + lineAmount(l), 0) * 100) / 100;
  const gstTotal = Math.round(lines.reduce((s, l) => s + gstAmount(l), 0) * 100) / 100;
  const withGst  = Math.round((total + gstTotal) * 100) / 100;
  const paid  = pays.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const due   = Math.round((total - paid) * 100) / 100;

  const addPay = (amount = "") => setPays((ps) => [...ps, {
    key: Date.now() + ps.length,
    amount,
    method: "Cash",
    reference: "",
    paid_on: soldOn,
  }]);
  const setPay = (key: number, patch: Partial<PayLine>) =>
    setPays((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!operatorId)     { toast.error("Which operator is this going to?"); return; }
    if (lines.length === 0) { toast.error("Add at least one unit or item"); return; }
    for (const [i, l] of lines.entries()) {
      const p = Number(l.unit_price);
      if (!Number.isFinite(p) || p < 0) { toast.error(`Line ${i + 1} needs a price`); return; }
      if (l.kind === "product") {
        const q = Number(l.quantity);
        if (!Number.isFinite(q) || q <= 0) { toast.error(`Line ${i + 1} needs a quantity above zero`); return; }
        /*
         * Ordering more than is on the shelf is NOT refused here, and is not
         * refused by the server either any more.
         *
         * It used to be both, which made an order for something out of stock
         * impossible to write down — and that is the ordinary way round: the
         * operator asks, the order is raised, and the stock is bought against
         * it. What the shelf does still decide is CONFIRMING, because that is
         * the moment the goods leave; a short order simply waits in draft
         * until the rest arrives. The banner below says so on the way in.
         */
      }
    }

    for (const [i, l] of lines.entries()) {
      if (l.kind === "temp" && !l.serial.trim()) {
        toast.error(`Line ${i + 1}: type the temporary serial, or remove the line`);
        return;
      }
      if (l.kind !== "product" || !l.serialised) continue;
      const q = Number(l.quantity);
      if (Math.abs(q - Math.round(q)) > 1e-9) {
        // Half a set-top box is not a thing anybody can hand over, and the
        // server refuses it too — better to say so before the form is sent.
        toast.error(`Line ${i + 1}: ${l.label} is tracked by serial, so it is sold in whole units`);
        return;
      }
    }

    const payments: SalePaymentInput[] = [];
    for (const [i, p] of pays.entries()) {
      const amount = Number(p.amount);
      // A row left blank is not an error — the form offers an empty line and
      // refusing to save because of it would be the form arguing with itself.
      if (!p.amount.trim()) continue;
      if (!Number.isFinite(amount) || amount <= 0) { toast.error(`Payment ${i + 1} needs an amount above zero`); return; }
      if (!p.method.trim()) { toast.error(`Payment ${i + 1} needs a method`); return; }
      payments.push({
        amount, method: p.method.trim(), reference: p.reference.trim(), paid_on: p.paid_on || soldOn,
      });
    }
    if (paid - total > 0.005) {
      toast.error(`Payments come to ${inr(paid)}, more than the ${inr(total)} sale`);
      return;
    }

    setSaving(true);
    try {
      await saleApi.create({
        operator_id: Number(operatorId),
        sold_on: soldOn,
        // Sent for the server's benefit and immediately overruled by it: the
        // mode is derived from what is actually left owing, so the two can
        // never disagree.
        payment_mode: due > 0.005 ? "credit" : "cash",
        notes: notes.trim(),
        items: lines.map((l) => {
          if (l.kind === "unit")  return { unit_id: l.unit_id, unit_price: Number(l.unit_price) || 0, gst_rate: l.gst === "" ? null : Number(l.gst) };
          // A temporary line names the product and a serial we do not hold yet;
          // the server makes the placeholder unit and links it.
          if (l.kind === "temp")  return { product_id: l.product_id, temp_serial: l.serial.trim(), unit_price: Number(l.unit_price) || 0, gst_rate: l.gst === "" ? null : Number(l.gst) };
          return { product_id: l.product_id, quantity: Number(l.quantity) || 0, unit_price: Number(l.unit_price) || 0, gst_rate: l.gst === "" ? null : Number(l.gst) };
        }),
        payments,
      });
      toast.success("Sales order created — confirm it to move the stock");
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the sale");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent className={pageMode ? "h-[100dvh] max-h-none max-w-none overflow-y-auto rounded-none border-0" : "max-w-2xl max-h-[90vh] overflow-y-auto"}>
        <DialogHeader><DialogTitle>New sales order</DialogTitle></DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Operator</Label>
              <RecordCombobox
                options={operators.map(operatorOption)}
                value={operatorId}
                onChange={setOperatorId}
                placeholder="Who is buying? (name or TCCL ID)"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sale-date">Date</Label>
              <Input id="sale-date" type="date" value={soldOn}
                     onChange={(e) => setSoldOn(e.target.value)} />
            </div>
          </div>

          <section className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">What is going out</h3>
              <span className="text-sm text-muted-foreground tabular-nums">{inr(total)}</span>
            </div>

            {lines.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Nothing added yet. Pick a stock box by serial, add an item by quantity,
                or — if it is not in stock — add it against a temporary serial.
              </p>
            ) : (
              <ScrollableX>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      {["Item", "Type", "Unit", "Qty", "Rate (₹)", "GST %", "GST (₹)", "Amount", ""].map((h, k) => (
                        <th key={k} className={cn(
                          "py-2 px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                          k >= 3 && k <= 7 ? "text-right" : "text-left",
                        )}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={l.kind === "unit" ? `u${l.unit_id}` : `${l.kind}-${l.product_id}-${i}`}
                          className="border-b align-top">
                        <td className="py-2 px-2 min-w-[12rem]">
                          <p className="text-card-foreground">{l.label}</p>
                          {l.kind === "product" && shortBy(l) > 0 && (
                            // Amber, not blocking: the order may run ahead of the
                            // stock, and confirming is what waits on it.
                            <p className="text-xs text-warning">{shortBy(l)} short, buy before confirming</p>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          {l.kind === "temp"
                            ? <Badge className="border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20">Temporary</Badge>
                            : <span className="text-muted-foreground">Stock</span>}
                        </td>
                        <td className="py-2 px-2 text-muted-foreground whitespace-nowrap">{uomOf(l)}</td>
                        <td className="py-2 px-2 text-right">
                          {l.kind === "product" ? (
                            <Input aria-label={`Qty for ${l.label}`} className="w-20 text-right ml-auto"
                                   type="number" min={0} step={l.serialised ? "1" : "0.001"}
                                   value={l.quantity}
                                   onChange={(e) => patchLine(i, { quantity: e.target.value })} />
                          ) : (
                            <span className="tabular-nums text-muted-foreground">1</span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right">
                          <Input aria-label={`Rate for ${l.label}`} className="w-24 text-right ml-auto"
                                 type="number" min={0} step="0.01"
                                 value={l.unit_price} onChange={(e) => setPrice(i, e.target.value)} />
                        </td>
                        <td className="py-2 px-2 text-right">
                          <Input aria-label={`GST % for ${l.label}`} className="w-16 text-right ml-auto"
                                 type="number" min={0} max={100} step="0.01"
                                 value={l.gst} onChange={(e) => setGst(i, e.target.value)} />
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-muted-foreground whitespace-nowrap">{inr(gstAmount(l))}</td>
                        <td className="py-2 px-2 text-right tabular-nums text-card-foreground whitespace-nowrap">{inr(lineAmount(l))}</td>
                        <td className="py-2 px-2 text-right">
                          <Button type="button" variant="ghost" size="icon"
                                  aria-label={`Remove ${l.label}`}
                                  onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t">
                      <td colSpan={6} className="py-2 px-2 text-right text-muted-foreground">Subtotal</td>
                      <td className="py-2 px-2 text-right tabular-nums text-muted-foreground whitespace-nowrap">{inr(gstTotal)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-card-foreground whitespace-nowrap">{inr(total)}</td>
                      <td />
                    </tr>
                    <tr>
                      <td colSpan={7} className="py-2 px-2 text-right font-medium text-muted-foreground">Total incl. GST</td>
                      <td className="py-2 px-2 text-right font-semibold tabular-nums text-card-foreground whitespace-nowrap">{inr(withGst)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </ScrollableX>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Add a stock box</Label>
                <RecordCombobox
                  options={unitOptions}
                  value={picking}
                  onChange={addLine}
                  placeholder={unitOptions.length ? "Serial, MAC or unit code…" : "Nothing in stock to sell"}
                />
                <p className="text-xs text-muted-foreground">A numbered box on the shelf — one box, one row.</p>
              </div>
              <div className="space-y-1.5">
                <Label>Add an item</Label>
                <RecordCombobox
                  options={itemOptions}
                  value={pickingItem}
                  onChange={addItem}
                  placeholder={itemOptions.length ? "Cable, connector, splitter…" : "No sales items"}
                />
                <p className="text-xs text-muted-foreground">
                  By quantity. Unit and price come from the item, and it may be
                  ordered before it is in stock.
                </p>
              </div>
            </div>

            {/*
              * Out of stock, ordered anyway. Pick the catalogue item and type a
              * temporary serial: the order can be raised now, the box shows as
              * TEMPORARY, counts toward no stock figure, and the order cannot be
              * confirmed until a received box takes its place.
              */}
            <div className="rounded-lg border border-dashed p-3 space-y-2">
              <Label className="text-xs">Not in stock? Order against a temporary serial</Label>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[12rem]">
                  <RecordCombobox
                    options={itemOptions.filter((o) => {
                      const p = items.find((x) => String(x.id) === o.value);
                      return p?.is_serialised;
                    })}
                    value={tempProduct}
                    onChange={setTempProduct}
                    placeholder="Which serial-tracked item…"
                  />
                </div>
                <div className="w-40">
                  <Input value={tempSerial} onChange={(e) => setTempSerial(e.target.value)}
                         placeholder="Temporary serial" />
                </div>
                <Button type="button" variant="outline" size="sm" onClick={addTemp}
                        disabled={!tempProduct || !tempSerial.trim()}>
                  <Plus className="h-4 w-4" /> Add
                </Button>
              </div>
            </div>
          </section>

          <section className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Order total</h3>
              <span className="text-sm font-semibold tabular-nums text-card-foreground">{inr(total)}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              A new order is a <span className="font-medium">draft</span> — nothing leaves the shelf
              and nothing is owed until you confirm it. Payments are recorded on the order once it
              is confirmed.
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="sale-notes">Notes</Label>
              <Textarea id="sale-notes" rows={2} value={notes}
                        onChange={(e) => setNotes(e.target.value)} />
            </div>
          </section>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving}
                    onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Create order"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Printing one.
 *
 * The list row carries no line items — the endpoint that lists sales has no
 * business sending every line of every sale — so the document is built from a
 * fresh detail read. That read is also where the operator's GSTIN and each
 * line's HSN come from, and a tax invoice without them is not a tax invoice.
 *
 * The inclusive/exclusive question is answered in Settings, not here.
 *
 * Getting it backwards changes every figure on the document by the GST rate,
 * and the answer is a property of how this office quotes rather than of this
 * sale — the same for every invoice MP TV will ever print. It used to be a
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
            ? "The order as agreed, on the letterhead with the terms — for the operator or customer to check before it is invoiced."
            : "A plain counter bill — what was sold and what it came to. No tax fields."}
      </p>

      {/* Reported, not asked. Nothing to decide here — the answer is the same
          for every invoice this company prints, and it lives in Settings. */}
      {taxed && (
        <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
          {inclusive
            ? "Prices on this sale are treated as GST-inclusive, so the tax is worked back out of each amount and the total matches what the operator pays."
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
 * operator's account in March turns up in April, sometimes in pieces. Each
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
