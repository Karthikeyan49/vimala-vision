import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";

interface Profile {
  id: number; code: string; name: string; mobile: string | null; email: string | null;
  address: string | null; city: string | null; pin: string | null; contact_person: string | null;
  gstin: string | null; pan: string | null; gst_registration: string | null; shipping_address: string | null;
  credit_limit: number | null; credit_days: number | null; payment_terms: string | null;
  is_active: boolean; is_customer: boolean; is_school: boolean; is_institution: boolean;
  state_label: string; notes: string | null;
}
interface Stats {
  outstanding: number; overdue: number; overdue_days: number; open_orders_value: number;
  unallocated_receipts: number; credit_notes: number; opening_balance: number;
  credit_limit: number | null; available: number | null; sales_fy: number;
  last_order_date: string | null; last_receipt_date: string | null; open_orders: number;
}
interface Contact { id: number; name: string; designation: string | null; phone: string | null; email: string | null; is_primary: boolean }
interface Detail { profile: Profile; stats: Stats; contacts: Contact[]; schools: { id: number; name: string; code: string }[] }
interface OrderRow { id: number; so_no: string; order_date: string; status: string; total: number; school_name: string | null; qty: number; dispatched_qty: number }
interface ReceiptRow { id: number; doc_no: string; doc_date: string; total: number; status: string; method: string | null; reference: string | null }

/** Printable A4 customer summary using the exact data already loaded by the customer record. */
export default function CustomerPrint() {
  const { id } = useParams();
  const { data, loading, error } = useLoad(async () => {
    const [detail, orders, receipts] = await Promise.all([
      api.get<Detail>(`/customers/${id}`),
      api.get<OrderRow[]>(`/customers/${id}/orders`, { per_page: 10 }),
      api.get<ReceiptRow[]>(`/customers/${id}/ledger`, { kind: "receipt", per_page: 10 }),
    ]);
    return {
      data: {
        detail: detail.data,
        orders: orders.data ?? [],
        receipts: receipts.data ?? [],
      },
    };
  }, [id]);

  const p = data?.detail.profile;
  const s = data?.detail.stats;
  const billingAddress = p ? [p.address, p.city, p.pin].filter(Boolean).join(", ") : "";
  const roles = p ? [p.is_customer && "Customer", p.is_institution && "Institution", p.is_school && "School"].filter(Boolean).join(", ") : "";

  return (
    <PrintLayout
      title={p ? `Customer · ${p.name}` : "Customer"}
      paper="A4"
      orientation="portrait"
      backTo={id ? `/sales/customers/${id}` : "/sales/customers"}
      loading={loading}
      error={error}
    >
      {data && p && s && (
        <div className="space-y-4 text-xs text-foreground">
          <PrintShopHeader heading="Customer summary">
            <p>Code <strong>{p.code}</strong></p>
            <p>Printed {formatDate(new Date())}</p>
            <p>{p.is_active ? "Active" : "Inactive"}</p>
          </PrintShopHeader>

          <div className="grid grid-cols-2 gap-3 rounded border p-3">
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Customer & contact</p>
              <p className="text-base font-bold">{p.name}</p>
              {roles && <p className="text-muted-foreground">{roles}</p>}
              {p.contact_person && <p>Contact: {p.contact_person}</p>}
              {p.mobile && <p>Mobile: {p.mobile}</p>}
              {p.email && <p>Email: {p.email}</p>}
              {data.detail.contacts.length > 0 && (
                <div className="pt-1 text-[11px] text-muted-foreground">
                  {data.detail.contacts.slice(0, 4).map((c) => (
                    <p key={c.id}>{[c.name, c.designation, c.phone, c.email].filter(Boolean).join(" · ")}</p>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1 border-l pl-3">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Tax & addresses</p>
              <p>GSTIN: <strong className="font-mono">{p.gstin ?? "Unregistered"}</strong></p>
              {p.pan && <p>PAN: <span className="font-mono">{p.pan}</span></p>}
              <p>State: {p.state_label}</p>
              <p className="pt-1"><strong>Billing:</strong> {billingAddress || "—"}</p>
              <p><strong>Shipping:</strong> {p.shipping_address || "—"}</p>
            </div>
          </div>

          <section className="rounded border p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase text-muted-foreground">Balance summary</p>
            <div className="grid grid-cols-4 gap-3 tabular-nums">
              <div><span className="block text-[11px] text-muted-foreground">Outstanding</span><strong className="text-sm">{inr(s.outstanding)}</strong></div>
              <div><span className="block text-[11px] text-muted-foreground">Overdue</span><strong className="text-sm">{inr(s.overdue)}</strong>{s.overdue > 0 && <span className="block text-[10px] text-muted-foreground">{s.overdue_days} days</span>}</div>
              <div><span className="block text-[11px] text-muted-foreground">Credit left</span><strong className="text-sm">{s.available === null ? "No limit" : inr(s.available)}</strong>{s.credit_limit ? <span className="block text-[10px] text-muted-foreground">Limit {inr(s.credit_limit)}</span> : null}</div>
              <div><span className="block text-[11px] text-muted-foreground">Open orders</span><strong className="text-sm">{s.open_orders}</strong><span className="block text-[10px] text-muted-foreground">{inr(s.open_orders_value)}</span></div>
              <div><span className="block text-[11px] text-muted-foreground">Opening balance</span><strong>{inr(s.opening_balance)}</strong></div>
              <div><span className="block text-[11px] text-muted-foreground">Receipts to allocate</span><strong>{inr(s.unallocated_receipts)}</strong></div>
              <div><span className="block text-[11px] text-muted-foreground">Unused credit notes</span><strong>{inr(s.credit_notes)}</strong></div>
              <div><span className="block text-[11px] text-muted-foreground">Sales this year</span><strong>{inr(s.sales_fy)}</strong></div>
            </div>
          </section>

          <section className="print-avoid-break overflow-hidden rounded border">
            <header className="border-b bg-muted/50 px-3 py-1.5 text-[11px] font-semibold uppercase text-muted-foreground">Last orders</header>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b text-left text-[11px] text-muted-foreground">
                  <th className="px-2 py-1">Order</th>
                  <th className="px-2 py-1">Date</th>
                  <th className="px-2 py-1">School</th>
                  <th className="px-2 py-1 text-right">Shipped</th>
                  <th className="px-2 py-1 text-right">Value</th>
                  <th className="px-2 py-1">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.length === 0 ? (
                  <tr><td colSpan={6} className="px-2 py-3 text-center text-muted-foreground">No orders</td></tr>
                ) : data.orders.map((o) => (
                  <tr key={o.id} className="border-b last:border-0">
                    <td className="px-2 py-1 font-medium">{o.so_no}</td>
                    <td className="px-2 py-1">{formatDate(o.order_date)}</td>
                    <td className="px-2 py-1">{o.school_name ?? "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{qty(o.dispatched_qty)} / {qty(o.qty)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{inr(o.total)}</td>
                    <td className="px-2 py-1">{statusLabel(o.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="print-avoid-break overflow-hidden rounded border">
            <header className="border-b bg-muted/50 px-3 py-1.5 text-[11px] font-semibold uppercase text-muted-foreground">Last payments</header>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b text-left text-[11px] text-muted-foreground">
                  <th className="px-2 py-1">Receipt</th>
                  <th className="px-2 py-1">Date</th>
                  <th className="px-2 py-1">Mode</th>
                  <th className="px-2 py-1">Reference</th>
                  <th className="px-2 py-1 text-right">Amount</th>
                  <th className="px-2 py-1">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.receipts.length === 0 ? (
                  <tr><td colSpan={6} className="px-2 py-3 text-center text-muted-foreground">No payments</td></tr>
                ) : data.receipts.map((r) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="px-2 py-1 font-medium">{r.doc_no}</td>
                    <td className="px-2 py-1">{formatDate(r.doc_date)}</td>
                    <td className="px-2 py-1 uppercase">{r.method ?? "—"}</td>
                    <td className="px-2 py-1">{r.reference ?? "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{inr(r.total)}</td>
                    <td className="px-2 py-1">{statusLabel(r.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {p.notes && <p className="rounded border bg-muted/20 px-3 py-2 text-[11px]"><strong>Notes:</strong> {p.notes}</p>}

          <div className="pt-4">
            <PrintSignatory />
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
