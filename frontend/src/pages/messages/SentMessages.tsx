import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, Clock, MapPin, MessageSquare, RotateCw, Send, UsersRound, XCircle } from "lucide-react";
import { toast } from "sonner";
import { DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordPicker } from "@/components/erp/Pickers";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { DateRangeInput } from "@/components/forms";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/format";

export interface AreaMessage { id: number; area: string; service: string; body: string; channel: string; created_at: string; sent_by: string | null; people: number; sent: number; failed: number; waiting: number }
interface Person { id: number; customer_id: number; name: string; phone: string; status: "sent" | "failed" | "waiting" | "sending"; error: string; sent_at: string | null }

const fetchMessages = listFetcher<AreaMessage>("/admin/messages");
const WORD = { sent: "Sent", failed: "Failed", waiting: "Waiting", sending: "Being sent" };

export default function SentMessages() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchMessages, { defaultSort: "date", defaultDir: "desc", filterKeys: ["hub_id", "from", "to"] });
  return (
    <Screen code="MS-02" title="Sent messages" description="Every message sent to an area, with how many customers got it and how many failed."
      actions={<>{canEdit("messages") && <Button asChild><Link to="/send-message"><Send className="h-4 w-4" /> Send to area</Link></Button>}
        <ListExport list={list} spec={{ key: "messages", title: "Sent messages", columns: [["date", "Sent on", (m) => formatDateTime(m.created_at)], ["area", "Area", (m) => m.area], ["service", "Service", (m) => m.service || "All"], ["body", "Message", (m) => m.body], ["people", "Customers", (m) => m.people], ["sent", "Sent", (m) => m.sent], ["failed", "Failed", (m) => m.failed], ["by", "Sent by", (m) => m.sent_by]] }} /></>}>
      <ListShell list={list} rowHref={(m) => `/sent-messages/${m.id}`} rowLabel={(m) => m.area} searchPlaceholder="Message or area…" itemLabel="messages" empty="No message was sent yet"
        mainFilter={<><RecordPicker kind="area" create={false} value={list.filters.hub_id} clearLabel="All areas" aria-label="Area" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} /><DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(from, to) => list.setFilters({ from, to })} /></>}
        columns={[
          { key: "date", label: "Sent on", sortKey: "date", render: (m) => <span className="whitespace-nowrap">{formatDateTime(m.created_at)}</span> }, { key: "area", label: "Area", sortKey: "area", render: (m) => <><span className="font-medium text-foreground">{m.area}</span><small className="block text-xs text-muted-foreground">{m.service || "All services"}</small></> },
          { key: "body", label: "Message", render: (m) => <span className="line-clamp-2 min-w-[14rem] whitespace-normal">{m.body}</span> }, { key: "people", label: "Customers", align: "right", render: (m) => m.people }, { key: "sent", label: "Sent", align: "right", render: (m) => m.sent },
          { key: "failed", label: "Failed", align: "right", render: (m) => <span className={m.failed ? "font-medium text-destructive" : ""}>{m.failed}</span> }, { key: "by", label: "Sent by", minor: true, render: (m) => m.sent_by ?? "—" },
        ]} />
    </Screen>
  );
}

export function SentMessageDetailPage() {
  const id = Number(useParams().id); const navigate = useNavigate(); const { canEdit, modules } = useAuth();
  const { data: m, loading, error, setData } = useRecord<AreaMessage>("/admin/messages", id);
  const [busy, setBusy] = useState(false); const [round, setRound] = useState(0);
  const again = async (failed: boolean) => {
    setBusy(true);
    try {
      let x = (await api.post<AreaMessage>(`/admin/messages/${id}/send`, { failed })).data;
      for (let last = Infinity; x.waiting > 0 && x.waiting < last;) { last = x.waiting; x = (await api.post<AreaMessage>(`/admin/messages/${id}/send`)).data; }
      setData(x); setRound((n) => n + 1); toast.success(`${x.sent} sent, ${x.failed} failed`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <RecordRoute backTo="/sent-messages" backLabel="Sent messages">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !m} error={error} icon={MessageSquare} title={m ? `Message to ${m.area}` : "Message"} eyebrow={m?.sent_by ? `Sent by ${m.sent_by}` : undefined} badge={m && <StatusBadge value={m.channel === "test" ? "test" : m.waiting ? "pending" : m.failed && !m.sent ? "failed" : "sent"} />}
        facts={m ? [{ icon: Clock, label: "Sent on", value: formatDateTime(m.created_at) }, { icon: MapPin, label: "Area", value: m.area }, { icon: UsersRound, label: "Service", value: m.service || "All services" }] : undefined}
        actions={m && canEdit("messages") && <>{m.failed > 0 && <Button variant="outline" disabled={busy} onClick={() => void again(true)}><RotateCw className="h-4 w-4" /> Try the failed ones again</Button>}{m.waiting > 0 && <Button disabled={busy} onClick={() => void again(false)}><Send className="h-4 w-4" /> Send the rest</Button>}</>}
        figures={m ? [{ label: "Customers", value: m.people, sub: "One message each", icon: UsersRound }, { label: "Sent", value: m.sent, sub: "Taken by the account", icon: CheckCircle2 }, { label: "Failed", value: m.failed, sub: m.failed ? "See why below" : "None", tone: m.failed ? "warn" : "default", icon: XCircle }, { label: "Waiting", value: m.waiting, sub: m.waiting ? "Not sent yet" : "None", icon: Clock }] : undefined}>
        {m && <>
          <DrawerSection title="Customers" aside={false} flush><People key={round} id={id} onOpen={!modules || modules.includes("customers") ? (p) => navigate(`/customers/${p.customer_id}`) : undefined} /></DrawerSection>
          <DrawerSection title="Message"><p className="whitespace-pre-wrap text-sm">{m.body}</p></DrawerSection>
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}

function People({ id, onOpen }: { id: number; onOpen?: (p: Person) => void }) {
  const [fetchPeople] = useState(() => listFetcher<Person>(`/admin/messages/${id}/people`));
  const list = useServerList(fetchPeople, { defaultSort: "status", filterKeys: ["status"], tabKeys: ["status"], byService: false });
  return (
    <TabbedList>
      <ListTabs ariaLabel="Status" value={list.filters.status || "all"} onValueChange={(v) => list.setFilter("status", v)} tabs={[{ value: "all", label: "All" }, { value: "sent", label: "Sent" }, { value: "failed", label: "Failed" }]} />
      <ListShell list={list} onRowClick={onOpen} rowLabel={(p) => p.name} searchPlaceholder="Name or mobile…" itemLabel="customers" empty="Nobody here"
        columns={[{ key: "name", label: "Customer", sortKey: "name", render: (p) => <span className="font-medium text-foreground">{p.name}</span> }, { key: "phone", label: "Mobile", render: (p) => p.phone }, { key: "at", label: "Sent on", minor: true, render: (p) => (p.sent_at ? formatDateTime(p.sent_at) : "—") }, { key: "status", label: "Status", sortKey: "status", render: (p) => <><StatusBadge value={p.status} label={WORD[p.status]} />{p.error && <small className="mt-1 block text-xs text-muted-foreground">{p.error}</small>}</> }]} />
    </TabbedList>
  );
}
