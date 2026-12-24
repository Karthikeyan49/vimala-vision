import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, clearApiCache, invalidateApiCache, newIdempotencyKey } from "@/lib/api/client";
import { AUTH_EXPIRED_EVENT, SESSION_STORAGE_KEY, readSession, takeSignedOutReason, type StoredSession } from "@/lib/api/session";

function jwt(expSeconds: number): string {
  const enc = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ sub: 1, exp: expSeconds, n: Math.random() })}.signature`;
}

function reply(status: number, body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": typeof body === "string" ? "text/html" : "application/json" },
  });
}

const user: StoredSession["user"] = {
  user_id: 1,
  name: "Store",
  email: "owner@rvclothing.local",
  phone: null,
  role: "owner",
  role_label: "Owner",
  all_locations: true,
  pos_allowed: true,
  approver_level: 9,
  locations: [],
  permissions: ["dashboard.view"],
};

function signIn(token: string, refreshToken = "refresh-1"): void {
  const session: StoredSession = { token, refresh_token: refreshToken, user, expires_at: Date.now() + 3_600_000 };
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

/** For `.then(unexpected, (e: ApiError) => e)`: a request that should have failed and did not. */
const unexpected = (): ApiError => {
  throw new Error("expected the request to fail");
};

let fetchMock: ReturnType<typeof vi.fn>;

const pathOf = (call: number) => String(fetchMock.mock.calls[call][0]);
const headersOf = (call: number) => new Headers((fetchMock.mock.calls[call][1] as RequestInit).headers);

beforeEach(() => {
  clearApiCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("error mapping", () => {
  it("turns a validation envelope into ApiError with field messages, leading with the first", async () => {
    fetchMock.mockResolvedValueOnce(
      reply(422, {
        success: false,
        message: "Validation failed",
        code: "validation_error",
        errors: { phone: ["Enter a 10-digit mobile number"], name: "Name is required" },
      }),
    );
    const error = await apiFetch("/admin/customers", { method: "POST", body: "{}" }).then(unexpected, (e: ApiError) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.code).toBe("validation_error");
    expect(error.errors).toEqual({ phone: "Enter a 10-digit mobile number", name: "Name is required" });
    expect(error.message).toBe("Enter a 10-digit mobile number");
  });

  it("keeps a business code and the server's own sentence", async () => {
    fetchMock.mockResolvedValueOnce(
      reply(409, { success: false, message: "Pant 2 is not at the factory.", code: "invalid_state" }),
    );
    const error = await apiFetch("/admin/movements", { method: "POST", body: "{}" }).then(unexpected, (e: ApiError) => e);
    expect(error.code).toBe("invalid_state");
    expect(error.message).toBe("Pant 2 is not at the factory.");
  });

  it("never shows raw server text for a 5xx", async () => {
    fetchMock.mockResolvedValueOnce(
      reply(500, { success: false, message: "SQLSTATE[42S22]: Column not found", code: "server_error" }),
    );
    const error = await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    expect(error.code).toBe("server_error");
    expect(error.message).not.toContain("SQLSTATE");
    expect(error.detail).toContain("SQLSTATE");
  });

  it("maps a non-JSON gateway error by its status, after retrying the read", async () => {
    fetchMock.mockResolvedValue(reply(502, "<html>Bad gateway</html>"));
    const error = await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    expect(error.code).toBe("unavailable");
    expect(error.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports a failed connection as network_error with status 0, after retrying the read", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("network_error");
    expect(error.status).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rides out a busy server on a read: 503, then the answer", async () => {
    fetchMock.mockResolvedValueOnce(reply(503, { success: false, message: "busy", code: "busy" }))
      .mockResolvedValueOnce(reply(200, { success: true, data: [1] }));
    const res = await apiFetch<{ data: number[] }>("/admin/orders", { skipCache: true });
    expect(res.data).toEqual([1]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("queues a keyed save through a busy server and a dropped answer, same key every time", async () => {
    fetchMock.mockResolvedValueOnce(reply(503, { success: false, message: "busy", code: "busy" }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(reply(409, { success: false, message: "in progress", code: "request_in_progress" }))
      .mockResolvedValueOnce(reply(201, { success: true, data: { id: 7 } }));
    const res = await apiFetch<{ data: { id: number } }>("/admin/payments", { method: "POST", body: "{}", idempotencyKey: "k-12345678" });
    expect(res.data.id).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const keys = fetchMock.mock.calls.map(([, init]) => new Headers((init as RequestInit).headers).get("Idempotency-Key"));
    expect(new Set(keys)).toEqual(new Set(["k-12345678"]));
  });

  it("does not retry a keyed save that was refused for a real reason", async () => {
    fetchMock.mockResolvedValue(reply(422, { success: false, message: "Amount is more than the balance", code: "validation_error" }));
    const error = await apiFetch("/admin/payments", { method: "POST", body: "{}", idempotencyKey: "k-12345678" }).then(unexpected, (e: ApiError) => e);
    expect(error.status).toBe(422);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends a write without a key only once", async () => {
    fetchMock.mockResolvedValue(reply(503, { success: false, message: "busy", code: "busy" }));
    const error = await apiFetch("/admin/settings", { method: "PUT", body: "{}" }).then(unexpected, (e: ApiError) => e);
    expect(error.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lets the caller's abort through untouched, without retrying", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(new DOMException("The operation was aborted.", "AbortError"));
    const error = await apiFetch("/admin/search?q=98", { skipCache: true, signal: controller.signal }).then(unexpected, (e: ApiError) => e);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error.name).toBe("AbortError");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("GET cache and invalidation", () => {
  const ok = (data: unknown) => reply(200, { success: true, data });

  it("shares one request between concurrent identical GETs and serves repeats from cache", async () => {
    fetchMock.mockImplementation(async () => ok([1]));
    const [a, b] = await Promise.all([apiFetch("/admin/orders"), apiFetch("/admin/orders")]);
    await apiFetch("/admin/orders");
    expect(a).toEqual(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clears the whole cache after a write by default", async () => {
    fetchMock.mockImplementation(async () => ok({}));
    await apiFetch("/admin/orders");
    await apiFetch("/admin/customers");
    await apiFetch("/admin/payments", { method: "POST", body: "{}" });
    await apiFetch("/admin/orders");
    await apiFetch("/admin/customers");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("drops only the named prefixes — and not a sibling that merely starts the same", async () => {
    fetchMock.mockImplementation(async () => ok({}));
    await apiFetch("/admin/orders?page=1");
    await apiFetch("/admin/orders/5");
    await apiFetch("/admin/orders-archive");
    await apiFetch("/admin/customers");
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await apiFetch("/admin/payments", { method: "POST", body: "{}", invalidates: ["/admin/orders"] });
    expect(fetchMock).toHaveBeenCalledTimes(5);

    await apiFetch("/admin/orders?page=1");
    await apiFetch("/admin/orders/5");
    expect(fetchMock).toHaveBeenCalledTimes(7);

    await apiFetch("/admin/orders-archive");
    await apiFetch("/admin/customers");
    expect(fetchMock).toHaveBeenCalledTimes(7);

    invalidateApiCache(["/admin/customers"]);
    await apiFetch("/admin/customers");
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("invalidates nothing when told []", async () => {
    fetchMock.mockImplementation(async () => ok({}));
    await apiFetch("/admin/reference");
    await apiFetch("/auth/change-password", { method: "POST", body: "{}", invalidates: [] });
    await apiFetch("/admin/reference");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves stale data at once and reports a changed answer after revalidating", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 13, 10, 0, 0));
    fetchMock.mockResolvedValueOnce(ok({ ready: 3 }));
    await apiFetch("/admin/dashboard");

    vi.setSystemTime(new Date(2026, 8, 13, 10, 0, 30));
    fetchMock.mockResolvedValueOnce(ok({ ready: 5 }));
    const onRevalidated = vi.fn();
    const stale = await apiFetch<{ data: { ready: number } }>("/admin/dashboard", {
      staleWhileRevalidate: true,
      onRevalidated,
    });
    expect(stale.data.ready).toBe(3);

    await vi.waitFor(() => expect(onRevalidated).toHaveBeenCalledTimes(1));
    expect(onRevalidated.mock.calls[0][0].data.ready).toBe(5);

    const fresh = await apiFetch<{ data: { ready: number } }>("/admin/dashboard");
    expect(fresh.data.ready).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not report a revalidation that changed nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 13, 10, 0, 0));
    fetchMock.mockImplementation(async () => ok({ ready: 3 }));
    await apiFetch("/admin/dashboard");
    vi.setSystemTime(new Date(2026, 8, 13, 10, 0, 30));
    const onRevalidated = vi.fn();
    await apiFetch("/admin/dashboard", { staleWhileRevalidate: true, onRevalidated });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(onRevalidated).not.toHaveBeenCalled();
  });
});

describe("headers and auth", () => {
  it("sends the bearer token and an Idempotency-Key when given one", async () => {
    const token = jwt(inAnHour());
    signIn(token);
    fetchMock.mockResolvedValueOnce(reply(200, { success: true, data: { id: 9 } }));
    await apiFetch("/admin/payments", { method: "POST", body: "{}", idempotencyKey: "key-12345678" });
    expect(headersOf(0).get("Authorization")).toBe(`Bearer ${token}`);
    expect(headersOf(0).get("Idempotency-Key")).toBe("key-12345678");
    expect(headersOf(0).get("Content-Type")).toBe("application/json");
  });

  it("makes UUID idempotency keys the server accepts", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });

  it("renews the session once on a 401 and retries the request with the new token", async () => {
    const oldToken = jwt(inAnHour());
    const newToken = jwt(inAnHour() + 60);
    signIn(oldToken, "refresh-1");
    fetchMock
      .mockResolvedValueOnce(reply(401, { success: false, message: "Token revoked", code: "unauthenticated" }))
      .mockResolvedValueOnce(
        reply(200, { success: true, data: { token: newToken, refresh_token: "refresh-2", user } }),
      )
      .mockResolvedValueOnce(reply(200, { success: true, data: ["order"] }));

    const res = await apiFetch<{ data: string[] }>("/admin/orders", { skipCache: true });

    expect(res.data).toEqual(["order"]);
    expect(pathOf(1)).toMatch(/\/auth\/refresh$/);
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ refresh_token: "refresh-1" });
    expect(headersOf(2).get("Authorization")).toBe(`Bearer ${newToken}`);
    expect(readSession()?.refresh_token).toBe("refresh-2");
  });

  it("ends the session when the refresh token is refused", async () => {
    signIn(jwt(inAnHour()), "refresh-1");
    const expired = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    fetchMock
      .mockResolvedValueOnce(reply(401, { success: false, message: "Token revoked", code: "unauthenticated" }))
      .mockResolvedValueOnce(reply(401, { success: false, message: "Refresh token not found", code: "unauthenticated" }));

    const error = await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    window.removeEventListener(AUTH_EXPIRED_EVENT, expired);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("unauthenticated");
    expect(expired).toHaveBeenCalledTimes(1);
    expect(readSession()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not treat a failed login as an expired session", async () => {
    const expired = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    fetchMock.mockResolvedValueOnce(reply(401, { success: false, message: "Invalid credentials", code: "unauthenticated" }));
    const error = await apiFetch("/auth/login", { method: "POST", body: "{}", skipAuthRetry: true }).then(unexpected, (e: ApiError) => e);
    window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
    expect(error.message).toBe("Invalid credentials");
    expect(expired).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("device limit (ADR-84)", () => {
  it("hands the sign-in screen the devices when the login is already on its limit", async () => {
    const expired = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    const devices = [
      { device_id: "d1", label: "Chrome on Windows", signed_in_at: "2026-10-08 09:00:00", last_active_at: "2026-10-08 10:00:00" },
      { device_id: "d2", label: "Safari on iPhone", signed_in_at: "2026-10-08 09:30:00", last_active_at: "2026-10-08 09:45:00" },
    ];
    fetchMock.mockResolvedValueOnce(reply(409, { success: false, message: "This login is already signed in on 2 devices", code: "device_limit", errors: { devices, limit: 2 } }));
    const error = await apiFetch("/auth/login", { method: "POST", body: "{}", skipAuthRetry: true }).then(unexpected, (e: ApiError) => e);
    window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
    expect(error.code).toBe("device_limit");
    expect((error.raw as { devices: unknown[]; limit: number }).devices).toEqual(devices);
    expect((error.raw as { limit: number }).limit).toBe(2);
    expect(expired).not.toHaveBeenCalled();
  });

  it("tells a device signed out from another one why, once, and ends only its own session", async () => {
    signIn(jwt(inAnHour()), "refresh-1");
    fetchMock
      .mockResolvedValueOnce(reply(401, { success: false, message: "Signed out", code: "signed_out_elsewhere" }))
      .mockResolvedValueOnce(reply(401, { success: false, message: "Signed out", code: "signed_out_elsewhere" }));
    await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    expect(readSession()).toBeNull();
    expect(takeSignedOutReason()).toBe("signed_out_elsewhere");
    expect(takeSignedOutReason()).toBeNull();
  });

  it("gives no reason when the session simply ended", async () => {
    signIn(jwt(inAnHour()), "refresh-1");
    fetchMock
      .mockResolvedValueOnce(reply(401, { success: false, message: "Token revoked", code: "unauthenticated" }))
      .mockResolvedValueOnce(reply(401, { success: false, message: "Refresh token not found", code: "unauthenticated" }));
    await apiFetch("/admin/orders", { skipCache: true }).then(unexpected, (e: ApiError) => e);
    expect(takeSignedOutReason()).toBeNull();
  });
});
