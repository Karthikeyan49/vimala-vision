import { useState } from "react";
import { FormDialog } from "@/components/erp/FormDialog";
import { Field } from "@/components/raymond/Field";
import { Textarea } from "@/components/ui/textarea";

/** A one-field "why?" dialog for cancel / close / write-off / approve actions; the reason is audited. */
export function ReasonDialog({ title, submit, onClose, onSubmit, destructive = true, label = "Reason", optional = false, description }: {
  title: string;
  submit: string;
  onClose: () => void;
  onSubmit: (reason: string, key: string) => Promise<unknown>;
  destructive?: boolean;
  label?: string;
  optional?: boolean;
  description?: string;
}) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={title} size="sm" submitLabel={submit} destructive={destructive} description={description}
      onSubmit={({ idempotencyKey }) => onSubmit(reason, idempotencyKey)}>
      <Field label={label} required={!optional}><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

export default ReasonDialog;
