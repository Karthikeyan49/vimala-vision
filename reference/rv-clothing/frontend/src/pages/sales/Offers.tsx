import { useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { BadgePercent, CalendarDays, Calculator, Copy, Pause, Pencil, Play, Plus, Store, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ItemPicker, LocationSelect, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { confirmAction } from "@/lib/confirm";

type OfferType = "qty_price" | "fixed_n" | "bxgy" | "percent" | "amount" | "mix_match";
interface OfferItem { id?: number; role: "buy" | "get"; item_id: number | null; variant_id: number | null; category: string | null; item_name?: string | null; variant_label?: string | null }
interface OfferRow {
  id: number; code: string; name: string; type: OfferType; type_label: string; buy_qty: number; get_qty: number; price: number | null; percent: number | null; amount: number | null;
  channels: string[]; location_ids: number[]; school_ids: number[]; school_group_ids: number[]; starts_on: string; ends_on: string | null; priority: number;
  stackable: boolean; combines: boolean; max_per_bill: number | null; status: "draft" | "active" | "stopped"; notes: string | null; version: number; bills: number; benefit: number; item_rules: number;
}
export interface OfferDetail extends OfferRow {
  items: OfferItem[]; created_by_name: string | null; locked: boolean; use: { bills: number; benefit: number; pieces: number };
  events: { id: number; event: string; detail: Record<string, unknown> | null; user_name: string | null; created_at: string }[];
  recent_bills?: { id: number; bill_no: string; billed_at: string; net_amount: number; location_name: string | null; promo_discount: number; pieces: number }[];
}

const TYPES: { value: OfferType; label: string; hint: string }[] = [
  { value: "fixed_n", label: "N for a price", hint: "3 shirts for ₹999" },
  { value: "bxgy", label: "Buy X get Y", hint: "Buy 1 get 1 — the cheapest free" },
  { value: "percent", label: "Percent off", hint: "10% off every piece" },
  { value: "amount", label: "Amount off", hint: "₹50 off every piece" },
  { value: "qty_price", label: "Quantity price", hint: "From 4 pieces, ₹380 each" },
  { value: "mix_match", label: "Mix and match", hint: "2 shirts + 1 pant for ₹1,499" },
];
const SUPPORTED_CHANNELS = [{ value: "retail", label: "Shops" }, { value: "stall", label: "Stalls" }, { value: "school", label: "School counters" }];
const SUPPORTED_SET = new Set(SUPPORTED_CHANNELS.map((c) => c.value));
const CHANNEL_LABELS: Record<string, string> = { retail: "Shops", stall: "Stalls", school: "School counters", online: "Online (old)", b2b: "Wholesale (old)" };

/** What the offer gives, in words. */
function offerTerms(o: Pick<OfferRow, "type" | "buy_qty" | "get_qty" | "price" | "percent" | "amount">): string {
  switch (o.type) {
    case "fixed_n": return `${o.buy_qty} for ${inr(o.price ?? 0, 0)}`;
    case "bxgy": return `Buy ${o.buy_qty} get ${o.get_qty} free`;
    case "percent": return `${o.percent}% off`;
    case "amount": return `${inr(o.amount ?? 0, 0)} off each`;
    case "qty_price": return `From ${o.buy_qty}, ${inr(o.price ?? 0, 0)} each`;
    case "mix_match": return `${o.buy_qty} + ${o.get_qty} for ${inr(o.price ?? 0, 0)}`;
  }
}

/** SL-11 Offers hosted inside MD-05 Pricing. */
export function OffersScreen({ topTabs }: { topTabs?: ReactNode }) {
  const { can } = useAuth();
  const manage = can("offers.manage");
  const list = useServerList<OfferRow, { counts: Record<string, number> }>(listFetcher("/promotions"), { defaultSort: "starts", defaultDir: "desc", filterKeys: ["status"], tabKeys: ["status"], defaultFilters: { status: "active" } });
  const navigate = useNavigate();
  const [preview, setPreview] = useState(false);
  const c = list.summary?.counts ?? {};
  const columns: Column<OfferRow>[] = [
    { key: "name", label: "Offer", sortKey: "name", render: (o) => <div data-list-cell=""><p><strong>{o.name}</strong><small>{o.code} · {o.type_label}</small></p></div> },
    { key: "terms", label: "Terms", render: (o) => <span className="font-medium">{offerTerms(o)}</span> },
    { key: "when", label: "Dates", sortKey: "starts", render: (o) => `${formatDate(o.starts_on)} – ${o.ends_on ? formatDate(o.ends_on) : "open"}` },
    { key: "where", label: "Channels", render: (o) => <>{o.channels.length ? o.channels.map((channel) => CHANNEL_LABELS[channel] ?? channel).join(", ") : "All channels"}{o.school_ids.length || o.school_group_ids.length ? <small className="block text-muted-foreground">Selected schools</small> : null}</> },
    { key: "use", label: "Bills", align: "right", render: (o) => <span className="tabular-nums">{o.bills}<span className="block text-xs text-muted-foreground">saved {inr(o.benefit, 0)}</span></span> },
    { key: "status", label: "Status", sortKey: "status", render: (o) => <StatusBadge value={o.status} /> },
  ];
  return (
    <Screen code="MD-05" title="Pricing" description="3 for ₹999, buy 1 get 1, percent and amount off — worked out the same at every counter, offline too."
      actions={<>
        <Button variant="outline" onClick={() => setPreview(true)}><Calculator className="h-4 w-4" /> Try a bill</Button>
        {manage && <Button onClick={() => navigate("/sales/offers/new")}><Plus className="h-4 w-4" /> New offer</Button>}
      </>}>
      {topTabs}
      <FigureRow items={[{ label: "Active", value: c.active ?? 0 }, { label: "Drafts", value: c.draft ?? 0 }, { label: "Stopped", value: c.stopped ?? 0 }]} />
      <div>
        <ListTabs ariaLabel="Status" value={list.filters.status ?? "active"} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "active", label: "Active", count: c.active }, { value: "draft", label: "Drafts", count: c.draft }, { value: "stopped", label: "Stopped", count: c.stopped }, { value: "any", label: "All" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Search offer name or code…" rowHref={(o) => `/sales/offers/${o.id}`} rowLabel={(o) => o.name} itemLabel="offers"
          rowActions={(o) => manage && o.status !== "stopped" ? <DropdownMenuItem asChild><Link to={`/sales/offers/${o.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem> : null} />
      </div>
      <Checks items={["No stacking unless an offer says so: each piece takes its single best offer.", "The benefit is shared over the pieces of a group, so a return gives back exactly that piece's share; a broken group loses its offer.",
        "Once an offer is on a bill its terms are locked — stop it and make a new one. Old bills keep the offer they were sold with."]} />
      {preview && <PreviewDialog onClose={() => setPreview(false)} />}
    </Screen>
  );
}

/** Legacy `/sales/offers` URL: forwards into MD-05 Pricing → Offers. */
export default function Offers() {
  const [params] = useSearchParams();
  const openId = params.get("open");
  if (openId && /^[1-9]\d*$/.test(openId)) return <Navigate to={`/sales/offers/${openId}`} replace />;
  const next = new URLSearchParams(params);
  next.set("tab", "offers");
  return <Navigate to={`/sales/prices?${next.toString()}`} replace />;
}

export function OfferDrawer({ id, onClose, onChanged, onEdit }: { id: number | null; onClose: () => void; onChanged?: () => void; onEdit: (d: OfferDetail) => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const d = useFetch<OfferDetail>(id ? `/promotions/${id}` : null);
  const [stop, setStop] = useState(false);
  const o = d.data;
  const activate = async () => {
    if (!o) return;
    if (!(await confirmAction({ title: `Start "${o.name}" now?`, body: "Retail shops, stalls and school counters apply it from now on, within its dates.", confirmLabel: "Start offer" }))) return;
    try { const r = await api.post(`/promotions/${o.id}/activate`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success(r.message ?? "Active"); void d.reload(); onChanged?.(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const cloneOffer = async () => {
    if (!o) return;
    try {
      const r = await api.post<{ id: number }>(`/promotions/${o.id}/clone`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? "Copied");
      navigate(`/sales/offers/${r.data.id}`);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const eventNote = (detail: Record<string, unknown> | null): string => {
    if (!detail) return "";
    if ("reason" in detail && detail.reason) return String(detail.reason);
    if ("cloned_from" in detail && detail.cloned_from) return `Copied from ${String(detail.cloned_from)}`;
    if ("old" in detail && "new" in detail && detail.new && typeof detail.new === "object") {
      const oldObj = (detail.old ?? {}) as Record<string, unknown>;
      const newObj = detail.new as Record<string, unknown>;
      const label = (value: unknown): string => value == null ? "—" : Array.isArray(value) ? value.map((entry) => {
        if (!entry || typeof entry !== "object") return String(entry);
        return `${entry.role === "get" ? "Get" : "Buy"} · ${entry.category || (entry.variant_id ? `Size #${entry.variant_id}` : `Item #${entry.item_id}`)}`;
      }).join(", ") || "—" : String(value);
      return Object.entries(newObj).map(([k, val]) => `${k.replace(/_/g, " ")} ${label(oldObj[k])} → ${label(val)}`).join(" · ");
    }
    return "";
  };
  return (
    <RecordDrawer open={!!id} onOpenChange={(v) => !v && onClose()} loading={d.loading} error={d.error} wide title={o?.name ?? "Offer"} badge={o && <StatusBadge value={o.status} />}
      subtitle={o && `${o.code} · ${offerTerms(o)}`} eyebrow={o?.created_by_name ? `Made by ${o.created_by_name}` : undefined}
      facts={o ? [
        { label: "Dates", icon: CalendarDays, value: `${formatDate(o.starts_on)} – ${o.ends_on ? formatDate(o.ends_on) : "no end date"}` },
        { label: "Channels", icon: Store, value: o.channels.length ? o.channels.map((ch) => CHANNEL_LABELS[ch] ?? ch).join(", ") : "All counters" },
      ] : undefined}
      figures={o ? [
        { label: "Bills", value: o.use.bills },
        { label: "Pieces", value: o.use.pieces },
        { label: "Customers saved", value: inr(o.use.benefit), tone: "good" },
        { label: "Average saving", sub: "per bill", value: o.use.bills ? inr(o.use.benefit / o.use.bills) : "—" },
      ] : undefined}
      next={o?.status === "draft" && <NextStepBanner step={{ title: "Activate this offer", detail: "", action: "activate" }}
        action={can("offers.manage") ? <Button size="sm" onClick={() => void activate()}><Play className="h-4 w-4" /> Activate</Button> : null} />}
      actions={o && can("offers.manage") && <>
        {o.status !== "stopped" && <Button size="sm" variant="outline" onClick={() => onEdit(o)}><Pencil className="h-4 w-4" /> Edit</Button>}
        <Button size="sm" variant="outline" onClick={() => void cloneOffer()}><Copy className="h-4 w-4" /> Copy</Button>
        {o.status === "active" && <Button size="sm" variant="outline" onClick={() => setStop(true)}><Pause className="h-4 w-4" /> Stop</Button>}
      </>}>
      {o && <>
        <Facts cols={4} items={[
          ["Kind", o.type_label], ["Priority", o.priority],
          ["Times a bill", o.max_per_bill ?? "No limit"], ["Stacks", o.stackable ? "Yes" : "No"], ["With a cashier discount", o.combines ? "Yes" : "No"],
        ]} />
        {o.locked && <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">On bills already: its terms and items are locked. Change the dates or name, or stop it and make a new one.</p>}
        <Pipeline title="Offer progress" label="Offer progress" steps={[
          { key: "draft", title: "Draft", state: "done" },
          { key: "active", title: "Active", state: o.status === "draft" ? "current" : "done" },
          { key: "stopped", title: "Stopped", state: o.status === "stopped" ? "done" : "todo" },
        ]} />
        <DrawerSection title="Items">
          <MiniTable rows={o.items} columns={[
            { label: "Part", render: (i) => (o.type === "bxgy" || o.type === "mix_match" ? (i.role === "get" ? "Get / second part" : "Buy") : "In the offer") },
            { label: "What", render: (i) => i.variant_label ?? i.item_name ?? (i.category ? `Any ${i.category}` : "—") },
          ]} />
        </DrawerSection>
        {!!o.recent_bills?.length && (
          <DrawerSection title="Bills using this offer">
            <MiniTable rows={o.recent_bills} defaultSort={null} columns={[
              { label: "Bill", sortKey: "bill_no", sortValue: (b) => b.bill_no, render: (b) => can(["pos.use", "accounts.view"]) ? <a className="font-medium text-primary hover:underline" href={`/print/pos-bills/${b.id}`} target="_blank" rel="noreferrer">{b.bill_no}</a> : b.bill_no },
              { label: "When", sortKey: "billed_at", sortValue: (b) => b.billed_at, render: (b) => formatDateTime(b.billed_at) },
              { label: "Counter", render: (b) => b.location_name ?? "—" },
              { label: "Pieces", align: "right", render: (b) => b.pieces },
              { label: "Saving", align: "right", render: (b) => <span className="text-success">{inr(b.promo_discount)}</span> },
              { label: "Net bill", align: "right", render: (b) => inr(b.net_amount) },
            ]} />
          </DrawerSection>
        )}
        {o.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{o.notes}</p></DrawerSection>}
        <DrawerSection title="History">
          <MiniTable rows={o.events} defaultSort={null} defaultDir="desc" columns={[
            { label: "What", render: (e) => <div className="space-y-1"><StatusBadge value={e.event === "activated" ? "active" : e.event} />{eventNote(e.detail) && <p className="text-xs text-muted-foreground">{eventNote(e.detail)}</p>}</div> },
            { label: "When", sortKey: "created_at", sortValue: (e) => e.created_at, render: (e) => <span>{formatDateTime(e.created_at)}<span className="block text-xs text-muted-foreground">{e.user_name ?? "—"}</span></span> },
          ]} />
        </DrawerSection>
      </>}
      {stop && o && <ReasonDialog title={`Stop ${o.name}?`} submit="Stop offer" description="The counters stop applying it with their next catalog; bills already made keep it." onClose={() => setStop(false)}
        onSubmit={async (reason, key) => { const r = await api.post(`/promotions/${o.id}/stop`, { reason }, { idempotencyKey: key }); void d.reload(); onChanged?.(); return r; }} />}
    </RecordDrawer>
  );
}

interface ItemRow { role: "buy" | "get"; kind: "item" | "variant" | "category"; id: number | null; label: string | null; category: string }

/** Offer form — on its own page (OfferFormPage). */
export function OfferForm({ init, onClose, onDone }: { init: OfferDetail | null; onClose: () => void; onDone: (id: number) => void }) {
  const { stockLocations, schools } = useReference();
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  const historicUnsupported = (init?.channels ?? []).filter((ch) => !SUPPORTED_SET.has(ch));
  const [f, setF] = useState({
    name: init?.name ?? "", type: (init?.type ?? "fixed_n") as OfferType, buy_qty: String(init?.buy_qty ?? 3), get_qty: String(init?.get_qty ?? 1),
    price: init?.price != null ? String(init.price) : "", percent: init?.percent != null ? String(init.percent) : "", amount: init?.amount != null ? String(init.amount) : "",
    channels: init?.channels ? init.channels.filter((ch) => SUPPORTED_SET.has(ch)) : ["retail", "stall", "school"], location_ids: init?.location_ids ?? [], school_ids: init?.school_ids ?? [], school_group_ids: init?.school_group_ids ?? [],
    starts_on: init?.starts_on ?? todayIso(), ends_on: init?.ends_on ?? "", priority: String(init?.priority ?? 100), stackable: init?.stackable ?? false, combines: init?.combines ?? false,
    max_per_bill: init?.max_per_bill != null ? String(init.max_per_bill) : "", notes: init?.notes ?? "",
  });
  const [items, setItems] = useState<ItemRow[]>(init?.items.map((i) => ({ role: i.role, kind: i.variant_id ? "variant" : i.item_id ? "item" : "category", id: i.variant_id ?? i.item_id,
    label: i.variant_label ?? i.item_name ?? null, category: i.category ?? "" })) ?? [{ role: "buy", kind: "category", id: null, label: null, category: "" }]);
  const twoParts = f.type === "bxgy" || f.type === "mix_match";
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const locked = !!init?.locked;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={init ? `Edit ${init.name}` : "New offer"} size="xl" submitLabel={init ? "Save offer" : "Save as draft"}
      description={locked ? "On bills already: only the name, dates, priority, places and note can change." : "Saved as a draft; activate it to send it to the counters."}
      summary={<FormSummary rows={[
        { label: "Offer", value: offerTerms({ ...f, buy_qty: Number(f.buy_qty), get_qty: Number(f.get_qty), price: Number(f.price), percent: Number(f.percent), amount: Number(f.amount) }) },
        { label: "From", value: formatDate(f.starts_on) },
        { label: "Until", value: f.ends_on ? formatDate(f.ends_on) : "No end date" },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          name: f.name, type: f.type, buy_qty: Number(f.buy_qty) || 1, get_qty: twoParts ? Number(f.get_qty) || 0 : 0,
          price: ["fixed_n", "qty_price", "mix_match"].includes(f.type) ? f.price || null : null, percent: f.type === "percent" ? f.percent || null : null, amount: f.type === "amount" ? f.amount || null : null,
          channels: f.channels, location_ids: f.location_ids, school_ids: f.school_ids, school_group_ids: f.school_group_ids, starts_on: f.starts_on, ends_on: f.ends_on || null,
          priority: Number(f.priority) || 100, stackable: f.stackable, combines: f.combines, max_per_bill: f.max_per_bill ? Number(f.max_per_bill) : null, notes: f.notes || null,
          items: items.filter((i) => i.id || i.category.trim()).map((i) => ({ role: twoParts ? i.role : "buy", item_id: i.kind === "item" ? i.id : null, variant_id: i.kind === "variant" ? i.id : null, category: i.kind === "category" ? i.category.trim() : null })),
          version: init?.version,
        };
        const r = init ? await api.put<{ id: number }>(`/promotions/${init.id}`, body) : await api.post<{ id: number }>("/promotions", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Offer details">
        <Field label="Name" required><Input autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="School reopening: 3 shirts for ₹999" /></Field>
        <Field label="Kind of offer" required>
          <NativeSelect value={f.type} onChange={(v) => set({ type: v as OfferType })} disabled={locked} options={TYPES.map((t) => ({ value: t.value, label: `${t.label} — ${t.hint}` }))} />
        </Field>
        {f.type !== "percent" && f.type !== "amount" && <Field label={f.type === "qty_price" ? "From (pieces)" : f.type === "bxgy" ? "Buy" : f.type === "mix_match" ? "Pieces of the first part" : "Pieces (N)"} required>
          <NumberStepper value={f.buy_qty} onChange={(v) => set({ buy_qty: v })} min={1} disabled={locked} /></Field>}
        {twoParts && <Field label={f.type === "bxgy" ? "Get free" : "Pieces of the second part"} required><NumberStepper value={f.get_qty} onChange={(v) => set({ get_qty: v })} min={f.type === "bxgy" ? 1 : 0} disabled={locked} /></Field>}
        {["fixed_n", "qty_price", "mix_match"].includes(f.type) && <Field label={f.type === "qty_price" ? "Price each" : "Price of the group"} required><MoneyInput value={f.price} onChange={(v) => set({ price: v })} disabled={locked} /></Field>}
        {f.type === "percent" && <Field label="Percent off" required><PercentInput value={f.percent} onChange={(v) => set({ percent: v })} disabled={locked} /></Field>}
        {f.type === "amount" && <Field label="Off each piece" required><MoneyInput value={f.amount} onChange={(v) => set({ amount: v })} disabled={locked} /></Field>}
        <Field label="Active dates" required hint="Leave the last date empty to run it until you stop it" className="sm:col-span-2"><DateRangeInput from={f.starts_on} to={f.ends_on} onChange={(starts_on, ends_on) => set({ starts_on, ends_on })} presets={[]} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
      <Field label="On these items" required hint={twoParts ? "Mark which items are the second part (the free or the add-on pieces)" : "An item (every size), one size, or a whole category"}>
        <div className="space-y-2">
          {items.map((it, i) => {
            const upd = (p: Partial<ItemRow>) => setItems(items.map((x, j) => (j === i ? { ...x, ...p } : x)));
            return (
              <div key={i} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_2rem]">
                {twoParts ? <NativeSelect aria-label="Which part" value={it.role} onChange={(v) => upd({ role: v as "buy" | "get" })} disabled={locked} options={[{ value: "buy", label: f.type === "bxgy" ? "Buy" : "First part" }, { value: "get", label: f.type === "bxgy" ? "Get (free)" : "Second part" }]} /> : <span className="text-xs text-muted-foreground">In the offer</span>}
                <NativeSelect aria-label="Applies to" value={it.kind} onChange={(v) => upd({ kind: v as ItemRow["kind"], id: null, label: null })} disabled={locked} options={[{ value: "category", label: "Category" }, { value: "item", label: "Item" }, { value: "variant", label: "One size" }]} />
                {it.kind === "category" ? <Input aria-label="Category" value={it.category} onChange={(e) => upd({ category: e.target.value })} placeholder="Shirt" disabled={locked} />
                  : it.kind === "item" ? <ItemPicker value={it.id} selectedLabel={it.label} disabled={locked} onChange={(x) => upd({ id: x?.id ?? null, label: x?.name ?? null })} />
                  : <VariantPicker value={it.id} selectedLabel={it.label} disabled={locked} onChange={(x) => upd({ id: x?.id ?? null, label: x?.label ?? null })} />}
                <Button type="button" size="icon" variant="outline" aria-label="Remove" disabled={locked} title={locked ? "Locked — active offer items cannot be removed" : "Remove"} onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            );
          })}
          {!locked && <Button type="button" size="sm" variant="outline" onClick={() => setItems([...items, { role: "buy", kind: "category", id: null, label: null, category: "" }])}><Plus className="h-4 w-4" /> Add</Button>}
        </div>
      </Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible>
        <Field label="Times a bill" hint={(["percent", "amount", "qty_price"].includes(f.type) ? "Counts pieces in the offer; part of a metre counts as one. Empty = no limit." : "Counts full groups. Empty = no limit.")}><NumberStepper min={1} value={f.max_per_bill} onChange={(v) => set({ max_per_bill: v })} disabled={locked} /></Field>
        <Field label="Priority" hint="Lower goes first on a tie"><NumberStepper min={0} value={f.priority} onChange={(v) => set({ priority: v })} /></Field>
        <Field label="Channels" hint={historicUnsupported.length ? `This old offer also ran on ${historicUnsupported.map((ch) => CHANNEL_LABELS[ch] ?? ch).join(", ")}. The counters no longer use that.` : "Which counters use it"} className="sm:col-span-2">
          <ChoiceChips multiple value={f.channels} onChange={(v) => set({ channels: v as string[] })} options={SUPPORTED_CHANNELS} />
        </Field>
        <Field label="Only at these locations" hint="None = every location" className="sm:col-span-2">
          <ChoiceChips multiple value={f.location_ids.map(String)} onChange={(v) => set({ location_ids: (v as string[]).map(Number) })} options={stockLocations.filter((l) => ["shop", "stall", "school"].includes(l.type)).map((l) => ({ value: String(l.id), label: l.name }))} />
        </Field>
        <Field label="Only for these schools" hint="None = every customer" className="sm:col-span-2">
          <ChoiceChips multiple value={f.school_ids.map(String)} onChange={(v) => set({ school_ids: (v as string[]).map(Number) })} options={schools.map((s) => ({ value: String(s.id), label: s.name }))} />
        </Field>
        <Field label="…or school groups">
          <ChoiceChips multiple value={f.school_group_ids.map(String)} onChange={(v) => set({ school_group_ids: (v as string[]).map(Number) })} options={(groups.data ?? []).map((g) => ({ value: String(g.id), label: g.name }))} />
        </Field>
        <SwitchRow label="Stacks on other offers" hint="Off (the usual): a piece takes one offer only" checked={f.stackable} onChange={(v) => set({ stackable: v })} disabled={locked} />
        <SwitchRow label="Applies with a cashier discount" hint="Off: a piece the cashier discounted or repriced keeps that instead" checked={f.combines} onChange={(v) => set({ combines: v })} disabled={locked} />
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** Try a bill: the same engine as the counter, on the offers in force now. */
function PreviewDialog({ onClose }: { onClose: () => void }) {
  const [loc, setLoc] = useState("");
  const [school, setSchool] = useState("");
  const [channel, setChannel] = useState("retail");
  const [lines, setLines] = useState<{ variant_id: number | null; label: string | null; qty: string }[]>([{ variant_id: null, label: null, qty: "1" }]);
  const [res, setRes] = useState<{ lines: { label: string; qty: number; rate: number; promo_discount: number; total: number; promotion_id: number | null }[]; applied: { name: string; benefit: number }[]; saving: number } | null>(null);
  const run = async () => {
    try {
      const r = await api.post<NonNullable<typeof res>>("/promotions/preview", { location_id: loc ? Number(loc) : null, school_id: school ? Number(school) : null, channel,
        lines: lines.filter((l) => l.variant_id && Number(l.qty) > 0).map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty) })) });
      setRes(r.data);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Try a bill" size="lg" submitLabel="Work it out" description="Which offers a bill like this gets, as the counter works it out."
      onSubmit={async () => { await run(); return { keepOpen: true }; }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Channel" className="sm:col-span-2"><SegmentedControl ariaLabel="Channel" value={channel} onChange={setChannel} options={SUPPORTED_CHANNELS} /></Field>
        <Field label="At"><LocationSelect value={loc ? Number(loc) : null} onChange={(v) => setLoc(v ? String(v) : "")} placeholder="Any location" /></Field>
        <Field label="For a student of"><SchoolSelect value={school ? Number(school) : null} onChange={(v) => setSchool(v ? String(v) : "")} placeholder="No school" /></Field>
      </div>
      <div className="space-y-2">{lines.map((l, i) => (
        <div key={i} className="grid grid-cols-[1fr_9rem_2rem] items-center gap-2">
          <VariantPicker aria-label="Item" value={l.variant_id} selectedLabel={l.label} schoolId={school ? Number(school) : null} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, variant_id: v?.id ?? null, label: v?.label ?? null } : x)))} />
          <NumberStepper aria-label={`Qty${l.label ? ` — ${l.label}` : ""}`} value={l.qty} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: v } : x)))} min={1} />
          <Button type="button" size="icon" variant="outline" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
        </div>
      ))}
        <Button type="button" size="sm" variant="outline" onClick={() => setLines([...lines, { variant_id: null, label: null, qty: "1" }])}><Plus className="h-4 w-4" /> Add</Button>
      </div>
      {res && <>
        <MiniTable rows={res.lines} columns={[
          { label: "Item", render: (l) => l.label }, { label: "Qty", align: "right", render: (l) => l.qty }, { label: "Rate", align: "right", render: (l) => inr(l.rate) },
          { label: "Offer", align: "right", render: (l) => (l.promo_discount ? <span className="text-success">−{inr(l.promo_discount)}</span> : "—") }, { label: "Total", align: "right", render: (l) => inr(l.total) },
        ]} />
        <p className="flex items-center gap-2 text-sm"><BadgePercent className="h-4 w-4 text-success" /> {res.saving > 0 ? <>Saves <strong>{inr(res.saving)}</strong> — {res.applied.map((a) => `${a.name} (${inr(a.benefit)})`).join(", ")}</> : "No offer applies."}</p>
      </>}
    </FormDialog>
  );
}
