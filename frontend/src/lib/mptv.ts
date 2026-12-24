/**
 * MP TV shared UI helpers.
 * Status badge classes follow the statusStyles map in CLAUDE.md — never invent
 * new colours here, and never hardcode a hex value.
 */

/** The full MP TV status map. Anything not listed falls back to muted. */
const statusStyles: Record<string, string> = {
  // Generic
  active:   "bg-emerald-50 text-emerald-700 border-emerald-200",
  inactive: "bg-gray-100 text-gray-500 border-gray-200",

  // Ticket lifecycle
  open:        "bg-status-pending/10 text-status-pending border-status-pending/20",
  assigned:    "bg-status-confirmed/10 text-status-confirmed border-status-confirmed/20",
  accepted:    "bg-status-processing/10 text-status-processing border-status-processing/20",
  in_progress: "bg-status-processing/10 text-status-processing border-status-processing/20",
  resolved:    "bg-status-delivered/10 text-status-delivered border-status-delivered/20",
  closed:      "bg-gray-100 text-gray-500 border-gray-200",

  // Ticket priority
  low:    "bg-gray-100 text-gray-500 border-gray-200",
  medium: "bg-blue-50 text-blue-600 border-blue-200",
  high:   "bg-amber-50 text-amber-600 border-amber-200",
  urgent: "bg-red-50 text-red-600 border-red-200",

  // Resolution type (req.md §2.4)
  remote:    "bg-blue-50 text-blue-600 border-blue-200",
  in_person: "bg-purple-50 text-purple-600 border-purple-200",

  // Recharge (req.md §8)
  paid:    "bg-emerald-50 text-emerald-700 border-emerald-200",
  pending: "bg-status-pending/10 text-status-pending border-status-pending/20",
  not_done: "bg-red-50 text-red-600 border-red-200",

  // Machine (req.md §6)
  in_stock:     "bg-emerald-50 text-emerald-700 border-emerald-200",
  issued:       "bg-amber-50 text-amber-600 border-amber-200",
  under_repair: "bg-status-processing/10 text-status-processing border-status-processing/20",
  scrapped:     "bg-gray-100 text-gray-500 border-gray-200",
  retired:      "bg-gray-100 text-gray-500 border-gray-200",

  // Movement direction (req.md §6.5)
  out: "bg-amber-50 text-amber-600 border-amber-200",
  in:  "bg-emerald-50 text-emerald-700 border-emerald-200",

  // Purchase request (req.md §6.8)
  draft:     "bg-gray-100 text-gray-500 border-gray-200",
  submitted: "bg-blue-50 text-blue-600 border-blue-200",
  approved:  "bg-emerald-50 text-emerald-700 border-emerald-200",
  rejected:  "bg-red-50 text-red-600 border-red-200",
  purchased: "bg-status-delivered/10 text-status-delivered border-status-delivered/20",
  // Some of the goods have arrived and the request still owes the rest
  // (migration 141). Amber, because it is a state somebody has to come back to.
  partially_received: "bg-amber-50 text-amber-600 border-amber-200",
  // A goods receipt that was booked in by mistake. Kept, never deleted.
  recorded: "bg-emerald-50 text-emerald-700 border-emerald-200",
  void:     "bg-gray-100 text-gray-500 border-gray-200",

  // Belongs To (req.md §1.4)
  direct:   "bg-sky-50 text-sky-700 border-sky-200",
  operator: "bg-teal-50 text-teal-700 border-teal-200",

  // Attendance (req.md §3.1)
  present:  "bg-emerald-50 text-emerald-700 border-emerald-200",
  absent:   "bg-red-50 text-red-600 border-red-200",
  half_day: "bg-amber-50 text-amber-600 border-amber-200",
  leave:    "bg-purple-50 text-purple-600 border-purple-200",
  // Hours excused by an approved request (migration 181). Teal sits next to
  // present's emerald on purpose: the person WAS at work that day. Purple would
  // file it beside leave and red beside absent, and it is neither of those.
  permission: "bg-teal-50 text-teal-700 border-teal-200",
  // HR register only — a scheduled non-working day is neither present nor absent.
  week_off: "bg-slate-100 text-slate-600 border-slate-200",
  holiday:  "bg-sky-50 text-sky-600 border-sky-200",
  // A day marked from outside the office boundary. Not a status of its own —
  // it sits beside one — but it is a pill and so it belongs in this map.
  outside_boundary: "bg-amber-50 text-amber-600 border-amber-200",

  // Patrol findings — what the walk-round concluded about a hub's plant.
  ok:        "bg-emerald-50 text-emerald-700 border-emerald-200",
  attention: "bg-amber-50 text-amber-600 border-amber-200",
  critical:  "bg-red-50 text-red-600 border-red-200",

  // How a sale was settled. No direction to signal — cash is not better than
  // UPI — so these are told apart by hue, not by good and bad.
  cash:          "bg-emerald-50 text-emerald-700 border-emerald-200",
  upi:           "bg-violet-50 text-violet-600 border-violet-200",
  card:          "bg-sky-50 text-sky-600 border-sky-200",
  bank_transfer: "bg-indigo-50 text-indigo-600 border-indigo-200",
  cheque:        "bg-teal-50 text-teal-700 border-teal-200",

  // Whether a catalogue item is tracked unit by unit (req.md §6.8).
  serialised: "bg-blue-50 text-blue-600 border-blue-200",

  // How close a machine is to its next service (req.md §6.3). Overdue is red
  // because it is already a failure; approaching is only information.
  overdue:     "bg-destructive/10 text-destructive border-destructive/20",
  due:         "bg-warning/10 text-warning border-warning/20",
  approaching: "bg-sky-50 text-sky-700 border-sky-200",
};

/** Badge classes for a status value. Always combine with `border capitalize`. */
export function statusClass(value: string | null | undefined): string {
  if (!value) return "bg-muted text-muted-foreground";
  return statusStyles[value] ?? "bg-muted text-muted-foreground";
}

/** Turns snake_case into readable text: `in_progress` → `in progress`. */
export function humanise(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace(/_/g, " ");
}

/**
 * INR with Indian digit grouping (lakh/crore), per DOMAIN-MPTV.md §4.
 * `1234567` → `₹12,34,567.00`, not `₹1,234,567.00`.
 */
export function inr(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : value;
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n);
}

/**
 * Three letters, always.
 *
 * `toLocaleDateString(..., { month: "short" })` renders September as "Sept" in
 * en-IN and en-GB — four letters among eleven three-letter months. In prose
 * nobody notices; in a column of dates it is the one row that does not line up,
 * and it made a report look mis-set. Written out here so every date in the app
 * is the same width and the same word regardless of what ICU ships.
 */
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Today, as the person in front of the screen would write it.
 *
 * ## Why this is not `new Date().toISOString().slice(0, 10)`
 *
 * `toISOString` is UTC. India is UTC+5:30, so between midnight and half past
 * five every morning that expression returns YESTERDAY, and anything defaulted
 * from it is a day behind for five and a half hours a night.
 *
 * That is not theoretical. Somebody checked in at 01:28 on the 10th; the
 * attendance register defaults its date range to "today", computed that way, so
 * it opened on the 9th and their row was outside the range. The register looked
 * empty and the check-in looked lost — it was in the table the whole time.
 *
 * The server stores these dates with MySQL NOW(), which is the server's local
 * time, so UTC here was not even consistent with what it is being compared to.
 * Every "today" the UI puts in a date input, a filter default or a max= bound
 * has to be the local day for those two to line up.
 */
export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** This month as `YYYY-MM`, local — same reasoning as {@link todayIso}. */
export function thisMonthIso(): string {
  return todayIso().slice(0, 7);
}

/**
 * What a GPS punch is judged against, and which side of it the person was.
 *
 * A field technician is measured against THEIR HUB; everybody else against a
 * configured office boundary. Same verdict, two different things it is a
 * verdict about — so "outside the allowed area" is the only true way to say it
 * for a desk, and "outside the hub" is the question a manager is actually
 * asking about a technician.
 *
 * One function because the register, the punch toast and the day's own page all
 * say this, and three copies of a sentence is how two of them end up wrong.
 * `null` means nothing was set up to compare against — no verdict exists, and
 * inventing one would accuse somebody who may have been standing at the hub.
 */
// How a member of staff is named in a picker lives in
// src/lib/employeeOption.ts — name, staff ID, phone, role and hub, all of it
// searchable by a RecordCombobox. This file briefly carried a plain-string
// version of the same idea; it was replaced rather than kept alongside, so
// there is one answer to the question and not two that can drift.

export function geofenceVerdict(
  within: boolean | null | undefined,
  staffRole: string | null | undefined,
): string | null {
  if (within === null || within === undefined) return null;
  const noun = staffRole === "field_technician" ? "the hub" : "the allowed area";
  return `${within ? "inside" : "outside"} ${noun}`;
}

/** The month of a Date, three letters. For chart axes, which have no date string. */
export function shortMonth(date: Date): string {
  return SHORT_MONTHS[date.getMonth()];
}

/** `2026-08-08` → `8 Aug 2026`. Returns an em dash for null. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** `2026-08-08 14:30:00` → `8 Aug 2026, 2:30 pm`. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return value;
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}, ${time}`;
}

/** `2026-08` → `Aug 2026`. */
export function formatPeriod(value: string | null | undefined): string {
  if (!value) return "—";
  const [year, month] = value.split("-");
  const d = new Date(Number(year), Number(month) - 1, 1);
  if (Number.isNaN(d.getTime())) return value;
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Current month as `YYYY-MM`, the default period everywhere. */
export function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** Last N months as `YYYY-MM`, newest first — for the period picker. */
export function recentPeriods(count = 12): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** `—` for anything empty, so a null never renders as the word "null". */
/**
 * "963268619176" → "XXXX XXXX 9176".
 *
 * The last four are enough to confirm you are looking at the right person,
 * which is all a list or an export needs. The full number is on the operator's
 * own detail page, where somebody had to navigate to reach it.
 */
export function maskAadhaar(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D+/g, "");
  if (digits.length !== 12) return digits;
  return `XXXX XXXX ${digits.slice(-4)}`;
}

export function dash(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/**
 * Who is on a ticket (migration 207), for one line of text.
 *
 * `short` is "Bala +2" — for a list cell that has room for one name. `full` is
 * "Bala (lead), Arun, Chitra" — for an export, a tooltip or a search key. An
 * older server sends no `technicians`, and the lead alone is right for that.
 */
export function ticketTeamLabel(
  ticket: { employee_name?: string | null; technicians?: Array<{ name: string; is_lead: boolean }> },
  mode: "short" | "full" = "short",
): string {
  const team = ticket.technicians ?? [];
  if (team.length === 0) return ticket.employee_name ?? "";
  if (mode === "full") return team.map((t) => (t.is_lead && team.length > 1 ? `${t.name} (lead)` : t.name)).join(", ");
  const lead = team.find((t) => t.is_lead)?.name ?? team[0].name;
  return team.length > 1 ? `${lead} +${team.length - 1}` : lead;
}

/**
 * A coordinate pair as `12.9249, 79.3308`, from whatever the wire actually sent.
 *
 * Every `latitude`/`longitude` in this schema is DECIMAL(10,7), and PDO returns
 * a decimal as a STRING. The types say `number` only because each controller
 * remembers to cast — `AdminOperatorController::format()` does, and any endpoint
 * that forgets used to reach `.toFixed()` on a string and throw. These render
 * inside page-level JSX, so one bad coordinate took the entire record down with
 * it; a pair that cannot be read is worth a dash, not a dead page.
 *
 * Numbers straight from the Geolocation API never need this — they are already
 * numbers, and those call sites are left alone.
 */
export function coords(
  lat: number | string | null | undefined,
  lng: number | string | null | undefined,
  digits = 4,
): string {
  const fixed = (value: number | string | null | undefined): string | null => {
    if (value === null || value === undefined || value === "") return null;
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n.toFixed(digits) : null;
  };
  const a = fixed(lat);
  const b = fixed(lng);
  return a !== null && b !== null ? `${a}, ${b}` : "—";
}

/** Human age from a timestamp: `2h 15m`. Used on the escalation alerts. */
export function ageFrom(value: string | null | undefined): string {
  if (!value) return "—";
  const then = new Date(value.replace(" ", "T")).getTime();
  if (Number.isNaN(then)) return "—";
  const mins = Math.max(0, Math.floor((Date.now() - then) / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Labels for the line types of req.md §1.12. */
export const LINE_TYPE_LABELS: Record<string, string> = {
  local_line: "Local Line",
  main_line:  "Main Line",
  sub_line:   "Sub Line",
};

/** Labels for the staff roles of req.md §2. */
/**
 * Which ticket verbs each role may use — a MIRROR of StaffAccess::TICKET_ACTIONS.
 *
 * The server is the authority and refuses anything not in its own copy; this
 * exists only so the UI can HIDE a button rather than offer it and then answer
 * with a 403. A button that always fails is worse than no button.
 *
 * If the two ever drift, the server wins and the user sees a refusal message —
 * which is the safe direction, but keep them in step.
 */
export const TICKET_ACTIONS: Record<string, string[]> = {
  l1_helpdesk:      ["raise", "assign", "accept", "note"],
  l2_technical:     ["diagnose", "assign", "accept", "resolve", "note"],
  l3_lead:          ["raise", "diagnose", "assign", "accept", "resolve", "close", "delete", "escalate", "note"],
  account_manager:  [],
  field_technician: ["accept", "diagnose", "resolve", "note"],
  admin:            ["raise", "diagnose", "assign", "accept", "resolve", "close", "delete", "escalate", "note"],
};

/**
 * May this login approve job material — take what a technician recorded out
 * of stock? (Migration 208.)
 *
 * Not a ticket verb any more. Approving is an INVENTORY decision, so it is the
 * Material Approvals grant, which the owner gives to whoever looks after the
 * stock; admins always hold it. It used to ride on the Tickets grant, which
 * meant the whole help desk could empty a shelf. The server enforces the same
 * rule (AdminTicketMaterialController::mayApprove); this only decides whether
 * the buttons are worth showing.
 */
export function mayApproveMaterials(auth: {
  staffRole: string | null;
  modules: string[] | null;
  canEdit: (module: string) => boolean;
}): boolean {
  if (!auth.modules && (!auth.staffRole || auth.staffRole === "admin")) return true;
  return !!auth.modules?.includes("material_approvals") && auth.canEdit("material_approvals");
}

export function mayDoTicketAction(role: string | null | undefined, action: string): boolean {
  return (TICKET_ACTIONS[role ?? ""] ?? []).includes(action);
}

export const STAFF_ROLE_LABELS: Record<string, string> = {
  l1_helpdesk:      "L1 Help Desk",
  l2_technical:     "L2 Technical",
  l3_lead:          "L3 Lead",
  account_manager:  "Account Manager",
  field_technician: "Field Technician",
  admin:            "Admin",
};

/** One line on what each role is for — shown in User Management. */
export const STAFF_ROLE_BLURBS: Record<string, string> = {
  l1_helpdesk:      "Raises tickets and keeps the masters current. Cannot diagnose.",
  l2_technical:     "Diagnoses, assigns and resolves. Cannot raise a ticket.",
  l3_lead:          "The whole ticket flow, plus everything L2 reaches.",
  account_manager:  "Inventory, recharge, payroll and reports. No tickets.",
  field_technician: "Separate login on the /tech portal. Own jobs only.",
  admin:            "All access.",
};
