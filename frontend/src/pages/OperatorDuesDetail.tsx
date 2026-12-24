import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Hash, IndianRupee, Loader2, MapPin, Phone, Plus, Receipt, Trash2, UserRound, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { InlineField } from "@/components/InlineField";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { PaginationBar } from "@/components/PaginationBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { operatorDuesApi, saleApi } from "@/lib/api/mptv/sales";
import { publishDataChange } from "@/lib/dataRefresh";
import { dash, formatDate, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { LedgerKind, LedgerParty, OperatorLedger, Sale } from "@/types/mptv/sales";
import { SaleStageBadge } from "@/pages/Sales";

/**
 * One party's dues — built on the vendor detail page, because it is the same
 * page pointed the other way.
 *
 * The vendor page answers "what do we owe this supplier, against which orders,
 * and how do I pay some of it off". This answers the sell-side version of all
 * three: what an operator or a direct customer owes MP TV, the sales orders
 * behind it, and one place to take money against them.
 *
 * ## Why it was rebuilt rather than tidied
 *
 * It had a ledger, a list of orders, and a box for typing an amount into. What
 * it did not have was the shape of the vendor page: no figures at the top, so
 * "how much have they ever bought" had to be added up by eye; no paging inside
 * the cards, so a year of ledger lines pushed the orders off the screen; and no
 * way to say WHICH order a payment was against — money went onto the account as
 * a loose settlement and the orders it paid off stayed showing as owed.
 *
 * ## Money lands on the ORDERS, not on the account
 *
 * A payment entered here posts against the specific sales orders it settles,
 * one call per order, exactly as the vendor page allocates across purchase
 * orders. Each of those posts its own ledger line, so the balance still comes
 * out of the ledger and nothing here is a stored total. Only when the party has
 * no order outstanding does the plain settlement box appear — there is nothing
 * to allocate to, and the money is still theirs to pay in.
 *
 * THE SIGN IS THE MEANING (migration 156, and the vendor page says the same):
 * positive means they owe MP TV, negative means MP TV owes them, usually
 * because they were paid cash instead of being given a replacement box. Nothing
 * here may ABS() a balance to make it tidy.
 */

const KIND_LABELS: Record<LedgerKind, string> = {
  sale:         "Credit sale",
  cash_in_lieu: "Cash instead of a box",
  settlement:   "Payment received",
  adjustment:   "Adjustment",
};

function balanceWords(balance: number): { text: string; tone: string } {
  if (Math.abs(balance) < 0.005) return { text: "Settled", tone: "text-muted-foreground" };
  return balance > 0
    ? { text: `${inr(balance)} — they owe us`, tone: "text-warning" }
    : { text: `${inr(Math.abs(balance))} — we owe them`, tone: "text-success" };
}

/** A draft owes nothing yet, and a voided order never did. */
const isLive = (s: Sale) => s.status !== "void" && s.status !== "draft";

export default function OperatorDuesDetail() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();

  // Which book this is. The list's Customers tab links here with a CUSTOMER
  // id, and reading it as an operator id opened whichever operator happened to
  // share the number — so the party travels in the URL, not by assumption.
  const party: LedgerParty = search.get("party") === "customer" ? "customer" : "operator";

  const [ledger, setLedger] = useState<OperatorLedger | null>(null);
  const [orders, setOrders] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [payOpen, setPayOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [l, s] = await Promise.allSettled([
        operatorDuesApi.get(id, party),
        saleApi.list({ [party === "customer" ? "customer_id" : "operator_id"]: String(id), per_page: "all" }),
      ]);
      if (l.status === "fulfilled") setLedger(l.value.data);
      else toast.error("Could not load the ledger");
      if (s.status === "fulfilled") setOrders(s.value.data ?? []);
    } finally {
      setLoading(false);
    }
  }, [id, party]);

  useEffect(() => { void load(); }, [load]);

  // A page each, kept apart: the two cards are read independently, so moving
  // through the ledger must not send the orders back to their first page.
  const ledgerPaging = useCardPagedRows(ledger?.entries ?? []);
  const orderPaging  = useCardPagedRows(orders);

  /*
   * The three figures at the top, all summed from what is on the page.
   *
   * Voided orders are counted nowhere: a voided sale is one that did not
   * happen. Drafts are counted nowhere either — nothing has left the shelf and
   * nothing is owed until an order is confirmed, so putting a draft into
   * "bought" would report money that may never be asked for.
   */
  const live   = useMemo(() => orders.filter(isLive), [orders]);
  const bought = live.reduce((sum, s) => sum + s.total_amount, 0);
  const paid   = live.reduce((sum, s) => sum + s.paid_amount, 0);
  const owing  = useMemo(() => live.filter((s) => s.amount_due > 0.005), [live]);

  if (loading || !ledger) return <PageLoadingSkeleton />;

  const op   = ledger.operator;
  const bal  = balanceWords(ledger.balance);
  const noun = party === "customer" ? "Customer" : "Operator";

  return (
    <RecordDetailPage>
      {/* A dues page is opened to answer one question — how much, and who do I
          ring about it — so the balance and the phone number lead. */}
      <RecordProfileHeader
        backTo="/sales/dues"
        backLabel="Dues"
        crumb={op.code || op.operator_code || op.name}
        icon={Wallet}
        eyebrow={op.code || op.operator_code}
        status={<Badge className={cn("border bg-card", bal.tone)}>{bal.text}</Badge>}
        title={op.name}
        subtitle={
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(op.area)}</span>
          </>
        }
        facts={[
          { icon: Wallet, label: "Balance", value: bal.text },
          {
            icon: Phone, label: "Phone", value: dash(op.phone),
            href: op.phone ? `tel:${op.phone}` : undefined,
          },
          { icon: Hash, label: party === "customer" ? "Customer code" : "TCCL ID", value: (op.code || op.operator_code) ?? "" },
          { icon: UserRound, label: "Account", value: noun },
        ]}
        actions={
          <Button size="sm" onClick={() => setPayOpen(true)}>
            <Plus className="h-4 w-4" /> Record payment
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard
          surface="tint" accent="sky"
          title="Sold to them"
          value={inr(bought)}
          subtitle={`${live.length} order${live.length === 1 ? "" : "s"} confirmed`}
          icon={Receipt}
        />
        <StatCard surface="tint" accent="violet" title="Paid" value={inr(paid)}
                  subtitle="received to date" icon={IndianRupee} />
        <StatCard
          surface="tint" accent="emerald"
          title={ledger.balance > 0 ? "They owe" : ledger.balance < 0 ? "We owe them" : "Balance"}
          value={ledger.balance === 0 ? "—" : inr(Math.abs(ledger.balance))}
          subtitle={ledger.balance > 0
            ? "still outstanding"
            : ledger.balance < 0 ? "paid ahead, or cash promised" : "nothing outstanding"}
          icon={Wallet}
          subtitleColor={ledger.balance !== 0 ? "primary" : "muted"}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Sales orders" subtitle="What they have bought, and what is still owed on it" bodyPadding="">
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Order", "Date", "Total", "Paid", "Owed", "Stage"].map((h, i) => (
                      <th key={h} className={cn(
                        "py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                        i >= 2 && i <= 4 ? "text-right" : "text-left",
                      )}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orders.length === 0 && (
                    <EmptyTableRow colSpan={6} message={`No sales orders for this ${noun.toLowerCase()}`} />
                  )}
                  {orderPaging.rows.map((s) => (
                    <tr key={s.id} className={cn(ROW_OPEN_CLASS, "border-b hover:bg-muted/30 transition-colors")}
                        {...rowOpenProps(() => navigate(`/sales/${s.id}`))}>
                      <td className="py-3 px-4 font-medium text-card-foreground">{s.sale_code}</td>
                      <td className="py-3 px-4 text-muted-foreground">{formatDate(s.sold_on)}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-card-foreground">{inr(s.total_amount)}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                        {s.paid_amount > 0 ? inr(s.paid_amount) : "—"}
                      </td>
                      <td className={cn("py-3 px-4 text-right tabular-nums",
                        s.amount_due > 0.005 ? "text-warning" : "text-muted-foreground")}>
                        {s.amount_due > 0.005 ? inr(s.amount_due) : "—"}
                      </td>
                      <td className="py-3 px-4"><SaleStageBadge status={s.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableX>
            {orderPaging.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={orderPaging.page}
                totalPages={orderPaging.totalPages}
                total={orderPaging.total}
                onPage={orderPaging.setPage}
                perPage={orderPaging.size}
                onPerPage={orderPaging.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="orders"
              />
            )}
          </SectionCard>

          <SectionCard
            title="Ledger"
            subtitle={`Oldest first. Sales and charges increase what the ${noun.toLowerCase()} owes; payments and credits reduce it`}
            bodyPadding=""
          >
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Date", "What", "Reference", "Sale / charge", "Payment / credit", `${noun} balance`].map((h, i) => (
                      <th key={h} className={cn(
                        "py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                        i >= 3 ? "text-right" : "text-left",
                      )}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ledger.entries.length === 0 && <EmptyTableRow colSpan={6} message="Nothing on this ledger yet" />}
                  {ledgerPaging.rows.map((e) => (
                    <tr key={e.id} className={cn("border-b", e.sale_id && "cursor-pointer hover:bg-muted/30")}
                        onClick={() => e.sale_id && navigate(`/sales/${e.sale_id}`)}>
                      <td className="py-3 px-4 text-muted-foreground">{formatDate(e.entry_date)}</td>
                      <td className="py-3 px-4 text-card-foreground">
                        {KIND_LABELS[e.kind] ?? e.kind}
                        {e.notes && <span className="block text-xs text-muted-foreground">{e.notes}</span>}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">{e.sale_code ?? e.reference ?? "—"}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-warning">
                        {e.amount > 0 ? inr(e.amount) : "—"}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-success">
                        {e.amount < 0 ? inr(Math.abs(e.amount)) : "—"}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-card-foreground">
                        {inr(Math.abs(e.balance_after))}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {e.balance_after > 0 ? `${noun.toLowerCase()} owes us` : e.balance_after < 0 ? `we owe the ${noun.toLowerCase()}` : "settled"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableX>
            {ledgerPaging.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={ledgerPaging.page}
                totalPages={ledgerPaging.totalPages}
                total={ledgerPaging.total}
                onPage={ledgerPaging.setPage}
                perPage={ledgerPaging.size}
                onPerPage={ledgerPaging.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="entries"
              />
            )}
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="Balance">
            <div className={cn("text-2xl font-bold tabular-nums", bal.tone)}>{bal.text}</div>
            <p className="text-xs text-muted-foreground mt-1">
              Summed from every ledger line — nothing here is a stored total.
            </p>
          </SectionCard>

          <SectionCard title={noun}>
            <DetailFieldGrid>
              <InlineField label="Name" display={dash(op.name)} />
              <InlineField label={party === "customer" ? "Customer code" : "TCCL ID"}
                           display={dash(op.code || op.operator_code)} />
              <InlineField label="Phone" display={dash(op.phone)} />
              <InlineField label="Area" display={dash(op.area)} />
              <InlineField label="Orders" display={String(live.length)} />
              <InlineField label="Outstanding orders" display={String(owing.length)} />
            </DetailFieldGrid>
          </SectionCard>

        </div>
      </div>

      <PaymentDialog
        open={payOpen}
        onOpenChange={setPayOpen}
        partyId={id ?? ""}
        party={party}
        outstanding={ledger.balance}
        orders={owing}
        onSaved={() => { setPayOpen(false); publishDataChange("operator-dues", "ledger", "sales"); void load(); }}
      />
    </RecordDetailPage>
  );
}

/**
 * Take money in — against the orders it settles wherever there are any.
 *
 * The mirror of the vendor page's payment dialog, and it works the same way for
 * the same reason: a payment that names no order reduces the balance and leaves
 * every order still reading "owed", so the next person to look cannot tell what
 * has been paid for.
 *
 * One call per order rather than one call for the lot. The endpoint that takes
 * a payment takes it against ONE sale — it checks the amount against that
 * sale's own outstanding and posts that sale's ledger line — so allocating
 * across three orders is three calls. They are sent in order and the result
 * says exactly how far it got, because a half-applied payment that reported
 * itself as failed would be entered twice by the next person.
 */
function PaymentDialog({ open, onOpenChange, partyId, party, outstanding, orders, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  partyId: string;
  party: LedgerParty;
  outstanding: number;
  orders: Sale[];
  onSaved: () => void;
}) {
  const [method, setMethod] = useState("");
  const [reference, setRef] = useState("");
  const [date, setDate]     = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes]   = useState("");
  const [amount, setAmount] = useState("");
  const [allocs, setAllocs] = useState<Array<{ sale: string; amount: string }>>([]);
  const [saving, setSaving] = useState(false);

  // A party with nothing outstanding still uses the plain amount box: there is
  // no order to allocate to, and money paid in advance is still money paid in.
  const useAlloc = orders.length > 0;

  useEffect(() => {
    if (!open) return;
    setMethod(""); setRef(""); setNotes(""); setAmount("");
    setDate(new Date().toISOString().slice(0, 10));
    setAllocs(orders.length ? [{ sale: String(orders[0].id), amount: "" }] : []);
  }, [open, orders]);

  const saleById = (id: string) => orders.find((s) => String(s.id) === id);
  const allocTotal = allocs.reduce((s, a) => s + (Number(a.amount) || 0), 0);

  const setAlloc = (i: number, key: "sale" | "amount", val: string) =>
    setAllocs((rows) => rows.map((r, x) => (x === i ? { ...r, [key]: val } : r)));
  const addAlloc = () => {
    const used = new Set(allocs.map((a) => a.sale));
    const next = orders.find((s) => !used.has(String(s.id)));
    if (!next) { toast.error("Every outstanding order is already on the list"); return; }
    setAllocs((rows) => [...rows, { sale: String(next.id), amount: "" }]);
  };
  const removeAlloc = (i: number) => setAllocs((rows) => rows.filter((_, x) => x !== i));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!method.trim()) { toast.error("Say how the payment was made"); return; }

    if (useAlloc) {
      const rows = allocs.filter((a) => a.sale && Number(a.amount) > 0);
      if (rows.length === 0) { toast.error("Enter an amount against at least one order"); return; }
      const seen = new Set<string>();
      for (const r of rows) {
        if (seen.has(r.sale)) { toast.error("The same order is listed twice"); return; }
        seen.add(r.sale);
        const s = saleById(r.sale);
        if (s && Number(r.amount) - s.amount_due > 0.005) {
          toast.error(`${s.sale_code}: only ${inr(s.amount_due)} is outstanding`); return;
        }
      }

      setSaving(true);
      let done = 0;
      try {
        for (const r of rows) {
          await saleApi.addPayment(Number(r.sale), {
            amount: Number(r.amount),
            method: method.trim(),
            reference: reference.trim(),
            paid_on: date,
            notes: notes.trim(),
          });
          done += 1;
        }
        toast.success(rows.length === 1 ? "Payment recorded" : `${rows.length} payments recorded`);
        onSaved();
      } catch (err) {
        // Says how far it got on purpose. "Failed" alone, after two of three
        // orders had taken the money, is how a payment gets entered twice.
        const why = err instanceof Error ? err.message : "Could not record it";
        toast.error(done === 0 ? why : `${done} of ${rows.length} recorded, then: ${why}`);
        if (done > 0) onSaved();
      } finally {
        setSaving(false);
      }
      return;
    }

    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) { toast.error("Amount must be greater than zero"); return; }

    setSaving(true);
    try {
      await operatorDuesApi.addEntry(partyId, {
        kind: "settlement",
        amount: value,
        entry_date: date,
        reference: [method.trim(), reference.trim()].filter(Boolean).join(" · "),
        notes: notes.trim(),
      }, party);
      toast.success("Payment recorded");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record it");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialogWrapper
      open={open}
      onOpenChange={onOpenChange}
      title="Record a payment"
      saving={saving}
      onSubmit={submit}
      submitLabel="Record payment"
      contentClassName="max-w-2xl"
    >
      <FormGrid>
        {useAlloc ? (
          <FormRow label="Against orders" hint="Each amount is capped at what that order still owes.">
            <div className="w-full space-y-2">
              {allocs.map((a, i) => {
                const s = saleById(a.sale);
                // What this line would leave owing on that order, read off the
                // typed figure rather than kept in state, so it is right on the
                // keystroke. The 0.005 tolerance is the submit guard's, so the
                // hint and the refusal on Save cannot disagree over a penny.
                const typed = Number(a.amount) || 0;
                const over  = s ? typed - s.amount_due > 0.005 : false;
                return (
                  <div key={i} className="flex items-start gap-2">
                    <Select value={a.sale} onValueChange={(v) => setAlloc(i, "sale", v)}>
                      <SelectTrigger className="w-56"><SelectValue placeholder="Sales order" /></SelectTrigger>
                      <SelectContent>
                        {orders.map((so) => (
                          <SelectItem key={so.id} value={String(so.id)}>
                            {so.sale_code} · {inr(so.amount_due)} left
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="w-32 shrink-0">
                      <Input type="number" step="0.01" min="0" max={s?.amount_due}
                             placeholder={s ? inr(s.amount_due) : "Amount"}
                             value={a.amount} onChange={(e) => setAlloc(i, "amount", e.target.value)} />
                      {s && (
                        <p className={cn("text-xs mt-1", over ? "text-destructive" : "text-muted-foreground")}>
                          {over
                            ? `Over by ${inr(typed - s.amount_due)}`
                            : `Bal ${inr(s.amount_due - typed)}`}
                        </p>
                      )}
                    </div>
                    {allocs.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" aria-label="Remove line"
                              onClick={() => removeAlloc(i)}>
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    )}
                  </div>
                );
              })}
              <div className="flex items-center justify-between pt-1">
                <Button type="button" variant="outline" size="sm" onClick={addAlloc}
                        disabled={allocs.length >= orders.length}>
                  <Plus className="h-4 w-4" /> Add order
                </Button>
                <span className="text-sm text-muted-foreground">Total {inr(allocTotal)}</span>
              </div>
            </div>
          </FormRow>
        ) : (
          <FormRow
            label="Amount (₹)"
            required
            htmlFor="dp-amount"
            hint={outstanding > 0
              ? `${inr(outstanding)} is on the account with no order behind it.`
              : "Nothing is outstanding — this will leave them in credit."}
          >
            <Input id="dp-amount" type="number" step="0.01" min="0.01" className="sm:w-48"
                   value={amount} onChange={(e) => setAmount(e.target.value)} />
          </FormRow>
        )}

        <FormRow label="Method" required htmlFor="dp-method">
          <CreatableCombobox
            optionsKey="mptv_payment_method"
            value={method}
            onChange={setMethod}
            placeholder="Cash, UPI, cheque…"
            className="sm:w-56"
          />
        </FormRow>

        <FormRow label="Reference" htmlFor="dp-ref" hint="Cheque number, UTR, or the receipt given.">
          <Input id="dp-ref" value={reference} onChange={(e) => setRef(e.target.value)} />
        </FormRow>

        <FormRow label="Date" htmlFor="dp-date">
          <Input id="dp-date" type="date" className="sm:w-48"
                 value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>

        <FormRow label="Notes" htmlFor="dp-notes">
          <Textarea id="dp-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </FormRow>
      </FormGrid>
    </FormDialogWrapper>
  );
}
