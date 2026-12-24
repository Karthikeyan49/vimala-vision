import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, CalendarClock, ExternalLink, School, Eye, Filter, Layers, Pencil, Plus, RotateCcw, Tag, User, XCircle } from "lucide-react";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { ItemPicker, PartyPicker, SchoolSelect, StaffSelect, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { MoreFilters } from "@/components/raymond/ListFilters";
import { ListTabs } from "@/components/raymond/ListTabs";
import { AttachmentsPanel } from "@/pages/purchase/AttachmentsPanel";
import type { ExportSpec } from "@/lib/exportColumns";
import type { FileEntityType } from "@/types/common";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { SearchInput } from "@/components/SearchInput";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { addDaysIso, formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { DEV_CATEGORIES, DEV_PATH, DEV_STAGES, devNext, LeadPicker, type DevItem, type DevStage, type Lead, type Owner } from "./shared";
import { qty } from "@/lib/units";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { OpportunityPicker } from "./crmShared";
import { pathSteps } from "./LeadPath";
import {
  DEV_VERSION_STATUSES, SHOWING_OUTCOMES,
  type DevShowing, type DevVersion, type DevVersionStatus, type ShowingOutcome,
} from "./crmHelpers";

export type DevItemV2 = DevItem & {
  version_count?: number;
  showing_count?: number;
  versions?: DevVersion[];
  showings?: DevShowing[];
  work_orders?: { id: number; wo_no: string; status: string; planned_pcs: number; due_date: string | null; unit_name: string | null }[];
};

const PRODUCT_DEV_EXPORT: ExportSpec = {
  key: "product-dev",
  title: "Product Development",
  date: { label: "Target date", key: "target_date" },
  columns: [
    { key: "dev_no", label: "Code", value: (r) => (r as DevItemV2).dev_no },
    { key: "title", label: "Title", value: (r) => (r as DevItemV2).title },
    { key: "category", label: "Category", value: (r) => (r as DevItemV2).category },
    { key: "school_name", label: "School", value: (r) => (r as DevItemV2).school_name ?? "" },
    { key: "stage", label: "Stage", value: (r) => statusLabel((r as DevItemV2).stage) },
    { key: "sample_cost", label: "Sample cost", value: (r) => (r as DevItemV2).sample_cost ?? "" },
    { key: "item_name", label: "Catalogue item", value: (r) => (r as DevItemV2).item_name ?? "" },
    { key: "target_date", label: "Target date", value: (r) => formatDate((r as DevItemV2).target_date) },
    { key: "owner_name", label: "Owner", value: (r) => (r as DevItemV2).owner_name ?? "" },
  ],
};

type Tab = "board" | "list";

const categoryLabel = (c: string) => DEV_CATEGORIES.find((x) => x.value === c)?.label ?? c;

/** TM-04 Product Development — design & e-commerce pipeline, sample versions (v1/v2...) and school showings. */
export default function ProductDev() {
  const { can } = useAuth();
  const canManage = can("productdev.manage");
  const navigate = useNavigate();
  useOpenRedirect((id) => `/teams/product-dev/${id}`);
  const [tab, setTab] = useState<Tab>("board");
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);


  const [moving, setMoving] = useState<{ item: DevItem; toStage: DevStage } | null>(null);





  return (
    <Screen code="TM-04" title="Product Development" description="New products from the first idea to the sample, the website and production."
      actions={canManage && (
        <Button onClick={() => navigate("/teams/product-dev/new")}><Plus className="h-4 w-4" /> New item</Button>
      )}>
      <div>
        <ListTabs ariaLabel="Product development views" value={tab} onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "board", label: "Board" },
            { value: "list", label: "List" },
          ]} />
        {tab === "board" ? (
          <div data-list-card="" className="rounded-xl border bg-card shadow-sm">
            <BoardTab key={version} onOpen={(id) => navigate(`/teams/product-dev/${id}`)} onMove={(item, toStage) => setMoving({ item, toStage })} />
          </div>
        ) : (
          <ListTab key={version} />
        )}
      </div>



      {moving && <StageMoveDialog item={moving.item} initialStage={moving.toStage} onClose={() => setMoving(null)} onSaved={bump} />}
    </Screen>
  );
}

// ── Pipeline Board ────────────────────────────────────────────────────────────

function BoardTab({ onOpen, onMove }: { onOpen: (id: number) => void; onMove: (item: DevItem, toStage: DevStage) => void }) {
  const { can } = useAuth();
  const canManage = can("productdev.manage");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const owners = useFetch<Owner[]>("/product-dev/owners");

  const list = useServerList<DevItemV2, { counts: Record<string, number> }>(
    listFetcher("/product-dev", { per_page: 200 }),
    { defaultSort: "updated", defaultDir: "desc" },
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.rows.filter((d) => {
      if (category && d.category !== category) return false;
      if (ownerId && String(d.owner_user_id ?? "") !== ownerId) return false;
      if (schoolId && d.school_id !== schoolId) return false;
      if (q && ![d.title, d.dev_no, d.school_name, d.party_name, d.item_name].some((f) => f?.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [list.rows, search, category, ownerId, schoolId]);

  const byStage = useMemo(() => {
    const map = new Map<DevStage, DevItemV2[]>();
    for (const s of DEV_STAGES) map.set(s, []);
    for (const d of filtered) map.get(d.stage)?.push(d);
    return map;
  }, [filtered]);

  const c = list.summary?.counts;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput placeholder="Search title, code, school…" value={search} onChange={(e) => setSearch(e.target.value)}
          containerClassName="w-full sm:w-64" />
        <FilterSelect icon={Tag} value={category} onChange={(v) => setCategory(v === "all" ? "" : v)} allLabel="Any category"
          options={DEV_CATEGORIES.map((x) => ({ value: x.value, label: x.label }))} />
        <MoreFilters list={list} main={[]} more={[
          <FilterSelect key="owner" icon={User} value={ownerId} onChange={(v) => setOwnerId(v === "all" ? "" : v)} allLabel="Any owner"
            options={(owners.data ?? []).map((o) => ({ value: String(o.user_id), label: o.name }))} />,
          <SchoolSelect key="school" create={false} aria-label="Filter by school" value={schoolId} onChange={setSchoolId} placeholder="Any school" />,
        ]} />
        <div className="ml-auto flex items-center gap-2">
          <ListExport spec={PRODUCT_DEV_EXPORT} rows={filtered} />
          <Button variant="outline" size="sm" onClick={list.reload} disabled={list.loading}>
            <RotateCcw className="h-4 w-4" /> Refresh
          </Button>
        </div>
      </div>

      <FigureRow items={[
        { label: "Open items", value: c?.open ?? "—" },
        { label: "Sample making", value: (c?.sampling ?? 0) + (c?.sample_approved ?? 0) },
        { label: "In the catalogue", value: (c?.catalogued ?? 0) + (c?.bulk_inquiry ?? 0) },
        { label: "In production", value: c?.in_production ?? "—", tone: "good" },
      ]} />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-7">
        {DEV_STAGES.map((stage) => {
          const cards = byStage.get(stage) ?? [];
          return (
            <div key={stage} className="flex flex-col rounded-lg border bg-muted/25 p-2.5">
              <div className="mb-2 flex items-center justify-between gap-1 px-1">
                <StatusBadge value={stage} />
                <span className="text-xs font-semibold tabular-nums text-muted-foreground">{cards.length}</span>
              </div>
              <div className="space-y-2">
                {cards.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">No items</p>
                ) : (
                  cards.map((d) => {
                    const next = devNext(d.stage);
                    return (
                      <div key={d.id} onClick={() => onOpen(d.id)}
                        className="cursor-pointer rounded-md border bg-card p-2.5 shadow-sm transition-colors hover:border-primary/50 space-y-1.5">
                        <div className="flex items-start justify-between gap-1.5">
                          <p className="text-sm font-medium leading-snug">{d.title}</p>
                          <span className="shrink-0 font-mono text-xs text-muted-foreground">{d.dev_no}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {[categoryLabel(d.category), d.school_name ?? d.party_name, d.owner_name].filter(Boolean).join(" · ")}
                        </p>
                        {d.sample_cost !== null && (
                          <p className="text-xs tabular-nums text-muted-foreground">Sample cost: <span className="font-medium text-foreground">{inr(d.sample_cost, 0)}</span></p>
                        )}
                        {d.item_name && (
                          <p className="text-xs font-medium text-foreground">Catalogue: {d.item_sku} · {d.item_name}</p>
                        )}
                        {((d.version_count ?? 0) > 0 || (d.showing_count ?? 0) > 0) && (
                          <p className="text-xs text-muted-foreground tabular-nums">
                            {d.version_count ?? 0} {(d.version_count ?? 0) === 1 ? "version" : "versions"} · {d.showing_count ?? 0} {(d.showing_count ?? 0) === 1 ? "showing" : "showings"}
                          </p>
                        )}
                        {d.target_date && d.stage !== "in_production" && d.stage !== "dropped" && (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                            <span>Target: {formatDate(d.target_date)}</span>
                            {d.overdue && <StatusBadge value="overdue" />}
                          </div>
                        )}
                        {canManage && d.stage !== "in_production" && d.stage !== "dropped" && (
                          <div className="flex flex-wrap items-center gap-1 pt-1 border-t" onClick={(e) => e.stopPropagation()}>
                            {next && (
                              <Button size="sm" variant="outline" className="h-6 px-2 text-xs"
                                onClick={() => onMove(d, next)}>
                                {statusLabel(next)} <ArrowRight className="h-3 w-3" />
                              </Button>
                            )}
                            <Button size="sm" variant="destructiveOutline" className="h-6 px-1.5 text-xs ml-auto"
                              onClick={() => onMove(d, "dropped")}>
                              Drop
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── List View ─────────────────────────────────────────────────────────────────

function ListTab() {
  const { can } = useAuth();
  const canManage = can("productdev.manage");
  const navigate = useNavigate();
  const list = useServerList<DevItemV2, { counts: Record<string, number> }>(listFetcher("/product-dev"), {
    defaultSort: "created", defaultDir: "desc",
    filterKeys: ["stage", "category", "owner_id", "school_id"],
  });
  const owners = useFetch<Owner[]>("/product-dev/owners");
  const c = list.summary?.counts;

  const columns: Column<DevItemV2>[] = [
    {
      key: "title", label: "Product", sortKey: "title",
      render: (d) => (
        <div>
          <p className="font-medium">{d.title}</p>
          <p className="text-xs text-muted-foreground">{[d.dev_no, categoryLabel(d.category), d.school_name ?? d.party_name].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    { key: "stage", label: "Stage", sortKey: "stage", render: (d) => <StatusBadge value={d.stage} /> },
    {
      key: "target", label: "Target date", sortKey: "target",
      render: (d) => (
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <span>{formatDate(d.target_date)}</span>
          {d.overdue && <StatusBadge value="overdue" />}
        </span>
      ),
    },
    { key: "cost", minor: true, label: "Sample cost", align: "right", render: (d) => (d.sample_cost !== null ? inr(d.sample_cost) : "—") },
    {
      key: "catalogue", label: "Catalogue item",
      render: (d) => (d.item_name ? <span className="text-xs">{d.item_sku} · {d.item_name}</span> : "—"),
    },
    {
      key: "samples", minor: true, label: "Samples", align: "right",
      render: (d) => (
        <span className="text-xs tabular-nums text-muted-foreground">
          {d.version_count ?? 0} made · shown {d.showing_count ?? 0} time{d.showing_count === 1 ? "" : "s"}
        </span>
      ),
    },
    { key: "created", minor: true, label: "Created", sortKey: "created", render: (d) => <span className="text-xs tabular-nums">{formatDate(d.created_at)}</span> },
    { key: "owner", label: "Owner", render: (d) => d.owner_name ?? "—" },
  ];

  return (
    <ListShell list={list} columns={columns} itemLabel="items" empty="No product development items match these filters"
      searchPlaceholder="Search title, code, school…"
      rowHref={(d) => `/teams/product-dev/${d.id}`}
      rowLabel={(d) => d.dev_no}
      rowActions={(d) => canManage ? (
        <DropdownMenuItem onSelect={() => navigate(`/teams/product-dev/${d.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
      ) : null}
      toolbar={<ListExport spec={PRODUCT_DEV_EXPORT} list={list} />}
      mainFilter={
          <FilterSelect icon={Filter} value={list.filters.stage} onChange={(v) => list.setFilter("stage", v === "all" ? "" : v)}
            allLabel={`All stages${c ? ` (${c.all ?? 0})` : ""}`}
            options={[
              { value: "open", label: `Open (${c?.open ?? 0})` },
              ...DEV_STAGES.map((s) => ({ value: s, label: `${statusLabel(s)} (${c?.[s] ?? 0})` })),
            ]} />
      }
      moreFilters={
        <>
          <FilterSelect icon={Tag} value={list.filters.category} onChange={(v) => list.setFilter("category", v === "all" ? "" : v)}
            allLabel="Any category" options={DEV_CATEGORIES.map((x) => ({ value: x.value, label: x.label }))} />
          <FilterSelect icon={User} value={list.filters.owner_id} onChange={(v) => list.setFilter("owner_id", v === "all" ? "" : v)}
            allLabel="Any owner" options={(owners.data ?? []).map((o) => ({ value: String(o.user_id), label: o.name }))} />
          <SchoolSelect create={false} aria-label="Filter by school" value={list.filters.school_id ? Number(list.filters.school_id) : null}
            onChange={(id) => list.setFilter("school_id", id ? String(id) : "")} placeholder="Any school" />
        </>
      } />
  );
}

// ── Drawer with Stage History ─────────────────────────────────────────────────

export function DevDrawer({
  id, onClose, onChanged, onEdit, onMove,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (item: DevItem) => void;
  onMove: (item: DevItem, toStage: DevStage) => void;
}) {
  const { can } = useAuth();
  const canManage = can("productdev.manage");
  const canShow = can(["productdev.manage", "leads.manage", "field.log"]);
  const { data: item, loading, error, reload } = useRecord<DevItemV2>("/product-dev", id);
  const [editingVersion, setEditingVersion] = useState<DevVersion | "new" | null>(null);
  const [editingShowing, setEditingShowing] = useState<DevShowing | { versionId: number } | null>(null);
  const next = item ? devNext(item.stage) : null;
  const step: NextStep | null = !item ? null
    : item.stage === "dropped" ? { title: "This item was dropped", detail: "Nothing more to do.", action: null, done: true }
      : item.stage === "in_production" ? { title: "This item is in production", detail: "Follow it on its work cards.", action: null, done: true }
        : next ? { title: `Move it to ${statusLabel(next)} when that is ready`, detail: "Every move keeps its date and note.", action: "move" } : null;
  const lastEvent = item?.events?.filter((e) => e.to_stage === "dropped").pop();
  const refresh = () => { void reload(); onChanged(); };

  return (
    <>
      <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error}
      title={item?.title ?? "Product Development"}
      badge={item && <StatusBadge value={item.stage} />}
      icon={Layers}
      eyebrow={item?.dev_no}
      subtitle={item && categoryLabel(item.category)}
      facts={item ? [
        ...(item.school_name ?? item.party_name ? [{ icon: School, label: item.school_name ? "School" : "Contact", value: item.school_name ?? item.party_name }] : []),
        { icon: CalendarClock, label: "Target date", value: <span className={item.overdue ? "font-semibold text-destructive" : undefined}>{item.target_date ? formatDate(item.target_date) : "Not set"}{item.overdue ? " (late)" : ""}</span> },
        { icon: User, label: "Owner", value: item.owner_name ?? "Nobody yet" },
      ] : undefined}
      figures={item ? [
        { label: "Sample cost", value: item.sample_cost !== null ? inr(item.sample_cost) : "—", sub: "to make one sample" },
        { label: "Sample versions", value: qty(item.versions?.length ?? 0), sub: item.versions?.length ? `${item.versions.filter((v) => v.status === "approved").length} approved` : "none yet" },
        { label: "Times shown", value: qty(item.showings?.length ?? 0), sub: item.showings?.length ? `${item.showings.filter((s) => s.outcome === "liked").length} liked` : "not shown yet" },
        { label: "Work cards", value: qty(item.work_orders?.length ?? 0), sub: item.work_orders?.length ? `${item.work_orders.reduce((n, w) => n + w.planned_pcs, 0)} pieces planned` : "none yet" },
      ] : undefined}
      next={item && step ? <NextStepBanner step={step} action={canManage && step.action && next ? (
        <Button onClick={() => onMove(item, next)}>Move to {statusLabel(next)} <ArrowRight className="h-4 w-4" /></Button>
      ) : undefined} /> : undefined}
      side={item ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Contact", item.school_name ? item.party_name : null],
            ["Catalogue item", item.item_name ? `${item.item_sku} · ${item.item_name}` : null],
            ["Website link", item.website_url ? (
              <a href={item.website_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                {item.website_url} <ExternalLink className="h-3 w-3" />
              </a>
            ) : null],
          ]} />
        </Panel>
        {item.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{item.notes}</p></Panel>}
      </> : undefined}
      actions={<>
{(item && canManage) && <>{item && canManage && (<><Button size="sm" variant="outline" onClick={() => onEdit(item)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
{item.stage !== "dropped" && item.stage !== "in_production" && (<Button size="sm" variant="destructiveOutline" onClick={() => onMove(item, "dropped")}>
              <XCircle className="h-3.5 w-3.5" /> Drop
            </Button>)}</>)}</>}
</>}>
      {item && (
        <>
          <Pipeline title="Progress" label="Product progress" steps={pathSteps(DEV_PATH, item.stage, { events: item.events, stopped: lastEvent?.note })} />
          <DrawerSection
            title={`Sample versions (${item.versions?.length ?? 0})`}
            action={canManage && (
              <Button size="sm" variant="outline" onClick={() => setEditingVersion("new")}>
                <Layers className="h-3.5 w-3.5" /> New version
              </Button>
            )}
          >
            <MiniTable
              rows={item.versions ?? []}
              empty="No sample versions created yet (v1, v2…)."
              columns={[
                { label: "Version", render: (v) => <span className="font-mono text-xs font-semibold">{v.version_label}</span> },
                { label: "Item and notes", render: (v) => (
                  <div>
                    <p className="text-xs font-medium">{v.item_name ? `${v.variant_sku} · ${v.item_name}${v.size ? ` (${v.size})` : ""}` : "Custom pattern"}</p>
                    {v.spec_notes && <p className="text-xs text-muted-foreground">{v.spec_notes}</p>}
                  </div>
                ) },
                { label: "Maker", render: (v) => v.made_by_name ?? "—" },
                { label: "Cost", align: "right", render: (v) => (v.sample_cost !== null ? inr(v.sample_cost) : "—") },
                { label: "Status", render: (v) => <StatusBadge value={v.status} /> },
                {
                  label: "",
                  align: "right",
                  render: (v) => (
                    <div className="flex justify-end gap-1">
                      {canShow && (
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setEditingShowing({ versionId: v.id })}>
                          <Eye className="h-3 w-3" /> Show
                        </Button>
                      )}
                      {canManage && (
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setEditingVersion(v)}>
                          Edit
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </DrawerSection>
          <DrawerSection
            title={`Shown to schools (${item.showings?.length ?? 0})`}
            action={canShow && (item.versions?.length ?? 0) > 0 && (
              <Button size="sm" variant="outline" onClick={() => setEditingShowing({ versionId: item.versions![0].id })}>
                <Plus className="h-3.5 w-3.5" /> Log showing
              </Button>
            )}
          >
            <MiniTable
              rows={item.showings ?? []}
              empty="Not shown to a school yet."
              columns={[
                { label: "Shown on", render: (s) => formatDate(s.shown_on) },
                { label: "Version", render: (s) => <span className="font-mono text-xs">{s.version_label ?? `v${s.version_no ?? ""}`}</span> },
                {
                  label: "School",
                  render: (s) => (
                    <div>
                      <p className="text-xs font-medium">{s.school_name ?? s.lead_name ?? "—"}</p>
                      {s.opp_no && (
                        <Link to={`/teams/leads/opportunities/${s.opportunity_id}`} className="font-mono text-xs text-primary hover:underline">
                          {s.opp_no}
                        </Link>
                      )}
                    </div>
                  ),
                },
                { label: "Outcome", render: (s) => <StatusBadge value={s.outcome} /> },
                { label: "Feedback", render: (s) => <span className="text-xs">{s.feedback ?? "—"}</span> },
                {
                  label: "",
                  align: "right",
                  render: (s) => canShow && (
                    <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setEditingShowing(s)}>
                      Edit
                    </Button>
                  ),
                },
              ]}
            />
          </DrawerSection>
          {!!item.work_orders?.length && (
            <DrawerSection title={`Work cards (${item.work_orders.length})`}>
              <MiniTable
                rows={item.work_orders}
                columns={[
                  { label: "Work card", render: (w) => <Link to={`/production/work-orders/${w.id}`} className="font-mono text-xs text-primary hover:underline">{w.wo_no}</Link> },
                  { label: "Unit", render: (w) => w.unit_name ?? "—" },
                  { label: "Planned", align: "right", render: (w) => qty(w.planned_pcs) },
                  { label: "Due", render: (w) => formatDate(w.due_date) },
                  { label: "Status", render: (w) => <StatusBadge value={w.status} /> },
                ]}
              />
            </DrawerSection>
          )}
          <DrawerSection title="Sketches, spec sheets & sample photos">
            <AttachmentsPanel
              entityType={"product_dev" as FileEntityType}
              entityId={item.id}
              kind="document"
              accept="image/*,.pdf"
              title="Files"
              compact
            />
          </DrawerSection>
          <DrawerSection title={`Stage history (${item.events?.length ?? 0})`}>
            {!item.events?.length ? (
              <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No stage history yet.</p>
            ) : (
              <ol className="divide-y rounded-lg border">
                {item.events.map((e) => (
                  <li key={e.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-sm">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {e.from_stage && (
                          <>
                            <StatusBadge value={e.from_stage} />
                            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                          </>
                        )}
                        <StatusBadge value={e.to_stage} />
                      </div>
                      {e.note && <p className="text-xs text-foreground">{e.note}</p>}
                    </div>
                    <div className="shrink-0 text-right text-xs text-muted-foreground">
                      <p className="tabular-nums">{formatDateTime(e.at)}</p>
                      {e.by_name && <p>by {e.by_name}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </DrawerSection>
        </>
      )}
    </RecordDrawer>

      {editingVersion && item && (
        <VersionDialog
          devItem={item}
          existing={editingVersion === "new" ? null : editingVersion}
          onClose={() => setEditingVersion(null)}
          onSaved={() => { setEditingVersion(null); refresh(); }}
        />
      )}

      {editingShowing && item && (
        <ShowingDialog
          devItem={item}
          target={editingShowing}
          onClose={() => setEditingShowing(null)}
          onSaved={() => { setEditingShowing(null); refresh(); }}
        />
      )}
    </>
  );
}

function VersionDialog({
  devItem, existing, onClose, onSaved,
}: {
  devItem: DevItemV2;
  existing: DevVersion | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState(existing?.version_label ?? "");
  const [variantId, setVariantId] = useState<number | null>(existing?.variant_id ?? null);
  const [variantLabel, setVariantLabel] = useState<string | null>(
    existing?.item_name ? `${existing.variant_sku} · ${existing.item_name}` : null,
  );
  const [specNotes, setSpecNotes] = useState(existing?.spec_notes ?? "");
  const [cost, setCost] = useState(existing?.sample_cost !== null && existing?.sample_cost !== undefined ? String(existing.sample_cost) : "");
  const [status, setStatus] = useState<DevVersionStatus>(existing?.status ?? "draft");
  const [makerId, setMakerId] = useState<number | null>(existing?.made_by_staff_id ?? null);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={existing ? `Edit ${existing.version_label}` : `New sample version — ${devItem.dev_no}`}
      description={devItem.title}
      size="md"
      submitLabel="Save version"
      onSubmit={async () => {
        const body = {
          version_label: label.trim() || undefined,
          variant_id: variantId,
          spec_notes: specNotes.trim() || null,
          sample_cost: cost ? Number(cost) : null,
          status,
          made_by_staff_id: makerId,
        };
        const r = existing
          ? await api.put(`/product-dev/versions/${existing.id}`, body)
          : await api.post(`/product-dev/${devItem.id}/versions`, body);
        onSaved();
        return r;
      }}
    >
      <Field label="Version label" hint="Leave blank for auto v1, v2…">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. v1 — Poly-cotton check" />
      </Field>
      <Field label="Status">
        <ChoiceChips
          value={status}
          onChange={(v) => setStatus(String(v) as DevVersionStatus)}
          options={DEV_VERSION_STATUSES}
        />
      </Field>
      <Field label="Linked SKU / Variant">
        <VariantPicker
          value={variantId}
          selectedLabel={variantLabel}
          onChange={(v: VariantHit | null) => {
            setVariantId(v?.id ?? null);
            setVariantLabel(v?.label ?? null);
          }}
        />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Sample cost">
          <MoneyInput value={cost} onChange={setCost} />
        </Field>
        <Field label="Made by (Tailor / Designer)">
          <StaffSelect value={makerId} onChange={setMakerId} />
        </Field>
      </div>
      <Field label="Specification / alteration notes">
        <Textarea rows={2} value={specNotes} onChange={(e) => setSpecNotes(e.target.value)} placeholder="e.g. Fabric weight, collar style, trim adjustments" />
      </Field>
    </FormDialog>
  );
}

function ShowingDialog({
  devItem, target, onClose, onSaved,
}: {
  devItem: DevItemV2;
  target: DevShowing | { versionId: number };
  onClose: () => void;
  onSaved: () => void;
}) {
  const existing = "id" in target ? target : null;
  const versions = devItem.versions ?? [];
  const [versionId, setVersionId] = useState<number>(
    existing ? existing.version_id : ("versionId" in target ? target.versionId : target.version_id),
  );
  const [schoolId, setSchoolId] = useState<number | null>(existing?.school_id ?? devItem.school_id);
  const [lead, setLead] = useState<Lead | null>(null);
  const [oppId, setOppId] = useState<number | null>(existing?.opportunity_id ?? null);
  const [oppLabel, setOppLabel] = useState<string | null>(existing?.opp_no ?? null);
  const [shownOn, setShownOn] = useState(existing?.shown_on ?? todayIso());
  const [shownById, setShownById] = useState<number | null>(existing?.shown_by_staff_id ?? null);
  const [outcome, setOutcome] = useState<ShowingOutcome>(existing?.outcome ?? "pending");
  const [feedback, setFeedback] = useState(existing?.feedback ?? "");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={existing ? "Update school showing" : `Log school showing — ${devItem.dev_no}`}
      description={devItem.title}
      size={existing ? "sm" : "md"}
      submitLabel="Save showing"
      onSubmit={async () => {
        const r = existing
          ? await api.put(`/product-dev/showings/${existing.id}`, { outcome, feedback: feedback.trim() || null })
          : await api.post(`/product-dev/versions/${versionId}/showings`, {
              school_id: schoolId,
              lead_id: lead?.id ?? existing?.lead_id ?? null,
              opportunity_id: oppId,
              shown_on: shownOn,
              shown_by_staff_id: shownById,
              outcome,
              feedback: feedback.trim() || null,
            });
        onSaved();
        return r;
      }}
    >
      {!existing && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Sample version" required>
              <NativeSelect
                value={String(versionId)}
                onChange={(v) => setVersionId(Number(v))}
                options={versions.map((v) => ({ value: String(v.id), label: v.version_label }))}
              />
            </Field>
            <Field label="Shown on" required>
              <DateInput value={shownOn} presets={["today", "yesterday"]} onChange={setShownOn} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="School (if existing)">
              <SchoolSelect value={schoolId} onChange={setSchoolId} />
            </Field>
            <Field label="Lead">
              <LeadPicker
                value={lead?.id}
                selectedLabel={lead?.name}
                onChange={(l) => setLead(l)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Season opportunity">
              <OpportunityPicker
                value={oppId}
                leadId={lead?.id}
                selectedLabel={oppLabel}
                onChange={(o) => {
                  setOppId(o?.id ?? null);
                  setOppLabel(o ? `${o.opp_no} (${o.season})` : null);
                }}
              />
            </Field>
            <Field label="Shown by">
              <StaffSelect value={shownById} onChange={setShownById} />
            </Field>
          </div>
        </>
      )}

      <Field label="Outcome">
        <ChoiceChips
          value={outcome}
          onChange={(v) => setOutcome(v as ShowingOutcome)}
          options={SHOWING_OUTCOMES}
        />
      </Field>
      <Field label="Feedback">
        <Textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="e.g. Collar fabric liked, wants navy stripe option" />
      </Field>
    </FormDialog>
  );
}

// ── Create / Edit & Stage Move Dialogs ───────────────────────────────────────

export interface DevForm {
  id?: number; version?: number; title: string; category: string; school_id: number | null;
  party_id: number | null; party_label: string | null; owner_user_id: number | null;
  target_date: string; sample_cost: string; item_id: number | null; item_label: string | null;
  website_url: string; notes: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const blankDevForm = (): DevForm => ({
  title: "", category: "uniform", school_id: null, party_id: null, party_label: null,
  owner_user_id: null, target_date: addDaysIso(todayIso(), 14) ?? "", sample_cost: "",
  item_id: null, item_label: null, website_url: "", notes: "",
});

// eslint-disable-next-line react-refresh/only-export-components
export const devToForm = (d: DevItem): DevForm => ({
  id: d.id, version: d.version, title: d.title, category: d.category, school_id: d.school_id,
  party_id: d.party_id, party_label: d.party_name, owner_user_id: d.owner_user_id,
  target_date: d.target_date ?? "", sample_cost: d.sample_cost !== null ? String(d.sample_cost) : "",
  item_id: d.item_id, item_label: d.item_name ? `${d.item_sku} · ${d.item_name}` : null,
  website_url: d.website_url ?? "", notes: d.notes ?? "",
});

export function DevFormDialog({ form, setForm, onSaved }: { form: DevForm; setForm: (f: DevForm | null) => void; onSaved: (id?: number) => void }) {
  const owners = useFetch<Owner[]>("/product-dev/owners");
  const set = <K extends keyof DevForm>(k: K, v: DevForm[K]) => setForm({ ...form, [k]: v });

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? "Edit item" : "New product development item"} size="lg" submitLabel="Save"
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          title: form.title, category: form.category, school_id: form.school_id,
          party_id: form.party_id, owner_user_id: form.owner_user_id,
          target_date: form.target_date || null, sample_cost: form.sample_cost ? Number(form.sample_cost) : null,
          item_id: form.item_id, website_url: form.website_url.trim() || null,
          notes: form.notes.trim() || null, version: form.version,
        };
        const r = form.id
          ? await api.put<DevItemV2>(`/product-dev/${form.id}`, body)
          : await api.post<DevItemV2>("/product-dev", body, { idempotencyKey });
        onSaved((r.data as { id?: number } | null)?.id ?? form.id);
        return r;
      }}>
      <FieldGroup title="The product idea" cols={2}>
        <Field label="Title" required className="sm:col-span-2">
          <Input autoFocus value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Teal scrub set for Karur Medical College" />
        </Field>
        <Field label="Category" className="sm:col-span-2">
          <ChoiceChips value={form.category} onChange={(v) => set("category", v as string)}
            options={DEV_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))} />
        </Field>
        <Field label="School">
          <SchoolSelect value={form.school_id} onChange={(v) => set("school_id", v)} />
        </Field>
        <Field label="Contact">
          <PartyPicker value={form.party_id} selectedLabel={form.party_label}
            onChange={(p) => setForm({ ...form, party_id: p?.id ?? null, party_label: p?.name ?? null })} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Sample and date" cols={2}>
        <Field label="Target date">
          <DateInput value={form.target_date} presets={["today", "+7", "+30"]} onChange={(v) => set("target_date", v)} />
        </Field>
        <Field label="Sample cost">
          <MoneyInput value={form.sample_cost} onChange={(v) => set("sample_cost", v)} placeholder="850" />
        </Field>
        <Field label="Owner">
          <NativeSelect value={form.owner_user_id ?? ""} onChange={(v) => set("owner_user_id", v ? Number(v) : null)}
            placeholder="Assign to me" options={(owners.data ?? []).map((o) => ({ value: o.user_id, label: o.name }))} />
        </Field>
      </FieldGroup>

      <FieldGroup title="More details" cols={2} collapsible summary={[form.item_label, form.website_url, form.notes && "has notes"].filter(Boolean).join(" · ") || "Catalogue item, website link, notes"}>
        <Field label="Catalogue item" className="sm:col-span-2">
          <ItemPicker value={form.item_id} selectedLabel={form.item_label}
            onChange={(i) => setForm({ ...form, item_id: i?.id ?? null, item_label: i ? `${i.sku} · ${i.name}` : null })} />
        </Field>
        <Field label="Website link" className="sm:col-span-2">
          <Input value={form.website_url} onChange={(e) => set("website_url", e.target.value)} placeholder="https://rvclothing.example/product" />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Fabric details, pattern changes, customer remarks" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

export function StageMoveDialog({
  item, initialStage, onClose, onSaved,
}: {
  item: DevItem;
  initialStage: DevStage;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [stage, setStage] = useState<DevStage>(initialStage);
  const [note, setNote] = useState("");
  const [itemId, setItemId] = useState<number | null>(item.item_id);
  const [itemLabel, setItemLabel] = useState<string | null>(item.item_name ? `${item.item_sku} · ${item.item_name}` : null);

  const needsCatalogue = (stage === "catalogued" || stage === "in_production") && !itemId;

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title={`Move ${item.dev_no} — ${item.title}`}
      description="Every stage move is recorded in the item's history."
      size="sm" submitLabel={`Move to ${statusLabel(stage)}`}
      destructive={stage === "dropped"}
      disabled={needsCatalogue}
      onSubmit={async () => {
        const r = await api.post(`/product-dev/${item.id}/stage`, {
          stage,
          note: note.trim() || null,
          item_id: stage === "catalogued" || stage === "in_production" ? itemId : undefined,
        });
        onSaved();
        return r;
      }}>
      <Field label="Move to stage">
        <ChoiceChips value={stage} onChange={(v) => setStage(v as DevStage)}
          options={DEV_STAGES.map((s) => ({ value: s, label: statusLabel(s) }))} />
      </Field>
      {(stage === "catalogued" || stage === "in_production") && (
        <Field label="Catalogue item" required hint="Choose the item, or make it first under Inventory → Items">
          <ItemPicker value={itemId} selectedLabel={itemLabel}
            onChange={(i) => { setItemId(i?.id ?? null); setItemLabel(i ? `${i.sku} · ${i.name}` : null); }} />
        </Field>
      )}
      <Field label={stage === "dropped" ? "Why is it being dropped?" : "Note"} required={stage === "dropped"}>
        <Textarea autoFocus rows={3} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={stage === "dropped" ? "e.g. Cost too high / school chose another pattern" : "e.g. Principal approved sample / added to website"} />
      </Field>
    </FormDialog>
  );
}
