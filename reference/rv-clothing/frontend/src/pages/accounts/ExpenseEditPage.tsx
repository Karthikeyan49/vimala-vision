import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import RecordEditPage from "../RecordEditPage";
import { ExpenseForm, newExpense, type ExpenseCategory, type MoneyAccountOption } from "./Expenses";

export default function ExpenseEditPage() {
  const { user, can } = useAuth();
  const cats = useFetch<ExpenseCategory[]>("/expense-categories");
  const accounts = useFetch<MoneyAccountOption[]>("/money-accounts?active=1");
  return <RecordEditPage base="/accounts/expenses" code="AC-06" permission={["expenses.record", "accounts.manage"]}
    title={(r) => r.exp_no} locked={(r) => !["draft", "rejected", "pending_approval"].includes(r.status) ? "Posted expenses cannot be edited. Cancel and re-enter the expense." : r.created_by !== user?.user_id && !can("accounts.manage") ? "Only the person who recorded this expense or accounts can edit it." : null}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/expenses/${id}`)).data; return newExpense({ ...r, taxable: String(r.taxable), tax_amount: String(r.tax_amount), category_id: String(r.category_id), account_id: r.account_id ? String(r.account_id) : "", draft: true, vendor_party: r.vendor_party_id ? { id: r.vendor_party_id, name: r.vendor_name, gstin: r.vendor_gstin } : null }); }}>
    {({ form, setForm, onDone }) => <ExpenseForm form={form} setForm={setForm} categories={cats.data ?? []} accounts={accounts.data ?? []} approvalLimit={0} onDone={onDone} />}
  </RecordEditPage>;
}
