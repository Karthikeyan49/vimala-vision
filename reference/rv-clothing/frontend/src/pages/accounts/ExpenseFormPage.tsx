import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { api, listFetcher } from "@/lib/api/admin";
import { ExpenseForm, newExpense, type ExpenseCategory, type MoneyAccountOption } from "./Expenses";

/** AC-06 — Record an expense (/accounts/expenses/new) on a page of its own. */
export default function ExpenseFormPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const nav = useFormRouteNav("/accounts/expenses");
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);
  const [approvalLimit, setApprovalLimit] = useState(0);
  const [form, setForm] = useState<Record<string, any>>(() => {
    const st = (location.state ?? {}) as { prefillExpense?: Record<string, unknown> };
    const refType = searchParams.get("ref_type") ?? "";
    const refId = Number(searchParams.get("ref_id")) || null;
    return newExpense({
      ...(refType && refId ? { ref_type: refType, ref_id: refId } : {}),
      ...(st.prefillExpense ?? {}),
    });
  });
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    let active = true;
    api
      .get<ExpenseCategory[]>("/expense-categories")
      .then((r) => {
        if (!active) return;
        const cats = r.data ?? [];
        setCategories(cats);
        const defId = cats.find((c) => c.is_active)?.id ?? cats[0]?.id;
        if (defId) {
          setForm((prev) => {
            if (prev.category_id) return prev;
            const next = { ...prev, category_id: String(defId) };
            if (JSON.stringify(prev) === start.current) start.current = JSON.stringify(next);
            return next;
          });
        }
      })
      .catch(() => {});
    api
      .get<MoneyAccountOption[]>("/money-accounts", { active: 1 })
      .then((r) => {
        if (active) setAccounts(r.data ?? []);
      })
      .catch(() => {});
    listFetcher<unknown, { approval_limit?: number }>("/expenses")({ per_page: "1" })
      .then((r) => {
        if (active) setApprovalLimit(r.summary?.approval_limit ?? 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <FormRoute
      backTo="/accounts/expenses"
      backLabel="Expenses & Petty Cash"
      code="AC-06"
      dirty={JSON.stringify(form) !== start.current}
    >
      <ExpenseForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        categories={categories}
        accounts={accounts}
        approvalLimit={approvalLimit}
        onDone={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}
