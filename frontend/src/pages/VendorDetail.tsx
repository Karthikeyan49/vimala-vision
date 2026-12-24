import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Factory, IndianRupee, MapPin, Pencil, Phone, Plus, Receipt, ReceiptText, Trash2, UserRound, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { PaginationBar } from "@/components/PaginationBar";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { vendorApi } from "@/lib/api/mptv/vendors";
import { dash, formatDate, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { VendorDetail as VendorDetailType } from "@/types/mptv/vendors";

/**
 * Cards page at five rows by default, with 10 and 25 in the picker.
 *
 * A card is one panel among several, so a long ledger inside it pushes the rest
 * of the record off screen. The picker used to be left off because the paging
 * hook wrote one preference shared with the record lists; card paging now keeps
 * its own, so choosing 25 here changes only cards.
 */

/**
 * One vendor: what has been bought from them, what is owed, and every movement.
 *
 * THE SIGN IS THE MEANING (migration 156, same convention as the operator
 * ledger): positive means the business still owes them, negative means they are in
 * credit with the business. Nothing here may take ABS() of a balance to make it look
 * tidy — that turns money we owe into money we are owed.
 *
 * The running balance beside each ledger line is computed on the server, not
 * here, so it cannot disagree with the total when a row is filtered out.
 */
export default function VendorDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [vendor, setVendor]   = useState<VendorDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [payOpen, setPayOpen]   = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await vendorApi.get(id);
      setVendor(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Supplier not found");
      navigate("/vendors");
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  // A page each, kept apart: the two cards are read independently, so moving
  // through the ledger must not send the purchases back to their first page.
  // Both are already in hand — this only slices what is rendered. The hook
  // clamps a page that no longer exists, which is what a reload after a
  // deletion leaves behind.
  const purchasePaging = useCardPagedRows(vendor?.purchases ?? []);
  const ledgerPaging   = useCardPagedRows(vendor?.ledger ?? []);

  if (loading) return <PageLoadingSkeleton />;
  if (!vendor) return null;

  const owes = vendor.balance > 0;

  return (
    <RecordDetailPage>
      {/* The four facts a buyer reaches for before ringing a supplier: who to
          ask for, on what number, what tax number to quote, and when the money
          is due. All four were previously only in the card below. */}
      <RecordProfileHeader
        backTo="/vendors"
        backLabel="Suppliers"
        crumb={vendor.vendor_code || vendor.name}
        icon={Factory}
        eyebrow={vendor.vendor_code}
        status={
          <Badge className={cn("border capitalize", statusClass(vendor.status))}>
            {humanise(vendor.status)}
          </Badge>
        }
        title={vendor.name}
        subtitle={
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            <span>{[vendor.city, vendor.district, vendor.state].filter(Boolean).join(", ") || "Address not recorded"}</span>
          </>
        }
        facts={[
          { icon: UserRound, label: "Contact person", value: vendor.contact_person },
          {
            icon: Phone, label: "Phone", value: vendor.phone,
            href: vendor.phone ? `tel:${vendor.phone}` : undefined,
          },
          { icon: ReceiptText, label: "GSTIN", value: vendor.gstin },
          { icon: Wallet, label: "Payment terms", value: vendor.payment_terms },
        ]}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => navigate(`/vendors/${vendor.id}/edit`)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
            <Button size="sm" onClick={() => setPayOpen(true)}>
              <Plus className="h-4 w-4" /> Record payment
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard
          surface="tint" accent="sky"
          title="Purchases done"
          value={inr(vendor.purchase_total)}
          subtitle={`${vendor.purchase_count} bill${vendor.purchase_count === 1 ? "" : "s"}`}
          icon={Receipt}
        />
        <StatCard surface="tint" accent="violet" title="Paid" value={inr(vendor.paid_total)} subtitle="settled to date" icon={IndianRupee} />
        <StatCard
          surface="tint" accent="emerald"
          title={owes ? "We owe" : vendor.balance < 0 ? "In credit" : "Balance"}
          value={vendor.balance === 0 ? "—" : inr(Math.abs(vendor.balance))}
          subtitle={owes ? "still outstanding" : vendor.balance < 0 ? "paid ahead of the bills" : "nothing outstanding"}
          icon={Wallet}
          subtitleColor={vendor.balance !== 0 ? "primary" : "muted"}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Purchases" subtitle="Bills raised against this supplier">
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["PR", "Bill no", "Date", "Status", "Total"].map((h) => (
                      <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendor.purchases.length === 0 && (
                    <EmptyTableRow colSpan={5} message="Nothing has been bought from this supplier yet" />
                  )}
                  {purchasePaging.rows.map((p) => (
                    <tr key={p.id} className={ROW_OPEN_CLASS}
                        {...rowOpenProps(() => navigate(`/purchase-requests/${p.id}`))}>
                      <td className="py-3 px-4 font-medium text-card-foreground">{p.pr_number}</td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(p.bill_no)}</td>
                      <td className="py-3 px-4 text-muted-foreground">{formatDate(p.request_date)}</td>
                      <td className="py-3 px-4">
                        <Badge className={cn("border capitalize", statusClass(p.status))}>
                          {humanise(p.status)}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 tabular-nums text-card-foreground">{inr(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableX>
            {purchasePaging.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={purchasePaging.page}
                totalPages={purchasePaging.totalPages}
                total={purchasePaging.total}
                onPage={purchasePaging.setPage}
                perPage={purchasePaging.size}
                onPerPage={purchasePaging.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="purchases"
              />
            )}
          </SectionCard>

          <SectionCard
            title="Ledger"
            subtitle="Oldest first. Purchases and charges increase what we owe; payments and credits reduce it"
          >
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Date", "Entry", "Method", "Reference", "Purchase / charge", "Payment / credit", "Supplier balance"].map((h, i) => (
                      <th key={h} className={cn(
                        "py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                        i >= 4 ? "text-right" : "text-left",
                      )}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendor.ledger.length === 0 && (
                    <EmptyTableRow colSpan={7} message="No money has moved with this supplier yet" />
                  )}
                  {ledgerPaging.rows.map((l) => (
                    <tr key={l.id} className="border-b">
                      <td className="py-3 px-4 text-muted-foreground">{formatDate(l.entry_date)}</td>
                      <td className="py-3 px-4 text-card-foreground">{humanise(l.kind)}</td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(l.payment_method)}</td>
                      <td className="py-3 px-4 text-xs text-muted-foreground">{dash(l.reference)}</td>
                      <td className="py-3 px-4 text-right tabular-nums font-medium text-warning">
                        {l.amount > 0 ? inr(l.amount) : "—"}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums font-medium text-success">
                        {l.amount < 0 ? inr(Math.abs(l.amount)) : "—"}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-card-foreground">
                        {inr(Math.abs(l.balance_after))}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {l.balance_after > 0 ? "we owe" : l.balance_after < 0 ? "in credit" : "settled"}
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
          <SectionCard title="Supplier">
            <DetailFieldGrid>
              <InlineField label="Code"           value={vendor.vendor_code} />
              <InlineField label="Contact person" value={vendor.contact_person} />
              <InlineField label="Phone"          value={vendor.phone} />
              <InlineField label="Email"          value={vendor.email} />
              <InlineField label="GSTIN"          value={vendor.gstin} />
              <InlineField label="Payment terms"  value={vendor.payment_terms} />
              <InlineField label="Last purchase"
                           display={vendor.last_purchase_on ? formatDate(vendor.last_purchase_on) : "—"} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Address">
            <DetailFieldGrid>
              <InlineField label="Address"  value={vendor.address} />
              <InlineField label="City"     value={vendor.city} />
              <InlineField label="District" value={vendor.district} />
              <InlineField label="State"    value={vendor.state} />
              <InlineField label="Pincode"  value={vendor.pincode} />
            </DetailFieldGrid>
            {vendor.notes && (
              <p className="text-sm text-card-foreground whitespace-pre-line mt-4 pt-4 border-t">
                {vendor.notes}
              </p>
            )}
          </SectionCard>
        </div>
      </div>

      <PaymentDialog
        open={payOpen}
        onOpenChange={setPayOpen}
        vendorId={vendor.id}
        outstanding={vendor.balance}
        purchases={vendor.purchases}
        onSaved={() => { setPayOpen(false); void load(); }}
      />
    </RecordDetailPage>
  );
}

/**
 * Record money paid to this vendor.
 *
 * A payment always reduces what is owed whichever sign is typed — the server
 * takes -abs(). Asking a desk to type a minus sign is how a ledger ends up with
 * a payment that increases the debt.
 */
function PaymentDialog({ open, onOpenChange, vendorId, outstanding, purchases, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  vendorId: number;
  outstanding: number;
  purchases: VendorDetailType["purchases"];
  onSaved: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("");
  const [reference, setRef] = useState("");
  const [date, setDate]     = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes]   = useState("");
  const [allocs, setAllocs] = useState<Array<{ pr: string; amount: string }>>([]);
  const [saving, setSaving] = useState(false);

  // Only the purchases that still owe something can take a payment.
  const payable = useMemo(
    () => purchases.filter((p) => p.outstanding > 0.005),
    [purchases],
  );
  // A payment is entered against purchase orders whenever there are any owing.
  // A vendor with nothing outstanding still uses the plain amount box.
  const useAlloc = payable.length > 0;

  useEffect(() => {
    if (!open) return;
    setAmount(""); setMethod(""); setRef("");
    setDate(new Date().toISOString().slice(0, 10)); setNotes("");
    setAllocs(payable.length ? [{ pr: String(payable[0].id), amount: "" }] : []);
  }, [open, payable]);

  const prById = (id: string) => purchases.find((p) => String(p.id) === id);
  const allocTotal = allocs.reduce((s, a) => s + (Number(a.amount) || 0), 0);

  const setAlloc = (i: number, key: "pr" | "amount", val: string) =>
    setAllocs((rows) => rows.map((r, x) => (x === i ? { ...r, [key]: val } : r)));
  const addAlloc = () => {
    const used = new Set(allocs.map((a) => a.pr));
    const next = payable.find((p) => !used.has(String(p.id)));
    if (!next) { toast.error("Every purchase order is already on the list"); return; }
    setAllocs((rows) => [...rows, { pr: String(next.id), amount: "" }]);
  };
  const removeAlloc = (i: number) => setAllocs((rows) => rows.filter((_, x) => x !== i));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (useAlloc) {
      if (!method.trim()) { toast.error("Say how the payment was made"); return; }
      const rows = allocs.filter((a) => a.pr && Number(a.amount) > 0);
      if (rows.length === 0) { toast.error("Enter an amount against at least one purchase order"); return; }
      const seen = new Set<string>();
      for (const r of rows) {
        if (seen.has(r.pr)) { toast.error("The same purchase order is listed twice"); return; }
        seen.add(r.pr);
        const p = prById(r.pr);
        if (p && Number(r.amount) - p.outstanding > 0.005) {
          toast.error(`${p.pr_number}: only ${inr(p.outstanding)} is outstanding`); return;
        }
      }
      setSaving(true);
      try {
        await vendorApi.addEntry(vendorId, {
          kind: "payment",
          amount: rows.reduce((s, r) => s + Number(r.amount), 0),
          payment_method: method.trim(),
          reference: reference.trim(),
          entry_date: date,
          notes: notes.trim(),
          allocations: rows.map((r) => ({ purchase_request_id: Number(r.pr), amount: Number(r.amount) })),
        });
        toast.success("Payment recorded");
        onSaved();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not record it");
      } finally {
        setSaving(false);
      }
      return;
    }

    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) { toast.error("Amount must be greater than zero"); return; }
    if (!method.trim()) { toast.error("Say how the payment was made"); return; }

    setSaving(true);
    try {
      await vendorApi.addEntry(vendorId, {
        kind: "payment",
        amount: value,
        payment_method: method.trim(),
        reference: reference.trim(),
        entry_date: date,
        notes: notes.trim(),
      });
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
          <FormRow label="Against orders" hint="Each amount is capped at what that purchase order still owes.">
            <div className="w-full space-y-2">
              {allocs.map((a, i) => {
                const p = prById(a.pr);
                // What this line would leave owing on that purchase order, read
                // off the typed figure rather than kept in state, so it is right
                // on the keystroke. The 0.005 tolerance is the submit guard's, so
                // the hint below the box and the refusal on Save cannot disagree
                // with each other over a rounding penny.
                const typed = Number(a.amount) || 0;
                const over  = p ? typed - p.outstanding > 0.005 : false;
                return (
                  <div key={i} className="flex items-start gap-2">
                    <Select value={a.pr} onValueChange={(v) => setAlloc(i, "pr", v)}>
                      <SelectTrigger className="w-56"><SelectValue placeholder="Purchase order" /></SelectTrigger>
                      <SelectContent>
                        {payable.map((po) => (
                          <SelectItem key={po.id} value={String(po.id)}>
                            {po.pr_number} · {inr(po.outstanding)} left
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="w-32 shrink-0">
                      <Input type="number" step="0.01" min="0" max={p?.outstanding}
                             placeholder={p ? inr(p.outstanding) : "Amount"}
                             value={a.amount} onChange={(e) => setAlloc(i, "amount", e.target.value)} />
                      {p && (
                        <p className={cn("text-xs mt-1", over ? "text-destructive" : "text-muted-foreground")}>
                          {over
                            ? `Over by ${inr(typed - p.outstanding)}`
                            : `Bal ${inr(p.outstanding - typed)}`}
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
                        disabled={allocs.length >= payable.length}>
                  <Plus className="h-4 w-4" /> Add purchase order
                </Button>
                <span className="text-sm text-muted-foreground">Total {inr(allocTotal)}</span>
              </div>
            </div>
          </FormRow>
        ) : (
          <FormRow
            label="Amount (₹)"
            required
            htmlFor="vp-amount"
            hint={outstanding > 0 ? `${inr(outstanding)} is currently outstanding.` : undefined}
          >
            <Input id="vp-amount" type="number" step="0.01" min="0.01" className="sm:w-48"
                   value={amount} onChange={(e) => setAmount(e.target.value)} />
          </FormRow>
        )}

        <FormRow label="Method" required htmlFor="vp-method">
          <CreatableCombobox
            optionsKey="mptv_payment_method"
            value={method}
            onChange={setMethod}
            placeholder="Cash, UPI, cheque…"
            className="sm:w-56"
          />
        </FormRow>

        <FormRow label="Reference" htmlFor="vp-ref" hint="Cheque number, UTR, or the bill being settled.">
          <Input id="vp-ref" value={reference} onChange={(e) => setRef(e.target.value)} />
        </FormRow>

        <FormRow label="Date" htmlFor="vp-date">
          <Input id="vp-date" type="date" className="sm:w-48"
                 value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>

        <FormRow label="Notes" htmlFor="vp-notes">
          <Textarea id="vp-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </FormRow>
      </FormGrid>
    </FormDialogWrapper>
  );
}
