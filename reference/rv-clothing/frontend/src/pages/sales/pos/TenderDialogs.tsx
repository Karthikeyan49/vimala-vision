import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/raymond/Field";
import { MoneyInput } from "@/components/forms";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PosDialog } from "./PosDialogs";
import { DialogClose } from "@/components/ui/dialog";

/** The counter's credit, voucher and price-change dialogs (POS-b, POS-d, POS-e). Keyboard first: type, ↑ ↓, Enter. */

export interface AccountCustomer { id: number; code: string; name: string; mobile: string | null; credit_limit: number; exposure: number; available: number }

/** A customer approved for credit (a limit is set), with what they can still take. Online only. */
export function AccountDialog({ due, current, onPick, onClose }: { due: number; current: AccountCustomer | null; onPick: (c: AccountCustomer | null) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<AccountCustomer[]>([]);
  const [at, setAt] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = window.setTimeout(() => {
      api.get<AccountCustomer[]>("/pos/customers", { q }).then((r) => { if (live) { setRows(r.data ?? []); setAt(0); } }).catch(() => { if (live) setRows([]); }).finally(() => { if (live) setLoading(false); });
    }, 200);
    return () => { live = false; window.clearTimeout(t); };
  }, [q]);
  const pick = (c: AccountCustomer | undefined) => { if (c) onPick(c); };
  return (
    <PosDialog open onClose={onClose} title="Put on account" description={`${inr(due)} to be paid later by a customer with a credit limit. Their invoice goes to Accounts.`}
      footer={current ? <Button variant="destructiveOutline" onClick={() => onPick(null)}>Remove {current.name}</Button> : undefined}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input data-no-dirty autoFocus className="pl-9" placeholder="Customer name, code or phone" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(rows.length - 1, i + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); pick(rows[at]); }
          }} />
      </div>
      <div className="max-h-80 divide-y overflow-y-auto rounded-md border" role="listbox">
        {loading && !rows.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> Looking…</p>}
        {!loading && !rows.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground">No customer with a credit limit matches. Credit limits are set on the customer in Sales → Customers.</p>}
        {rows.map((c, i) => {
          const short = c.available < due;
          return (
            <button key={c.id} type="button" role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}
              className={cn("flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left text-sm transition-colors", i === at ? "bg-primary/10" : "hover:bg-muted")}>
              <span className="min-w-0"><span className="block truncate font-medium" title={c.name}>{c.name}</span><span className="text-[11px] text-muted-foreground">{c.code}{c.mobile ? ` · ${c.mobile}` : ""} · owes {inr(c.exposure)} of {inr(c.credit_limit, 0)}</span></span>
              <span className={cn("shrink-0 text-right text-xs", short ? "font-semibold text-red-600" : "text-emerald-700")}>{inr(c.available)} left{short ? <span className="block">not enough</span> : null}</span>
            </button>
          );
        })}
      </div>
    </PosDialog>
  );
}

export interface VoucherHit { id: number; code: string; balance: number; amount: number; status: string; expires_on: string | null; customer_name: string | null }

/** Alt+V — a credit voucher by its code (CV-XXXX). Checked online; spent first, up to what is due. */
export function VoucherDialog({ used, onAdd, onRemove, onClose }: { used: VoucherHit[]; onAdd: (v: VoucherHit) => void; onRemove: (code: string) => void; onClose: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const look = async () => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    if (used.some((u) => u.code === c)) { setError("That voucher is already on this bill"); return; }
    setBusy(true); setError(null);
    try {
      const r = await api.get<VoucherHit>("/pos/vouchers/lookup", { code: c });
      const v = r.data;
      if (v.status !== "active" || v.balance <= 0) setError(`${v.code} is ${v.status === "active" ? "used up" : v.status}`);
      else { onAdd(v); setCode(""); }
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <PosDialog open dirty={!!code} busy={busy} onClose={onClose} title="Credit voucher" description="Type or scan the voucher code. Its balance pays first; what is left stays on the voucher."
      footer={<><span className="text-sm">On this bill <strong>{inr(used.reduce((s, v) => s + v.balance, 0))}</strong></span><DialogClose asChild><Button>Done</Button></DialogClose></>}>
      <div className="flex gap-2">
        <Input autoFocus className="max-w-xs font-mono uppercase" placeholder="CV-XXXX" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void look(); } }} />
        <Button onClick={look} disabled={busy || !code.trim()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}</Button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!!used.length && (
        <div className="divide-y rounded-md border text-sm">
          {used.map((v) => (
            <div key={v.code} className="flex items-center justify-between gap-2 px-3 py-2">
              <span><span className="font-mono font-medium">{v.code}</span><span className="block text-[11px] text-muted-foreground">{v.customer_name ?? "—"}{v.expires_on ? ` · valid till ${formatDate(v.expires_on)}` : ""}</span></span>
              <span className="flex items-center gap-2"><strong className="tabular-nums">{inr(v.balance)}</strong><Button size="sm" variant="destructiveOutline" onClick={() => onRemove(v.code)}>Remove</Button></span>
            </div>
          ))}
        </div>
      )}
    </PosDialog>
  );
}

/** Alt+P — a new price for the chosen line. */
export function PriceDialog({ label, rate, start, listRate, canOverride, locked, reason, onApply, onClose }: {
  /** Typed on the line already: only the reason is missing. */
  start?: number;
  label: string; rate: number; listRate: number; canOverride: boolean; locked?: boolean; reason: string | null; onApply: (rate: number, reason: string | null) => void; onClose: () => void;
}) {
  const [v, setV] = useState(String(start ?? rate));
  const [why, setWhy] = useState(reason ?? "");
  const n = Number(v);
  const changed = Math.abs(n - listRate) > 0.004;
  const blocked = changed && (!canOverride || (locked && n < listRate));
  const ok = v !== "" && n >= 0 && !blocked && (!changed || !!why.trim());
  const apply = () => { if (ok) onApply(Math.round(n * 100) / 100, changed ? why.trim() : null); };
  return (
    <PosDialog open onClose={onClose} title={`Price · ${label}`} description={`Price list: ${inr(listRate)}`}
      footer={<><Button variant="outline" onClick={() => onApply(listRate, null)}>Back to {inr(listRate)}</Button><Button onClick={apply} disabled={!ok}>Apply</Button></>}>
      <Field label="New rate (₹)"><MoneyInput autoFocus={start === undefined} value={v} onChange={setV} onEnter={apply} /></Field>
      {changed && <Field label="Reason for changing the price" required><Input autoFocus={start !== undefined} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Old stock, matched another shop…" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } }} /></Field>}
      {blocked && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{locked && n < listRate ? "Discount is locked on this item." : "Changing a price needs a supervisor (price override)."}</p>}
    </PosDialog>
  );
}
