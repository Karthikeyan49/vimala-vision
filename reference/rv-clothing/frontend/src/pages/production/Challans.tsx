import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { AlertTriangle, CalendarDays, Clock, Download, ExternalLink, Eye, Factory, IndianRupee, MapPin, Package, Pencil, Printer, Shirt, Truck } from "lucide-react";
import { Panel } from "@/components/erp/Panel";
import { TabbedList } from "@/components/erp/Screen";
import { ProductionPanel } from "./ProductionPanel";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, DateRangeInput, FieldGroup } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { apiBlob, apiUpload } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { days, formatDate, formatQty, humanise, inr, monthStartIso, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { versionOf } from "@/lib/editVersion";
import { pickValue, type ExportSpec } from "@/lib/exportColumns";
import { toast } from "sonner";

function downloadCsv<T>(filename: string, rows: T[], cols: { label: string; value: (r: T) => string | number }[]) {
  const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.map((c) => esc(c.label)).join(","), ...rows.map((r) => cols.map((c) => esc(c.value(r))).join(","))];
  const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface ChallanRow {
  id: number;
  challan_no: string;
  work_order_id: number;
  wo_no: string;
  party_id: number;
  party_name: string;
  party_gstin: string | null;
  unit_location_id: number;
  unit_name: string;
  issue_date: string;
  purpose: "job_work" | "rework";
  source?: "own_stock" | "supplier_direct";
  supplier_id?: number | null;
  supplier_name?: string | null;
  grn_id?: number | null;
  grn_no?: string | null;
  supplier_doc_no?: string | null;
  supplier_doc_date?: string | null;
  transporter: string | null;
  vehicle_no: string | null;
  ewb_no: string | null;
  value: number;
  status: "issued" | "part_returned" | "returned" | "cancelled";
  pending_qty: number;
  pending_by_uom?: { qty: number; uom: string }[];
  sent_text: string | null;
  age_days: number | null;
  days_left: number | null;
  flag: "ok" | "warn" | "late" | null;
  needs_ewb: boolean;
}

interface ChallanSummary {
  counts: { all?: number; open?: number; flagged?: number; returned?: number; cancelled?: number };
  open_value?: number;
  warn_days?: number;
  limit_days?: number;
}

interface ChallanLine {
  id: number;
  variant_id: number;
  description: string;
  hsn_code: string | null;
  qty: number;
  uom: string;
  uqc: string;
  rate: number;
  value: number;
  tax_rate: number | null;
  reference_tax: number | null;
  consumed_qty: number;
  returned_qty: number;
  scrap_qty: number;
  pending: number;
}

interface ChallanReturn {
  id: number;
  receipt_id: number | null;
  receipt_no: string | null;
  return_challan_no: string | null;
  return_challan_date: string | null;
  variant_id: number;
  variant_label: string;
  kind: "finished" | "consumed" | "returned" | "scrap";
  qty: number;
  uom: string;
  hsn_code: string | null;
  value: number;
  return_date: string;
  note: string | null;
}

export interface ChallanDetail extends Omit<ChallanRow, "party_name"> {
  party_name?: string;
  notes: string | null;
  can_void?: boolean;
  voided_at?: string | null;
  voided_by_name?: string | null;
  void_reason?: string | null;
  replacement_id?: number | null;
  replacement_no?: string | null;
  replaces_id?: number | null;
  replaces_no?: string | null;
  finished_pcs: number;
  standard_metres: number;
  lines: ChallanLine[];
  returns: ChallanReturn[];
  job_worker: {
    id: number;
    name: string;
    gstin: string | null;
    pan: string | null;
    state: string | null;
    state_label: string | null;
    address: string | null;
    city: string | null;
    pin: string | null;
    mobile: string | null;
  };
  supplier?: {
    id: number;
    name: string;
    gstin: string | null;
    pan: string | null;
    state: string | null;
    state_label: string | null;
    address: string | null;
    city: string | null;
    pin: string | null;
    mobile: string | null;
  } | null;
}

interface Itc04Table4Row {
  challan_id: number;
  challan_no: string;
  issue_date: string;
  wo_no: string;
  purpose: string;
  source?: "own_stock" | "supplier_direct";
  supplier_id?: number | null;
  supplier_name?: string | null;
  grn_id?: number | null;
  grn_no?: string | null;
  supplier_doc_no?: string | null;
  supplier_doc_date?: string | null;
  sent_from?: string;
  supplier_doc?: string | null;
  job_worker: string;
  job_worker_gstin: string | null;
  job_worker_state: string | null;
  job_worker_state_label: string | null;
  description: string;
  hsn_code: string | null;
  uqc: string;
  qty: number;
  taxable_value: number;
  goods_type: string;
  tax_rate: number | null;
  ewb_no: string | null;
}

interface Itc04Table5ARow {
  challan_id: number;
  challan_no: string;
  challan_date: string;
  return_date: string;
  receipt_no: string | null;
  return_challan_no: string | null;
  return_challan_date: string | null;
  job_worker: string;
  job_worker_gstin: string | null;
  job_worker_state: string | null;
  nature: string;
  description: string;
  hsn_code: string | null;
  uqc: string;
  qty: number;
  value: number;
  loss_qty: number;
  loss_uqc: string | null;
}

interface Itc04Response {
  from: string;
  to: string;
  table4: Itc04Table4Row[];
  table5a: Itc04Table5ARow[];
  totals: { table4_rows: number; table4_value: number; table5a_rows: number; table5a_value: number };
}

function pendingText(row: Pick<ChallanRow, "pending_by_uom">) {
  return (row.pending_by_uom ?? []).map((p) => qty(p.qty, p.uom)).join(" + ") || "—";
}

function sentFromText(row: Pick<Itc04Table4Row, "source" | "supplier_name" | "sent_from">) {
  if (row.sent_from) return row.sent_from;
  if (row.source === "supplier_direct") return row.supplier_name ? `Supplier direct: ${row.supplier_name}` : "Supplier direct";
  return "Our stock";
}

function supplierDocText(no?: string | null, date?: string | null, fallback?: string | null) {
  if (no) return date ? `${no} dated ${formatDate(date)}` : no;
  return fallback || "—";
}

const CHALLAN_EXPORT: ExportSpec = {
  key: "jobwork-challans", title: "Job-work challans", date: { label: "Issue date", key: "issue_date" },
  columns: [
    { key: "challan_no", label: "Challan" },
    { key: "issue_date", label: "Issued" },
    { key: "party_name", label: "Job worker" },
    { key: "wo_no", label: "Work card" },
    { key: "unit_name", label: "Unit" },
    { key: "value", label: "Value" },
    { key: "status", label: "Status" },
  ].map(({ key, label }) => ({
    key, label, value: (row: unknown) => key === "value" ? Number(pickValue(row, key) ?? 0) : String(pickValue(row, key) ?? ""),
  })).concat([
    { key: "source", label: "From", value: (row: unknown) => (row as ChallanRow).source === "supplier_direct" ? "Supplier direct" : "Our stock" },
    { key: "pending_by_uom", label: "Pending qty", value: (row: unknown) => pendingText(row as ChallanRow) },
  ]),
};

export default function Challans({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const canEdit = can(["production.issue", "production.manage"]);
  const navigate = useNavigate();
  useOpenRedirect((id) => `/production/challans/${id}`);

  const [viewMode, setViewMode] = useState<"list" | "itc04">("list");
  const list = useServerList<ChallanRow, ChallanSummary>(listFetcher("/challans"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["tab", "party_id", "unit_id", "source", "from", "to"],
    scopeAliases: { unit_id: "location_id" }, scopeAliasTypes: { unit_id: ["unit"] },
    defaultFilters: { tab: "open" },
    tabKeys: ["tab"],
  });



  const counts = list.summary?.counts ?? {};
  const activeTab = viewMode === "itc04" ? "itc04" : list.filters.tab || "all";

  const columns: Column<ChallanRow>[] = [
    {
      key: "challan_no",
      label: "Challan",
      sortKey: "date",
      render: (r) => <div data-list-cell=""><p><strong>{r.challan_no}</strong><small>{formatDate(r.issue_date)}{r.purpose === "rework" ? " · rework" : ""}</small></p></div>,
    },
    {
      key: "party",
      label: "Job worker",
      sortKey: "party",
      render: (r) => <>{r.party_name}<Under>{r.party_gstin || "No GSTIN"}</Under></>,
    },
    { key: "wo", label: "Work card", render: (r) => <><span className="font-medium">{r.wo_no}</span><Under>{r.unit_name}</Under></> },
    {
      key: "source", minor: true,
      label: "Sent from",
      render: (r) => r.source === "supplier_direct"
        ? <>Supplier direct<Under>{[r.supplier_name, r.grn_no].filter(Boolean).join(" · ")}</Under></>
        : "Our stock",
    },
    {
      key: "value",
      label: "Value",
      sortKey: "value",
      align: "right",
      render: (r) => <>{inr(r.value)}{r.needs_ewb && <Under tone="warn">E-way bill needed</Under>}</>,
    },
    { key: "pending", label: "Still with them", align: "right", render: (r) => <strong>{pendingText(r)}</strong> },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => (
        <div className="space-y-1">
          <StatusBadge value={r.status} />
          {r.age_days !== null && (
            <Under tone={r.flag === "late" ? "late" : r.flag === "warn" ? "warn" : undefined}>
              {r.flag === "late" ? `${days(Math.abs(r.days_left ?? 0))} past one year` : r.flag === "warn" ? `${days(r.days_left ?? 0)} left of one year` : `out for ${days(r.age_days)}`}
            </Under>
          )}
        </div>
      ),
    },
  ];

  return (
    <ProductionPanel embedded={embedded}
      code="PR-06"
      title="Job-Work Challans"
      description="Challans for goods sent to outside job workers. GST wants them back within one year; the 300-day alert warns in time. ITC-04 has the tables for the GST return."
      actions={
        <>
          {canEdit && <Button variant="outline" asChild><Link to="/production/work-orders">Issue from a work card</Link></Button>}
          {viewMode === "list" && <ListExport spec={CHALLAN_EXPORT} list={list} />}
        </>
      }
    >
      <TabbedList>
        <ListTabs
          ariaLabel="Challan tabs"
          value={activeTab}
          onValueChange={(v) => {
            if (v === "itc04") {
              setViewMode("itc04");
            } else {
              setViewMode("list");
              list.setFilter("tab", v);
            }
          }}
          tabs={[
            { value: "all", label: "All", count: counts.all },
            { value: "open", label: "With the job worker", count: counts.open },
            { value: "flagged", label: "Over 300 days", count: counts.flagged, badgeTone: counts.flagged ? "danger" : undefined },
            { value: "returned", label: "Returned", count: counts.returned },
            { value: "cancelled", label: "Void", count: counts.cancelled },
            { value: "itc04", label: "ITC-04 (GST)" },
          ]}
        />

        {viewMode === "itc04" ? (
          <div className="pt-4">
            <Itc04Panel onOpenChallan={(id) => navigate(`/production/challans/${id}`)} />
          </div>
        ) : (
          <ListShell
            list={list}
            columns={columns}
            moreSorts={[{ label: "Challan number", sortKey: "challan_no" }, { label: "Days out", sortKey: "age", align: "right" }, { label: "Still with them", sortKey: "pending", align: "right" }]}
            searchPlaceholder="Challan, work card, job worker or e-way bill…"
            itemLabel="challans"
            empty="No challans here"
            rowHref={(r) => `/production/challans/${r.id}`}
            rowLabel={(r) => r.challan_no}
            mainFilter={
              <PartyPicker
                aria-label="Job worker"
                role="job_worker"
                placeholder="All job workers"
                clearLabel="All job workers"
                create={false}
                value={list.filters.party_id ? Number(list.filters.party_id) : null}
                selectedLabel={list.rows.find((r) => String(r.party_id) === list.filters.party_id)?.party_name}
                onChange={(p) => list.setFilters({ party_id: p?.id ? String(p.id) : "", unit_id: "" })}
              />
            }
            moreFilters={
              <>
                <LocationSelect
                  aria-label="Unit"
                  types={["unit"]}
                  partyId={list.filters.party_id ? Number(list.filters.party_id) : null}
                  placeholder="All units"
                  create={false}
                  value={list.filters.unit_id ? Number(list.filters.unit_id) : null}
                  onChange={(v) => list.setFilter("unit_id", v ? String(v) : "")}
                />
                <NativeSelect
                  aria-label="Sent from"
                  value={list.filters.source ?? ""}
                  onChange={(v) => list.setFilter("source", v)}
                  options={[
                    { value: "", label: "Our stock and suppliers" },
                    { value: "own_stock", label: "Our stock" },
                    { value: "supplier_direct", label: "Supplier direct" },
                  ]}
                />
                <Field label="Challan date">
                  <DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""}
                    onChange={(from, to) => list.setFilters({ from, to })} />
                </Field>
              </>
            }
            rowActions={(r) => (
              <>
                <DropdownMenuItem onSelect={() => navigate(`/production/challans/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
                {canEdit && r.status !== "cancelled" && <DropdownMenuItem onSelect={() => navigate(`/production/challans/${r.id}/edit`)}><Pencil className="h-4 w-4" /> {r.needs_ewb ? "Add e-way bill" : "Edit transport"}</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => navigate(`/production/work-orders/${r.work_order_id}`)}><Factory className="h-4 w-4" /> Open {r.wo_no}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openPrintPreview(`/print/challans/${r.id}`, r.challan_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>
              </>
            )}
          />
        )}
      </TabbedList>
    </ProductionPanel>
  );
}

export function ChallanDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const canEdit = can(["production.issue", "production.manage"]);
  const rec = useRecord<ChallanDetail>("/challans", id);
  const c = rec.data;
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const warnings: string[] = [];
  const correctionFacts: [string, ReactNode][] = [];
  if (c) {
    if (c.void_reason) correctionFacts.push(["Void reason", c.void_reason], ["Voided on", formatDate(c.voided_at)], ["Voided by", c.voided_by_name]);
    if (c.replacement_id) correctionFacts.push(["Replacement challan", <Link className="text-primary underline" to={`/production/challans/${c.replacement_id}`}>{c.replacement_no}</Link>]);
    if (c.replaces_id) correctionFacts.push(["Original challan", <Link className="text-primary underline" to={`/production/challans/${c.replaces_id}`}>{c.replaces_no}</Link>]);
    if (c.flag === "late") {
      warnings.push(
        `${days(Math.abs(c.days_left ?? 0))} past the one-year GST limit (sent ${days(c.age_days ?? 0)} ago). Goods not back within one year count as sold.`,
      );
    } else if (c.flag === "warn") {
      warnings.push(
        `Close to the one-year GST limit: sent ${days(c.age_days ?? 0)} ago, ${days(c.days_left ?? 0)} left to get the rest back.`,
      );
    }
    if (c.needs_ewb) {
      warnings.push("The value is ₹50,000 or more: add the 12-digit e-way bill number before the goods go.");
    }
  }

  return (<>
      <RecordDrawer
        open={id !== null}
        onOpenChange={(v) => !v && onClose()}
        loading={rec.loading}
        error={rec.error}
        wide
        title={c ? ((c.job_worker?.name || c.party_name) ? `${c.challan_no} · ${c.job_worker?.name || c.party_name}` : c.challan_no) : "Job-work challan"}
        subtitle={c ? [c.purpose === "rework" ? "Rework" : "Job work", c.source === "supplier_direct" ? "sent directly from the supplier" : null].filter(Boolean).join(" · ") : undefined}
        facts={c ? [
          { icon: Factory, label: "Work card", value: c.wo_no, href: `/production/work-orders/${c.work_order_id}` },
          { icon: MapPin, label: "Unit", value: c.unit_name },
          { icon: CalendarDays, label: "Sent on", value: formatDate(c.issue_date) },
          { icon: Truck, label: "Vehicle", value: [c.vehicle_no, c.transporter].filter(Boolean).join(" · ") },
        ] : undefined}
        figures={c ? [
          { label: "Total value", icon: IndianRupee, value: inr(c.value), sub: c.ewb_no ? `E-way bill ${c.ewb_no}` : c.needs_ewb ? "E-way bill needed" : "" },
          { label: "Still with them", icon: Package, value: pendingText(c), sub: `of ${c.sent_text ?? c.lines.map((l) => qty(l.qty, l.uom)).join(" + ")} sent` },
          { label: "Finished pieces back", icon: Shirt, value: qty(c.finished_pcs, "pc"), sub: "" },
          { label: "Time left", icon: Clock, value: c.age_days === null ? (c.status === "cancelled" ? "Void" : "Settled") : (c.days_left ?? 0) < 0 ? `${days(-(c.days_left ?? 0))} late` : days(c.days_left ?? 0), tone: c.flag === "late" || c.flag === "warn" ? "warn" : undefined, sub: c.age_days === null ? "" : `sent ${days(c.age_days)} ago, limit one year` },
        ] : undefined}
        side={c && (
          <>
            <Panel title="Details">
              <Facts
                cols={2}
                items={[
                  ["Job worker", c.job_worker.name],
                  ["GSTIN", c.job_worker.gstin || "Unregistered"],
                  ["State", c.job_worker.state_label || "—"],
                  ["Mobile", c.job_worker.mobile],
                  ["Sent from", c.source === "supplier_direct" ? "Supplier direct" : "Our stock"],
                  ["Transporter", c.transporter],
                  ["Vehicle no", c.vehicle_no],
                  ["E-way bill no", c.ewb_no],
                  ...correctionFacts,
                ]}
              />
            </Panel>
            {c.notes && <Panel title="Notes"><p className="whitespace-pre-line text-sm">{c.notes}</p></Panel>}
            <ChallanAttachments key={c.id} id={c.id} canAttach={canEdit} />
          </>
        )}
        badge={c && <StatusBadge value={c.status} />}
        actions={<>
{c && canEdit && c.status !== "cancelled" && <Button size="sm" variant="outline" asChild><Link to={`/production/challans/${c.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}
{c && (<Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/challans/${c.id}`, c.challan_no)}>
                <Printer className="h-4 w-4" /> Print challan
              </Button>)}
{(c) && <RowActionsMenu ariaLabel="Record actions">{c && (<><DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" asChild>
                <Link to={`/production/work-orders/${c.work_order_id}`}>
                  <ExternalLink className="h-4 w-4" /> Work card {c.wo_no}
                </Link>
              </Button></DropdownMenuItem>
              {c.grn_id && c.grn_no && <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" asChild>
                <Link to={`/purchase/receipts/${c.grn_id}`}>
                  <ExternalLink className="h-4 w-4" /> Receipt {c.grn_no}
                </Link>
              </Button></DropdownMenuItem>}
              {canEdit && c.can_void && <DropdownMenuItem onSelect={() => { setVoidReason(""); setVoidOpen(true); }}>Void and replace</DropdownMenuItem>}
              </>)}</RowActionsMenu>}
</>}
      >
        {c && (
          <>
            {warnings.map((w) => <p key={w} role="alert" className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> {w}</p>)}
            {c.source === "supplier_direct" && (
              <div className="rounded-lg border border-primary/30 bg-primary/10 p-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold uppercase tracking-wide text-muted-foreground">Dispatched from</span>
                  <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground">
                    Sent directly by the supplier
                  </span>
                </div>
                {c.supplier && (
                  <p className="text-sm font-semibold">{c.supplier.name}</p>
                )}
                {c.supplier && (c.supplier.address || c.supplier.city || c.supplier.pin) && (
                  <p>{[c.supplier.address, c.supplier.city, c.supplier.pin].filter(Boolean).join(", ")}</p>
                )}
                {c.supplier && (
                  <p>
                    <strong>GSTIN:</strong> {c.supplier.gstin || "Unregistered"}
                    {c.supplier.state_label ? ` · ${c.supplier.state_label}` : ""}
                  </p>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
                  {c.supplier_doc_no && (
                    <span>
                      <strong>Supplier bill / DC:</strong> {supplierDocText(c.supplier_doc_no, c.supplier_doc_date)}
                    </span>
                  )}
                  {c.grn_id && c.grn_no && (
                    <span>
                      <strong>Our receipt:</strong>{" "}
                      <Link className="font-medium text-primary underline" to={`/purchase/receipts/${c.grn_id}`}>
                        {c.grn_no}
                      </Link>
                    </span>
                  )}
                </div>
              </div>
            )}
            <DrawerSection title="Goods sent">
              <MiniTable
                rows={c.lines}
                columns={[
                  { label: "Goods", render: (l) => <><strong>{l.description}</strong><Under>{l.hsn_code ? `HSN ${l.hsn_code}` : "No HSN"}</Under></> },
                  { label: "Sent", align: "right", render: (l) => <>{qty(l.qty, l.uom)}<Under>{l.uqc}</Under></> },
                  { label: "Rate", align: "right", render: (l) => inr(l.rate) },
                  { label: "Value", align: "right", render: (l) => inr(l.value) },
                  { label: "GST (for reference)", align: "right", render: (l) => l.reference_tax == null ? "—" : <>{inr(l.reference_tax)}{l.tax_rate != null && <Under>{l.tax_rate}%</Under>}</> },
                  { label: "Used", align: "right", render: (l) => (l.consumed_qty ? qty(l.consumed_qty, l.uom) : "—") },
                  { label: "Returned", align: "right", render: (l) => (l.returned_qty ? qty(l.returned_qty, l.uom) : "—") },
                  { label: "Scrap / loss", align: "right", render: (l) => (l.scrap_qty ? qty(l.scrap_qty, l.uom) : "—") },
                  {
                    label: "Pending",
                    align: "right",
                    render: (l) => (l.pending > 0 ? <strong className="text-warning">{qty(l.pending, l.uom)}</strong> : "0"),
                  },
                ]}
              />
            </DrawerSection>
            <DrawerSection title="Came back">
              <MiniTable
                rows={c.returns}
                empty="Nothing received back against this challan yet."
                columns={[
                  { label: "Date", render: (r) => formatDate(r.return_date) },
                  { label: "Receipt", render: (r) => r.receipt_no ?? "—" },
                  { label: "Worker return challan", render: (r) => [r.return_challan_no, r.return_challan_date && formatDate(r.return_challan_date)].filter(Boolean).join(" · ") || "—" },
                  { label: "Kind", render: (r) => <StatusBadge value={r.kind} label={humanise(r.kind)} /> },
                  { label: "Item / Size", render: (r) => r.variant_label },
                  { label: "HSN", render: (r) => r.hsn_code ?? "—" },
                  { label: "Quantity", align: "right", render: (r) => qty(r.qty, r.uom) },
                  { label: "Value", align: "right", render: (r) => inr(r.value) },
                  { label: "Note", render: (r) => r.note ?? "—" },
                ]}
              />
            </DrawerSection>
          </>
        )}
      </RecordDrawer>
      {voidOpen && c && <FormDialog open onOpenChange={setVoidOpen} title={`Void ${c.challan_no} and issue a replacement`}
        description="This corrects the challan for the same material movement. If an e-way bill was issued, reconcile it with the replacement."
        submitLabel="Void and replace" disabled={!voidReason.trim()} onSubmit={async ({ idempotencyKey }) => {
          const res = await api.post(`/challans/${c.id}/void`, { reason: voidReason, version: versionOf(c) }, { idempotencyKey, invalidates: ["/challans"] });
          rec.reload();
          onChanged();
          return res;
        }}>
        <Field label="Reason for voiding" required><Textarea rows={3} maxLength={255} autoFocus value={voidReason} onChange={(event) => setVoidReason(event.target.value)} /></Field>
      </FormDialog>}
  </>);
}

/** The second fact of a cell, in small grey text under the first. */
function Under({ tone, children }: { tone?: "warn" | "late"; children?: ReactNode }) {
  return children ? <small className={cn("block text-xs font-normal", tone === "late" ? "font-medium text-destructive" : tone === "warn" ? "font-medium text-warning" : "text-muted-foreground")}>{children}</small> : null;
}

function ChallanAttachments({ id, canAttach }: { id: number; canAttach: boolean }) {
  const [rows, setRows] = useState<{ id: number; original_name: string; created_at?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.get<typeof rows>(`/challans/${id}/documents`)
      .then((r) => { if (active) setRows(r.data); })
      .catch((error: unknown) => { if (active) setProblem(errorMessage(error)); });
    return () => { active = false; };
  }, [id]);

  const attach = async (file: File) => {
    setBusy(true);
    setProblem(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const result = await apiUpload<{ data: typeof rows[number] }>(`/challans/${id}/documents`, form);
      setRows((old) => [result.data, ...old]);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const download = async (row: typeof rows[number]) => {
    try {
      const blob = await apiBlob(`/challans/${id}/documents/${row.id}`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = row.original_name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  return (
    <Panel title="Files">
      {canAttach && <Field label="Attach a challan document">
        <Input type="file" className="max-w-full sm:max-w-sm" disabled={busy} onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void attach(file);
          event.target.value = "";
        }} />
      </Field>}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <MiniTable rows={rows} empty="No challan documents attached." columns={[
        { label: "Document", render: (row) => <Button size="sm" variant="outline" className="h-auto whitespace-normal text-left" onClick={() => void download(row)}>{row.original_name}</Button> },
        { label: "Attached", render: (row) => row.created_at ? formatDate(row.created_at) : "—" },
      ]} />
    </Panel>
  );
}

export function EditTransportDialog({
  challan,
  onClose,
  onSaved,
  page = false,
}: {
  challan: ChallanDetail;
  onClose: () => void;
  onSaved: () => void;
  page?: boolean;
}) {
  const [transporter, setTransporter] = useState(challan.transporter ?? "");
  const [vehicleNo, setVehicleNo] = useState(challan.vehicle_no ?? "");
  const [ewbNo, setEwbNo] = useState(challan.ewb_no ?? "");
  const [notes, setNotes] = useState(challan.notes ?? "");

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={page ? `Edit ${challan.challan_no}` : `Transport & E-way bill — ${challan.challan_no}`}
      description="Transport and notes can be corrected here. Posted goods, quantities and value stay on the original challan."
      summary={page ? <FormSummary title={challan.challan_no} rows={[
        { label: "Job worker", value: challan.job_worker?.name ?? challan.party_name ?? "—" },
        { label: "Sent on", value: formatDate(challan.issue_date) },
        { label: "Value", value: inr(challan.value), strong: true },
      ]} /> : undefined}
      submitLabel={page ? "Save changes" : "Save details"}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.put(`/challans/${challan.id}`, {
          transporter: transporter || null,
          vehicle_no: vehicleNo || null,
          ewb_no: ewbNo || null,
          notes: notes || null,
          version: versionOf(challan),
        }, { idempotencyKey });
        onSaved();
        return res;
      }}
    >
      <FieldGroup title="Transport and note" icon={Truck}>
        <Field label="Transporter" className="sm:col-span-2">
          <Input value={transporter} onChange={(e) => setTransporter(e.target.value)} placeholder="e.g. Sri Murugan Transport" />
        </Field>
        <Field label="Vehicle number" hint="e.g. TN28AB1234">
          <CodeInput value={vehicleNo} onChange={setVehicleNo} extra="- " placeholder="TN28AB1234" />
        </Field>
        <Field label="E-way bill number (12 digits)">
          <CodeInput digitsOnly length={12} value={ewbNo} onChange={setEwbNo} placeholder="331009876543" />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function Itc04Panel({ onOpenChallan }: { onOpenChallan: (id: number) => void }) {
  const [from, setFrom] = useState(monthStartIso());
  const [to, setTo] = useState(todayIso());
  const [partyId, setPartyId] = useState<number | null>(null);
  const [data, setData] = useState<Itc04Response | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setData(null);
    api
      .get<Itc04Response>("/challans/itc04", { from, to, party_id: partyId ?? undefined })
      .then((r) => {
        if (live) setData(r.data ?? null);
      })
      .catch((e: unknown) => { if (live) setError(errorMessage(e)); })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [from, to, partyId]);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-4">
        <Field label="Period" className="sm:col-span-2">
          <DateRangeInput
            from={from}
            to={to}
            onChange={(f, t) => {
              setFrom(f);
              setTo(t);
            }}
          />
        </Field>
        <Field label="Job worker">
          <PartyPicker role="job_worker" value={partyId} onChange={(p) => setPartyId(p?.id ?? null)} placeholder="All job workers" />
        </Field>
        <div className="flex items-end justify-end gap-2">
          {data && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                downloadCsv(
                  `ITC04_Table4_${from}_${to}.csv`,
                  data.table4,
                  [
                    { label: "Challan No", value: (r) => r.challan_no },
                    { label: "Challan Date", value: (r) => r.issue_date },
                    { label: "Job Worker", value: (r) => r.job_worker },
                    { label: "GSTIN", value: (r) => r.job_worker_gstin ?? "" },
                    { label: "State", value: (r) => r.job_worker_state_label ?? "" },
                    { label: "Sent from", value: (r) => sentFromText(r) },
                    { label: "Supplier bill/DC no. & date", value: (r) => r.supplier_doc_no ? supplierDocText(r.supplier_doc_no, r.supplier_doc_date) : (r.supplier_doc ?? "") },
                    { label: "Description", value: (r) => r.description },
                    { label: "Goods Type", value: (r) => r.goods_type },
                    { label: "HSN", value: (r) => r.hsn_code ?? "" },
                    { label: "UQC", value: (r) => r.uqc },
                    { label: "Quantity", value: (r) => r.qty },
                    { label: "Taxable Value", value: (r) => r.taxable_value },
                    { label: "Reference GST Rate %", value: (r) => r.tax_rate ?? "" },
                  ],
                )
              }
            >
              <Download className="h-4 w-4" /> Export Table 4 CSV
            </Button>
          )}
        </div>
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading ITC-04 tables…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {data && (
        <>
          <p className="text-sm text-muted-foreground">Use these CSV worksheets to prepare and reconcile ITC-04 in the filing utility.</p>
          <div className="rounded-xl border bg-card p-4">
            <Facts
              cols={4}
              items={[
                ["Table 4 lines (Goods sent)", data.totals.table4_rows],
                ["Table 4 taxable value", <strong key="t4">{inr(data.totals.table4_value)}</strong>],
                ["Table 5A lines (Received back)", data.totals.table5a_rows],
                ["Table 5A value", <strong key="t5">{inr(data.totals.table5a_value)}</strong>],
              ]}
            />
          </div>

          <section className="space-y-3 rounded-xl border bg-card p-4">
            <h3 className="text-sm font-semibold">Table 4 — Goods sent to job workers in the period</h3>
            <MiniTable
              rows={data.table4}
              defaultSort="issue_date"
              defaultDir="desc"
              empty="No challans issued in this period."
              columns={[
                {
                  label: "Challan",
                  render: (r) => (
                    <button type="button" className="font-medium text-primary underline" onClick={() => onOpenChallan(r.challan_id)}>
                      {r.challan_no}
                    </button>
                  ),
                },
                { label: "Date", sortKey: "issue_date", render: (r) => formatDate(r.issue_date) },
                { label: "Job worker", render: (r) => r.job_worker },
                { label: "GSTIN", render: (r) => r.job_worker_gstin || "Unregistered" },
                { label: "State", render: (r) => r.job_worker_state_label ?? "—" },
                { label: "Sent from", render: (r) => sentFromText(r) },
                { label: "Supplier bill/DC no. & date", render: (r) => supplierDocText(r.supplier_doc_no, r.supplier_doc_date, r.supplier_doc) },
                { label: "Description", render: (r) => r.description },
                { label: "HSN", render: (r) => r.hsn_code ?? "—" },
                { label: "UQC", render: (r) => r.uqc },
                { label: "Qty", align: "right", render: (r) => formatQty(r.qty) },
                { label: "Taxable value", align: "right", render: (r) => inr(r.taxable_value) },
              ]}
            />
          </section>

          <section className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Table 5A — Goods received back from job workers in the period</h3>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadCsv(
                    `ITC04_Table5A_${from}_${to}.csv`,
                    data.table5a,
                    [
                      { label: "Original Challan No", value: (r) => r.challan_no },
                      { label: "Original Challan Date", value: (r) => r.challan_date },
                      { label: "Return Date", value: (r) => r.return_date },
                      { label: "Worker Return Challan No", value: (r) => r.return_challan_no ?? "" },
                      { label: "Worker Return Challan Date", value: (r) => r.return_challan_date ?? "" },
                      { label: "ERP Receipt No", value: (r) => r.receipt_no ?? "" },
                      { label: "Job Worker", value: (r) => r.job_worker },
                      { label: "GSTIN", value: (r) => r.job_worker_gstin ?? "" },
                      { label: "Job Worker State", value: (r) => r.job_worker_state ?? "" },
                      { label: "Nature of Transaction", value: (r) => r.nature },
                      { label: "Description", value: (r) => r.description },
                      { label: "HSN", value: (r) => r.hsn_code ?? "" },
                      { label: "UQC", value: (r) => r.uqc },
                      { label: "Quantity", value: (r) => r.qty },
                      { label: "Loss Quantity", value: (r) => r.loss_qty || "" },
                      { label: "Loss UQC", value: (r) => r.loss_uqc ?? "" },
                      { label: "Value", value: (r) => r.value },
                    ],
                  )
                }
              >
                <Download className="h-4 w-4" /> Export Table 5A CSV
              </Button>
            </div>
            <MiniTable
              rows={data.table5a}
              defaultSort="return_date"
              defaultDir="desc"
              empty="No goods received back against job-work challans in this period."
              columns={[
                {
                  label: "Original challan",
                  render: (r) => (
                    <button type="button" className="font-medium text-primary underline" onClick={() => onOpenChallan(r.challan_id)}>
                      {r.challan_no}
                    </button>
                  ),
                },
                { label: "Challan date", sortKey: "challan_date", render: (r) => formatDate(r.challan_date) },
                { label: "Return date", sortKey: "return_date", render: (r) => formatDate(r.return_date) },
                { label: "Worker return challan", render: (r) => [r.return_challan_no, r.return_challan_date && formatDate(r.return_challan_date)].filter(Boolean).join(" · ") || "—" },
                { label: "ERP receipt", render: (r) => r.receipt_no ?? "—" },
                { label: "Job worker", render: (r) => r.job_worker },
                { label: "GSTIN", render: (r) => r.job_worker_gstin || "Unregistered" },
                { label: "Nature", render: (r) => r.nature },
                { label: "Description", render: (r) => r.description },
                { label: "HSN", render: (r) => r.hsn_code ?? "—" },
                { label: "UQC", render: (r) => r.uqc },
                { label: "Qty", align: "right", render: (r) => formatQty(r.qty) },
                { label: "Value", align: "right", render: (r) => inr(r.value) },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
