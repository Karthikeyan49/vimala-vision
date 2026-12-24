import { describe, expect, it, vi } from "vitest";
import { onUserActivity } from "@/lib/userActivity";

describe("onUserActivity", () => {
  it("counts a mouse move, a tap or click and a key press as using the screen", () => {
    const used = vi.fn();
    const stop = onUserActivity(used);
    window.dispatchEvent(new MouseEvent("mousemove"));
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    stop();
    expect(used).toHaveBeenCalledTimes(3);
  });

  it("does not count scrolling the page on its own, and stops listening when told", () => {
    const used = vi.fn();
    const stop = onUserActivity(used);
    window.dispatchEvent(new Event("scroll"));
    expect(used).not.toHaveBeenCalled();
    stop();
    window.dispatchEvent(new MouseEvent("mousemove"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(used).not.toHaveBeenCalled();
  });
});
