import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/contexts/AuthContext";
import { SESSION_STORAGE_KEY, readSession, type StoredSession } from "@/lib/api/session";

/**
 * The sign-in is renewed when the app is used or returned to near the token's expiry —
 * never on a timer, so an untouched app sends nothing (the owner, 02.10.2026).
 */

const user: StoredSession["user"] = {
  user_id: 1, name: "Owner", email: "owner@test.local", phone: null, role: "owner", role_label: "Owner",
  all_locations: true, pos_allowed: true, approver_level: 9, locations: [], permissions: ["dashboard.view"],
};

function jwt(): string {
  const enc = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
const calls = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(path)).length;
const step = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function signIn(expiresInMs: number) {
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: jwt(), refresh_token: "r1", user, expires_at: Date.now() + expiresInMs }));
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return reply(200, { success: true, data: user });
    if (url.endsWith("/auth/refresh")) return reply(200, { success: true, data: { token: jwt(), refresh_token: "r2", user, expires_in: 3600 } });
    return reply(404, { success: false, code: "not_found" });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AuthProvider sign-in renewal", () => {
  it("does not renew on a timer, even past the token's expiry, while the app is untouched", async () => {
    signIn(3 * 60_000);
    render(<AuthProvider><p>app</p></AuthProvider>);
    await step();
    expect(calls("/auth/me")).toBe(1);
    await step(60 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renews when the app is used within five minutes of expiry", async () => {
    signIn(3 * 60_000);
    render(<AuthProvider><p>app</p></AuthProvider>);
    await step();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })); });
    await step();
    expect(calls("/auth/refresh")).toBe(1);
    expect(readSession()?.refresh_token).toBe("r2");
  });

  it("does not renew a sign-in that still has more than five minutes", async () => {
    signIn(60 * 60_000);
    render(<AuthProvider><p>app</p></AuthProvider>);
    await step();
    act(() => { window.dispatchEvent(new MouseEvent("mousemove")); });
    act(() => { window.dispatchEvent(new Event("focus")); });
    await step();
    expect(calls("/auth/refresh")).toBe(0);
  });
});
