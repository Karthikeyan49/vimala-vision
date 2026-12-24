import { BRAND } from "@/brand";
import { qty } from "@/lib/units";
import { placeOfSupply, splitTax, stateOf } from "@/lib/gst";
import type { LocalBill, PosCatalog, PosDevice } from "@/lib/pos/store";
import { billLineDisplayLabel, billTotals, formatLoyaltyBanner, lineTaxRate, lineTotal } from "@/lib/pos/store";

/**
 * The printed bill: 58 / 80 mm rolls and A5 / A4 sheets, from the bill saved on the counter (no server needed) or from the
 * server's copy. Everything is escaped text in a hidden frame of this page, so no window opens and the browser blocks nothing.
 */
export type Paper = "58" | "80" | "A5" | "A4";
export const PAPERS: { value: Paper; label: string }[] = [{ value: "58", label: "58 mm" }, { value: "80", label: "80 mm" }, { value: "A5", label: "A5" }, { value: "A4", label: "A4" }];
const PAPER_KEY = (deviceId: number) => `rv_pos_paper_${deviceId}`;
/** The paper this counter prints on: chosen here, or what its printer in Settings takes. */
export function paperOf(device: Pick<PosDevice, "id" | "printer_type">): Paper {
  let kept: string | null = null;
  try { kept = localStorage.getItem(PAPER_KEY(device.id)); } catch { /* the printer's own paper then */ }
  return PAPERS.find((p) => p.value === kept)?.value ?? (device.printer_type === "thermal_58" ? "58" : "80");
}
export function setPaper(device: Pick<PosDevice, "id">, paper: Paper): boolean {
  try { localStorage.setItem(PAPER_KEY(device.id), paper); return true; } catch { return false; }
}

type Business = Partial<PosCatalog["business"]>;
interface PrintLine { name: string; under: string[]; parts?: string; hsn: string; qty: number; uom: string; rate: number; off: number; offNote: string; offer: string; taxRate: number; amount: number }
/** A bill as it goes on paper: every figure is ready, the two layouts only place them. */
export interface PrintBill {
  bill_no: string; date: string; cashier: string; salesperson: string; location: string; copy: boolean; stamp: string; offline: boolean;
  who: string[]; gstin: string; lines: PrintLine[]; subtotal: number; discount: number; net: number; tax: [string, number][]; notes: string[];
  returned: { bill_no: string; items: string; value: number; given: number } | null; paid: [string, number][]; tendered: number; change: number; business: Business;
}

const dmy = (at: string) => at.replace(/^(\d{4})-(\d{2})-(\d{2})/, "$3-$2-$1");
const taxLines = (t: { cgst: number; sgst: number; igst: number; intra?: boolean }, intra: boolean): [string, number][] => (intra ? [["CGST", t.cgst], ["SGST", t.sgst]] : [["IGST", t.igst]]);
const offNote = (l: { discount: number; discount_pct?: number | null }) => (l.discount ? ` − ${money(l.discount)}${l.discount_pct ? ` (${l.discount_pct}%)` : ""}` : "");

/** From the bill as this counter made it. */
export function fromCounter(bill: LocalBill, business: Business | null, location: string, copy = false): PrintBill {
  // A set prints as one line at its set price, its parts listed under it.
  const seen = new Set<string>();
  const lines = bill.lines.flatMap((l): PrintLine[] => {
    if (l.bundle_ref) {
      if (seen.has(l.bundle_ref)) return [];
      seen.add(l.bundle_ref);
      const parts = bill.lines.filter((x) => x.bundle_ref === l.bundle_ref);
      const set = (bill.bundles ?? []).find((b) => b.ref === l.bundle_ref);
      const n = set?.qty ?? 1, amount = parts.reduce((s, p) => s + lineTotal(p), 0);
      return [{ name: `${l.bundle_name ?? set?.name ?? "Set"}${n > 1 ? ` × ${n}` : ""}`, under: [], parts: parts.map((p) => billLineDisplayLabel(p) + (p.hsn_code ? ` · HSN ${p.hsn_code}` : "")).join(", "),
        hsn: [...new Set(parts.map((p) => p.hsn_code).filter(Boolean))].join(", "), qty: n, uom: "set", rate: set?.price ?? amount / n, off: 0, offNote: "", offer: "", taxRate: Math.max(...parts.map((p) => p.tax_rate)), amount }];
    }
    const off = l.discount + (l.promo_discount ?? 0);
    return [{
      name: billLineDisplayLabel(l), under: [l.piece_code ? `piece ${l.piece_code}` : "", l.note ?? "", l.roll_no ? `roll ${l.roll_no}` : "", l.student_name ? `for ${l.student_name}` : ""].filter(Boolean), hsn: l.hsn_code ?? "",
      qty: l.qty, uom: l.uom, rate: l.rate, off, offNote: offNote(l), offer: l.promo_discount ? `${l.promotion_name ?? "Offer"} − ${money(l.promo_discount)}` : "", taxRate: lineTaxRate(l, l.qty * l.rate - off), amount: lineTotal(l),
    }];
  });
  const st = bill.student;
  const calc = billTotals(bill.lines, bill.discount);
  const gstin = bill.customer_gstin || bill.party_gstin || "";
  const home = bill.business_state ?? stateOf(business?.state_code, business?.gstin) ?? "33";
  const split = splitTax(calc.tax, placeOfSupply(bill.customer_gstin ? null : bill.party_state, gstin, home), home);
  const sum = (key: "promo_discount" | "loyalty_discount") => Math.round(bill.lines.reduce((s, l) => s + (l[key] ?? 0), 0) * 100) / 100;
  const offers = [...new Set(bill.lines.filter((l) => l.promo_discount).map((l) => l.promotion_name).filter(Boolean))].join(", ");
  const loyalty = formatLoyaltyBanner(bill.loyalty_card_no ?? st?.loyalty_card_no, sum("loyalty_discount"));
  const paid: [string, number][] = [
    ["From advance", bill.advance_amount ?? 0], ["Cash", bill.cash_amount], [`UPI${bill.upi_ref ? ` ${bill.upi_ref}` : ""}`, bill.upi_amount], [`Card${bill.card_ref ? ` ${bill.card_ref}` : ""}`, bill.card_amount ?? 0],
    ...(bill.vouchers ?? []).map((v): [string, number] => [`Voucher ${v.code}`, v.amount]), [`On account${bill.party_name ? ` ${bill.party_name}` : ""}`, bill.account_amount ?? 0],
  ];
  return {
    bill_no: bill.bill_no, date: dmy(bill.billed_at), cashier: bill.cashier, salesperson: bill.salesperson ?? "", location, copy, stamp: "", offline: bill.offline,
    who: st ? [[st.name, st.admission_no ? `ID ${st.admission_no}` : "", st.class_name ? `Class ${st.class_name}` : ""].filter(Boolean).join(" · "), st.school_name ?? st.client_name ?? ""].filter(Boolean)
      : [bill.customer_name ?? ""].filter(Boolean),
    gstin, lines, subtotal: calc.subtotal, discount: bill.discount, net: bill.net, tax: taxLines(split, split.intra),
    notes: [loyalty ?? "", sum("promo_discount") > 0.004 ? `You saved ₹ ${money(sum("promo_discount"))} on offers${offers ? ` (${offers})` : ""}` : ""].filter(Boolean),
    returned: bill.exchange ? { bill_no: bill.exchange.bill_no, items: bill.exchange.lines.map((l) => `${l.label} × ${l.qty}`).join(", "), value: bill.exchange.credit, given: Math.max(0, bill.exchange.credit - (bill.exchange_credit ?? 0)) } : null,
    paid: paid.filter(([, n]) => n > 0), tendered: bill.tendered ?? 0, change: Math.max(0, (bill.tendered ?? 0) - bill.cash_amount), business: business ?? {},
  };
}

/** GET /pos/bills/{id}: the server's copy, for a bill this counter does not remember. */
export interface ServerBillCopy {
  bill_no: string; billed_at: string; location_name: string; cashier_name: string; salesperson_name?: string | null; customer_name: string | null; customer_gstin?: string | null; school_name: string | null; offline: boolean;
  loyalty_card_no?: string | null; loyalty_saving?: number; offer_saving?: number; exchange_credit?: number; exchange?: { from_bill_no: string; refund_amount: number } | null; tax_split?: { cgst: number; sgst: number; igst: number };
  subtotal: number; discount: number; tax_amount: number; net_amount: number; cash_amount: number; upi_amount: number; upi_ref: string | null; card_amount: number; card_ref: string | null; account_amount: number; advance_amount: number;
  tendered?: number | null; party_name: string | null; status: string; void_reason?: string | null; vouchers?: { code: string; amount: number }[];
  lines: { item_name: string; print_name?: string | null; size: string | null; tier?: string | null; uom: string; qty: number; rate: number; discount: number; discount_pct?: number | null; loyalty_discount?: number | null; tax_rate?: number; line_total: number;
    piece_code?: string | null; hsn_code?: string | null; promo_discount?: number; promotion_name?: string | null; bundle_name?: string | null; note?: string | null; student_name?: string | null }[];
  business: Business;
}
export function fromServer(b: ServerBillCopy, logo: string | null | undefined): PrintBill {
  const paid: [string, number][] = [
    ["From advance", b.advance_amount], ["Cash", b.cash_amount], [`UPI${b.upi_ref ? ` ${b.upi_ref}` : ""}`, b.upi_amount], [`Card${b.card_ref ? ` ${b.card_ref}` : ""}`, b.card_amount],
    ...(b.vouchers ?? []).map((v): [string, number] => [`Voucher ${v.code}`, v.amount]), [`On account${b.party_name ? ` ${b.party_name}` : ""}`, b.account_amount],
  ];
  const loyalty = formatLoyaltyBanner(b.loyalty_card_no, b.loyalty_saving ?? 0);
  return {
    bill_no: b.bill_no, date: dmy(b.billed_at), cashier: b.cashier_name, salesperson: b.salesperson_name ?? "", location: b.location_name, copy: true, offline: b.offline,
    stamp: b.status === "void" ? `VOID${b.void_reason ? ` — ${b.void_reason}` : ""}` : "",
    who: [b.customer_name ?? "", b.school_name ?? ""].filter(Boolean), gstin: b.customer_gstin ?? "",
    lines: b.lines.map((l) => ({
      name: [l.print_name?.trim() || l.item_name, l.size, l.tier && l.tier[0].toUpperCase() + l.tier.slice(1)].filter(Boolean).join(" · "), under: [l.bundle_name ? `in ${l.bundle_name}` : "", l.piece_code ? `piece ${l.piece_code}` : "", l.note ?? "", l.student_name ? `for ${l.student_name}` : ""].filter(Boolean),
      hsn: l.hsn_code ?? "", qty: l.qty, uom: l.uom, rate: l.rate, off: l.discount + (l.promo_discount ?? 0), offNote: offNote(l), offer: l.promo_discount ? `${l.promotion_name ?? "Offer"} − ${money(l.promo_discount)}` : "", taxRate: l.tax_rate ?? 0, amount: l.line_total,
    })),
    subtotal: b.subtotal, discount: b.discount, net: b.net_amount, tax: b.tax_split ? taxLines(b.tax_split, !(b.tax_split.igst > 0)) : [["GST", b.tax_amount]],
    notes: [loyalty ?? "", b.offer_saving ? `You saved ₹ ${money(b.offer_saving)} on offers` : ""].filter(Boolean),
    returned: b.exchange ? { bill_no: b.exchange.from_bill_no, items: "", value: (b.exchange_credit ?? 0) + Number(b.exchange.refund_amount), given: Number(b.exchange.refund_amount) } : null,
    paid: paid.filter(([, n]) => n > 0), tendered: b.tendered ?? 0, change: Math.max(0, (b.tendered ?? 0) - b.cash_amount), business: { ...b.business, logo: b.business.logo ?? logo },
  };
}

// ── On paper ──

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The uploaded logo when it is a plain base64 PNG / JPEG / WebP picture, else the RV mark (one of the files kept for offline use). */
export const logoSrc = (logo: string | null | undefined): string => (logo && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(logo) ? logo : `${window.location.origin}${BRAND.markSrc}`);
export const receiptLogo = (logo: string | null | undefined): string => `<div class="c"><img class="logo" src="${logoSrc(logo)}" alt=""></div>`;
const unit = (l: Pick<PrintLine, "qty" | "uom">) => esc(qty(l.qty, l.uom));
const row = (label: string, value: string, small = false) => `<tr><td>${small ? `<small>${label}</small>` : label}</td><td class="r">${small ? `<small>${value}</small>` : value}</td></tr>`;

/** What stands under the total on every paper: the tax, what was saved, what came back and how it was paid. */
const under = (b: PrintBill) => [
  ...b.tax.map(([label, n]) => row(label, `₹ ${money(n)}`, true)),
  ...b.notes.map((n) => `<tr><td colspan="2"><small>${esc(n)}</small></td></tr>`),
  b.returned ? row(`Returned from ${esc(b.returned.bill_no)}${b.returned.items ? `<br><small>${esc(b.returned.items)}</small>` : ""}`, `−${money(b.returned.value)}`) : "",
  b.returned && b.returned.given > 0.004 ? row("Money given back", money(b.returned.given)) : "",
  ...b.paid.map(([label, n]) => row(esc(label), money(n))),
  ...(b.change > 0.004 ? [row("Cash received", money(b.tendered)), row("Change", money(b.change))] : []),
].join("");

function roll(b: PrintBill): string {
  const s = b.business;
  const lines = b.lines.map((l) => {
    const meta = [l.hsn && !l.parts ? `HSN ${l.hsn}` : "", ...l.under].filter(Boolean).join(" · ");
    return `<tr><td>${esc(l.name)}${meta ? `<br><small>${esc(meta)}</small>` : ""}<br><small>${l.parts ? esc(l.parts) : `${unit(l)} × ${money(l.rate)}${esc(l.offNote)}${l.offer ? `<br>${esc(l.offer)}` : ""}`}</small></td><td class="r">${money(l.amount)}</td></tr>`;
  }).join("");
  return `${receiptLogo(s.logo)}<h1>${esc(s.name ?? BRAND.name)}</h1>
    <div class="c">${esc(s.address)}${s.phone ? `<br>Ph ${esc(s.phone)}` : ""}${s.gstin ? `<br>GSTIN ${esc(s.gstin)}` : ""}</div>${b.stamp ? `<div class="stamp">${esc(b.stamp)}</div>` : ""}
    <hr><div>${esc(b.location)}<br>Bill ${esc(b.bill_no)}${b.copy ? " (REPRINT)" : ""}<br>${esc(b.date)} · ${esc(b.cashier)}${b.salesperson ? ` · Sold by ${esc(b.salesperson)}` : ""}${b.who.map((w) => `<br>${esc(w)}`).join("")}${b.gstin ? `<br>Customer GSTIN ${esc(b.gstin)}` : ""}${b.offline ? "<br><small>Billed offline</small>" : ""}</div><hr>
    <table>${lines}</table><hr>
    <table>${row("Subtotal", money(b.subtotal))}${b.discount ? row("Discount", `−${money(b.discount)}`) : ""}<tr class="tot"><td>TOTAL</td><td class="r">₹ ${money(b.net)}</td></tr>${under(b)}</table>
    <hr><div class="c"><small>Prices include GST where applicable.</small><br>${esc(s.footer ?? "Thank you")}</div>`;
}

function sheet(b: PrintBill): string {
  const s = b.business;
  const off = b.lines.some((l) => l.off > 0.004);
  const lines = b.lines.map((l, i) => {
    const meta = [...l.under, l.parts ?? "", l.offer].filter(Boolean).join(" · ");
    return `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}${meta ? `<br><small>${esc(meta)}</small>` : ""}</td><td>${esc(l.hsn)}</td><td class="r">${unit(l)}</td><td class="r">${money(l.rate)}</td>${off ? `<td class="r">${l.off > 0.004 ? money(l.off) : ""}</td>` : ""}<td class="r">${l.taxRate}%</td><td class="r">${money(l.amount)}</td></tr>`;
  }).join("");
  return `<header><img class="logo" src="${logoSrc(s.logo)}" alt=""><div class="shop"><h1>${esc(s.name ?? BRAND.name)}</h1><div>${esc(s.address)}${s.phone ? `<br>Ph ${esc(s.phone)}` : ""}${s.gstin ? `<br>GSTIN ${esc(s.gstin)}` : ""}</div></div>
      <div class="r head"><strong>${s.gstin ? "TAX INVOICE" : "BILL"}</strong><br>${esc(b.bill_no)}${b.copy ? "<br><small>REPRINT</small>" : ""}<br>${esc(b.date)}${b.offline ? "<br><small>Billed offline</small>" : ""}</div></header>${b.stamp ? `<div class="stamp">${esc(b.stamp)}</div>` : ""}
    <section><div><small>Bill to</small><br>${b.who.length ? b.who.map(esc).join("<br>") : "Walk-in customer"}${b.gstin ? `<br>Customer GSTIN ${esc(b.gstin)}` : ""}</div><div class="r"><small>Shop</small><br>${esc(b.location)}<br>${esc(b.cashier)}${b.salesperson ? `<br>Sold by ${esc(b.salesperson)}` : ""}</div></section>
    <table class="items"><thead><tr><th>No</th><th>Item</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th>${off ? '<th class="r">Discount</th>' : ""}<th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody>${lines}</tbody></table>
    <table class="sums">${row("Total amount", money(b.subtotal))}${b.discount ? row("Discount", `−${money(b.discount)}`) : ""}<tr class="tot"><td>Bill amount</td><td class="r">₹ ${money(b.net)}</td></tr>${under(b)}</table>
    <footer><div><small>Prices include GST where applicable.</small><br>${esc(s.footer ?? "Thank you")}</div><div class="r">For ${esc(s.name ?? BRAND.name)}<br><br><br><small>Authorised signatory</small></div></footer>`;
}

/** Scoped to .rv-bill, so the same bill also shows on the reprint page. */
const css = (paper: Paper) => {
  const rolls = paper === "58" || paper === "80";
  return `.rv-bill{font:${rolls ? "12px/1.35 ui-monospace,Menlo,Consolas,monospace" : `${paper === "A5" ? 11 : 13}px/1.4 Inter,system-ui,sans-serif`};${rolls ? `width:${paper === "58" ? 54 : 74}mm;` : ""}margin:0 auto;overflow-wrap:anywhere}
    .rv-bill h1{font-size:${rolls ? 15 : 20}px;font-weight:700;margin:${rolls ? "4px 0 0" : 0};${rolls ? "text-align:center" : ""}}.rv-bill .c{text-align:center}.rv-bill .r{text-align:right}.rv-bill td.r{white-space:nowrap}
    .rv-bill table{width:100%;border-collapse:collapse;font:inherit}.rv-bill td{padding:2px 0;vertical-align:top}.rv-bill hr{border:0;border-top:1px dashed currentColor;margin:4px 0}.rv-bill .tot td{font-weight:700;font-size:1.2em}
    .rv-bill .logo{display:inline-block;object-fit:contain;${rolls ? "max-width:60%;max-height:18mm;filter:grayscale(1)" : "width:18mm;height:18mm"}}.rv-bill .stamp{border:2px dashed currentColor;margin:6px 0;padding:4px;text-align:center;font-weight:700}
    ${rolls ? "" : `.rv-bill header,.rv-bill section,.rv-bill footer{display:flex;gap:4mm;justify-content:space-between}.rv-bill header{border-bottom:2px solid currentColor;padding-bottom:3mm}.rv-bill .shop{flex:1}.rv-bill section{padding:3mm 0}.rv-bill footer{margin-top:8mm}
    .rv-bill .items th,.rv-bill .items td{border:1px solid currentColor;padding:1.2mm 1.6mm}.rv-bill .items th{text-align:left;font-size:.9em}.rv-bill .items th.r{text-align:right}.rv-bill .items tr{break-inside:avoid}.rv-bill .items thead{display:table-header-group}
    .rv-bill .sums{width:${paper === "A5" ? "62%" : "45%"};margin:3mm 0 0 auto}.rv-bill .head strong{font-size:1.15em}`}`;
};
/** The bill itself, for a page that has its own frame. */
export const billBody = (b: PrintBill, paper: Paper): string => `<style>${css(paper)}</style><div class="rv-bill">${paper === "58" || paper === "80" ? roll(b) : sheet(b)}</div>`;
export const billHtml = (b: PrintBill, paper: Paper): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${esc(b.bill_no)}</title><style>@page{size:${paper === "58" || paper === "80" ? `${paper}mm auto` : paper};margin:${paper === "58" || paper === "80" ? 2 : 10}mm}body{margin:0}</style></head><body>${billBody(b, paper)}</body></html>`;

/** Sends a page to the printer from a hidden frame, once its logo is there. False when this browser cannot print. */
export async function printHtml(html: string): Promise<boolean> {
  document.getElementById("rv-print")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "rv-print"; frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true"); frame.setAttribute("title", "Print");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const page = frame.contentWindow, doc = frame.contentDocument;
  if (!page || !doc) return false;
  doc.open(); doc.write(html); doc.close();
  const pictures = [...doc.images].filter((i) => !i.complete).map((i) => new Promise((ok) => { i.onload = ok; i.onerror = ok; }));
  await Promise.race([Promise.all(pictures), new Promise((ok) => setTimeout(ok, 1500))]);
  // The box that opens after saving gets the keyboard first; printing then takes it, and gives it back to that box.
  await new Promise((ok) => setTimeout(ok, 60));
  if (!frame.isConnected) return true;   // another print took its place
  const back = document.activeElement;
  try { page.focus(); page.print(); } catch { return false; } finally {
    // The keyboard goes back to where it was: Enter is "Next bill" again.
    window.focus();
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  }
  return true;
}

/** A counter bill, printed without the server: it works offline. */
export const printReceipt = (bill: LocalBill, business: Business | null, location: string, paper: Paper = "80", copy = false): Promise<boolean> => printHtml(billHtml(fromCounter(bill, business, location, copy), paper));
export const printServerBill = (bill: ServerBillCopy, logo: string | null | undefined, paper: Paper): Promise<boolean> => printHtml(billHtml(fromServer(bill, logo), paper));

// ── WhatsApp ──

/** A wa.me link: opens WhatsApp with the message typed, no message account needed. Null without a whole mobile number. */
export function whatsappLink(phone: string | null | undefined, text: string): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(text)}`;
}
export function billMessage(b: { bill_no: string; net: number; advance?: number; name?: string | null; lines?: { label: string; qty: number; amount: number }[] }, business: string | null): string {
  return [`${business ?? BRAND.name} — bill ${b.bill_no}`, ...(b.lines ?? []).map((l) => `${l.qty} × ${l.label}: ₹${money(l.amount)}`), `Total ₹${money(b.net)}${b.advance ? ` (advance used ₹${money(b.advance)})` : ""}`, `Thank you${b.name ? `, ${b.name}` : ""}.`].join("\n");
}
