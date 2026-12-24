/** What an order comes to before it is saved: the same sums as SalesOrderService::totals, so the form and the saved order agree. */
export interface MoneyLine {
  qty: string | number; rate: string | number; discount_pct?: string | number | null; tax_included?: boolean; tax_rate?: number | null;
  /** The item's own GST %, before the garment limit. */
  item_tax_rate?: number | null; item_type?: string | null;
}
export interface GarmentGst { limit: number; above: number }

const cents = (n: number) => Math.round(n * 100 + (n < 0 ? -1e-6 : 1e-6));
const paisa = (n: number) => cents(n) / 100;

/** The GST % of a line: a garment above the limit (one piece, before GST) takes the higher rate. */
function gstRate(l: MoneyLine, net: number, included: boolean, gst?: GarmentGst): number {
  const own = l.item_tax_rate ?? l.tax_rate ?? 0;
  const pieces = Number(l.qty || 0);
  if (!gst || l.item_type !== "garment" || gst.limit <= 0 || own <= 0 || own >= gst.above || pieces <= 0) return l.tax_rate ?? own;
  if (l.tax_rate != null && l.tax_rate !== own && l.tax_rate !== gst.above) return l.tax_rate;   // a rate agreed for this line
  const each = included ? (net / pieces) * 100 / (100 + own) : net / pieces;
  return paisa(each) > gst.limit + 0.004 ? gst.above : own;
}

/** Goods with GST, after the line discounts and the order discount (freight not included). */
export function goodsTotal(lines: MoneyLine[], orderDiscount: number, gst?: GarmentGst): number {
  const priced = lines.map((l) => {
    const included = l.tax_included !== false;
    const gross = Number(l.qty || 0) * Number(l.rate || 0);
    const net = paisa(paisa(gross) - paisa(gross * Number(l.discount_pct || 0) / 100));
    const rate = gstRate(l, net, included, gst);
    return { l, included, rate, total: included ? net : paisa(net + paisa(net * rate / 100)) };
  });
  const all = priced.reduce((s, p) => s + cents(p.total), 0);
  const off = Math.min(all, Math.max(0, cents(orderDiscount)));
  let value = 0, used = 0, sum = 0;
  for (const p of priced) {
    value += cents(p.total);
    const upTo = all > 0 ? Math.round(off * value / all) : 0;
    const left = paisa(p.total - (upTo - used) / 100);
    // With GST on top, the discount can bring the piece under the limit: less GST is added to the same value.
    const before = paisa(left * 100 / (100 + p.rate));
    const rate = !p.included && upTo > used && gst && p.rate === gst.above ? gstRate(p.l, before, false, gst) : p.rate;
    sum += rate === p.rate ? left : paisa(before + paisa(before * rate / 100));
    used = upTo;
  }
  return paisa(sum);
}
