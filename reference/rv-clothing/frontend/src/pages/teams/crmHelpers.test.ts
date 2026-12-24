import { describe, expect, it } from "vitest";
import { durationLabel, oppNext, renderCampaignPreview } from "./crmHelpers";

describe("crmHelpers", () => {
  it("advances opportunity stages through won and stops at terminal stages", () => {
    expect(oppNext("new")).toBe("contacted");
    expect(oppNext("samples_presented")).toBe("quotation");
    expect(oppNext("interested")).toBe("won");
    expect(oppNext("won")).toBeNull();
    expect(oppNext("lost")).toBeNull();
  });

  it("formats elapsed time in stage cleanly", () => {
    expect(durationLabel(null)).toBe("");
    expect(durationLabel(20)).toBe("< 1m");
    expect(durationLabel(3600)).toBe("1h");
    expect(durationLabel(5400)).toBe("1h 30m");
    expect(durationLabel(90000)).toBe("1d 1h");
    expect(durationLabel(172800)).toBe("2d");
  });

  it("renders campaign template placeholders using sample values", () => {
    const out = renderCampaignPreview(
      "Dear {name}, {school} {class} uniforms for {season} are ready.",
      { name: "Diya", school: "Bharani Vidyalaya", class: "Class 5", season: "2026-27" },
    );
    expect(out).toBe("Dear Diya, Bharani Vidyalaya Class 5 uniforms for 2026-27 are ready.");
  });
});
