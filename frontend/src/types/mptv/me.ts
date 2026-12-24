// ── Your own login (GET/PUT /admin/me) ──────────────────────────────────────

/**
 * The two fields a person may change about their own account.
 *
 * `email` comes back EMPTY for a login that has none of its own. The column is
 * never blank — a login with no address carries a synthesised one so the
 * email lookup cannot match every such account at once — but that address is
 * plumbing, and showing it in a box somebody is meant to edit would invite
 * them to keep it.
 */
export interface MyAccountContact {
  email: string;
  phone: string;
}

/** What /admin/me answers, as the profile screen reads it. */
export interface MyAccount {
  user_type: "admin" | "employee";
  /** `admin` for the owner, otherwise the staff role — an HR fact, read-only. */
  role: string;
  name: string;
  account: MyAccountContact;
  employee: { id: number; hub_id: number | null; hub_name: string | null } | null;
  /**
   * The hours a ticket may be RAISED in, and whether it may be right now.
   *
   * Comes from /admin/me rather than /admin/settings because the people who
   * need it are the people raising tickets, and most of them have no Settings
   * grant — asking there would 403 for exactly the roles the form is for.
   * Optional: an older server does not send it, and a form that cannot find
   * out simply lets the server answer on submit.
   */
  ticket_window?: { label: string; open_now: boolean };
}
