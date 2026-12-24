import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Building2, Contact, GraduationCap, Loader2, Search, UserRound, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Kbd, KeyHints, MoneyInput, NumberStepper, PhoneInput, SegmentedControl } from "@/components/forms";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { inr } from "@/lib/format";
import { posBundleEligible, posPrice, type PosBundle, type PosCatalog, type PosExchange, type PosItem, type PosRoll, type PosSalesperson, type PosStudent, type StudentUpdates } from "@/lib/pos/store";
import { pctOf } from "@/lib/pos/priceCart";
import { qty as fmtQty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { confirmAction } from "@/lib/confirm";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { FormTouchContext, useTouchedForm } from "@/components/erp/useTouchedForm";

/*
 * The counter's pop-ups (SL-02, docs/IMPLEMENTATION-PLAN.md §4). Each one is finished from the
 * keyboard: ↑ ↓ move, 1–9 pick, Enter takes the highlighted row, Esc closes.
 */

/** A list of choices worked by ↑ ↓, the digits 1–9 and Enter. */
export function KeyList<T>({ rows, render, aside, onPick, empty = "Nothing found", digits = true, autoFocus = true, className }: {
  /** A button of its own at the end of a row. */
  aside?: (row: T) => ReactNode;
  rows: T[]; render: (row: T, active: boolean) => ReactNode; onPick: (row: T) => void; empty?: string; digits?: boolean; autoFocus?: boolean; className?: string;
}) {
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setAt(0); }, [rows.length]);
  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus]);
  useEffect(() => { box.current?.querySelector(`[data-row="${at}"]`)?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <div ref={box} tabIndex={0} role="listbox" className={cn("max-h-[55vh] overflow-y-auto rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(rows.length - 1, i + 1)); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
        else if (e.target !== e.currentTarget) return;
        else if (e.key === "Enter" && rows[at]) { e.preventDefault(); onPick(rows[at]); }
        else if (digits && /^[1-9]$/.test(e.key) && rows[Number(e.key) - 1]) { e.preventDefault(); onPick(rows[Number(e.key) - 1]); }
      }}>
      {!rows.length && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>}
      {rows.map((r, i) => (
        <div key={i} data-row={i} onMouseEnter={() => setAt(i)} className={cn("flex items-center border-b pr-1 transition-colors last:border-b-0", i === at ? "bg-primary/10" : "hover:bg-muted/60")}>
          <button type="button" role="option" aria-selected={i === at} tabIndex={-1} onClick={() => onPick(r)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 py-2 text-left text-sm">
            {digits && i < 9 ? <Kbd className="shrink-0">{i + 1}</Kbd> : <span className="w-5 shrink-0" />}
            <span className="min-w-0 flex-1">{render(r, i === at)}</span>
          </button>
          {aside?.(r)}
        </div>
      ))}
    </div>
  );
}

export function PosDialog({ open, onClose, title, description, children, footer, wide, dirty, busy = false }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; footer?: ReactNode; wide?: boolean; dirty?: boolean; busy?: boolean }) {
  const touched = useTouchedForm<HTMLDivElement>();
  const id = useId();
  const isDirty = dirty ?? touched.touched;
  const { markClean } = useUnsavedChanges(open && isDirty, id);
  const closing = useRef(false);
  const requestClose = async () => {
    if (closing.current || busy) return;
    closing.current = true;
    try {
      if (isDirty && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", cancelLabel: "Keep editing", confirmLabel: "Discard changes", destructive: true, safePrimary: true }))) return;
      markClean(); touched.reset(); onClose();
    } finally { closing.current = false; }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) void requestClose(); }}>
      <DialogContent className={cn("max-h-[92vh] overflow-y-auto", wide ? "max-w-3xl" : "max-w-lg")}>
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        <FormTouchContext.Provider value={touched.touch}>
        <div ref={touched.rootRef} className="space-y-3">
        {children}
        {footer && <DialogFooter className="flex-wrap items-center gap-2 sm:justify-between">{footer}</DialogFooter>}
        </div>
        </FormTouchContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** A style with several sizes (or an essential with tiers): pick one — tap, 1–9 or arrows. "Type bed → its three rates." */
export function SizePickDialog({ items, qty, onPick, onClose }: { items: PosItem[]; qty: number; onPick: (item: PosItem) => void; onClose: () => void }) {
  const name = items[0]?.name ?? "";
  const hasTier = items.some((i) => i.tier);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setAt(0); }, [items.length]);
  useEffect(() => { box.current?.focus(); }, []);
  return (
    <PosDialog open onClose={onClose} title={name} description={`Pick the ${hasTier ? "quality" : "size"}${qty !== 1 ? ` — ${qty} will be added` : ""}.`}>
      <div
        ref={box}
        tabIndex={0}
        className={cn("grid max-h-[55vh] gap-2 overflow-y-auto p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring", hasTier ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2 sm:grid-cols-3")}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); setAt((i) => Math.min(items.length - 1, i + 1)); }
          else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
          else if (e.key === "Enter" && items[at]) { e.preventDefault(); onPick(items[at]); }
          else if (/^[1-9]$/.test(e.key) && items[Number(e.key) - 1]) { e.preventDefault(); onPick(items[Number(e.key) - 1]); }
        }}
      >
        {items.map((i, idx) => (
          <button
            key={i.id}
            type="button"
            onMouseEnter={() => setAt(idx)}
            onClick={() => onPick(i)}
            className={cn(
              "flex min-h-12 cursor-pointer flex-col justify-between gap-1 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              idx === at ? "border-primary bg-primary/10" : "border-input bg-card hover:border-primary/60 hover:bg-muted/60",
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <strong className="text-base leading-tight">
                {i.tier ? i.tier[0].toUpperCase() + i.tier.slice(1) : i.size || i.colour || "One size"}
              </strong>
              {idx < 9 && <Kbd className="shrink-0">{idx + 1}</Kbd>}
            </span>
            {i.colour && i.size ? <span className="text-xs text-muted-foreground">{i.colour}</span> : null}
            <span className="flex w-full items-baseline justify-between gap-2 pt-0.5">
              <span className="text-sm font-semibold tabular-nums">{i.rate > 0 ? inr(i.rate) : "Price missing"}</span>
              <span className={cn("text-xs tabular-nums", i.available > 0 ? "text-muted-foreground" : "font-semibold text-red-600")}>
                {i.available > 0 ? `${fmtQty(i.available, i.uom)} here` : "0 here"}
              </span>
            </span>
          </button>
        ))}
      </div>
      <KeyHints items={[["1–9", "pick"], ["↑ ↓", "move"], ["Enter", "add"], ["Esc", "close"]]} />
    </PosDialog>
  );
}

/** Fabric by the metre — what a parent asks for at the stall ("only shirting, 2.5 m"), cut from the roll the cashier picks (brief v2 I2). */
export function MetresDialog({ item, schools, schoolId, rolls, startRoll, onAdd, onClose }: {
  item: PosItem; schools: PosCatalog["schools"]; schoolId: number | null; rolls: PosRoll[]; startRoll?: string | null;
  onAdd: (metres: number, note: string | null, roll: PosRoll | null) => void; onClose: () => void;
}) {
  const [m, setM] = useState("1");
  const [school, setSchool] = useState<string>(schoolId ? String(schoolId) : "");
  const [forWhat, setForWhat] = useState<"shirt" | "pant" | "set" | "other">("shirt");
  const mine = rolls.filter((r) => r.variant_id === item.id);
  const [lot, setLot] = useState<string>(startRoll ?? mine.find((r) => r.metres >= 1)?.lot_no ?? mine[0]?.lot_no ?? "");
  const roll = mine.find((r) => r.lot_no === lot) ?? null;
  const short = roll !== null && Number(m) > roll.metres + 0.0005;
  const add = () => {
    const n = Number(m);
    if (!(n > 0)) return;
    const sch = schools.find((s) => String(s.id) === school)?.name;
    onAdd(n, [forWhat === "other" ? null : forWhat === "set" ? "Full set" : forWhat === "shirt" ? "Shirt" : "Pant", sch].filter(Boolean).join(" · ") || null, roll);
  };
  return (
    <PosDialog open onClose={onClose} title={`Cut ${item.name}`} description={`${inr(item.rate)} a metre · ${fmtQty(item.available, "m")} here`}
      footer={<><KeyHints items={[["↑ ↓", "±0.5 m"], ["1–5", "quick metres"], ["Enter", "add"]]} /><Button onClick={add}>Add {Number(m) > 0 ? `${m} m · ${inr(Number(m) * item.rate)}` : ""}</Button></>}>
      <div className="grid gap-3" onKeyDown={(e) => { const q = ({ "1": "1", "2": "1.5", "3": "2", "4": "2.5", "5": "3" } as Record<string, string>)[e.key]; if (q && (e.target as HTMLElement).tagName !== "INPUT") { e.preventDefault(); setM(q); } }}>
        <Field label="Metres"><NumberStepper value={m} onChange={setM} uom="m" step={0.5} autoFocus onEnter={add} /></Field>
        <div className="flex flex-wrap gap-1.5">{["1", "1.5", "2", "2.5", "3", "3.5", "4"].map((q) => <Button key={q} type="button" size="sm" variant={m === q ? "default" : "outline"} onClick={() => setM(q)}>{q} m</Button>)}</div>
        {mine.length > 0 && (
          <Field label="Cut from roll" hint="The roll's metres go down by what is sold">
            <div className="flex flex-wrap gap-1.5">{mine.map((r) => (
              <Button key={r.lot_no} type="button" size="sm" variant={lot === r.lot_no ? "default" : "outline"} onClick={() => setLot(r.lot_no)} className="font-mono">
                {r.roll_no} · {fmtQty(r.metres, "m")}{r.shade ? ` · ${r.shade}` : ""}
              </Button>
            ))}</div>
            {short && <p className="mt-1 text-xs text-amber-700">{roll?.roll_no} has only {fmtQty(roll?.metres ?? 0, "m")} — choose another roll.</p>}
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="For"><SegmentedControl value={forWhat} onChange={setForWhat} size="sm" options={[{ value: "shirt", label: "Shirt" }, { value: "pant", label: "Pant" }, { value: "set", label: "Full set" }, { value: "other", label: "Other" }]} /></Field>
          <Field label="School pattern"><NativeSelect value={school} onChange={setSchool} placeholder="Any school" options={schools.map((s) => ({ value: s.id, label: s.name }))} /></Field>
        </div>
      </div>
    </PosDialog>
  );
}

/** Alt+S — who sold one line (for the commission), when it is not the bill's own sales person. */
export function SalespersonDialog({ people, current, onPick, onClose, title = "Salesperson", description = "Chosen before the sale, for their commission. Stays for the next bills.", emptyLabel = "No salesperson" }: {
  people: PosSalesperson[]; current: number | null; onPick: (p: PosSalesperson | null) => void; onClose: () => void;
  title?: string; description?: string; emptyLabel?: string;
}) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => [{ id: 0, code: "", name: emptyLabel, commission_pct: 0 }, ...people].filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.code.toLowerCase() === q.toLowerCase()), [people, q, emptyLabel]);
  return (
    <PosDialog open onClose={onClose} title={title} description={description}>
      <Input data-no-dirty autoFocus placeholder="Type a name or code…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus(); } else if (e.key === "Enter" && rows.length) { e.preventDefault(); onPick(rows[0].id ? rows[0] : null); } }} />
      <KeyList rows={rows} autoFocus={false} onPick={(p) => onPick(p.id ? p : null)} render={(p) => (
        <span className="flex items-center justify-between"><span className={cn(p.id === current && "font-semibold text-primary")}>{p.name}{p.code ? <span className="ml-2 font-mono text-xs text-muted-foreground">{p.code}</span> : null}</span>{p.id ? <span className="text-xs text-muted-foreground">{p.commission_pct}%</span> : null}</span>
      )} />
    </PosDialog>
  );
}

/** Things without a barcode: essentials by tier, sets and packages, fabric by the metre. */
export function QuickItemsDialog({ catalog, schoolId, onItem, onBundle, onClose }: { catalog: PosCatalog; schoolId: number | null; onItem: (i: PosItem) => void; onBundle: (b: PosBundle) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"essential" | "sets" | "fabric">("essential");
  type QuickRow = { b: PosBundle; i?: undefined } | { i: PosItem; b?: undefined };
  const rows = useMemo<QuickRow[]>(() => {
    const t = q.trim().toLowerCase();
    const match = (s: string) => !t || s.toLowerCase().includes(t);
    const groupId = catalog.schools.find((x) => x.id === schoolId)?.group_id ?? null;
    if (kind === "sets") return (catalog.bundles ?? []).filter((b) => posBundleEligible(b, schoolId, groupId) && match(`${b.name} ${b.code}`)).map((b) => ({ b }));
    return catalog.items.filter((i) => (!schoolId || !i.school_id || i.school_id === schoolId) && (kind === "fabric" ? i.uom === "m" : i.item_type === "essential" || (!i.barcode && i.item_type === "accessory")) && match(`${i.label} ${i.short_name ?? ""} ${i.variant_sku}`)).map((i) => ({ i }));
  }, [catalog, q, kind, schoolId]);
  return (
    <PosDialog wide open onClose={onClose} title="Quick items" description="Hostel essentials, sets & packages and fabric by the metre — no barcode needed.">
      <SegmentedControl value={kind} onChange={setKind} options={[{ value: "essential", label: "Hostel essentials" }, { value: "sets", label: "Sets & packages" }, { value: "fabric", label: "Fabric by metre" }]} />
      <Input data-no-dirty autoFocus placeholder="Type to filter — bed, towel, mug…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus(); } }} />
      <KeyList rows={rows} autoFocus={false} onPick={(r) => (r.b ? onBundle(r.b) : onItem(r.i!))} render={(r) => r.b ? (
        <span className="flex items-center justify-between gap-2"><span><strong>{r.b.name}</strong><span className="ml-2 text-xs text-muted-foreground">{r.b.kind === "set" ? "Set" : "Package"}{r.b.tier ? ` · ${r.b.tier}` : ""}</span></span><span className="text-right"><span className="block font-semibold tabular-nums">{inr(r.b.price)}</span><span className="text-xs text-muted-foreground">{r.b.available} can be made</span></span></span>
      ) : (() => {
        const rate = posPrice(r.i!, schoolId, 1)?.rate;
        return (
          <span className="flex items-center justify-between gap-2"><span>{r.i!.label}</span><span className="text-right"><span className="block font-semibold tabular-nums">{rate ? `${inr(rate)}${r.i!.uom === "m" ? " / m" : ""}` : "Price missing"}</span><span className={cn("text-xs", r.i!.available > 0 ? "text-muted-foreground" : "text-red-600")}>{fmtQty(r.i!.available, r.i!.uom)}</span></span></span>
        );
      })()} />
    </PosDialog>
  );
}

/** Alt+D — a discount on one line, in rupees or %, with its reason and cap check. */
export function DiscountDialog({
  total,
  current,
  currentPct,
  reason,
  needReason,
  title = "Line discount",
  description,
  pctLabel = "% of line",
  maxPct,
  start,
  onApply,
  onClose,
}: {
  /** Typed on the line already: only the reason is missing. */
  start?: { mode: "amount" | "pct"; value: string };
  total: number;
  current: number;
  currentPct?: number | null;
  reason: string;
  needReason: boolean;
  title?: string;
  description?: string;
  pctLabel?: string;
  maxPct?: number | null;
  onApply: (amount: number, reason: string, pctUsed: number | null) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"amount" | "pct">(start?.mode ?? (currentPct ? "pct" : "amount"));
  const [v, setV] = useState(start?.value ?? (currentPct ? String(currentPct) : current ? String(current) : ""));
  const [why, setWhy] = useState(reason);
  const amount = mode === "pct" ? pctOf(total, Number(v) || 0) : Number(v) || 0;
  const maxAmt = maxPct != null ? pctOf(total, maxPct) : null;
  const overCap = maxAmt != null && amount > maxAmt + 0.004;
  const ok = amount >= 0 && amount <= total + 0.004 && !overCap && (!amount || !needReason || !!why.trim());
  const apply = () => {
    if (!ok) return;
    const pctUsed = mode === "pct" && Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : null;
    onApply(Math.round(amount * 100) / 100, why.trim(), pctUsed);
  };
  return (
    <PosDialog open onClose={onClose} title={title} description={description ?? `Bill ${inr(total)}`}
      footer={<><span className="text-sm">Discount <strong>{inr(amount)}</strong> → pay <strong>{inr(Math.max(0, total - amount))}</strong></span><Button onClick={apply} disabled={!ok}>Apply</Button></>}>
      <SegmentedControl value={mode} onChange={setMode} options={[{ value: "amount", label: "₹ amount" }, { value: "pct", label: pctLabel }]} />
      {mode === "amount" ? <MoneyInput autoFocus={!start} value={v} onChange={setV} onEnter={apply} /> : <NumberStepper autoFocus={!start} value={v} onChange={setV} uom="%" step={1} max={100} onEnter={apply} />}
      {overCap && <p className="text-xs font-medium text-destructive">Exceeds the {maxPct}% discount limit for cashiers.</p>}
      <Field label={`Reason${needReason ? " (required)" : ""}`}><Input autoFocus={!!start} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Sibling discount, damaged piece…" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } }} /></Field>
    </PosDialog>
  );
}

const last10 = (p?: string | null) => (p ?? "").replace(/\D/g, "").slice(-10);
const isMobile = (p?: string | null) => /^[6-9]\d{9}$/.test(last10(p));
type Kind = NonNullable<PosStudent["kind"]>;
/** What the counter may correct on a known customer, by kind; the server keeps it with the bill. */
const FIXABLE: Record<Kind, (keyof StudentUpdates)[]> = {
  student: ["class_name", "gender", "parent_name", "admission_no", "dhobi_no", "loyalty_card_no"],
  corporate: ["department", "designation", "gender", "admission_no", "loyalty_card_no"],
  regular: ["gender", "loyalty_card_no"],
};
const KIND_TEXT: Record<Kind, { noun: string; phone: string; search: string; use: string }> = {
  student: { noun: "student", phone: "Parent's mobile", search: "Student ID, dhobi, loyalty card or name", use: "Use student" },
  corporate: { noun: "staff member", phone: "Mobile", search: "Employee ID, loyalty card or name", use: "Use staff member" },
  regular: { noun: "customer", phone: "Mobile", search: "Loyalty card or name", use: "Use customer" },
};
const sub = (s: PosStudent) => [s.school_name ?? s.client_name, s.class_name && `Class ${s.class_name}`, s.department, s.gender === "male" ? (s.kind === "student" ? "Boy" : "Male") : s.gender === "female" ? (s.kind === "student" ? "Girl" : "Female") : null].filter(Boolean).join(" · ");

/**
 * A customer with their details: a school's student, a corporate client's staff member or a regular customer, found by the
 * mobile. A number used before fills the person in (several people on one number are listed to pick from); a new number opens
 * the details to take at this first sale, and next time the number fills them in. A walk-in needs none of this.
 */
export function CustomerDialog({ online, catalog, schoolId, current, typed, onStudent, onClose }: {
  online: boolean; catalog: PosCatalog; schoolId: number | null; current: PosStudent | null; typed: { name: string; phone: string }; onStudent: (s: PosStudent) => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>(current?.kind ?? "student");
  return (
    <PosDialog wide open onClose={onClose} title="Customer details" description="Found by the mobile. For a new number, take the details once.">
      <SegmentedControl value={kind} onChange={setKind} options={[{ value: "student", label: "School", icon: GraduationCap }, { value: "corporate", label: "Corporate", icon: Building2 }, { value: "regular", label: "Regular", icon: Contact }]} />
      <PersonByPhone key={kind} kind={kind} online={online} catalog={catalog} schoolId={schoolId} typed={typed} current={current && (current.kind ?? "student") === kind ? current : null} onStudent={onStudent} />
    </PosDialog>
  );
}

/** One bill for two children: whose are these pieces? Children on the same mobile first, or search in the same school. */
export function ChildDialog({ student, schoolId, current, onPick, onClose }: {
  student: PosStudent; schoolId: number | null; current: number | null; onPick: (s: PosStudent | null) => void; onClose: () => void;
}) {
  const [same, setSame] = useState<PosStudent[]>([]);
  useEffect(() => {
    if (!student.phone) return;
    let live = true;
    api.get<PosStudent[]>("/students/lookup", { q: student.phone, kind: "student" })
      .then((r) => { if (live) setSame((r.data ?? []).filter((s) => s.id !== student.id && s.school_id === schoolId)); }).catch(() => undefined);
    return () => { live = false; };
  }, [student, schoolId]);
  const pick = (s: PosStudent) => {
    if (s.school_id !== schoolId) { toast.error(`${s.name} is in another school: make a bill of its own.`); return; }
    onPick(s.id === student.id ? null : s);
  };
  return (
    <PosDialog open onClose={onClose} title="For which child?" description="The pieces go to that child's own history and dhobi number. Only children of the same school.">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={current ? "outline" : "default"} onClick={() => onPick(null)}>{student.name}</Button>
        {same.map((s) => <Button key={s.id} type="button" variant={current === s.id ? "default" : "outline"} onClick={() => pick(s)}>{s.name}{s.class_name ? ` · ${s.class_name}` : ""}</Button>)}
      </div>
      <PersonSearch kind="student" schoolId={schoolId} onPick={pick} />
    </PosDialog>
  );
}

function PersonByPhone({ kind, online, catalog, schoolId, current, typed, onStudent }: {
  typed: { name: string; phone: string };
  kind: Kind; online: boolean; catalog: PosCatalog; schoolId: number | null; current: PosStudent | null; onStudent: (s: PosStudent) => void;
}) {
  const t = KIND_TEXT[kind];
  const clients = catalog.clients ?? [];
  const blank = (phone = "", base?: Partial<PosStudent>): PosStudent => ({ kind, school_id: kind === "student" ? schoolId : null, party_id: null, name: "", admission_no: "", dhobi_no: "", loyalty_card_no: "", gender: null, class_name: "", parent_name: "", department: "", designation: "", ...base, id: null, phone });
  const [phone, setPhone] = useState(current?.phone ?? typed.phone);
  /** The person as on file, once found (by the mobile or a search). */
  const [found, setFound] = useState<PosStudent | null>(current?.id ? current : null);
  const [n, setN] = useState<PosStudent>(current ? { ...current } : blank("", { name: typed.name }));
  const [matches, setMatches] = useState<PosStudent[]>([]);
  const [look, setLook] = useState<"idle" | "busy" | "done">(current ? "done" : "idle");
  const [other, setOther] = useState(false);
  const nameBox = useRef<HTMLInputElement>(null);
  const looked = useRef(last10(current?.phone));

  const pick = (s: PosStudent) => {
    setFound(s);
    setN({ ...s, class_name: s.class_name ?? "", parent_name: s.parent_name ?? "", admission_no: s.admission_no ?? "", dhobi_no: s.dhobi_no ?? "", loyalty_card_no: s.loyalty_card_no ?? "", department: s.department ?? "", designation: s.designation ?? "" });
    if (s.phone) { setPhone(s.phone); looked.current = last10(s.phone); }
    setOther(false);
  };

  // A whole mobile number: look it up and fill in (online). Offline the details are typed; the server matches the number later.
  useEffect(() => {
    const num = last10(phone);
    if (num.length !== 10 || num === looked.current) return;
    looked.current = num;
    if (!online) { setMatches([]); setN((x) => ({ ...x, phone: num })); setLook("done"); return; }
    setLook("busy");
    api.get<PosStudent[]>("/students/lookup", { q: num, kind })
      .then((r) => {
        const same = (r.data ?? []).filter((s) => last10(s.phone) === num);
        setMatches(same);
        if (same.length === 1) { pick(same[0]); return; }
        // A new number, or several people on one number: the school / client and the parent carry over to a new one.
        setN((x) => ({ ...x, id: null, phone: num, school_id: x.school_id ?? same[0]?.school_id ?? (kind === "student" ? schoolId : null), party_id: x.party_id ?? same[0]?.party_id ?? null, parent_name: x.parent_name || same[0]?.parent_name || "" }));
        window.setTimeout(() => nameBox.current?.focus(), 30);
      })
      .catch(() => setMatches([]))
      .finally(() => setLook("done"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, online]);

  const typePhone = (v: string) => {
    const clean = v.replace(/[^\d+ ]/g, "");
    setPhone(clean);
    // Another number than the person found: start again from that number.
    if (found && last10(clean) !== last10(found.phone)) { setFound(null); setMatches([]); setN(blank(clean)); setLook("idle"); }
    if (last10(clean).length < 10) setLook("idle");
  };
  const another = () => { setFound(null); setN(blank(last10(phone), { school_id: found?.school_id ?? n.school_id ?? schoolId, party_id: found?.party_id ?? n.party_id ?? null, parent_name: found?.parent_name ?? n.parent_name ?? "" })); window.setTimeout(() => nameBox.current?.focus(), 30); };

  const changes = (): StudentUpdates | null => {
    if (!found) return null;
    const u: Record<string, unknown> = {};
    for (const k of FIXABLE[kind]) { const v = n[k] ?? ""; if (v && v !== (found[k] ?? "")) u[k] = v; }
    // Found by ID or name with no mobile on file: the typed number is kept, so it fills in next time.
    if (!found.phone && isMobile(phone)) u.phone = last10(phone);
    return Object.keys(u).length ? (u as StudentUpdates) : null;
  };
  const owner = kind === "student" ? !!n.school_id : kind === "corporate" ? !!n.party_id : true;
  const ready = found ? true : owner && !!n.name.trim() && isMobile(phone);
  const use = () => {
    if (!ready) return;
    if (found) { onStudent({ ...found, ...n, kind, id: found.id, name: found.name, school_id: found.school_id, school_name: found.school_name, party_id: found.party_id, client_name: found.client_name, phone: found.phone || last10(phone), updates: changes() }); return; }
    onStudent({
      ...n, kind, id: null, phone: last10(phone), balance: null, updates: null,
      school_name: kind === "student" ? catalog.schools.find((s) => s.id === n.school_id)?.name ?? null : null,
      client_name: kind === "corporate" ? clients.find((c) => c.id === n.party_id)?.name ?? null : null,
    });
  };

  const num = last10(phone);
  const status = look === "busy" ? "Looking up the number…"
    : num.length < 10 ? `Type the ${t.phone.toLowerCase()} (10 digits). A number used before fills the ${t.noun} in.`
    : found ? (kind === "student" ? "On file for this number. If the student has moved up a class, change it here: it is saved with the bill." : `On file for this number.`)
    : matches.length > 1 ? `${matches.length} people on this number: pick one (1–${Math.min(9, matches.length)}), or fill in another below.`
    : online ? "A new number: take the details for this first sale. Next time the number fills them in."
    : "Offline: take the details. The bill brings them to the server, which matches the number.";
  const male = kind === "student" ? "Boy" : "Male";
  const female = kind === "student" ? "Girl" : "Female";

  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); use(); }}>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t.phone} required className="min-w-[14rem]">
          <div className="relative max-w-[16rem]">
            <Input autoFocus inputMode="tel" maxLength={16} className="h-11 max-w-[16rem] text-lg tabular-nums tracking-wide" placeholder="98420 12345" value={phone} onChange={(e) => typePhone(e.target.value)} />
            {look === "busy" && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
          </div>
        </Field>
        <Button type="button" variant="outline" size="sm" disabled={!online} title={!online ? "Searching existing customers requires internet connection" : undefined} onClick={() => setOther((o) => !o)}><Search className="h-4 w-4" /> {t.search}</Button>
      </div>
      <p className={cn("text-xs", num.length === 10 && !found && look === "done" && !matches.length ? "font-medium text-amber-700" : "text-muted-foreground")}>{status}</p>

      {other && <PersonSearch kind={kind} schoolId={schoolId} onPick={pick} />}

      {!found && matches.length > 1 && (
        <KeyList rows={matches} autoFocus={false} onPick={pick} render={(s) => {
          const spendable = s.available_balance ?? s.balance ?? 0;
          return (
            <span className="flex items-center justify-between gap-3">
              <span className="min-w-0"><strong>{s.name}</strong><span className="block truncate text-xs text-muted-foreground" title={sub(s)}>{sub(s)}</span></span>
              {(spendable > 0 || (s.pending_refund_amount ?? 0) > 0) && (
                <span className="shrink-0 rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                  Advance {inr(spendable)}{(s.pending_refund_amount ?? 0) > 0 ? ` (${inr(s.pending_refund_amount)} held)` : ""}
                </span>
              )}
            </span>
          );
        }} />
      )}

      {found && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-sm">
          <span><strong>{found.name}</strong><span className="text-muted-foreground">{found.school_name || found.client_name ? ` · ${found.school_name ?? found.client_name}` : ""}{found.admission_no ? ` · ID ${found.admission_no}` : ""}</span>
            {((found.available_balance ?? found.balance ?? 0) > 0 || (found.pending_refund_amount ?? 0) > 0) && (
              <span className="ml-2 rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                Advance {inr(found.available_balance ?? found.balance ?? 0)}{(found.pending_refund_amount ?? 0) > 0 ? ` · ${inr(found.pending_refund_amount)} refund pending` : ""}
              </span>
            )}</span>
          <Button type="button" size="sm" variant="outline" onClick={another}><UserPlus className="h-4 w-4" /> Another {t.noun} on this number</Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {!found && <>
          {kind === "student" && <Field label="School" required className="col-span-2 sm:col-span-3"><NativeSelect value={n.school_id ?? ""} onChange={(v) => setN({ ...n, school_id: v ? Number(v) : null })} placeholder="Choose school" options={catalog.schools.map((s) => ({ value: s.id, label: s.name }))} /></Field>}
          {kind === "corporate" && <Field label="Corporate client" required className="col-span-2 sm:col-span-3"><NativeSelect value={n.party_id ?? ""} onChange={(v) => setN({ ...n, party_id: v ? Number(v) : null })} placeholder={clients.length ? "Choose client" : "No corporate clients yet (Sales → Customers → Hospital / B2B)"} options={clients.map((c) => ({ value: c.id, label: c.name }))} /></Field>}
          <Field label={kind === "student" ? "Student name" : "Name"} required className="col-span-2"><Input ref={nameBox} maxLength={120} value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} /></Field>
        </>}
        {kind === "student" && <Field label="Class / grade"><Input className="max-w-[10rem]" maxLength={20} value={n.class_name ?? ""} onChange={(e) => setN({ ...n, class_name: e.target.value })} placeholder="6 B" /></Field>}
        {kind === "corporate" && <>
          <Field label="Department"><Input maxLength={60} value={n.department ?? ""} onChange={(e) => setN({ ...n, department: e.target.value })} placeholder="Front office" /></Field>
          <Field label="Designation"><Input maxLength={60} value={n.designation ?? ""} onChange={(e) => setN({ ...n, designation: e.target.value })} /></Field>
        </>}
        <Field label={kind === "student" ? "Boy / girl" : "Male / female"}><SegmentedControl size="sm" value={n.gender ?? null} onChange={(g) => setN({ ...n, gender: g })} options={[{ value: "male", label: male }, { value: "female", label: female }]} /></Field>
        {kind === "student" && <Field label="Parent's name" className={found ? "col-span-2 sm:col-span-1" : undefined}><Input maxLength={120} value={n.parent_name ?? ""} onChange={(e) => setN({ ...n, parent_name: e.target.value })} /></Field>}
        {kind !== "regular" && <Field label={kind === "student" ? "Student ID" : "Employee ID"}><Input className="max-w-[10rem]" maxLength={40} value={n.admission_no ?? ""} onChange={(e) => setN({ ...n, admission_no: e.target.value })} /></Field>}
        {kind === "student" && <Field label="Dhobi no."><Input className="max-w-[10rem]" maxLength={20} value={n.dhobi_no ?? ""} onChange={(e) => setN({ ...n, dhobi_no: e.target.value })} /></Field>}
        <Field label="Loyalty card no."><Input className="max-w-[12rem]" maxLength={40} value={n.loyalty_card_no ?? ""} onChange={(e) => setN({ ...n, loyalty_card_no: e.target.value })} /></Field>
      </div>
      <div className="flex items-center justify-end gap-2">
        {!ready && !found && <span className="mr-auto text-xs text-muted-foreground">{kind === "student" ? "School, student name" : kind === "corporate" ? "Client, name" : "Name"} and a 10-digit mobile are needed.</span>}
        <Button type="submit" disabled={!ready}>{t.use} (Enter)</Button>
      </div>
    </form>
  );
}

/** The other way in: an ID, the dhobi number or the name (online). */
function PersonSearch({ kind, schoolId, onPick }: { kind: Kind; schoolId: number | null; onPick: (s: PosStudent) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PosStudent[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = window.setTimeout(() => {
      setBusy(true);
      api.get<PosStudent[]>("/students/lookup", { q: q.trim(), kind, school_id: kind === "student" ? schoolId ?? undefined : undefined }).then((r) => setHits(r.data ?? [])).catch(() => setHits([])).finally(() => setBusy(false));
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, schoolId, kind]);
  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input data-no-dirty autoFocus className="pl-9" placeholder={`${KIND_TEXT[kind].search}…`} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); (e.currentTarget.parentElement?.nextElementSibling as HTMLElement | null)?.focus(); } else if (e.key === "Enter") { e.preventDefault(); if (hits[0]) onPick(hits[0]); } }} />
        {busy && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
      </div>
      <KeyList rows={hits} autoFocus={false} empty={q.trim().length < 2 ? "Type at least 2 letters" : "Nobody found"} onPick={onPick} render={(s) => {
        const subText = [sub(s), s.admission_no && `ID ${s.admission_no}`, s.dhobi_no && `Dhobi ${s.dhobi_no}`, s.phone].filter(Boolean).join(" · ");
        const spendable = s.available_balance ?? s.balance ?? 0;
        return (
          <span className="flex items-center justify-between gap-3">
            <span className="min-w-0"><strong>{s.name}</strong><span className="block truncate text-xs text-muted-foreground" title={subText}>{subText}</span></span>
            {(spendable > 0 || (s.pending_refund_amount ?? 0) > 0) && (
              <span className="shrink-0 rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                Advance {inr(spendable)}{(s.pending_refund_amount ?? 0) > 0 ? ` (${inr(s.pending_refund_amount)} held)` : ""}
              </span>
            )}
          </span>
        );
      }} />
    </div>
  );
}

/** Take an advance for a student's order (online): it counts in this counter's day close. */
export function AdvanceDialog({ student, locationId, deviceId, onDone, onClose }: { student: PosStudent; locationId: number; deviceId?: number; onDone: (balance: number, available: number) => void; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"cash" | "upi">("cash");
  const [ref, setRef] = useState("");
  const [purpose, setPurpose] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const save = async () => {
    if (!(Number(amount) > 0) || busy || !student.id) return;
    setBusy(true);
    try {
      if (!(await confirmAction({ title: `Take advance from ${student.name}?`, body: `${inr(Number(amount))} will be added to this student's advance at the counter.`, confirmLabel: "Take advance" }))) return;
      const r = await api.post<{ balance: number; available?: number }>(`/students/${student.id}/advances`, { amount, method, reference: ref || null, purpose: purpose || null, location_id: locationId, device_id: deviceId ?? null }, { idempotencyKey: key.current });
      toast.success(r.message ?? "Advance taken");
      onDone(r.data.balance, r.data.available ?? r.data.balance);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const spendableNow = student.available_balance ?? student.balance ?? 0;
  return (
    <PosDialog open busy={busy} onClose={onClose} title={`Advance from ${student.name}`} description={`Spendable now ${inr(spendableNow)}${(student.pending_refund_amount ?? 0) > 0 ? ` (${inr(student.pending_refund_amount)} held for pending refund)` : ""}. It is taken off at delivery; a refund needs an approver.`}
      footer={<><KeyHints items={[["Enter", "save"]]} /><Button onClick={save} disabled={!(Number(amount) > 0) || busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Take {Number(amount) > 0 ? inr(Number(amount)) : "advance"}</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount" required><MoneyInput autoFocus value={amount} onChange={setAmount} onEnter={save} /></Field>
        <Field label="Paid by"><SegmentedControl value={method} onChange={setMethod} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }]} /></Field>
      </div>
      {method === "upi" && <Field label="UPI reference"><Input className="max-w-xs" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
      <Field label="For"><Input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="2 sets shirt + pant, size 32" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} /></Field>
    </PosDialog>
  );
}

/** Every key of the counter, in the order it is used: shown by F1 and printed for the staff. */
// eslint-disable-next-line react-refresh/only-export-components
export const POS_KEYS: { title: string; keys: [string, string][] }[] = [
  { title: "The bill", keys: [["F1", "This list"], ["F2", "New bill"], ["F3", "Scan with the camera"], ["F4", "Another size"], ["F6", "Customer"], ["F7", "Discount on the bill"], ["F8", "Hold the bill"], ["F9", "Held bills"], ["F10", "Pay and save"], ["F12", "Print the last bill again"], ["Esc", "Close the top box, never the bill"]] },
  { title: "Moving about", keys: [["Enter", "Take the item, then the next box, then the next line"], ["Enter on an empty line", "Customer, then payment"], ["Shift+Enter", "One box back"], ["← → ↑ ↓", "Box to box"], ["Ctrl+Delete", "Remove the line"], ["+ −", "On an empty line: one more, one less of the last item"], ["3*", "Before a scan: quantity 3"]] },
  { title: "The chosen line", keys: [["Alt+D", "Discount on the line"], ["Alt+P", "Change its price"], ["Alt+S", "Its sales person"]] },
  { title: "Payment", keys: [["Alt+1 to 5", "Cash, UPI, Card, Split payment, Credit"], ["← →", "The same, one by one"], ["↑ ↓", "In a split: which ways"], ["Enter or F10", "Save and print"], ["Ctrl+Enter", "Save only"], ["Alt+V", "Credit voucher"]] },
  { title: "More", keys: [["Alt+E", "Return or exchange"], ["Alt+G", "Tiles to tap, or the sheet"], ["Alt+O", "Open a shift"], ["Alt+I", "Cash in, out or drop"], ["Alt+X", "X report so far"], ["Alt+Z", "Close the shift, Z report"]] },
  { title: "By button only", keys: [["Quick items", "Hostel items, sets and cloth without a barcode"], ["Order for later", "Take the order when it is not in stock"], ["Payment", "Use the student's advance"], ["Customer boxes", "School, GSTIN, sales person, loyalty card"], ["More", "Today's bills, bills waiting, paper, switch counter"]] },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <PosDialog wide open onClose={onClose} title="Keys of the counter" description="Everything on this page works without a mouse.">
      <div className="gap-x-8 sm:columns-2">
        {POS_KEYS.map((g) => (
          <section key={g.title} className="mb-5 break-inside-avoid"><h2 className="mb-2 text-sm font-semibold">{g.title}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">{g.keys.map(([k, l]) => <div key={k} className="contents"><dt><Kbd className="whitespace-nowrap">{k}</Kbd></dt><dd>{l}</dd></div>)}</dl></section>
        ))}
      </div>
    </PosDialog>
  );
}
