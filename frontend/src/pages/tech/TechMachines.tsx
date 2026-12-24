import { useEffect, useState } from "react";
import { HardDrive, PackageCheck } from "lucide-react";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { TechCard, TechHeading, TechPortalScreen } from "@/components/TechPortalScreen";
import { machineMovementApi } from "@/lib/api/mptv/machines";
import type { MachineMovement } from "@/types/mptv/machines";

/**
 * Read-only stock view for a field technician.
 *
 * Moving machines is an office inventory task. The portal only tells a
 * technician what has already been issued to them, so there is no accidental
 * stock movement from a phone in the field.
 */
export default function TechMachines() {
  const [mine, setMine] = useState<MachineMovement[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await machineMovementApi.outstanding();
      setMine(res.data ?? []);
    } catch (err) {
      toast.error("Could not load your stock: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  return (
    <TechPortalScreen className="space-y-6">
      <TechHeading
        title="My stock"
        subtitle={mine.length === 0 ? "No asset issued to you" : `${mine.length} asset${mine.length === 1 ? "" : "s"} issued to you`}
      />

      {loading && Array.from({ length: 3 }).map((_, i) => (
        <Skeleton key={i} className="h-28 w-full rounded-xl" />
      ))}

      {!loading && mine.length === 0 && (
        <div className="rounded-xl border bg-card p-8 text-center shadow-sm">
          <PackageCheck className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">Nothing is currently issued to you.</p>
        </div>
      )}

      {!loading && mine.map((trip) => (
        <TechCard key={trip.id}>
          <div className="p-4">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-muted">
                <HardDrive className="h-5 w-5 text-muted-foreground" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="break-all text-base font-semibold text-card-foreground">
                  {trip.machine_code ?? "Asset"}
                </p>
                <p className="mt-0.5 break-words text-sm text-muted-foreground">
                  {[trip.make, trip.model].filter(Boolean).join(" · ") || "Asset details unavailable"}
                </p>
                {trip.serial_no && (
                  <p className="mt-1 break-all text-xs text-muted-foreground">Serial: {trip.serial_no}</p>
                )}
              </div>
            </div>
          </div>
        </TechCard>
      ))}
    </TechPortalScreen>
  );
}
