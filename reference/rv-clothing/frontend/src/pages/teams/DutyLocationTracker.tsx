import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { formatTime } from "@/lib/format";

export const DUTY_LOCATION_REFRESH_EVENT = "rv:duty-location-refresh";

/** Tell the Staff app tracker to re-check attendance/leave state immediately after check-in/out or visit changes. */
export function notifyDutyLocationRefresh(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(DUTY_LOCATION_REFRESH_EVENT));
  }
}

interface AttendanceStatus {
  state: "in" | "out" | "leave" | "off" | "not_in" | "no_staff";
  location_interval_minutes?: number;
  last_location_at?: string | null;
}

/**
 * Mounted inside the Staff phone app shell. While the person is checked in (not out, not on leave),
 * the setting is above 0, and the app is visible on the screen, sends their place at the configured
 * interval. Stops immediately on check-out, leave, page hide, or if the phone refuses location.
 */
export function DutyLocationTracker() {
  const { can } = useAuth();
  const enabled = can("attendance.mark") || can("field.log");
  const { data, reload } = useFetch<AttendanceStatus>(enabled ? "/attendance/me" : null);
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [visible, setVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  const sendingRef = useRef(false);

  const onDuty = enabled && data?.state === "in";
  const intervalMinutes = data?.location_interval_minutes ?? 0;
  const active = onDuty && intervalMinutes > 0;
  const displayLast = [lastSent, data?.last_location_at ?? null].filter((x): x is string => Boolean(x)).sort().pop() ?? null;

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    const onRefresh = () => {
      setDenied(false);
      void reload();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(DUTY_LOCATION_REFRESH_EVENT, onRefresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(DUTY_LOCATION_REFRESH_EVENT, onRefresh);
    };
  }, [reload]);

  const sendNow = useCallback(() => {
    if (!active || !visible || denied || sendingRef.current) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setDenied(true);
      return;
    }
    sendingRef.current = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const payload = {
          lat: Number(pos.coords.latitude.toFixed(7)),
          lng: Number(pos.coords.longitude.toFixed(7)),
          accuracy: Math.round(pos.coords.accuracy),
        };
        void api
          .post<{ saved: boolean; duplicate: boolean; point: { recorded_at: string } | null }>("/field/locations", payload)
          .then((r) => {
            if (r.data?.point?.recorded_at) setLastSent(r.data.point.recorded_at);
          })
          .catch(() => {
            // Re-sync state silently if the server refuses (e.g. checked out from another device or setting turned off).
            void reload();
          })
          .finally(() => {
            sendingRef.current = false;
          });
      },
      (err) => {
        sendingRef.current = false;
        if (err.code === err.PERMISSION_DENIED) {
          setDenied(true);
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  }, [active, visible, denied, reload]);

  useEffect(() => {
    if (!active || !visible || denied) return;
    sendNow();
    const ms = Math.max(1, intervalMinutes) * 60 * 1000;
    const timer = window.setInterval(sendNow, ms);
    return () => window.clearInterval(timer);
  }, [active, visible, denied, intervalMinutes, sendNow]);

  if (!active) return null;

  return (
    <div className="mb-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-foreground shadow-sm">
      <span className="inline-flex items-center gap-1.5 font-medium">
        <MapPin className={`h-3.5 w-3.5 shrink-0 ${denied ? "text-warning" : "text-primary"}`} />
        Your place is shared while you are on duty
      </span>
      <span className="text-muted-foreground tabular-nums">
        {denied
          ? "Location blocked on this phone"
          : displayLast
            ? `Last sent ${formatTime(displayLast)}`
            : "Waiting for location…"}
      </span>
    </div>
  );
}

export default DutyLocationTracker;
