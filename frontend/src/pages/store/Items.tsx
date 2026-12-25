import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Boxes, IndianRupee, Package, Pencil, Plus, UserCog } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { WordSelect } from "@/components/erp/Pickers";
import { CodeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SuggestSelect, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDate, formatQty, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { AddStockDialog } from "./AddStock";

export interface Item {
  id: number; sku: string; name: string; type: string; kind: "common" | "customer" | "returnable"; unit: string; serialised: boolean; critical_level: number; buy_price: number; price: number; gst_rate: number | null; hsn_code: string; note: string | null; is_active: boolean;
  on_hand: number; with_staff: number; level: "ok" | "low" | "none";
  movements?: { d: string; quantity: number; what: string; detail: string | null; link: string | null }[]; states?: Record<string, number> | null;
}
export const KIND_WORDS = { common: "Common", customer: "For one customer", returnable: "Returnable" } as const;
export const fetchItems = listFetcher<Item, { counts: Record<string, number>; value: number }>("/admin/products");
export const itemQty = (i: Pick<Item, "unit">, n: number) => `${formatQty(n)} ${i.unit}`;

export default function Items() {
  const { canEdit } = useAuth();
  const navigate = useNavigate();
  const list = useServerList(fetchItems, { defaultSort: "name", filterKeys: ["type", "kind", "active"], defaultFilters: { active: "1" }, byService: false });
  const edit = canEdit("products");
  return (
    <Screen code="SR-01" title="Items" description="Everything the store keeps. Common items are used on any job, some are for one customer, and returnable ones (ONT, router) are tracked one by one by MAC."
      actions={<>{edit && <Button asChild><Link to="/inventory/items/new"><Plus className="h-4 w-4" /> Add item</Link></Button>}<ListExport list={list} spec={{ key: "items", title: "Items", columns: [["sku", "Code", (i) => i.sku], ["name", "Item", (i) => i.name], ["type", "Type", (i) => i.type], ["kind", "Kind", (i) => KIND_WORDS[i.kind]], ["unit", "Unit", (i) => i.unit], ["on", "In the store", (i) => i.on_hand], ["level", "Critical level", (i) => i.critical_level], ["buy", "Buying price", (i) => i.buy_price], ["price", "Selling price", (i) => i.price], ["gst", "GST %", (i) => i.gst_rate], ["hsn", "HSN", (i) => i.hsn_code]] }} /></>}>
      <ListShell list={list} rowHref={(i) => `/inventory/items/${i.id}`} searchPlaceholder="Item, code, type or MAC…" itemLabel="items" empty="No items yet. Add what the store keeps." rowLabel={(i) => i.name}
        mainFilter={<WordSelectFilter value={list.filters.type} onChange={(v) => list.setFilter("type", v)} />}
        moreFilters={<><NativeSelect aria-label="Kind" value={list.filters.kind} placeholder="All kinds" onChange={(v) => list.setFilter("kind", v)} options={Object.entries(KIND_WORDS).map(([value, label]) => ({ value, label }))} /><NativeSelect aria-label="In use" value={list.filters.active} onChange={(v) => list.setFilter("active", v)} options={[{ value: "1", label: "In use" }, { value: "0", label: "Not in use" }]} /></>}
        columns={[
          { key: "name", label: "Item", sortKey: "name", render: (i) => <><span className="font-medium text-foreground">{i.name}</span><small className="block text-xs text-muted-foreground">{i.sku}</small></> }, { key: "type", label: "Type", sortKey: "type", render: (i) => i.type || "—" }, { key: "kind", label: "Kind", render: (i) => KIND_WORDS[i.kind] },
          { key: "on", label: "In the store", sortKey: "on_hand", align: "right", render: (i) => itemQty(i, i.on_hand) }, { key: "buy", label: "Buying price", sortKey: "buy_price", align: "right", minor: true, render: (i) => inr(i.buy_price) }, { key: "price", label: "Selling price", sortKey: "price", align: "right", minor: true, render: (i) => inr(i.price) },
          { key: "level", label: "Status", render: (i) => <StatusBadge value={i.level} /> },
        ]}
        rowActions={edit ? (i) => <DropdownMenuItem onSelect={() => navigate(`/inventory/items/${i.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem> : undefined} />
    </Screen>
  );
}

/** The item types of Settings, Lists, as a filter. */
export function WordSelectFilter({ value, onChange, list = "item_type", placeholder = "All types" }: { value: string; onChange: (v: string) => void; list?: string; placeholder?: string }) {
  return <WordSelect list={list} value={value} placeholder={placeholder} aria-label={placeholder} clearable onChange={onChange} />;
}

const blank = (name = "") => ({ name, type: "", kind: "common" as Item["kind"], unit: "Piece", critical_level: "", buy_price: "", price: "", gst_rate: "", hsn_code: "", note: "", is_active: true });
type Form = ReturnType<typeof blank>;
export const blankItem = blank;

export function ItemDialog({ id, initial, onClose, onSaved }: { id?: number | null; initial: Form; onClose: () => void; onSaved: (i: Item) => void }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit item" : "New item"} submitLabel="Save item" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Item", value: form.name || "—" }, { label: "Kind", value: KIND_WORDS[form.kind] }, { label: "Tracked by", value: form.kind === "returnable" ? "MAC" : "Quantity" }, { label: "Warn at", value: form.critical_level ? `${form.critical_level} ${form.kind === "returnable" ? "Piece" : form.unit}` : "Not set" }]} />}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = id ? await api.put<Item>(`/admin/products/${id}`, form, { idempotencyKey }) : await api.post<Item>("/admin/products", form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup title="Item">
        <Field label="Name" required error={errors.name}><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Type" error={errors.type}><WordSelect list="item_type" value={form.type} onChange={(type) => set({ type })} /></Field>
        <Field label="Kind" required error={errors.kind} className="sm:col-span-2" hint={form.kind === "returnable" ? "Each one is tracked by its MAC, going out and coming back" : form.kind === "customer" ? "Given out for one customer" : "Used on any job"}><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={Object.entries(KIND_WORDS).map(([value, label]) => ({ value: value as Item["kind"], label }))} /></Field>
        {form.kind !== "returnable" && <Field label="Unit" required error={errors.unit}><SuggestSelect value={form.unit} onChange={(unit) => set({ unit })} suggestions={["Piece", "Metre", "Roll", "Box", "Packet"]} /></Field>}
        <Field label="Critical level" error={errors.critical_level} hint="The dashboard warns at this quantity"><NumberStepper value={form.critical_level} onChange={(critical_level) => set({ critical_level })} uom={form.kind === "returnable" ? "Piece" : form.unit} min={0} /></Field>
      </FieldGroup>
      <FieldGroup title="Prices and GST">
        <Field label="Buying price" error={errors.buy_price} hint="Before GST"><MoneyInput value={form.buy_price} onChange={(buy_price) => set({ buy_price })} /></Field>
        <Field label="Selling price" error={errors.price} hint="With GST"><MoneyInput value={form.price} onChange={(price) => set({ price })} /></Field>
        <Field label="GST" error={errors.gst_rate}><PercentInput value={form.gst_rate} onChange={(gst_rate) => set({ gst_rate })} max={100} /></Field>
        <Field label="HSN code" error={errors.hsn_code}><CodeInput value={form.hsn_code} onChange={(hsn_code) => set({ hsn_code })} length={8} digitsOnly /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={form.note || "Note"}>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
        {id ? <SwitchRow label="In use" checked={form.is_active} onChange={(is_active) => set({ is_active })} /> : null}
      </FieldGroup>
    </FormDialog>
  );
}

export function ItemFormPage() {
  const navigate = useNavigate();
  const { editId, form, error } = useRouteForm({ blank: () => blank(), load: async (id) => { const i = (await api.get<Item>(`/admin/products/${id}`)).data; return { name: i.name, type: i.type ?? "", kind: i.kind, unit: i.unit, critical_level: i.critical_level ? String(i.critical_level) : "", buy_price: i.buy_price ? String(i.buy_price) : "", price: i.price ? String(i.price) : "", gst_rate: i.gst_rate === null ? "" : String(i.gst_rate), hsn_code: i.hsn_code, note: i.note ?? "", is_active: i.is_active }; } });
  if (!form) return <FormPageLoading error={error} what="the item" />;
  const back = editId ? `/inventory/items/${editId}` : "/inventory/items";
  return <FormRoute backTo={back} backLabel={editId ? "Item" : "Items"}><ItemDialog id={editId} initial={form as Form} onClose={() => navigate(back)} onSaved={(i) => setTimeout(() => navigate(`/inventory/items/${i.id}`, { replace: true }), 0)} /></FormRoute>;
}

export function ItemDetailPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const { data: i, loading, error, setData } = useRecord<Item>("/admin/products", id);
  const [add, setAdd] = useState(false);
  const remove = async () => { if (!i || !(await confirmAction({ title: `Delete ${i.name}?`, body: "Only an item that was never used can be deleted.", confirmLabel: "Delete", destructive: true }))) return; try { await api.delete(`/admin/products/${id}`); toast.success("Item deleted"); navigate("/inventory/items", { replace: true }); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <RecordRoute backTo="/inventory/items" backLabel="Items">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !i} error={error} icon={Package} title={i?.name ?? "Item"} eyebrow={i?.sku} badge={i && <StatusBadge value={i.is_active ? i.level : "inactive"} label={i.is_active ? undefined : "Not in use"} />} subtitle={i && [i.type, KIND_WORDS[i.kind]].filter(Boolean).join(" · ")}
        actions={i && <>{canEdit("products") && <Button variant="outline" onClick={() => void remove()}>Delete</Button>}{canEdit("products") && <Button variant="outline" asChild><Link to={`/inventory/items/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}{canEdit("products") && <Button onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> Add stock</Button>}</>}
        figures={i ? [{ label: "In the store", value: itemQty(i, i.on_hand), sub: i.critical_level ? `Warn at ${formatQty(i.critical_level)}` : "No critical level", tone: i.level === "ok" ? "default" : "warn", icon: Boxes }, { label: "With staff", value: itemQty(i, i.with_staff), sub: "Not used yet", icon: UserCog }, { label: "Stock value", value: inr(i.on_hand * i.buy_price), sub: `${inr(i.buy_price)} each`, icon: IndianRupee }, { label: "Selling price", value: inr(i.price), sub: i.gst_rate !== null ? `${i.gst_rate}% GST inside` : "No GST rate", icon: IndianRupee }] : undefined}>
        {i && <>
          {i.serialised && <DrawerSection title="Where they are" aside={false} action={<Button size="sm" variant="outline" asChild><Link to={`/inventory/stock?tab=units&product_id=${id}`}>See each MAC</Link></Button>}><Facts cols={4} items={Object.entries(i.states ?? {}).map(([k, n]) => [k === "active" ? "With customers" : k === "issued" ? "With staff" : statusLabel(k), n])} /></DrawerSection>}
          <DrawerSection title="In and out" icon={Boxes} aside={false}><MiniTable rows={i.movements ?? []} empty="Nothing in or out yet" onRowClick={(m) => { if (m.link) navigate(m.link); }} columns={[{ label: "Date", render: (m) => formatDate(m.d) }, { label: "What", render: (m) => <>{m.what}{m.detail && <small className="block text-xs text-muted-foreground">{m.detail}</small>}</> }, { label: "Quantity", align: "right", render: (m) => <span className={m.quantity > 0 ? "text-success" : ""}>{m.quantity > 0 ? "+" : ""}{formatQty(m.quantity)}</span> }]} /></DrawerSection>
          <Facts title="Details" cols={2} items={[["Unit", i.unit], ["GST", i.gst_rate === null ? null : `${i.gst_rate}%`], ["HSN code", i.hsn_code], ["Critical level", i.critical_level || null]]} />
          {i.note && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{i.note}</p></DrawerSection>}
        </>}
      </RecordDrawer>
      {add && i && <AddStockDialog item={i} onClose={() => setAdd(false)} onSaved={setData} />}
    </RecordRoute>
  );
}
