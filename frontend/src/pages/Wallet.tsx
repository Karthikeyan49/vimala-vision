import { useCallback, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Loader2, Plus, Wallet as WalletIcon } from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { StatCard } from "@/components/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { walletApi } from "@/lib/api/mptv/recharges";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { dash, formatDateTime, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { WalletTransaction } from "@/types/mptv/recharges";

const KIND_LABEL: Record<string, string> = {
  topup: "Top-up",
  recharge: "Recharge",
  adjustment: "Adjustment",
};

/**
 * The single company wallet (req.md — the wallet page).
 *
 * One balance for the business: staff top it up here, and every recharge draws it down
 * automatically (AdminRechargeController posts the debit). The ledger below is
 * the running record of both, so the balance can always be explained.
 */
export default function Wallet() {
  const [balance, setBalance]   = useState(0);
  const [rows, setRows]         = useState<WalletTransaction[]>([]);
  const [loading, setLoading]   = useState(true);
  const [ready, setReady]       = useState(true);

  const [open, setOpen]         = useState(false);
  const [amount, setAmount]     = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes]       = useState("");
  const [saving, setSaving]     = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await walletApi.get();
      setBalance(res.data?.balance ?? 0);
      setReady(res.data?.ready !== false);
      // The full ledger, not just the recent slice the summary returns.
      const tx = await walletApi.transactions(500);
      setRows(tx.data ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the wallet");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useDataRefresh(["wallet", "recharges"], load);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!(value > 0)) { toast.error("Enter an amount greater than 0"); return; }
    setSaving(true);
    try {
      await walletApi.topup({ amount: value, reference: reference.trim() || undefined, notes: notes.trim() || undefined });
      toast.success(`₹${value.toLocaleString("en-IN")} added to the wallet`);
      setOpen(false);
      setAmount(""); setReference(""); setNotes("");
      publishDataChange("wallet");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add funds");
    } finally {
      setSaving(false);
    }
  };

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Wallet</h1>
          <p className="text-sm text-muted-foreground mt-1">
            One company balance that funds recharges. Add money here; every recharge draws it down automatically.
          </p>
        </div>
        <Button onClick={() => setOpen(true)} disabled={!ready}>
          <Plus className="h-4 w-4" /> Add funds
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title="Wallet balance"
          value={loading ? "…" : inr(balance)}
          subtitle={balance < 0 ? "overdrawn — top up" : "available to spend on recharges"}
          icon={WalletIcon}
          accent={balance < 0 ? "amber" : "sky"}
          subtitleColor={balance < 0 ? "primary" : "muted"}
        />
      </div>

      {!ready && !loading && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/30 p-4 text-sm text-amber-800 dark:text-amber-300">
          The wallet is not set up on this server yet.
        </div>
      )}

      <div className="bg-card rounded-xl border shadow-sm">
        <div className="p-4 border-b">
          <h2 className="text-base font-semibold text-card-foreground">Transactions</h2>
        </div>
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">When</th>
                <th className="text-left py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">Type</th>
                <th className="text-left py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">Detail</th>
                <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">Amount</th>
                <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">Balance after</th>
                <th className="text-left py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">By</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!loading && rows.length === 0 && (
                <EmptyTableRow colSpan={6} message="No wallet activity yet — add funds to get started" />
              )}

              {!loading && rows.map((r) => {
                const isIn = r.amount >= 0;
                return (
                  <tr key={r.id} className="border-b hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4 text-card-foreground whitespace-nowrap">{formatDateTime(r.created_at)}</td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize",
                        r.kind === "topup"
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400"
                          : r.kind === "recharge"
                            ? "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400"
                            : "bg-muted text-muted-foreground")}>
                        {KIND_LABEL[r.kind] ?? r.kind}
                      </Badge>
                    </td>
                    <td className="py-3 px-4 text-muted-foreground max-w-xs truncate">
                      {dash(r.notes || r.reference)}
                    </td>
                    <td className={cn("py-3 px-4 text-right tabular-nums font-medium",
                      isIn ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>
                      <span className="inline-flex items-center gap-1 justify-end">
                        {isIn ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                        {inr(Math.abs(r.amount))}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-card-foreground">{inr(r.balance_after)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(r.created_by_name)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableX>
      </div>

      <Dialog open={open} onOpenChange={(v) => { if (!saving) setOpen(v); }}>
        <DialogContent className="max-w-md" onInteractOutside={(e) => { if (saving) e.preventDefault(); }}>
          <DialogHeader><DialogTitle>Add funds to the wallet</DialogTitle></DialogHeader>
          <form onSubmit={submit} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="w-amount">Amount (₹)</Label>
              <Input id="w-amount" type="number" min="0.01" step="0.01" value={amount}
                     onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoFocus required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="w-ref">Reference</Label>
              <Input id="w-ref" value={reference} onChange={(e) => setReference(e.target.value)}
                     placeholder="UTR / receipt no. (optional)" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="w-notes">Notes</Label>
              <Textarea id="w-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
                        placeholder="Where the money came from (optional)." />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Adding…</> : "Add funds"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </RecordListPage>
  );
}
