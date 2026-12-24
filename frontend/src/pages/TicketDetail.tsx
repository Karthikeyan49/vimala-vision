import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, Check, CheckCircle2, Clock3, Loader2, MapPin, Moon, Send, Trash2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { DetailPageHeader } from "@/components/DetailPageHeader";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { InlineField } from "@/components/InlineField";
import { JobVisitProof } from "@/components/JobVisitProof";
import { TicketMaterialsPanel } from "@/components/TicketMaterialsPanel";
import { TechnicianTeamPicker } from "@/components/TechnicianTeamPicker";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { cn } from "@/lib/utils";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { describeTicketChange } from "@/hooks/useTicketPulse";
import { attendanceApi } from "@/lib/api/mptv/attendance";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { employeeApi } from "@/lib/api/mptv/employees";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { coords, dash, formatDateTime, humanise, mayDoTicketAction, mayApproveMaterials } from "@/lib/mptv";
import type { Employee } from "@/types/mptv/employees";
import type { SuggestedTechnician, TicketDetail as TicketDetailType } from "@/types/mptv/tickets";
import { ScrollableX } from "@/components/ui/scrollable-x";

function isPast(value: string | null): boolean {
  if (!value) return false;
  const time = new Date(value.replace(" ", "T")).getTime();
  return !Number.isNaN(time) && time < Date.now();
}

export default function TicketDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const auth = useAuth();
  const { staffRole } = auth;
  const [ticket, setTicket] = useState<TicketDetailType | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [suggested, setSuggested] = useState<SuggestedTechnician | null>(null);
  /** The team being edited, lead first; null while nobody is editing it. */
  const [teamDraft, setTeamDraft] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  /*
   * Sending a proof photo back asks why, and the reason is written to the
   * ticket for the technician to read.
   *
   * It used to ask through window.prompt. That is the browser's dialog, not
   * ours: it cannot be styled, it says "mptvtest.kynetropo.com says" above the
   * question, it offers a bare OK against an empty box with no hint of what a
   * good answer looks like, and on a phone it is a system sheet over the app.
   * §6.3 — a side action opens a dialog where you already are.
   */
  const [rejectFor, setRejectFor]   = useState<number | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [defectCategory, setDefectCategory] = useState("");
  const [lineCategory, setLineCategory] = useState("");
  const viewedRef = useRef(false);

  const may = (action: string) => mayDoTicketAction(staffRole, action);

  const handleDelete = async () => {
    setBusy("delete");
    try {
      await ticketApi.remove(id!);
      toast.success("Ticket deleted");
      // Back to the queue: the record this page is about no longer exists.
      navigate("/tickets", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this ticket");
      setBusy(null);
    }
  };


  const load = async () => {
    if (!id) return;
    try {
      // skipCache: apiFetch keeps a GET for 60 seconds and hands back the same
      // promise. Re-reading a ticket after acting on it — or after arriving
      // from a board that has just changed — has to be a real request.
      const res = await ticketApi.get(id, { skipCache: true });
      setTicket(res.data);
      setResolutionNotes(res.data.resolution_notes ?? "");
      setDefectCategory(res.data.defect_category ?? "");
      setLineCategory(res.data.line_category ?? "");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Ticket not found");
      navigate("/tickets");
    } finally {
      setLoading(false);
    }
  };

  /*
   * ── Watching the ticket while somebody else works on it ──────────────────
   *
   * The technician accepts the job on their phone; the desk next door
   * reassigns it; the escalation sweep pushes it to L2. Any of those can happen
   * while this page is open, and until now the only way to find out was to
   * press reload — so the office went on acting against whatever was on screen
   * when they arrived.
   *
   * This re-reads the whole ticket rather than using the cheap change feed the
   * lists poll, and deliberately so: what moves on THIS page includes the
   * timeline notes, the escalation trail and the office's verdict on the proof
   * photo, none of which live on the `tickets` row and none of which a diff of
   * that row could report. One request for one open page is the right trade.
   *
   * ## It must never take work away from the person reading it
   *
   * `load()` seeds the three resolution fields from the server. A background
   * refresh doing the same would wipe a half-written resolution note, so this
   * path writes ONLY `ticket` and leaves every editable field alone.
   *
   * And it does not run at all while the page is being worked in: an action in
   * flight, a dialog open, one of the resolution fields carrying an unsaved
   * edit, or simply the caret sitting in a field. `useAutoRefresh` keeps the
   * clock, so nothing runs in a hidden tab either, and coming back to the tab
   * is itself a refresh.
   */
  const dirty = note.trim() !== ""
    || resolutionNotes !== (ticket?.resolution_notes ?? "")
    || defectCategory !== (ticket?.defect_category ?? "")
    || lineCategory !== (ticket?.line_category ?? "");
  const undisturbed = busy === null && rejectFor === null && !deleteOpen && !dirty;

  // Mirrored for the poll, which compares what arrives against what is on
  // screen to decide whether it is worth saying anything out loud.
  const shown = useRef<TicketDetailType | null>(null);
  shown.current = ticket;
  const idle = useRef(undisturbed);
  idle.current = undisturbed;

  const watch = async () => {
    if (!id || !idle.current) return;
    // A field with the caret in it is work in progress even before its value
    // changes, and a re-render under somebody mid-sentence reads as the app
    // fighting them.
    const focused = document.activeElement?.tagName;
    if (focused === "INPUT" || focused === "TEXTAREA" || focused === "SELECT") return;

    try {
      const res = await ticketApi.get(id, { skipCache: true });
      const previous = shown.current;
      setTicket(res.data);
      if (!previous) return;
      // Said out loud: a status that flips in silence is one the reader will
      // not notice they are now acting against.
      const moved = describeTicketChange(previous, res.data);
      if (moved) {
        toast.info(moved, { description: "Someone else changed this ticket just now." });
      }
    } catch {
      // Nothing a reader can act on. The next tick tries again.
    }
  };

  useAutoRefresh(watch, 20_000);

  useEffect(() => {
    setLoading(true);
    viewedRef.current = false;
    void load();

    if (mayDoTicketAction(staffRole, "assign")) {
      employeeApi.list({ staff_role: "field_technician", status: "active", per_page: "all" })
        .then((res) => setEmployees(res.data ?? []))
        .catch(() => setEmployees([]));
      ticketApi.suggestTechnician(id!)
        .then((res) => setSuggested(res.data))
        .catch(() => setSuggested(null));
    }
    // `load` is intentionally page-local; id and role are the request keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, staffRole]);

  // Kept for the legacy first-view audit field. Acceptance and T1 no longer
  // depend on this office-side event.
  useEffect(() => {
    if (!ticket || viewedRef.current || ticket.first_viewed_at || !may("diagnose")) return;
    viewedRef.current = true;
    ticketApi.markViewed(ticket.id).then(() => load()).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket?.id, ticket?.first_viewed_at, staffRole]);

  const run = async (key: string, action: () => Promise<unknown>, success: string) => {
    setBusy(key);
    try {
      await action();
      toast.success(success);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  /**
   * Save the team (migration 207), lead first. Only a NEW lead restarts the
   * acceptance clock — adding or removing the others never does.
   */
  const saveTeam = (team: string[]) => {
    if (!ticket) return;
    const leadChanged = String(ticket.assigned_employee_id ?? "") !== (team[0] ?? "");
    void run(
      "assign",
      async () => {
        await ticketApi.update(ticket.id, { technician_ids: team.map(Number) });
        setTeamDraft(null);
      },
      team.length === 0
        ? "Technicians taken off this job."
        : leadChanged
          ? "Team saved. The acceptance clock is running for the new lead."
          : "Team saved.",
    );
  };

  const setStatus = (status: TicketDetailType["status"]) => {
    if (!ticket) return;
    void run(
      status,
      () => ticketApi.update(ticket.id, {
        status,
        resolution_notes: resolutionNotes.trim() || undefined,
        defect_category: defectCategory.trim() || undefined,
        line_category: (lineCategory || undefined) as TicketDetailType["line_category"] | undefined,
      }),
      `Ticket ${humanise(status)}`,
    );
  };

  const addNote = () => {
    if (!ticket || !note.trim()) {
      toast.error("Write a note first");
      return;
    }
    void run(
      "note",
      async () => {
        await ticketApi.addNote(ticket.id, note.trim());
        setNote("");
      },
      "Note added",
    );
  };

  if (loading) return <PageLoadingSkeleton rows={2} />;
  if (!ticket) return null;

  const resolved = ticket.status === "resolved" || ticket.status === "closed";
  /*
   * Deletable only until somebody has taken the job on.
   *
   * A ticket raised against the wrong operator, or twice, should stop existing
   * — a queue full of cancelled rows is a queue nobody reads. Once a technician
   * accepts, there is agreed work behind it and the way out is resolve or
   * close, which keep the history. The server enforces the same rule; this
   * only decides whether to offer the button.
   */
  const deletable = !ticket.accepted_at && (ticket.status === "open" || ticket.status === "assigned");

  // The team on the job, lead first (migration 207). An older server sends no
  // `technicians`, and the lead alone is the honest reading of that.
  const savedTeam = (ticket.technician_ids ?? (ticket.assigned_employee_id ? [ticket.assigned_employee_id] : [])).map(String);
  const team = teamDraft ?? savedTeam;
  const teamDirty = teamDraft !== null && teamDraft.join(",") !== savedTeam.join(",");
  const teamLabel = ticket.technicians && ticket.technicians.length > 0
    ? ticket.technicians.map((t) => (t.is_lead ? `${t.name} (lead)` : t.name)).join(", ")
    : (ticket.employee_name ?? "Unassigned");
  const assignedNotAccepted = !!ticket.assigned_employee_id && !ticket.accepted_at && !resolved;
  const acceptanceOverdue = assignedNotAccepted && isPast(ticket.accept_due_at);
  const latestVisit = ticket.attendance.length > 0
    ? ticket.attendance[ticket.attendance.length - 1]
    : null;
  const visitComplete = !!latestVisit?.check_out_time && !!latestVisit.proof_image_path;
  const canBeginOfficeWork = !!ticket.accepted_at || !ticket.assigned_employee_id;
  const canResolveRemote = ticket.resolution_type === "remote" && canBeginOfficeWork;
  /*
   * Where the visit photo was actually taken.
   *
   * This used to fall back to the customer's address and then the hub when the
   * visit carried no `location_name` — so a photo taken anywhere at all was
   * captioned with the OPERATOR's address, stated as fact. That is worse than
   * saying nothing: the caption is the only thing anyone checks the photo
   * against.
   *
   * The visit row carries the position it was checked in at, so the coordinates
   * answer the question honestly. A name is used when one was recorded; failing
   * that the coordinates themselves; and failing both, nothing. The operator's
   * address is never an answer to "where was this taken".
   */
  const visitCoords = coords(latestVisit?.check_in_lat, latestVisit?.check_in_lng);
  const visitLocation = latestVisit?.location_name || visitCoords || null;
  /** A map link, but only when there is a real fix behind it. */
  const visitMapUrl = latestVisit?.check_in_lat != null && latestVisit?.check_in_lng != null
    ? `https://www.google.com/maps?q=${latestVisit.check_in_lat},${latestVisit.check_in_lng}`
    : null;
  /*
   * A remote fix never leaves the desk, so three of these steps can never
   * happen on one: nobody is assigned, nobody accepts, and there is no visit to
   * start. Showing them as "Pending" for the life of the ticket reads as work
   * outstanding when the ticket is simply not that shape.
   *
   * "Work started" marks a technician beginning an on-site job. It was left in
   * when the other two were dropped, so a remotely-fixed ticket showed a
   * pipeline that went Raised → Work started (pending, forever) → Resolved —
   * a step stuck open on a ticket that was already finished.
   */
  const lifecycle = [
    {
      label: "Raised",
      at: ticket.created_at,
      by: ticket.raised_by_name ?? null,
    },
    {
      label: "Technician assigned",
      at: ticket.assigned_at,
      by: ticket.assigned_at ? ticket.employee_name ?? "Technician" : null,
      description: ticket.assigned_at ? undefined : "Nobody assigned yet",
    },
    {
      label: "Job accepted",
      at: ticket.accepted_at,
      by: ticket.accepted_at
        ? ticket.accepted_by_name ?? ticket.employee_name ?? "Technician"
        : null,
      warning: !ticket.accepted_at && ticket.assigned_at && isPast(ticket.accept_due_at),
      description: ticket.accepted_at
        ? undefined
        : ticket.assigned_at
          ? `Waiting · deadline ${formatDateTime(ticket.accept_due_at)}`
          : "Waiting for assignment",
    },
    { label: "Work started", at: ticket.started_at, by: null },
    { label: "Resolved", at: ticket.resolved_at, by: null },
    { label: "Closed", at: ticket.closed_at, by: null },
  ].filter((step) => !(
    ticket.resolution_type === "remote"
    && (step.label === "Technician assigned"
      || step.label === "Job accepted"
      || step.label === "Work started")
  ));

  return (
    <div className="space-y-6">
      <DetailPageHeader
        backFallback="/tickets"
        title={ticket.ticket_number}
        subtitle={ticket.title}
        badges={(
          <>
            <StatusBadge value={ticket.resolution_type} />
            <StatusBadge value={ticket.priority} />
            <StatusBadge value={ticket.status} />
            {/*
              * v2 §2.6 — raised outside the hours tickets are expected in.
              *
              * The ticket is real and is worked exactly like any other; the
              * flag only says it is left out of the response-time average, so
              * nobody is measured on a fault reported at half past one. Until
              * now that promise was made in Settings and kept nowhere: the flag
              * was computed, never stored, and shown on no screen at all.
              *
              * Neutral, not a warning colour. Raising a fault out of hours is
              * not something the person who raised it did wrong.
              */}
            {ticket.within_window === false && (
              <Badge
                variant="outline"
                className="gap-1 border-border text-muted-foreground"
                title="Raised outside the ticket window set in Settings. It is worked normally, but left out of the response-time average."
              >
                <Moon className="h-3 w-3 shrink-0" /> Outside hours
              </Badge>
            )}
          </>
        )}
        actions={may("delete") && deletable ? (
          <Button
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => setDeleteOpen(true)}
            disabled={busy !== null}
          >
            <Trash2 className="h-4 w-4" /> Delete
          </Button>
        ) : undefined}
      />

      {/* Sending a proof photo back. A dialog, not window.prompt: the reason is
          written to the ticket and the technician reads it, so it is worth a
          field with a label, a placeholder that shows what a useful answer looks
          like, and a Send back that stays disabled until something is typed. */}
      <Dialog
        open={rejectFor !== null}
        onOpenChange={(v) => { if (!v && busy === null) setRejectFor(null); }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send this photo back?</DialogTitle>
            <DialogDescription>
              {latestVisit?.employee_name
                ? `${latestVisit.employee_name} sees this on their phone and re-takes the photo.`
                : "The technician sees this on their phone and re-takes the photo."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="reject-note">What is wrong with it?</Label>
            <Textarea
              id="reject-note"
              rows={3}
              autoFocus
              value={rejectNote}
              onChange={(event) => setRejectNote(event.target.value)}
              placeholder="Too dark to read the meter — take it again with the flash on"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => setRejectFor(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              // A reason is the whole point of the dialog; without one the
              // technician is told to redo the visit and not told why.
              disabled={busy !== null || !rejectNote.trim()}
              onClick={() => {
                const id = rejectFor;
                if (id === null) return;
                const why = rejectNote.trim();
                setRejectFor(null);
                void run("reject-proof",
                  () => attendanceApi.approveProof(id, false, why),
                  "Proof photo sent back");
              }}
            >
              {busy === "reject-proof"
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Sending back…</>
                : "Send back"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={handleDelete}
        title={`Delete ${ticket.ticket_number}?`}
        description={
          <>
            This removes the ticket and its notes for good. Only do this for one
            raised by mistake — nobody has accepted it yet, so no work is lost.
          </>
        }
      />

      {/* The outcome, stated before anything else on the page.
          A closed ticket opened from a list is being CHECKED, not worked: the
          first question is "did this get sorted", and the answer was previously
          only inferable from a small grey badge in the header and a date buried
          in the stepper. */}
      {resolved && (
        <div className="rounded-xl border border-success/30 bg-success/10 p-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
            <div>
              {/* text-success, not text-success-foreground: the latter is white,
                  meant for text ON a solid success fill, and would vanish on this tint. */}
              <p className="text-sm font-semibold text-success">
                {ticket.status === "closed"
                  ? "This ticket has been resolved and closed"
                  : "This ticket has been resolved"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {ticket.resolved_at
                  ? `The issue was resolved on ${formatDateTime(ticket.resolved_at)}.`
                  : "The issue is marked resolved."}
                {ticket.status === "closed" && ticket.closed_at
                  ? ` Closed ${formatDateTime(ticket.closed_at)}.`
                  : ""}
              </p>
            </div>
          </div>
        </div>
      )}

      {assignedNotAccepted && (
        <div className={acceptanceOverdue
          ? "rounded-xl border border-destructive/40 bg-destructive/5 p-4"
          : "rounded-xl border border-border bg-muted/30 p-4"}
        >
          <div className="flex items-start gap-3">
            <Clock3 className={acceptanceOverdue ? "h-5 w-5 shrink-0 text-destructive" : "h-5 w-5 shrink-0 text-primary"} />
            <div>
              <p className={acceptanceOverdue ? "text-sm font-semibold text-destructive" : "text-sm font-semibold text-foreground"}>
                Assigned to {ticket.employee_name ?? "a technician"}
                {(ticket.team_size ?? 1) > 1 && ` and ${(ticket.team_size ?? 1) - 1} more`}, but not accepted
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                {ticket.accept_due_at
                  ? `${acceptanceOverdue ? "Acceptance was due" : "The technician must accept by"} ${formatDateTime(ticket.accept_due_at)}.`
                  : "The technician must accept this job before work begins."}
                {" "}Assignment alone does not start the resolution flow.
              </p>
            </div>
          </div>
        </div>
      )}

      {ticket.escalation_level > 0 && !resolved && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />
            <div>
              <p className="text-sm font-semibold text-destructive">
                Escalated to L{ticket.escalation_level + 1}
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                {ticket.escalation_level === 1
                  ? "The assigned technician missed the acceptance deadline. This ticket is now waiting on L2 Technical."
                  : "The ticket remained unresolved for the full L2 window. It is now waiting on the L3 Lead."}
                {ticket.escalated_at && ` Escalated ${formatDateTime(ticket.escalated_at)}.`}
              </p>
            </div>
          </div>
        </div>
      )}

      <SectionCard title="Ticket progress">
        <ScrollableX className="-mx-1 px-1 pb-2">
          <ol className="flex min-w-max">
            {lifecycle.map((item, index) => {
              const completed = !!item.at;
              // The line to the NEXT step is only green once that next step has
              // happened. Colouring it from this step would draw a finished
              // green run into a circle still showing "Pending".
              const nextDone = index < lifecycle.length - 1 && !!lifecycle[index + 1].at;

              return (
                <li key={item.label} className="relative w-40 pr-5 sm:w-48">
                  {/* A filled disc with a tick, not a dot. Down a row of six the
                      tick is what separates "done" from "not yet" at a glance —
                      two sizes of the same circle do not. */}
                  <span
                    className={cn(
                      "relative z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 bg-card",
                      item.warning
                        ? "border-warning bg-warning text-white"
                        : completed
                          ? "border-success bg-success text-white"
                          : "border-muted-foreground/25 text-transparent",
                    )}
                  >
                    {completed || item.warning
                      ? <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />
                      : <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" aria-hidden />}
                  </span>
                  {index < lifecycle.length - 1 && (
                    <span
                      className={cn(
                        "absolute left-6 top-3 h-0.5 w-[calc(100%-1.5rem)] -translate-y-1/2",
                        nextDone ? "bg-success" : "bg-border",
                      )}
                    />
                  )}
                  <div className={completed ? "mt-3" : "mt-3 text-muted-foreground"}>
                    <p className="text-sm font-medium text-card-foreground">{item.label}</p>
                    <p className="mt-0.5 text-xs">{item.at ? formatDateTime(item.at) : "Pending"}</p>
                    {item.by && <p className="mt-0.5 text-xs">{item.by}</p>}
                    {item.description && <p className="mt-0.5 text-xs">{item.description}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </ScrollableX>
      </SectionCard>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Ticket details">
            <DetailFieldGrid cols={2}>
              <InlineField
                label={ticket.subject_type === "operator" ? "Operator" : "Customer"}
                display={`${dash(ticket.subject_name ?? ticket.customer_name)} · ${dash(ticket.subject_code ?? ticket.customer_code)}`}
              />
              <InlineField label="Phone" value={ticket.subject_phone ?? ticket.customer_phone} />
              <InlineField label="Hub" value={ticket.hub_name} />
              {ticket.resolution_type === "in_person" && (
                <InlineField
                  label={(ticket.team_size ?? 1) > 1 ? "Technicians" : "Technician"}
                  display={teamLabel}
                />
              )}
              {/* The named run, when the fault was raised against one. Shown above
                  the raw hub pair because that is what the desk chose. */}
              {ticket.trunk_link_name && (
                <InlineField label="Trunk link" display={ticket.trunk_link_name} />
              )}
              {ticket.from_hub_name && (
                <InlineField label="Line" display={`${ticket.from_hub_name} → ${dash(ticket.to_hub_name)}`} />
              )}
              <InlineField label="Equipment" display={ticket.machine_code ? `${ticket.machine_code} · ${dash(ticket.machine_model)}` : "—"} />
              <InlineField label="Raised by" display={ticket.raised_by_name ?? humanise(ticket.raised_by)} />
              <InlineField label="Raised at" display={formatDateTime(ticket.created_at)} />
              {ticket.ticket_type && <InlineField label="Type" display={ticket.ticket_type} />}
              {ticket.work_type && <InlineField label="Work" display={ticket.work_type} />}
              {ticket.line_category && (
                <InlineField
                  label="Line category"
                  display={humanise(ticket.line_category) + (ticket.internet_provider ? ` · ${ticket.internet_provider}` : "")}
                />
              )}
            </DetailFieldGrid>
            {ticket.description && (
              <div className="border-t pt-4 mt-4">
                <p className="text-sm text-muted-foreground">Reported problem</p>
                <p className="text-sm text-card-foreground mt-1 whitespace-pre-wrap">{ticket.description}</p>
              </div>
            )}
          </SectionCard>

          {ticket.resolution_type === "in_person" && (
            <SectionCard
              title="Technical resolution"
              subtitle="The field work, fault record, and proof in one place."
            >
              <div className="space-y-4">
                <DetailFieldGrid cols={3}>
                  <InlineField label="Technician" value={latestVisit?.employee_name ?? ticket.employee_name} />
                  <InlineField label="Resolved at" display={formatDateTime(ticket.resolved_at)} />
                  <InlineField
                    label="Fault recorded"
                    display={[ticket.line_category ? humanise(ticket.line_category) : null, ticket.defect_category].filter(Boolean).join(" · ") || "—"}
                  />
                </DetailFieldGrid>

                {ticket.resolution_notes && (
                  <div className="border-t pt-4">
                    <p className="text-sm text-muted-foreground">Resolution notes</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-card-foreground">{ticket.resolution_notes}</p>
                  </div>
                )}

                {!latestVisit ? (
                  <p className="border-t pt-4 text-sm text-muted-foreground">No technician visit has started.</p>
                ) : (
                  <div className="space-y-4 border-t pt-4">
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                      <span>GPS on {formatDateTime(latestVisit.check_in_time)}</span>
                      <span>GPS off {formatDateTime(latestVisit.check_out_time)}</span>
                      <span>{visitComplete ? "Visit complete" : latestVisit.is_open ? "GPS attendance is on" : "Visit incomplete"}</span>
                      {visitLocation && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" />
                          {visitLocation}
                        </span>
                      )}
                    </div>
                    {latestVisit.proof_image_path && (
                      <JobVisitProof visit={latestVisit} fallbackLocation={visitLocation} />
                    )}

                    {latestVisit.proof_image_path && may("resolve") && (
                      <div className="flex flex-wrap items-center gap-2">
                        {latestVisit.proof_approved_at ? (
                          <p className="text-sm text-success">
                            Photo approved on {formatDateTime(latestVisit.proof_approved_at)}
                          </p>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => run("approve-proof",
                                () => attendanceApi.approveProof(latestVisit.id, true),
                                "Proof photo approved")}
                            >
                              Approve photo
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() => { setRejectNote(""); setRejectFor(latestVisit.id); }}
                            >
                              Send back
                            </Button>
                            {latestVisit.proof_rejected_note && (
                              <p className="text-xs text-destructive">
                                Sent back: {latestVisit.proof_rejected_note}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </SectionCard>
          )}

          <SectionCard title="Timeline">
            <div className="space-y-3">
              {ticket.notes.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-4">Nothing recorded yet</p>
              )}
              {/* A rail of marks rather than a flat grey bar. Each entry is a
                  thing that HAPPENED — every one of them is complete by the time
                  it appears — so they all carry the same green tick, and the
                  connecting line is what makes them read as one sequence. */}
              {ticket.notes.map((entry, index) => (
                <div key={entry.id} className="relative flex gap-3 pb-3 last:pb-0">
                  {index < ticket.notes.length - 1 && (
                    <span className="absolute left-[0.6875rem] top-6 bottom-0 w-px bg-border" aria-hidden />
                  )}
                  <span className="relative z-10 mt-0.5 flex h-[1.375rem] w-[1.375rem] shrink-0 items-center justify-center rounded-full bg-success text-white">
                    <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-card-foreground whitespace-pre-wrap">{entry.note}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <span className="font-medium">{entry.author_name}</span>
                      {" · "}{formatDateTime(entry.created_at)}
                    </p>
                  </div>
                </div>
              ))}
              {may("note") && ticket.status !== "closed" && (
                <div className="border-t pt-4">
                  <FormGrid>
                    <FormRow label="New timeline note" htmlFor="ticket-note" hint="Record a call, diagnosis, handover, or other useful update.">
                      <Textarea id="ticket-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="What happened?" />
                      <Button size="sm" onClick={addNote} disabled={busy !== null || !note.trim()}>
                        {busy === "note" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        Add note
                      </Button>
                    </FormRow>
                  </FormGrid>
                </div>
              )}
            </div>
          </SectionCard>

          {/* Migration 157 — what the technician used. Approving it takes it
              out of stock, so that is the inventory manager's call (the
              Material Approvals grant, migration 208), not a ticket verb. */}
          <TicketMaterialsPanel
            ticketId={ticket.id}
            canApprove={mayApproveMaterials(auth)}
            canRecord={may("resolve")}
          />
        </div>

        <div className="space-y-6">
          <SectionCard title="Office actions">
            {ticket.status === "closed" ? (
              <p className="text-sm text-muted-foreground">This ticket is closed and cannot be edited.</p>
            ) : (
              <div className="space-y-5">
                {may("assign") && ticket.resolution_type === "in_person" && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-card-foreground">Technicians</p>
                    {/* The whole team, lead first (migration 207). Edited as a
                        draft and saved in one go, so building a team of three
                        is one change on the ticket rather than three. */}
                    <TechnicianTeamPicker
                      value={team}
                      onChange={setTeamDraft}
                      options={employees.map((e) => ({
                        value: String(e.id),
                        label: e.hub_name ? `${e.name} · ${e.hub_name}` : e.name,
                        keywords: e.hub_name ?? "",
                      }))}
                      names={{
                        ...Object.fromEntries((ticket.technicians ?? []).map((t) => [String(t.id), t.name])),
                        ...Object.fromEntries(employees.map((e) => [String(e.id), e.name])),
                      }}
                      disabled={busy !== null}
                    />
                    {suggested && !team.includes(String(suggested.id)) && (
                      <Button type="button" variant="secondary" className="w-full justify-center"
                              onClick={() => setTeamDraft([...team, String(suggested.id)])} disabled={busy !== null}>
                        <UserCheck className="h-4 w-4" /> Add suggested: {suggested.name}
                      </Button>
                    )}
                    {teamDirty && (
                      <div className="flex gap-2">
                        <Button type="button" className="flex-1 justify-center" disabled={busy !== null}
                                onClick={() => saveTeam(team)}>
                          {busy === "assign" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                          Save team
                        </Button>
                        <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setTeamDraft(null)}>
                          Undo
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {may("accept") && assignedNotAccepted && (
                  <Button
                    className="w-full justify-center shadow-sm"
                    disabled={busy !== null}
                    onClick={() => run("accept",
                      () => ticketApi.accept(ticket.id),
                      "Job accepted on the technician's behalf")}
                  >
                    {busy === "accept" ? "Accepting…" : `Accept for ${ticket.employee_name ?? "technician"}`}
                  </Button>
                )}

                {may("resolve") && !resolved && ticket.resolution_type === "remote" && (
                  <div className="space-y-4 border-t pt-5">
                    <p className="text-sm font-medium text-card-foreground">Remote resolution</p>
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">Line affected</p>
                      <Select value={lineCategory} onValueChange={setLineCategory}>
                        <SelectTrigger className="min-h-11"><SelectValue placeholder="Choose the affected line" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="main_line">Main Line</SelectItem>
                          <SelectItem value="sub_line">Sub Line</SelectItem>
                          <SelectItem value="local_line">Local Line</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">Defect found</p>
                      <CreatableCombobox
                        optionsKey={DROPDOWN_KEYS.defectCategory}
                        value={defectCategory}
                        onChange={setDefectCategory}
                        placeholder="Choose or add the cause"
                      />
                    </div>
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">How it was fixed</p>
                      <Textarea id="resolution-notes" rows={4} value={resolutionNotes} onChange={(event) => setResolutionNotes(event.target.value)} />
                    </div>
                    <Button className="w-full justify-center shadow-sm" onClick={() => setStatus("resolved")} disabled={busy !== null || !canResolveRemote}>
                      {busy === "resolved" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      Mark remote ticket solved
                    </Button>
                  </div>
                )}

                {ticket.resolution_type === "in_person" && !resolved && (
                  <p className="text-sm text-muted-foreground">Field work is completed from the technician portal.</p>
                )}

                {may("close") && ticket.status === "resolved" && (
                  <Button className="w-full justify-center shadow-sm" onClick={() => setStatus("closed")} disabled={busy !== null}>
                    Close ticket
                  </Button>
                )}
              </div>
            )}
          </SectionCard>

          {ticket.escalations.length > 0 && (
            <SectionCard title="Escalation trail">
              <div className="space-y-3">
                {ticket.escalations.map((escalation) => (
                  <div key={escalation.id} className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge value={`level_${escalation.level}`} className="text-destructive" />
                      <span className="text-xs text-muted-foreground">{formatDateTime(escalation.created_at)}</span>
                    </div>
                    <p className="text-xs text-card-foreground mt-2">Sent to {humanise(escalation.notified_role)}</p>
                    <p className="text-xs text-muted-foreground mt-1">{escalation.message}</p>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}
