import { useEffect, useState } from "react";
import { CalendarPlus, Loader2, Plane } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { leaveApi, type LeaveRequest, type LeaveType } from "@/lib/api/leave";
import { humanise, statusClass } from "@/lib/mptv";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { cn } from "@/lib/utils";

/**
 * Apply for your OWN leave, from the Dashboard — the leave sibling of the
 * attendance punch card.
 *
 * Gated by the `dashboard_leave` module (StaffAccess): the Dashboard shows this
 * only when the login holds that grant. The request is filed against whoever is
 * signed in — the server never takes the employee from the form — and it lands
 * in the same register a manager approves from, so "apply here, reflect there"
 * is one write, not two.
 */
export function LeaveApplyCard() {
  const [linked, setLinked]   = useState(true);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [types, setTypes]     = useState<LeaveType[]>([]);
  const [loading, setLoading] = useState(true);

  const [open, setOpen]       = useState(false);
  const [saving, setSaving]   = useState(false);
  const [typeId, setTypeId]   = useState("");
  const [from, setFrom]       = useState("");
  const [to, setTo]           = useState("");
  const [reason, setReason]   = useState("");

  const load = async () => {
    try {
      const res = await leaveApi.myLeave();
      setLinked(res.linked !== false);
      setRequests(res.requests ?? []);
      setTypes(res.types ?? []);
    } catch {
      // A dashboard somebody is passing through should not shout; the card just
      // says nothing rather than erroring.
      setLinked(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);
  useDataRefresh(["leave", "people"], load);

  const openApply = () => {
    setTypeId(types[0] ? String(types[0].leave_type_id) : "");
    const today = new Date().toISOString().slice(0, 10);
    setFrom(today);
    setTo(today);
    setReason("");
    setOpen(true);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!typeId) { toast.error("Choose a leave type"); return; }
    if (!from || !to) { toast.error("Pick the from and to dates"); return; }
    if (to < from) { toast.error("The end date cannot be before the start date"); return; }
    setSaving(true);
    try {
      await leaveApi.applyMine({
        leaveTypeId: Number(typeId),
        startDate: from,
        endDate: to,
        reason: reason.trim() || undefined,
      });
      toast.success("Leave applied — it is now with your manager to approve.");
      setOpen(false);
      publishDataChange("leave");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not apply for leave");
    } finally {
      setSaving(false);
    }
  };

  const pending = requests.filter((r) => r.status === "submitted").length;
  const recent  = requests.slice(0, 3);

  return (
    <div className="bg-card rounded-xl border shadow-sm">
      <div className="p-4 border-b flex items-center justify-between">
        <h2 className="text-base font-semibold text-card-foreground flex items-center gap-2">
          <Plane className="h-4 w-4 text-primary" /> Leave
        </h2>
        {linked && !loading && (
          <Button size="sm" onClick={openApply}>
            <CalendarPlus className="h-4 w-4" /> Apply for leave
          </Button>
        )}
      </div>
      <div className="p-4">
        {loading ? (
          <Skeleton className="h-12 w-full" />
        ) : !linked ? (
          <p className="text-sm text-muted-foreground">
            This login is not linked to a staff record, so it has no leave of its own to apply for.
          </p>
        ) : recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No leave applied yet. Use “Apply for leave” to request a day off — it goes to your manager to approve.
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {pending > 0 ? `${pending} awaiting approval` : "Your most recent requests"}
            </p>
            {recent.map((r) => (
              <div key={r.leave_request_id} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-card-foreground">
                  {r.leave_type_name ?? "Leave"} · {r.start_date}
                  {r.end_date !== r.start_date ? ` → ${r.end_date}` : ""}
                </span>
                <Badge className={cn("border capitalize", statusClass(r.status))}>
                  {humanise(r.status)}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={(v) => { if (!saving) setOpen(v); }}>
        <DialogContent className="max-w-lg" onInteractOutside={(e) => { if (saving) e.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>Apply for leave</DialogTitle>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="leave-type">Leave type</Label>
              <Select value={typeId} onValueChange={setTypeId}>
                <SelectTrigger id="leave-type"><SelectValue placeholder="Choose a type" /></SelectTrigger>
                <SelectContent>
                  {types.length === 0 && <SelectItem value="none" disabled>No leave types set up</SelectItem>}
                  {types.map((t) => (
                    <SelectItem key={t.leave_type_id} value={String(t.leave_type_id)}>{t.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="leave-from">From</Label>
                <Input id="leave-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="leave-to">To</Label>
                <Input id="leave-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} required />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="leave-reason">Reason</Label>
              <Textarea id="leave-reason" rows={3} value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Why you need the time off (optional)." />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Applying…</> : "Apply"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default LeaveApplyCard;
