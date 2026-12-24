import { useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";

/** A small photo that opens in full: checklist proof, task evidence, the visiting card of a visit. */
export function StaffPhotoThumb({ fileId, label = "Photo proof" }: { fileId: number; label?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void filesApi.cachedUrl(fileId, "thumb").then((u) => { if (alive) setUrl(u); }).catch(() => {});
    return () => { alive = false; };
  }, [fileId]);
  const openFull = async () => {
    try {
      const blob = await filesApi.blob(fileId, "full");
      window.open(URL.createObjectURL(blob), "_blank", "noopener,noreferrer");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); void openFull(); }}
      className="mt-1 inline-flex items-center gap-1.5 rounded-lg border bg-muted/40 p-1 text-xs font-medium text-primary active:bg-muted"
    >
      {url ? <img src={url} alt={label} className="h-12 w-12 rounded object-cover" /> : <Camera className="h-4 w-4" />}
      <span className="pr-1">{label}</span>
    </button>
  );
}
