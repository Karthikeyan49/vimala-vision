import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInstallApp } from "@/hooks/useInstallApp";

/** ADR-80: the header's install icon shows only while the browser offers the install. */

function offerInstall(outcome: "accepted" | "dismissed") {
  const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  event.prompt = vi.fn(async () => {});
  event.userChoice = Promise.resolve({ outcome });
  act(() => { window.dispatchEvent(event); });
  return event;
}

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
  act(() => { window.dispatchEvent(new Event("appinstalled")); });
});

describe("useInstallApp", () => {
  it("offers nothing until the browser does", () => {
    const { result } = renderHook(() => useInstallApp());
    expect(result.current.canInstall).toBe(false);
  });

  it("offers the install when the browser does, shows the browser's prompt, then hides the icon", async () => {
    const { result } = renderHook(() => useInstallApp());
    const event = offerInstall("accepted");
    expect(event.defaultPrevented).toBe(true); // our own icon instead of the browser's mini bar
    expect(result.current.canInstall).toBe(true);
    let accepted = false;
    await act(async () => { accepted = await result.current.install(); });
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(accepted).toBe(true);
    expect(result.current.canInstall).toBe(false);
  });

  it("hides the icon once the app is installed, and inside the installed app", () => {
    const { result } = renderHook(() => useInstallApp());
    offerInstall("dismissed");
    expect(result.current.canInstall).toBe(true);
    act(() => { window.dispatchEvent(new Event("appinstalled")); });
    expect(result.current.canInstall).toBe(false);

    window.matchMedia = ((query: string) => ({ ...realMatchMedia(query), matches: query === "(display-mode: standalone)" })) as typeof window.matchMedia;
    offerInstall("dismissed");
    expect(result.current.canInstall).toBe(false);
  });
});
