import React, { createContext, useContext, useState, useEffect } from "react";
import { apiFetch, ApiError, BASE_URL, rememberSignOutReason } from "@/lib/api/client";
import type { StaffRole } from "@/lib/navigation";
import type { DeviceLimit } from "@/types/session";

const SESSION_DURATION = 24 * 60 * 60 * 1000;
const STORAGE_KEY = "erp_admin_auth";

export type AuthRole = "admin" | "employee";

/**
 * The user_types that may sign in. MP TV has staff logins only; the server
 * refuses every other type at sign-in too (AuthController::login). Keep this
 * list and the route tree in step.
 */
const ROLES_WITH_A_PORTAL: AuthRole[] = ["admin", "employee"];

/**
 * `operator` is listed here rather than simply omitted. The portal was removed,
 * but migration 114 only stops NEW operator logins being made — a token issued
 * before the change still authenticates, and any operator row left behind on a
 * database where 114 has not run yet would otherwise sign in to a blank screen.
 * Naming the case turns that into a sentence the person can act on.
 */
const NO_PORTAL_REASON: Record<string, string> = {
  customer: "That is a Customer account. MP TV has no customer portal — customers are managed by staff inside the admin app.",
  operator: "The Operator portal has been withdrawn. Operators no longer sign in — call MP TV and staff will raise the ticket or update the record for you.",
};

export interface LoginResult {
  ok: boolean;
  /** Present only on failure — safe to show the person trying to sign in. */
  error?: string;
  /**
   * The password was right but this login is already signed in on its limit
   * of devices. The login page lists them; signing in again with one of their
   * ids signs that device out and this one in.
   */
  deviceLimit?: DeviceLimit;
}

interface AuthContextType {
  isAuthenticated: boolean;
  loading: boolean;
  adminEmail: string;
  userName: string;
  companyName: string;
  /** Which shell to render. */
  role: AuthRole | null;
  /**
   * Which MP TV role this person holds — what they may see inside the admin
   * shell (§5.1). `admin` for the owner, null while the session is still
   * resolving.
   */
  staffRole: StaffRole | null;
  /**
   * The `employees.id` behind this login, when there is one.
   *
   * The technician portal cannot work without it: §3.1 check-in is posted as
   * `employee_id`, and a technician has no other way to name themselves. null
   * for an admin, who has no employee record.
   */
  employeeId: number | null;
  /** The hub this staff member works out of — shown in the portal header. */
  hubName: string | null;
  /**
   * Which modules this login may open, as the owner has them set in Access
   * Control. null means the server has not been asked yet — the navigation
   * helpers fall back to their compiled-in defaults only in that case, because
   * an empty list is a real answer ("this role may open nothing") and must not
   * be confused with an absent one.
   */
  modules: string[] | null;
  /**
   * module_key => 'view' | 'edit', as the owner has it set (migration 137).
   *
   * `modules` still answers "does the page open", because View opens it. This
   * answers the second question — may this person change anything in here —
   * so a page can disable the buttons the server is going to refuse instead of
   * offering a Delete that always ends in a 403.
   */
  moduleLevels: Record<string, "view" | "edit"> | null;
  /**
   * Every hub this person covers, the primary first.
   *
   * `hubName` is the primary one and stays what it always was. This is the
   * whole set, because a field technician can be mapped to several
   * (employee_hubs) and the portal was telling a technician who covers three
   * that they belonged to one — on the header of every screen.
   *
   * Empty for the owner and for anybody with no hub.
   */
  hubNames: string[];
  /** True when this login may write in `module`. Unknown module = no. */
  canEdit: (module: string) => boolean;
  /**
   * Somebody changed their own sign-in email on the profile screen.
   *
   * The address is shown in the avatar menu and stored in the session, so
   * without this the header would keep naming the old one until the next sign
   * in — the person would change it, look up, and reasonably conclude it had
   * not saved.
   */
  setAccountEmail: (email: string) => void;
  login: (email: string, password: string, signOutSessionId?: number) => Promise<LoginResult>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

interface LoginResponse {
  success: boolean;
  data: {
    token: string;
    refresh_token: string;
    user: {
      email: string;
      name?: string;
      company_name?: string;
      user_type: string;
    };
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [adminEmail, setAdminEmail] = useState("");
  const [userName, setUserName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [role, setRole] = useState<AuthRole | null>(null);
  const [staffRole, setStaffRole] = useState<StaffRole | null>(null);
  const [employeeId, setEmployeeId] = useState<number | null>(null);
  const [hubName, setHubName] = useState<string | null>(null);
  const [modules, setModules] = useState<string[] | null>(null);
  const [hubNames, setHubNames] = useState<string[]>([]);
  const [moduleLevels, setModuleLevels] = useState<Record<string, "view" | "edit"> | null>(null);

  /**
   * May this login write in `module`?
   *
   * Deliberately permissive when the answer is not known: an admin, a Field
   * Technician on the fixed portal, and any session whose levels have not
   * loaded yet all get `true`. This gates BUTTONS, not data — the server
   * decides, and it refuses independently. Defaulting to false here would grey
   * out the whole app for a moment on every refresh and hide the technician
   * portal's own actions, which is a worse failure than showing a button that
   * turns out to be refused.
   */
  const canEdit = (module: string): boolean => {
    if (!moduleLevels) return true;
    const level = moduleLevels[module];
    return level === undefined ? true : level === "edit";
  };
  const setAccountEmail = (email: string) => {
    setAdminEmail(email);
    // Written through to the stored session as well: a page refresh reads that
    // blob back, and leaving the old address in it would undo the change on the
    // next load.
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...JSON.parse(raw), email }));
    } catch {
      // A session we cannot parse is one the next restore will discard anyway.
    }
  };

  const [loading, setLoading] = useState(true); // true until session is resolved

  const clearAuth = () => {
    setIsAuthenticated(false);
    setAdminEmail("");
    setUserName("");
    setCompanyName("");
    setRole(null);
    setStaffRole(null);
    setEmployeeId(null);
    setHubName(null);
    setHubNames([]);
    setModules(null);
    localStorage.removeItem(STORAGE_KEY);
  };

  const applySession = (data: Record<string, string>) => {
    setIsAuthenticated(true);
    setAdminEmail(data.email || "");
    setUserName(data.name || "");
    setCompanyName(data.company_name || "");
    const authRole = (data.role as AuthRole) || "admin";
    setRole(authRole);
    setStaffRole((data.staff_role as StaffRole) || null);
    setEmployeeId(data.employee_id ? Number(data.employee_id) : null);
    setHubName(data.hub_name || null);
    setHubNames(data.hub_names ? String(data.hub_names).split("|").filter(Boolean) : []);
    setModules(data.modules ? String(data.modules).split(",").filter(Boolean) : null);
    // Stored as JSON in the flat session map. A parse failure means no levels
    // rather than a broken session — /admin/me refreshes them on every restore.
    try {
      setModuleLevels(data.module_levels ? JSON.parse(data.module_levels) : null);
    } catch {
      setModuleLevels(null);
    }
  };

  /**
   * Ask the server which MP TV role this login holds. It cannot come from
   * /auth/login: a staff member's role lives on their employee record, not on
   * `users`, so only /admin/me can resolve it. Stored alongside the session so a
   * page refresh does not briefly draw the full admin sidebar to a technician.
   */
  const resolveStaffRole = async (session: Record<string, string>): Promise<StaffRole | null> => {
    try {
      const res = await apiFetch<{
        data: {
          role: string;
          modules?: string[];
          levels?: Record<string, "view" | "edit">;
          employee: {
            id: number;
            hub_name: string | null;
            hubs?: Array<{ id: number; name: string }>;
          } | null;
        };
      }>("/admin/me");
      const resolved = (res?.data?.role ?? "") as StaffRole;
      if (!resolved) return null;
      const emp = res?.data?.employee ?? null;
      const granted = Array.isArray(res?.data?.modules) ? res.data.modules : null;
      const levels  = res?.data?.levels && typeof res.data.levels === "object" ? res.data.levels : null;
      setStaffRole(resolved);
      setEmployeeId(emp?.id ?? null);
      setHubName(emp?.hub_name ?? null);
      // Primary first — the server orders them that way, and "Walajah +2 more"
      // depends on it.
      const names = (emp?.hubs ?? []).map((h) => h.name).filter(Boolean);
      setHubNames(names.length ? names : (emp?.hub_name ? [emp.hub_name] : []));
      setModules(granted);
      setModuleLevels(levels);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...session,
        staff_role:  resolved,
        // Cached so a page refresh does not leave the portal unable to post a
        // check-in until /admin/me answers again.
        employee_id: emp?.id ? String(emp.id) : "",
        hub_name:    emp?.hub_name ?? "",
        // Pipe-joined, not comma: a hub is free to be called "Arcot, North".
        hub_names:   ((emp?.hubs ?? []).map((h) => h.name).filter(Boolean).join("|"))
                     || (emp?.hub_name ?? ""),
        // Stored flat, because the session blob is a string map. Re-read on the
        // next load so a revoked module does not stay visible until the session
        // lapses — /admin/me is called on every restore for the same reason.
        modules:     granted ? granted.join(",") : "",
        module_levels: levels ? JSON.stringify(levels) : "",
      }));
      return resolved;
    } catch {
      // Leave staffRole as-is. A failed lookup must not widen access — the
      // server rejects anything this person may not touch regardless.
      return null;
    }
  };

  // Attempt to renew session using the stored refresh token
  const tryRestore = async (stored: Record<string, string>) => {
    try {
      const res = await fetch(`${BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Type": "web" },
        body: JSON.stringify({ refresh_token: stored.refresh_token }),
      });
      if (!res.ok) {
        // Signed out from another device while this one was closed: keep the
        // reason for the login page.
        rememberSignOutReason(await res.json().catch(() => null));
        throw new Error("refresh failed");
      }
      const json = await res.json();
      if (!json.success || !json.data?.token) throw new Error("bad response");

      const updated = {
        ...stored,
        token: json.data.token,
        refresh_token: json.data.refresh_token,
        expires_at: String(Date.now() + SESSION_DURATION),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      applySession(updated);
      void resolveStaffRole(updated);
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  };

  // Restore session on page load
  useEffect(() => {
    const init = async () => {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) { setLoading(false); return; }

      try {
        const data = JSON.parse(raw);
        if (data.token && data.expires_at && Date.now() < Number(data.expires_at)) {
          applySession(data);
          /*
           * Re-confirm on every load: a role changed in User Management must
           * take effect without waiting for the 24h session to lapse.
           *
           * AWAITED when the stored session does not already name a staff role.
           * Without that wait `loading` cleared while `staffRole` was still
           * null, App rendered the ADMIN shell for a frame, and its `/tech/*`
           * route redirected the technician away — so a COLD deep link into the
           * portal lost its destination. That is precisely what tapping a push
           * notification does (`/tech/jobs/123`), which made the notification
           * land on the job list instead of the job.
           *
           * A session that already carries the role does NOT wait: it renders
           * from the cached value at once and refreshes in the background,
           * which is what keeps an ordinary reload fast.
           */
          if (data.staff_role) void resolveStaffRole(data);
          else await resolveStaffRole(data).catch(() => null);
        } else if (data.refresh_token) {
          await tryRestore(data);
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        localStorage.removeItem(STORAGE_KEY);
      }

      setLoading(false);
    };

    init();
  }, []);

  // Listen for 401 responses dispatched by apiFetch (refresh also failed)
  useEffect(() => {
    const handler = () => clearAuth();
    window.addEventListener("erp:auth-expired", handler);
    return () => window.removeEventListener("erp:auth-expired", handler);
  }, []);

  const login = async (email: string, password: string, signOutSessionId?: number): Promise<LoginResult> => {
    try {
      // Accept either an email or a phone number as the identifier — MP TV
      // field staff frequently have no email at all.
      const identifier = email.trim();
      const credentials = identifier.includes("@")
        ? { email: identifier, password }
        : { phone: identifier, password };
      const response = await apiFetch<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify(signOutSessionId ? { ...credentials, sign_out_session_id: signOutSessionId } : credentials),
      });

      const type = response?.data?.user?.user_type?.toLowerCase() ?? "";
      if (!response?.success) return { ok: false, error: "Invalid credentials" };

      if (!ROLES_WITH_A_PORTAL.includes(type as AuthRole)) {
        // The password was right — the account simply has no shell to render.
        return { ok: false, error: NO_PORTAL_REASON[type] ?? "This account type cannot sign in here." };
      }

      const session = {
        email: response.data.user.email,
        name: response.data.user.name || "",
        company_name: response.data.user.company_name || "",
        role: type as AuthRole,
        token: response.data.token,
        refresh_token: response.data.refresh_token,
        expires_at: Date.now() + SESSION_DURATION,
      };
      const stored = { ...session, expires_at: String(session.expires_at) };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      applySession(stored);

      // Awaited, not fired off — the sidebar must never be drawn from an
      // unknown role, or a technician sees the full admin menu for a frame.
      const resolved = await resolveStaffRole(stored);
      if (type === "employee" && !resolved) {
        clearAuth();
        return {
          ok: false,
          error: "This staff login is not linked to an active employee record. Ask an admin to link it in User Management.",
        };
      }
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError) {
        const limit = (error.body as { errors?: { device_limit?: DeviceLimit } } | null)?.errors?.device_limit;
        if (error.status === 409 && limit) {
          return { ok: false, error: error.message, deviceLimit: limit };
        }
        // The server's own words: wrong password, too many attempts, account
        // switched off. Each needs a different next step.
        return { ok: false, error: error.message || "Invalid credentials" };
      }
      console.error("Login Error:", error);
      return { ok: false, error: "Could not reach the server. Check the internet connection and try again." };
    }
  };

  const logout = () => {
    /**
     * The refresh token has to be named in the body or it is never revoked.
     * AuthController::logout blacklists the access token from the Authorization
     * header on its own, but it only deletes the refresh row when the request
     * carries `refresh_token` — so logging out without it left a token that
     * stays good for its full 7-day web lifetime (JWT_WEB_REFRESH_EXPIRY).
     * Anyone holding a copy of the stored session could go on minting access
     * tokens from it long after the person believed they had signed out.
     *
     * Read before clearAuth(), which removes the storage key. apiFetch attaches
     * the Authorization header synchronously, so firing it here and clearing on
     * the next line still sends an authenticated request.
     */
    let refreshToken: string | null = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) refreshToken = JSON.parse(raw).refresh_token ?? null;
    } catch {
      refreshToken = null;
    }

    apiFetch("/auth/logout", {
      method: "POST",
      body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
    }).catch(() => {});
    clearAuth();
  };

  return (
    <AuthContext.Provider value={{ isAuthenticated, loading, adminEmail, userName, companyName, role, staffRole, employeeId, hubName, modules, moduleLevels, hubNames, canEdit, setAccountEmail, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
