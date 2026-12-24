import { describe, expect, it } from "vitest";
import { describeTicketChange, mergeTicketChanges } from "@/hooks/useTicketPulse";
import type { Ticket } from "@/types/mptv/tickets";

const ticket = (id: number, status: Ticket["status"]): Ticket => ({
  id,
  status,
  assigned_employee_id: null,
  employee_name: null,
  accepted_at: null,
  escalation_level: 0,
} as Ticket);

describe("ticket realtime reconciliation", () => {
  it("patches held tickets and reports unseen changes", () => {
    const held = [ticket(1, "open"), ticket(2, "assigned")];
    const result = mergeTicketChanges(held, [ticket(2, "resolved"), ticket(3, "open")]);

    expect(result.patched).toBe(1);
    expect(result.unknown).toBe(1);
    expect(result.rows[1].status).toBe("resolved");
  });

  it("preserves detail-only fields while applying a feed row", () => {
    const detail = { ...ticket(7, "assigned"), notes: [{ id: 1 }] } as Ticket & { notes: Array<{ id: number }> };
    const result = mergeTicketChanges([detail], [ticket(7, "accepted")]);
    expect(result.rows[0].notes).toEqual([{ id: 1 }]);
  });

  it("describes status, escalation and reassignment changes", () => {
    const before = ticket(1, "assigned");
    expect(describeTicketChange(before, { ...before, status: "resolved" })).toContain("resolved");
    expect(describeTicketChange(before, { ...before, escalation_level: 1 })).toBe("Escalated to level 1");
    expect(describeTicketChange(before, {
      ...before, assigned_employee_id: 9, employee_name: "Test Technician",
    })).toBe("Reassigned to Test Technician");
  });
});
