import { useEffect, useRef, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { generatePath, Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, Eye, Loader2, MapPin, Megaphone, MessageSquareText, Phone, RotateCw, Save, Send } from "lucide-react";
import { toast } from "sonner";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { FieldGroup, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { DateFilter } from "@/components/raymond/DateFilter";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDateTime, humanise } from "@/lib/format";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { qty } from "@/lib/units";
import { versionOf } from "@/lib/editVersion";

type ProviderKey = "off" | "log" | "whatsapp_cloud" | "sms_http";
type SmsMethod = "GET" | "POST_JSON" | "POST_FORM";
type EventKey = string;
type MessageStatus = "queued" | "sending" | "sent" | "failed" | "skipped" | "uncertain" | "cancelled" | "reviewed";

interface OutboxRow {
  id: number;
  event: EventKey;
  event_label?: string;
  channel: string;
  to_phone: string;
  body: string;
  template_name: string | null;
  vars: Record<string, string>;
  status: MessageStatus;
  attempts: number;
  provider_ref: string | null;
  error: string | null;
  ref_type: string;
  ref_id: number;
  location_id: number | null;
  location_name: string | null;
  created_at: string;
  sent_at: string | null;
}

interface OutboxSummary {
  counts: Record<MessageStatus | "all", number>;
  events?: Record<string, string>;
}

interface EventSetting {
  event: EventKey;
  label: string;
  description: string;
  configurable: boolean;
  previewable: boolean;
  enabled: boolean;
  template: string;
  wa_template_name: string;
  wa_language: string;
  wa_params: string;
  placeholders: string[];
  sample_vars: Record<string, string>;
}

interface MessageSettings {
  version: number;
  provider: ProviderKey;
  dry_run: boolean;
  env_dry_run: boolean;
  wa_phone_number_id: string;
  wa_access_token_set: boolean;
  wa_access_token_hint: string;
  sms_url_template: string;
  sms_http_method: string;
  sms_api_key_header: string;
  sms_api_key_set: boolean;
  sms_api_key_hint: string;
  sms_sender_id: string;
  sms_idempotency_header?: string;
  events: Record<EventKey, EventSetting>;
}

interface PreviewResponse {
  event: EventKey;
  provider: ProviderKey;
  to_phone: string;
  body: string;
  template_name: string | null;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: unknown;
    json: string | null;
  };
}

const EVENT_LABELS: Record<string, string> = {
  pos_bill: "Counter / stall bill",
  advance_deposit: "Student advance receipt",
  refund_approved: "Advance refund approved",
  delivery_checked: "School delivery checked",
  campaign: "Marketing campaign",
  test: "Test message",
};

const STATUS_LABELS: Record<MessageStatus, string> = {
  queued: "Queued", sending: "Sending", sent: "Sent", failed: "Failed", skipped: "Skipped",
  uncertain: "Needs provider review", cancelled: "Cancelled", reviewed: "Provider confirmed not accepted",
};

const channelName = (c: string) => ({ whatsapp_cloud: "WhatsApp", sms_http: "SMS", log: "Not sent, only saved" } as Record<string, string>)[c] ?? humanise(c);

function canRetry(status: MessageStatus) {
  return status === "queued" || status === "failed" || status === "skipped" || status === "reviewed";
}

interface JobReceipt {
  last_started_at: string;
  last_finished_at: string | null;
  last_success_at: string | null;
  elapsed_ms: number | null;
  last_error: string | null;
}

interface JobHealth {
  jobs: { key: string; label: string; scheduler: JobReceipt | null; manual: JobReceipt | null; missed: boolean }[];
  queue: { pending: number; oldest_seconds: number | null };
  daily_alerts: { key: string; title: string; ref_no: string; days: number; link: string }[];
  can_run_nightly: boolean;
}

function JobHealthPanel() {
  const { data, error, loading, reload } = useFetch<JobHealth>("/messages/jobs");
  const [running, setRunning] = useState(false);

  const runNightly = async () => {
    if (!(await confirmAction({
      title: "Run the nightly work now?",
      body: "This frees stock whose hold has ended, makes the regular expense drafts and adds today’s reminders.",
      confirmLabel: "Run nightly work",
    }))) return;
    setRunning(true);
    try {
      const res = await api.post("/messages/jobs/nightly", {});
      toast.success(res.message ?? "Nightly work is done");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      await reload();
      setRunning(false);
    }
  };

  return (
    <FieldGroup title="Work the system does by itself" cols={1}>
      {loading && !data && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <div className="flex flex-wrap items-center gap-2 text-sm">
        <span role="alert">{error}</span>
        <Button variant="outline" size="sm" onClick={() => void reload()}>Try again</Button>
      </div>}
      {data && <>
        <div className="grid gap-3 sm:grid-cols-2">
          {data.jobs.map((job) => (
            <div key={job.key} className="space-y-2 rounded-lg border p-3">
              <h3 className="text-sm font-semibold">{job.label}</h3>
              {job.missed && <p className="text-sm font-medium text-destructive">It did not run on time</p>}
              {job.scheduler?.last_error && <p className="text-sm text-destructive">{job.scheduler.last_error}</p>}
              {job.scheduler && !job.scheduler.last_finished_at && !job.missed && <p className="text-sm">Running now</p>}
              <Facts cols={2} items={[
                ["Last started", formatDateTime(job.scheduler?.last_started_at)],
                ["Last finished well", formatDateTime(job.scheduler?.last_success_at)],
                ["Time taken", job.scheduler?.elapsed_ms == null ? "—" : `${qty(Math.round(job.scheduler.elapsed_ms / 100) / 10)} seconds`],
                ["Last run by hand", formatDateTime(job.manual?.last_success_at)],
              ]} />
              {job.key === "message_sender" && <>
                <Facts cols={2} items={[
                  ["Messages waiting", qty(data.queue.pending)],
                  ["Longest wait", data.queue.oldest_seconds === null ? "—" : `${qty(Math.floor(data.queue.oldest_seconds / 60))} min`],
                ]} />
                <Button asChild variant="outline" size="sm"><Link to="/settings/messages">Open messages</Link></Button>
              </>}
              {job.key === "nightly" && data.can_run_nightly && (
                <Button variant="outline" size="sm" disabled={running} onClick={() => void runNightly()}>
                  {running ? "Running…" : "Run nightly work now"}
                </Button>
              )}
            </div>
          ))}
        </div>
        {!!data.daily_alerts.length && <div className="space-y-2">
          <h3 className="text-sm font-semibold">Reminders for today</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.daily_alerts.map((alert) => (
              <li key={alert.key} className="rounded-lg border p-3 text-sm">
                <Link className="font-medium text-primary underline" to={alert.link}>{alert.ref_no}</Link>
                <p>{alert.title} · {qty(alert.days)} days</p>
              </li>
            ))}
          </ul>
        </div>}
      </>}
    </FieldGroup>
  );
}

/**
 * ST-03 Messages — WhatsApp and SMS outbox and provider configuration.
 *
 * Bills, student advance receipts, approved refunds and school delivery checks
 * are queued inside the business transaction and sent in the background (or on
 * demand) through Log mode, Meta WhatsApp Cloud API or an HTTP SMS gateway.
 */
export default function Messages() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "outbox";
  const setTab = (next: string) => {
    const p = new URLSearchParams(params);
    p.set("tab", next);
    p.delete("page");
    setParams(p, { replace: true });
  };

  const [testOpen, setTestOpen] = useState(false);
  const [nonce, setNonce] = useState(0);

  return (
    <Screen
      code="ST-03"
      title="Messages"
      subtitle="Every WhatsApp and SMS that went to customers and parents" description="Bills, advance receipts, refunds and school deliveries send a message by themselves."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline">
            <Link to="/teams/campaigns">
              <Megaphone className="h-4 w-4" /> Campaigns & Consent
            </Link>
          </Button>
          <Button variant="outline" onClick={() => setTestOpen(true)}>
            <Send className="h-4 w-4" /> Send a test
          </Button>
        </div>
      }
    >
      <div>
        <ListTabs
          ariaLabel="Messages sections"
          value={tab}
          onValueChange={setTab}
          tabs={[
            { value: "outbox", label: "Messages" },
            { value: "setup", label: "Setup" },
          ]}
        />
        {tab === "outbox" && <OutboxPanel key={nonce} />}
        {tab === "setup" && <SetupPanel onTestSent={() => setNonce((n) => n + 1)} />}
      </div>

      <Checks
        items={[
          "Messages wait in a line and go out by themselves, so a slow network never holds up billing.",
          "When the SMS or WhatsApp company gives no clear answer, the message waits for your check, so nobody gets it twice.",
          "Your WhatsApp and SMS keys are stored safely. Only the last 4 letters are shown.",
        ]}
      />

      {testOpen && (
        <TestMessageDialog
          onClose={() => setTestOpen(false)}
          onSent={() => setNonce((n) => n + 1)}
        />
      )}
    </Screen>
  );
}

function OutboxPanel() {
  const navigate = useNavigate();
  useOpenRedirect((id) => generatePath("/settings/messages/:id", { id: String(id) }));
  const list = useServerList<OutboxRow, OutboxSummary>(
    listFetcher<OutboxRow, OutboxSummary>("/messages"),
    {
      defaultSort: "date",
      defaultDir: "desc",
      filterKeys: ["status", "event", "date"],
    },
  );
  const [flushing, setFlushing] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  const counts = list.summary?.counts;

  const flushNow = async () => {
    const ok = await confirmAction({
      title: "Send all waiting messages now?",
      body: "Every message that is waiting will go out now.",
      confirmLabel: "Send now",
    });
    if (!ok) return;
    setFlushing(true);
    try {
      const res = await api.post<{ sent: number; failed: number }>("/messages/flush", {});
      toast.success(res.message ?? `Sent ${res.data.sent}, failed ${res.data.failed}`);
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFlushing(false);
    }
  };

  const retryRow = async (row: OutboxRow) => {
    setRetryingId(row.id);
    try {
      const res = await api.post<OutboxRow>(`/messages/${row.id}/retry`, {});
      if (res.data.status === "sent") {
        toast.success(res.message ?? "Message sent");
      } else {
        toast.error(res.message ?? "Delivery failed");
      }
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRetryingId(null);
    }
  };

  const columns: Column<OutboxRow>[] = [
    {
      key: "when",
      label: "When",
      sortKey: "date",
      render: (r) => (
        <span>
          <span className="block whitespace-nowrap">{formatDateTime(r.created_at)}</span>
          {r.sent_at && (
            <span className="block text-xs text-muted-foreground">
              Sent {formatDateTime(r.sent_at)}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "event",
      label: "Message",
      sortKey: "event",
      render: (r) => (
        <span>
          <strong className="font-medium">{EVENT_LABELS[r.event] ?? r.event_label ?? r.event}</strong>
          <span className="block text-xs text-muted-foreground">
            {channelName(r.channel)} · {humanise(r.ref_type)} {r.ref_id}
          </span>
        </span>
      ),
    },
    {
      key: "to",
      label: "To",
      sortKey: "phone",
      render: (r) => <span className="tabular-nums">{r.to_phone}</span>,
    },
    {
      key: "body",
      label: "Text",
      render: (r) => (
        <div className="max-w-md">
          <p className="line-clamp-2 text-xs text-foreground">{r.body}</p>
          {r.template_name && (
            <span className="block text-xs text-muted-foreground">
              Template: {r.template_name}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => (
        <span>
          <StatusBadge value={r.status} label={STATUS_LABELS[r.status]} />
          {r.provider_ref && (
            <span className="block text-xs text-muted-foreground">
              {r.provider_ref}
            </span>
          )}
          {r.error && <span className="block max-w-xs text-xs text-destructive">{r.error}</span>}
        </span>
      ),
    },
    {
      key: "attempts",
      minor: true,
      label: "Tries",
      sortKey: "attempts",
      align: "right",
      render: (r) => r.attempts,
    },
  ];

  return (
    <div className="space-y-3">
      {counts && (
        <FigureRow
          items={[
            { label: "Waiting to go", value: counts.queued, tone: counts.queued > 0 ? "warn" : "default", icon: Clock },
            { label: "Sent", value: counts.sent, tone: "good", icon: Send },
            { label: "Failed", value: counts.failed, tone: counts.failed > 0 ? "warn" : "default", sub: `${counts.skipped} skipped`, icon: RotateCw },
            { label: "To check", value: counts.uncertain ?? 0, tone: counts.uncertain > 0 ? "warn" : "default", sub: "no clear answer from the company", icon: Eye },
          ]}
        />
      )}

      <ListShell
        list={list}
        columns={columns}
        itemLabel="messages"
        empty="No messages here"
        searchPlaceholder="Mobile or words of the message…"
        onRowClick={(r) => navigate(generatePath("/settings/messages/:id", { id: String(r.id) }), { state: { message: r } })}
        rowLabel={(r) => EVENT_LABELS[r.event] ?? r.event_label ?? r.event}
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(generatePath("/settings/messages/:id", { id: String(r.id) }), { state: { message: r } })}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {canRetry(r.status) && <DropdownMenuItem disabled={retryingId === r.id} onSelect={() => void retryRow(r)}><RotateCw className="h-4 w-4" /> Retry</DropdownMenuItem>}
        </>}
        mainFilter={<>
          <NativeSelect aria-label="Status" value={list.filters.status ?? ""} onChange={(v) => list.setFilter("status", v)} placeholder="All statuses"
            options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))} />
          <DateFilter label="Date" value={list.filters.date} onChange={(v) => list.setFilter("date", v)} />
        </>}
        moreFilters={
          <NativeSelect aria-label="Message type" value={list.filters.event ?? ""} onChange={(v) => list.setFilter("event", v)} placeholder="All messages"
            options={Object.entries(list.summary?.events ?? EVENT_LABELS).map(([value, label]) => ({ value, label: EVENT_LABELS[value] ?? label }))} />
        }
        toolbar={
          <Button size="sm" onClick={() => void flushNow()} disabled={flushing}>
            {flushing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send waiting messages
          </Button>
        }
      />


    </div>
  );
}

export function MessageDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const location = useLocation();
  const initial = (location.state as { message?: OutboxRow } | null)?.message;
  const [selected, setSelected] = useState<OutboxRow | null>(initial?.id === id ? initial : null);
  const [loading, setLoading] = useState(!selected);
  const [error, setError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [review, setReview] = useState<"accepted" | "not_accepted" | null>(null);

  // The API exposes the outbox list and retry, but no GET by id. Read existing list pages for direct links.
  useEffect(() => {
    if (selected?.id === id || id === null) return;
    let active = true;
    setLoading(true);
    void (async () => {
      try {
        for (let page = 1; active; page += 1) {
          const res = await api.get<OutboxRow[]>("/messages", { page, per_page: 200, sort: "date", dir: "desc" });
          if (!active) return;
          const row = res.data.find((r) => r.id === id);
          if (row) { setSelected(row); return; }
          if (!res.data.length || page >= (res.pagination?.total_pages ?? 1)) break;
        }
        if (active) setError("Message not found");
      } catch (e) { if (active) setError(errorMessage(e)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [id, selected?.id]);

  const retryRow = async (row: OutboxRow) => {
    setRetryingId(row.id);
    try {
      const res = await api.post<OutboxRow>(`/messages/${row.id}/retry`, {});
      if (res.data.status === "sent") {
        toast.success(res.message ?? "Message sent");
      } else {
        toast.error(res.message ?? "Delivery failed");
      }

      if (selected?.id === row.id) {
        setSelected(res.data);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRetryingId(null);
    }
  };

  const cancelRow = async (row: OutboxRow) => {
    if (!(await confirmAction({ title: "Cancel this message?", body: "The sender will skip it.", confirmLabel: "Cancel message", destructive: true }))) return;
    try {
      const res = await api.post<OutboxRow>(`/messages/${row.id}/cancel`, {});
      setSelected(res.data);
      toast.success(res.message ?? "Message cancelled");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const step: NextStep | null = !selected ? null
    : selected.status === "uncertain" ? { title: "Check if this message went out", detail: "The SMS or WhatsApp company gave no clear answer. Look in their records first.", action: "review" }
      : selected.status === "queued" ? { title: "This message waits to go out", detail: "It goes by itself in a few minutes, or send it now.", action: "retry" }
        : canRetry(selected.status) ? { title: "This message did not go out", detail: "Fix the reason below, then try again.", action: "retry" }
          : selected.status === "sent" ? { title: "This message was sent", detail: "Nothing more to do.", action: null, done: true }
            : selected.status === "cancelled" ? { title: "This message is cancelled", detail: "It will not be sent.", action: null, done: true }
              : { title: "This message is going out now", detail: "Open it again in a minute.", action: null };

  return (
    <>
      <RecordDrawer
        open={id !== null}
        loading={loading}
        error={error}
        onOpenChange={(o) => !o && onClose()}
        title={selected ? (EVENT_LABELS[selected.event] ?? selected.event_label ?? selected.event) : ""}
        subtitle={selected ? `${humanise(selected.ref_type)} ${selected.ref_id}` : ""}
        icon={MessageSquareText}
        eyebrow={selected ? channelName(selected.channel) : undefined}
        badge={selected ? <StatusBadge value={selected.status} label={STATUS_LABELS[selected.status]} /> : null}
        facts={selected ? [
          { icon: Phone, label: "To", value: selected.to_phone },
          ...(selected.location_name ? [{ icon: MapPin, label: "Location", value: selected.location_name }] : []),
        ] : undefined}
        figures={selected ? [
          { label: "Made on", value: formatDateTime(selected.created_at), icon: Clock },
          { label: "Sent on", value: selected.sent_at ? formatDateTime(selected.sent_at) : "Not yet", icon: Send },
          { label: "Tries", value: qty(selected.attempts), icon: RotateCw },
        ] : undefined}
        next={selected && step ? <NextStepBanner step={step} action={step.action === "retry" ? (
          <Button disabled={retryingId === selected.id} onClick={() => void retryRow(selected)}><RotateCw className="h-4 w-4" /> Retry now</Button>
        ) : step.action === "review" ? (
          <Button onClick={() => setReview("accepted")}><CheckCircle2 className="h-4 w-4" /> Confirm accepted</Button>
        ) : undefined} /> : undefined}
        side={selected ? <Panel title="Details"><Facts cols={2} items={[
          ["Template", selected.template_name ?? "Plain text"],
          ["Company's number", selected.provider_ref],
        ]} /></Panel> : undefined}
        actions={selected && canRetry(selected.status) ? (
          <Button size="sm" variant="destructiveOutline" onClick={() => void cancelRow(selected)}>Cancel message</Button>
        ) : selected?.status === "uncertain" ? (
          <Button data-keep="" size="sm" variant="outline" onClick={() => setReview("not_accepted")}>Confirm not accepted</Button>
        ) : null}
      >
        {selected && (
          <>
            <DrawerSection title="Message"><p className="whitespace-pre-wrap text-sm">{selected.body}</p></DrawerSection>
            {selected.error && <DrawerSection title="Why it failed"><p className="text-sm text-destructive">{selected.error}</p></DrawerSection>}
          </>
        )}
    </RecordDrawer>
    {review && selected && <ReasonDialog
      title={review === "accepted" ? "The company accepted this message" : "The company did not accept this message"}
      submit="Save"
      label="Note"
      description="Look in the records of the SMS or WhatsApp company first."
      destructive={false}
      onClose={() => setReview(null)}
      onSubmit={async (reason) => {
        const res = await api.post<OutboxRow>(`/messages/${selected.id}/review`, { decision: review, reason });
        setSelected(res.data);
        return res;
      }}
    />}
    </>
  );
}

function SetupPanel({ onTestSent }: { onTestSent: () => void }) {
  const { data, loading, reload } = useFetch<MessageSettings>("/messages/settings");

  const [provider, setProvider] = useState<ProviderKey>("off");
  const [waPhoneId, setWaPhoneId] = useState("");
  const [waToken, setWaToken] = useState("");
  const [smsUrl, setSmsUrl] = useState("");
  const [smsMethod, setSmsMethod] = useState<SmsMethod>("GET");
  const [smsHeader, setSmsHeader] = useState("");
  const [smsKey, setSmsKey] = useState("");
  const [smsSender, setSmsSender] = useState("RVCLTH");
  const [smsIdempotencyHeader, setSmsIdempotencyHeader] = useState("");
  const [events, setEvents] = useState<Record<string, EventSetting>>({});
  const [saving, setSaving] = useState(false);

  // Inline test sender state
  const [testPhone, setTestPhone] = useState("");
  const [testText, setTestText] = useState("Test message from RV Clothing ERP.");
  const [sendingTest, setSendingTest] = useState(false);

  // Preview state
  const [previewEvent, setPreviewEvent] = useState<EventKey>("pos_bill");
  const [previewPhone, setPreviewPhone] = useState("9876543210");
  const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewRequest = useRef(0);
  const configurableEvents = Object.values(events).filter((event) => event.configurable);
  const previewEvents = Object.values(events).filter((event) => event.previewable);
  const activePreviewEvent = events[previewEvent]?.previewable ? previewEvent : previewEvents[0]?.event ?? "";
  const settingsDirty = !!data && (provider !== data.provider || waPhoneId !== (data.wa_phone_number_id ?? "") || !!waToken || smsUrl !== (data.sms_url_template ?? "") || smsMethod !== (data.sms_http_method === "POST_FORM" ? "POST_FORM" : data.sms_http_method === "POST" || data.sms_http_method === "POST_JSON" ? "POST_JSON" : "GET") || smsHeader !== (data.sms_api_key_header ?? "") || !!smsKey || smsSender !== (data.sms_sender_id ?? "RVCLTH") || smsIdempotencyHeader !== (data.sms_idempotency_header ?? "") || JSON.stringify(events) !== JSON.stringify(data.events ?? {}));
  const { markClean: cleanSettings } = useUnsavedChanges(settingsDirty, "message-settings");
  const { markClean: cleanTest } = useUnsavedChanges(!!testPhone || testText !== "Test message from RV Clothing ERP.", "inline-message-test");

  useEffect(() => {
    if (!data) return;
    setProvider(data.provider);
    setWaPhoneId(data.wa_phone_number_id ?? "");
    setWaToken("");
    setSmsUrl(data.sms_url_template ?? "");
    const m = data.sms_http_method === "POST_FORM" ? "POST_FORM" : data.sms_http_method === "POST" || data.sms_http_method === "POST_JSON" ? "POST_JSON" : "GET";
    setSmsMethod(m);
    setSmsHeader(data.sms_api_key_header ?? "");
    setSmsKey("");
    setSmsSender(data.sms_sender_id ?? "RVCLTH");
    setSmsIdempotencyHeader(data.sms_idempotency_header ?? "");
    setEvents(data.events ?? {});
  }, [data]);

  const updateEvent = (ev: EventKey, patch: Partial<EventSetting>) => {
    setEvents((prev) => ({
      ...prev,
      [ev]: { ...prev[ev], ...patch },
    }));
  };

  const insertPlaceholder = (ev: EventKey, placeholder: string) => {
    const cur = events[ev]?.template ?? "";
    const token = `{${placeholder}}`;
    const sep = cur.length > 0 && !cur.endsWith(" ") && !cur.endsWith("{") ? " " : "";
    updateEvent(ev, { template: `${cur}${sep}${token}` });
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        provider,
        wa_phone_number_id: waPhoneId,
        sms_url_template: smsUrl,
        sms_http_method: smsMethod,
        sms_api_key_header: smsHeader,
        sms_sender_id: smsSender,
        sms_idempotency_header: smsIdempotencyHeader,
        events: Object.fromEntries(configurableEvents.map((event) => [event.event, event])),
      };
      if (waToken.trim() !== "") {
        payload.wa_access_token = waToken.trim();
      }
      if (smsKey.trim() !== "") {
        payload.sms_api_key = smsKey.trim();
      }
      await api.put<MessageSettings>("/messages/settings", { ...payload, version: versionOf(data) });
      cleanSettings();
      toast.success("Message settings saved");
      setWaToken("");
      setSmsKey("");
      await reload();
      void runPreview();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const sendInlineTest = async () => {
    if (!testPhone.trim()) {
      toast.error("Enter a 10-digit mobile number to send a test");
      return;
    }
    setSendingTest(true);
    try {
      if (!(await confirmAction({ title: `Send a test to ${testPhone.trim()}?`, body: "The test message goes out at once, the way you saved in Setup.", confirmLabel: "Send test" }))) return;
      const res = await api.post<OutboxRow>("/messages/test", {
        to: testPhone.trim(),
        text: testText.trim() || undefined,
      });
      if (res.data.status === "sent") {
        toast.success(res.message ?? `Sent to ${res.data.to_phone}`);
        cleanTest(); setTestPhone(""); setTestText("Test message from RV Clothing ERP.");
      } else {
        toast.error(res.message ?? "Test message failed");
      }
      onTestSent();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSendingTest(false);
    }
  };

  const runPreview = async (ev: EventKey = activePreviewEvent) => {
    if (!ev) return;
    const request = ++previewRequest.current;
    setPreviewLoading(true);
    try {
      const sampleVars = events[ev]?.sample_vars ?? data?.events?.[ev]?.sample_vars;
      const res = await api.post<PreviewResponse>("/messages/preview", {
        event: ev,
        to: previewPhone,
        vars: sampleVars,
      });
      if (request === previewRequest.current) setPreviewData(res.data);
    } catch (e) {
      if (request === previewRequest.current) toast.error(errorMessage(e));
    } finally {
      if (request === previewRequest.current) setPreviewLoading(false);
    }
  };

  useEffect(() => {
    if (data) {
      void runPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.provider, activePreviewEvent]);

  if (loading && !data) {
    return (
      <div data-list-card="" className="flex items-center justify-center gap-2 rounded-xl border bg-card p-12 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading message settings…
      </div>
    );
  }

  return (
    <div data-list-card="" className="space-y-6 rounded-xl border bg-card p-5 shadow-sm">
      <JobHealthPanel />
      {/* 1. Provider SegmentedControl */}
      <FieldGroup title="How messages are sent" cols={1}>
        <SegmentedControl<ProviderKey>
          ariaLabel="How messages are sent"
          value={provider}
          onChange={setProvider}
          options={[
            { value: "off", label: "Off", hint: "Make and send no messages" },
            { value: "log", label: "Log only", hint: "Save the messages here to check them, but send nothing" },
            { value: "whatsapp_cloud", label: "WhatsApp Cloud", hint: "Send on WhatsApp" },
            { value: "sms_http", label: "SMS", hint: "Send as SMS (MSG91, Fast2SMS, Textlocal)" },
          ]}
        />

        {provider === "off" && (
          <p className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
            Messages are <strong>Off</strong>. Nobody gets a message. Choose <strong>Log only</strong> to see what the messages look like before you send real ones.
          </p>
        )}

        {provider === "log" && (
          <p className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
            With <strong>Log only</strong>, every message is saved under Messages and marked as sent, but nobody gets it. Good for checking the words and for training.
          </p>
        )}
      </FieldGroup>

      {/* 2. Provider-specific fields (only shown for the active provider) */}
      {provider === "whatsapp_cloud" && (
        <FieldGroup
          title="WhatsApp account"
          hint="Copy both values from your WhatsApp account at Meta"
          cols={2}
        >
          <Field
            label="Phone number ID"
            required
            hint="In the Meta Developer Portal, open WhatsApp → API Setup"
          >
            <Input
              className="max-w-xs"
              value={waPhoneId}
              onChange={(e) => setWaPhoneId(e.target.value)}
              placeholder="e.g. 109876543210123"
            />
          </Field>
          <Field
            label="Permanent access token"
            required
            hint={
              data?.wa_access_token_set
                ? `Saved (•••• ${data.wa_access_token_hint}). Leave empty to keep it.`
                : "Kept safely. After saving, only the last 4 characters are shown."
            }
          >
            <Input
              type="password"
              value={waToken}
              onChange={(e) => setWaToken(e.target.value)}
              placeholder={
                data?.wa_access_token_set
                  ? `•••• ${data.wa_access_token_hint}`
                  : "Paste the access token from Meta…"
              }
            />
          </Field>
          <div className="sm:col-span-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            <strong>Give each message a WhatsApp template name below.</strong> A message with an approved template can go out at any time. Without a template, WhatsApp delivers it only if the customer wrote to you in the last 24 hours.
          </div>
        </FieldGroup>
      )}

      {provider === "sms_http" && (
        <FieldGroup
          title="SMS company"
          hint="MSG91, Fast2SMS, Textlocal or another. They give you all the values below."
          cols={2}
        >
          <Field
            label="Web address for sending"
            required
            className="sm:col-span-2"
            hint="Keep {to}, {message} and {sender} in it, and {key} if the company asks for it. The system fills them in."
          >
            <Input
              value={smsUrl}
              onChange={(e) => setSmsUrl(e.target.value)}
              placeholder="https://api.example.com/sms/send?to={to}&message={message}&sender={sender}"
            />
          </Field>
          <Field label="Way of sending" hint="GET or POST, as the SMS company says">
            <SegmentedControl<SmsMethod>
              ariaLabel="Way of sending"
              size="sm"
              value={smsMethod}
              onChange={setSmsMethod}
              options={[
                { value: "GET", label: "GET" },
                { value: "POST_JSON", label: "POST (JSON)" },
                { value: "POST_FORM", label: "POST (Form)" },
              ]}
            />
          </Field>
          <Field label="Sender ID (DLT header)" hint="The approved 6 letters people see as the sender">
            <Input
              className="max-w-[10rem]"
              value={smsSender}
              onChange={(e) => setSmsSender(e.target.value.toUpperCase())}
              placeholder="RVCLTH"
              maxLength={20}
            />
          </Field>
          <Field
            label="Name of the key (API key header)"
            hint="Only if the SMS company asks for it, e.g. authkey"
          >
            <Input
              className="max-w-xs"
              value={smsHeader}
              onChange={(e) => setSmsHeader(e.target.value)}
              placeholder="authkey"
            />
          </Field>
          <Field
            label="Key (API key)"
            hint={
              data?.sms_api_key_set
                ? `Saved (•••• ${data.sms_api_key_hint}). Leave empty to keep it.`
                : "Kept safely. After saving, only the last 4 characters are shown."
            }
          >
            <Input
              type="password"
              value={smsKey}
              onChange={(e) => setSmsKey(e.target.value)}
              placeholder={
                data?.sms_api_key_set
                  ? `•••• ${data.sms_api_key_hint}`
                  : "Paste the key from the SMS company…"
              }
            />
          </Field>
          <Field label="Name that stops double SMS (idempotency header)" hint="Only if the SMS company gives you one">
            <Input className="max-w-xs" value={smsIdempotencyHeader} onChange={(e) => setSmsIdempotencyHeader(e.target.value)} />
          </Field>
        </FieldGroup>
      )}

      {/* 3. Per-event templates */}
      <FieldGroup
        title="Words of each message"
        hint="Click a name in brackets to add it to the message"
        cols={1}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {configurableEvents.map((ev) => {
            const evKey = ev.event;
            return (
              <div key={evKey} className="space-y-3 rounded-lg border bg-muted/15 p-3.5">
                <SwitchRow
                  label={ev.label}
                  hint={ev.description}
                  checked={!!ev.enabled}
                  onChange={(v) => updateEvent(evKey, { enabled: v })}
                />

                <Field label="Message template">
                  <Textarea
                    rows={2}
                    value={ev.template}
                    disabled={!ev.enabled}
                    onChange={(e) => updateEvent(evKey, { template: e.target.value })}
                  />
                </Field>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Add:</span>
                  {ev.placeholders.map((ph) => (
                    <Button
                      key={ph}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!ev.enabled}
                      title={!ev.enabled ? "Switch this message on first" : `Add {${ph}}`}
                      onClick={() => insertPlaceholder(evKey, ph)}
                      className="h-7 px-2 font-mono text-xs"
                    >
                      {`{${ph}}`}
                    </Button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                  <Field
                    label="WhatsApp template name"
                    hint="Empty = plain text"
                  >
                    <Input
                      value={ev.wa_template_name}
                      disabled={!ev.enabled}
                      placeholder="e.g. order_bill_v1"
                      onChange={(e) => updateEvent(evKey, { wa_template_name: e.target.value })}
                    />
                  </Field>
                  <Field label="Language" hint="e.g. en or en_US">
                    <Input
                      className="max-w-[8rem]"
                      value={ev.wa_language}
                      disabled={!ev.enabled}
                      placeholder="e.g. en"
                      onChange={(e) => updateEvent(evKey, { wa_language: e.target.value })}
                    />
                  </Field>
                  <Field label="Order of the values" hint="Names with commas between">
                    <Input
                      value={ev.wa_params}
                      disabled={!ev.enabled}
                      placeholder={ev.placeholders.join(",")}
                      onChange={(e) => updateEvent(evKey, { wa_params: e.target.value })}
                    />
                  </Field>
                </div>

                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPreviewEvent(evKey);
                      if (evKey === activePreviewEvent) void runPreview(evKey);
                    }}
                  >
                    <Eye className="h-3.5 w-3.5" /> Preview {ev.label}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </FieldGroup>

      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button onClick={() => void saveSettings()} disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save message settings
        </Button>
        <span className="text-xs text-muted-foreground">
          Save first, then send a test.
        </span>
      </div>

      {/* 4. Send a test & Preview panel side-by-side */}
      <div className="grid grid-cols-1 gap-4 border-t pt-5 lg:grid-cols-2">
        <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
          <div className="flex items-center gap-2">
            <Send className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold">Send a test message</h3>
          </div>
          <p className="text-xs text-muted-foreground">
            Goes out at once, the way you saved above.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Mobile number (10 digits)" required>
              <PhoneInput value={testPhone} onChange={setTestPhone} />
            </Field>
            <Field label="Test message text">
              <Input
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                placeholder="Test message from RV Clothing ERP"
              />
            </Field>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={sendingTest || provider === "off"}
            onClick={() => void sendInlineTest()}
          >
            {sendingTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send test now
          </Button>
        </div>

        <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold">See how a message looks</h3>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={previewLoading || !activePreviewEvent}
              onClick={() => void runPreview()}
            >
              {previewLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
              Refresh preview
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label="Message">
              <NativeSelect
                value={activePreviewEvent}
                onChange={setPreviewEvent}
                options={previewEvents.map(({ event, label }) => ({ value: event, label: EVENT_LABELS[event] ?? label }))}
              />
            </Field>
            <Field label="Sample mobile">
              <PhoneInput value={previewPhone} onChange={setPreviewPhone} />
            </Field>
          </div>

          {previewData && (
            <div className="space-y-2 text-xs">
              <div className="rounded border bg-card p-2.5">
                <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Message to {previewData.to_phone}
                </span>
                <p className="mt-1 font-medium text-foreground">{previewData.body}</p>
              </div>
              <details className="rounded border bg-card p-2.5 text-xs">
                <summary className="cursor-pointer text-muted-foreground">Details for the SMS or WhatsApp company</summary>
                <div className="mt-2 break-all font-mono text-muted-foreground">
                  <strong>{previewData.request.method}</strong>{" "}
                  {previewData.request.url || "(nothing is sent out)"}
                </div>
                {Object.keys(previewData.request.headers ?? {}).length > 0 && (
                  <pre className="mt-1.5 overflow-x-auto border-t pt-1.5 text-xs text-muted-foreground">
                    {Object.entries(previewData.request.headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join("\n")}
                  </pre>
                )}
                {previewData.request.body !== null && previewData.request.body !== undefined && (
                  <pre className="mt-1.5 max-h-48 overflow-auto border-t pt-1.5 text-xs text-foreground">
                    {JSON.stringify(previewData.request.body, null, 2)}
                  </pre>
                )}
              </details>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TestMessageDialog({ onClose, onSent }: { onClose: () => void; onSent: () => void }) {
  const [to, setTo] = useState("");
  const [text, setText] = useState("Test message from RV Clothing ERP.");
  const [errors, setErrors] = useState<Record<string, string>>({});

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Send a test message" confirmSubmit={{ title: ("Send a test message") + "?", body: "The test message goes to this number, the way you saved in Setup.", confirmLabel: "Send test" }}
      description="The test message goes out at once."
      submitLabel="Send test"
      size="sm"
      onFieldErrors={setErrors}
      onSubmit={async () => {
        const res = await api.post<OutboxRow>("/messages/test", { to, text });
        onSent();
        return res;
      }}
    >
      <Field label="Phone number" required error={errors.to} hint="10-digit Indian mobile number">
        <PhoneInput autoFocus value={to} onChange={setTo} />
      </Field>
      <Field label="Message text" error={errors.text}>
        <Textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2.5 text-xs text-muted-foreground">
        <MessageSquareText className="h-4 w-4 shrink-0" />
        <span>After sending, look under Messages to see if it arrived.</span>
      </div>
    </FormDialog>
  );
}
