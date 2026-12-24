import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeftRight, IndianRupee, Loader2, Plus, Repeat, Search, Wallet } from "lucide-react";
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
import { useServerList } from "@/hooks/useServerList";
import { machineApi } from "@/lib/api/mptv/machines";
import { operatorApi } from "@/lib/api/mptv/operators";
import { productApi } from "@/lib/api/mptv/products";
import { operatorDuesApi } from "@/lib/api/mptv/sales";
import { formatDate, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { Operator } from "@/types/mptv/operators";
import type { Product } from "@/types/mptv/products";
import type { LedgerKind, OperatorDueRow, OperatorLedger } from "@/types/mptv/sales";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SegmentedTabs } from "@/components/SegmentedTabs";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Operator dues — what operators owe MP TV, and the box swaps behind it.
 *
 * THE SIGN IS THE MEANING and this page must never hide it:
 *   positive  the operator owes MP TV
 *   negative  MP TV owes the operator, usually because they were paid cash
 *             instead of being given a replacement box
 *
 * So a negative balance is drawn as "we owe them", not as a smaller debt with
 * a minus sign somebody will read past. Every balance here is summed from the
 * ledger on read — nothing is stored, so a corrected line corrects the total.
 */
/**
 * Which side of the book is being read.
 *
 * MP TV sells to two kinds of party and both can run a balance: operators, who
 * take boxes on credit, and direct customers. The ledger has carried a
 * `customer_id` since migration 174 — but this page only ever joined
 * `operators`, so a customer who owed money appeared on no screen at all. The
 * balances were real; there was simply nowhere to look at them.
 */
type Party = "operator" | "customer";

export default function OperatorDues() {
  const navigate = useNavigate();
  const [operators, setOperators] = useState<Operator[]>([]);
  const [opening, setOpening]     = useState<OperatorDueRow | null>(null);
  const [swapOpen, setSwapOpen]   = useState(false);
  const [party, setParty]         = useState<Party>("operator");

  const fetchDues = useCallback(
    (params: Record<string, string>) => operatorDuesApi.list(params),
    [],
  );
  const list = useServerList<OperatorDueRow>(fetchDues, {
    defaultSort: "balance",
    defaultDir: "desc",
    filterKeys: ["outstanding", "party"],
  });

  // The tab IS a filter, so it goes through the same machinery as the others —
  // that way switching tabs resets to page 1 and re-runs the search, instead of
  // asking page 4 of the operators for customers who are not there.
  useEffect(() => { list.setFilter("party", party); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [party]);

  const isOperator = party === "operator";
  const noun  = isOperator ? "operator" : "customer";
  const nouns = isOperator ? "operators" : "customers";

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<OperatorDueRow>> = [
    { key: "operator", label: isOperator ? "Operator" : "Customer", value: (r) => r.name },
    { key: "code", label: isOperator ? "TCCL ID" : "Customer code", value: (r) => r.operator_code },
    { key: "area", label: "Area", value: (r) => r.area },
    { key: "last", label: "Last entry", value: (r) => r.last_entry },
    { key: "balance", label: "Balance", value: (r) => Number(r.balance ?? 0) },

    /*
     * The Operator dues report reads the LEDGER — one row per entry, with the
     * date, the kind, the reference and the signed amount. This page is one
     * row per party with their standing balance, so the two answer different
     * questions off the same data and neither can be folded into the other.
     *
     * What this page CAN carry and did not: the phone (the number somebody
     * rings about the balance) and how many entries are behind it — a ₹4,000
     * balance made of one charge reads very differently from one made of
     * forty. Both already come back on the row.
     */
    { key: "phone",   label: "Phone",   value: (r) => r.phone ?? "", offByDefault: true },
    { key: "entries", label: "Entries", value: (r) => Number(r.entry_count ?? 0), offByDefault: true },
    // Which way it points, in words. A minus sign in a spreadsheet column is
    // easy to read past, and reading it the wrong way means chasing somebody
    // MP TV owes money to.
    { key: "direction", label: "Direction",
      value: (r) => (r.balance > 0 ? "Owes MP TV" : r.balance < 0 ? "MP TV owes" : "Settled"),
      offByDefault: true },
  ];

  useEffect(() => {
    operatorApi.list({ status: "active", per_page: "all" })
      .then((r) => setOperators(r.data ?? [])).catch(() => undefined);
  }, []);

  // Owed-to-us and owed-by-us are reported separately. Netting them into one
  // figure would let a large debt and a large credit cancel into a reassuring
  // zero that describes nobody's actual position.
  const owedToUs = list.rows.filter((r) => r.balance > 0).reduce((s, r) => s + r.balance, 0);
  const owedByUs = list.rows.filter((r) => r.balance < 0).reduce((s, r) => s + r.balance, 0);

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Dues</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Credit sales, cash paid in place of a replacement box, and what is
            still outstanding either way — for operators and direct customers.
          </p>
        </div>
        {/*
          * Adjustment log and Box replacement used to sit here as two more
          * top-level buttons. Both are operator-only errands taken on one
          * account, not on this whole page, and having them here made the
          * header of a read-only balance list look like a form. They live in
          * the ⋮ menu now — one route away, and out of the way.
          */}
        <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More dues actions">
          <DropdownMenuItem onClick={() => navigate("/sales/replacements")}>
            <ArrowLeftRight className="h-4 w-4" /> Adjustment log
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSwapOpen(true)}>
            <Plus className="h-4 w-4" /> Box replacement
          </DropdownMenuItem>
        </ExportMenu>
      </div>

      <SegmentedTabs
        tabs={[
          { value: "operator" as const, label: "Operators" },
          { value: "customer" as const, label: "Customers" },
        ]}
        value={party}
        onChange={(v) => setParty(v as Party)}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title={isOperator ? "Operators with a balance" : "Customers with a balance"}
                  value={String(list.rows.length)}
                  subtitle="on this page" icon={Wallet} />
        <StatCard title="Owed to MP TV" value={inr(owedToUs)}
                  subtitle="credit sales not yet settled" icon={IndianRupee}
                  subtitleColor={owedToUs > 0 ? "primary" : "muted"} />
        <StatCard title="MP TV owes" value={inr(Math.abs(owedByUs))}
                  subtitle={owedByUs < 0 ? "cash promised in place of a box" : "nothing outstanding"}
                  icon={IndianRupee} subtitleColor={owedByUs < 0 ? "primary" : "muted"} />
      </div>

      <ReplacementDialog
        open={swapOpen}
        onOpenChange={setSwapOpen}
        operators={operators}
        onSuccess={() => { setSwapOpen(false); list.reload(); }}
      />

      <LedgerDialog
        row={opening}
        onOpenChange={(v) => { if (!v) setOpening(null); }}
        onChanged={() => list.reload()}
      />

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">Balances</h2>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64"
                     placeholder={isOperator ? "Operator name or code…" : "Customer name or code…"}
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.outstanding || "all"}
                    onValueChange={(v) => list.setFilter("outstanding", v)}>
              <SelectTrigger className="w-full sm:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{isOperator ? "All operators" : "All customers"}</SelectItem>
                <SelectItem value="1">Still owed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label={isOperator ? "Operator" : "Customer"} sortKey="operator" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Area</th>
                <SortableHeader label="Last entry" sortKey="last"  activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Balance"  sortKey="balance" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 4 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow
                  colSpan={4}
                  message={isOperator
                    ? "No operator owes anything, and nothing is owed to one"
                    : "No customer owes anything, and nothing is owed to one"}
                />
              )}

              {/* The party travels with the id. Both tabs list rows whose ids
                  come from different tables, so a bare id opened whichever
                  operator happened to share the number with the customer that
                  was clicked. */}
              {!list.loading && list.rows.map((r) => (
                <tr key={r.id} className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/sales/dues/${r.id}?party=${party}`))}>
                  <td className="py-3 px-4 text-card-foreground">
                    <div data-list-cell="">
                      <ListAvatar name={r.name} id={r.id} />
                      <p>
                        <strong>{r.name}</strong>
                        <small>{r.operator_code}</small>
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{r.area}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {r.last_entry ? formatDate(r.last_entry) : "—"}
                  </td>
                  <td className="py-3 px-4">
                    <BalanceCell balance={r.balance} />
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
              itemLabel={nouns}
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-operator-dues"
        title={isOperator ? "Operator dues" : "Customer dues"}
        filename={`mptv-operator-dues-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}

/**
 * A balance, said in words as well as in figures.
 *
 * "−₹1,200" and "₹1,200" differ by one character and mean opposite things, so
 * the direction is spelled out rather than left to a minus sign.
 */
function BalanceCell({ balance }: { balance: number }) {
  if (balance === 0) return <span className="text-muted-foreground">settled</span>;
  const theyOwe = balance > 0;
  return (
    <span className={cn("tabular-nums font-medium",
                        theyOwe ? "text-warning" : "text-success")}>
      {inr(Math.abs(balance))}
      <span className="block text-xs font-normal text-muted-foreground">
        {theyOwe ? "they owe us" : "we owe them"}
      </span>
    </span>
  );
}

const KIND_LABELS: Record<LedgerKind, string> = {
  sale:         "Credit sale",
  cash_in_lieu: "Cash instead of a box",
  settlement:   "Payment received",
  adjustment:   "Adjustment",
};

/** One operator's ledger, oldest first, with somewhere to post a payment. */
function LedgerDialog({ row, onOpenChange, onChanged }: {
  row: OperatorDueRow | null;
  onOpenChange: (v: boolean) => void;
  onChanged: () => void;
}) {
  const [ledger, setLedger]   = useState<OperatorLedger | null>(null);
  const [loading, setLoading] = useState(false);
  const [kind, setKind]       = useState<"settlement" | "adjustment">("settlement");
  const [amount, setAmount]   = useState("");
  const [notes, setNotes]     = useState("");
  const [saving, setSaving]   = useState(false);

  const load = useCallback((id: number) => {
    setLoading(true);
    operatorDuesApi.get(id)
      .then((r) => setLedger(r.data))
      .catch((err) => toast.error(err instanceof Error ? err.message : "Could not load the ledger"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!row) { setLedger(null); return; }
    setKind("settlement"); setAmount(""); setNotes("");
    load(row.id);
  }, [row, load]);

  const post = async () => {
    if (!row) return;
    const n = Number(amount);
    if (!Number.isFinite(n) || n === 0) { toast.error("Enter an amount"); return; }
    if (kind === "adjustment" && !notes.trim()) {
      toast.error("An adjustment needs a note saying why");
      return;
    }
    setSaving(true);
    try {
      const res = await operatorDuesApi.addEntry(row.id, {
        kind, amount: n, notes: notes.trim(),
      });
      setLedger(res.data);
      setAmount(""); setNotes("");
      toast.success(kind === "settlement" ? "Payment recorded" : "Adjustment posted");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not post the entry");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!row} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{row?.name} · {row?.operator_code}</DialogTitle>
        </DialogHeader>

        <div className="rounded-lg border p-4 flex items-center justify-between">
          <span className="text-sm text-muted-foreground">Outstanding</span>
          <BalanceCell balance={ledger?.balance ?? row?.balance ?? 0} />
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Date", "What", "Reference", "Sale / charge", "Payment / credit", "Balance due"].map((h) => (
                  <th key={h} className="text-left py-2.5 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 3 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="py-2.5 px-3"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}

              {!loading && (ledger?.entries.length ?? 0) === 0 && (
                <EmptyTableRow colSpan={6} message="Nothing on this ledger yet" />
              )}

              {!loading && ledger?.entries.map((e) => (
                <tr key={e.id} className="border-b">
                  <td className="py-2.5 px-3 text-muted-foreground">{formatDate(e.entry_date)}</td>
                  <td className="py-2.5 px-3 text-card-foreground">
                    {KIND_LABELS[e.kind] ?? e.kind}
                    {e.notes && <span className="block text-xs text-muted-foreground">{e.notes}</span>}
                  </td>
                  <td className="py-2.5 px-3 text-muted-foreground">{e.sale_code ?? e.reference ?? "—"}</td>
                  <td className="py-2.5 px-3 tabular-nums text-warning">
                    {e.amount > 0 ? inr(e.amount) : "—"}
                  </td>
                  <td className="py-2.5 px-3 tabular-nums text-success">
                    {e.amount < 0 ? inr(Math.abs(e.amount)) : "—"}
                  </td>
                  <td className="py-2.5 px-3 tabular-nums text-card-foreground">
                    {inr(Math.abs(e.balance_after))}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {e.balance_after > 0 ? "they owe us" : e.balance_after < 0 ? "we owe them" : "settled"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        <section className="space-y-3 border-t pt-4">
          <h3 className="text-sm font-semibold text-foreground">Post an entry</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>What happened</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as "settlement" | "adjustment")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="settlement">They paid</SelectItem>
                  <SelectItem value="adjustment">Adjustment</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="due-amount">Amount (₹)</Label>
              <Input id="due-amount" type="number" step="0.01" value={amount}
                     onChange={(e) => setAmount(e.target.value)} />
              {kind === "settlement" && (
                <p className="text-xs text-muted-foreground">
                  Enter what they handed over. It reduces the balance either way.
                </p>
              )}
              {kind === "adjustment" && (
                <p className="text-xs text-muted-foreground">
                  Positive increases what they owe; negative reduces it.
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="due-notes">Note</Label>
              <Input id="due-notes" value={notes} onChange={(e) => setNotes(e.target.value)}
                     placeholder={kind === "adjustment" ? "Required" : "Optional"} />
            </div>
          </div>
        </section>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Close</Button>
          <Button disabled={saving} onClick={post}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Posting…</> : "Post entry"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Recording a box swap, or the cash that sometimes stands in for one.
 *
 * The old box can be named by a bare number rather than picked from stock: an
 * operator's existing box very often predates this system, and refusing the
 * record because we never sold them that box just means it goes unrecorded.
 */
/** Exported so the register page records from the same form, not a copy of it. */
export function ReplacementDialog({ open, onOpenChange, operators, onSuccess }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  operators: Operator[];
  onSuccess: () => void;
}) {
  const [operatorId, setOperatorId] = useState("");
  const [mode, setMode]         = useState<"swap" | "cash">("swap");
  // The old box is named one of two ways: PICK one of ours that the operator
  // is holding, or TYPE a number for a box that was never ours. Picking wins
  // when both are set — a chosen unit is the exact row, a typed string is a
  // guess at it.
  const [oldUnitId, setOldUnitId] = useState("");
  const [oldSerial, setOldSerial] = useState("");
  const [newUnitId, setNewUnitId] = useState("");
  const [cash, setCash]         = useState("");
  const [date, setDate]         = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes]       = useState("");
  const [stock, setStock]       = useState<Machine[]>([]);
  const [held, setHeld]         = useState<Machine[]>([]);
  // What a TYPED old box is, so the unit it becomes in Old stock is named.
  const [items, setItems]       = useState<Product[]>([]);
  const [oldItemId, setOldItemId] = useState("");
  const [saving, setSaving]     = useState(false);

  useEffect(() => {
    if (!open) return;
    setOperatorId(""); setMode("swap"); setOldUnitId(""); setOldSerial(""); setNewUnitId("");
    setCash(""); setDate(new Date().toISOString().slice(0, 10)); setNotes("");
    setHeld([]); setOldItemId("");
    machineApi.list({ inventory_class: "stock", status: "in_stock", per_page: "all" })
      .then((r) => setStock(r.data ?? []))
      .catch(() => setStock([]));
    productApi.list({ is_active: "1", per_page: "all" })
      .then((r) => setItems(((r.data ?? []) as Product[]).filter((p) => p.is_serialised)))
      .catch(() => setItems([]));
  }, [open]);

  // What THIS operator is holding, so the old box can be picked rather than
  // typed. Re-read whenever the operator changes; cleared when none is chosen.
  useEffect(() => {
    if (!operatorId) { setHeld([]); setOldUnitId(""); return; }
    machineApi.list({ inventory_class: "stock", held_by_operator: operatorId, per_page: "all" })
      .then((r) => setHeld(r.data ?? []))
      .catch(() => setHeld([]));
    setOldUnitId("");
  }, [operatorId]);

  const stockOptions: ComboOption[] = useMemo(
    () => stock.map((m) => ({
      value: String(m.id),
      label: `${m.machine_id} · ${m.item_type || m.model}`,
      hint: m.serial_no ? `SN ${m.serial_no}` : undefined,
      meta: m.mac_address || undefined,
    })),
    [stock],
  );

  const heldOptions: ComboOption[] = useMemo(
    () => held.map((m) => ({
      value: String(m.id),
      label: `${m.machine_id} · ${m.item_type || m.model}`,
      hint: m.serial_no ? `SN ${m.serial_no}` : undefined,
      meta: m.mac_address || undefined,
    })),
    [held],
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!operatorId) { toast.error("Which operator?"); return; }
    if (!oldUnitId && !oldSerial.trim()) {
      toast.error("Say which box is coming back — pick one of theirs, or type its number");
      return;
    }
    if (mode === "swap" && !newUnitId) { toast.error("Pick the box going out"); return; }
    if (mode === "cash" && !(Number(cash) > 0)) { toast.error("A cash payout needs an amount"); return; }

    setSaving(true);
    try {
      const created = await operatorDuesApi.createReplacement({
        operator_id: Number(operatorId),
        mode,
        // A picked unit is the exact row; a typed number is looked up and, when
        // it was never ours, becomes a unit. Either way it lands in Old stock.
        old_unit_id: oldUnitId ? Number(oldUnitId) : null,
        old_serial: oldUnitId ? "" : oldSerial.trim(),
        // A typed box becomes a unit in Old stock; this names it. Left blank,
        // it takes the item of the box going out on a swap.
        old_product_id: !oldUnitId && oldItemId ? Number(oldItemId) : null,
        new_unit_id: mode === "swap" ? Number(newUnitId) : null,
        // Cash-only: the payout to the operator. Swap: optional cash COLLECTED
        // from the operator on top of the box (0 when it is a box-only swap).
        cash_amount: Number(cash) || 0,
        replaced_on: date,
        notes: notes.trim(),
      });
      const res = created.data;
      const where = res?.old_code ? ` — ${res.old_code} is in Old stock` : "";
      toast.success((mode === "swap"
        ? (Number(cash) > 0
            ? `Replacement recorded — ₹${Number(cash).toLocaleString("en-IN")} collected`
            : "Replacement recorded")
        : "Cash payout recorded — it reduces what they owe") + where);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record it");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Box replacement</DialogTitle></DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label>Operator</Label>
            <RecordCombobox
              options={operators.map(operatorOption)}
              value={operatorId}
              onChange={setOperatorId}
              placeholder="Whose box? (name or TCCL ID)"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Old box coming back</Label>
              {/* Two ways to name it. Pick one of ours that this operator is
                  holding — that box goes back into stock on a swap — or, for a
                  box that was never ours, type its number below. */}
              <RecordCombobox
                options={heldOptions}
                value={oldUnitId}
                onChange={(v) => { setOldUnitId(v); if (v) setOldSerial(""); }}
                placeholder={
                  !operatorId
                    ? "Pick the operator first"
                    : heldOptions.length ? "Pick one of theirs — serial, MAC or code…" : "None of ours on record with them"
                }
              />
              <Input
                value={oldSerial}
                onChange={(e) => { setOldSerial(e.target.value); if (e.target.value) setOldUnitId(""); }}
                placeholder="…or type a number for a box that was never ours"
                disabled={!!oldUnitId}
              />
              {!oldUnitId && oldSerial.trim() && (
                <Select value={oldItemId || "auto"} onValueChange={(v) => setOldItemId(v === "auto" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="What is it?" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">
                      {mode === "swap" ? "Same item as the replacement box" : "Returned box (item not known)"}
                    </SelectItem>
                    {items.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <p className="text-xs text-muted-foreground">
                Either way the box goes to Old stock on the Stock page — held off the shelf until it is
                sent to service, refurbished or scrapped.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="repl-date">Date</Label>
              <Input id="repl-date" type="date" value={date}
                     onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>What they got</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as "swap" | "cash")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="swap">
                  <span className="inline-flex items-center gap-2"><Repeat className="h-3.5 w-3.5" /> A replacement box</span>
                </SelectItem>
                <SelectItem value="cash">
                  <span className="inline-flex items-center gap-2"><ArrowLeftRight className="h-3.5 w-3.5" /> Cash instead</span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode === "swap" ? (
            <>
              <div className="space-y-1.5">
                <Label>Replacement box</Label>
                <RecordCombobox
                  options={stockOptions}
                  value={newUnitId}
                  onChange={setNewUnitId}
                  placeholder={stockOptions.length ? "Serial, MAC or unit code…" : "Nothing in stock"}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="repl-extra-cash">Additional cash from operator (₹)</Label>
                <Input id="repl-extra-cash" type="number" min={0} step="0.01" value={cash}
                       onChange={(e) => setCash(e.target.value)} placeholder="0" />
                <p className="text-xs text-muted-foreground">
                  Optional — cash the operator pays on top of the swap (an
                  out-of-warranty or upgrade charge). Leave blank for a box-only swap.
                </p>
              </div>
            </>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="repl-cash">Cash paid (₹)</Label>
              <Input id="repl-cash" type="number" min={0} step="0.01" value={cash}
                     onChange={(e) => setCash(e.target.value)} />
              <p className="text-xs text-muted-foreground">
                This reduces what the operator owes MP TV. If they owe nothing,
                the balance goes negative and the Dues list says we owe them.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="repl-notes">Notes</Label>
            <Textarea id="repl-notes" rows={2} value={notes}
                      onChange={(e) => setNotes(e.target.value)} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving}
                    onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Record it"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
