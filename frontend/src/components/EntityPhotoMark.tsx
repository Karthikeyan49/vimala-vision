import { useRef } from "react";
import { Camera, Loader2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The picture at the front of a record page — a person's photograph, with the
 * means to change it right there.
 *
 * Operators show the photo in their profile circle; staff showed a fixed icon
 * and made the photograph a row in the Documents tab, which nobody went looking
 * for. So "the photo can't be uploaded" was the honest summary: there was
 * nowhere on the page you would think to put one. Here the picture IS the
 * control — the camera badge opens the file chooser, the upload runs, and the
 * photo replaces the icon without leaving the page.
 *
 * It only chooses the file. Shrinking it, posting it and refreshing what is on
 * file are the page's job, so the same rules apply as for the Documents tab.
 */
export function EntityPhotoMark({ url, name, icon: Icon, busy = false, canChange = true, onPick }: {
  /** An object URL of the current photo, or null when none is filed. */
  url: string | null;
  /** Who it is, for the accessible name. */
  name: string;
  /** Shown while there is no photo. */
  icon: LucideIcon;
  busy?: boolean;
  /** False hides the camera badge, e.g. for a read-only view. */
  canChange?: boolean;
  onPick: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement | null>(null);

  return (
    <span data-profile-mark="" className="relative inline-block h-20 w-20 shrink-0">
      <span
        className={cn(
          "grid h-full w-full place-items-center overflow-hidden rounded-2xl",
          url ? "bg-muted" : "bg-primary/10 text-primary",
        )}
        role="img"
        aria-label={url ? `Photo of ${name}` : `No photo of ${name} yet`}
      >
        {url
          ? <img src={url} alt="" className="h-full w-full object-cover" />
          : <Icon className="h-9 w-9" aria-hidden />}
        {busy && (
          <span className="absolute inset-0 grid place-items-center rounded-2xl bg-background/70">
            <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden />
          </span>
        )}
      </span>

      {canChange && (
        <>
          <input
            ref={input}
            type="file"
            className="hidden"
            accept="image/*,.jpg,.jpeg,.png,.webp"
            data-photo-input=""
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared so choosing the same file again still fires a change.
              event.target.value = "";
              if (file) onPick(file);
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            title={url ? "Change photo" : "Add a photo"}
            aria-label={url ? `Change photo of ${name}` : `Add a photo of ${name}`}
            className="absolute -bottom-1.5 -right-1.5 grid h-8 w-8 place-items-center rounded-full border-2 border-card bg-primary text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:opacity-60"
          >
            <Camera className="h-4 w-4" aria-hidden />
          </button>
        </>
      )}
    </span>
  );
}

export default EntityPhotoMark;
