import { useMemo, useState } from "react";
import { CheckCircle2, Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { purchaseRequestApi } from "@/lib/api/mptv/purchases";
import { publishDataChange } from "@/lib/dataRefresh";
import { formatDate, humanise, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { PurchasePaymentPlan } from "@/types/mptv/purchases";

/**
 * Payment on a purchase — the compact version.
 *
 * The old card carried the whole "40% advance / 40% on delivery / 20% after"
 * schedule. The desk did not want a schedule here: it wanted the three numbers
 * that answer "where is this bill" — what it came to, what has been paid, what
 * is left — and one button to record a payment when money goes out.
 *
 * Paid is read from the vendor LEDGER (`plan.paid_total`), so it counts every
 * payment against this order however it was recorded — from this button, or
 * from the Vendor page splitting one payment across several orders. Recording a
 * payment here writes the same ledger row, capped at what is still outstanding.
 */

const METHODS = ["cash", "bank_transfer", "upi", "cheque", "card"];

export function PurchasePaymentSummary({ prId, plan, total, hasVendor, readOnly, onChange }: {
  prId: number;
  plan: PurchasePaymentPlan | undefined;
  /** The bill total — taxable value plus tax. */
  total: number;
  /** A payment needs a vendor to be recorded against. */
  hasVendor: boolean;
  readOnly?: boolean;
  onChange: (plan: PurchasePaymentPlan) => void;
}) {
  const paid = plan?.paid_total ?? 0;
  const remaining = useMemo(() => Math.max(0, Number((total - paid).toFixed(2))), [total, paid]);

  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  function openDialog() {
    setAmount(remaining > 0 ? String(remaining) : "");
    setMethod("bank_transfer");
    setReference("");
    setPaidOn(new Date().toISOString().slice(0, 10));
    setOpen(true);
  }

  async function submit() {
    const amt = Number(amount);
    if (!amt || amt <= 0) { toast.error("Enter the amount paid"); return; }
    if (amt - remaining > 0.005) { toast.error(`That is more than the ${inr(remaining)} still outstanding`); return; }
    if (!method) { toast.error("How was it paid? Choose a payment method"); return; }
    setSaving(true);
    try {
      const res = await purchaseRequestApi.recordPayment(prId, {
        amount: amt,
        payment_method: method,
        reference: reference.trim() || undefined,
        paid_on: paidOn || undefined,
      });
      onChange(res.data);
      // The vendor's balance and the payables view have both moved.
      publishDataChange("vendors", "payables", "ledger", "purchases");
      setOpen(false);
      toast.success(res.message ?? "Payment recorded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the payment");
    } finally {
      setSaving(false);
    }
  }

  const fullyPaid = remaining <= 0.005 && total > 0;
  const payments = plan?.payments ?? [];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {[
          { label: "Bill amount", value: total, tone: "text-card-foreground" },
          { label: "Paid", value: paid, tone: paid > 0 ? "text-emerald-600" : "text-muted-foreground" },
          { label: "Remaining", value: remaining, tone: fullyPaid ? "text-emerald-600" : remaining > 0 ? "text-warning" : "text-muted-foreground" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border p-3">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{s.label}</p>
            <p className={cn("mt-1 text-sm font-semibold tabular-nums", s.tone)}>{inr(s.value)}</p>
          </div>
        ))}
      </div>

      {!readOnly && (
        fullyPaid ? (
          <div className="flex items-center gap-1.5 text-sm text-emerald-600">
            <CheckCircle2 className="h-4 w-4" /> Fully paid
          </div>
        ) : (
          <Button
            variant="outline" size="sm" className="w-full gap-1.5"
            disabled={!hasVendor}
            title={hasVendor ? undefined : "This purchase has no supplier to pay"}
            onClick={openDialog}
          >
            <Wallet className="h-4 w-4" /> Record payment
          </Button>
        )
      )}

      {/* Every payment made against this bill — how many, for how much, and when. */}
      {payments.length > 0 && (
        <div className="rounded-lg border">
          <div className="border-b px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {payments.length} payment{payments.length === 1 ? "" : "s"}
          </div>
          <ul className="divide-y">
            {payments.map((p) => (
              <li key={p.id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">
                    {formatDate(p.date)}
                    {p.method ? ` · ${humanise(p.method)}` : ""}
                    {p.reference ? ` · ${p.reference}` : ""}
                  </p>
                </div>
                <p className="shrink-0 text-sm font-semibold tabular-nums text-emerald-600">{inr(p.amount)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Dialog open={open} onOpenChange={(v) => { if (!saving) setOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record a payment</DialogTitle></DialogHeader>
          <div className="space-y-4 py-1">
            <p className="text-xs text-muted-foreground">
              {inr(remaining)} still outstanding on this purchase. This is recorded against this order and shows on the vendor's ledger.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="pay-amount">Amount</Label>
              <Input id="pay-amount" type="number" min="0" step="0.01" value={amount}
                     onChange={(e) => setAmount(e.target.value)} placeholder={String(remaining)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Method</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {METHODS.map((m) => <SelectItem key={m} value={m}>{humanise(m)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pay-on">Paid on</Label>
                <Input id="pay-on" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pay-ref">Reference <span className="text-muted-foreground">(optional)</span></Label>
              <Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)}
                     placeholder="UTR, cheque no., etc." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void submit()} disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Record payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
