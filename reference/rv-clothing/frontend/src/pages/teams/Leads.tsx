import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, Building2, CalendarClock, CalendarRange, CheckCircle2, Copy, FileText, Filter, Layers, MapPin, Pencil,
  Phone, Plus, Printer, RotateCcw, School, Send, ShoppingBag, User, UserCheck, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { LineEditor } from "@/components/erp/LineEditor";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { LocationSelect, PartyPicker, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { MoreFilters } from "@/components/raymond/ListFilters";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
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
import {
  gstSplit, LEAD_PATH, LEAD_SOURCES, LEAD_STAGES, LeadPicker, MapsLink, nextStage, ORG_TYPES, orgLabel,
  prevStage, quoteTotals, sourceLabel, type Lead, type LeadStage, type LeadSummary, type Owner, type Quotation,
} from "./shared";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { qty } from "@/lib/units";
import { OpportunityPicker } from "./crmShared";
import type { LeadAttemptRow, OpportunityRow } from "./crmHelpers";
import { pathSteps } from "./LeadPath";
import { SeasonPipelineTab } from "./SeasonOpportunities";

type Tab = "seasons" | "board" | "list" | "quotations";

export type LeadV2 = Lead & {
  school_id?: number | null;
  marketing_opt_in?: boolean;
  location_id?: number | null;
  location_name?: string | null;
  current_opportunity_id?: number | null;
  current_opp_no?: string | null;
  current_opp_season?: string | null;
  current_opp_stage?: string | null;
  opportunities?: OpportunityRow[];
  contact_attempts?: LeadAttemptRow[];
};

export type QuotationV2 = Quotation & {
  school_id?: number | null;
  lead_org_type?: string | null;
  opportunity_id?: number | null;
  opp_no?: string | null;
  opp_season?: string | null;
  parent_quotation_id?: number | null;
  parent_quote_no?: string | null;
  revision_no?: number;
  declined_reason?: string | null;
  revisions?: { id: number; quote_no: string; revision_no: number; status: string; total: number; quote_date: string }[];
};

const CONVERTIBLE_STAGES: LeadStage[] = ["visited", "quoted", "negotiation", "won"];
// eslint-disable-next-line react-refresh/only-export-components
export const canConvertLead = (l: Pick<Lead, "stage" | "party_id">) =>
  !l.party_id && CONVERTIBLE_STAGES.includes(l.stage);

interface QuotationRow {
  id: number; quote_no: string; lead_id: number | null; party_id: number | null; opportunity_id?: number | null; opp_no?: string | null; opp_season?: string | null;
  quote_date: string; valid_until: string;
  status: "draft" | "sent" | "won" | "declined" | "expired"; subtotal: number; tax: number; total: number;
  customer_name: string; lead_no: string | null; created_by_name: string | null; line_count: number;
}

/** TM-03 Leads & Quotations — seasonal opportunities, pipeline board, GST-inclusive quotations and lead-to-contact conversion. */
export default function Leads() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const paramTab = params.get("tab") as Tab | null;
  const paramOpp = params.get("opp");
  const [tab, setTabState] = useState<Tab>(
    paramTab && ["seasons", "board", "list", "quotations"].includes(paramTab)
      ? paramTab
      : paramOpp
        ? "seasons"
        : "board",
  );
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  useOpenRedirect((id) => paramTab === "quotations" ? `/teams/leads/quotations/${id}` : paramTab === "seasons" ? `/teams/leads/opportunities/${id}` : `/teams/leads/${id}`);
  const [lostLead, setLostLead] = useState<Lead | null>(null);
  const [convertingLead, setConvertingLead] = useState<Lead | null>(null);

  useEffect(() => {
    const pTab = params.get("tab") as Tab | null;
    if (pTab && ["seasons", "board", "list", "quotations"].includes(pTab)) setTabState(pTab);
    const opp = Number(params.get("opp"));
    if (opp > 0) navigate(`/teams/leads/opportunities/${opp}`, { replace: true });
  }, [params, navigate]);

  const setTab = (next: Tab) => {
    setTabState(next);
    const p = new URLSearchParams(params);
    p.set("tab", next);
    p.delete("open");
    p.delete("opp");
    setParams(p, { replace: true });
  };

  const canManage = can("leads.manage");

  return (
    <Screen code="TM-03" title="Leads & Quotations" description="Schools, colleges, hospitals and hostels: from the first contact to the quotation and the order."
      actions={canManage && (
        <>
          <Button variant="outline" onClick={() => navigate("/teams/leads/opportunities/new")}><CalendarRange className="h-4 w-4" /> New season opportunity</Button>
          <Button variant="outline" onClick={() => navigate("/teams/leads/quotations/new")}><FileText className="h-4 w-4" /> New quotation</Button>
          <Button onClick={() => navigate("/teams/leads/new")}><Plus className="h-4 w-4" /> New lead</Button>
        </>
      )}>
      <div>
        <ListTabs ariaLabel="Leads and quotations views" value={tab} onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "seasons", label: "Season opportunities" },
            { value: "board", label: "Leads board" },
            { value: "list", label: "Leads list" },
            { value: "quotations", label: "Quotations" },
          ]} />
        {tab === "seasons" && (
          <SeasonPipelineTab
            key={version}
            onOpenOpp={(id) => navigate(`/teams/leads/opportunities/${id}`)}
            onNewOpp={(pre) => navigate("/teams/leads/opportunities/new", { state: { prefill: pre ?? {} } })}
          />
        )}
        {tab === "board" && (
          <div data-list-card="" className="rounded-xl border bg-card shadow-sm">
            <BoardTab key={version}
              onOpenLead={(id) => navigate(`/teams/leads/${id}`)}
              onNewQuote={(l) => navigate("/teams/leads/quotations/new", { state: { prefillLead: l } })}
              onLost={setLostLead}
              onConvert={setConvertingLead}
              onMoved={bump} />
          </div>
        )}
        {tab === "list" && (
          <ListTab key={version} />
        )}
        {tab === "quotations" && (
          <QuotationsTab key={version} />
        )}
      </div>

      {lostLead && <LostLeadDialog lead={lostLead} onClose={() => setLostLead(null)} onSaved={bump} />}
      {convertingLead && <ConvertLeadDialog lead={convertingLead} onClose={() => setConvertingLead(null)} onSaved={bump} />}
    </Screen>
  );
}

// ── Pipeline Board ────────────────────────────────────────────────────────────

function BoardTab({
  onOpenLead, onNewQuote, onLost, onConvert, onMoved,
}: {
  onOpenLead: (id: number) => void;
  onNewQuote: (l: Lead) => void;
  onLost: (l: Lead) => void;
  onConvert: (l: Lead) => void;
  onMoved: () => void;
}) {
  const { can } = useAuth();
  const canManage = can("leads.manage");
  const [search, setSearch] = useState("");
  const [orgType, setOrgType] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [source, setSource] = useState("");
  const [locationId, setLocationId] = useState<number | null>(null);
  const [dueOnly, setDueOnly] = useState(false);
  const [mineOnly, setMineOnly] = useState(false);
  const owners = useFetch<Owner[]>("/leads/owners");

  const list = useServerList<LeadV2, LeadSummary>(
    listFetcher("/leads", {
      per_page: 200,
      org_type: orgType || undefined,
      owner_id: ownerId || undefined,
      source: source || undefined,
      location_id: locationId ?? undefined,
      followup: dueOnly ? "due" : undefined,
      mine: mineOnly ? 1 : undefined,
    }),
    { defaultSort: "updated", defaultDir: "desc" },
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.rows.filter((l) => {
      if (orgType && l.org_type !== orgType) return false;
      if (ownerId && String(l.owner_user_id ?? "") !== ownerId) return false;
      if (source && l.source !== source) return false;
      if (locationId && l.location_id !== locationId) return false;
      if (q && ![l.name, l.lead_no, l.city, l.contact_person, l.phone].some((f) => f?.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [list.rows, search, orgType, ownerId, source, locationId]);

  const byStage = useMemo(() => {
    const map = new Map<LeadStage, Lead[]>();
    for (const s of LEAD_STAGES) map.set(s, []);
    for (const l of filtered) map.get(l.stage)?.push(l);
    return map;
  }, [filtered]);

  const moveStage = async (lead: Lead, to: LeadStage) => {
    try {
      await api.post(`/leads/${lead.id}/stage`, { stage: to });
      toast.success(`Moved ${lead.name} to ${statusLabel(to)}`);
      list.reload();
      onMoved();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const c = list.summary?.counts;
  const openValue = useMemo(() => {
    if (!list.summary?.value) return 0;
    return (["new", "contacted", "visited", "quoted", "negotiation"] as const)
      .reduce((sum, k) => sum + (Number(list.summary?.value[k]) || 0), 0);
  }, [list.summary]);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput placeholder="Search school, contact, phone, city…" value={search} onChange={(e) => setSearch(e.target.value)}
          containerClassName="w-full sm:w-64" />
        <div className="w-full sm:w-52"><LocationSelect create={false} value={locationId} onChange={setLocationId} placeholder="All locations" /></div>
        <MoreFilters list={list} main={[]} more={[
          <FilterSelect key="type" icon={Building2} value={orgType} onChange={(v) => setOrgType(v === "all" ? "" : v)} allLabel="Any type"
            options={ORG_TYPES.map((o) => ({ value: o.value, label: o.label }))} />,
          <FilterSelect key="source" icon={Filter} value={source} onChange={(v) => setSource(v === "all" ? "" : v)} allLabel="Any source"
            options={LEAD_SOURCES.map((s) => ({ value: s.value, label: s.label }))} />,
          <FilterSelect key="owner" icon={User} value={ownerId} onChange={(v) => setOwnerId(v === "all" ? "" : v)} allLabel="Any owner"
            options={(owners.data ?? []).map((o) => ({ value: String(o.user_id), label: o.name }))} />,
          <label key="due" className="flex items-center gap-2 text-sm">
            <Checkbox checked={dueOnly} onCheckedChange={(v) => setDueOnly(v === true)} /> <span>Follow-up due ({c?.followup_due ?? 0})</span>
          </label>,
          <label key="mine" className="flex items-center gap-2 text-sm">
            <Checkbox checked={mineOnly} onCheckedChange={(v) => setMineOnly(v === true)} /> <span>Only my leads</span>
          </label>,
        ]} />
        <Button variant="outline" size="sm" className="ml-auto" onClick={list.reload} disabled={list.loading}>
          <RotateCcw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      <FigureRow items={[
        { label: "Open leads", value: c?.open ?? "—" },
        { label: "Follow-ups due", value: c?.followup_due ?? "—", tone: (c?.followup_due ?? 0) > 0 ? "warn" : "default" },
        { label: "Open pipeline value", value: inrCompact(openValue) },
        { label: "Won leads", value: c?.won ?? "—", tone: "good" },
      ]} />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {LEAD_STAGES.map((stage) => {
          const cards = byStage.get(stage) ?? [];
          const stageVal = Number(list.summary?.value?.[stage] ?? 0);
          return (
            <div key={stage} className="flex flex-col rounded-lg border bg-muted/25 p-2.5">
              <div className="mb-2 flex items-center justify-between gap-1 px-1">
                <div className="flex items-center gap-1.5">
                  <StatusBadge value={stage} />
                  <span className="text-xs font-semibold tabular-nums text-muted-foreground">{cards.length}</span>
                </div>
                {stageVal > 0 && <span className="text-xs tabular-nums text-muted-foreground">{inrCompact(stageVal)}</span>}
              </div>
              <div className="space-y-2">
                {cards.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">No leads</p>
                ) : (
                  cards.map((l) => {
                    const prev = prevStage(l.stage);
                    const next = nextStage(l.stage);
                    return (
                      <div key={l.id} onClick={() => onOpenLead(l.id)}
                        className="cursor-pointer rounded-md border bg-card p-2.5 shadow-sm transition-colors hover:border-primary/50 space-y-1.5">
                        <p className="text-sm font-medium leading-snug">{l.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {[l.lead_no, orgLabel(l.org_type), l.city, l.contact_person].filter(Boolean).join(" · ")}
                        </p>
                        {(l.est_value !== null || l.est_qty !== null) && (
                          <p className="text-xs font-medium tabular-nums">
                            {l.est_value !== null ? inr(l.est_value, 0) : ""}
                            {l.est_qty !== null ? `${l.est_value !== null ? " · " : ""}${l.est_qty} pcs` : ""}
                          </p>
                        )}
                        {l.quote_count > 0 && (
                          <p className="text-xs text-foreground">
                            {l.quote_count} {l.quote_count === 1 ? "quote" : "quotes"}{l.last_quote_total ? ` · ${inr(l.last_quote_total, 0)}` : ""}
                          </p>
                        )}
                        {l.next_followup && l.stage !== "won" && l.stage !== "lost" && (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                            <span>Follow-up: {formatDate(l.next_followup)}</span>
                            {l.overdue && <StatusBadge value="overdue" />}
                          </div>
                        )}
                        {l.party_id && (
                          <p className="text-xs font-medium text-success">
                            Contact: {l.party_name} ({l.party_code})
                          </p>
                        )}
                        {canManage && (
                          <div className="flex flex-wrap items-center gap-1 pt-1 border-t" onClick={(e) => e.stopPropagation()}>
                            {prev && !l.party_id && (
                              <Button size="sm" variant="outline" className="h-auto min-h-6 px-1.5 py-0.5 text-xs leading-tight"
                                title={`Back to ${statusLabel(prev)}`}
                                aria-label={`Back to ${statusLabel(prev)}`}
                                onClick={() => void moveStage(l, prev)}>
                                <ArrowLeft className="h-3 w-3" />
                              </Button>
                            )}
                            {next && next !== "won" && (
                              <Button size="sm" variant="outline" className="h-auto min-h-6 whitespace-normal px-2 py-0.5 text-xs leading-tight"
                                onClick={() => void moveStage(l, next)}>
                                {statusLabel(next)} <ArrowRight className="h-3 w-3" />
                              </Button>
                            )}
                            {l.stage !== "won" && l.stage !== "lost" && (
                              <>
                                <Button size="sm" variant="outline" className="h-auto min-h-6 whitespace-normal px-1.5 py-0.5 text-xs leading-tight" onClick={() => onNewQuote(l)}>
                                  + Quote
                                </Button>
                                <Button size="sm" variant="destructiveOutline" className="ml-auto h-auto min-h-6 whitespace-normal px-1.5 py-0.5 text-xs leading-tight"
                                  onClick={() => onLost(l)}>
                                  Lost
                                </Button>
                              </>
                            )}
                            {canConvertLead(l) && (
                              <Button size="sm" className="h-auto min-h-6 whitespace-normal px-2 py-0.5 text-xs leading-tight" onClick={() => onConvert(l)}>
                                <UserCheck className="h-3 w-3" /> Convert to contact
                              </Button>
                            )}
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

// ── Leads List ────────────────────────────────────────────────────────────────

function ListTab() {
  const { can } = useAuth();
  const canManage = can("leads.manage");
  const navigate = useNavigate();
  const list = useServerList<Lead, LeadSummary>(listFetcher("/leads"), {
    defaultSort: "created", defaultDir: "desc",
    filterKeys: ["stage", "org_type", "source", "owner_id", "location_id", "followup", "mine"],
  });
  const owners = useFetch<Owner[]>("/leads/owners");
  const c = list.summary?.counts;

  const columns: Column<Lead>[] = [
    {
      key: "name", label: "Lead", sortKey: "name",
      render: (l) => (
        <div>
          <p className="font-medium">{l.name}</p>
          <p className="text-xs text-muted-foreground">{[l.lead_no, orgLabel(l.org_type), l.city].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    {
      key: "contact", minor: true, label: "Contact",
      render: (l) => (
        <div>
          <p>{l.contact_person ?? "—"}</p>
          {l.phone && <p className="text-xs tabular-nums text-muted-foreground">{l.phone}</p>}
        </div>
      ),
    },
    {
      key: "stage", label: "Stage", sortKey: "stage",
      render: (l) => (
        <div>
          <StatusBadge value={l.stage} />
          {l.party_code && <span className="mt-0.5 block text-xs text-success">Contact {l.party_code}</span>}
        </div>
      ),
    },
    {
      key: "value", label: "Est. value", sortKey: "value", align: "right",
      render: (l) => (
        <div>
          <p>{l.est_value !== null ? inr(l.est_value, 0) : "—"}</p>
          {l.est_qty !== null && <p className="text-xs text-muted-foreground">{l.est_qty} pcs</p>}
        </div>
      ),
    },
    {
      key: "quotes", minor: true, label: "Quotations", align: "right",
      render: (l) => (l.quote_count > 0 ? `${l.quote_count} (${inr(l.last_quote_total, 0)})` : "—"),
    },
    {
      key: "followup", label: "Next follow-up", sortKey: "followup",
      render: (l) => (
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <span>{formatDate(l.next_followup)}</span>
          {l.overdue && <StatusBadge value="overdue" />}
        </span>
      ),
    },
    { key: "created", minor: true, label: "Created", sortKey: "created", render: (l) => <span className="text-xs tabular-nums">{formatDate(l.created_at)}</span> },
    {
      key: "owner", label: "Owner",
      render: (l) => <><span>{l.owner_name ?? "—"}</span><span className="block text-xs text-muted-foreground">{sourceLabel(l.source)}</span></>,
    },
  ];

  return (
    <ListShell list={list} columns={columns} itemLabel="leads" empty="No leads match these filters"
      searchPlaceholder="Search school, contact, phone, city…"
      rowHref={(l) => `/teams/leads/${l.id}`}
      rowLabel={(l) => l.name}
      rowActions={(l) => canManage ? (
        <>
          <DropdownMenuItem onSelect={() => navigate(`/teams/leads/${l.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate("/teams/leads/quotations/new", { state: { prefillLead: l } })}><FileText className="h-4 w-4" /> New quotation</DropdownMenuItem>
        </>
      ) : null}
      mainFilter={
          <FilterSelect icon={Filter} value={list.filters.stage} onChange={(v) => list.setFilter("stage", v === "all" ? "" : v)} allLabel={`All stages${c ? ` (${c.all ?? 0})` : ""}`}
            options={[
              { value: "open", label: `Open (${c?.open ?? 0})` },
              ...LEAD_STAGES.map((s) => ({ value: s, label: `${statusLabel(s)} (${c?.[s] ?? 0})` })),
            ]} />
      }
      moreFilters={
        <>
          <LocationSelect
            create={false}
            value={list.filters.location_id ? Number(list.filters.location_id) : null}
            onChange={(id) => list.setFilter("location_id", id ? String(id) : "")}
            placeholder="All locations"
          />
          <FilterSelect icon={Building2} value={list.filters.org_type} onChange={(v) => list.setFilter("org_type", v === "all" ? "" : v)} allLabel="Any type"
            options={ORG_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
          <FilterSelect icon={Filter} value={list.filters.source} onChange={(v) => list.setFilter("source", v === "all" ? "" : v)} allLabel="Any source"
            options={LEAD_SOURCES.map((s) => ({ value: s.value, label: s.label }))} />
          <FilterSelect icon={User} value={list.filters.owner_id} onChange={(v) => list.setFilter("owner_id", v === "all" ? "" : v)} allLabel="Any owner"
            options={(owners.data ?? []).map((o) => ({ value: String(o.user_id), label: o.name }))} />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={list.filters.followup === "due"} onCheckedChange={(v) => list.setFilter("followup", v === true ? "due" : "")} />
            <span>Follow-up due ({c?.followup_due ?? 0})</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={list.filters.mine === "1"} onCheckedChange={(v) => list.setFilter("mine", v === true ? "1" : "")} />
            <span>Only my leads</span>
          </label>
        </>
      }
      toolbar={
          <ListExport
            list={list}
            spec={{
              key: "leads",
              title: "Leads",
              columns: [
                { key: "lead_no", label: "Lead #", value: (r) => (r as Lead).lead_no },
                { key: "name", label: "Organization", value: (r) => (r as Lead).name },
                { key: "org_type", label: "Type", value: (r) => orgLabel((r as Lead).org_type) },
                { key: "contact_person", label: "Contact", value: (r) => (r as Lead).contact_person ?? "" },
                { key: "phone", label: "Phone", value: (r) => (r as Lead).phone ?? "" },
                { key: "city", label: "City", value: (r) => (r as Lead).city ?? "" },
                { key: "source", label: "Source", value: (r) => sourceLabel((r as Lead).source) },
                { key: "stage", label: "Stage", value: (r) => statusLabel((r as Lead).stage) },
                { key: "est_value", label: "Est. value", value: (r) => (r as Lead).est_value ?? "" },
                { key: "next_followup", label: "Next follow-up", value: (r) => (r as Lead).next_followup ?? "" },
                { key: "owner_name", label: "Owner", value: (r) => (r as Lead).owner_name ?? "" },
              ],
            }}
          />
      } />
  );
}

// ── Quotations List ───────────────────────────────────────────────────────────

function QuotationsTab() {
  const list = useServerList<QuotationRow, { counts: Record<string, number> }>(listFetcher("/quotations"), {
    defaultSort: "date", defaultDir: "desc", filterKeys: ["status"],
  });
  const c = list.summary?.counts;

  const columns: Column<QuotationRow>[] = [
    { key: "quote_no", label: "Quotation", sortKey: "quote_no", render: (q) => <><strong>{q.quote_no}</strong>{q.created_by_name && <span className="block text-xs text-muted-foreground">by {q.created_by_name}</span>}</> },
    { key: "date", label: "Date", sortKey: "date", render: (q) => formatDate(q.quote_date) },
    {
      key: "customer", label: "Customer", sortKey: "customer",
      render: (q) => (
        <div>
          <p className="font-medium">{q.customer_name}</p>
          <p className="text-xs text-muted-foreground">
            {[q.lead_no, q.opp_no ? `${q.opp_no} (${q.opp_season ?? ""})` : null, `${q.line_count} ${q.line_count === 1 ? "item" : "items"}`].filter(Boolean).join(" · ")}
          </p>
        </div>
      ),
    },
    { key: "valid", label: "Valid until", sortKey: "valid", render: (q) => formatDate(q.valid_until) },
    { key: "total", label: "Total with GST", sortKey: "total", align: "right", render: (q) => <><strong>{inr(q.total)}</strong><span className="block text-xs text-muted-foreground">{inr(q.subtotal)} + GST {inr(q.tax)}</span></> },
    { key: "status", label: "Status", sortKey: "status", render: (q) => <StatusBadge value={q.status} /> },
  ];

  return (
    <ListShell list={list} columns={columns} itemLabel="quotations" empty="No quotations yet"
      searchPlaceholder="Search quote #, school or contact…"
      rowHref={(q) => `/teams/leads/quotations/${q.id}`}
      rowLabel={(q) => q.quote_no}
      rowActions={(q) => <DropdownMenuItem asChild><Link to={`/print/quotations/${q.id}`}><Printer className="h-4 w-4" /> Print</Link></DropdownMenuItem>}
      mainFilter={
          <FilterSelect icon={FileText} value={list.filters.status} onChange={(v) => list.setFilter("status", v === "all" ? "" : v)}
            allLabel={`All statuses${c ? ` (${c.all ?? 0})` : ""}`}
            options={(["draft", "sent", "won", "declined", "expired"] as const).map((s) => ({
              value: s, label: `${statusLabel(s)}${c ? ` (${c[s] ?? 0})` : ""}`,
            }))} />
      }
      toolbar={
          <ListExport
            list={list}
            spec={{
              key: "quotations",
              title: "Quotations",
              columns: [
                { key: "quote_no", label: "Quote #", value: (r) => (r as QuotationRow).quote_no },
                { key: "quote_date", label: "Date", value: (r) => (r as QuotationRow).quote_date },
                { key: "customer_name", label: "Customer / Lead", value: (r) => (r as QuotationRow).customer_name },
                { key: "lead_no", label: "Lead #", value: (r) => (r as QuotationRow).lead_no ?? "" },
                { key: "opp_no", label: "Opportunity #", value: (r) => (r as QuotationRow).opp_no ?? "" },
                { key: "valid_until", label: "Valid until", value: (r) => (r as QuotationRow).valid_until },
                { key: "subtotal", label: "Before GST", value: (r) => (r as QuotationRow).subtotal },
                { key: "tax", label: "GST", value: (r) => (r as QuotationRow).tax },
                { key: "total", label: "Total", value: (r) => (r as QuotationRow).total },
                { key: "status", label: "Status", value: (r) => statusLabel((r as QuotationRow).status) },
              ],
            }}
          />
      } />
  );
}

// ── Lead Drawer ───────────────────────────────────────────────────────────────

export function LeadDrawer({
  id, onClose, onChanged, onEdit, onNewQuote, onOpenQuote, onOpenOpp, onNewSeason, onLost, onConvert,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (l: LeadV2) => void;
  onNewQuote: (l: LeadV2) => void;
  onOpenQuote: (id: number) => void;
  onOpenOpp: (id: number) => void;
  onNewSeason: (l: LeadV2) => void;
  onLost: (l: Lead) => void;
  onConvert: (l: Lead) => void;
}) {
  const { can } = useAuth();
  const canManage = can("leads.manage");
  const [callOpen, setCallOpen] = useState(false);
  const { data: lead, loading, error, reload } = useRecord<LeadV2>("/leads", id);
  const refresh = () => { void reload(); onChanged(); };

  const moveStage = async (to: LeadStage) => {
    if (!lead) return;
    if (to === "won" && lead.current_opportunity_id) {
      onOpenOpp(lead.current_opportunity_id);
      return;
    }
    try {
      await api.post(`/leads/${lead.id}/stage`, { stage: to });
      toast.success(`Moved to ${statusLabel(to)}`);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const next = lead ? nextStage(lead.stage) : null;
  const toConvert = !!lead && canConvertLead(lead) && (next === "won" || lead.stage === "won");
  const step: NextStep | null = !lead ? null
    : lead.stage === "lost" ? { title: "This lead is lost", detail: "Nothing more to do.", action: null, done: true }
      : next && next !== "won" ? { title: `Move it to ${statusLabel(next)} when that has happened`, detail: "Every move keeps its date.", action: "move" }
        : toConvert ? { title: "Make this lead a customer", detail: "A contact is needed before a sales order or school agreement can be made.", action: "convert" }
          : lead.stage === "won" ? { title: "This lead is won", detail: "It is a customer now.", action: null, done: true }
            : { title: "Close the season opportunity", detail: "It is won when a confirmed sales order or an active school agreement is linked.", action: lead.current_opportunity_id ? "opportunity" : null };
  const lastQuote = lead?.quotations?.[0];

  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error}
      title={lead ? `${lead.name}` : "Lead"}
      badge={lead && <StatusBadge value={lead.stage} />}
      icon={Building2}
      eyebrow={lead && `${lead.lead_no} · ${orgLabel(lead.org_type)}`}
      subtitle={lead && [lead.contact_person, lead.contact_designation].filter(Boolean).join(", ")}
      facts={lead ? [
        ...(lead.phone ? [{ icon: Phone, label: "Phone", value: lead.phone, href: `tel:${lead.phone}` }] : []),
        ...(lead.city ? [{ icon: MapPin, label: "City", value: lead.city }] : []),
        { icon: CalendarClock, label: "Next follow-up", value: <span className={lead.overdue ? "font-semibold text-destructive" : undefined}>{lead.next_followup ? formatDate(lead.next_followup) : "Not set"}{lead.overdue ? " (late)" : ""}</span> },
        { icon: User, label: "Owner", value: lead.owner_name ?? "Nobody yet" },
      ] : undefined}
      figures={lead ? [
        { label: "Estimated value", value: lead.est_value !== null ? inr(lead.est_value) : "—", sub: "for one season" },
        { label: "Estimated quantity", value: lead.est_qty !== null ? qty(lead.est_qty, "pc") : "—", sub: "pieces they may buy" },
        { label: "Quotations", value: qty(lead.quotations?.length ?? 0), sub: lastQuote ? `${lastQuote.quote_no} · ${inr(lastQuote.total)}` : "none yet" },
        { label: "Visits and calls", value: qty((lead.visits?.length ?? 0) + (lead.contact_attempts?.length ?? 0)), sub: `${lead.visits?.length ?? 0} visits · ${lead.contact_attempts?.length ?? 0} calls` },
      ] : undefined}
      next={lead && step ? <NextStepBanner step={step} action={canManage && lead ? (
        step.action === "move" && next ? <Button onClick={() => void moveStage(next)}>Move to {statusLabel(next)} <ArrowRight className="h-4 w-4" /></Button>
          : step.action === "convert" ? <Button onClick={() => onConvert(lead)}><UserCheck className="h-4 w-4" /> Convert to contact</Button>
            : step.action === "opportunity" ? <Button onClick={() => void moveStage("won")}>Open the season opportunity <ArrowRight className="h-4 w-4" /></Button> : undefined
      ) : undefined} /> : undefined}
      side={lead ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Source", sourceLabel(lead.source)],
            ["Location", lead.location_name],
            ["Current season", lead.current_opp_no ? (
              <button type="button" className="cursor-pointer text-left text-primary hover:underline"
                onClick={() => lead.current_opportunity_id && onOpenOpp(lead.current_opportunity_id)}>
                {lead.current_opp_no} ({lead.current_opp_season}) · {statusLabel(lead.current_opp_stage)}
              </button>
            ) : null],
            ["Contact", lead.party_id ? `${lead.party_name} (${lead.party_code})` : null],
            ["Last stage change", formatDateTime(lead.stage_changed_at)],
          ]} />
        </Panel>
        {lead.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{lead.notes}</p></Panel>}
      </> : undefined}
      wide
      actions={<>
{lead && canManage && canConvertLead(lead) && !toConvert && (<Button size="sm" variant="outline" onClick={() => onConvert(lead)}>
              <UserCheck className="h-3.5 w-3.5" /> Convert to contact
            </Button>)}
{(lead && canManage) && <>{lead && canManage && (<><Button size="sm" variant="outline" onClick={() => onEdit(lead)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
<Button size="sm" variant="outline" onClick={() => onNewQuote(lead)}><FileText className="h-3.5 w-3.5" /> New quotation</Button>
<Button size="sm" variant="outline" onClick={() => setCallOpen(true)}><Phone className="h-3.5 w-3.5" /> Log call / contact</Button>
{lead.stage !== "won" && lead.stage !== "lost" && (<Button size="sm" variant="destructiveOutline" onClick={() => onLost(lead)}>
              <XCircle className="h-3.5 w-3.5" /> Mark lost
            </Button>)}</>)}</>}
</>}>
      {lead && (
        <>
          <Pipeline title="Lead progress" label="Lead progress" steps={pathSteps(LEAD_PATH, lead.stage, { stopped: lead.lost_reason })} />
          <DrawerSection title={`Season opportunities (${lead.opportunities?.length ?? 0})`}
            action={canManage && <Button size="sm" variant="outline" onClick={() => onNewSeason(lead)}><Plus className="h-3.5 w-3.5" /> New season</Button>}>
            <MiniTable rows={lead.opportunities ?? []} empty="No season opportunities yet."
              columns={[
                {
                  label: "Opportunity",
                  render: (o) => (
                    <Link className="font-mono text-xs font-medium text-primary hover:underline" to={`/teams/leads/opportunities/${o.id}`}>
                      {o.opp_no}
                    </Link>
                  ),
                },
                { label: "Season", render: (o) => <span className="font-medium">{o.season}</span> },
                { label: "Stage", render: (o) => <StatusBadge value={o.stage} /> },
                { label: "Est. value", align: "right", render: (o) => (o.expected_value !== null ? inr(o.expected_value, 0) : "—") },
                { label: "Next action", render: (o) => o.next_action_date ? formatDate(o.next_action_date) : "—" },
              ]} />
          </DrawerSection>
          <DrawerSection title={`Quotations (${lead.quotations?.length ?? 0})`}
            action={canManage && <Button size="sm" variant="outline" onClick={() => onNewQuote(lead)}><Plus className="h-3.5 w-3.5" /> New quotation</Button>}>
            <MiniTable
              rows={lead.quotations ?? []}
              empty="No quotations raised for this lead yet."
              onRowClick={(q) => onOpenQuote(q.id)}
              columns={[
                { label: "Quote #", render: (q) => <Link className="font-mono text-xs font-medium text-primary hover:underline" to={`/teams/leads/quotations/${q.id}`} onClick={(e) => e.stopPropagation()}>{q.quote_no}</Link> },
                { label: "Date", render: (q) => formatDate(q.quote_date) },
                { label: "Valid until", render: (q) => formatDate(q.valid_until) },
                { label: "Status", render: (q) => <StatusBadge value={q.status} /> },
                { label: "Total with GST", align: "right", render: (q) => <span className="font-medium">{inr(q.total)}</span> },
                {
                  label: "",
                  align: "right",
                  render: (q) => (
                    <Button asChild size="sm" variant="outline" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      <Link to={`/print/quotations/${q.id}`}><Printer className="h-3.5 w-3.5" /> Print</Link>
                    </Button>
                  ),
                },
              ]}
            />
          </DrawerSection>
          <DrawerSection title={`Field visits (${lead.visits?.length ?? 0})`}>
            <MiniTable rows={lead.visits ?? []} empty="No field visits logged for this lead yet." columns={[
              { label: "When", render: (v) => <span className="whitespace-nowrap text-xs tabular-nums">{formatDateTime(v.visited_at)}</span> },
              { label: "Agent", render: (v) => v.agent_name },
              {
                label: "Purpose and result",
                render: (v) => (
                  <>
                    {v.purpose && <p className="text-xs font-medium">{v.purpose}</p>}
                    {v.outcome && <p className="text-xs text-muted-foreground">{v.outcome}</p>}
                    {v.notes && <p className="text-xs italic text-muted-foreground">{v.notes}</p>}
                  </>
                ),
              },
              { label: "GPS", render: (v) => <span className="whitespace-nowrap"><MapsLink lat={v.lat} lng={v.lng} /></span> },
            ]} />
          </DrawerSection>

          <DrawerSection
            title={`Calls and messages (${lead.contact_attempts?.length ?? 0})`}
            action={canManage && (
              <Button size="sm" variant="outline" onClick={() => setCallOpen(true)}>
                <Phone className="h-3.5 w-3.5" /> Log call / contact
              </Button>
            )}
          >
            <MiniTable
              rows={lead.contact_attempts ?? []}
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
          {callOpen && (
            <LogContactAttemptDialog
              leadId={lead.id}
              leadName={lead.name}
              phone={lead.phone}
              onClose={() => setCallOpen(false)}
              onSaved={() => { setCallOpen(false); refresh(); }}
            />
          )}
        </>
      )}
    </RecordDrawer>
  );
}

// ── Quotation Drawer ──────────────────────────────────────────────────────────

export function QuotationDrawer({ id, onClose, onChanged, onEdit }: {
  id: number | null; onClose: () => void; onChanged: () => void; onEdit: (q: QuotationV2) => void; onOpenOpp: (oppId: number) => void;
}) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const canManage = can("leads.manage");
  const [declineOpen, setDeclineOpen] = useState(false);
  const [revising, setRevising] = useState(false);
  const { data: q, loading, error, reload } = useRecord<QuotationV2>("/quotations", id);
  const refresh = () => { void reload(); onChanged(); };

  const changeStatus = async (status: "sent" | "won") => {
    if (!q) return;
    try {
      await api.post(`/quotations/${q.id}/status`, { status });
      toast.success(`Quotation ${status}`);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const createRevision = async () => {
    if (!q || revising) return;
    setRevising(true);
    try {
      const r = await api.post<QuotationV2>(`/quotations/${q.id}/revise`, {});
      toast.success(r.message || "Revised quotation draft created");
      onChanged();
      if (r.data?.id) {
        navigate(`/teams/leads/quotations/${r.data.id}`);
      } else {
        refresh();
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRevising(false);
    }
  };

  const createSalesOrder = () => {
    if (!q) return;
    navigate(`/sales/orders/new?party_id=${q.party_id ?? ""}&quotation_id=${q.id}`, {
      state: {
        prefillParty: q.party_id ? { id: q.party_id, name: q.customer_name } : undefined,
        prefillQuotation: q,
      },
    });
  };

  const createSchoolAgreement = () => {
    if (!q) return;
    navigate(`/schools/agreements/new?school_id=${q.school_id ?? ""}`, {
      state: {
        school_id: q.school_id,
        prefillQuotation: q,
      },
    });
  };

  const isSchoolQuote = Boolean(q && (q.lead_org_type === "school" || q.school_id));
  const step: NextStep | null = !q ? null
    : q.status === "draft" ? { title: "Send it to the customer", detail: "Print or share it, then mark it as sent.", action: "sent" }
      : q.status === "sent" ? { title: "Wait for the customer's answer", detail: `The offer is open until ${formatDate(q.valid_until)}.`, action: "won" }
        : q.status === "won" ? { title: "Make the order", detail: "The items and rates come from this quotation.", action: "order" }
          : { title: q.status === "declined" ? "The customer said no" : "The offer has ended", detail: "Make a new version to quote again.", action: "revise" };
  const stepButton = !q || !canManage ? undefined
    : step?.action === "sent" ? <Button onClick={() => void changeStatus("sent")}><Send className="h-4 w-4" /> Mark sent</Button>
      : step?.action === "won" ? <Button onClick={() => void changeStatus("won")}><CheckCircle2 className="h-4 w-4" /> Mark won</Button>
        : step?.action === "order" ? <Button onClick={createSalesOrder}><ShoppingBag className="h-4 w-4" /> Create Sales Order</Button>
          : <Button disabled={revising} onClick={() => void createRevision()}><Copy className="h-4 w-4" /> Create revised quotation</Button>;

  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error}
      title={q ? `Quotation ${q.quote_no}${(q.revision_no ?? 1) > 1 ? ` (Rev ${q.revision_no})` : ""}` : "Quotation"}
      badge={q && <StatusBadge value={q.status} />}
      icon={FileText}
      eyebrow={q?.created_by_name ? `Made by ${q.created_by_name}` : undefined}
      subtitle={q && (q.lead_id ? <Link className="hover:text-primary hover:underline" to={`/teams/leads/${q.lead_id}`}>{q.customer_name}</Link> : q.customer_name)}
      facts={q ? [
        { icon: CalendarRange, label: "Quotation date", value: formatDate(q.quote_date) },
        { icon: CalendarClock, label: "Valid until", value: formatDate(q.valid_until) },
        ...(q.customer_contact ? [{ icon: User, label: "Contact", value: q.customer_contact }] : []),
        ...(q.customer_phone ? [{ icon: Phone, label: "Phone", value: q.customer_phone, href: `tel:${q.customer_phone}` }] : []),
      ] : undefined}
      figures={q ? [
        { label: "Total", value: inr(q.total), sub: "GST included" },
        { label: "Before GST", value: inr(q.subtotal), sub: "without tax" },
        { label: "GST", value: inr(q.tax), sub: "inside the total" },
        { label: "Items", value: qty(q.lines.length), sub: `quantity ${q.lines.reduce((n, l) => n + l.qty, 0)}` },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={stepButton} /> : undefined}
      side={q ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Season opportunity", q.opportunity_id ? (
              <Link className="text-primary hover:underline" to={`/teams/leads/opportunities/${q.opportunity_id}`}>
                {q.opp_no ?? `#${q.opportunity_id}`}{q.opp_season ? ` (${q.opp_season})` : ""}
              </Link>
            ) : null],
            ["Version", `${q.revision_no ?? 1}${q.parent_quote_no ? ` (from ${q.parent_quote_no})` : ""}`],
          ]} />
        </Panel>
        {q.terms && <Panel title="Terms and conditions"><p className="whitespace-pre-wrap text-sm">{q.terms}</p></Panel>}
        {q.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{q.notes}</p></Panel>}
      </> : undefined}
      wide
      actions={<>
{q && (<>{canManage && (q.status === "sent" || q.status === "won") && (<Button size="sm" variant="outline" disabled={revising} onClick={() => void createRevision()}><Copy className="h-3.5 w-3.5" /> Create revised quotation</Button>)}
{canManage && q.status === "sent" && (<Button data-keep="" size="sm" variant="outline" onClick={createSalesOrder}><ShoppingBag className="h-3.5 w-3.5" /> Create Sales Order</Button>)}
{canManage && (q.status === "sent" || q.status === "won") && isSchoolQuote && (<Button data-keep="" size="sm" variant="outline" onClick={createSchoolAgreement}><School className="h-3.5 w-3.5" /> Create School Agreement</Button>)}</>)}
{(q) && <>{q && (<><Button asChild size="sm" variant="outline">
            <Link to={`/print/quotations/${q.id}`}><Printer className="h-3.5 w-3.5" /> Print</Link>
          </Button>
{canManage && q.status === "draft" && (<Button size="sm" variant="outline" onClick={() => onEdit(q)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>)}
{canManage && (q.status === "draft" || q.status === "sent") && (<Button size="sm" variant="outline" onClick={() => setDeclineOpen(true)}>Decline</Button>)}</>)}</>}
</>}>
      {q && (
        <>
          <Pipeline title="Quotation progress" label="Quotation progress" steps={pathSteps(["draft", "sent", "won"], q.status, { stopped: q.declined_reason })} />
          <DrawerSection title="Items">
            <MiniTable rows={q.lines} columns={[
              { label: "Item", render: (l) => <span className="font-medium">{l.description}</span> },
              { label: "Qty", align: "right", render: (l) => `${l.qty} ${l.uom ?? "pc"}` },
              { label: "Rate with GST", align: "right", render: (l) => inr(l.rate) },
              { label: "Before GST", align: "right", render: (l) => inr(gstSplit(l.qty, l.rate, l.tax_rate).taxable) },
              { label: "GST", align: "right", render: (l) => <>{inr(gstSplit(l.qty, l.rate, l.tax_rate).tax)}<span className="block text-xs text-muted-foreground">{l.tax_rate}%</span></> },
              { label: "Amount", align: "right", render: (l) => <span className="font-semibold">{inr(l.amount)}</span> },
            ]} />
          </DrawerSection>
          {(q.revisions?.length ?? 0) > 1 && (
            <DrawerSection title={`Versions (${q.revisions!.length})`}>
              <MiniTable
                rows={q.revisions!}
                columns={[
                  { label: "Version", render: (rev) => rev.revision_no },
                  {
                    label: "Quote #",
                    render: (rev) => (
                      <Link className="font-mono text-xs font-medium text-primary hover:underline" to={`/teams/leads/quotations/${rev.id}`}>
                        {rev.quote_no}
                      </Link>
                    ),
                  },
                  { label: "Date", render: (rev) => formatDate(rev.quote_date) },
                  { label: "Status", render: (rev) => <StatusBadge value={rev.status} /> },
                  { label: "Total", align: "right", render: (rev) => inr(rev.total) },
                ]}
              />
            </DrawerSection>
          )}
          {q.opportunity_id && (
            <Checks items={["A won quotation moves its season opportunity to Interested. The opportunity is won only when a confirmed order or active agreement is linked."]} />
          )}
          {declineOpen && (
            <ReasonDialog
              title={`Decline quotation ${q.quote_no}`}
              submit="Decline quotation"
              label="Why was this quotation declined?"
              description="Recording the reason helps review pricing, delivery timeline or competitor feedback."
              onClose={() => setDeclineOpen(false)}
              onSubmit={async (reason) => {
                const r = await api.post(`/quotations/${q.id}/status`, { status: "declined", declined_reason: reason });
                refresh();
                return r;
              }}
            />
          )}
        </>
      )}
    </RecordDrawer>
  );
}

export function LogContactAttemptDialog({
  leadId,
  leadName,
  phone,
  onClose,
  onSaved,
}: {
  leadId: number;
  leadName: string;
  phone?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [channel, setChannel] = useState<"call" | "whatsapp" | "sms" | "visit">("call");
  const [result, setResult] = useState<"answered" | "no_answer" | "call_back" | "message_sent" | "wrong_number">("answered");
  const [prefers, setPrefers] = useState<"" | "school" | "shop">("");
  const [note, setNote] = useState("");
  const [nextCallAt, setNextCallAt] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Log call / contact — ${leadName}`}
      description={phone ? `Phone: ${phone}` : "Record a phone call, WhatsApp or in-person contact attempt."}
      size="md"
      submitLabel="Save contact attempt"
      onSubmit={async () => {
        const r = await api.post("/contact-attempts", {
          ref_type: "lead",
          ref_id: leadId,
          phone: phone || null,
          channel,
          result,
          prefers: prefers || null,
          note: note.trim() || null,
          next_call_at: nextCallAt ? `${nextCallAt} 10:00:00` : null,
        });
        onSaved();
        return r;
      }}
    >
      <Field label="Channel">
        <ChoiceChips
          value={channel}
          onChange={(v) => setChannel(String(v) as "call" | "whatsapp" | "sms" | "visit")}
          options={[
            { value: "call", label: "Phone call" },
            { value: "whatsapp", label: "WhatsApp" },
            { value: "sms", label: "SMS" },
            { value: "visit", label: "In-person visit" },
          ]}
        />
      </Field>
      <Field label="Outcome">
        <ChoiceChips
          value={result}
          onChange={(v) => setResult(String(v) as "answered" | "no_answer" | "call_back" | "message_sent" | "wrong_number")}
          options={[
            { value: "answered", label: "Answered" },
            { value: "no_answer", label: "No answer" },
            { value: "call_back", label: "Asked to call back" },
            { value: "message_sent", label: "Message sent" },
            { value: "wrong_number", label: "Wrong number" },
          ]}
        />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Preferred collection">
          <ChoiceChips
            value={prefers}
            onChange={(v) => setPrefers(String(v) as "" | "school" | "shop")}
            options={[
              { value: "", label: "Not specified" },
              { value: "school", label: "At school" },
              { value: "shop", label: "At shop" },
            ]}
          />
        </Field>
        <Field label="Next call / follow-up date">
          <DateInput value={nextCallAt} presets={["today", "+7"]} onChange={setNextCallAt} />
        </Field>
      </div>
      <Field label="Notes">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Spoke with office superintendent, send catalogue on WhatsApp" />
      </Field>
    </FormDialog>
  );
}

// ── Lead Dialogs (Create/Edit, Lost, Convert to Contact) ─────────────────────

export interface LeadForm {
  id?: number; version?: number; name: string; org_type: string; contact_person: string; contact_designation: string; phone: string;
  city: string; source: string; owner_user_id: number | null; location_id: number | null; est_value: string; est_qty: string;
  next_followup: string; notes: string; marketing_opt_in: boolean;
}

// eslint-disable-next-line react-refresh/only-export-components
export const blankLeadForm = (over: Partial<LeadForm> = {}): LeadForm => ({
  name: "", org_type: "school", contact_person: "", contact_designation: "", phone: "", city: "Karur",
  source: "field_visit", owner_user_id: null, location_id: null, est_value: "", est_qty: "",
  next_followup: addDaysIso(todayIso(), 3) ?? "", notes: "", marketing_opt_in: true,
  ...over,
});

// eslint-disable-next-line react-refresh/only-export-components
export const leadToForm = (l: LeadV2): LeadForm => ({
  id: l.id, version: l.version, name: l.name, org_type: l.org_type, contact_person: l.contact_person ?? "", contact_designation: l.contact_designation ?? "",
  phone: l.phone ?? "", city: l.city ?? "", source: l.source, owner_user_id: l.owner_user_id, location_id: l.location_id ?? null,
  est_value: l.est_value !== null ? String(l.est_value) : "", est_qty: l.est_qty !== null ? String(l.est_qty) : "",
  next_followup: l.next_followup ?? "", notes: l.notes ?? "", marketing_opt_in: l.marketing_opt_in ?? true,
});

export function LeadFormDialog({ form, setForm, onSaved }: { form: LeadForm; setForm: (f: LeadForm | null) => void; onSaved: (id?: number, created?: LeadV2) => void }) {
  const owners = useFetch<Owner[]>("/leads/owners");
  const set = <K extends keyof LeadForm>(k: K, v: LeadForm[K]) => setForm({ ...form, [k]: v });

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? "Edit lead" : "New lead"} size="lg" submitLabel="Save lead"
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        const body = {
          name: form.name, org_type: form.org_type, contact_person: form.contact_person || null, contact_designation: form.contact_designation || null,
          phone: form.phone || null, city: form.city || null, source: form.source,
          owner_user_id: form.owner_user_id, location_id: form.location_id, est_value: form.est_value ? Number(form.est_value) : null,
          est_qty: form.est_qty ? Number(form.est_qty) : null, next_followup: form.next_followup || null,
          notes: form.notes || null, marketing_opt_in: form.marketing_opt_in, version: form.version, confirm_duplicate: confirmed,
        };
        const r = form.id ? await api.put(`/leads/${form.id}`, body) : await api.post("/leads", body, { idempotencyKey });
        const saved = r.data as LeadV2 | null | undefined;
        onSaved(saved?.id ?? form.id, saved ?? undefined);
        return r;
      }}>
      <FieldGroup title="Lead" cols={2}>
        <Field label="Name" required className="sm:col-span-2">
          <Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Sri Vidya Mandir Matric School, Karur" />
        </Field>
        <Field label="Type" className="sm:col-span-2">
          <ChoiceChips value={form.org_type} onChange={(v) => set("org_type", v as string)} options={ORG_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
        </Field>
        <Field label="Contact person">
          <Input value={form.contact_person} onChange={(e) => set("contact_person", e.target.value)} placeholder="e.g. Dr. Ramesh" />
        </Field>
        <Field label="Phone">
          <PhoneInput value={form.phone} onChange={(v) => set("phone", v)} />
        </Field>
        <Field label="City">
          <Input value={form.city} onChange={(e) => set("city", e.target.value)} placeholder="e.g. Karur" />
        </Field>
      </FieldGroup>

      <FieldGroup title="Follow-up" cols={3}>
        <Field label="Next follow-up">
          <DateInput value={form.next_followup} presets={["today", "+7", "+30"]} onChange={(v) => set("next_followup", v)} />
        </Field>
        <Field label="Owner">
          <NativeSelect value={form.owner_user_id ?? ""} onChange={(v) => set("owner_user_id", v ? Number(v) : null)}
            placeholder="Assign to me" options={(owners.data ?? []).map((o) => ({ value: o.user_id, label: o.name }))} />
        </Field>
        <Field label="Location">
          <LocationSelect value={form.location_id} onChange={(id) => set("location_id", id)} placeholder="Default location…" />
        </Field>
      </FieldGroup>

      <FieldGroup title="More details" cols={2} collapsible summary={[
        sourceLabel(form.source), form.contact_designation, form.est_value && inr(Number(form.est_value), 0), form.est_qty && `${form.est_qty} pcs`,
        form.marketing_opt_in ? "offers by WhatsApp and SMS: yes" : "offers by WhatsApp and SMS: no", form.notes && "has notes",
      ].filter(Boolean).join(" · ")}>
        <Field label="Source" className="sm:col-span-2">
          <ChoiceChips value={form.source} onChange={(v) => set("source", String(v))} options={LEAD_SOURCES.map((s) => ({ value: s.value, label: s.label }))} />
        </Field>
        <Field label="Designation" className="sm:col-span-2">
          <Input value={form.contact_designation} onChange={(e) => set("contact_designation", e.target.value)} placeholder="e.g. Principal" />
        </Field>
        <Field label="Estimated value">
          <MoneyInput value={form.est_value} onChange={(v) => set("est_value", v)} placeholder="350000" />
        </Field>
        <Field label="Estimated pieces">
          <NumberStepper value={form.est_qty} onChange={(v) => set("est_qty", v)} uom="pc" step={50} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Navy blazer & checked skirt, sample needed by Dec" />
        </Field>
        <div className="sm:col-span-2">
          <SwitchRow
            label="Send offers by WhatsApp and SMS"
            hint="Season reminders and offers may go to this phone number"
            checked={form.marketing_opt_in}
            onChange={(v) => set("marketing_opt_in", v)}
          />
        </div>
      </FieldGroup>
    </FormDialog>
  );
}

/** Pop-up quick create backed by LeadFormDialog for pickers inside forms ("+ New lead"). */
export function NewLeadQuickDialog({ typed, onClose, onSaved }: { typed: string; onClose: () => void; onSaved: (lead?: LeadV2) => void }) {
  const [form, setForm] = useState<LeadForm | null>(() => blankLeadForm({ name: typed }));
  if (!form) return null;
  return <LeadFormDialog form={form} setForm={(f) => (f ? setForm(f) : onClose())} onSaved={(_id, created) => onSaved(created)} />;
}

export function LostLeadDialog({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => void }) {
  return (
    <ReasonDialog title={`Mark lost — ${lead.name}`} submit="Mark lost" label="Why was this lead lost?"
      description="Recording the reason helps the team review lost school and hospital inquiries."
      onClose={onClose}
      onSubmit={async (reason) => {
        const r = await api.post(`/leads/${lead.id}/stage`, { stage: "lost", lost_reason: reason });
        onSaved();
        return r;
      }} />
  );
}

export function ConvertLeadDialog({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<"create" | "link">("create");
  const [partyId, setPartyId] = useState<number | null>(null);

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Convert to contact — ${lead.name}`} size="sm" submitLabel="Convert to contact"
      description="Creates or links a customer contact (Sales → Customers) so Sales Orders, School Agreements and invoices can be raised before closing the season opportunity as won."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/leads/${lead.id}/convert`, { party_id: mode === "link" ? partyId : null }, { idempotencyKey });
        onSaved();
        return r;
      }}>
      <SegmentedControl value={mode} onChange={(v) => setMode(v)} ariaLabel="Conversion mode"
        options={[
          { value: "create", label: "Create new contact (or match by phone)" },
          { value: "link", label: "Link to an existing contact" },
        ]} />
      {mode === "link" ? (
        <Field label="Existing contact" required>
          <PartyPicker value={partyId} onChange={(p) => setPartyId(p?.id ?? null)} />
        </Field>
      ) : (
        <p className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
          Will create contact <strong>{lead.name}</strong> ({orgLabel(lead.org_type)}{lead.city ? `, ${lead.city}` : ""}{lead.phone ? ` · ${lead.phone}` : ""})
          {lead.org_type === "school" ? " and link a School record automatically" : ""}. If a contact already has phone {lead.phone || "—"}, it will link to that contact automatically.
        </p>
      )}
    </FormDialog>
  );
}

// ── Quotation Dialog (with /price-rules/preview prefill & GST-inclusive maths) ─

interface QuoteLineForm {
  variant_id: number | null;
  variant_label: string;
  description: string;
  uom: string;
  qty: string;
  rate: string;
  tax_rate: string;
}

export interface QuoteForm {
  id?: number;
  version?: number;
  targetType: "lead" | "party";
  lead_id: number | null;
  lead_label: string | null;
  lead_org_type?: string | null;
  opportunity_id: number | null;
  opp_label: string | null;
  party_id: number | null;
  party_label: string | null;
  school_id?: number | null;
  quote_date: string;
  valid_until: string;
  terms: string;
  notes: string;
  send: boolean;
  lines: QuoteLineForm[];
}

const blankQuoteLine = (): QuoteLineForm => ({
  variant_id: null, variant_label: "", description: "", uom: "pc", qty: "100", rate: "", tax_rate: "5",
});

// eslint-disable-next-line react-refresh/only-export-components
export const blankQuoteForm = (lead?: Partial<LeadV2>): QuoteForm => {
  const today = todayIso();
  return {
    targetType: "lead",
    lead_id: lead?.id ?? null,
    lead_label: lead?.name ?? null,
    lead_org_type: lead?.org_type ?? "school",
    opportunity_id: lead?.current_opportunity_id ?? null,
    opp_label: lead?.current_opp_no ? `${lead.current_opp_no}${lead.current_opp_season ? ` (${lead.current_opp_season})` : ""}` : null,
    party_id: lead?.party_id ?? null,
    party_label: lead?.party_name ?? null,
    school_id: lead?.school_id ?? null,
    quote_date: today,
    valid_until: addDaysIso(today, 30) ?? today,
    terms: "50% advance with order, balance on delivery. Rates are inclusive of GST.",
    notes: "",
    send: true,
    lines: [blankQuoteLine()],
  };
};

// eslint-disable-next-line react-refresh/only-export-components
export const quoteToForm = (q: QuotationV2): QuoteForm => ({
  id: q.id,
  version: q.version,
  targetType: q.lead_id ? "lead" : "party",
  lead_id: q.lead_id,
  lead_label: q.lead_name,
  lead_org_type: q.lead_org_type ?? "school",
  opportunity_id: q.opportunity_id ?? null,
  opp_label: q.opp_no ? `${q.opp_no}${q.opp_season ? ` (${q.opp_season})` : ""}` : null,
  party_id: q.party_id,
  party_label: q.party_name,
  school_id: q.school_id ?? null,
  quote_date: q.quote_date,
  valid_until: q.valid_until,
  terms: q.terms ?? "",
  notes: q.notes ?? "",
  send: q.status === "sent",
  lines: q.lines.map((l) => ({
    variant_id: l.variant_id,
    variant_label: l.description,
    description: l.description,
    uom: l.uom ?? "pc",
    qty: String(l.qty),
    rate: String(l.rate),
    tax_rate: String(l.tax_rate),
  })),
});

export function QuotationDialog({ form, setForm, onSaved }: { form: QuoteForm; setForm: (f: QuoteForm | null) => void; onSaved: (id?: number) => void }) {
  const { can } = useAuth();
  const [newLeadTyped, setNewLeadTyped] = useState<string | null>(null);
  const [multiOpen, setMultiOpen] = useState(false);
  const [multiBase, setMultiBase] = useState("");
  const [multiSizes, setMultiSizes] = useState("28, 30, 32, 34, 36");
  const [multiQty, setMultiQty] = useState("50");
  const [multiRate, setMultiRate] = useState("");
  const [multiTax, setMultiTax] = useState("5");
  const priceChannel = form.targetType === "lead" && (form.lead_org_type ?? "school") === "school" ? "school" : "b2b";
  const currentForm = useRef(form);
  currentForm.current = form;
  const set = <K extends keyof QuoteForm>(k: K, v: QuoteForm[K]) => setForm({ ...form, [k]: v });
  const setLine = (idx: number, patch: Partial<QuoteLineForm>) => {
    setForm({ ...form, lines: form.lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)) });
  };

  /** Look up the GST-inclusive rate from the price engine (/price-rules/preview) when a variant or qty changes. */
  const previewPrice = async (idx: number, variantId: number, qty: number, fallback: Partial<QuoteLineForm>) => {
    setLine(idx, fallback);
    try {
      const r = await api.get<{ variant: string; price: { rate: number; tax_rate: number } | null }>("/price-rules/preview", {
        variant_id: variantId, channel: priceChannel, school_id: form.school_id ?? undefined, party_id: form.party_id ?? undefined, qty: qty > 0 ? qty : 1, date: form.quote_date,
      });
      if (r.data?.price) {
        const latest = currentForm.current;
        setForm({
          ...latest,
          lines: latest.lines.map((l, i) => (i === idx ? {
            ...l,
            ...fallback,
            rate: String(r.data.price!.rate),
            tax_rate: String(r.data.price!.tax_rate ?? fallback.tax_rate ?? "5"),
          } : l)),
        });
      }
    } catch {
      // Fallback rate from VariantHit is already set.
    }
  };

  const onPickVariant = (idx: number, v: VariantHit | null) => {
    if (!v) {
      setLine(idx, { variant_id: null, variant_label: "" });
      return;
    }
    const qty = Number(form.lines[idx]?.qty) || 100;
    const patch: Partial<QuoteLineForm> = {
      variant_id: v.id,
      variant_label: v.label,
      description: v.label,
      uom: v.uom,
      rate: v.price?.rate ? String(v.price.rate) : form.lines[idx]?.rate || "",
      tax_rate: v.tax_rate !== null ? String(v.tax_rate) : "5",
    };
    void previewPrice(idx, v.id, qty, patch);
  };

  const totals = quoteTotals(
    form.lines.map((l) => ({ qty: Number(l.qty) || 0, rate: Number(l.rate) || 0, tax_rate: Number(l.tax_rate) || 0 })),
  );

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? "Edit quotation" : "New quotation"} confirmSubmit={() => (!form.id && form.send) ? { title: (form.id ? "Edit quotation" : "New quotation") + "?", body: "The quotation will be saved and sent to this contact.", confirmLabel: form.id ? "Save quotation" : form.send ? "Save & send quotation" : "Save draft" } : null}
      description="Rates already include GST, as on the shop price list."
      summary={<FormSummary rows={[
        { label: "Items", value: form.lines.length },
        { label: "Before GST", value: inr(totals.subtotal) },
        { label: "GST inside", value: inr(totals.tax) },
        { label: "Total", value: inr(totals.total), strong: true },
      ]} />}
      size="xl" submitLabel={form.id ? "Save quotation" : form.send ? "Save & send quotation" : "Save draft"}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          lead_id: form.targetType === "lead" ? form.lead_id : null,
          opportunity_id: form.targetType === "lead" ? form.opportunity_id : null,
          party_id: form.targetType === "party" ? form.party_id : form.party_id,
          quote_date: form.quote_date,
          valid_until: form.valid_until,
          terms: form.terms || null,
          notes: form.notes || null,
          send: form.send,
          version: form.version,
          lines: form.lines.map((l) => ({
            variant_id: l.variant_id,
            description: l.description.trim() || l.variant_label || undefined,
            uom: l.uom || "pc",
            qty: Number(l.qty) || 0,
            rate: Number(l.rate) || 0,
            tax_rate: Number(l.tax_rate) || 0,
          })),
        };
        const r = form.id ? await api.put(`/quotations/${form.id}`, body) : await api.post("/quotations", body, { idempotencyKey });
        onSaved((r.data as { id?: number } | null)?.id ?? form.id);
        return r;
      }}>
      <FieldGroup title="Customer and dates" cols={4}>
        <Field label="Quotation for" className="sm:col-span-2">
          <div className="space-y-2">
            <SegmentedControl size="sm" value={form.targetType} onChange={(v) => set("targetType", v)} ariaLabel="Quotation target"
              options={[{ value: "lead", label: "Lead" }, { value: "party", label: "Existing contact" }]} />
            {form.targetType === "lead" ? (
              <div className="space-y-2">
                <LeadPicker value={form.lead_id} selectedLabel={form.lead_label}
                  action={can("leads.manage") ? { label: "New lead", icon: <Plus className="h-4 w-4" />, onSelect: (typed) => setNewLeadTyped(typed) } : undefined}
                  onChange={(l) => {
                    const lv = l as LeadV2 | null;
                    setForm({
                      ...form,
                      lead_id: l?.id ?? null,
                      lead_label: l?.name ?? null,
                      lead_org_type: l?.org_type ?? "school",
                      opportunity_id: lv?.current_opportunity_id ?? null,
                      opp_label: lv?.current_opp_no ? `${lv.current_opp_no}${lv.current_opp_season ? ` (${lv.current_opp_season})` : ""}` : null,
                      party_id: l?.party_id ?? null,
                      school_id: lv?.school_id ?? null,
                    });
                  }} />
                {newLeadTyped !== null && (
                  <NewLeadQuickDialog typed={newLeadTyped} onClose={() => setNewLeadTyped(null)}
                    onSaved={(created) => {
                      if (!created) return;
                      setForm({
                        ...form,
                        lead_id: created.id,
                        lead_label: created.name,
                        lead_org_type: created.org_type ?? "school",
                        opportunity_id: created.current_opportunity_id ?? null,
                        opp_label: created.current_opp_no ? `${created.current_opp_no}${created.current_opp_season ? ` (${created.current_opp_season})` : ""}` : null,
                        party_id: created.party_id ?? null,
                        school_id: created.school_id ?? null,
                      });
                    }} />
                )}
                {form.lead_id && (
                  <OpportunityPicker aria-label="Season opportunity" value={form.opportunity_id} leadId={form.lead_id} selectedLabel={form.opp_label}
                    onChange={(o) => setForm({ ...form, opportunity_id: o?.id ?? null, opp_label: o ? `${o.opp_no} (${o.season})` : null })}
                    placeholder="Choose season opportunity…" />
                )}
              </div>
            ) : (
              <PartyPicker value={form.party_id} selectedLabel={form.party_label}
                onChange={(p) => setForm({ ...form, party_id: p?.id ?? null, party_label: p?.name ?? null, school_id: null })} />
            )}
          </div>
        </Field>
        <Field label="Quote date" required>
          <DateInput value={form.quote_date} presets={["today", "yesterday"]} onChange={(v) => set("quote_date", v)} />
        </Field>
        <Field label="Valid until" required>
          <DateInput value={form.valid_until} min={form.quote_date} presets={["today", "+7", "+30"]} onChange={(v) => set("valid_until", v)} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Items" hint="Rates include GST" cols={1}>
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
          <span className="text-xs text-muted-foreground">
            Price list: <strong>{priceChannel === "school" ? "School" : "B2B"}</strong>
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => setMultiOpen((v) => !v)}>
            <Layers className="h-3.5 w-3.5" /> Add many sizes at once
          </Button>
        </div>
        {multiOpen && (
          <div className="grid grid-cols-1 gap-2 rounded-lg border bg-muted/30 p-3 sm:grid-cols-6">
            <Field label="Style / Item name" className="sm:col-span-2">
              <Input value={multiBase} onChange={(e) => setMultiBase(e.target.value)} placeholder="e.g. Boys Half Shirt White" />
            </Field>
            <Field label="Sizes (comma-separated)" className="sm:col-span-2">
              <Input value={multiSizes} onChange={(e) => setMultiSizes(e.target.value)} placeholder="28, 30, 32, 34, 36" />
            </Field>
            <Field label="Qty each">
              <NumberStepper uom="pc" min={1} value={multiQty} onChange={setMultiQty} />
            </Field>
            <Field label="Rate (incl. GST)">
              <MoneyInput value={multiRate} onChange={setMultiRate} placeholder="450" />
            </Field>
            <div className="flex items-end justify-end gap-2 sm:col-span-6">
              <Button
                type="button"
                size="sm"
                disabled={!multiBase.trim() || !multiSizes.trim()}
                onClick={() => {
                  const sizes = multiSizes.split(",").map((s) => s.trim()).filter(Boolean);
                  if (!sizes.length) return;
                  const added: QuoteLineForm[] = sizes.map((sz) => ({
                    variant_id: null,
                    variant_label: `${multiBase.trim()} · ${sz}`,
                    description: `${multiBase.trim()} · ${sz}`,
                    uom: "pc",
                    qty: multiQty || "50",
                    rate: multiRate || "0",
                    tax_rate: multiTax || "5",
                  }));
                  const existing = form.lines.filter((l) => l.variant_id || l.description.trim() || Number(l.rate) > 0);
                  set("lines", [...existing, ...added]);
                  setMultiOpen(false);
                }}
              >
                <Plus className="h-3.5 w-3.5" /> Add {multiSizes.split(",").map((s) => s.trim()).filter(Boolean).length} sizes
              </Button>
            </div>
          </div>
        )}
        <LineEditor<QuoteLineForm>
          lines={form.lines}
          onChange={(lines) => set("lines", lines)}
          blank={blankQuoteLine}
          columns={[
            {
              label: "Item and description *",
              width: "min-w-[200px]",
              render: (line, update, i) => (
                <div className="space-y-1.5 font-normal">
                  <VariantPicker
                    value={line.variant_id}
                    selectedLabel={line.variant_label}
                    channel={priceChannel}
                    schoolId={form.school_id ?? undefined}
                    partyId={form.party_id}
                    onChange={(v) => onPickVariant(i, v)}
                    placeholder="Pick item to prefill rate…"
                  />
                  <Input
                    aria-label="Description"
                    value={line.description}
                    onChange={(e) => update({ description: e.target.value })}
                    placeholder="Description, e.g. White uniform shirt · 32"
                  />
                </div>
              ),
            },
            {
              label: "Qty *",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (line, update, i) => (
                <NumberStepper
                  uom={line.uom || "pc"}
                  min={0}
                  value={line.qty}
                  onChange={(q) => {
                    if (line.variant_id && Number(q) > 0) {
                      void previewPrice(i, line.variant_id, Number(q), { qty: q });
                    } else {
                      update({ qty: q });
                    }
                  }}
                />
              ),
            },
            {
              label: "Rate (incl. GST) *",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (line, update) => <MoneyInput value={line.rate} onChange={(v) => update({ rate: v })} />,
            },
            {
              label: "GST %",
              width: "w-28 min-w-[7rem]",
              render: (line, update) => (
                <NativeSelect
                  value={line.tax_rate}
                  onChange={(v) => update({ tax_rate: v })}
                  options={[{ value: "0", label: "0%" }, { value: "5", label: "5%" }, { value: "12", label: "12%" }, { value: "18", label: "18%" }]}
                />
              ),
            },
            {
              label: "Amount",
              width: "w-28 min-w-[7rem]",
              align: "right",
              render: (line) => {
                const split = gstSplit(Number(line.qty) || 0, Number(line.rate) || 0, Number(line.tax_rate) || 0);
                return (
                  <div className="whitespace-nowrap py-1 text-xs tabular-nums">
                    <p className="font-semibold">{inr(split.total, 0)}</p>
                    <p className="text-xs text-muted-foreground">GST {inr(split.tax, 0)}</p>
                  </div>
                );
              },
            },
          ]}
        />
      </FieldGroup>

      <FieldGroup title="Terms and notes" cols={2} collapsible summary={[form.terms, form.notes && "has notes"].filter(Boolean).join(" · ") || "None"}>
        <Field label="Terms and conditions">
          <Textarea rows={2} value={form.terms} onChange={(e) => set("terms", e.target.value)} />
        </Field>
        <Field label="Notes">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
        </Field>
      </FieldGroup>

      {!form.id && (
        <SwitchRow label="Mark quotation as sent now" hint="Moves the lead to Quoted immediately" checked={form.send} onChange={(v) => set("send", v)} />
      )}
    </FormDialog>
  );
}

export { CalendarRange };
