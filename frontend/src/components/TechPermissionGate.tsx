import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bell, Check, MapPin } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  askNotificationPermission,
  onPushStatus,
  refreshBackgroundPush,
  type PushStatus,
} from "@/lib/techNotify";
import { getPosition } from "@/lib/geo";
import { cn } from "@/lib/utils";

/**
 * Location and notifications, made non-optional in the field portal.
 *
 * The portal used to ask for notifications on the technician's first tap and, for
 * location, simply fall back to whatever it could get — a silent degrade the
 * owner did not want. On a handset a job's proof-of-visit is worthless without
 * GPS, and a technician who never granted notifications is never told a job
 * landed on them. So this gate sits over the whole portal: while either
 * permission is missing it shows a dialog that cannot be dismissed, and the one
 * button on it asks the device for the permission off that tap (a user gesture is
 * required, so the request has to hang off a tap rather than fire on mount).
 *
 * State is read precisely on Android/Chrome — the APK target — via the
 * Permissions API. iOS Safari cannot query geolocation and throws; there we fall
 * back to treating an unknown state as "ask", which is the safe direction for a
 * mandatory prompt. It re-checks whenever the app returns to the foreground, so
 * granting the permission in the OS settings and coming back clears the gate
 * without a reload.
 */

type PermState = "granted" | "prompt" | "denied" | "unsupported";

async function readLocationState(): Promise<PermState> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return "unsupported";
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: "geolocation" as PermissionName });
      return status.state as PermState;
    }
  } catch {
    // iOS Safari rejects a geolocation query — fall through to "ask".
  }
  return "prompt";
}

function readNotifyState(): PermState {
  if (typeof Notification === "undefined") return "unsupported";
  const p = Notification.permission;
  return p === "granted" ? "granted" : p === "denied" ? "denied" : "prompt";
}

function PermRow({
  ok,
  icon: Icon,
  label,
  detail,
}: {
  ok: boolean;
  icon: typeof MapPin;
  label: string;
  detail: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border p-3">
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
          ok ? "bg-success/10 text-success" : "bg-muted text-muted-foreground",
        )}
      >
        {ok ? <Check className="h-5 w-5" /> : <Icon className="h-5 w-5" />}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-card-foreground">{label}</p>
        <p className="text-xs text-muted-foreground">{ok ? "On" : detail}</p>
      </div>
    </div>
  );
}

/**
 * The honest half of this screen.
 *
 * Granting the browser permission is only the FIRST of four things that have to
 * be true before a closed phone can be reached: the origin must be https, the
 * app shell must actually have the Push API (a plain WebView wrapper does not),
 * the server must hold a VAPID key pair, and the subscription must have been
 * stored against this technician. Every one of those fails silently, and until
 * now the gate closed the moment permission was granted and the portal implied
 * everything was fine.
 *
 * So when permission is granted but background delivery did NOT come up, this
 * says so in the one sentence that matters to a technician — new jobs will only
 * appear while the app is open — instead of letting them trust a notification
 * that is never coming. It is a strip, not a blocking dialog: none of these
 * causes is something the person holding the phone can fix, and locking them
 * out of their jobs over it would be worse than the missing notification.
 */
function BackgroundPushNotice({ push }: { push: PushStatus }) {
  const [retrying, setRetrying] = useState(false);

  // "checking" is the first second of every launch; "active" needs no comment;
  // "denied" is what the dialog below already handles.
  if (push.state === "checking" || push.state === "active" || push.state === "denied") return null;

  const retry = async () => {
    setRetrying(true);
    try { await refreshBackgroundPush(); } finally { setRetrying(false); }
  };

  return (
    <div className="shrink-0 border-b border-warning/20 bg-warning/10 px-4 py-2.5">
      <div className="mx-auto flex w-full max-w-2xl items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-warning">
            New jobs will only appear while this app is open
          </p>
          {push.detail && (
            <p className="mt-0.5 text-xs text-warning/80">{push.detail}</p>
          )}
        </div>
        {push.state !== "unsupported" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retry}
            disabled={retrying}
            className="shrink-0"
          >
            {retrying ? "Checking…" : "Try again"}
          </Button>
        )}
      </div>
    </div>
  );
}

export function TechPermissionGate() {
  // Optimistic until the first read lands, so the gate never flashes on a
  // handset that already has both granted.
  const [loc, setLoc] = useState<PermState>("granted");
  const [notif, setNotif] = useState<PermState>("granted");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  // What background delivery actually managed to do — reported by techNotify
  // rather than inferred from the browser permission.
  const [push, setPush] = useState<PushStatus>({ state: "checking", detail: "" });

  useEffect(() => onPushStatus(setPush), []);

  const refresh = useCallback(async () => {
    setNotif(readNotifyState());
    setLoc(await readLocationState());
    setChecked(true);
  }, []);

  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  // "unsupported" is satisfied — there is nothing the technician can turn on.
  const locOk = loc === "granted" || loc === "unsupported";
  const notifOk = notif === "granted" || notif === "unsupported";
  const open = checked && (!locOk || !notifOk);
  const blocked = loc === "denied" || notif === "denied";

  const enable = async () => {
    setBusy(true);
    try {
      if (readNotifyState() === "prompt") {
        await askNotificationPermission();
      }
      if (loc !== "granted" && loc !== "unsupported") {
        // getPosition raises the native permission prompt when the state is
        // "prompt"; a coarse fix is fine here — we only need the grant.
        await getPosition({ allowCoarse: true, timeoutMs: 15000, maxAgeMs: 30000 }).catch(() => undefined);
      }
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  return (
    <>
      {notifOk && <BackgroundPushNotice push={push} />}
      <AlertDialog open={open}>
        {/* Non-dismissible: no cancel button, and Escape is swallowed. The
            technician leaves this only by granting the permissions. */}
        <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn on location and notifications</AlertDialogTitle>
            <AlertDialogDescription>
              The field portal needs both to work. Location records that you were on
              site when you finish a job, and notifications tell you the moment a job
              is assigned to you.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-2">
            <PermRow
              ok={locOk}
              icon={MapPin}
              label="Location"
              detail="Needed to prove a completed visit"
            />
            <PermRow
              ok={notifOk}
              icon={Bell}
              label="Notifications"
              detail="Needed to alert you of new jobs"
            />
          </div>

          {blocked && (
            <p className="text-sm text-muted-foreground">
              If nothing happens when you tap Allow, it was blocked earlier. Open this
              app&apos;s settings, allow Location and Notifications, then tap Re-check.
            </p>
          )}

          <AlertDialogFooter>
            <Button onClick={enable} disabled={busy} className="w-full">
              {busy ? "Requesting…" : blocked ? "Re-check" : "Allow location & notifications"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default TechPermissionGate;
