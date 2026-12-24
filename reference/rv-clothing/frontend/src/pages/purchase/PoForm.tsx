import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ClipboardList, FileText, Grid3X3, Plus, Truck } from "lucide-react";
import { toast } from "sonner";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { LineEditor } from "@/components/erp/LineEditor";
import { QuickCreateDialog, useQuickCreate } from "@/components/erp/QuickCreate";
import { ItemPicker, PartyPicker, VariantPicker, type ItemHit, type PartyHit } from "@/components/erp/Pickers";
import type { SavedParty } from "@/components/party/PartyFormDialog";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SizeQtyGrid } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { addDaysIso, formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { blankItem, ItemFormDialog, UOM_FOR, type ItemFormState, type SavedItem } from "@/pages/catalog/ItemForm";
import type { ItemType } from "@/types/common";
import { PurchaseLocationSelect } from "./PurchaseLocations";
import { blankLine, PO_CATEGORIES, type PoLine, type PoPaymentMode, type VendorCreditInfo } from "./poTypes";

interface RateInfo { last_po: { po_no: string; net_rate: number; po_date: string } | null; best_quote: { rfq_no: string; net_rate: number } | null; vendor_item: { moq: number | null; vendor_sku: string | null; pack_name: string | null; pack_qty: number | null } | null; suggested: { rate: number | null; discount_pct: number; tax_rate: number | null; source: string | null } }
interface ItemVariants { variants: { id: number; variant_sku: string; size: string | null; colour: string | null; tier: string | null; rate: number | null; is_active: boolean }[] }

/** One of each category, for a popup's title. */
const ONE: Record<string, string> = { garment: "garment", fabric: "fabric", cut_kit: "cut piece", accessory: "accessory", essential: "hostel essential" };
/** Categories whose items come in sizes or quality tiers. */
const SIZED = new Set<string>(["garment", "cut_kit", "essential"]);
const cap = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

const sizeTotal = (l: PoLine) => Object.values(l.sizes ?? {}).reduce((s, v) => s + (Number(v) || 0), 0);
/** Value before GST: a model line takes each size's own rate when the line's rate is blank (hostel essentials by tier). */
const lineNet = (l: PoLine) => {
  const disc = 1 - Number(l.discount_pct || 0) / 100;
  if (l.model) return (l.sizeList ?? []).reduce((s, z) => s + (Number(l.sizes?.[String(z.id)]) || 0) * (Number(l.rate) || z.rate || l.model?.base_rate || 0), 0) * disc;
  return Number(l.qty || 0) * Number(l.rate || 0) * disc;
};

/** A model line → one line per size with a quantity. */
function expandModel(l: PoLine): PoLine[] {
  const m = l.model;
  if (!m || !l.sizeList) return [];
  return l.sizeList.filter((z) => Number(l.sizes?.[String(z.id)]) > 0).map((z) => ({
    variant_id: z.id, type: l.type || m.item_type, label: z.line, uom: m.uom, qty: l.sizes![String(z.id)],
    rate: l.rate !== "" ? l.rate : z.rate != null ? String(z.rate) : m.base_rate != null ? String(m.base_rate) : "",
    discount_pct: l.discount_pct, tax_rate: l.tax_rate || "0",
  }));
}

/** A new item from a PO line's dropdown: its category comes from the line; a bought-in garment, accessory or essential is "purchased". */
function newItemForm(type: PoLine["type"], name: string): ItemFormState {
  const t: ItemType = type || "garment";
  return { ...blankItem(), item_type: t, uom: UOM_FOR[t], name, sourcing: t === "fabric" || t === "cut_kit" ? "manufactured" : "purchased", tax_rate: t === "essential" ? "12" : "5" };
}

/**
 * PU-01 — the PO form, on its own page (PurchaseOrderForm): supplier, dates, warehouse, then the lines. A supplier or
 * an item that is not there yet is added from its dropdown ("+ New …") in a popup, and chosen on the spot.
 */
function autoTermsNote(mode: PoPaymentMode, days: string | number | null | undefined, advPct: string | number | null | undefined, fallback = ""): string {
  if (mode === "on_delivery") return "Payment on delivery";
  if (mode === "advance") {
    if (advPct !== "" && advPct !== null && advPct !== undefined) {
      return `${advPct}% advance, balance ${Number(days || 0)} days from bill date`;
    }
    return fallback;
  }
  if (days !== "" && days !== null && days !== undefined) return `${days} days credit from bill date`;
  return fallback;
}

export function PoForm({ form, setForm, onDone, onCancel, dirty }: { form: Record<string, any>; setForm: (f: Record<string, any>) => void; onDone: (id: number) => void; onCancel: () => void; dirty?: boolean }) {
  const { can } = useAuth();
  const formRef = useRef(form);
  formRef.current = form;
  const [itemForm, setItemForm] = useState<{ index: number; form: ItemFormState } | null>(null);
  const [openLines, setOpenLines] = useState<{ variant_id: number; po_no: string; pending_qty: number; supplier_name: string; expected_date: string }[]>([]);
  const [vendorCredit, setVendorCredit] = useState<VendorCreditInfo | null>(null);
  const [userTouchedCredit, setUserTouchedCredit] = useState(Boolean(form.id));
  const [userTouchedTerms, setUserTouchedTerms] = useState(Boolean(form.id && form.payment_terms));
  const [customDays, setCustomDays] = useState(false);

  useEffect(() => {
    if (!form.supplier_id) { setVendorCredit(null); return; }
    let cancelled = false;
    api.get<VendorCreditInfo>(`/vendors/${form.supplier_id}/credit`)
      .then((r) => {
        if (cancelled) return;
        setVendorCredit(r.data);
        if (!userTouchedCredit && !form.id && (formRef.current.credit_days === "" || formRef.current.credit_days === null || formRef.current.credit_days === undefined) && r.data.credit_days !== null && r.data.credit_days !== undefined) {
          const days = String(r.data.credit_days);
          const mode = (formRef.current.payment_mode || "credit") as PoPaymentMode;
          setForm({
            ...formRef.current,
            credit_days: days,
            payment_terms: userTouchedTerms ? formRef.current.payment_terms : autoTermsNote(mode, days, formRef.current.advance_pct, formRef.current.payment_terms ?? ""),
          });
        }
      })
      .catch(() => { if (!cancelled) setVendorCredit(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.supplier_id]);
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const lines: PoLine[] = form.lines;
  const ids = lines.map((l) => l.variant_id).filter(Boolean).join(",");
  // "Fabric ordered twice": show open POs for the same items before the buyer confirms.
  useEffect(() => {
    if (!ids) { setOpenLines([]); return; }
    api.get<typeof openLines>("/purchase-orders/open-lines", { variant_ids: ids }).then((r) => setOpenLines((r.data ?? []).filter((x) => x.po_no !== form.po_no))).catch(() => setOpenLines([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const subtotal = lines.reduce((s, l) => s + lineNet(l), 0);
  const tax = lines.reduce((s, l) => s + lineNet(l) * Number(l.tax_rate || 0) / 100, 0);
  // The vendor's last PO rate / best valid quote for each item: pre-fills an empty rate and warns when a typed rate is higher.
  const [rates, setRates] = useState<Record<string, RateInfo>>({});
  useEffect(() => {
    if (!form.supplier_id || !ids) { setRates({}); return; }
    api.get<{ rates: Record<string, RateInfo> }>("/vendor-rates", { supplier_id: form.supplier_id, variant_ids: ids })
      .then((r) => {
        setRates(r.data.rates);
        const cur: PoLine[] = form.lines;
        if (cur.some((l) => l.variant_id && l.rate === "" && r.data.rates[String(l.variant_id)]?.suggested.rate != null)) {
          setForm({ ...form, lines: cur.map((l) => {
            const s = l.variant_id && l.rate === "" ? r.data.rates[String(l.variant_id)]?.suggested : null;
            return s?.rate != null ? { ...l, rate: String(s.rate), discount_pct: l.discount_pct || (s.discount_pct ? String(s.discount_pct) : ""), tax_rate: s.tax_rate != null ? String(s.tax_rate) : l.tax_rate } : l;
          }) });
        }
      }).catch(() => setRates({}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.supplier_id, ids]);

  /** The sizes typed under line i become lines in its place (a size already on the PO is replaced). */
  const applyModel = (i: number) => {
    const added = expandModel(lines[i]);
    if (!added.length) return;
    const next = lines.filter((_, j) => j !== i);
    const fresh: PoLine[] = [];
    for (const a of added) {
      const k = next.findIndex((x) => x.variant_id === a.variant_id && !x.so_no);
      if (k >= 0) next[k] = { ...a, id: next[k].id }; else fresh.push(a);
    }
    next.splice(Math.min(i, next.length), 0, ...fresh);
    set("lines", next);
  };

  /** The supplier picked (or just added): its credit days, terms, and the expected date from its lead time. */
  const chooseSupplier = (p: PartyHit | SavedParty | null) => {
    const f = formRef.current;
    const pCredit = (p as { credit_days?: number | null } | null)?.credit_days;
    const mode = (f.payment_mode || "credit") as PoPaymentMode;
    const nextDays = userTouchedCredit
      ? f.credit_days
      : (pCredit !== null && pCredit !== undefined ? String(pCredit) : f.credit_days);
    const nextTerms = userTouchedTerms
      ? f.payment_terms
      : autoTermsNote(mode, nextDays, f.advance_pct, p?.payment_terms ?? "");
    setForm({
      ...f, supplier_id: p?.id ?? null, supplier_name: p?.name ?? "", credit_days: nextDays, payment_terms: nextTerms,
      expected_date: p?.lead_days !== null && p?.lead_days !== undefined ? addDaysIso(f.po_date, p.lead_days) : f.expected_date,
    });
  };
  /** An item just added from line i's dropdown goes on that line: a sized model opens its size grid, else its one variant. */
  const itemAdded = async (index: number, saved: SavedItem) => {
    const r = await api.get<ItemVariants>(`/items/${saved.id}`);
    const variants = (r.data.variants ?? []).filter((v) => v.is_active);
    const f = formRef.current;
    const cur: PoLine[] = f.lines;
    const tax = saved.tax_rate != null ? String(saved.tax_rate) : cur[index]?.tax_rate ?? "5";
    let patch: Partial<PoLine>;
    if (SIZED.has(saved.item_type) && variants.length > 1) {
      const model: ItemHit = { id: saved.id, sku: saved.sku, name: saved.name, item_type: saved.item_type, uom: saved.uom, sizes: null, school_name: null, colour: saved.colour, base_rate: saved.base_rate, tax_rate: saved.tax_rate, category: saved.category };
      patch = { type: saved.item_type, model, sizes: {}, sizeList: undefined, variant_id: null, rate: saved.item_type !== "essential" && saved.base_rate != null ? String(saved.base_rate) : "", tax_rate: tax };
    } else if (variants[0]) {
      const v = variants[0];
      patch = { type: saved.item_type, model: null, variant_id: v.id, label: [saved.name, v.size, v.colour].filter(Boolean).join(" · "), uom: saved.uom, tax_rate: tax, rate: v.rate != null ? String(v.rate) : saved.base_rate != null ? String(saved.base_rate) : "" };
    } else return;
    setForm({ ...f, lines: cur.map((l, j) => (j === index ? { ...l, ...patch } : l)) });
  };
  const addItem = (l: PoLine, i: number) => (can("masters.manage") ? { label: SIZED.has(l.type) ? "New model" : l.type === "fabric" ? "New fabric" : "New item", onCreate: (typed: string) => setItemForm({ index: i, form: newItemForm(l.type, typed) }) } : undefined);

  const submit = (place: boolean) => async ({ idempotencyKey }: { idempotencyKey: string }) => {
    // Sizes typed but not yet turned into lines still count.
    const all = lines.flatMap((l) => (l.model ? expandModel(l) : [l]));
    const mode: PoPaymentMode = form.payment_mode || "credit";
    const body = {
      ...form,
      expected_date: form.expected_date || null,
      freight: form.freight || 0,
      payment_mode: mode,
      credit_days: mode === "on_delivery" ? 0 : (form.credit_days === "" || form.credit_days === null || form.credit_days === undefined ? undefined : Number(form.credit_days)),
      advance_pct: mode === "advance" ? (form.advance_pct === "" || form.advance_pct === null || form.advance_pct === undefined ? undefined : Number(form.advance_pct)) : undefined,
      payment_terms: form.payment_terms || null,
      place,
      lines: all.filter((l) => l.variant_id).map((l) => ({ id: l.id, variant_id: l.variant_id, qty: l.qty, rate: l.rate, discount_pct: l.discount_pct || 0, tax_rate: l.tax_rate || 0,
      ...(l.packs && Number(l.packs) > 0 && l.pack_qty ? { packs: Number(l.packs), pack_qty: l.pack_qty, pack_name: l.pack_name ?? null } : {}) })),
    };
    const r = form.id ? await api.put<{ id: number }>(`/purchase-orders/${form.id}`, { ...body, version: form.version }) : await api.post<{ id: number }>("/purchase-orders", body, { idempotencyKey });
    const warn = (r.data as unknown as { rate_warnings?: unknown[] }).rate_warnings;
    if (warn?.length) toast.warning(`${warn.length} item${warn.length === 1 ? " is" : "s are"} priced above this supplier's last rate. Check the rates on the PO.`);
    onDone(r.data.id);
    return r;
  };
  /** The item box of a line: a model and its sizes, a model search (sized categories) or a size / fabric search. */
  const itemCell = (l: PoLine, u: (patch: Partial<PoLine>) => void, i: number) => {
    if (l.so_no) return <div className="text-sm">{l.label}<small className="block text-muted-foreground">{l.so_no}</small></div>;
    if (l.model) {
      return (
        <div className="flex items-center gap-2 py-1.5 text-sm">
          <span className="min-w-0 flex-1 truncate font-medium" title={l.model.name}>{l.model.name}<span className="block text-[11px] font-normal text-muted-foreground">{[l.model.colour, l.model.school_name].filter(Boolean).join(" · ") || l.model.sku}</span></span>
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => u({ model: null, sizes: undefined, sizeList: undefined })}>Change</Button>
        </div>
      );
    }
    if (!l.variant_id && SIZED.has(l.type)) {
      return <ItemPicker value={null} types={[l.type as ItemType]} placeholder="Search model, school or colour…" create={addItem(l, i)} onChange={(it) => it && u({
        model: it, sizes: {}, rate: l.rate || (it.item_type !== "essential" && it.base_rate != null ? String(it.base_rate) : ""), tax_rate: it.tax_rate != null ? String(it.tax_rate) : l.tax_rate,
      })} />;
    }
    return <VariantPicker value={l.variant_id} selectedLabel={l.label} types={l.type ? [l.type] : undefined} create={addItem(l, i)} onChange={(v) => u({
      variant_id: v?.id ?? null, label: v?.label, uom: v?.uom, type: l.type || (v?.item_type ?? ""), tax_rate: v?.tax_rate !== null && v?.tax_rate !== undefined ? String(v.tax_rate) : l.tax_rate,
    })} />;
  };
  const grandTotal = subtotal + tax + Number(form.freight || 0);
  const overCredit = vendorCredit?.limit !== null && vendorCredit?.limit !== undefined && (vendorCredit.used + grandTotal) > vendorCredit.limit + 0.004;
  const activeMode: PoPaymentMode = (form.payment_mode || "credit") as PoPaymentMode;
  const isPresetDay = ["7", "15", "30", "45", "60", "90"].includes(String(form.credit_days ?? ""));
  const showCustomDays = customDays || (String(form.credit_days ?? "") !== "" && !isPresetDay);
  return (
    <>
    <FormPage title={form.id ? `Edit draft ${form.po_no}` : "New purchase order"} confirmSubmit={{ title: (form.id ? `Edit draft ${form.po_no}` : "New purchase order") + "?", body: `${form.supplier_name || "The selected supplier"}: ${lines.length} lines totalling ${inr(grandTotal)} will be placed or sent for approval.`, confirmLabel: "Place order" }} code="PU-01" backTo={form.id ? `/purchase/orders/${form.id}` : "/purchase/orders"} backLabel={form.id ? form.po_no : "Purchase Orders"}
      icon={ClipboardList} subtitle="Check rates and GST against the supplier’s quote."
      description="Order fabrics and stock from a supplier. Each line has a category; garments, cut pieces and hostel essentials take their quantities by size."
      submitLabel="Place order" onSubmit={submit(true)} secondary={{ label: "Save draft", onSubmit: submit(false) }} onCancel={onCancel} dirty={dirty}
      summary={<FormSummary rows={[
        { label: "Subtotal", value: inr(subtotal) }, { label: "GST", value: inr(tax) },
        ...(Number(form.freight) > 0 ? [{ label: "Freight", value: inr(Number(form.freight)) }] : []),
        { label: "Total", value: inr(grandTotal), strong: true },
      ]}>
        {vendorCredit && (
          <p className={cn("rounded-lg px-3 py-2 text-xs", overCredit ? "bg-destructive/10 font-medium text-destructive" : "bg-muted/50 text-muted-foreground")}>
            Credit with this supplier:{" "}
            {vendorCredit.limit !== null
              ? `limit ${inr(vendorCredit.limit)}, used ${inr(vendorCredit.used)}, available ${inr(vendorCredit.available ?? 0)}`
              : `no limit · used ${inr(vendorCredit.used)}`}
            {overCredit && " · Exceeds credit limit (goes to approval)"}
          </p>
        )}
      </FormSummary>}
      footerNote="Place order sends it to the supplier, or for approval above the limit. Save draft keeps it to finish later.">
      <FieldGroup title="Supplier and delivery" icon={Truck}>
        <Field label="Supplier" required className="sm:col-span-2">
          <PartyPicker value={form.supplier_id} role="supplier" selectedLabel={form.supplier_name} onChange={chooseSupplier} placeholder="Search a supplier…" />
        </Field>
        <Field label="Order date" required><DateInput value={form.po_date} onChange={(v) => set("po_date", v)} presets={["today", "yesterday"]} /></Field>
        <Field label="Expected date" required hint="Left empty: order date + the supplier's lead time (60 days if none)"><DateInput value={form.expected_date ?? ""} onChange={(v) => set("expected_date", v)} presets={["today", "+7", "+30"]} /></Field>
        <Field label="Deliver to" required className="sm:col-span-2"><PurchaseLocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1} hint="Choose the category to narrow the search. Garments, cut pieces and hostel essentials take a quantity for each size.">
      <LineEditor<PoLine> lines={lines} onChange={(l) => set("lines", l)} blank={() => blankLine()} addLabel="Add item"
        below={(l, u, i) => (l.model ? <SizeRow line={l} update={u} onApply={() => applyModel(i)} /> : null)}
        columns={[
          { label: "Item", width: "min-w-[12rem]", render: (l, u, i) => (
            <div className="space-y-1.5">
              <NativeSelect aria-label="Category" className="h-8 text-xs" value={l.type} placeholder="Any category" options={PO_CATEGORIES} disabled={!!l.so_no} onChange={(v) => {
                if (v === l.type) return;
                u({ type: v as PoLine["type"], variant_id: null, label: undefined, uom: undefined, model: null, sizes: undefined, sizeList: undefined });
              }} />
              {itemCell(l, u, i)}
            </div>
          ) },
          { label: "Quantity", width: "w-32 min-w-[8rem]", align: "right", render: (l, u) => (l.model
            ? <span className="block py-2 text-right text-sm tabular-nums">{sizeTotal(l) ? qty(sizeTotal(l), l.model.uom) : <span className="text-muted-foreground">by size ↓</span>}</span>
            : (() => {
              const vi = l.variant_id ? rates[String(l.variant_id)]?.vendor_item : null;
              const pq = vi?.pack_qty ?? null;
              return (
                <div className="space-y-1">
                  <NumberStepper uom={l.uom} value={l.qty} onChange={(v) => u({ qty: v, packs: "" })} />
                  {pq ? (
                    <div className="space-y-0.5">
                      <NumberStepper min={0} value={l.packs ?? ""}
                        onChange={(v) => u({ packs: v, pack_qty: pq, pack_name: vi?.pack_name ?? "Pack", qty: v ? String(Math.round(Number(v) * pq * 1000) / 1000) : l.qty })} />
                      <span className="block text-[10px] text-muted-foreground">{(vi?.pack_name ?? "pack").toLowerCase()} × {pq}</span>
                    </div>
                  ) : null}
                </div>
              );
            })()) },
          { label: "Rate ₹", width: "w-[7.5rem] min-w-[7.5rem]", align: "right", render: (l, u) => {
            const info = l.variant_id ? rates[String(l.variant_id)] : undefined;
            const last = info?.last_po?.net_rate;
            const net = Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100);
            const dear = last !== undefined && net > last + 0.005;
            return (
              <div>
                <MoneyInput className="h-9" value={l.rate} onChange={(v) => u({ rate: v })} />
                {l.model && <p className="mt-0.5 text-[11px] text-muted-foreground">{l.model.item_type === "essential" ? "Blank: each tier's rate" : "For every size"}</p>}
                {last !== undefined && <p className={dear ? "mt-0.5 text-[11px] font-medium text-warning" : "mt-0.5 text-[11px] text-muted-foreground"}>{dear ? `Above last rate ${inr(last)} (${info!.last_po!.po_no})` : `Last ${inr(last)} · ${info!.last_po!.po_no}`}</p>}
                {info?.best_quote && <p className="text-[11px] text-success">Quote {inr(info.best_quote.net_rate)} ({info.best_quote.rfq_no})</p>}
                {info?.vendor_item?.moq ? <p className={Number(l.qty || 0) > 0 && Number(l.qty) < info.vendor_item.moq ? "text-[11px] text-warning" : "text-[11px] text-muted-foreground"}>MOQ {info.vendor_item.moq}</p> : null}
              </div>
            );
          } },
          { label: "Disc %", width: "w-[4.75rem] min-w-[4.75rem]", align: "right", render: (l, u) => <PercentInput value={l.discount_pct} onChange={(v) => u({ discount_pct: v })} /> },
          { label: "GST %", width: "w-[5.25rem] min-w-[5.25rem]", align: "right", render: (l, u) => <NativeSelect value={String(l.tax_rate ?? "")} onChange={(v) => u({ tax_rate: v })} options={["0", "5", "12", "18"].map((g) => ({ value: g, label: `${g}%` }))} /> },
          { label: "Amount", width: "w-24 min-w-[6rem]", align: "right", render: (l) => <span className="whitespace-nowrap tabular-nums">{inr(lineNet(l))}</span> },
        ]} />
      {!!openLines.length && (
        <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div><p className="font-medium">Already on order — check before ordering again:</p>
            <ul className="mt-1 list-disc pl-4 text-xs">{openLines.map((o) => <li key={o.po_no + o.variant_id}>{o.po_no} from {o.supplier_name}: {o.pending_qty} pending, due {formatDate(o.expected_date)}</li>)}</ul>
          </div>
        </div>
      )}
      </FieldGroup>
      <FieldGroup title="Freight, terms and note" icon={FileText}>
        <Field label="Freight / packing"><MoneyInput value={form.freight} onChange={(v) => set("freight", v)} /></Field>
        <Field label="Payment">
          <ChoiceChips
            value={activeMode}
            onChange={(m) => {
              const mode = m as PoPaymentMode;
              const cur = formRef.current;
              const nextDays = mode === "on_delivery"
                ? "0"
                : (cur.credit_days === "0" && !userTouchedCredit && vendorCredit?.credit_days != null ? String(vendorCredit.credit_days) : (cur.credit_days ?? ""));
              const nextAdv = mode === "advance" ? (cur.advance_pct ?? "") : "";
              setForm({
                ...cur,
                payment_mode: mode,
                credit_days: nextDays,
                advance_pct: nextAdv,
                payment_terms: userTouchedTerms ? cur.payment_terms : autoTermsNote(mode, nextDays, nextAdv, cur.payment_terms ?? ""),
              });
            }}
            options={[
              { value: "credit", label: "Credit" },
              { value: "advance", label: "Advance" },
              { value: "on_delivery", label: "On delivery" },
            ]}
          />
        </Field>
        {activeMode !== "on_delivery" && (
          <Field label="Credit days" required className="sm:col-span-2">
            <div className="space-y-2">
              <ChoiceChips
                value={showCustomDays ? "other" : String(form.credit_days ?? "")}
                onChange={(v) => {
                  const s = String(v);
                  const cur = formRef.current;
                  setUserTouchedCredit(true);
                  if (s === "other") {
                    setCustomDays(true);
                    const days = String(cur.credit_days ?? "") || "0";
                    setForm({
                      ...cur,
                      credit_days: days,
                      payment_terms: userTouchedTerms ? cur.payment_terms : autoTermsNote(activeMode, days, cur.advance_pct, ""),
                    });
                  } else {
                    setCustomDays(false);
                    setForm({
                      ...cur,
                      credit_days: s,
                      payment_terms: userTouchedTerms ? cur.payment_terms : autoTermsNote(activeMode, s, cur.advance_pct, ""),
                    });
                  }
                }}
                options={[
                  { value: "7", label: "7 days" },
                  { value: "15", label: "15 days" },
                  { value: "30", label: "30 days" },
                  { value: "45", label: "45 days" },
                  { value: "60", label: "60 days" },
                  { value: "90", label: "90 days" },
                  { value: "other", label: "Other" },
                ]}
              />
              {showCustomDays && (
                <NumberStepper
                  uom="days"
                  min={0}
                  max={365}
                  value={String(form.credit_days ?? "0")}
                  onChange={(days) => {
                    const cur = formRef.current;
                    setUserTouchedCredit(true);
                    setForm({
                      ...cur,
                      credit_days: days,
                      payment_terms: userTouchedTerms ? cur.payment_terms : autoTermsNote(activeMode, days, cur.advance_pct, ""),
                    });
                  }}
                />
              )}
            </div>
          </Field>
        )}
        {activeMode === "advance" && (
          <Field label="Advance %" required>
            <PercentInput
              max={100}
              placeholder="50"
              value={form.advance_pct ?? ""}
              onChange={(pct) => {
                const cur = formRef.current;
                setForm({
                  ...cur,
                  advance_pct: pct,
                  payment_terms: userTouchedTerms ? cur.payment_terms : autoTermsNote("advance", cur.credit_days, pct, ""),
                });
              }}
            />
          </Field>
        )}
        <Field label="Terms" hint="Printed on the order" className="sm:col-span-2">
          <Textarea rows={2}
            value={form.payment_terms ?? ""}
            placeholder="Auto-filled from mode & credit days, or type custom note"
            onChange={(e) => {
              setUserTouchedTerms(true);
              set("payment_terms", e.target.value);
            }}
          />
        </Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
      </FieldGroup>
    </FormPage>
    {/* Outside the page's form: a popup's submit must not also submit the PO. */}
    {itemForm && <ItemFormDialog form={itemForm.form} title={`New ${ONE[itemForm.form.item_type] ?? "item"} for this PO`} editId={null}
      setForm={(f) => setItemForm(f ? { ...itemForm, form: f } : null)}
      onDone={(saved) => { const at = itemForm.index; setItemForm(null); void itemAdded(at, saved).catch(() => undefined); }} />}
    </>
  );
}

/** Under a model line: a quantity for each size (or quality tier), then one line per size. */
function SizeRow({ line, update, onApply }: { line: PoLine; update: (patch: Partial<PoLine>) => void; onApply: () => void }) {
  const m = line.model!;
  const detail = useFetch<ItemVariants>(`/items/${m.id}`);
  const variants = useMemo(() => (detail.data?.variants ?? []).filter((v) => v.is_active), [detail.data]);
  useEffect(() => {
    if (!detail.data) return;
    update({
      sizeList: variants.map((v) => ({
        id: v.id, rate: v.rate,
        label: v.size || (v.tier ? cap(v.tier) : null) || v.colour || v.variant_sku,
        line: [m.name, v.size, v.colour, v.tier ? cap(v.tier) : null].filter(Boolean).join(" · "),
      })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);
  const cells = line.sizeList ?? [];
  const chosen = cells.filter((z) => Number(line.sizes?.[String(z.id)]) > 0);
  const total = sizeTotal(line);
  const word = m.item_type === "essential" ? "quality tier" : "size";
  const maySize = useQuickCreate("size", m.item_type === "essential");
  const [adding, setAdding] = useState(false);
  const [newSize, setNewSize] = useState<string>();
  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      {adding && <QuickCreateDialog kind="size" typed="" item={{ id: m.id, sku: m.sku, item_type: m.item_type, colour: m.colour }} onClose={() => setAdding(false)} onCreated={({ id }) => { setNewSize(String(id)); void detail.reload(); }} />}
      <p className="text-sm"><strong>{m.name}</strong>: quantity for each {word}<span className="ml-2 text-xs text-muted-foreground">← → move between {word}s · Enter adds the lines</span></p>
      {!cells.length
        ? <p className="text-sm text-muted-foreground">{detail.loading || !detail.data ? "Loading sizes…" : `This item has no active ${word}s.`}</p>
        : <SizeQtyGrid uom={m.uom} sizes={cells.map((z) => ({ key: String(z.id), label: z.label }))} values={line.sizes ?? {}} onChange={(v) => update({ sizes: v })} onEnter={onApply} autoFocus focusKey={newSize} />}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" disabled={!chosen.length} onClick={onApply}>
          <Grid3X3 className="h-4 w-4" /> Add {chosen.length || ""} {chosen.length === 1 ? `${word} line` : `${word} lines`}{total > 0 ? ` (${qty(total, m.uom)})` : ""}
        </Button>
        {maySize && <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> New size</Button>}
        <span className="text-xs text-muted-foreground">Each {word} becomes its own line, so its rate can still be changed.</span>
      </div>
    </div>
  );
}
