import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { Field } from "@/components/raymond/Field";
import { RecordCombobox } from "@/components/RecordCombobox";
import { pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { PackDialog } from "./Dispatch";

/**
 * SL-03 — Pick & pack one order on a page of its own: /sales/dispatch/pack/new first asks which order (one waiting in
 * "To pack"), then /sales/dispatch/pack/:soId packs it; saving opens the new dispatch.
 */
export default function PackFormPage() {
  const params = useParams();
  const soId = Number(params.soId) || 0;
  const navigate = useNavigate();
  const nav = useFormRouteNav("/sales/dispatch");
  return (
    <FormRoute backTo="/sales/dispatch" backLabel="Dispatch & Collections" code="SL-03">
      {soId
        ? <PackDialog key={soId} soId={soId} onClose={nav.close} onDone={(id) => nav.saved(id)} />
        : <PickOrder onClose={nav.close} onPicked={(id) => navigate(`/sales/dispatch/pack/${id}`)} />}
    </FormRoute>
  );
}

/** Step 1: an order reserved or waiting to be packed (the "To pack" tab). */
function PickOrder({ onClose, onPicked }: { onClose: () => void; onPicked: (soId: number) => void }) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<{ id: number; so_no: string; customer_name: string | null; school_name: string | null; location_name: string }>(
    (search, page) => pickerPage("/dispatches", { tab: "ready", search }, page), [],
  );
  const [id, setId] = useState("");
  const [picked, setPicked] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const options = rows.map((o) => ({ value: String(o.id), label: o.so_no, hint: o.customer_name ?? o.school_name ?? undefined, meta: o.location_name }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Pick & pack" size="sm" submitLabel="Continue" disabled={!id}
      onSubmit={async () => { onPicked(Number(id)); return { keepOpen: true, resetDirty: true }; }}>
      <Field label="Order to pack" required hint={!loading && !rows.length ? "No order is reserved or waiting to be packed." : "Orders reserved or waiting to be packed."}>
        <RecordCombobox value={id} onChange={(v) => { setId(v); setPicked(options.find((o) => o.value === v) ?? null); }} placeholder="Choose an order…" loading={loading}
          selectedOption={picked} options={options} onSearch={search} onLoadMore={loadMore} hasMore={hasMore} total={total} />
      </Field>
    </FormDialog>
  );
}
