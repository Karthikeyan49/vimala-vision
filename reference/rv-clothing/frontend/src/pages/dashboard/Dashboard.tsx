import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  BarChart3, Boxes, Building2, ClipboardList, ClipboardPlus, Factory, GraduationCap, HandCoins, IndianRupee, PackageCheck, PackageMinus, PackagePlus, ReceiptText, RotateCw, ShoppingCart, SlidersHorizontal, Trophy, Truck, Wallet, type LucideIcon,
} from "lucide-react";
import { PageHead } from "@/components/erp/PageHead";
import { DateRangeInput } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { RecordListPage } from "@/components/RecordListPage";
import { Panel } from "@/components/erp/Panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useScope } from "@/contexts/ScopeContext";
import { useFetch } from "@/hooks/useRecord";
import type { Accent } from "@/lib/accents";
import { daysBetween, inr, todayIso } from "@/lib/format";
import { qty, UOM_SHORT } from "@/lib/units";
import { cn } from "@/lib/utils";
import { DayChart, PartsBar } from "./charts";
import { axisRupees, greeting, longDay, many, periodOf, PERIODS, rangeOf, shortDay, weekDay, type DashboardData, type Metric } from "./dashboardData";
import { BarRows, Figure } from "./Figure";
import { NeedsAttention } from "./NeedsAttention";

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
const rupees = (n: number | undefined) => inr(n ?? 0, 0);

/** A way of paying keeps its colour whatever the day's order is. */
const MODE_COLOR: Record<string, string> = { cash: "var(--viz-1)", upi: "var(--viz-2)", card: "var(--viz-3)", bank: "var(--viz-4)" };

/** The figures that are counts of now: a card when there is room among the first four, else a line of "Open work". */
const NOW: Record<string, { title: string; icon: LucideIcon; accent: Accent; note?: string }> = {
  low_stock: { title: "Low stock", icon: PackageMinus, accent: "rose", note: "Sizes at or below their minimum" },
  orders_due: { title: "Orders due in 7 days", icon: ClipboardList, accent: "violet" },
  jobs: { title: "Open work cards", icon: Factory, accent: "indigo" },
  pending_po: { title: "Orders waiting for goods", icon: ShoppingCart, accent: "teal" },
  transfers: { title: "Transfers on the way", icon: Truck, accent: "orange" },
};
const DETAIL: Record<string, (d: string) => string> = { pending_po: (d) => d.replace("past ETA", "late") };
const detailOf = (m: Metric) => (m.detail ? (DETAIL[m.key]?.(m.detail) ?? m.detail) : undefined);

/** DB-01 Dashboard: the day at a glance for the places this person works at. Read-only: every figure opens the list or report it came from. */
export default function Dashboard() {
  const { user, can } = useAuth();
  const { options, locations, schools } = useReference();
  const { scope, set: setScope } = useScope();
  const navigate = useNavigate();
  // The dates and the channel live in the address, so Back returns to the same figures; place and school are the header's.
  const [params, setParams] = useSearchParams();
  const today = todayIso();
  const picked = isDay(params.get("from")) && isDay(params.get("to"));
  const [from, to] = picked ? [params.get("from")!, params.get("to")!] : [today, today];
  const channel = params.get("channel") ?? "";
  const put = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const setDates = (a: string, b: string) => {
    if (!isDay(a) || !isDay(b) || a > b) return;
    put(a === today && b === today ? { from: "", to: "" } : { from: a, to: b });
  };

  const { data: d, loading, error, reload } = useFetch<DashboardData>("/dashboard", {
    from, to, location_ids: scope.location_id || undefined, school_id: scope.school_id || undefined, channel: channel || undefined,
  });

  const period = periodOf(from, to);
  const span = (daysBetween(from, to) ?? 0) + 1;
  const place = locations.find((l) => String(l.id) === scope.location_id)?.name
    ?? (user && !user.all_locations && user.locations.length === 1 ? user.locations[0].name : user?.all_locations ? "All locations" : "All my locations");
  const schoolName = schools.find((s) => String(s.id) === scope.school_id)?.name;
  const channels = [{ value: "counter", label: "Counter" }, ...options("order_channels")];
  const channelName = channels.find((c) => String(c.value) === channel)?.label;
  const filters = [schoolName, channelName].filter(Boolean);

  const buttons: { label: string; icon: LucideIcon; to: string }[] = [
    ...(can("pos.use") ? [{ label: "New bill", icon: ReceiptText, to: "/sales/pos" }] : []),
    ...(can("sales.manage") ? [{ label: "New sales order", icon: ClipboardPlus, to: "/sales/orders/new" }] : []),
    ...(can("purchase.manage") ? [{ label: "New purchase order", icon: PackagePlus, to: "/purchase/orders/new" }] : []),
    ...(can("purchase.receive") ? [{ label: "Receive goods", icon: PackageCheck, to: "/purchase/receipts/new" }] : []),
  ];

  return (
    <RecordListPage className="space-y-5">
      <PageHead code="DB-01" title={`${greeting()}, ${user?.name?.trim().split(/\s+/)[0] ?? ""}`} subtitle={`${longDay(today)} · ${place}`}
        actions={buttons.length ? <>{buttons.map((b, i) => <Button key={b.to} variant={i ? "outline" : "default"} onClick={() => navigate(b.to)}><b.icon className="h-4 w-4" aria-hidden /> {b.label}</Button>)}</> : undefined} />

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Dates" data-segmented="" className="flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-muted p-1">
          {PERIODS.map((p) => (
            <button key={p.value} type="button" aria-pressed={period === p.value} onClick={() => setDates(...rangeOf(p.value))}
              className={cn("cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                period === p.value ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-card/70 hover:text-foreground")}>{p.label}</button>
          ))}
        </div>
        <Input type="date" aria-label="Choose a day" className="w-40" value={from === to ? from : ""} max={today} onChange={(e) => setDates(e.target.value, e.target.value)} />
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="field"><SlidersHorizontal className="h-4 w-4" aria-hidden /> Filters{filters.length ? ` (${filters.length})` : ""}</Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[22rem] max-w-[calc(100vw-1.5rem)] space-y-3 p-4">
            <Field label="School"><NativeSelect value={scope.school_id} onChange={(v) => setScope("school_id", v)} placeholder="All schools" options={schools.filter((s) => s.is_active).map((s) => ({ value: String(s.id), label: s.name }))} /></Field>
            <Field label="Channel"><NativeSelect value={channel} onChange={(v) => put({ channel: v })} placeholder="All channels" options={channels} /></Field>
            <div className="space-y-1.5"><p className="text-sm text-muted-foreground">From and to</p><DateRangeInput from={from} to={to} presets={[]} onChange={setDates} /></div>
            {filters.length > 0 && <Button type="button" variant="outline" size="sm" onClick={() => { setScope("school_id", ""); put({ channel: "" }); }}>Clear school and channel</Button>}
          </PopoverContent>
        </Popover>
        <span className="text-sm text-muted-foreground">{[from === to ? longDay(from) : `${shortDay(from)} to ${shortDay(to)}`, ...filters].join(" · ")}</span>
        {loading && d && <span role="status" className="text-xs text-muted-foreground">Updating…</span>}
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <span>The dashboard could not load. {error}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void reload()}><RotateCw className="h-4 w-4" aria-hidden /> Try again</Button>
        </div>
      ) : !d ? <Waiting /> : <Body d={d} from={from} to={to} span={span} stale={loading} filtered={filters.length > 0} onPick={(day) => setDates(day, day)} />}
    </RecordListPage>
  );
}

/** The shape of the page while its first figures load. */
function Waiting() {
  return (
    <div className="space-y-5" role="status" aria-label="Loading the dashboard">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]"><Skeleton className="h-80 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></div>
    </div>
  );
}

function Body({ d, from, to, span, stale, filtered, onPick }: { d: DashboardData; from: string; to: string; span: number; stale: boolean; filtered: boolean; onPick: (day: string) => void }) {
  const today = todayIso();
  const metric = Object.fromEntries(d.metrics.map((m) => [m.key, m])) as Record<string, Metric | undefined>;
  const s = d.sales?.current;
  const live = from === to && to === today;
  const against = span > 1 ? `the ${span} days before` : "the day before";
  // Today is not over: beside the whole of yesterday a percentage would only say how early it is.
  const compare = (now: number, before: number | undefined) => (live
    ? { foot: before ? `Yesterday, the whole day: ${rupees(before)}` : "Nothing yesterday" }
    : before ? { now, before, against } : { foot: span > 1 ? `Nothing in ${against}` : "Nothing the day before" });

  const cards: { key: string; el: ReactNode }[] = [];
  const add = (key: string, el: ReactNode) => { if (cards.length < 4) cards.push({ key, el }); };
  if (metric.sales && s) {
    const m = metric.sales;
    const net = d.by_location;
    const bills = [s.counter_bills ? many(s.counter_bills, "bill") : "", s.invoices ? many(s.invoices, "invoice") : ""].filter(Boolean).join(", ");
    add("sales", <Figure title="Sales" value={rupees(m.value)} icon={IndianRupee} to={m.open} hint="Counter bills and invoices of sales orders, before returns"
      note={<>{bills || "No sales in these dates"}{net && net.returns ? <span className="block">{rupees(net.total)} after returns</span> : null}</>} {...compare(m.value, m.previous)} />);
  }
  if (d.collected) {
    const c = d.collected;
    add("collected", <Figure title="Collected" value={rupees(c.value)} icon={Wallet} accent="emerald" to={c.open}
      hint="Money received: cash, UPI and card at the counter, payments on orders and invoices, and student advances, less money given back. Credit sales are not in it."
      note={c.given_back ? `After ${rupees(c.given_back)} given back` : "Cash, UPI, card and bank"} {...compare(c.value, c.previous)} />);
  } else if (metric.counter_cash_upi && s) {
    const m = metric.counter_cash_upi;
    add("counter_cash_upi", <Figure title="Counter cash and UPI" value={rupees(m.value)} icon={Wallet} accent="emerald" to={m.open} hint="Cash and UPI taken on counter bills, before returns"
      note={`Cash ${rupees(s.cash)}, UPI ${rupees(s.upi)}`} {...compare(m.value, m.previous)} />);
  }
  if (metric.outstanding) {
    const m = metric.outstanding;
    add("outstanding", <Figure title="To collect" value={rupees(m.value)} icon={HandCoins} accent="amber" to={m.open} note={m.documents ? `${many(m.documents, "invoice")} not fully paid` : "Every invoice is paid"} foot="Balance due as of now" />);
  }
  for (const [key, look] of Object.entries(NOW)) {
    const m = metric[key];
    if (m) add(key, <Figure title={look.title} value={m.value.toLocaleString("en-IN")} icon={look.icon} accent={look.accent} to={m.open} note={look.note ?? detailOf(m)} foot="As of now" />);
  }
  const shown = new Set(cards.map((c) => c.key));
  const work = Object.entries(NOW).flatMap(([key, look]) => {
    const m = metric[key];
    return m && !shown.has(key) ? [{ key, label: look.title, value: m.value.toLocaleString("en-IN"), detail: detailOf(m), to: m.open }] : [];
  });
  const due = metric.outstanding;
  if (due?.to_pay !== undefined) work.push({ key: "to_pay", label: "To pay to suppliers", value: rupees(due.to_pay), detail: undefined, to: due.to_pay_open });

  // The chart: days outside the chosen dates are drawn faint, and today is left out of the average because it is not over.
  const days = (d.trend ?? []).map((t) => ({ ...t, value: t.counter + t.orders, on: t.day >= from && t.day <= to }));
  const inside = days.filter((x) => x.on);
  const seen = inside.length > 1 ? inside : days;
  const run = seen.length > 1 ? seen.filter((x) => x.day < today) : seen;
  const best = run.reduce<(typeof days)[number] | null>((m, x) => (x.value > (m?.value ?? 0) ? x : m), null);
  const average = run.length ? run.reduce((t, x) => t + x.value, 0) / run.length : 0;

  const attention = <NeedsAttention alerts={d.alerts} todo={d.todo ?? []} />;
  const openWork = work.length > 0 || d.stock_totals?.length ? <OpenWork lines={work} stock={d.stock_totals ?? []} /> : null;
  const sells = !!d.trend;
  return (
    <div className={cn("space-y-5 transition-opacity", stale && "opacity-60")} aria-busy={stale}>
      {cards.length > 0 && <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{cards.map((c) => <div key={c.key} className="grid min-w-0">{c.el}</div>)}</div>}
      {!sells ? <div className="grid items-start gap-5 lg:grid-cols-2">{attention}{openWork}</div> : (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            <Panel title="Sales by day" icon={BarChart3} action={d.trend_open ? <OpenLink to={d.trend_open} /> : undefined}
              subtitle={best ? `Average ${rupees(average)} a day over ${many(run.length, "day")}. Best: ${rupees(best.value)} on ${shortDay(best.day)}` : "No sales on these days"}>
              <DayChart name="Sales" format={axisRupees} onPick={(day) => { if (day <= today) onPick(day); }} data={days.map((x) => ({
                key: x.day, label: weekDay(x.day), sub: shortDay(x.day), value: x.value, on: x.on,
                lines: [{ label: "Sales", value: rupees(x.value) }, { label: "Counter", value: `${rupees(x.counter)} (${many(x.bills, "bill")})` }, { label: "Orders", value: `${rupees(x.orders)} (${many(x.invoices, "invoice")})` }],
              }))} />
            </Panel>
            <div className="grid items-stretch gap-5 md:grid-cols-2 [&>*]:min-w-0 md:[&>*:only-child]:col-span-2">
              <Paid d={d} filtered={filtered} />
              {d.by_location !== undefined && (
                <Panel title="Sales by shop" subtitle="After returns" icon={Building2} action={d.by_location ? <OpenLink to={d.by_location.open} /> : undefined}>
                  {d.by_location ? <BarRows empty="No sales in these dates" rows={d.by_location.rows.map((r) => ({ key: r.name, name: r.name, value: r.value, to: r.open, note: many(r.documents, "sale") }))} />
                    : <p className="py-6 text-center text-sm text-muted-foreground">Not split by school or channel. Clear those filters to see it.</p>}
                </Panel>
              )}
              {d.top_items && (
                <Panel title="Top items" subtitle="By sales, after returns" icon={Trophy} action={<OpenLink to={d.top_items.open} />}>
                  <BarRows empty="Nothing sold in these dates" rows={d.top_items.rows.map((r) => ({ key: r.sku, name: r.name, value: r.value, to: r.open, note: qty(r.qty, r.uom) }))} />
                </Panel>
              )}
              {d.by_school && (
                <Panel title="Sales by school" subtitle="After returns" icon={GraduationCap} action={<OpenLink to={d.by_school.open} />}>
                  <BarRows empty="No school sales in these dates" rows={d.by_school.rows.map((r) => ({ key: String(r.id), name: r.name, value: r.value, to: r.open }))} />
                </Panel>
              )}
            </div>
          </div>
          <div className="min-w-0 space-y-5">{attention}{openWork}</div>
        </div>
      )}
    </div>
  );
}

const OpenLink = ({ to }: { to: string }) => <Button size="sm" variant="ghost" asChild><Link to={to}>View all</Link></Button>;

/** What came in, by the way it was paid. Without the right to see reports, or with a school or channel chosen, only the counter's own bills. */
function Paid({ d, filtered }: { d: DashboardData; filtered: boolean }) {
  const s = d.sales?.current;
  if (!s) return null;
  const all = d.modes && d.collected;
  // The shop report has the counter's returns and net; without it, the counter's own bills.
  const sales = d.by_location?.open ?? d.metrics.find((m) => m.key === "counter_cash_upi")?.open;
  const parts = all ? d.modes! : [{ mode: "cash", label: "Cash", value: s.cash }, { mode: "upi", label: "UPI / GPay", value: s.upi }, { mode: "other", label: "Card, voucher, on account", value: s.other_tenders }].filter((m) => m.value);
  const lines = all ? d.collected!.sources.filter((x) => x.value) : [];
  return (
    <Panel title="How customers paid" icon={Wallet} subtitle={all ? `${rupees(d.collected!.value)} received` : `At the counter${filtered ? ", for the chosen filters" : ""}`} action={all ? <OpenLink to={d.collected!.open} /> : undefined}>
      <PartsBar empty="No payments in these dates" format={rupees} data={parts.map((m) => ({ key: m.mode, label: m.label, value: m.value, color: MODE_COLOR[m.mode] ?? "hsl(var(--muted-foreground))" }))} />
      {(lines.length > 0 || s.counter_returns > 0) && (
        <ul className="mt-2 space-y-1 border-t pt-3 text-xs text-muted-foreground">
          {lines.map((x) => <li key={x.key}><Link to={x.open} className="flex justify-between gap-3 hover:text-primary"><span>{x.label}</span><span className="tabular-nums">{rupees(x.value)}</span></Link></li>)}
          {s.counter_returns > 0 && [
            [`Counter returns${s.cash_refunds > 0 ? `, ${rupees(s.cash_refunds)} given back in cash` : ""}`, s.counter_returns] as const, ["Counter sales after returns", s.counter_net_sales] as const,
          ].map(([label, value]) => (
            <li key={label}>{sales ? <Link to={sales} className="flex justify-between gap-3 hover:text-primary"><span>{label}</span><span className="tabular-nums">{rupees(value)}</span></Link>
              : <span className="flex justify-between gap-3"><span>{label}</span><span className="tabular-nums">{rupees(value)}</span></span>}</li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** The rest of what stands open now; each line opens its list. */
function OpenWork({ lines, stock }: { lines: { key: string; label: string; value: string; detail?: string; to?: string | null }[]; stock: { uom: string; q: number }[] }) {
  return (
    <Panel title="Open work" icon={Boxes} subtitle="As of now">
      <ul className="-mt-2 divide-y">
        {lines.map((l) => {
          const body = <><span className="min-w-0">{l.label}{l.detail && <span className="block text-xs text-muted-foreground">{l.detail}</span>}</span><span className="shrink-0 font-semibold tabular-nums">{l.value}</span></>;
          return <li key={l.key}>{l.to ? <Link to={l.to} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">{body}</Link> : <span className="flex items-center justify-between gap-3 py-2 text-sm">{body}</span>}</li>;
        })}
        {stock.length > 0 && <li><Link to="/inventory/stock" className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary"><span>Stock on hand<span className="block text-xs text-muted-foreground">Without goods at work units</span></span><span className="text-right font-semibold tabular-nums">{stock.map((t) => <span key={t.uom} className="block">{t.q.toLocaleString("en-IN")} {UOM_SHORT[t.uom] ?? t.uom}</span>)}</span></Link></li>}
      </ul>
    </Panel>
  );
}
