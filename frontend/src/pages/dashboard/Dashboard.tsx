import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, BarChart3, BellRing, CheckCircle2, HandCoins, IndianRupee, RotateCw, Ticket, Upload, UserPlus, UsersRound, Wallet, Wrench, type LucideIcon } from "lucide-react";
import { ActionBar } from "@/components/erp/ActionBar";
import { PageHead } from "@/components/erp/PageHead";
import { Panel } from "@/components/erp/Panel";
import { RecordListPage } from "@/components/RecordListPage";
import { Button } from "@/components/ui/button";
import { DateBox } from "@/components/ui/date-box";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { useFetch } from "@/hooks/useRecord";
import { addDaysIso, daysBetween, formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { useService } from "@/lib/service";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import { DayChart, PartsBar } from "./charts";
import { BarRows, Figure } from "./Figure";

interface Line { key: string; title: string; count: number; detail: string; link: string; tone: "bad" | "warn" | "info" }
interface Group { label: string; amount: number; count: number }
interface Data {
  cards: { collected?: { amount: number; count: number; before: number; days: number }; to_collect?: { amount: number; months: number; customers: number }; open_tickets?: { count: number; urgent: number; new: number }; active_customers?: { count: number; all: number } };
  attention: Line[]; by_day?: { date: string; amount: number; chosen: boolean }[]; by_service?: Group[]; by_method?: Group[]; by_staff?: { id: number; name: string; open: number; fixed: number }[];
}

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
const rupees = (n: number) => inr(n, Number.isInteger(n) ? 0 : 2);
const axis = (n: number) => (n >= 100000 ? `₹${n / 100000}L` : n >= 1000 ? `₹${n / 1000}k` : `₹${n}`);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekDay = (d: string) => new Date(`${d}T00:00:00`).getDay();
const longDay = (d: string) => `${LONG[weekDay(d)]}, ${formatDate(d)}`;
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };
const PARTS = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)", "var(--viz-4)"];

export default function Dashboard() {
  const { userName, canEdit, modules } = useAuth();
  const navigate = useNavigate();
  const service = useService();
  const [params, setParams] = useSearchParams();
  const today = todayIso();
  const picked = isDay(params.get("from")) && isDay(params.get("to"));
  const [from, to] = picked ? [params.get("from")!, params.get("to")!] : [today, today];
  const setDates = (a: string, b: string) => { if (isDay(a) && isDay(b) && a <= b) setParams(a === today && b === today ? {} : { from: a, to: b }, { replace: true }); };
  const { data: d, loading, error, reload } = useFetch<Data>("/admin/dashboard", { from, to, service });
  useAutoRefresh(() => { void reload(); }, 60_000);
  const has = (m: string) => !modules || modules.includes(m);

  const periods: [string, string, string][] = [["Today", today, today], ["Yesterday", addDaysIso(today, -1)!, addDaysIso(today, -1)!], ["Last 7 days", addDaysIso(today, -6)!, today], ["This month", monthStartIso(), today]];
  const buttons: { label: string; icon: LucideIcon; to: string; module: string }[] = [
    { label: "New ticket", icon: Ticket, to: "/tickets/new", module: "tickets" }, { label: "New connection", icon: UserPlus, to: "/new-connections/new", module: "new_connections" },
    { label: "Collect payment", icon: IndianRupee, to: "/collections/new", module: "collections" }, { label: "Upload file", icon: Upload, to: "/daily-upload/new", module: "daily_upload" },
  ].filter((b) => canEdit(b.module));

  return (
    <RecordListPage className="space-y-5">
      <PageHead title={`${greeting()}, ${userName?.trim().split(/\s+/)[0] ?? ""}`} subtitle={`${longDay(today)} · ${service || "All services"}`}
        actions={buttons.length ? <ActionBar>{buttons.map((b, i) => <Button key={b.to} variant={i ? "outline" : "default"} onClick={() => navigate(b.to)}><b.icon className="h-4 w-4" aria-hidden /> {b.label}</Button>)}</ActionBar> : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Dates" data-segmented="" className="flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-muted p-1">
          {periods.map(([label, a, b]) => {
            const on = from === a && to === b;
            return <button key={label} type="button" aria-pressed={on} onClick={() => setDates(a, b)} className={cn("cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-card/70 hover:text-foreground")}>{label}</button>;
          })}
        </div>
        <DateBox aria-label="Choose a day" className="w-40" value={from === to ? from : ""} max={today} onChange={(v) => setDates(v, v)} />
        <span className="text-sm text-muted-foreground">{from === to ? longDay(from) : `${formatDate(from)} to ${formatDate(to)}`}</span>
      </div>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"><span>The dashboard could not load. {error}</span><Button type="button" size="sm" variant="outline" onClick={() => void reload()}><RotateCw className="h-4 w-4" aria-hidden /> Try again</Button></div>
      ) : !d ? (
        <div className="space-y-5" role="status" aria-label="Loading the dashboard"><div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div><Skeleton className="h-80 rounded-xl" /></div>
      ) : <Body d={d} from={from} to={to} stale={loading} has={has} onPick={(day) => setDates(day, day)} />}
    </RecordListPage>
  );
}

function Body({ d, from, to, stale, has, onPick }: { d: Data; from: string; to: string; stale: boolean; has: (m: string) => boolean; onPick: (day: string) => void }) {
  const today = todayIso();
  const { collected: c, to_collect: t, open_tickets: k, active_customers: a } = d.cards;
  const range = `from=${from}&to=${to}`;
  const cards: ReactNode[] = [];
  if (c) {
    const live = from === to && to === today;
    const against = c.days > 1 ? `the ${c.days} days before` : "the day before";
    cards.push(<Figure title="Collected" value={rupees(c.amount)} icon={Wallet} accent="emerald" to={`/collections?${range}`} note={`${c.count} bill${c.count === 1 ? "" : "s"}, full amount`} {...(live ? { foot: c.before ? `Yesterday: ${rupees(c.before)}` : "Nothing yesterday" } : c.before ? { now: c.amount, before: c.before, against } : { foot: `Nothing in ${against}` })} />);
  }
  if (t) cards.push(<Figure title="To collect" value={rupees(t.amount)} icon={HandCoins} accent="amber" to="/due?tab=unpaid" note={t.months ? `${t.months} unpaid from ${t.customers} customer${t.customers === 1 ? "" : "s"}` : "Nothing unpaid"} foot="As of now" />);
  if (k) cards.push(<Figure title="Open tickets" value={k.count.toLocaleString("en-IN")} icon={Ticket} accent="brand" to="/tickets" note={k.urgent ? `${k.urgent} urgent` : "None urgent"} foot={k.new ? `${k.new} not given to anyone` : "Everyone has their work"} />);
  if (a) cards.push(<Figure title="Active customers" value={a.count.toLocaleString("en-IN")} icon={UsersRound} accent="violet" to="/customers?state=active" note={`Out of ${a.all.toLocaleString("en-IN")}`} foot="Plan running today" />);

  const days = d.by_day ?? [];
  const seen = days.filter((x) => x.chosen).length > 1 ? days.filter((x) => x.chosen) : days;
  const best = seen.reduce<{ date: string; amount: number } | null>((m, x) => (x.amount > (m?.amount ?? 0) ? x : m), null);
  const average = seen.length ? seen.reduce((s, x) => s + x.amount, 0) / seen.length : 0;
  const attention = <Attention lines={d.attention} />;
  const staff = d.by_staff && (
    <Panel title="Tickets by technician" icon={Wrench} action={has("performance") ? <Button size="sm" variant="ghost" asChild><Link to={`/performance?${range}`}>View all</Link></Button> : undefined}>
      {d.by_staff.length ? (
        <ul className="divide-y">{d.by_staff.map((s) => (
          <li key={s.id}><Link to={`/tickets?employee_id=${s.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="min-w-0 truncate font-medium">{s.name}</span><span className="flex shrink-0 gap-4 text-xs text-muted-foreground"><span><b className="text-sm tabular-nums text-foreground">{s.open}</b> open</span><span><b className="text-sm tabular-nums text-success">{s.fixed}</b> fixed</span></span></Link></li>
        ))}</ul>
      ) : <p className="py-6 text-center text-sm text-muted-foreground">No tickets with staff</p>}
    </Panel>
  );
  return (
    <div className={cn("space-y-5 transition-opacity", stale && "opacity-60")} aria-busy={stale}>
      {cards.length > 0 && <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{cards.map((el, i) => <div key={i} className="grid min-w-0">{el}</div>)}</div>}
      {d.by_day ? (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            <Panel title="Collection by day" icon={BarChart3} subtitle={best ? `Average ${rupees(Math.round(average))} a day over ${seen.length} days. Best: ${rupees(best.amount)} on ${formatDate(best.date)}` : "Nothing collected on these days"}>
              <DayChart name="Collection" format={axis} onPick={onPick} data={days.map((x) => ({ key: x.date, label: DAYS[weekDay(x.date)], sub: formatDate(x.date), value: x.amount, on: x.chosen, lines: [{ label: "Collected", value: rupees(x.amount) }] }))} />
            </Panel>
            <div className="grid items-stretch gap-5 md:grid-cols-2 [&>*]:min-w-0">
              <Panel title="Collection by service" icon={IndianRupee}><BarRows empty="Nothing collected in these dates" rows={(d.by_service ?? []).map((s) => ({ key: s.label, name: s.label, value: s.amount, note: `${s.count} bill${s.count === 1 ? "" : "s"}`, to: `/collections?${range}` }))} /></Panel>
              <Panel title="How customers paid" icon={Wallet}><PartsBar empty="Nothing collected in these dates" format={rupees} data={(d.by_method ?? []).map((m, i) => ({ key: m.label, label: statusLabel(m.label), value: m.amount, color: PARTS[i % 4] }))} /></Panel>
            </div>
          </div>
          <div className="min-w-0 space-y-5">{attention}{staff}</div>
        </div>
      ) : <div className="grid items-start gap-5 lg:grid-cols-2">{attention}{staff}</div>}
    </div>
  );
}

const TONE = { bad: "bg-destructive/10 text-destructive", warn: "bg-warning/10 text-warning", info: "bg-primary/10 text-primary" };

/** The plan's list. A line with nothing in it stays, quiet, so everybody can see it was looked at. */
function Attention({ lines }: { lines: Line[] }) {
  const on = lines.filter((l) => l.count > 0).length;
  return (
    <section aria-label="Needs attention">
      <Panel title="Needs attention" icon={BellRing} flush action={<span className="text-xs text-muted-foreground">{on ? `${on} of ${lines.length}` : "All clear"}</span>}>
        {!lines.length && <p className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground"><CheckCircle2 className="h-7 w-7 text-success" aria-hidden />Nothing is waiting for you.</p>}
        <ul className="divide-y">
          {lines.map((l) => (
            <li key={l.key}>
              <Link to={l.link} className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none">
                <span className={cn("grid h-9 min-w-9 shrink-0 place-items-center rounded-lg px-1.5 text-sm font-semibold tabular-nums", l.count ? TONE[l.tone] : "bg-muted text-muted-foreground")}>{l.count}</span>
                <span className="min-w-0 flex-1 text-sm"><span className={cn("block font-medium", !l.count && "text-muted-foreground")}>{l.title}</span><span className="block text-xs text-muted-foreground">{l.detail}</span></span>
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/50 group-hover:text-primary" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </section>
  );
}
