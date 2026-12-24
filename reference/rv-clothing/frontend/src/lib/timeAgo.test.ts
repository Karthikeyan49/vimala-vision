import { describe, expect, it } from "vitest";
import { timeAgo } from "@/lib/timeAgo";

const NOW = new Date("2026-09-14T12:00:00").getTime();

describe("timeAgo", () => {
  it("counts minutes, hours and days", () => {
    expect(timeAgo("2026-09-14T11:59:40", NOW)).toBe("just now");
    expect(timeAgo("2026-09-14T11:55:00", NOW)).toBe("5 min ago");
    expect(timeAgo("2026-09-14T11:00:00", NOW)).toBe("1 hr ago");
    expect(timeAgo("2026-09-14T09:00:00", NOW)).toBe("3 hrs ago");
    expect(timeAgo("2026-09-13T12:00:00", NOW)).toBe("1 day ago");
    expect(timeAgo("2026-09-11T12:00:00", NOW)).toBe("3 days ago");
  });

  it("reads the server's space-separated form, DATE_ATOM ISO offsets, and never goes negative", () => {
    expect(timeAgo("2026-09-14 11:30:00", NOW)).toBe("30 min ago");
    expect(timeAgo("2026-09-20T00:00:00", NOW)).toBe("just now");
    expect(timeAgo("not a date", NOW)).toBe("");
    const isoNow = new Date("2026-11-21T16:30:00+05:30").getTime();
    expect(timeAgo("2026-11-21T16:25:00+05:30", isoNow)).toBe("5 min ago");
    expect(timeAgo("2026-11-21T14:30:00+05:30", isoNow)).toBe("2 hrs ago");
  });
});
