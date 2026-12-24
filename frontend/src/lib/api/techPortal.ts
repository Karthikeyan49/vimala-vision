import { apiFetch } from "@/lib/api/client";
import type { Ticket, TicketDetail } from "@/types/mptv/tickets";

/**
 * The technician-side acceptance step (req.md §2 — "accept the assigned ticket").
 *
 * Kept out of `src/lib/api/mptv/` on purpose: the backend half of this feature
 * is being written in parallel, and two agents editing one transport file is how
 * a merge eats an endpoint. Everything the portal needs for acceptance lives
 * here and can be folded into `ticketApi` in one move at integration time.
 *
 * Contract implemented by AdminTicketController::accept():
 *   POST /admin/tickets/{id}/accept   — no body
 *   only the assigned field technician may accept, and only their own ticket
 *   the ticket becomes `accepted` and gains the three migration-135 fields
 *
 * The response is the standard response envelope and its data is the freshly
 * formatted ticket. The detail page still re-reads after accepting because the
 * accept response intentionally does not carry notes or attendance sessions.
 */

export interface TicketAcceptResponse {
  success: boolean;
  message: string;
  data: (Partial<Ticket> & TicketAcceptanceFields) | null;
}

/** Fields added by database/135_mptv_ticket_acceptance.sql. */
export interface TicketAcceptanceFields {
  accepted_at: string | null;
  accept_due_at: string | null;
  accepted_by_employee_id: number | null;
  accepted_by_name?: string | null;
}

export const techPortalTicketApi = {
  /** The technician takes the job. Idempotent server-side; safe to retry. */
  accept: (id: string | number) =>
    apiFetch<TicketAcceptResponse>(`/admin/tickets/${id}/accept`, { method: "POST" }),

  /**
   * Finish the job: photo, GPS fix and what was wrong, in one request.
   *
   * Multipart, because the photo goes with it — so no Content-Type header is
   * set here; the browser must add its own boundary. Everything the old
   * check-in / upload / check-out / resolve chain recorded is recorded by this.
   */
  completeWithPhoto: (
    id: string | number,
    input: {
      file: File;
      latitude: number;
      longitude: number;
      lineCategory?: string;
      defectCategory?: string;
      resolutionNotes?: string;
    },
  ) => {
    const form = new FormData();
    form.append("photo", input.file);
    form.append("latitude", String(input.latitude));
    form.append("longitude", String(input.longitude));
    if (input.lineCategory)    form.append("line_category", input.lineCategory);
    if (input.defectCategory)  form.append("defect_category", input.defectCategory);
    if (input.resolutionNotes) form.append("resolution_notes", input.resolutionNotes);
    return apiFetch<{ data: unknown }>(`/admin/tickets/${id}/complete`, { method: "POST", body: form });
  },
};

/** The moment this ticket was accepted, or null if it has not been. */
export function acceptedAt(ticket: Partial<Ticket> | Record<string, unknown> | null | undefined): string | null {
  if (!ticket) return null;
  const value = (ticket as Record<string, unknown>).accepted_at;
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Where this ticket sits in the acceptance step, from the technician's side.
 *
 *   not_applicable — nothing to accept: unassigned, someone else's, or finished
 *   needs_accept   — assigned to this technician and still waiting on them
 *   accepted       — already taken; the on-site sequence is unlocked
 */
export type AcceptanceState = "not_applicable" | "needs_accept" | "accepted";

export function acceptanceState(
  // Only these two fields are read, so the parameter asks for exactly them. The
  // previous `& Record<string, unknown>` made every caller fail: a declared
  // interface has no index signature, so neither Ticket nor TicketDetail could
  // satisfy it — it demanded a shape no real type here has.
  ticket: Pick<Ticket, "status" | "assigned_employee_id">,
  employeeId: number | null,
): AcceptanceState {
  if (ticket.status === "resolved" || ticket.status === "closed") return "not_applicable";
  if (ticket.assigned_employee_id == null) return "not_applicable";
  // A technician only ever sees their own tickets (the server scopes the list),
  // but employeeId is known here, so an assignment that is not theirs is not
  // theirs to accept either.
  if (employeeId != null && ticket.assigned_employee_id !== employeeId) return "not_applicable";

  if (acceptedAt(ticket)) return "accepted";

  // Anything already past "assigned" was started under the old flow, before the
  // timestamp column existed. Treating those as unaccepted would strand every
  // job that is currently in progress behind a button the server may reject,
  // so only a freshly assigned ticket is ever held back.
  return ticket.status === "assigned" ? "needs_accept" : "accepted";
}

/** Convenience for the job list, which holds `Ticket` rather than `TicketDetail`. */
export function needsAcceptance(ticket: Ticket, employeeId: number | null): boolean {
  return acceptanceState(ticket, employeeId) === "needs_accept";
}

/** Same, for the detail page. */
export function detailNeedsAcceptance(ticket: TicketDetail, employeeId: number | null): boolean {
  return acceptanceState(ticket, employeeId) === "needs_accept";
}
