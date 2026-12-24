import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AlertTriangle, LayoutGrid, Package, RotateCcw, Sheet, Ticket, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { Button } from "@/components/ui/button";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useAuth } from "@/contexts/AuthContext";
import { useHotkeys, type HotkeyMap } from "@/hooks/useHotkeys";
import { useIsMobile } from "@/hooks/use-mobile";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { formatQty, inr } from "@/lib/format";
import { billMoney, checkBill, checkItems, type BillProblem } from "@/lib/pos/bill";
import { fromHeld, isBlank, toHeld, type DraftPay, type PosDraft } from "@/lib/pos/draft";
import { findItems, itemIndex, sizesOf, type Hit } from "@/lib/pos/find";
import {
  addItem, addSet, bumpRow, cartRows, changeSet, changeVariant, lineCap, listRate, pctOf, removeRow, setLineDiscount, setLinePrice, setQty,
  type AddOptions, type CartEdit, type CartView,
} from "@/lib/pos/priceCart";
import { paperOf, printReceipt, type Paper } from "@/lib/pos/receipt";
import { parseScan, readScan, wholeQty, type ScanAction } from "@/lib/pos/scan";
import { posStore, type BillLine, type LocalBill, type PosBundle, type PosCatalog, type PosDevice, type PosExchange, type PosItem, type PosStudent, type QueuedBill } from "@/lib/pos/store";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { HostelBookingDialog, type StudentHit } from "../../HostelBookingDialog";
import { ManualPicker, type ManualHit } from "../ManualPicker";
import { AdvanceDialog, ChildDialog, CustomerDialog, DiscountDialog, HelpDialog, MetresDialog, QuickItemsDialog, SalespersonDialog, SizePickDialog } from "../PosDialogs";
import { ShiftBar } from "../ShiftBar";
import { AccountDialog, PriceDialog, VoucherDialog } from "../TenderDialogs";
import { useCheckout, useExchangeCredit } from "../useCheckout";
import { useDrafts } from "../useDrafts";
import { arrowBetween, arrowOut } from "./arrows";
import { BillCards, ENTRY_ID, EntryBox } from "./BillCards";
import { BillGrid, cellId, COLS, goTo, type Col, type Typing } from "./BillGrid";
import { BillTabs, ServerMark } from "./BillTabs";
import { CUSTOMER_ID, CustomerPanel, GSTIN_ID } from "./CustomerPanel";
import { HeldDialog } from "./HeldDialog";
import { ItemLine } from "./ItemLine";
import { KeyBar, PhoneBar, type BarKey } from "./KeyBar";
import { PayDialog } from "./PayDialog";
import { PickList } from "./PickList";
import { ReturnDialog } from "./ReturnDialog";
import { billRows, type BillRow } from "./rows";
import { SavedDialog } from "./SavedDialog";
import { SizeList } from "./SizeList";
import { DISCOUNT_ID, REASON_ID, TotalsPanel } from "./TotalsPanel";

// Needs the server anyway, so it is the one part that is not kept for offline use.
const BringStock = lazy(() => import("./BringStock"));

type Box = { is: "help" | "held" | "quick" | "customer" | "advance" | "return" | "voucher" | "later" | "pay" } | { is: "discount" | "price"; row: number; start?: { mode: "amount" | "pct"; value: string } } | { is: "sales" | "child" | "size"; row: number }
  | { is: "sizes"; items: PosItem[]; qty: number } | { is: "metres"; item: PosItem; lot: string | null } | { is: "bring"; item: { id: number; label: string; uom: string }; qty: number };
interface Saved { bill: LocalBill; queued: boolean; review?: string; change: number; printed: boolean }

const SALES_KEY = (d: number) => `rv_pos_salesperson_${d}`;
const MODE_KEY = (d: number) => `rv_pos_mode_${d}`;
const readSales = (id: number): number | null => Number(sessionStorage.getItem(SALES_KEY(id))) || null;
const readTiles = (id: number): boolean => { try { return localStorage.getItem(MODE_KEY(id)) === "manual"; } catch { return false; } };
/** The boxes Enter visits on a line, in order; a size is asked for only when there is a choice. */
const ORDER: Col[] = ["sku", "name", "size", "qty", "dp"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const asNumber = (text: string) => Number(text.replace(/[,\s₹%]/g, ""));
/** A pop-up of the page around the counter (search, modules, camera) has the keyboard. */
const boxOpen = () => !!document.querySelector('[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"],[role="menu"][data-state="open"]');

/**
 * SL-02, the counter bill: a sheet to type or scan into, the customer, the totals, the keys. It only shows and asks. The bill is
 * a PosDraft kept by useDrafts, changed and priced by lib/pos/priceCart, checked by lib/pos/bill and sent by useCheckout, so it
 * works the same with the internet off.
 */
export function BillScreen({ device, catalog, cashier, online, known = true, waiting = 0, menu, showHeld = false, onHeldShown, incomingExchange, onExchangeLoaded, onCatalog, onQueued, onCheck, onShowQueue }: {
  device: PosDevice; catalog: PosCatalog; cashier: string; online: boolean; known?: boolean; waiting?: number;
  /** The "More" menu of the page. */
  menu?: ReactNode; showHeld?: boolean; onHeldShown?: () => void; incomingExchange?: PosExchange | null; onExchangeLoaded?: () => void;
  onCatalog: (c: PosCatalog) => void; onQueued: (q: QueuedBill[]) => void; onCheck?: () => void; onShowQueue?: () => void;
}) {
  const { can } = useAuth();
  const bills = useDrafts(device, catalog, readSales(device.id));
  const { draft: d, current, view } = bills;
  const { policy } = catalog;
  const [shift, setShift] = useState<PosCatalog["shift"]>(() => posStore.shift(device.id) ?? catalog.shift ?? null);
  const narrow = useIsMobile();
  const [tiles, setTilesState] = useState(() => readTiles(device.id));
  /** A phone, or tiles to tap: the bill is a list of cards and the keyboard never jumps up by itself. */
  const cards = narrow || tiles;
  const cardsNow = useRef(cards);
  cardsNow.current = cards;

  const [typing, setTyping] = useState<Typing | null>(null);
  const [at, setAt] = useState(0);
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  /** The line spoken about under the sheet: where the keyboard is, or the last one added while it waits on the empty line. */
  const [chosen, setChosen] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [payBox, setPayBox] = useState<"account" | "voucher" | "return" | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [count, setCount] = useState(0);
  const recount = () => setCount((n) => n + 1);
  /** A figure typed in a box was not taken: the payment waits for it. */
  const refused = useRef(false);
  const camera = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => billRows(d, view), [d, view]);
  const index = useMemo(() => itemIndex(view), [view]);
  const money = useMemo(() => billMoney(d), [d]);
  const here = Math.min(chosen, rows.length - 1);
  const row = rows[here] as BillRow | undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const last = useMemo(() => posStore.recent(device.id).find((r) => r.sync !== "rejected") ?? null, [device.id, count, waiting]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nextNo = useMemo(() => posStore.peekBillNo(device), [device, count, waiting]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const held = useMemo(() => posStore.held(device.id), [device.id, count, box]);
  const network = online && navigator.onLine;
  const salespeople = catalog.salespeople ?? [];

  useUnsavedChanges(bills.unsaved, "pos-live-sale", undefined, { title: "Leave this bill?", body: "Your last changes could not be saved on this counter." });
  useEffect(() => { if (bills.unsaved) toast.error("Could not save changes on this counter. Keep this page open."); }, [bills.unsaved]);

  // ── The keyboard ──
  /** Moves of the keyboard wait until the screen has caught up; the newest one counts. */
  const move = useRef(0);
  const later = (fn: () => void, ms = 0) => { window.clearTimeout(move.current); move.current = window.setTimeout(fn, ms); };
  useEffect(() => () => window.clearTimeout(move.current), []);
  /** To the empty line, unless it is there: selecting again could swallow the first letters of a quick scan. */
  const toEntry = (ms = 0) => later(() => {
    if (cardsNow.current || boxOpen()) return;
    const id = cellId(cartRows(current().lines).length, "name");
    if (document.activeElement?.id !== id) goTo(cartRows(current().lines).length, "name");
  }, ms);
  // No box has the keyboard (a pop-up closed, a button or an empty spot was pressed): a scan goes to the empty line all the same, first letter and all.
  useEffect(() => {
    const stray = (e: globalThis.KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || boxOpen()) return;
      if (e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable=true]")) return;
      if (!cardsNow.current) { goTo(cartRows(current().lines).length, "name"); return; }
      const box = document.getElementById(ENTRY_ID) as HTMLInputElement | null;
      box?.focus(); box?.select();
    };
    window.addEventListener("keydown", stray);
    return () => window.removeEventListener("keydown", stray);
  }, [current]);
  const toCell = (r: number, col: Col) => later(() => { if (!cardsNow.current && !goTo(r, col)) goTo(r, "name"); });
  const focus = (id: string, ms = 0) => later(() => { const el = document.getElementById(id) as HTMLInputElement | null; el?.focus(); el?.select?.(); el?.scrollIntoView({ block: "nearest" }); }, ms);
  /** A closing pop-up first gives the keyboard back to where it was; what comes next waits for that. */
  const AFTER = 40;
  const close = () => { setBox(null); toEntry(AFTER); };
  useEffect(() => { toEntry(); }, [d.id, cards]); // eslint-disable-line react-hooks/exhaustive-deps
  const setTiles = (on: boolean) => {
    setTilesState(on); setTyping(null);
    try { localStorage.setItem(MODE_KEY(device.id), on ? "manual" : "scanner"); } catch { /* chosen again next time */ }
  };

  // ── Changing the bill ──
  /** A bill on its way to the server may not change: the server would answer for the old one. */
  const locked = () => {
    const { status, frozen } = current();
    if (status === "open") return false;
    if (status === "approval") toast.info("Stop waiting for approval before changing this bill.", { id: "pos-approval" });
    else toast.info(frozen ? "This bill was sent already. Save it again before you change anything." : "This bill is being saved.", { id: "pos-sending" });
    return true;
  };
  const edit = (fn: (x: PosDraft) => PosDraft) => { if (!locked()) bills.edit(fn); };
  const patch = (p: Partial<Pick<PosDraft, "salesId" | "useAdvance" | "exchange" | "offersOk" | "customerGstin">>) => bills.pay({}, p);
  /** Carry out a change of the items: say why it was refused, or warn and choose its line. */
  const apply = (change: (x: PosDraft, v: CartView) => CartEdit): CartEdit | null => {
    if (locked()) return null;
    const r = bills.apply(change);
    if (r.error) { toast.error(r.error); return null; }
    r.warnings.forEach((w) => toast.warning(w, { id: w }));
    if (r.row !== undefined) setChosen(r.row);
    return r;
  };
  const added = () => { setTyping(null); setPendingQty(null); };
  /** `stay`: a scan goes on to the next scan; an item taken from the list goes on to its quantity. */
  const add = (item: PosItem, n: number, options?: AddOptions, stay = true) => {
    const r = apply((x, v) => addItem(x, v, item, n, { online, device }, options));
    if (!r) return;
    added();
    if (stay) toEntry(); else toCell(r.row ?? 0, "qty");
  };
  const addBundle = (b: PosBundle, n: number) => { if (apply((x, v) => addSet(x, v, b, n, { online, device }))) { added(); toEntry(); } };

  // ── Finding ──
  const hitsFor = (text: string) => findItems(index, parseScan(text).text);
  const hits = useMemo(() => (typing && typing.col !== "size" ? findItems(index, parseScan(typing.text).text) : []), [typing, index]);
  const sizeRow = typing?.col === "size" ? rows[typing.row] : undefined;
  const sizes = useMemo(() => {
    if (!sizeRow?.item) return [];
    const all = sizesOf(view, sizeRow.item), want = typing!.text.trim().toLowerCase();
    return want ? all.filter((i) => [i.size, i.tier, i.colour].some((x) => x?.toLowerCase().startsWith(want))) : all;
  }, [sizeRow, view, typing]);
  const listed = !!typing && typing.col !== "size" && !tiles && parseScan(typing.text).text.length >= 2 && (hits.length > 0 || !/\d{4}/.test(typing.text));

  /** Take a match: a new line, or another item in the place of line `r`. */
  const take = (h: Hit, text: string, r: number | null) => {
    const n = parseScan(text).qty ?? pendingQty;
    const at = r === null ? undefined : rows[r];
    if (at?.line && h.kind === "item") {
      const line = at.row.kind === "line" ? at.row.index : 0;
      if (h.item.uom !== "m" || at.uom === "m") { const done = apply((x, v) => changeVariant(x, v, line, h.item)); if (done) { added(); toCell(done.row ?? r!, "qty"); } return; }
    }
    if (h.kind === "set") { addBundle(h.bundle, Math.max(1, Math.round(n ?? 1))); return; }
    if (h.item.uom === "m" && !n) { setTyping(null); setBox({ is: "metres", item: h.item, lot: null }); return; }
    add(h.item, wholeQty(h.item, n ?? 1), undefined, n !== null);
  };
  /** A typed or scanned code. `code` comes from the camera, while the box may still hold "3*" for it. */
  const submit = (text: string, code?: string): void | Promise<void> => {
    const list = code === undefined ? hitsFor(text) : [];
    const hit = list[typing?.text.trim() === text.trim() ? at : 0] ?? list[0];
    const a = readScan(text, { view, lines: current().lines, device, network, pendingQty, hasMatch: !!hit }, code);
    if (!(a instanceof Promise)) { onScanned(a, text, hit); return; }
    // The server is asked: the box is free for the next scan meanwhile.
    added();
    return a.then((x) => onScanned(x, text, hit, code ?? text));
  };
  const onScanned = (a: ScanAction, text: string, hit?: Hit, asked?: string) => {
    switch (a.do) {
      case "quantity": setPendingQty(a.qty); setTyping(null); break;
      case "add": add(a.item, a.qty); break;
      case "piece": if (a.note) toast.info(a.note); add(a.item, 1, { pieceCode: a.code, pieceRate: a.rate }); break;
      case "set": addBundle(a.bundle, a.qty); break;
      case "metres": added(); setBox({ is: "metres", item: a.item, lot: a.lot }); break;
      case "match": if (hit) take(hit, text, null); break;
      case "refuse": {
        const gone = a.prune?.toUpperCase();
        if (gone && catalog.piece_barcodes?.some((p) => p.code.toUpperCase() === gone)) {
          const next = { ...catalog, piece_barcodes: catalog.piece_barcodes.filter((p) => p.code.toUpperCase() !== gone) };
          if (!posStore.setCatalog(device.id, next)) toast.warning("Could not update the saved item list.");
          onCatalog(next);
        }
        toast.error(a.message, asked ? { description: asked } : undefined);
        if (a.clear) setTyping(null);
        else if (!asked) (document.activeElement as HTMLInputElement | null)?.select?.();   // the next scan writes over it
      }
    }
  };
  /** A code scanned while the keyboard was in another box: the item is added and the keyboard goes back to the empty line. */
  const onCode = (code: string) => { void submit(code); toEntry(); };
  const knownCode = (text: string) => !!text && (catalog.items.some((i) => i.barcode === text) || !!catalog.alt_barcodes?.some((a) => a.barcode === text) || !!catalog.rolls?.some((r) => r.barcode === text) || !!catalog.bundles?.some((b) => b.barcode === text)
    || !!catalog.piece_barcodes?.some((p) => p.code.toUpperCase() === text.toUpperCase()));

  // ── The sheet ──
  const canOff = (x: BillRow) => x.row.kind === "line" && !x.locked && d.status === "open" && (policy.can_discount || lineCap(d, view, x.row.index) > 0);
  const openSize = (r: number) => {
    const x = rows[r];
    if (!x) { toast.info("Choose a line first"); return; }
    if (x.set) { const first = document.querySelector<HTMLSelectElement>("[data-set-size]"); if (first) first.focus(); else toast.info("This set comes in one size"); return; }
    if (x.sizes < 2 || !x.item) { toast.info(x.single ? "A marked piece has its own size" : "It comes in one size"); return; }
    if (locked()) return;
    if (cards) { setBox({ is: "size", row: r }); return; }
    goTo(r, "size");
    setTyping({ row: r, col: "size", text: "" });
    setAt(Math.max(0, sizesOf(view, x.item).findIndex((i) => i.id === x.item!.id)));
  };
  const pickSize = (r: number, item: PosItem) => {
    const x = rows[r];
    if (x?.row.kind !== "line") return;
    const { index: line } = x.row, done = apply((dr, v) => changeVariant(dr, v, line, item));
    setTyping(null); setBox(null);
    if (done && !cards) toCell(done.row ?? r, "qty");
  };
  const remove = (r: number) => {
    const x = rows[r];
    if (!x || !apply((dr, v) => removeRow(dr, v, x.row))) return;
    setChosen(Math.max(0, r - 1)); toCell(Math.min(r, rows.length - 1), "name");
  };
  const bump = (r: number, dir: 1 | -1) => { const x = rows[r]; if (x) apply((dr, v) => bumpRow(dr, v, x.row, dir)); };
  /** What was typed over a figure. False puts the old one back, and holds the payment. */
  const commit = (r: number, col: Col, text: string): boolean => {
    const x = rows[r], n = asNumber(text);
    const no = (why?: string) => { if (why) toast.error(why); refused.current = true; return false; };
    if (!x) return true;
    if (!Number.isFinite(n) || n < 0) return no("Type a number");
    if (col === "qty") return !!apply((dr, v) => setQty(dr, v, x.row, n)) || no();
    if (x.row.kind !== "line" || !x.line) return true;
    const { index: line } = x.row;
    if (col === "rate") {
      if (!text || Math.abs(n - x.rate) < 0.005) return true;
      if (Math.abs(n - listRate(d, view, line)) < 0.005) return !!apply((dr, v) => setLinePrice(dr, v, line, n, null)) || no();
      if (!locked()) setBox({ is: "price", row: r, start: { mode: "amount", value: String(n) } });
      return no();
    }
    const gross = r2(x.line.qty * x.line.rate), amount = r2(col === "dp" ? pctOf(gross, n) : n), cap = lineCap(d, view, line);
    if (amount > gross + 0.004) return no("The discount is more than the line");
    if (!(policy.can_discount && online) && amount > pctOf(gross, cap) + 0.004) return no(`Up to ${formatQty(cap)}% on this line. More needs a supervisor.`);
    const why = x.line.discount_reason ?? "";
    if (amount && !why) { if (!locked()) setBox({ is: "discount", row: r, start: { mode: col === "dp" ? "pct" : "amount", value: String(n) } }); return no(); }
    return !!apply((dr, v) => setLineDiscount(dr, v, line, amount, col === "dp" && n > 0 ? r2(n) : null, amount ? why : "")) || no();
  };
  const step = (r: number, col: Col, back = false) => {
    const x = rows[r];
    const skip = (c: Col) => (c === "size" && (x?.sizes ?? 0) < 2) || (c === "qty" && !!x?.single) || (c === "dp" && !!x && !canOff(x));
    let i = ORDER.indexOf(col === "rate" || col === "da" ? "dp" : col);
    do i += back ? -1 : 1; while (i >= 0 && i < ORDER.length && skip(ORDER[i]));
    if (i >= ORDER.length) goTo(r + 1, "name");
    else if (i < 0) { if (r > 0) goTo(r - 1, "qty"); }
    else if (ORDER[i] === "size" && !back) openSize(r);
    else goTo(r, ORDER[i]);
  };
  /** The next box to the left or right, carrying on to the line before or after. */
  const beside = (r: number, col: Col, way: 1 | -1): boolean => {
    for (let i = r * COLS.length + COLS.indexOf(col) + way; i >= 0 && i < (rows.length + 1) * COLS.length; i += way) if (goTo(Math.floor(i / COLS.length), COLS[i % COLS.length])) return true;
    return false;
  };
  const listKeys = (e: KeyboardEvent<HTMLInputElement>, size: number): boolean => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + size) % size);
    else if (e.key === "PageDown" || e.key === "PageUp") setAt(e.key === "PageDown" ? size - 1 : 0);
    else return false;
    e.preventDefault();
    return true;
  };
  const onCell = (e: KeyboardEvent<HTMLInputElement>, r: number, col: Col) => {
    const el = e.currentTarget, blank = r === rows.length, text = el.value;
    const open = typing?.row === r && typing.col === col, size = !open ? 0 : col === "size" ? sizes.length : listed ? hits.length : 0;
    if (size && listKeys(e, size)) return;
    if (e.key === "Escape") { if (open) { e.preventDefault(); e.stopPropagation(); setTyping(null); } return; }
    if (e.key === "Delete" && e.ctrlKey) { e.preventDefault(); remove(blank ? here : r); return; }
    if (blank && !text && rows.length) {
      if (e.key === "+" || e.key === "=" || e.key === "-") { e.preventDefault(); bump(here, e.key === "-" ? -1 : 1); return; }
      if (e.key === "Delete") { e.preventDefault(); remove(here); return; }
    }
    if (e.key === "ArrowUp" && !e.altKey) { if (r > 0) { e.preventDefault(); if (!goTo(r - 1, col)) goTo(r - 1, "name"); } return; }
    if (e.key === "ArrowDown" && !e.altKey) { e.preventDefault(); if (blank) focus(CUSTOMER_ID); else if (!goTo(r + 1, col)) goTo(r + 1, "name"); return; }
    // A half-typed name stays put, so an arrow never throws it away.
    const way = open && typing.text ? 0 : arrowOut(e, el);
    if (way) { if (beside(r, col, way)) e.preventDefault(); return; }
    // A scan while a box that cannot be typed in has the keyboard goes to the empty line, first letter and all.
    if (el.readOnly && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { goTo(rows.length, "name"); return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.shiftKey) { step(r, col, true); return; }
    if (col === "size" && open) {
      if (sizes[at]) { if (sizes[at].id === rows[r].item?.id) { setTyping(null); step(r, "size"); } else pickSize(r, sizes[at]); }
      else if (typing.text.trim()) { setTyping(null); onCode(typing.text.trim()); }
      return;
    }
    if (col === "sku" || col === "name") {
      const typed = open || blank ? text.trim() : "";
      if (typed) {
        // On a line that is filled, a match takes its place; a code is one more item.
        const list = hitsFor(typed);
        if (!blank && list.length && !knownCode(typed)) { take(list[Math.min(at, list.length - 1)], typed, r); return; }
        void submit(typed);
        if (!blank) toEntry();
        return;
      }
      if (!blank) { step(r, col); return; }
      if (rows.length && pendingQty === null) focus(CUSTOMER_ID);
      return;
    }
    step(r, col);
  };
  const onEntry = (e: KeyboardEvent<HTMLInputElement>) => {
    const text = e.currentTarget.value;
    if (listed && hits.length && listKeys(e, hits.length)) return;
    if (e.key === "Escape" && text) { e.preventDefault(); e.stopPropagation(); setTyping(null); }
    if (e.key === "Enter") { e.preventDefault(); if (!e.repeat && text.trim()) void submit(text); }
  };
  const onTile = (h: ManualHit) => {
    const n = parseScan(typing?.text ?? "").qty ?? pendingQty;
    if (h.kind === "set") { addBundle(h.bundle, Math.max(1, Math.round(n ?? 1))); return; }
    if (h.variants.length > 1) { setBox({ is: "sizes", items: h.variants, qty: n ?? 1 }); return; }
    take({ kind: "item", item: h.variants[0] }, typing?.text ?? "", null);
  };

  // ── Customer, sales person, discount ──
  const noChildren = (lines: BillLine[]) => (lines.some((l) => l.student_id) ? lines.map((l) => (l.student_id ? { ...l, student_id: null, student_name: null } : l)) : lines);
  const setWalkIn = (walkIn: PosDraft["walkIn"]) => edit((x) => (x.student ? { ...x, lines: noChildren(x.lines), student: null, useAdvance: false, loyaltyCard: x.loyaltyCard === (x.student.loyalty_card_no ?? "") ? "" : x.loyaltyCard, walkIn } : { ...x, walkIn }));
  const setStudent = (s: PosStudent) => edit((x) => ({ ...x, lines: noChildren(x.lines), student: s, walkIn: { name: "", phone: "" }, loyaltyCard: s.loyalty_card_no ?? "", school: s.school_id || x.school, useAdvance: false }));
  const setSales = (id: number | null) => { patch({ salesId: id }); if (id) sessionStorage.setItem(SALES_KEY(device.id), String(id)); else sessionStorage.removeItem(SALES_KEY(device.id)); };
  const findCard = async () => {
    const no = d.loyaltyCard.trim();
    if (!no || !network || d.status !== "open" || d.student?.loyalty_card_no === no) return;
    try {
      const all = (await api.get<PosStudent[]>("/students/lookup", { q: no })).data ?? [];
      const s = all.find((x) => x.loyalty_card_no?.toLowerCase() === no.toLowerCase());
      if (s && current().id === d.id && current().status === "open") { setStudent(s); toast.success(`Loyalty card of ${s.name}`); }
    } catch { /* without the server the card still gives its own discount */ }
  };
  const setDiscount = (text: string, kind: "pct" | "amount"): boolean => {
    const n = asNumber(text), total = money.discountable, no = (why: string) => { toast.error(why); refused.current = true; return false; };
    if (!Number.isFinite(n) || n < 0) return no("Type a number");
    const amount = r2(kind === "pct" ? pctOf(total, n) : n), max = policy.max_discount_pct;
    if (amount > total + 0.004) return no("The discount is more than the bill");
    if (!network && max != null && amount > pctOf(total, max) + 0.004) return no(`Up to ${max}% without the internet`);
    if (network && max != null && amount > pctOf(total, max) + 0.004) toast.info(`Above ${max}% a supervisor has to approve it.`, { id: "pos-cap" });
    edit((x) => ({ ...x, discount: amount, discReason: amount ? x.discReason : "" }));
    return true;
  };
  const openDiscount = () => {
    if (!d.lines.length) { toast.info("Add an item first"); return; }
    if (money.discountable <= 0.004) { toast.error("No discount is allowed on these items"); return; }
    if (!policy.can_discount) { toast.error("A discount on the bill needs a supervisor"); return; }
    if (!locked()) focus(DISCOUNT_ID);
  };
  const openLine = (is: "discount" | "price" | "sales" | "child") => {
    if (!row) { toast.info("Choose a line first"); return; }
    if (locked()) return;
    if (is === "discount" || is === "price") {
      if (row.set) { toast.info(is === "price" ? "A set has one price — change the set, not its parts" : "A set has one price. Give the discount on the bill (F7)."); return; }
      if (is === "discount" && row.locked) { toast.error("No discount is allowed on this item"); return; }
      if (is === "discount" && !canOff(row)) { toast.error("A discount needs a supervisor"); return; }
    }
    setBox({ is, row: here } as Box);
  };
  const onRow = (r: number, p: Partial<BillLine>) => { const ref = rows[r]?.row; if (ref) edit((x) => ({ ...x, lines: x.lines.map((l, j) => ((ref.kind === "line" ? j === ref.index : l.bundle_ref === ref.ref) ? { ...l, ...p } : l)) })); };

  // ── Putting aside, paying, printing ──
  const hold = () => {
    commitTyped();
    const x = current();
    if (!x.lines.length) { toast.info("Nothing to hold yet"); return; }
    if (x.status === "sending") { locked(); return; }
    if (!posStore.setHeld(device.id, [toHeld(x), ...posStore.held(device.id)])) { toast.error("Could not save this held bill on the counter."); return; }
    bills.close(x.id); recount();
    toast.success("Bill held. F9 brings it back.");
  };
  const resume = (h: PosHeld) => {
    // Open first, off the held list second: if the counter fails in between, the bill is there twice, never lost.
    const x = fromHeld(h);
    bills.add(x);
    if (!posStore.setHeld(device.id, posStore.held(device.id).filter((y) => y.id !== h.id))) { toast.error("Could not update the held bills on this counter."); bills.close(x.id); }
    recount(); close();
  };
  const closeBill = async (id: string) => {
    const x = bills.drafts.find((y) => y.id === id), n = bills.drafts.findIndex((y) => y.id === id) + 1;
    if (!x || !isBlank(x) && !await confirmAction({ title: `Close bill ${n}?`, body: "Its items are not saved. Hold it instead if the customer is coming back.", confirmLabel: "Close bill", destructive: true, safePrimary: true })) return;
    bills.close(id);
  };
  const { busy, checkout } = useCheckout({ device, catalog, cashier, shiftId: shift?.id ?? null, reachable: online, onCatalog, onQueued });
  const checkAt = { device, network, needsShift: policy.require_open_shift === true && !shift, canGiveBack: can("pos.return") };
  const show = (p: BillProblem) => {
    toast.error(p.message);
    if (p.at === "gstin") focus(GSTIN_ID);
    if (p.at === "discount") focus(REASON_ID);
  };
  /** What still stands typed in a box counts too: F10 can come before Enter. False when it was not taken. */
  const commitTyped = (): boolean => { refused.current = false; if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur(); return !refused.current; };
  const pay = () => {
    if (!commitTyped()) return;
    const x = current();
    if (!x.lines.length) { toast.info("Add at least one item"); toEntry(); return; }
    const problem = x.status === "sending" ? null : checkItems(x, view, checkAt);
    if (problem) { show(problem); return; }
    setPayError(null); setBox({ is: "pay" });
  };
  // The customer panel comes here a moment after a customer is taken: with that customer's prices, not the ones before.
  const payNow = useRef(pay);
  payNow.current = pay;
  const print = (bill: LocalBill, paper: Paper, copy: boolean) => { void printReceipt(bill, catalog.business, device.location_name, paper, copy).then((ok) => { if (!ok) toast.error("This browser could not print. The bill is saved."); }); };
  const save = async (printIt: boolean) => {
    const id = d.id;
    let change = 0;
    setPayError(null);
    const result = await checkout(async () => {
      const x = current();
      if (x.status === "sending") return x;   // sent without an answer: the very same bill again
      const sums = billMoney(x), { problem, warnings } = checkBill(x, sums, view, checkAt);
      warnings.forEach((w) => toast.warning(w));
      if (problem) { setPayError(problem.message); if (problem.at === "account") setPayBox("account"); return null; }
      change = r2(sums.change + sums.moneyBack);   // an exchange for something cheaper gives money back
      return bills.begin();
    });
    if (!result) return;
    bills.settle(id, result);
    if ("draft" in result) {
      if (result.state === "approval") { close(); toast.warning(result.message); } else setPayError(result.message);
      return;
    }
    setBox(null); added(); setChosen(0); recount();
    if (result.state !== "saved") onCheck?.();
    if (result.state === "unconfirmed") { toast.warning(`${result.bill.bill_no} waits for the server's answer. See the bills waiting.`); toEntry(); return; }
    setSaved({ bill: result.bill, queued: result.state === "queued", review: result.state === "saved" ? result.review : undefined, change: Math.max(0, change), printed: printIt });
    if (printIt) print(result.bill, paperOf(device), false);
  };
  /** Prints only: no bill is made or saved here. */
  const printLast = () => {
    if (!last) { toast.info("No bill was made on this counter yet"); return; }
    if (last.sync === "queued" && !last.bill.offline) { toast.info(`${last.bill.bill_no} waits for the server's answer. It can be printed after that.`); return; }
    print(last.bill, paperOf(device), true);
    toast.success(`Printing ${last.bill.bill_no} again`);
    if (last.server_id && network) void api.post(`/pos/bills/${last.server_id}/printed`, {}).catch(() => undefined);   // the count is a courtesy
  };
  useExchangeCredit(d, device.location_id, (credit) => { const x = current().exchange; if (x && x.credit !== credit) patch({ exchange: { ...x, credit } }); });
  useEffect(() => { if (incomingExchange && bills.ready) { patch({ exchange: incomingExchange }); onExchangeLoaded?.(); } }, [incomingExchange, bills.ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (showHeld) { setBox({ is: "held" }); onHeldShown?.(); } }, [showHeld]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Keys ──
  const openReturn = () => { if (!network) toast.error("A return or exchange needs the internet"); else if (!can("pos.return")) toast.error("A supervisor takes things back"); else setBox({ is: "return" }); };
  const openVoucher = () => { if (!network) toast.error("Credit vouchers need the internet"); else setBox({ is: "voucher" }); };
  const openLater = () => { if (!network) toast.error("An order needs the internet"); else setBox({ is: "later" }); };
  const scan = () => { const b = camera.current?.querySelector("button"); if (b) b.click(); else toast.info("No camera on this computer"); };
  const newBill = () => { commitTyped(); bills.add(); toEntry(); };
  const keys: BarKey[] = [
    { key: "F2", label: "New bill", run: newBill }, { key: "F3", label: "Camera", run: scan }, { key: "F4", label: "Size", run: () => openSize(here), off: !row, title: "Another size of the chosen item" }, { key: "F6", label: "Customer", run: () => focus(CUSTOMER_ID) },
    { key: "F7", label: "Discount", run: openDiscount }, { key: "F8", label: "Hold", run: hold }, { key: "F9", label: `Held${held.length ? ` (${held.length})` : ""}`, run: () => { commitTyped(); setBox({ is: "held" }); } },
    { key: "F10", label: "Pay and save", run: pay }, { key: "F12", label: "Last bill", run: printLast, title: "Print the last bill again" },
  ];
  /** Without a key of the brief: buttons on the top line, on a phone under More. */
  const tools: BarKey[] = [
    { key: "Alt+E", label: "Return / exchange", run: openReturn, title: "Alt+E" }, { key: "later", label: "Order for later", run: openLater, title: "Not in stock? Take the order and an advance, and give it later" },
    { key: "quick", label: "Quick items", run: () => setBox({ is: "quick" }), title: "Things without a barcode: hostel items, sets, cloth" },
  ];
  const anyBox = box !== null || saved !== null || payBox !== null;
  const guard = (fn: () => void) => () => { if (boxOpen()) return false; fn(); };
  useHotkeys({
    F1: guard(() => setBox({ is: "help" })), ...Object.fromEntries(keys.map((k) => [k.key, guard(() => { if (!k.off) k.run(); })])),
    "ctrl+s": guard(pay), "alt+d": guard(() => openLine("discount")), "alt+p": guard(() => openLine("price")), "alt+s": guard(() => openLine("sales")), "alt+e": guard(openReturn), "alt+v": guard(openVoucher), "alt+g": guard(() => setTiles(!tiles)),
  }, !anyBox);
  // Under a pop-up the function keys do nothing, and the browser does not take them either (F12 would open its tools).
  const quiet: HotkeyMap = Object.fromEntries(["F1", "F2", "F3", "F4", "F6", "F7", "F8", "F9", "F10", "F12"].map((k) => [k, () => (k === "F10" && box?.is === "pay" && !payBox || saved && ["F2", "F10", "F12"].includes(k) ? false : undefined)]));
  if (box?.is === "pay") quiet["alt+v"] = () => { if (!payBox) { if (network) setPayBox("voucher"); else toast.error("Credit vouchers need the internet"); } };
  useHotkeys(quiet, anyBox);

  // What the shelf does not have: "Order for later" takes these along, the rest stays on this bill.
  const missing = d.lines.filter((l) => { const it = view.items.find((i) => i.id === l.variant_id); return !l.bundle_ref && !l.piece_code && !!it && it.available < l.qty; });
  const customer = d.student?.name ?? (d.walkIn.name || d.walkIn.phone || "Walk-in customer");
  const seller = salespeople.find((p) => p.id === d.salesId)?.name ?? null;
  const line = box && "row" in box ? rows[box.row] : undefined;
  const anchor = typing ? document.getElementById(cards ? ENTRY_ID : cellId(typing.row, typing.col)) : null;
  const sums = { qty: [...rows.reduce((m, x) => m.set(x.uom, r2((m.get(x.uom) ?? 0) + x.qty)), new Map<string, number>())].map(([u, n]) => (u === "m" ? qty(n, u) : formatQty(n))).join(" + ") || "0", off: r2(rows.reduce((s, x) => s + x.off, 0)), gst: r2(rows.reduce((s, x) => s + x.gst, 0)), amount: money.subtotal };
  // As many empty lines as the window has room for, so the keys at the bottom stay in view.
  const blankRows = Math.max(6, Math.min(16, Math.floor((window.innerHeight - 530) / 28)));
  const entry = (
    <EntryBox text={typing?.text ?? ""} pendingQty={pendingQty} onText={(text) => { setAt(0); setTyping(text ? { row: rows.length, col: "name", text } : null); }} onKey={onEntry}>
      {narrow && <Button type="button" variant="field" className="h-11" onClick={scan}>Camera</Button>}
    </EntryBox>
  );
  const list = (
    <BillCards rows={rows} selected={here} empty={tiles ? "Tap an item to add it" : "Type or scan an item to add it"} onSelect={(r) => setChosen(r)} onStep={bump} onQty={(r, t) => commit(r, "qty", t)} onCode={onCode} onSize={openSize} onRemove={remove} />
  );

  return (
    <div data-billing="" className="-m-4 flex min-h-[calc(100%+2rem)] flex-col bg-background md:-m-6 md:min-h-[calc(100%+3rem)]">
      <BillTabs drafts={bills.drafts} openId={d.id} counter={`${device.name} · ${device.location_name}`} mark={<ServerMark online={online} known={known} waiting={waiting} onOpen={() => { onCheck?.(); onShowQueue?.(); }} />}
        thisBill={d.attempt?.bill_no ?? nextNo} lastBill={last ? { bill_no: last.bill.bill_no, net: last.bill.net } : device.last_receipt_no ? { bill_no: device.last_receipt_no, net: null } : null} total={money.net} onOpen={(id) => { commitTyped(); bills.open(id); }} onAdd={newBill} onClose={(id) => void closeBill(id)} />
      <Strip>
        <ShiftBar device={device} catalog={catalog} online={online} enabled={!anyBox} onShift={setShift} />
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {!narrow && tools.map((t, i) => { const Icon = [Undo2, Ticket, Package][i]; return <Button key={t.key} type="button" size="sm" variant="field" className="h-8 bg-card" title={t.title} onClick={t.run}><Icon /> {t.label}</Button>; })}
          <Button type="button" size="sm" variant="field" className="h-8 bg-card max-sm:min-h-10" title="Alt+G" aria-pressed={tiles} onClick={() => setTiles(!tiles)}>{tiles ? <Sheet /> : <LayoutGrid />} {tiles ? narrow ? "List" : "Sheet" : "Tiles"}</Button>
          {menu}
        </span>
      </Strip>
      {d.status === "approval" && <Strip warn><AlertTriangle className="h-4 w-4 shrink-0" /><span>Waiting for a supervisor to approve the discount (no. {d.approvalId}). After that, pay and save again.</span><Button type="button" size="sm" variant="field" className="h-7 bg-card max-sm:min-h-10" disabled={busy} onClick={bills.stopWaiting}>Stop waiting and edit</Button></Strip>}
      {bills.changes.length > 0 && <Strip warn><span className="min-w-0 flex-1"><strong className="font-semibold">Changed since this bill was opened:</strong> {bills.changes.join(" · ")}</span><Button type="button" size="sm" variant="field" className="h-7 bg-card max-sm:min-h-10" onClick={bills.clearChanges}>OK</Button></Strip>}
      {bills.elsewhere.length > 0 && <Strip><span>Open in another window:</span>{bills.elsewhere.map((x) => <Button key={x.id} type="button" size="sm" variant="field" className="h-7 bg-card max-sm:min-h-10" disabled={x.status === "sending"} title="Bring it here" onClick={() => bills.bring(x.id)}>{x.student?.name || x.walkIn.name || `${cartRows(x.lines).length} items`} · {inr(billMoney(x).net)}</Button>)}</Strip>}
      {d.exchange && <Strip><RotateCcw className="h-4 w-4 shrink-0 text-primary" /><span className="min-w-0"><strong className="font-semibold">Coming back from {d.exchange.bill_no}:</strong> {d.exchange.lines.map((l) => `${l.label} × ${qty(l.qty, l.uom)}`).join(", ")}</span><strong className="tabular-nums">−{inr(d.exchange.credit)}</strong>
        <Button type="button" size="sm" variant="field" className="h-7 bg-card max-sm:min-h-10" onClick={openReturn}>Change</Button><Button type="button" size="sm" variant="field" className="h-7 bg-card max-sm:min-h-10" onClick={() => patch({ exchange: null })}>Remove</Button></Strip>}

      {!cards ? (
        <BillGrid billId={d.id} rows={rows} cursor={Math.min(cursor, rows.length)} typing={typing} pendingQty={pendingQty} blankRows={blankRows} canPrice={!!policy.can_override_price && d.status === "open"} canOff={canOff} totals={sums}
          onTyping={(t) => { setAt(0); setTyping(t); }} onLook={() => setTyping(null)} onKey={onCell} onCommit={commit} onCode={onCode} onCursor={(r) => { setCursor(r); if (r < rows.length) setChosen(r); }} onSize={openSize} onRemove={remove} />
      ) : (
        <div className={cn("flex-1 space-y-3 bg-card p-4", tiles && "lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-4 lg:space-y-0")}>
          <div className="min-w-0 space-y-3">{entry}
            {tiles && <ManualPicker items={view.items} bundles={view.bundles} offerSchool={view.school} search={parseScan(typing?.text ?? "").text} qtyForPrice={parseScan(typing?.text ?? "").qty ?? pendingQty ?? 1} lines={d.lines} sets={d.sets} onPick={onTile} />}</div>
          <div className="min-w-0 space-y-2">{list}</div>
        </div>
      )}
      <ItemLine row={row} lines={d.lines} view={view} busy={busy} salesperson={seller} canBring={can("stock.transfer") && network} canChild={!!d.student?.id && (d.student.kind ?? "student") === "student" && network}
        onBring={(n) => { if (row?.item) setBox({ is: "bring", item: { id: row.item.id, label: row.item.label, uom: row.item.uom }, qty: n }); }}
        onSwap={(part, to) => { const s = row?.set; if (s) { const swaps = { ...s.swaps }; if (to === part) delete swaps[part]; else swaps[part] = to; apply((x, v) => changeSet(x, v, s.ref, s.qty, swaps)); } }}
        onDiscount={() => openLine("discount")} onPrice={() => openLine("price")} onSales={() => openLine("sales")} onChild={() => openLine("child")} />
      <div className="grid gap-5 bg-card px-4 py-3 lg:grid-cols-[minmax(0,1fr)_22rem]" onKeyDown={(e) => { arrowBetween(e); if (e.key === "ArrowUp" && !e.defaultPrevented && e.target instanceof HTMLInputElement) { e.preventDefault(); toEntry(); } }}>
        <CustomerPanel key={d.id} d={d} catalog={catalog} online={network} onWalkIn={setWalkIn} onStudent={setStudent} onSchool={(school) => edit((x) => ({ ...x, school }))} onGstin={(customerGstin) => patch({ customerGstin })} onSales={setSales}
          onCard={(loyaltyCard) => edit((x) => ({ ...x, loyaltyCard }))} onCardDone={() => void findCard()} onOffers={(offersOk) => patch({ offersOk })}
          onClear={() => edit((x) => ({ ...x, lines: noChildren(x.lines), student: null, walkIn: { name: "", phone: "" }, loyaltyCard: "", customerGstin: undefined, offersOk: false, useAdvance: false }))} onDetails={() => { if (!locked()) setBox({ is: "customer" }); }}
          onAdvance={d.student?.id && network && policy.can_collect_advance ? () => setBox({ is: "advance" }) : null} onScan={(code) => { if (!knownCode(code)) return false; onCode(code); return true; }} onDone={() => payNow.current()} />
        <TotalsPanel key={`${d.id}-totals`} d={d} money={money} canDiscount={!!policy.can_discount} onDiscount={setDiscount} onReason={(discReason) => edit((x) => ({ ...x, discReason }))} onCode={onCode} onDone={() => payNow.current()} />
      </div>
      {narrow ? <PhoneBar keys={keys} tools={tools} total={money.rest} busy={busy} /> : <KeyBar keys={keys} busy={busy} />}
      {/* F3 presses its button; the camera itself is the one every page uses. */}
      <div ref={camera} hidden><CameraScanButton continuous onScan={(code) => submit(typing?.text ?? "", code)} /></div>

      {listed && anchor && <PickList anchor={anchor} hits={hits} at={at} onAt={setAt} typed={parseScan(typing!.text).text} onPick={(h) => take(h, typing!.text, typing!.row < rows.length ? typing!.row : null)} />}
      {typing?.col === "size" && anchor && <SizeList anchor={anchor} items={sizes} current={sizeRow?.item?.id ?? null} at={at} onAt={setAt} onPick={(i) => pickSize(typing.row, i)} />}

      {box?.is === "pay" && <PayDialog key={d.id} d={d} money={money} online={network} canSplit={policy.allow_split_tender} saving={busy} covered={payBox !== null} error={payError} customer={customer} onPay={(p: Partial<DraftPay>) => { setPayError(null); bills.pay(p); }} onAdvance={(useAdvance) => patch({ useAdvance })}
        onVoucher={() => setPayBox("voucher")} onExchange={() => setPayBox("return")} onAccount={() => setPayBox("account")} onClose={close} onSave={(p) => void save(p)} />}
      {payBox === "account" && <AccountDialog due={d.pay.mode === "mixed" ? Number(d.pay.mixed.account || 0) : money.rest} current={d.pay.account} onClose={() => setPayBox(null)} onPick={(account) => { bills.pay({ account }); setPayBox(null); setPayError(null); }} />}
      {(box?.is === "voucher" || payBox === "voucher") && <VoucherDialog used={d.pay.vouchers} onClose={() => { if (payBox) setPayBox(null); else close(); }} onAdd={(v) => bills.pay({ vouchers: [...current().pay.vouchers, v] })} onRemove={(code) => bills.pay({ vouchers: current().pay.vouchers.filter((v) => v.code !== code) })} />}
      {(box?.is === "return" || payBox === "return") && <ReturnDialog device={device} current={d.exchange} onExchange={(exchange) => patch({ exchange })} onClose={() => { if (payBox) setPayBox(null); else close(); }} />}
      {saved && <SavedDialog bill={saved.bill} queued={saved.queued} review={saved.review} change={saved.change} device={device} business={catalog.business.name} onPrint={(paper) => { print(saved.bill, paper, saved.printed); setSaved({ ...saved, printed: true }); }}
        onClose={() => { setSaved(null); bills.add(); toEntry(AFTER); }} />}
      {box?.is === "help" && <HelpDialog onClose={close} />}
      {box?.is === "held" && <HeldDialog held={held} onResume={resume} onDrop={(h) => { if (posStore.setHeld(device.id, posStore.held(device.id).filter((x) => x.id !== h.id))) recount(); else toast.error("Could not remove the held bill."); }} onClose={close} />}
      {box?.is === "quick" && <QuickItemsDialog catalog={catalog} schoolId={view.school} onClose={close} onBundle={(b) => { setBox(null); addBundle(b, 1); }}
        onItem={(i) => { setBox(null); const all = sizesOf(view, i), one = all.find((x) => x.id === i.id) ?? i; if (i.uom === "m") setBox({ is: "metres", item: one, lot: null }); else if (all.length > 1 && i.tier) setBox({ is: "sizes", items: all, qty: 1 }); else add(one, 1); }} />}
      {box?.is === "sizes" && <SizePickDialog items={box.items} qty={box.qty} onClose={close} onPick={(i) => { const n = box.qty; setBox(null); if (i.uom === "m" && n === 1) setBox({ is: "metres", item: i, lot: null }); else add(i, wholeQty(i, n)); }} />}
      {box?.is === "size" && line?.item && <SizePickDialog items={sizesOf(view, line.item)} qty={1} onClose={close} onPick={(i) => pickSize(box.row, i)} />}
      {box?.is === "metres" && <MetresDialog item={box.item} schools={catalog.schools} schoolId={d.student?.school_id ?? d.school} rolls={catalog.rolls ?? []} startRoll={box.lot} onClose={close} onAdd={(m, note, roll) => { const { item } = box; setBox(null); add(item, m, { note, roll }); }} />}
      {box?.is === "customer" && <CustomerDialog online={network} catalog={catalog} schoolId={d.school ?? catalog.stall_school_id ?? null} current={d.student} typed={d.walkIn} onClose={close} onStudent={(s) => { setStudent(s); setBox(null); focus(GSTIN_ID, AFTER); }} />}
      {box?.is === "advance" && d.student?.id && <AdvanceDialog student={d.student} locationId={device.location_id} deviceId={device.id} onClose={close} onDone={(balance, available) => { edit((x) => (x.student ? { ...x, student: { ...x.student, balance, available_balance: available } } : x)); close(); }} />}
      {box?.is === "sales" && line && <SalespersonDialog people={salespeople} current={line.parts[0]?.salesperson_id ?? null} title={`Sales person of ${line.label}`} description={seller ? `The bill's own is ${seller}.` : "Only for this line."} emptyLabel={seller ? `Same as the bill (${seller})` : "No sales person"} onClose={close}
        onPick={(p) => { onRow(box.row, { salesperson_id: p?.id ?? null, salesperson_name: p?.name ?? null }); close(); }} />}
      {box?.is === "child" && line && d.student && <ChildDialog student={d.student} schoolId={d.student.school_id ?? d.school} current={line.parts[0]?.student_id ?? null} onClose={close} onPick={(c) => { onRow(box.row, { student_id: c?.id ?? null, student_name: c?.name ?? null }); close(); }} />}
      {box?.is === "discount" && line?.line && line.row.kind === "line" && (() => {
        const l = line.line, i = line.row.index, gross = r2(l.qty * l.rate), cap = lineCap(d, view, i), free = policy.can_discount && online;
        return <DiscountDialog start={box.start} description={`${line.label} · ${inr(gross)}${free ? ` (above ${formatQty(cap)}% a supervisor approves it)` : ""}`} total={gross} current={Math.max(0, r2(l.discount - (l.loyalty_discount ?? 0)))} currentPct={l.discount_pct ?? null} reason={l.discount_reason ?? ""} needReason maxPct={free ? null : cap} onClose={close}
          onApply={(amount, why, pct) => { apply((x, v) => setLineDiscount(x, v, i, amount, pct, why)); close(); }} />;
      })()}
      {box?.is === "price" && line?.line && line.row.kind === "line" && (() => {
        const l = line.line, i = line.row.index;
        return <PriceDialog label={line.label} start={box.start && Number(box.start.value)} rate={l.rate} listRate={listRate(d, view, i)} canOverride={!!policy.can_override_price} locked={l.lock_discount} reason={l.price_reason ?? null} onClose={close} onApply={(rate, why) => { apply((x, v) => setLinePrice(x, v, i, rate, why)); close(); }} />;
      })()}
      {box?.is === "later" && <HostelBookingDialog open defaultLoc={device.location_id} onClose={close}
        initial={{ student: d.student?.id ? ({ student_code: null, admission_no: null, dhobi_no: null, class_name: null, parent_name: null, phone: null, school_name: null, ...d.student, id: d.student.id } as StudentHit) : null, schoolId: d.student?.school_id ?? view.school,
          name: d.student?.name ?? d.walkIn.name, phone: d.student?.phone ?? d.walkIn.phone, lines: missing.map((l) => ({ variant_id: l.variant_id, label: l.label, uom: l.uom, rate: l.rate, qty: String(l.qty) })) }}
        onBooked={() => { edit((x) => ({ ...x, lines: x.lines.filter((l) => !missing.includes(l)) })); close(); }} />}
      {box?.is === "bring" && <Suspense fallback={null}><BringStock item={box.item} qty={box.qty} to={device.location_id} onClose={close} /></Suspense>}
    </div>
  );
}

type PosHeld = Parameters<typeof fromHeld>[0];
/** One quiet line across the page, under the title. */
const Strip = ({ warn, children }: { warn?: boolean; children: ReactNode }) => <div className={cn("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-1.5 text-sm", warn ? "bg-amber-50 text-amber-800" : "bg-primary/5")}>{children}</div>;
