import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowRight, BarChart3, CalendarClock, CalendarRange, Clock, FileText,
  Filter, Kanban, LayoutList, MapPin, MessageSquarePlus, Pencil, Phone, Plus, Printer, RotateCcw, School, ShoppingBag, Sparkles,
  Trophy, User, UserCheck, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { qty } from "@/lib/units";
import { FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { LocationSelect } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { MoreFilters } from "@/components/raymond/ListFilters";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { SearchInput } from "@/components/SearchInput";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, inr, inrCompact, todayIso } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { LeadPicker, MapsLink, orgLabel, type Lead, type Owner } from "./shared";
import {
  durationLabel, OPP_PATH, OPP_STAGES, oppNext, type OppSummary, type OppStage,
  type OpportunityDetail, type OpportunityLinkables, type OpportunityRow,
} from "./crmHelpers";
import { pathSteps } from "./LeadPath";

const NewLeadQuickDialog = lazy(() => import("./Leads").then((m) => ({ default: m.NewLeadQuickDialog })));
const LogContactAttemptDialog = lazy(() => import("./Leads").then((m) => ({ default: m.LogContactAttemptDialog })));

export interface OppPrefill {
  lead?: Lead | { id: number; name: string; est_value?: number | null; est_qty?: number | null; owner_user_id?: number | null; location_id?: number | null };
  season?: string;
}

/** C1 Season Opportunities tab — pipeline list/board by season, follow-ups due, D11 won rules & CRM reports. */
export function SeasonPipelineTab({
  onOpenOpp,
  onNewOpp,
}: {
  onOpenOpp: (id: number) => void;
  onNewOpp: (prefill?: OppPrefill) => void;
}) {
  const seasonsRes = useFetch<{ current_season: string; seasons: string[] }>("/opportunities/seasons");
  const owners = useFetch<Owner[]>("/leads/owners");
  const currentSeason = seasonsRes.data?.current_season ?? "";
  const seasons = useMemo(() => {
    const set = new Set<string>(seasonsRes.data?.seasons ?? []);
    if (currentSeason) set.add(currentSeason);
    return Array.from(set).sort().reverse();
  }, [seasonsRes.data, currentSeason]);

  const { can } = useAuth();
  const navigate = useNavigate();
  const canManage = can("leads.manage");
  const [view, setView] = useState<"list" | "board">("list");

  const list = useServerList<OpportunityRow, OppSummary>(listFetcher("/opportunities"), {
    defaultSort: "created",
    defaultDir: "desc",
    filterKeys: ["season", "stage", "owner_id", "location_id", "followup", "mine"],
  });

  const c = list.summary?.counts;
  const openValue = useMemo(() => {
    if (!list.summary?.value) return 0;
    return (["new", "contacted", "meeting_planned", "samples_presented", "quotation", "interested"] as const)
      .reduce((sum, k) => sum + (Number(list.summary?.value[k]) || 0), 0);
  }, [list.summary]);

  const boardByStage = useMemo(() => {
    const map = new Map<OppStage, OpportunityRow[]>();
    for (const s of OPP_STAGES) map.set(s, []);
    for (const row of list.rows) map.get(row.stage)?.push(row);
    return map;
  }, [list.rows]);

  const columns: Column<OpportunityRow>[] = [
    {
      key: "opp_no",
      label: "Opportunity",
      sortKey: "opp_no",
      render: (o) => (
        <div>
          <strong>{o.opp_no}</strong>
          <span className="block text-xs text-muted-foreground">{o.season}</span>
        </div>
      ),
    },
    {
      key: "lead_name",
      label: "School or customer",
      sortKey: "name",
      render: (o) => (
        <div>
          <p className="font-medium">{o.lead_name}</p>
          <p className="text-xs text-muted-foreground">
            {[o.lead_no, orgLabel(o.org_type), o.city, o.location_name].filter(Boolean).join(" · ")}
          </p>
        </div>
      ),
    },
    {
      key: "stage",
      label: "Stage",
      sortKey: "stage",
      render: (o) => (
        <div>
          <StatusBadge value={o.stage} />
          <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
            {o.days_in_stage} days here
          </span>
        </div>
      ),
    },
    {
      key: "value",
      label: "Est. value",
      sortKey: "value",
      align: "right",
      render: (o) => (
        <div>
          <p className="tabular-nums">{o.expected_value !== null ? inr(o.expected_value, 0) : "—"}</p>
          {o.expected_qty !== null && <p className="text-xs text-muted-foreground">{o.expected_qty} pcs</p>}
        </div>
      ),
    },
    {
      key: "next_action",
      label: "Next follow-up",
      sortKey: "followup",
      render: (o) => (
        <div>
          {o.next_action && <p className="text-xs">{o.next_action}</p>}
          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
            <span>{o.next_action_date ? formatDate(o.next_action_date) : "—"}</span>
            {o.overdue && <StatusBadge value="overdue" />}
          </div>
        </div>
      ),
    },
    {
      key: "links", minor: true,
      label: "Quotation / order",
      render: (o) => (
        <div className="text-xs space-y-0.5">
          {o.quote_no && <p className="font-mono text-foreground">{o.quote_no} {o.quote_total ? `· ${inr(o.quote_total, 0)}` : ""}</p>}
          {o.so_no && <p className="font-mono font-medium text-success">{o.so_no}</p>}
          {o.agreement_no && <p className="font-mono font-medium text-success">{o.agreement_no}</p>}
          {!o.quote_no && !o.so_no && !o.agreement_no && <span className="text-muted-foreground">—</span>}
        </div>
      ),
    },
    { key: "created", minor: true, label: "Created", sortKey: "created", render: (o) => <span className="text-xs tabular-nums">{formatDate(o.created_at)}</span> },
    { key: "owner", label: "Owner", render: (o) => o.owner_name ?? "—" },
  ];

  const mainFilter = (
    <FilterSelect
      icon={Filter}
      value={list.filters.stage}
      onChange={(v) => list.setFilter("stage", v === "all" ? "" : v)}
      allLabel={`All stages${c ? ` (${c.all ?? 0})` : ""}`}
      options={[
        { value: "open", label: `Open (${c?.open ?? 0})` },
        ...OPP_STAGES.map((s) => ({ value: s, label: `${statusLabel(s)} (${c?.[s] ?? 0})` })),
      ]}
    />
  );
  const moreFilters = [
    <FilterSelect
      key="season"
      icon={CalendarRange}
      value={list.filters.season}
      onChange={(v) => list.setFilter("season", v === "all" ? "" : v)}
      allLabel="All seasons"
      options={seasons.map((s) => ({ value: s, label: s === currentSeason ? `${s} (Current)` : s }))}
    />,
    <LocationSelect
      key="location"
      create={false}
      value={list.filters.location_id ? Number(list.filters.location_id) : null}
      onChange={(id) => list.setFilter("location_id", id ? String(id) : "")}
      placeholder="All locations"
    />,
    <FilterSelect
      key="owner"
      icon={User}
      value={list.filters.owner_id}
      onChange={(v) => list.setFilter("owner_id", v === "all" ? "" : v)}
      allLabel="Any owner"
      options={(owners.data ?? []).map((o) => ({ value: String(o.user_id), label: o.name }))}
    />,
    <label key="due" className="flex items-center gap-2 text-sm">
      <Checkbox checked={list.filters.followup === "due"} onCheckedChange={(v) => list.setFilter("followup", v === true ? "due" : "")} />
      <span>Follow-up due ({c?.followup_due ?? 0})</span>
    </label>,
    <label key="mine" className="flex items-center gap-2 text-sm">
      <Checkbox checked={list.filters.mine === "1"} onCheckedChange={(v) => list.setFilter("mine", v === true ? "1" : "")} />
      <span>Only my opportunities</span>
    </label>,
  ];
  const exportButton = (
      <ListExport
        list={list}
        spec={{
          key: "season-opportunities",
          title: "Season opportunities",
          columns: [
            { key: "opp_no", label: "Opp #", value: (r) => (r as OpportunityRow).opp_no },
            { key: "season", label: "Season", value: (r) => (r as OpportunityRow).season },
            { key: "lead_name", label: "School / Organization", value: (r) => (r as OpportunityRow).lead_name },
            { key: "lead_no", label: "Lead #", value: (r) => (r as OpportunityRow).lead_no },
            { key: "org_type", label: "Type", value: (r) => orgLabel((r as OpportunityRow).org_type) },
            { key: "city", label: "City", value: (r) => (r as OpportunityRow).city ?? "" },
            { key: "stage", label: "Stage", value: (r) => statusLabel((r as OpportunityRow).stage) },
            { key: "expected_value", label: "Est. value", value: (r) => (r as OpportunityRow).expected_value ?? "" },
            { key: "next_action_date", label: "Next follow-up", value: (r) => (r as OpportunityRow).next_action_date ?? "" },
            { key: "owner_name", label: "Owner", value: (r) => (r as OpportunityRow).owner_name ?? "" },
          ],
        }}
      />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Sparkles className="h-4 w-4 text-primary" />
          <span>One opportunity for each school and season. An opportunity is won when an order or agreement is linked.</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to="/reports/crm_pipeline"><BarChart3 className="h-3.5 w-3.5" /> Pipeline report</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/reports/crm_stage_times"><Clock className="h-3.5 w-3.5" /> Stage times report</Link>
          </Button>
          <SegmentedControl
            size="sm"
            value={view}
            onChange={(v) => setView(v)}
            ariaLabel="Pipeline view"
            options={[
              { value: "list", label: "List", icon: LayoutList },
              { value: "board", label: "Board", icon: Kanban },
            ]}
          />
        </div>
      </div>

      <FigureRow
        items={[
          { label: "Open opportunities", value: c?.open ?? "—" },
          { label: "Follow-ups due", value: c?.followup_due ?? "—", tone: (c?.followup_due ?? 0) > 0 ? "warn" : "default" },
          { label: "Open value", value: inrCompact(openValue) },
          { label: "Won value", value: inrCompact(Number(list.summary?.value?.won ?? 0)), tone: "good" },
        ]}
      />

      {view === "list" ? (
        <ListShell
          list={list}
          columns={columns}
          itemLabel="season opportunities"
          empty="No season opportunities match these filters"
          searchPlaceholder="Search opportunity, school, contact, city…"
          rowHref={(o) => `/teams/leads/opportunities/${o.id}`}
          rowLabel={(o) => o.opp_no}
          rowActions={(o) => (
            <>
              {canManage && <DropdownMenuItem onSelect={() => navigate(`/teams/leads/opportunities/${o.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => navigate(`/teams/leads/${o.lead_id}`)}><School className="h-4 w-4" /> Open lead</DropdownMenuItem>
            </>
          )}
          mainFilter={mainFilter}
          moreFilters={moreFilters}
          toolbar={exportButton}
        />
      ) : (
        <div className="rounded-xl border bg-card p-4 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              placeholder="Search opportunity, school…"
              value={list.search}
              onChange={(e) => list.setSearch(e.target.value)}
              containerClassName="w-full sm:w-64"
            />
            {mainFilter}
            <MoreFilters list={list} main={[mainFilter]} more={moreFilters} />
            <div className="ml-auto">{exportButton}</div>
            <Button variant="outline" size="sm" onClick={list.reload} disabled={list.loading}>
              <RotateCcw className="h-4 w-4" /> Refresh
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {OPP_STAGES.map((stage) => {
              const cards = boardByStage.get(stage) ?? [];
              return (
                <div key={stage} className="flex flex-col rounded-lg border bg-muted/25 p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-1 px-1">
                    <div className="flex items-center gap-1.5">
                      <StatusBadge value={stage} />
                      <span className="text-xs font-semibold tabular-nums text-muted-foreground">{cards.length}</span>
                    </div>
                    {Number(list.summary?.value?.[stage] ?? 0) > 0 && (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {inrCompact(Number(list.summary?.value?.[stage]))}
                      </span>
                    )}
                  </div>
                  <div className="space-y-2">
                    {cards.length === 0 ? (
                      <p className="py-5 text-center text-xs text-muted-foreground">No opportunities</p>
                    ) : (
                      cards.map((o) => (
                        <div
                          key={o.id}
                          onClick={() => onOpenOpp(o.id)}
                          className="cursor-pointer rounded-md border bg-card p-2.5 shadow-sm transition-colors hover:border-primary/50 space-y-1"
                        >
                          <div className="flex items-start justify-between gap-1">
                            <p className="text-sm font-medium leading-snug">{o.lead_name}</p>
                            <span className="shrink-0 font-mono text-xs text-muted-foreground">{o.opp_no}</span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {o.season}{o.city ? ` · ${o.city}` : ""}{o.owner_name ? ` · ${o.owner_name}` : ""}
                          </p>
                          {o.expected_value !== null && (
                            <p className="text-xs font-medium tabular-nums">{inr(o.expected_value, 0)}</p>
                          )}
                          {o.next_action_date && o.stage !== "won" && o.stage !== "lost" && (
                            <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                              <span>Next: {formatDate(o.next_action_date)}</span>
                              {o.overdue && <StatusBadge value="overdue" />}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Detailed drawer for a single season opportunity — timeline, activities, D11 win guard, quotations, showings, kits. */
export function OpportunityDrawer({
  id,
  onClose,
  onChanged,
  onNewQuote,
  onNewSeason,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
  onSelectOpp: (id: number) => void;
  onOpenLead: (leadId: number) => void;
  onOpenQuote: (quoteId: number) => void;
  onNewQuote: (opp: OpportunityDetail) => void;
  onNewSeason: (opp: OpportunityDetail) => void;
}) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const canManage = can("leads.manage");
  const { data: opp, loading, error, reload } = useRecord<OpportunityDetail & { school_id?: number | null }>("/opportunities", id);
  const [winOpen, setWinOpen] = useState(false);
  const [lostOpen, setLostOpen] = useState(false);
  const [actOpen, setActOpen] = useState(false);
  const [callOpen, setCallOpen] = useState(false);

  const refresh = () => {
    void reload();
    onChanged();
  };

  const next = opp ? oppNext(opp.stage) : null;
  const step: NextStep | null = !opp ? null
    : opp.stage === "won" ? { title: "This opportunity is won", detail: opp.so_no || opp.agreement_no ? `Closed by ${opp.so_no ?? opp.agreement_no}.` : "Nothing more to do.", action: null, done: true }
      : opp.stage === "lost" ? { title: "This opportunity is lost", detail: "Nothing more to do.", action: null, done: true }
        : next === "won" ? { title: "Close the opportunity", detail: "Link the confirmed sales order or the active school agreement.", action: "won" }
          : { title: opp.next_action || `Move it to ${statusLabel(next)} when that has happened`, detail: opp.next_action ? `Then move it to ${statusLabel(next)}.` : "Every move keeps its date.", action: "move" };

  const moveStage = async (to: OppStage) => {
    if (!opp) return;
    if (to === "won") {
      setWinOpen(true);
      return;
    }
    try {
      await api.post(`/opportunities/${opp.id}/stage`, { stage: to });
      toast.success(`Moved ${opp.opp_no} to ${statusLabel(to)}`);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const createSalesOrder = () => {
    if (!opp) return;
    navigate(`/sales/orders/new?party_id=${opp.party_id ?? ""}&quotation_id=${opp.quotation_id ?? ""}`, {
      state: {
        prefillParty: opp.party_id ? { id: opp.party_id, name: opp.party_name ?? opp.lead_name } : undefined,
        prefillSchoolId: opp.school_id ?? undefined,
        prefillChannel: opp.org_type === "school" || opp.school_id ? "school" : "wholesale",
      },
    });
  };

  const createSchoolAgreement = () => {
    if (!opp) return;
    navigate(`/schools/agreements/new?school_id=${opp.school_id ?? ""}`, {
      state: {
        school_id: opp.school_id,
      },
    });
  };

  return (
    <>
      <RecordDrawer
        open={id !== null}
        onOpenChange={(o) => !o && onClose()}
        loading={loading}
        error={error}
        wide
        title={opp ? `${opp.opp_no} — ${opp.lead_name}` : "Season opportunity"}
        icon={Trophy}
        eyebrow={opp ? `Season ${opp.season}` : undefined}
        badge={opp && <StatusBadge value={opp.stage} />}
        subtitle={opp && [orgLabel(opp.org_type), opp.city].filter(Boolean).join(" · ")}
        facts={opp ? [
          ...(opp.phone ? [{ icon: Phone, label: "Phone", value: opp.phone, href: `tel:${opp.phone}` }] : []),
          { icon: CalendarClock, label: "Next follow-up", value: <span className={opp.overdue ? "font-semibold text-destructive" : undefined}>{opp.next_action_date ? formatDate(opp.next_action_date) : "Not set"}{opp.overdue ? " (late)" : ""}</span> },
          { icon: User, label: "Owner", value: opp.owner_name ?? "Nobody yet" },
          ...(opp.location_name ? [{ icon: MapPin, label: "Location", value: opp.location_name }] : []),
        ] : undefined}
        figures={opp ? [
          { label: "Expected value", value: opp.expected_value !== null ? inr(opp.expected_value) : "—", sub: "for this season" },
          { label: "Expected quantity", value: opp.expected_qty !== null ? qty(opp.expected_qty, "pc") : "—", sub: "pieces" },
          { label: "Days in this stage", value: qty(opp.days_in_stage), sub: statusLabel(opp.stage) },
          { label: "Quotations", value: qty(opp.quotations?.length ?? 0), sub: opp.quote_no ? `${opp.quote_no}${opp.quote_total ? ` · ${inr(opp.quote_total)}` : ""}` : opp.quotations?.length ? opp.quotations[0].quote_no : "none yet" },
        ] : undefined}
        next={opp && step ? <NextStepBanner step={step} action={canManage ? (
          step.action === "won" ? <Button onClick={() => setWinOpen(true)}><Trophy className="h-4 w-4" /> Mark won</Button>
            : step.action === "move" && next ? <Button onClick={() => void moveStage(next)}>Move to {statusLabel(next)} <ArrowRight className="h-4 w-4" /></Button> : undefined
        ) : undefined} /> : undefined}
        side={opp ? <>
          <Panel title="Details">
            <Facts cols={2} items={[
              ["Lead", <Link key="lead" className="text-primary hover:underline" to={`/teams/leads/${opp.lead_id}`}>{opp.lead_no}</Link>],
              ["Contact", opp.party_id ? `${opp.party_name} (${opp.party_code})` : null],
              ["Next action", opp.next_action],
              ["Sales order", opp.sales_order_id ? <Link className="text-primary hover:underline" to={`/sales/orders/${opp.sales_order_id}`}>{opp.so_no}</Link> : null],
              ["School agreement", opp.school_agreement_id ? <Link className="text-primary hover:underline" to={`/schools/agreements/${opp.school_agreement_id}`}>{opp.agreement_no}</Link> : null],
            ]} />
          </Panel>
          {opp.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{opp.notes}</p></Panel>}
        </> : undefined}
        actions={<>
{opp && (<>{canManage && (<>{["quotation", "interested", "won"].includes(opp.stage) && (
  <>
    <Button size="sm" variant="outline" onClick={createSalesOrder}>
      <ShoppingBag className="h-3.5 w-3.5" /> Create Sales Order
    </Button>
    {(opp.org_type === "school" || opp.school_id) && (
      <Button size="sm" variant="outline" onClick={createSchoolAgreement}>
        <School className="h-3.5 w-3.5" /> Create School Agreement
      </Button>
    )}
  </>
)}
{opp.stage !== "won" && opp.stage !== "lost" && next !== "won" && (<Button size="sm" variant="outline" onClick={() => setWinOpen(true)}>
                        <Trophy className="h-3.5 w-3.5" /> Mark won
                      </Button>)}</>)}</>)}
{(opp) && <>{opp && (<><Button size="sm" variant="outline" asChild>
                <Link to={`/teams/leads/${opp.lead_id}`}>Open lead ({opp.lead_no})</Link>
              </Button>
{canManage && (<><Button size="sm" variant="outline" onClick={() => navigate(`/teams/leads/opportunities/${opp.id}/edit`)}>Edit</Button>
<Button size="sm" variant="outline" onClick={() => setActOpen(true)}>
                    <MessageSquarePlus className="h-3.5 w-3.5" /> Log activity
                  </Button>
<Button size="sm" variant="outline" onClick={() => setCallOpen(true)}>
                    <Phone className="h-3.5 w-3.5" /> Log call / contact
                  </Button>
<Button size="sm" variant="outline" onClick={() => onNewQuote(opp)}>
                    <FileText className="h-3.5 w-3.5" /> New quote
                  </Button>
{opp.stage !== "won" && opp.stage !== "lost" && (<><Button size="sm" variant="destructiveOutline" onClick={() => setLostOpen(true)}>
                        <XCircle className="h-3.5 w-3.5" /> Lost
                      </Button></>)}</>)}</>)}</>}
</>}
      >
        {opp && (
          <>
            <Pipeline title="Opportunity progress" label="Opportunity progress" steps={pathSteps(OPP_PATH, opp.stage, { events: opp.events, stopped: opp.lost_reason })} />
            <DrawerSection title={`Quotations (${opp.quotations?.length ?? 0})`}>
              <MiniTable
                rows={opp.quotations ?? []}
                empty="No quotations linked to this season yet."
                columns={[
                  {
                    label: "Quote #",
                    render: (q) => (
                      <Link className="font-mono text-xs font-medium text-primary hover:underline" to={`/teams/leads/quotations/${q.id}`}>
                        {q.quote_no}
                      </Link>
                    ),
                  },
                  { label: "Date", render: (q) => formatDate(q.quote_date) },
                  { label: "Status", render: (q) => <StatusBadge value={q.status} /> },
                  { label: "Total", align: "right", render: (q) => inr(q.total) },
                  {
                    label: "",
                    align: "right",
                    render: (q) => (
                      <Button asChild size="sm" variant="outline" aria-label="Print quotation">
                        <Link to={`/print/quotations/${q.id}`}><Printer className="h-3.5 w-3.5" /></Link>
                      </Button>
                    ),
                  },
                ]}
              />
            </DrawerSection>

            {opp.sample_kits?.length > 0 && (
              <DrawerSection title={`Sample kits (${opp.sample_kits.length})`}>
                <MiniTable
                  rows={opp.sample_kits}
                  columns={[
                    {
                      label: "Kit #",
                      render: (k) => (
                        <Link to={`/teams/sample-kits/${k.id}`} className="font-mono text-xs font-medium text-primary hover:underline">
                          {k.kit_no}
                        </Link>
                      ),
                    },
                    { label: "Kit name", render: (k) => k.name },
                    { label: "Status", render: (k) => <StatusBadge value={k.status} /> },
                    { label: "Due return", render: (k) => formatDate(k.expected_return_date) },
                  ]}
                />
              </DrawerSection>
            )}

            {opp.showings?.length > 0 && (
              <DrawerSection title={`Sample showings (${opp.showings.length})`}>
                <MiniTable
                  rows={opp.showings}
                  columns={[
                    { label: "Shown on", render: (s) => formatDate(s.shown_on) },
                    { label: "Sample version", render: (s) => s.version_label ?? "—" },
                    { label: "Outcome", render: (s) => <StatusBadge value={s.outcome} /> },
                    { label: "Feedback", render: (s) => s.feedback ?? "—" },
                  ]}
                />
              </DrawerSection>
            )}

            {opp.visits?.length > 0 && (
              <DrawerSection title={`Field visits (${opp.visits.length})`}>
                <MiniTable
                  rows={opp.visits}
                  columns={[
                    { label: "When", render: (v) => formatDateTime(v.visited_at) },
                    { label: "Agent", render: (v) => v.agent_name },
                    { label: "Purpose and result", render: (v) => [v.purpose, v.outcome].filter(Boolean).join(" — ") || "—" },
                    { label: "GPS", render: (v) => <MapsLink lat={v.lat} lng={v.lng} /> },
                  ]}
                />
              </DrawerSection>
            )}
            <DrawerSection
              title={`What happened (${opp.events?.length ?? 0})`}
              action={canManage && (
                <Button size="sm" variant="outline" onClick={() => setActOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> Activity
                </Button>
              )}
            >
              {!opp.events?.length ? (
                <p className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">No history yet.</p>
              ) : (
                <ol className="divide-y rounded-lg border">
                  {opp.events.map((ev) => {
                    const dur = durationLabel(ev.seconds_in_from);
                    return (
                      <li key={ev.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-sm">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                              {ev.event_type.replace(/_/g, " ")}
                            </span>
                            {ev.from_stage && (
                              <>
                                <StatusBadge value={ev.from_stage} />
                                <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                              </>
                            )}
                            {ev.to_stage && <StatusBadge value={ev.to_stage} />}
                            {dur && (
                              <span className="text-xs text-muted-foreground tabular-nums">(after {dur})</span>
                            )}
                          </div>
                          {ev.note && !/^Progressed to \w+$/.test(ev.note) && <p className="text-xs">{ev.note}</p>}
                        </div>
                        <div className="shrink-0 text-right text-xs text-muted-foreground">
                          <p className="tabular-nums">{formatDateTime(ev.at)}</p>
                          {ev.by_name && <p>by {ev.by_name}</p>}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </DrawerSection>
            <DrawerSection
              title={`Calls and messages (${opp.contact_attempts?.length ?? 0})`}
              action={canManage && (
                <Button size="sm" variant="outline" onClick={() => setCallOpen(true)}>
                  <Phone className="h-3.5 w-3.5" /> Log call / contact
                </Button>
              )}
            >
              <MiniTable
                rows={opp.contact_attempts ?? []}
                empty="No call or WhatsApp attempts logged yet."
                columns={[
                  { label: "When", render: (a) => formatDateTime(a.created_at) },
                  { label: "Channel", render: (a) => a.channel },
                  { label: "Result", render: (a) => <StatusBadge value={a.result} /> },
                  { label: "Note", render: (a) => a.note ?? "—" },
                  { label: "By", render: (a) => a.by_name ?? "—" },
                ]}
              />
            </DrawerSection>
            <DrawerSection
              title={`Other seasons for ${opp.lead_name} (${opp.other_seasons?.length ?? 0})`}
              action={canManage && (
                <Button size="sm" variant="outline" onClick={() => onNewSeason(opp)}>
                  <Plus className="h-3.5 w-3.5" /> New season
                </Button>
              )}
            >
              {!opp.other_seasons?.length ? (
                <p className="text-xs text-muted-foreground">No other seasons recorded for this lead yet.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {opp.other_seasons.map((s) => (
                    <Link
                      key={s.id}
                      to={`/teams/leads/opportunities/${s.id}`}
                      className="flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-xs hover:border-primary"
                    >
                      <span className="font-mono font-semibold">{s.season}</span>
                      <span className="text-muted-foreground">{s.opp_no}</span>
                      <StatusBadge value={s.stage} />
                    </Link>
                  ))}
                </div>
              )}
            </DrawerSection>
          </>
        )}
      </RecordDrawer>

      {winOpen && opp && (
        <WinOpportunityDialog opp={opp} onClose={() => setWinOpen(false)} onSaved={refresh} />
      )}

      {lostOpen && opp && (
        <ReasonDialog
          title={`Mark lost — ${opp.opp_no}`}
          submit="Mark lost"
          label="Why was this opportunity lost?"
          description="The reason helps with the next season."
          onClose={() => setLostOpen(false)}
          onSubmit={async (reason) => {
            const r = await api.post(`/opportunities/${opp.id}/stage`, { stage: "lost", lost_reason: reason });
            refresh();
            return r;
          }}
        />
      )}

      {actOpen && opp && (
        <LogOppActivityDialog opp={opp} onClose={() => setActOpen(false)} onSaved={refresh} />
      )}

      {callOpen && opp && (
        <Suspense fallback={null}>
          <LogContactAttemptDialog
            leadId={opp.lead_id}
            leadName={opp.lead_name}
            phone={opp.phone}
            onClose={() => setCallOpen(false)}
            onSaved={() => { setCallOpen(false); refresh(); }}
          />
        </Suspense>
      )}
    </>
  );
}

/** D11 Won Guard Dialog — must link a confirmed Sales Order or an active School Agreement. */
function WinOpportunityDialog({
  opp,
  onClose,
  onSaved,
}: {
  opp: OpportunityDetail & { school_id?: number | null };
  onClose: () => void;
  onSaved: () => void;
}) {
  const navigate = useNavigate();
  const { data: links, loading, reload: reloadLinks } = useFetch<OpportunityLinkables & { needs_contact?: boolean }>(`/opportunities/${opp.id}/linkables`);
  const [linkType, setLinkType] = useState<"sales_order" | "school_agreement">("sales_order");
  const [soId, setSoId] = useState<string>(opp.sales_order_id ? String(opp.sales_order_id) : "");
  const [agrId, setAgrId] = useState<string>(opp.school_agreement_id ? String(opp.school_agreement_id) : "");
  const [note, setNote] = useState("");
  const [converting, setConverting] = useState(false);

  useEffect(() => {
    if (!links) return;
    if (!links.sales_orders.length && links.school_agreements.length) {
      setLinkType("school_agreement");
    }
  }, [links]);

  const convertLeadNow = async () => {
    if (converting) return;
    setConverting(true);
    try {
      const r = await api.post(`/leads/${opp.lead_id}/convert`, {});
      toast.success(r.message || "Contact & School created");
      void reloadLinks();
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setConverting(false);
    }
  };

  const soOpts = (links?.sales_orders ?? []).map((o) => ({
    value: String(o.id),
    label: `${o.so_no} · ${o.party_name ?? o.school_name ?? ""} · ${inr(o.total, 0)} (${statusLabel(o.status)})`,
  }));
  const agrOpts = (links?.school_agreements ?? []).map((a) => ({
    value: String(a.id),
    label: `${a.agreement_no} · ${a.school_name} (${formatDate(a.start_date)} – ${formatDate(a.end_date)})`,
  }));

  const needsContact = Boolean(!opp.party_id || links?.needs_contact);

  const hasValidChoice =
    (linkType === "sales_order" && Number(soId) > 0) ||
    (linkType === "school_agreement" && Number(agrId) > 0);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Mark won — ${opp.opp_no}`}
      description="An opportunity is won only when it is linked to a confirmed sales order or an active school agreement."
      size="sm"
      submitLabel="Confirm & mark won"
      disabled={loading || !hasValidChoice}
      onSubmit={async () => {
        const r = await api.post(`/opportunities/${opp.id}/stage`, {
          stage: "won",
          sales_order_id: linkType === "sales_order" ? Number(soId) : null,
          school_agreement_id: linkType === "school_agreement" ? Number(agrId) : null,
          note: note.trim() || null,
        });
        onSaved();
        return r;
      }}
    >
      {needsContact && (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-foreground">
          <p className="font-medium">
            This lead has not been converted to a Contact{opp.org_type === "school" ? " / School" : ""} yet.
          </p>
          <p>
            Convert it first so a confirmed Sales Order or active School Agreement can be made and linked.
          </p>
          <Button type="button" size="sm" disabled={converting} onClick={() => void convertLeadNow()}>
            <UserCheck className="h-3.5 w-3.5" /> {converting ? "Converting…" : `Create Contact${opp.org_type === "school" ? " & School" : ""} now`}
          </Button>
        </div>
      )}

      <SegmentedControl
        size="sm"
        value={linkType}
        onChange={(v) => setLinkType(v)}
        ariaLabel="Proof of order"
        options={[
          { value: "sales_order", label: `Confirmed Sales Order (${soOpts.length})` },
          { value: "school_agreement", label: `Active School Agreement (${agrOpts.length})` },
        ]}
      />

      {linkType === "sales_order" ? (
        <Field label="Confirmed Sales Order" required>
          {soOpts.length ? (
            <NativeSelect value={soId} onChange={setSoId} placeholder="Select sales order…" options={soOpts} />
          ) : (
            <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
              <p>No confirmed sales orders found for this lead/contact. Confirm the Sales Order first or switch to School Agreement.</p>
              {!needsContact && (
                <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/sales/orders/new?party_id=${opp.party_id ?? ""}`)}>
                  <ShoppingBag className="h-3.5 w-3.5" /> Create Sales Order
                </Button>
              )}
            </div>
          )}
        </Field>
      ) : (
        <Field label="Active School Agreement" required>
          {agrOpts.length ? (
            <NativeSelect value={agrId} onChange={setAgrId} placeholder="Select active agreement…" options={agrOpts} />
          ) : (
            <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
              <p>No active school agreements found for this lead/school. Create or activate one under Schools → Agreements first.</p>
              {!needsContact && (
                <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/schools/agreements/new?school_id=${opp.school_id ?? ""}`)}>
                  <School className="h-3.5 w-3.5" /> Create School Agreement
                </Button>
              )}
            </div>
          )}
        </Field>
      )}

      <Field label="Closing note">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Signed term details, expected dispatch" />
      </Field>

      <Checks items={["A won quotation moves the opportunity to Interested. Only a confirmed sales order or active agreement closes it as won."]} />
    </FormDialog>
  );
}

function LogOppActivityDialog({ opp, onClose, onSaved }: { opp: OpportunityDetail; onClose: () => void; onSaved: () => void }) {
  const [eventType, setEventType] = useState<"meeting" | "sample_shown" | "followup" | "note">("meeting");
  const [note, setNote] = useState("");
  const [nextAction, setNextAction] = useState(opp.next_action ?? "");
  const [nextDate, setNextDate] = useState(opp.next_action_date ?? addDaysIso(todayIso(), 3) ?? "");
  const [advanceStage, setAdvanceStage] = useState(true);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Log activity — ${opp.opp_no}`}
      description={opp.lead_name}
      size="md"
      submitLabel="Save activity"
      onSubmit={async () => {
        const r = await api.post(`/opportunities/${opp.id}/activities`, {
          event_type: eventType,
          note: note.trim(),
          next_action: nextAction.trim() || null,
          next_action_date: nextDate || null,
          advance_stage: advanceStage,
        });
        onSaved();
        return r;
      }}
    >
      <Field label="Activity type">
        <ChoiceChips
          value={eventType}
          onChange={(v) => setEventType(v as typeof eventType)}
          options={[
            { value: "meeting", label: "Meeting" },
            { value: "sample_shown", label: "Samples shown" },
            { value: "followup", label: "Follow-up" },
            { value: "note", label: "Note" },
          ]}
        />
      </Field>
      <Field label="Details / summary" required>
        <Textarea autoFocus rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Met correspondent, reviewed uniform styles" />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Next action">
          <Input value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder="e.g. Prepare size-wise quotation" />
        </Field>
        <Field label="Next follow-up date">
          <DateInput value={nextDate} presets={["today", "+7", "+30"]} onChange={setNextDate} />
        </Field>
      </div>
      {(eventType === "meeting" || eventType === "sample_shown") && (
        <SwitchRow label="Move the opportunity to the next stage" checked={advanceStage} onChange={setAdvanceStage} />
      )}
    </FormDialog>
  );
}

export function EditOppDialog({
  opp,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  opp: OpportunityDetail;
  onClose: () => void;
  onSaved: (id?: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const owners = useFetch<Owner[]>("/leads/owners");
  const [expectedValue, setExpectedValue] = useState(opp.expected_value !== null ? String(opp.expected_value) : "");
  const [expectedQty, setExpectedQty] = useState(opp.expected_qty !== null ? String(opp.expected_qty) : "");
  const [ownerId, setOwnerId] = useState<number | null>(opp.owner_user_id);
  const [locationId, setLocationId] = useState<number | null>(opp.location_id);
  const [nextAction, setNextAction] = useState(opp.next_action ?? "");
  const [nextDate, setNextDate] = useState(opp.next_action_date ?? "");
  const [notes, setNotes] = useState(opp.notes ?? "");

  const snapshot = JSON.stringify({ expectedValue, expectedQty, ownerId, locationId, nextAction, nextDate, notes });
  const [baseline] = useState(snapshot);
  useEffect(() => {
    onDirtyChange?.(snapshot !== baseline);
  }, [snapshot, baseline, onDirtyChange]);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${opp.opp_no}`}
      description={`${opp.lead_name} · ${opp.season}`}
      size="lg"
      submitLabel="Save changes"
      onSubmit={async () => {
        const r = await api.put(`/opportunities/${opp.id}`, {
          version: opp.version,
          expected_value: expectedValue ? Number(expectedValue) : null,
          expected_qty: expectedQty ? Number(expectedQty) : null,
          owner_user_id: ownerId,
          location_id: locationId,
          next_action: nextAction.trim() || null,
          next_action_date: nextDate || null,
          notes: notes.trim() || null,
        });
        onSaved(opp.id);
        return r;
      }}
    >
      <FieldGroup title="Opportunity" cols={2}>
        <Field label="Expected value">
          <MoneyInput value={expectedValue} onChange={setExpectedValue} />
        </Field>
        <Field label="Expected quantity">
          <NumberStepper value={expectedQty} onChange={setExpectedQty} uom="pc" step={50} />
        </Field>
        <Field label="Owner">
          <NativeSelect
            value={ownerId ?? ""}
            onChange={(v) => setOwnerId(v ? Number(v) : null)}
            placeholder="Unassigned"
            options={(owners.data ?? []).map((o) => ({ value: o.user_id, label: o.name }))}
          />
        </Field>
        <Field label="Location">
          <LocationSelect value={locationId} onChange={setLocationId} placeholder="Select location…" />
        </Field>
      </FieldGroup>
      <FieldGroup title="Follow-up and notes" cols={2}>
        <Field label="Next action">
          <Input value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
        </Field>
        <Field label="Next follow-up date">
          <DateInput value={nextDate} presets={["today", "+7", "+30"]} onChange={setNextDate} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** Dialog to open a new season opportunity for a lead without overwriting prior seasons. */
export function OppFormDialog({
  prefill,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  prefill: OppPrefill;
  onClose: () => void;
  onSaved: (created?: OpportunityRow) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { can } = useAuth();
  const seasonsRes = useFetch<{ current_season: string; seasons: string[] }>("/opportunities/seasons");
  const owners = useFetch<Owner[]>("/leads/owners");
  const [newLeadTyped, setNewLeadTyped] = useState<string | null>(null);
  const [leadId, setLeadId] = useState<number | null>(prefill.lead?.id ?? null);
  const [leadLabel, setLeadLabel] = useState<string | null>(prefill.lead?.name ?? null);
  const [seasonOverride, setSeasonOverride] = useState<string | null>(null);
  const defaultSeason = prefill.season || seasonsRes.data?.current_season || "2026-27";
  const season = seasonOverride ?? defaultSeason;
  const [expectedValue, setExpectedValue] = useState(
    prefill.lead?.est_value !== null && prefill.lead?.est_value !== undefined ? String(prefill.lead.est_value) : "",
  );
  const [expectedQty, setExpectedQty] = useState(
    prefill.lead?.est_qty !== null && prefill.lead?.est_qty !== undefined ? String(prefill.lead.est_qty) : "",
  );
  const [ownerId, setOwnerId] = useState<number | null>(prefill.lead?.owner_user_id ?? null);
  const [locationId, setLocationId] = useState<number | null>(
    prefill.lead && "location_id" in prefill.lead ? (prefill.lead.location_id ?? null) : null,
  );
  const [nextAction, setNextAction] = useState("Introductory call for new season");
  const [nextDate, setNextDate] = useState(() => addDaysIso(todayIso(), 3) ?? "");
  const [notes, setNotes] = useState("");

  const snapshot = JSON.stringify({ leadId, seasonOverride, expectedValue, expectedQty, ownerId, locationId, nextAction, nextDate, notes });
  const [baseline] = useState(snapshot);
  useEffect(() => {
    onDirtyChange?.(snapshot !== baseline);
  }, [snapshot, baseline, onDirtyChange]);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New season opportunity"
      description="Each season has its own opportunity. Earlier seasons stay as they are."
      size="lg"
      submitLabel="Create opportunity"
      disabled={!leadId || !season.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<OpportunityRow>(
          "/opportunities",
          {
            lead_id: leadId,
            season: season.trim(),
            expected_value: expectedValue ? Number(expectedValue) : null,
            expected_qty: expectedQty ? Number(expectedQty) : null,
            owner_user_id: ownerId,
            location_id: locationId,
            next_action: nextAction.trim() || null,
            next_action_date: nextDate || null,
            notes: notes.trim() || null,
          },
          { idempotencyKey },
        );
        onSaved(r.data);
        return r;
      }}
    >
      <FieldGroup title="Lead and season" cols={2}>
        <Field label="Lead / School" required className="sm:col-span-2">
          <LeadPicker
            value={leadId}
            selectedLabel={leadLabel}
            action={can("leads.manage") ? { label: "New lead", icon: <Plus className="h-4 w-4" />, onSelect: (typed) => setNewLeadTyped(typed) } : undefined}
            onChange={(l) => {
              setLeadId(l?.id ?? null);
              setLeadLabel(l?.name ?? null);
              if (l?.est_value !== null && l?.est_value !== undefined && !expectedValue) setExpectedValue(String(l.est_value));
              if (l?.est_qty !== null && l?.est_qty !== undefined && !expectedQty) setExpectedQty(String(l.est_qty));
            }}
          />
          {newLeadTyped !== null && (
            <Suspense fallback={null}>
              <NewLeadQuickDialog
                typed={newLeadTyped}
                onClose={() => setNewLeadTyped(null)}
                onSaved={(created) => {
                  if (!created) return;
                  setLeadId(created.id);
                  setLeadLabel(created.name);
                  if (created.est_value !== null && created.est_value !== undefined && !expectedValue) setExpectedValue(String(created.est_value));
                  if (created.est_qty !== null && created.est_qty !== undefined && !expectedQty) setExpectedQty(String(created.est_qty));
                  if (created.owner_user_id && !ownerId) setOwnerId(created.owner_user_id);
                  if (created.location_id && !locationId) setLocationId(created.location_id);
                }}
              />
            </Suspense>
          )}
        </Field>
        <Field label="Academic season" required hint="e.g. 2026-27 or 2027-28">
          <Input className="max-w-[10rem]" value={season} onChange={(e) => setSeasonOverride(e.target.value)} placeholder="e.g. 2026-27" />
        </Field>
        <Field label="Location">
          <LocationSelect value={locationId} onChange={setLocationId} placeholder="Same as lead / choose…" />
        </Field>
      </FieldGroup>

      <FieldGroup title="Follow-up" cols={2}>
        <Field label="Follow-up date">
          <DateInput value={nextDate} presets={["today", "+7", "+30"]} onChange={setNextDate} />
        </Field>
        <Field label="Owner">
          <NativeSelect
            value={ownerId ?? ""}
            onChange={(v) => setOwnerId(v ? Number(v) : null)}
            placeholder="Assign to me"
            options={(owners.data ?? []).map((o) => ({ value: o.user_id, label: o.name }))}
          />
        </Field>
        <Field label="Next action" className="sm:col-span-2">
          <Input value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
        </Field>
      </FieldGroup>

      <FieldGroup title="More details" cols={2} collapsible summary={[expectedValue && inr(Number(expectedValue), 0), expectedQty && `${expectedQty} pcs`, notes && "has notes"].filter(Boolean).join(" · ") || "Value, quantity, notes"}>
        <Field label="Expected value">
          <MoneyInput value={expectedValue} onChange={setExpectedValue} />
        </Field>
        <Field label="Expected quantity">
          <NumberStepper value={expectedQty} onChange={setExpectedQty} uom="pc" step={50} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}
