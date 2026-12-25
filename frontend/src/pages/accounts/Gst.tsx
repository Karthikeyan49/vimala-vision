import { useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { MiniTable, type MiniColumn } from "@/components/erp/MiniTable";
import { FigureRow, Screen, TabbedList } from "@/components/erp/Screen";
import { MonthInput } from "@/components/forms";
import { monthLabel } from "@/components/forms/inputs";
import { ListTabs } from "@/components/list/ListTabs";
import { PaginationBar } from "@/components/PaginationBar";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatQty, inr } from "@/lib/format";
import { downloadGst, type GstData, type GstMonth, type GstRow, type GstTotal } from "./gstWorkbook";
import { thisMonth } from "./ProviderShare";
import { Notice, recordUrl } from "./shared";

const TAX: MiniColumn<GstTotal | GstRow>[] = [
  { label: "Before GST", align: "right", render: (r) => inr(r.taxable) }, { label: "CGST", align: "right", render: (r) => inr(r.cgst) }, { label: "SGST", align: "right", render: (r) => inr(r.sgst) }, { label: "IGST", align: "right", render: (r) => (r.igst ? inr(r.igst) : "—") }, { label: "Total", align: "right", render: (r) => <span className="font-medium">{inr(r.total)}</span> },
];

/** The registers the auditor files from. Filing itself is not done here. */
export default function Gst() {
  const [params, setParams] = useSearchParams(); const { modules } = useAuth();
  const tab = params.get("tab") ?? "sales"; const month = params.get("month") ?? thisMonth();
  const go = (p: Record<string, string>) => setParams((old) => { const next = new URLSearchParams(old); Object.entries(p).forEach(([k, v]) => next.set(k, v)); return next; }, { replace: true });
  const { data, error } = useFetch<GstData>("/admin/gst", { month });
  const months = useFetch<{ rows: GstMonth[] }>(tab === "months" ? "/admin/gst/months" : null, { month });
  const [busy, setBusy] = useState(false);
  const maySet = !modules || modules.includes("settings");
  const save = async () => { if (!data) return; setBusy(true); try { await downloadGst(data, (await api.get<{ rows: GstMonth[] }>("/admin/gst/months", { month })).data.rows); toast.success("Excel file saved"); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } };
  const waiting = !data ? null : data.covers === ""
    ? <Notice title="Set what the GST bill covers first" action={maySet && <Button size="sm" asChild><Link to="/settings">Open Business settings</Link></Button>}>The full recharge, or only our share: the auditor decides. Until it is set there is no sales register, HSN summary or GST to pay.{!maySet && " The owner sets it in Settings, Business."}</Notice>
    : data.no_share > 0 ? <Notice title="Set our share first" action={<Button size="sm" asChild><Link to={`/provider-share?month=${month}`}>Open Provider share</Link></Button>}>The GST bill covers only our share, and {inr(data.no_share)} of recharges in this month have no share set.</Notice> : null;
  return (
    <Screen code="AC-06" title="GST" description="Sales register, purchase register, HSN summary and monthly totals for the auditor. Every price has its GST inside. Cancelled bills are left out. Filing is done by the auditor."
      actions={<Button disabled={!data || busy} onClick={() => void save()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />} Download Excel</Button>}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {waiting}
      {data?.covers === "share" && data.online_ours > 0 && <Notice title={`${inr(data.online_ours)} is not in the sales register`}>It is our share of recharges that customers paid to the provider online. Ask the auditor if we bill the provider for it.</Notice>}
      {data && !waiting && !data.sac && <Notice title="The SAC for recharge is not set" action={maySet && <Button size="sm" variant="outline" asChild><Link to="/settings">Open Business settings</Link></Button>}>The HSN summary shows recharges as “Not set”.</Notice>}
      <TabbedList>
        <ListTabs ariaLabel="Register" value={tab} onValueChange={(v) => go({ tab: v })} tabs={[{ value: "sales", label: "Sales register", count: data?.sales?.length }, { value: "purchases", label: "Purchase register", count: data?.purchases.length }, { value: "hsn", label: "HSN summary", count: data?.hsn?.length }, { value: "months", label: "Monthly totals" }]} />
        <section data-list-card="" className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <MonthInput value={month} onChange={(m) => go({ month: m })} />
            {data && <p className="text-xs text-muted-foreground">{data.gstin ? `GSTIN ${data.gstin} · ` : "GSTIN not set · "}State {data.state} · GST on recharge {data.rate}%{data.covers && ` · Bill covers ${data.covers === "full" ? "the full recharge" : "only our share"}`}</p>}
          </div>
          {!data ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
            : tab === "purchases" ? <Register key={`p${month}`} rows={data.purchases} total={data.purchases_total} party="Supplier" empty="No purchases with GST in this month" />
            : tab === "months" ? <Months rows={months.data?.rows} onOpen={(m) => go({ month: m, tab: "sales" })} />
            : waiting ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing is shown until it is set.</p>
            : tab === "hsn" ? <MiniTable rows={data.hsn!} empty="No sales in this month" columns={[{ label: "HSN or SAC", render: (h) => <span className="font-medium text-foreground">{h.hsn || "Not set"}</span> }, { label: "For", render: (h) => h.what }, { label: "GST", align: "right", render: (h) => `${h.rate}%` }, { label: "Quantity", align: "right", render: (h) => formatQty(h.qty) }, ...(TAX as MiniColumn<(typeof data.hsn & object)[number]>[])]} footer={[{ label: "Total", value: inr(data.sales_total!.total), strong: true }]} />
            : <Register key={`s${month}`} rows={data.sales!} total={data.sales_total!} party="Customer" sales empty="No bills in this month" />}
        </section>
      </TabbedList>
    </Screen>
  );
}

const PAGE = 50;

/** One register: the totals on top, then the bills, fifty at a time. The Excel file has them all. */
function Register({ rows, total, party, sales, empty }: { rows: GstRow[]; total: GstTotal; party: string; sales?: boolean; empty: ReactNode }) {
  const navigate = useNavigate(); const [search, setSearch] = useState(""); const [page, setPage] = useState(1);
  const q = search.trim().toLowerCase(); const shown = q ? rows.filter((r) => `${r.bill_no} ${r.party} ${r.gstin} ${r.what} ${r.hsn ?? ""}`.toLowerCase().includes(q)) : rows;
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)); const at = Math.min(page, pages);
  return (
    <>
      <FigureRow items={[{ label: "Before GST", value: inr(total.taxable) }, { label: "CGST", value: inr(total.cgst) }, { label: "SGST", value: inr(total.sgst) }, { label: "IGST", value: inr(total.igst) }, { label: "Total", value: inr(total.total) }]} />
      {rows.length > 10 && <SearchInput containerClassName="w-full max-w-md" value={search} placeholder="Bill, name or GSTIN…" onChange={(e) => { setSearch(e.target.value); setPage(1); }} />}
      <MiniTable<GstRow> rows={shown.slice((at - 1) * PAGE, at * PAGE)} empty={empty} onRowClick={(r) => { const url = recordUrl(r.src, r.record_id); if (url) navigate(url); }} columns={[
        { label: "Date", render: (r) => <span className="whitespace-nowrap">{formatDate(r.date)}</span> }, { label: sales ? "Bill" : "Supplier's bill", render: (r) => <span className="font-medium text-foreground">{r.bill_no || "Not entered"}</span> },
        { label: party, render: (r) => <>{r.party || "—"}<small className="block text-xs text-muted-foreground">{r.gstin || "No GSTIN"}</small></> }, { label: "For", render: (r) => <>{r.what}<small className="block text-xs text-muted-foreground">{[sales && (r.hsn || "No HSN"), `${r.rate}%`].filter(Boolean).join(" · ")}</small></> }, ...(TAX as MiniColumn<GstRow>[]),
      ]} />
      {shown.length > PAGE && <PaginationBar page={at} totalPages={pages} total={shown.length} onPage={setPage} itemLabel="rows" />}
    </>
  );
}

function Months({ rows, onOpen }: { rows?: GstMonth[]; onOpen: (month: string) => void }) {
  if (!rows) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  const unknown = <span className="text-warning">Not known yet</span>;
  return (
    <MiniTable<GstMonth> rows={rows} onRowClick={(m) => onOpen(m.month)} columns={[
      { label: "Month", render: (m) => <span className="font-medium text-foreground">{monthLabel(m.month)}</span> }, { label: "Sales before GST", align: "right", render: (m) => m.sales ? inr(m.sales.taxable) : unknown }, { label: "GST on sales", align: "right", render: (m) => m.sales ? inr(m.sales.tax) : unknown },
      { label: "Purchases before GST", align: "right", render: (m) => inr(m.purchases.taxable) }, { label: "GST on purchases", align: "right", render: (m) => inr(m.purchases.tax) }, { label: "Difference", align: "right", render: (m) => m.to_pay === null ? unknown : <span className="font-medium">{inr(m.to_pay)}</span> },
    ]} />
  );
}
