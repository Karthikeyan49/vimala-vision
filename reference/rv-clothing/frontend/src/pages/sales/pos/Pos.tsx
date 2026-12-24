import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Ban, ChevronDown, Clock, CloudUpload, Keyboard, Loader2, MessageCircle, Printer, ReceiptText, RefreshCw, Scissors, Store, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { MiniTable } from "@/components/erp/MiniTable";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Screen } from "@/components/erp/Screen";
import { DateRangeInput } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { ListTabs } from "@/components/raymond/ListTabs";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { useAuth } from "@/contexts/AuthContext";
import { useHotkeys } from "@/hooks/useHotkeys";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDateTime, inr } from "@/lib/format";
import { billMessage, PAPERS, paperOf, printReceipt, printServerBill, setPaper, whatsappLink, type Paper, type ServerBillCopy } from "@/lib/pos/receipt";
import { posStore, type PosCatalog, type PosDevice, type PosExchange, type QueuedBill, type RecentBill } from "@/lib/pos/store";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { BillScreen } from "./billing/BillScreen";
import { ServerMark } from "./billing/BillTabs";
import { ReturnDialog } from "./billing/ReturnDialog";
import { ShiftBar } from "./ShiftBar";
import { usePosDevice } from "./usePosDevice";
import { usePosSync } from "./usePosSync";
import { useServer } from "./useServer";

interface ServerBill { id: number; bill_no: string; billed_at: string; net_amount: number; payment_type: string; cash_amount: number; upi_amount: number; advance_amount?: number; card_amount?: number; account_amount?: number; voucher_amount?: number; status: string; sync_status: string; offline: boolean; print_count: number; customer_name: string | null; customer_phone?: string | null; cashier_name: string; item_qty: number }

/** Direct `/sales/bills` route forwards into Today bills while preserving query params. */
export function PosBillsRedirect() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("tab", "bills");
  return <Navigate to={`/sales/pos?${next.toString()}`} replace />;
}

/**
 * SL-02, the counter of a shop or a school stall. This page holds what lives longer than one bill: which counter this is, its
 * saved items and prices, the shift, and the bills waiting to go up. The bill itself is billing/BillScreen.
 *
 * Every bill is made on this counter first (its own number, a local id), printed without the server, and sent. With no internet
 * it waits here and goes up in billing order later. The server takes each bill once (counter + local id).
 */
export default function Pos() {
  const { user } = useAuth();
  const { online, known, check } = useServer();
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab") === "today" ? "bills" : params.get("tab") ?? "sale";
  // Held bills are a pop-up over the bill now; an old link to them opens it.
  const tab = asked === "held" ? "sale" : asked;
  const salesDate = tab === "bills" ? params.get("date") : null;
  const setTab = (t: string) => {
    const p = new URLSearchParams(params);
    if (t === "sale") p.delete("tab"); else p.set("tab", t);
    if (t !== "bills") ["date", "location_ids", "channel"].forEach((key) => p.delete(key));
    setParams(p, { replace: true });
  };
  const { device, catalog, setCatalog, setShift, loading: loadingCatalog, refreshCatalog, choose, sold } = usePosDevice(online);
  const { queue, syncing, flush, queued, dismiss } = usePosSync(device, online, (bills) => { if (!navigator.onLine) sold(bills.flatMap((b) => b.lines)); });
  const [incomingExchange, setIncomingExchange] = useState<PosExchange | null>(null);
  const [, paperChosen] = useState(0);
  const confirmDiscard = useDiscardConfirm();

  // From the other tabs, F10 / Esc go back to the bill (the bill binds its own keys).
  useHotkeys({ F10: () => setTab("sale"), Escape: () => setTab("sale") }, tab !== "sale" && !salesDate);

  if (salesDate) return (
    <Screen code="SL-02" title="Counter bills" description="Bills included in Daily sales." actions={<Button variant="outline" asChild><Link to="/sales/pos">Open the counter</Link></Button>}>
      <BillsTab key={params.toString()} online={online} date={salesDate} locationIds={params.get("location_ids") ?? undefined} channel={params.get("channel") ?? undefined} />
    </Screen>
  );
  if (!device) return <DeviceSetup onReady={choose} />;
  if (!catalog) return (
    <Screen code="SL-02" title="Retail Bill" description="The counter bill." actions={<Button variant="outline" size="sm" onClick={() => choose(null)}>Switch counter</Button>}>
      <p className="rounded-xl border bg-card py-12 text-center text-sm text-muted-foreground">{online ? "Loading items and prices…" : "This counter has no saved item list yet. Connect once to load it, then billing works without the internet."}</p>
    </Screen>
  );

  const waiting = queue.length;
  if (tab === "sale") {
    const item = "min-h-9 gap-2 max-sm:min-h-11";
    return (
      <BillScreen key={device.id} device={device} catalog={catalog} cashier={user?.name ?? "Cashier"} online={online} known={known} waiting={waiting} showHeld={asked === "held"} onHeldShown={() => setTab("sale")} incomingExchange={incomingExchange} onExchangeLoaded={() => setIncomingExchange(null)}
        onCatalog={setCatalog} onQueued={queued} onCheck={check} onShowQueue={() => setTab("queue")}
        menu={(
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="field" className="h-8 bg-card max-sm:min-h-10">More <ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem className={item} onSelect={() => setTab("bills")}><ReceiptText className="h-4 w-4" /> Today's bills</DropdownMenuItem>
              <DropdownMenuItem className={item} onSelect={() => setTab("queue")}><CloudUpload className="h-4 w-4" /> Bills waiting{waiting ? ` (${waiting})` : ""}</DropdownMenuItem>
              <DropdownMenuItem className={item} disabled={!online || loadingCatalog} onSelect={(e) => { e.preventDefault(); void refreshCatalog(device); }}><RefreshCw className={cn("h-4 w-4", loadingCatalog && "animate-spin")} /> Refresh items &amp; prices</DropdownMenuItem>
              <p className="px-2 pb-1 text-xs text-muted-foreground">Saved {formatDateTime(catalog.generated_at)}</p>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Print on</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={paperOf(device)} onValueChange={(v) => { if (setPaper(device, v as Paper)) paperChosen((n) => n + 1); else toast.error("Could not keep this on the counter."); }}>
                {PAPERS.map((p) => <DropdownMenuRadioItem key={p.value} value={p.value} className="min-h-8 max-sm:min-h-11">{p.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem className={item} asChild><Link to="/sales/shifts"><Clock className="h-4 w-4" /> Counter &amp; Cash</Link></DropdownMenuItem>
              <DropdownMenuItem className={item} onSelect={() => window.dispatchEvent(new Event("erp-keyboard-help"))}><Keyboard className="h-4 w-4" /> Keys (F1)</DropdownMenuItem>
              <DropdownMenuItem className={item} disabled={!online || syncing} onSelect={() => confirmDiscard(() => { choose(null); setIncomingExchange(null); })}><Store className="h-4 w-4" /> Switch counter</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )} />
    );
  }
  return (
    <Screen code="SL-02" title={tab === "bills" ? "Counter bills" : "Bills waiting"} description={tab === "bills" ? "What was billed on this counter: print again, send, take back or void." : "Bills made here that the server has not taken yet. They go up by themselves."}
      actions={<>
        <ServerMark online={online} known={known} waiting={waiting} onOpen={() => { check(); setTab("queue"); }} />
        <Button variant="outline" size="sm" disabled={!online || syncing || !waiting} title={!online ? "They go up when the internet is back" : !waiting ? "Nothing is waiting" : undefined} onClick={() => void flush(true)}>{syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudUpload className="h-4 w-4" />} Send now{waiting ? ` (${waiting})` : ""}</Button>
        <Button size="sm" onClick={() => setTab("sale")}><ReceiptText className="h-4 w-4" /> Back to billing</Button>
      </>}>
      <div className="flex flex-wrap items-center gap-3 text-sm"><ShiftBar key={device.id} device={device} catalog={catalog} online={online} enabled={tab === "bills"} onShift={setShift} /><span className="text-xs text-muted-foreground">{device.name} · {device.location_name}</span></div>
      <div>
        <ListTabs ariaLabel="Counter" value={tab} onValueChange={setTab} tabs={[{ value: "sale", label: "Billing" }, { value: "bills", label: "Today's bills" }, { value: "queue", label: "Bills waiting", count: waiting }]} />
        <div data-list-card="" className="rounded-xl border bg-card p-4 shadow-sm">
          {tab === "bills" ? <BillsTab device={device} catalog={catalog} online={online} onExchange={(exchange) => { setIncomingExchange(exchange); setTab("sale"); }} />
            : <QueueTab catalog={catalog} device={device} queue={queue} syncing={syncing} online={online} onRetry={(localId) => void flush(true, localId)} onDismiss={dismiss} />}
        </div>
      </div>
    </Screen>
  );
}

function DeviceSetup({ onReady }: { onReady: (d: PosDevice) => void }) {
  const [devices, setDevices] = useState<PosDevice[] | null>(null);
  const [code, setCode] = useState("");
  useEffect(() => { api.get<PosDevice[]>("/pos/devices").then((r) => setDevices(r.data ?? [])).catch((e) => { toast.error(errorMessage(e)); setDevices([]); }); }, []);
  const register = async (c: string) => {
    try { const r = await api.post<PosDevice>("/pos/register", { device_code: c }); toast.success(r.message ?? "Registered"); onReady(r.data); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <Screen code="SL-02" title="Retail Bill" description="Set this computer up as a counter before the first bill.">
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border bg-card p-6 shadow-sm">
        <h2 className="text-lg font-semibold">Which counter is this?</h2>
        <p className="text-sm text-muted-foreground">Each counter has its own bill numbers. New counters are added in Settings.</p>
        {devices === null ? <p className="text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> Loading…</p> : devices.length === 0 ? <p className="text-sm text-amber-700">No counter is set up for your shops yet.</p> : (
          <div className="space-y-2">{devices.map((d) => (
            <button key={d.id} type="button" onClick={() => register(d.device_code)} className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-input bg-card px-4 py-3 text-left transition-colors hover:border-primary/50 hover:bg-muted/40">
              <span><span className="block font-medium">{d.name}</span><span className="text-xs text-muted-foreground">{d.location_name} · bills {d.receipt_prefix}-…</span></span><Store className="h-5 w-5 text-primary" />
            </button>
          ))}</div>
        )}
        <div className="flex gap-2"><Input className="max-w-xs" placeholder="…or type the counter code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /><Button disabled={!code} onClick={() => register(code)}>Use</Button></div>
      </div>
    </Screen>
  );
}

function BillsTab({ device, catalog, online, onExchange, date = "", locationIds, channel }: {
  device?: PosDevice; catalog?: PosCatalog; online: boolean; onExchange?: (exchange: PosExchange) => void;
  date?: string; locationIds?: string; channel?: string;
}) {
  const { can } = useAuth();
  const [rows, setRows] = useState<ServerBill[]>([]);
  const [totals, setTotals] = useState<{ bills: number; total: number; cash: number; upi: number; card?: number; on_account?: number; voucher?: number } | null>(null);
  const [ret, setRet] = useState<string | null>(null);
  const [voidBill, setVoidBill] = useState<ServerBill | null>(null);
  const [nonce, setNonce] = useState(0);
  const [search, setSearch] = useState("");
  const [range, setRange] = useState({ from: date, to: date });
  const historical = Boolean(search.trim() || range.from || range.to);
  const recent = device ? posStore.recent(device.id) : [];
  useEffect(() => {
    if (!online) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api.get<ServerBill[]>("/pos/bills", {
        for_return: 1,
        tab: date ? "sales" : historical ? "all" : "today",
        device_id: historical ? undefined : device?.id,
        location_id: historical ? device?.location_id : undefined,
        ...(date ? { location_ids: locationIds, channel } : {}),
        per_page: 200,
        search,
        ...range,
      })
        .then((r) => { if (active) { setRows(r.data ?? []); setTotals((r as unknown as { summary?: { totals: typeof totals } }).summary?.totals ?? null); } })
        .catch((e) => { if (active) { setRows([]); setTotals(null); toast.error(errorMessage(e)); } });
    }, search ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [online, device?.id, device?.location_id, nonce, historical, search, range, date, locationIds, channel]);
  /** Make the dhobi marking jobs for a bill that was sold without them (the server skips lines that already have one). */
  const queueMarking = async (billId: number) => {
    try {
      const r = await api.post(`/stitch-jobs/from-bill/${billId}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? "Marking queued");
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const reprint = async (b: ServerBill) => {
    const local = recent.find((r) => r.server_id === b.id || r.bill.bill_no === b.bill_no);
    if (!device || !catalog) return;
    try {
      const paper = paperOf(device);
      if (!await (local ? printReceipt(local.bill, catalog.business, device.location_name, paper, true) : printServerBill((await api.get<ServerBillCopy>(`/pos/bills/${b.id}`)).data, catalog.business.logo, paper))) toast.error("This browser could not print.");
    } catch (e) { toast.error(errorMessage(e)); return; }
    try { await api.post(`/pos/bills/${b.id}/printed`, {}); setNonce((n) => n + 1); } catch { /* the count is a courtesy */ }
  };
  return (
    <div className="space-y-3">
      {online && <div className="flex flex-wrap items-end gap-3">
        <Field label="Find past bills"><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Receipt, customer or phone" /></Field>
        <DateRangeInput from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
      </div>}
      {totals && !historical && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[["Bills", totals.bills], ["Total", inr(totals.total)], ["Cash", inr(totals.cash)], ["UPI", inr(totals.upi)], ["Card", inr(totals.card ?? 0)], ["On account", inr(totals.on_account ?? 0)], ["Voucher", inr(totals.voucher ?? 0)]].map(([l, v]) => <div key={String(l)} className="rounded-lg border bg-card px-3 py-2"><p className="text-xs text-muted-foreground">{l}</p><p className="text-lg font-semibold">{v}</p></div>)}</div>}
      {!online && <p className="text-sm text-amber-700">{date ? "Go online to view these bills." : "No internet. These are the bills made on this counter."}</p>}
      {online ? <MiniTable rows={rows} defaultSort={null} defaultDir="desc" empty={historical ? "No matching bills" : "No bills today"} columns={[
        { label: "Receipt", sortKey: "bill_no", sortValue: (b) => b.bill_no, render: (b) => <span className="font-medium">{b.bill_no}{b.offline && <span className="ml-1 text-[10px] text-amber-700">offline</span>}</span> }, { label: "Time", sortKey: "billed_at", sortValue: (b) => b.billed_at, render: (b) => formatDateTime(b.billed_at) },
        { label: "Customer", render: (b) => b.customer_name ?? "—" }, { label: "Items", align: "right", sortKey: "item_qty", sortValue: (b) => b.item_qty, render: (b) => b.item_qty }, { label: "Paid by", render: (b) => <StatusBadge value={b.payment_type} /> },
        { label: "Total", align: "right", sortKey: "net_amount", sortValue: (b) => b.net_amount, render: (b) => <strong>{inr(b.net_amount)}</strong> }, { label: "Status", render: (b) => <span className="flex flex-col gap-0.5"><StatusBadge value={b.status} />{b.sync_status !== "accepted" && <StatusBadge value={b.sync_status} />}</span> },
        { label: "", render: (b) => {
          if (!catalog || !device) return <Link className="text-primary hover:underline" to={`/print/pos-bills/${b.id}`}>Open bill</Link>;
          const wa = whatsappLink(b.customer_phone, billMessage({ bill_no: b.bill_no, net: b.net_amount, advance: b.advance_amount, name: b.customer_name }, catalog.business.name));
          const canReturn = can("pos.return") && !["returned", "void"].includes(b.status);
          const canQueueMarking = can(["pos.use", "sales.manage"]) && !["void"].includes(b.status);
          const canVoid = can("pos.void") && !["returned", "void", "part_returned"].includes(b.status);
          return (
            <span className="flex items-center justify-end gap-1">
              <Button size="sm" variant="outline" onClick={() => reprint(b)} aria-label={`Reprint ${b.bill_no}`} title="Reprint"><Printer className="h-4 w-4" /></Button>
              {(wa || canReturn || canQueueMarking || canVoid) && (
                <RowActionsMenu ariaLabel={`More for ${b.bill_no}`}>
                  {wa && <DropdownMenuItem asChild><a href={wa} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> Send on WhatsApp</a></DropdownMenuItem>}
                  {canReturn && <DropdownMenuItem onSelect={() => setRet(b.bill_no)}><Undo2 className="h-4 w-4" /> Return / exchange</DropdownMenuItem>}
                  {canQueueMarking && <DropdownMenuItem onSelect={() => void queueMarking(b.id)}><Scissors className="h-4 w-4" /> Queue dhobi marking</DropdownMenuItem>}
                  {canVoid && <DropdownMenuItem className="text-destructive" onSelect={() => setVoidBill(b)}><Ban className="h-4 w-4" /> Void — a wrong bill</DropdownMenuItem>}
                </RowActionsMenu>
              )}
            </span>
          );
        } },
      ]} /> : device && catalog && <MiniTable rows={recent} empty="No bills on this device yet" columns={[
        { label: "Receipt", render: (r: RecentBill) => r.bill.bill_no }, { label: "Time", render: (r) => r.bill.billed_at }, { label: "Total", align: "right", render: (r) => inr(r.bill.net) },
        { label: "Server", render: (r) => <StatusBadge value={r.sync === "queued" ? "pending" : r.sync} label={r.sync === "queued" ? "Waiting" : undefined} /> },
        { label: "", render: (r) => <Button size="sm" variant="outline" aria-label={`Reprint ${r.bill.bill_no}`} title="Reprint receipt" onClick={() => void printReceipt(r.bill, catalog.business, device.location_name, paperOf(device), true)}><Printer className="h-4 w-4" /></Button> },
      ]} />}
      {ret && device && onExchange && <ReturnDialog device={device} billNo={ret} onClose={() => setRet(null)} onDone={() => setNonce((n) => n + 1)} onExchange={(x) => { if (x) onExchange(x); }} />}
      {voidBill && <ReasonDialog title={`Void ${voidBill.bill_no} (${inr(voidBill.net_amount)})`} submit="Void bill" description="For a bill made by mistake, before the shift is closed. The stock goes back, any advance, voucher or exchange used on it is restored and its invoice is cancelled. The bill stays on record as void."
        onClose={() => setVoidBill(null)} onSubmit={async (reason, idempotencyKey) => { const r = await api.post(`/pos/bills/${voidBill.id}/void`, { reason }, { idempotencyKey }); setNonce((n) => n + 1); return r; }} />}
    </div>
  );
}

function QueueTab({ catalog, device, queue, syncing, online, onRetry, onDismiss }: { catalog: PosCatalog; device: PosDevice; queue: QueuedBill[]; syncing: boolean; online: boolean; onRetry: (localId: string) => void; onDismiss: (localId: string) => void }) {
  const [inspected, setInspected] = useState<string | null>(null);
  const entry = queue.find((q) => q.bill.local_id === inspected);
  const dismiss = async (q: QueuedBill) => {
    const ok = await confirmAction({
      title: `Dismiss refused bill ${q.bill.bill_no}?`,
      body: "It is taken off this list and is not sent again. The receipt stays among the counter's last bills.",
      confirmLabel: "Dismiss",
      destructive: true,
      safePrimary: true,
    });
    if (ok) onDismiss(q.bill.local_id);
  };
  return (
    <div className="space-y-3">
      {queue.some((q) => q.status === "rejected") && <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"><AlertTriangle className="h-4 w-4" /> Some bills were refused. They are kept here. Show them to the manager and try again after the cause is fixed.</p>}
      <MiniTable rows={queue} empty="Nothing is waiting. The server has every bill of this counter." columns={[
        { label: "Receipt", render: (q) => q.bill.bill_no }, { label: "Time", render: (q) => q.bill.billed_at }, { label: "Items", render: (q) => q.bill.lines.length },
        { label: "Total", align: "right", render: (q) => inr(q.bill.net) }, { label: "Paid by", render: (q) => <StatusBadge value={q.bill.payment_type} /> },
        { label: "State", render: (q) => <span><StatusBadge value={q.status === "pending" ? "pending" : "failed"} label={q.status === "pending" ? "Waiting" : "Refused"} />{q.message && <span className="block text-[11px] text-red-600">{q.message}</span>}</span> },
        { label: "", render: (q) => <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setInspected(q.bill.local_id)}>Inspect</Button><Button size="sm" variant="outline" disabled={syncing || !online} onClick={() => onRetry(q.bill.local_id)}>Retry</Button>{q.status === "rejected" && <Button size="sm" variant="destructiveOutline" onClick={() => void dismiss(q)}>Dismiss</Button>}</div> },
      ]} />
      {entry && <Dialog open onOpenChange={(open) => { if (!open) setInspected(null); }}><DialogContent className="max-h-[92vh] max-w-3xl space-y-3 overflow-y-auto">
        <DialogHeader><DialogTitle>{entry.bill.bill_no}</DialogTitle>{entry.message && <DialogDescription>{entry.message}</DialogDescription>}</DialogHeader>
        <p className="text-sm">{formatDateTime(entry.bill.billed_at)} · {entry.bill.customer_name || "Walk-in"} · {inr(entry.bill.net)} · {entry.tries} attempts</p>
        {Object.entries(entry.errors ?? {}).map(([field, message]) => <p key={field} className="text-sm text-destructive">{field} · {Array.isArray(message) ? message.join(", ") : message}</p>)}
        <MiniTable rows={entry.bill.lines} empty="No items" columns={[{ label: "Item", render: (line) => line.label }, { label: "Quantity", render: (line) => qty(line.qty, line.uom) }, { label: "Rate", render: (line) => inr(line.rate) }]} />
        <p className="text-sm">{[["Cash", entry.bill.cash_amount], ["UPI", entry.bill.upi_amount], ["Card", entry.bill.card_amount], ["On account", entry.bill.account_amount], ["Voucher", entry.bill.voucher_amount], ["Advance", entry.bill.advance_amount], ["Exchange", entry.bill.exchange_credit]].filter(([, amount]) => Number(amount) > 0).map(([label, amount]) => `${label} ${inr(Number(amount))}`).join(" · ")}</p>
        {entry.bill.offline && <Button variant="outline" onClick={() => void printReceipt(entry.bill, catalog.business, device.location_name, paperOf(device), true)}><Printer className="h-4 w-4" /> Reprint receipt</Button>}
        <div className="flex justify-end"><Button variant="outline" onClick={() => setInspected(null)}>Close</Button></div>
      </DialogContent></Dialog>}
    </div>
  );
}
