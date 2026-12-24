import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Boxes,
  CalendarDays,
  ChevronRight,
  CircleDollarSign,
  Copy,
  FileText,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Radio,
  ReceiptIndianRupee,
  Ticket,
  Video,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { IssueHistoryPanel } from "@/components/IssueHistoryPanel";
import { PaginationBar } from "@/components/PaginationBar";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { customerApi } from "@/lib/api/mptv/customers";
import { SectionEditDialog, type SectionField } from "@/components/SectionEditDialog";
import {
  coords,
  dash,
  formatDate,
  formatPeriod,
  humanise,
  inr,
  LINE_TYPE_LABELS,
  statusClass,
} from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { CustomerDetail as CustomerDetailType } from "@/types/mptv/customers";
import type { Recharge } from "@/types/mptv/recharges";
import "./CustomerDetail.css";

// "machines" was a tab here. Machines Installed and the machines stat were
// removed from this page, so the tab had nothing left to show. "notes" went the
// same way: the note is written on the edit form and read on the record itself,
// and a whole tab to show one paragraph again was a click that led nowhere new.
//
// "overview" has now gone for the opposite reason — it showed too much of what
// was already on screen. Its stat row repeated the three cards above the tab
// bar (it had been hidden in CSS for exactly that reason); its record card was
// the Connections tab, the same component; and its issue list was the first
// page of Issue History with a "View all" that went there. So the first tab
// was a copy of the page around it, and Connections is now what opens.
type DetailTab = "connections" | "purchases" | "recharges" | "issues" | "documents";

const TABS: Array<{ id: DetailTab; label: string; icon: LucideIcon }> = [
  { id: "connections", label: "Connections",      icon: Radio },
  { id: "purchases",   label: "Stock Purchased",  icon: Boxes },
  { id: "recharges",   label: "Recharge History", icon: CalendarDays },
  { id: "issues",      label: "Issue History",    icon: Ticket },
  { id: "documents",   label: "Documents",        icon: FileText },
];

/** Customer detail — designed as a useful account view, not a raw data dump. */
export default function CustomerDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [customer, setCustomer] = useState<CustomerDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<DetailTab>("connections");
  // The Customer Details card's own Edit. The header's Edit Customer still
  // opens the whole record as a page; this is the small in-place correction.
  const [cardOpen, setCardOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await customerApi.get(id);
      setCustomer(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Customer not found");
      navigate("/customers");
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return (
      <div className="customer-detail customer-detail--loading space-y-5">
        <Skeleton className="h-5 w-44" />
        <div className="flex items-center gap-4"><Skeleton className="h-16 w-16 rounded-2xl" /><Skeleton className="h-14 w-72" /></div>
        <Skeleton className="h-12 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }
  if (!customer) return null;

  const recharges = [...customer.recharges].sort((a, b) => rechargeSortDate(b) - rechargeSortDate(a));
  const latestRecharge = recharges[0] ?? null;
  const openTickets = customer.tickets.filter((ticket) => !["resolved", "closed"].includes(ticket.status));
  const resolvedTickets = customer.tickets.filter((ticket) => ["resolved", "closed"].includes(ticket.status));
  const initials = customer.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "CU";
  const billingText = customer.billing_cycle === "rolling_30"
    ? (customer.billing_anchor_date ? `Every 30 days from ${formatDate(customer.billing_anchor_date)}` : "Every 30 days")
    : `Every month on the ${ordinal(customer.billing_day)}`;

  const makeCall = () => {
    const phone = customer.phone.replace(/\D/g, "");
    if (!phone) { toast.error("No phone number is saved for this customer"); return; }
    window.location.href = `tel:${phone}`;
  };
  const openWhatsApp = () => {
    const phone = customer.phone.replace(/\D/g, "");
    if (!phone) { toast.error("No phone number is saved for this customer"); return; }
    const withCountryCode = phone.length === 10 ? `91${phone}` : phone;
    window.open(`https://wa.me/${withCountryCode}`, "_blank", "noopener,noreferrer");
  };
  const sendEmail = () => {
    if (!customer.email) { toast.error("No email address is saved for this customer"); return; }
    window.location.href = `mailto:${customer.email}`;
  };
  const openMap = () => window.open(
    `https://www.google.com/maps?q=${customer.latitude},${customer.longitude}`,
    "_blank",
    "noopener,noreferrer",
  );
  const copyCoordinates = async () => {
    const value = coords(customer.latitude, customer.longitude, 5);
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Coordinates copied");
    } catch {
      toast.error("Could not copy coordinates");
    }
  };

  const openRecharge = () => navigate(`/recharges/new?customer_id=${customer.id}`);

  const detailPanel = <CustomerDetailsCard customer={customer} onEdit={() => setCardOpen(true)} onMap={openMap} onCopy={copyCoordinates} onCall={makeCall} onWhatsApp={openWhatsApp} onEmail={sendEmail} />;
  const soldStock = customer.sales_units ?? [];
  const soldStockPanel = <SoldStockPanel units={soldStock} onOpen={(mid) => navigate(`/machines/${mid}`)} />;
  const rechargePanel = <RechargeHistoryPanel recharges={recharges} onOpen={openRecharge} />;
  const customerLocation = [customer.area, customer.city].filter(Boolean).join(", ") || "Location not recorded";
  const customerPhone = customer.phone.replace(/\D/g, "");
  const summaryStats = (
    <div className="customer-stat-grid">
      <MetricCard icon={Ticket} tone="blue" value={String(customer.tickets.length)} label="Service calls" detail={openTickets.length ? `${openTickets.length} still open` : `${resolvedTickets.length} resolved, none open`} />
      <MetricCard icon={Boxes} tone="blue" value={String(soldStock.length)} label="Stock sold" detail={soldStock.length ? "Units bought across the counter" : "Nothing sold yet"} />
      <MetricCard icon={ReceiptIndianRupee} tone="green" value={latestRecharge ? inr(latestRecharge.amount) : "-"} label="Last recharge" detail={latestRecharge ? `${formatDate(latestRecharge.paid_on ?? latestRecharge.period_due)} - ${humanise(latestRecharge.method)}` : "No payment recorded"} />
      <MetricCard icon={WalletCards} tone="amber" value={inr(customer.recharge_amount)} label="Recharge amount" detail={billingText} />
    </div>
  );

  let mainContent: ReactNode;
  switch (activeTab) {
    case "connections":
      mainContent = detailPanel;
      break;
    case "purchases":
      mainContent = soldStockPanel;
      break;
    case "recharges":
      mainContent = rechargePanel;
      break;
    case "issues":
      mainContent = <IssueHistoryPanel customerId={customer.id} />;
      break;
    case "documents":
      mainContent = <CustomerDocumentsPanel />;
      break;
    default:
      mainContent = detailPanel;
  }

  return (
    <div className="customer-detail">
      <section className="customer-profile-shell">
        <svg className="customer-profile-waves" viewBox="0 0 600 190" fill="none" aria-hidden="true">
          {Array.from({ length: 18 }, (_, index) => <path key={index} d={`M0 ${105 + index * 3} C100 ${-25 + index * 4}, 155 ${195 - index}, 280 ${95 + index * 2} S430 ${-35 + index * 4}, 600 ${30 + index * 4}`} />)}
        </svg>
      <nav className="customer-breadcrumb" aria-label="Breadcrumb">
        <button type="button" onClick={() => navigate("/customers")}>Customers</button>
        <ChevronRight aria-hidden="true" />
        <span>{customer.name}</span>
      </nav>

      <header className="customer-profile-header">
        <div className="customer-profile-main">
          <div className="customer-avatar" aria-hidden="true">{initials}</div>
          <div className="customer-profile-identity">
            <div className="customer-name-line">
              <h1>{customer.name}</h1>
              <Badge className={cn("border capitalize", statusClass(customer.status))}>{humanise(customer.status)}</Badge>
              {customer.is_cctv && <Video className="h-4 w-4 text-muted-foreground" aria-label="CCTV line" />}
            </div>
            <div className="customer-contact-strip">
              <CustomerContactItem icon={Phone} label="Call" value={dash(customer.phone)} href={customerPhone ? `tel:${customerPhone}` : undefined} />
              <CustomerContactItem icon={Mail} label="Email" value={dash(customer.email)} href={customer.email ? `mailto:${customer.email}` : undefined} />
              <CustomerContactItem icon={MapPin} label="Location" value={customerLocation} href={`https://www.google.com/maps?q=${customer.latitude},${customer.longitude}`} external />
              <CustomerContactItem icon={CalendarDays} label="Connection date" value={formatDate(customer.connection_date)} />
            </div>
            <p>{customer.code || customer.customer_code} <span>·</span> {dash(customer.area)} <span>·</span> Hub {dash(customer.hub_name)}</p>
          </div>
        </div>

        <div className="customer-header-actions">
          {/* Solid, not outline — the same filled blue as Edit Operator. Both
              pages already resolve --primary to the same deeper blue; the only
              thing making this one white was the outline variant. */}
          <Button size="sm" onClick={() => navigate(`/customers/${customer.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Customer
          </Button>
        </div>
      </header>
      </section>

      {summaryStats}

      <div className="customer-tabs" role="tablist" aria-label="Customer detail sections">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`customer-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls="customer-detail-tabpanel"
              onClick={() => setActiveTab(tab.id)}
              className={cn(selected && "is-active")}
            >
              <Icon className="h-4 w-4" /> {tab.label}
            </button>
          );
        })}
      </div>

      <div id="customer-detail-tabpanel" role="tabpanel" aria-labelledby={`customer-tab-${activeTab}`} className="customer-content-grid">
        <main className="customer-primary-column">{mainContent}</main>

        <aside className="customer-sidebar">
          <RechargeSummaryCard
            customer={customer}
            latest={latestRecharge}
            billingText={billingText}
            onOpen={openRecharge}
            onViewAll={() => setActiveTab("recharges")}
          />
        </aside>
      </div>

      <SectionEditDialog
        open={cardOpen}
        onOpenChange={setCardOpen}
        title="Customer Details"
        icon={Radio}
        description="Changes apply everywhere this customer appears."
        fields={CUSTOMER_CARD_FIELDS}
        record={customer as unknown as Record<string, unknown>}
        onSave={async (patch) => {
          await customerApi.update(customer.id, patch);
          toast.success("Customer details updated");
          await load();
        }}
      />
    </div>
  );
}

function MetricCard({ icon: Icon, tone, value, label, detail }: {
  icon: LucideIcon;
  tone: "blue" | "green" | "violet" | "amber";
  value: string;
  label: string;
  detail: string;
}) {
  return (
    <section className="customer-metric-card">
      <span className={`customer-metric-icon customer-metric-icon--${tone}`}><Icon className="h-5 w-5" /></span>
      <div>
        <p className="customer-metric-value">{value}</p>
        <p className="customer-metric-label">{label}</p>
        <p className="customer-metric-detail">{detail}</p>
      </div>
    </section>
  );
}

function CustomerContactItem({ icon: Icon, label, value, href, external = false }: {
  icon: LucideIcon;
  label: string;
  value: string;
  href?: string;
  external?: boolean;
}) {
  const content = <>
    <span className="customer-contact-icon"><Icon className="h-5 w-5" /></span>
    <span className="customer-contact-copy"><strong>{value}</strong><small>{label}</small></span>
  </>;

  return href ? (
    <a className="customer-contact-item" href={href} target={external ? "_blank" : undefined} rel={external ? "noreferrer" : undefined}>{content}</a>
  ) : <div className="customer-contact-item">{content}</div>;
}

function PanelHeading({ icon: Icon, title, description, action }: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="customer-panel-heading">
      <span className="customer-panel-icon"><Icon className="h-5 w-5" /></span>
      <div className="min-w-0 flex-1">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}

/**
 * What the Customer Details card's own Edit button opens.
 *
 * Mirrors the rows the card displays, so the card can only write what it
 * showed. Hub and coordinates are lookups rather than typed values and stay on
 * the full form; the header's Edit Customer still opens that.
 */
const CUSTOMER_CARD_FIELDS: SectionField[] = [
  { key: "contact_person", label: "Contact person" },
  { key: "phone", label: "Phone", type: "tel" },
  { key: "email", label: "Email", type: "email" },
  { key: "code", label: "Code" },
  {
    key: "line_type", label: "Line type", type: "select",
    options: Object.entries(LINE_TYPE_LABELS).map(([value, label]) => ({ value, label })),
  },
  { key: "connection_date", label: "Connection date", type: "date" },
  { key: "area", label: "Area" },
  { key: "address", label: "Address", type: "textarea", rows: 2 },
];

function CustomerDetailsCard({ customer, onEdit, onMap, onCopy, onCall, onWhatsApp, onEmail }: {
  customer: CustomerDetailType;
  onEdit: () => void;
  onMap: () => void;
  onCopy: () => void;
  onCall: () => void;
  onWhatsApp: () => void;
  onEmail: () => void;
}) {
  const connectionType = [customer.customer_type, customer.customer_sub_type].filter(Boolean).join(" · ");
  const lineType = customer.line_type ? LINE_TYPE_LABELS[customer.line_type] ?? humanise(customer.line_type) : "—";
  return (
    <section className="customer-panel customer-details-card">
      <PanelHeading
        icon={Radio}
        title="Customer Details"
        action={<Button variant="outline" size="sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Edit</Button>}
      />
      <div className="customer-detail-groups">
        <DetailGroup icon={Radio} title="Connection Information">
          <DetailItem label="Customer type" value={connectionType || "—"} />
          <DetailItem label="Line type" value={lineType} />
          <DetailItem label="Code" value={dash(customer.code)} />
          <DetailItem label="CCTV line" value={customer.is_cctv ? "Yes" : "No"} />
          <DetailItem label="Connection date" value={formatDate(customer.connection_date)} />
        </DetailGroup>

        <DetailGroup icon={Phone} title="Contact Information" actions={
          <div className="customer-contact-actions">
            <button type="button" onClick={onCall}><Phone className="h-4 w-4" />Call</button>
            <button type="button" onClick={onWhatsApp}><MessageIcon />WhatsApp</button>
            <button type="button" onClick={onEmail}><Mail className="h-4 w-4" />Email</button>
          </div>
        }>
          <DetailItem label="Contact person" value={dash(customer.contact_person)} />
          <DetailItem label="Phone" value={customer.phone || "—"} />
          <DetailItem label="Email" value={dash(customer.email)} />
        </DetailGroup>

        <DetailGroup
          icon={MapPin}
          title="Location"
          footer={<button type="button" className="customer-map-link" onClick={onMap}><MapPin className="h-3.5 w-3.5" />View on map</button>}
        >
          <DetailItem label="Hub" value={dash(customer.hub_name)} />
          <DetailItem label="Area" value={dash(customer.area)} />
          <DetailItem
            label="Coordinates"
            value={<span className="customer-coordinate">{coords(customer.latitude, customer.longitude, 5)} <button type="button" onClick={onCopy} aria-label="Copy coordinates"><Copy className="h-3.5 w-3.5" /></button></span>}
          />
          <DetailItem label="Address" value={dash(customer.address)} />
        </DetailGroup>
      </div>
    </section>
  );
}

function DetailGroup({ icon: Icon, title, children, actions, footer }: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className={cn("customer-detail-group", actions && "customer-detail-group--with-actions")}>
      <div className="customer-detail-group-title"><Icon className="h-4 w-4" /><h3>{title}</h3></div>
      {actions}
      <dl>{children}</dl>
      {footer}
    </section>
  );
}

function DetailItem({ label, value }: { label: string; value: ReactNode }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function RechargeSummaryCard({ customer, latest, billingText, onOpen, onViewAll }: {
  customer: CustomerDetailType;
  latest: CustomerDetailType["recharges"][number] | null;
  billingText: string;
  onOpen: () => void;
  onViewAll: () => void;
}) {
  return (
    <section className="customer-panel customer-recharge-summary">
      <PanelHeading icon={WalletCards} title="Recharge" action={<Button variant="outline" size="sm" onClick={onViewAll}>View all</Button>} />
      {latest ? (
        <div className="customer-recharge-current">
          <div><strong>{formatPeriod(latest.period_month)}</strong><span>{formatDate(latest.paid_on ?? latest.period_due)} · {humanise(latest.method)}</span></div>
          <strong>{inr(latest.amount)}</strong>
          <Badge className={cn("border capitalize", statusClass(latest.status))}>{humanise(latest.status)}</Badge>
        </div>
      ) : (
        <div className="customer-recharge-empty"><CircleDollarSign className="h-5 w-5" /><span>No recharge recorded yet</span></div>
      )}
      <div className="customer-next-recharge">
        <CalendarDays className="h-5 w-5" />
        <div><span>Next recharge</span><strong>{billingText}</strong></div>
        {customer.recharge_amount > 0 && <strong>{inr(customer.recharge_amount)}</strong>}
      </div>
      <Button className="customer-record-recharge" variant="outline" size="sm" onClick={onOpen}><Plus className="h-3.5 w-3.5" /> Record recharge</Button>
    </section>
  );
}

/**
 * Stock SOLD to this customer, reached through the sale (migration 174) — the
 * counterpart to the operator page's "boxes with this operator". Distinct from
 * Machines Installed above: that is equipment sitting on the connection, this is
 * what was sold across the counter, each row opening the unit it names.
 */
function SoldStockPanel({ units, onOpen }: {
  units: NonNullable<CustomerDetailType["sales_units"]>;
  onOpen: (id: number) => void;
}) {
  return (
    <section className="customer-panel customer-machines-panel">
      <PanelHeading icon={Boxes} title={`Stock sold (${units.length})`} description="What this customer has bought." />
      {units.length === 0 ? (
        <EmptyState icon={Boxes} title="No stock sold" detail="Units sold to this customer on a sales order will appear here." />
      ) : (
        <div className="customer-machine-list">
          {units.map((u) => (
            <button key={u.id} type="button" onClick={() => onOpen(u.id)} className="customer-machine-row">
              <Boxes className="h-4 w-4 text-primary" />
              <span className="min-w-0 flex-1 text-left">
                <strong>{u.machine_id}</strong>
                <small>{[u.item_type || u.model, u.serial_no].filter(Boolean).join(" · ") || "Unit"}
                  {u.sold_on ? ` · sold ${formatDate(u.sold_on)}` : ""}{u.sale_code ? ` · ${u.sale_code}` : ""}</small>
              </span>
              <Badge className={cn("border capitalize", statusClass(u.status))}>{humanise(u.status)}</Badge>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function RechargeHistoryPanel({ recharges, onOpen }: { recharges: CustomerDetailType["recharges"]; onOpen: () => void }) {
  // Five rows by default, 10 and 25 in the picker. The picker was left off
  // while paging kept one preference shared with the record lists — resizing a
  // panel here would have resized the Customers table. Card paging remembers
  // its own size now, so it cannot.
  const paging = useCardPagedRows(recharges);

  return (
    <section className="customer-panel customer-recharge-history">
      <PanelHeading icon={WalletCards} title="Recharge History" description="Collections recorded for this customer." action={<Button size="sm" onClick={onOpen}><Plus className="h-3.5 w-3.5" /> Record recharge</Button>} />
      {recharges.length === 0 ? (
        <EmptyState icon={ReceiptIndianRupee} title="No recharge records" detail="Record the first payment when it is collected." />
      ) : (
        <>
          <div className="customer-recharge-list">
            {paging.rows.map((recharge) => <RechargeRow key={recharge.id} recharge={recharge} />)}
          </div>
          {paging.total > CARD_PAGE_SIZES[0] && (
            <PaginationBar
              page={paging.page}
              totalPages={paging.totalPages}
              total={paging.total}
              onPage={paging.setPage}
              perPage={paging.size}
              onPerPage={paging.setSize}
              sizes={CARD_PAGE_SIZES}
              itemLabel="recharges"
            />
          )}
        </>
      )}
    </section>
  );
}

function RechargeRow({ recharge }: { recharge: CustomerDetailType["recharges"][number] }) {
  return (
    <div className="customer-recharge-row">
      <span className="customer-recharge-row-icon"><ReceiptIndianRupee className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1"><strong>{formatPeriod(recharge.period_month)}</strong><small>{formatDate(recharge.paid_on ?? recharge.period_due)} · {humanise(recharge.method)}</small></div>
      <div className="text-right"><strong>{inr(recharge.amount)}</strong><Badge className={cn("border capitalize", statusClass(recharge.status))}>{humanise(recharge.status)}</Badge></div>
    </div>
  );
}

function CustomerDocumentsPanel() {
  return (
    <section className="customer-panel">
      <PanelHeading icon={FileText} title="Documents" description="Customer documents are not currently required or stored by MP TV." />
      <EmptyState icon={FileText} title="No customer document slots" detail="Operator, employee and vehicle documents are managed in their respective records." />
    </section>
  );
}

function EmptyState({ icon: Icon, title, detail }: { icon: LucideIcon; title: string; detail: string }) {
  return <div className="customer-empty"><span><Icon className="h-5 w-5" /></span><strong>{title}</strong><p>{detail}</p></div>;
}

function MessageIcon() {
  return <span className="customer-whatsapp-icon" aria-hidden="true">◔</span>;
}

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th". Only ever called with 1-28. */
function ordinal(n: number): string {
  const suffix = n % 10 === 1 && n !== 11 ? "st"
    : n % 10 === 2 && n !== 12 ? "nd"
      : n % 10 === 3 && n !== 13 ? "rd"
        : "th";
  return `${n}${suffix}`;
}

function rechargeSortDate(recharge: Pick<Recharge, "paid_on" | "period_due" | "period_start" | "period_month">): number {
  const date = recharge.paid_on ?? recharge.period_due ?? recharge.period_start ?? `${recharge.period_month}-01`;
  const value = Date.parse(date);
  return Number.isFinite(value) ? value : 0;
}
