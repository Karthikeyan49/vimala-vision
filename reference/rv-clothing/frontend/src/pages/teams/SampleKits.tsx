import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { versionOf } from "@/lib/editVersion";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeftRight, CalendarClock, CheckCircle2, MapPin, PackageOpen, School, User, ClipboardCheck, Layers,
  Pencil, Plus, RotateCcw, Send, ShieldCheck, UserCheck, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { LineEditor } from "@/components/erp/LineEditor";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { CardTable } from "@/components/erp/CardTable";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { LocationSelect, SchoolSelect, StaffSelect, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { FilterSelect } from "@/components/FilterSelect";
import { RecordCombobox } from "@/components/RecordCombobox";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, formatQty, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { cn } from "@/lib/utils";
import { LeadPicker, type Lead } from "./shared";
import { OpportunityPicker } from "./crmShared";
import { pathSteps } from "./LeadPath";
import type {
  SampleKitDetail, SampleKitItem, SampleKitMove,
  SampleKitRow, SampleKitSummary, SampleStockResponse,
} from "./crmHelpers";

type Tab = "kits" | "stock";

/** TM-10 Sample Kits & Stock — dedicated samples rooms, readiness checklist, issue/return, kept by school and two-person write-offs. */
export default function SampleKits() {
  const { can } = useAuth();
  const canManage = can("samples.manage");
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const initialTab = params.get("tab") === "stock" ? "stock" : "kits";
  const [tab, setTabState] = useState<Tab>(initialTab);

  useOpenRedirect((id) => `/teams/sample-kits/${id}`);



  const setTab = (next: Tab) => {
    setTabState(next);
    const p = new URLSearchParams(params);
    p.set("tab", next);
    p.delete("open");
    setParams(p, { replace: true });
  };



  return (
    <Screen
      code="TM-10"
      title="Sample Kits & Stock"
      description="Sample sets for school visits: check them, give them out, take them back, and see the stock of each sample room."
      actions={canManage && (
        <Button onClick={() => navigate("/teams/sample-kits/new")}>
          <Plus className="h-4 w-4" /> New sample kit
        </Button>
      )}
    >
      <div>
        <ListTabs
          ariaLabel="Sample kits sections"
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "kits", label: "Sample kits" },
            { value: "stock", label: "Sample room stock" },
          ]}
        />
        {tab === "kits" ? (
          <KitsTab />
        ) : (
          <SampleStockTab />
        )}
      </div>

    </Screen>
  );
}

function KitsTab() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<SampleKitRow, SampleKitSummary>(listFetcher("/sample-kits"), {
    defaultSort: "created",
    defaultDir: "desc",
    filterKeys: ["status", "location_id"],
  });
  const c = list.summary?.counts;

  const columns: Column<SampleKitRow>[] = [
    {
      key: "kit_no",
      label: "Kit",
      sortKey: "kit_no",
      render: (k) => (
        <div>
          <p className="font-medium">{k.name}</p>
          <p className="text-xs text-muted-foreground">{k.kit_no}</p>
        </div>
      ),
    },
    {
      key: "location",
      label: "Sample room",
      render: (k) => (
        <div>
          <p>{k.location_name}</p>
          <p className="font-mono text-xs text-muted-foreground">{k.location_code}</p>
        </div>
      ),
    },
    {
      key: "custodian", minor: true,
      label: "Kept by / out with",
      render: (k) => (
        <div className="text-xs">
          <p className="font-medium">{k.custodian_name ?? "—"}</p>
          {(k.current_school_name || k.current_lead_name) && (
            <p className="text-muted-foreground">{k.current_school_name ?? k.current_lead_name}</p>
          )}
        </div>
      ),
    },
    {
      key: "items",
      label: "Pieces",
      align: "right",
      render: (k) => (
        <div className="text-xs tabular-nums">
          <p>{k.item_count} {k.item_count === 1 ? "line" : "lines"} · {k.total_qty} pcs</p>
          {(k.kept_qty > 0 || k.written_off_qty > 0) && (
            <p className="text-muted-foreground">
              {k.kept_qty > 0 ? `${k.kept_qty} kept ` : ""}
              {k.written_off_qty > 0 ? `${k.written_off_qty} written off` : ""}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "checklist",
      label: "Checklist",
      render: (k) => (
        <span className={cn("inline-flex items-center gap-1 text-xs font-medium", k.all_ready ? "text-success" : "text-warning")}>
          <ClipboardCheck className="h-3.5 w-3.5" />
          {k.all_ready ? "All ready" : "Incomplete"}
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (k) => (
        <div className="space-y-1">
          <StatusBadge value={k.status} />
          {k.pending_approvals > 0 && (
            <span className="block text-xs font-semibold text-warning">
              {k.pending_approvals} write-off pending
            </span>
          )}
        </div>
      ),
    },
    {
      key: "created", minor: true,
      label: "Created",
      sortKey: "created",
      render: (k) => <span className="text-xs tabular-nums">{formatDate(k.created_at)}</span>,
    },
    {
      key: "return",
      label: "Expected return",
      sortKey: "expected_return",
      render: (k) => (
        <span className="inline-flex items-center gap-1.5 text-xs tabular-nums">
          <span>{formatDate(k.expected_return_date)}</span>
          {k.overdue_return && <StatusBadge value="overdue" />}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <FigureRow
        items={[
          { label: "Total kits", value: c?.all ?? "—" },
          { label: "Ready to issue", value: c?.ready ?? "—", tone: "good" },
          { label: "Out now", value: c?.out ?? "—" },
          {
            label: "Write-offs to approve",
            value: c?.pending_approvals ?? "—",
            tone: (c?.pending_approvals ?? 0) > 0 ? "warn" : "default",
          },
        ]}
      />

      <ListShell
        list={list}
        columns={columns}
        itemLabel="sample kits"
        empty="No sample kits created yet"
        searchPlaceholder="Search kit #, name, custodian, school…"
        rowHref={(k) => `/teams/sample-kits/${k.id}`}
        rowLabel={(k) => k.kit_no}
        rowActions={(k) => can("samples.manage") && k.status === "ready" && !k.issued_at ? (
          <DropdownMenuItem onSelect={() => navigate(`/teams/sample-kits/${k.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
        ) : null}
        mainFilter={
          <FilterSelect
            icon={ClipboardCheck}
            ariaLabel="Sample kit status"
            value={list.filters.status === "any" ? "" : list.filters.status}
            onChange={(v) => list.setFilter("status", v === "all" ? "" : v)}
            allLabel={`All kits (${c?.all ?? 0})`}
            options={[
              { value: "ready", label: `Ready (${c?.ready ?? 0})` },
              { value: "out", label: `Out (${c?.out ?? 0})` },
              { value: "returned", label: `Returned (${c?.returned ?? 0})` },
              { value: "pending_approvals", label: `Write-offs to approve (${c?.pending_approvals ?? 0})` },
            ]}
          />
        }
        moreFilters={
          <LocationSelect
            types={["samples"]}
            create={false}
            value={list.filters.location_id ? Number(list.filters.location_id) : null}
            onChange={(id) => list.setFilter("location_id", id ? String(id) : "")}
            placeholder="All sample rooms"
          />
        }
      />
    </div>
  );
}

function SampleStockTab() {
  const { data, loading, reload } = useFetch<SampleStockResponse>("/sample-kits/stock");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Layers className="h-4 w-4 text-primary" />
          <span>Sample room stock is not sold at the billing counter. It changes only by a stock transfer, a piece kept by a school, or an approved write-off.</span>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to="/inventory/transfers"><ArrowLeftRight className="h-3.5 w-3.5" /> Stock transfers</Link>
          </Button>
          <Button size="sm" variant="outline" onClick={() => void reload()} disabled={loading}>
            <RotateCcw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </div>

      {!!data?.locations?.length && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.locations.map((l) => (
            <div key={l.id} className="rounded-xl border bg-card p-3.5 shadow-sm flex items-start justify-between">
              <div>
                <p className="font-mono text-xs text-muted-foreground">{l.code}</p>
                <p className="font-semibold">{l.name}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {l.pos_enabled ? "Billing allowed" : "Samples only, no billing"} · {l.tracks_stock ? "Stock counted" : "Stock not counted"}
                </p>
              </div>
              <StatusBadge value={l.type} />
            </div>
          ))}
        </div>
      )}

      <Panel title={`Stock in sample rooms (${data?.balances?.length ?? 0})`} icon={Layers}>
        <MiniTable
          rows={data?.balances ?? []}
          empty={loading ? "Loading…" : "No stock in the sample rooms yet. Send some with a stock transfer."}
          columns={[
            { label: "Location", render: (b) => <><p>{b.location_name}</p><p className="text-xs text-muted-foreground">{b.location_code}</p></> },
            { label: "Item", render: (b) => (
              <div>
                <p className="font-medium">{b.item_name}{b.size ? ` · ${b.size}` : ""}{b.colour ? ` · ${b.colour}` : ""}</p>
                <p className="font-mono text-xs text-muted-foreground">{b.variant_sku}</p>
              </div>
            ) },
            { label: "Lot", render: (b) => b.lot_no ?? "—" },
            { label: "On hand", align: "right", render: (b) => `${formatQty(b.on_hand)}${b.uom ? ` ${b.uom}` : ""}` },
            { label: "Reserved", align: "right", render: (b) => (b.reserved > 0 ? `${formatQty(b.reserved)}${b.uom ? ` ${b.uom}` : ""}` : "—") },
            { label: "Available", align: "right", render: (b) => <strong>{formatQty(b.available)}{b.uom ? ` ${b.uom}` : ""}</strong> },
          ]}
        />
      </Panel>

      <Checks
        items={[
          "A billing counter cannot sell from a sample room.",
          "Move garments to a sample room with Inventory → Stock transfers.",
        ]}
      />
    </div>
  );
}

export function KitDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { user, role, can } = useAuth();
  const canManage = can("samples.manage");
  const canApprove = can("samples.approve");
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const { data: kit, loading, error, reload } = useRecord<SampleKitDetail>("/sample-kits", id);

  const [issueOpen, setIssueOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [keptItem, setKeptItem] = useState<SampleKitItem | null>(null);
  const [woItem, setWoItem] = useState<SampleKitItem | null>(null);
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [decideMove, setDecideMove] = useState<{ move: SampleKitMove; decision: "approve" | "reject" } | null>(null);
  const [savingCheck, setSavingCheck] = useState<number | null>(null);

  const refresh = () => {
    void reload();
    onChanged();
  };

  const toggleReady = async (item: SampleKitItem, ready: boolean) => {
    if (!kit || !canManage) return;
    setSavingCheck(item.id);
    try {
      await api.post(`/sample-kits/${kit.id}/checklist`, {
        items: [{ id: item.id, is_ready: ready, ready_note: ready ? (item.ready_note || "Checked") : null }],
      });
      toast.success(`${item.description}: ${ready ? "Marked ready" : "Unchecked"}`);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingCheck(null);
    }
  };

  const markAllReady = async () => {
    if (!kit || !canManage) return;
    try {
      await api.post(`/sample-kits/${kit.id}/checklist`, {
        items: kit.items.map((it) => ({ id: it.id, is_ready: true, ready_note: it.ready_note || "Pressed & tagged" })),
      });
      toast.success("All items marked ready");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const readyCount = kit?.items.filter((it) => it.is_ready).length ?? 0;
  const leftQty = kit?.items.reduce((n, it) => n + (it.remaining_qty ?? 0), 0) ?? 0;
  const toApprove = kit?.moves.filter((m) => m.move_type === "written_off" && m.approval_status === "pending_approval").length ?? 0;
  const canIssue = !!kit && (kit.status === "ready" || kit.status === "returned");
  const step: NextStep | null = !kit ? null
    : kit.status === "out" ? { title: "Take the kit back", detail: "Count every piece: returned, kept by the school or lost.", action: "return" }
      : !kit.items.length ? { title: "Add the sample pieces", detail: "A kit needs at least one piece.", action: "add" }
        : !kit.all_ready ? { title: "Check every piece", detail: `${readyCount} of ${kit.items.length} are ready. All must be ready before the kit goes out.`, action: "ready" }
          : canIssue ? { title: "Give the kit out", detail: "Choose the person and the school or lead.", action: "issue" }
            : { title: "This kit is closed", detail: "Nothing more to do.", action: null, done: true };
  const stepButton = !kit || !canManage ? undefined
    : step?.action === "return" ? <Button onClick={() => setReturnOpen(true)}><CheckCircle2 className="h-4 w-4" /> Return kit</Button>
      : step?.action === "add" ? <Button onClick={() => setAddItemOpen(true)}><Plus className="h-4 w-4" /> Add item</Button>
        : step?.action === "ready" ? <Button onClick={() => void markAllReady()}><ClipboardCheck className="h-4 w-4" /> Mark all ready</Button>
          : step?.action === "issue" ? <Button onClick={() => setIssueOpen(true)}><Send className="h-4 w-4" /> Issue kit</Button> : undefined;

  return (
    <>
      <RecordDrawer
        open={id !== null}
        onOpenChange={(o) => !o && onClose()}
        loading={loading}
        error={error}
        wide
        title={kit ? `${kit.kit_no} — ${kit.name}` : "Sample Kit"}
        badge={kit && <StatusBadge value={kit.status} />}
        icon={PackageOpen}
        facts={kit ? [
          { icon: MapPin, label: "Sample room", value: `${kit.location_code} · ${kit.location_name}` },
          { icon: User, label: "Kept by", value: kit.custodian_name ?? "Nobody yet" },
          ...(kit.current_school_name ?? kit.current_lead_name ? [{ icon: School, label: "Out with", value: kit.current_school_name ?? kit.current_lead_name }] : []),
          { icon: CalendarClock, label: "Expected return", value: <span className={kit.overdue_return ? "font-semibold text-destructive" : undefined}>{kit.expected_return_date ? formatDate(kit.expected_return_date) : "Not set"}{kit.overdue_return ? " (late)" : ""}</span> },
        ] : undefined}
        figures={kit ? [
          { label: "Items", value: qty(kit.items.length), sub: ((n) => `${n} ${n === 1 ? "piece" : "pieces"}`)(kit.items.reduce((n, it) => n + (it.qty ?? 0), 0)) },
          { label: "Ready", value: qty(readyCount), sub: `of ${kit.items.length} checked`, tone: readyCount < kit.items.length ? "warn" : "good" },
          { label: "Pieces left", value: qty(leftQty), sub: `${kit.kept_qty ?? 0} kept by schools · ${kit.written_off_qty ?? 0} written off` },
          { label: "Write-offs to approve", value: qty(toApprove), sub: toApprove ? "see Movements" : "none waiting", tone: toApprove ? "warn" : "default" },
        ] : undefined}
        next={step ? <NextStepBanner step={step} action={stepButton} /> : undefined}
        side={kit ? <>
          <Panel title="Details">
            <Facts cols={2} items={[
              ["Lead", kit.current_school_name ? kit.current_lead_name : null],
              ["Season opportunity", kit.current_opportunity_id ? (
                <Link to={`/teams/leads/opportunities/${kit.current_opportunity_id}`} className="text-primary hover:underline">{kit.current_opp_no}</Link>
              ) : null],
              ["Given out", kit.issued_at ? formatDateTime(kit.issued_at) : null],
              ["Came back", kit.returned_at ? formatDateTime(kit.returned_at) : null],
            ]} />
          </Panel>
          {kit.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{kit.notes}</p></Panel>}
        </> : undefined}
        actions={<>
{kit && canManage && <Button size="sm" variant="outline" disabled={kit.status !== "ready" || kit.moves.length > 0} title={kit.status !== "ready" || kit.moves.length > 0 ? "Only a ready kit that has never been issued is edited. Use return or custody correction actions." : undefined} asChild={kit.status === "ready" && kit.moves.length === 0}>{kit.status === "ready" && kit.moves.length === 0 ? <Link to={`/teams/sample-kits/${kit.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>}
{kit && canManage && canIssue && step?.action !== "issue" && (<Button size="sm" variant="outline" onClick={() => setIssueOpen(true)}>
                  <Send className="h-3.5 w-3.5" /> Issue kit
                </Button>)}
{(kit && canManage) && <>{kit && canManage && (<>{step?.action !== "add" && <Button size="sm" variant="outline" onClick={() => setAddItemOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Add item
              </Button>}
<Button size="sm" variant="outline" onClick={() => setTaskOpen(true)}>
                <UserCheck className="h-3.5 w-3.5" /> Assign tasks
              </Button></>)}</>}
</>}
      >
        {kit && (
          <>
            <Pipeline title="Kit progress" label="Kit progress" steps={pathSteps(kit.status === "closed" ? ["ready", "out", "returned", "closed"] : ["ready", "out", "returned"], kit.status)} />
            <DrawerSection title={`Items (${kit.items.length})`}>
              <MiniTable
                rows={kit.items}
                empty="No sample items added yet."
                columns={[
                  {
                    label: "Sample",
                    render: (it) => (
                      <div>
                        <p className="font-medium text-xs">{it.description}</p>
                        <p className="text-xs text-muted-foreground">
                          {[it.variant_sku, it.dev_no ? `${it.dev_no} ${it.version_label ?? ""}` : null].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                    ),
                  },
                  {
                    label: "Qty",
                    align: "right",
                    render: (it) => (
                      <div className="text-xs tabular-nums">
                        <p>{it.remaining_qty} / {it.qty} left</p>
                        {(it.kept_qty > 0 || it.written_off_qty > 0 || it.pending_write_off_qty > 0) && (
                          <p className="text-xs text-muted-foreground">
                            {it.kept_qty > 0 ? `${it.kept_qty} kept ` : ""}
                            {it.written_off_qty > 0 ? `${it.written_off_qty} off ` : ""}
                            {it.pending_write_off_qty > 0 ? `${it.pending_write_off_qty} pend` : ""}
                          </p>
                        )}
                      </div>
                    ),
                  },
                  {
                    label: "Readiness",
                    render: (it) => (
                      <button
                        type="button"
                        disabled={!canManage || savingCheck === it.id}
                        title={!canManage ? "Requires sample kit manage permission" : it.is_ready ? "Mark as needing check" : "Mark ready"}
                        onClick={() => void toggleReady(it, !it.is_ready)}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium transition-all hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60",
                          it.is_ready
                            ? "border-success/40 bg-success/10 text-success"
                            : "border-warning/40 bg-warning/10 text-warning",
                        )}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {it.is_ready ? "Ready" : "Check"}
                      </button>
                    ),
                  },
                  {
                    label: "Actions",
                    align: "right",
                    render: (it) => canManage && it.remaining_qty > 0 && (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setKeptItem(it)}>
                          Kept
                        </Button>
                        <Button size="sm" variant="destructiveOutline" className="h-7 px-2 text-xs" onClick={() => setWoItem(it)}>
                          Write-off
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            </DrawerSection>
            <DrawerSection title={`Movements (${kit.moves.length})`}>
              <MiniTable
                rows={kit.moves}
                empty="No movements yet."
                columns={[
                  { label: "When", render: (m) => <span className="text-xs tabular-nums">{formatDateTime(m.moved_at)}</span> },
                  {
                    label: "Move",
                    render: (m) => (
                      <div>
                        <StatusBadge value={m.move_type === "written_off" ? "sample_write_off" : m.move_type === "kept_by_school" ? "sample_kept" : m.move_type} />
                        {m.item_description && <p className="mt-0.5 text-xs">{m.item_description} ({m.qty})</p>}
                      </div>
                    ),
                  },
                  {
                    label: "Reason",
                    render: (m) => (
                      <div className="text-xs">
                        {m.reason && <p>{m.reason}</p>}
                        <p className="text-muted-foreground">
                          {[m.staff_name, m.school_name ?? m.lead_name, m.requested_by_name ? `Req: ${m.requested_by_name}` : null].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                    ),
                  },
                  {
                    label: "Approval",
                    render: (m) => (
                      <div className="space-y-1">
                        <StatusBadge value={m.approval_status} />
                        {m.approved_by_name && (
                          <p className="text-xs text-muted-foreground">by {m.approved_by_name}</p>
                        )}
                        {m.move_type === "written_off" && m.approval_status === "pending_approval" && canApprove && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            <Button
                              size="sm"
                              className="h-6 px-2 text-xs"
                              disabled={m.requested_by === user?.user_id && !isOwner}
                              title={m.requested_by === user?.user_id && !isOwner ? "Two-person rule: another approver must decide" : undefined}
                              onClick={() => setDecideMove({ move: m, decision: "approve" })}
                            >
                              <ShieldCheck className="h-3 w-3" /> Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-xs"
                              disabled={m.requested_by === user?.user_id && !isOwner}
                              title={m.requested_by === user?.user_id && !isOwner ? "Two-person rule: another approver must decide" : undefined}
                              onClick={() => setDecideMove({ move: m, decision: "reject" })}
                            >
                              <XCircle className="h-3 w-3" /> Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </DrawerSection>
            <DrawerSection
              title={`Tasks (${kit.tasks.length})`}
              action={canManage && <Button size="sm" variant="outline" onClick={() => setTaskOpen(true)}><Plus className="h-3.5 w-3.5" /> Assign</Button>}
            >
              <MiniTable
                rows={kit.tasks}
                empty="No sample preparation tasks linked yet."
                columns={[
                  { label: "Task #", render: (t) => <Link className="font-mono text-xs text-primary hover:underline" to={`/teams/tasks/${t.id}`}>{t.task_no}</Link> },
                  { label: "Title", render: (t) => t.title },
                  { label: "Assignee", render: (t) => t.worker_name ?? "—" },
                  { label: "Head", render: (t) => t.head_name ?? "—" },
                  { label: "Due", render: (t) => formatDate(t.due_date) },
                  { label: "Status", render: (t) => <StatusBadge value={t.status} /> },
                ]}
              />
            </DrawerSection>
          </>
        )}
      </RecordDrawer>

      {issueOpen && kit && <IssueKitDialog kit={kit} onClose={() => setIssueOpen(false)} onSaved={refresh} />}
      {returnOpen && kit && <ReturnKitDialog kit={kit} onClose={() => setReturnOpen(false)} onSaved={refresh} />}
      {keptItem && kit && <KeptBySchoolDialog kit={kit} item={keptItem} onClose={() => setKeptItem(null)} onSaved={refresh} />}
      {woItem && kit && <WriteOffDialog kit={kit} item={woItem} onClose={() => setWoItem(null)} onSaved={refresh} />}
      {addItemOpen && kit && <AddKitItemDialog kit={kit} onClose={() => setAddItemOpen(false)} onSaved={refresh} />}
      {taskOpen && kit && <AssignKitTaskDialog kit={kit} onClose={() => setTaskOpen(false)} onSaved={refresh} />}
      {decideMove && (
        <DecideWriteOffDialog
          move={decideMove.move}
          decision={decideMove.decision}
          onClose={() => setDecideMove(null)}
          onSaved={refresh}
        />
      )}
    </>
  );
}

interface DevVersionHit {
  id: number;
  dev_item_id: number;
  dev_no: string;
  dev_title: string;
  version_no: number;
  version_label: string;
  variant_id: number | null;
  variant_sku: string | null;
  size: string | null;
  item_name: string | null;
}

function DevVersionPicker({
  value,
  selectedLabel,
  onChange,
}: {
  value: number | null | undefined;
  selectedLabel?: string | null;
  onChange: (v: DevVersionHit | null) => void;
}) {
  const [search, setSearch] = useState("");
  const { data, loading } = useFetch<DevVersionHit[]>("/product-dev/versions", search.trim() ? { search: search.trim() } : undefined);
  const rows = data ?? [];
  const current = value ? String(value) : "";
  const selectedOption = current && selectedLabel ? { value: current, label: selectedLabel } : null;
  return (
    <RecordCombobox
      value={current}
      onSearch={setSearch}
      loading={loading}
      selectedOption={selectedOption}
      placeholder="Pick product-dev sample version…"
      searchPlaceholder="Search dev #, title, version…"
      options={rows.map((v) => ({
        value: String(v.id),
        label: `${v.dev_title} (${v.version_label})`,
        hint: v.dev_no,
        meta: [v.variant_sku, v.item_name, v.size].filter(Boolean).join(" · ") || undefined,
      }))}
      onChange={(val) => {
        const hit = rows.find((r) => String(r.id) === val) ?? null;
        onChange(hit);
      }}
    />
  );
}

interface KitItemDraft {
  source: "variant" | "dev_version";
  dev_version_id?: number | null;
  dev_version_label?: string;
  variant_id: number | null;
  variant_label: string;
  uom?: string;
  description: string;
  qty: string;
  is_ready: boolean;
}

const blankKitItem = (): KitItemDraft => ({
  source: "variant",
  dev_version_id: null,
  dev_version_label: "",
  variant_id: null,
  variant_label: "",
  description: "",
  qty: "1",
  is_ready: false,
});

export function NewKitDialog({
  onClose,
  onCreated,
  onDirtyChange,
  initial,
}: {
  onClose: () => void;
  onCreated: (k?: SampleKitDetail) => void;
  onDirtyChange?: (dirty: boolean) => void;
  initial?: SampleKitDetail;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [locationId, setLocationId] = useState<number | null>(initial?.location_id ?? null);
  const [custodianId, setCustodianId] = useState<number | null>(initial?.custodian_staff_id ?? null);
  const [dueDate, setDueDate] = useState(() => initial?.expected_return_date ?? addDaysIso(todayIso(), 7) ?? "");
  const [designerId, setDesignerId] = useState<number | null>(null);
  const [headId, setHeadId] = useState<number | null>(null);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [items, setItems] = useState<KitItemDraft[]>(() => initial ? initial.items.map((it) => ({
    ...it,
    source: it.dev_version_id && !it.variant_id ? "dev_version" : "variant",
    dev_version_label: it.dev_title ? `${it.dev_title} (${it.version_label ?? ""})` : "",
    variant_label: it.description ?? "",
    description: it.description ?? "",
    qty: String(it.qty),
  })) : [blankKitItem()]);

  const snapshot = JSON.stringify({ name, locationId, custodianId, dueDate, designerId, headId, notes, items });
  const [baseline] = useState(snapshot);
  useEffect(() => {
    onDirtyChange?.(snapshot !== baseline);
  }, [snapshot, baseline, onDirtyChange]);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={initial ? `Edit ${initial.kit_no}` : "New sample kit"}
      description="Choose the sample room and the pieces. You can also ask a designer to prepare them."
      size="xl"
      submitLabel={initial ? "Save changes" : "Create kit"}
      disabled={!name.trim() || !locationId}
      onSubmit={async ({ idempotencyKey }) => {
        const cleanItems = items
          .filter((it) => it.variant_id || it.dev_version_id || it.description.trim())
          .map((it) => ({
            variant_id: it.variant_id,
            dev_version_id: it.dev_version_id ?? null,
            description: it.description.trim() || it.variant_label || it.dev_version_label || "",
            qty: Number(it.qty) || 1,
            is_ready: it.is_ready,
          }));
        const body = {
            name: name.trim(),
            location_id: locationId,
            custodian_staff_id: custodianId,
            expected_return_date: dueDate || null,
            designer_staff_id: designerId,
            head_staff_id: headId,
            notes: notes.trim() || null,
            items: cleanItems,
            version: initial ? versionOf(initial) : undefined,
          };
        const r = initial ? await api.put<SampleKitDetail>(`/sample-kits/${initial.id}`, body, { idempotencyKey }) : await api.post<SampleKitDetail>("/sample-kits", body, { idempotencyKey });
        onCreated(r.data);
        return r;
      }}
    >
      <FieldGroup title="Kit and sample room" cols={2}>
        <Field label="Kit name" required>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 2026-27 Nursery & Primary Sample Set" />
        </Field>
        <Field label="Sample room" required>
          <LocationSelect types={["samples"]} value={locationId} onChange={setLocationId} placeholder="Pick sample room…" />
        </Field>
        <Field label="Kept by">
          <StaffSelect value={custodianId} onChange={setCustodianId} />
        </Field>
        <Field label="Expected return date">
          <DateInput value={dueDate} presets={["today", "+7", "+30"]} onChange={setDueDate} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Items" cols={1}>
        <LineEditor<KitItemDraft>
          lines={items}
          onChange={setItems}
          blank={blankKitItem}
          addLabel="Add item"
          columns={[
            {
              label: "Source",
              width: "w-36",
              render: (it, update) => (
                <SegmentedControl<"variant" | "dev_version">
                  size="sm"
                  ariaLabel="Item source"
                  value={it.source}
                  onChange={(v) =>
                    update(
                      v === "variant"
                        ? { source: "variant", dev_version_id: null, dev_version_label: "" }
                        : { source: "dev_version", variant_id: null, variant_label: "" },
                    )
                  }
                  options={[
                    { value: "variant", label: "SKU" },
                    { value: "dev_version", label: "Dev" },
                  ]}
                />
              ),
            },
            {
              label: "Item or sample version",
              width: "min-w-[200px]",
              render: (it, update) =>
                it.source === "dev_version" ? (
                  <DevVersionPicker
                    value={it.dev_version_id}
                    selectedLabel={it.dev_version_label}
                    onChange={(dv) =>
                      update({
                        dev_version_id: dv?.id ?? null,
                        dev_version_label: dv ? `${dv.dev_title} (${dv.version_label})` : "",
                        variant_id: dv?.variant_id ?? null,
                        description: dv ? `${dv.dev_title} (${dv.version_label})` : it.description,
                      })
                    }
                  />
                ) : (
                  <VariantPicker
                    value={it.variant_id}
                    locationId={locationId}
                    selectedLabel={it.variant_label}
                    onChange={(v: VariantHit | null) =>
                      update({
                        variant_id: v?.id ?? null,
                        variant_label: v?.label ?? "",
                        uom: v?.uom,
                        description: v?.label || it.description,
                      })
                    }
                  />
                ),
            },
            {
              label: "Description *",
              width: "min-w-[180px]",
              render: (it, update) => (
                <Input
                  value={it.description}
                  onChange={(e) => update({ description: e.target.value })}
                  placeholder="e.g. Navy blazer · size 32"
                />
              ),
            },
            {
              label: "Qty",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (it, update) => (
                <NumberStepper
                  uom={it.uom ?? "pc"}
                  min={1}
                  value={it.qty}
                  onChange={(v) => update({ qty: v })}
                />
              ),
            },
            {
              label: "Ready",
              width: "w-16",
              render: (it, update) => (
                <div className="flex h-9 items-center justify-center">
                  <Checkbox
                    checked={it.is_ready}
                    onCheckedChange={(c) => update({ is_ready: !!c })}
                    aria-label="Mark sample item ready"
                  />
                </div>
              ),
            },
          ]}
        />
      </FieldGroup>

      <FieldGroup title="More details" cols={2} collapsible summary={[(designerId || headId) && "preparation task", notes && "has notes"].filter(Boolean).join(" · ") || (initial ? "Notes" : "Preparation task, notes")}>
        {!initial && <Field label="Designer who prepares it">
          <StaffSelect value={designerId} onChange={setDesignerId} placeholder="Choose designer…" />
        </Field>}
        {!initial && <Field label="Department head who checks it">
          <StaffSelect value={headId} onChange={setHeadId} placeholder="Choose department head…" />
        </Field>}
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function IssueKitDialog({ kit, onClose, onSaved }: { kit: SampleKitDetail; onClose: () => void; onSaved: () => void }) {
  const [staffId, setStaffId] = useState<number | null>(kit.custodian_staff_id);
  const [lead, setLead] = useState<Lead | null>(null);
  const [oppId, setOppId] = useState<number | null>(kit.current_opportunity_id);
  const [oppLabel, setOppLabel] = useState<string | null>(kit.current_opp_no);
  const [schoolId, setSchoolId] = useState<number | null>(kit.current_school_id);
  const [dueDate, setDueDate] = useState(kit.expected_return_date || addDaysIso(todayIso(), 5) || "");
  const [note, setNote] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Issue ${kit.kit_no}`} confirmSubmit={{ title: (`Issue ${kit.kit_no}`) + "?", body: "The kit goes to the person you chose.", confirmLabel: "Issue sample kit" }}
      description="All items must be ticked ready. Giving it out for a season opportunity moves the opportunity to Samples Presented."
      size="md"
      submitLabel="Issue sample kit"
      disabled={!staffId}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/sample-kits/${kit.id}/issue`,
          {
            staff_id: staffId,
            lead_id: lead?.id ?? kit.current_lead_id,
            opportunity_id: oppId,
            school_id: schoolId,
            expected_return_date: dueDate || null,
            note: note.trim() || null,
          },
          { idempotencyKey },
        );
        onSaved();
        return r;
      }}
    >
      <Field label="Who takes the kit" required>
        <StaffSelect value={staffId} onChange={setStaffId} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Lead">
          <LeadPicker
            value={lead?.id ?? kit.current_lead_id}
            selectedLabel={lead?.name ?? kit.current_lead_name}
            onChange={(l) => setLead(l)}
          />
        </Field>
        <Field label="Season opportunity">
          <OpportunityPicker
            value={oppId}
            leadId={lead?.id ?? kit.current_lead_id}
            selectedLabel={oppLabel}
            onChange={(o) => {
              setOppId(o?.id ?? null);
              setOppLabel(o ? `${o.opp_no} (${o.season})` : null);
            }}
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="School">
          <SchoolSelect value={schoolId} onChange={setSchoolId} />
        </Field>
        <Field label="Expected return date">
          <DateInput value={dueDate} presets={["today", "+7", "+30"]} onChange={setDueDate} />
        </Field>
      </div>
      <Field label="Note">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

interface ReturnLineDraft {
  kit_item_id: number;
  description: string;
  in_kit: number;
  returned_qty: string;
  kept_qty: string;
  write_off_qty: string;
  reason: string;
}

export function ReturnKitDialog({ kit, onClose, onSaved }: { kit: SampleKitDetail; onClose: () => void; onSaved: () => void }) {
  const [staffId, setStaffId] = useState<number | null>(kit.custodian_staff_id);
  const [reReady, setReReady] = useState(false);
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<ReturnLineDraft[]>(() =>
    kit.items
      .filter((it) => it.remaining_qty > 0)
      .map((it) => ({
        kit_item_id: it.id,
        description: it.description,
        in_kit: it.remaining_qty,
        returned_qty: String(it.remaining_qty),
        kept_qty: "0",
        write_off_qty: "0",
        reason: "",
      })),
  );

  const updateLine = (idx: number, patch: Partial<ReturnLineDraft>) => {
    setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const incompleteLines = lines.filter((l) => {
    const sum = (Number(l.returned_qty) || 0) + (Number(l.kept_qty) || 0) + (Number(l.write_off_qty) || 0);
    return Math.abs(sum - l.in_kit) > 0.0001;
  });

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Return ${kit.kit_no}`}
      confirmSubmit={{ title: `Return ${kit.kit_no}?`, body: "Please check the numbers first. Stock held for this kit is set free.", confirmLabel: "Confirm return" }}
      size={lines.length > 0 ? "xl" : "sm"}
      submitLabel="Confirm return"
      disabled={incompleteLines.length > 0}
      onSubmit={async ({ idempotencyKey }) => {
        const itemsPayload = lines.map((l) => ({
          kit_item_id: l.kit_item_id,
          returned_qty: Number(l.returned_qty) || 0,
          kept_qty: Number(l.kept_qty) || 0,
          write_off_qty: Number(l.write_off_qty) || 0,
          reason: l.reason.trim() || null,
        }));
        const r = await api.post(
          `/sample-kits/${kit.id}/return`,
          {
            staff_id: staffId,
            re_ready: reReady,
            note: note.trim() || null,
            ...(itemsPayload.length > 0 ? { items: itemsPayload } : {}),
          },
          { idempotencyKey },
        );
        onSaved();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Returned by">
          <StaffSelect value={staffId} onChange={setStaffId} />
        </Field>
        <div className="flex items-end pb-1">
          <SwitchRow
            label="Checked, and ready for the next school"
            checked={reReady}
            onChange={setReReady}
          />
        </div>
      </div>

      {lines.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">What came back</p>
          <CardTable>
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Sample</th>
                  <th className="w-20 px-2 py-2 text-right font-medium">In kit</th>
                  <th className="w-32 px-2 py-2 text-right font-medium">Returned</th>
                  <th className="w-32 px-2 py-2 text-right font-medium">Kept by school</th>
                  <th className="w-32 px-2 py-2 text-right font-medium">Write-off</th>
                  <th className="min-w-[140px] px-2 py-2 text-left font-medium">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {lines.map((l, idx) => {
                  const sum = (Number(l.returned_qty) || 0) + (Number(l.kept_qty) || 0) + (Number(l.write_off_qty) || 0);
                  const diff = Math.round((l.in_kit - sum) * 1000) / 1000;
                  return (
                  <tr key={l.kit_item_id}>
                    <td className="px-3 py-2 font-medium">
                      <div>{l.description}</div>
                      {Math.abs(diff) > 0.0001 && (
                        <div className="text-xs font-normal text-destructive">
                          {diff > 0 ? `${diff} still to explain` : `${Math.abs(diff)} more than in the kit`}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{l.in_kit}</td>
                    <td className="px-2 py-1.5">
                      <NumberStepper
                        aria-label={`Returned qty for ${l.description}`}
                        uom="pc"
                        min={0}
                        max={l.in_kit}
                        value={l.returned_qty}
                        onChange={(v) => updateLine(idx, { returned_qty: v })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <NumberStepper
                        aria-label={`Kept qty for ${l.description}`}
                        uom="pc"
                        min={0}
                        max={l.in_kit}
                        value={l.kept_qty}
                        onChange={(v) => {
                          const keptN = Number(v) || 0;
                          const woN = Number(l.write_off_qty) || 0;
                          const retN = Math.max(0, l.in_kit - keptN - woN);
                          updateLine(idx, { kept_qty: v, returned_qty: String(retN) });
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <NumberStepper
                        aria-label={`Write-off qty for ${l.description}`}
                        uom="pc"
                        min={0}
                        max={l.in_kit}
                        value={l.write_off_qty}
                        onChange={(v) => {
                          const woN = Number(v) || 0;
                          const keptN = Number(l.kept_qty) || 0;
                          const retN = Math.max(0, l.in_kit - keptN - woN);
                          updateLine(idx, { write_off_qty: v, returned_qty: String(retN) });
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <Input
                        aria-label={`Reason for ${l.description}`}
                        value={l.reason}
                        onChange={(e) => updateLine(idx, { reason: e.target.value })}
                        placeholder={(Number(l.write_off_qty) || 0) > 0 ? "Required for write-off" : "Optional note"}
                      />
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </CardTable>
          {incompleteLines.length > 0 && (
            <p className="text-xs text-destructive">
              Explain every piece in each row: Returned + Kept by school + Write-off must equal In kit.
            </p>
          )}
        </div>
      )}

      <Field label="Condition / notes">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function KeptBySchoolDialog({
  kit, item, onClose, onSaved,
}: {
  kit: SampleKitDetail; item: SampleKitItem; onClose: () => void; onSaved: () => void;
}) {
  const [qty, setQty] = useState("1");
  const [schoolId, setSchoolId] = useState<number | null>(kit.current_school_id);
  const [oppId, setOppId] = useState<number | null>(kit.current_opportunity_id);
  const [oppLabel, setOppLabel] = useState<string | null>(kit.current_opp_no);
  const [reason, setReason] = useState("Kept by school principal / board for approval");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Record kept by school — ${item.description}`} confirmSubmit={{ title: (`Record kept by school — ${item.description}`) + "?", body: "These pieces are taken out of the sample room stock.", confirmLabel: "Record kept" }}
      description="The pieces leave the kit and the sample room stock."
      size="md"
      submitLabel="Record kept"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/sample-kits/${kit.id}/kept`,
          {
            kit_item_id: item.id,
            qty: Number(qty) || 0,
            school_id: schoolId,
            lead_id: kit.current_lead_id,
            opportunity_id: oppId,
            reason: reason.trim() || null,
          },
          { idempotencyKey },
        );
        onSaved();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={`Pieces kept (max ${item.remaining_qty})`} required>
          <NumberStepper
            uom="pc"
            min={Number.isInteger(item.remaining_qty) ? 1 : 0.001}
            max={item.remaining_qty}
            allowDecimal={!Number.isInteger(item.remaining_qty)}
            step={Number.isInteger(item.remaining_qty) ? 1 : 0.5}
            value={qty}
            onChange={setQty}
          />
        </Field>
        <Field label="School">
          <SchoolSelect value={schoolId} onChange={setSchoolId} />
        </Field>
        <Field label="Season opportunity">
          <OpportunityPicker
            value={oppId}
            selectedLabel={oppLabel}
            onChange={(o) => {
              setOppId(o?.id ?? null);
              setOppLabel(o ? `${o.opp_no} (${o.season})` : null);
            }}
          />
        </Field>
      </div>
      <Field label="Reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function WriteOffDialog({
  kit, item, onClose, onSaved,
}: {
  kit: SampleKitDetail; item: SampleKitItem; onClose: () => void; onSaved: () => void;
}) {
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Ask for write-off — ${item.description}`} confirmSubmit={{ title: (`Ask for write-off — ${item.description}`) + "?", body: "Another person must approve before the pieces leave the stock.", confirmLabel: "Ask for write-off" }}
      description="Another person must approve. Only then do the pieces leave the sample room stock."
      size="sm"
      submitLabel="Ask for write-off"
      disabled={!reason.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/sample-kits/${kit.id}/write-off`,
          { kit_item_id: item.id, qty: Number(qty) || 0, reason: reason.trim() },
          { idempotencyKey },
        );
        onSaved();
        return r;
      }}
    >
      <Field label={`Pieces damaged or lost (max ${item.remaining_qty})`} required>
        <NumberStepper
          uom="pc"
          min={Number.isInteger(item.remaining_qty) ? 1 : 0.001}
          max={item.remaining_qty}
          allowDecimal={!Number.isInteger(item.remaining_qty)}
          step={Number.isInteger(item.remaining_qty) ? 1 : 0.5}
          value={qty}
          onChange={setQty}
        />
      </Field>
      <Field label="Reason" required>
        <Textarea autoFocus rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Stained during school demo, cannot be cleaned" />
      </Field>
    </FormDialog>
  );
}

function DecideWriteOffDialog({
  move, decision, onClose, onSaved,
}: {
  move: SampleKitMove; decision: "approve" | "reject"; onClose: () => void; onSaved: () => void;
}) {
  return (
    <ReasonDialog
      title={`${decision === "approve" ? "Approve" : "Reject"} write-off — ${move.item_description ?? ""}`}
      description={[
        `Requested by ${move.requested_by_name ?? "—"} · Qty ${move.qty}`,
        move.reason ? `Reason: ${move.reason}` : null,
      ].filter(Boolean).join(" — ")}
      submit={decision === "approve" ? "Approve write-off" : "Reject write-off"}
      destructive={decision === "reject"}
      label="Decision note"
      optional
      onClose={onClose}
      onSubmit={async (note) => {
        const r = await api.post(`/sample-kits/moves/${move.id}/${decision}`, { note: note.trim() || null });
        onSaved();
        return r;
      }}
    />
  );
}

function AddKitItemDialog({ kit, onClose, onSaved }: { kit: SampleKitDetail; onClose: () => void; onSaved: () => void }) {
  const [source, setSource] = useState<"variant" | "dev_version">("variant");
  const [variantId, setVariantId] = useState<number | null>(null);
  const [variantLabel, setVariantLabel] = useState("");
  const [devVersionId, setDevVersionId] = useState<number | null>(null);
  const [devVersionLabel, setDevVersionLabel] = useState("");
  const [uom, setUom] = useState<string>("pc");
  const [desc, setDesc] = useState("");
  const [qty, setQty] = useState("1");
  const [ready, setReady] = useState(false);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Add sample item — ${kit.kit_no}`}
      size="md"
      submitLabel="Add item"
      disabled={!variantId && !devVersionId && !desc.trim()}
      onSubmit={async () => {
        const r = await api.post(`/sample-kits/${kit.id}/items`, {
          variant_id: variantId,
          dev_version_id: devVersionId,
          description: desc.trim() || variantLabel || devVersionLabel,
          qty: Number(qty) || 1,
          is_ready: ready,
        });
        onSaved();
        return r;
      }}
    >
      <Field label="Sample source">
        <SegmentedControl<"variant" | "dev_version">
          size="sm"
          ariaLabel="Sample source"
          value={source}
          onChange={(v) => {
            setSource(v);
            if (v === "variant") { setDevVersionId(null); setDevVersionLabel(""); }
            else { setVariantId(null); setVariantLabel(""); }
          }}
          options={[
            { value: "variant", label: "Catalogue variant" },
            { value: "dev_version", label: "Product-dev sample version" },
          ]}
        />
      </Field>
      {source === "variant" ? (
        <Field label="Catalogue variant">
          <VariantPicker
            value={variantId}
            locationId={kit.location_id}
            selectedLabel={variantLabel}
            onChange={(v) => {
              setVariantId(v?.id ?? null);
              setVariantLabel(v?.label ?? "");
              setUom(v?.uom ?? "pc");
              if (v?.label) setDesc(v.label);
            }}
          />
        </Field>
      ) : (
        <Field label="Product-dev sample version">
          <DevVersionPicker
            value={devVersionId}
            selectedLabel={devVersionLabel}
            onChange={(dv) => {
              setDevVersionId(dv?.id ?? null);
              setDevVersionLabel(dv ? `${dv.dev_title} (${dv.version_label})` : "");
              setVariantId(dv?.variant_id ?? null);
              if (dv) setDesc(`${dv.dev_title} (${dv.version_label})`);
            }}
          />
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Description" required className="sm:col-span-2">
          <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Navy blazer · size 32" />
        </Field>
        <Field label="Qty" required>
          <NumberStepper uom={uom} min={1} value={qty} onChange={setQty} />
        </Field>
      </div>
      <SwitchRow label="Mark ready immediately" checked={ready} onChange={setReady} />
    </FormDialog>
  );
}

function AssignKitTaskDialog({ kit, onClose, onSaved }: { kit: SampleKitDetail; onClose: () => void; onSaved: () => void }) {
  const [designerId, setDesignerId] = useState<number | null>(null);
  const [headId, setHeadId] = useState<number | null>(null);
  const [dueDate, setDueDate] = useState(addDaysIso(todayIso(), 2) ?? "");
  const [title, setTitle] = useState(`Prepare sample kit ${kit.kit_no}`);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Assign sample tasks — ${kit.kit_no}`}
      size="md"
      submitLabel="Create tasks"
      disabled={!designerId && !headId}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/sample-kits/${kit.id}/tasks`,
          {
            designer_staff_id: designerId,
            head_staff_id: headId,
            due_date: dueDate || null,
            title: title.trim() || null,
          },
          { idempotencyKey },
        );
        onSaved();
        return r;
      }}
    >
      <Field label="Designer / Maker">
        <StaffSelect value={designerId} onChange={setDesignerId} />
      </Field>
      <Field label="Design Head (review/approval)">
        <StaffSelect value={headId} onChange={setHeadId} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Due date">
          <DateInput value={dueDate} presets={["today", "+7", "+30"]} onChange={setDueDate} />
        </Field>
        <Field label="Task title">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </div>
    </FormDialog>
  );
}
