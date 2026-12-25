/* eslint-disable react-refresh/only-export-components -- the payment's numbers and its boxes belong together */
import { useEffect, useMemo, useState } from "react";
import { Banknote, Globe, Smartphone } from "lucide-react";
import { MoneyInput, NumberStepper } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { formatDate, inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { laterText, type PayBy } from "@/lib/money";
import type { Connection } from "@/types/vv";

export interface OpenMonths {
  connection: Connection & { customer_name: string; customer_phone: string; customer_code: string };
  unpaid: { id: number; service: string; user_ref: string | null; plan_name: string; period_start: string; period_end: string; left: number; amount: number; carried: boolean; pay_on: string | null; pay_next: boolean }[];
  next: { period_start: string; period_end: string; months: number; amount: number; plan_name: string }; next_expected: boolean; due: number;
  /** Paid already, and still to be recharged in the portal. */
  ahead: { id: number; period_start: string; period_end: string; portal_due: string; left: number }[];
  /** An open ticket "recharge now, pay later". */
  asked: { id: number; ticket_number: string; pay_on: string | null; amount: number } | null;
}
export interface BillLine { id: number; kind: string; description: string; amount: number; period_start: string | null; period_end: string | null }
export interface Bill {
  id: number; receipt_no: string; customer_id: number; customer_name: string; customer_phone: string; customer_code: string; connection_id: number | null; service: string | null; user_ref: string | null; address: string | null; hub_name: string | null; amount: number; method: PayBy; reference: string; collected_on: string;
  staff: string | null; with_staff: boolean; handover_id: number | null; handover_no: string | null; ticket_id: number | null; status: "posted" | "cancelled"; cancel_reason: string; note: string; created_at: string; lines: BillLine[]; left: number;
}

/** Which months are ticked, how much is taken and how. Every unpaid month is ticked at first, and the new one when the plan has ended. */
export function usePayment(open: OpenMonths | null) {
  const [ids, setIds] = useState<number[]>([]);
  const [next, setNext] = useState(false);
  const [nextAmount, setNextAmount] = useState("");
  const [count, setCount] = useState(1);
  const [amount, setAmountText] = useState<string | null>(null);
  const [method, setMethod] = useState<PayBy>("cash");
  const [reference, setReference] = useState("");
  useEffect(() => { if (!open) return; setIds(open.unpaid.map((u) => u.id)); setNext(open.next_expected && open.connection.status === "active"); setNextAmount(open.next.amount ? String(open.next.amount) : ""); setCount(1); setAmountText(null); }, [open]);
  const old = useMemo(() => Math.round((open?.unpaid.filter((u) => ids.includes(u.id)).reduce((n, u) => n + u.left, 0) ?? 0) * 100) / 100, [open, ids]);
  const payable = Math.round((old + (next ? count * (Number(nextAmount) || 0) : 0)) * 100) / 100;
  const taken = amount ?? String(payable || "");
  const short = Math.round((payable - (Number(taken) || 0)) * 100) / 100;
  // The server says the same: a new month that nothing is paid for would be given and forgotten.
  const problem = short < 0 ? "More than is to be paid" : next && Number(taken) > 0 && short > 0 && count > 1 ? "Several new months are paid in full" : next && Number(taken) > 0 && Number(taken) <= old ? "This pays only the old months. Untick the new month." : null;
  return {
    ids, next, nextAmount, count, method, reference, payable, taken, short, problem, ready: payable > 0 && Number(taken) > 0 && !problem,
    toggle: (id: number) => { setIds((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id])); setAmountText(null); }, setNext: (v: boolean) => { setNext(v); setAmountText(null); }, setNextAmount: (v: string) => { setNextAmount(v); setAmountText(null); }, setCount: (v: number) => { setCount(v); setAmountText(null); }, setTaken: setAmountText, setMethod, setReference,
    body: { recharge_ids: ids, next, next_amount: next ? nextAmount : "", next_count: next ? count : 1, amount: taken, method, reference },
  };
}
export type Payment = ReturnType<typeof usePayment>;
const WAYS = [["cash", "Cash", Banknote], ["gpay", "Google Pay", Smartphone], ["online", "Online", Globe]] as const;

const Period = ({ from, to }: { from: string; to: string }) => <><span className="whitespace-nowrap">{formatDate(from)}</span> to <span className="whitespace-nowrap">{formatDate(to)}</span></>;

/** Every unpaid month with a tick box, the amount in the navy box, then how it is paid. */
export function PaymentFields({ open, pay, big = false }: { open: OpenMonths; pay: Payment; /** On the phone: larger to touch. */ big?: boolean }) {
  const line = cn("flex cursor-pointer items-center gap-3 px-3", big ? "min-h-16 py-3" : "min-h-12 py-2");
  const many = new Set(open.unpaid.map((u) => u.service)).size > 1;
  const ahead = open.ahead[open.ahead.length - 1];
  return (
    <div className="space-y-4">
      {ahead && <p role="status" className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-sm">Paid already until {formatDate(ahead.period_end)}.</p>}
      {open.asked && <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">Asked to recharge now and pay {open.asked.pay_on ? `on ${formatDate(open.asked.pay_on)}` : "with next month"} ({open.asked.ticket_number}). Tick the new month only if they pay for it now.</p>}
      <ul className="divide-y rounded-xl border bg-card">
        {open.unpaid.map((u) => (
          <li key={u.id}><label className={line}><Checkbox checked={pay.ids.includes(u.id)} onCheckedChange={() => pay.toggle(u.id)} aria-label={`Month from ${formatDate(u.period_start)}`} />
            <span className="min-w-0 flex-1 text-sm"><span className="block font-medium"><Period from={u.period_start} to={u.period_end} /></span><span className="block text-xs text-muted-foreground">{[many && u.service, u.plan_name, u.left < u.amount && `Part paid, ${inr(u.amount)} in all`].filter(Boolean).join(" · ")}</span>{u.carried && <span className="block whitespace-nowrap text-xs text-warning">Pay later: {laterText(u).replace("With", "with")}</span>}</span><span className="font-semibold tabular-nums">{inr(u.left)}</span></label></li>))}
        {open.connection.status === "active" && <li><div className={cn(line, "flex-wrap")}>
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"><Checkbox checked={pay.next} onCheckedChange={(v) => pay.setNext(!!v)} aria-label="New month" /><span className="min-w-0 text-sm"><span className="block font-medium">New: <Period from={open.next.period_start} to={open.next.period_end} /></span><span className="block text-xs text-muted-foreground">{open.next.plan_name || "No plan name"}</span></span></label>
          {pay.next ? <div className="w-28 shrink-0"><MoneyInput aria-label="Amount of the new month" value={pay.nextAmount} onChange={pay.setNextAmount} /></div> : <span className="text-sm tabular-nums text-muted-foreground">{inr(open.next.amount)}</span>}
          {pay.next && <label className="flex w-full items-center justify-between gap-3 pl-7 text-sm"><span>{open.next.months > 1 ? `How many times ${open.next.months} months` : "How many new months"}</span><NumberStepper aria-label="How many new months" value={pay.count} min={1} max={12} onChange={(v) => pay.setCount(Math.min(12, Math.max(1, Number(v) || 1)))} className={cn("w-24 shrink-0", big && "h-12")} /></label>}</div></li>}
      </ul>
      <div className="rounded-xl bg-primary px-4 py-4 text-center text-primary-foreground"><p className="text-sm opacity-85">Amount to pay</p><p className="text-3xl font-bold tabular-nums">{inr(pay.payable)}</p></div>
      <div role="radiogroup" aria-label="Paid by" className="grid grid-cols-3 gap-2">{WAYS.map(([v, label, Icon]) => (
        <button key={v} type="button" role="radio" aria-checked={pay.method === v} onClick={() => pay.setMethod(v)} className={cn("flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", big ? "min-h-20" : "min-h-16", pay.method === v ? "border-primary bg-primary/10 text-primary" : "border-input bg-card hover:border-primary/50")}><Icon className="h-5 w-5" />{label}</button>))}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount received" required hint={pay.short > 0 && Number(pay.taken) > 0 ? `${inr(pay.short)} stays open` : undefined} error={pay.problem}><MoneyInput value={pay.taken} onChange={pay.setTaken} className={big ? "[&_input]:h-12 [&_input]:text-lg" : undefined} /></Field>
        {pay.method !== "cash" && <Field label="Reference"><Input value={pay.reference} onChange={(e) => pay.setReference(e.target.value)} placeholder="Last digits of the payment" className={big ? "h-12" : undefined} /></Field>}
      </div>
    </div>
  );
}
