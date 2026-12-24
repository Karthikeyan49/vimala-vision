import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import { formatDateTime, inr } from "@/lib/format";
import { billTotals, type HeldCart } from "@/lib/pos/store";
import { KeyList, PosDialog } from "../PosDialogs";

const who = (h: HeldCart) => h.student?.name ?? (h.customer_name || h.customer_phone || "Walk-in customer");

/** F9: the bills put aside at this counter. Enter takes the marked one up again. */
export function HeldDialog({ held, onResume, onDrop, onClose }: { held: HeldCart[]; onResume: (h: HeldCart) => void; onDrop: (h: HeldCart) => void; onClose: () => void }) {
  const drop = async (h: HeldCart) => {
    if (await confirmAction({ title: `Delete the held bill of ${who(h)}?`, body: "Its items are not sold. It cannot be brought back.", confirmLabel: "Delete", destructive: true, safePrimary: true })) onDrop(h);
  };
  return (
    <PosDialog open onClose={onClose} title="Held bills" description="Kept on this counter until they are taken up again." dirty={false}>
      <KeyList rows={held} onPick={onResume} empty="No bills on hold" render={(h) => (
        <span className="flex items-center gap-3">
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{who(h)}</span><span className="block truncate text-xs text-muted-foreground" title={h.lines.map((l) => `${l.label} × ${l.qty}`).join(", ")}>{formatDateTime(h.at)} · {h.lines.map((l) => `${l.label} × ${l.qty}`).join(", ")}</span></span>
          <span className="shrink-0 font-semibold tabular-nums">{inr(billTotals(h.lines, h.discount ?? 0).net)}</span>
        </span>
      )} aside={(h) => <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive" aria-label={`Delete held bill of ${who(h)}`} onClick={() => void drop(h)}><Trash2 className="h-4 w-4" /></Button>} />
    </PosDialog>
  );
}
