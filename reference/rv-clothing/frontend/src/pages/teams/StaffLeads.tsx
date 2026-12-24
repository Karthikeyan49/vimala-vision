import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowRight, CalendarPlus, FileText, Phone, Plus, Target, Trash2, UserCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ChoiceChips, MoneyInput, NumberStepper, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import {
  Avatar, BigButton, Block, BlockFacts, Chips, Empty, Fab, HeroAvatar, HeroBar, List, Loading, Pill, Row, SearchBox, type Tone,
} from "@/components/mobile/Mobile";
import { Field } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, inr, inrCompact, todayIso } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import {
  FOLLOWUP_DAYS, gstSplit, LEAD_STAGES, LeadPicker, nextStage, ORG_TYPES, orgLabel, quoteTotals, type Lead, type LeadStage,
} from "./shared";
import { canConvertLead, ConvertLeadDialog, LogContactAttemptDialog, LostLeadDialog } from "./Leads";

type LeadV2 = Lead & {
  current_opportunity_id?: number | null;
  current_opp_no?: string | null;
  current_opp_season?: string | null;
  current_opp_stage?: string | null;
};

type StageFilter = "open" | "all" | LeadStage;

const STAGE_TONE: Record<LeadStage, Tone> = {
  new: "primary",
  contacted: "sky",
  visited: "violet",
  quoted: "violet",
  negotiation: "warning",
  won: "success",
  lost: "muted",
};

/** Staff phone app — Leads tab: my leads by stage chips, quick add lead, and quick GST-inclusive quotation. */
export default function StaffLeads() {
  const { user, can } = useAuth();
  const canManage = can("leads.manage");
  const [searchParams] = useSearchParams();
  const deepLinkLeadId = Number(searchParams.get("lead")) > 0 ? Number(searchParams.get("lead")) : null;
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<StageFilter>(deepLinkLeadId ? "all" : "open");
  const [mineOnly, setMineOnly] = useState<boolean>(() => searchParams.get("mine") === "1" || (!can("staff.manage") && !deepLinkLeadId));
  const [selectedId, setSelectedId] = useState<number | null>(deepLinkLeadId);
  const [addingLead, setAddingLead] = useState(false);
  const [quotingLead, setQuotingLead] = useState<LeadV2 | null | "blank">(null);
  const [activityLead, setActivityLead] = useState<LeadV2 | null>(null);
  const [callLead, setCallLead] = useState<LeadV2 | null>(null);
  const [lostLead, setLostLead] = useState<LeadV2 | null>(null);
  const [convertLead, setConvertLead] = useState<LeadV2 | null>(null);

  useEffect(() => {
    if (deepLinkLeadId) {
      setSelectedId(deepLinkLeadId);
      setStage("all");
    }
  }, [deepLinkLeadId]);

  const { data: rows, loading, reload } = useFetch<LeadV2[]>("/leads", {
    per_page: 200,
    mine: mineOnly ? 1 : undefined,
  });
  const leads = useMemo(() => rows ?? [], [rows]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: leads.length, open: 0 };
    for (const s of LEAD_STAGES) c[s] = 0;
    for (const l of leads) {
      c[l.stage] = (c[l.stage] ?? 0) + 1;
      if (l.stage !== "won" && l.stage !== "lost") c.open++;
    }
    return c;
  }, [leads]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (stage === "open" && (l.stage === "won" || l.stage === "lost")) return false;
      if (stage !== "open" && stage !== "all" && l.stage !== stage) return false;
      if (q && ![l.name, l.lead_no, l.city, l.contact_person, l.phone].some((f) => f?.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [leads, stage, search]);

  const selected = leads.find((l) => l.id === selectedId) ?? null;

  const moveStage = async (lead: Lead, to: LeadStage) => {
    try {
      await api.post(`/leads/${lead.id}/stage`, { stage: to });
      toast.success(`Moved to ${statusLabel(to)}`);
      await reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="space-y-4">
      <HeroBar eyebrow="Schools, colleges & hospitals" title="Leads" place={user?.name}
        right={<HeroAvatar name={user?.name} to="/staff-app/me" />}>
        <SearchBox onHero value={search} onChange={setSearch} placeholder="Search name, phone, city…" />
      </HeroBar>

      <div className="flex items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          value={mineOnly ? "mine" : "all"}
          onChange={(v) => setMineOnly(v === "mine")}
          ariaLabel="Lead ownership filter"
          options={[
            { value: "mine", label: "My leads" },
            { value: "all", label: "All leads" },
          ]}
        />
      </div>

      <Chips<StageFilter> value={stage} onChange={setStage}
        options={[
          { value: "open", label: "Open", count: counts.open },
          ...LEAD_STAGES.map((s) => ({ value: s, label: statusLabel(s), count: counts[s] })),
          { value: "all", label: "All", count: counts.all },
        ]} />

      {selected && (
        <Block title={`${selected.name} (${selected.lead_no})`} icon={Target}
          right={<Pill tone={STAGE_TONE[selected.stage]}>{statusLabel(selected.stage)}</Pill>}>
          <BlockFacts items={[
            ["Type & City", [orgLabel(selected.org_type), selected.city].filter(Boolean).join(" · ")],
            ["Contact person", [selected.contact_person, selected.contact_designation].filter(Boolean).join(", ")],
            [
              "Phone",
              selected.phone ? (
                <a href={`tel:${selected.phone}`} className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
                  <Phone className="h-3.5 w-3.5" /> {selected.phone}
                </a>
              ) : null,
            ],
            ["Est. value", selected.est_value !== null ? inr(selected.est_value, 0) : null],
            ["Next follow-up", selected.next_followup ? formatDate(selected.next_followup) : null],
            [
              "Season opp",
              selected.current_opp_no
                ? `${selected.current_opp_no} (${selected.current_opp_season ?? ""}) · ${statusLabel(selected.current_opp_stage)}`
                : null,
            ],
            ["Quotations", selected.quote_count > 0 ? `${selected.quote_count} (${inr(selected.last_quote_total, 0)})` : "None yet"],
          ]} />
          {selected.notes && <p className="px-4 py-2 text-xs text-muted-foreground border-t">{selected.notes}</p>}
          {canManage && (
            <div className="grid grid-cols-1 gap-2.5 border-t p-4 sm:grid-cols-2">
              <BigButton variant="outline" onClick={() => setQuotingLead(selected)}>
                <FileText className="h-5 w-5" /> Quick quotation
              </BigButton>
              <BigButton variant="outline" onClick={() => setCallLead(selected)}>
                <Phone className="h-5 w-5" /> Log call / contact
              </BigButton>
              {selected.current_opportunity_id && (
                <BigButton variant="outline" onClick={() => setActivityLead(selected)}>
                  <CalendarPlus className="h-5 w-5" /> Log follow-up
                </BigButton>
              )}
              {canConvertLead(selected) && (
                <BigButton variant="outline" onClick={() => setConvertLead(selected)}>
                  <UserCheck className="h-5 w-5" /> Convert to contact
                </BigButton>
              )}
              {nextStage(selected.stage) && nextStage(selected.stage) !== "won" && (
                <BigButton onClick={() => void moveStage(selected, nextStage(selected.stage)!)}>
                  Move to {statusLabel(nextStage(selected.stage)!)} <ArrowRight className="h-5 w-5" />
                </BigButton>
              )}
              {selected.stage !== "won" && selected.stage !== "lost" && (
                <BigButton variant="outline" onClick={() => setLostLead(selected)}>
                  <XCircle className="h-5 w-5" /> Mark lost
                </BigButton>
              )}
            </div>
          )}
        </Block>
      )}

      {loading && !rows ? (
        <Loading />
      ) : filtered.length === 0 ? (
        <Empty icon={Target} text={leads.length === 0 ? "No leads yet. Tap + New lead when you visit a school or hospital." : "No leads match this filter."} />
      ) : (
        <List title={`${filtered.length} ${filtered.length === 1 ? "lead" : "leads"}`}>
          {filtered.map((l) => (
            <Row key={l.id}
              onClick={() => setSelectedId(selectedId === l.id ? null : l.id)}
              avatar={<Avatar name={l.name} />}
              title={l.name}
              meta={l.est_value ? inrCompact(l.est_value) : l.lead_no}
              sub={[
                orgLabel(l.org_type),
                l.city,
                l.contact_person,
                l.next_followup ? `Follow-up ${formatDate(l.next_followup)}` : null,
              ].filter(Boolean).join(" · ")}
              end={<Pill tone={STAGE_TONE[l.stage]}>{statusLabel(l.stage)}</Pill>} />
          ))}
        </List>
      )}

      {canManage && <Fab onClick={() => setAddingLead(true)} icon={Plus} label="New lead" />}

      {addingLead && (
        <QuickLeadDialog
          onClose={() => setAddingLead(false)}
          onSaved={(created) => {
            setAddingLead(false);
            if (created?.id) setSelectedId(created.id);
            void reload();
          }}
        />
      )}

      {quotingLead && (
        <QuickQuotationDialog
          initialLead={quotingLead === "blank" ? null : quotingLead}
          onClose={() => setQuotingLead(null)}
          onSaved={() => { setQuotingLead(null); void reload(); }}
        />
      )}

      {activityLead && activityLead.current_opportunity_id && (
        <QuickActivityDialog
          lead={activityLead}
          onClose={() => setActivityLead(null)}
          onSaved={() => { setActivityLead(null); void reload(); }}
        />
      )}

      {callLead && (
        <LogContactAttemptDialog
          leadId={callLead.id}
          leadName={callLead.name}
          phone={callLead.phone}
          onClose={() => setCallLead(null)}
          onSaved={() => { setCallLead(null); void reload(); }}
        />
      )}

      {lostLead && (
        <LostLeadDialog
          lead={lostLead}
          onClose={() => setLostLead(null)}
          onSaved={() => { setLostLead(null); void reload(); }}
        />
      )}

      {convertLead && (
        <ConvertLeadDialog
          lead={convertLead}
          onClose={() => setConvertLead(null)}
          onSaved={() => { setConvertLead(null); void reload(); }}
        />
      )}
    </div>
  );
}

function QuickActivityDialog({ lead, onClose, onSaved }: { lead: LeadV2; onClose: () => void; onSaved: () => void }) {
  const [eventType, setEventType] = useState<"meeting" | "sample_shown" | "followup" | "note">("followup");
  const [note, setNote] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [followupDays, setFollowupDays] = useState("3");
  const [advanceStage, setAdvanceStage] = useState(true);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Log activity — ${lead.name}`}
      description={lead.current_opp_no ? `Season opportunity ${lead.current_opp_no} (${lead.current_opp_season ?? ""})` : undefined}
      size="md"
      submitLabel="Save activity"
      onSubmit={async () => {
        const nextActionDate = followupDays ? addDaysIso(todayIso(), Number(followupDays)) : null;
        const r = await api.post(`/opportunities/${lead.current_opportunity_id}/activities`, {
          event_type: eventType,
          note: note.trim(),
          next_action: nextAction.trim() || null,
          next_action_date: nextActionDate,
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
            { value: "followup", label: "Follow-up call" },
            { value: "meeting", label: "Meeting" },
            { value: "sample_shown", label: "Samples shown" },
            { value: "note", label: "Note" },
          ]}
        />
      </Field>
      <Field label="Summary / note" required>
        <Textarea autoFocus rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Principal reviewed samples, asked for quote" />
      </Field>
      <Field label="Next action">
        <Input value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder="e.g. Send summer uniform quote" />
      </Field>
      <Field label="Next follow-up date">
        <ChoiceChips
          value={followupDays}
          onChange={(v) => setFollowupDays(v as string)}
          options={[...FOLLOWUP_DAYS.map((f) => ({ value: f.value, label: f.label })), { value: "", label: "None" }]}
        />
      </Field>
      {(eventType === "meeting" || eventType === "sample_shown") && (
        <SwitchRow label="Advance pipeline stage if applicable" checked={advanceStage} onChange={setAdvanceStage} />
      )}
    </FormDialog>
  );
}

function QuickLeadDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (lead?: Lead) => void }) {
  const [name, setName] = useState("");
  const [orgType, setOrgType] = useState("school");
  const [contactPerson, setContactPerson] = useState("");
  const [designation, setDesignation] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("Karur");
  const [estValue, setEstValue] = useState("");
  const [followupDays, setFollowupDays] = useState("3");
  const [notes, setNotes] = useState("");

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title="New lead"
      description="Add a school, college, hospital or hostel inquiry from the field."
      size="md" submitLabel="Save lead"
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        const nextFollowup = followupDays ? addDaysIso(todayIso(), Number(followupDays)) : null;
        const r = await api.post<Lead>("/leads", {
          name,
          org_type: orgType,
          contact_person: contactPerson.trim() || null,
          contact_designation: designation.trim() || null,
          phone: phone.trim() || null,
          city: city.trim() || null,
          source: "field_visit",
          est_value: estValue ? Number(estValue) : null,
          next_followup: nextFollowup,
          notes: notes.trim() || null,
          confirm_duplicate: confirmed,
        }, { idempotencyKey });
        onSaved(r.data);
        return r;
      }}>
      <Field label="School / Organization name" required>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sri Vidya Mandir Matric School" />
      </Field>
      <Field label="Type">
        <ChoiceChips value={orgType} onChange={(v) => setOrgType(v as string)}
          options={ORG_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Contact person">
          <Input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} placeholder="e.g. Dr. Ramesh" />
        </Field>
        <Field label="Designation">
          <Input value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="e.g. Principal, Warden" />
        </Field>
        <Field label="Phone">
          <PhoneInput value={phone} onChange={setPhone} />
        </Field>
        <Field label="City">
          <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Karur" />
        </Field>
        <Field label="Estimated value">
          <MoneyInput value={estValue} onChange={setEstValue} placeholder="250000" />
        </Field>
      </div>
      <Field label="Next follow-up">
        <ChoiceChips value={followupDays} onChange={(v) => setFollowupDays(v as string)}
          options={[...FOLLOWUP_DAYS.map((f) => ({ value: f.value, label: f.label })), { value: "", label: "None" }]} />
      </Field>
      <Field label="Notes">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Uniform items needed, student strength" />
      </Field>
    </FormDialog>
  );
}

interface QuickQuoteLine {
  variant_id: number | null;
  variant_label: string;
  description: string;
  uom: string;
  qty: string;
  rate: string;
  tax_rate: string;
}

function QuickQuotationDialog({
  initialLead, onClose, onSaved,
}: {
  initialLead: LeadV2 | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [lead, setLead] = useState<LeadV2 | null>(initialLead);
  const priceChannel = lead?.org_type === "school" ? "school" : "b2b";
  const [send, setSend] = useState(true);
  const [lines, setLines] = useState<QuickQuoteLine[]>([
    { variant_id: null, variant_label: "", description: "", uom: "pc", qty: "100", rate: "", tax_rate: "5" },
  ]);

  const setLine = (idx: number, patch: Partial<QuickQuoteLine>) => {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const onPickVariant = async (idx: number, v: VariantHit | null) => {
    if (!v) {
      setLine(idx, { variant_id: null, variant_label: "" });
      return;
    }
    const qty = Number(lines[idx]?.qty) || 100;
    const basePatch: Partial<QuickQuoteLine> = {
      variant_id: v.id,
      variant_label: v.label,
      description: v.label,
      uom: v.uom || "pc",
      rate: v.price?.rate ? String(v.price.rate) : lines[idx]?.rate || "",
      tax_rate: v.tax_rate !== null ? String(v.tax_rate) : "5",
    };
    setLine(idx, basePatch);
    try {
      const r = await api.get<{ price: { rate: number; tax_rate: number } | null }>("/price-rules/preview", {
        variant_id: v.id, channel: priceChannel, party_id: lead?.party_id ?? undefined, qty,
      });
      if (r.data?.price) {
        setLine(idx, {
          ...basePatch,
          rate: String(r.data.price.rate),
          tax_rate: String(r.data.price.tax_rate ?? basePatch.tax_rate ?? "5"),
        });
      }
    } catch {
      // Base rate from VariantHit is already set.
    }
  };

  const totals = quoteTotals(
    lines.map((l) => ({ qty: Number(l.qty) || 0, rate: Number(l.rate) || 0, tax_rate: Number(l.tax_rate) || 0 })),
  );

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title="Quick quotation" confirmSubmit={() => send ? { title: "Send this quotation?", body: "The quotation's selected items and rates will be sent to this contact and its lead moved to Quoted.", confirmLabel: "Save & send" } : null}
      description="Rates are GST-inclusive. Sending moves the lead to Quoted."
      size="lg" submitLabel={send ? "Save & send" : "Save draft"}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/quotations", {
          lead_id: lead?.id ?? null,
          opportunity_id: lead?.current_opportunity_id ?? null,
          send,
          terms: "50% advance with order, balance on delivery. Rates are inclusive of GST.",
          lines: lines.map((l) => ({
            variant_id: l.variant_id,
            description: l.description.trim() || l.variant_label || undefined,
            qty: Number(l.qty) || 0,
            rate: Number(l.rate) || 0,
            tax_rate: Number(l.tax_rate) || 0,
          })),
        }, { idempotencyKey });
        onSaved();
        return r;
      }}>
      <Field label="Lead" required>
        <LeadPicker value={lead?.id} selectedLabel={lead?.name} onChange={setLead} />
      </Field>

      <div className="space-y-3">
        {lines.map((line, i) => {
          const split = gstSplit(Number(line.qty) || 0, Number(line.rate) || 0, Number(line.tax_rate) || 0);
          return (
            <div key={i} className="space-y-2 rounded-xl border bg-muted/20 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground">Line {i + 1}</span>
                {lines.length > 1 && (
                  <Button data-form-edit="" type="button" variant="outline" size="sm" className="h-7 px-2 text-xs"
                    onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </Button>
                )}
              </div>
              <Field label="Catalog item">
                <VariantPicker value={line.variant_id} selectedLabel={line.variant_label} channel={priceChannel}
                  onChange={(v) => void onPickVariant(i, v)} placeholder="Search catalogue to prefill rate…" />
              </Field>
              <Field label="Item name" hint="Or type if not in catalogue">
                <Input value={line.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="e.g. Boys half-sleeve shirt (White)" />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Qty" required>
                  <NumberStepper uom={line.uom || "pc"} min={0} value={line.qty}
                    onChange={(v) => setLine(i, { qty: v })} />
                </Field>
                <Field label="Rate (incl. GST)" required>
                  <MoneyInput value={line.rate} onChange={(v) => setLine(i, { rate: v })} />
                </Field>
              </div>
              <Field label="GST %">
                <SegmentedControl size="sm" value={line.tax_rate} onChange={(v) => setLine(i, { tax_rate: v })}
                  options={[{ value: "0", label: "0%" }, { value: "5", label: "5%" }, { value: "12", label: "12%" }, { value: "18", label: "18%" }]} />
              </Field>
              <p className="text-right text-xs tabular-nums text-muted-foreground">
                Line total: <strong className="text-foreground">{inr(split.total)}</strong> (incl. GST {inr(split.tax)})
              </p>
            </div>
          );
        })}
        <Button data-form-edit="" type="button" size="sm" variant="outline"
          onClick={() => setLines([...lines, { variant_id: null, variant_label: "", description: "", uom: "pc", qty: "100", rate: "", tax_rate: "5" }])}>
          <Plus className="h-4 w-4" /> Add line
        </Button>
      </div>

      <div className="flex items-center justify-between rounded-xl border bg-card px-4 py-2.5 text-sm tabular-nums">
        <span className="text-muted-foreground">GST: {inr(totals.tax)}</span>
        <span className="text-base font-bold">Total: {inr(totals.total)}</span>
      </div>

      <SwitchRow label="Send quotation now" hint="Moves the lead to Quoted" checked={send} onChange={setSend} />
    </FormDialog>
  );
}
