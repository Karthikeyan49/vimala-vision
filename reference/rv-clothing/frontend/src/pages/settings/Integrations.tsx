import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Copy, Globe, KeyRound, Link2, ListOrdered, MonitorSmartphone, Plug, Printer, RotateCw, Save, Settings2, ShieldCheck, Trash2, Users, Zap } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Panel } from "@/components/erp/Panel";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, MiniTable } from "@/components/erp/RecordDrawer";
import { LocationSelect, VariantPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { ChoiceChips, CodeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow, TimeInput } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { API_BASE_URL } from "@/lib/api/session";
import { formatDateTime, humanise } from "@/lib/format";
import { GST_STATE_OPTIONS } from "@/lib/gst";
import { posStore } from "@/lib/pos/store";
import { versionOf } from "@/lib/editVersion";
import { encodeCostCode } from "@/lib/barcode/labels";

const INTEGRATIONS_ROUTE = "/settings/integrations";

export interface Connector { id: number; store_id: string; name: string; connector_type: string; api_secret_hint: string; order_id_field: string; fulfil_location_id: number; location_name: string; price_stock_sync: boolean; is_active: boolean; last_sync_at: string | null; pending: number; failures: number; mappings: number; webhook_url: string }
export interface Device { id: number; device_code: string; name: string; location_id: number; location_name: string; receipt_prefix: string; printer_type: string; printer_name: string | null; offline_policy: string; last_sync_at: string | null; last_receipt_no: string | null; is_active: boolean; cashiers: string | null; cashier_ids: number[]; failures: number; bills_today: number }

export function newConnector(): Record<string, any> {
  return { store_id: "", name: "", connector_type: "custom", order_id_field: "id", fulfil_location_id: null, price_stock_sync: false, is_active: true };
}

export function connectorToForm(c: Connector): Record<string, any> {
  return { ...c };
}

export function newDevice(): Record<string, any> {
  return { device_code: "", name: "", location_id: null, receipt_prefix: "", printer_type: "browser", printer_name: "", offline_policy: "allow_review", is_active: true, cashier_ids: [] };
}

export function deviceToForm(d: Device): Record<string, any> {
  return { ...d, printer_name: d.printer_name ?? "", cashier_ids: d.cashier_ids ?? [] };
}

interface Issue { id: number; source: string; ref_type: string; ref_id: number; ref_no: string | null; issue_type: string; location_name: string | null; details: string; status: string; resolution: string | null; resolved_by_name: string | null; created_at: string }
interface Event { id: number; connector_name: string; external_event_id: string; event_type: string; external_order_id: string | null; status: string; error: string | null; attempts: number; so_no: string | null; created_at: string; processed_at: string | null }
interface SettingRow { key: string; type: string; label: string; value: string | null; group?: string }

/** ST-02 Website Sync & POS Devices — website order intake and store / stall POS connectivity in one operations page. */
export default function Integrations() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const first = can("integrations.manage") ? "website" : can("sync.resolve") ? "errors" : "rules";
  const tab = params.get("tab") ?? first;
  const setTab = (t: string) => { const p = new URLSearchParams(params); p.set("tab", t); p.delete("page"); setParams(p, { replace: true }); };
  const [secret, setSecret] = useState<{ secret: string; webhook_url?: string } | null>(null);

  useEffect(() => {
    const incoming = (location.state as { secret?: { secret: string; webhook_url?: string } } | null)?.secret;
    if (!incoming) return;
    setSecret(incoming);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.pathname, location.search, location.state, navigate]);

  const tabs = [
    ...(can("integrations.manage") ? [{ value: "website", label: "Website" }, { value: "devices", label: "POS devices" }] : []),
    ...(can(["integrations.manage", "sync.resolve"]) ? [{ value: "errors", label: "Sync errors" }, { value: "audit", label: "Website events" }] : []),
    ...(can("settings.manage") ? [{ value: "rules", label: "Business rules" }] : []),
  ];
  return (
    <Screen code="ST-02" title="Website Sync & POS Devices" subtitle="Website orders, counter devices and business rules" description="Connect your website so its orders come in here, add the counter devices, and look at anything that did not sync."
      actions={<>
        {tab === "website" && can("integrations.manage") && <Button onClick={() => navigate("/settings/integrations/channels/new")}><Plug className="h-4 w-4" /> Connect website</Button>}
        {tab === "devices" && can("integrations.manage") && <Button onClick={() => navigate("/settings/integrations/devices/new")}><MonitorSmartphone className="h-4 w-4" /> Add POS device</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Sections" value={tab} onValueChange={setTab} tabs={tabs} />
        {tab === "website" && <Website onEdit={can("integrations.manage") ? (c) => navigate(`${INTEGRATIONS_ROUTE}/channels/${c.id}/edit`) : undefined} onSecret={setSecret} />}
        {tab === "devices" && <Devices onEdit={can("integrations.manage") ? (d) => navigate(`${INTEGRATIONS_ROUTE}/devices/${d.id}/edit`) : undefined} />}
        {tab === "errors" && <SyncErrors />}
        {tab === "audit" && <Events />}
        {tab === "rules" && <BusinessRules />}
      </div>
      <Checks items={["A secret is shown once and never again.", "An order that the website sends twice is added only once.", "Problems from devices that worked offline are listed under Sync errors."]} />
      {secret && <SecretDialog secret={secret} onClose={() => setSecret(null)} />}
    </Screen>
  );
}

function Website({ onEdit, onSecret }: { onEdit?: (c: Connector) => void; onSecret: (s: { secret: string; webhook_url?: string }) => void }) {
  const { data, reload } = useFetch<Connector[]>("/integrations/website");
  const [mapFor, setMapFor] = useState<Connector | null>(null);
  const rotate = async (c: Connector) => {
    if (!(await confirmAction({ title: `Make a new secret for ${c.name}?`, body: "The website must be updated with it, or its orders will be refused.", confirmLabel: "Make new secret", destructive: true }))) return;
    try { const r = await api.post<{ secret: string }>(`/integrations/website/${c.id}/rotate`, {}); onSecret({ secret: r.data.secret, webhook_url: c.webhook_url }); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="space-y-5">
      <Panel title="Connected websites" icon={Globe}>
      <MiniTable rows={data ?? []} empty="No website connected yet" columns={[
        { label: "Website", render: (c) => <span><strong>{c.name}</strong><span className="block text-xs text-muted-foreground">{c.store_id} · {humanise(c.connector_type)}</span></span> },
        { label: "Send orders from", render: (c) => c.location_name }, { label: "Last sync", render: (c) => formatDateTime(c.last_sync_at) },
        { label: "Waiting", align: "right", render: (c) => c.pending }, { label: "Failed", align: "right", render: (c) => (c.failures ? <span className="font-semibold text-destructive">{c.failures}</span> : 0) },
        { label: "Secret", render: (c) => <span className="font-mono text-xs">••••{c.api_secret_hint}</span> },
        { label: "Status", render: (c) => <StatusBadge value={c.is_active ? "active" : "inactive"} /> },
        { label: "", render: (c) => <span className="flex gap-1">
          {onEdit && <Button size="sm" variant="outline" onClick={() => onEdit(c)}>Edit</Button>}
          <Button size="sm" variant="outline" onClick={() => setMapFor(c)}><Link2 className="h-4 w-4" /> SKUs ({c.mappings})</Button>
          <Button size="sm" variant="outline" onClick={() => rotate(c)} aria-label="Make a new secret" title="Make a new secret"><KeyRound className="h-4 w-4" /></Button>
        </span> },
      ]} />
      </Panel>
      <Panel title="How the website sends orders" subtitle="For the person who looks after your website" icon={Plug}>
        <div className="text-xs text-muted-foreground">
        <p>POST <span className="font-mono">{API_BASE_URL}/webhooks/website/&lt;store id&gt;</span> with header <span className="font-mono">X-Webhook-Secret</span> and JSON <span className="font-mono">{"{ event_id, type: order.created | order.cancelled, order: { id, customer, lines: [{ sku | variant_id, qty, price, customization }] } }"}</span>. Each <span className="font-mono">event_id</span> and order id is applied once; repeats answer "duplicate".</p>
        <p className="mt-1">Stock for the storefront (when price / stock sync is on): GET <span className="font-mono">…/webhooks/website/&lt;store id&gt;/stock</span> with the same header.</p>
        </div>
      </Panel>
      {mapFor && <MappingDialog c={mapFor} onClose={() => { setMapFor(null); void reload(); }} />}
    </div>
  );
}

export function ConnectorForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (secret?: { secret: string; webhook_url?: string }) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.name}` : "Connect website"} submitLabel={form.id ? "Save" : "Connect"}
      description={form.id ? undefined : "The secret for the website is made for you and shown once after you connect."}
      onSubmit={async () => {
        if (form.id) { const r = await api.put(`/integrations/website/${form.id}`, form); onDone(); return r; }
        const r = await api.post<{ secret: string; webhook_url: string }>("/integrations/website", form);
        onDone({ secret: r.data.secret, webhook_url: r.data.webhook_url });
        return r;
      }}>
      <FieldGroup title="Website" icon={Globe}>
        <Field label="Store ID" required><Input value={form.store_id} onChange={(e) => set("store_id", e.target.value)} placeholder="e.g. medwear" /></Field>
        <Field label="Name" required><Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Medical uniform website" /></Field>
        <Field label="Kind of website" required className="sm:col-span-2">
          <SegmentedControl
            size="sm"
            value={form.connector_type}
            onChange={(v) => set("connector_type", v)}
            options={[
              { value: "woocommerce", label: "WooCommerce" },
              { value: "shopify", label: "Shopify" },
              { value: "custom", label: "Other website" },
            ]}
          />
        </Field>
        <Field label="Order number field" required hint="The name the website uses for its order number"><Input value={form.order_id_field} onChange={(e) => set("order_id_field", e.target.value)} placeholder="e.g. id" /></Field>
        <Field label="Send orders from" required hint="Stock is kept aside at this location"><LocationSelect value={form.fulfil_location_id} onChange={(v) => set("fulfil_location_id", v)} types={["warehouse", "shop"]} /></Field>
        <SwitchRow label="Send prices and stock to the website" checked={!!form.price_stock_sync} onChange={(v) => set("price_stock_sync", v)} />
        <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
    </FormDialog>
  );
}

function SecretDialog({ secret, onClose }: { secret: { secret: string; webhook_url?: string }; onClose: () => void }) {
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Copy the secret now" size="md" submitLabel="I have saved it" onSubmit={async () => ({ message: "Saved" })}
      description="It is shown only this once. Put it in the website's webhook settings. If you lose it, make a new one.">
      <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3">
        <code className="flex-1 break-all text-sm">{secret.secret}</code>
        <Button type="button" size="icon" variant="outline" onClick={() => { void navigator.clipboard?.writeText(secret.secret); toast.success("Copied"); }} aria-label="Copy secret"><Copy className="h-4 w-4" /></Button>
      </div>
      {secret.webhook_url && <p className="text-xs">Webhook URL: <code>{API_BASE_URL.replace(/\/api$/, "")}{secret.webhook_url}</code></p>}
    </FormDialog>
  );
}

function MappingDialog({ c, onClose }: { c: Connector; onClose: () => void }) {
  const { data, reload } = useFetch<{ id: number; external_variant_id: string; variant_id: number; variant_sku: string; item_name: string; size: string | null }[]>(`/integrations/website/${c.id}/mappings`);
  const [ext, setExt] = useState("");
  const [vid, setVid] = useState<number | null>(null);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Match items — ${c.name}`} size="lg" submitLabel="Add match"
      description="Only for items whose code on the website is different from the code here."
      onSubmit={async () => { await api.post(`/integrations/website/${c.id}/mappings`, { external_variant_id: ext, variant_id: vid }); setExt(""); setVid(null); void reload(); return { keepOpen: true, resetDirty: true }; }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code on the website" required><Input value={ext} onChange={(e) => setExt(e.target.value)} placeholder="e.g. WC-SHIRT-32" /></Field>
        <Field label="Item here" required><VariantPicker value={vid} onChange={(v) => setVid(v?.id ?? null)} /></Field>
      </div>
      <MiniTable rows={data ?? []} empty="No matches yet" columns={[{ label: "Code on the website", render: (m) => <span className="font-mono">{m.external_variant_id}</span> }, { label: "Item here", render: (m) => `${m.item_name}${m.size ? ` · ${m.size}` : ""} (${m.variant_sku})` },
        { label: "", render: (m) => <Button type="button" size="icon" variant="outline" aria-label={`Remove match ${m.external_variant_id}`} onClick={async () => {
          if (!(await confirmAction({ title: `Remove the match for ${m.external_variant_id}?`, body: "This website code will no longer point to an item here.", confirmLabel: "Remove", destructive: true }))) return;
          try { await api.delete(`/integrations/mappings/${m.id}`); toast.success("Match removed"); void reload(); } catch (e) { toast.error(errorMessage(e)); }
        }}><Trash2 className="h-4 w-4" /></Button> }]} />
    </FormDialog>
  );
}

function Devices({ onEdit }: { onEdit?: (d: Device) => void }) {
  const { data } = useFetch<Device[]>("/pos-devices");
  const thisDevice = posStore.device();
  return (
    <Panel title="Counter devices" icon={MonitorSmartphone}>
      <MiniTable rows={data ?? []} empty="No POS devices yet" columns={[
        { label: "Device", render: (d) => <span><strong>{d.name}</strong>{thisDevice?.id === d.id && <span className="ml-1 rounded bg-primary/10 px-1 text-xs text-primary">this browser</span>}<span className="block text-xs text-muted-foreground">{d.device_code} · receipts {d.receipt_prefix}-</span></span> },
        { label: "Location", render: (d) => d.location_name }, { label: "Last sync", render: (d) => formatDateTime(d.last_sync_at) },
        { label: "Bills today", align: "right", render: (d) => d.bills_today }, { label: "Failed", align: "right", render: (d) => (d.failures ? <span className="font-semibold text-destructive">{d.failures}</span> : 0) },
        { label: "Printer", render: (d) => <span>{humanise(d.printer_type)}{d.printer_name ? ` · ${d.printer_name}` : ""}<span className="block text-xs text-muted-foreground">{d.offline_policy === "block" ? "Offline: stops at the stock left" : "Offline: sells, then you check"}</span></span> },
        { label: "Status", render: (d) => <StatusBadge value={d.is_active ? "active" : "inactive"} /> },
        { label: "", render: (d) => <span className="flex gap-1">{onEdit && <Button size="sm" variant="outline" onClick={() => onEdit(d)}>Edit</Button>}
          <Button size="sm" variant="outline" onClick={() => { window.open("about:blank", "rv_receipt")?.document.write("<p style='font:14px monospace'>Printer test — RV Clothing</p><script>print()<\/script>"); }} aria-label="Test printer"><Printer className="h-4 w-4" /></Button></span> },
      ]} />
    </Panel>
  );
}

export function DeviceForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: () => void }) {
  const users = useFetch<{ user_id: number; name: string; role_label: string; pos_allowed: boolean }[]>("/users", { per_page: 200, status: "active" });
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.name}` : "Add POS device"} size="lg" submitLabel="Save device"
      onSubmit={async () => { const r = form.id ? await api.put(`/pos-devices/${form.id}`, form) : await api.post("/pos-devices", form); onDone(); return r; }}>
      <FieldGroup title="Device" icon={MonitorSmartphone}>
        <Field label="Device ID" required><Input className="max-w-[10rem]" value={form.device_code} onChange={(e) => set("device_code", e.target.value.toUpperCase())} placeholder="e.g. KRR-POS1" /></Field>
        <Field label="Name" required><Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Karur counter 1" /></Field>
        <Field label="Receipt prefix" required hint="Unique per device; cannot change after bills"><Input className="max-w-[10rem]" value={form.receipt_prefix} onChange={(e) => set("receipt_prefix", e.target.value.toUpperCase())} placeholder="e.g. KS1" maxLength={12} /></Field>
        <Field label="Assigned location" required><LocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} types={["shop", "stall"]} /></Field>
      </FieldGroup>
      <FieldGroup title="Printer and offline work" icon={Printer}>
        <Field label="Printer name or model" className="sm:col-span-2"><Input value={form.printer_name} onChange={(e) => set("printer_name", e.target.value)} placeholder="e.g. Star TSP100" /></Field>
        <Field label="Printer type" required className="sm:col-span-2">
          <SegmentedControl
            size="sm"
            value={form.printer_type}
            onChange={(v) => set("printer_type", v)}
            options={[
              { value: "browser", label: "Browser (A4 / any)" },
              { value: "thermal_80", label: "Thermal 80 mm" },
              { value: "thermal_58", label: "Thermal 58 mm" },
              { value: "bluetooth", label: "Bluetooth" },
              { value: "none", label: "No printer" },
            ]}
          />
        </Field>
        <Field label="When there is no internet" required className="sm:col-span-2">
          <SegmentedControl
            size="sm"
            value={form.offline_policy}
            onChange={(v) => set("offline_policy", v)}
            options={[
              { value: "allow_review", label: "Sell and check later", hint: "The counter may sell more than the stock it knows. A manager checks it later." },
              { value: "block", label: "Stop at the stock left", hint: "The counter cannot sell more than the stock it knows." },
            ]}
          />
        </Field>
      </FieldGroup>
      <FieldGroup title="Who may use it" icon={Users} cols={1}>
      <Field label="Cashiers" hint="Choose none to let every cashier at the location use it">
        <div className="max-h-40 overflow-y-auto pt-1">
          <ChoiceChips
            multiple
            value={form.cashier_ids.map(String)}
            onChange={(v) => set("cashier_ids", (v as string[]).map(Number))}
            options={(users.data ?? []).filter((u) => u.pos_allowed).map((u) => ({ value: String(u.user_id), label: u.name }))}
          />
        </div>
      </Field>
      <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
    </FormDialog>
  );
}

function SyncErrors() {
  const { can } = useAuth();
  const list = useServerList<Issue>(listFetcher("/sync-issues"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "source"], defaultFilters: { status: "open" } });
  const [resolve, setResolve] = useState<Issue | null>(null);
  const sources = [{ value: "pos", label: "POS" }, { value: "website", label: "Website" }, { value: "sales", label: "Sales order" }];
  const columns: Column<Issue>[] = [
    { key: "when", label: "When", sortKey: "date", render: (r) => formatDateTime(r.created_at) },
    { key: "source", label: "Source", render: (r) => <StatusBadge value={r.source === "pos" ? "shop" : r.source} label={sources.find((s) => s.value === r.source)?.label} /> },
    { key: "ref", label: "Record", render: (r) => {
      const ref = r.ref_no ?? `${r.ref_type} #${r.ref_id}`;
      return <span className="font-medium">{r.ref_type === "sales_order" && can("sales.view")
        ? <Link className="text-primary hover:underline" to={`/sales/orders/${r.ref_id}`}>{ref}</Link> : ref}
        <span className="block text-xs text-muted-foreground">{r.location_name}</span></span>;
    } },
    { key: "type", label: "Issue", render: (r) => <span className="font-medium">{humanise(r.issue_type)}</span> },
    { key: "details", label: "Details", render: (r) => <span>{r.details}{r.resolution && <span className="block text-xs text-success">✓ {r.resolution}{r.resolved_by_name ? ` — ${r.resolved_by_name}` : ""}</span>}</span> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return <>
    <ListShell list={list} columns={columns} itemLabel="issues" empty="Nothing to fix" rowLabel={(r) => r.ref_no ?? `${r.ref_type} #${r.ref_id}`}
      rowActions={(r) => r.status === "open" ? <DropdownMenuItem onSelect={() => setResolve(r)}><ShieldCheck className="h-4 w-4" /> Mark as fixed</DropdownMenuItem> : null}
      mainFilter={
        <FilterSelect icon={CheckCircle2} value={list.filters.status} onChange={(v) => list.setFilter("status", v === "all" ? "" : v)} allLabel="All statuses" options={[{ value: "open", label: "Open" }, { value: "resolved", label: "Fixed" }]} />}
      moreFilters={
        <FilterSelect icon={MonitorSmartphone} value={list.filters.source} onChange={(v) => list.setFilter("source", v === "all" ? "" : v)} allLabel="All sources" options={sources} />} />
    {resolve && <ReasonDialog title={`Mark as fixed — ${humanise(resolve.issue_type)}`} submit="Mark as fixed" destructive={false} label="How it was fixed" description={`${resolve.details}. The bill or order stays as it was. Correct the stock or money with an adjustment, return or payment, and write it here.`}
      onClose={() => setResolve(null)} onSubmit={async (resolution) => { const r = await api.post(`/sync-issues/${resolve.id}/resolve`, { resolution }); list.reload(); return r; }} />}
  </>;
}

function Events() {
  const list = useServerList<Event>(listFetcher("/integrations/events"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status"] });
  const retry = async (e: Event) => {
    try { const r = await api.post<{ status: string }>(`/integrations/events/${e.id}/retry`, {}); toast[r.data.status === "processed" ? "success" : "error"](r.message ?? "Done"); list.reload(); } catch (err) { toast.error(errorMessage(err)); }
  };
  const columns: Column<Event>[] = [
    { key: "when", label: "Received", sortKey: "date", render: (r) => formatDateTime(r.created_at) },
    { key: "c", label: "Website", render: (r) => r.connector_name },
    { key: "ev", label: "Event", render: (r) => <span>{r.event_type}<span className="block text-xs text-muted-foreground">{r.external_event_id}</span></span> },
    { key: "order", label: "Website order", render: (r) => <span>{r.external_order_id}{r.so_no ? <span className="block text-xs text-success">→ {r.so_no}</span> : null}</span> },
    { key: "attempts", label: "Tries", align: "right", render: (r) => r.attempts },
    { key: "status", label: "Status", render: (r) => <span><StatusBadge value={r.status} />{r.error && <span className="block max-w-xs text-xs text-destructive">{r.error}</span>}</span> },
  ];
  return <ListShell list={list} columns={columns} itemLabel="events" empty="No website events yet" rowLabel={(r) => r.external_event_id}
    rowActions={(r) => r.status === "failed" ? <DropdownMenuItem onSelect={() => void retry(r)}><RotateCw className="h-4 w-4" /> Try again</DropdownMenuItem> : null}
    mainFilter={<FilterSelect icon={Zap} value={list.filters.status} onChange={(v) => list.setFilter("status", v === "all" ? "" : v)} allLabel="All events" options={[{ value: "processed", label: "Imported" }, { value: "failed", label: "Failed" }, { value: "received", label: "Received" }]} />} />;
}

/** Which part of the business a non-profile rule setting belongs to, by its key. Profile keys live on Business Profile (ST-04). */
const PROFILE_KEY_RE = /^(business_|invoice_|print_|authorised_|fy_)/;
const RULE_GROUPS: [string, RegExp][] = [
  ["Purchase", /^(po_|grn_|purchase_|default_lead_days)/], ["Inventory", /^(count_|stock_|oversell|reorder|low_stock|default_low_stock_|adjustment_|transfer_|min_usable_|roll_end_|velocity_|cover_days|label_cost|stall_)/],
  ["Production", /^(overproduction_|job_card_|unit_extra_)/], ["Sales", /^(credit_|sales_|garment_gst_|quantity_price_|booking_|order_|reservation_|default_buffer_days|production_min_days)/], ["Counter (POS)", /^(pos_|allow_split|offline|voucher_|discount)/], ["Accounts", /^(expense_|tds_|gst_)/],
  ["People", /^(weekly_off|work_start|late_after|pf_|esi_|leave_|payroll_|field_location_)/],
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const isProfileKey = (s: SettingRow) => s.group === "profile" || PROFILE_KEY_RE.test(s.key);
const groupOf = (key: string) => RULE_GROUPS.find(([, re]) => re.test(key))?.[0] ?? "Other";

function RuleInput({ s, value, onChange, policies }: { s: SettingRow; value: string; onChange: (v: string) => void; policies: { value: string; label: string }[] }) {
  const t = s.type;
  if (t === "bool") return <div className="pt-1"><Switch checked={value === "1"} onCheckedChange={(v) => onChange(v ? "1" : "0")} /></div>;
  if (t === "policy") return policies.length <= 5 ? <SegmentedControl size="sm" value={value} onChange={onChange} options={policies} /> : <NativeSelect value={value} onChange={onChange} options={policies} />;
  if (t === "text") return <Textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} />;
  if (t === "money") return <MoneyInput value={value} onChange={onChange} />;
  if (t === "state") return <RecordCombobox value={value} onChange={onChange} searchPlaceholder="Search state…" options={GST_STATE_OPTIONS.map((o) => ({ value: String(o.value), label: o.label }))} />;
  if (t === "month") return <NativeSelect value={value} onChange={onChange} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />;
  if (t === "time") return <TimeInput value={value} onChange={onChange} />;
  if (t === "email") return <Input type="email" value={value} onChange={(e) => onChange(e.target.value)} />;
  if (t === "gstin") return <CodeInput length={15} kind="gstin" value={value} onChange={onChange} />;
  if (t === "pan" || t === "ifsc") return <CodeInput length={t === "pan" ? 10 : 11} value={value} onChange={onChange} />;
  if (t === "cost_code") {
    const clean = value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 10);
    const sample = encodeCostCode(450, clean);
    return (
      <div className="space-y-1">
        <CodeInput length={10} value={clean} onChange={(v) => onChange(v.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 10))} placeholder="ABCDEFGHIJ" />
        <p className="text-xs text-muted-foreground">
          {sample ? (
            <>Preview: <strong className="font-mono text-foreground">₹450 → {sample}</strong></>
          ) : clean.length > 0 ? (
            <span className="text-warning">Enter 10 different letters A–Z (for digits 0–9), or leave empty to turn off.</span>
          ) : (
            "10 unique letters for digits 0–9 (e.g. ABCDEFGHIJ → ₹450 = EFA). Empty = off."
          )}
        </p>
      </div>
    );
  }
  if (t === "file") return <p className="pt-2 text-xs text-muted-foreground">Set in <Link className="text-primary hover:underline" to="/settings/business">Business Profile</Link></p>;
  if (t.startsWith("enum:")) {
    const opts = t.slice(5).split("|").map((o) => ({ value: o, label: o.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) }));
    return opts.length <= 5 ? <SegmentedControl size="sm" value={value} onChange={(v: string) => onChange(v)} options={opts} /> : <NativeSelect value={value} onChange={onChange} options={opts} />;
  }
  if (t === "pct") return <PercentInput value={value} onChange={onChange} />;
  if (t === "days") return <NumberStepper uom="d" min={0} value={value} onChange={onChange} />;
  if (t === "minutes") return <NumberStepper uom="min" min={0} value={value} onChange={onChange} />;
  if (t === "devices") return <NumberStepper uom="" min={1} value={value} onChange={onChange} />;
  if (t === "qty") {
    return s.key.endsWith("_m")
      ? <NumberStepper uom="m" min={0} step={0.1} value={value} onChange={onChange} />
      : s.key.endsWith("_pcs")
        ? <NumberStepper uom="pc" min={0} value={value} onChange={onChange} />
        : <NumberStepper allowDecimal min={0} value={value} onChange={onChange} />;
  }
  return <Input value={value} onChange={(e) => onChange(e.target.value)} />;
}

interface Seq { doc_type: string; prefix: string; next_value: number; padding: number; uses_fy?: boolean; fy?: string | null; next_number?: string }

/** Work card is the word in the app; the server's code for it is wo or work_order. */
const docWord = (type: string): string => humanise(type.replace(/^wo_/, "work_card_").replace(/^work_order/, "work_card"));

function BusinessRules() {
  const { refresh } = useReference();
  const { data, reload } = useFetch<{ settings: SettingRow[]; versions: Record<string, number>; oversell_policies: { value: string; label: string }[]; sequences: Seq[]; financial_year?: { start_month: number; label: string } }>("/settings");
  const [vals, setVals] = useState<Record<string, string>>({});
  const [seqFor, setSeqFor] = useState<Seq | null>(null);
  const value = (s: SettingRow) => vals[s.key] ?? s.value ?? "";
  const save = async () => {
    try {
      const changed = Object.fromEntries(Object.entries(vals).filter(([k, v]) => v !== (data?.settings.find((s) => s.key === k)?.value ?? "")));
      if (!Object.keys(changed).length) { toast.info("Nothing changed"); return; }
      await api.put("/settings", { values: changed, versions: Object.fromEntries(Object.keys(changed).map((k) => [k, data?.versions[k] ?? 0])) });
      toast.success("Business rules saved");
      setVals({});
      void reload();
      void refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  };
  if (!data) return null;
  const fy = data.financial_year?.label ?? "";
  const groups = new Map<string, SettingRow[]>();
  const editableRules = data.settings.filter((s) => !isProfileKey(s));
  for (const s of editableRules) { const g = groupOf(s.key); groups.set(g, [...(groups.get(g) ?? []), s]); }
  const order = [...RULE_GROUPS.map(([g]) => g), "Other"].filter((g) => groups.has(g));
  const changedCount = Object.entries(vals).filter(([k, v]) => v !== (editableRules.find((s) => s.key === k)?.value ?? "")).length;
  const preview = (q: Seq) => `${q.prefix.replace(/\{FY\}/g, fy)}${String(q.next_value).padStart(q.padding, "0")}`;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-sm shadow-sm">
        <p className="text-muted-foreground">
          Business name, GSTIN, PAN, state, bank, UPI, logo, financial year and printing are on the <strong className="text-foreground">Business Profile</strong> page.
        </p>
        <Button size="sm" variant="outline" asChild><Link to="/settings/business">Open Business Profile</Link></Button>
      </div>
      {order.map((g) => (
        <Panel key={g} title={g} icon={g === "Other" ? Settings2 : undefined}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {groups.get(g)!.map((s) => <Field key={s.key} label={s.label} hint={s.key === "field_location_interval_minutes" ? "0 = off. Recommended 5 minutes. A web app cannot follow a phone that is locked or has the app closed." : s.key === "stall_damage_approval_pcs" ? "0 = every damaged piece needs approval; above this number the close needs approval" : undefined}><RuleInput s={s} value={value(s)} onChange={(v) => setVals({ ...vals, [s.key]: v })} policies={data.oversell_policies} /></Field>)}
          </div>
        </Panel>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-sm shadow-sm">
        <p className="text-muted-foreground">{changedCount ? `${changedCount} ${changedCount === 1 ? "rule" : "rules"} changed, not saved yet` : "Change a rule above, then save it here."}</p>
        <Button onClick={save} disabled={!changedCount}><Save className="h-4 w-4" /> Save business rules{changedCount ? ` (${changedCount})` : ""}</Button>
      </div>
      <Panel title="Document numbers" icon={ListOrdered}>
        <MiniTable rows={data.sequences} columns={[{ label: "Document", render: (s) => docWord(s.doc_type) }, { label: "Prefix", render: (s) => <span className="font-mono">{s.prefix}</span> },
          { label: "Next number", render: (s) => <span className="font-mono">{s.next_number ?? preview(s)}{s.uses_fy && <span className="ml-1 font-sans text-xs text-muted-foreground">restarts each financial year</span>}</span> },
          { label: "", render: (s) => <Button size="sm" variant="outline" onClick={() => setSeqFor({ ...s })}>Change</Button> }]} />
        <p className="mt-1 text-xs text-muted-foreground">Put <code className="rounded bg-muted px-1">{"{FY}"}</code> in a prefix for the financial year ({fy || "e.g. 26-27"}): <span className="font-mono">INV/{"{FY}"}/</span> gives <span className="font-mono">INV/{fy || "26-27"}/00001</span>, and the count starts again at 1 every new year.</p>
      </Panel>
      {seqFor && (
        <FormDialog open onOpenChange={(o) => !o && setSeqFor(null)} title={`Numbers — ${docWord(seqFor.doc_type)}`} size="sm" submitLabel="Save"
          description="Within a year numbers only move forward, so an issued number is never reused."
          onSubmit={async () => { const r = await api.put(`/settings/sequences/${seqFor.doc_type}`, { prefix: seqFor.prefix, next_value: seqFor.next_value, version: versionOf(seqFor) }); void reload(); return r; }}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Prefix" required hint="{FY} = the financial year"><Input className="max-w-[10rem] font-mono" value={seqFor.prefix} onChange={(e) => setSeqFor({ ...seqFor, prefix: e.target.value })} placeholder="e.g. INV/{FY}/" /></Field>
            <Field label="Next number" required><NumberStepper min={1} value={seqFor.next_value || ""} onChange={(v) => setSeqFor({ ...seqFor, next_value: Number(v) || 0 })} /></Field>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-sm">Next document: <strong className="font-mono">{preview(seqFor)}</strong></p>
        </FormDialog>
      )}
    </div>
  );
}
