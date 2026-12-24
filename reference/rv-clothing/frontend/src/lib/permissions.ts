/**
 * Permission keys — mirrors `backend/helpers/Permission.php::ALL`.
 *
 * The server is the only authority on who may do what. The browser uses the
 * SAME keys (from /auth/me) to decide what to show — hiding a button is a
 * courtesy, never a control. A literal union, so a typo in a route file, a
 * nav item or a `can()` call is a compile error.
 */
export const PERMISSIONS = [
  "dashboard.view",
  "masters.view",
  "masters.manage",
  "contacts.manage",
  "prices.view",
  "prices.manage",
  "purchase.view",
  "purchase.manage",
  "purchase.receive",
  "stock.view",
  "stock.adjust",
  "stock.approve",
  "stock.transfer",
  "stock.receive",
  "replenish.view",
  "replenish.manage",
  "production.view",
  "production.manage",
  "production.issue",
  "production.receive",
  "production.approve",
  "sales.view",
  "sales.manage",
  "sales.dispatch",
  "sales.return",
  "pos.use",
  "pos.discount",
  "pos.return",
  "accounts.view",
  "accounts.manage",
  "payments.record",
  "payments.void",
  "settlements.close",
  "settlements.approve",
  "reports.view",
  "reports.financial",
  "users.manage",
  "settings.manage",
  "integrations.manage",
  "sync.resolve",
  "files.upload",
  "ai.use",
  "cutting.view",
  "cutting.manage",
  "labels.print",
  "production.stage",
  "schools.view",
  "schools.manage",
  "stalls.manage",
  "deliveries.check",
  "students.view",
  "students.manage",
  "customers.export",
  "measurements.view",
  "measurements.manage",
  "advances.collect",
  "refunds.request",
  "refunds.approve",
  "staff.manage",
  "checklists.do",
  "checklists.manage",
  "tasks.do",
  "tasks.manage",
  "checklists.verify",
  "field.log",
  "leads.view",
  "leads.manage",
  "productdev.view",
  "productdev.manage",
  "ai.manage",
  // ERP standard (docs/ERP-GAP-ANALYSIS.md)
  "purchase.requisition",
  "purchase.approve",
  "stock.count",
  "stock.valuation",
  "production.plan",
  "costing.view",
  "costing.manage",
  "sales.credit_override",
  "targets.manage",
  "pos.void",
  "pos.price_override",
  "pos.cash_out",
  "vouchers.manage",
  "expenses.record",
  "expenses.approve",
  "banking.manage",
  "gst.view",
  "accounts.export",
  "attendance.mark",
  "attendance.manage",
  "leave.request",
  "leave.approve",
  "payroll.view",
  "offers.manage",
  "sales.reallocate",
  "packages.build",
  "collections.release_unpaid",
  "payroll.manage",
  "roles.manage",
  "data.import",
  "data.backup",
  "samples.view",
  "samples.manage",
  "samples.approve",
  "campaigns.view",
  "campaigns.manage",
  "campaigns.approve",
  "audit.view",
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

/** One key, or several of which ANY one is enough. */
export type PermissionRequirement = PermissionKey | readonly PermissionKey[];

const KNOWN = new Set<string>(PERMISSIONS);

export function isPermissionKey(value: string): value is PermissionKey {
  return KNOWN.has(value);
}

/** Does `granted` satisfy `required`? An array means ANY of them; none means every signed-in user. */
export function hasPermission(granted: readonly string[] | null | undefined, required?: PermissionRequirement | null): boolean {
  if (!required) return true;
  const list: readonly string[] = typeof required === "string" ? [required] : required;
  if (list.length === 0) return true;
  if (!granted || granted.length === 0) return false;
  return list.some((key) => granted.includes(key));
}

/**
 * Whether the signed-in `role` may approve, verify, or decide their own request.
 * Only the owner is exempt from the two-person rule; every other role still needs a second person.
 */
export function ownerSelfApproves(role?: string | null): boolean {
  return role === "owner";
}
