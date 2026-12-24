import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormPage } from "@/components/FormPage";
import { useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { FormDivider, FormGrid, FormRow } from "@/components/FormGrid";
import { TicketSubjectPicker, type TicketSubject } from "@/components/TicketSubjectPicker";
import { TechnicianTeamPicker } from "@/components/TechnicianTeamPicker";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/SearchSelect";
import { Textarea } from "@/components/ui/textarea";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { machineApi } from "@/lib/api/mptv/machines";
import { meApi } from "@/lib/api/mptv/me";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { trunkLinkApi } from "@/lib/api/mptv/trunkLinks";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import type { Customer } from "@/types/mptv/customers";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import type { Machine } from "@/types/mptv/machines";
import type { Operator } from "@/types/mptv/operators";
import type { Ticket } from "@/types/mptv/tickets";
import type { TrunkLink } from "@/types/mptv/trunkLinks";


const EMPTY = {
  machine_id: "",
  description: "",
  /** Settings-backed dropdowns; the chosen wording is stored, not an id. */
  ticket_type: "",
  work_type: "",
  /** Only when line_category is "internet": TICK / BSNL / RailWire. */
  internet_provider: "",
  line_category: "",
  /** Only the line operator sets this by hand; other tickets take the subject's hub. */
  hub_id: "",
  from_hub_id: "",
  to_hub_id: "",
  /** The named trunk this fault sits on. Blank for an unnamed stretch. */
  trunk_link_id: "",
  resolution_type: "remote",
  priority: "medium",
};

/**
 * The operator whose tickets ARE the line — mirror of Mptv::isBackboneOperator.
 *
 * Matched on TCCL ID (operators.code) with the row id as a fallback. Choosing it
 * turns the ticket into a line fault: the hub becomes a free choice over every
 * hub, and the line is fixed to Main Line.
 */
const BACKBONE_OPERATOR_CODE = "VELMPM138";
const BACKBONE_OPERATOR_ID = 129;
function isBackboneOperator(op: Operator | null | undefined): boolean {
  if (!op) return false;
  const code = (op.code ?? "").trim();
  if (code && code.toLowerCase() === BACKBONE_OPERATOR_CODE.toLowerCase()) return true;
  return Number(op.id) === BACKBONE_OPERATOR_ID;
}

/**
 * Raise a ticket — a PAGE, not a dialog.
 *
 * This file was written as a dialog and then never wired to anything: nothing
 * imported it, and the Tickets list's "Raise Ticket" button pointed at
 * /tickets/workspace instead — the Work Board, which is the resolve-side board.
 * So the one control for raising a ticket took you to a read-only list of other
 * people's jobs.
 *
 * A page rather than a dialog because the form is multi-section and was already
 * asking for max-w-4xl to fit, which is CLAUDE.md's own threshold for a page.
 */
export default function TicketFormPage() {
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const [form, setForm] = useState(EMPTY);
  const [subject, setSubject] = useState<TicketSubject | null>(null);
  /** Operator or customer — chosen BEFORE the name, so the list has one kind in it. */
  const [subjectKind, setSubjectKind] = useState<"operator" | "customer">("operator");
  /** Filled from the chosen record; both stay editable — the desk can override. */
  const [hubName, setHubName]   = useState("");
  const [hubId, setHubId]       = useState<number | null>(null);
  /** True when the subject is MP TV's backbone operator — flips the form to the line-fault shape. */
  const [isMptv, setIsMptv]     = useState(false);
  const [hubs, setHubs]         = useState<Hub[]>([]);
  // The named runs between hubs. Active only: a retired trunk must not be
  // offered on a new fault, though tickets already on it keep naming it.
  const [trunkLinks, setTrunkLinks] = useState<TrunkLink[]>([]);
  const [technicians, setTechnicians]   = useState<Employee[]>([]);
  /** The team, lead first (migration 207). Empty = raised unassigned. */
  const [technicianIds, setTechnicianIds] = useState<string[]>([]);
  /**
   * The chosen operator's service in-charge. Their own technician is the one
   * the desk would send, so it is what the team starts with.
   */
  const [subjectIncharge, setSubjectIncharge] = useState<number | null>(null);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [machinesLoading, setMachinesLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Long form, and leaving it half-filled loses a call's worth of typing. The
  // subject counts too — picking who needs help is the first thing done here.
  const dirty = !saving && (subject !== null || JSON.stringify(form) !== JSON.stringify(EMPTY));
  useUnsavedChanges(dirty, "ticket-form");

  useEffect(() => {

    setForm(EMPTY);
    setSubject(null);
    setMachines([]);
    setIsMptv(false);
    // All hubs, for MEN POWER's routing-hub picker and every other subject's
    // optional From/To pickers.
    hubApi.list({ status: "active", per_page: "all" })
      .then((r) => setHubs(r.data ?? []))
      .catch(() => setHubs([]));
    // The named runs between those hubs, for the trunk picker.
    trunkLinkApi.list({ status: "active", per_page: "all" })
      .then((r) => setTrunkLinks(r.data ?? []))
      .catch(() => setTrunkLinks([]));
  }, []);

  /*
   * Technicians, and who the job starts with, refreshed whenever the subject's
   * hub or its in-charge changes.
   *
   * An operator's own service in-charge comes first — that is the person the
   * desk would send. Without one (or for a customer) it falls back to the first
   * active technician of the subject's hub. Either way it is a suggestion: the
   * team stays editable, and more technicians can be added (migration 207).
   */
  useEffect(() => {
    let dead = false;
    setTechnicianIds([]);
    employeeApi.list({ per_page: "all", staff_role: "field_technician", status: "active" })
      .then((res) => {
        if (dead) return;
        const all = res.data ?? [];
        const sameHub = all.filter((e) => Number(e.hub_id) === hubId);
        setTechnicians(all);
        // A backbone ticket is routed by a hand-picked hub, not the subject's,
        // so there is no "same hub" to suggest from — the desk picks from all.
        if (isMptv) { setTechnicianIds([]); return; }
        const incharge = subjectIncharge ? all.find((e) => e.id === subjectIncharge) : undefined;
        if (incharge) { setTechnicianIds([String(incharge.id)]); return; }
        /*
         * Set outright, not `cur || …`.
         *
         * The guard raced: choosing a subject also cleared this field, and
         * whichever of the two landed second won, so the suggestion usually
         * never appeared. A NEW hub means a new suggestion, full stop — and
         * because this only runs when hubId changes, a manual override made
         * afterwards is never overwritten.
         */
        setTechnicianIds(sameHub[0] ? [String(sameHub[0].id)] : []);
      })
      .catch(() => {
        if (!dead) {
          setTechnicians([]);
          setTechnicianIds([]);
        }
      });
    return () => { dead = true; };
  }, [hubId, isMptv, subjectIncharge]);

  useEffect(() => {
    let cancelled = false;
    if (!subject || subject.type !== "customer") {
      setMachines([]);
      setMachinesLoading(false);
      return () => { cancelled = true; };
    }

    setMachinesLoading(true);
    machineApi.list({ customer_id: subject.id, per_page: "all" })
      .then((res) => {
        if (!cancelled) setMachines(res.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setMachines([]);
      })
      .finally(() => {
        if (!cancelled) setMachinesLoading(false);
      });

    return () => { cancelled = true; };
  }, [subject]);

  const set = (key: keyof typeof EMPTY, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  // Every active technician, searchable. For a normal ticket the subject's own
  // hub is floated to the top as a suggestion; a backbone ticket has no single
  // subject hub, so the desk simply picks whoever is needed from the full list.
  /** Every active hub, searchable by name or code. */
  const hubOptions = useMemo(
    () => hubs.map((h) => ({ value: String(h.id), label: h.name, keywords: h.hub_code ?? "" })),
    [hubs],
  );

  const trunkOptions = useMemo(
    () => trunkLinks.map((l) => ({
      value: String(l.id),
      label: l.name,
      // Searchable by either end and by code, because the desk thinks in hub
      // names ("the Panapakkam one") as often as in the link's own name.
      keywords: [l.link_code, l.from_hub_name, l.to_hub_name].filter(Boolean).join(" "),
    })),
    [trunkLinks],
  );

  /** Choosing a trunk records its endpoint hubs without separate MEN POWER fields. */
  const pickTrunk = (id: string) => {
    const link = trunkLinks.find((l) => String(l.id) === id);
    setForm((f) => ({
      ...f,
      trunk_link_id: id,
      from_hub_id: link ? String(link.from_hub_id) : f.from_hub_id,
      to_hub_id:   link ? String(link.to_hub_id)   : f.to_hub_id,
    }));
  };

  const technicianOptions = useMemo(() => {
    const rows = technicians.map((t) => ({
      value: String(t.id),
      label: t.hub_name ? `${t.name} · ${t.hub_name}` : t.name,
      keywords: t.hub_name ?? "",
      sameHub: Number(t.hub_id) === hubId,
    }));
    if (!isMptv) rows.sort((a, b) => Number(b.sameHub) - Number(a.sameHub));
    return rows.map(({ sameHub: _sameHub, ...rest }) => rest);
  }, [technicians, hubId, isMptv]);

  const technicianNames = useMemo(
    () => Object.fromEntries(technicians.map((t) => [String(t.id), t.name])),
    [technicians],
  );

  /*
   * The raising window, asked before the form is filled in.
   *
   * The server refuses a ticket outside the hours, and that refusal is the
   * rule. This is only so somebody is told BEFORE they pick a customer,
   * describe a fault and choose a technician — being refused after all of that
   * is the same answer delivered at the worst possible moment.
   *
   * `null` means we could not find out (an older server, a failed call), and
   * then nothing is blocked here: the server is still the one that decides.
   */
  const [window_, setWindow] = useState<{ label: string; open_now: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    meApi.get()
      .then((res) => { if (alive) setWindow(res.data?.ticket_window ?? null); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const windowClosed = window_ !== null && !window_.open_now;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (windowClosed) {
      toast.error(`Tickets can only be raised between ${window_?.label}.`);
      return;
    }
    if (!subject) {
      toast.error("Choose the customer or operator reporting the problem");
      return;
    }
    if (isMptv && !form.hub_id) {
      toast.error("Choose the hub");
      return;
    }
    // From/To are optional on an ordinary ticket, but never the same hub.
    if (form.from_hub_id && form.from_hub_id === form.to_hub_id) {
      toast.error("From and To hubs must be different");
      return;
    }
    // The provider is what makes an internet line a specific line; the server
    // refuses the write without it, so ask for it before the round-trip.
    if (!isMptv && form.line_category === "internet" && !form.internet_provider) {
      toast.error("Choose the internet provider: RailWire, BSNL or TICK");
      return;
    }

    const assigning = form.resolution_type === "in_person" && technicianIds.length > 0;

    const payload: Partial<Ticket> = {
      subject_type: subject.type,
      ...(subject.type === "operator"
        ? { operator_id: subject.id, customer_id: null }
        : { customer_id: subject.id }),
      machine_id: form.machine_id ? Number(form.machine_id) : null,
      // Never typed any more — the Problem summary field is gone. The server
      // derives the title from From → To, else the details, else the subject.
      title: "",
      description: form.description.trim(),
      ...(form.line_category ? { line_category: form.line_category as Ticket["line_category"] } : {}),
      ...(form.ticket_type.trim() ? { ticket_type: form.ticket_type.trim() } : {}),
      ...(form.work_type.trim() ? { work_type: form.work_type.trim() } : {}),
      ...(!isMptv && form.line_category === "internet" && form.internet_provider
        ? { internet_provider: form.internet_provider as Ticket["internet_provider"] }
        : {}),
      // Optional endpoints for ordinary subjects, or inherited from a trunk.
      ...(form.from_hub_id ? { from_hub_id: Number(form.from_hub_id) } : {}),
      ...(form.to_hub_id   ? { to_hub_id: Number(form.to_hub_id) }   : {}),
      ...(form.trunk_link_id ? { trunk_link_id: Number(form.trunk_link_id) } : {}),
      // The line operator routes on a hand-picked hub; everyone else on theirs.
      ...(isMptv ? { hub_id: Number(form.hub_id) } : {}),
      resolution_type: form.resolution_type as Ticket["resolution_type"],
      priority: form.priority as Ticket["priority"],
      // Optional, and only for a site visit. Named here, the ticket is raised
      // already assigned and the acceptance clock starts immediately instead of
      // at a later edit. A remote fix never carries one — the server rejects it.
      // The whole team, lead first (migration 207).
      ...(assigning ? { technician_ids: technicianIds.map(Number) } : {}),
    };

    setSaving(true);
    try {
      const res = await ticketApi.create(payload);
      if (assigning) {
        // Assigned on the spot, so the message is about the clock now running,
        // not about a suggestion the desk still has to act on.
        const lead = technicianNames[technicianIds[0]] ?? "the technician";
        const more = technicianIds.length - 1;
        toast.success(`Ticket raised and assigned to ${lead}${more > 0 ? ` and ${more} more` : ""}. Waiting for them to accept.`);
      } else if (form.resolution_type === "remote") {
        // No "unassigned" and no nearest technician: neither is a loose end on
        // a ticket that is never going out to anybody.
        toast.success("Ticket raised for a remote fix. The office will complete it.");
      } else {
        const technician = res.data?.suggested_technician;
        toast.success(technician
          ? `Ticket raised, unassigned. Nearest technician: ${technician.name}.`
          : "Ticket raised, unassigned.");
      }
      // Straight to the ticket just raised: the next thing wanted is almost
      // always to look at it, assign it, or add a note.
      const newId = res.data?.id;
      navigate(newId ? `/tickets/${newId}` : "/tickets", { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not raise the ticket");
    } finally {
      setSaving(false);
    }
  };

  // What sits beside the description: a technician to send, equipment to name,
  // or neither — in which case the description simply spans the row.
  // Gated on the fix method alone, NOT on having picked a subject yet.
  //
  // It used to require both, so choosing "Technician visit" before choosing the
  // operator showed nothing at all where the technician field belongs — which
  // reads as an empty dropdown, not as "answer the question above first". The
  // list itself never needed the subject: it loads every active technician on
  // mount. All the subject adds is the same-hub suggestion, and that degrades
  // quietly to an unsorted list until there is a hub to sort by.
  const showTechnician = form.resolution_type === "in_person";
  const showEquipment  = subject?.type === "customer";
  const sideFields     = showTechnician || showEquipment;

  /*
   * Wide, not tall.
   *
   * One field per row made a form of eleven fields taller than the viewport, so
   * the desk scrolled up and down mid-call to check what it had already entered.
   * The dialog is wider instead (max-w-4xl) and the fields sit two and three
   * across with their labels above them, so the whole ticket fits on screen.
   */
  const leave = () => navigate("/tickets", { replace: true });

  return (
    <FormPage
      title="Raise a Ticket"
      description="Added to the Tickets list immediately. A field job also starts the acceptance clock."
      backLabel="Tickets"
      onBack={() => confirmDiscard(leave)}
    >
      <form onSubmit={handleSubmit}>
      {/* Said at the top, before anything is filled in. The server refuses the
          write either way; this is about not letting somebody describe a fault
          and choose a technician first. */}
      {windowClosed && (
        <div className="mb-4 flex items-start gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 text-sm">
            <p className="font-medium text-card-foreground">
              Tickets can only be raised between {window_?.label}.
            </p>
            <p className="mt-0.5 text-muted-foreground">
              It is outside those hours now, so this form cannot be submitted. Tickets
              already open are still worked, assigned and resolved at any hour — an
              administrator can change the window in Settings.
            </p>
          </div>
        </div>
      )}
      <FormGrid className="space-y-3">
        <FormDivider label="Who needs help" />
        <div className="grid gap-4 sm:grid-cols-3">
          <FormRow stacked label="Raise for" htmlFor="ticket-kind" required>
            <Select
              value={subjectKind}
              onValueChange={(v) => {
                setSubjectKind(v as "operator" | "customer");
                // The old selection belongs to the other list; keep nothing stale.
                setSubject(null); set("machine_id", "");
                setHubName(""); setHubId(null); setTechnicianIds([]); setSubjectIncharge(null); setIsMptv(false);
              }}
            >
              <SelectTrigger id="ticket-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="operator">Operator</SelectItem>
                <SelectItem value="customer">Direct customer</SelectItem>
              </SelectContent>
            </Select>
          </FormRow>

          <FormRow
            stacked
            className="sm:col-span-2"
            label={subjectKind === "operator" ? "Which operator" : "Which customer"}
            htmlFor="ticket-subject"
            required
          >
            <TicketSubjectPicker
              id="ticket-subject"
              kind={subjectKind}
              value={subject}
              onChange={(value, record) => {
                setSubject(value);
                set("machine_id", "");
                // Hub comes from the record, which is why the picker hands it back.
                const rec = record as (Operator | Customer | null) | undefined;
                setHubName(rec?.hub_name ?? "");
                setHubId(rec?.hub_id ? Number(rec.hub_id) : null);
                // The operator's own technician leads the team by default.
                setSubjectIncharge(
                  value?.type === "operator" && (rec as Operator | null)?.service_incharge_id
                    ? Number((rec as Operator).service_incharge_id)
                    : null,
                );
                // MP TV's backbone operator flips the form to the line-fault shape.
                const mptv = value?.type === "operator" && isBackboneOperator(rec as Operator | null);
                setIsMptv(mptv);
                setForm((f) => ({
                  ...f,
                  // Pre-filled from the operator's own hub and fully editable —
                  // the desk overrides it whenever the line work is elsewhere.
                  hub_id: mptv && rec?.hub_id ? String(rec.hub_id) : "",
                  from_hub_id: "",
                  to_hub_id: "",
                  trunk_link_id: "",
                  line_category: mptv ? "main_line" : "",
                }));
                // Not cleared here: the hub effect above sets it, and clearing
                // from both places is what made the suggestion disappear.
              }}
            />
          </FormRow>
        </div>

        {/* A MEN POWER fault may be attached to a named run. Its endpoint hubs
            are recorded from that link without asking for separate From/To
            fields on this operator's form. */}
        {subject && isMptv && (
          <div className="grid gap-4 sm:grid-cols-3">
            <FormRow
              stacked
              className="sm:col-span-2"
              label="Trunk link"
              htmlFor="ticket-trunk-link"
              hint={
                trunkOptions.length === 0
                  ? "No trunk links yet — add them under CRM › Trunk Links, or continue without one."
                  : "Choose a named trunk when applicable, or leave this blank."
              }
            >
              <SearchableSelect
                id="ticket-trunk-link"
                value={form.trunk_link_id}
                onValueChange={pickTrunk}
                options={trunkOptions}
                placeholder={trunkOptions.length === 0 ? "No trunk links defined" : "Choose the trunk"}
                searchPlaceholder="Trunk name, code or hub…"
              />
            </FormRow>
          </div>
        )}

        {subject && (
          <div className="grid gap-4 sm:grid-cols-3">
            {isMptv ? (
              <FormRow stacked label="Hub" htmlFor="ticket-hub" required>
                <SearchableSelect
                  id="ticket-hub"
                  value={form.hub_id}
                  onValueChange={(v) => set("hub_id", v)}
                  options={hubOptions}
                  placeholder="Choose any hub"
                  searchPlaceholder="Hub name or code…"
                />
              </FormRow>
            ) : (
              <FormRow stacked label="Hub">
                <Input value={hubName || "—"} readOnly className="bg-muted/40" />
              </FormRow>
            )}

            {!isMptv && (
              <>
                <FormRow stacked label="From" htmlFor="ticket-from-hub">
                  <SearchableSelect
                    id="ticket-from-hub"
                    value={form.from_hub_id}
                    onValueChange={(v) =>
                      // Hand-editing an end detaches the named trunk — see pickTrunk.
                      setForm((f) => ({
                        ...f,
                        from_hub_id: v,
                        to_hub_id: f.to_hub_id === v ? "" : f.to_hub_id,
                        trunk_link_id: "",
                      }))
                    }
                    options={hubOptions}
                    placeholder="Origin hub"
                    searchPlaceholder="Hub name or code…"
                  />
                </FormRow>

                <FormRow stacked label="To" htmlFor="ticket-to-hub">
                  <SearchableSelect
                    id="ticket-to-hub"
                    value={form.to_hub_id}
                    onValueChange={(v) => setForm((f) => ({ ...f, to_hub_id: v, trunk_link_id: "" }))}
                    options={hubOptions.filter((option) => option.value !== form.from_hub_id)}
                    placeholder="Destination hub"
                    searchPlaceholder="Hub name or code…"
                  />
                </FormRow>
              </>
            )}
          </div>
        )}

        <FormDivider label="What went wrong, and who fixes it" />
        {/* The Problem summary field is gone from every ticket. The server
            derives the title from the endpoints when present, then the details. */}
        <div className="grid gap-4 sm:grid-cols-3">
          {/* A backbone fault is always on the main line, so there is no choice
              to offer — just a note. A normal ticket keeps the line picker. */}
          {isMptv ? (
            <FormRow stacked label="Line category">
              <Input value="Main Line" readOnly className="bg-muted/40" />
            </FormRow>
          ) : (
            <FormRow stacked label="Line category" htmlFor="ticket-line-category">
              <Select
                value={form.line_category}
                onValueChange={(value) =>
                  // Switching away from Internet drops the provider so a stale
                  // choice never travels with a line that no longer has one.
                  setForm((f) => ({
                    ...f,
                    line_category: value,
                    internet_provider: value === "internet" ? f.internet_provider : "",
                  }))
                }
              >
                <SelectTrigger id="ticket-line-category">
                  <SelectValue placeholder="Choose a line" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="main_line">Main Line</SelectItem>
                  <SelectItem value="sub_line">Sub Line</SelectItem>
                  <SelectItem value="local_line">Local Line</SelectItem>
                  <SelectItem value="internet">Internet</SelectItem>
                </SelectContent>
              </Select>
            </FormRow>
          )}

          <FormRow stacked label="Urgency">
            <Select value={form.priority} onValueChange={(value) => set("priority", value)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
              </SelectContent>
            </Select>
          </FormRow>

          <FormRow stacked label="Fix method">
            <Select value={form.resolution_type} onValueChange={(value) => set("resolution_type", value)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="remote">Remote fix</SelectItem>
                <SelectItem value="in_person">Technician visit</SelectItem>
              </SelectContent>
            </Select>
          </FormRow>
        </div>

        {/* Type and Work are settings-backed dropdowns the desk can grow on the
            fly. When the line is Internet, a third field names the provider —
            the same TICK / BSNL / RailWire the server insists on. */}
        <div className="grid gap-4 sm:grid-cols-3">
          <FormRow
            stacked
            label="Type"
            htmlFor="ticket-type"
            hint="What kind of ticket this is. Pick one or type a new one."
          >
            <CreatableCombobox
              optionsKey="mptv_ticket_type"
              value={form.ticket_type}
              onChange={(value) => set("ticket_type", value)}
              placeholder="Complaint, Installation…"
            />
          </FormRow>

          <FormRow
            stacked
            label="Work"
            htmlFor="ticket-work"
            hint="The work to be done. Pick one or type a new one."
          >
            <CreatableCombobox
              optionsKey="mptv_ticket_work"
              value={form.work_type}
              onChange={(value) => set("work_type", value)}
              placeholder="Cable repair, Splicing…"
            />
          </FormRow>

          {!isMptv && form.line_category === "internet" && (
            <FormRow stacked label="Internet provider" htmlFor="ticket-provider" required>
              <Select
                value={form.internet_provider}
                onValueChange={(value) => set("internet_provider", value)}
              >
                <SelectTrigger id="ticket-provider">
                  <SelectValue placeholder="Choose the provider" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="RailWire">RailWire</SelectItem>
                  <SelectItem value="BSNL">BSNL</SelectItem>
                  <SelectItem value="TICK">TICK</SelectItem>
                </SelectContent>
              </Select>
            </FormRow>
          )}
        </div>

        {/* The description takes the width it needs and the two fields that
            depend on what was chosen above sit beside it, so neither costs a row
            of its own. With nothing beside it the box simply spans the width. */}
        <div className="grid gap-4 sm:grid-cols-3">
          <FormRow
            stacked
            className={sideFields ? "sm:col-span-2" : "sm:col-span-3"}
            label="Problem details"
            htmlFor="ticket-description"
          >
            <Textarea
              id="ticket-description"
              rows={3}
              value={form.description}
              onChange={(event) => set("description", event.target.value)}
              placeholder="Describe the symptoms in the caller's own words."
            />
          </FormRow>

          {sideFields && (
            <div className="space-y-3">
              {/* Only for a site visit. A remote fix is finished from the office,
                  so there is nobody to send — and naming one would start an
                  acceptance clock the technician's own portal tells them to
                  ignore. */}
              {showTechnician && (
                <FormRow stacked label="Field technicians">
                  {/*
                    * Rendered only once the technicians are in hand.
                    *
                    * Mounted earlier, this Select had a value ("none", or the id
                    * the hub effect had just chosen) that matched none of its
                    * items, because the list was still empty. Radix resolves
                    * that by firing onValueChange with its own fallback — which
                    * overwrote the suggestion a moment after it was set, so the
                    * field always read "Leave unassigned". Waiting for the
                    * options means the value always matches something that
                    * exists.
                    */}
                  {technicians.length === 0 ? (
                    <Input readOnly className="bg-muted/40" value="No active technicians" />
                  ) : (
                    <TechnicianTeamPicker
                      value={technicianIds}
                      onChange={setTechnicianIds}
                      options={technicianOptions}
                      names={technicianNames}
                    />
                  )}
                </FormRow>
              )}

              {showEquipment && (
                <FormRow stacked label="Installed equipment">
                  <Select
                    value={form.machine_id || "none"}
                    onValueChange={(value) => set("machine_id", value === "none" ? "" : value)}
                    disabled={machinesLoading || machines.length === 0}
                  >
                    <SelectTrigger><SelectValue placeholder="No equipment selected" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No equipment selected</SelectItem>
                      {machines.map((machine) => (
                        <SelectItem key={machine.id} value={String(machine.id)}>
                          {machine.machine_id} · {machine.make} {machine.model}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormRow>
              )}
            </div>
          )}
        </div>
      </FormGrid>

        <div className="flex gap-2 justify-start pt-4 mt-4">
          <Button type="button" variant="outline" disabled={saving}
                  onClick={() => confirmDiscard(leave)}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || windowClosed}>
            {saving
              ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Raising…</>
              : windowClosed ? "Outside raising hours" : "Raise Ticket"}
          </Button>
        </div>
      </form>
    </FormPage>
  );
}
