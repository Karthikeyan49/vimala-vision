import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  CalendarDays, CheckCircle2, Eye, Megaphone, MessageSquareText, Pencil, Plus, RotateCw,
  Send, ShieldAlert, ShieldCheck, Upload, UserCheck, UserRound, Users, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ItemPicker, SchoolSelect, type ItemHit } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { ListTabs } from "@/components/raymond/ListTabs";
import type { ExportSpec } from "@/lib/exportColumns";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { cn } from "@/lib/utils";
import {
  CAMPAIGN_VARS, renderCampaignPreview, type CampaignDetail, type CampaignFilters,
  type CampaignPreview, type CampaignRow, type ContactPrefRow,
} from "../teams/crmHelpers";

type Tab = "campaigns" | "prefs";

interface CampaignSummary {
  counts: Record<string, number>;
}

interface PrefsSummary {
  counts: { all: number; marketing_opted_in: number; service_opted_out: number };
}

interface SchoolGroupOption {
  id: number;
  name: string;
  branch_count?: number;
}

/** TM-11 Campaigns & Consent — segmented WhatsApp/SMS promotions (D12 opt-in, live preview parity, 2-person approve). */
export default function Campaigns() {
  const { can } = useAuth();
  const canManage = can("campaigns.manage");
  const canPrefManage = can(["campaigns.manage", "settings.manage"]);
  const navigate = useNavigate();

  const [params, setParams] = useSearchParams();
  const initialTab = params.get("tab") === "prefs" ? "prefs" : "campaigns";
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  useOpenRedirect((id) => `/teams/campaigns/${id}`);
  const [editingPref, setEditingPref] = useState<ContactPrefRow | "new" | null>(null);



  const setTab = (next: Tab) => {
    setTabState(next);
    const p = new URLSearchParams(params);
    p.set("tab", next);
    p.delete("open");
    setParams(p, { replace: true });
  };



  return (
    <Screen
      code="TM-11"
      title="Campaigns & Consent"
      subtitle="WhatsApp and SMS offers to the people who agreed to get them" description="A campaign goes only to people who said yes to offers. Another person approves it before it is sent."
      actions={
        <>
          <Button asChild variant="outline">
            <Link to="/settings/messages?tab=outbox&event=campaign">
              <MessageSquareText className="h-4 w-4" /> Sent messages
            </Link>
          </Button>
          {canPrefManage && tab === "prefs" && (
            <Button onClick={() => setEditingPref("new")}>
              <Plus className="h-4 w-4" /> Add consent
            </Button>
          )}
          {canManage && tab === "campaigns" && (
            <Button onClick={() => navigate("/teams/campaigns/new")}>
              <Plus className="h-4 w-4" /> New campaign
            </Button>
          )}
        </>
      }
    >
      <div>
        <ListTabs
          ariaLabel="Campaigns and consent sections"
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "campaigns", label: "Campaigns" },
            { value: "prefs", label: "Who agreed" },
          ]}
        />
        {tab === "campaigns" ? (
          <CampaignsTab key={version} />
        ) : (
          <ContactPrefsTab key={version} onEdit={(row) => setEditingPref(row)} />
        )}
      </div>



      {editingPref && (
        <ContactPrefDialog
          existing={editingPref === "new" ? null : editingPref}
          onClose={() => setEditingPref(null)}
          onSaved={() => {
            setEditingPref(null);
            bump();
          }}
        />
      )}
    </Screen>
  );
}

function CampaignsTab() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<CampaignRow, CampaignSummary>(listFetcher("/campaigns"), {
    defaultSort: "created",
    defaultDir: "desc",
    filterKeys: ["status"],
    tabKeys: ["status"],
  });
  const c = list.summary?.counts;

  const columns: Column<CampaignRow>[] = [
    {
      key: "campaign_no",
      label: "Campaign",
      sortKey: "campaign_no",
      render: (r) => (
        <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.campaign_no} · {CHANNEL[r.channel] ?? r.channel}</small></p></div>
      ),
    },
    {
      key: "audience",
      label: "People",
      align: "right",
      render: (r) => (
        <div className="tabular-nums">
          <p className="font-medium">{r.eligible_count} of {r.matched_count}</p>
          {(r.skipped_no_consent > 0 || r.skipped_duplicate > 0) && (
            <p className="text-xs text-muted-foreground">
              {[r.skipped_no_consent > 0 && `${r.skipped_no_consent} did not agree`, r.skipped_duplicate > 0 && `${r.skipped_duplicate} repeated`].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "delivery",
      label: "Delivery",
      align: "right",
      render: (r) => (
        <div className="tabular-nums">
          <p>{r.sent_count} sent</p>
          <p className="text-xs text-muted-foreground">{r.delivered_count} delivered{r.failed_count > 0 && <span className="font-medium text-destructive"> · {r.failed_count} failed</span>}</p>
        </div>
      ),
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => <StatusBadge value={r.status} />,
    },
    {
      key: "created", minor: true,
      label: "Created",
      sortKey: "created",
      render: (r) => <><span className="tabular-nums">{formatDateTime(r.created_at)}</span>{r.created_by_name && <small className="block text-xs text-muted-foreground">by {r.created_by_name}</small>}</>,
    },
    {
      key: "sent",
      label: "Sent",
      sortKey: "sent",
      render: (r) => <><span className="tabular-nums">{r.sent_at ? formatDateTime(r.sent_at) : "—"}</span>{r.approved_by_name && <small className="block text-xs text-muted-foreground">approved by {r.approved_by_name}</small>}</>,
    },
  ];

  return (
    <div>
      <ListTabs ariaLabel="Campaign status" value={list.filters.status === "any" ? "" : list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
        tabs={[
          { value: "", label: "All", count: c?.all },
          { value: "draft", label: "Draft", count: c?.draft },
          { value: "pending_approval", label: "Waiting for approval", count: c?.pending_approval },
          { value: "approved", label: "Ready to send", count: c?.approved },
          { value: "sent", label: "Sent", count: c?.sent },
        ]} />
      <ListShell
        list={list}
        columns={columns}
        itemLabel="campaigns"
        empty="No campaigns created yet"
        searchPlaceholder="Name, number or template…"
        rowHref={(r) => `/teams/campaigns/${r.id}`}
        rowLabel={(r) => r.name}
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(`/teams/campaigns/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {can("campaigns.manage") && r.status === "draft" && <DropdownMenuItem onSelect={() => navigate(`/teams/campaigns/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
        </>}
      />
    </div>
  );
}

const CHANNEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "SMS" };

const CONTACT_PREFS_EXPORT: ExportSpec = {
  key: "contact-prefs",
  title: "Contact preferences",
  columns: [
    { key: "phone", label: "Mobile", value: (r) => (r as ContactPrefRow).phone },
    { key: "person_name", label: "Name", value: (r) => (r as ContactPrefRow).person_name || (r as ContactPrefRow).student_name || (r as ContactPrefRow).party_name || "" },
    { key: "school_name", label: "School", value: (r) => (r as ContactPrefRow).school_name ?? "" },
    { key: "marketing_opt_in", label: "Marketing opt-in", value: (r) => ((r as ContactPrefRow).marketing_opt_in ? "Yes" : "No") },
    { key: "service_opt_in", label: "Service allowed", value: (r) => ((r as ContactPrefRow).service_opt_in ? "Yes" : "No") },
    { key: "source", label: "Source", value: (r) => (r as ContactPrefRow).source },
    { key: "note", label: "Note", value: (r) => (r as ContactPrefRow).note ?? "" },
    { key: "updated_at", label: "Updated", value: (r) => formatDateTime((r as ContactPrefRow).updated_at) },
  ],
};

function ContactPrefsTab({ onEdit }: { onEdit: (row: ContactPrefRow) => void }) {
  const { can } = useAuth();
  const canManage = can(["campaigns.manage", "settings.manage"]);
  const [importOpen, setImportOpen] = useState(false);

  const list = useServerList<ContactPrefRow, PrefsSummary>(listFetcher("/contact-prefs"), {
    defaultSort: "updated",
    defaultDir: "desc",
    filterKeys: ["marketing_opt_in", "service_opt_in", "school_id"],
  });
  const c = list.summary?.counts;

  const consent = list.filters.marketing_opt_in === "1" ? "mkt_in" : list.filters.service_opt_in === "0" ? "svc_out" : "";
  const setConsent = (next: string) => list.setFilters({ marketing_opt_in: next === "mkt_in" ? "1" : "", service_opt_in: next === "svc_out" ? "0" : "" });

  const columns: Column<ContactPrefRow>[] = [
    { key: "phone", label: "Mobile", sortKey: "phone", render: (r) => <span className="tabular-nums">{r.phone}</span> },
    {
      key: "person_name",
      label: "Person",
      sortKey: "person_name",
      render: (r) => (
        <div>
          <p className="font-medium">{r.person_name || r.student_name || r.party_name || "—"}</p>
          <p className="text-xs text-muted-foreground">{[r.school_name, r.source].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    {
      key: "marketing",
      label: "Offers",
      render: (r) => (
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", r.marketing_opt_in ? "border-success/30 bg-success/10 text-success" : "border-border bg-muted text-muted-foreground")}>
          {r.marketing_opt_in ? "Agreed" : "Did not agree"}
        </span>
      ),
    },
    {
      key: "service",
      label: "Bills and alerts",
      render: (r) => (
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", r.service_opt_in ? "border-primary/30 bg-primary/10 text-primary" : "border-destructive/30 bg-destructive/10 text-destructive")}>
          {r.service_opt_in ? "Allowed" : "Stopped"}
        </span>
      ),
    },
    { key: "note", label: "Note", render: (r) => <span className="text-xs text-muted-foreground">{r.note ?? "—"}</span> },
    { key: "updated", label: "Updated", sortKey: "updated", render: (r) => <span className="tabular-nums">{formatDateTime(r.updated_at)}</span> },
  ];

  return (
    <div className="space-y-4">
      <FigureRow
        className="[&>*:last-child:nth-child(odd)]:col-span-2"
        items={[
          { label: "People", value: c?.all ?? "—", sub: "with a recorded answer", icon: Users },
          { label: "Agreed to offers", value: c?.marketing_opted_in ?? "—", tone: "good", sub: "campaigns go to them", icon: UserCheck },
          {
            label: "Stopped bills and alerts",
            sub: "no bills or delivery messages",
            icon: ShieldAlert,
            value: c?.service_opted_out ?? "—",
            tone: (c?.service_opted_out ?? 0) > 0 ? "warn" : "default",
          },
        ]}
      />

      <ListShell
        list={list}
        columns={columns}
        itemLabel="contacts"
        empty="No people here"
        searchPlaceholder="Search phone or name…"
        onRowClick={canManage ? onEdit : undefined}
        rowLabel={(r) => r.person_name || r.phone}
        rowActions={canManage ? (r) => <DropdownMenuItem onSelect={() => onEdit(r)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem> : undefined}
        mainFilter={
          <NativeSelect aria-label="Consent" value={consent} onChange={setConsent} placeholder="Everyone"
            options={[{ value: "mkt_in", label: "Agreed to offers" }, { value: "svc_out", label: "Stopped bills and alerts" }]} />
        }
        moreFilters={
          <SchoolSelect create={false} aria-label="Filter by school" value={list.filters.school_id ? Number(list.filters.school_id) : null}
            onChange={(id) => list.setFilter("school_id", id ? String(id) : "")} placeholder="Any school" />
        }
        toolbar={<>
          {canManage && <Button type="button" size="sm" variant="outline" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4" /> Import CSV</Button>}
          <ListExport spec={CONTACT_PREFS_EXPORT} list={list} />
        </>}
      />

      {importOpen && (
        <ImportPrefsDialog
          onClose={() => setImportOpen(false)}
          onImported={() => {
            setImportOpen(false);
            list.reload();
          }}
        />
      )}

      <Checks
        items={[
          "Offers go only to numbers that said yes. A number with no recorded answer gets no offers.",
          "Bills, advance receipts and delivery messages are sent unless the person stopped them.",
        ]}
      />
    </div>
  );
}

export function CampaignDrawer({
  id, onClose, onChanged, onEdit,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (c: CampaignDetail) => void;
}) {
  const { user, role, can } = useAuth();
  const canManage = can("campaigns.manage");
  const canApprove = can("campaigns.approve");
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const { data: camp, loading, error, reload } = useRecord<CampaignDetail>("/campaigns", id);
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  const loadPreview = async (campId: number) => {
    setPreviewLoading(true);
    try {
      const r = await api.get<CampaignPreview>(`/campaigns/${campId}/preview`);
      setPreview(r.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPreviewLoading(false);
    }
  };

  useEffect(() => {
    setPreview(null);
    if (id) void loadPreview(id);
  }, [id]);

  const refresh = () => {
    void reload();
    if (id) void loadPreview(id);
    onChanged();
  };

  const runAction = async (path: string, msg: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await api.post(path, body);
      toast.success(msg);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const filterChips = useMemo(() => {
    if (!camp?.filters) return [];
    const f = camp.filters;
    const out: string[] = [];
    if (f.school_id) out.push(`School #${f.school_id}`);
    if (f.school_group_id) out.push(`School group #${f.school_group_id}`);
    if (f.class_name) out.push(`Class: ${f.class_name}`);
    if (f.gender) out.push(`Gender: ${f.gender}`);
    if (f.bought_item_id) out.push(`Item #${f.bought_item_id}`);
    if (f.season) out.push(`Season: ${f.season}`);
    if (f.last_bought_after) out.push(`Bought ≥ ${formatDate(f.last_bought_after)}`);
    if (f.last_bought_before) out.push(`Bought ≤ ${formatDate(f.last_bought_before)}`);
    return out;
  }, [camp]);

  const ownCampaign = !!camp && camp.created_by === user?.user_id && !isOwner;
  const matched = preview?.summary?.matched ?? camp?.matched_count ?? 0;
  const eligible = preview?.summary?.eligible ?? camp?.eligible_count ?? 0;
  const at = camp?.status === "sending" ? 3 : ["draft", "pending_approval", "approved", "sent"].indexOf(camp?.status ?? "");
  const step: NextStep | null = !camp ? null
    : camp.status === "draft" ? { title: "Check the message and the people, then ask for approval", detail: `${qty(eligible)} people will get it.`, action: canManage ? "submit" : null }
      : camp.status === "pending_approval" ? { title: "This campaign waits for approval", detail: "Approve it, or send it back with a reason.", action: canApprove ? "approve" : null }
        : camp.status === "approved" ? { title: "Ready to send", detail: `It goes to ${qty(eligible)} people who agreed to offers.`, action: canManage ? "send" : null }
          : camp.status === "cancelled" ? { title: "This campaign is cancelled", detail: "Nothing will be sent.", action: null, done: true }
            : camp.status === "sent" ? { title: `Sent to ${qty(camp.sent_count)} people`, detail: camp.failed_count > 0 ? `${qty(camp.failed_count)} failed. You can try those again.` : "Nothing more to do.", action: null, done: camp.failed_count === 0 }
              : { title: statusLabel(camp.status), detail: "The messages are on their way.", action: null };

  const showPreviewRows = (camp?.recipients?.length ?? 0) === 0 ? (preview?.recipients ?? []) : [];

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      title={camp?.name ?? "Campaign"}
      icon={Megaphone}
      eyebrow="Campaign"
      badge={camp && <StatusBadge value={camp.status} />}
      subtitle={camp && `${camp.campaign_no} · ${CHANNEL[camp.channel] ?? camp.channel}`}
      facts={camp ? [
        { icon: UserRound, label: "Made by", value: camp.created_by_name ?? "—" },
        { icon: CalendarDays, label: "Made on", value: formatDateTime(camp.created_at) },
        ...(camp.sent_at ? [{ icon: Send, label: "Sent on", value: formatDateTime(camp.sent_at) }] : []),
      ] : undefined}
      figures={camp ? [
        { label: "People found", value: qty(matched), sub: "by the filters", icon: Users },
        { label: "Will get it", value: qty(eligible), sub: "agreed to offers", icon: UserCheck },
        { label: "Sent", value: qty(camp.sent_count), sub: `${qty(camp.delivered_count)} delivered`, icon: Send },
        { label: "Failed", value: qty(camp.failed_count), sub: `${qty(camp.queued_count)} waiting to go`, icon: XCircle, tone: camp.failed_count > 0 ? "warn" : "default" },
      ] : undefined}
      next={camp && step ? <NextStepBanner step={step} action={step.action === "submit" ? (
        <Button disabled={busy} onClick={() => void runAction(`/campaigns/${camp.id}/submit`, "Submitted for approval")}><Send className="h-4 w-4" /> Submit for approval</Button>
      ) : step.action === "approve" ? (
        <Button
          disabled={busy || ownCampaign}
          title={ownCampaign ? "Two-person rule: another approver must approve this campaign" : undefined}
          onClick={() => void confirmAction({
            title: "Approve this campaign?",
            body: `${camp.campaign_no} will become ready to send.`,
            confirmLabel: "Approve",
          }).then((ok) => ok && runAction(`/campaigns/${camp.id}/approve`, "Campaign approved"))}
        ><ShieldCheck className="h-4 w-4" /> Approve</Button>
      ) : step.action === "send" ? (
        <Button disabled={busy} onClick={() => void confirmAction({
          title: "Send campaign now?",
          body: `Send ${camp.campaign_no} to ${preview?.summary.eligible ?? camp.eligible_count} people who agreed to offers.`,
          confirmLabel: "Send now",
        }).then((ok) => ok && runAction(`/campaigns/${camp.id}/send`, "Campaign sent"))}><Megaphone className="h-4 w-4" /> Send now</Button>
      ) : undefined} /> : undefined}
      side={camp ? <>
        <Panel title="Details"><Facts cols={2} items={[
          ["Did not agree", preview?.summary?.skipped_no_consent ?? camp.skipped_no_consent],
          ["Repeated numbers", preview?.summary?.skipped_duplicate ?? camp.skipped_duplicate],
          ["WhatsApp template", camp.template_name],
          ["Asked for approval", camp.submitted_at ? formatDateTime(camp.submitted_at) : null],
          ["Approved by", camp.approved_by_name],
          ["Approved on", camp.approved_at ? formatDateTime(camp.approved_at) : null],
          ["Who it is for", filterChips.length ? filterChips.join(" · ") : "Everyone"],
        ]} /></Panel>
        {camp.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{camp.notes}</p></Panel>}
      </> : undefined}
      actions={camp && <>
        {canApprove && camp.status === "pending_approval" && <Button data-keep="" size="sm" variant="outline" disabled={busy || ownCampaign}
          title={ownCampaign ? "Two-person rule: another approver must review this campaign" : undefined} onClick={() => setRejectOpen(true)}><XCircle className="h-4 w-4" /> Reject / Send back</Button>}
        {canManage && camp.status === "draft" && <Button size="sm" variant="outline" onClick={() => onEdit(camp)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {canManage && camp.failed_count > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction(`/campaigns/${camp.id}/retry`, "Failed messages retried")}><RotateCw className="h-4 w-4" /> Retry failed ({camp.failed_count})</Button>}
        <Button size="sm" variant="outline" disabled={previewLoading} onClick={() => void loadPreview(camp.id)}><Eye className="h-4 w-4" /> Refresh preview</Button>
        {(canManage || canApprove) && camp.status !== "sent" && camp.status !== "cancelled" && <Button size="sm" variant="destructiveOutline" disabled={busy} onClick={() => void confirmAction({
          title: "Cancel campaign?",
          body: `${camp.campaign_no} will be cancelled and will not be sent.`,
          confirmLabel: "Cancel campaign",
          destructive: true,
        }).then((ok) => ok && runAction(`/campaigns/${camp.id}/cancel`, "Campaign cancelled"))}><XCircle className="h-4 w-4" /> Cancel campaign</Button>}
      </>}
    >
      {camp && (
        <>
          {at >= 0 && <Pipeline title="Campaign progress" label="Campaign progress" steps={[["draft", "Draft"], ["pending_approval", "Approval"], ["approved", "Ready"], ["sent", "Sent"]].map(([key, title], i) => ({
            key, title, state: i < at || camp.status === "sent" ? "done" as const : i === at ? "current" as const : "todo" as const,
          }))} />}
          {camp.status === "draft" && (camp as CampaignDetail & { rejected_reason?: string | null }).rejected_reason && (
            <p className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Sent back to draft: {(camp as CampaignDetail & { rejected_reason?: string | null }).rejected_reason}
            </p>
          )}
          {camp.status === "pending_approval" && camp.created_by === user?.user_id && !isOwner && (
            <p className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Two-person control: you created this campaign, so another user with approval rights must approve it before sending.
            </p>
          )}

          <DrawerSection title="Message"><p className="whitespace-pre-wrap text-sm">{camp.template_body}</p></DrawerSection>

          {(camp.recipients?.length ?? 0) > 0 ? (
            <DrawerSection title={`People (${camp.recipients.length})`}>
              <MiniTable
                rows={camp.recipients}
                columns={[
                  { label: "Person", render: (r) => (
                    <div>
                      <p className="font-medium">{r.person_name ?? "—"}</p>
                      <p className="text-xs tabular-nums text-muted-foreground">{r.phone}</p>
                    </div>
                  ) },
                  { label: "School and class", render: (r) => (
                    <span className="text-xs">{[r.school_name, r.class_name].filter(Boolean).join(" · ") || (r.season ? "" : "—")}{r.season && <span className="block whitespace-nowrap text-muted-foreground">{r.season}</span>}</span>
                  ) },
                  { label: "Message", render: (r) => <p className="text-xs max-w-xs">{r.rendered_body}</p> },
                  { label: "Status", render: (r) => (
                    <div className="space-y-0.5">
                      <StatusBadge value={r.status} />
                      {r.skip_reason && <p className="text-xs text-muted-foreground">{r.skip_reason}</p>}
                      {r.error && <p className="text-xs text-destructive">{r.error}</p>}
                    </div>
                  ) },
                  {
                    label: "",
                    align: "right",
                    render: (r) => canManage && r.id && r.status === "sent" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => void runAction(`/campaigns/${camp.id}/recipients/${r.id}/delivered`, "Marked delivered")}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Mark delivered
                      </Button>
                    ),
                  },
                ]}
              />
            </DrawerSection>
          ) : (
            <DrawerSection
              title={preview ? `People who will get it (${preview.summary.eligible} of ${preview.summary.matched})` : "People who will get it"}
            >
              <MiniTable
                rows={showPreviewRows}
                empty={previewLoading ? "Finding people…" : "The filters found nobody."}
                columns={[
                  { label: "Person", render: (r) => (
                    <div>
                      <p className="font-medium">{r.person_name ?? "—"}</p>
                      <p className="text-xs tabular-nums text-muted-foreground">{r.phone}</p>
                    </div>
                  ) },
                  { label: "School and class", render: (r) => (
                    <span className="text-xs">{[r.school_name, r.class_name].filter(Boolean).join(" · ") || (r.season ? "" : "—")}{r.season && <span className="block whitespace-nowrap text-muted-foreground">{r.season}</span>}</span>
                  ) },
                  { label: "Message", render: (r) => <p className="text-xs max-w-xs">{r.rendered_body}</p> },
                  { label: "Will it go?", render: (r) => (
                    <div>
                      <StatusBadge value={r.status} />
                      {r.skip_reason && <p className="text-xs text-muted-foreground">{r.skip_reason}</p>}
                    </div>
                  ) },
                ]}
              />
            </DrawerSection>
          )}
        </>
      )}
      {camp && rejectOpen && (
        <ReasonDialog
          title={`Send back ${camp.campaign_no} to draft`}
          description="Say what has to be fixed before it can be approved."
          submit="Send back to draft"
          destructive
          label="Reason"
          onClose={() => setRejectOpen(false)}
          onSubmit={async (reason) => {
            const r = await api.post(`/campaigns/${camp.id}/reject`, { reason });
            setRejectOpen(false);
            refresh();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

export interface CampaignForm {
  id?: number;
  version?: number;
  name: string;
  channel: "whatsapp" | "sms";
  template_name: string;
  template_body: string;
  notes: string;
  school_id: number | null;
  school_group_id: number | null;
  class_name: string;
  gender: string;
  bought_item_id: number | null;
  bought_item_label: string | null;
  season: string;
  last_bought_after: string;
  last_bought_before: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const blankCampaignForm = (): CampaignForm => ({
  name: "",
  channel: "whatsapp",
  template_name: "",
  template_body: "Dear {name}, {school} {class} uniform sets for {season} are ready at RV Clothing!",
  notes: "",
  school_id: null,
  school_group_id: null,
  class_name: "",
  gender: "",
  bought_item_id: null,
  bought_item_label: null,
  season: "2026-27",
  last_bought_after: "",
  last_bought_before: "",
});

// eslint-disable-next-line react-refresh/only-export-components
export const campaignToForm = (c: CampaignDetail): CampaignForm => ({
  id: c.id,
  version: c.version,
  name: c.name,
  channel: c.channel,
  template_name: c.template_name ?? "",
  template_body: c.template_body,
  notes: c.notes ?? "",
  school_id: c.filters?.school_id ?? null,
  school_group_id: c.filters?.school_group_id ?? null,
  class_name: c.filters?.class_name ?? "",
  gender: c.filters?.gender ?? "",
  bought_item_id: c.filters?.bought_item_id ?? null,
  bought_item_label: c.filters?.bought_item_id ? `Item #${c.filters.bought_item_id}` : null,
  season: c.filters?.season ?? "",
  last_bought_after: c.filters?.last_bought_after ?? "",
  last_bought_before: c.filters?.last_bought_before ?? "",
});

export function CampaignFormDialog({
  form, setForm, onSaved,
}: {
  form: CampaignForm;
  setForm: (f: CampaignForm | null) => void;
  onSaved: (c?: CampaignRow) => void;
}) {
  const groups = useFetch<SchoolGroupOption[]>("/school-groups");
  const set = <K extends keyof CampaignForm>(k: K, v: CampaignForm[K]) => setForm({ ...form, [k]: v });

  const liveSample = useMemo(
    () => renderCampaignPreview(form.template_body, { class: form.class_name || "Class 6", season: form.season || "2026-27" }),
    [form.template_body, form.class_name, form.season],
  );

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? "Edit campaign" : "New campaign"}
      description="Write the message and choose who gets it. Only people who agreed to offers get it. After you save, you see the list of people."
      size="xl"
      submitLabel={form.id ? "Save campaign" : "Create draft"}
      disabled={!form.name.trim() || !form.template_body.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const filters: CampaignFilters = {
          school_id: form.school_id,
          school_group_id: form.school_group_id,
          class_name: form.class_name.trim() || null,
          gender: form.gender || null,
          bought_item_id: form.bought_item_id,
          season: form.season.trim() || null,
          last_bought_after: form.last_bought_after || null,
          last_bought_before: form.last_bought_before || null,
        };
        const payload = {
          version: form.version,
          name: form.name.trim(),
          channel: form.channel,
          template_name: form.template_name.trim() || null,
          template_body: form.template_body.trim(),
          filters,
          notes: form.notes.trim() || null,
        };
        const r = form.id
          ? await api.put<CampaignRow>(`/campaigns/${form.id}`, payload)
          : await api.post<CampaignRow>("/campaigns", payload, { idempotencyKey });
        onSaved(r.data);
        return r;
      }}
    >
      <FieldGroup title="Campaign" cols={3}>
        <Field label="Campaign name" required className="sm:col-span-2">
          <Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. 2026-27 Back-to-School Reminder" />
        </Field>
        <Field label="Channel">
          <SegmentedControl
            size="sm"
            value={form.channel}
            onChange={(v) => set("channel", v)}
            ariaLabel="Channel"
            options={[
              { value: "whatsapp", label: "WhatsApp" },
              { value: "sms", label: "SMS" },
            ]}
          />
        </Field>
      </FieldGroup>

      <FieldGroup title="Message" cols={1}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Add a word that changes:</span>
          {CAMPAIGN_VARS.map((tok) => (
            <Button
              key={tok}
              type="button"
              size="sm"
              variant="outline"
              className="h-6 px-2 text-xs font-mono"
              onClick={() => set("template_body", `${form.template_body} {${tok}}`.trim())}
            >
              {`{${tok}}`}
            </Button>
          ))}
        </div>
        <Field label="Message" required>
          <Textarea rows={3} value={form.template_body} onChange={(e) => set("template_body", e.target.value)} />
        </Field>
        <div className="rounded-lg border bg-muted/25 p-2.5 text-xs">
          <span className="font-semibold uppercase tracking-wider text-muted-foreground">How it looks: </span>
          <span className="font-medium text-foreground">{liveSample}</span>
        </div>
      </FieldGroup>

      <FieldGroup title="Who gets it" cols={3}>
        <Field label="School">
          <SchoolSelect
            value={form.school_id}
            onChange={(id) =>
              setForm({
                ...form,
                school_id: id,
                school_group_id: id ? null : form.school_group_id,
                bought_item_id: null,
                bought_item_label: null,
              })
            }
            placeholder="Any school"
          />
        </Field>
        <Field label="School group">
          <RecordCombobox
            value={form.school_group_id ? String(form.school_group_id) : ""}
            onChange={(v) => {
              const gid = v ? Number(v) : null;
              setForm({
                ...form,
                school_group_id: gid,
                school_id: gid ? null : form.school_id,
              });
            }}
            placeholder="Any group"
            searchPlaceholder="Search school group…"
            options={[{ value: "", label: "Any group" }, ...(groups.data ?? []).map((g) => ({ value: String(g.id), label: g.name }))]}
          />
        </Field>
        <Field label="Season">
          <Input className="max-w-[10rem]" value={form.season} onChange={(e) => set("season", e.target.value)} placeholder="e.g. 2026-27" />
        </Field>
        <Field label="Class">
          <Input className="max-w-[10rem]" value={form.class_name} onChange={(e) => set("class_name", e.target.value)} placeholder="e.g. Class 6" />
        </Field>
        <Field label="Gender">
          <ChoiceChips
            allowClear
            value={form.gender}
            onChange={(v) => set("gender", String(v))}
            options={[
              { value: "male", label: "Boys / Male" },
              { value: "female", label: "Girls / Female" },
            ]}
          />
        </Field>
        <Field label="Bought this item before">
          <ItemPicker
            value={form.bought_item_id}
            selectedLabel={form.bought_item_label}
            schoolId={form.school_id}
            onChange={(it: ItemHit | null) => {
              setForm({
                ...form,
                bought_item_id: it?.id ?? null,
                bought_item_label: it ? `${it.sku} · ${it.name}` : null,
              });
            }}
            placeholder="Any uniform item"
          />
        </Field>
        <Field label="Last bought after">
          <DateInput value={form.last_bought_after} presets={[]} onChange={(v) => set("last_bought_after", v)} />
        </Field>
        <Field label="Last bought before">
          <DateInput value={form.last_bought_before} presets={[]} onChange={(v) => set("last_bought_before", v)} />
        </Field>
      </FieldGroup>

      <FieldGroup title="More details" cols={1} collapsible summary="WhatsApp template name, notes">
        <Field label="WhatsApp template name">
          <Input className="max-w-xs" value={form.template_name} onChange={(e) => set("template_name", e.target.value)} placeholder="e.g. uniform_season_open" />
        </Field>
        <Field label="Notes for your team">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Exclude walk-in only buyers" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function ContactPrefDialog({
  existing, onClose, onSaved,
}: {
  existing: ContactPrefRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [phone, setPhone] = useState(existing?.phone ?? "");
  const [personName, setPersonName] = useState(existing?.person_name ?? "");
  const [schoolId, setSchoolId] = useState<number | null>(existing?.school_id ?? null);
  const [marketingOptIn, setMarketingOptIn] = useState(existing?.marketing_opt_in ?? true);
  const [serviceOptIn, setServiceOptIn] = useState(existing?.service_opt_in ?? true);
  const [source, setSource] = useState(existing?.source ?? "counter");
  const [note, setNote] = useState(existing?.note ?? "");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={existing ? `Consent of ${existing.phone}` : "Add consent"}
      size="md"
      submitLabel="Save"
      disabled={!phone.trim()}
      onSubmit={async () => {
        const body = {
          phone: phone.trim(),
          person_name: personName.trim() || null,
          school_id: schoolId,
          marketing_opt_in: marketingOptIn,
          service_opt_in: serviceOptIn,
          source,
          note: note.trim() || null,
        };
        const r = existing
          ? await api.put("/contact-prefs", body)
          : await api.post("/contact-prefs", body);
        onSaved();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Mobile number (10 digits)" required>
          <PhoneInput value={phone} disabled={!!existing} onChange={setPhone} />
        </Field>
        <Field label="Name of the person or parent">
          <Input value={personName} onChange={(e) => setPersonName(e.target.value)} placeholder="e.g. Rajeshwari" />
        </Field>
        <Field label="School">
          <SchoolSelect value={schoolId} onChange={setSchoolId} placeholder="Search school…" />
        </Field>
        <Field label="Where they said it">
          <NativeSelect
            value={source}
            onChange={setSource}
            options={[
              { value: "counter", label: "Counter / POS" },
              { value: "whatsapp", label: "WhatsApp" },
              { value: "website", label: "Website" },
              { value: "lead", label: "Field / Lead" },
              { value: "import", label: "Import" },
              { value: "manual", label: "Manual" },
            ]}
          />
        </Field>
      </div>
      <SwitchRow
        label="Agreed to offers"
        hint="WhatsApp and SMS campaigns may go to this number"
        checked={marketingOptIn}
        onChange={setMarketingOptIn}
      />
      <SwitchRow
        label="Bills and alerts allowed"
        hint="Counter bills, advance receipts, refunds and delivery alerts"
        checked={serviceOptIn}
        onChange={setServiceOptIn}
      />
      <Field label="Note">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Parent opted in during school stall admission" />
      </Field>
    </FormDialog>
  );
}

function parsePrefsCsv(text: string, schoolId: number | null, defaultOptIn: boolean) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: { phone: string; person_name?: string; school_id?: number | null; marketing_opt_in: boolean; service_opt_in: boolean; note?: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    if (i === 0 && /phone|mobile/i.test(cols[0] ?? "")) continue;
    const phone = cols[0] ?? "";
    if (!phone) continue;
    const mktRaw = (cols[2] ?? "").toLowerCase();
    const svcRaw = (cols[3] ?? "").toLowerCase();
    out.push({
      phone,
      person_name: cols[1] || undefined,
      school_id: schoolId,
      marketing_opt_in: mktRaw === "" ? defaultOptIn : ["1", "yes", "y", "true", "opt-in"].includes(mktRaw),
      service_opt_in: svcRaw === "" ? true : !["0", "no", "n", "false", "opt-out"].includes(svcRaw),
      note: cols[4] || undefined,
    });
  }
  return out;
}

function ImportPrefsDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const [csvText, setCsvText] = useState("");
  const [defaultOptIn, setDefaultOptIn] = useState(true);

  const parsed = useMemo(() => parsePrefsCsv(csvText, schoolId, defaultOptIn), [csvText, schoolId, defaultOptIn]);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Import consent from a CSV file"
      description="Upload a CSV file or paste rows: phone, name, marketing_opt_in (yes/no), service_opt_in (yes/no), note."
      size="md"
      submitLabel={`Import ${parsed.length} contact${parsed.length === 1 ? "" : "s"}`}
      disabled={parsed.length === 0}
      onSubmit={async () => {
        const r = await api.post("/contact-prefs/import", { rows: parsed });
        onImported();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Default school (optional)">
          <SchoolSelect value={schoolId} onChange={setSchoolId} placeholder="None" />
        </Field>
        <Field label="Upload CSV file">
          <Input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const reader = new FileReader();
              reader.onload = () => setCsvText(String(reader.result ?? ""));
              reader.readAsText(f);
            }}
          />
        </Field>
      </div>
      <SwitchRow
        label="Count as agreed when the file does not say"
        checked={defaultOptIn}
        onChange={setDefaultOptIn}
      />
      <Field label="CSV rows" required hint="Example: 9842012345, Rajeshwari, yes, yes, Stall form">
        <Textarea
          rows={6}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          placeholder={"phone,name,marketing_opt_in,service_opt_in,note\n9842012345,Rajeshwari,yes,yes,School stall"}
        />
      </Field>
    </FormDialog>
  );
}
