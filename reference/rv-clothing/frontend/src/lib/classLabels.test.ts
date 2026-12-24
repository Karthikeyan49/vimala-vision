import { describe, expect, it } from "vitest";
import { nextClassLabel, normaliseClassLabel, normaliseSeasonLabel } from "@/lib/classLabels";

describe("normaliseClassLabel (same as the server's ClassLabels::normalise)", () => {
  it("turns Roman numerals, prefixes and ordinals into the stored label", () => {
    expect(normaliseClassLabel("Class IX")).toBe("9");
    expect(normaliseClassLabel(" std. 3 ")).toBe("3");
    expect(normaliseClassLabel("XII")).toBe("12");
    expect(normaliseClassLabel("04th")).toBe("4");
    expect(normaliseClassLabel("pre kg")).toBe("PREKG");
    expect(normaliseClassLabel("l.k.g")).toBe("LKG");
    expect(normaliseClassLabel("Grade 10")).toBe("10");
  });
  it("keeps anything else as typed in capitals and ignores a blank", () => {
    expect(normaliseClassLabel("Montessori A")).toBe("MONTESSORI A");
    expect(normaliseClassLabel("   ")).toBe("");
  });
});

describe("nextClassLabel", () => {
  it("moves Pre-KG → Nursery → LKG → UKG → 1 … 12 so Pre-KG and Nursery do not collide on LKG", () => {
    expect(nextClassLabel("Pre-KG")).toBe("NURSERY");
    expect(nextClassLabel("Nursery")).toBe("LKG");
    expect(nextClassLabel("LKG")).toBe("UKG");
    expect(nextClassLabel("ukg")).toBe("1");
    expect(nextClassLabel("Class IX")).toBe("10");
    expect(nextClassLabel("11")).toBe("12");
  });
  it("moves Pre-KG to LKG when the school's class sequence has Pre-KG without Nursery", () => {
    expect(nextClassLabel("Pre-KG", ["PREKG", "LKG", "UKG", "1"])).toBe("LKG");
    expect(nextClassLabel("Pre-KG", ["PREKG", "NURSERY", "LKG", "UKG"])).toBe("NURSERY");
    expect(nextClassLabel("Nursery", ["PREKG", "NURSERY", "LKG", "UKG"])).toBe("LKG");
  });
  it("lets class 12 and anything it does not know leave", () => {
    expect(nextClassLabel("12")).toBeNull();
    expect(nextClassLabel("Montessori A")).toBeNull();
  });
});

describe("normaliseSeasonLabel", () => {
  it("normalises common academic year spellings to YYYY-YY", () => {
    expect(normaliseSeasonLabel("2027–2028")).toBe("2027-28");
    expect(normaliseSeasonLabel("2027-2028")).toBe("2027-28");
    expect(normaliseSeasonLabel("27-28")).toBe("2027-28");
    expect(normaliseSeasonLabel("2027 / 28")).toBe("2027-28");
    expect(normaliseSeasonLabel("2027-28")).toBe("2027-28");
    expect(normaliseSeasonLabel("2026-2")).toBe("2026-2");
  });
});
