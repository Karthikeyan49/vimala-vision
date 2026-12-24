import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch, errorMessage } from "@/lib/api/client";
import { statusLabel } from "@/lib/status";
import type { ApiEnvelope, RefLocation, RefOption, RefSchool, ReferenceData } from "@/types/common";
import { onUserActivity } from "@/lib/userActivity";

/**
 * Reference data — locations, schools, item categories and sizes, the fixed
 * option lists, business details and policy defaults — from ONE batched
 * GET /reference (chennis-raymondshop's ReferenceDataContext, re-pointed).
 *
 * Loaded once after sign-in, kept in memory and in sessionStorage, revalidated
 * when the app is used or returned to. After editing a location, school or
 * setting, call `refresh()`.
 *
 * NEVER AUTHORITATIVE: a display cache. The server re-reads prices, stock and
 * rules inside every document it posts.
 */

const STORAGE_PREFIX = "rv_erp_reference:";
const REVALIDATE_EVERY_MS = 10 * 60_000;
const STALE_AFTER_MS = 2 * 60_000;

interface Snapshot {
  data: ReferenceData | null;
  loadedAt: number | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_SNAPSHOT: Snapshot = { data: null, loadedAt: null, loading: false, error: null };

export interface ReferenceContextValue {
  data: ReferenceData | null;
  loading: boolean;
  error: string | null;
  loadedAt: number | null;
  refresh: () => Promise<void>;

  /** Every location, active or not (history still names closed stalls). */
  locations: RefLocation[];
  locationById: (id: number | null | undefined) => RefLocation | undefined;
  /** Active locations that hold stock (warehouse, shops, stalls, units). */
  stockLocations: RefLocation[];
  schools: RefSchool[];
  schoolById: (id: number | null | undefined) => RefSchool | undefined;
  itemCategories: string[];
  sizes: string[];
  /** label for a value in one of the option lists (item_types, order_channels …). */
  label: (list: keyof ReferenceData, value: string | null | undefined) => string;
  options: (list: keyof ReferenceData) => RefOption[];
  business: ReferenceData["business"] | null;
  policy: ReferenceData["policy"] | null;
}

function byId<T extends { id: number }>(rows: readonly T[]): (id: number | null | undefined) => T | undefined {
  const map = new Map(rows.map((row) => [row.id, row]));
  return (id) => (id === null || id === undefined ? undefined : map.get(Number(id)));
}

function buildValue(snapshot: Snapshot, refresh: () => Promise<void>): ReferenceContextValue {
  const d = snapshot.data;
  const locations = d?.locations ?? [];
  const schools = d?.schools ?? [];
  const options = (list: keyof ReferenceData): RefOption[] => {
    const v = d?.[list];
    return Array.isArray(v) && v.length && typeof v[0] === "object" ? (v as RefOption[]) : [];
  };
  return {
    data: d,
    loading: snapshot.loading,
    error: snapshot.error,
    loadedAt: snapshot.loadedAt,
    refresh,
    locations,
    locationById: byId(locations),
    stockLocations: locations.filter((l) => l.is_active && l.tracks_stock),
    schools,
    schoolById: byId(schools),
    itemCategories: d?.item_categories ?? [],
    sizes: d?.sizes ?? [],
    options,
    label: (list, value) => {
      if (!value) return "—";
      return options(list).find((o) => o.value === value)?.label ?? statusLabel(value);
    },
    business: d?.business ?? null,
    policy: d?.policy ?? null,
  };
}

const ReferenceContext = createContext<ReferenceContextValue>(buildValue(EMPTY_SNAPSHOT, async () => {}));

function readStored(userId: number): { data: ReferenceData; loadedAt: number } | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: ReferenceData; loadedAt?: unknown };
    if (!parsed?.data || !Array.isArray(parsed.data.locations) || typeof parsed.loadedAt !== "number") return null;
    return { data: parsed.data, loadedAt: parsed.loadedAt };
  } catch {
    return null;
  }
}

function writeStored(userId: number, data: ReferenceData, loadedAt: number): void {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + userId, JSON.stringify({ data, loadedAt }));
  } catch {
    // Too big or blocked — memory still carries this tab.
  }
}

function clearStored(): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing to clear.
  }
}

export function ReferenceDataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.user_id ?? null;
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT);
  const userRef = useRef<number | null>(userId);
  const loadedAtRef = useRef<number | null>(null);
  const inflight = useRef<Promise<void> | null>(null);

  const refresh = useCallback((): Promise<void> => {
    const forUser = userRef.current;
    if (forUser === null) return Promise.resolve();
    if (inflight.current) return inflight.current;

    setSnapshot((s) => ({ ...s, loading: true }));
    const run = (async () => {
      try {
        const res = await apiFetch<ApiEnvelope<ReferenceData>>("/reference", { skipCache: true });
        if (userRef.current !== forUser || !res?.data) return;
        const loadedAt = Date.now();
        loadedAtRef.current = loadedAt;
        setSnapshot({ data: res.data, loadedAt, loading: false, error: null });
        writeStored(forUser, res.data, loadedAt);
      } catch (error) {
        if (userRef.current !== forUser) return;
        setSnapshot((s) => ({ ...s, loading: false, error: errorMessage(error, "Could not load reference data") }));
      }
    })().finally(() => {
      if (inflight.current === run) inflight.current = null;
    });
    inflight.current = run;
    return run;
  }, []);

  // A new user (sign-in, restore, or switch) gets their own copy.
  useEffect(() => {
    userRef.current = userId;
    inflight.current = null;
    if (userId === null) {
      clearStored();
      loadedAtRef.current = null;
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    const stored = readStored(userId);
    if (stored) {
      loadedAtRef.current = stored.loadedAt;
      setSnapshot({ data: stored.data, loadedAt: stored.loadedAt, loading: false, error: null });
      if (Date.now() - stored.loadedAt > STALE_AFTER_MS) void refresh();
    } else {
      loadedAtRef.current = null;
      setSnapshot(EMPTY_SNAPSHOT);
      void refresh();
    }
  }, [userId, refresh]);

  // Revalidation when the app is used or returned to — never on a timer (an untouched app sends nothing).
  useEffect(() => {
    if (userId === null) return;
    const stopActivity = onUserActivity(() => {
      const at = loadedAtRef.current;
      if (document.visibilityState === "visible" && (at === null || Date.now() - at > REVALIDATE_EVERY_MS)) void refresh();
    });
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      const at = loadedAtRef.current;
      if (at === null || Date.now() - at > STALE_AFTER_MS) void refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stopActivity();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [userId, refresh]);

  const value = useMemo(() => buildValue(snapshot, refresh), [snapshot, refresh]);
  return <ReferenceContext.Provider value={value}>{children}</ReferenceContext.Provider>;
}

export function useReference(): ReferenceContextValue {
  return useContext(ReferenceContext);
}
