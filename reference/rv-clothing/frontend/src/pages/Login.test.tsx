import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/contexts/AuthContext";
import Login from "@/pages/Login";

/** ADR-84 on the sign-in screen: past the limit, pick a device to sign out; a signed-out device is told why. */

const user = {
  user_id: 3, name: "Factory", email: "factory@test.local", phone: null, role: "factory", role_label: "Factory",
  staff_id: null, staff_name: null, permissions: ["dashboard.view"],
};
const devices = [
  { device_id: "pc-1", label: "Chrome on Windows", signed_in_at: "2026-10-08 09:00:00", last_active_at: "2026-10-08 09:55:00" },
  { device_id: "phone-1", label: "Safari on iPhone", signed_in_at: "2026-10-08 09:30:00", last_active_at: "2026-10-08 09:40:00" },
];

function jwt(): string {
  const enc = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ sub: 3, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
const loginBodies = () =>
  fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/auth/login")).map((c) => JSON.parse(String((c[1] as RequestInit).body)));

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={["/login"]}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="*" element={<p>Signed in home</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function submit(password = "Factory123") {
  fireEvent.change(screen.getByLabelText("Email or mobile number"), { target: { value: "factory@test.local" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (String(input).endsWith("/auth/login")) {
      if (body.password !== "Factory123") return reply(401, { success: false, message: "Invalid credentials", code: "unauthenticated" });
      if (!body.sign_out_device) {
        return reply(409, { success: false, message: "This login is already signed in on 2 devices.", code: "device_limit", errors: { devices, limit: 2 } });
      }
      return reply(200, { success: true, data: { token: jwt(), refresh_token: "r1", user } });
    }
    return reply(200, { success: true, data: user });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Sign-in past the device limit", () => {
  it("lists the signed-in devices and signs in after the chosen one is signed out", async () => {
    renderLogin();
    submit();
    expect(await screen.findByText("This login is already signed in on 2 devices")).toBeInTheDocument();
    expect(screen.getByText("Chrome on Windows")).toBeInTheDocument();
    expect(screen.getByText("Safari on iPhone")).toBeInTheDocument();
    expect(screen.getAllByText(/^Active .+ · signed in .+/)).toHaveLength(2);
    const signOuts = screen.getAllByRole("button", { name: "Sign out" });
    expect(signOuts).toHaveLength(2);

    fireEvent.click(signOuts[0]);
    expect(await screen.findByText("Signed in home")).toBeInTheDocument();
    expect(loginBodies()).toEqual([
      { email: "factory@test.local", password: "Factory123" },
      { email: "factory@test.local", password: "Factory123", sign_out_device: "pc-1" },
    ]);
  });

  it("signs nobody out on a wrong password: no device list, only the error", async () => {
    renderLogin();
    submit("wrong");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid credentials");
    expect(screen.queryByText("Chrome on Windows")).not.toBeInTheDocument();
    expect(loginBodies()).toEqual([{ email: "factory@test.local", password: "wrong" }]);
  });

  it("Back returns to the form without signing anyone out", async () => {
    renderLogin();
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(loginBodies()).toHaveLength(1);
  });
});

describe("A device signed out from another one", () => {
  it("is told why on the sign-in screen, once", async () => {
    sessionStorage.setItem("erp_signed_out_reason", "signed_out_elsewhere");
    const first = renderLogin();
    expect(screen.getByRole("status")).toHaveTextContent("This device was signed out because the same login was signed in on another device.");
    first.unmount();
    renderLogin();
    await waitFor(() => expect(screen.getByLabelText("Password")).toBeInTheDocument());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
