import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ExternalLink, Eye, GraduationCap, IndianRupee, Link2, ListChecks, Pencil, Phone, Plus, Ruler, School, Shirt, ShoppingBag, Trash2, UserRound, UsersRound } from "lucide-react";
import { generatePath, useNavigate, useSearchParams } from "react-router-dom";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { ItemPicker, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, NumberStepper, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, inr, todayIso } from "@/lib/format";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { confirmAction } from "@/lib/confirm";

/** One school with several branches (brief v2 I6): each branch is a school; the group totals them and shares packages. */
interface SchoolGroup { id: number; code: string; name: string; notes: string | null; is_active: boolean; branch_count: number; branches: string | null; version: number }
export interface SchoolRow { group_id?: number | null; group_name?: string | null; id: number; code: string; name: string; season: string; party_id: number | null; party_name: string | null; contact_person: string | null; phone: string | null; address: string | null; is_active: boolean; linked_styles: number; class_groups: string | null; size_rows: number; version?: number }
interface SchoolItem {
  is_active?: boolean; id: number; school_id: number; school_name: string; item_id: number; sku: string; item_name: string; item_type: string;
  item_wearer?: string | null; class_range: string | null; classes?: string[]; classes_text?: string | null;
  gender_fit: string | null; gender?: "boys" | "girls" | "both"; sets_per_student?: number; buy_pct?: number; last_season?: string | null;
  season: string | null; season_label?: string; sizes: string | null;
}

const UNIFORM_CLASSES: { value: string; label: string }[] = [
  { value: "PREKG", label: "Pre-KG" },
  { value: "NURSERY", label: "Nursery" },
  { value: "LKG", label: "LKG" },
  { value: "UKG", label: "UKG" },
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
  { value: "4", label: "4" },
  { value: "5", label: "5" },
  { value: "6", label: "6" },
  { value: "7", label: "7" },
  { value: "8", label: "8" },
  { value: "9", label: "9" },
  { value: "10", label: "10" },
  { value: "11", label: "11" },
  { value: "12", label: "12" },
];

type UniformGender = "boys" | "girls" | "both";

function uniformGenderChoices(wearer: string | null | undefined): { options: { value: UniformGender; label: string }[]; defaultGender: UniformGender; forced: UniformGender | null } {
  if (wearer === "boys" || wearer === "men") {
    return { options: [{ value: "boys", label: "Boys" }], defaultGender: "boys", forced: "boys" };
  }
  if (wearer === "girls" || wearer === "women") {
    return { options: [{ value: "girls", label: "Girls" }], defaultGender: "girls", forced: "girls" };
  }
  return {
    options: [{ value: "boys", label: "Boys" }, { value: "girls", label: "Girls" }, { value: "both", label: "Both" }],
    defaultGender: "both",
    forced: null,
  };
}

function uniformGenderText(r: SchoolItem): string {
  if (r.gender === "boys") return "Boys";
  if (r.gender === "girls") return "Girls";
  if (r.gender === "both") return "Boys & girls";
  return r.gender_fit ?? "—";
}

function uniformSeasonText(r: SchoolItem): string {
  if (r.season_label) return r.season_label;
  return r.season ? `used from ${r.season}` : "Always";
}
interface SizeRow { id: number; school_id: number | null; school_name: string | null; party_id: number | null; client_name: string | null; item_id: number; item_name: string; sku: string; category: string; pattern_id: number | null; pattern_name: string | null; gender: "boys" | "girls" | null;
  size_label: string; chest: number | null; waist: number | null; length: number | null; sleeve: number | null; measurements: Record<string, number>; effective_from: string; is_active: boolean }
interface FieldSet { garments: { garment: string; fields: { code: string; label: string }[] }[]; categories: string[] }

/** MD-02 Schools & Sizes — school-wise allowed uniforms, academic year and size-chart variations together. */
export default function Schools() {
  const { can } = useAuth();
  const manage = can("masters.manage");
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "schools";
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === "schools") p.delete("tab"); else p.set("tab", t); setParams(p, { replace: true }); };
  const list = useServerList<SchoolRow>(listFetcher("/schools"), { defaultSort: "name", filterKeys: ["status"] });
  useOpenRedirect((id) => `/schools/setup/${id}`);
  const [linkFor, setLinkFor] = useState<{ school_id: number | null; item?: SchoolItem } | null>(null);
  const [sizeFor, setSizeFor] = useState<{ school_id: number | null; item_id?: number | null } | null>(null);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [sizeSchool, setSizeSchool] = useState<number | null>(null);
  const [itemSearch, setItemSearch] = useState("");
  const [itemSchool, setItemSchool] = useState<number | null>(null);
  const [itemHistory, setItemHistory] = useState(false);
  const items = useFetch<SchoolItem[]>(tab === "items" ? "/school-items" : null, { search: itemSearch.trim() || undefined, school_id: itemSchool ?? undefined, history: itemHistory ? 1 : undefined });
  const sizes = useFetch<SizeRow[]>(tab === "sizes" ? "/size-charts" : null, { school_id: sizeSchool ?? undefined });
  const groups = useFetch<SchoolGroup[]>(tab === "groups" ? "/school-groups" : null, { status: "all" });
  const [groupForm, setGroupForm] = useState<Record<string, any> | null>(null);

  const columns: Column<SchoolRow>[] = [
    { key: "name", label: "School", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}{r.group_name ? ` · ${r.group_name}` : ""}</small></p></div> },
    { key: "season", label: "Season", sortKey: "season", render: (r) => r.season },
    { key: "contact", label: "Contact", render: (r) => <div data-list-cell="quiet"><p>{r.contact_person || r.party_name || "—"}{r.phone && <small>{r.phone}</small>}</p></div> },
    { key: "class", label: "Classes", render: (r) => r.class_groups || "—" },
    { key: "styles", label: "Uniforms", align: "right", render: (r) => r.linked_styles },
    { key: "sizes", label: "Size chart", align: "right", render: (r) => (r.size_rows ? `${r.size_rows} sizes` : "—") },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
  ];

  return (
    <Screen code="MD-02" title="Schools & Sizes" description="Keep school-wise allowed uniforms, academic year and size-chart variations together."
      actions={<>
        {tab === "schools" && <ListExport spec={EXPORTS.schools} list={list} />}
        {manage && tab === "items" && <Button variant="outline" onClick={() => setLinkFor({ school_id: null })}><Link2 className="h-4 w-4" /> Link item</Button>}
        {manage && tab === "sizes" && <Button variant="outline" onClick={() => setFieldsOpen(true)}><ListChecks className="h-4 w-4" /> Measurements per garment</Button>}
        {manage && tab === "sizes" && <Button variant="outline" onClick={() => setSizeFor({ school_id: sizeSchool })}><Ruler className="h-4 w-4" /> Add size</Button>}
        {manage && tab === "groups" && <Button variant="outline" onClick={() => setGroupForm({ name: "", code: "", notes: "", school_ids: [], is_active: true })}><Plus className="h-4 w-4" /> New group</Button>}
        {manage && <Button onClick={() => navigate("/schools/setup/new")}><Plus className="h-4 w-4" /> New school</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="View" value={tab} onValueChange={setTab} tabs={[{ value: "schools", label: "Schools", count: list.pagination?.total }, { value: "sizes", label: "Size charts" }, { value: "items", label: "School items" }, { value: "groups", label: "School groups" }]} />
        {tab === "schools" && <ListShell list={list} columns={columns} searchPlaceholder="School, code or phone…" rowHref={(r) => `/schools/setup/${r.id}`} rowLabel={(r) => r.name} itemLabel="schools" empty="No schools here"
          mainFilter={<NativeSelect aria-label="Status" value={list.filters.status ?? ""} onChange={(v) => list.setFilter("status", v)} placeholder="All schools" options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }]} />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/schools/setup/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {manage && <DropdownMenuItem onSelect={() => navigate(`/schools/setup/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
            {can("schools.view") && <DropdownMenuItem onSelect={() => navigate(`/schools?school=${r.id}`)}><ExternalLink className="h-4 w-4" /> School 360</DropdownMenuItem>}
          </>} />}
        {tab === "items" && (
          <div data-list-card="" className="space-y-3 rounded-xl border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-3">
              <Input className="w-64" aria-label="Search school items" placeholder="Search school or uniform…" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} />
              <div className="w-64"><SchoolSelect value={itemSchool} onChange={setItemSchool} placeholder="All schools" create={false} /></div>
              <label className="flex items-center gap-2 text-sm"><Switch checked={itemHistory} onCheckedChange={setItemHistory} /> Show history (uniforms taken off a school's list)</label>
            </div>
            <MiniTable rows={items.data ?? []} empty="No uniforms linked yet — use Link item" columns={[
              { label: "School", render: (r) => <span>{r.school_name}{r.is_active === false && <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs uppercase text-muted-foreground">taken off</span>}</span> }, { label: "Uniform item", render: (r) => <span>{r.item_name} <span className="font-mono text-xs text-muted-foreground">{r.sku}</span></span> },
              { label: "Classes", render: (r) => r.classes_text || r.class_range || "All classes" }, { label: "Worn by", render: (r) => uniformGenderText(r) }, { label: "Sets", align: "right", render: (r) => r.sets_per_student ?? 1 }, { label: "Buy it", align: "right", render: (r) => `${r.buy_pct ?? 100} of 100` }, { label: "Season", render: (r) => uniformSeasonText(r) },
              { label: "Sizes", render: (r) => <span className="text-xs">{r.sizes ?? "—"}</span> },
              ...(manage ? [{ label: "", render: (r: SchoolItem) => r.is_active === false ? null : <span className="flex justify-end gap-1"><Button size="sm" variant="outline" aria-label={`Edit ${r.item_name}`} onClick={() => setLinkFor({ school_id: r.school_id, item: r })}><Pencil className="h-4 w-4" /></Button><Button size="sm" variant="outline" onClick={async () => {
                if (!(await confirmAction({ title: `Unlink ${r.item_name} from ${r.school_name}?`, body: "The item stays; it is no longer listed as this school's uniform.", confirmLabel: "Unlink", destructive: true }))) return;
                await api.delete(`/school-items/${r.id}`); void items.reload();
              }} aria-label="Unlink"><Trash2 className="h-4 w-4" /></Button></span> }] : []),
            ]} />
          </div>
        )}
        {tab === "groups" && (
          <div data-list-card="" className="space-y-3 rounded-xl border bg-card p-4 shadow-sm">
            <p className="text-sm text-muted-foreground">One school with several branches: each branch is a school here, and its group totals them in reports and can share packages.</p>
            <MiniTable rows={groups.data ?? []} empty="No school groups yet" columns={[
              { label: "Group", render: (g) => <span><strong>{g.name}</strong> <span className="font-mono text-xs text-muted-foreground">{g.code}</span></span> },
              { label: "Branches", render: (g) => <span>{g.branch_count}<span className="block text-xs text-muted-foreground">{g.branches ?? "—"}</span></span> },
              { label: "Note", render: (g) => g.notes ?? "" }, { label: "", render: (g) => <StatusBadge value={g.is_active ? "active" : "inactive"} /> },
              ...(manage ? [{ label: "", render: (g: SchoolGroup) => <Button size="sm" variant="outline" onClick={async () => {
                const r = await api.get<SchoolRow[]>("/schools", { group_id: g.id, per_page: 200 });
                setGroupForm({ ...g, school_ids: (r.data ?? []).map((x) => x.id) });
              }}>Edit</Button> }] : []),
            ]} />
          </div>
        )}
        {tab === "sizes" && (
          <div data-list-card="" className="space-y-3 rounded-xl border bg-card p-4 shadow-sm">
            <div className="w-72"><SchoolSelect value={sizeSchool} onChange={setSizeSchool} placeholder="All schools (and generic charts)" /></div>
            <MiniTable rows={sizes.data ?? []} empty="No size chart rows" columns={sizeColumns(manage, async (id) => { await api.post(`/size-charts/${id}/retire`, {}); void sizes.reload(); })} />
          </div>
        )}
      </div>

      {linkFor && <LinkItemDialog init={linkFor} onClose={() => setLinkFor(null)} onDone={() => { void items.reload(); list.reload(); }} />}
      {sizeFor && <SizeDialog init={sizeFor} onClose={() => setSizeFor(null)} onDone={() => { void sizes.reload(); list.reload(); }} />}
      {fieldsOpen && <FieldsDialog onClose={() => setFieldsOpen(false)} />}
      {groupForm && <GroupForm form={groupForm} onClose={() => setGroupForm(null)} onDone={() => { setGroupForm(null); void groups.reload(); list.reload(); }} />}
    </Screen>
  );
}

function seasonNow(): string {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

function sizeColumns(manage: boolean, retire: (id: number) => void) {
  return [
    { label: "School / client", render: (r: SizeRow) => r.school_name ?? r.client_name ?? "Generic" },
    { label: "Uniform", render: (r: SizeRow) => <span>{r.item_name}{(r.pattern_name || r.gender) && <span className="block text-xs text-muted-foreground">{[r.pattern_name && `Pattern ${r.pattern_name}`, r.gender === "boys" ? "Boys" : r.gender === "girls" ? "Girls" : null].filter(Boolean).join(" · ")}</span>}</span> },
    { label: "Size", render: (r: SizeRow) => <strong>{r.size_label}</strong> },
    { label: "Measurements", render: (r: SizeRow) => <span className="text-xs">{Object.entries(r.measurements ?? {}).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</span> },
    { label: "From", render: (r: SizeRow) => formatDate(r.effective_from) },
    ...(manage ? [{ label: "", render: (r: SizeRow) => <Button size="sm" variant="outline" onClick={async () => {
      // A retired size drops out of new measuring and orders (old orders keep their row): ask first, so a mis-click does not retire it.
      if (!(await confirmAction({ title: `Retire size ${r.size_label}?`, body: `${r.item_name} size ${r.size_label} stays on past orders but is no longer offered. A new row from a new date replaces it.`, confirmLabel: "Retire", destructive: true }))) return;
      retire(r.id);
    }}>Retire</Button> }] : []),
  ];
}

export function SchoolDrawer({
  id,
  onClose,
  manage,
  onEdit,
  onLink,
  onSize,
}: {
  id: number | null;
  onClose: () => void;
  manage?: boolean;
  onEdit?: (s: SchoolRow) => void;
  onLink?: (id: number) => void;
  onSize?: (id: number) => void;
}) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const canManage = manage ?? can("masters.manage");
  const [linkFor, setLinkFor] = useState<{ school_id: number | null; item?: SchoolItem } | null>(null);
  const [sizeFor, setSizeFor] = useState<{ school_id: number | null; item_id?: number | null } | null>(null);
  const { data, loading, error, reload } = useRecord<{ school: SchoolRow; items: SchoolItem[]; sizes: SizeRow[]; orders: { id: number; so_no: string; order_date: string; status: string; total: number }[] }>("/schools", id);
  const s = data?.school;
  const linkItem = () => s && (onLink ? onLink(s.id) : setLinkFor({ school_id: s.id }));
  const addSize = () => s && (onSize ? onSize(s.id) : setSizeFor({ school_id: s.id }));
  // Set-up comes in this order: the uniforms, then their sizes. Once both are there nothing is waiting.
  const todo: "items" | "sizes" | null = !data || !canManage || !s?.is_active ? null : !data.items.length ? "items" : !data.sizes.length ? "sizes" : null;
  const step: NextStep | null = todo === "items" ? { title: "Link this school's uniforms", detail: "Choose which garments its students wear, by class.", action: "link" }
    : todo === "sizes" ? { title: "Add the size chart", detail: "Only needed when this school's sizes measure differently from the common chart.", action: "size" } : null;
  const lastOrder = data?.orders[0];
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide icon={School} eyebrow={s ? "School" : undefined} title={s?.name ?? "School"} subtitle={s?.code}
      badge={s && <StatusBadge value={s.is_active ? "active" : "inactive"} />}
      facts={s ? [
        { icon: CalendarDays, label: "Season", value: s.season },
        ...(s.contact_person ? [{ icon: UserRound, label: "Contact person", value: s.contact_person }] : []),
        ...(s.phone ? [{ icon: Phone, label: "Phone", value: s.phone, href: `tel:${s.phone}` }] : []),
        ...(s.group_name ? [{ icon: UsersRound, label: "School group", value: s.group_name }] : []),
      ] : undefined}
      figures={s && data ? [
        { label: "Uniforms", value: data.items.length, sub: "linked to this school", icon: Shirt },
        { label: "Size chart", value: data.sizes.length, sub: data.sizes.length ? "sizes of its own" : "uses the common chart", icon: Ruler },
        { label: "Recent orders", value: data.orders.length, sub: data.orders.length >= 20 ? "the latest 20" : "in all", icon: ShoppingBag },
        { label: "Last order", value: lastOrder ? inr(lastOrder.total) : "—", sub: lastOrder ? `${lastOrder.so_no} · ${formatDate(lastOrder.order_date)}` : "no orders yet", icon: IndianRupee },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={todo === "items"
        ? <Button onClick={linkItem}><Link2 className="h-4 w-4" /> Link item</Button>
        : <Button onClick={addSize}><Ruler className="h-4 w-4" /> Add size</Button>} /> : undefined}
      side={s ? <Panel title="Details" icon={GraduationCap}><Facts cols={2} items={[["Billing contact", s.party_name], ["Address", s.address], ["Classes", s.class_groups]]} /></Panel> : undefined}
      actions={s && <>
        {can("schools.view") && <Button size="sm" variant="outline" onClick={() => navigate(`/schools?school=${s.id}`)}><ExternalLink className="h-4 w-4" /> Open School 360</Button>}
        {canManage && <>
        <Button size="sm" variant="outline" onClick={() => (onEdit ? onEdit(s) : navigate(generatePath("/schools/setup/:id/edit", { id: String(s.id) })))}><Pencil className="h-4 w-4" /> Edit</Button>
        {todo !== "items" && <Button size="sm" variant="outline" onClick={linkItem}><Link2 className="h-4 w-4" /> Link item</Button>}
        {todo !== "sizes" && <Button size="sm" variant="outline" onClick={addSize}><Ruler className="h-4 w-4" /> Add size</Button>}
        </>}
      </>}>
      {s && data && <>
        <DrawerSection title="Uniforms allowed">
          <MiniTable rows={data.items} empty="No uniforms linked" columns={[
            { label: "Item", render: (r) => r.item_name },
            { label: "Classes", render: (r) => r.classes_text || r.class_range || "All classes" },
            { label: "Worn by", render: (r) => uniformGenderText(r) },
            { label: "Sets", align: "right", render: (r) => r.sets_per_student ?? 1 },
            { label: "Buy it", align: "right", render: (r) => `${r.buy_pct ?? 100} of 100` },
            { label: "Season", render: (r) => <span className="text-xs text-muted-foreground">{uniformSeasonText(r)}</span> },
            { label: "Sizes", render: (r) => r.sizes ?? "—" },
            ...(canManage ? [{ label: "", render: (r: SchoolItem) => <span className="flex justify-end gap-1"><Button size="sm" variant="outline" aria-label={`Edit ${r.item_name}`} onClick={() => setLinkFor({ school_id: r.school_id, item: r })}><Pencil className="h-4 w-4" /></Button><Button size="sm" variant="outline" aria-label={`Unlink ${r.item_name}`} onClick={async () => {
              if (!(await confirmAction({ title: `Unlink ${r.item_name} from ${s.name}?`, body: "The item stays; it is no longer listed as this school's uniform.", confirmLabel: "Unlink", destructive: true }))) return;
              await api.delete(`/school-items/${r.id}`); void reload();
            }}><Trash2 className="h-4 w-4" /></Button></span> }] : []),
          ]} />
        </DrawerSection>
        <DrawerSection title="Size chart (current)">
          <MiniTable rows={data.sizes} empty="No school-specific sizes" columns={sizeColumns(canManage, async (rid) => { await api.post(`/size-charts/${rid}/retire`, {}); void reload(); })} />
        </DrawerSection>
        <DrawerSection title="Recent orders">
          <MiniTable rows={data.orders} empty="No orders yet" columns={[{ label: "Order", render: (r) => <button type="button" className="cursor-pointer font-medium text-primary hover:underline" onClick={() => navigate(`/sales/orders/${r.id}`)}>{r.so_no}</button> }, { label: "Date", render: (r) => formatDate(r.order_date) }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> }, { label: "Value", align: "right", render: (r) => inr(r.total) }]} />
        </DrawerSection>
        <Checks items={["Same size label may measure differently at different schools.", "Keep historic seasons unchanged on past orders — a change is a new row from a new date.", "The school's billing contact is a customer record (Sales → Customers)."]} />
      </>}
      {linkFor && <LinkItemDialog init={linkFor} onClose={() => setLinkFor(null)} onDone={() => { void reload(); }} />}
      {sizeFor && <SizeDialog init={sizeFor} onClose={() => setSizeFor(null)} onDone={() => { void reload(); }} />}
    </RecordDrawer>
  );
}

function GroupForm({ form, onClose, onDone }: { form: Record<string, any>; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(form);
  const { schools } = useReference();
  const ids: number[] = f.school_ids ?? [];
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Edit ${form.name}` : "New school group"} submitLabel="Save group" disabled={!f.name?.trim()}
      description="Each branch stays its own school (its own students, prices and stockroom); the group joins them for totals and shared packages."
      onSubmit={async () => {
        const body = { code: f.code || null, name: f.name, notes: f.notes || null, is_active: !!f.is_active, school_ids: ids, version: f.version };
        const r = f.id ? await api.put(`/school-groups/${f.id}`, body) : await api.post("/school-groups", body);
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Group name" required className="col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Green Park" /></Field>
        <Field label="Code"><Input className="max-w-[10rem]" value={f.code ?? ""} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="GREENPARK" /></Field>
      </div>
      <Field label="Branches">
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">{schools.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm"><Checkbox checked={ids.includes(s.id)} onCheckedChange={(v) => setF({ ...f, school_ids: v ? [...ids, s.id] : ids.filter((x) => x !== s.id) })} /> {s.name}</label>
        ))}</div>
      </Field>
      <Field label="Note"><Input value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <SwitchRow label="Active" checked={!!f.is_active} onChange={(v) => setF({ ...f, is_active: v })} />
    </FormDialog>
  );
}

/** A new school, as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const blankSchool = (name = ""): Record<string, any> => ({ name, code: "", season: seasonNow(), contact_person: "", phone: "", address: "", party_id: null, is_active: true });

/** Convert a fetched school row into the initial state for SchoolForm. */
// eslint-disable-next-line react-refresh/only-export-components
export const schoolToForm = (s: SchoolRow): Record<string, any> => ({ ...s });

/** MD-02 school form — the school list's New / Edit, and "+ New school" in a school picker (same fields). onDone gets the saved id. */
export function SchoolForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id?: number) => void }) {
  const { refresh } = useReference();
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const groups = useFetch<SchoolGroup[]>("/school-groups");
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.name}` : "New school"} submitLabel={form.id ? "Save school" : "Create school"}
      onSubmit={async () => { const r = form.id ? await api.put(`/schools/${form.id}`, form) : await api.post<{ id?: number }>("/schools", form); onDone((r.data as { id?: number } | null)?.id ?? form.id); await refresh(); return r; }}>
      <FieldGroup title="School" icon={School}>
        <Field label="School name" required className="sm:col-span-2"><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="School code" hint="Left blank, one is made (SCH001)"><Input className="max-w-[10rem]" value={form.code ?? ""} onChange={(e) => set("code", e.target.value.toUpperCase())} /></Field>
        <Field label="Season / year" required><Input className="max-w-[10rem]" value={form.season} onChange={(e) => set("season", e.target.value)} placeholder="2026-27" /></Field>
      </FieldGroup>
      <FieldGroup title="Contact and billing" icon={UserRound}>
        <Field label="Contact person"><Input value={form.contact_person ?? ""} onChange={(e) => set("contact_person", e.target.value)} /></Field>
        <Field label="Phone"><PhoneInput value={form.phone ?? ""} onChange={(v) => set("phone", v)} /></Field>
        <Field label="Billing contact" hint="The customer who gets the bills. Left empty, one is made for the school" className="sm:col-span-2">
          <PartyPicker value={form.party_id} onChange={(p) => set("party_id", p?.id ?? null)} role="customers" selectedLabel={form.party_name} />
        </Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} value={form.address ?? ""} onChange={(e) => set("address", e.target.value)} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={[groups.data?.find((g) => g.id === form.group_id)?.name ?? (form.group_id ? form.group_name : null), !form.is_active && "Inactive"].filter(Boolean).join(" · ") || undefined}>
        <Field label="School group" hint="A branch of a school with several branches" className="sm:col-span-2">
          <NativeSelect value={form.group_id ?? ""} onChange={(v) => set("group_id", v ? Number(v) : null)} placeholder="Not in a group" options={(groups.data ?? []).map((g) => ({ value: g.id, label: g.name }))} />
        </Field>
        <div className="sm:col-span-2"><SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} /></div>
      </FieldGroup>
    </FormDialog>
  );
}

export function LinkItemDialog({ init, onClose, onDone }: { init: { school_id: number | null; item?: SchoolItem }; onClose: () => void; onDone: () => void }) {
  const [schoolId, setSchoolId] = useState<number | null>(init.school_id);
  const old = init.item;
  const [itemId, setItemId] = useState<number | null>(old?.item_id ?? null);
  const [itemWearer, setItemWearer] = useState<string | null>(null);
  const [classes, setClasses] = useState<string[]>(old?.classes ?? []);
  const [gender, setGender] = useState<UniformGender>(old?.gender ?? "both");
  const [sets, setSets] = useState(String(old?.sets_per_student ?? 1));
  const [buyPct, setBuyPct] = useState(String(old?.buy_pct ?? 100));
  const [season, setSeason] = useState(old?.season ?? "");
  const [lastSeason, setLastSeason] = useState(old?.last_season ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const genderPolicy = useMemo(() => uniformGenderChoices(itemWearer), [itemWearer]);

  useEffect(() => {
    if (!itemId) {
      setItemWearer(null);
      return;
    }
    let alive = true;
    api
      .get<{ item?: { wearer?: string | null } }>(`/items/${itemId}`)
      .then((res) => {
        if (!alive) return;
        const w = res.data?.item?.wearer ?? null;
        setItemWearer(w);
        const policy = uniformGenderChoices(w);
        if (!old || policy.forced) setGender(policy.defaultGender);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [itemId, old]);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={old ? `Edit ${old.item_name}` : "Link a uniform to a school"}
      submitLabel={old ? "Save uniform" : "Link item"}
      size="lg"
      onFieldErrors={setErrors}
      onSubmit={async () => {
        const body = {
          classes,
          gender,
          sets_per_student: sets === "" ? 1 : Number(sets),
          buy_pct: buyPct === "" ? 100 : Number(buyPct),
          season: season.trim() || null,
          last_season: lastSeason.trim() || null,
        };
        const r = old ? await api.put(`/school-items/${old.id}`, body) : await api.post("/school-items", { school_id: schoolId, item_id: itemId, ...body });
        onDone();
        return r;
      }}
    >
      {!old && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="School" required error={errors.school_id}>
          <SchoolSelect value={schoolId} onChange={setSchoolId} placeholder="Choose school…" />
        </Field>
        <Field label="Uniform item" required error={errors.item_id}>
          <ItemPicker value={itemId} onChange={(i) => setItemId(i?.id ?? null)} types={["garment", "cut_kit", "accessory"]} />
        </Field>
      </div>}
      <Field label="Classes" hint="Pick the classes that wear this garment (empty = all classes)" error={errors.classes}>
        <ChoiceChips multiple value={classes} onChange={(v) => setClasses(v as string[])} options={UNIFORM_CLASSES} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Worn by" error={errors.gender}>
          <SegmentedControl size="sm" ariaLabel="Worn by" value={gender} onChange={setGender} options={genderPolicy.options} />
        </Field>
        <Field label="Sets per student" error={errors.sets_per_student}>
          <NumberStepper allowDecimal step={0.5} min={0} max={20} uom="sets" value={sets} onChange={setSets} />
        </Field>
        <Field label="Used from season" hint="Empty = always" error={errors.season}>
          <Input className="max-w-[10rem]" value={season} onChange={(e) => setSeason(e.target.value)} placeholder="Always" />
        </Field>
        <Field label="Students out of 100 who buy it" error={errors.buy_pct}>
          <NumberStepper step={5} min={0} max={100} uom="of 100" value={buyPct} onChange={setBuyPct} />
        </Field>
        <Field label="Last season worn" hint="Empty = no end" error={errors.last_season}>
          <Input className="max-w-[10rem]" value={lastSeason} onChange={(e) => setLastSeason(e.target.value)} placeholder="2027-28" />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Use less than 100 when some families buy the cut cloth instead, girls choose a skirt or a chudidar, a T-shirt is for one house colour, or old students still have last year's.</p>
    </FormDialog>
  );
}

/** The garment's own measurement fields (a shirt and trousers differ), from its category; '*' for any other garment. */
function fieldsOf(set: FieldSet | null, category: string | null | undefined) {
  const g = (category ?? "").toLowerCase();
  return set?.garments.find((x) => x.garment === g)?.fields ?? set?.garments.find((x) => x.garment === "*")?.fields ?? [];
}

function SizeDialog({ init, onClose, onDone }: { init: { school_id: number | null }; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<{ for: "school" | "client"; school_id: number | null; party_id: number | null; item_id: number | null; category: string | null; pattern_id: number | null; gender: "" | "boys" | "girls"; size_label: string; effective_from: string; values: Record<string, string> }>(
    { for: "school", school_id: init.school_id, party_id: null, item_id: null, category: null, pattern_id: null, gender: "", size_label: "", effective_from: todayIso(), values: {} });
  const fieldSet = useFetch<FieldSet>("/measurement-fields");
  const patterns = useFetch<{ id: number; name: string }[]>(f.item_id ? "/patterns" : null, { item_id: f.item_id, per_page: 100, ...(f.for === "school" && f.school_id ? { school_id: f.school_id } : {}) }); // only this school's patterns (and the generic ones)
  const fields = fieldsOf(fieldSet.data, f.category);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add size" submitLabel="Save size" size="lg" disabled={!f.item_id || !f.size_label.trim() || !Object.values(f.values).some((v) => v !== "")}
      description="A new measurement for the same chart row replaces the current one from its date; the old row is kept for past orders. A pattern's chart is for the classes its class groups name."
      onSubmit={async () => {
        const r = await api.post("/size-charts", { school_id: f.for === "school" ? f.school_id || null : null, party_id: f.for === "client" ? f.party_id : null, item_id: f.item_id, pattern_id: f.pattern_id, gender: f.gender || null,
          size_label: f.size_label, effective_from: f.effective_from, measurements: Object.fromEntries(Object.entries(f.values).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])) });
        onDone();
        return r;
      }}>
      <SegmentedControl value={f.for} onChange={(v) => setF({ ...f, for: v })} options={[{ value: "school", label: "School / generic" }, { value: "client", label: "Corporate client" }]} />
      <div className="grid grid-cols-2 gap-3">
        {f.for === "school" ? <Field label="School"><SchoolSelect value={f.school_id} onChange={(v) => setF({ ...f, school_id: v, pattern_id: null })} placeholder="Generic (all schools)" /></Field>
          : <Field label="Client" required><PartyPicker role="institution" value={f.party_id} onChange={(p) => setF({ ...f, party_id: p?.id ?? null })} placeholder="Search client…" /></Field>}
        <Field label="Garment" required><ItemPicker value={f.item_id} schoolId={f.for === "school" ? f.school_id : null} onChange={(i) => setF({ ...f, item_id: i?.id ?? null, category: i?.category ?? null, pattern_id: null, values: {} })} types={["garment"]} /></Field>
        <Field label="Pattern" hint="Its class groups give the classes"><NativeSelect value={f.pattern_id ?? ""} disabled={!f.item_id} onChange={(v) => setF({ ...f, pattern_id: v ? Number(v) : null })} placeholder={f.item_id ? "Any pattern" : "Choose a garment first"} options={(patterns.data ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
        <Field label="Boys / girls"><SegmentedControl value={f.gender} onChange={(g) => setF({ ...f, gender: g })} options={[{ value: "", label: "Both" }, { value: "boys", label: "Boys" }, { value: "girls", label: "Girls" }]} /></Field>
        <Field label="Size label" required><Input className="max-w-[10rem]" value={f.size_label} onChange={(e) => setF({ ...f, size_label: e.target.value })} placeholder="28" /></Field>
        <Field label="Effective from" required><DateInput value={f.effective_from} onChange={(v) => setF({ ...f, effective_from: v })} presets={["today"]} /></Field>
      </div>
      {f.item_id && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {fields.map((x) => <Field key={x.code} label={x.label}><Input className="max-w-[8rem] tabular-nums" inputMode="decimal" value={f.values[x.code] ?? ""} onChange={(e) => setF({ ...f, values: { ...f.values, [x.code]: e.target.value } })} /></Field>)}
        </div>
      )}
    </FormDialog>
  );
}

/** The measurements each garment takes, set once: what the size chart and the measurement form ask for. */
function FieldsDialog({ onClose }: { onClose: () => void }) {
  const { data, reload } = useFetch<FieldSet>("/measurement-fields");
  const garments = [...new Set([...(data?.garments ?? []).map((g) => g.garment), ...(data?.categories ?? [])])];
  const [garment, setGarment] = useState("*");
  const [labels, setLabels] = useState<string[] | null>(null);
  const current = labels ?? (data?.garments.find((g) => g.garment === garment)?.fields.map((x) => x.label) ?? [""]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Measurements per garment" size="md" submitLabel="Save list" disabled={!current.some((l) => l.trim())}
      description="A shirt takes chest, shoulder and sleeve; trousers take waist, hip and inseam. A garment with no list of its own uses “Other garments”."
      onSubmit={async () => { const r = await api.put("/measurement-fields", { garment, fields: current.filter((l) => l.trim()).map((label) => ({ label: label.trim() })) }); setLabels(null); void reload(); return r; }}>
      <Field label="Garment (item category)"><NativeSelect value={garment} onChange={(v) => { setGarment(v || "*"); setLabels(null); }} options={garments.map((g) => ({ value: g, label: g === "*" ? "Other garments" : g }))} /></Field>
      <div className="space-y-1.5">
        {current.map((l, i) => (
          <div key={i} className="flex gap-2"><Input value={l} aria-label={`Measurement ${i + 1}`} onChange={(e) => setLabels(current.map((x, j) => (j === i ? e.target.value : x)))} />
            <Button type="button" size="icon" variant="outline" aria-label="Remove" onClick={() => setLabels(current.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button></div>
        ))}
        <Button type="button" size="sm" variant="outline" onClick={() => setLabels([...current, ""])}><Plus className="h-4 w-4" /> Add a measurement</Button>
      </div>
    </FormDialog>
  );
}
