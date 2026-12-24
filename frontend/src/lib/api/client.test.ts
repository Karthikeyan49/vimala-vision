// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, ApiError, clearApiCache, SIGNOUT_NOTICE_KEY } from "./client";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

describe("apiFetch in a busy moment (checklist 3.3)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    clearApiCache();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries a read after a dropped connection and a busy answer", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json(503, { success: false, message: "busy" }, { "Retry-After": "1" }))
      .mockResolvedValueOnce(json(200, { success: true, data: [1] }));
    const p = apiFetch<{ data: number[] }>("/admin/tickets");
    await vi.runAllTimersAsync();
    await expect(p).resolves.toEqual({ success: true, data: [1] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after two retries and says what the server said", async () => {
    fetchMock.mockImplementation(async () => json(503, { success: false, message: "The system is busy." }));
    const p = apiFetch("/admin/tickets").catch((e) => e);
    await vi.runAllTimersAsync();
    const err = await p;
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe("The system is busy.");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry a read the page cancelled", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    fetchMock.mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(apiFetch("/admin/tickets", { signal: ctrl.signal })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends a save's retry with the same request key", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json(200, { success: true }));
    const p = apiFetch("/admin/mptv-sales/7/payments", { method: "POST", body: "{}" });
    await vi.runAllTimersAsync();
    await p;
    const keys = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it("gives two separate saves different keys", async () => {
    fetchMock.mockImplementation(async () => json(200, { success: true }));
    await apiFetch("/admin/tickets", { method: "POST", body: "{}" });
    await apiFetch("/admin/tickets", { method: "POST", body: "{}" });
    const [a, b] = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(a).not.toBe(b);
  });

  it("never retries or keys a sign-in", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(apiFetch("/auth/login", { method: "POST", body: "{}" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1].headers as Record<string, string>)["Idempotency-Key"]).toBeUndefined();
  });

  it("keeps the reason when another device signed this one out", async () => {
    fetchMock.mockResolvedValue(json(401, {
      success: false,
      message: "This login was signed in on another device, and that device signed this one out.",
      errors: { session: { code: "session_ended", reason: "other_device" } },
    }));
    const err = await apiFetch("/admin/tickets").catch((e) => e);
    // The object in `errors` must not replace the sentence as the message.
    expect((err as Error).message).toContain("another device");
    expect(localStorage.getItem(SIGNOUT_NOTICE_KEY)).toContain("another device");
  });

  it("does not leave a notice for an ordinary expired token", async () => {
    fetchMock.mockResolvedValue(json(401, { success: false, message: "Token is invalid or has expired" }));
    await apiFetch("/admin/tickets").catch(() => null);
    expect(localStorage.getItem(SIGNOUT_NOTICE_KEY)).toBeNull();
  });
});
