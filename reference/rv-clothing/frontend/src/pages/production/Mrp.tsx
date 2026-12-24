import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { AlertTriangle, Bookmark, ClipboardList, Factory, Play, Scissors, Shirt, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Panel } from "@/components/erp/Panel";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PagedRecordCombobox, SchoolSelect } from "@/components/erp/Pickers";
import { ListCards } from "@/components/raymond/ListCards";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, SegmentedControl } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { usePhone } from "@/hooks/usePhone";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, formatQty, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";

interface MrpMakeRow {
  production_plans?: { id: number; plan_no: string; qty?: number }[];
  mrp_to_make?: number;
  variant_id: number;
  item_id: number;
  item_name: string;
  size: string | null;
  label: string;
  uom: string;
  demand_orders: number;
  demand_agreements: number;
  demand_reorder: number;
  demand: number;
  free_stock: number;
  in_jobcards: number;
  to_make: number;
  schools: string[];
  pattern_id?: number | null;
  pattern_ids?: number[];
  default_unit_location_id?: number | null;
  default_job_rate?: number | null;
  release_allocations?: { school_id: number | null; pattern_id: number | null; fabric_variant_id: number | null; qty: number; metres: number; fabrics?: { fabric_variant_id: number; metres: number }[] }[];
  metres: number;
  fabric_variant_id: number | null;
  fabric_label: string | null;
  no_standard: boolean;
}

/** A smaller grey line under a cell's main figure: "At units 12 m". */
function Sub({ label, children }: { label?: string; children: ReactNode }) {
  return <div className="text-xs font-normal text-muted-foreground">{label && `${label} `}<span>{children}</span></div>;
}

const SOURCE_TEXT: Record<string, string> = { orders: "Sales orders", agreements: "School agreements", reorder: "Low stock" };
/** "orders,agreements" as the API keeps it, in words. */
const sourceText = (sources: string) => sources.split(",").map((x) => SOURCE_TEXT[x.trim()] ?? x.trim()).join(", ");

/** What the plan could not work out: always in sight, since the figures below are short without it. */
function PlanWarnings({ items }: { items: string[] }) {
  return (
    <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <ul className="space-y-0.5">{items.map((w) => <li key={w}>{w}</li>)}</ul>
    </div>
  );
}

type PlanColumn<T> = { label: string; align?: "left" | "right"; render: (row: T) => ReactNode };

/** The planner's tables: a table on a wide screen, one card per row on a phone. */
function PlanTable<T extends { id?: number; variant_id: number }>({ rows, columns, empty }: { rows: T[]; columns: PlanColumn<T>[]; empty: string }) {
  const phone = usePhone();
  if (!phone || !rows.length) return <MiniTable rows={rows} columns={columns} empty={empty} />;
  return (
    <div className="overflow-hidden rounded-lg border">
      <ListCards rows={rows} columns={columns.map((c, i) => ({ ...c, key: String(i) }))} showMinor initialLoading={false} loading={false} empty={empty} open={() => null} />
    </div>
  );
}

function mrpToMake(row: MrpMakeRow) {
  return row.mrp_to_make ?? (row.production_plans?.length ? 0 : row.to_make);
}

interface MrpLocationStock {
  location_id: number;
  location_name: string;
  location_type: string;
  free: number;
  preparation: number;
  held: number;
  committed: number;
}

interface MrpMaterialRow {
  committed_wip?: number;
  unissued_committed?: number;
  held_for_plans?: number;
  variant_id: number;
  kind: "fabric" | "trim";
  label: string;
  uom: string;
  needed: number;
  at_warehouse: number;
  at_units: number;
  available: number;
  preparation?: number;
  on_order: number;
  approved_requisitions?: number;
  submitted_requisitions?: number;
  draft_pos?: number;
  pipeline?: number;
  short_at_warehouse?: number;
  by_location?: MrpLocationStock[];
  next_expected: string | null;
  short: number;
}

interface MrpUnitInfo {
  id: number;
  name: string;
  party_id: number | null;
  work_type: "in_house" | "job_work";
}

interface MrpResult {
  params: { sources: string[]; until: string | null; school_id: number | null; agreement_id: number | null; sales_order_id?: number | null };
  make: MrpMakeRow[];
  materials: MrpMaterialRow[];
  warnings: string[];
  units?: MrpUnitInfo[];
  totals: { demand_pcs: number; to_make_pcs: number; material_lines: number; short_lines: number };
}

interface MrpRunRow {
  id: number;
  run_no: string;
  sources: string;
  until_date: string | null;
  school_id: number | null;
  school_name: string | null;
  to_make_pcs: number;
  short_lines: number;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
}

interface MrpRunDetail extends MrpRunRow {
  result: MrpResult;
  inputs_changed?: boolean;
}

interface OrderOption { id: number; so_no: string; customer_name: string; school_name: string | null; required_date: string }

export default function Mrp() {
  const { can } = useAuth();
  const canMakeWo = can("production.manage");
  const canReq = can(["purchase.requisition", "purchase.manage"]);
  const navigate = useNavigate();
  const location = useLocation();
  const loaded = (location.state as { mrpRun?: MrpRunDetail } | null)?.mrpRun;
  useOpenRedirect((id) => `/production/mrp/${id}`);

  const [params, setParams] = useSearchParams();
  const [savedOrderId, setSavedOrderId] = useState(loaded?.result.params.sales_order_id ?? null);
  const orderId = params.has("sales_order_id") ? Number(params.get("sales_order_id")) || null : savedOrderId;
  const choosingOrder = params.get("choose_order") === "1" && !orderId;
  const orderOptions = useFetch<OrderOption[]>(orderId ? "/mrp/orders" : null, { id: orderId ?? undefined });
  const [tab, setTab] = useState<"planner" | "runs">(params.get("tab") === "runs" ? "runs" : "planner");
  const initialSources = loaded?.result.params.sources ?? params.get("sources")?.split(",") ?? ["orders", "agreements"];
  const [srcOrders, setSrcOrders] = useState(initialSources.includes("orders"));
  const [srcAgreements, setSrcAgreements] = useState(initialSources.includes("agreements"));
  const [srcReorder, setSrcReorder] = useState(initialSources.includes("reorder"));
  const [untilDate, setUntilDate] = useState(loaded?.result.params.until ?? (params.has("choose_order") || orderId ? "" : addDaysIso(todayIso(), 30) ?? ""));
  const [schoolFilter, setSchoolFilter] = useScopedFilter("school_id");
  const schoolId = Number(schoolFilter) || null;

  const [running, setRunning] = useState(false);
  const runSeq = useRef(0);
  const [result, setResult] = useState<MrpResult | null>(loaded?.result ?? null);
  const [pickedMake, setPickedMake] = useState<Record<number, boolean>>(() => Object.fromEntries((loaded?.result.make ?? []).filter((m) => m.to_make > 0).map((m) => [m.variant_id, true])));
  const [pickedMat, setPickedMat] = useState<Record<number, boolean>>(() => Object.fromEntries((loaded?.result.materials ?? []).filter((m) => m.short > 0).map((m) => [m.variant_id, true])));

  const [saveOpen, setSaveOpen] = useState(false);
  const [woDialogOpen, setWoDialogOpen] = useState(false);
  const [reqDialogOpen, setReqDialogOpen] = useState(false);
  const [createdWos, setCreatedWos] = useState<{ id: number; wo_no: string }[]>([]);

  const runsList = useServerList<MrpRunRow>(listFetcher("/mrp/runs"), {
    defaultSort: "created",
    defaultDir: "desc",
  });


  const activeSources = useMemo(() => {
    if (orderId) return ["orders"];
    const out: string[] = [];
    if (srcOrders) out.push("orders");
    if (srcAgreements) out.push("agreements");
    if (srcReorder) out.push("reorder");
    return out;
  }, [srcOrders, srcAgreements, srcReorder, orderId]);

  const runMrp = useCallback(async () => {
    if (choosingOrder) { setResult(null); return; }
    if (!activeSources.length) {
      toast.error("Pick at least one demand source");
      return;
    }
    setRunning(true);
    const mine = ++runSeq.current;
    try {
      const r = await api.get<MrpResult>("/mrp/run", {
        sources: activeSources.join(","),
        until: untilDate || undefined,
        school_id: orderId ? undefined : schoolId ?? undefined,
        sales_order_id: orderId ?? undefined,
      });
      const data = r.data ?? null;
      if (mine !== runSeq.current) return;
      setResult(data);
      if (data) {
        setPickedMake(Object.fromEntries(data.make.filter((m) => m.to_make > 0).map((m) => [m.variant_id, true])));
        setPickedMat(Object.fromEntries(data.materials.filter((m) => m.short > 0).map((m) => [m.variant_id, true])));
      }
    } catch (e) {
      if (mine === runSeq.current) toast.error(errorMessage(e));
    } finally {
      if (mine === runSeq.current) setRunning(false);
    }
  }, [activeSources, untilDate, schoolId, orderId, choosingOrder]);

  useEffect(() => {
    if (!loaded || orderId !== (loaded.result.params.sales_order_id ?? null)) void runMrp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, orderId, choosingOrder]);

  const selectedMakeRows = useMemo(
    () => (result?.make ?? []).filter((r) => mrpToMake(r) > 0 && pickedMake[r.variant_id]),
    [result, pickedMake],
  );
  const selectedMatRows = useMemo(
    () => (result?.materials ?? []).filter((r) => r.short > 0 && pickedMat[r.variant_id]),
    [result, pickedMat],
  );

  const runColumns: Column<MrpRunRow>[] = [
    {
      key: "run_no",
      label: "Saved plan",
      sortKey: "created",
      render: (r) => <div data-list-cell=""><p><strong>{r.run_no}</strong><small>{formatDateTime(r.created_at)} · {r.created_by_name ?? "—"}</small></p></div>,
    },
    { key: "sources", label: "Planned for", render: (r) => <>{sourceText(r.sources)}<Sub>{r.school_name ?? "All schools"}</Sub></> },
    { key: "until", label: "Needed until", sortKey: "until", render: (r) => (r.until_date ? formatDate(r.until_date) : "All dates") },
    { key: "pieces", label: "Pieces to make", align: "right", render: (r) => <strong>{formatQty(r.to_make_pcs)}</strong> },
    { key: "short", label: "Materials short", align: "right", render: (r) => <span className={r.short_lines > 0 ? "font-semibold text-destructive" : undefined}>{r.short_lines}</span> },
    { key: "notes", minor: true, label: "Notes", render: (r) => r.notes ?? "—" },
  ];

  return (
    <Screen
      code="PR-05"
      title="Material Planning"
      subtitle="What to make and what to buy for the orders in hand"
      description="Takes open orders, school agreements and low stock, less the finished stock, the open work cards and the purchase orders. What is left is to make and to buy."
      actions={
        tab === "planner" && (
          <>
            <Button variant="outline" disabled={!result} onClick={() => setSaveOpen(true)}>
              <Bookmark className="h-4 w-4" /> Save this plan
            </Button>
            <Button disabled={running || !activeSources.length || choosingOrder} onClick={() => void runMrp()}>
              <Play className="h-4 w-4" /> {running ? "Calculating…" : "Run plan"}
            </Button>
          </>
        )
      }
    >
      <ListTabs
        ariaLabel="Material planning"
        value={tab}
        onValueChange={(v) => setTab(v as "planner" | "runs")}
        tabs={[
          { value: "planner", label: "Plan now" },
          { value: "runs", label: "Saved plans", count: runsList.pagination?.total },
        ]}
      />

      {tab === "planner" ? (
        <div className="space-y-5 ">
          {choosingOrder && <p role="status" className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">Choose the order that is short. Its remaining sizes will fill the plan.</p>}
          <Panel title="Plan for" icon={ClipboardList} action={orderId ? <span className="text-xs text-muted-foreground">Work cards made here stay linked to <Link className="font-medium text-primary hover:underline" to={`/sales/orders/${orderId}`}>{orderOptions.data?.[0]?.so_no ?? `order #${orderId}`}</Link></span> : undefined}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Order that is short">
                <PagedRecordCombobox<OrderOption> path="/mrp/orders" params={{ school_id: schoolId ?? undefined }} value={orderId ? String(orderId) : ""}
                  selectedOption={orderOptions.data?.[0] ? { value: String(orderId), label: orderOptions.data[0].so_no } : undefined}
                  toOption={(o) => ({ value: String(o.id), label: o.so_no, detail: `${o.customer_name}${o.school_name ? ` · ${o.school_name}` : ""} · ${formatDate(o.required_date)}` })}
                  placeholder="Choose an order…" emptyOption={{ value: "", label: "All open orders" }} onChange={(v) => { const next = new URLSearchParams(params); if (v) next.set("sales_order_id", v); else next.delete("sales_order_id"); next.delete("choose_order"); setSavedOrderId(null); setResult(null); setParams(next); }} />
              </Field>
              <Field label="School">
                <SchoolSelect value={schoolId} onChange={(id) => setSchoolFilter(id ? String(id) : "")} placeholder="All schools" create={false} />
              </Field>
              <Field label="Take in">
                <ChoiceChips
                  multiple
                  value={activeSources}
                  onChange={(v) => {
                    const picked = new Set(v as string[]);
                    setSrcOrders(picked.has("orders"));
                    setSrcAgreements(picked.has("agreements"));
                    setSrcReorder(picked.has("reorder"));
                  }}
                  options={[
                    { value: "orders", label: "Sales orders" },
                    { value: "agreements", label: "School agreements" },
                    { value: "reorder", label: "Low stock" },
                  ]}
                />
              </Field>
              <Field label="Needed until">
                <DateInput value={untilDate} onChange={setUntilDate} presets={["+7", "+15", "+30"]} />
              </Field>
            </div>
          </Panel>

          {result && (
            <>
              <FigureRow items={[
                { label: "Pieces wanted", value: formatQty(result.totals.demand_pcs) },
                { label: "Pieces to make", value: formatQty(result.totals.to_make_pcs) },
                { label: "Materials needed", value: formatQty(result.totals.material_lines) },
                { label: "Materials short", value: result.totals.short_lines > 0 ? result.totals.short_lines : "None", tone: result.totals.short_lines > 0 ? "warn" : "good" },
              ]} />

              {result.warnings.length > 0 && <PlanWarnings items={result.warnings} />}

              {createdWos.length > 0 && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-4 py-2.5 text-sm text-foreground">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">Created work cards:</span>
                    {createdWos.map((w) => (
                      <Link key={w.id} className="font-semibold text-primary hover:underline" to={`/production/work-orders/${w.id}`}>
                        {w.wo_no}
                      </Link>
                    ))}
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setCreatedWos([])}>Dismiss</Button>
                </div>
              )}

              <Panel title="1. Pieces to make" icon={Shirt} subtitle="Wanted, less finished stock and pieces on open work cards" action={
                  canMakeWo && (
                    <Button
                      size="sm"
                      disabled={selectedMakeRows.length === 0}
                      onClick={() => setWoDialogOpen(true)}
                    >
                      <Factory className="h-4 w-4" /> Create work cards ({selectedMakeRows.length})
                    </Button>
                  )
              }>
                <PlanTable
                  rows={result.make}
                  empty="No garments need to be made for the selected sources."
                  columns={[
                    {
                      label: "",
                      render: (r) =>
                        mrpToMake(r) > 0 ? (
                          <Checkbox
                            aria-label={`Pick ${r.label}`}
                            checked={Boolean(pickedMake[r.variant_id])}
                            onCheckedChange={(v) => setPickedMake({ ...pickedMake, [r.variant_id]: Boolean(v) })}
                          />
                        ) : null,
                    },
                    {
                      label: "Garment and size",
                      render: (r) => (
                        <div className="whitespace-normal">
                          <strong>{r.label}</strong>
                          {r.schools.length > 0 && <Sub>{r.schools.join(", ")}</Sub>}
                          {(r.production_plans ?? []).map((p) => <Sub key={p.id} label="School Job Card"><Link className="text-primary hover:underline" to={`/production/plans/${p.id}`}>{p.plan_no} — {p.qty == null ? "release here" : `${formatQty(p.qty)} pcs`}</Link></Sub>)}
                        </div>
                      ),
                    },
                    {
                      label: "Wanted",
                      align: "right",
                      render: (r) => (
                        <div>
                          {formatQty(r.demand)}
                          {r.demand_orders ? <Sub label="Orders">{formatQty(r.demand_orders)}</Sub> : null}
                          {r.demand_agreements ? <Sub label="Agreements">{formatQty(r.demand_agreements)}</Sub> : null}
                          {r.demand_reorder ? <Sub label="Reorder">{formatQty(r.demand_reorder)}</Sub> : null}
                        </div>
                      ),
                    },
                    { label: "Free stock", align: "right", render: (r) => formatQty(r.free_stock) },
                    { label: "On work cards", align: "right", render: (r) => formatQty(r.in_jobcards) },
                    {
                      label: "To make",
                      align: "right",
                      render: (r) =>
                        r.to_make > 0 ? (
                          <div><strong className="text-warning">{formatQty(r.to_make)} pcs</strong>{r.production_plans?.length && r.mrp_to_make != null ? <Sub>{r.mrp_to_make > 0 ? `${formatQty(r.mrp_to_make)} pcs from here` : "from its job cards"}</Sub> : null}</div>
                        ) : (
                          <span className="text-success">Covered</span>
                        ),
                    },
                  ]}
                />
              </Panel>

              <Panel title="2. Material needed" icon={Scissors} subtitle="School job cards buy their own material: open them from the list above" action={
                  canReq && (
                    <Button
                      size="sm"
                      disabled={selectedMatRows.length === 0}
                      onClick={() => setReqDialogOpen(true)}
                    >
                      <ShoppingCart className="h-4 w-4" /> Raise requisition ({selectedMatRows.length})
                    </Button>
                  )
              }>
                <PlanTable
                  rows={result.materials}
                  empty="No fabric or trims needed."
                  columns={[
                    {
                      label: "",
                      render: (r) =>
                        r.short > 0 ? (
                          <Checkbox
                            aria-label={`Pick ${r.label}`}
                            checked={Boolean(pickedMat[r.variant_id])}
                            onCheckedChange={(v) => setPickedMat({ ...pickedMat, [r.variant_id]: Boolean(v) })}
                          />
                        ) : null,
                    },
                    {
                      label: "Material",
                      render: (r) => (
                        <div className="whitespace-normal">
                          <strong>{r.label}</strong> <StatusBadge value={r.kind} />
                        </div>
                      ),
                    },
                    { label: "Required", align: "right", render: (r) => qty(r.needed, r.uom) },
                    {
                      label: "At warehouse",
                      align: "right",
                      render: (r) => (
                        <div>
                          {qty(r.at_warehouse ?? r.available, r.uom)}
                          <Sub label="At units">{qty(r.at_units ?? 0, r.uom)}</Sub>
                          {(r.preparation ?? 0) > 0 && <Sub label="Preparation">{qty(r.preparation ?? 0, r.uom)}</Sub>}
                        </div>
                      ),
                    },
                    {
                      label: "Kept for work cards",
                      align: "right",
                      render: (r) => (
                        <div>
                          {qty(r.committed_wip ?? 0, r.uom)}
                          {(r.unissued_committed ?? 0) > 0 && <Sub>{`+ ${qty(r.unissued_committed ?? 0, r.uom)} not given yet`}</Sub>}
                          {(r.held_for_plans ?? 0) > 0 && <Sub label="Held for school cards">{qty(r.held_for_plans ?? 0, r.uom)}</Sub>}
                        </div>
                      ),
                    },
                    {
                      label: "On order",
                      align: "right",
                      render: (r) => (
                        <div>
                          {qty(r.on_order, r.uom)}
                          {r.next_expected && <Sub label="Expected">{formatDate(r.next_expected)}</Sub>}
                          {(r.approved_requisitions ?? 0) > 0 && <Sub label="Approved requisitions">{qty(r.approved_requisitions ?? 0, r.uom)}</Sub>}
                          {(r.pipeline ?? 0) > 0 && <Sub label="Not yet approved">{qty(r.pipeline ?? 0, r.uom)}</Sub>}
                        </div>
                      ),
                    },
                    {
                      label: "Short",
                      align: "right",
                      render: (r) =>
                        r.short > 0 ? (
                          <strong className="text-destructive">{qty(r.short, r.uom)}</strong>
                        ) : (
                          <span className="text-success">Covered</span>
                        ),
                    },
                  ]}
                />
              </Panel>
            </>
          )}
        </div>
      ) : (
        <ListShell
          list={runsList}
          columns={runColumns}
          itemLabel="saved plans"
          empty="No saved plans"
          rowHref={(r) => `/production/mrp/${r.id}`}
        />
      )}



      {saveOpen && (
        <FormDialog size="sm"
          open
          onOpenChange={(v) => !v && setSaveOpen(false)}
          title="Save this plan"
          submitLabel="Save plan"
          onSubmit={async ({ idempotencyKey }) => {
            const notesEl = document.getElementById("mrp-save-notes") as HTMLTextAreaElement | null;
            const res = await api.post(
              "/mrp/runs",
              {
                sources: activeSources,
                until: untilDate || null,
                school_id: schoolId,
                sales_order_id: orderId,
                notes: notesEl?.value || null,
              },
              { idempotencyKey },
            );
            runsList.reload();
            return res;
          }}
        >
          <Field label="Notes (optional)">
            <Textarea id="mrp-save-notes" rows={2} placeholder="e.g. Pre-reopening uniform plan" />
          </Field>
        </FormDialog>
      )}

      {woDialogOpen && (
        <CreateJobCardsFromMrpDialog
          rows={selectedMakeRows}
          materials={result?.materials ?? []}
          units={result?.units ?? []}
          planningParams={result?.params ?? { sources: activeSources, until: untilDate || null, school_id: schoolId, agreement_id: null, sales_order_id: orderId }}
          onClose={() => setWoDialogOpen(false)}
          onCreated={(wos) => {
            setWoDialogOpen(false);
            setCreatedWos(wos);
            void runMrp();
          }}
        />
      )}

      {reqDialogOpen && (
        <CreateRequisitionFromMrpDialog
          rows={selectedMatRows}
          neededBy={untilDate}
          onClose={() => setReqDialogOpen(false)}
          onCreated={() => {
            setReqDialogOpen(false);
          }}
        />
      )}
    </Screen>
  );
}

export function MrpRunDrawer({ id, onClose, onLoad }: { id: number | null; onClose: () => void; onLoad: (run: MrpRunDetail) => void }) {
  const runRec = useRecord<MrpRunDetail>("/mrp/runs", id);
  const run = runRec.data;
  return (
      <RecordDrawer
        open={id !== null}
        onOpenChange={(v) => !v && onClose()}
        loading={runRec.loading}
        error={runRec.error}
        wide
        title={run ? run.run_no : "Saved plan"}
        eyebrow={run ? `Saved ${formatDateTime(run.created_at)} by ${run.created_by_name ?? "—"}` : undefined}
        subtitle={run ? `${sourceText(run.sources)} · ${run.school_name ?? "all schools"} · ${run.until_date ? `until ${formatDate(run.until_date)}` : "all dates"}` : undefined}
        figures={run ? [
          { label: "Pieces wanted", icon: ClipboardList, value: formatQty(run.result.totals?.demand_pcs ?? 0) },
          { label: "Pieces to make", icon: Shirt, value: qty(run.to_make_pcs, "pc") },
          { label: "Materials needed", icon: Scissors, value: formatQty(run.result.totals?.material_lines ?? run.result.materials.length) },
          { label: "Materials short", icon: ShoppingCart, value: formatQty(run.short_lines), tone: run.short_lines > 0 ? "warn" : undefined },
        ] : undefined}
        actions={
          runRec.data && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onLoad(runRec.data!);
              }}
            >
              Load into planner
            </Button>
          )
        }
      >
        {runRec.data && (
          <>
            {run!.inputs_changed && <PlanWarnings items={["Stock or orders have changed since. Load it and run the plan again for today's figures."]} />}
            {run!.result.warnings.length > 0 && <PlanWarnings items={run!.result.warnings} />}
            {run!.notes && <Panel title="Notes"><p className="whitespace-pre-line text-sm">{run!.notes}</p></Panel>}
            <DrawerSection title="Pieces to make">
              <MiniTable
                rows={runRec.data.result.make}
                columns={[
                  { label: "Garment and size", render: (r) => r.label },
                  { label: "Wanted", align: "right", render: (r) => formatQty(r.demand) },
                  { label: "Free stock", align: "right", render: (r) => formatQty(r.free_stock) },
                  { label: "On work cards", align: "right", render: (r) => formatQty(r.in_jobcards) },
                  { label: "To make", align: "right", render: (r) => <strong>{formatQty(r.to_make)}</strong> },
                ]}
              />
            </DrawerSection>
            <DrawerSection title="Materials">
              <MiniTable
                rows={runRec.data.result.materials}
                columns={[
                  { label: "Material", render: (r) => <>{r.label}<Sub>{r.kind === "fabric" ? "Fabric" : "Trim"}</Sub></> },
                  { label: "Required", align: "right", render: (r) => qty(r.needed, r.uom) },
                  { label: "At warehouse", align: "right", render: (r) => <>{qty(r.at_warehouse ?? r.available, r.uom)}<Sub label="At units">{qty(r.at_units ?? 0, r.uom)}</Sub></> },
                  { label: "On order", align: "right", render: (r) => <>{qty(r.on_order, r.uom)}{(r.approved_requisitions ?? 0) > 0 && <Sub label="Approved requisitions">{qty(r.approved_requisitions ?? 0, r.uom)}</Sub>}{(r.pipeline ?? 0) > 0 && <Sub label="Not yet approved">{qty(r.pipeline ?? 0, r.uom)}</Sub>}</> },
                  { label: "Short", align: "right", render: (r) => <strong>{qty(r.short, r.uom)}</strong> },
                ]}
              />
            </DrawerSection>
          </>
        )}
      </RecordDrawer>
  );
}

function CreateJobCardsFromMrpDialog({
  rows,
  materials,
  units,
  planningParams,
  onClose,
  onCreated,
}: {
  rows: MrpMakeRow[];
  materials: MrpMaterialRow[];
  units: MrpUnitInfo[];
  planningParams: MrpResult["params"];
  onClose: () => void;
  onCreated: (workOrders: { id: number; wo_no: string }[]) => void;
}) {
  const [srcLocId, setSrcLocId] = useState<number | null>(null);
  const [rcptLocId, setRcptLocId] = useState<number | null>(null);
  const [startDate, setStartDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState(addDaysIso(todayIso(), 14) ?? todayIso());

  const groups = useMemo(() => {
    const map = new Map<
      number,
      {
        item_id: number;
        name: string;
        default_unit_location_id: number | null;
        default_job_rate: number | null;
        lines: { variant_id: number; size: string | null; max_qty: number }[];
      }
    >();
    for (const r of rows) {
      const cur = map.get(r.item_id) ?? {
        item_id: r.item_id,
        name: r.item_name,
        default_unit_location_id: r.default_unit_location_id ?? null,
        default_job_rate: r.default_job_rate ?? null,
        lines: [],
      };
      cur.lines.push({
        variant_id: r.variant_id,
        size: r.size,
        max_qty: Math.ceil(mrpToMake(r)),
      });
      if (cur.default_unit_location_id == null && r.default_unit_location_id != null) {
        cur.default_unit_location_id = r.default_unit_location_id;
      }
      if (cur.default_job_rate == null && r.default_job_rate != null) {
        cur.default_job_rate = r.default_job_rate;
      }
      map.set(r.item_id, cur);
    }
    return [...map.values()];
  }, [rows]);

  const [unitByItem, setUnitByItem] = useState<Record<number, number | null>>(() =>
    Object.fromEntries(groups.map((g) => [g.item_id, g.default_unit_location_id])),
  );
  const [jobRateByItem, setJobRateByItem] = useState<Record<number, string>>(() =>
    Object.fromEntries(groups.map((g) => [g.item_id, g.default_job_rate != null ? String(g.default_job_rate) : ""])),
  );
  const [qtyByVariant, setQtyByVariant] = useState<Record<number, string>>(() =>
    Object.fromEntries(rows.map((r) => [r.variant_id, String(Math.ceil(mrpToMake(r)))])),
  );

  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const activeGroups = groups.filter((g) => g.lines.some((l) => Number(qtyByVariant[l.variant_id] || 0) > 0));
  const activeLines = rows
    .map((r) => ({ variant_id: r.variant_id, qty: Number(qtyByVariant[r.variant_id] || 0) }))
    .filter((l) => l.qty > 0);
  const allUnitsChosen = activeGroups.length > 0 && activeGroups.every((g) => Boolean(unitByItem[g.item_id]));

  const sourceWarnings = useMemo(() => {
    if (!srcLocId) return [];
    const warns: string[] = [];
    const needByFabric = new Map<number, { label: string; need: number }>();
    for (const row of rows) {
      const selected = Number(qtyByVariant[row.variant_id]) || 0;
      const releaseQty = mrpToMake(row);
      if (selected <= 0 || releaseQty <= 0) continue;
      const allocations = row.release_allocations ?? [{ fabric_variant_id: row.fabric_variant_id, metres: row.metres }];
      const fabrics = allocations.flatMap((a) =>
        a.fabrics?.length ? a.fabrics : [{ fabric_variant_id: a.fabric_variant_id, metres: a.metres }],
      );
      for (const fabric of fabrics) {
        if (!fabric.fabric_variant_id || fabric.metres <= 0) continue;
        const cur = needByFabric.get(fabric.fabric_variant_id) ?? {
          label: materials.find((material) => material.variant_id === fabric.fabric_variant_id)?.label ?? row.fabric_label ?? `Fabric #${fabric.fabric_variant_id}`,
          need: 0,
        };
        cur.need += fabric.metres * selected / releaseQty;
        needByFabric.set(fabric.fabric_variant_id, cur);
      }
    }
    for (const [vid, info] of needByFabric) {
      const mat = materials.find((m) => m.variant_id === vid);
      if (!mat?.by_location?.length) continue;
      const atSrc = mat.by_location.find((b) => b.location_id === srcLocId);
      const freeAtSrc = atSrc?.free ?? 0;
      if (info.need > freeAtSrc + 0.001) {
        const elsewhere = mat.by_location
          .filter((b) => b.location_id !== srcLocId && b.free > 0)
          .map((b) => `${b.location_name}: ${qty(b.free, mat.uom)}`)
          .join(", ");
        warns.push(
          `${info.label}: need ${qty(info.need, mat.uom)}, only ${qty(freeAtSrc, mat.uom)} free at chosen source.${elsewhere ? ` Free elsewhere (${elsewhere}).` : ""}`,
        );
      }
    }
    return warns;
  }, [srcLocId, rows, qtyByVariant, materials]);

  const cardCount = activeGroups.length;
  const singleGroup = groups.length === 1 ? groups[0] : null;
  const singleUnitId = singleGroup ? (unitByItem[singleGroup.item_id] ?? null) : null;
  const singleInHouse = singleUnitId ? unitMap.get(singleUnitId)?.work_type === "in_house" : false;

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={`Create ${cardCount || groups.length} work card${(cardCount || groups.length) === 1 ? "" : "s"} from this plan`}
      confirmSubmit={{
        title: `Create ${cardCount} work card${cardCount === 1 ? "" : "s"}?`,
        body: "The selected material-plan groups will become released work cards with material reservations.",
        confirmLabel: `Create ${cardCount} work card${cardCount === 1 ? "" : "s"}`,
      }}
      submitLabel={`Create ${cardCount} work card${cardCount === 1 ? "" : "s"}`}
      size="xl"
      disabled={!allUnitsChosen || !srcLocId || !rcptLocId || !dueDate || activeLines.length === 0}
      description="The server rechecks demand and reserves fabric and trims together. Receive shortages first, or release fewer sizes. School-controlled quota is released from its School Job Card."
      onSubmit={async ({ idempotencyKey }) => {
        const unitMapPayload: Record<string, number> = {};
        const rateMapPayload: Record<string, number> = {};
        for (const g of activeGroups) {
          const uid = unitByItem[g.item_id];
          if (uid) {
            unitMapPayload[String(g.item_id)] = uid;
            const inHouse = unitMap.get(uid)?.work_type === "in_house";
            const rawRate = jobRateByItem[g.item_id];
            if (!inHouse && rawRate !== undefined && rawRate !== "") {
              rateMapPayload[String(g.item_id)] = Number(rawRate);
            }
          }
        }
        const primaryUnit = activeGroups.map((g) => unitByItem[g.item_id]).find((u): u is number => Boolean(u)) ?? null;
        const r = await api.post<{ work_orders?: { id: number; wo_no: string }[] }>(
          "/mrp/work-orders",
          {
            ...planningParams,
            unit_location_id: primaryUnit,
            unit_by_item: unitMapPayload,
            ...(Object.keys(rateMapPayload).length > 0 ? { job_rate_by_item: rateMapPayload } : {}),
            source_location_id: srcLocId,
            receipt_location_id: rcptLocId,
            start_date: startDate,
            expected_return_date: dueDate,
            lines: activeLines,
          },
          { idempotencyKey },
        );
        onCreated(r.data?.work_orders ?? []);
        return r;
      }}
    >
      <FieldGroup cols={singleGroup ? 3 : 2}>
        {singleGroup && (
          <Field label="Unit" required>
            <LocationSelect
              types={["unit"]}
              value={unitByItem[singleGroup.item_id] ?? null}
              onChange={(v) => setUnitByItem({ ...unitByItem, [singleGroup.item_id]: v })}
            />
          </Field>
        )}
        <Field label="Issue material from" required>
          <LocationSelect types={["warehouse", "unit"]} value={srcLocId} onChange={setSrcLocId} />
        </Field>
        <Field label="Finished pieces go to" required>
          <LocationSelect types={["warehouse", "shop"]} value={rcptLocId} onChange={setRcptLocId} />
        </Field>
      </FieldGroup>
      <FieldGroup cols={singleGroup ? 3 : 2}>
        <Field label="Start date" required>
          <DateInput value={startDate} onChange={setStartDate} presets={["today"]} />
        </Field>
        <Field label="Expected back" required>
          <DateInput value={dueDate} min={startDate || undefined} onChange={setDueDate} presets={["+7", "+15", "+30"]} />
        </Field>
        {singleGroup && (
          singleInHouse ? (
            <Field label="Labour basis">
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">In-house (stage wages)</p>
            </Field>
          ) : (
            <Field label="Job-work rate / pc (₹)" hint="Blank = latest work card rate">
              <MoneyInput
                aria-label={`Job-work rate for ${singleGroup.name}`}
                value={jobRateByItem[singleGroup.item_id] ?? ""}
                onChange={(v) => setJobRateByItem({ ...jobRateByItem, [singleGroup.item_id]: v })}
                placeholder="Auto"
              />
            </Field>
          )
        )}
      </FieldGroup>

      {sourceWarnings.length > 0 && <PlanWarnings items={sourceWarnings} />}

      <MiniTable
        rows={groups}
        columns={[
          { label: "Garment", render: (g) => <strong>{g.name}</strong> },
          ...(!singleGroup
            ? [
                {
                  label: "Unit",
                  render: (g: (typeof groups)[number]) => (
                    <div className="min-w-[11rem]">
                      <LocationSelect
                        aria-label={`Unit for ${g.name}`}
                        types={["unit"]}
                        value={unitByItem[g.item_id] ?? null}
                        onChange={(v) => setUnitByItem({ ...unitByItem, [g.item_id]: v })}
                      />
                    </div>
                  ),
                },
                {
                  label: "Job-work rate / pc (₹)",
                  render: (g: (typeof groups)[number]) => {
                    const uid = unitByItem[g.item_id];
                    const inHouse = uid ? unitMap.get(uid)?.work_type === "in_house" : false;
                    if (inHouse) return <span className="text-xs text-muted-foreground">In-house (stage wages)</span>;
                    return (
                      <div className="w-28">
                        <MoneyInput
                          aria-label={`Job-work rate for ${g.name}`}
                          value={jobRateByItem[g.item_id] ?? ""}
                          onChange={(v) => setJobRateByItem({ ...jobRateByItem, [g.item_id]: v })}
                          placeholder="Auto"
                        />
                      </div>
                    );
                  },
                },
              ]
            : []),
          {
            label: "Sizes & release quantities",
            render: (g) => (
              <div className="flex flex-wrap gap-2 py-1">
                {g.lines.map((l) => (
                  <div key={l.variant_id} className="flex items-center gap-1.5 rounded border bg-muted/20 px-2 py-1">
                    <span className="text-xs font-medium">{l.size ?? "Std"}</span>
                    <div className="w-28">
                      <NumberStepper
                        min={0}
                        max={l.max_qty}
                        aria-label={`Qty for ${g.name} ${l.size ?? "Std"}`}
                        value={qtyByVariant[l.variant_id] ?? ""}
                        onChange={(v) => setQtyByVariant({ ...qtyByVariant, [l.variant_id]: v })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function CreateRequisitionFromMrpDialog({
  rows,
  neededBy,
  onClose,
  onCreated,
}: {
  rows: MrpMaterialRow[];
  neededBy: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [locationId, setLocationId] = useState<number | null>(null);
  const [neededDate, setNeededDate] = useState(neededBy || (addDaysIso(todayIso(), 14) ?? todayIso()));
  const [priority, setPriority] = useState("normal");
  const [notes, setNotes] = useState("Short in material planning");

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title="Raise purchase requisition for shortages"
      submitLabel="Submit requisition"
      size="lg"
      disabled={!locationId}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post(
          "/requisitions",
          {
            location_id: locationId,
            needed_by: neededDate || null,
            priority,
            notes: notes || null,
            source: "mrp",
            submit: true,
            lines: rows.map((r) => ({
              variant_id: r.variant_id,
              qty: r.short,
              notes: `Short in material planning (${qty(r.short, r.uom)})`,
            })),
          },
          { idempotencyKey },
        );
        onCreated();
        return res;
      }}
    >
      <FieldGroup cols={3}>
        <Field label="Deliver to warehouse" required>
          <LocationSelect types={["warehouse"]} value={locationId} onChange={setLocationId} />
        </Field>
        <Field label="Needed by">
          <DateInput value={neededDate} onChange={setNeededDate} presets={["+7", "+15", "+30"]} />
        </Field>
        <Field label="Priority">
          <SegmentedControl
            value={priority}
            onChange={setPriority}
            ariaLabel="Priority"
            options={[
              { value: "normal", label: "Normal" },
              { value: "urgent", label: "Urgent" },
            ]}
          />
        </Field>
      </FieldGroup>
      <Field label="Notes">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <MiniTable
        rows={rows}
        columns={[
          { label: "Material", render: (r) => <strong>{r.label}</strong> },
          { label: "Kind", render: (r) => <StatusBadge value={r.kind} /> },
          { label: "Shortfall to order", align: "right", render: (r) => <strong>{qty(r.short, r.uom)}</strong> },
        ]}
      />
    </FormDialog>
  );
}
