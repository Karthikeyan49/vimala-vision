/**
 * What a pasted map link is allowed to look like.
 *
 * These are the shapes people actually send. The two that matter most are the
 * long URL copied out of the browser's address bar, and — via the server's
 * redirect resolver — what a maps.app.goo.gl share link turns into, because
 * that is the one a technician sends from the Maps app on a phone.
 *
 * The `/maps/search/LAT,+LNG` case is here because it was the gap: the short
 * link resolved correctly and the coordinates still came back empty, so the
 * feature looked broken at the last step rather than the first.
 */
import { describe, expect, it } from "vitest";
import { isShortMapsLink, parseLocationUrl } from "./geo";

describe("parseLocationUrl", () => {
  it.each([
    [
      "long URL from the address bar (camera position)",
      "https://www.google.com/maps/@12.9181809,79.1198442,14z?entry=ttu&g_ep=EgoyMDI2MDkwMi4wIKXMDSoASAFQAw%3D%3D",
      { lat: 12.9181809, lng: 79.1198442 },
    ],
    [
      "what a maps.app.goo.gl share link redirects to",
      "https://www.google.com/maps/search/12.927843,+79.113922?entry=tts&g_ep=EgoyMDI2MDkwMi4wIPu8ASoASAFQAw%3D%3D&skid=74e787c4",
      { lat: 12.927843, lng: 79.113922 },
    ],
    [
      "a place URL, where !3d/!4d is the real pin rather than the camera",
      "https://www.google.com/maps/place/Arcot/@12.9,79.3,17z/data=!3m1!4b1!4m5!3d12.9249!4d79.3308",
      { lat: 12.9249, lng: 79.3308 },
    ],
    ["q= parameter", "https://maps.google.com/?q=12.9249,79.3308", { lat: 12.9249, lng: 79.3308 }],
    ["percent-encoded separator", "https://www.google.com/maps/search/12.9249%2C%2079.3308", { lat: 12.9249, lng: 79.3308 }],
    ["typed by hand", "12.9249, 79.3308", { lat: 12.9249, lng: 79.3308 }],
  ])("reads %s", (_why, input, expected) => {
    expect(parseLocationUrl(input)).toEqual(expected);
  });

  it.each([
    ["nothing", ""],
    ["a short link, which carries no coordinates at all", "https://maps.app.goo.gl/GVki6pJUBeKgmqcM9"],
    ["a URL with no numbers in it", "https://www.google.com/maps/place/Arcot"],
    // 0,0 is in the Atlantic. It is what an empty pair of columns reads as, so
    // accepting it would turn "no location" into a location.
    ["null island", "https://www.google.com/maps/@0,0,14z"],
    ["out of range", "https://www.google.com/maps/@91.5,181.2,14z"],
  ])("returns null for %s", (_why, input) => {
    expect(parseLocationUrl(input)).toBeNull();
  });
});

describe("isShortMapsLink", () => {
  it("recognises the share links that need the server to resolve them", () => {
    expect(isShortMapsLink("https://maps.app.goo.gl/GVki6pJUBeKgmqcM9")).toBe(true);
    expect(isShortMapsLink("https://goo.gl/maps/abc123")).toBe(true);
  });

  it("leaves a long URL alone, because it can be read here", () => {
    expect(isShortMapsLink("https://www.google.com/maps/@12.91,79.11,14z")).toBe(false);
  });
});
