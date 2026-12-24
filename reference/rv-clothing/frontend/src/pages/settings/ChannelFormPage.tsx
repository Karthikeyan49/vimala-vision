import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { ConnectorForm, connectorToForm, newConnector, type Connector } from "./Integrations";

const BACK_TO = "/settings/integrations?tab=website";

function ChannelFormBody({ initial }: { initial: Record<string, any> }) {
  const nav = useFormRouteNav(BACK_TO);
  const navigate = useNavigate();
  const [form, setForm] = useState<Record<string, any>>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));
  const savedRef = useRef<{ secret?: { secret: string; webhook_url?: string } } | null>(null);

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Website Sync & POS Devices"
      code="ST-02"
      dirty={JSON.stringify(form) !== start.current}
    >
      <ConnectorForm
        form={form}
        setForm={(f) => {
          if (f) { setForm(f); return; }
          if (savedRef.current?.secret) {
            navigate(BACK_TO, { replace: true, state: { secret: savedRef.current.secret } });
          } else {
            nav.close();
          }
        }}
        onDone={(secret) => { savedRef.current = { secret }; }}
      />
    </FormRoute>
  );
}

/** ST-02 — Connect a website channel (/settings/integrations/channels/new) or edit one (/settings/integrations/channels/:id/edit). */
export default function ChannelFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: target, loading, error } = useRecord<Connector>("/integrations/website", editId);

  useEffect(() => {
    if (target?.name) setTabTitle(location.pathname, `Edit ${target.name}`);
  }, [location.pathname, target?.name]);

  if (editId && !target) {
    if (error) {
      return (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>{error}</p>
          <Link to={BACK_TO} className="inline-block underline">Back to Website Sync &amp; POS Devices</Link>
        </div>
      );
    }
    if (loading) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading website channel…</p>;
    }
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <p>Website channel #{editId} was not found. Open it again from the list.</p>
        <Link to={BACK_TO} className="inline-block underline">Back to Website Sync &amp; POS Devices</Link>
      </div>
    );
  }

  return <ChannelFormBody key={editId ? target!.id : "new"} initial={editId && target ? connectorToForm(target) : newConnector()} />;
}
