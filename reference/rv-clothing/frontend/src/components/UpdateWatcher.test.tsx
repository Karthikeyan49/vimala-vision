import { act, render } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));

import { UpdateWatcher } from "@/components/UpdateWatcher";

/**
 * ADR-81: an open tab notices a new release and reloads at the next page change; it looks
 * only when the app is used (at most every 5 minutes) or comes back into view, never on a
 * timer (the owner, 02.10.2026).
 */

let visibility: DocumentVisibilityState = "visible";
let served = "/assets/index-OLD.js";
let fetchMock: ReturnType<typeof vi.fn>;
const reload = vi.fn();
const realLocation = window.location;
let goTo: (path: string) => void = () => {};

function Nav() {
  const navigate = useNavigate();
  goTo = (path) => navigate(path);
  return null;
}

function renderWatcher() {
  return render(
    <MemoryRouter initialEntries={["/orders"]}>
      <Nav />
      <UpdateWatcher />
    </MemoryRouter>,
  );
}

function runningBuild(src: string | null) {
  document.head.querySelectorAll("script").forEach((s) => s.remove());
  if (!src) return;
  const s = document.createElement("script");
  s.type = "module";
  s.src = src;
  document.head.appendChild(s);
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  served = "/assets/index-OLD.js";
  toast.mockReset();
  reload.mockReset();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  Object.defineProperty(window, "location", { configurable: true, value: { href: realLocation.href, reload } });
  fetchMock = vi.fn(async () => new Response(`<html><script type="module" crossorigin src="${served}"></script></html>`, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  runningBuild("/assets/index-OLD.js");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  runningBuild(null);
});

describe("UpdateWatcher", () => {
  it("asks nothing while the app is left untouched", async () => {
    renderWatcher();
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("looks for a new release when the app is used, at most every 5 minutes", async () => {
    renderWatcher();
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/index.html");
    expect(toast).not.toHaveBeenCalled(); // same build: nothing to say
  });

  it("offers Reload for a new release on coming back, and reloads at the next page change", async () => {
    renderWatcher();
    served = "/assets/index-NEW.js";
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith("A new version of RV Clothing is ready", expect.objectContaining({ action: expect.objectContaining({ label: "Reload" }) }));
    expect(reload).not.toHaveBeenCalled(); // never in the middle of a page

    act(() => goTo("/delivery"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does nothing in development, where no built script runs", async () => {
    runningBuild(null);
    renderWatcher();
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
