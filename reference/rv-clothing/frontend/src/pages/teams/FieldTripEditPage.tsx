import { useLocation } from "react-router-dom";
import RecordEditPage from "../RecordEditPage";
import { FormDialog } from "@/components/erp/FormDialog";
import { api } from "@/lib/api/admin";
import { TripFields } from "./StaffVisits";

export default function FieldTripEditPage() {
  const location = useLocation();
  const base = location.pathname.startsWith("/staff-app/") ? "/staff-app/trips" : "/teams/field/trips";
  return <RecordEditPage base={base} code="TM-02" permission="field.log" title={(r) => `Trip ${r.id}`}
    locked={(r) => r.can_edit ? null : "You can change only your own open trip. Closed trips are corrected by the office."}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/field/trips/${id}`)).data; return { ...r, start_km: String(r.start_km), vehicle: r.vehicle ?? "", purpose: r.purpose ?? "" }; }}>
    {({ form, setForm, onClose, onDone }) => <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Edit trip ${form.id}`} submitLabel="Save changes" description="Correct what you typed. The start time and the place on the map stay as they are."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.put(`/field/trips/${form.id}`, { start_km: form.start_km, vehicle: form.vehicle || null, purpose: form.purpose || null, updated_at: form.updated_at }, { idempotencyKey }); onDone(); return r; }}>
      <TripFields startKm={form.start_km} setStartKm={(v) => setForm({ ...form, start_km: v })} vehicle={form.vehicle} setVehicle={(v) => setForm({ ...form, vehicle: v })} purpose={form.purpose} setPurpose={(v) => setForm({ ...form, purpose: v })} />
    </FormDialog>}
  </RecordEditPage>;
}
