import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, Camera, CheckCircle2, MapPin, Navigation, Phone, RotateCcw, ShieldCheck, Users,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import {
  TechCard, TechPortalScreen, TechPrimaryAction,
} from "@/components/TechPortalScreen";
import { TicketMaterialsPanel } from "@/components/TicketMaterialsPanel";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { describeTicketChange } from "@/hooks/useTicketPulse";
import { attendanceApi } from "@/lib/api/mptv/attendance";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { ticketApi } from "@/lib/api/mptv/tickets";
import {
  acceptedAt, detailNeedsAcceptance, techPortalTicketApi,
} from "@/lib/api/techPortal";
import { getPosition } from "@/lib/geo";
import { compressImage } from "@/lib/image";
import { formatDateTime, humanise, statusClass, ticketTeamLabel } from "@/lib/mptv";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import type { TicketDetail } from "@/types/mptv/tickets";

/**
 * The technician's phone workflow for one assigned job.
 *
 * Acceptance is a hard gate. Before it, this page has one action: Accept job.
 * After it, the six rows are the real-world order enforced by the backend:
 * accept → GPS ON → fix → photo → GPS OFF → solve.
 */
export default function TechJobDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { employeeId } = useAuth();

  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const retakeInputRef = useRef<HTMLInputElement>(null);
  const [retaking, setRetaking] = useState(false);
  const [lineCategory, setLineCategory] = useState("");
  const [defectCategory, setDefectCategory] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");

  /**
   * The technician's whole second action.
   *
   * Location is read FIRST and the upload is abandoned if it is refused: a
   * completion photo with no fix attached to it proves nothing about where the
   * work happened, and the server rejects it anyway. Asking here means the
   * refusal is explained in one sentence instead of arriving as a 422.
   */
  const finishJob = async (file: File) => {
    if (!ticket) return;
    setBusy(true);
    try {
      // allowCoarse: the photo is proof of a visit, not a geofenced clock-in.
      // A wifi-derived fix carries its own accuracy and is far better than a
      // technician stuck at a customer's door because GPS will not lock indoors.
      const pos = await getPosition({ allowCoarse: true });
      // Shrunk before it goes anywhere for a quicker upload. The server repeats
      // the validation and compression before storing the proof, so this client
      // step can never weaken the evidence policy.
      const shot = await compressImage(file);
      await techPortalTicketApi.completeWithPhoto(ticket.id, {
        file: shot,
        latitude: pos.latitude,
        longitude: pos.longitude,
        lineCategory,
        defectCategory: defectCategory.trim(),
        resolutionNotes: resolutionNotes.trim(),
      });
      toast.success("Job finished. Thanks — the office can see the photo.");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not finish the job");
    } finally {
      setBusy(false);
    }
  };

  /**
   * The office looked at the completion photo and sent it back.
   *
   * The replacement goes to the attendance session, not back through
   * /complete: the visit, its GPS fix and the fault record are already written
   * and are not what was disputed — only the photo is. /complete would also
   * refuse, because by the time a photo is sent back the ticket is normally
   * already `resolved`.
   *
   * No location is read here. The GPS point that proves where the work happened
   * was captured when the job was finished and still stands; asking for a fresh
   * fix would overwrite it with wherever the technician happens to be reading
   * their phone, which is worse evidence, not better.
   */
  const retakePhoto = async (file: File) => {
    const session = ticket?.attendance[ticket.attendance.length - 1];
    if (!session) return;
    setRetaking(true);
    try {
      const shot = await compressImage(file);
      await attendanceApi.uploadProof(session.id, shot);
      toast.success("New photo sent. The office will look at it again.");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send the new photo");
    } finally {
      setRetaking(false);
    }
  };

  const load = async () => {
    try {
      // skipCache: apiFetch holds a GET for 60 seconds and hands the same
      // promise back. Re-reading the job straight after finishing it has to be
      // a real request or the screen shows the state before the action.
      const res = await ticketApi.get(id!, { skipCache: true });
      setTicket(res.data);
      /*
       * Seeded with whatever the office recorded, so the technician is
       * confirming or correcting a real value instead of guessing at one. With
       * nothing shown there is no way for them to tell what was claimed, which
       * is the whole point of them checking it.
       *
       * `cur ||` so a reload — after a note, say — never undoes a choice already
       * made on this screen.
       */
      setLineCategory((cur) => cur || (res.data.line_category ?? ""));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open this job");
      navigate("/tech", { replace: true });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // This maintains the existing viewed-at audit trail. Acceptance remains the
    // actual escalation gate and is only written by the explicit action below.
    ticketApi.markViewed(id!).catch(() => undefined);
  }, [id]);

  /*
   * ── The job screen keeps up with the office ──────────────────────────────
   *
   * The queue behind this screen already refreshes itself every twenty seconds.
   * This one did not, so a technician who opened a job and stayed on it was
   * looking at a frozen page: the office could cancel it, hand it to somebody
   * else, or send their completion photo back, and the only way to find out was
   * to go back to the list and come in again. The one screen they actually
   * stand in front of was the one screen that did not update.
   *
   * Same twenty seconds as the queue, through the same hook — so it stops dead
   * in a backgrounded tab (an installed PWA is frozen outright anyway) and
   * fires the moment they come back from the phone call, which is when they
   * look at it.
   *
   * ## Never over the top of what they are doing
   *
   * `load()` seeds the fault fields; this path writes ONLY `ticket`, so the
   * line and defect they have already chosen and the notes they are typing
   * survive. It also holds off entirely while an upload is in flight or the
   * caret is in a field — losing a half-typed note on a phone means typing it
   * again on a phone.
   */
  const shown = useRef<TicketDetail | null>(null);
  shown.current = ticket;
  const idle = useRef(true);
  idle.current = !busy && !retaking;

  useAutoRefresh(async () => {
    if (!id || !idle.current) return;
    const focused = document.activeElement?.tagName;
    if (focused === "INPUT" || focused === "TEXTAREA" || focused === "SELECT") return;

    try {
      const res = await ticketApi.get(id, { skipCache: true });
      const previous = shown.current;
      setTicket(res.data);
      if (!previous) return;

      // The photo verdict first: it is the one change that puts work back on
      // the technician, and the send-back dialog on the office side promises
      // them they will see it here.
      const wasSentBack = previous.attendance[previous.attendance.length - 1];
      const nowSentBack = res.data.attendance[res.data.attendance.length - 1];
      if (nowSentBack?.proof_rejected_note
          && !nowSentBack.proof_approved_at
          && wasSentBack?.proof_rejected_note !== nowSentBack.proof_rejected_note) {
        toast.warning("The office sent your photo back", {
          description: nowSentBack.proof_rejected_note,
        });
        return;
      }
      if (nowSentBack?.proof_approved_at && !wasSentBack?.proof_approved_at) {
        toast.success("The office approved your photo");
        return;
      }

      const moved = describeTicketChange(previous, res.data);
      if (moved) toast.info(moved, { description: "Changed by the office just now." });
    } catch {
      // A technician on a patchy connection does not need a toast every twenty
      // seconds about it. The next tick tries again.
    }
  }, 20_000);

  const acceptJob = async () => {
    setBusy(true);
    try {
      const res = await techPortalTicketApi.accept(id!);
      toast.success(res.message || "Job accepted");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not accept this job");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <TechPortalScreen>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </TechPortalScreen>
    );
  }
  if (!ticket) return null;

  const needsAccept = detailNeedsAcceptance(ticket, employeeId);
  const acceptedTime = acceptedAt(ticket);
  const accepted = !!acceptedTime
    || ["accepted", "in_progress", "resolved", "closed"].includes(String(ticket.status));
  const lastSession = ticket.attendance.length > 0
    ? ticket.attendance[ticket.attendance.length - 1]
    : null;
  const isRemote = ticket.resolution_type === "remote";
  const isDone = ticket.status === "resolved" || ticket.status === "closed";
  // The office's verdict on the photo, which until now this page never showed —
  // so "the technician sees this on their phone", which the send-back dialog
  // promises the office, was not true of any screen.
  const photoSentBack = !!lastSession?.proof_rejected_note && !lastSession.proof_approved_at;
  const approvedAt = lastSession?.proof_approved_at ?? null;

  const ticketFields = ticket as TicketDetail & {
    accept_due_at?: string | null;
    accepted_by_name?: string | null;
  };
  const phone = ticket.subject_phone ?? ticket.customer_phone;
  const mapsHref = ticket.customer_lat != null && ticket.customer_lng != null
    ? `https://www.google.com/maps/dir/?api=1&destination=${ticket.customer_lat},${ticket.customer_lng}`
    : ticket.customer_address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ticket.customer_address)}`
      : null;

  return (
    <TechPortalScreen className="space-y-4">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="h-12 w-12 shrink-0"
          onClick={() => navigate("/tech")}
          aria-label="Back to jobs"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground break-all">{ticket.ticket_number}</p>
          <h1 className="text-xl font-bold text-foreground break-words">
            {ticket.subject_name ?? ticket.customer_name
              ?? (ticket.self_assigned ? "Self-assigned job" : "Customer")}
          </h1>
        </div>
        <Badge className={cn("max-w-28 shrink-0 border capitalize", statusClass(ticket.status))}>
          <span className="truncate">{humanise(ticket.status)}</span>
        </Badge>
      </div>

      {photoSentBack && lastSession && (
        <section className="rounded-xl border border-destructive/40 bg-destructive/5 p-5 shadow-sm ring-1 ring-destructive/20">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
              <RotateCcw className="h-6 w-6" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-card-foreground">Your photo was sent back</p>
              <p className="mt-1 text-sm text-muted-foreground">
                The office could not accept the completion photo. Take another one.
              </p>
              <p className="mt-3 rounded-lg border border-destructive/20 bg-background p-3 text-sm text-card-foreground break-words">
                {lastSession.proof_rejected_note}
              </p>
            </div>
          </div>

          <input
            ref={retakeInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void retakePhoto(file);
            }}
          />

          <div className="mt-5">
            <TechPrimaryAction
              icon={Camera}
              busy={retaking}
              onClick={() => retakeInputRef.current?.click()}
              reason="Opens the camera. The new photo replaces the one that was sent back."
            >
              {retaking ? "Sending\u2026" : "Re-take photo"}
            </TechPrimaryAction>
          </div>
        </section>
      )}

      {needsAccept && (
        <section className="rounded-xl border border-primary/40 bg-primary/5 p-5 shadow-sm ring-1 ring-primary/20">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-card-foreground">Accept this job first</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Taking the job unlocks GPS attendance and the on-site steps.
              </p>
              {ticketFields.accept_due_at && (
                <p className="mt-2 text-xs font-medium text-primary">
                  Accept by {formatDateTime(ticketFields.accept_due_at)}
                </p>
              )}
            </div>
          </div>
          <div className="mt-5">
            <TechPrimaryAction onClick={acceptJob} busy={busy} icon={ShieldCheck}>
              Accept job
            </TechPrimaryAction>
          </div>
        </section>
      )}

      {!needsAccept && !isRemote && !isDone && (
        <TechCard
          title="Finish the job"
          hint="Record the fault, then take the completion photo."
        >
          <div className="space-y-5 p-4">
            <div className="space-y-2">
              <label className="text-sm font-medium text-foreground" htmlFor="tech-line-category">Which line was at fault?</label>
              <Select value={lineCategory} onValueChange={setLineCategory}>
                <SelectTrigger id="tech-line-category" className="min-h-12 text-base">
                  <SelectValue placeholder="Choose the line" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="main_line" className="min-h-12 text-base">Main Line</SelectItem>
                  <SelectItem value="sub_line" className="min-h-12 text-base">Sub Line</SelectItem>
                  <SelectItem value="local_line" className="min-h-12 text-base">Local Line</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium text-foreground">What was wrong?</p>
              <CreatableCombobox
                optionsKey={DROPDOWN_KEYS.defectCategory}
                value={defectCategory}
                onChange={setDefectCategory}
                placeholder="Choose or type a new one"
                className="min-h-12 text-base"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium text-foreground" htmlFor="tech-resolution-notes">Anything worth noting?</label>
              <Textarea
                id="tech-resolution-notes"
                rows={3}
                className="min-h-24 resize-y text-base"
                value={resolutionNotes}
                onChange={(e) => setResolutionNotes(e.target.value)}
                placeholder="Cable re-run, splitter replaced…"
              />
            </div>

            <input
              ref={photoInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void finishJob(file);
              }}
            />

            <TechPrimaryAction
              icon={Camera}
              busy={busy}
              disabled={!lineCategory || !defectCategory.trim()}
              onClick={() => photoInputRef.current?.click()}
              reason={!lineCategory && !defectCategory.trim()
                ? "Choose the line and what was wrong first."
                : !lineCategory
                  ? "Choose which line was at fault first."
                  : !defectCategory.trim()
                    ? "Choose what was wrong first."
                    : "Opens the camera. Allow location when asked — the photo is proof you were here."}
            >
              {busy ? "Sending…" : "Take photo and finish"}
            </TechPrimaryAction>
          </div>
        </TechCard>
      )}

      {!needsAccept && isRemote && !isDone && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <p className="text-sm text-primary">
            This is a remote fix. The office completes it after the activation code is sent.
          </p>
        </div>
      )}

      {/* Suppressed while the photo is disputed: "Job finished" beside "your
          photo was sent back" reads as nothing being owed, and something is. */}
      {!needsAccept && isDone && !photoSentBack && (
        <div className="flex items-start gap-2 rounded-xl border border-success/20 bg-success/10 p-4">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-success">Job finished</p>
            {ticket.resolved_at && (
              <p className="mt-0.5 text-xs text-success">{formatDateTime(ticket.resolved_at)}</p>
            )}
            {approvedAt && (
              <p className="mt-1 text-xs text-success">
                Photo approved by the office on {formatDateTime(approvedAt)}
              </p>
            )}
          </div>
        </div>
      )}

      {/* What was used on this job. The technician records it; the desk
          approves it and only then does the stock move. Hidden before the job
          is accepted — there is nothing to have used yet. */}
      {!needsAccept && (
        <TicketMaterialsPanel
          ticketId={ticket.id}
          canApprove={false}
          // Recording stays open until the ticket is CLOSED, not until it is
          // resolved. Material is written down as the job is finished and often
          // just after, and the desk approves it at close — which is the same
          // rule the server applies, so the button cannot offer what the API
          // would refuse.
          canRecord={ticket.status !== "closed"}
        />
      )}

      <TechCard title="Job details" className="mt-2">
        <div className="space-y-2 p-4">
          <h2 className="text-base font-semibold text-card-foreground break-words">{ticket.title}</h2>
          {ticket.description && (
            <p className="text-sm text-muted-foreground whitespace-pre-wrap break-words">
              {ticket.description}
            </p>
          )}
          {(ticket.customer_address || ticket.customer_area) && (
            <p className="flex min-w-0 items-start gap-1.5 pt-1 text-sm text-muted-foreground">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">
                {[ticket.customer_address, ticket.customer_area].filter(Boolean).join(", ")}
              </span>
            </p>
          )}
          {/* Who else is going (migration 207) — so a team on a job knows who
              to ring before they drive out. */}
          {(ticket.technicians?.length ?? 0) > 1 && (
            <p className="flex min-w-0 items-start gap-1.5 pt-1 text-sm text-muted-foreground">
              <Users className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">Team: {ticketTeamLabel(ticket, "full")}</span>
            </p>
          )}
        </div>

        {!needsAccept && (phone || mapsHref) && (
          <div className="divide-y border-t">
            {phone && (
              <a
                href={`tel:${phone}`}
                className="flex min-h-14 items-center justify-center gap-2 px-4 text-sm font-medium text-primary transition-colors active:bg-muted/40"
              >
                <Phone className="h-5 w-5" /> Call customer
              </a>
            )}
            {mapsHref && (
              <a
                href={mapsHref}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-14 items-center justify-center gap-2 px-4 text-sm font-medium text-primary transition-colors active:bg-muted/40"
              >
                <Navigation className="h-5 w-5" /> Get directions
              </a>
            )}
          </div>
        )}
      </TechCard>
    </TechPortalScreen>
  );
}
