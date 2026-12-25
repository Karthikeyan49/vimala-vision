import { useState } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, FileMinus, FilePlus2 } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FigureRow } from "@/components/erp/FigureRow";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { DateRangeInput, monthLabel } from "@/components/forms";
import { ListExport } from "@/components/list/ListExport";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Row { key: string; label: string; amount: number | null; full?: number }
interface Month { month: string; collected: number; total_income: number | null; total_costs: number; profit: number | null; missing: string[] }
interface Data { income: Row[]; costs: Row[]; collected: number; total_income: number | null; total_costs: number; profit: number | null; missing: string[]; year: [string, string]; months: Month[] }
const NOT_SET = <span className="text-warning">Share not set</span>;

/** Our income less our costs. The full recharge is never shown as income. */
export default function ProfitLoss() {
  const [range, setRange] = useState({ from: monthStartIso(), to: todayIso() }); const { data: d, error } = useFetch<Data>("/admin/profit-loss", range); const { modules } = useAuth(); const may = (m: string) => !modules || modules.includes(m); const q = `from=${range.from}&to=${range.to}`;
  const to = (r: Row): string | null => ({ share: may("provider_share") ? "/provider-share" : null, bsnl: may("provider_share") ? "/provider-share" : null, installation: may("collections") ? `/collections?${q}` : null, sales: may("sales") ? "/sales" : null, other: may("other_income") ? `/other-income?type=${encodeURIComponent(r.label)}&${q}` : null, bought: may("supplier_payments") ? "/supplier-payments" : null, expense: may("expenses") ? `/expenses?type=${encodeURIComponent(r.label)}&${q}` : null })[r.key] ?? null;
  return (
    <Screen code="AC-07" title="Profit & Loss" description="Our income less our costs. Of a recharge only our share is income; the rest belongs to the provider. Amounts have their GST in them."
      actions={<ListExport rows={d?.months ?? []} spec={{ key: "profit-loss", title: "Profit and Loss by month", columns: [["month", "Month", (m) => monthLabel(m.month.slice(0, 7))], ["collected", "Collected in full", (m) => m.collected], ["income", "Our income", (m) => m.total_income ?? "Share not set"], ["costs", "Costs", (m) => m.total_costs], ["profit", "Profit", (m) => m.profit ?? "Share not set"]] }} />}>
      <div className="space-y-5">
        <DateRangeInput presets={["month", "lastMonth", "fy"]} from={range.from} to={range.to} onChange={(from, to2) => setRange({ from, to: to2 })} />
        {error && <p className="text-sm text-destructive">{error}</p>}
        {d && d.missing.length > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm"><span className="font-medium">Our share must be set for {d.missing.join(", ")}.</span> Until then the profit cannot be worked out, so none is shown. {may("provider_share") && <Link className="font-medium text-primary underline-offset-4 hover:underline" to="/provider-share">Set our share</Link>}</p>}
        {d && <FigureRow items={[{ label: "Collected in full", value: inr(d.collected), sub: "Recharges, before the split" }, { label: "Our income", value: d.total_income === null ? "Not set" : inr(d.total_income), sub: d.total_income === null ? "Share missing" : "Share and other income" }, { label: "Costs", value: inr(d.total_costs), sub: "Items and expenses" }, { label: d.profit !== null && d.profit < 0 ? "Loss" : "Profit", value: d.profit === null ? "Not set" : inr(Math.abs(d.profit)), tone: d.profit === null ? "default" : d.profit < 0 ? "warn" : "good", sub: "Income less costs" }]} />}
        {d && <div className="grid items-start gap-5 lg:grid-cols-2">
          <Statement title="Income" icon={FilePlus2} rows={d.income} total={d.total_income} to={to} empty="No income in these days" />
          <Statement title="Costs" icon={FileMinus} rows={d.costs} total={d.total_costs} to={to} empty="No costs in these days" />
        </div>}
        {d && <Panel title="By month" icon={CalendarDays} subtitle={`Financial year ${formatDate(d.year[0])} to ${formatDate(d.year[1])}`} flush>
          <MiniTable rows={d.months} columns={[{ label: "Month", render: (m) => <button type="button" className="cursor-pointer font-medium text-primary underline-offset-4 hover:underline" onClick={() => { const end = new Date(Number(m.month.slice(0, 4)), Number(m.month.slice(5, 7)), 0).getDate(); setRange({ from: m.month, to: `${m.month.slice(0, 8)}${end}` }); }}>{monthLabel(m.month.slice(0, 7))}</button> }, { label: "Collected in full", align: "right", render: (m) => inr(m.collected) }, { label: "Our income", align: "right", render: (m) => (m.total_income === null ? NOT_SET : inr(m.total_income)) }, { label: "Costs", align: "right", render: (m) => inr(m.total_costs) }, { label: "Profit", align: "right", render: (m) => (m.profit === null ? NOT_SET : <span className={cn("font-semibold", m.profit < 0 && "text-destructive")}>{inr(m.profit)}</span>) }]} />
        </Panel>}
      </div>
    </Screen>
  );
}

function Statement({ title, icon, rows, total, to, empty }: { title: string; icon: typeof FilePlus2; rows: Row[]; total: number | null; to: (r: Row) => string | null; empty: string }) {
  return (
    <Panel title={title} icon={icon}>
      {rows.length ? <ul className="divide-y text-sm">{rows.map((r, i) => { const link = to(r); const name = <>{r.label}{r.full !== undefined && <small className="block text-xs font-normal text-muted-foreground">of {inr(r.full)} collected</small>}</>; return (
        <li key={i} className="flex items-start justify-between gap-4 py-2.5"><span className="min-w-0">{link ? <Link to={link} className="block underline-offset-4 hover:text-primary hover:underline">{name}</Link> : name}</span><span className="shrink-0 tabular-nums">{r.amount === null ? NOT_SET : inr(r.amount)}</span></li>); })}</ul> : <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>}
      <p className="flex justify-between gap-4 border-t pt-3 font-semibold"><span>Total</span><span className="tabular-nums">{total === null ? NOT_SET : inr(total)}</span></p>
    </Panel>
  );
}
