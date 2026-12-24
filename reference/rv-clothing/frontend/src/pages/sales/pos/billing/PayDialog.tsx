import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Banknote, CreditCard, HandCoins, Loader2, Printer, QrCode, Split } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { inr } from "@/lib/format";
import type { BillMoney } from "@/lib/pos/bill";
import type { DraftPay, PosDraft } from "@/lib/pos/draft";
import { cn } from "@/lib/utils";

type Mode = "cash" | "upi" | "card" | "split" | "credit";
type Way = "cash" | "upi" | "card" | "account";
const NAME: Record<Way, string> = { cash: "Cash", upi: "UPI", card: "Card", account: "Credit" };
const MODES: { key: Mode; label: string; icon: typeof Banknote }[] = [{ key: "cash", label: "Cash", icon: Banknote }, { key: "upi", label: "UPI", icon: QrCode }, { key: "card", label: "Card", icon: CreditCard }, { key: "split", label: "Split payment", icon: Split }, { key: "credit", label: "Credit", icon: HandCoins }];
/** The ways one bill is split. Cash with UPI is a setting of its own; part on credit needs the server. */
const PAIRS: Way[][] = [["cash", "upi"], ["cash", "card"], ["upi", "card"], ["cash", "upi", "card"], ["cash", "upi", "card", "account"]];
const r2 = (n: number) => Math.round(n * 100) / 100;
const big = "h-11 w-full rounded-md border border-input bg-muted px-3 text-lg tabular-nums outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background";
const money = (v: string) => /^\d*(\.\d{0,2})?$/.test(v);

/** The notes a customer is likely to hand over for this amount. */
function quickNotes(due: number): number[] {
  const out = new Set<number>([Math.ceil(due)]);
  for (const n of [100, 200, 500, 1000, 2000]) if (n >= due) out.add(Math.ceil(due / n) * n);
  return [...out].filter((n) => n >= due).sort((a, b) => a - b).slice(0, 4);
}
const modeOf = (p: DraftPay): Mode => (p.mode === "mixed" || p.mode === "split" ? "split" : p.mode === "account" ? "credit" : p.mode);
const pairOf = (p: DraftPay): number => (p.mode !== "mixed" ? 0 : Number(p.mixed.account) > 0 ? 4 : !Number(p.mixed.upi) ? 1 : !Number(p.mixed.cash) ? 2 : 3);

/** The last step: how it is paid. Alt+1 to 5 or ← → choose, Enter saves and prints, Ctrl+Enter only saves, Esc goes back to the bill. */
export function PayDialog({ d, money: m, online, canSplit, saving, covered = false, error, customer, onPay, onAdvance, onVoucher, onExchange, onAccount, onClose, onSave }: {
  d: PosDraft; money: BillMoney; online: boolean; canSplit: boolean; saving: boolean; error: string | null; customer: string;
  /** Another box is open on top of this one: who pays later, a voucher, what comes back. */
  covered?: boolean;
  onPay: (p: Partial<DraftPay>) => void; onAdvance: (use: boolean) => void; onVoucher: () => void; onExchange: () => void; onAccount: () => void; onClose: () => void; onSave: (print: boolean) => void;
}) {
  const { pay } = d;
  const sent = d.status === "sending" && !!d.frozen;
  const due = m.rest;
  const modes = MODES.filter((x) => x.key !== "credit" || online);
  const pairs = PAIRS.map((_, i) => i).filter((i) => (canSplit || !(PAIRS[i].includes("cash") && PAIRS[i].includes("upi"))) && (online || !PAIRS[i].includes("account")));
  const [mode, setMode] = useState<Mode>(() => { const now = modeOf(pay); return modes.some((x) => x.key === now) ? now : "cash"; });
  const [pair, setPair] = useState(() => { const now = pairOf(pay); return pairs.includes(now) ? now : pairs[0]; });
  const [typed, setTyped] = useState<Partial<Record<Way, string>>>(() => (pay.mode === "split" && pay.cashPart ? { cash: pay.cashPart } : pay.mode === "mixed" ? Object.fromEntries(Object.entries(pay.mixed).filter(([, v]) => v !== "")) : {}));
  const box = useRef<HTMLInputElement>(null), saveButton = useRef<HTMLButtonElement>(null);
  const ways = PAIRS[pair] ?? PAIRS[1];
  // Type one amount and the last empty box takes what is left of the bill.
  const parts = (list: Way[], t: typeof typed) => {
    const given = list.filter((w) => (t[w] ?? "") !== "");
    const last = given.length ? [...list].reverse().find((w) => (t[w] ?? "") === "") : undefined;
    const left = r2(due - given.reduce((s, w) => s + Number(t[w]), 0));
    return Object.fromEntries(list.map((w) => [w, w === last ? (left > 0 ? String(left) : "") : t[w] ?? ""])) as Partial<Record<Way, string>>;
  };
  const shown = parts(ways, typed);
  const amounts = ways.map((w) => Number(shown[w] || 0)), paid = r2(amounts.reduce((s, n) => s + n, 0));

  /** Hand what is chosen to the bill; a box that no longer counts is emptied, so nothing old is saved with it. */
  const hand = (now: Mode, at = pair, t = typed) => {
    const list = PAIRS[at] ?? PAIRS[1], p = parts(list, t);
    const has = (w: Way) => (now === "split" ? list.includes(w) : now === w);
    onPay({
      mode: now === "credit" ? "account" : now !== "split" ? now : at === 0 ? "split" : "mixed",
      cashPart: now === "split" && at === 0 ? p.cash ?? "" : "", mixed: now === "split" && at !== 0 ? { cash: p.cash ?? "", upi: p.upi ?? "", card: p.card ?? "", account: p.account ?? "" } : { cash: "", upi: "", card: "", account: "" },
      ...(now !== "cash" ? { tendered: "" } : {}), ...(has("upi") ? {} : { upiRef: "" }), ...(has("card") ? {} : { cardRef: "" }),
    });
  };
  const choose = (now: Mode) => { if (sent || saving) return; setMode(now); hand(now); if (now === "credit" && !pay.account) onAccount(); };
  const choosePair = (at: number) => { setPair(at); setTyped({}); hand("split", at, {}); };
  const type = (w: Way, v: string) => { if (!money(v)) return; const t = { ...typed, [w]: v }; setTyped(t); hand("split", pair, t); };
  // An advance, a voucher or another customer changes what is left to pay: the amounts of a split follow.
  const first = useRef(true);
  useEffect(() => {
    const opening = first.current;
    first.current = false;
    if (sent) return;
    if (due <= 0) { setMode("cash"); setTyped({}); if (modeOf(pay) !== "cash" || pay.tendered) { hand("cash", pair, {}); onPay({ tendered: "" }); } }
    else if (mode === "split" || opening && mode !== modeOf(pay)) hand(mode);
  }, [due]); // eslint-disable-line react-hooks/exhaustive-deps
  // A box on top keeps the keyboard until it closes; then it comes back here, as it does after ticking the advance: Enter saves.
  useEffect(() => { if (covered) return; const t = window.setTimeout(() => (box.current ?? saveButton.current)?.focus(), 30); return () => window.clearTimeout(t); }, [mode, pair, covered, d.useAdvance]);

  const given = pay.tendered, change = mode === "cash" && given !== "" ? r2(Number(given) - due) : null;
  const waiting = !sent && due > 0 && mode === "split" && !Object.values(typed).some((v) => v);
  const wrong = sent || waiting || due <= 0 ? null
    : mode === "split" && paid > due + 0.004 ? `${inr(paid - due)} more than the bill amount`
    : mode === "split" && paid < due - 0.004 ? `${inr(due - paid)} is still not covered`
    : mode === "split" && amounts.filter((n) => n > 0).length < 2 ? "Enter two amounts, or choose one way to pay"
    : change !== null && change < 0 ? `${inr(-change)} short. Choose Split payment to take the rest another way.`
    // A scanner sends its number into this box too.
    : change !== null && given.replace(/\D/g, "").length >= 8 ? "Check the cash received" : null;
  const off = saving || waiting || !!wrong;
  const save = (print: boolean) => { if (!off) onSave(print); };
  const keys = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    // The Enter that opened this box, still held down, must not pay.
    if (e.repeat && e.key === "Enter") { e.preventDefault(); return; }
    const el = e.target as HTMLElement, n = Number(e.key), way = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0, step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (e.altKey && n >= 1 && n <= modes.length) { e.preventDefault(); choose(modes[n - 1].key); return; }
    // Left and right change how it is paid, unless an amount is being typed; in a split, up and down change the ways.
    if (way && !e.altKey && !(el instanceof HTMLInputElement && el.value)) { e.preventDefault(); choose(modes[(modes.findIndex((x) => x.key === mode) + way + modes.length) % modes.length].key); return; }
    if (step && mode === "split" && pairs.length) { e.preventDefault(); choosePair(pairs[(pairs.indexOf(pair) + step + pairs.length) % pairs.length]); return; }
    if (e.key === "F10" || e.key === "Enter" && (e.ctrlKey || !el.closest("[data-own]"))) { e.preventDefault(); e.stopPropagation(); save(!e.ctrlKey); }
  };
  const extras = online && !sent;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent data-pay-dialog="" className="max-w-lg max-sm:p-4" onOpenAutoFocus={(e) => e.preventDefault()} onKeyDown={keys}>
        <div className="space-y-1.5"><DialogTitle>Payment</DialogTitle><DialogDescription>{customer}</DialogDescription></div>
        <p className="rounded-xl bg-primary px-5 py-4 text-primary-foreground"><span className="block text-sm opacity-80">Amount payable</span><span data-payable="" className="text-4xl font-semibold tabular-nums max-sm:text-3xl">{inr(due)}</span></p>
        {(due !== m.net || m.balance > 0 || !!d.exchange || extras) && !sent && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
            {due !== m.net && <span>Bill amount <strong className="font-semibold tabular-nums text-foreground">{inr(m.net)}</strong></span>}
            {m.balance > 0 && <label className="inline-flex cursor-pointer items-center gap-2 max-sm:min-h-10"><Checkbox checked={d.useAdvance} onCheckedChange={(c) => onAdvance(Boolean(c))} /> Use advance {inr(m.balance)}</label>}
            {d.exchange && <Extra onClick={onExchange}>Exchange {d.exchange.bill_no} −{inr(m.creditUsed)}</Extra>}
            {extras && <Extra onClick={onVoucher} title="Alt+V">{pay.vouchers.length ? `${pay.vouchers.length === 1 ? "Voucher" : `${pay.vouchers.length} vouchers`} −${inr(m.voucher)}` : "Credit voucher"}</Extra>}
          </div>
        )}
        {sent ? <p className="text-sm">This bill was sent, but no answer came. Save it again: it is the same bill, so it is never made twice.</p>
          : due <= 0 ? <p className="text-sm text-muted-foreground">{m.moneyBack > 0.004 ? `Give back ${inr(m.moneyBack)} to the customer, then save.` : "Nothing more to pay. Save the bill."}</p> : <>
            <div role="radiogroup" aria-label="Payment mode" className={cn("grid gap-2", modes.length > 4 ? "grid-cols-5 max-sm:grid-cols-3" : "grid-cols-4 max-sm:grid-cols-2")}>
              {modes.map((x, i) => (
                <button key={x.key} type="button" role="radio" aria-checked={mode === x.key} title={`Alt+${i + 1}`} onClick={() => choose(x.key)}
                  className={cn("flex min-h-[4.5rem] cursor-pointer flex-col items-center gap-1 rounded-lg border px-1 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", mode === x.key ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted")}><x.icon className="h-5 w-5" aria-hidden />{x.label}</button>
              ))}
            </div>
            {mode === "cash" && <>
              <div className="flex items-end gap-4">
                <label className="flex-1 text-sm"><span className="mb-1 block text-muted-foreground">Cash received</span><input ref={box} inputMode="decimal" autoComplete="off" className={big} placeholder={String(due)} value={given} onChange={(e) => { if (money(e.target.value)) onPay({ tendered: e.target.value }); }} /></label>
                <p className="flex-1 pb-1 text-sm text-muted-foreground">Change to return<span data-change="" className="block text-2xl font-semibold tabular-nums text-foreground">{inr(Math.max(0, change ?? 0))}</span></p>
              </div>
              <div className="flex flex-wrap gap-1.5" data-own="">{quickNotes(due).map((n) => <Button key={n} type="button" size="sm" variant="field" className="h-8 px-3 max-sm:min-h-10" onClick={() => { onPay({ tendered: String(n) }); box.current?.focus(); }}>{inr(n, 0)}</Button>)}</div>
            </>}
            {mode === "split" && <>
              <div role="radiogroup" aria-label="Split between" className="flex flex-wrap gap-2">{pairs.map((i) => <button key={i} data-own="" type="button" role="radio" aria-checked={pair === i} title="↑ ↓" onClick={() => choosePair(i)} className={cn("cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium transition-colors max-sm:min-h-10", pair === i ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted")}>{i === 4 ? "Part on credit" : PAIRS[i].map((w) => NAME[w]).join(" + ")}</button>)}</div>
              <div className={cn("grid gap-3", ways.length === 3 ? "grid-cols-3" : ways.length === 4 ? "grid-cols-4 max-sm:grid-cols-2" : "grid-cols-2")}>{ways.map((w, i) => (
                <label key={w} className="text-sm"><span className="mb-1 block text-muted-foreground">{NAME[w]} amount</span>
                  <input ref={i === 0 ? box : undefined} data-split={i} inputMode="decimal" autoComplete="off" className={big} value={shown[w] ?? ""} onChange={(e) => type(w, e.target.value)} onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => { const to = e.key === "Enter" && !e.ctrlKey && e.currentTarget.closest("[role=dialog]")?.querySelector<HTMLInputElement>(`[data-split="${i + 1}"]`); if (to) { e.preventDefault(); if (!e.repeat) to.focus(); } }} /></label>
              ))}</div>
              {waiting && <p className="text-sm text-muted-foreground">Enter one amount. The rest of the bill fills in by itself.</p>}
            </>}
            {(mode === "card" || mode === "split" && Number(shown.card || 0) > 0) && <Ref box={mode === "card" ? box : undefined} label={`Card slip: last 4 digits or approval no.${online ? "" : " (if you have it)"}`} value={pay.cardRef} onChange={(cardRef) => onPay({ cardRef })} />}
            {(mode === "upi" || mode === "split" && Number(shown.upi || 0) > 0) && <Ref box={mode === "upi" ? box : undefined} label="UPI reference (if you have it)" value={pay.upiRef} onChange={(upiRef) => onPay({ upiRef })} />}
            {(mode === "credit" || mode === "split" && pair === 4) && (
              <div data-own=""><button type="button" onClick={onAccount} className={cn("w-full cursor-pointer rounded-md border px-3 py-2 text-left text-sm transition-colors hover:border-primary/60", !pay.account && "border-amber-300 bg-amber-50 text-amber-800")}>
                {pay.account ? <><span className="font-medium">{pay.account.name}</span><span className="block text-xs text-muted-foreground">{inr(m.account)} to pay later · {inr(pay.account.available)} credit left</span></> : "Choose the customer who pays later"}</button></div>
            )}
            {!online && <p className="text-xs text-muted-foreground">Credit and vouchers need the internet.</p>}
          </>}
        {(wrong ?? error) && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{wrong ?? error}</p>}
        <div className="flex flex-wrap justify-end gap-2" data-own="">
          <Button type="button" variant="field" onClick={onClose} disabled={saving}>Back</Button>
          <Button type="button" variant="field" onClick={() => save(false)} disabled={off} title="Ctrl+Enter">Save only</Button>
          <Button type="button" ref={saveButton} onClick={() => save(true)} disabled={off} title="Enter">{saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><Printer className="h-4 w-4" /> Save and print</>}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const Extra = ({ onClick, title, children }: { onClick: () => void; title?: string; children: ReactNode }) => <button type="button" data-own="" title={title} onClick={onClick} className="cursor-pointer font-medium text-primary underline-offset-4 hover:underline max-sm:min-h-10">{children}</button>;
const Ref = ({ box, label, value, onChange }: { box?: React.RefObject<HTMLInputElement>; label: string; value: string; onChange: (v: string) => void }) => (
  <label className="block text-sm"><span className="mb-1 block text-muted-foreground">{label}</span><input ref={box} autoComplete="off" maxLength={40} className={cn(big, "text-base")} value={value} onChange={(e) => onChange(e.target.value)} /></label>
);
