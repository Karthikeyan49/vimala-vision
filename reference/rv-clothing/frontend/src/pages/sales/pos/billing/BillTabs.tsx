import { CloudOff, Loader2, Lock, Plus, Wifi, X } from "lucide-react";
import { inr } from "@/lib/format";
import { isBlank, type PosDraft } from "@/lib/pos/draft";
import { cartRows } from "@/lib/pos/priceCart";
import { cn } from "@/lib/utils";

/** The mark of this counter: can it reach the server, and how many bills wait here to go up. A press shows them. */
export function ServerMark({ online, known, waiting, onOpen }: { online: boolean; known: boolean; waiting: number; onOpen: () => void }) {
  const Icon = !known ? Loader2 : online ? Wifi : CloudOff;
  return (
    <button type="button" data-server-mark="" onClick={onOpen} title={online ? "Bills go to the server at once" : "Billing goes on. Bills are kept here and go up when the internet is back."}
      className={cn("inline-flex min-h-6 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium max-sm:min-h-9", !known ? "bg-muted text-muted-foreground" : online ? "bg-success/10 text-success" : "bg-amber-100 text-amber-800")}>
      <Icon className={cn("h-3.5 w-3.5", !known && "animate-spin")} aria-hidden /><span role="status">{!known ? "Checking…" : online ? "Online" : "Offline"}</span>{waiting > 0 && <span>· {waiting} waiting</span>}
    </button>
  );
}

const nameOf = (d: PosDraft) => {
  const n = cartRows(d.lines).length;
  return d.student?.name || d.walkIn.name || (n ? `${n} ${n === 1 ? "item" : "items"}` : "");
};

/** Title, the open bills with +, this bill's number, the last bill, and the total in navy. */
export function BillTabs({ drafts, openId, counter, mark, thisBill, lastBill, total, onOpen, onAdd, onClose }: {
  drafts: PosDraft[]; openId: string; counter: string; mark: React.ReactNode; thisBill: string; lastBill: { bill_no: string; net: number | null } | null; total: number;
  onOpen: (id: string) => void; onAdd: () => void; onClose: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-stretch gap-x-6 gap-y-2 border-b bg-card px-4 py-2.5">
      <div className="min-w-0 flex-1 max-sm:basis-full">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h1 className="text-xl font-bold leading-tight text-foreground">Retail Bill</h1>{mark}<span className="text-xs text-muted-foreground">{counter}</span></div>
        <div role="tablist" aria-label="Open bills" className="mt-1.5 flex flex-wrap items-center gap-1">
          {drafts.map((d, i) => {
            const on = d.id === openId, name = nameOf(d);
            return (
              <span key={d.id} className={cn("inline-flex items-center rounded-md border text-xs", on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted")}>
                <button type="button" role="tab" aria-selected={on} onClick={() => onOpen(d.id)} className="inline-flex max-w-44 items-center gap-1 truncate px-2.5 py-1 font-medium max-sm:min-h-10">{d.status !== "open" && <Lock className="h-3 w-3 shrink-0" aria-label={d.status === "approval" ? "Waiting for approval" : "Being saved"} />}<span className="truncate">{i + 1}{name && ` · ${name}`}</span></button>
                {!isBlank(d) && d.status !== "sending" && <button type="button" aria-label={`Close bill ${i + 1}`} title="Close this bill" onClick={() => onClose(d.id)} className="pr-1.5 opacity-70 hover:opacity-100 max-sm:min-h-10 max-sm:px-2"><X className="h-3.5 w-3.5" /></button>}
              </span>
            );
          })}
          <button type="button" onClick={onAdd} aria-label="New bill" title="F2" className="grid h-6 w-6 place-items-center rounded-md border hover:bg-muted max-sm:h-10 max-sm:w-10"><Plus className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      <dl className="flex items-center gap-6 text-xs text-muted-foreground">
        <div><dt>This bill</dt><dd data-this-bill="" className="text-sm font-semibold tabular-nums text-foreground">{thisBill}</dd></div>
        <div><dt>Last bill</dt><dd data-last-bill="" className="text-sm font-semibold tabular-nums text-foreground">{lastBill ? <>{lastBill.bill_no}{lastBill.net !== null && <span className="font-normal text-muted-foreground"> {inr(lastBill.net)}</span>}</> : "—"}</dd></div>
      </dl>
      <p className="flex min-w-52 items-center justify-end rounded-lg bg-primary px-5 text-right text-primary-foreground max-sm:flex-1 max-sm:px-3"><span className="sr-only">Bill total </span><span data-bill-total="" className="py-1 text-4xl font-semibold tabular-nums max-sm:text-2xl" aria-live="polite">{Number.isInteger(total) ? inr(total, 0) : inr(total)}</span></p>
    </div>
  );
}
