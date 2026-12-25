import { describe, expect, it } from "vitest";
import { worthKeeping } from "./LocationTracker";

const at = (s: number, north = 0, accuracy = 10) => ({ at: 1_000_000 + s, latitude: 13.0846 + north / 111_320, longitude: 79.6705, accuracy });
describe("which places are kept for the route", () => {
  it("the first one, and one a minute when standing still", () => { expect(worthKeeping(null, at(0))).toBe(true); expect(worthKeeping(at(0), at(30))).toBe(false); expect(worthKeeping(at(0), at(60))).toBe(true); });
  it("sooner after 50 metres, but not more than one in 10 seconds", () => { expect(worthKeeping(at(0), at(15, 80))).toBe(true); expect(worthKeeping(at(0), at(5, 80))).toBe(false); });
  it("a jump smaller than the phone's own error is no movement", () => expect(worthKeeping(at(0), at(15, 80, 120))).toBe(false));
});
