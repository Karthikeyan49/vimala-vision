import { Link } from "react-router-dom";
import {
  ArrowRight, BellRing, CheckCircle2, ClipboardCheck, ClipboardList, Factory, FileClock, PackageCheck, PackageMinus, PackageOpen, Receipt, Scale, Send, ShieldCheck, ShoppingCart, Truck, Unplug, type LucideIcon,
} from "lucide-react";
import { Panel } from "@/components/erp/Panel";
import { cn } from "@/lib/utils";
import { many, type Alert, type Todo } from "./dashboardData";

const ICONS: Record<string, LucideIcon> = {
  approvals: ShieldCheck, decided: CheckCircle2, sync: Unplug, adjustments: Scale, yield: Scale,
  req_order: ShoppingCart, po_place: ShoppingCart, po_receive: Truck, grn_qc: ClipboardCheck, grn_bill: Receipt,
  wo_issue: PackageOpen, wo_receive: Factory, low_stock: PackageMinus, tr_send: Send, tr_receive: PackageCheck,
  so_due: FileClock, so_confirm: ClipboardList, so_send: Send, dp_ship: Truck,
};
const TONE = { bad: "bg-destructive/10 text-destructive", warn: "bg-warning/10 text-warning", info: "bg-primary/10 text-primary" };

interface Row { key: string; tone: keyof typeof TONE; title: string; text?: string; late?: boolean; open?: string | null }

/** Approvals waiting for this person first, then the work: what is late, then the rest in the order goods travel (the server sorts it). News comes last. */
function rowsOf(alerts: Alert[], todo: Todo[]): Row[] {
  const say = (a: Alert): Row => ({ key: a.key ?? a.text, tone: a.tone === "danger" ? "bad" : a.tone === "info" ? "info" : "warn", title: a.text, open: a.open });
  return [
    ...alerts.filter((a) => a.tone !== "info").map(say),
    ...todo.map((t): Row => ({
      key: t.key, tone: t.late ? "bad" : t.key === "low_stock" ? "warn" : "info", late: t.late, open: t.open,
      title: `${t.count.toLocaleString("en-IN")} ${t.label}`, text: t.count > 1 ? `First: ${t.first}` : t.first,
    })),
    ...alerts.filter((a) => a.tone === "info").map(say),
  ];
}

/** Everything that waits for this person. Each row opens the record itself, or the list when there are several. */
export function NeedsAttention({ alerts, todo }: { alerts: Alert[]; todo: Todo[] }) {
  const rows = rowsOf(alerts, todo);
  return (
    <section aria-label="Needs attention">
      <Panel title="Needs attention" icon={BellRing} flush action={rows.length ? <span className="text-xs text-muted-foreground">{many(rows.length, "item")}</span> : undefined}>
        {!rows.length && (
          <p className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground"><CheckCircle2 className="h-7 w-7 text-success" aria-hidden />Nothing is waiting for you.</p>
        )}
        <ul className="divide-y">
          {rows.map((r) => {
            const Icon = ICONS[r.key] ?? BellRing;
            const body = (
              <>
                <span className={cn("mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg", TONE[r.tone])}><Icon className="h-4 w-4" aria-hidden /></span>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block font-medium">{r.title}{r.late && <span className="ml-1.5 text-xs font-semibold text-destructive">late</span>}</span>
                  {r.text && <span className="block truncate text-xs leading-relaxed text-muted-foreground" title={r.text}>{r.text}</span>}
                </span>
              </>
            );
            return (
              <li key={r.key}>
                {r.open ? (
                  <Link to={r.open} className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none">
                    {body}<ArrowRight className="mt-2 h-4 w-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-primary" aria-hidden />
                  </Link>
                ) : <div className="flex items-start gap-3 px-4 py-3">{body}</div>}
              </li>
            );
          })}
        </ul>
      </Panel>
    </section>
  );
}
