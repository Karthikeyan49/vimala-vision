import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Factory, GraduationCap, ShoppingBag, TrendingDown } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useScope } from "@/contexts/ScopeContext";

const CHOICES = [
  { title: "For a school's season", text: "School Job Card: strength, quota, approval, fabric and staged work cards.", to: "/production/plans/new", permission: "production.plan", Icon: GraduationCap },
  { title: "For an order that is short", text: "Choose the order in Material Planning; its shortage fills the production plan.", to: "/production/mrp?sources=orders&choose_order=1", permission: "production.plan", Icon: ShoppingBag },
  { title: "To refill low stock", text: "Needs replenishing: choose a garment and its Produce action.", to: "/inventory/stock?tab=replenish", permission: "replenish.view", Icon: TrendingDown },
  { title: "A one-off job", text: "New Work Card: choose the garment, sizes and unit, then issue its material.", to: "/production/work-orders/new", permission: "production.manage", Icon: Factory },
] as const;

/** One question, then the existing form or planner; each destination retains its own permissions. */
export function StartProduction({ variant }: { variant?: ButtonProps["variant"] }) {
  const { can } = useAuth();
  const { scope } = useScope();
  const [open, setOpen] = useState(false);
  if (!CHOICES.some((c) => can(c.permission))) return null;
  return <>
    <Button variant={variant} onClick={() => setOpen(true)}><Factory className="h-4 w-4" /> Start production</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>What are you starting production for?</DialogTitle><DialogDescription>Choose the work you need to start.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          {CHOICES.map(({ title, text, to, permission, Icon }) => can(permission)
            ? <Link key={to} to={scope.school_id ? `${to}${to.includes("?") ? "&" : "?"}school_id=${scope.school_id}` : to} onClick={() => setOpen(false)} className="flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-4 text-primary transition-colors hover:border-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Icon className="mt-0.5 h-5 w-5 shrink-0" /><span className="min-w-0 flex-1"><strong className="block">{title}</strong><span className="mt-1 block text-sm text-muted-foreground">{text}</span></span><ArrowRight className="mt-0.5 h-4 w-4 shrink-0" />
            </Link>
            : <div key={to} className="rounded-lg border p-4 text-sm text-muted-foreground"><strong>{title}</strong><p>Requires {permission === "replenish.view" ? "replenishment access" : permission === "production.plan" ? "production planning access" : "work card management access"}.</p></div>)}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
