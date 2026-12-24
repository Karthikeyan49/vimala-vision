import { CardTable } from "@/components/erp/CardTable";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { confirmAction } from "@/lib/confirm";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle, Ban, CalendarDays, CheckCircle2, ClipboardCheck, ClipboardList, Clock3, IndianRupee, ListChecks, MapPin, PackagePlus, Pencil, Play, Plus, Printer,
  RotateCcw, ScanLine, Send, ThumbsDown, ThumbsUp, Undo2, UserRound, X,
} from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { Panel } from "@/components/erp/Panel";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { LocationSelect, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ChoiceChips, DateTimeInput, FieldGroup, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { PaginationBar } from "@/components/PaginationBar";
import { SearchInput } from "@/components/SearchInput";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import type { CountsSummary, PaginationMeta } from "@/types/common";
import { parseScanInput } from "./inventoryHelpers";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";

interface CountRow {
  id: number;
  count_no: string;
  location_id: number;
  location_name: string;
  scope: "all" | "category" | "items";
  category: string | null;
  blind: boolean;
  status: "draft" | "counting" | "in_review" | "pending_approval" | "posted" | "cancelled";
  notes: string | null;
  started_at: string | null;
  posted_at: string | null;
  created_at: string;
  created_by_name: string | null;
  lines_total: number;
  lines_counted: number;
}

interface CountProgress {
  lines: number;
  pending: number;
  counted: number;
  recount: number;
  extra: number;
  flagged: number | null;
  with_variance: number | null;
  no_cost: number | null;
  short_value: number | null;
  excess_value: number | null;
  net_value: number | null;
  abs_value: number | null;
}

interface CountDetail extends CountRow {
  flag_min_qty: number;
  flag_pct: number;
  uncounted_policy: "zero" | "keep" | null;
  cancel_reason: string | null;
  approval_id: number | null;
  created_by: number | null;
  posted_by: number | null;
  posted_by_name: string | null;
  review_at: string | null;
  book_hidden: boolean;
  progress: CountProgress;
  approval: { id: number; request_no: string; status: string; amount: number; decision_note: string | null } | null;
  approval_limit: number;
  post_preview?: {
    uncounted: number;
    abs_value_keep: number;
    abs_value_zero: number;
    recount: number;
  };
}

interface CountLine {
  id: number;
  count_id: number;
  variant_id: number;
  lot_no: string;
  book_qty_at_start: number | null;
  counted_qty: number | null;
  book_qty_at_count: number | null;
  variance: number | null;
  unit_cost: number | null;
  variance_value: number | null;
  status: "pending" | "counted" | "recount";
  recount: boolean;
  extra: boolean;
  counted_at: string | null;
  label: string;
  sku: string;
  barcode: string | null;
  uom: string;
  item_type: string;
  bin_code: string | null;
  flagged: boolean;
  counted_by_name: string | null;
}

interface CountEntry {
  id: number;
  line_id: number;
  variant_id: number;
  lot_no: string;
  mode: "add" | "set";
  qty: number;
  source: "scan" | "typed";
  code: string | null;
  voided: boolean;
  created_at: string;
  user_id: number | null;
  user_name: string | null;
  sku: string;
  uom: string;
  label: string;
}

const SCOPE_LABELS: Record<string, string> = {
  all: "All stock",
  category: "Category",
  items: "Chosen items",
};

const CATEGORY_LABELS: Record<string, string> = {
  fabric: "Fabric",
  garment: "Uniforms",
  cut_kit: "Cut kits",
  accessory: "Accessories",
  essential: "Hostel essentials",
};

const TABS = [
  ["", "All", "all"],
  ["open", "Open", "open"],
  ["counting", "Counting", "counting"],
  ["in_review", "In review", "in_review"],
  ["pending_approval", "Awaiting approval", "pending_approval"],
  ["posted", "Posted", "posted"],
  ["cancelled", "Cancelled", "cancelled"],
] as const;

/** IN-06 Stock Count — physical inventory & cycle count sessions by location. */
export default function StockCounts() {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const list = useServerList<CountRow, CountsSummary>(listFetcher("/stock/counts"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "location_id"],
    tabKeys: ["status"],
  });
  useOpenRedirect((id) => `/inventory/counts/${id}`);

  const counts = list.summary?.counts ?? {};

  const columns: Column<CountRow>[] = [
    {
      key: "no",
      label: "Count",
      sortKey: "date",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.count_no}</strong>
            {r.blind && <span className="ml-1.5 rounded border bg-muted/50 px-1.5 py-0.5 text-xs">Blind</span>}
            <small>{[formatDate(r.created_at), r.created_by_name, r.notes].filter(Boolean).join(" · ")}</small>
          </p>
        </div>
      ),
    },
    { key: "location", label: "Location", sortKey: "location", render: (r) => r.location_name },
    {
      key: "scope",
      label: "What to count",
      render: (r) => (
        <span className="text-xs">
          {r.scope === "category" && r.category ? `${CATEGORY_LABELS[r.category] ?? r.category} only` : SCOPE_LABELS[r.scope] ?? r.scope}
        </span>
      ),
    },
    {
      key: "progress",
      label: "Counted",
      align: "right",
      render: (r) => (
        <span className="tabular-nums text-xs">
          <strong>{r.lines_counted}</strong> / {r.lines_total} {r.lines_total === 1 ? "line" : "lines"}
        </span>
      ),
    },
    { key: "started", minor: true, label: "Started", sortKey: "started", render: (r) => formatDateTime(r.started_at) },
    { key: "posted", minor: true, label: "Posted", sortKey: "posted", render: (r) => formatDateTime(r.posted_at) },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <Screen
      code="IN-06"
      title="Stock Count"
      description="Count a location while the shop keeps selling, check the differences, then post."
      actions={
        can("stock.adjust") && (
          <>
            <Button variant="outline" onClick={() => navigate("/inventory/opening")}>
              <PackagePlus className="h-4 w-4" /> Opening stock
            </Button>
            <Button onClick={() => navigate("/inventory/counts/new")}>
              <Plus className="h-4 w-4" /> New stock count
            </Button>
          </>
        )
      }
    >
      <div>
        <ListTabs
          ariaLabel="Stock count status"
          value={list.filters.status ?? ""}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }))}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Search count no, location or notes…"
          rowHref={(r) => `/inventory/counts/${r.id}`}
          rowLabel={(r) => r.count_no}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/inventory/counts/${r.id}`)}>Open</DropdownMenuItem>
            {can("stock.adjust") && r.status === "draft" && <DropdownMenuItem onSelect={() => navigate(`/inventory/counts/${r.id}/edit`)}>Edit</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => openPrintPreview(`/print/counts/${r.id}`, r.count_no)}>Count sheet</DropdownMenuItem>
          </>}
          itemLabel="stock counts"
          mainFilter={
            <FilterSelect
              icon={MapPin}
              value={list.filters.location_id}
              onChange={(v) => list.setFilter("location_id", v)}
              allLabel="All locations"
              options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))}
            />
          }
        />
      </div>
      <Checks
        items={[
          "Book quantity is taken when each line is counted, so sales can continue during the count.",
          "A blind count hides the book quantity and the differences until counting is finished.",
          "Posting corrects the stock of every line with a difference. Large differences wait for approval.",
          "For the stock you had on the first day, use the Opening stock button above.",
        ]}
      />
      
    </Screen>
  );
}

// ── New Stock Count Form ──────────────────────────────────────────────────────

export interface StockCountFormState {
  id?: number;
  count_no?: string;
  updated_at?: string;
  locationId: number | null;
  scope: "all" | "category" | "items";
  category: string;
  pickedVariants: { id: number; label: string; sku: string }[];
  blind: boolean;
  flagMinQty: string;
  flagPct: string;
  startNow: boolean;
  notes: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const newStockCountForm = (defaultLoc: number | null): StockCountFormState => ({
  locationId: defaultLoc,
  scope: "all",
  category: "garment",
  pickedVariants: [],
  blind: false,
  flagMinQty: "5",
  flagPct: "10",
  startNow: true,
  notes: "",
});

export function NewCountForm({
  form,
  setForm,
  onDone,
}: {
  form: StockCountFormState;
  setForm: (f: StockCountFormState | null) => void;
  onDone: (id: number) => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof StockCountFormState>(k: K, v: StockCountFormState[K]) =>
    setForm({ ...form, [k]: v });

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.count_no}` : "New stock count"}
      size="lg"
      submitLabel={form.id ? "Save changes" : form.startNow || form.scope === "items" ? "Start count" : "Save draft"}
      description="One open count is allowed per location for the same items."
      summary={<FormSummary rows={[
        { label: "What to count", value: SCOPE_LABELS[form.scope] ?? form.scope },
        ...(form.scope === "items" ? [{ label: "Items", value: form.pickedVariants.length }] : []),
        { label: "Blind count", value: form.blind ? "Yes" : "No" },
        { label: "On save", value: form.id ? "Update count" : form.startNow || form.scope === "items" ? "Start count" : "Save draft" },
      ]} />}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          location_id: form.locationId,
          scope: form.scope,
          category: form.scope === "category" ? form.category : undefined,
          variant_ids: form.scope === "items" ? form.pickedVariants.map((v) => v.id) : undefined,
          blind: form.blind,
          flag_min_qty: Number(form.flagMinQty || 5),
          flag_pct: Number(form.flagPct || 10),
          notes: form.notes.trim() || null,
          start: form.scope === "items" ? true : form.startNow,
          updated_at: form.updated_at,
        };
        const r = form.id ? await api.put<CountDetail>(`/stock/counts/${form.id}`, body, { idempotencyKey }) : await api.post<CountDetail>("/stock/counts", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Count setup" cols={1}>
        <Field label="Location" required error={errors.location_id}>
          <LocationSelect value={form.locationId} onChange={(v) => set("locationId", v)} mine types={["warehouse", "shop", "stall", "unit", "school", "samples"]} />
        </Field>

      <Field label="What to count" error={errors.scope}>
        <SegmentedControl
          value={form.scope}
          onChange={(v) => set("scope", v)}
          options={[
            { value: "all", label: "All stock at location" },
            { value: "category", label: "One category" },
            { value: "items", label: "Chosen items" },
          ]}
        />
      </Field>

      {form.scope === "category" && (
        <Field label="Category" required error={errors.category}>
          <ChoiceChips
            value={form.category}
            onChange={(v) => set("category", String(v))}
            options={[
              { value: "garment", label: "Uniforms (pc)" },
              { value: "fabric", label: "Fabric (m)" },
              { value: "cut_kit", label: "Cut kits (set)" },
              { value: "accessory", label: "Accessories" },
              { value: "essential", label: "Hostel essentials" },
            ]}
          />
        </Field>
      )}

      {form.scope === "items" && (
        <div className="space-y-2">
          <Field label="Add items to count" required error={errors.variant_ids}>
            <VariantPicker
              value={null}
              locationId={form.locationId}
              placeholder="Search and pick items to include in this count…"
              onChange={(v: VariantHit | null) => {
                if (!v) return;
                if (!form.pickedVariants.some((x) => x.id === v.id)) {
                  set("pickedVariants", [...form.pickedVariants, { id: v.id, label: v.label, sku: v.variant_sku }]);
                }
              }}
            />
          </Field>
          {form.pickedVariants.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 rounded-lg border bg-muted/20 p-2.5">
              {form.pickedVariants.map((v) => (
                <span key={v.id} className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-xs">
                  <span className="font-medium">{v.label}</span>
                  <span className="font-mono text-muted-foreground">{v.sku}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${v.label}`}
                    className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => set("pickedVariants", form.pickedVariants.filter((x) => x.id !== v.id))}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Pick one or more items above.</p>
          )}
        </div>
      )}

      <SwitchRow
        label="Blind count"
        hint="Hide book quantities, costs and differences from the people counting until they finish."
        checked={form.blind}
        onChange={(v) => set("blind", v)}
      />

      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Notes and recount limits" cols={2}
        forceOpen={!!(errors.notes || errors.flag_min_qty || errors.flag_pct)}>
        <Field label="Notes" className="sm:col-span-2" error={errors.notes}>
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Monthly cycle count, Rack A–D…" />
        </Field>

        <Field label="Minimum difference (qty)" error={errors.flag_min_qty}>
          <NumberStepper allowDecimal step={0.5} min={0} value={form.flagMinQty} onChange={(v) => set("flagMinQty", v)} />
        </Field>
        <Field label="Minimum difference (% of book)" error={errors.flag_pct}>
          <PercentInput value={form.flagPct} onChange={(v) => set("flagPct", v)} max={1000} />
        </Field>

      {form.scope !== "items" && (
        <SwitchRow
          label="Start counting immediately"
          hint="Fills in the lines from current stock now. Turn off to save as a draft."
          checked={form.startNow}
          onChange={(v) => set("startNow", v)}
        />
      )}
      </FieldGroup>
    </FormDialog>
  );
}

// ── Count Workspace Drawer ────────────────────────────────────────────────────

export function CountDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can, user, role } = useAuth();
  const canAdjust = can("stock.adjust");
  const canCount = can(["stock.count", "stock.adjust"]);
  const canApprove = can("stock.approve");
  const isOwner = ownerSelfApproves(role ?? user?.role);

  const [count, setCount] = useState<CountDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linesNonce, setLinesNonce] = useState(0);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [postOpen, setPostOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const confirmExit = useDiscardConfirm();

  const loadCount = useCallback(async (countId: number) => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.get<CountDetail>(`/stock/counts/${countId}`);
      setCount(r.data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (id !== null) void loadCount(id);
    else setCount(null);
  }, [id, loadCount]);

  const refreshAll = useCallback(() => {
    if (id !== null) void loadCount(id);
    setLinesNonce((n) => n + 1);
    onChanged();
  }, [id, loadCount, onChanged]);

  const startDraft = async () => {
    if (!count) return;
    try {
      const r = await api.post<CountDetail>(`/stock/counts/${count.id}/start`, {}, { idempotencyKey: newIdempotencyKey() });
      setCount(r.data);
      toast.success(r.message ?? "Count started");
      refreshAll();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const moveToReview = async () => {
    if (!count) return;
    try {
      const r = await api.post<CountDetail>(`/stock/counts/${count.id}/review`, {});
      setCount(r.data);
      toast.success(r.message ?? "Moved to review");
      refreshAll();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const reopenCounting = async () => {
    if (!count) return;
    try {
      const r = await api.post<CountDetail>(`/stock/counts/${count.id}/reopen`, {});
      setCount(r.data);
      toast.success(r.message ?? "Counting reopened");
      refreshAll();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const recountFlagged = async () => {
    if (!count) return;
    try {
      const r = await api.post<{ count: CountDetail; lines: number }>(`/stock/counts/${count.id}/recount`, { flagged: true });
      setCount(r.data.count);
      toast.success(r.message ?? "Flagged lines marked for recount");
      refreshAll();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const approveCount = async () => {
    if (!count?.approval) return;
    if (!(await confirmAction({ title: `Approve ${count.count_no}?`, body: "This approves and posts the count differences as stock movements.", confirmLabel: "Approve & post" }))) return;
    try {
      const r = await api.post(`/approvals/${count.approval.id}/approve`, {});
      toast.success(r.message ?? "Stock count approved and posted");
      refreshAll();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const p = count?.progress;
  const pctDone = p && p.lines > 0 ? Math.round((p.counted / p.lines) * 100) : 0;

  const stages = [
    { key: "draft", title: "Draft", detail: count?.created_at && formatDateTime(count.created_at) },
    { key: "counting", title: "Counting", detail: count?.started_at && formatDateTime(count.started_at) },
    { key: "in_review", title: "Review" },
    { key: "pending_approval", title: "Approval" },
    { key: "posted", title: "Posted", detail: count?.posted_at && formatDateTime(count.posted_at) },
  ];
  const stage = count?.status === "cancelled" ? (count.started_at ? 1 : 0) : stages.findIndex((entry) => entry.key === count?.status);
  const steps: Step[] = stages.map((entry, index) => ({
    ...entry,
    state: index === 3 && !count?.approval && index !== stage ? "skipped"
      : index < stage || (index === stage && count?.status === "posted") ? "done"
      : index === stage ? (count?.status === "cancelled" ? "stopped" : "current") : "todo",
  }));
  const nextAction = count?.status === "draft" && canAdjust ? <Button size="sm" onClick={startDraft}><Play className="h-4 w-4" /> Start counting</Button>
    : count?.status === "counting" && canAdjust ? <Button size="sm" onClick={() => confirmExit(() => { void moveToReview(); })}><ClipboardCheck className="h-4 w-4" /> Finish counting & review</Button>
    : count?.status === "in_review" && canAdjust ? <Button size="sm" onClick={() => setPostOpen(true)}><Send className="h-4 w-4" /> Post count</Button>
    : count?.status === "pending_approval" && count.approval && canApprove && (count.created_by !== user?.user_id || isOwner) ? <Button size="sm" onClick={approveCount}><ThumbsUp className="h-4 w-4" /> Approve & post</Button>
    : null;

  const nextStep = !count ? null : ({
    draft: { title: "Start counting", detail: "Sales can go on while you count.", action: "start" },
    counting: { title: p && p.pending > 0 ? `Count ${p.pending} more line${p.pending === 1 ? "" : "s"}` : "Every line is counted", detail: "Scan or type below. Finish when the shelves are done.", action: "review" },
    in_review: { title: "Check the differences, then post", detail: (p?.flagged ?? 0) > 0 ? `${p?.flagged} big difference${p?.flagged === 1 ? "" : "s"} marked. Recount them first if you are not sure.` : "Posting sets the stock to what was counted. Large differences wait for approval.", action: "post" },
    pending_approval: { title: "An approver has to agree to the differences", detail: "Stock changes after that.", action: "approve" },
    posted: { title: "This count is posted", detail: "Stock now shows what was counted.", action: null, done: true },
    cancelled: { title: "Count cancelled", detail: "No stock was changed.", action: null, done: true },
  } as Record<string, { title: string; detail: string; action: string | null; done?: boolean }>)[count.status] ?? null;

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => { if (!o) confirmExit(onClose); }}
      loading={loading && !count}
      error={error}
      wide
      title={count ? count.count_no : "Stock count"}
      icon={ClipboardCheck}
      figures={count && p ? [
        { label: "Lines", value: qty(p.lines), sub: p.extra > 0 ? `${p.extra} extra found` : "to count", icon: ClipboardList },
        { label: "Counted", value: qty(p.counted), sub: `${pctDone}% done`, icon: ListChecks },
        { label: "Pending", value: qty(p.pending), sub: p.recount > 0 ? `${p.recount} to recount` : "nothing to recount", tone: p.recount > 0 ? "warn" : "default", icon: Clock3 },
        !count.book_hidden && p.net_value !== null
          ? { label: "Net difference", value: inr(p.net_value ?? 0), sub: `${inr(p.short_value ?? 0)} short · ${inr(p.excess_value ?? 0)} extra`, tone: (p.net_value ?? 0) < 0 ? "warn" : "default", icon: IndianRupee }
          : { label: "Net difference", value: "Hidden", sub: "until the count is reviewed", icon: IndianRupee },
      ] : undefined}
      eyebrow={count && "Stock count"}
      facts={count ? [
        { icon: MapPin, label: "Location", value: count.location_name },
        { icon: ClipboardList, label: "What to count", value: count.scope === "category" && count.category ? `${CATEGORY_LABELS[count.category] ?? count.category} only` : SCOPE_LABELS[count.scope] },
        ...(count.created_by_name ? [{ icon: UserRound, label: "Made by", value: count.created_by_name }] : []),
        { icon: CalendarDays, label: "Made on", value: formatDate(count.created_at) },
      ] : undefined}
      next={nextStep && <NextStepBanner step={nextStep} action={nextAction} />}
      side={count && <>
        <Panel title="Rules and dates">
          <Facts cols={2} items={[
            ["Marks a big difference from", `${count.flag_min_qty} and ${count.flag_pct}%`],
            ["Lines not counted", count.uncounted_policy === "zero" ? "Set to zero" : count.uncounted_policy === "keep" ? "Left as they are" : null],
            ["Sent to review", count.review_at ? formatDateTime(count.review_at) : null],
            ["Posted by", count.posted_by_name],
          ]} />
        </Panel>
        {count.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{count.notes}</p></Panel>}
      </>}
      badge={
        count && (
          <>
            <StatusBadge value={count.status} />
            {count.blind && <span className="rounded border bg-muted/50 px-1.5 py-0.5 text-xs">Blind count</span>}
          </>
        )
      }
      actions={<>
{count && canAdjust && <Button size="sm" variant="outline" disabled={count.status !== "draft"} title={count.status !== "draft" ? "Only draft count setup is edited. During counting, void an entry or recount; posted counts require a new corrective count." : undefined} asChild={count.status === "draft"}>{count.status === "draft" ? <Link to={`/inventory/counts/${count.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>}
{(count) && <RowActionsMenu ariaLabel="Record actions">{count && (<>{count.status === "in_review" && canAdjust && (<>{(count.progress.flagged ?? 0) > 0 && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={recountFlagged}>
                    <RotateCcw className="h-4 w-4" /> Recount {count.progress.flagged} flagged
                  </Button></DropdownMenuItem>)}
<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={reopenCounting}>
                  <ScanLine className="h-4 w-4" /> Reopen counting
                </Button></DropdownMenuItem></>)}
{count.status === "pending_approval" && count.approval && canApprove && (count.created_by !== user?.user_id || isOwner) && (<><DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setRejectOpen(true)}>
                  <ThumbsDown className="h-4 w-4" /> Reject
                </Button></DropdownMenuItem></>)}
<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => openPrintPreview(`/print/counts/${count.id}`, count.count_no)}>
              <Printer className="h-4 w-4" /> Count sheet
            </Button></DropdownMenuItem>
{!count.book_hidden && count.status !== "draft" && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => openPrintPreview(`/print/counts/${count.id}?variance=1`, `${count.count_no} Variance`)}>
                <Printer className="h-4 w-4" /> Difference report
              </Button></DropdownMenuItem>)}
{["draft", "counting", "in_review"].includes(count.status) && canAdjust && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setCancelOpen(true)}>
                <Ban className="h-4 w-4" /> Cancel
              </Button></DropdownMenuItem>)}</>)}</RowActionsMenu>}
</>}
    >
      {count && p && <Pipeline title="Count progress" label="Count progress" steps={steps} />}
      {count && p && (
        <>
          {/* Approval banner */}
          {count.status === "pending_approval" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3.5 py-2.5 text-sm text-primary">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Waiting for approval{count.approval ? ` (${count.approval.request_no} · difference ${inr(count.approval.amount)})` : ""} — above the limit of {inr(count.approval_limit, 0)}.
                </span>
              </div>
              <Link className="font-medium underline" to="/settings/approvals">
                Approvals inbox
              </Link>
            </div>
          )}

          {count.status === "in_review" && count.approval?.status === "rejected" && count.approval.decision_note && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              Approval rejected: {count.approval.decision_note}
            </p>
          )}

          {count.cancel_reason && (
            <p className="rounded-lg bg-muted px-3 py-2 text-sm">Cancelled: {count.cancel_reason}</p>
          )}

          <Panel title="Count so far">
            <p className="mb-2 text-sm">
              <strong>{p.counted}</strong> of <strong>{p.lines}</strong> lines counted
              {p.recount > 0 && <span className="font-semibold text-warning"> · {p.recount} to recount</span>}
            </p>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${Math.min(100, pctDone)}%` }} />
            </div>
          </Panel>

          {count.status === "counting" && canCount ? (
            <CountingWorkspace
              count={count}
              canAdjust={canAdjust}
              linesNonce={linesNonce}
              onUpdated={(nextProgress) => {
                setCount((prev) => (prev ? { ...prev, progress: nextProgress } : prev));
                onChanged();
              }}
              onReloadCount={refreshAll}
            />
          ) : (
            <ReviewWorkspace
              count={count}
              canAdjust={canAdjust}
              linesNonce={linesNonce}
              onReloadCount={refreshAll}
            />
          )}
        </>
      )}

      {cancelOpen && count && (
        <ReasonDialog
          title={`Cancel ${count.count_no}`}
          submit="Cancel count"
          onClose={() => setCancelOpen(false)}
          onSubmit={async (reason) => {
            const r = await api.post(`/stock/counts/${count.id}/cancel`, { reason });
            refreshAll();
            return r;
          }}
        />
      )}

      {rejectOpen && count?.approval && (
        <ReasonDialog
          title={`Reject ${count.count_no}`}
          submit="Reject"
          label="Why is this count being sent back for review?"
          onClose={() => setRejectOpen(false)}
          onSubmit={async (note) => {
            const r = await api.post(`/approvals/${count.approval!.id}/reject`, { note });
            refreshAll();
            return r;
          }}
        />
      )}

      {postOpen && count && (
        <PostCountDialog
          count={count}
          onClose={() => setPostOpen(false)}
          onPosted={() => {
            setPostOpen(false);
            refreshAll();
          }}
        />
      )}
    </RecordDrawer>
  );
}

// ── Counting Workspace (Scan Box, Last Scans, Typed Entry Grid — phone-friendly) ──

interface ScanResponse {
  results: (CountLine & { created: boolean; entry_qty: number; entry_mode: "add" | "set" })[];
  progress: CountProgress;
}

function CountingWorkspace({
  count,
  canAdjust,
  linesNonce,
  onUpdated,
  onReloadCount,
}: {
  count: CountDetail;
  canAdjust: boolean;
  linesNonce: number;
  onUpdated: (progress: CountProgress) => void;
  onReloadCount: () => void;
}) {
  const { user } = useAuth();
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const [scanText, setScanText] = useState("");
  const [scanning, setScanning] = useState(false);
  const [lastHit, setLastHit] = useState<ScanResponse["results"][number] | null>(null);
  const [lotPrompt, setLotPrompt] = useState<{ code: string; qty: number; lots: string[] } | null>(null);

  const [subView, setSubView] = useState<"lines" | "scans">("lines");
  const [lineFilter, setLineFilter] = useState<string>("");
  const [lineSearch, setLineSearch] = useState("");
  const [linePage, setLinePage] = useState(1);
  const [lines, setLines] = useState<CountLine[]>([]);
  const [linePg, setLinePg] = useState<PaginationMeta | null>(null);
  const [loadingLines, setLoadingLines] = useState(false);
  const [typedMap, setTypedMap] = useState<Record<number, string>>({});
  const typedBase = useRef<Record<number, string>>({});

  // Extra item picker for items found on the shelf
  const [extraVariant, setExtraVariant] = useState<VariantHit | null>(null);
  const [extraLot, setExtraLot] = useState("");
  const [extraQty, setExtraQty] = useState("1");

  const [entries, setEntries] = useState<CountEntry[]>([]);
  // A paper sheet typed in later: sales made since are not taken for missing pieces.
  const [countedAt, setCountedAt] = useState("");
  const [loadingEntries, setLoadingEntries] = useState(false);
  const pendingTyped = lines.some((line) => (typedMap[line.id] ?? "") !== (line.counted_qty !== null ? String(line.counted_qty) : ""));
  const { markClean } = useUnsavedChanges(pendingTyped || !!scanText || !!extraVariant || !!extraLot, `stock-count-entry-${count.id}`,
    () => { setTypedMap(typedBase.current); setScanText(""); setExtraVariant(null); setExtraLot(""); setExtraQty("1"); },
    { title: "Leave this stock count?", body: "Unrecorded counts will be cleared. Entries already recorded remain saved." });
  const confirmDiscard = useDiscardConfirm();

  const loadLines = useCallback(async () => {
    setLoadingLines(true);
    try {
      const r = await api.get<CountLine[]>(`/stock/counts/${count.id}/lines`, {
        view: lineFilter || undefined,
        search: lineSearch.trim() || undefined,
        page: linePage,
        per_page: 50,
      });
      const rows = r.data ?? [];
      setLines(rows);
      setLinePg(r.pagination ?? null);
      const nextTyped: Record<number, string> = {};
      for (const l of rows) {
        nextTyped[l.id] = l.counted_qty !== null ? String(l.counted_qty) : "";
      }
      const previousBase = typedBase.current;
      typedBase.current = nextTyped;
      // Refreshing after a scan must not overwrite another line still being typed.
      setTypedMap((prev) => Object.fromEntries(rows.map((line) => [line.id,
        prev[line.id] !== undefined && prev[line.id] !== previousBase[line.id] ? prev[line.id] : nextTyped[line.id]])));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingLines(false);
    }
  }, [count.id, lineFilter, lineSearch, linePage]);

  const loadEntries = useCallback(async () => {
    setLoadingEntries(true);
    try {
      const r = await api.get<CountEntry[]>(`/stock/counts/${count.id}/entries`, { per_page: 30 });
      setEntries(r.data ?? []);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingEntries(false);
    }
  }, [count.id]);

  useEffect(() => {
    void loadLines();
    void loadEntries();
  }, [loadLines, loadEntries, linesNonce]);

  const submitScan = async (code: string, qtyVal: number, lotNo?: string) => {
    setScanning(true);
    try {
      const r = await api.post<ScanResponse>(
        `/stock/counts/${count.id}/entries`,
        {
          ...(countedAt ? { counted_at: countedAt.replace("T", " ") + ":00" } : {}),
          entries: [
            {
              code,
              lot_no: lotNo,
              qty: qtyVal,
              mode: "add",
              source: "scan",
            },
          ],
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      const hit = r.data.results[0];
      if (hit) setLastHit(hit);
      onUpdated(r.data.progress);
      setScanText("");
      setLotPrompt(null);
      void loadLines();
      void loadEntries();
      scanInputRef.current?.focus();
    } catch (e) {
      const lots = isApiError(e) && e.code === "needs_lot" ? (e.raw as { lots?: unknown } | undefined)?.lots : undefined;
      if (Array.isArray(lots)) {
        setLotPrompt({ code, qty: qtyVal, lots: lots.map(String) });
      } else {
        toast.error(errorMessage(e));
      }
    } finally {
      setScanning(false);
    }
  };

  const handleScan = (raw = scanText) => {
    const parsed = parseScanInput(raw);
    if (!parsed) return;
    return submitScan(parsed.code, parsed.qty);
  };

  const submitTypedLine = async (line: CountLine, mode: "set" | "add", val: number) => {
    try {
      const r = await api.post<ScanResponse>(
        `/stock/counts/${count.id}/entries`,
        {
          ...(countedAt ? { counted_at: countedAt.replace("T", " ") + ":00" } : {}),
          entries: [{ line_id: line.id, qty: val, mode, source: "typed" }],
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      const hit = r.data.results[0];
      if (hit) {
        setLastHit(hit);
        setTypedMap((prev) => ({ ...prev, [line.id]: hit.counted_qty !== null ? String(hit.counted_qty) : "" }));
        setLines((prev) => prev.map((row) => row.id === line.id ? { ...row, counted_qty: hit.counted_qty } : row));
      }
      onUpdated(r.data.progress);
      void loadLines();
      void loadEntries();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const addExtraFound = async () => {
    if (!extraVariant) return;
    const n = Number(extraQty);
    if (!Number.isFinite(n) || n <= 0) {
      toast.error("Enter a positive quantity");
      return;
    }
    try {
      const r = await api.post<ScanResponse>(
        `/stock/counts/${count.id}/entries`,
        {
          ...(countedAt ? { counted_at: countedAt.replace("T", " ") + ":00" } : {}),
          entries: [
            {
              variant_id: extraVariant.id,
              lot_no: extraLot.trim() || undefined,
              qty: n,
              mode: "add",
              source: "typed",
            },
          ],
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      if (r.data.results[0]) setLastHit(r.data.results[0]);
      onUpdated(r.data.progress);
      setExtraVariant(null);
      setExtraLot("");
      setExtraQty("1");
      toast.success("Item added to count");
      void loadLines();
      void loadEntries();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const voidScan = async (entryId: number) => {
    if (!(await confirmAction({ title: "Take back this count entry?", body: "The entry's quantity will be removed from the recorded count.", confirmLabel: "Take back entry", destructive: true }))) return;
    try {
      const r = await api.delete<{ line: CountLine; progress: CountProgress }>(`/stock/counts/${count.id}/entries/${entryId}`);
      toast.success(r.message ?? "Entry taken back");
      onUpdated(r.data.progress);
      void loadLines();
      void loadEntries();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const filterChips = [
    { value: "", label: `All (${count.progress.lines})` },
    { value: "pending", label: `Pending (${count.progress.pending})` },
    { value: "counted", label: `Counted (${count.progress.counted})` },
    ...(count.progress.recount > 0 ? [{ value: "recount", label: `Recount (${count.progress.recount})` }] : []),
    ...(count.progress.extra > 0 ? [{ value: "extra", label: `Found (${count.progress.extra})` }] : []),
    ...(!count.book_hidden
      ? [
          { value: "variance", label: `Differences (${count.progress.with_variance ?? 0})` },
          { value: "flagged", label: `Flagged (${count.progress.flagged ?? 0})` },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      {/* Big Scan Box */}
      <form onSubmit={(e) => { e.preventDefault(); void handleScan(); }} className="rounded-xl border-2 border-primary/30 bg-primary/5 p-3.5 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="count-scan-box" className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ScanLine className="h-4 w-4 text-primary" /> Scan barcode, SKU or roll label
          </label>
          <span className="text-xs text-muted-foreground">
            Tip: type <code className="rounded border bg-card px-1 py-0.5 font-mono">3*BARCODE</code> + Enter to add 3 at once
          </span>
        </div>
        <label className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          Typing in a paper sheet? It was counted at
          <DateTimeInput aria-label="Counted at" value={countedAt} onChange={setCountedAt} />
          {countedAt ? "(sales after that are not taken as missing)" : "(empty: counted just now)"}
        </label>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            id="count-scan-box"
            ref={scanInputRef}
            autoFocus
            disabled={scanning}
            value={scanText}
            onChange={(e) => setScanText(e.target.value)}
            placeholder="Scan barcode or type 3*SKU and press Enter…"
            className="h-12 min-w-0 flex-1 bg-card font-mono text-base sm:text-lg"
          />
          <CameraScanButton onScan={handleScan} continuous disabled={scanning} />
          <Button type="submit" size="lg" className="h-12 shrink-0 px-3 sm:px-5" disabled={scanning || !scanText.trim()}>
            Count
          </Button>
        </div>

        {/* Lot picker prompt when a multi-lot fabric SKU was scanned */}
        {lotPrompt && (
          <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning space-y-2">
            <p className="font-medium">Choose which roll / lot of {lotPrompt.code} you are counting (+{lotPrompt.qty}):</p>
            <div className="flex flex-wrap gap-1.5">
              {lotPrompt.lots.map((l) => (
                <Button key={l} type="button" size="sm" variant="outline" onClick={() => void submitScan(lotPrompt.code, lotPrompt.qty, l)}>
                  Lot {l}
                </Button>
              ))}
              <Button type="button" size="sm" variant="outline" onClick={() => setLotPrompt(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {/* Last scan confirmation banner */}
        {lastHit && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-xs">
            <div>
              <span className="font-semibold text-success">
                {lastHit.entry_mode === "set" ? `Set to ${qty(lastHit.entry_qty, lastHit.uom)}` : `${lastHit.entry_qty > 0 ? "+" : ""}${qty(lastHit.entry_qty, lastHit.uom)}`}
              </span>{" "}
              · <strong>{lastHit.label}</strong>{" "}
              <span className="font-mono text-muted-foreground">({lastHit.sku}{lastHit.lot_no ? ` · lot ${lastHit.lot_no}` : ""})</span>
              {lastHit.bin_code && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 font-mono">Bin {lastHit.bin_code}</span>}
            </div>
            <div className="font-medium tabular-nums">
              Counted total: <strong>{qty(lastHit.counted_qty ?? 0, lastHit.uom)}</strong>
              {!count.book_hidden && lastHit.book_qty_at_count !== null && (
                <span className="ml-2 text-muted-foreground">
                  (Book {qty(lastHit.book_qty_at_count, lastHit.uom)} · Diff {lastHit.variance! > 0 ? "+" : ""}
                  {qty(lastHit.variance ?? 0, lastHit.uom)})
                </span>
              )}
            </div>
          </div>
        )}
      </form>

      {/* Sub-navigation: Typed Entry Grid vs Last Scans */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          fullWidth={false}
          value={subView}
          onChange={(v) => confirmDiscard(() => { markClean(); setSubView(v); })}
          options={[
            { value: "lines", label: `Items & Typed Entry (${count.progress.lines})` },
            { value: "scans", label: `Last Scans (${entries.length})` },
          ]}
        />
        {subView === "lines" && (
          <ChoiceChips value={lineFilter} onChange={(v) => confirmDiscard(() => { setLineFilter(String(v)); setLinePage(1); })} options={filterChips} />
        )}
      </div>

      {subView === "lines" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              placeholder="Filter lines by SKU, item, bin or lot…"
              value={lineSearch}
              onChange={(e) => { const value = e.target.value; confirmDiscard(() => { setLineSearch(value); setLinePage(1); }); }}
              containerClassName="flex-1 min-w-[14rem]"
            />
          </div>

          <CardTable columns={count.book_hidden ? 5 : 7} always className="bg-card">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left">Bin</th>
                  <th className="px-3 py-2 text-left">Item / SKU</th>
                  {!count.book_hidden && <th className="px-3 py-2 text-right">Book</th>}
                  <th className="px-3 py-2 text-right">Counted</th>
                  {!count.book_hidden && <th className="px-3 py-2 text-right">Difference</th>}
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="w-56 px-3 py-2 text-right">Type total / +1</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={count.book_hidden ? 5 : 7} className="py-8 text-center text-sm text-muted-foreground">
                      {loadingLines ? "Loading count lines…" : "No lines match this filter."}
                    </td>
                  </tr>
                ) : (
                  lines.map((l) => {
                    const typedVal = typedMap[l.id] ?? "";
                    const book = l.counted_qty !== null ? l.book_qty_at_count : l.book_qty_at_start;
                    return (
                      <tr key={l.id} className={l.status === "recount" ? "bg-warning/10" : undefined}>
                        <td className="px-3 py-2 font-mono text-xs">{l.bin_code ?? "—"}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium">{l.label}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {l.sku}
                            {l.lot_no ? ` · lot ${l.lot_no}` : ""}
                            {l.extra ? " · Found on shelf" : ""}
                          </div>
                        </td>
                        {!count.book_hidden && (
                          <td className="px-3 py-2 text-right tabular-nums text-xs">
                            {book !== null ? qty(book, l.uom) : "—"}
                          </td>
                        )}
                        <td className="px-3 py-2 text-right tabular-nums font-semibold">
                          {l.counted_qty !== null ? qty(l.counted_qty, l.uom) : "—"}
                        </td>
                        {!count.book_hidden && (
                          <td className="px-3 py-2 text-right tabular-nums text-xs">
                            {l.variance !== null && l.variance !== 0 ? (
                              <span className={l.variance < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                                {l.variance > 0 ? "+" : ""}
                                {qty(l.variance, l.uom)}
                              </span>
                            ) : l.counted_qty !== null ? (
                              <span className="text-muted-foreground">0</span>
                            ) : (
                          "—"
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <StatusBadge value={l.status} />
                            {l.flagged && <span className="rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning">Flagged</span>}
                          </div>
                        </td>
                        <td data-wide="" className="w-56 px-3 py-2 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <NumberStepper
                              uom={l.uom}
                              min={0}
                              value={typedVal}
                              onChange={(v) => setTypedMap((prev) => ({ ...prev, [l.id]: v }))}
                              onEnter={() => {
                                if (typedVal !== "") {
                                  void submitTypedLine(l, "set", Number(typedVal));
                                }
                              }}
                              className="w-36"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2.5 text-xs"
                              disabled={typedVal === ""}
                              onClick={() => void submitTypedLine(l, "set", Number(typedVal))}
                            >
                              Set
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2 text-xs"
                              title="Add 1"
                              onClick={() => void submitTypedLine(l, "add", 1)}
                            >
                              +1
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </CardTable>

          {linePg && linePg.total_pages > 1 && (
            <PaginationBar page={linePage} totalPages={linePg.total_pages} total={linePg.total} onPage={(v) => confirmDiscard(() => setLinePage(v))} itemLabel="lines" />
          )}

          {/* Extra item found on shelf */}
          {count.scope !== "items" && (
            <div className="rounded-lg border bg-muted/20 p-3 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Found an item on the shelf not listed above?
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                <div className="sm:col-span-2">
                  <VariantPicker
                    value={extraVariant?.id ?? null}
                    selectedLabel={extraVariant?.label}
                    types={count.scope === "category" && count.category ? [count.category as any] : undefined}
                    placeholder="Pick item found on shelf…"
                    onChange={setExtraVariant}
                  />
                </div>
                <Input
                  className="max-w-[10rem]"
                  placeholder="Lot / roll (fabric only)"
                  value={extraLot}
                  onChange={(e) => setExtraLot(e.target.value)}
                  disabled={extraVariant?.uom !== "m"}
                />
                <div className="flex gap-2 sm:col-span-2">
                  <NumberStepper
                    uom={extraVariant?.uom}
                    min={0}
                    value={extraQty}
                    onChange={setExtraQty}
                  />
                  <Button type="button" variant="outline" disabled={!extraVariant} onClick={() => void addExtraFound()}>
                    Add
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <DrawerSection
          title="Recent scans and typed entries"
          action={
            <Button size="sm" variant="outline" onClick={() => void loadEntries()}>
              <RotateCcw className="h-3.5 w-3.5" /> Refresh
            </Button>
          }
        >
          <MiniTable
            rows={entries}
            empty={loadingEntries ? "Loading entries…" : "No scans or entries yet"}
            columns={[
              { label: "When", render: (e) => formatDateTime(e.created_at) },
              {
                label: "Item",
                render: (e) => (
                  <span className={e.voided ? "line-through text-muted-foreground" : ""}>
                    {e.label}
                    <span className="block font-mono text-xs text-muted-foreground">
                      {e.sku}
                      {e.lot_no ? ` · lot ${e.lot_no}` : ""}
                    </span>
                  </span>
                ),
              },
              {
                label: "Entry",
                align: "right",
                render: (e) => (
                  <span className={e.voided ? "line-through text-muted-foreground" : "font-semibold"}>
                    {e.mode === "set" ? `= ${qty(e.qty, e.uom)}` : `${e.qty > 0 ? "+" : ""}${qty(e.qty, e.uom)}`}
                  </span>
                ),
              },
              { label: "How", render: (e) => <span className="text-xs uppercase text-muted-foreground">{e.source}</span> },
              { label: "By", render: (e) => e.user_name ?? "—" },
              {
                label: "",
                align: "right",
                render: (e) =>
                  e.voided ? (
                    <span className="text-xs text-muted-foreground">Voided</span>
                  ) : e.user_id === user?.user_id || canAdjust ? (
                    <Button size="sm" variant="destructiveOutline" className="h-7 text-xs" onClick={() => void voidScan(e.id)}>
                      <Undo2 className="h-3.5 w-3.5" /> Take back
                    </Button>
                  ) : null,
              },
            ]}
          />
        </DrawerSection>
      )}
    </div>
  );
}

// ── Review / Posted / Cancelled Workspace ─────────────────────────────────────

function ReviewWorkspace({
  count,
  canAdjust,
  linesNonce,
  onReloadCount,
}: {
  count: CountDetail;
  canAdjust: boolean;
  linesNonce: number;
  onReloadCount: () => void;
}) {
  const [view, setView] = useState<string>(count.status === "in_review" && (count.progress.with_variance ?? 0) > 0 ? "variance" : "");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [lines, setLines] = useState<CountLine[]>([]);
  const [pg, setPg] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const loadLines = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<CountLine[]>(`/stock/counts/${count.id}/lines`, {
        view: view || undefined,
        search: search.trim() || undefined,
        sort: count.book_hidden ? "bin" : "value",
        dir: count.book_hidden ? "asc" : "desc",
        page,
        per_page: 50,
      });
      setLines(r.data ?? []);
      setPg(r.pagination ?? null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [count.id, count.book_hidden, view, search, page]);

  useEffect(() => {
    void loadLines();
  }, [loadLines, linesNonce]);

  const askRecount = async (clear: boolean) => {
    if (!selectedIds.length) return;
    try {
      const r = await api.post(`/stock/counts/${count.id}/recount`, { line_ids: selectedIds, clear });
      toast.success(r.message ?? (clear ? "Recount withdrawn" : "Marked for recount"));
      setSelectedIds([]);
      onReloadCount();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const p = count.progress;
  const viewOptions = [
    { value: "", label: `All (${p.lines})` },
    ...(!count.book_hidden
      ? [
          { value: "variance", label: `With difference (${p.with_variance ?? 0})` },
          { value: "flagged", label: `Flagged (${p.flagged ?? 0})` },
        ]
      : []),
    { value: "pending", label: `Uncounted (${p.pending})` },
    { value: "counted", label: `Counted (${p.counted})` },
    ...(p.recount > 0 ? [{ value: "recount", label: `Recount (${p.recount})` }] : []),
    ...(p.extra > 0 ? [{ value: "extra", label: `Extra found (${p.extra})` }] : []),
  ];

  const canSelectRecount = canAdjust && ["in_review", "counting"].includes(count.status);

  return (
    <div className="space-y-4">
      <Facts
        cols={4}
        items={[
          ["Created", `${formatDateTime(count.created_at)}${count.created_by_name ? ` · ${count.created_by_name}` : ""}`],
          ["Started", formatDateTime(count.started_at)],
          ["Reviewed", formatDateTime(count.review_at)],
          ["Posted", count.posted_at ? `${formatDateTime(count.posted_at)}${count.posted_by_name ? ` · ${count.posted_by_name}` : ""}` : "—"],
        ]}
      />

      {!count.book_hidden && (
        <FigureRow
          items={[
            { label: "Lines with difference", value: p.with_variance ?? 0, tone: (p.with_variance ?? 0) > 0 ? "warn" : "default" },
            { label: "Flagged for recount", value: p.flagged ?? 0, tone: (p.flagged ?? 0) > 0 ? "warn" : "default" },
            { label: "Shortage value", value: inr(p.short_value ?? 0), tone: (p.short_value ?? 0) < 0 ? "warn" : "default" },
            { label: "Net difference value", value: inr(p.net_value ?? 0), tone: (p.net_value ?? 0) > 0 ? "good" : (p.net_value ?? 0) < 0 ? "warn" : "default" },
          ]}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChoiceChips
          value={view}
          onChange={(v) => {
            setView(String(v));
            setPage(1);
          }}
          options={viewOptions}
        />
        {canSelectRecount && selectedIds.length > 0 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void askRecount(false)}>
              <RotateCcw className="h-3.5 w-3.5" /> Recount {selectedIds.length} selected
            </Button>
            <Button size="sm" variant="outline" onClick={() => void askRecount(true)}>
              Withdraw recount
            </Button>
          </div>
        )}
      </div>

      <SearchInput
        placeholder="Search SKU, item, bin or lot…"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(1);
        }}
      />

      <CardTable columns={(count.book_hidden ? 4 : 9) + (canSelectRecount ? 1 : 0)} always className="bg-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
            <tr>
              {canSelectRecount && <th className="w-8 px-3 py-2" />}
              <th className="px-3 py-2 text-left">Bin</th>
              <th className="px-3 py-2 text-left">Item / SKU</th>
              {!count.book_hidden && <th className="px-3 py-2 text-right">Book (start)</th>}
              {!count.book_hidden && <th className="px-3 py-2 text-right">Book (at count)</th>}
              <th className="px-3 py-2 text-right">Counted</th>
              {!count.book_hidden && <th className="px-3 py-2 text-right">Difference</th>}
              {!count.book_hidden && <th className="px-3 py-2 text-right">Avg cost</th>}
              {!count.book_hidden && <th className="px-3 py-2 text-right">Difference value</th>}
              <th className="px-3 py-2 text-left">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {lines.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-8 text-center text-sm text-muted-foreground">
                  {loading ? "Loading lines…" : "No lines match this view."}
                </td>
              </tr>
            ) : (
              lines.map((l) => {
                const checked = selectedIds.includes(l.id);
                return (
                  <tr key={l.id} className={l.flagged ? "bg-warning/10" : undefined}>
                    {canSelectRecount && (
                      <td className="px-3 py-2">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) =>
                            setSelectedIds((prev) => (v ? [...prev, l.id] : prev.filter((x) => x !== l.id)))
                          }
                          aria-label={`Select ${l.label}`}
                        />
                      </td>
                    )}
                    <td className="px-3 py-2 font-mono text-xs">{l.bin_code ?? "—"}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{l.label}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {l.sku}
                        {l.lot_no ? ` · lot ${l.lot_no}` : ""}
                        {l.counted_by_name ? ` · by ${l.counted_by_name}` : ""}
                      </div>
                    </td>
                    {!count.book_hidden && (
                      <td className="px-3 py-2 text-right tabular-nums text-xs text-muted-foreground">
                        {l.book_qty_at_start !== null ? qty(l.book_qty_at_start, l.uom) : "—"}
                      </td>
                    )}
                    {!count.book_hidden && (
                      <td className="px-3 py-2 text-right tabular-nums">
                        {l.book_qty_at_count !== null ? qty(l.book_qty_at_count, l.uom) : "—"}
                      </td>
                    )}
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {l.counted_qty !== null ? qty(l.counted_qty, l.uom) : <span className="text-muted-foreground">Not counted</span>}
                    </td>
                    {!count.book_hidden && (
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">
                        {l.variance !== null && l.variance !== 0 ? (
                          <span className={l.variance < 0 ? "text-destructive" : "text-success"}>
                            {l.variance > 0 ? "+" : ""}
                            {qty(l.variance, l.uom)}
                          </span>
                        ) : l.counted_qty !== null ? (
                          "0"
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                    {!count.book_hidden && (
                      <td className="px-3 py-2 text-right tabular-nums text-xs">
                        {l.unit_cost !== null ? inr(l.unit_cost) : <span className="text-warning">No cost</span>}
                      </td>
                    )}
                    {!count.book_hidden && (
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">
                        {l.variance_value !== null && l.variance !== 0 ? (
                          <span className={l.variance_value < 0 ? "text-destructive" : "text-success"}>
                            {l.variance_value > 0 ? "+" : ""}
                            {inr(l.variance_value)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge value={l.status} />
                        {l.flagged && <span className="rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning">Flagged</span>}
                        {l.recount && <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">Recounted</span>}
                        {l.extra && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">Extra</span>}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </CardTable>

      {pg && pg.total_pages > 1 && (
        <PaginationBar page={page} totalPages={pg.total_pages} total={pg.total} onPage={setPage} itemLabel="lines" />
      )}
    </div>
  );
}

// ── Post Count Dialog (with uncounted-lines choice) ───────────────────────────

function PostCountDialog({
  count,
  onClose,
  onPosted,
}: {
  count: CountDetail;
  onClose: () => void;
  onPosted: () => void;
}) {
  const pv = count.post_preview;
  const uncountedCount = pv?.uncounted ?? count.progress.pending;
  const [policy, setPolicy] = useState<"keep" | "zero">("keep");
  const absValue = policy === "zero" ? (pv?.abs_value_zero ?? count.progress.abs_value ?? 0) : (pv?.abs_value_keep ?? count.progress.abs_value ?? 0);
  const needsApproval = count.approval_limit > 0 && absValue > count.approval_limit;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Post stock count ${count.count_no}`} confirmSubmit={{ title: (`Post stock count ${count.count_no}`) + "?", body: "This posts the count differences as stock movements, or sends the difference for approval.", confirmLabel: needsApproval ? "Send for approval" : "Post stock count" }}
      size="sm"
      submitLabel={needsApproval ? "Send for approval" : "Post stock count"}
      description="Posting corrects the stock of each line with a difference."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/stock/counts/${count.id}/post`, { uncounted: policy }, { idempotencyKey });
        onPosted();
        return r;
      }}
    >
      {uncountedCount > 0 ? (
        <Field
          label={`${uncountedCount} line${uncountedCount === 1 ? " was" : "s were"} not counted — what should happen to them?`}
          required
        >
          <SegmentedControl
            value={policy}
            onChange={setPolicy}
            options={[
              { value: "keep", label: `Leave as they are (${uncountedCount} untouched)` },
              { value: "zero", label: `Treat as zero (write off ${uncountedCount})` },
            ]}
          />
        </Field>
      ) : (
        <p className="text-sm text-muted-foreground">Every line in this count has been counted.</p>
      )}

      <div className="rounded-lg border bg-muted/30 p-3 text-sm space-y-1">
        <p className="flex justify-between">
          <span className="text-muted-foreground">Total value of all differences:</span>
          <strong className="tabular-nums">{inr(absValue)}</strong>
        </p>
        {count.approval_limit > 0 && (
          <p className="flex justify-between text-xs text-muted-foreground">
            <span>Needs approval above:</span>
            <span className="tabular-nums">{inr(count.approval_limit)}</span>
          </p>
        )}
      </div>

      {needsApproval && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            The total difference ({inr(absValue)}) is above the approval limit of {inr(count.approval_limit)}. Submitting will send this count to the Approvals inbox.
          </span>
        </div>
      )}
    </FormDialog>
  );
}
