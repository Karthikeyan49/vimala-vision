import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api/client")>()), apiFetch }));

import { AuthContext, type AuthContextValue } from "@/contexts/AuthContext";
import { ReferenceDataProvider } from "@/contexts/ReferenceDataContext";

/**
 * The setup lists (garment types, staff, vendors …) load once after sign-in and are
 * re-checked only when the app is used or returned to — never on a timer (02.10.2026).
 */

const signedIn = { user: { user_id: 1 } } as unknown as AuthContextValue;
const step = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function renderProvider() {
  return render(
    <AuthContext.Provider value={signedIn}>
      <ReferenceDataProvider><p>app</p></ReferenceDataProvider>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({ data: { products: [] } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ReferenceDataProvider", () => {
  it("loads once and asks nothing more while the app is untouched", async () => {
    renderProvider();
    await step();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await step(60 * 60_000);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it("re-checks on use only when the lists are over 10 minutes old", async () => {
    renderProvider();
    await step(9 * 60_000);
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await step();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await step(2 * 60_000);
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    await step();
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("re-checks on coming back when the lists are over 2 minutes old", async () => {
    renderProvider();
    await step(60_000);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await step();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await step(2 * 60_000);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await step();
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });
});
