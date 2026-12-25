import { useState } from "react";
import { FormDialog } from "@/components/erp/FormDialog";
import { api } from "@/lib/api/admin";
import type { Connection, CustomerCard } from "@/types/vv";
import { blankConnection, connectionFields, connectionToForm, type ConnForm } from "./customerFields";

/** One more connection for a customer, or a change to one. */
export function ConnectionDialog({ customerId, connection, onClose, onSaved }: { customerId: number; connection?: Connection; onClose: () => void; onSaved: (c: CustomerCard) => void }) {
  const [form, setForm] = useState<ConnForm>(() => (connection ? connectionToForm(connection) : blankConnection()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} size="lg" title={connection ? `Edit ${connection.service} connection` : "Add connection"} submitLabel="Save connection" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const r = connection ? await api.put<CustomerCard>(`/admin/connections/${connection.id}`, form, { idempotencyKey }) : await api.post<CustomerCard>(`/admin/customers/${customerId}/connections`, form, { idempotencyKey });
        onSaved(r.data);
        return r;
      }}>
      {connectionFields({ form, set: (p) => setForm((f) => ({ ...f, ...p })), errors })}
    </FormDialog>
  );
}
