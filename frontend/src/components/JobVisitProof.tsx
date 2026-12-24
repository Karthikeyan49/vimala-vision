import { useEffect, useState } from "react";
import { Camera, ImageOff, Loader2, MapPin } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BASE_URL } from "@/lib/api/client";
import { coords, formatDateTime } from "@/lib/mptv";
import type { AttendanceLog } from "@/types/mptv/attendance";

/**
 * The completion photo and where it was taken — req.md §3.1.
 *
 * The photo is the evidence an in-person ticket is closed on, and until now the
 * page showed only a green "Uploaded" badge: nobody could actually look at it,
 * which makes it proof of nothing. Location is shown as a place name or the
 * ticket's customer address; the precise GPS point stays behind the map link
 * The coordinates ARE shown when no place name was recorded. They were
 * previously hidden behind the customer's address, which read as a fact and
 * was not one — a wrong caption on a proof photo is worse than a number.
 *
 * The image is fetched rather than set as an <img src>, because the endpoint
 * needs the bearer token and an <img> tag cannot send one. The object URL is
 * revoked when the dialog closes so a shift of opening these does not hold every
 * photo in memory.
 */
export function JobVisitProof({ visit, fallbackLocation }: {
  visit: AttendanceLog;
  fallbackLocation?: string | null;
}) {
  const [open, setOpen] = useState(false);

  if (!visit.ticket_id) {
    return <span className="text-muted-foreground text-xs">n/a</span>;
  }

  if (!visit.proof_image_path) {
    return <Badge className="border bg-red-50 text-red-600 border-red-200">Missing</Badge>;
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1.5 px-2 text-success hover:bg-success/10 hover:text-success"
        onClick={() => setOpen(true)}
      >
        <Camera className="h-4 w-4" /> View
      </Button>
      <ProofDialog
        visit={visit}
        fallbackLocation={fallbackLocation}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

function ProofDialog({ visit, fallbackLocation, open, onOpenChange }: {
  visit: AttendanceLog;
  fallbackLocation?: string | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [src, setSrc]         = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed]   = useState(false);

  useEffect(() => {
    if (!open) return;
    let objectUrl: string | null = null;
    let cancelled = false;

    const fetchPhoto = async () => {
      setLoading(true);
      setFailed(false);
      try {
        const raw = localStorage.getItem("erp_admin_auth");
        const token = raw ? (JSON.parse(raw).token as string) : "";
        const res = await fetch(`${BASE_URL}/admin/attendance/${visit.id}/proof`, {
          headers: { Authorization: `Bearer ${token}`, "X-Client-Type": "web" },
        });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchPhoto();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setSrc(null);
    };
  }, [open, visit.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            Job visit proof — {visit.ticket_number ?? `session ${visit.id}`}
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
          <div className="md:col-span-3 rounded-lg border bg-muted/30 overflow-hidden flex items-center justify-center min-h-[260px]">
            {loading && <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />}
            {!loading && failed && (
              <div className="flex flex-col items-center gap-2 p-6 text-center">
                <ImageOff className="h-6 w-6 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  The photo could not be loaded. It may have been removed from the server.
                </p>
              </div>
            )}
            {!loading && !failed && src && (
              <img src={src} alt="Completion photo" className="max-h-[60vh] w-full object-contain" />
            )}
          </div>

          <div className="md:col-span-2 space-y-3 text-sm">
            <Field label="Technician" value={visit.employee_name} />
            <Field label="Customer"   value={visit.customer_name} />
            <Field label="GPS on"     value={formatDateTime(visit.check_in_time)} />
            <Field label="GPS off"    value={visit.check_out_time ? formatDateTime(visit.check_out_time) : "Still ON"} />
            <Field label="Time on site" value={visit.hours_worked !== null ? `${visit.hours_worked} h` : "—"} />

            {/* Each row is captioned from ITS OWN coordinates. Both used to read
                `visit.location_name || fallbackLocation`, which meant the
                check-out row was labelled with where the technician checked IN
                — and the fallback behind both was the customer's address, so a
                photo taken anywhere was captioned with the operator's street.
                Where the photo was taken is the one thing this dialog exists to
                answer; it now answers it from the GPS or not at all. */}
            <LocationRow
              label="Checked in location"
              location={visit.location_name || coords(visit.check_in_lat, visit.check_in_lng)}
              lat={visit.check_in_lat}
              lng={visit.check_in_lng}
            />
            <LocationRow
              label="Checked out location"
              location={coords(visit.check_out_lat, visit.check_out_lng)}
              lat={visit.check_out_lat}
              lng={visit.check_out_lng}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground uppercase tracking-wider">{label}</p>
      <p className="text-card-foreground mt-0.5">{value || "—"}</p>
    </div>
  );
}

/**
 * A human-readable location plus a link out to the exact GPS point.
 *
 * Deliberately a link rather than an embedded map: the deployment's CSP blocks
 * every external host, so tiles cannot be loaded in the page (see limitation L4).
 */
function LocationRow({
  label,
  location,
  lat,
  lng,
}: {
  label: string;
  location?: string | null;
  lat: number | null;
  lng: number | null;
}) {
  const has = lat !== null && lng !== null;
  return (
    <div>
      <p className="text-xs text-muted-foreground uppercase tracking-wider">{label}</p>
      {has ? (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${lat},${lng}`}
          target="_blank"
          rel="noreferrer"
          className="mt-0.5 inline-flex items-center gap-1.5 text-primary hover:underline"
        >
          <MapPin className="h-3.5 w-3.5 shrink-0" />
          <span>{location || "GPS location recorded"}</span>
          <span className="text-xs text-muted-foreground">View map</span>
        </a>
      ) : (
        <p className="text-muted-foreground mt-0.5">{location || "No GPS recorded"}</p>
      )}
    </div>
  );
}
