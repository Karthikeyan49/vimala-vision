import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Boxes,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  HardDrive,
  IndianRupee,
  Info,
  PackageCheck,
  PackageOpen,
  ShoppingCart,
  TrendingUp,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { inventoryDashboardApi } from "@/lib/api/mptv/inventoryDashboard";
import { useDataRefresh } from "@/lib/dataRefresh";
import { dash, formatDate, formatPeriod, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import type { InventoryDashboard as Data } from "@/types/mptv/inventoryDashboard";
import "./InventoryDashboard.css";

type Range = 3 | 6 | 12;

/** `440` → `18d 8h`. Hours alone stop meaning anything past about a week. */
const outFor = (hours: number) => {
  if (hours < 48) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
};

/** Inventory lifecycle, reframed as the daily operational console. */
export default function InventoryDashboard() {
  const navigate = useNavigate();
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<Range>(3);

  const load = useCallback(async () => {
    try {
      const res = await inventoryDashboardApi.get();
      setData(res.data);
    } catch (err) {
      toast.error("Could not load the inventory dashboard: " + (err instanceof Error ? err.message : "unknown error"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useDataRefresh(["purchases", "inventory", "stock", "machines", "vehicles", "products"], () => { void load(); });

  if (loading) return <PageLoadingSkeleton />;
  if (!data) return null;

  const { stock, machines, vehicles, maintenance, purchases } = data;
  const lowNonZero = stock.low_stock.filter((item) => item.stock_qty > 0).length;
  const inStockSkus = Math.max(stock.items - stock.out_of_stock - lowNonZero, 0);
  const stockTotal = Math.max(stock.items, 0);
  const purchaseHistory = purchases.trend.map((row) => ({ ...row, label: formatPeriod(row.month) }));
  const trend = purchaseHistory.slice(-range);
  // This small chart belongs only to the current-month spend tile. It keeps a
  // stable six-month context: changing the Purchase spend panel below must not
  // silently redraw a KPI outside that panel.
  const spendSparkline = purchaseHistory.slice(-6).map((row) => row.spend);
  const inwardWaiting = machines.awaiting_inward + vehicles.awaiting_setup;

  const alerts: AlertTile[] = [
    {
      key: "maintenance", icon: AlertTriangle, tone: "critical", title: "Maintenance overdue",
      value: maintenance.overdue_count, detail: maintenance.overdue_count === 1 ? "past its service date" : "past their service date", link: "/inventory/assets",
    },
    {
      key: "machines-out", icon: AlertTriangle, tone: "critical", title: "Assets out too long",
      value: machines.stale_count, detail: `out beyond ${data.stale_hours} hours`, link: "/inventory/assets",
    },
    {
      key: "expiring", icon: AlertTriangle, tone: "warning", title: "Assets expiring",
      value: maintenance.expiring_count, detail: "expire within 30 days", link: "/inventory/assets",
    },
    {
      key: "inward", icon: Info, tone: "info", title: "Waiting to be inwarded",
      value: inwardWaiting, detail: "received but not placed", link: "/inventory/assets",
    },
  ];


  return (
    <div className="inventory-dashboard">
      <header className="inventory-dashboard-header">
        <div>
          <h1>Inventory Dashboard</h1>
          <p>What was bought, what arrived, what is on the shelf, and what is out with somebody.</p>
        </div>
      </header>

      <section className="inventory-alert-grid" aria-label="Inventory alerts">
        {alerts.map((alert) => <AlertCard key={alert.key} alert={alert} onOpen={() => navigate(alert.link)} />)}
      </section>

      <section className="inventory-kpi-grid" aria-label="Inventory key figures">
        <KpiCard icon={Boxes} tone="blue" title="Material on hand" value={inr(stock.value)} detail={`${formatAmount(stock.units)} of ${formatAmount(stock.received)} received`} />
        <KpiCard icon={AlertTriangle} tone="rose" title="Items at zero" value={String(stock.out_of_stock)} detail={stock.out_of_stock ? "Stock-out turns one visit into two" : "Every active item has stock"} />
        <KpiCard icon={Users} tone="blue" title="Out with technicians" value={formatAmount(stock.qty_out)} detail={`${stock.open_issues} issue${stock.open_issues === 1 ? "" : "s"} still open`} />
        <KpiCard icon={IndianRupee} tone="blue" title="Spend this month" value={inr(purchases.spend_month)} detail={`${purchases.orders_month} purchase${purchases.orders_month === 1 ? "" : "s"} received`} trend={spendSparkline} subdued />
      </section>

      <section className="inventory-chart-grid">
        <section className="inventory-panel inventory-spend-panel">
          <PanelHeading icon={TrendingUp} tone="violet" title="Purchase spend" subtitle="Received purchases by month — what actually arrived, not what was asked for" action={
            <label className="inventory-range-control inventory-range-control--panel">
              <CalendarDays className="h-4 w-4" />
              <span>Trend range</span>
              <select
                aria-label="Purchase trend range"
                value={range}
                onChange={(event) => setRange(Number(event.target.value) as Range)}
              >
                <option value="3">Last 3 months</option>
                <option value="6">Last 6 months</option>
                <option value="12">Last 12 months</option>
              </select>
              <ChevronDown className="h-4 w-4" />
            </label>
          } />
          {trend.length === 0 ? (
            <PanelEmpty icon={ShoppingCart} title="No received purchases in this range" detail="The chart will appear once a purchase is inwarded." />
          ) : (
            <div className="inventory-bar-chart">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trend} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} className="fill-muted-foreground" axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11 }} className="fill-muted-foreground" axisLine={false} tickLine={false} tickFormatter={(value: number) => compactMoney(value)} />
                  <Tooltip formatter={(value: number) => inr(value)} contentStyle={{ borderRadius: 10, fontSize: 12, borderColor: "hsl(var(--border))" }} />
                  <Bar dataKey="spend" name="Spend" radius={[5, 5, 0, 0]} fill="hsl(var(--primary))" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="inventory-panel inventory-stock-status">
          <PanelHeading icon={PackageCheck} tone="amber" title="Stock status" action={<Button size="sm" variant="outline" onClick={() => navigate("/inventory/stock")}>View all</Button>} />
          <div className="inventory-stock-status-body">
            <div className="inventory-donut-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={[
                    { name: "In stock", value: inStockSkus },
                    { name: "Running low", value: lowNonZero },
                    { name: "Out of stock", value: stock.out_of_stock },
                  ]} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="88%" paddingAngle={2} stroke="none">
                    <Cell fill="#34b77d" />
                    <Cell fill="#f5ad32" />
                    <Cell fill="#ef476f" />
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="inventory-donut-center"><strong>{stockTotal}</strong><span>Total SKUs</span></div>
            </div>
            <div className="inventory-stock-legend">
              <StockLegend color="green" label="In stock" value={inStockSkus} total={stockTotal} />
              <StockLegend color="amber" label="Running low ≤ 5 left" value={lowNonZero} total={stockTotal} />
              <StockLegend color="rose" label="Out of stock" value={stock.out_of_stock} total={stockTotal} />
            </div>
          </div>
        </section>
      </section>

      <section className="inventory-table-grid">
        <TablePanel
          icon={Wrench}
          tone="violet"
          title="Assets with technicians"
          subtitle={`Out beyond ${data.stale_hours} hours is flagged`}
          action={<Button size="sm" variant="outline" onClick={() => navigate("/inventory/assets")}>View all</Button>}
        >
          <ScrollableX>
            <table className="inventory-table">
              <thead><tr>{["Asset", "With", "Taken out", "Out for"].map((label) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>
                {machines.out.length === 0 && <EmptyTableRow colSpan={4} message="Nothing is out — every unit is accounted for" />}
                {machines.out.map((machine) => (
                  <tr key={machine.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/machines/${machine.id}`))}>
                    <td><strong>{machine.machine_id}</strong><span>{[machine.make, machine.serial_no].filter(Boolean).join(" · ")}</span></td>
                    <td>{dash(machine.employee_name)}</td>
                    <td>{formatDate(machine.moved_at)}</td>
                    <td className={cn(machine.hours_out >= data.stale_hours && "inventory-danger")}>{outFor(machine.hours_out)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
        </TablePanel>

        <TablePanel
          icon={AlertTriangle}
          tone="rose"
          title="Running low (≤ 5 left)"
          subtitle="Five or fewer left" action={<Button size="sm" variant="outline" onClick={() => navigate("/inventory/stock")}>View all</Button>}
        >
          <ScrollableX>
            <table className="inventory-table">
              <thead><tr>{["Item", "SKU", "Left"].map((label) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>
                {stock.low_stock.length === 0 && <EmptyTableRow colSpan={3} message="Nothing is running low" />}
                {stock.low_stock.map((product) => (
                  <tr key={product.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/products/${product.id}`))}>
                    <td><strong>{product.name}</strong></td>
                    <td>{dash(product.sku)}</td>
                    <td className={cn(product.stock_qty <= 0 ? "inventory-danger" : "inventory-warning")}>{product.stock_qty} {product.unit ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
        </TablePanel>
      </section>

      <details className="inventory-more-queues">
        <summary><span><PackageOpen className="h-5 w-5" /> More operational queues</span><ChevronDown className="h-4 w-4" /></summary>
        <div className="inventory-more-grid">
          <TablePanel icon={ClipboardList} tone="blue" title="Vehicles out" subtitle="Open trips, oldest first">
            <ScrollableX>
              <table className="inventory-table"><thead><tr>{["Vehicle", "Driver", "Going to", "Out for"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>
                {vehicles.out.length === 0 && <EmptyTableRow colSpan={4} message="Every vehicle is back at its hub" />}
                {vehicles.out.map((vehicle) => <tr key={vehicle.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/vehicles/${vehicle.id}`))}><td><strong>{vehicle.registration}</strong><span>{[vehicle.make, vehicle.model].filter(Boolean).join(" ")}</span></td><td>{dash(vehicle.employee_name)}</td><td>{dash(vehicle.destination)}</td><td className={cn(vehicle.hours_out >= data.stale_hours && "inventory-danger")}>{outFor(vehicle.hours_out)}</td></tr>)}
              </tbody></table>
            </ScrollableX>
          </TablePanel>
          <TablePanel icon={Wrench} tone="amber" title="Maintenance" subtitle="Overdue first, then due this week">
            <ScrollableX>
              <table className="inventory-table"><thead><tr>{["Unit", "Kind", "Due", "State"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>
                {maintenance.items.length === 0 && <EmptyTableRow colSpan={4} message="Nothing is due in the next thirty days" />}
                {maintenance.items.map((item) => <tr key={`${item.kind}-${item.id}`} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(item.kind === "machine" ? `/machines/${item.id}` : `/vehicles/${item.id}`))}><td><strong>{item.code}</strong><span>{item.label}</span></td><td>{item.kind === "machine" ? "Asset" : "Vehicle"}</td><td>{formatDate(item.due_on)}</td><td><Badge className={cn("border capitalize", statusClass(item.state))}>{item.state === "overdue" ? `${Math.abs(item.days_left)}d overdue` : `in ${item.days_left}d`}</Badge></td></tr>)}
              </tbody></table>
            </ScrollableX>
          </TablePanel>
          <TablePanel icon={ShoppingCart} tone="blue" title="Waiting for delivery" subtitle="Approved purchases that still owe goods">
            <ScrollableX>
              <table className="inventory-table"><thead><tr>{["PR", "Vendor", "Raised", "Waiting"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>
                {purchases.awaiting_receipt.length === 0 && <EmptyTableRow colSpan={4} message="Nothing is waiting on a delivery" />}
                {purchases.awaiting_receipt.map((purchase) => <tr key={purchase.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/purchase-requests/${purchase.id}`))}><td><strong>{purchase.pr_number}</strong><span>{purchase.bill_no}</span></td><td>{dash(purchase.vendor)}</td><td>{formatDate(purchase.request_date)}</td><td className={cn(purchase.days_open > 14 && "inventory-warning")}>{purchase.days_open}d</td></tr>)}
              </tbody></table>
            </ScrollableX>
          </TablePanel>
        </div>
      </details>
    </div>
  );
}

type AlertTile = {
  key: string;
  icon: LucideIcon;
  tone: "critical" | "warning" | "info";
  title: string;
  value: number;
  detail: string;
  link: string;
};

function AlertCard({ alert, onOpen }: { alert: AlertTile; onOpen: () => void }) {
  const Icon = alert.icon;
  return (
    <button type="button" onClick={onOpen} className={`inventory-alert-card inventory-alert-card--${alert.tone}`}>
      <span className="inventory-alert-icon"><Icon className="h-5 w-5" /></span>
      <span className="inventory-alert-copy"><strong>{alert.title}</strong><b>{alert.value}</b><small>{alert.detail}</small></span>
      <ChevronRight className="h-5 w-5" />
    </button>
  );
}

function KpiCard({ icon: Icon, tone, title, value, detail, trend, subdued = false }: {
  icon: LucideIcon;
  tone: "blue" | "rose";
  title: string;
  value: string;
  detail: string;
  trend?: number[];
  subdued?: boolean;
}) {
  return (
    <section className="inventory-kpi-card">
      <span className={`inventory-kpi-icon inventory-kpi-icon--${tone}`}><Icon className="h-5 w-5" /></span>
      <div className="inventory-kpi-copy"><p>{title}</p><strong>{value}</strong><small>{detail}</small></div>
      {trend && <MiniTrend values={trend} muted={subdued} />}
    </section>
  );
}

/**
 * The sparkline on a KPI card — the one Hubs draws.
 *
 * A stroke with a tinted area closed underneath it, on Hubs' 94x48 grid, so
 * the two rows are the same drawing and not two takes on the idea. The fill is
 * what gives the card a horizon; without it a row of four cards reads as four
 * numbers floating on white.
 *
 * The flat case keeps its own answer: fewer than two points, or every point
 * identical, has no shape to draw and gets a rule where the line would be.
 * Inventing a slope for a flat series would be drawing a trend that is not
 * there — see "Items at zero", which is deliberately, permanently flat.
 */
function MiniTrend({ values, muted }: { values: number[]; muted: boolean }) {
  if (values.length < 2 || values.every((value) => value === values[0])) {
    return <span className={cn("inventory-mini-baseline", muted && "is-muted")} aria-hidden="true" />;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  const points = values
    .map((value, index) => `${(index / Math.max(values.length - 1, 1)) * 88 + 2},${43 - ((value - min) / spread) * 34}`)
    .join(" ");
  return (
    <svg className={cn("inventory-mini-trend", muted && "is-muted")} viewBox="0 0 94 48" aria-hidden="true">
      <polyline points={points} />
      <path d={`M2 44 L${points.split(" ").join(" L")} L90 48 L2 48 Z`} />
    </svg>
  );
}

function PanelHeading({ icon: Icon, tone, title, subtitle, action }: {
  icon: LucideIcon;
  tone: "blue" | "violet" | "amber" | "rose";
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return <div className="inventory-panel-heading"><span className={`inventory-panel-icon inventory-panel-icon--${tone}`}><Icon className="h-5 w-5" /></span><div className="min-w-0 flex-1"><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function TablePanel({ icon, tone, title, subtitle, action, children }: {
  icon: LucideIcon;
  tone: "blue" | "violet" | "amber" | "rose";
  title: string;
  subtitle: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return <section className="inventory-panel inventory-table-panel"><PanelHeading icon={icon} tone={tone} title={title} subtitle={subtitle} action={action} />{children}</section>;
}

function PanelEmpty({ icon: Icon, title, detail }: { icon: LucideIcon; title: string; detail: string }) {
  return <div className="inventory-panel-empty"><span><Icon className="h-5 w-5" /></span><strong>{title}</strong><p>{detail}</p></div>;
}

function StockLegend({ color, label, value, total }: { color: "green" | "amber" | "rose"; label: string; value: number; total: number }) {
  return <div className="inventory-stock-legend-row"><span className={`inventory-legend-dot inventory-legend-dot--${color}`} /><span className="flex-1">{label}</span><strong>{value}</strong><small>{percent(value, total)}</small></div>;
}

function percent(value: number, total: number): string {
  if (total <= 0) return "0%";
  const ratio = (value / total) * 100;
  return `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}%`;
}

function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? value.toLocaleString("en-IN") : value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function compactMoney(value: number): string {
  if (value >= 100000) return `${(value / 100000).toFixed(1)}L`;
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}
