import { useCallback, useEffect, useRef, useState } from "react";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { humanise } from "@/lib/mptv";
import type { Ticket, TicketBoardCounts } from "@/types/mptv/tickets";

/**
 * Keep a ticket screen honest about what other people are doing to it.
 *
 * Two desks and a technician all act on the same ticket, and a status that only
 * moves when somebody presses reload is a status nobody trusts. Production is
 * Hostinger shared hosting — no websockets, no long-lived connections, and PHP
 * has no persistent process to hold one open — so this is polling. The design
 * work is in making a poll cost almost nothing rather than in pretending it is
 * a socket.
 *
 * ## What a poll actually asks
 *
 * `GET /admin/tickets/changes?since=…` answers "what has moved", not "give me
 * everything again". A quiet poll is one aggregate row: the board counts and a
 * clock reading, a couple of hundred bytes. Only tickets that genuinely changed
 * come back, and they come back in the same shape the list endpoint returns, so
 * the caller drops a changed row straight over the one it is holding.
 *
 * The screens this replaced re-fetched the entire ticket table every twenty
 * seconds, seven joins and all, per open tab.
 *
 * ## The cursor belongs to the server
 *
 * `since` is never a time this browser invents — it is the `server_time` the
 * last poll returned, echoed back untouched. `updated_at` is a MySQL timestamp;
 * a laptop clock a minute fast would silently skip a minute of other people's
 * work, and one in another timezone would skip hours. The server also reports
 * that clock a second behind itself, so a write landing in the same second as a
 * poll is re-sent rather than lost.
 *
 * ## Nothing runs in a hidden tab
 *
 * The cadence comes from `useAutoRefresh`, which only polls while somebody is
 * using the page and fires once the moment it becomes visible again. Coming
 * back to the tab IS the refresh, and because the cursor survives being hidden
 * that first poll returns everything that happened while it was away.
 *
 * ## What this cannot tell you
 *
 * A ticket that was created, deleted, or (for a technician) reassigned to
 * somebody else cannot appear in a diff — there is nothing to diff. `counts`
 * is the tell: it is authoritative, scoped exactly like the caller's own list,
 * and a caller compares it against what it holds and re-fetches properly when
 * the two disagree. `truncated` says the same thing louder — the caller has
 * been away long enough that a patch would leave it with a partial picture that
 * looks complete.
 */

export interface TicketPulseBatch {
  /** Tickets that moved since the last poll, in full list shape. */
  changed: Ticket[];
  /** Board-wide totals, scoped the same way the caller's list is. */
  counts: TicketBoardCounts;
  /** The server had more than it would send. Re-fetch; do not patch. */
  truncated: boolean;
  /**
   * False on the first poll of a mount, which only establishes the cursor.
   * `changed` is empty there because there is nothing to diff against yet — not
   * because nothing has happened.
   */
  primed: boolean;
}

export interface TicketPulseState {
  /** When a poll last came back carrying at least one changed ticket. */
  lastChangeAt: number | null;
  /** How many tickets that last non-empty poll carried. */
  lastChangeCount: number;
}

export interface TicketPulse extends TicketPulseState {
  /**
   * Poll now instead of waiting for the tick — after a write of your own, so
   * the counts catch up with the row you just changed. Stable across renders.
   */
  refresh: () => void;
}

export interface TicketPulseOptions {
  /**
   * Set false to hold the poll — an open dialog, a dirty form, a field with the
   * cursor in it. The cursor is NOT advanced while paused, so the poll that
   * runs after it resumes reports everything missed in between.
   */
  enabled?: boolean;
  intervalMs?: number;
}

export function useTicketPulse(
  onPulse: (batch: TicketPulseBatch) => void,
  { enabled = true, intervalMs = 20_000 }: TicketPulseOptions = {},
): TicketPulse {
  // Held in refs so a caller can pass an inline arrow and a freshly computed
  // `enabled` without restarting the timer on every render.
  const handler = useRef(onPulse);
  handler.current = onPulse;
  const live = useRef(enabled);
  live.current = enabled;

  const since = useRef<string | null>(null);
  const busy = useRef(false);
  const [pulse, setPulse] = useState<TicketPulseState>({ lastChangeAt: null, lastChangeCount: 0 });

  const poll = useCallback(async (force = false) => {
    // `busy` matters on a slow connection: the interval must not stack a second
    // request on top of one still in flight, or a 25-second response on a
    // 20-second timer queues requests until the tab falls over.
    //
    // `force` is the caller asking on purpose — after a write of their own, or
    // straight after closing the dialog that paused the poll. `enabled` exists
    // to stop the CLOCK disturbing someone, not to refuse them.
    if ((!live.current && !force) || busy.current) return;
    busy.current = true;
    try {
      // skipCache, without exception. apiFetch holds every GET for 60 seconds
      // and hands back the SAME promise with no network call, so a poll that
      // omits this re-reads its own first answer for three cycles and the
      // screen quietly stops updating. That bug has shipped here twice.
      const res = await ticketApi.changes(since.current, { skipCache: true });
      const feed = res.data;
      const primed = since.current !== null;
      since.current = feed.server_time;

      const changed = feed.changed ?? [];
      if (changed.length > 0) {
        setPulse({ lastChangeAt: Date.now(), lastChangeCount: changed.length });
      }
      handler.current({
        changed,
        counts: feed.counts,
        truncated: !!feed.truncated,
        primed,
      });
    } catch {
      // A failed poll is not something the reader can act on, and a toast every
      // twenty seconds on a flaky connection is worse than the stale row it is
      // warning about. The next tick tries again; the cursor is untouched, so
      // nothing is skipped.
    } finally {
      busy.current = false;
    }
  }, []);

  /*
   * The off-clock poll: once to learn the server's time, and again the moment
   * the screen becomes pollable after not being.
   *
   * `enabled` is in the dependency list on purpose. A caller sets it false for
   * an open dialog or a dirty form and true again when that closes, and the
   * comment on the option promises the poll "resumes — and catches up — the
   * moment they close". Without this it does not: only the twenty-second clock
   * restarts, so somebody who spent two minutes in the create form stares at a
   * two-minute-old board for another twenty seconds after leaving it. The
   * cursor was never advanced while paused, so this one call reports the whole
   * gap.
   *
   * Nothing fires in a hidden tab, including this. A tab can mount a route
   * while backgrounded — a restored session, a middle-click — and the point of
   * the whole design is that a hidden tab costs the server nothing.
   * `useAutoRefresh` fires on becoming visible, which primes the cursor then.
   */
  useEffect(() => {
    if (!enabled) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    void poll();
  }, [enabled, poll]);
  useAutoRefresh(poll, intervalMs);

  // A fresh object each render, deliberately: nothing should key off its
  // identity, and `refresh` inside it is the stable one.
  return { ...pulse, refresh: () => { void poll(true); } };
}

/**
 * Lay a batch of changed tickets over the rows a screen is already showing.
 *
 * The changed row REPLACES the held one rather than being merged field by
 * field: it comes from the same query and the same `format()` the list used, so
 * it is a whole ticket, and a field-wise merge would only be a way to keep a
 * stale value by accident.
 *
 * `unknown` counts changed tickets the screen is not holding. On a screen that
 * shows every ticket that means one was created; on a paginated board it may
 * only mean "on another page", which is why the two callers read it differently.
 */
export function mergeTicketChanges<T extends Ticket>(
  rows: T[],
  changed: Ticket[],
): { rows: T[]; patched: number; unknown: number } {
  if (changed.length === 0) return { rows, patched: 0, unknown: 0 };

  const pending = new Map(changed.map((ticket) => [ticket.id, ticket]));
  let patched = 0;
  const next = rows.map((row) => {
    const update = pending.get(row.id);
    if (!update) return row;
    pending.delete(row.id);
    patched++;
    // The held row may be a TicketDetail, which carries notes and attendance the
    // feed does not. Spreading over it keeps those rather than dropping them.
    return { ...row, ...update };
  });

  // Returning the original array when nothing matched keeps referential
  // equality, so a quiet poll re-renders nothing.
  return { rows: patched ? next : rows, patched, unknown: pending.size };
}

/**
 * One sentence for "somebody else just did something to this ticket", or null
 * when the change was not one a reader would notice.
 *
 * A status that flips silently under someone reading the page is confusing —
 * they act on what they last saw. Only the movements that change what the page
 * is FOR are worth interrupting for; `updated_at` moving because a description
 * was corrected is not.
 */
export function describeTicketChange(
  before: Pick<Ticket, "status" | "assigned_employee_id" | "employee_name" | "accepted_at" | "escalation_level">,
  after: Pick<Ticket, "status" | "assigned_employee_id" | "employee_name" | "accepted_at" | "escalation_level">,
): string | null {
  if (after.escalation_level > before.escalation_level) {
    return `Escalated to level ${after.escalation_level}`;
  }
  if (before.status !== after.status) {
    return `Status is now ${humanise(after.status)}`;
  }
  if (!before.accepted_at && after.accepted_at) {
    return `${after.employee_name ?? "The technician"} accepted this job`;
  }
  if (before.assigned_employee_id !== after.assigned_employee_id) {
    return after.assigned_employee_id
      ? `Reassigned to ${after.employee_name ?? "another technician"}`
      : "The technician was unassigned";
  }
  return null;
}

/** `1725441000000` → `3:20 pm`. The clock beside an "updated" stamp. */
export function pulseClock(at: number): string {
  return new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export default useTicketPulse;
