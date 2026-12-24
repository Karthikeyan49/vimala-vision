import { useEffect, useRef, useState } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { ContraForm, newContra, type MoneyAccount } from "./CashBank";

/** AC-07 — Record a contra transfer (/accounts/cash-bank/contra/new) on a page of its own. */
export default function ContraFormPage() {
  const nav = useFormRouteNav("/accounts/cash-bank?tab=contra");
  const [accounts, setAccounts] = useState<MoneyAccount[]>([]);
  const [form, setForm] = useState<Record<string, any>>(() => newContra());
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    let active = true;
    api
      .get<MoneyAccount[]>("/money-accounts", { active: 1 })
      .then((r) => {
        if (!active) return;
        const rows = r.data ?? [];
        setAccounts(rows);
        if (rows.length > 0) {
          setForm((prev) => {
            if (prev.from_account_id || prev.to_account_id) return prev;
            const next = {
              ...prev,
              from_account_id: rows[0] ? String(rows[0].id) : "",
              to_account_id: rows[1] ? String(rows[1].id) : "",
            };
            if (JSON.stringify(prev) === start.current) start.current = JSON.stringify(next);
            return next;
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <FormRoute
      backTo="/accounts/cash-bank?tab=contra"
      backLabel="Cash & Bank Books"
      code="AC-07"
      dirty={JSON.stringify(form) !== start.current}
    >
      <ContraForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        accounts={accounts}
        onDone={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}
