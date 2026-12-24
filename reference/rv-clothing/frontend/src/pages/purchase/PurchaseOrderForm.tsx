import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { PoForm } from "./PoForm";
import { blankLine, newPo, poToForm, type PoDetail } from "./poTypes";

/** Where a new PO can start from: the Replenishment Planner or an agreement ("Create PO"), or a vendor ("New PO"). */
interface PoPrefillLine { variant_id: number; label: string; uom: string; qty: number }
interface PoPrefill { prefillPo?: PoPrefillLine & { lines?: PoPrefillLine[] }; prefillSupplier?: { id: number; name: string } }

function fromPrefill(state: unknown): Record<string, any> {
  const st = (state ?? {}) as PoPrefill;
  const pre = st.prefillPo;
  // One line, or one per size when the caller (an agreement's plan) sends them all.
  const base = newPo(pre ? (pre.lines?.length ? pre.lines : [pre]).map((l) => ({ ...blankLine(), variant_id: l.variant_id, label: l.label, uom: l.uom, qty: String(l.qty) })) : [blankLine()]);
  return st.prefillSupplier ? { ...base, supplier_id: st.prefillSupplier.id, supplier_name: st.prefillSupplier.name } : base;
}

/** PU-01 — New PO (/purchase/orders/new) and editing a draft (/purchase/orders/:id/edit), on a page of their own. */
export default function PurchaseOrderForm() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const navigate = useNavigate();
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : fromPrefill(location.state)));
  // Nearly every PO comes to the warehouse: filled in, still free to change.
  const { stockLocations } = useReference();
  const warehouses = stockLocations.filter((l) => l.type === "warehouse" && l.is_active);
  const home = warehouses.length === 1 ? warehouses[0].id : null;
  useEffect(() => {
    if (editId || !home) return;
    setForm((f) => {
      if (!f || f.location_id) return f;
      const next = { ...f, location_id: home };
      if (start.current === JSON.stringify(f)) start.current = JSON.stringify(next);
      return next;
    });
  }, [editId, home]);
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data: po, loading, error } = useRecord<PoDetail>("/purchase-orders", editId);

  useEffect(() => {
    if (po && po.status === "draft") {
      const f = poToForm(po);
      start.current = JSON.stringify(f);
      setForm(f);
    }
  }, [po]);
  useEffect(() => { if (po?.po_no) setTabTitle(location.pathname, `Edit ${po.po_no}`); }, [location.pathname, po?.po_no]);

  if (editId && po && po.status !== "draft") {
    return (
      <div className="space-y-3">
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{po.po_no} has been placed, so it is no longer edited here. Use <strong>Amend</strong> on its page: the change is kept as a revision with its reason.</p>
        <Link className="text-sm text-primary underline" to={`/purchase/orders/${po.id}`}>Open {po.po_no}</Link>
      </div>
    );
  }
  if (!form) {
    return error
      ? <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the purchase order…</p>;
  }
  const back = editId ? `/purchase/orders/${editId}` : "/purchase/orders";
  return (
    <PoForm form={form} setForm={setForm} dirty={start.current !== null && JSON.stringify(form) !== start.current}
      onDone={(id) => navigate(`/purchase/orders/${id}`, { replace: true })}
      onCancel={() => navigate(back)} />
  );
}
