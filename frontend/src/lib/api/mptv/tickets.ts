import { apiFetch, type ApiInit } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  EscalationQueue,
  EscalationSweepResult,
  SuggestedTechnician,
  Ticket,
  TicketChangeFeed,
  TicketDetail,
  TicketNote,
} from "@/types/mptv/tickets";
import { type Params, qs } from "./shared";

// ── Tickets (req.md §2) ──────────────────────────────────────────────────────

export const ticketApi = {
  // `init` carries skipCache for callers that re-ask on a timer — apiFetch
  // holds GET responses for 60s, which is right for navigation and wrong for
  // a screen that is meant to be live.
  list:   (params?: Params, init?: ApiInit) => apiFetch<ApiEnvelope<Ticket[]>>(`/admin/tickets${qs(params)}`, init),
  get:    (id: string | number, init?: ApiInit) => apiFetch<ApiEnvelope<TicketDetail>>(`/admin/tickets/${id}`, init),
  /**
   * What has moved since `since` — the polling feed behind every live ticket
   * screen. `since` is the `server_time` of the previous call, echoed back
   * untouched; omit it to learn the server's clock without asking for a diff.
   * Always call with `{ skipCache: true }`. See `useTicketPulse`.
   */
  changes: (since?: string | null, init?: ApiInit) =>
    apiFetch<ApiEnvelope<TicketChangeFeed>>(`/admin/tickets/changes${qs({ since })}`, init),
  create: (body: Partial<Ticket>) =>
    apiFetch<ApiEnvelope<Ticket>>("/admin/tickets", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Ticket>) =>
    apiFetch<ApiEnvelope<Ticket>>(`/admin/tickets/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/tickets/${id}`, { method: "DELETE" }),

  notes:   (id: string | number) => apiFetch<ApiEnvelope<TicketNote[]>>(`/admin/tickets/${id}/notes`),
  addNote: (id: string | number, note: string) =>
    apiFetch<ApiEnvelope<TicketNote>>(`/admin/tickets/${id}/notes`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),

  /** Migration 135 — the assigned Field Technician, or the desk on their behalf. */
  accept: (id: string | number) =>
    apiFetch<ApiEnvelope<Ticket>>(`/admin/tickets/${id}/accept`, { method: "POST" }),

  /** §2.5 — stops escalation timer 1. Idempotent: only the first view counts. */
  markViewed: (id: string | number) =>
    apiFetch<ApiEnvelope<Ticket>>(`/admin/tickets/${id}/view`, { method: "POST" }),
  /** §2.5 — stops escalation timer 2. */
  startFollowup: (id: string | number) =>
    apiFetch<ApiEnvelope<Ticket>>(`/admin/tickets/${id}/followup`, { method: "POST" }),
  /** §9.3 — nearest available technician for this ticket. */
  suggestTechnician: (id: string | number) =>
    apiFetch<ApiEnvelope<SuggestedTechnician | null>>(`/admin/tickets/${id}/suggest-technician`),

  /** §4.2 / §4.3 — today's pending follow-ups. */
  pendingFollowup: () => apiFetch<ApiEnvelope<Ticket[]>>("/admin/tickets/pending-followup"),
  /**
   * Escalations addressed to the signed-in L2/L3 role.
   *
   * Takes `init` for the same reason `list` does: the panel's own Refresh
   * button was re-reading apiFetch's 60-second cache and returning the same
   * rows, so pressing it did nothing for a minute.
   */
  escalationQueue: (init?: ApiInit) =>
    apiFetch<ApiEnvelope<EscalationQueue>>("/admin/tickets/escalated", init),
  /** §2.5 — runs the escalation sweep. Idempotent; safe to call on page load. */
  runEscalations: () =>
    apiFetch<ApiEnvelope<EscalationSweepResult>>(
      "/admin/tickets/run-escalations",
      { method: "POST" },
    ),
};
