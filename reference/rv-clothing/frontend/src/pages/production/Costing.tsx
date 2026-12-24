import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { AlertTriangle, CalendarDays, Calculator, CheckCircle2, Copy, Eye, Factory, GraduationCap, History, IndianRupee, Pencil, Plus, Printer, RefreshCw, Shirt, SlidersHorizontal, Trash2, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { CardTable } from "@/components/erp/CardTable";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { TabbedList } from "@/components/erp/Screen";
import { ProductionPanel } from "./ProductionPanel";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ItemPicker, SchoolSelect } from "@/components/erp/Pickers";
import { ListExport } from "@/components/raymond/ListExport";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import type { ExportSpec } from "@/lib/exportColumns";
import { formatDate, formatQty, humanise, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { cn } from "@/lib/utils";
import type { CountsSummary } from "@/types/common";
import { versionOf } from "@/lib/editVersion";

/** A cost sheet's `version` is its revision number; its edit lock is `lock_version` (migration 022). */
const lockOf = (sheet: unknown) => versionOf({ version: (sheet as { lock_version?: number } | null)?.lock_version });

export interface CostSheetRow {
  id: number;
  sheet_no: string;
  output_item_id: number;
  item_sku: string;
  item_name: string;
  school_id: number | null;
  school_name: string | null;
  pattern_id?: number | null;
  pattern_code?: string | null;
  pattern_name?: string | null;
  size: string | null;
  version: number;
  status: "draft" | "active" | "superseded";
  labour_mode?: "job_work" | "in_house";
  batch_qty: number;
  fabric_cost: number;
  trim_cost: number;
  job_cost: number;
  wage_cost?: number;
  wastage_pct: number;
  component_wastage?: boolean;
  inputs_changed?: boolean;
  wastage_cost: number;
  overhead_pct: number;
  overhead_cost: number;
  other_cost: number;
  total_cost: number;
  selling_price: number | null;
  margin_pct: number | null;
  effective_from: string;
  created_by_name: string | null;
}

interface CostSheetLine {
  id?: number;
  component: "fabric" | "trim" | "job_work" | "wages" | "wastage" | "overhead" | "other";
  variant_id?: number | null;
  description: string;
  uom: string | null;
  qty: number;
  rate: number;
  amount: number;
}

export interface CostSheetVersionRow {
  id: number;
  sheet_no: string;
  version: number;
  status: string;
  labour_mode?: "job_work" | "in_house";
  total_cost: number;
  selling_price: number | null;
  margin_pct: number | null;
  effective_from: string;
}

export interface CostSheetDetail extends CostSheetRow {
  notes: string | null;
  activated_at: string | null;
  activated_by_name: string | null;
  margin_amount: number | null;
  job_work_cost?: number;
  lines: CostSheetLine[];
  warnings?: string[];
  previous?: {
    id: number;
    sheet_no: string;
    version: number;
    status?: string;
    total_cost: number;
    selling_price: number | null;
    margin_pct: number | null;
    effective_from: string;
  } | null;
  versions?: CostSheetVersionRow[];
}

const csCol = (
  key: string,
  label: string,
  get: (r: CostSheetRow) => string | number | null | undefined,
  offByDefault = false,
) => ({
  key,
  label,
  offByDefault,
  value: (row: unknown) => get(row as CostSheetRow) ?? "",
});

const COST_SHEETS_EXPORT: ExportSpec = {
  key: "cost-sheets",
  title: "Garment Costing",
  date: { key: "effective_from", label: "Effective" },
  columns: [
    csCol("sheet_no", "Cost sheet", (r) => r.sheet_no),
    csCol("version", "Version", (r) => `v${r.version}`),
    csCol("item_name", "Garment", (r) => r.item_name),
    csCol("item_sku", "SKU", (r) => r.item_sku),
    csCol("pattern", "Pattern", (r) => (r.pattern_name ? `${r.pattern_name}${r.pattern_code ? ` (${r.pattern_code})` : ""}` : "")),
    csCol("size", "Size", (r) => r.size ?? "All sizes"),
    csCol("school", "School", (r) => r.school_name ?? "General"),
    csCol("labour_mode", "Labour basis", (r) => (r.labour_mode === "in_house" ? "In-house" : "Job work")),
    csCol("fabric_cost", "Fabric", (r) => r.fabric_cost),
    csCol("trim_cost", "Trims", (r) => r.trim_cost),
    csCol("job_cost", "Labour / Job", (r) => r.job_cost),
    csCol("wastage_cost", "Waste", (r) => r.wastage_cost),
    csCol("overhead_cost", "Overhead", (r) => r.overhead_cost),
    csCol("other_cost", "Other", (r) => r.other_cost, true),
    csCol("total_cost", "Total / pc", (r) => r.total_cost),
    csCol("selling_price", "Selling price", (r) => r.selling_price),
    csCol("margin_pct", "Margin %", (r) => r.margin_pct),
    csCol("effective_from", "Effective", (r) => formatDate(r.effective_from)),
    csCol("status", "Status", (r) => humanise(r.status)),
  ],
};

export default function Costing({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const canManage = can("costing.manage");
  useOpenRedirect((id) => `/production/costing/${id}`);

  const list = useServerList<CostSheetRow, CountsSummary>(listFetcher("/cost-sheets"), {
    defaultSort: "item",
    defaultDir: "asc",
    filterKeys: ["status", "output_item_id", "school_id", "pattern_id", "labour_mode"],
    defaultFilters: { status: "active" },
    tabKeys: ["status"],
  });

  const navigate = useNavigate();

  const counts = list.summary?.counts ?? {};

  const columns: Column<CostSheetRow>[] = [
    { key: "sheet_no", label: "Cost sheet", sortKey: "effective", render: (r) => <div data-list-cell=""><p><strong>{r.sheet_no}</strong><small>v{r.version} from {formatDate(r.effective_from)}</small></p></div> },
    { key: "item", label: "Garment", sortKey: "item", render: (r) => <><span className="font-medium">{r.item_name}</span><Under>{[r.item_sku, r.pattern_name ?? r.pattern_code].filter(Boolean).join(" · ")}</Under></> },
    { key: "school", label: "School", sortKey: "school", render: (r) => <>{r.school_name ?? "Every school"}<Under>{r.size ? `Size ${r.size}` : "all sizes"}</Under></> },
    { key: "made", minor: true, label: "Cloth and trims", align: "right", render: (r) => <>{inr(r.fabric_cost)}<Under>+ {inr(r.trim_cost)} trims</Under></> },
    { key: "job", minor: true, label: "Labour", align: "right", render: (r) => <>{inr(r.job_cost)}<Under>{r.labour_mode === "in_house" ? "in-house" : "job work"}</Under></> },
    { key: "total", label: "Cost per piece", sortKey: "total", align: "right", render: (r) => <strong>{inr(r.total_cost)}</strong> },
    {
      key: "margin",
      label: "Selling price",
      sortKey: "margin",
      align: "right",
      render: (r) => <>{r.selling_price !== null ? inr(r.selling_price) : "—"}{r.margin_pct !== null && <small className={cn("block text-xs font-medium", r.margin_pct < 10 ? "text-warning" : "text-success")}>{r.margin_pct}% margin</small>}</>,
    },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <ProductionPanel embedded={embedded}
      code="PR-07"
      title="Garment Costing"
      description="What a piece costs from its cutting standard, trims, labour, waste and overhead, beside its selling price."
      actions={
        <>
          <Button onClick={() => navigate("/production/costing/new")}>
            {canManage ? <Plus className="h-4 w-4" /> : <Calculator className="h-4 w-4" />}
            {canManage ? "New cost sheet" : "Calculate cost"}
          </Button>
          <ListExport spec={COST_SHEETS_EXPORT} list={list} />
        </>
      }
    >
      <TabbedList>
        <ListTabs
          ariaLabel="Cost sheet status"
          value={list.filters.status || "active"}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "active", label: "Active", count: counts.active },
            { value: "draft", label: "Drafts", count: counts.draft },
            { value: "superseded", label: "Old versions", count: counts.superseded },
            { value: "any", label: "All", count: counts.all },
          ]}
        />
        <ListShell
          list={list}
          columns={columns}
          moreSorts={[{ label: "Size", sortKey: "size" }, { label: "Date made", sortKey: "created" }]}
          searchPlaceholder="Cost sheet, garment, pattern or SKU…"
          itemLabel="cost sheets"
          empty="No cost sheets here"
          rowHref={(r) => `/production/costing/${r.id}`}
          rowLabel={(r) => r.sheet_no}
          mainFilter={
            <SchoolSelect
              aria-label="School"
              create={false}
              placeholder="All schools"
              value={list.filters.school_id ? Number(list.filters.school_id) : null}
              onChange={(v) => list.setFilter("school_id", v ? String(v) : "")}
            />
          }
          moreFilters={
            <NativeSelect
              aria-label="Labour"
              value={list.filters.labour_mode || ""}
              onChange={(v) => list.setFilter("labour_mode", v)}
              options={[
                { value: "", label: "Job work and in-house" },
                { value: "job_work", label: "Outside job work" },
                { value: "in_house", label: "In-house stages" },
              ]}
            />
          }
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/production/costing/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {canManage && r.status === "draft" && <DropdownMenuItem onSelect={() => navigate(`/production/costing/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit draft</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => openPrintPreview(`/print/cost-sheets/${r.id}`, r.sheet_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>
          </>}
        />
      </TabbedList>
    </ProductionPanel>
  );
}

/** The second fact of a cell, in small grey text under the first. */
const Under = ({ children }: { children?: ReactNode }) => (children ? <small className="block text-xs font-normal text-muted-foreground">{children}</small> : null);

/** What the sheet could not price: always in sight, since the total is short without it. */
function CostWarnings({ items }: { items: string[] }) {
  return (
    <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <ul className="space-y-0.5">{items.map((w) => <li key={w}>{w}</li>)}</ul>
    </div>
  );
}

export function CostSheetDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const canManage = can("costing.manage");
  const navigate = useNavigate();
  const rec = useRecord<CostSheetDetail>("/cost-sheets", id);
  const sheet = rec.data;
  const activateSheet = async () => {
    if (!sheet) return;
    if (!(await confirmAction({ title: `Make ${sheet.sheet_no} the active cost?`, body: "It replaces the active sheet for this garment, size and school; the old one is kept as history.", confirmLabel: "Activate" }))) return;
    try {
      const res = await api.post(`/cost-sheets/${sheet.id}/activate`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Cost sheet activated");
      rec.reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const recalculateDraft = async () => {
    if (!sheet) return;
    try {
      const res = await api.put(`/cost-sheets/${sheet.id}`, { recalculate: true, version: lockOf(sheet) });
      toast.success(res.message || "Recalculated from current standards");
      rec.reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const deleteDraft = async () => {
    if (!sheet) return;
    if (!(await confirmAction({ title: `Delete ${sheet.sheet_no}?`, body: "This draft cost sheet will be permanently deleted.", confirmLabel: "Delete", destructive: true }))) return;
    try {
      const res = await api.delete(`/cost-sheets/${sheet.id}`);
      toast.success(res.message || "Draft cost sheet deleted");
      onClose();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const cloneNewVersion = async () => {
    if (!sheet) return;
    try {
      const res = await api.post<CostSheetDetail>(`/cost-sheets/${sheet.id}/clone`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "New draft version created");
      onChanged();
      if (res.data?.id) navigate(`/production/costing/${res.data.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
      <RecordDrawer
        open={id !== null}
        onOpenChange={(v) => !v && onClose()}
        loading={rec.loading}
        error={rec.error}
        wide
        title={sheet ? sheet.sheet_no : "Cost sheet"}
        eyebrow={sheet ? `Version ${sheet.version}${sheet.created_by_name ? ` by ${sheet.created_by_name}` : ""}` : undefined}
        subtitle={sheet ? <Link className="hover:text-primary hover:underline" to={`/inventory/items/${sheet.output_item_id}`}>{sheet.item_name} ({sheet.item_sku})</Link> : undefined}
        facts={sheet ? [
          { icon: GraduationCap, label: "School", value: sheet.school_name ?? "Every school" },
          { icon: Shirt, label: "Size", value: sheet.size ?? "All sizes" },
          { icon: CalendarDays, label: "Used from", value: formatDate(sheet.effective_from) },
        ] : undefined}
        figures={sheet ? [
          { label: "Cost per piece", icon: Calculator, value: inr(sheet.total_cost), sub: sheet.batch_qty ? `batch of ${formatQty(sheet.batch_qty)} pcs` : "" },
          { label: "Selling price", icon: IndianRupee, value: sheet.selling_price !== null ? inr(sheet.selling_price) : "Not set", sub: "" },
          { label: "Margin", icon: TrendingUp, value: sheet.margin_amount !== null ? inr(sheet.margin_amount) : "—", sub: sheet.margin_pct !== null ? `${sheet.margin_pct}% of the price` : "", tone: sheet.margin_pct !== null && sheet.margin_pct < 10 ? "warn" : undefined },
          { label: "Against last version", icon: History, value: sheet.previous ? `${sheet.total_cost >= sheet.previous.total_cost ? "+" : ""}${inr(sheet.total_cost - sheet.previous.total_cost)}` : "First version", sub: sheet.previous ? `was ${inr(sheet.previous.total_cost)}` : "", tone: sheet.previous && sheet.total_cost > sheet.previous.total_cost ? "warn" : undefined },
        ] : undefined}
        next={sheet && canManage && sheet.status === "draft" ? (
          <NextStepBanner step={{ title: "Check the figures, then use this cost", detail: "It replaces the active sheet for this garment, size and school.", action: "activate" }}
            action={<Button onClick={() => void activateSheet()}><CheckCircle2 className="h-4 w-4" /> Activate</Button>} />
        ) : undefined}
        side={sheet && (
          <>
            <Panel title="Details">
              <Facts
                cols={2}
                items={[
                  ["Pattern", sheet.pattern_name ? `${sheet.pattern_name}${sheet.pattern_code ? ` (${sheet.pattern_code})` : ""}` : "Any"],
                  ["Labour", sheet.labour_mode === "in_house" ? "In-house (stage wages)" : "Outside job work"],
                  ["Fabric", inr(sheet.fabric_cost)],
                  ["Trims", inr(sheet.trim_cost)],
                  [sheet.labour_mode === "in_house" ? "Stage wages" : "Job charge", inr(sheet.job_cost)],
                  ["Waste", `${inr(sheet.wastage_cost)} (${sheet.component_wastage ? "by fabric" : `${sheet.wastage_pct}%`})`],
                  ["Overhead", `${inr(sheet.overhead_cost)} (${sheet.overhead_pct}%)`],
                  ["Other", inr(sheet.other_cost)],
                  ["Activated by", sheet.activated_by_name],
                ]}
              />
            </Panel>
            {sheet.notes && <Panel title="Notes"><p className="whitespace-pre-line text-sm">{sheet.notes}</p></Panel>}
          </>
        )}
        badge={sheet && <StatusBadge value={sheet.status} />}
        actions={<>
{sheet && (
  <Button size="sm" variant="outline" asChild>
    <Link to={`/print/cost-sheets/${sheet.id}`}>
      <Printer className="h-4 w-4" /> Print
    </Link>
  </Button>
)}
{sheet && canManage && sheet.status !== "draft" && (
  <Button size="sm" variant="outline" onClick={() => void cloneNewVersion()}>
    <Copy className="h-4 w-4" /> New version
  </Button>
)}
{(sheet &&
          canManage &&
          sheet.status === "draft") && <RowActionsMenu ariaLabel="Record actions">
              <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => navigate(`/production/costing/${sheet.id}/edit`)}>
                <Pencil className="h-4 w-4" /> Edit draft
              </Button></DropdownMenuItem>
              <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => void recalculateDraft()}>
                <RefreshCw className="h-4 w-4" /> Recalculate
              </Button></DropdownMenuItem>
              <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => void cloneNewVersion()}>
                <Copy className="h-4 w-4" /> Clone as new version
              </Button></DropdownMenuItem>
              <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="destructive" onClick={() => void deleteDraft()}>
                <Trash2 className="h-4 w-4" /> Delete
              </Button></DropdownMenuItem>
            </RowActionsMenu>}
</>}
      >
        {sheet && (
          <>
            {sheet.inputs_changed && <CostWarnings items={["Cost inputs have changed. Recalculate a draft to see today's cost."]} />}
            {sheet.warnings && sheet.warnings.length > 0 && <CostWarnings items={sheet.warnings} />}
            <DrawerSection title="Cost breakdown">
              <MiniTable
                rows={sheet.lines}
                columns={[
                  { label: "What", render: (l) => <><strong>{l.component === "wastage" ? "Waste" : humanise(l.component)}</strong><Under>{l.description}</Under></> },
                  {
                    label: "Quantity",
                    align: "right",
                    render: (l) => `${formatQty(l.qty)}${l.uom ? ` ${l.uom}` : ""}`,
                  },
                  { label: "Rate", align: "right", render: (l) => inr(l.rate) },
                  { label: "Amount", align: "right", render: (l) => <strong>{inr(l.amount)}</strong> },
                ]}
              />
            </DrawerSection>
            {sheet.previous && <DrawerSection title="Compared with previous version">
              <Facts
                cols={3}
                items={[
                  ["Previous sheet", <Link key="prev" className="font-medium text-primary hover:underline" to={`/production/costing/${sheet.previous.id}`}>{sheet.previous.sheet_no} (v{sheet.previous.version})</Link>],
                  ["Status then", humanise(sheet.previous.status ?? "superseded")],
                  ["Cost then", inr(sheet.previous.total_cost)],
                  ["Selling price then", sheet.previous.selling_price !== null ? inr(sheet.previous.selling_price) : "—"],
                  ["Margin then", sheet.previous.margin_pct !== null ? `${sheet.previous.margin_pct}%` : "—"],
                  ["Used from", formatDate(sheet.previous.effective_from)],
                ]}
              />
            </DrawerSection>}
            {sheet.versions && sheet.versions.length > 1 && (
              <DrawerSection title="All versions">
                <MiniTable
                  rows={sheet.versions}
                  columns={[
                    {
                      label: "Version",
                      render: (v) => (
                        <Link className="font-medium text-primary hover:underline" to={`/production/costing/${v.id}`}>
                          {v.sheet_no} (v{v.version})
                        </Link>
                      ),
                    },
                    { label: "Basis", render: (v) => (v.labour_mode === "in_house" ? "In-house" : "Job work") },
                    { label: "Total / pc", align: "right", render: (v) => inr(v.total_cost) },
                    { label: "Selling", align: "right", render: (v) => (v.selling_price !== null ? inr(v.selling_price) : "—") },
                    { label: "Margin", align: "right", render: (v) => (v.margin_pct !== null ? `${v.margin_pct}%` : "—") },
                    { label: "Effective", render: (v) => formatDate(v.effective_from) },
                    { label: "Status", render: (v) => <StatusBadge value={v.status} /> },
                  ]}
                />
              </DrawerSection>
            )}
          </>
        )}
      </RecordDrawer>
  );
}

/** Calculate a garment's cost (and save it as a draft sheet) — on its own page (/production/costing/new, CostSheetFormPage). */
export function CalculateCostDialog({
  canSave,
  onClose,
  onSaved,
}: {
  canSave: boolean;
  onClose: () => void;
  onSaved: (id?: number) => void;
}) {
  const [itemId, setItemId] = useState<number | null>(null);
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const [patternId, setPatternId] = useState("");
  const [selectedSizes, setSelectedSizes] = useState<string[]>([]);
  const [labourMode, setLabourMode] = useState<"" | "job_work" | "in_house">("");
  const [batchQty, setBatchQty] = useState("100");
  const [jobRate, setJobRate] = useState("");
  const [wastagePct, setWastagePct] = useState("");
  const [overheadPct, setOverheadPct] = useState("5");
  const [otherCost, setOtherCost] = useState("");
  const [sellingPrice, setSellingPrice] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(todayIso());
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<CostSheetDetail[] | null>(null);
  const [busyPreview, setBusyPreview] = useState(false);

  const itemDetail = useFetch<{ variants: { id: number; size: string | null; is_active?: boolean | number }[] }>(
    itemId ? `/items/${itemId}` : null,
  );
  const patterns = useFetch<{ id: number; code: string; name: string }[]>(
    itemId ? "/patterns" : null,
    itemId ? { item_id: itemId, school_id: schoolId ?? undefined, status: "active", per_page: "all" } : undefined,
  );
  const activeSizes = Array.from(
    new Set(
      (itemDetail.data?.variants ?? [])
        .filter((v) => v.is_active !== false && v.is_active !== 0 && v.size && v.size.trim() !== "")
        .map((v) => String(v.size).trim()),
    ),
  );

  const payload = {
    output_item_id: itemId,
    school_id: schoolId,
    ...(patternId ? { pattern_id: Number(patternId) } : {}),
    ...(selectedSizes.length > 0 ? { sizes: selectedSizes } : {}),
    ...(labourMode ? { labour_mode: labourMode } : {}),
    batch_qty: Number(batchQty) || 100,
    job_rate: labourMode !== "in_house" && jobRate !== "" ? Number(jobRate) : undefined,
    wastage_pct: wastagePct !== "" ? Number(wastagePct) : undefined,
    overhead_pct: overheadPct !== "" ? Number(overheadPct) : undefined,
    other_cost: otherCost !== "" ? Number(otherCost) : undefined,
    selling_price: sellingPrice !== "" ? Number(sellingPrice) : undefined,
    effective_from: effectiveFrom,
    notes: notes || null,
  };

  const runPreview = async () => {
    if (!itemId) return;
    setBusyPreview(true);
    try {
      const r = await api.post<{ sheets: CostSheetDetail[] }>("/cost-sheets/calculate", payload);
      setPreview(r.data?.sheets ?? []);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyPreview(false);
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={canSave ? "New cost sheet" : "Calculate garment cost"}
      submitLabel={canSave ? "Save draft" : "Calculate"}
      size="lg"
      disabled={!itemId}
      summary={
        <FormSummary rows={(preview ?? []).map((x) => ({ label: x.size ? `Size ${x.size}` : "Cost per piece", value: inr(x.total_cost) }))}>
          {!preview && <p className="text-sm text-muted-foreground">{itemId ? "See the cost before you save." : "Choose the garment to work out its cost."}</p>}
          <Button type="button" size="sm" variant="outline" disabled={!itemId || busyPreview} onClick={() => void runPreview()}><Calculator className="h-4 w-4" /> {preview ? "Work out again" : "Work out the cost"}</Button>
        </FormSummary>
      }
      onSubmit={async ({ idempotencyKey }) => {
        if (!canSave) {
          await runPreview();
          return { keepOpen: true };
        }
        const r = await api.post<{ sheets: CostSheetDetail[] }>("/cost-sheets", payload, { idempotencyKey });
        const firstId = r.data?.sheets?.[0]?.id;
        onSaved(firstId);
        return r;
      }}
    >
      <FieldGroup title="Garment" icon={Shirt}>
        <Field label="Garment or cut piece" required>
          <ItemPicker
            types={["garment", "cut_kit"]}
            value={itemId}
            onChange={(i) => {
              setItemId(i?.id ?? null);
              setPatternId("");
              setSelectedSizes([]);
              setPreview(null);
            }}
          />
        </Field>
        <Field label="School">
          <SchoolSelect
            placeholder="Every school"
            value={schoolId}
            onChange={(v) => {
              setSchoolId(v);
              setPatternId("");
              setPreview(null);
            }}
          />
        </Field>
        <Field label="Pattern">
          <NativeSelect
            value={patternId}
            disabled={!itemId}
            onChange={(v) => {
              setPatternId(v);
              setPreview(null);
            }}
            options={
              itemId
                ? [
                    { value: "", label: "Usual pattern" },
                    ...(patterns.data ?? []).map((p) => ({ value: String(p.id), label: `${p.name} (${p.code})` })),
                  ]
                : [{ value: "", label: "Choose a garment first" }]
            }
          />
        </Field>
      {itemId && activeSizes.length > 0 && (
        <Field label="Sizes" hint="None ticked: all sizes">
          <ChoiceChips
            multiple
            value={selectedSizes}
            onChange={(v) => {
              setSelectedSizes(v as string[]);
              setPreview(null);
            }}
            options={activeSizes.map((z) => ({ value: z, label: z }))}
          />
        </Field>
      )}
      </FieldGroup>
      <FieldGroup title="Labour" icon={Factory}>
        <Field label="Made by" className="sm:col-span-2">
          <SegmentedControl
            ariaLabel="Made by"
            value={labourMode}
            onChange={(v) => {
              setLabourMode(v);
              setPreview(null);
            }}
            options={[
              { value: "", label: "Auto" },
              { value: "job_work", label: "Outside job work" },
              { value: "in_house", label: "In-house wages" },
            ]}
          />
        </Field>
        <Field label="Batch size" hint="Big batches use less cloth">
          <NumberStepper min={1} uom="pc" value={batchQty} onChange={setBatchQty} />
        </Field>
        {labourMode !== "in_house" ? (
          <Field label="Job charge per piece" hint="Left empty: the last work card's rate">
            <MoneyInput value={jobRate} onChange={setJobRate} placeholder="Auto" />
          </Field>
        ) : (
          <Field label="Stage wages">
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">Auto from stage wage rates</p>
          </Field>
        )}
      </FieldGroup>
      <FieldGroup title="Waste, overhead and price" icon={IndianRupee}>
        <Field label="Waste %" hint="Left empty: each fabric's own">
          <PercentInput value={wastagePct} onChange={setWastagePct} placeholder="Auto" />
        </Field>
        <Field label="Overhead %">
          <PercentInput value={overheadPct} onChange={setOverheadPct} max={500} />
        </Field>
        <Field label="Other cost per piece">
          <MoneyInput value={otherCost} onChange={setOtherCost} />
        </Field>
        <Field label="Selling price" hint="Left empty: from the price list">
          <MoneyInput value={sellingPrice} onChange={setSellingPrice} placeholder="Auto" />
        </Field>
      </FieldGroup>
      <FieldGroup title="More details" icon={SlidersHorizontal} collapsible summary={`Used from ${formatDate(effectiveFrom)}${notes ? ` · ${notes}` : ""}`}>
        <Field label="Use from">
          <DateInput value={effectiveFrom} onChange={setEffectiveFrom} presets={["today", "monthStart"]} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>

      {!!preview?.length && <FieldGroup title="How it adds up" icon={Calculator} cols={1}>
      {preview.map((s, idx) => (
        <div key={idx} className="space-y-3 rounded-lg border bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <strong>{s.size ? `Size ${s.size}` : "All sizes"}</strong>
            <span>
              Total: <strong>{inr(s.total_cost)}</strong>
              {s.selling_price !== null && ` · Selling: ${inr(s.selling_price)}`}
              {s.margin_pct !== null && ` · Margin: ${s.margin_pct}%`}
            </span>
          </div>
          {s.warnings && s.warnings.length > 0 && <CostWarnings items={s.warnings} />}
          <MiniTable
            rows={s.lines}
            columns={[
              { label: "Component", render: (l) => humanise(l.component) },
              { label: "Description", render: (l) => l.description },
              { label: "Qty", align: "right", render: (l) => `${formatQty(l.qty)}${l.uom ? ` ${l.uom}` : ""}` },
              { label: "Rate", align: "right", render: (l) => inr(l.rate) },
              { label: "Amount", align: "right", render: (l) => inr(l.amount) },
            ]}
          />
        </div>
      ))}
      </FieldGroup>}
    </FormDialog>
  );
}

/** Change a draft cost sheet — on its own page (/production/costing/:id/edit, CostSheetFormPage). */
export function EditCostSheetDialog({
  sheet,
  onClose,
  onSaved,
}: {
  sheet: CostSheetDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [wastagePct, setWastagePct] = useState(sheet.component_wastage ? "" : String(sheet.wastage_pct));
  const [overheadPct, setOverheadPct] = useState(String(sheet.overhead_pct));
  const [otherCost, setOtherCost] = useState(String(sheet.other_cost));
  const [sellingPrice, setSellingPrice] = useState(sheet.selling_price !== null ? String(sheet.selling_price) : "");
  const [effectiveFrom, setEffectiveFrom] = useState(sheet.effective_from);
  const [notes, setNotes] = useState(sheet.notes ?? "");
  const editableLines = sheet.lines.filter((l) => ["fabric", "trim", "job_work", "wages"].includes(l.component));
  const [lineEdits, setLineEdits] = useState<Record<number, { qty: string; rate: string }>>(() =>
    Object.fromEntries(editableLines.filter((l) => l.id).map((l) => [l.id!, { qty: String(l.qty), rate: String(l.rate) }])),
  );

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={`Edit ${sheet.sheet_no}`}
      submitLabel="Save changes"
      size="lg"
      summary={<FormSummary title={sheet.item_name} rows={[
        { label: "Size", value: sheet.size ?? "All sizes" },
        { label: "School", value: sheet.school_name ?? "Every school" },
        { label: "Cost now", value: inr(sheet.total_cost), strong: true },
      ]}><p className="text-xs text-muted-foreground">The cost is worked out again on saving.</p></FormSummary>}
      onSubmit={async () => {
        const lines = Object.entries(lineEdits).map(([id, v]) => ({
          id: Number(id),
          qty: Number(v.qty) || 0,
          rate: Number(v.rate) || 0,
        }));
        const res = await api.put(`/cost-sheets/${sheet.id}`, {
          version: lockOf(sheet),
          wastage_pct: wastagePct === "" ? null : Number(wastagePct),
          overhead_pct: Number(overheadPct) || 0,
          other_cost: Number(otherCost) || 0,
          selling_price: sellingPrice !== "" ? Number(sellingPrice) : null,
          effective_from: effectiveFrom,
          notes: notes || null,
          lines,
        });
        onSaved();
        return res;
      }}
    >
      <FieldGroup title="Waste, overhead and price" icon={IndianRupee}>
        <Field label="Waste %" hint="Left empty: each fabric's own">
          <PercentInput value={wastagePct} onChange={setWastagePct} />
        </Field>
        <Field label="Overhead %">
          <PercentInput value={overheadPct} onChange={setOverheadPct} max={500} />
        </Field>
        <Field label="Other cost per piece">
          <MoneyInput value={otherCost} onChange={setOtherCost} />
        </Field>
        <Field label="Selling price">
          <MoneyInput value={sellingPrice} onChange={setSellingPrice} />
        </Field>
      </FieldGroup>
      {editableLines.length > 0 && (
        <FieldGroup title="Quantity and rate of each part" icon={Shirt} cols={1}>
          <CardTable>
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">Component</th>
                  <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">Description</th>
                  <th className="w-36 min-w-[9rem] px-3 py-2 text-right text-xs font-medium text-muted-foreground">Qty</th>
                  <th className="w-36 min-w-[9rem] px-3 py-2 text-right text-xs font-medium text-muted-foreground">Rate (₹)</th>
                </tr>
              </thead>
              <tbody>
                {editableLines.map((l) => {
                  const id = l.id!;
                  const cur = lineEdits[id] ?? { qty: String(l.qty), rate: String(l.rate) };
                  return (
                    <tr key={id} className="border-t">
                      <td className="px-3 py-2">{humanise(l.component)}</td>
                      <td className="px-3 py-2">{l.description}</td>
                      <td className="w-36 min-w-[9rem] px-3 py-2 text-right">
                        <NumberStepper
                          allowDecimal
                          step={0.001}
                          value={cur.qty}
                          onChange={(v) => setLineEdits({ ...lineEdits, [id]: { ...cur, qty: v } })}
                        />
                      </td>
                      <td className="w-36 min-w-[9rem] px-3 py-2 text-right">
                        <MoneyInput
                          value={cur.rate}
                          onChange={(v) => setLineEdits({ ...lineEdits, [id]: { ...cur, rate: v } })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardTable>
        </FieldGroup>
      )}
      <FieldGroup title="Date and note" icon={CalendarDays}>
        <Field label="Use from">
          <DateInput value={effectiveFrom} onChange={setEffectiveFrom} presets={["today", "monthStart"]} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}
