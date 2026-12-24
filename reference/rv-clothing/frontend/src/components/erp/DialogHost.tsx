import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { settleDialog, subscribeDialogs, type DialogRequest } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";

/** Draws confirmAction() and askReason() (lib/confirm.ts). Mounted once, beside the toaster. */
export function DialogHost() {
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [text, setText] = useState("");
  const [discardReason, setDiscardReason] = useState(false);
  const { markClean } = useUnsavedChanges(req?.kind === "reason" && text !== (req.initial ?? ""), "dialog-host-reason", () => settleDialog(null));
  const submitReason = () => { markClean(); settleDialog(text.trim()); };
  useEffect(() => subscribeDialogs((r) => { setReq(r); setText(r?.kind === "reason" ? r.initial ?? "" : ""); setDiscardReason(false); }), []);
  const close = () => {
    if (req?.kind === "reason" && text !== (req.initial ?? "")) { setDiscardReason(true); return; }
    settleDialog(req?.kind === "confirm" ? false : null);
  };
  const ready = req?.kind !== "reason" || req.optional || text.trim().length > 0;
  return (
    <>
    <AlertDialog open={!!req} onOpenChange={(o) => { if (!o) close(); }}>
      {req && (
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {req.destructive && <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />}{req.title}
            </AlertDialogTitle>
            {req.body && <AlertDialogDescription>{req.body}</AlertDialogDescription>}
          </AlertDialogHeader>
          {req.kind === "reason" && (
            <div className="space-y-1.5">
              <Label htmlFor="dialog-host-reason" className="text-sm text-muted-foreground">{req.label ?? "Reason"}{!req.optional && <span className="text-destructive"> *</span>}</Label>
              <Textarea id="dialog-host-reason" autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && ready) { e.preventDefault(); submitReason(); } }} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className={cn(req.kind === "confirm" && req.safePrimary && "border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground")} onClick={(e) => { e.preventDefault(); close(); }}>{req.kind === "confirm" ? req.cancelLabel ?? "Cancel" : "Cancel"}</AlertDialogCancel>
            {req.kind === "confirm" ? (
              <AlertDialogAction className={cn(req.destructive && (req.safePrimary ? "border border-destructive bg-background text-destructive hover:bg-destructive/10" : "bg-destructive text-destructive-foreground hover:bg-destructive/90"))} onClick={() => settleDialog(true)}>
                {req.confirmLabel ?? "Continue"}
              </AlertDialogAction>
            ) : (
              <Button variant={req.destructive ? "destructive" : "default"} disabled={!ready} onClick={submitReason}>{req.submit ?? "Save"}</Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
    <AlertDialog open={discardReason} onOpenChange={setDiscardReason}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader><AlertDialogTitle>Discard what you entered?</AlertDialogTitle><AlertDialogDescription>You have changes in this form that are not saved.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground" onClick={() => setDiscardReason(false)}>Keep editing</AlertDialogCancel>
          <AlertDialogAction className="border border-destructive bg-background text-destructive hover:bg-destructive/10" onClick={() => { markClean(); settleDialog(null); }}>Discard changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
