import { useEffect, useState } from "react";
import { Laptop, Loader2, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/mptv";
import { sessionsApi } from "@/lib/api/sessions";
import type { SignedInDevice } from "@/types/session";

const isPhone = (device: string) => /Android|iPhone|iPad/.test(device);

/**
 * One row per signed-in device. Used by the login page's "signed in on 2
 * devices" picker and by the devices card on My Profile / Me.
 */
export function DeviceRows({
  devices,
  actionLabel,
  busyId,
  onAction,
}: {
  devices: SignedInDevice[];
  actionLabel: string;
  busyId: number | null;
  onAction: (device: SignedInDevice) => void;
}) {
  return (
    <div className="divide-y rounded-lg border">
      {devices.map((d) => {
        const Icon = isPhone(d.device) ? Smartphone : Laptop;
        return (
          <div key={d.id} className="flex items-center gap-3 p-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-card-foreground break-words">
                {d.device || "Unknown device"}
                {d.current && <span className="ml-2 text-xs font-normal text-primary">This device</span>}
              </p>
              <p className="text-xs text-muted-foreground">
                Last used {formatDateTime(d.last_active_at)}
                {d.ip_address ? ` · ${d.ip_address}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">Signed in {formatDateTime(d.signed_in_at)}</p>
            </div>
            {!d.current && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyId !== null}
                onClick={() => onAction(d)}
              >
                {busyId === d.id ? <Loader2 className="h-4 w-4 animate-spin" /> : actionLabel}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The devices card: this login's signed-in devices, the others can be signed out. */
export function SignedInDevices() {
  const [devices, setDevices] = useState<SignedInDevice[]>([]);
  const [limit, setLimit] = useState(2);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await sessionsApi.list();
      setDevices(res.data?.devices ?? []);
      setLimit(res.data?.limit ?? 2);
    } catch (err) {
      toast.error("Failed to load devices: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const signOut = async (device: SignedInDevice) => {
    setBusyId(device.id);
    try {
      await sessionsApi.signOut(device.id);
      toast.success(`${device.device || "Device"} signed out`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not sign that device out");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        One login can be signed in on {limit} devices at once. Sign out a device you no longer use, or one you do not
        recognise, and change your password if you do not recognise it.
      </p>
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : devices.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other devices.</p>
      ) : (
        <DeviceRows devices={devices} actionLabel="Sign out" busyId={busyId} onAction={signOut} />
      )}
    </div>
  );
}
