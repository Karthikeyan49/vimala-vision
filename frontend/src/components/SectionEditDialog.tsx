import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";

/**
 * Edit one card of a detail page, in place.
 *
 * ## Why this is a dialog when the record form is a page
 *
 * The two Edit controls on a detail page are asking different questions. The
 * one in the header means "open this record for editing" — a whole record, all
 * its groups, a task with its own address. The one on a card means "this line
 * is wrong" — four fields, thirty seconds, and then straight back to reading
 * the page you were already reading.
 *
 * Sending the card's button to the full form makes the small job pay the price
 * of the big one: the page is replaced, the scroll position and the open tab
 * are lost, and coming back means finding your place again. A dialog over the
 * page keeps every one of those, which is exactly the trade `FormPage` already
 * describes — pages for records, dialogs for the small stuff done in place.
 *
 * ## Contract
 *
 * `onSave` is handed only the fields this card owns, so a card can never write
 * a value it did not show. The caller decides what that patch means and which
 * API it goes to.
 */
export type SectionField =
  | {
      key: string;
      label: string;
      type?: "text" | "email" | "tel" | "date" | "number";
      placeholder?: string;
      /** Sits under the field. Say what the value is for, not what it is. */
      hint?: string;
      /** Full width instead of half. */
      wide?: boolean;
      inputMode?: "numeric" | "text";
      maxLength?: number;
    }
  | {
      key: string;
      label: string;
      type: "textarea";
      placeholder?: string;
      hint?: string;
      wide?: boolean;
      rows?: number;
    }
  | {
      key: string;
      label: string;
      type: "select";
      options: Array<{ value: string; label: string }>;
      placeholder?: string;
      hint?: string;
      wide?: boolean;
    };

export interface SectionEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  icon?: LucideIcon;
  description?: string;
  fields: SectionField[];
  /** The record being edited. Only the keys in `fields` are read. */
  record: Record<string, unknown>;
  /** Receives just this card's fields. Throw to keep the dialog open. */
  onSave: (patch: Record<string, string>) => Promise<void>;
}

/** Everything is edited as text; the caller casts what it needs on save. */
function seed(fields: SectionField[], record: Record<string, unknown>) {
  const out: Record<string, string> = {};
  for (const field of fields) {
    const value = record[field.key];
    out[field.key] = value === null || value === undefined ? "" : String(value);
  }
  return out;
}

export function SectionEditDialog({
  open,
  onOpenChange,
  title,
  icon: Icon,
  description,
  fields,
  record,
  onSave,
}: SectionEditDialogProps) {
  const [form, setForm] = useState<Record<string, string>>(() => seed(fields, record));
  const [saving, setSaving] = useState(false);

  // Reseed each time it opens, so a cancelled edit does not persist into the
  // next one — and so reopening after a save shows what was actually stored.
  useEffect(() => {
    if (open) setForm(seed(fields, record));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record]);

  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await onSave(form);
      onOpenChange(false);
    } catch (err) {
      // Left open on purpose: the typing is still here to correct.
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent
        className="max-w-xl max-h-[90vh] overflow-y-auto"
        // Every select in here renders in a portal; without this, clicking an
        // option counts as a press outside and closes the dialog under it.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {Icon && <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />}
            {title}
          </DialogTitle>
          <DialogDescription>
            {description ?? "Changes apply everywhere this record appears."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4 py-1">
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map((field) => {
              const id = `sec-${field.key}`;
              return (
                <div
                  key={field.key}
                  className={`space-y-1.5 ${field.wide || field.type === "textarea" ? "sm:col-span-2" : ""}`}
                >
                  <Label htmlFor={id}>{field.label}</Label>

                  {field.type === "textarea" ? (
                    <Textarea
                      id={id}
                      rows={field.rows ?? 3}
                      value={form[field.key] ?? ""}
                      placeholder={field.placeholder}
                      onChange={(e) => set(field.key, e.target.value)}
                    />
                  ) : field.type === "select" ? (
                    <Select value={form[field.key] ?? ""} onValueChange={(v) => set(field.key, v)}>
                      <SelectTrigger id={id}>
                        <SelectValue placeholder={field.placeholder ?? "Select"} />
                      </SelectTrigger>
                      <SelectContent>
                        {field.options.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id={id}
                      type={field.type ?? "text"}
                      inputMode={field.inputMode}
                      maxLength={field.maxLength}
                      value={form[field.key] ?? ""}
                      placeholder={field.placeholder}
                      onChange={(e) => set(field.key, e.target.value)}
                    />
                  )}

                  {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
                </div>
              );
            })}
          </div>

          <DialogFooter className="!justify-start">
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default SectionEditDialog;
