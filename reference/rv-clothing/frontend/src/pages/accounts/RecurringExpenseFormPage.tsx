import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import {
  newRecurringExpense,
  RecurringExpenseForm,
  recurringExpenseToForm,
  type ExpenseCategory,
  type MoneyAccountOption,
  type RecurringExpenseRow,
} from "./Expenses";

const BACK_TO = "/accounts/expenses?view=recurring";

function RecurringExpenseFormBody({
  initial,
  categories,
  accounts,
}: {
  initial: Record<string, any>;
  categories: ExpenseCategory[];
  accounts: MoneyAccountOption[];
}) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<Record<string, any>>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));
  const isEdit = Boolean(initial.id);

  useEffect(() => {
    if (isEdit || categories.length === 0) return;
    const defId = String(categories[0].id);
    setForm((prev) => {
      if (prev.category_id) return prev;
      const next = { ...prev, category_id: defId };
      if (JSON.stringify(prev) === start.current) start.current = JSON.stringify(next);
      return next;
    });
  }, [categories, isEdit]);

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Expenses & Petty Cash"
      code="AC-06"
      dirty={JSON.stringify(form) !== start.current}
    >
      <RecurringExpenseForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        categories={categories}
        accounts={accounts}
        onDone={() => nav.saved(null)}
      />
    </FormRoute>
  );
}

/** AC-06 — Add (/accounts/expenses/recurring/new) or edit (/accounts/expenses/recurring/:id/edit) a recurring expense. */
export default function RecurringExpenseFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const stateRow = (location.state as { recurring?: RecurringExpenseRow } | null)?.recurring ?? null;
  const preloaded = stateRow && stateRow.id === editId ? stateRow : null;
  const listRes = useFetch<RecurringExpenseRow[]>(editId && !preloaded ? "/recurring-expenses" : null);
  const target = preloaded ?? (editId ? (listRes.data ?? []).find((r) => r.id === editId) ?? null : null);

  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);

  useEffect(() => {
    let active = true;
    api
      .get<ExpenseCategory[]>("/expense-categories")
      .then((r) => {
        if (active) setCategories(r.data ?? []);
      })
      .catch(() => {});
    api
      .get<MoneyAccountOption[]>("/money-accounts", { active: 1 })
      .then((r) => {
        if (active) setAccounts(r.data ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (target?.description) setTabTitle(location.pathname, `Edit ${target.description}`);
  }, [location.pathname, target?.description]);

  if (editId && !target) {
    if (listRes.error) {
      return (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>{listRes.error}</p>
          <Link to={BACK_TO} className="inline-block underline">Back to monthly expenses</Link>
        </div>
      );
    }
    if (listRes.loading || !listRes.data) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
    }
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <p>Monthly expense #{editId} was not found. Open it again from the list.</p>
        <Link to={BACK_TO} className="inline-block underline">Back to monthly expenses</Link>
      </div>
    );
  }

  return (
    <RecurringExpenseFormBody
      key={editId ?? "new"}
      initial={editId ? recurringExpenseToForm(target!) : newRecurringExpense(categories)}
      categories={categories}
      accounts={accounts}
    />
  );
}
