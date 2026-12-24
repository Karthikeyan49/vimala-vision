import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { newNote, NoteForm } from "./Notes";

/** AC-08 — Create customer credit / debit note (/accounts/notes/new?kind=credit|debit) on a page of its own. */
export default function NoteFormPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const rawKind = params.get("kind");
  const urlKind: "credit" | "debit" = rawKind === "debit" ? "debit" : "credit";
  const nav = useFormRouteNav("/accounts/notes");
  const [form, setForm] = useState<Record<string, any>>(() => {
    const st = (location.state ?? {}) as { prefillNote?: Record<string, unknown>; kind?: "credit" | "debit" };
    const k = rawKind ? urlKind : st.kind === "debit" ? "debit" : "credit";
    return newNote(k, st.prefillNote ?? {});
  });
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    if (!rawKind || form.kind === urlKind) return;
    const next = newNote(urlKind);
    start.current = JSON.stringify(next);
    setForm(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawKind, urlKind]);

  return (
    <FormRoute
      backTo="/accounts/notes"
      backLabel="Credit & Debit Notes"
      code="AC-08"
      dirty={JSON.stringify(form) !== start.current}
    >
      <NoteForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
