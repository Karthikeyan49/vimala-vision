import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { IndianRupee, TrendingDown, TrendingUp } from "lucide-react";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { Screen } from "@/components/erp/Screen";
import { MonthInput } from "@/components/forms";
import { monthLabel } from "@/components/forms/inputs";
import { ListExport } from "@/components/list/ListExport";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/StatCard";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { inr } from "@/lib/format";
import { canOpenPath } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { thisMonth } from "./ProviderShare";
import { Notice } from "./shared";

interface Line { side: "income" | "cost"; key: string; label: string; amount: number | null; url: string | null }
interface Month { month: string; lines: Line[]; income: number | null; costs: number; profit: number | null; missing: string[]; collected: number; online: number }
interface Data extends Month { before: Month; year: { month: string; income: number | null; costs: number; profit: number | null }[]; not_set: string[]; with_staff: number }

/** Both months side by side, one row for each kind of income or cost that either of them has. */
export function sideBySide(now: Line[], before: Line[], side: Line["side"]) {
  const keys = [...new Set([...now, ...before].filter((l) => l.side === side).map((l) => l.key))];
  return keys.map((key) => { const a = now.find((l) => l.key === key); const b = before.find((l) => l.key === key); return { key, label: (a ?? b)!.label, url: (a ?? b)!.url, now: a ? a.amount : 0, before: b ? b.amount : 0 }; });
}

const Money = ({ v, strong }: { v: number | null; strong?: boolean }) => v === null ? <span className="text-warning">Not known yet</span> : <span className={cn("tabular-nums", strong && "font-semibold", strong && v < 0 && "text-destructive")}>{inr(v)}</span>;

/** One half of the statement: its lines, then its total. On a phone the month before is left out. */
function Rows({ title, rows, total, before }: { title: string; rows: ReturnType<typeof sideBySide>; total: number | null; before: number | null }) {
  const { staffRole, modules } = useAuth();
  return (
    <tbody>
      <tr><th scope="colgroup" colSpan={3} className="bg-muted/50 px-4 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</th></tr>
      {rows.map((r) => <tr key={r.key} className="border-t"><td className="!whitespace-normal px-4 py-2.5">{r.url && canOpenPath(staffRole, r.url, modules) ? <Link to={r.url} className="hover:text-primary hover:underline">{r.label}</Link> : r.label}</td><td className="px-4 py-2.5 text-right"><Money v={r.now} /></td><td className="px-4 py-2.5 text-right text-muted-foreground max-sm:hidden"><Money v={r.before} /></td></tr>)}
      {!rows.length && <tr className="border-t"><td colSpan={3} className="px-4 py-2.5 text-muted-foreground">Nothing in these months</td></tr>}
      <tr className="border-t bg-muted/20"><td className="px-4 py-2.5 font-semibold">Total {title.toLowerCase()}</td><td className="px-4 py-2.5 text-right"><Money v={total} strong /></td><td className="px-4 py-2.5 text-right max-sm:hidden"><Money v={before} strong /></td></tr>
    </tbody>
  );
}

/** Income is our share of each recharge, not the full collection. */
export default function ProfitLoss() {
  const [params, setParams] = useSearchParams(); const navigate = useNavigate();
  const month = params.get("month") ?? thisMonth(); const open = (m: string) => setParams({ month: m }, { replace: true });
  const { data: d, error } = useFetch<Data>("/admin/profit-loss", { month });
  const income = d ? sideBySide(d.lines, d.before.lines, "income") : []; const costs = d ? sideBySide(d.lines, d.before.lines, "cost") : [];
  const names = [...new Set([...(d?.missing ?? [])])].map((s) => s || "bills with no service");
  return (
    <Screen code="AC-07" title="Profit & Loss" description="What was earned and spent in the month. Income is only our share of each recharge, on the day the customer paid. Goods count on the day of the order. Paying a supplier or a provider and moving money change no profit. Amounts have their GST inside; GST paid to the government is an expense on the day it is paid."
      actions={<><MonthInput value={month} onChange={open} /><ListExport rows={[...income.map((r) => ({ side: "Income", ...r })), ...costs.map((r) => ({ side: "Costs", ...r })), ...(d ? [{ side: "Profit", key: "profit", label: "Profit", url: null, now: d.profit, before: d.before.profit }] : [])]}
        spec={{ key: "profit-loss", title: `Profit and Loss ${monthLabel(month)}`, columns: [["side", "Part", (r) => r.side], ["label", "Line", (r) => r.label], ["now", monthLabel(month), (r) => r.now ?? "Not known"], ["before", d ? monthLabel(d.before.month) : "Month before", (r) => r.before ?? "Not known"]] }} /></>}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {names.length > 0 && <Notice title={`Set our share for ${names.join(", ")} first`} action={<Button size="sm" asChild><Link to={`/provider-share?month=${month}`}>Open Provider share</Link></Button>}>Without it our income is not known, so no profit is shown for this month.</Notice>}
      {d && !names.length && d.not_set.length > 0 && <Notice title={`No share is set for ${d.not_set.join(", ")}`} action={<Button size="sm" variant="outline" asChild><Link to="/provider-share">Open Provider share</Link></Button>}>There was no recharge of {d.not_set.length === 1 ? "it" : "them"} in this month, so the profit below is complete. Set it before the first one.</Notice>}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard title="Income" value={d ? d.income === null ? "Not known yet" : inr(d.income) : "…"} icon={IndianRupee} accent="brand" subtitle={d ? `Of ${inr(d.collected + d.online)} paid by customers for recharges` : ""} />
        <StatCard title="Costs" value={d ? inr(d.costs) : "…"} icon={TrendingDown} accent="amber" subtitle="Purchases and expenses" />
        <StatCard title={d?.profit != null && d.profit < 0 ? "Loss" : "Profit"} value={d ? d.profit === null ? "Not known yet" : inr(Math.abs(d.profit)) : "…"} icon={TrendingUp} accent="emerald" subtitle={monthLabel(month)} />
      </div>
      <Panel title={`Profit & Loss, ${monthLabel(month)}`} flush>
        <table className="w-full text-sm sm:table-fixed">
          <thead><tr className="border-b text-xs text-muted-foreground"><th className="px-4 py-2.5 text-left font-medium">Line</th><th className="px-4 py-2.5 text-right font-medium sm:w-44">{monthLabel(month)}</th><th className="w-44 px-4 py-2.5 text-right font-medium max-sm:hidden">{d ? monthLabel(d.before.month) : "Month before"}</th></tr></thead>
          {d && <><Rows title="Income" rows={income} total={d.income} before={d.before.income} /><Rows title="Costs" rows={costs} total={d.costs} before={d.before.costs} />
            <tfoot><tr className="border-t-2 text-base"><td className="px-4 py-3 font-bold">Profit</td><td className="px-4 py-3 text-right font-bold"><Money v={d.profit} strong /></td><td className="px-4 py-3 text-right max-sm:hidden"><Money v={d.before.profit} strong /></td></tr></tfoot></>}
        </table>
      </Panel>
      {d && <Panel title="Months of this financial year">
        <MiniTable rows={[...d.year].reverse()} onRowClick={(m) => { open(m.month); window.scrollTo({ top: 0 }); }} columns={[{ label: "Month", render: (m) => <span className={cn("font-medium", m.month === month && "text-primary")}>{monthLabel(m.month)}</span> }, { label: "Income", align: "right", render: (m) => <Money v={m.income} /> }, { label: "Costs", align: "right", render: (m) => <Money v={m.costs} /> }, { label: "Profit", align: "right", render: (m) => <Money v={m.profit} strong /> }]} />
      </Panel>}
      {d && d.with_staff > 0 && <p className="text-sm text-muted-foreground">{inr(d.with_staff)} of cash is still with staff now. It is counted as collected here, and comes to <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => navigate("/cash-bank")}>Cash and bank</button> when the office receives it.</p>}
    </Screen>
  );
}
