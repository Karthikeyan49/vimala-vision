// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { CompanyProfile } from "@/lib/companyProfile";
import type { OperatorDetail } from "@/types/mptv/operators";
import { buildOperatorPrintHtml } from "./operatorPrint";

/**
 * The printed operator sheet is HTML built from text people typed — names,
 * addresses, notes — so the thing worth pinning is that none of it can become
 * markup. The rest is a smoke check that every section a person would expect on
 * paper is there.
 */

const company = {
  name: "MP TV", subtitle: "", logo: "", primaryColor: "", gstin: "", email: "", phone: "", address: "Vellore",
  bankName: "", bankAccount: "", bankIfsc: "", bankBranch: "", gstRate: 18, placeOfSupply: "33", salesTerms: "", purchaseTerms: "",
} as CompanyProfile;

const operator = {
  id: 1, operator_code: "OPR-0001", code: "TCCL1", name: `Ravi <img src=x onerror=alert(1)> & "Sons"`, phone: "9876543210",
  status: "active", notes: "<script>alert(1)</script>", created_at: "2026-01-01 00:00:00",
  internet_breakdown: [], units: [], replacements: [], service_stats: { total: 0, resolved: 0, open: 0, last_raised: null },
} as unknown as OperatorDetail;

const build = (over: Partial<Parameters<typeof buildOperatorPrintHtml>[0]> = {}) =>
  buildOperatorPrintHtml({ operator, company, photo: null, documents: null, unitStatus: (s) => s, ...over });

describe("buildOperatorPrintHtml", () => {
  it("never lets typed text become markup", () => {
    const html = build();
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("has every section, even for an operator with nothing filed", () => {
    const html = build();
    for (const title of ["Personal information", "Address", "Network IDs", "KYC", "Connections", "Service calls",
      "Documents on file", "Boxes and ONTs with this operator (0)", "Box adjustments (0)"]) {
      expect(html).toContain(title);
    }
    expect(html).toContain("No boxes or ONTs have been sold to this operator.");
  });

  it("embeds the photograph when there is one, and says so when there is not", () => {
    expect(build({ photo: "data:image/jpeg;base64,AAAA" })).toContain('class="photo" src="data:image/jpeg;base64,AAAA"');
    expect(build()).toContain("No photo");
  });
});
