import { useRef, useState } from "react";
import { MessageCircle, Printer } from "lucide-react";
import { SegmentedControl } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { inr } from "@/lib/format";
import { billMessage, PAPERS, paperOf, setPaper, whatsappLink, type Paper } from "@/lib/pos/receipt";
import { billLineDisplayLabel, lineTotal, type LocalBill, type PosDevice } from "@/lib/pos/store";

const paidBy = (b: LocalBill) => ([["advance", b.advance_amount], ["exchange", b.exchange_credit], ["voucher", b.voucher_amount], ["Cash", b.cash_amount], ["UPI", b.upi_amount], ["Card", b.card_amount], [`${b.party_name ?? "Customer"}, later`, b.account_amount]] as [string, number | undefined][])
  .filter(([, n]) => (n ?? 0) > 0).map(([label, n], _, all) => (all.length > 1 ? `${label} ${inr(n)}` : label)).join(" + ");

/** After saving: print, send on WhatsApp, or go on. Enter is the next bill. */
export function SavedDialog({ bill, queued, review, change, device, business, onPrint, onClose }: {
  bill: LocalBill; queued: boolean; review?: string; change: number; device: PosDevice; business: string | null; onPrint: (paper: Paper) => void; onClose: () => void;
}) {
  const [paper, choose] = useState(() => paperOf(device));
  const [phone, setPhone] = useState(bill.customer_phone ?? "");
  const next = useRef<HTMLButtonElement>(null);
  const name = bill.customer_name ?? bill.student?.name ?? null;
  const link = whatsappLink(phone, billMessage({ bill_no: bill.bill_no, net: bill.net, advance: bill.advance_amount, name, lines: bill.lines.map((l) => ({ label: billLineDisplayLabel(l), qty: l.qty, amount: lineTotal(l) })) }, business));
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-saved-dialog="" className="max-w-md max-sm:p-4" onOpenAutoFocus={(e) => { e.preventDefault(); next.current?.focus(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); if (e.key === "F12") { e.preventDefault(); onPrint(paper); } if (e.key === "F2" || e.key === "F10") { e.preventDefault(); onClose(); } }}>
        <div className="space-y-1.5"><DialogTitle>Bill {bill.bill_no} saved</DialogTitle><DialogDescription>{queued ? "Kept on this counter. It goes to the server by itself." : `Paid by ${paidBy(bill) || "nothing"}`}</DialogDescription></div>
        <div className="grid grid-cols-2 gap-3">
          <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">Bill amount<span className="block text-xl font-semibold tabular-nums text-foreground">{inr(bill.net)}</span></p>
          <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">Change to return<span className="block text-xl font-semibold tabular-nums text-foreground">{inr(change)}</span></p>
        </div>
        {review && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">To be checked in the office: {review}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground"><span>Paper</span><SegmentedControl ariaLabel="Paper" size="sm" value={paper} onChange={(p) => { choose(p); setPaper(device, p); }} options={PAPERS} /></div>
        {!bill.customer_phone && <label className="flex items-center justify-between gap-3 text-sm text-muted-foreground"><span className="shrink-0">Mobile for WhatsApp</span><input inputMode="tel" maxLength={15} value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+ ]/g, ""))} className="h-9 w-40 rounded-md border border-input bg-field px-2 text-foreground outline-none focus:ring-2 focus:ring-ring" /></label>}
        <div className="flex flex-wrap justify-end gap-2">
          {link ? <Button variant="field" asChild><a href={link} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> WhatsApp</a></Button> : <Button type="button" variant="field" disabled title="Type the customer's mobile first"><MessageCircle className="h-4 w-4" /> WhatsApp</Button>}
          <Button type="button" variant="field" onClick={() => onPrint(paper)}><Printer className="h-4 w-4" /> Print</Button>
          <Button type="button" ref={next} onClick={onClose}>Next bill</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
