import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FigureRow } from "@/components/erp/FigureRow";
import { MiniTable, type MiniColumn } from "@/components/erp/MiniTable";
import { DateRangeInput, monthLabel } from "@/components/forms";
import { ListTabs } from "@/components/list/ListTabs";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import type { ExportColumn } from "@/lib/exportCsv";
import { formatDate, formatQty, inr, monthStartIso, todayIso } from "@/lib/format";

interface Tax { value: number; taxable: number; cgst: number; sgst: number; igst: number }
interface Line extends Tax { kind: "recharge" | "installation" | "sale" | "order" | "expense"; id: number; date: string; bill: string; party: string; gstin: string; about: string; hsn?: string; qty?: number | null; unit?: string; rate: number }
interface Hsn extends Tax { hsn: string; about: string; unit: string; rate: number; qty: number | null }
type Total = Tax & { tax: number };
interface Month { month: string; sold: Total | null; bought: Total }
interface Data { year: [string, string]; covers: "full" | "share" | null; rate: number; state: string; gstin: string; sac: string; sold: Line[] | null; missing_share: string[]; bought: Line[]; waiting_orders: number; hsn: Hsn[] | null; totals: { sold: Total | null; bought: Total }; months: Month[] }

const taxCols = <T extends Tax>(): MiniColumn<T>[] => [{ label: "Taxable", align: "right", render: (x) => inr(x.taxable) }, { label: "CGST", align: "right", render: (x) => inr(x.cgst) }, { label: "SGST", align: "right", render: (x) => inr(x.sgst) }, { label: "IGST", align: "right", render: (x) => inr(x.igst) }, { label: "Total", align: "right", render: (x) => inr(x.value) }];
const col = <T,>(key: string, label: string, value: (r: T) => string | number | null | undefined): ExportColumn<T> => ({ key, label, value } as ExportColumn<T>);
const taxExport = <T extends Tax>(): ExportColumn<T>[] => [col("taxable", "Taxable", (x) => x.taxable), col("cgst", "CGST", (x) => x.cgst), col("sgst", "SGST", (x) => x.sgst), col("igst", "IGST", (x) => x.igst), col("value", "Total", (x) => x.value)];
const register: ExportColumn<Line>[] = [col("date", "Date", (x) => formatDate(x.date)), col("bill", "Bill", (x) => x.bill), col("party", "Name", (x) => x.party), col("gstin", "GSTIN", (x) => x.gstin), col("about", "What", (x) => x.about), col("hsn", "HSN or SAC", (x) => x.hsn), col("rate", "GST %", (x) => x.rate), ...taxExport<Line>()];
const pageOf = (x: Line) => ({ recharge: `/collections/${x.id}`, installation: `/collections/${x.id}`, sale: `/sales/${x.id}`, order: `/inventory/purchases/${x.id}`, expense: `/expenses/${x.id}` })[x.kind];
const footer = (t: Total) => [{ label: "Taxable", value: inr(t.taxable) }, { label: "GST", value: inr(t.tax) }, { label: "Total", value: inr(t.value), strong: true }];

/** The registers for the auditor. Filing is done by the auditor. */
export default function Gst() {
  const [params, setParams] = useSearchParams(); const tab = params.get("tab") ?? "months"; const navigate = useNavigate(); const { modules, role } = useAuth();
  const [range, setRange] = useState({ from: monthStartIso(), to: todayIso() }); const { data: d, error } = useFetch<Data>("/admin/gst", range); const owner = role === "admin" && !modules; const may = (m: string) => !modules || modules.includes(m);
  const open = (x: Line) => { const m = { recharge: "collections", installation: "collections", sale: "sales", order: "purchase_orders", expense: "expenses" }[x.kind]; if (may(m)) navigate(pageOf(x)); else toast.info("Your role cannot open this page"); };
  const toSet = d && !d.covers; const set = <Link className="font-medium text-primary underline-offset-4 hover:underline" to="/settings">Settings</Link>;
  const excel = async () => {
    if (!d) return; const { downloadSheets } = await import("@/lib/exportCsv");
    downloadSheets(`gst-${range.from}-to-${range.to}`, [
      ...(d.sold ? [{ name: "Sales register", columns: register, rows: d.sold }] : []), { name: "Purchase register", columns: register.filter((c) => c.key !== "hsn"), rows: d.bought },
      ...(d.hsn ? [{ name: "HSN summary", columns: [col<Hsn>("hsn", "HSN or SAC", (x) => x.hsn), col<Hsn>("about", "What", (x) => x.about), col<Hsn>("unit", "Unit", (x) => x.unit), col<Hsn>("qty", "Quantity", (x) => x.qty), col<Hsn>("rate", "GST %", (x) => x.rate), ...taxExport<Hsn>()], rows: d.hsn }] : []),
      { name: "Monthly totals", columns: [col<Month>("month", "Month", (m) => monthLabel(m.month.slice(0, 7))), col<Month>("sales", "Sales", (m) => m.sold?.value ?? "Not set"), col<Month>("out", "GST on sales", (m) => m.sold?.tax ?? "Not set"), col<Month>("buy", "Purchases", (m) => m.bought.value), col<Month>("in", "GST on purchases", (m) => m.bought.tax), col<Month>("diff", "Difference", (m) => (m.sold ? Math.round((m.sold.tax - m.bought.tax) * 100) / 100 : "Not set"))], rows: d.months },
    ]);
  };
  return (
    <Screen code="AC-06" title="GST" description="Sales and purchases with their GST, for the auditor. Prices have their GST in them. The auditor does the filing." actions={<Button disabled={!d} onClick={() => void excel()}><FileSpreadsheet className="h-4 w-4" /> Excel for the auditor</Button>}>
      <div className="space-y-5">
        <DateRangeInput presets={["month", "lastMonth", "fy"]} from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {error && <p className="text-sm text-destructive">{error}</p>}
        {toSet && <p className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm"><span className="font-medium">It must be set what the recharge bill covers: the full recharge, or only our share.</span> Until then no GST on sales is shown. {owner ? <>Set it under {set}.</> : "The owner sets it under Settings."}</p>}
        {d && d.missing_share.length > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm">Our share is not set for {d.missing_share.join(", ")}, so their recharges are not in these figures. {may("provider_share") && <Link className="font-medium text-primary underline-offset-4 hover:underline" to="/provider-share">Set it under Provider share</Link>}</p>}
        {d && !d.gstin && <p className="text-sm text-muted-foreground">Our own GSTIN is not entered yet{owner ? <> ({set})</> : ""}.</p>}
        {d && <FigureRow items={[{ label: "GST on sales", value: d.totals.sold ? inr(d.totals.sold.tax) : "Not set", sub: d.totals.sold ? `On ${inr(d.totals.sold.taxable)}` : "See above" }, { label: "GST on purchases", value: inr(d.totals.bought.tax), sub: `On ${inr(d.totals.bought.taxable)}` }, { label: "Difference", value: d.totals.sold ? inr(d.totals.sold.tax - d.totals.bought.tax) : "—", sub: "Before the auditor's check" }, { label: "Rate for recharges", value: `${d.rate}%`, sub: d.covers ? (d.covers === "full" ? "On the full recharge" : "On our share") : "Not set" }]} />}
        {d && (
          <TabbedList>
            <ListTabs ariaLabel="GST" value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })} tabs={[{ value: "months", label: "Monthly totals" }, { value: "sales", label: "Sales register", count: d.sold?.length }, { value: "purchases", label: "Purchase register", count: d.bought.length }, { value: "hsn", label: "HSN summary" }]} />
            <div className="border border-t-0 bg-card p-4">
              {tab === "months" && <><p className="mb-3 text-sm text-muted-foreground">Financial year {formatDate(d.year[0])} to {formatDate(d.year[1])}</p><MiniTable rows={d.months} columns={[{ label: "Month", render: (m) => <span className="font-medium">{monthLabel(m.month.slice(0, 7))}</span> }, { label: "Sales", align: "right", render: (m) => (m.sold ? inr(m.sold.value) : "Not set") }, { label: "GST on sales", align: "right", render: (m) => (m.sold ? inr(m.sold.tax) : "Not set") }, { label: "Purchases", align: "right", render: (m) => inr(m.bought.value) }, { label: "GST on purchases", align: "right", render: (m) => inr(m.bought.tax) }, { label: "Difference", align: "right", render: (m) => (m.sold ? <span className="font-semibold">{inr(m.sold.tax - m.bought.tax)}</span> : "—") }]} /></>}
              {tab === "sales" && (d.sold ? <MiniTable rows={d.sold} empty="Nothing sold in these days" onRowClick={open} columns={[{ label: "Date", render: (x) => formatDate(x.date) }, { label: "Bill", render: (x) => x.bill }, { label: "Customer", render: (x) => <>{x.party}<small className="block text-xs text-muted-foreground">{[x.about, x.gstin].filter(Boolean).join(" · ")}</small></> }, { label: "HSN or SAC", render: (x) => x.hsn || <span className="text-warning">Not set</span> }, { label: "GST", align: "right", render: (x) => `${x.rate}%` }, ...taxCols<Line>()]} footer={footer(d.totals.sold!)} /> : <NotSet />)}
              {tab === "purchases" && <><MiniTable rows={d.bought} empty="Nothing bought with GST in these days" onRowClick={open} columns={[{ label: "Date", render: (x) => formatDate(x.date) }, { label: "Bill", render: (x) => x.bill }, { label: "Supplier", render: (x) => <>{x.party || "—"}<small className="block text-xs text-muted-foreground">{x.about} · {x.gstin || <span className="text-warning">no GSTIN</span>}</small></> }, { label: "GST", align: "right", render: (x) => `${x.rate}%` }, ...taxCols<Line>()]} footer={footer(d.totals.bought)} /><p className="mt-3 text-xs text-muted-foreground">An order comes in on the day its last goods were received. Expenses are here when their GST was filled in.{d.waiting_orders > 0 && ` ${d.waiting_orders} order${d.waiting_orders === 1 ? " has" : "s have"} goods still to come and ${d.waiting_orders === 1 ? "is" : "are"} not here yet.`}</p></>}
              {tab === "hsn" && (d.hsn ? <><MiniTable rows={d.hsn} empty="Nothing sold in these days" columns={[{ label: "HSN or SAC", render: (x) => x.hsn || <span className="text-warning">Not set</span> }, { label: "What", render: (x) => x.about }, { label: "Quantity", align: "right", render: (x) => (x.qty === null ? "—" : `${formatQty(x.qty)} ${x.unit}`) }, { label: "GST", align: "right", render: (x) => `${x.rate}%` }, ...taxCols<Hsn>()]} footer={footer(d.totals.sold!)} />{!d.sac && <p className="mt-3 text-sm text-warning">The SAC number for recharges is not entered. The auditor knows it; the owner sets it under Settings.</p>}</> : <NotSet />)}
            </div>
          </TabbedList>
        )}
      </div>
    </Screen>
  );
}
const NotSet = () => <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">It must be set first what the recharge bill covers. See the note above.</p>;
