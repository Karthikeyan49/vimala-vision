import { getCompanyProfile, loadCompanyProfile } from "@/lib/companyProfile";
import { formatDate, inr } from "@/lib/format";
import { payWord } from "@/lib/money";
import { userRefLabel } from "@/lib/service";
import type { Bill } from "./payment";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The bill as a small page of its own: fits an 80 mm roll as well as A4. */
export function billHtml(b: Bill, c: { name: string; address: string; phone: string; gstin: string }): string {
  const line = (a: string, v: string) => `<tr><td>${esc(a)}</td><td class="r">${esc(v)}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(b.receipt_no)}</title><style>
    @page{margin:6mm}*{box-sizing:border-box}body{font:12px/1.45 Inter,Arial,sans-serif;color:#111;max-width:360px;margin:0 auto}h1{font-size:17px;margin:0;text-align:center}p{margin:2px 0}.c{text-align:center}.s{color:#444;font-size:11px}
    table{width:100%;border-collapse:collapse;margin:8px 0}td{padding:3px 0;vertical-align:top}.r{text-align:right;white-space:nowrap;padding-left:8px}.t td{border-top:1px solid #111;font-weight:700;font-size:14px;padding-top:6px}hr{border:0;border-top:1px dashed #777;margin:8px 0}.x{border:2px solid #b91c1c;color:#b91c1c;text-align:center;font-weight:700;padding:4px;margin:8px 0}</style></head><body>
    <h1>${esc(c.name)}</h1>${c.address ? `<p class="c s">${esc(c.address)}</p>` : ""}${c.phone ? `<p class="c s">Phone ${esc(c.phone)}</p>` : ""}${c.gstin ? `<p class="c s">GSTIN ${esc(c.gstin)}</p>` : ""}<hr>
    ${b.status === "cancelled" ? '<div class="x">CANCELLED</div>' : ""}<table>${line("Bill", b.receipt_no)}${line("Date", formatDate(b.collected_on))}${line("Customer", b.customer_name)}${line("Mobile", b.customer_phone)}${b.service ? line(userRefLabel(b.service), `${b.service} ${b.user_ref ?? ""}`) : ""}</table><hr>
    <table>${b.lines.map((l) => line(l.description, inr(l.amount))).join("")}<tr class="t"><td>Paid</td><td class="r">${esc(inr(b.amount))}</td></tr></table>
    <p>Paid by ${esc(payWord(b.method))}${b.reference ? `, ${esc(b.reference)}` : ""}</p>${b.left > 0 ? `<p>Still open: ${esc(inr(b.left))}</p>` : ""}${b.staff ? `<p>Received by ${esc(b.staff)}</p>` : ""}<hr><p class="c">Thank you</p></body></html>`;
}

/** Opens the print window of the browser for this bill. */
export async function printBill(b: Bill): Promise<void> {
  await loadCompanyProfile();
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true"); frame.title = "Bill"; frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!; doc.open(); doc.write(billHtml(b, getCompanyProfile())); doc.close();
  await new Promise((r) => setTimeout(r, 150));
  frame.contentWindow?.focus(); frame.contentWindow?.print();
  window.setTimeout(() => frame.remove(), 60_000);
}
