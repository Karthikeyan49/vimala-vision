import { describe, expect, it } from "vitest";
import { mayApproveMaterials } from "./mptv";

/**
 * Approving job material takes it out of stock, so it belongs to the Material
 * Approvals grant (migration 208) — not to the ticket roles that used to carry
 * it. The server enforces the same rule; this pins the screen to it.
 */
const auth = (staffRole: string | null, modules: string[] | null, levels: Record<string, "view" | "edit"> = {}) => ({
  staffRole, modules, canEdit: (m: string) => (levels[m] ?? "edit") === "edit",
});

describe("mayApproveMaterials", () => {
  it("lets an admin approve", () => {
    expect(mayApproveMaterials(auth("admin", null))).toBe(true);
  });
  it("does not let the help desk approve just because it works tickets and stock", () => {
    expect(mayApproveMaterials(auth("l1_helpdesk", ["tickets", "stock", "products"]))).toBe(false);
  });
  it("lets whoever holds Material Approvals approve", () => {
    expect(mayApproveMaterials(auth("l1_helpdesk", ["stock", "material_approvals"]))).toBe(true);
  });
  it("needs Edit, not just View", () => {
    expect(mayApproveMaterials(auth("l2_technical", ["material_approvals"], { material_approvals: "view" }))).toBe(false);
  });
  it("refuses a technician", () => {
    expect(mayApproveMaterials(auth("field_technician", ["tickets"]))).toBe(false);
  });
});
