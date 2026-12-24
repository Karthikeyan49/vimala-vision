import { useRef } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * A printable document (labels, the counter sheet) shown in a frame, and printed from the same
 * frame — so what is checked on screen is what the printer gets. The document is plain HTML with no
 * script (lib/barcode/labels.ts); the app starts the print.
 */
export function PrintFrame({ html, title, className, toolbar, onPrint }: { html: string; title: string; className?: string; toolbar?: React.ReactNode; onPrint?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {toolbar}
        <Button onClick={() => { frame.current?.contentWindow?.focus(); frame.current?.contentWindow?.print(); onPrint?.(); }}><Printer className="h-4 w-4" /> Print</Button>
      </div>
      <iframe ref={frame} title={title} srcDoc={html} className="min-h-0 w-full flex-1 rounded-md border bg-muted" />
    </div>
  );
}

/** The same frame in a dialog (label preview). */
export function PrintDialog({ html, title, description, onClose }: { html: string; title: string; description?: React.ReactNode; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[92vh] max-w-5xl flex-col gap-3 p-4">
        <DialogHeader className="space-y-0 pr-8">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription asChild><div>{description}</div></DialogDescription>}
        </DialogHeader>
        <PrintFrame html={html} title={title} className="flex-1" />
      </DialogContent>
    </Dialog>
  );
}
