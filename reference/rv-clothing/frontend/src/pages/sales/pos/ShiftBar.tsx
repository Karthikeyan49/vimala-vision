import { useCallback, useEffect, useState } from "react";
import { ArrowDownToLine, ChevronDown, Clock, LockKeyhole, Printer, Wallet } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Kbd, MoneyInput, SegmentedControl } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useHotkeys } from "@/hooks/useHotkeys";
import { api } from "@/lib/api/admin";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { formatDateTime, inr } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { nowLocal, posStore, type DropTarget, type PosCatalog, type PosDevice, type PosShift } from "@/lib/pos/store";
import { flushCash } from "@/lib/pos/cashSync";
import { denomPayload, denomTotal } from "@/lib/pos/tenders";
import { DenomCounter, FiguresTable, MovesList, type CashMove, type ShiftFigures, type ShiftRow } from "./shiftParts";

interface Current { shift: ShiftRow | null; cash: CashMove[]; last_closed: { shift_no: string; counted_cash: number; closed_at: string } | null; categories: string[]; drop_targets: DropTarget[]; cash_out_limit: number }
type Dialog = "open" | "cash" | "x" | "close" | null;

/**
 * The counter's shift (POS-a): who is on the drawer since when with what float, and the keys —
 * Alt+O open a shift (needs the network), Alt+I cash in / out / drop (queued when offline),
 * Alt+X the X report so far, Alt+Z close with the counted cash and print the Z report.
 */
export function ShiftBar({ device, catalog, online, enabled, onShift }: { device: PosDevice; catalog: PosCatalog; online: boolean; enabled: boolean; onShift?: (shift: PosShift | null) => void }) {
  const [shift, setShiftState] = useState<PosShift | null>(() => posStore.shift(device.id) ?? catalog.shift ?? null);
  const [info, setInfo] = useState<Current | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [pendingCash, setPendingCash] = useState(() => posStore.cashQueue(device.id).length);
  const setShift = (s: PosShift | null) => { posStore.setShift(device.id, s); setShiftState(s); };

  const load = useCallback(async () => {
    if (!navigator.onLine) return;
    try {
      const r = await api.get<Current>("/pos/shifts/current", { device_id: device.id });
      setInfo(r.data);
      const s = r.data.shift;
      const local: PosShift | null = s ? { id: s.id, shift_no: s.shift_no, device_id: s.device_id, location_id: s.location_id, user_id: s.user_id, cashier_name: s.cashier_name, opened_at: s.opened_at, opening_float: s.opening_float, status: s.status } : null;
      posStore.setShift(device.id, local);
      setShiftState(local);
      const n = await flushCash(device.id);
      if (n) toast.success(`${n} cash entr${n === 1 ? "y" : "ies"} sent to the server`);
      setPendingCash(posStore.cashQueue(device.id).length);
    } catch { /* offline or no access: keep what the device knows */ }
  }, [device.id]);
  useEffect(() => { if (online) void load(); }, [online, load]);
  useEffect(() => { onShift?.(shift); }, [onShift, shift]);

  const need = (d: Exclude<Dialog, null>) => {
    if (d === "open") { if (shift) { toast.info(`Shift ${shift.shift_no} is already open`); return; } if (!online) { toast.error("Opening a shift needs the network"); return; } }
    else if (!shift) { toast.info("No shift is open on this counter — Alt+O to open one"); return; }
    if ((d === "x" || d === "close") && !online) { toast.error(d === "x" ? "The X report needs the network" : "Closing a shift needs the network — keep billing, close when back online"); return; }
    setDialog(d);
  };
  useHotkeys({ "alt+o": () => need("open"), "alt+i": () => need("cash"), "alt+x": () => need("x"), "alt+z": () => need("close") }, enabled && dialog === null);
  const close = () => setDialog(null);

  const entry = "min-h-9 justify-between gap-6 max-sm:min-h-11";
  return (
    <>
      {shift ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="field" className="h-8 max-w-full bg-card max-sm:min-h-10" title={`Shift ${shift.shift_no} · opened ${formatDateTime(shift.opened_at)} · float ${inr(shift.opening_float)}`}>
              <Clock className="text-primary" /><span className="truncate"><span className="max-sm:hidden">Shift </span>{shift.shift_no}<span className="font-normal text-muted-foreground max-md:hidden"> · {shift.cashier_name ?? "—"} · float {inr(shift.opening_float)}</span></span><ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuItem className={entry} onSelect={() => need("cash")}><span className="flex items-center gap-2"><Wallet className="h-4 w-4" /> Cash in / out</span><Kbd>Alt+I</Kbd></DropdownMenuItem>
            <DropdownMenuItem className={entry} onSelect={() => need("x")}><span className="flex items-center gap-2"><Printer className="h-4 w-4" /> X report</span><Kbd>Alt+X</Kbd></DropdownMenuItem>
            <DropdownMenuItem className={entry} onSelect={() => need("close")}><span className="flex items-center gap-2"><LockKeyhole className="h-4 w-4" /> Close shift</span><Kbd>Alt+Z</Kbd></DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button type="button" size="sm" className="h-8 max-sm:min-h-10" disabled={!online} title={online ? "Alt+O" : "Opening a shift needs the internet"} onClick={() => need("open")}><Clock /> Open shift</Button>
          <span className="text-amber-800">{catalog.policy.require_open_shift ? "No shift is open. Open one to save bills." : "No shift is open."}{info?.last_closed ? <span className="text-muted-foreground max-md:hidden"> Last closed: {info.last_closed.shift_no}, {formatDateTime(info.last_closed.closed_at)}.</span> : null}</span>
        </span>
      )}
      {pendingCash > 0 && <span className="text-amber-800">{pendingCash} cash entr{pendingCash === 1 ? "y" : "ies"} waiting</span>}
      {dialog === "open" && <OpenDialog device={device} onClose={close} onDone={(s) => { setShift(s); void load(); }} />}
      {dialog === "cash" && shift && <CashDialog device={device} shift={shift} info={info} catalog={catalog} onClose={close} onQueued={() => setPendingCash(posStore.cashQueue(device.id).length)} />}
      {dialog === "x" && shift && <XDialog shiftId={shift.id} onClose={close} />}
      {dialog === "close" && shift && <CloseDialog shift={shift} onClose={close} onDone={() => { setShift(null); void load(); }} />}
    </>
  );
}

function OpenDialog({ device, onClose, onDone }: { device: PosDevice; onClose: () => void; onDone: (s: PosShift) => void }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Open a shift · ${device.name}`} confirmSubmit={{ title: (`Open a shift · ${device.name}`) + "?", body: "This opens the counter shift with the entered cash float.", confirmLabel: `Open with ${inr(denomTotal(counts))}` }} size="lg" submitLabel={`Open with ${inr(denomTotal(counts))}`}
      description="Count the float in the drawer note by note. Bills from now on belong to this shift until it is closed."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<ShiftRow>("/pos/shifts", { device_id: device.id, opening_float: denomTotal(counts), denominations: denomPayload(counts), notes: notes || null }, { idempotencyKey });
        const s = r.data;
        onDone({ id: s.id, shift_no: s.shift_no, device_id: s.device_id, location_id: s.location_id, user_id: s.user_id, cashier_name: s.cashier_name, opened_at: s.opened_at, opening_float: s.opening_float, status: s.status });
        return r;
      }}>
      <DenomCounter counts={counts} onChange={setCounts} autoFocus />
      <Field label="Note"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Change from the office, ₹200 short in coins…" /></Field>
    </FormDialog>
  );
}

function CashDialog({ device, shift, info, catalog, onClose, onQueued }: { device: PosDevice; shift: PosShift; info: Current | null; catalog: PosCatalog; onClose: () => void; onQueued: () => void }) {
  const [type, setType] = useState<"paid_in" | "paid_out" | "drop">("paid_out");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("");
  const [reason, setReason] = useState("");
  const targets = info?.drop_targets ?? catalog.drop_targets ?? [];
  const [to, setTo] = useState<number | null>(targets[0]?.id ?? null);
  const categories = info?.categories ?? catalog.cash_categories ?? [];
  const limit = info?.cash_out_limit ?? catalog.policy.cash_out_limit ?? 0;
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Cash in / out · ${shift.shift_no}`} confirmSubmit={{ title: (`Cash in / out · ${shift.shift_no}`) + "?", body: "The entered amount will be recorded as a cash movement in this shift.", confirmLabel: "Record" }} size="md" submitLabel="Record" onFieldErrors={setErrors}
      description={type === "paid_out" ? `Money taken out of the drawer for an expense${limit > 0 ? ` (up to ${inr(limit)} a shift)` : ""}.` : type === "drop" ? "Cash taken from the drawer to the office safe or the bank." : "Money put into the drawer (change top-up, a refund returned)."}
      onSubmit={async () => {
        if (type === "paid_out" && catalog.policy.can_cash_out === false && navigator.onLine) throw new Error("Taking cash out needs a supervisor (cash-out permission).");
        const entry = { local_id: posStore.newLocalId(), shift_id: shift.id, type, amount: Number(amount || 0), category: category || null, reason: reason || null, to_account_id: type === "drop" ? to : null, at: nowLocal() };
        if (navigator.onLine) {
          try {
            const r = await api.post<{ drawer: number }>(`/pos/shifts/${shift.id}/cash`, entry);
            toast.info(`Drawer should now hold ${inr(r.data.drawer)}`);
            return r;
          } catch (e) {
            if (!isApiError(e) || !e.isNetworkError) throw e;   // only a dropped network falls back to the queue
          }
        }
        posStore.setCashQueue(device.id, [...posStore.cashQueue(device.id), { entry, status: "pending", tries: 0 }]);
        onQueued();
        return { message: "Saved on this counter. It goes to the server when the internet is back." };
      }}>
      <SegmentedControl ariaLabel="Type" value={type} onChange={setType} options={[{ value: "paid_out", label: "Cash out" }, { value: "paid_in", label: "Cash in" }, { value: "drop", label: "Drop" }]} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount (₹)" required error={errors.amount}><MoneyInput autoFocus value={amount} onChange={setAmount} /></Field>
        {type === "drop"
          ? <Field label="To" required error={errors.to_account_id}><NativeSelect value={to ?? ""} onChange={(v) => setTo(v ? Number(v) : null)} options={targets.map((t) => ({ value: t.id, label: t.name }))} /></Field>
          : <Field label="For" required={type === "paid_out"} error={errors.category}><NativeSelect value={category} onChange={setCategory} placeholder="Choose…" options={categories.map((c) => ({ value: c, label: c }))} /></Field>}
      </div>
      <Field label="Reason" required={type !== "drop"} error={errors.reason}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === "paid_out" ? "Tea for 6 staff" : ""} /></Field>
    </FormDialog>
  );
}

function XDialog({ shiftId, onClose }: { shiftId: number; onClose: () => void }) {
  const [data, setData] = useState<{ shift: ShiftRow; figures: ShiftFigures; cash: CashMove[] } | null>(null);
  useEffect(() => { api.get<typeof data>(`/pos/shifts/${shiftId}/x-report`).then((r) => setData(r.data)).catch((e) => { toast.error(errorMessage(e)); onClose(); }); }, [shiftId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={data ? `X report · ${data.shift.shift_no}` : "X report"} size="lg" submitLabel="Print" successMessage=""
      description="The figures so far. Nothing is closed or reset."
      onSubmit={async () => { openPrintPreview(`/print/z-report/${shiftId}?kind=x`, "X report"); return null; }}>
      {data ? <><FiguresTable f={data.figures} /><MovesList moves={data.cash} /></> : <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
    </FormDialog>
  );
}

function CloseDialog({ shift, onClose, onDone }: { shift: PosShift; onClose: () => void; onDone: () => void }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [upi, setUpi] = useState("");
  const [card, setCard] = useState("");
  const [reason, setReason] = useState("");
  const [x, setX] = useState<ShiftFigures | null>(null);
  const [showExpected, setShowExpected] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => { api.get<{ figures: ShiftFigures }>(`/pos/shifts/${shift.id}/x-report`).then((r) => setX(r.data.figures)).catch(() => setX(null)); }, [shift.id]);
  const counted = denomTotal(counts);
  const diff = x ? Math.round((counted - x.expected.cash) * 100) / 100 : null;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Close shift ${shift.shift_no}`} confirmSubmit={{ title: (`Close shift ${shift.shift_no}`) + "?", body: `${shift.shift_no} will close with cash ${inr(counted)}, UPI ${inr(Number(upi || 0))} and card ${inr(Number(card || 0))}; differences require approval.`, confirmLabel: "Close & print Z report" }} size="xl" submitLabel="Close & print Z report" onFieldErrors={setErrors}
      description="Count the drawer note by note, then type the UPI and card totals from the apps / machine. A difference needs a reason and waits for a supervisor."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<ShiftRow>(`/pos/shifts/${shift.id}/close`, {
          denominations: denomPayload(counts), counted_cash: counted, counted_upi: upi === "" ? null : Number(upi), counted_card: card === "" ? null : Number(card), variance_reason: reason || null,
        }, { idempotencyKey });
        openPrintPreview(`/print/z-report/${shift.id}`, "Z report");
        onDone();
        return r;
      }}>
      <DenomCounter counts={counts} onChange={setCounts} autoFocus />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="UPI total (₹)" error={errors.counted_upi} hint={x ? `Bills say ${inr(x.expected.upi)}` : undefined}><MoneyInput value={upi} onChange={setUpi} /></Field>
        <Field label="Card total (₹)" error={errors.counted_card} hint={x ? `Bills say ${inr(x.expected.card)}` : undefined}><MoneyInput value={card} onChange={setCard} /></Field>
        <Field label="Reason for any difference" error={errors.variance_reason}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {x && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
          {showExpected
            ? <span>Expected cash <strong className="tabular-nums">{inr(x.expected.cash)}</strong> · counted <strong className="tabular-nums">{inr(counted)}</strong> · difference <strong className={`tabular-nums ${diff && Math.abs(diff) >= 0.01 ? "text-red-600" : "text-emerald-700"}`}>{inr(diff ?? 0)}</strong></span>
            : <span className="text-muted-foreground">Count first — then check against what the bills expect.</span>}
          <Button type="button" size="sm" variant="outline" onClick={() => setShowExpected((v) => !v)}><ArrowDownToLine className="h-4 w-4" /> {showExpected ? "Hide" : "Show"} expected</Button>
        </div>
      )}
    </FormDialog>
  );
}
