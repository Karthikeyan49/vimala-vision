import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, Building2, Mail, Phone } from "lucide-react";
import { DetailTabs } from "@/components/DetailTabs";
import { Panel } from "@/components/erp/Panel";
import { Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { StatusBadge } from "@/components/StatusBadge";
import { removeParty } from "@/components/party/removeParty";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { formatDate, inr } from "@/lib/format";
import { BillsTab, ItemsTab, OrdersTab, PerformanceTab, ProfileTab, ReceiptsTab, type Detail } from "./Vendors";
import { waLink } from "./shared";
import { cycleCells, vendorTabs, type VendorSummary } from "./vendor/dashboard";
import { JobWorkTab, NotesFilesTab, PaymentsTab, ReturnsTab, RfqsTab, StatementTab, PurchasesPayments } from "./vendor/DashboardTabs";

/** PU-06 — the vendor's full purchasing history, account and next steps. */
export default function VendorDetail() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  return <RecordRoute backTo="/purchase/vendors" backLabel="Suppliers" code="PU-06"><VendorDashboard key={id} id={id} /></RecordRoute>;
}

function VendorDashboard({ id }: { id: number | null }) {
  const { can } = useAuth();
  const money = can(["purchase.view", "accounts.view"]);
  const purchase = can("purchase.view");
  const manage = can(["contacts.manage", "masters.manage"]);
  const { data: d, loading, error, reload } = useRecord<Detail>("/vendors", id);
  const summary = useFetch<VendorSummary>(id && money ? `/vendors/${id}/summary` : null);
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  if (!d || d.party.id !== id) return <RecordDrawer open onOpenChange={() => undefined} title="Supplier"
    loading={loading || (!!id && !error)} error={error ?? (!id ? "Supplier unavailable" : null)} />;
  const p = d.party, s = d.stats;
  const tabs = vendorTabs(p.is_job_worker, money, purchase);
  const requested = search.get("tab") ?? "overview";
  const tab = tabs.some((t) => t.value === requested) ? requested : "overview";
  const selectTab = (next: string) => { const q = new URLSearchParams(search); q.set("tab", next); setSearch(q, { replace: true }); };
  const primary = d.contacts.find((c) => c.is_primary);
  const phone = primary?.phone ?? p.mobile;
  const refresh = () => { void reload(); void summary.reload(); };
  const warnings = d.warnings;
  if (!p.is_active) warnings.push("This supplier is inactive and cannot be chosen on a new order.");
  if (money && s.credit?.limit !== null && s.credit?.limit !== undefined && s.credit.used > s.credit.limit) warnings.push(`Credit used is ${inr(s.credit.used - s.credit.limit)} over the limit.`);
  const actions = [
    ...(can("purchase.manage") ? [{ label: "New PO", run: () => navigate("/purchase/orders/new", { state: { prefillSupplier: { id: p.id, name: p.name } } }) }] : []),
    ...(can(["purchase.receive", "purchase.manage"]) ? [{ label: "New return", run: () => navigate(`/purchase/returns/new?supplier_id=${p.id}`) }] : []),
    ...(can("payments.record") ? [{ label: "Record payment", run: () => navigate("/accounts/payments/new?direction=out", { state: { party: { id: p.id, name: p.name }, direction: "out" } }) }] : []),
    ...(manage ? [{ label: "Edit profile", run: () => navigate(`/purchase/vendors/${p.id}/edit`) }] : []),
  ];
  return <RecordDrawer open onOpenChange={() => undefined} title={p.name} subtitle={p.code}
    badge={<><StatusBadge value={p.is_active ? "active" : "inactive"} />
      {p.msme_type && <Badge variant="outline">MSME {p.msme_type}</Badge>}
      {p.is_supplier && <Badge variant="outline">Supplier</Badge>}{p.is_job_worker && <Badge variant="outline">Job worker</Badge>}</>}
    facts={[
      ...(p.city ? [{ icon: Building2, label: "City", value: p.city }] : []),
      ...(p.gstin ? [{ icon: Building2, label: "GSTIN", value: p.gstin }] : []),
      ...(p.mobile ? [{ icon: Phone, label: "Mobile", value: p.mobile, href: `tel:${p.mobile}` }] : []),
      ...(p.email ? [{ icon: Mail, label: "Email", value: p.email, href: `mailto:${p.email}` }] : []),
    ]}
    figures={money ? [
      { label: "We owe", value: inr(s.payable ?? 0), tone: (s.payable ?? 0) > 0 ? "warn" : undefined },
      { label: "Overdue", value: inr(s.overdue ?? 0), tone: s.overdue ? "warn" : undefined },
      { label: "On order", value: inr(s.open_po_value), sub: `${s.open_pos} orders` },
      { label: "Bought this year", value: inr(s.purchases_fy) },
    ] : [
      { label: "Receipts in 12 months", value: s.receipts_12m },
      { label: "On time", value: s.on_time_pct == null ? "—" : `${s.on_time_pct}%` },
      { label: "Average days late", value: s.avg_delay_days },
      { label: "Rejected by value", value: s.rejection_pct == null ? "—" : `${s.rejection_pct}%` },
    ]}
    actions={<>
        {actions.slice(0, 2).map((a, i) => <Button key={a.label} size="sm" variant={i ? "outline" : "default"} onClick={a.run}>{a.label}</Button>)}
        <RowActionsMenu ariaLabel="More supplier actions">
          {actions.slice(2).map((a) => <DropdownMenuItem key={a.label} onSelect={a.run}>{a.label}</DropdownMenuItem>)}
          {money && <DropdownMenuItem onSelect={() => selectTab("statement")}>Statement</DropdownMenuItem>}
          {phone && <DropdownMenuItem asChild><a href={waLink(phone, `Hello ${primary?.name ?? p.name},`)} target="_blank" rel="noreferrer">WhatsApp</a></DropdownMenuItem>}
          {can("purchase.manage") && <DropdownMenuItem onSelect={() => navigate(`/purchase/vendors/${p.id}/rfq/new`)}>Ask for a quote</DropdownMenuItem>}
          {can("masters.manage") && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => void removeParty(p, () => navigate("/purchase/vendors"))}>Delete</DropdownMenuItem></>}
        </RowActionsMenu>
    </>}>
    {!!warnings.length && <div className="space-y-2" aria-label="Supplier alerts">{warnings.map((w) => <p key={w} className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{w}</p>)}</div>}
    {money && <Panel title="Purchase cycle">{summary.error ? <p role="alert" className="text-sm text-destructive">{summary.error}</p> : <ol className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">{cycleCells.filter((c) => tabs.some((t) => t.value === c.tab)).map((c) => { const total = summary.data?.cycle[c.key]; return <li key={c.key}><button type="button" className="h-full w-full cursor-pointer rounded-lg border border-input bg-card p-3 text-left shadow-xs transition-colors hover:border-primary/50 hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary" onClick={() => selectTab(c.tab)}><span className="block text-xs font-medium text-muted-foreground">{c.label}</span><strong className="mt-1 block text-lg tabular-nums">{total?.count ?? "…"}</strong><span className="block text-xs tabular-nums">{total ? inr(total.value, 0) : "Loading…"}</span>{!!total?.open && <span className="mt-1 block text-xs text-warning">{total.open} open</span>}</button></li>; })}</ol>}</Panel>}
    <DetailTabs value={tab} onValueChange={selectTab} tabs={tabs} ariaLabel="Supplier details" />
    <div className="min-w-0" key={`${p.id}:${tab}`}>
      {tab === "overview" && <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          {purchase && <Panel title="Items and rates"><ItemsTab id={p.id} canEdit={can(["purchase.manage", "contacts.manage"])} /></Panel>}
          {money && <Panel title="Needs attention">{summary.error ? <p role="alert" className="text-sm text-destructive">{summary.error}</p> : <MiniTable rows={summary.data?.attention ?? []} empty={summary.loading ? "Loading…" : "Nothing needs attention"} columns={[{ label: "Document", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.label}</Link> }, { label: "Amount", align: "right", render: (r) => inr(r.amount) }]} />}</Panel>}
          {money && <Panel title="Recent activity"><MiniTable rows={summary.data?.recent ?? []} empty={summary.loading ? "Loading…" : "No purchasing activity yet"} columns={[{ label: "Date", render: (r) => formatDate(r.at) }, { label: "Document", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.ref_no}<span className="block text-xs text-muted-foreground">{r.text}</span></Link> }, { label: "Amount", align: "right", render: (r) => inr(r.amount) }]} /></Panel>}
          {money && purchase && <Panel title="Purchases vs payments · 12 months"><PurchasesPayments id={p.id} /></Panel>}
        </div>
        <aside className="min-w-0 space-y-5">
          <Panel title="Delivery and credit"><Facts items={[
            ["Last purchase", s.last_purchase ? formatDate(s.last_purchase) : null],
            ["On time in 12 months", s.on_time_pct == null ? null : `${s.on_time_pct}%`],
            ["Average days late", s.avg_delay_days],
            ["Actual lead time", s.actual_lead_days == null ? null : `${s.actual_lead_days} days`],
            ["Overdue orders", s.overdue_open_pos ?? null],
            ["Rejected by value", s.rejection_pct == null ? null : `${s.rejection_pct}%`],
            ["Returned in 12 months", money ? inr(s.returns_value) : null],
            ["Waiting for replacement", money && s.open_replacements_count ? `${s.open_replacements_count} · ${inr(s.open_replacements_value ?? 0)}` : null],
            ["MSME bills over 45 days", money && p.msme_type ? (s.msme_overdue?.count ? `${s.msme_overdue.count} · ${inr(s.msme_overdue.amount)}` : "None") : null],
          ]} /></Panel>
          <ProfileTab d={d} manage={manage} onChanged={refresh} />
        </aside>
      </div>}
      {tab === "orders" && <Panel title="Orders"><OrdersTab id={p.id} /></Panel>}
      {tab === "receipts" && <Panel title="Receipts"><ReceiptsTab id={p.id} /></Panel>}
      {tab === "bills" && <Panel title="Bills & debit notes"><BillsTab id={p.id} /></Panel>}
      {tab === "payments" && <Panel title="Payments"><PaymentsTab id={p.id} fyStart={s.fy_start} /></Panel>}
      {tab === "returns" && <Panel title="Returns & debit notes"><ReturnsTab id={p.id} /></Panel>}
      {tab === "rfqs" && <Panel title="RFQs & quotes"><RfqsTab id={p.id} /></Panel>}
      {tab === "items" && <Panel title="Items & rates"><ItemsTab id={p.id} canEdit={can(["purchase.manage", "contacts.manage"])} /></Panel>}
      {tab === "job-work" && <Panel title="Job work"><JobWorkTab id={p.id} /></Panel>}
      {tab === "performance" && <Panel title="Performance"><PerformanceTab id={p.id} /></Panel>}
      {tab === "statement" && <Panel title="Statement"><StatementTab id={p.id} fyStart={s.fy_start} /></Panel>}
      {tab === "notes" && <NotesFilesTab party={p} manage={manage} onChanged={refresh} />}
    </div>
  </RecordDrawer>;
}
