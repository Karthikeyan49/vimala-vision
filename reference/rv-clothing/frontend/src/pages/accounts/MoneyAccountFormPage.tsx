import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { MoneyAccountForm, moneyAccountToForm, newMoneyAccount, type MoneyAccount } from "./CashBank";

const BACK_TO = "/accounts/cash-bank";

function MoneyAccountFormBody({ initial }: { initial: Record<string, any> }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<Record<string, any>>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Cash & Bank Books"
      code="AC-07"
      dirty={JSON.stringify(form) !== start.current}
    >
      <MoneyAccountForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onDone={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}

/** AC-07 — New cash/bank account (/accounts/cash-bank/accounts/new) and editing one (/accounts/cash-bank/accounts/:id/edit). */
export default function MoneyAccountFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const stateAccount = (location.state as { account?: MoneyAccount } | null)?.account ?? null;
  const preloaded = stateAccount && stateAccount.id === editId ? stateAccount : null;
  const listRes = useFetch<MoneyAccount[]>(editId && !preloaded ? "/money-accounts" : null);
  const target = preloaded ?? (editId ? (listRes.data ?? []).find((a) => a.id === editId) ?? null : null);

  useEffect(() => {
    if (target?.name) setTabTitle(location.pathname, `Edit ${target.name}`);
  }, [location.pathname, target?.name]);

  if (editId && !target) {
    if (listRes.error) {
      return (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>{listRes.error}</p>
          <Link to={BACK_TO} className="inline-block underline">Back to Cash & Bank Books</Link>
        </div>
      );
    }
    if (listRes.loading || !listRes.data) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading money account…</p>;
    }
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <p>Money account #{editId} was not found. Open it again from the list.</p>
        <Link to={BACK_TO} className="inline-block underline">Back to Cash & Bank Books</Link>
      </div>
    );
  }

  return (
    <MoneyAccountFormBody
      key={editId ?? "new"}
      initial={editId ? moneyAccountToForm(target!) : newMoneyAccount()}
    />
  );
}
