import type { FollowUpEntry } from "@/types/mptv/recharges";
import { todayIso } from "@/lib/mptv";

/**
 * What the Recharge list says about each customer for the month — and the
 * figures that sit above it.
 *
 * The follow-up endpoint answers "who has paid and who has not", one entry per
 * customer per cycle. What it does NOT say is how much is owed: the amount is a
 * standing figure on the customer, and the months behind are a separate count.
 * Multiplying them is the whole of "outstanding", and it lives here — one place,
 * with tests — so the tiles, the column and the export cannot each work it out
 * differently.
 */

/**
 * Where a customer stands for the month.
 *
 * - `paid`    — nothing owed up to and including this cycle.
 * - `pending` — a recharge is RECORDED but the money has not come in yet.
 * - `overdue` — nothing recorded, and the due date has passed.
 * - `due`     — nothing recorded, and it is not due yet.
 */
export type CollectionState = "paid" | "pending" | "overdue" | "due";

export interface CollectionRow extends FollowUpEntry {
  state: CollectionState;
  /** One cycle's charge, or null when the customer has no monthly amount set. */
  monthly: number | null;
  /**
   * Everything still owed, across every month behind — null when it cannot be
   * worked out because there is no amount to multiply. 0 when paid.
   */
  owed: number | null;
}

export function collectionState(entry: FollowUpEntry, today: string): CollectionState {
  if (entry.unpaid_months === 0) return "paid";
  // Recorded and not settled. A row that IS settled but still has earlier months
  // owed must not be offered "Mark paid", so the status has to say it is not paid.
  if (entry.recharge_id !== null && entry.status !== null && entry.status !== "paid") return "pending";
  if (entry.period_due && entry.period_due < today) return "overdue";
  return "due";
}

export function toCollectionRow(entry: FollowUpEntry, today: string): CollectionRow {
  const state = collectionState(entry, today);
  // 0 is "nobody has set one" — the column defaults to 0, not NULL.
  const monthly = entry.expected !== null && entry.expected > 0 ? entry.expected : null;
  let owed: number | null;
  if (state === "paid") {
    owed = 0;
  } else {
    // A recorded bill is a figure even when the customer has no standing amount.
    const perMonth = monthly ?? (entry.amount !== null && entry.amount > 0 ? entry.amount : null);
    owed = perMonth === null ? null : round2(perMonth * entry.unpaid_months);
  }
  return { ...entry, state, monthly, owed };
}

export function toCollectionRows(entries: FollowUpEntry[], today: string = todayIso()): CollectionRow[] {
  return entries.map((entry) => toCollectionRow(entry, today));
}

export interface CollectionTotals {
  customers: number;
  paid: number;
  /** Everybody not paid: pending + overdue + due. */
  notPaid: number;
  pending: number;
  overdue: number;
  /** Money owed, counting only customers whose amount is known. */
  owed: number;
  /** Customers not paid whose amount is unknown, so `owed` does not include them. */
  owedUnknown: number;
  /** What this month's cycle alone comes to, for the customers not paid. */
  dueThisMonth: number;
  /** Two or more months behind — the ones who need a call rather than a reminder. */
  behindTwoPlus: number;
  /** The longest anybody is behind, in months. */
  longestBehind: number;
  /** Customers with no monthly amount at all, paid or not. */
  noAmount: number;
}

export function collectionTotals(rows: CollectionRow[]): CollectionTotals {
  const totals: CollectionTotals = {
    customers: rows.length, paid: 0, notPaid: 0, pending: 0, overdue: 0,
    owed: 0, owedUnknown: 0, dueThisMonth: 0, behindTwoPlus: 0, longestBehind: 0, noAmount: 0,
  };
  for (const row of rows) {
    if (row.monthly === null) totals.noAmount += 1;
    if (row.state === "paid") { totals.paid += 1; continue; }

    totals.notPaid += 1;
    if (row.state === "pending") totals.pending += 1;
    if (row.state === "overdue") totals.overdue += 1;
    if (row.owed === null) totals.owedUnknown += 1; else totals.owed += row.owed;
    if (row.monthly !== null) totals.dueThisMonth += row.monthly;
    if (row.unpaid_months >= 2) totals.behindTwoPlus += 1;
    totals.longestBehind = Math.max(totals.longestBehind, row.unpaid_months);
  }
  totals.owed = round2(totals.owed);
  totals.dueThisMonth = round2(totals.dueThisMonth);
  return totals;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Sort order for the Status column — the ones that need chasing first. */
export const STATE_ORDER: Record<CollectionState, number> = { overdue: 0, pending: 1, due: 2, paid: 3 };
