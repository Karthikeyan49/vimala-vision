import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/notifications", () => ({ notificationsApi: { list, read: vi.fn(), readAll: vi.fn(), clearAll: vi.fn() } }));

import { NotificationBell } from "@/components/NotificationBell";
import { API_WRITE_EVENT } from "@/lib/api/client";

/**
 * The bell asks once on load, then only when the screen is used (at most every 30 s), when
 * the page comes back into view, and once after a burst of saves — never on a timer.
 */

let visibility: DocumentVisibilityState = "visible";
const step = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  list.mockReset();
  list.mockResolvedValue({ data: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

function renderBell() {
  return render(<MemoryRouter><NotificationBell /></MemoryRouter>);
}

describe("NotificationBell", () => {
  it("asks once on load and never again while the screen is untouched", async () => {
    renderBell();
    await step();
    expect(list).toHaveBeenCalledTimes(1);
    await step(60 * 60_000);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("asks again when the screen is used, at most every 30 seconds", async () => {
    renderBell();
    await step(20_000);
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await step();
    expect(list).toHaveBeenCalledTimes(1);
    await step(10_000);
    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    await step();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("asks on coming back, and not while hidden", async () => {
    renderBell();
    await step();
    visibility = "hidden";
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await step();
    expect(list).toHaveBeenCalledTimes(1);
    visibility = "visible";
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await step();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("asks once after a burst of saves, not after its own read marks", async () => {
    renderBell();
    await step();
    act(() => { window.dispatchEvent(new CustomEvent(API_WRITE_EVENT, { detail: { path: "/admin/movements/shop-outward" } })); });
    act(() => { window.dispatchEvent(new CustomEvent(API_WRITE_EVENT, { detail: { path: "/admin/movements/12/receive" } })); });
    await step(1_000);
    expect(list).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new CustomEvent(API_WRITE_EVENT, { detail: { path: "/admin/notifications/read-all" } })); });
    await step(1_000);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
