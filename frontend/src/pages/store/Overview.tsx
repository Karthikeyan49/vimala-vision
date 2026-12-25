import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, Boxes, IndianRupee, ShoppingCart } from "lucide-react";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { Screen } from "@/components/erp/Screen";
import { Figure } from "@/pages/dashboard/Figure";
import { Button } from "@/components/ui/button";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, formatQty, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";

interface Overview {
  items: number; value: number; low: number; none: number; bought: number; orders: number;
  low_items: { id: number; name: string; unit: string; critical_level: number; on_hand: number }[]; with_staff: { id: number; name: string; counted: number; units: number }[];
  units: Record<string, number>; on_the_way: { id: number; po_number: string; supplier: string | null; needed_by: string | null; total: number }[];
}

/** The store at a glance: what is low, what staff hold, what is on the way. */
export default function StoreOverview() {
  const { data: d, error } = useFetch<Overview>("/admin/inventory/dashboard");
  const navigate = useNavigate();
  return (
    <Screen code="SR-00" title="Overview" description="What is low, what staff hold and what is on the way.">
      {error && <p className="text-sm text-destructive">{error}</p>}
      {d && <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
          <Figure title="Stock value" value={inr(d.value, 0)} note="At buying price" icon={IndianRupee} accent="emerald" to="/inventory/stock" foot={`${d.items} items`} />
          <Figure title="Low stock" value={String(d.low)} note="At or under the critical level" icon={AlertTriangle} accent="amber" to="/inventory/stock?show=low" foot={`${d.none} with none left`} />
          <Figure title="ONTs and routers" value={String(d.units.in_stock ?? 0)} note="In the store" icon={Boxes} accent="violet" to="/inventory/stock?tab=units" foot={`${d.units.issued ?? 0} with staff`} />
          <Figure title="Bought this month" value={inr(d.bought, 0)} note="With GST" icon={ShoppingCart} accent="brand" to="/inventory/purchases" foot={`${d.orders} orders`} />
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <Panel title="Low stock" action={<Button size="sm" variant="outline" asChild><Link to="/inventory/purchases/new">New order</Link></Button>} flush>
            <MiniTable rows={d.low_items} empty="Nothing is low" onRowClick={(i) => navigate(`/inventory/items/${i.id}`)} columns={[{ label: "Item", render: (i) => i.name }, { label: "In the store", align: "right", render: (i) => <span className="font-medium text-warning">{formatQty(i.on_hand)} {i.unit}</span> }, { label: "Critical level", align: "right", render: (i) => formatQty(i.critical_level) }]} />
          </Panel>
          <Panel title="With staff" flush>
            <MiniTable rows={d.with_staff} empty="Nothing with staff" columns={[{ label: "Name", render: (s) => s.name }, { label: "ONTs and routers", align: "right", render: (s) => s.units }, { label: "Other items", align: "right", render: (s) => s.counted }]} />
          </Panel>
          <Panel title="On the way" flush>
            <MiniTable rows={d.on_the_way} empty="No open orders" onRowClick={(o) => navigate(`/inventory/purchases/${o.id}`)} columns={[{ label: "Order", render: (o) => o.po_number }, { label: "Supplier", render: (o) => o.supplier ?? "—" }, { label: "Needed by", render: (o) => formatDate(o.needed_by) }, { label: "Total", align: "right", render: (o) => inr(o.total) }]} />
          </Panel>
          <Panel title="Every ONT and router" flush>
            <MiniTable rows={Object.entries(d.units).map(([id, n]) => ({ id, n }))} empty="None yet" columns={[{ label: "Where", render: (u) => (u.id === "issued" ? "With staff" : u.id === "active" ? "At a customer" : statusLabel(u.id)) }, { label: "Number", align: "right", render: (u) => u.n }]} />
          </Panel>
        </div>
      </div>}
    </Screen>
  );
}
