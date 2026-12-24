import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, BarChart3, CalendarDays, CheckCircle2, CreditCard, FileText, IndianRupee, Info,
  Loader2, MapPin, Pencil, Phone, Plus, Receipt, Search, Save, UserRound, Wallet, Hourglass,
  PhoneCall,
} from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis, YAxis,
} from "recharts";
import { toast } from "sonner";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { FormPage } from "@/components/FormPage";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { customerApi } from "@/lib/api/mptv/customers";
import { rechargeApi } from "@/lib/api/mptv/recharges";
import {
  currentPeriod, dash, formatDate, formatPeriod, humanise, inr, recentPeriods, todayIso,
} from "@/lib/mptv";
import {
  collectionTotals, STATE_ORDER, toCollectionRows, type CollectionRow, type CollectionState,
} from "@/lib/rechargeCollections";
import { cn } from "@/lib/utils";
import { type ExportColumn } from "@/lib/exportCsv";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { ListAvatar } from "@/components/ListAvatar";
import { SortableHeader } from "@/components/SortableHeader";
import { StatCard } from "@/components/StatCard";
import { TabStatusBar } from "@/components/TabStatusBar";
import type { Customer } from "@/types/mptv/customers";
import type { FollowUpEntry, Recharge, RechargeFollowUp, RechargeSummaryRow } from "@/types/mptv/recharges";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { PaginationBar } from "@/components/PaginationBar";
import { usePagedRows } from "@/hooks/usePagedRows";
import { useClientSort } from "@/hooks/useClientSort";
import "./Recharges.css";

/**
 * Recharge (req.md §8).
 *
 * §8.1 — MP TV collects from Direct Customers ONLY. An Operator's own customers
 * are never billed by MP TV and never appear here. The customer picker on the
 * form only offers Direct customers, and the server rejects anything else.
 *
 * §8.2 — this page answers the one question the client asked: for a month, who
 * has recharged, who has not, and how much is owed.
 *
 * It is laid out like Sales Orders on purpose: figures across the top, then one
 * list with a search, filters and sortable columns, and the money in plain
 * columns — monthly amount, paid, still owed. The page used to be two tabs of
 * customers under a donut and a trend chart; it showed WHO but never HOW MUCH,
 * so it could not stand in for the billing software the office actually runs.
 */

/** Quick filters above the list. The counts ride on the tabs. */
type View = "all" | "unpaid" | "overdue" | "pending" | "paid";

const STATE_LABEL: Record<CollectionState, string> = {
  paid: "Paid", pending: "Pending", overdue: "Overdue", due: "Not due yet",
};
const STATE_STYLE: Record<CollectionState, string> = {
  paid:    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20",
  pending: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20",
  overdue: "bg-red-50 text-red-600 border-red-200 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/20",
  due:     "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/20",
};

const IN_VIEW: Record<View, (row: CollectionRow) => boolean> = {
  all:     () => true,
  unpaid:  (row) => row.state !== "paid",
  overdue: (row) => row.state === "overdue",
  pending: (row) => row.state === "pending",
  paid:    (row) => row.state === "paid",
};

export default function Recharges() {
  const navigate = useNavigate();
  const [view, setView] = useState<View>("unpaid");
  const [followUp, setFollowUp] = useState<RechargeFollowUp | null>(null);
  const [fuLoading, setFuLoading] = useState(true);
  const [summary, setSummary] = useState<RechargeSummaryRow[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [trendMonths, setTrendMonths] = useState("6");

  // In the URL, so a month can be linked to, reloaded and reached with Back.
  const [params, setParams] = useSearchParams();
  const period = params.get("period") || currentPeriod();
  const setPeriod = (value: string) => {
    const next = new URLSearchParams(params);
    next.set("period", value);
    setParams(next, { replace: true });
  };

  const loadFollowUp = useCallback(async () => {
    setFuLoading(true);
    try {
      const response = await rechargeApi.followUp(period);
      setFollowUp(response.data);
    } catch (error) {
      toast.error("Failed to load recharges: " + (error instanceof Error ? error.message : "Unknown error"));
    } finally {
      setFuLoading(false);
    }
  }, [period]);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    try {
      const response = await rechargeApi.summary(12);
      setSummary(response.data ?? []);
    } catch (error) {
      toast.error("Failed to load collection trend: " + (error instanceof Error ? error.message : "Unknown error"));
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  const reload = () => {
    loadFollowUp();
    loadSummary();
  };

  useEffect(() => { loadFollowUp(); }, [loadFollowUp]);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  useDataRefresh(["recharges", "payments", "ledger"], reload);

  /**
   * Record a recharge against a customer who has not paid.
   *
   * The prefill travels in the URL, so this link can be copied, reloaded, and
   * reached with Back like anything else.
   */
  const openRecord = (entry: FollowUpEntry) => {
    const next = new URLSearchParams({ customer: String(entry.id) });
    if (entry.period_start) next.set("period_start", entry.period_start);
    if (entry.period_due) next.set("period_due", entry.period_due);
    if (entry.expected != null && entry.expected > 0) next.set("amount", String(entry.expected));
    // How far behind they are, so the form can offer to collect for all of it.
    // A customer fifteen months in arrears rarely pays one month.
    if (entry.unpaid_months > 0) next.set("unpaid_months", String(entry.unpaid_months));
    // The oldest month still owed: a payment settles arrears from there, not
    // from whichever month is on screen.
    if (entry.arrears_from) next.set("arrears_from", entry.arrears_from);
    navigate(`/recharges/new?${next.toString()}`);
  };

  const markPaid = async (id: number) => {
    try {
      await rechargeApi.update(id, { status: "paid" });
      toast.success("Marked paid");
      publishDataChange("recharges", "payments", "ledger");
      reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update");
    }
  };

  const direct = followUp?.direct_customers;
  const today = todayIso();
  const rows = useMemo(
    () => toCollectionRows([...(direct?.not_done ?? []), ...(direct?.done ?? [])], today),
    [direct, today],
  );
  const totals = useMemo(() => collectionTotals(rows), [rows]);
  const collected = direct?.collected ?? 0;
  const paidRate = totals.customers > 0 ? Math.round((totals.paid / totals.customers) * 100) : 0;

  const chartData = useMemo(
    () => summary.slice(-Number(trendMonths)).map((row) => ({ ...row, month: shortPeriod(row.period_month) })),
    [summary, trendMonths],
  );

  const [exportOpen, setExportOpen] = useState(false);
  /* One file with everybody in it and the state as a column. Exporting only the
     visible list would answer half of what the report is opened to answer. */
  const exportColumns: ExportColumn<CollectionRow>[] = [
    { key: "customer_code", label: "Customer ID", value: (row) => row.customer_code },
    { key: "code", label: "Code", value: (row) => row.code },
    { key: "name", label: "Customer", value: (row) => row.name },
    { key: "phone", label: "Phone", value: (row) => row.phone },
    { key: "area", label: "Area", value: (row) => row.area },
    { key: "period", label: "Month", value: () => formatPeriod(period) },
    { key: "due", label: "Due date", value: (row) => row.period_due },
    { key: "monthly", label: "Monthly amount", value: (row) => row.monthly ?? "" },
    { key: "behind", label: "Months behind", value: (row) => String(row.unpaid_months) },
    { key: "owed", label: "Still owed", value: (row) => row.owed ?? "" },
    { key: "paid_amount", label: "Paid", value: (row) => (row.status === "paid" ? row.amount ?? "" : "") },
    { key: "paid", label: "Paid on", value: (row) => row.paid_on },
    { key: "method", label: "Method", value: (row) => row.method },
    { key: "state", label: "Status", value: (row) => STATE_LABEL[row.state] },
    { key: "hub", label: "Hub", value: (row) => row.hub_name ?? "", offByDefault: true },
    { key: "customer_type", label: "Type", value: (row) => row.customer_type ?? "", offByDefault: true },
    { key: "cycle_from", label: "Cycle from", value: (row) => row.period_start ?? "", offByDefault: true },
    { key: "last_paid", label: "Last paid month", value: (row) => row.last_paid_period ?? "", offByDefault: true },
  ];

  return (
    <RecordListPage>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Recharge</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Who has recharged, who is pending, and what is outstanding. MP TV collects from Direct Customers only.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-40" aria-label="Recharge month">
              <CalendarDays className="h-4 w-4" /><SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {recentPeriods(18).map((value) => <SelectItem key={value} value={value}>{formatPeriod(value)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={() => navigate("/recharges/new")}>
            <Plus className="h-4 w-4" /> Record Recharge
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More recharge actions" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {fuLoading ? Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-[104px] rounded-xl" />) : (
          <>
            <StatCard title="Pending recharges" value={totals.notPaid.toLocaleString("en-IN")}
                      subtitle={totals.dueThisMonth > 0
                        ? `${inr(totals.dueThisMonth)} due for ${formatPeriod(period)}`
                        : `of ${totals.customers.toLocaleString("en-IN")} customers`}
                      icon={Hourglass} accent="amber"
                      subtitleColor={totals.notPaid > 0 ? "primary" : "muted"} />
            <StatCard title="Outstanding" value={inr(totals.owed)}
                      subtitle={totals.owedUnknown > 0
                        ? `${totals.owedUnknown.toLocaleString("en-IN")} with no amount set`
                        : totals.behindTwoPlus > 0 ? "including earlier months" : "nothing outstanding"}
                      icon={Wallet} accent="rose"
                      subtitleColor={totals.owed > 0 || totals.owedUnknown > 0 ? "primary" : "muted"} />
            <StatCard title="Collected" value={inr(collected)}
                      subtitle={`${totals.paid.toLocaleString("en-IN")} of ${totals.customers.toLocaleString("en-IN")} paid · ${paidRate}%`}
                      icon={IndianRupee} accent="emerald" />
            <StatCard title="Behind 2+ months" value={totals.behindTwoPlus.toLocaleString("en-IN")}
                      subtitle={totals.longestBehind > 1 ? `longest ${totals.longestBehind} months` : "nobody this far behind"}
                      icon={PhoneCall} accent="violet"
                      subtitleColor={totals.behindTwoPlus > 0 ? "primary" : "muted"} />
          </>
        )}
      </div>

      <CollectionList
        rows={rows}
        loading={fuLoading}
        view={view}
        onView={setView}
        totals={totals}
        period={period}
        onRecord={openRecord}
        onMarkPaid={markPaid}
        onOpenRecharge={(id) => navigate(`/recharges/${id}`)}
        onEditRecharge={(id) => navigate(`/recharges/${id}/edit`)}
        onSetAmount={(customerId) => navigate(`/customers/${customerId}/edit`)}
      />

      <section className="bg-card rounded-xl border shadow-sm" aria-label="Collections trend">
        <div className="p-4 border-b flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
            <div>
              <h2 className="text-base font-semibold text-card-foreground">Collections trend</h2>
              <p className="text-xs text-muted-foreground">Amount collected from direct customers each month</p>
            </div>
          </div>
          <Select value={trendMonths} onValueChange={setTrendMonths}>
            <SelectTrigger className="w-40" aria-label="Trend range"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="3">Last 3 months</SelectItem>
              <SelectItem value="6">Last 6 months</SelectItem>
              <SelectItem value="12">Last 12 months</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="h-56 p-4">
          {summaryLoading ? <Skeleton className="h-full w-full" /> : chartData.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <BarChart3 className="h-6 w-6" aria-hidden /><span>No collection history yet</span>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 12, right: 10, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} />
                <RechartsTooltip formatter={(value: number) => [inr(value), "Collected"]} cursor={{ fill: "hsl(var(--muted) / 0.5)" }} />
                <Bar dataKey="collected" fill="hsl(var(--primary))" radius={[5, 5, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-recharges"
        title="Recharge collection"
        filename={`mptv-recharge-${period}`}
        columns={exportColumns}
        rows={rows}
        totalRows={rows.length}
        dateRange={{ label: "Due date", value: (row) => row.period_due }}
      />
    </RecordListPage>
  );
}

function shortPeriod(value: string): string {
  const date = new Date(`${value}-01T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: "short" });
}

/**
 * The list: one row per customer for the month, with the money in plain columns.
 *
 * Search and the three filters narrow whatever the tab shows; the tab counts do
 * not move with them, because a count that changed as you typed would stop
 * meaning "how many are in this tab".
 */
function CollectionList({
  rows, loading, view, onView, totals, period,
  onRecord, onMarkPaid, onOpenRecharge, onEditRecharge, onSetAmount,
}: {
  rows: CollectionRow[];
  loading: boolean;
  view: View;
  onView: (view: View) => void;
  totals: ReturnType<typeof collectionTotals>;
  period: string;
  onRecord: (entry: FollowUpEntry) => void;
  onMarkPaid: (rechargeId: number) => void;
  onOpenRecharge: (rechargeId: number) => void;
  onEditRecharge: (rechargeId: number) => void;
  onSetAmount: (customerId: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [area, setArea] = useState("all");
  const [behind, setBehind] = useState("all");
  const [amountSet, setAmountSet] = useState("all");

  const areas = useMemo(
    () => Array.from(new Set(rows.map((row) => row.area).filter(Boolean))).sort(),
    [rows],
  );

  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (!IN_VIEW[view](row)) return false;
      // Both codes. Whoever is chasing a payment is given whichever one the
      // customer has to hand — CUS-0006 off a screen, or the code on the box.
      if (search && ![row.code, row.customer_code, row.name, row.phone, row.area]
        .some((value) => value?.toLowerCase().includes(search))) return false;
      if (area !== "all" && row.area !== area) return false;
      // Banded, because the decision changes at the bands and not at every
      // month: one is a reminder, a few is a phone call, many is a conversation
      // about the connection.
      if (behind === "1" && row.unpaid_months !== 1) return false;
      if (behind === "2" && !(row.unpaid_months >= 2 && row.unpaid_months <= 3)) return false;
      if (behind === "4" && row.unpaid_months < 4) return false;
      if (amountSet === "missing" && row.monthly !== null) return false;
      return true;
    });
  }, [rows, view, query, area, behind, amountSet]);

  /*
   * Opens on the customer furthest behind — for a debt, the oldest is the one
   * with the most months on it, and the top of the list is the next phone call.
   * Amount columns sort on the number they print, so "—" never sorts as zero
   * among real figures.
   */
  const sorting = useClientSort<CollectionRow>(
    filtered,
    {
      name:   (row) => row.name,
      area:   (row) => row.area,
      due:    (row) => row.period_due,
      monthly: (row) => row.monthly ?? -1,
      behind: (row) => row.unpaid_months,
      paid:   (row) => (row.status === "paid" ? row.amount ?? 0 : -1),
      owed:   (row) => row.owed ?? -1,
      state:  (row) => STATE_ORDER[row.state],
    },
    "behind",
    "desc",
  );
  const paging = usePagedRows(sorting.sorted);
  // Nothing has been paid on a "Not paid" list, so a column of dashes would only
  // push the buttons off the screen.
  const showPaid = view === "paid" || view === "all";
  const columns = showPaid ? 9 : 8;

  const filtersOn = query !== "" || area !== "all" || behind !== "all" || amountSet !== "all";
  const clear = () => { setQuery(""); setArea("all"); setBehind("all"); setAmountSet("all"); };

  const tabs = [
    { value: "unpaid" as View,  label: "Not paid", count: totals.notPaid },
    { value: "overdue" as View, label: "Overdue",  count: totals.overdue },
    ...(totals.pending > 0 ? [{ value: "pending" as View, label: "Recorded, awaiting payment", count: totals.pending }] : []),
    { value: "paid" as View,    label: "Paid",     count: totals.paid },
    { value: "all" as View,     label: "All",      count: totals.customers },
  ];

  return (
    <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
      <div className="p-4 border-b space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">
            {filtered.length.toLocaleString("en-IN")} {filtered.length === 1 ? "customer" : "customers"}
            <span className="ml-2 text-sm font-normal text-muted-foreground">· {formatPeriod(period)}</span>
          </h2>
          <TabStatusBar tabs={tabs} active={view} onSelect={onView} />
        </div>

        {totals.noAmount > 0 && amountSet !== "missing" && (
          <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            <span>
              <strong>{totals.noAmount.toLocaleString("en-IN")}</strong> of {totals.customers.toLocaleString("en-IN")} customers have no monthly amount set,
              so what they owe cannot be added up.
            </span>
            <Button variant="link" size="sm" className="h-auto p-0 text-amber-900 dark:text-amber-200"
                    onClick={() => { setAmountSet("missing"); onView("all"); }}>
              Show them
            </Button>
          </div>
        )}

        <div data-list-filters="" className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-9 w-full sm:w-80"
              aria-label="Search customers"
              placeholder="Code, customer ID, name, phone or area…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Select value={area} onValueChange={setArea}>
            <SelectTrigger className="w-full sm:w-44" aria-label="Filter by area"><SelectValue placeholder="All areas" /></SelectTrigger>
            <SelectContent searchPlaceholder="Search areas…" emptyText="No area matches">
              <SelectItem value="all">All areas</SelectItem>
              {areas.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={behind} onValueChange={setBehind}>
            <SelectTrigger className="w-full sm:w-44" aria-label="Filter by months behind"><SelectValue placeholder="Any arrears" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any arrears</SelectItem>
              <SelectItem value="1">1 month behind</SelectItem>
              <SelectItem value="2">2 to 3 months</SelectItem>
              <SelectItem value="4">4 months or more</SelectItem>
            </SelectContent>
          </Select>
          <Select value={amountSet} onValueChange={setAmountSet}>
            <SelectTrigger className="w-full sm:w-44" aria-label="Filter by monthly amount"><SelectValue placeholder="Any amount" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any amount</SelectItem>
              <SelectItem value="missing">No amount set</SelectItem>
            </SelectContent>
          </Select>
          {filtersOn && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
        </div>
      </div>

      <ScrollableX>
        {/* px-3, not the lists' px-4: nine columns of money and dates are wider
            than the page at a normal laptop width, and a clipped Record button
            is worse than a slightly tighter table. */}
        <table className="w-full text-sm [&_td]:px-3 [&_th]:px-3 [&_th>button]:px-3">
          <thead>
            <tr className="border-b bg-muted/50">
              <SortableHeader label="Customer" sortKey="name"    activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} />
              <SortableHeader label="Area"     sortKey="area"    activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} />
              <SortableHeader label="Due"      sortKey="due"     activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} />
              <SortableHeader label="Monthly"  sortKey="monthly" activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} align="right" />
              <SortableHeader label="Behind"   sortKey="behind"  activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} />
              {showPaid && <SortableHeader label="Paid" sortKey="paid" activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} align="right" />}
              <SortableHeader label="Owed" sortKey="owed"  activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} align="right" />
              <SortableHeader label="Status"   sortKey="state"   activeSort={sorting.sort} dir={sorting.dir} onSort={sorting.toggleSort} />
              <SortableHeader label="" />
            </tr>
          </thead>
          <tbody>
            {loading && Array.from({ length: 6 }).map((_, index) => (
              <tr key={index} className="border-b">
                {Array.from({ length: columns }).map((__, cell) => (
                  <td key={cell} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                ))}
              </tr>
            ))}

            {!loading && filtered.length === 0 && (
              <EmptyTableRow
                colSpan={columns}
                message={filtersOn
                  ? "No customers match these filters"
                  : view === "paid" ? "Nobody has paid for this month yet"
                  : view === "all" ? "No active customers"
                  : "Nothing to chase for this month"}
              />
            )}

            {!loading && paging.rows.map((row) => (
              <tr key={`${row.id}-${row.period_start ?? ""}`} className="border-b hover:bg-muted/30 transition-colors">
                <td className="py-3 px-4 text-card-foreground">
                  <div data-list-cell="">
                    <ListAvatar name={row.name} id={row.id} />
                    <p>
                      <strong>{dash(row.name)}</strong>
                      <small>{[(row.code ?? "").trim() || row.customer_code, row.phone].filter(Boolean).join(" · ")}</small>
                    </p>
                  </div>
                </td>
                <td className="py-3 px-4 text-card-foreground">
                  {dash(row.area)}
                  {/* The hub, only when it says something the area does not. */}
                  {row.hub_name && row.hub_name !== row.area && (
                    <small className="block text-xs text-muted-foreground">{row.hub_name}</small>
                  )}
                </td>
                <td className={cn("py-3 px-4 whitespace-nowrap",
                                  row.state === "overdue" ? "text-destructive font-medium" : "text-muted-foreground")}>
                  {row.period_due ? formatDate(row.period_due) : "—"}
                </td>
                <td className="py-3 px-4 text-right tabular-nums">
                  {row.monthly !== null
                    ? <span className="text-card-foreground">{inr(row.monthly)}</span>
                    : <button type="button" className="text-xs font-medium text-warning underline-offset-2 hover:underline"
                              title="Set this customer's monthly amount"
                              onClick={() => onSetAmount(row.id)}>Not set</button>}
                </td>
                <td className="py-3 px-4">
                  {row.state === "paid" ? <span className="text-muted-foreground">—</span> : (
                    <span className="block leading-tight">
                      <strong className={cn("text-sm", row.unpaid_months >= 4 ? "text-destructive" : row.unpaid_months >= 2 ? "text-warning" : "text-card-foreground")}>
                        {row.unpaid_months} {row.unpaid_months === 1 ? "month" : "months"}
                      </strong>
                      <small className="block text-xs text-muted-foreground">
                        {row.last_paid_period ? `last paid ${formatPeriod(row.last_paid_period)}` : "never paid"}
                      </small>
                    </span>
                  )}
                </td>
                {showPaid && (
                  <td className="py-3 px-4 text-right tabular-nums">
                    {row.state === "paid" ? (
                      <span className="block leading-tight">
                        <span className="text-card-foreground">
                          {row.amount !== null ? inr(row.amount) : "—"}
                        </span>
                        <small className="block text-xs text-muted-foreground">
                          {row.covered_months && row.covered_months > 1
                            ? `part of ${row.covered_months} months`
                            : [row.paid_on ? formatDate(row.paid_on) : null, row.method ? humanise(row.method) : null].filter(Boolean).join(" · ")}
                        </small>
                      </span>
                    ) : <span className="text-muted-foreground">—</span>}
                  </td>
                )}
                <td className={cn("py-3 px-4 text-right tabular-nums font-medium",
                                  row.state === "paid" ? "text-muted-foreground" : row.owed === null ? "text-muted-foreground" : "text-warning")}>
                  {/* No amount, no sum — the Monthly column already says "Not set", so
                      this one stays a dash rather than say it twice. */}
                  {row.state === "paid" || row.owed === null ? "—" : inr(row.owed)}
                </td>
                <td className="py-3 px-4">
                  <Badge className={cn("border", STATE_STYLE[row.state])}>{STATE_LABEL[row.state]}</Badge>
                </td>
                <td className="py-3 px-4">
                  <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                    {row.state === "paid" ? (
                      /* View and Edit only. Deleting a received payment is not
                         offered from a list: the row exists because money changed
                         hands, and removing it erases that record and silently
                         restates the month's collection. A payment recorded wrongly
                         is corrected by editing it. */
                      row.recharge_id === null ? <span className="text-muted-foreground">—</span> : (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => onOpenRecharge(row.recharge_id!)}>View</Button>
                          <Button variant="ghost" size="icon" aria-label={`Edit the recharge for ${row.name}`}
                                  onClick={() => onEditRecharge(row.recharge_id!)}><Pencil className="h-4 w-4" /></Button>
                        </>
                      )
                    ) : row.state === "pending" && row.recharge_id !== null ? (
                      /* Recorded but not settled — the money is promised, not in. */
                      <>
                        <Button size="sm" variant="ghost" onClick={() => onOpenRecharge(row.recharge_id!)}>View</Button>
                        <Button size="sm" variant="outline" onClick={() => onMarkPaid(row.recharge_id!)}>Mark paid</Button>
                      </>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => onRecord(row)}>Record</Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableX>

      {!loading && paging.total > 0 && (
        <div className="border-t px-4 py-3">
          <PaginationBar
            page={paging.page}
            totalPages={paging.totalPages}
            total={paging.total}
            onPage={paging.setPage}
            perPage={paging.size}
            onPerPage={paging.setSize}
            itemLabel="customers"
          />
        </div>
      )}
    </div>
  );
}

/** "2024-04" + 5 → "2024-09". Month arithmetic, so December rolls the year. */
function addMonths(period: string, n: number): string {
  const [year, month] = period.split("-").map(Number);
  if (!year || !month) return period;
  const at = new Date(year, month - 1 + n, 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
}


const EMPTY = {
  customer_id: "",
  period_month: currentPeriod(),
  amount: "",
  paid_on: todayIso(),
  method: "cash",
  status: "paid",
  reference_no: "",
  notes: "",
};

function RechargeForm({ open, onOpenChange, item, prefill, defaultPeriod, onSuccess }: {
  /** Kept: the effects below use it to know when to (re)load their pickers. */
  open: boolean;
  /** Called with false to leave — the page routes navigate away. */
  onOpenChange: (v: boolean) => void;
  item?: Recharge | null;
  prefill?: {
    payerId?: number;
    periodStart?: string | null;
    periodDue?: string | null;
    amount?: number | null;
    /** How many months this customer is behind, from the follow-up row. */
    unpaidMonths?: number | null;
    /** The oldest month still owed — where this payment starts settling. */
    arrearsFrom?: string | null;
  } | null;
  defaultPeriod: string;
  onSuccess: () => void;
}) {
  const [form, setForm]           = useState(EMPTY);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [saving, setSaving]       = useState(false);
  /**
   * How many months this payment covers.
   *
   * A customer fifteen months behind almost never hands over fifteen months at
   * once — they clear ten and promise the rest. The form only ever asked for a
   * rupee figure, so the desk multiplied the monthly rate by however many
   * months had been agreed and typed the answer, which is arithmetic done in
   * somebody's head at a counter and the easiest thing on this page to get
   * wrong by a factor of one month.
   *
   * Picking the months fills the amount in; the amount stays editable, because
   * a part payment towards ten months is still a real thing that happens.
   */
  const [months, setMonths]       = useState(1);

  const selectedCustomer = useMemo(
    () => customers.find((customer) => String(customer.id) === form.customer_id) ?? null,
    [customers, form.customer_id],
  );

  /** The standing monthly figure. 0 means nobody has set one on the customer. */
  const monthly = Number(selectedCustomer?.recharge_amount ?? 0);
  const unpaidMonths = Math.max(0, Math.floor(prefill?.unpaidMonths ?? 0));
  /*
   * The choices offered.
   *
   * Everything from one month up to however far behind they are — 24 is a cap
   * on the list, not on the arrears, and a longer debt still offers its own
   * full figure at the end.
   */
  const monthOptions = useMemo(() => {
    const top = Math.min(Math.max(unpaidMonths, 1), 24);
    const out = Array.from({ length: top }, (_, i) => i + 1);
    if (unpaidMonths > 24) out.push(unpaidMonths);
    return out;
  }, [unpaidMonths]);

  /*
   * WHICH months this payment settles, and what is left after it.
   *
   * A part payment clears the oldest arrears first — six months handed over
   * by a customer thirty months behind settles the first six of those thirty,
   * not the six starting from whatever month the register was showing. The
   * form used to say only "6 months", so the two readings were
   * indistinguishable until after saving, when the customer moved to Paid and
   * the remaining twenty-four had quietly stopped existing.
   */
  /** True once this payment is clearing a debt rather than the viewed month. */
  const settlesArrears = Boolean(
    prefill?.arrearsFrom
    && prefill.periodStart
    && prefill.arrearsFrom < prefill.periodStart.slice(0, 7),
  );

  const coverage = useMemo(() => {
    // Only when the first unpaid month is actually known — which it is when
    // the form was opened from a follow-up row, and is not when a customer
    // was picked from a blank form. Guessing it from the Period box would put
    // a confident sentence in front of the desk that the server then
    // contradicts, which is the failure this note exists to prevent.
    const from = prefill?.arrearsFrom;
    if (!from) return null;
    return {
      from,
      to: addMonths(from, months - 1),
      left: Math.max(0, unpaidMonths - months),
    };
  }, [prefill?.arrearsFrom, months, unpaidMonths]);

  /** Picking months rewrites the amount. Typing in the amount does not undo it. */
  const setMonthsAndAmount = (n: number) => {
    setMonths(n);
    if (monthly > 0) setForm((f) => ({ ...f, amount: String(Number((monthly * n).toFixed(2))) }));
  };

  useEffect(() => {
    if (!open) return;
    // `belongs_to` went with migration 116 — every customer is MP TV's own, and
    // every one of them is billable.
    customerApi.list({ status: "active", per_page: "all" })
      .then((r) => setCustomers(r.data ?? []))
      .catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (item) {
      setForm({
        customer_id: item.customer_id ? String(item.customer_id) : "",
        period_month: item.period_month,
        amount: String(item.amount),
        paid_on: item.paid_on ?? "",
        method: item.method,
        status: item.status,
        reference_no: item.reference_no ?? "",
        notes: item.notes ?? "",
      });
      // Reopen on what was agreed, not on 1 — saving an edit would otherwise
      // quietly reset a seventeen-month settlement to a single month.
      setMonths(Math.max(1, item.months_covered ?? 1));
    } else {
      // Offered, not assumed: the whole arrears is the most likely intent when
      // somebody opens this from a fifteen-month row, and it is one click to
      // change. `expected` from the follow-up row is one month's figure, so the
      // amount is scaled to match the months being offered.
      const owedMonths = Math.max(1, Math.floor(prefill?.unpaidMonths ?? 1));
      setMonths(owedMonths);
      setForm({
        ...EMPTY,
        // The oldest month owed, when there is one. Opening on the month the
        // register happened to be showing made the Period box disagree with
        // the cycle the payment was recorded against.
        period_month: prefill?.arrearsFrom
          || (prefill?.periodStart ? prefill.periodStart.slice(0, 7) : defaultPeriod),
        customer_id: prefill?.payerId ? String(prefill.payerId) : "",
        amount: prefill?.amount ? String(Number((prefill.amount * owedMonths).toFixed(2))) : "",
        paid_on: todayIso(),
      });
    }
  }, [item, open, prefill, defaultPeriod]);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));

  // Plan-driven amount: when the customer has a standing figure (their plan
  // rate), the amount is that rate × months and is not typed. Recompute whenever
  // the customer or the month count changes. Editing keeps the saved figure.
  useEffect(() => {
    if (item) return;
    if (monthly > 0) {
      setForm((f) => ({ ...f, amount: String(Number((monthly * months).toFixed(2))) }));
    }
  }, [monthly, months, item]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!form.customer_id) { toast.error("Select the customer who paid"); return; }
    if (!form.period_month) { toast.error("Period is required"); return; }
    const amount = Number(form.amount);
    if (!(amount > 0)) { toast.error("Amount must be greater than 0"); return; }

    const payload = {
      customer_id: Number(form.customer_id),
      period_month: form.period_month,
      /*
       * The exact cycle, when the follow-up row's cycle is the one being
       * settled. It is not, once the customer is in arrears: the row belongs
       * to the month being viewed, while the money pays the oldest month
       * still owed. Sending the viewed cycle then told the server to file the
       * payment forward of the debt, which is what made the debt disappear.
       * The server re-anchors either way; this stops the two disagreeing.
       */
      ...(prefill?.periodStart && !settlesArrears
        ? { period_start: prefill.periodStart, period_due: prefill.periodDue ?? undefined }
        : {}),
      amount,
      // What the months picker actually MEANT. It has always scaled the amount
      // and then been discarded, which is how a 17-of-18-month payment left the
      // customer looking settled.
      months_covered: months,
      paid_on: form.paid_on || null,
      method: form.method as Recharge["method"],
      status: form.status as Recharge["status"],
      reference_no: form.reference_no.trim(),
      notes: form.notes.trim(),
    };

    setSaving(true);
    try {
      if (item) {
        await rechargeApi.update(item.id, payload);
        toast.success("Recharge updated");
      } else {
        /*
         * Which months this actually settled, read back off the saved row.
         *
         * Off the SERVER's answer, not the form's: arrears are filed against
         * the oldest month owed, and on the blank form — where no follow-up
         * row said which month that is — only the server knows. "Recharge
         * recorded" on its own let a part payment read as a full one until
         * the customer failed to appear in the Paid tab.
         */
        const saved = (await rechargeApi.create(payload)).data;
        const from = saved?.period_month ?? null;
        const span = from
          ? ` — ${formatPeriod(from)}${months > 1 ? ` to ${formatPeriod(addMonths(from, months - 1))}` : ""}`
          : "";
        const owing = coverage && coverage.left > 0
          ? `. ${coverage.left} month${coverage.left === 1 ? "" : "s"} still owed.`
          : "";
        toast.success(`Recharge recorded${span}${owing}`);
      }
      publishDataChange("recharges", "payments", "ledger");
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  // No Dialog. Both routes that reach this form are pages now, so the shell is
  // plain markup — the CSS already targets h2/p inside .recharge-form-header,
  // which is exactly what DialogTitle/DialogDescription used to render as, so
  // the bespoke design survives the swap untouched.
  return (
      <div className="recharge-form-dialog is-page">
        <div className="recharge-form-header">
          <div className="recharge-form-mark" aria-hidden="true">
            <Receipt />
            <span><IndianRupee /></span>
            <i><Plus /></i>
          </div>
          <div>
            <h2>{item ? "Edit Recharge" : "Record Recharge"}</h2>
            <p>{item ? "Update the recharge details recorded for this customer." : "Enter the recharge details collected from the customer."}</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="recharge-form">
          <div className="recharge-form-body">
            <section className="recharge-payer-card" aria-label="Customer selection">
              <div className="recharge-payer-heading">
                {/* This page bills direct customers and nobody else — §8.1. The
                    dropdown has only ever listed customers, so a label saying
                    "Customer / Operator" promised a choice that was not there
                    and invited somebody to go looking for an operator in it. */}
                <Label>Customer <span>*</span></Label>
                <Badge className="recharge-direct-badge">Direct Customer</Badge>
              </div>

              {/* The payer is immutable once recorded — changing it would rewrite
                  two months of collection figures. */}
              <div className="recharge-control-with-icon recharge-payer-select">
                <UserRound aria-hidden="true" />
                <Select value={form.customer_id} onValueChange={(v) => set("customer_id", v)} disabled={Boolean(item)}>
                  <SelectTrigger aria-label="Customer" aria-required="true">
                    <SelectValue placeholder="Select a customer" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {customers.length === 0 && (
                      <div className="px-2 py-3 text-sm text-muted-foreground">No active customers</div>
                    )}
                    {customers.map((customer) => (
                      <SelectItem key={customer.id} value={String(customer.id)}>
                        {[customer.name, customer.code?.trim() || customer.customer_code]
                          .filter(Boolean).join(" · ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {selectedCustomer && (
                <div className="recharge-customer-summary">
                  <span><Phone />{selectedCustomer.phone || "No phone"}</span>
                  <i aria-hidden="true" />
                  <span><MapPin />{selectedCustomer.area || "Area not set"}</span>
                  <i aria-hidden="true" />
                  <span><FileText />Customer since {formatDate(selectedCustomer.connection_date || selectedCustomer.created_at)}</span>
                </div>
              )}

              {item && (
                <p className="recharge-payer-help">
                  The payer cannot be changed. Delete this record and add a new one instead.
                </p>
              )}
            </section>

            <div className="recharge-form-grid">
              <div className="recharge-field">
                <Label>Period <span>*</span></Label>
                {/*
                  * Not a choice when there are arrears.
                  *
                  * The money pays the oldest month owed — the server files it
                  * there whatever this box says, because filing it anywhere
                  * later swallows the months in between. A dropdown that
                  * changes nothing is worse than no dropdown, so it becomes
                  * what it actually is: a statement of which month is next.
                  *
                  * It also could not have shown the right month: the list only
                  * goes back eighteen, and a customer thirty months behind
                  * left the box reading "Select…" over a required field.
                  */}
                {settlesArrears ? (
                  <div className="recharge-static-field">
                    <CalendarDays aria-hidden="true" />
                    <span>{formatPeriod(form.period_month)}</span>
                    <small>oldest month owed</small>
                  </div>
                ) : (
                  <div className="recharge-control-with-icon">
                    <CalendarDays aria-hidden="true" />
                    <Select value={form.period_month} onValueChange={(v) => set("period_month", v)}>
                      <SelectTrigger aria-label="Recharge period" aria-required="true"><SelectValue /></SelectTrigger>
                      <SelectContent className="max-h-72">
                        {recentPeriods(18).map((periodValue) => (
                          <SelectItem key={periodValue} value={periodValue}>{formatPeriod(periodValue)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {/*
                * Months first, then the amount it produces — the order the
                * conversation at the counter actually happens in.
                *
                * Hidden when there is no standing monthly figure on the
                * customer: without one there is nothing to multiply, and a
                * months box that changed nothing would be worse than no box.
                */}
              {monthly > 0 && (
                <div className="recharge-field">
                  <Label>Paying for</Label>
                  <div className="recharge-control-with-icon">
                    <CalendarDays aria-hidden="true" />
                    <Select value={String(months)} onValueChange={(v) => setMonthsAndAmount(Number(v))}>
                      <SelectTrigger aria-label="How many months this payment covers">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {monthOptions.map((n) => (
                          <SelectItem key={n} value={String(n)}>
                            {n} month{n === 1 ? "" : "s"} · {inr(monthly * n)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {/* Named months, not a count. "6 months" left the desk to
                      guess whether it meant the next six or the oldest six,
                      and the answer only showed up after saving. */}
                  <div className="recharge-inline-note">
                    <Info />
                    <span>
                      {coverage && (
                        <>
                          Settles <strong>{formatPeriod(coverage.from)}</strong>
                          {months > 1 && <> to <strong>{formatPeriod(coverage.to)}</strong></>}
                          {" at "}{inr(monthly)} a month.{" "}
                        </>
                      )}
                      {coverage && coverage.left > 0 && (
                        <strong className="recharge-still-owed">
                          {coverage.left} month{coverage.left === 1 ? "" : "s"} will still be owed after this.
                        </strong>
                      )}
                      {coverage && coverage.left > 0 && " "}
                      {!coverage && (unpaidMonths > 0
                        ? `${unpaidMonths} month${unpaidMonths === 1 ? "" : "s"} unpaid at ${inr(monthly)} a month. `
                        : `${inr(monthly)} a month. `)}
                      The amount below is the plan rate for these months.
                    </span>
                  </div>
                </div>
              )}

              <div className="recharge-field">
                <Label htmlFor="rc-amount">Amount (₹) <span>*</span></Label>
                <div className="recharge-control-with-icon recharge-amount-control">
                  <IndianRupee aria-hidden="true" />
                  <Input id="rc-amount" type="number" min="0.01" step="0.01" required
                         value={form.amount}
                         readOnly={monthly > 0}
                         className={monthly > 0 ? "bg-muted/40" : undefined}
                         onChange={(e) => set("amount", e.target.value)} />
                </div>
                <div className="recharge-inline-note">
                  <Info />
                  {monthly > 0
                    ? "Set by the customer's plan — pick the months above to change it."
                    : "This customer has no plan. Set one on their profile, or enter the amount collected."}
                </div>
              </div>

              <div className="recharge-field">
                <Label>Status <span>*</span></Label>
                <div className="recharge-control-with-icon is-success">
                  <CheckCircle2 aria-hidden="true" />
                  <Select value={form.status} onValueChange={(v) => set("status", v)}>
                    <SelectTrigger aria-label="Recharge status" aria-required="true"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="paid">Paid</SelectItem>
                      <SelectItem value="pending">Pending</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="recharge-field">
                <Label>Payment Method <span>*</span></Label>
                <div className="recharge-control-with-icon">
                  <CreditCard aria-hidden="true" />
                  <Select value={form.method} onValueChange={(v) => set("method", v)}>
                    <SelectTrigger aria-label="Payment method" aria-required="true"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="upi">UPI</SelectItem>
                      <SelectItem value="bank">Bank transfer</SelectItem>
                      <SelectItem value="cheque">Cheque</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="recharge-field">
                <Label htmlFor="rc-paid-on">Paid on <span>*</span></Label>
                <div className="recharge-control-with-icon">
                  <CalendarDays aria-hidden="true" />
                  <Input id="rc-paid-on" type="date" value={form.paid_on}
                         onChange={(e) => set("paid_on", e.target.value)} />
                </div>
              </div>

              <div className="recharge-field">
                <Label htmlFor="rc-ref">Reference No.</Label>
                <div className="recharge-control-with-icon">
                  <FileText aria-hidden="true" />
                  <Input id="rc-ref" value={form.reference_no}
                         onChange={(e) => set("reference_no", e.target.value)} placeholder="UTR / receipt no. (optional)" />
                </div>
              </div>
            </div>

            <div className="recharge-field recharge-notes-field">
              <Label htmlFor="rc-notes">Notes <small>(optional)</small></Label>
              <div className="recharge-control-with-icon">
                <FileText aria-hidden="true" />
                <Textarea id="rc-notes" rows={3} maxLength={500} value={form.notes}
                          onChange={(e) => set("notes", e.target.value)}
                          placeholder="Add any additional notes (e.g., customer remarks, offer, etc.)..." />
              </div>
              <span className="recharge-notes-count">{form.notes.length}/500</span>
            </div>
          </div>

          <div className="recharge-form-footer">
            <div className="recharge-save-note"><Info />This recharge will be recorded for the selected customer and shown in their recharge history.</div>
            <div className="recharge-form-actions">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><Save />Save Recharge</>}
              </Button>
            </div>
          </div>
        </form>
      </div>
  );
}

/**
 * Record / edit a recharge — a full page, both times.
 *
 * Recording one was already addressable at /recharges/new but still rendered
 * the dialog over the list; editing was a popup with no address at all. Both
 * are this page now, and the bespoke form design is unchanged — only the shell
 * around it went from Dialog to plain markup.
 */
export function RechargeFormPage() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [search] = useSearchParams();
  const isEdit = !!id;

  // Sent by the follow-up list when recording against an overdue customer.
  const amountParam = search.get("amount");
  const unpaidParam = search.get("unpaid_months");
  const prefill = search.get("customer")
    ? {
        payerId: Number(search.get("customer")),
        periodStart: search.get("period_start"),
        periodDue: search.get("period_due"),
        amount: amountParam === null ? null : Number(amountParam),
        unpaidMonths: unpaidParam === null ? null : Number(unpaidParam),
        arrearsFrom: search.get("arrears_from"),
      }
    : null;
  const [item, setItem] = useState<Recharge | null>(null);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    if (!id) { setItem(null); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    rechargeApi.get(id)
      .then((res) => { if (!cancelled) setItem(res.data ?? null); })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this recharge");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const back = () => navigate(isEdit && id ? `/recharges/${id}` : "/recharges", { replace: true });

  return (
    <FormPage
      title={isEdit ? "Edit Recharge" : "Record Recharge"}
      description={isEdit
        ? "Update the recharge details recorded for this customer."
        : "Enter the recharge details collected from the customer."}
      backLabel={isEdit ? "Recharge" : "Recharges"}
      onBack={back}
      className="!border-0 !bg-transparent !shadow-none [&>div]:!p-0"
    >
      {loading ? (
        <div className="space-y-4" aria-label="Loading recharge">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
        </div>
      ) : (
        <RechargeForm
          // Remounts when the record arrives, so the seeding effect runs
          // against a form that has not already been filled from EMPTY.
          key={item?.id ?? "new"}
          open
          item={item}
          prefill={prefill}
          defaultPeriod={currentPeriod()}
          onOpenChange={(open) => { if (!open) back(); }}
          onSuccess={back}
        />
      )}
    </FormPage>
  );
}
