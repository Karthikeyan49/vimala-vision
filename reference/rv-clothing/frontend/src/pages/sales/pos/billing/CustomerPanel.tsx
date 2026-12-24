import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BadgeIndianRupee, UserPlus, X } from "lucide-react";
import { api } from "@/lib/api/admin";
import { inr } from "@/lib/format";
import { isValidGstin } from "@/lib/gst";
import type { PosDraft } from "@/lib/pos/draft";
import type { PosCatalog, PosStudent } from "@/lib/pos/store";
import { cn } from "@/lib/utils";
import { ChoiceBox, panelBox } from "./ChoiceBox";
import { keepFocus, optionClass, Under } from "./PickList";

// eslint-disable-next-line react-refresh/only-export-components
export const CUSTOMER_ID = "bill-customer";
// eslint-disable-next-line react-refresh/only-export-components
export const GSTIN_ID = "bill-gstin";
/** The ten digits of a mobile typed with or without 0 / +91; a barcode is not one. */
const mobileOf = (text: string) => /^(?:\+?91|0)?([6-9]\d{9})$/.exec(text.replace(/[ -]/g, ""))?.[1] ?? null;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-2 text-xs text-muted-foreground"><span aria-hidden>{label}</span><span className="relative min-w-0">{children}</span></div>;
}

/**
 * Who the bill is for. Type a name, a mobile, a student ID or a loyalty card and take the match with Enter. Nobody chosen is
 * a walk-in. Enter walks through the boxes, then to payment; the list needs the internet, typing does not.
 */
export function CustomerPanel({ d, catalog, online, onWalkIn, onStudent, onSchool, onGstin, onSales, onCard, onCardDone, onOffers, onClear, onDetails, onAdvance, onScan, onDone }: {
  d: PosDraft; catalog: PosCatalog; online: boolean; onWalkIn: (c: PosDraft["walkIn"]) => void; onStudent: (s: PosStudent) => void; onSchool: (id: number | null) => void; onGstin: (v: string) => void; onSales: (id: number | null) => void;
  onCard: (v: string) => void; onCardDone: () => void; onOffers: (v: boolean) => void; onClear: () => void; onDetails: () => void; onAdvance: (() => void) | null;
  /** One more item scanned while the keyboard is here: true when it was one. */
  onScan: (code: string) => boolean; onDone: () => void;
}) {
  /** What is typed to find somebody, until they are taken. */
  const [look, setLook] = useState<{ at: "name" | "phone"; text: string } | null>(null);
  const [found, setFound] = useState<PosStudent[]>([]);
  const [at, setAt] = useState(0);
  const panel = useRef<HTMLDivElement>(null), nameBox = useRef<HTMLInputElement>(null), phoneBox = useRef<HTMLInputElement>(null);
  const before = useRef(d.walkIn);
  const { student, walkIn } = d;
  const locked = d.status !== "open";
  const q = look?.text.trim() ?? "";
  useEffect(() => {
    setFound([]); setAt(0);
    if (!online || q.length < 3) return;
    let live = true;
    const t = window.setTimeout(() => {
      api.get<PosStudent[]>("/students/lookup", { q }).then((r) => { if (live) setFound((r.data ?? []).slice(0, 8)); }).catch(() => undefined);
    }, 200);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, online]);

  const next = (from: HTMLElement) => {
    const all = [...(panel.current?.querySelectorAll<HTMLInputElement>("input[data-next]:not(:disabled)") ?? [])];
    const to = all[all.indexOf(from as HTMLInputElement) + 1];
    if (to) { to.focus(); to.select(); } else onDone();
  };
  const pick = (s: PosStudent) => { setLook(null); onStudent(s); window.setTimeout(onDone, 20); };
  /** A mobile typed in the first box belongs in the second. */
  const settle = () => {
    const mobile = look?.at === "name" && mobileOf(look.text);
    if (mobile) onWalkIn({ ...walkIn, phone: mobile });
    setLook(null);
  };
  const type = (field: "name" | "phone", text: string) => {
    setLook({ at: field, text });
    if (field === "phone") onWalkIn({ ...walkIn, phone: text.replace(/[^\d+ ]/g, "") });
    else if (!/^\d/.test(text)) onWalkIn({ ...walkIn, name: text });
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (look && found.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length); return; }
      if (e.key === "Enter") { e.preventDefault(); pick(found[at] ?? found[0]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFound([]); return; }
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.repeat) return;
    const box = e.currentTarget;
    if (look && onScan(look.text.trim())) { setLook(null); onWalkIn(before.current); return; }
    // Nothing typed for the customer: a walk-in, so straight on to payment.
    if (box.id === CUSTOMER_ID && !box.value.trim()) { onDone(); return; }
    settle(); next(box);
  };
  const box = (id: string | undefined, label: string, value: string, onChange: (v: string) => void, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input id={id} data-next="" autoComplete="off" aria-label={label} className={panelBox} value={value} disabled={locked} onChange={(e) => onChange(e.target.value)} onFocus={(e) => { before.current = walkIn; e.currentTarget.select(); }} onKeyDown={keys} {...more} />
  );
  const badGstin = !!d.customerGstin?.trim() && d.customerGstin.trim().length >= 15 && !isValidGstin(d.customerGstin);
  const balance = student?.available_balance ?? student?.balance ?? 0, held = student?.pending_refund_amount ?? 0;
  const anchor = look?.at === "phone" ? phoneBox.current : nameBox.current;
  return (
    <div ref={panel} role="group" aria-label="Customer" className="grid content-start gap-x-4 gap-y-1.5 sm:grid-cols-2">
      <Row label="Customer">
        <input ref={nameBox} id={CUSTOMER_ID} data-next="" autoComplete="off" role="combobox" aria-expanded={found.length > 0} aria-label="Customer name" disabled={locked} placeholder="Name or mobile, Enter to skip" maxLength={120}
          className={cn(panelBox, "pr-14", student && "font-medium text-primary")} value={look?.at === "name" ? look.text : student?.name ?? walkIn.name} onChange={(e) => type("name", e.target.value)} onFocus={(e) => { before.current = walkIn; e.currentTarget.select(); }} onBlur={settle} onKeyDown={keys} />
        <span className="absolute right-1 top-1/2 flex -translate-y-1/2">
          {(student || walkIn.name || walkIn.phone) && <button type="button" tabIndex={-1} disabled={locked} aria-label="Clear the customer" onMouseDown={keepFocus} onClick={() => { setLook(null); onClear(); nameBox.current?.focus(); }} className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-3.5 w-3.5" /></button>}
          <button type="button" tabIndex={-1} disabled={locked} aria-label="Customer details" title="New customer, or more details: class, parent, IDs" onClick={() => { settle(); onDetails(); }} className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><UserPlus className="h-3.5 w-3.5" /></button>
        </span>
      </Row>
      <Row label="Mobile">{box(undefined, "Customer mobile", look?.at === "phone" ? look.text : student?.phone ?? walkIn.phone, (v) => type("phone", v), { ref: phoneBox, inputMode: "tel", maxLength: 15, readOnly: !!student, title: student ? "Change it in the customer's details" : undefined, onBlur: settle } as React.InputHTMLAttributes<HTMLInputElement>)}</Row>
      <Row label="School"><ChoiceBox id="bill-school" label="School" none={catalog.schools.length ? "Any school" : "No schools yet"} disabled={locked || !!student?.school_id} value={student?.school_id ?? d.school} options={catalog.schools} onPick={onSchool} onKey={keys} /></Row>
      <Row label="GSTIN">{box(GSTIN_ID, "Customer GSTIN", d.customerGstin ?? "", (v) => onGstin(v.toUpperCase()), { maxLength: 15, disabled: d.status === "sending", "aria-invalid": badGstin || undefined, title: badGstin ? "This GSTIN is not right" : undefined, className: cn(panelBox, badGstin && "border-destructive text-destructive") })}</Row>
      <Row label="Sales person"><ChoiceBox id="bill-sales" label="Sales person" none="No sales person" disabled={d.status === "sending"} value={d.salesId} options={(catalog.salespeople ?? []).map((p) => ({ id: p.id, name: p.name, hint: p.code }))} onPick={onSales} onKey={keys} /></Row>
      <Row label="Loyalty card">{box(undefined, "Loyalty card no.", d.loyaltyCard, onCard, { maxLength: 40, onBlur: onCardDone })}</Row>
      {(student || walkIn.phone) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground sm:col-span-2">
          {student && <span>{[student.school_name ?? student.client_name ?? "Regular customer", student.class_name && `Class ${student.class_name}`, student.admission_no && `ID ${student.admission_no}`, !student.id && "new"].filter(Boolean).join(" · ")}</span>}
          {balance > 0 && <span className="font-medium text-success">Advance {inr(balance)}</span>}
          {held > 0 && <span>{inr(held)} held for pending refund</span>}
          {onAdvance && <button type="button" tabIndex={-1} onClick={onAdvance} className="inline-flex items-center gap-1 font-medium text-primary hover:underline max-sm:min-h-10"><BadgeIndianRupee className="h-3.5 w-3.5" /> Take advance</button>}
          <label className="inline-flex cursor-pointer items-center gap-1.5 max-sm:min-h-10"><input type="checkbox" tabIndex={-1} className="h-4 w-4 accent-primary" checked={d.offersOk} onChange={(e) => onOffers(e.target.checked)} /> Yes to offers on this mobile</label>
        </div>
      )}
      {look && found.length > 0 && anchor && (
        <Under anchor={anchor} width={440}>
          <ul role="listbox" aria-label="Customers" className="max-h-72 overflow-y-auto p-1">
            {found.map((s, n) => (
              <li key={s.id} role="option" aria-selected={n === at} onMouseDown={(e) => { keepFocus(e); pick(s); }} onMouseMove={() => { if (n !== at) setAt(n); }} className={cn("flex items-center gap-3", optionClass(n === at))}>
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{s.name}</span><span className="block truncate text-xs opacity-75">{[s.school_name ?? s.client_name, s.class_name && `Class ${s.class_name}`, s.admission_no && `ID ${s.admission_no}`].filter(Boolean).join(" · ")}</span></span>
                <span className="text-right text-xs tabular-nums">{s.phone}{(s.available_balance ?? s.balance ?? 0) > 0 && <span className="block">Advance {inr(s.available_balance ?? s.balance ?? 0)}</span>}</span>
              </li>
            ))}
          </ul>
        </Under>
      )}
    </div>
  );
}
