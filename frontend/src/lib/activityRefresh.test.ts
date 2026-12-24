// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchActivity } from "./activityRefresh";

describe("watchActivity", () => {
  let stop = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T10:00:00Z"));
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("makes no calls while nobody touches the screen", () => {
    const refresh = vi.fn();
    stop = watchActivity(refresh, 15_000);
    vi.advanceTimersByTime(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes on activity at most once per gap", async () => {
    const refresh = vi.fn();
    stop = watchActivity(refresh, 15_000);
    window.dispatchEvent(new Event("pointermove"));
    expect(refresh).not.toHaveBeenCalled(); // the caller has just loaded
    await vi.advanceTimersByTimeAsync(15_000);
    window.dispatchEvent(new Event("pointermove"));
    window.dispatchEvent(new Event("keydown"));
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(14_000);
    window.dispatchEvent(new Event("pointermove"));
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    window.dispatchEvent(new Event("pointermove"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes straight away on coming back, but not under an open dialog", () => {
    const refresh = vi.fn();
    stop = watchActivity(refresh, 15_000);
    window.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(1);

    document.body.innerHTML = '<div role="dialog" data-state="open"></div>';
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(60_000);
    window.dispatchEvent(new Event("pointermove"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops listening when stopped", () => {
    const refresh = vi.fn();
    stop = watchActivity(refresh, 15_000);
    stop();
    window.dispatchEvent(new Event("focus"));
    expect(refresh).not.toHaveBeenCalled();
  });
});
