import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowUpCircle, Banknote, FileText, Mail, MapPin, MessageCircle, Pencil, Phone, Plus, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { DetailTabs } from "@/components/DetailTabs";
import { NativeSelect } from "@/components/raymond/Field";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import { EXPORTS } from "@/lib/exportColumns";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { removeParty } from "@/components/party/removeParty";
import { PartyContacts } from "@/components/party/PartyContacts";
import { formatDate, inr } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { Pager, usePagedFetch, waLink } from "@/pages/purchase/shared";
import { statusLabel } from "@/lib/status";
import { StudentsPanel } from "./Students";
import { useSalesPageTitle } from "./useSalesPageTitle";

interface CustomerRow {
  id: number; code: string; name: string; mobile: string | null; city: string | null; gstin: string | null; is_active: boolean; is_institution: boolean; is_school: boolean;
  credit_limit: number | null; credit_days: number | null; outstanding: number; overdue: number; overdue_days: number; exposure: number; used_pct: number | null;
  last_order_date: string | null; sales_fy: number; open_orders: number; over_limit: boolean;
}
interface CreditCheck { level: "ok" | "warn" | "block"; mode: string; reasons: string[]; limit: number | null; exposure: number; available: number | null; overdue: number; overdue_days: number }
interface Profile {
  id: number; code: string; name: string; mobile: string | null; email: string | null; address: string | null; city: string | null; pin: string | null; contact_person: string | null;
  gstin: string | null; pan: string | null; gst_registration: string | null; shipping_address: string | null; credit_limit: number | null; credit_days: number | null; payment_terms: string | null;
  is_active: boolean; is_customer: boolean; is_school: boolean; is_institution: boolean; state_label: string; state_known: boolean; place_of_supply: string; notes: string | null; opening_balance: number | null;
}
interface Stats {
  outstanding: number; overdue: number; overdue_days: number; exposure: number; open_orders_value: number; unallocated_receipts: number; credit_notes: number; opening_balance: number;
  credit_limit: number | null; used_pct: number | null; available: number | null; fy_start: string; last_order_date: string | null; last_receipt_date: string | null;
  sales_fy: number; sales_lifetime: number; open_orders: number; held_orders: number; orders_fy: number; open_invoices: number;
}
interface Ageing { b0_30: number; b31_60: number; b61_90: number; b90_plus: number; total: number }
interface Detail {
  profile: Profile; credit: CreditCheck; stats: Stats;
  contacts: { id: number; name: string; designation: string | null; phone: string | null; email: string | null; is_primary: boolean }[];
  schools: { id: number; code: string; name: string; season: string | null; is_active: boolean }[];
  counts: { orders: number; deliveries: number; documents: number; price_rules: number };
}

const TABS: [string, string, string][] = [["", "All", "all"], ["institutions", "Institutions", "institutions"], ["over_limit", "Over limit", "over_limit"], ["overdue", "Overdue", "overdue"], ["inactive", "Inactive", "inactive"]];

/** A bar for credit used: green below 80 %, amber to 100 %, red beyond. */
function UsedBar({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-muted-foreground">No limit</span>;
  const tone = pct > 100 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-success";
  return (
    <span className="flex items-center justify-end gap-2">
      <span className="hidden h-1.5 w-16 overflow-hidden rounded bg-muted sm:block"><span className={`block h-full ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} /></span>
      <span className={pct > 100 ? "font-semibold text-destructive" : ""}>{pct}%</span>
    </span>
  );
}

/** SL-05 Customers — institutions & businesses (AR/credit) plus students, staff & regular buyers (`MD-07`). */
export default function Customers() {
  const { can } = useAuth();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const canInstitutions = can(["sales.view", "accounts.view"]);
  const canPeople = can("students.view");
  const requested = params.get("view") === "people" ? "people" : "institutions";
  const view: "institutions" | "people" = requested === "people" && canPeople ? "people" : canInstitutions ? "institutions" : "people";

  useOpenRedirect((id) => (view === "people" ? `/sales/students/${id}` : `/sales/customers/${id}`));
  useSalesPageTitle(location.pathname, view === "people" ? "Students & People" : "Customers");

  const topTabs = canInstitutions && canPeople ? (
    <ListTabs
      ariaLabel="Customer directory"
      value={view}
      onValueChange={(v) => setParams(v === "people" ? { view: "people" } : new URLSearchParams(), { replace: true })}
      tabs={[
        { value: "institutions", label: "Institutions & businesses" },
        { value: "people", label: "Students & people" },
      ]}
    />
  ) : null;

  return view === "people" ? <PeopleCustomersScreen topTabs={topTabs} /> : <InstitutionsCustomersScreen topTabs={topTabs} />;
}

function PeopleCustomersScreen({ topTabs }: { topTabs: ReactNode }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [promote, setPromote] = useState(false);
  return (
    <Screen code="SL-05" title="Customers" description="Students, corporate staff and regular buyers — found by mobile — with purchases, advances and measurements."
      actions={can("students.manage") && <>
        <Button variant="outline" onClick={() => setPromote(true)}><ArrowUpCircle className="h-4 w-4" /> Move up a class</Button>
        <Button onClick={() => navigate("/sales/students/new")}><Plus className="h-4 w-4" /> New customer</Button>
      </>}>
      {topTabs}
      <StudentsPanel promoteOpen={promote} onPromoteOpenChange={setPromote} />
    </Screen>
  );
}

function InstitutionsCustomersScreen({ topTabs }: { topTabs: ReactNode }) {
  const { can } = useAuth();
  const list = useServerList<CustomerRow, CountsSummary>(listFetcher("/customers"), { defaultSort: "name", filterKeys: ["tab"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  const manage = can(["contacts.manage", "masters.manage"]);

  const columns: Column<CustomerRow>[] = [
    { key: "name", label: "Customer", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{[r.code, r.city, r.mobile].filter(Boolean).join(" · ")}</small>{r.gstin && <small>GSTIN {r.gstin}</small>}</p></div> },
    { key: "type", label: "Type", render: (r) => <div className="flex flex-wrap gap-1">{r.is_school ? <Badge variant="outline" className="text-xs">School</Badge> : r.is_institution ? <Badge variant="outline" className="text-xs">Institution</Badge> : <Badge variant="outline" className="text-xs">Customer</Badge>}{!r.is_active && <StatusBadge value="inactive" />}</div> },
    { key: "outstanding", label: "Outstanding", sortKey: "outstanding", align: "right", render: (r) => <span className={r.outstanding > 0 ? "font-semibold" : "text-muted-foreground"}>{inr(r.outstanding)}</span> },
    { key: "overdue", label: "Overdue", sortKey: "overdue", align: "right", render: (r) => (r.overdue > 0 ? <span className="font-semibold text-destructive">{inr(r.overdue)}<small className="block font-normal text-muted-foreground">{r.overdue_days} days</small></span> : "—") },
    { key: "used", label: "Credit used", sortKey: "used", align: "right", render: (r) => <><UsedBar pct={r.used_pct} />{r.credit_limit ? <small className="block text-muted-foreground">of {inr(r.credit_limit)}</small> : null}</> },
    { key: "last", label: "Last order", sortKey: "last_order", render: (r) => formatDate(r.last_order_date) },
    { key: "sales", label: "Sales this year", sortKey: "sales", align: "right", render: (r) => inr(r.sales_fy) },
  ];

  return (
    <Screen code="SL-05" title="Customers" description="Who we sell to: outstanding, credit limit used, orders, deliveries, invoices and receipts."
      actions={<>
        {can("customers.export") && <ListExport spec={EXPORTS.customers} list={list} />}
        {manage && <Button onClick={() => navigate("/sales/customers/new")}><Plus className="h-4 w-4" /> Add customer</Button>}
      </>}>
      {topTabs}
      <div>
        <ListShell list={list} columns={columns} searchPlaceholder="Name, code, mobile, GSTIN or city…" rowHref={(r) => `/sales/customers/${r.id}`} rowLabel={(r) => r.name} itemLabel="customers"
          mainFilter={<NativeSelect aria-label="Customer group" value={list.filters.tab} onChange={(v) => list.setFilter("tab", v)}
            placeholder={counts.all === undefined ? "All customers" : `All customers (${counts.all})`}
            options={TABS.filter(([value]) => value).map(([value, label, key]) => ({ value, label: counts[key] === undefined ? label : `${label} (${counts[key]})` }))} />}
          moreFilters={<ListSortControl columns={[...columns, { label: "Credit limit", sortKey: "limit", align: "right" }]}
            sort={list.sort} dir={list.dir} onSort={list.setSort} />}
          rowActions={(r) => manage ? <DropdownMenuItem asChild><Link to={`/sales/customers/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem> : null}
          rowClassName={(r) => (r.over_limit ? "bg-destructive/5" : undefined)} />
      </div>
    </Screen>
  );
}

export function CustomerDrawer({ id, onClose, onEdit, saved = 0, onDeleted }: { id: number | null; onClose: () => void; onEdit: (id: number) => void; saved?: number; onDeleted?: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data, reload } = useFetch<Detail>(id ? `/customers/${id}` : null);
  // How old the money owed is (the statement's ageing); only for people who may see accounts.
  const stmt = useFetch<{ ageing: { receivable: Ageing } }>(id && can("accounts.view") ? `/parties/${id}/statement` : null);
  const ageing = stmt.data?.ageing?.receivable ?? null;
  // The profile form saved: show the new details.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (saved) void reload(); }, [saved]);
  const [tab, setTab] = useState("profile");
  const d = data?.profile.id === id ? data : null;
  const p = d?.profile;
  const s = d?.stats;
  const primary = d?.contacts.find((c) => c.is_primary);
  const whatsappTo = primary?.phone ?? p?.mobile ?? null;
  const reminder = p && s && s.outstanding > 0 ? `Hello ${primary?.name ?? p.name}, your outstanding with RV Clothing is ${inr(s.outstanding)}${s.overdue > 0 ? `, of which ${inr(s.overdue)} is overdue` : ""}. Kindly arrange payment.` : `Hello ${primary?.name ?? p?.name ?? ""},`;
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => { if (!o) { setTab("profile"); onClose(); } }} loading={id !== null && !d} wide title={p?.name ?? "Customer"}
      facts={p ? [
        ...(p.mobile ? [{ label: "Mobile", icon: Phone, value: p.mobile, href: `tel:${p.mobile}` }] : []),
        ...(p.email ? [{ label: "Email", icon: Mail, value: p.email, href: `mailto:${p.email}` }] : []),
        ...(p.city ? [{ label: "City", icon: MapPin, value: p.city }] : []),
      ] : undefined}
      figures={s ? [
        { label: "Outstanding", value: inr(s.outstanding), tone: s.outstanding > 0 ? "warn" : undefined },
        { label: "Overdue", value: inr(s.overdue), sub: s.overdue > 0 ? `Oldest: ${s.overdue_days} days` : undefined, tone: s.overdue > 0 ? "warn" : "good" },
        { label: "Credit left", value: s.available === null ? "No limit" : inr(s.available), sub: s.credit_limit ? `Limit ${inr(s.credit_limit)}` : undefined, tone: s.available !== null && s.available <= 0 ? "warn" : undefined },
        { label: "Open orders", value: s.open_orders, sub: inr(s.open_orders_value) },
      ] : undefined}
      badge={p && <><StatusBadge value={p.is_active ? "active" : "inactive"} />{d?.credit.level === "block" && <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/15">Credit blocked</Badge>}{d?.credit.level === "warn" && <Badge className="bg-warning/15 text-warning hover:bg-warning/15">Credit warning</Badge>}</>}
      subtitle={p && `${p.code} · ${[p.is_customer && "Customer", p.is_institution && "Institution", p.is_school && "School"].filter(Boolean).join(", ")}`}
      actions={p && <>
        {can("sales.manage") && p.is_active && <Button size="sm" onClick={() => navigate("/sales/orders/new", { state: { prefillParty: { id: p.id, name: p.name } } })}><Plus className="h-4 w-4" /> New order</Button>}
        {can(["contacts.manage", "masters.manage"]) && <Button size="sm" variant="outline" onClick={() => onEdit(p.id)}><Pencil className="h-4 w-4" /> Edit profile</Button>}
        {can("payments.record") && s && s.outstanding > 0 && <Button size="sm" variant="outline" onClick={() => navigate("/accounts/payments/new?direction=in", { state: { prefillPayment: { direction: "in", party: { id: p.id, name: p.name } } } })}><Banknote className="h-4 w-4" /> Record payment</Button>}
        {can("accounts.view") && <Button size="sm" variant="outline" asChild><Link to={`/accounts/statements/${p.id}`}><FileText className="h-4 w-4" /> Statement</Link></Button>}
        <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/customers/${p.id}`, p.name)}><Printer className="h-4 w-4" /> Print</Button>
        {whatsappTo && <Button size="sm" variant="outline" asChild><a href={waLink(whatsappTo, reminder)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> WhatsApp</a></Button>}
        {can("masters.manage") && <Button size="sm" variant="destructiveOutline" onClick={() => void removeParty(p, () => (onDeleted ? onDeleted() : onClose()))}><Trash2 className="h-4 w-4" /> Delete</Button>}
      </>}>
      {d && p && s && <>
        {d.credit.reasons.map((r) => <p key={r} className={`flex items-start gap-2 rounded border px-3 py-2 text-sm ${d.credit.level === "block" ? "border-destructive/35 bg-destructive/10 text-destructive" : "border-warning/35 bg-warning/10 text-warning"}`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{r}</p>)}
        <DetailTabs value={tab} onValueChange={setTab} ariaLabel="Customer details" tabs={[
          { value: "profile", label: "Profile" }, { value: "orders", label: `Orders (${d.counts.orders})` }, { value: "deliveries", label: `Deliveries (${d.counts.deliveries})` },
          { value: "ledger", label: `Invoices & receipts (${d.counts.documents})` }, { value: "returns", label: "Returns" }, { value: "prices", label: `Price rules (${d.counts.price_rules})` },
        ]} />
        {tab === "profile" && <ProfileTab d={d} ageing={ageing} />}
        {tab === "orders" && <OrdersTab id={p.id} />}
        {tab === "deliveries" && <DeliveriesTab id={p.id} />}
        {tab === "ledger" && <LedgerTab id={p.id} />}
        {tab === "returns" && <ReturnsTab id={p.id} />}
        {tab === "prices" && <PricesTab id={p.id} />}
      </>}
    </RecordDrawer>
  );
}

function ProfileTab({ d, ageing }: { d: Detail; ageing: Ageing | null }) {
  const { can } = useAuth();
  const p = d.profile;
  return (
    <div data-detail-workspace="" data-has-side="">
      <div className="min-w-0 space-y-5">
        <DrawerSection title="Contact people">
          <PartyContacts partyId={p.id} canEdit={can(["contacts.manage", "masters.manage"])} />
        </DrawerSection>
        {!!d.schools.length && (
          <DrawerSection title="Schools billed to this customer">
            <MiniTable rows={d.schools} columns={[
              { label: "School", render: (sc) => <Link className="font-medium text-primary hover:underline" to={`/schools?school=${sc.id}`}>{sc.name}</Link> },
              { label: "Code", render: (sc) => sc.code }, { label: "Season", render: (sc) => sc.season ?? "-" }, { label: "Status", render: (sc) => <StatusBadge value={sc.is_active ? "active" : "inactive"} /> }]} />
          </DrawerSection>
        )}
      </div>
      <aside className="min-w-0 space-y-5">
        <DrawerSection title="Business">
          <Facts items={[["Contact person", p.contact_person], ["Billing address", [p.address, p.city, p.pin].filter(Boolean).join(", ")], ["Shipping address", p.shipping_address],
            ["Credit days", p.credit_days], ["Payment terms", p.payment_terms], ["Credit limit", p.credit_limit ? inr(p.credit_limit, 0) : "No limit"]]} />
        </DrawerSection>
        <DrawerSection title="Sales history">
          <Facts items={[["Sales this year", inr(d.stats.sales_fy)], ["Last order", formatDate(d.stats.last_order_date)], ["Last receipt", formatDate(d.stats.last_receipt_date)]]} />
        </DrawerSection>
        <DrawerSection title="Tax">
          <Facts items={[["GST registration", <span key="r" className="capitalize">{p.gst_registration ?? "unregistered"}</span>], ["GSTIN", p.gstin ? <span key="g" className="font-mono">{p.gstin}</span> : null], ["PAN", p.pan],
            ["State (place of supply)", p.state_known ? p.state_label : <span key="s" className="text-warning">Not set — invoices assume {p.state_label}</span>]]} />
        </DrawerSection>
        <DrawerSection title="Balance details">
          <Facts cols={2} items={[
            ["Open order value", inr(d.stats.open_orders_value)],
            ["Opening balance", inr(d.stats.opening_balance)],
            ["Receipts to allocate", inr(d.stats.unallocated_receipts)],
            ["Unused credit notes", inr(d.stats.credit_notes)],
            ["Orders on hold", d.stats.held_orders],
          ]} />
        </DrawerSection>
        {ageing && ageing.total > 0 && <DrawerSection title="Overdue by age">
          <Facts cols={2} items={[
            ["Up to 30 days", inr(ageing.b0_30)], ["31–60 days", inr(ageing.b31_60)],
            ["61–90 days", inr(ageing.b61_90)], ["Over 90 days", inr(ageing.b90_plus)],
          ]} />
        </DrawerSection>}
        {p.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{p.notes}</p></DrawerSection>}
      </aside>
    </div>
  );
}

function OrdersTab({ id }: { id: number }) {
  const [status, setStatus] = useState("");
  const t = usePagedFetch<{ id: number; so_no: string; channel: string; order_date: string; required_date: string; status: string; total: number; school_name: string | null; revision_no: number; qty: number; dispatched_qty: number }>(`/customers/${id}/orders`, { status });
  return (
    <div className="space-y-2">
      <ListTabs ariaLabel="Order status" value={status} onValueChange={setStatus} tabs={[{ value: "", label: "All" }, { value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} />
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No orders"} columns={[
        { label: "Order", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/sales/orders/${r.id}`}>{r.so_no}{r.revision_no ? ` rev ${r.revision_no}` : ""}</Link> },
        { label: "Date", render: (r) => formatDate(r.order_date) }, { label: "School", render: (r) => r.school_name ?? "-" },
        { label: "Shipped", align: "right", render: (r) => `${qty(r.dispatched_qty)} / ${qty(r.qty)}` },
        { label: "Value", align: "right", render: (r) => inr(r.total) }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

function DeliveriesTab({ id }: { id: number }) {
  const t = usePagedFetch<{ id: number; dispatch_no: string; status: string; dispatch_date: string | null; so_no: string; so_id: number; invoice_id: number | null; invoice_no: string | null; invoice_total: number | null; transporter_name: string | null; vehicle_no: string | null; lr_no: string | null; ewb_no: string | null; qty: number }>(`/customers/${id}/deliveries`);
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No deliveries"} columns={[
        { label: "Dispatch", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/sales/dispatch/${r.id}`}>{r.dispatch_no}</Link> },
        { label: "Date", render: (r) => formatDate(r.dispatch_date) }, { label: "Order", render: (r) => r.so_no },
        { label: "Transport", render: (r) => [r.transporter_name, r.vehicle_no, r.lr_no ? `LR ${r.lr_no}` : null, r.ewb_no ? `EWB ${r.ewb_no}` : null].filter(Boolean).join(" · ") || "-" },
        { label: "Pieces", align: "right", render: (r) => qty(r.qty) },
        { label: "Invoice", render: (r) => (r.invoice_id ? <a className="text-primary hover:underline" href={`/print/invoices/${r.invoice_id}`} target="_blank" rel="noreferrer">{r.invoice_no} · {inr(r.invoice_total ?? 0)}</a> : "-") },
        { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

function LedgerTab({ id }: { id: number }) {
  const [kind, setKind] = useState("");
  const t = usePagedFetch<{ id: number; kind: "sales" | "credit_note" | "debit_note" | "receipt"; doc_no: string; doc_date: string; due_date: string | null; total: number; paid: number | null; due: number; status: string; method: string | null; reference: string | null }>(`/customers/${id}/ledger`, { kind });
  return (
    <div className="space-y-2">
      <ListTabs ariaLabel="Document type" value={kind} onValueChange={setKind} tabs={[{ value: "", label: "All" }, { value: "invoice", label: "Invoices" }, { value: "credit_note", label: "Credit notes" }, { value: "debit_note", label: "Debit notes" }, { value: "receipt", label: "Receipts" }]} />
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "Nothing yet"} columns={[
        { label: "Document", render: (r) => (r.kind === "receipt" ? <span className="font-medium">{r.doc_no}</span> : <a className="font-medium text-primary hover:underline" href={`/print/invoices/${r.id}`} target="_blank" rel="noreferrer">{r.doc_no}</a>) },
        { label: "Type", render: (r) => ({ sales: "Invoice", credit_note: "Credit note", debit_note: "Debit note", receipt: `Receipt${r.method ? ` · ${r.method}` : ""}` }[r.kind]) },
        { label: "Date", render: (r) => formatDate(r.doc_date) },
        { label: "Due", render: (r) => ((r.kind === "sales" || r.kind === "debit_note") && r.due_date ? formatDate(r.due_date) : "-") },
        { label: "Amount", align: "right", render: (r) => { const owed = r.kind === "sales" || r.kind === "debit_note"; /* a debit note is money the customer owes us, like an invoice */ return <span className={owed ? "" : "text-success"}>{owed ? "" : "- "}{inr(r.total)}</span>; } },
        { label: "Balance", align: "right", render: (r) => (r.kind === "receipt" ? "-" : inr(r.due)) },
        { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

function ReturnsTab({ id }: { id: number }) {
  const t = usePagedFetch<{ id: number; return_no: string; return_date: string; source_type: string; source_no: string | null; reason: string; refund_type: string; refund_amount: number; status: string; credit_note_no: string | null; qty: number }>(`/sales-returns`, { party_id: id });
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No returns from this customer"} columns={[
        { label: "Return", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/sales/dispatch/returns/${r.id}`}>{r.return_no}</Link> },
        { label: "Date", render: (r) => formatDate(r.return_date) }, { label: "Against", render: (r) => r.source_no ?? "-" },
        { label: "Reason", render: (r) => statusLabel(r.reason) }, { label: "Pieces", align: "right", render: (r) => qty(r.qty) },
        { label: "Refund", align: "right", render: (r) => <span>{inr(r.refund_amount)}<span className="block text-xs text-muted-foreground">{statusLabel(r.refund_type)}{r.credit_note_no ? ` · ${r.credit_note_no}` : ""}</span></span> },
        { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

function PricesTab({ id }: { id: number }) {
  const t = usePagedFetch<{ id: number; name: string; channel: string | null; rate: number; min_qty: number | null; valid_from: string; valid_to: string | null; tax_included: boolean; is_current: boolean; item_name: string; sku: string; size: string | null }>(`/customers/${id}/price-rules`);
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No price rules written for this customer — the channel and school prices apply."} columns={[
        { label: "Item", render: (r) => <span>{r.item_name}{r.size ? ` · ${r.size}` : ""}<span className="block font-mono text-xs text-muted-foreground">{r.sku}</span></span> },
        { label: "Rule", render: (r) => r.name }, { label: "Rate", align: "right", render: (r) => <span>{inr(r.rate)}<span className="block text-xs text-muted-foreground">{r.tax_included ? "incl. GST" : "+ GST"}</span></span> },
        { label: "Min qty", align: "right", render: (r) => (r.min_qty ? qty(r.min_qty) : "-") },
        { label: "Valid", render: (r) => `${formatDate(r.valid_from)} – ${r.valid_to ? formatDate(r.valid_to) : "open"}` },
        { label: "Status", render: (r) => <StatusBadge value={r.is_current ? "active" : "inactive"} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
      <p className="text-xs text-muted-foreground">Price rules are managed in <Link className="text-primary hover:underline" to="/sales/prices">Pricing</Link>.</p>
    </div>
  );
}
