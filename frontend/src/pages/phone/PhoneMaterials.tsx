import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Package, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { BigButton, Block, Empty, Fab, Loading, Pill, Row, TopBar } from "@/components/mobile/Mobile";
import { NumberStepper } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatQty } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { usePhoneData, type MyItems } from "./phoneData";

/** What the store gave me, what I have to bring back, and what I asked for. */
export default function PhoneMaterials() {
  const { data: d, loading, error } = usePhoneData<MyItems>("/admin/tech/materials");
  return (
    <>
      <TopBar title="Materials" />
      {loading ? <Loading /> : !d ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-4">
          {d.returns.length > 0 && <Block title="Bring back to the store"><div className="divide-y">{d.returns.map((r) => <Row key={r.id} title={r.item_name} meta={formatDate(r.created_at)} sub={[r.mac, r.customer_name].filter(Boolean).join(" · ")} end={<Pill tone="warning">{statusLabel(r.reason)}</Pill>} />)}</div></Block>}
          <Block title="With me">{d.held.length ? <div className="divide-y">{d.held.map((h) => <Row key={h.machine_id ?? `p${h.product_id}`} title={h.name} meta={h.machine_id ? undefined : `${formatQty(h.qty)} ${h.unit}`} sub={h.machine_id ? [h.make, h.mac].filter(Boolean).join(" ") : undefined} />)}</div> : <Empty icon={Package} text="No items in your name" />}</Block>
          {d.asked.length > 0 && <Block title="Asked from the store"><div className="divide-y">{d.asked.map((a) => <Row key={a.id} title={a.items} meta={formatDate(a.created_at)} sub={a.indent_no} end={<Pill>Waiting</Pill>} />)}</div></Block>}
        </div>
      )}
      <Fab to="/tech/materials/ask" icon={Plus} label="Ask for items" />
    </>
  );
}

export interface Extra { id: number; name: string; unit: string; qty: string }

/** Picks items from the store's list: names only, no prices and no stock. */
export function PhoneItems({ value, onChange, counted, label = "Add item" }: { value: Extra[]; onChange: (v: Extra[]) => void; counted?: boolean; label?: string }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(""); const [found, setFound] = useState<{ id: number; name: string; unit: string }[]>([]);
  useEffect(() => { if (!open) return; let live = true; const t = setTimeout(() => { api.get<typeof found>("/admin/tech/items", { search: q, counted: counted ? 1 : undefined }).then((r) => { if (live) setFound(r.data); }).catch(() => undefined); }, 200); return () => { live = false; clearTimeout(t); }; }, [open, q, counted]);
  return (
    <div className="space-y-2">
      {value.map((v, i) => (
        <div key={v.id} className="flex items-center gap-2 rounded-xl border p-2 pl-3"><span className="min-w-0 flex-1 text-sm font-medium">{v.name}</span><NumberStepper className="w-32" aria-label={`Quantity of ${v.name}`} value={v.qty} onChange={(qty) => onChange(value.map((x, j) => (j === i ? { ...x, qty } : x)))} uom={v.unit} allowDecimal={/met|km|kg/i.test(v.unit)} min={0} />
          <button type="button" aria-label={`Remove ${v.name}`} onClick={() => onChange(value.filter((_, j) => j !== i))} className="grid h-11 w-9 place-items-center text-muted-foreground"><X className="h-5 w-5" /></button></div>))}
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed font-semibold text-primary"><Plus className="h-5 w-5" /> {label}</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm" aria-describedby={undefined}><DialogTitle>Choose an item</DialogTitle>
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" /><Input autoFocus aria-label="Search items" className="h-12 pl-10 text-base" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Item name…" /></div>
          <ul className="max-h-[50dvh] divide-y overflow-y-auto">{found.map((f) => <li key={f.id}><button type="button" onClick={() => { if (!value.some((v) => v.id === f.id)) onChange([...value, { ...f, qty: "1" }]); setOpen(false); setQ(""); }} className="min-h-12 w-full px-2 text-left text-base active:bg-muted">{f.name}</button></li>)}{!found.length && <li className="py-4 text-center text-sm text-muted-foreground">No item with that name</li>}</ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function PhoneAsk() {
  const navigate = useNavigate(); const [params] = useSearchParams(); const ticket = Number(params.get("ticket")) || null;
  const [items, setItems] = useState<Extra[]>([]); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const back = ticket ? `/tech/tickets/${ticket}` : "/tech/materials";
  const send = async () => { setBusy(true); try { const r = await api.post("/admin/tech/items/ask", { ticket_id: ticket, note, items: items.map((x) => ({ product_id: x.id, qty: Number(x.qty) || 0 })) }); toast.success(r.message); navigate(back, { replace: true }); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  return (
    <>
      <TopBar title="Ask for items" back={back} />
      <div className="space-y-4"><PhoneItems value={items} onChange={setItems} /><Field label="Note"><Input className="h-12" value={note} onChange={(e) => setNote(e.target.value)} /></Field><BigButton busy={busy} disabled={!items.length} title={items.length ? undefined : "Add an item first"} onClick={() => void send()}>Ask the store</BigButton></div>
    </>
  );
}
