import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { EMPTY_SCOPE, SCOPE_KEYS, isScopedPath, scopeValue, type ScopeKey, type WorkingScope } from "@/lib/scope";

const storageKey = (userId: number) => `rv_erp_scope:${userId}`;

function read(userId: number | null): WorkingScope {
  try {
    const raw: unknown = userId === null ? null : JSON.parse(localStorage.getItem(storageKey(userId)) ?? "null");
    const values = raw && typeof raw === "object" ? raw as Partial<WorkingScope> : {};
    return { location_id: scopeValue(values.location_id), school_id: scopeValue(values.school_id) };
  } catch {
    return { ...EMPTY_SCOPE };
  }
}

interface ScopeContextValue {
  scope: WorkingScope;
  set: (key: ScopeKey, value: string) => void;
  setMany: (patch: Partial<WorkingScope>) => void;
  clear: () => void;
  active: boolean;
  /** Location id (string) → its type, for filters that only make sense for one kind of location (a unit). */
  locationTypes: Record<string, string>;
}

// Unwrapped isolated screens retain their existing behaviour (including tests).
const ScopeContext = createContext<ScopeContextValue>({
  scope: EMPTY_SCOPE, set: () => {}, setMany: () => {}, clear: () => {}, active: false, locationTypes: {},
});

export function ScopeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { data, locations, schools } = useReference();
  const { pathname } = useLocation();
  const userId = user?.user_id ?? null;
  const previousUser = useRef(userId);
  const [stored, setStored] = useState(() => ({ userId, scope: read(userId) }));
  // Background reference refreshes keep the last valid choice visible.
  const ready = data !== null;
  const allowed = useMemo(() => ({
    location_id: new Set(locations.filter((l) => l.is_active && (user?.all_locations || user?.locations.some((own) => own.id === l.id))).map((l) => String(l.id))),
    school_id: new Set(schools.filter((s) => s.is_active).map((s) => String(s.id))),
  }), [locations, schools, user]);

  // Render the new identity as empty immediately, before effects or reference reloads.
  const scope = useMemo(() => {
    const next = { ...EMPTY_SCOPE };
    if (userId === null || stored.userId !== userId || !ready) return next;
    for (const key of SCOPE_KEYS) if (allowed[key].has(stored.scope[key])) next[key] = stored.scope[key];
    return next;
  }, [allowed, ready, stored, userId]);

  useEffect(() => {
    if (previousUser.current === userId) return;
    try {
      if (previousUser.current !== null) localStorage.removeItem(storageKey(previousUser.current));
    } catch { /* Storage may be disabled. */ }
    previousUser.current = userId;
    setStored({ userId, scope: read(userId) });
  }, [userId]);

  useEffect(() => {
    if (userId === null || stored.userId !== userId) return;
    // An explicit clear or arriving deep link survives a reload even while
    // reference data is unavailable; only validated ids are exposed as scope.
    try { localStorage.setItem(storageKey(userId), JSON.stringify(ready ? scope : stored.scope)); } catch { /* Memory still works. */ }
    if (ready && SCOPE_KEYS.some((key) => stored.scope[key] !== scope[key])) setStored({ userId, scope });
  }, [ready, scope, stored, userId]);

  useEffect(() => {
    if (userId === null) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey(userId)) setStored({ userId, scope: read(userId) });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  const setMany = useCallback((patch: Partial<WorkingScope>) => {
    if (userId === null) return;
    setStored((current) => {
      const next = current.userId === userId ? { ...current.scope } : { ...EMPTY_SCOPE };
      for (const key of SCOPE_KEYS) {
        if (patch[key] === undefined) continue;
        const value = scopeValue(patch[key]);
        next[key] = !ready || allowed[key].has(value) ? value : "";
      }
      return { userId, scope: next };
    });
  }, [allowed, ready, userId]);
  const set = useCallback((key: ScopeKey, value: string) => setMany({ [key]: value }), [setMany]);
  const clear = useCallback(() => setMany(EMPTY_SCOPE), [setMany]);
  const locationTypes = useMemo(() => Object.fromEntries(locations.map((l) => [String(l.id), l.type as string])), [locations]);
  const value = useMemo(() => ({ scope, set, setMany, clear, active: userId !== null && isScopedPath(pathname), locationTypes }), [scope, set, setMany, clear, userId, pathname, locationTypes]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useScope(): ScopeContextValue {
  return useContext(ScopeContext);
}
