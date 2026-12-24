import { CardTable } from "@/components/erp/CardTable";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, HandCoins, Landmark, RefreshCw, TrendingUp, Wallet } from "lucide-react";
import { Panel } from "@/components/erp/Panel";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { DateRangeInput } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, inrCompact, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { monthWord } from "@/pages/accounts/words";
import { toast } from "sonner";

interface TopParty {
  party_id: number;
  name: string;
  amount: number;
  overdue: number;
  documents: number;
}

interface MoneyAccountBalance {
  id: number;
  code: string;
  name: string;
  type: "cash" | "bank" | "upi" | "card";
  balance: number;
}

interface MethodTotal {
  key: string;
  label: string;
  total: number;
}

interface TrendPoint {
  month: string;
  sales: number;
  collections: number;
  purchases: number;
  expenses: number;
}

interface FinanceSummaryData {
  from: string;
  to: string;
  month: string;
  cash_flow: { money_in: number; money_out: number; net: number; internal_transfers: number };
  money_in: {
    total: number;
    counter: { cash: number; upi: number; refunds: number; bills: number; total: number };
    received: { by_method: MethodTotal[]; total: number };
  };
  money_out: {
    total: number;
    by_method: MethodTotal[];
    by_payee: MethodTotal[];
  };
  net: number;
  open: {
    to_collect: number;
    to_collect_overdue: number;
    to_pay: number;
    to_pay_overdue: number;
    upi_unverified: number;
  };
  receivables: {
    total: number;
    overdue: number;
    top: TopParty[];
  };
  payables: {
    total: number;
    overdue: number;
    top: TopParty[];
    msme_over_45: { amount: number; bills: number; vendors: number };
    due_7_days?: { amount: number; count: number };
  };
  accounts: {
    list: MoneyAccountBalance[];
    cash: number;
    bank: number;
    upi: number;
    total: number;
  };
  this_month: {
    from: string;
    to: string;
    invoiced: number;
    credit_notes: number;
    counter: number;
    gross_sales?: number;
    sales: number;
    collections: number;
    purchases: number;
    expenses: number;
    gst: { output: number; input: number; net: number };
  };
  unallocated: {
    receipts: number;
    payments: number;
    count: number;
    student_advances: number;
    credit_notes: number;
  };
  trend: TrendPoint[];
}

export default function FinanceSummary() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [from, setFrom] = useState(() => monthStartIso());
  const [to, setTo] = useState(() => todayIso());
  // Net GST and the six-month trend go by month: the month the dates end in.
  const month = (to || todayIso()).slice(0, 7);
  const [data, setData] = useState<FinanceSummaryData | null>(null);
  const [loading, setLoading] = useState(true);

  const openId = searchParams.get("open");
  useEffect(() => {
    if (openId) {
      navigate(`/accounts/statements?open=${encodeURIComponent(openId)}`, { replace: true });
    }
  }, [openId, navigate]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<FinanceSummaryData>("/finance/summary", { month, from, to });
      setData(res.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [month, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxTrend = Math.max(
    1,
    ...(data?.trend ?? []).flatMap((t) => [t.sales, t.collections, t.purchases + t.expenses]),
  );

  return (
    <Screen
      code="AC-04"
      title="Finance Summary"
      description="Receivables, payables, cash & bank balances, GST net estimate and 6-month money trend."
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 shadow-sm">
        <DateRangeInput from={from} to={to} presets={["month", "lastMonth"]} onChange={(f, t) => { setFrom(f); setTo(t); }} />
      </div>
      {data && (
        <div className="space-y-6">
          {/* Top KPI Row */}
          <FigureRow
            items={[
              {
                label: "To collect",
                value: inr(data.receivables.total),
                sub: `Overdue ${inrCompact(data.receivables.overdue)}`,
                tone: data.receivables.overdue > 0 ? "warn" : "default",
              },
              {
                label: "To pay",
                value: inr(data.payables.total),
                sub: `Overdue ${inrCompact(data.payables.overdue)}`,
                tone: data.payables.overdue > 0 ? "warn" : "default",
              },
              {
                label: "Cash and bank",
                value: inr(data.accounts.total),
                sub: "All money accounts",
                tone: data.accounts.total < 0 ? "warn" : "good",
              },
              {
                label: "Net GST (estimate)",
                value: inr(data.this_month.gst.net),
                sub: "Output GST less input credit",
                tone: data.this_month.gst.net > 0 ? "warn" : "good",
              },
            ]}
          />
          <p className="-mt-3 text-xs leading-6 text-muted-foreground" data-testid="finance-basis">
            <span className="mr-1 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 font-medium text-warning">Current balances</span>
            To collect, to pay and cash and bank above stand as of today.
            <span className="mx-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 font-medium text-accent-foreground">Period figures</span>
            Money in and out is for the dates chosen. Sales, purchases and net GST are for {monthWord(month)}, the month the dates end in.
          </p>

          {/* Supplier bills due in 7 days */}
          {data.payables.due_7_days && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-4 shadow-sm">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Supplier bills due in 7 days</p>
                <p className="mt-0.5 text-lg font-semibold text-foreground">
                  {inr(data.payables.due_7_days.amount)}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    ({data.payables.due_7_days.count} bill{data.payables.due_7_days.count === 1 ? "" : "s"})
                  </span>
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => navigate("/accounts/payments?tab=payables&due=week")}>
                View payables
              </Button>
            </div>
          )}

          {/* MSME 45-Day Alert Banner */}
          {data.payables.msme_over_45.bills > 0 && (
            <div className="rounded-xl border border-warning/50 bg-warning/10 p-4 text-foreground">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <AlertTriangle className="h-4 w-4 text-warning" />
                  MSME Section 43B(h) alert — {data.payables.msme_over_45.bills} bill(s) across {data.payables.msme_over_45.vendors} MSME supplier(s) open beyond 45 days ({inr(data.payables.msme_over_45.amount)})
                </div>
                <Button size="sm" variant="outline" onClick={() => navigate("/accounts/payments?tab=payables")}>
                  Pay now
                </Button>
              </div>
            </div>
          )}

          {/* Month Performance & Unallocated Money */}
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel className="lg:col-span-2" icon={TrendingUp}
              title={`Sales of ${monthWord(data.month)}, and money in and out from ${formatDate(data.from)} to ${formatDate(data.to)}`}
              subtitle={`Money in ${inr(data.cash_flow.money_in)} · Money out ${inr(data.cash_flow.money_out)} · Net ${inr(data.cash_flow.net)}`}
              action={<Button variant="outline" size="sm" onClick={() => navigate(`/accounts/gst?month=${encodeURIComponent(data.month)}`)}>GST returns</Button>}>
              {data.cash_flow.internal_transfers > 0 && <p className="text-xs text-muted-foreground">Internal transfers of {inr(data.cash_flow.internal_transfers)} appear on both sides.</p>}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-muted-foreground">Net sales</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-foreground">{inr(data.this_month.sales)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Gross sales {inrCompact(data.this_month.gross_sales ?? (data.this_month.invoiced + data.this_month.counter))}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Customer collections</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-success">{inr(data.this_month.collections)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Credit notes: {inr(data.this_month.credit_notes)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Purchases (billed)</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-foreground">{inr(data.this_month.purchases)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Input credit: {inr(data.this_month.gst.input)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Posted expenses</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-warning">{inr(data.this_month.expenses)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Output GST: {inr(data.this_month.gst.output)}</p>
                </div>
              </div>
            </Panel>

            <Panel title="Advances and credits not used yet" icon={HandCoins} subtitle="Money still to be set against bills"
              action={<Button variant="outline" size="sm" onClick={() => navigate("/accounts/payments?tab=on_account")}>Allocate</Button>}>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-lg border bg-muted/20 p-2.5">
                  <dt className="text-xs text-muted-foreground">Customer receipts</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums">{inr(data.unallocated.receipts)}</dd>
                </div>
                <div className="rounded-lg border bg-muted/20 p-2.5">
                  <dt className="text-xs text-muted-foreground">Supplier advances</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums">{inr(data.unallocated.payments)}</dd>
                </div>
                <div className="rounded-lg border bg-muted/20 p-2.5">
                  <dt className="text-xs text-muted-foreground">Open credit notes</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums">{inr(data.unallocated.credit_notes)}</dd>
                </div>
                <div className="rounded-lg border bg-muted/20 p-2.5">
                  <dt className="text-xs text-muted-foreground">Student advances</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums">{inr(data.unallocated.student_advances)}</dd>
                </div>
              </dl>
            </Panel>
          </div>

          {/* Cash & Bank Accounts */}
          <Panel title="Cash and bank accounts" icon={Landmark}
            subtitle={`Cash: ${inr(data.accounts.cash)} · Bank: ${inr(data.accounts.bank)} · UPI: ${inr(data.accounts.upi)}`}
            action={<>
              <Button variant="outline" size="sm" onClick={() => navigate("/accounts/cash-bank?tab=day_book")}>Day book</Button>
              <Button variant="outline" size="sm" onClick={() => navigate("/accounts/cash-bank")}><Wallet className="mr-1.5 h-3.5 w-3.5" /> Cash and bank book</Button>
            </>}>
            <CardTable className="rounded-none border-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Code</th>
                    <th className="px-3 py-2 text-left font-medium">Account name</th>
                    <th className="px-3 py-2 text-left font-medium">Type</th>
                    <th className="px-3 py-2 text-right font-medium">Balance (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.accounts.list.map((a) => (
                    <tr
                      key={a.id}
                      className="cursor-pointer border-t hover:bg-muted/30"
                      onClick={() => navigate(`/accounts/cash-bank?account_id=${a.id}`)}
                    >
                      <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{a.code}</td>
                      <td data-wide="" className="px-3 py-2.5 font-medium text-foreground">{a.name}</td>
                      <td className="px-3 py-2.5">
                        <Badge variant="outline" className="uppercase text-xs">
                          {a.type}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-foreground">{inr(a.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardTable>
          </Panel>

          {/* Top Debtors & Top Creditors */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Top 5 customers who owe us" icon={ArrowDownRight}
              subtitle={`Overdue: ${inr(data.receivables.overdue)} of ${inr(data.receivables.total)}`}
              action={<Button variant="outline" size="sm" onClick={() => navigate("/accounts/statements?role=customer")}>All statements</Button>}>
              {data.receivables.top.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">No open customer invoices.</p>
              ) : (
                <div className="divide-y">
                  {data.receivables.top.map((d) => (
                    <div
                      key={d.party_id}
                      className="flex cursor-pointer items-center justify-between py-2.5 hover:bg-muted/20 px-2 rounded"
                      onClick={() => navigate(`/accounts/statements?open=${d.party_id}`)}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground" title={d.name}>{d.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {d.documents} open doc(s){d.overdue > 0 ? ` · Overdue ${inr(d.overdue)}` : ""}
                        </p>
                      </div>
                      <span className="font-semibold tabular-nums text-sm">{inr(d.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            <Panel title="Top 5 suppliers we owe" icon={ArrowUpRight}
              subtitle={`Overdue: ${inr(data.payables.overdue)} of ${inr(data.payables.total)}`}
              action={<Button variant="outline" size="sm" onClick={() => navigate("/accounts/statements?role=supplier")}>All statements</Button>}>
              {data.payables.top.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">No open supplier bills.</p>
              ) : (
                <div className="divide-y">
                  {data.payables.top.map((c) => (
                    <div
                      key={c.party_id}
                      className="flex cursor-pointer items-center justify-between py-2.5 hover:bg-muted/20 px-2 rounded"
                      onClick={() => navigate(`/accounts/statements?open=${c.party_id}`)}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground" title={c.name}>{c.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {c.documents} open bill(s){c.overdue > 0 ? ` · Overdue ${inr(c.overdue)}` : ""}
                        </p>
                      </div>
                      <span className="font-semibold tabular-nums text-sm">{inr(c.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </div>

          {/* 6-Month Trend */}
          <Panel title="Money trend, 6 months" icon={TrendingUp} subtitle="Monthly sales, collections, purchases and expenses"
            action={
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Sales</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-success" /> Collections</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-warning" /> Purchases + expenses</span>
              </div>
            }>
            <CardTable className="rounded-none border-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Month</th>
                    <th className="px-3 py-2 text-left font-medium w-1/3">Comparison</th>
                    <th className="px-3 py-2 text-right font-medium">Sales (₹)</th>
                    <th className="px-3 py-2 text-right font-medium">Collections (₹)</th>
                    <th className="px-3 py-2 text-right font-medium">Purchases (₹)</th>
                    <th className="px-3 py-2 text-right font-medium">Expenses (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.trend.map((t) => {
                    const salesPct = Math.round((t.sales / maxTrend) * 100);
                    const collPct = Math.round((t.collections / maxTrend) * 100);
                    const outPct = Math.round(((t.purchases + t.expenses) / maxTrend) * 100);
                    return (
                      <tr key={t.month} className="border-t">
                        <td className="whitespace-nowrap px-3 py-2.5 font-medium">{monthWord(t.month)}</td>
                        <td data-wide="" className="px-3 py-2.5">
                          <div className="space-y-1">
                            <div className="h-1.5 rounded-full bg-primary/80" style={{ width: `${Math.max(salesPct, 2)}%` }} />
                            <div className="h-1.5 rounded-full bg-success/80" style={{ width: `${Math.max(collPct, 2)}%` }} />
                            <div className="h-1.5 rounded-full bg-warning/80" style={{ width: `${Math.max(outPct, 2)}%` }} />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{inr(t.sales)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-success">{inr(t.collections)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{inr(t.purchases)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-warning">{inr(t.expenses)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardTable>
          </Panel>
        </div>
      )}
    </Screen>
  );
}
