import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Switching pages fast (after-dev check 3.6, 08.10.2026): a page stylesheet that did not
 * arrive is fetched again instead of failing the page with "Something went wrong".
 */

vi.mock("./App", () => ({ default: () => null }));
vi.mock("./hooks/useInstallApp", () => ({}));

function preloadError(message: string) {
  const event = new Event("vite:preloadError", { cancelable: true }) as Event & { payload: Error };
  event.payload = new Error(message);
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.head.querySelectorAll('link[rel="stylesheet"]').forEach((l) => l.remove());
});

describe("main", () => {
  it("fetches a page stylesheet again when it failed to arrive", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    // main.tsx renders outside act(), as the browser does.
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    await import("./main");
    const event = preloadError("Unable to preload CSS for /assets/Orders-AbC123.css");
    expect(event.defaultPrevented).toBe(true);
    const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/assets/Orders-AbC123.css"]);
  });

  it("leaves a script that cannot load to the error screen", async () => {
    await import("./main");
    const event = preloadError("Failed to fetch dynamically imported module: /assets/Orders-AbC123.js");
    expect(event.defaultPrevented).toBe(false);
    expect(document.head.querySelectorAll('link[rel="stylesheet"]')).toHaveLength(0);
  });
});
