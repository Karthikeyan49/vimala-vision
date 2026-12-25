import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { RecordPicker } from "@/components/erp/Pickers";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { NativeSelect } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate, formatQty, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { AddStockDialog } from "./AddStock";
import { fetchItems, itemQty, WordSelectFilter, type Item } from "./Items";

interface Unit { id: number; code: string; product_id: number | null; name: string; make: string; mac: string; serial_no: string; status: string; customer_id: number | null; customer_name: string | null; staff_name: string | null; updated_at: string }
const fetchUnits = listFetcher<Unit, { counts: Record<string, number> }>("/admin/products/units");

/** What is on the shelf, by quantity or, for ONTs and routers, one by one with the MAC. */
export default function Stock() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "units" ? "units" : params.get("show") ?? "";
  return tab === "units" ? <Units onTab={(t) => setParams(t === "units" ? { tab: "units" } : t ? { show: t } : {})} /> : <Quantities onTab={(t) => setParams(t === "units" ? { tab: "units" } : t ? { show: t } : {})} />;
}

const TABS = (counts?: Record<string, number>) => [{ value: "", label: "All items", count: counts?.all }, { value: "low", label: "Low stock", count: counts?.low, badgeTone: counts?.low ? "danger" as const : "default" as const }, { value: "none", label: "None left", count: counts?.none }, { value: "units", label: "ONTs and routers by MAC" }];

function Quantities({ onTab }: { onTab: (t: string) => void }) {
  const { canEdit } = useAuth();
  const navigate = useNavigate();
  const list = useServerList(fetchItems, { defaultSort: "name", filterKeys: ["type", "show"], tabKeys: ["show"], byService: false });
  const [add, setAdd] = useState<Item | null>(null);
  return (
    <Screen code="SR-02" title="Stock" description="How much of each item is in the store and with staff. Items at or under their critical level are on the tab Low stock and on the dashboard." subtitle={list.summary ? `Stock value ${inr(list.summary.value)} at buying price` : undefined}
      actions={<ListExport list={list} spec={{ key: "stock", title: "Stock", columns: [["sku", "Code", (i) => i.sku], ["name", "Item", (i) => i.name], ["type", "Type", (i) => i.type], ["on", "In the store", (i) => i.on_hand], ["staff", "With staff", (i) => i.with_staff], ["unit", "Unit", (i) => i.unit], ["level", "Critical level", (i) => i.critical_level], ["value", "Value", (i) => i.on_hand * i.buy_price]] }} />}>
      <TabbedList>
        <ListTabs ariaLabel="Stock" value={list.filters.show} onValueChange={onTab} tabs={TABS(list.summary?.counts)} />
        <ListShell list={list} rowHref={(i) => `/inventory/items/${i.id}`} searchPlaceholder="Item, code or type…" itemLabel="items" empty={list.filters.show === "low" ? "Nothing is low" : "No items here"} rowLabel={(i) => i.name}
          mainFilter={<WordSelectFilter value={list.filters.type} onChange={(v) => list.setFilter("type", v)} />}
          columns={[
            { key: "name", label: "Item", sortKey: "name", render: (i) => <><span className="font-medium text-foreground">{i.name}</span><small className="block text-xs text-muted-foreground">{i.type || i.sku}</small></> }, { key: "on", label: "In the store", sortKey: "on_hand", align: "right", render: (i) => <span className={i.level === "ok" ? "font-medium" : "font-semibold text-warning"}>{itemQty(i, i.on_hand)}</span> },
            { key: "staff", label: "With staff", align: "right", render: (i) => itemQty(i, i.with_staff) }, { key: "critical", label: "Critical level", sortKey: "level", align: "right", render: (i) => (i.critical_level ? formatQty(i.critical_level) : "—") }, { key: "value", label: "Value", align: "right", minor: true, render: (i) => inr(i.on_hand * i.buy_price) }, { key: "level", label: "Status", render: (i) => <StatusBadge value={i.level} /> },
          ]}
          rowActions={canEdit("products") ? (i) => <><DropdownMenuItem onSelect={() => setAdd(i)}><Plus className="h-4 w-4" /> Add stock</DropdownMenuItem>{i.serialised && <DropdownMenuItem onSelect={() => navigate(`/inventory/stock?tab=units&product_id=${i.id}`)}>See each MAC</DropdownMenuItem>}</> : undefined} />
      </TabbedList>
      {add && <AddStockDialog item={add} onClose={() => setAdd(null)} onSaved={() => { setAdd(null); list.reload(); }} />}
    </Screen>
  );
}

const WHERE = ["in_stock", "issued", "active", "returned", "under_repair", "scrapped", "exchanged"];
const whereLabel = (s: string) => (s === "active" ? "With customer" : s === "issued" ? "With staff" : statusLabel(s));

function Units({ onTab }: { onTab: (t: string) => void }) {
  const navigate = useNavigate();
  const { modules } = useAuth();
  const list = useServerList(fetchUnits, { defaultSort: "updated", defaultDir: "desc", filterKeys: ["tab", "status", "product_id", "employee_id"], tabKeys: ["tab"], byService: false });
  const seesCustomers = !modules || modules.includes("customers");
  return (
    <Screen code="SR-02" title="Stock" description="Every ONT and router with its MAC and where it is now." actions={<ListExport list={list} spec={{ key: "stock-by-mac", title: "ONTs and routers", columns: [["name", "Item", (u) => u.name], ["make", "Make", (u) => u.make], ["mac", "MAC", (u) => u.mac], ["where", "Where", (u) => whereLabel(u.status)], ["who", "With", (u) => u.customer_name ?? u.staff_name]] }} />}>
      <TabbedList>
        <ListTabs ariaLabel="Stock" value="units" onValueChange={onTab} tabs={TABS()} />
        <ListShell list={list} searchPlaceholder="MAC, serial number, make, customer or staff…" itemLabel="ONTs and routers" empty="No ONT or router here" rowLabel={(u) => u.mac} rowHref={(u) => (seesCustomers && u.customer_id ? `/customers/${u.customer_id}` : u.product_id ? `/inventory/items/${u.product_id}` : null)}
          mainFilter={<NativeSelect aria-label="Where" value={list.filters.status} placeholder="Everywhere" onChange={(v) => list.setFilter("status", v)} options={WHERE.map((s) => ({ value: s, label: `${whereLabel(s)}${list.summary?.counts[s] ? ` (${list.summary.counts[s]})` : ""}` }))} />}
          moreFilters={<><RecordPicker kind="item" value={list.filters.product_id} clearLabel="All items" create={false} aria-label="Item" onChange={(o) => list.setFilter("product_id", o?.value ?? "")} /><RecordPicker kind="staff" value={list.filters.employee_id} clearLabel="All staff" aria-label="Staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} /></>}
          columns={[
            { key: "mac", label: "MAC", sortKey: "mac", render: (u) => <><span className="font-mono text-[0.8rem] font-medium text-foreground">{u.mac || u.serial_no}</span><small className="block text-xs text-muted-foreground">{u.code}</small></> }, { key: "name", label: "Item", sortKey: "name", render: (u) => u.name }, { key: "make", label: "Make", sortKey: "make", render: (u) => u.make || "—" },
            { key: "who", label: "With", render: (u) => u.customer_name ?? u.staff_name ?? (u.status === "in_stock" ? "Store" : "—") }, { key: "updated", label: "Last moved", sortKey: "updated", minor: true, render: (u) => formatDate(u.updated_at) }, { key: "status", label: "Where", sortKey: "status", render: (u) => <StatusBadge value={u.status} label={whereLabel(u.status)} /> },
          ]} />
      </TabbedList>
    </Screen>
  );
}
