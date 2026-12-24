import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import {
  blankDevForm,
  DevFormDialog,
  devToForm,
  type DevForm,
  type DevItemV2,
} from "./ProductDev";

const BACK_TO = "/teams/product-dev";

function ProductDevFormBody({ initial }: { initial: DevForm }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<DevForm>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Product Development"
      code="TM-04"
      dirty={JSON.stringify(form) !== start.current}
    >
      <DevFormDialog
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onSaved={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}

/** TM-04 — New product development item (/teams/product-dev/new) and editing one (/teams/product-dev/:id/edit). */
export default function ProductDevFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: item, loading, error } = useRecord<DevItemV2>("/product-dev", editId);

  useEffect(() => {
    if (item) setTabTitle(location.pathname, `Edit ${item.dev_no || item.title}`);
  }, [location.pathname, item]);

  if (editId && !item) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading product development item…</p>;
  }

  return (
    <ProductDevFormBody
      key={editId ?? "new"}
      initial={editId ? devToForm(item!) : blankDevForm()}
    />
  );
}
