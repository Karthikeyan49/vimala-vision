import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Activity, ArrowLeftRight, CalendarDays, ChevronRight, FileText, HardDrive,
  History, LayoutGrid, Mail, MapPin, Pencil, Phone,
  Plus, Printer, Radar, RefreshCw, ShieldCheck, UserRound, Wifi, Wrench,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatCard } from "@/components/StatCard";
import { BrandLogo } from "@/components/BrandLogo";
import { documentApi } from "@/lib/api/mptv/documents";
import { operatorApi } from "@/lib/api/mptv/operators";
import { loadCompanyProfile } from "@/lib/companyProfile";
import { printOperatorSheet } from "@/lib/operatorPrint";
import { SectionEditDialog, type SectionField } from "@/components/SectionEditDialog";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { IssueHistoryPanel } from "@/components/IssueHistoryPanel";
import { PaginationBar } from "@/components/PaginationBar";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { OperatorDocuments, OPERATOR_PHOTO_SLOT, OPERATOR_UPLOAD_SLOTS } from "@/components/OperatorDocuments";
import { inventoryStatusLabel } from "@/pages/Machines";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { dash, formatDate, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { OperatorDocuments as OperatorDocumentsStatus } from "@/types/mptv/documents";
import type { OperatorDetail as OperatorDetailType } from "@/types/mptv/operators";
import "./OperatorDetail.css";


/**
 * What each card's own Edit button opens.
 *
 * A card may only write the fields it displays, so these lists deliberately
 * mirror the <Field> rows above them one for one. The header's Edit Operator
 * still opens the whole record as a page; this is the "that one line is wrong"
 * path, done without leaving the page you are reading.
 */
const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

const SECTIONS = {
  personal: {
    title: "Personal Information",
    icon: UserRound,
    fields: [
      { key: "contact_person", label: "Contact person" },
      { key: "email", label: "Email", type: "email" as const },
      { key: "phone", label: "Phone", type: "tel" as const },
    ],
    // Service incharge is a lookup, not a text box; it stays on the full form
    // rather than shipping an employee picker into every card dialog.
    note: "The service incharge is set on the full operator form.",
  },
  address: {
    title: "Address Information",
    icon: MapPin,
    fields: [
      { key: "address", label: "Address", type: "textarea" as const, rows: 2 },
      { key: "city", label: "City" },
      { key: "taluk", label: "Taluk" },
      { key: "district", label: "District" },
      { key: "state", label: "State" },
      { key: "pincode", label: "Pincode", inputMode: "numeric" as const, maxLength: 6 },
    ],
  },
  network: {
    title: "Network IDs",
    icon: Wifi,
    fields: [
      { key: "code", label: "TCCL" },
      { key: "tic_id", label: "TIC" },
      { key: "bsnl_id", label: "BSNL" },
      { key: "tcoa_id", label: "TCOA" },
      { key: "railwire_id", label: "RailWire" },
      { key: "network_name", label: "Network name" },
    ],
  },
  kyc: {
    title: "KYC Information",
    icon: ShieldCheck,
    fields: [
      { key: "aadhaar_no", label: "Aadhaar", inputMode: "numeric" as const, maxLength: 14 },
      { key: "pan_no", label: "PAN", maxLength: 10 },
      { key: "date_of_birth", label: "Date of birth", type: "date" as const },
      {
        key: "blood_group", label: "Blood group", type: "select" as const,
        options: BLOOD_GROUPS.map((g) => ({ value: g, label: g })),
      },
    ],
  },
} satisfies Record<string, { title: string; icon: LucideIcon; fields: SectionField[]; note?: string }>;

type SectionKey = keyof typeof SECTIONS;

const TABS = [
  { key: "information", label: "Information", icon: UserRound },
  { key: "documents", label: "Documents", icon: FileText },
  { key: "service", label: "Service History", icon: History },
  { key: "boxes", label: "Boxes and ONTs", icon: HardDrive },
  { key: "activity", label: "Activity", icon: Activity },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export default function OperatorDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [operator, setOperator] = useState<OperatorDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>("information");
  const documentPanel = useRef<HTMLDivElement>(null);
  // Which card's Edit was pressed. One dialog for the page, not one per card.
  const [section, setSection] = useState<SectionKey | null>(null);
  // What the documents panel last reported as filed. The photo in the header is
  // whatever the newest `operator_photo` in here is, so uploading one in the
  // Documents tab changes the header at once, with no reload.
  const [filed, setFiled] = useState<OperatorDocumentsStatus | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const photoId = filed?.documents.find((d) => d.category === OPERATOR_PHOTO_SLOT.key)?.attachment_id ?? null;
  const operatorId = operator?.id ?? null;

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      setOperator((await operatorApi.get(id)).data ?? null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load this operator");
      setOperator(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setTab("information");
    setFiled(null);
    void load();
  }, [load]);

  // The photo sits behind the bearer token, so it cannot be an <img src> of the
  // API URL — it is fetched with the token and shown from a blob URL, which is
  // revoked when the photo changes or the page goes away.
  useEffect(() => {
    if (!operatorId || !photoId) { setPhotoUrl(null); return; }
    let dead = false;
    let made: string | null = null;
    documentApi.operatorDocBlob(operatorId, photoId)
      .then((url) => { if (dead) URL.revokeObjectURL(url); else { made = url; setPhotoUrl(url); } })
      .catch(() => { if (!dead) setPhotoUrl(null); });
    return () => { dead = true; if (made) URL.revokeObjectURL(made); };
  }, [operatorId, photoId]);

  const printSheet = async () => {
    if (!operator) return;
    setPrinting(true);
    try {
      const [company, documents, photo] = await Promise.all([
        loadCompanyProfile(),
        filed ? Promise.resolve(filed) : documentApi.operatorDocs(operator.id).then((r) => r.data).catch(() => null),
        photoUrl ? blobUrlToDataUrl(photoUrl).catch(() => null) : Promise.resolve(null),
      ]);
      await printOperatorSheet({
        operator, company, photo, documents,
        unitStatus: (status) => inventoryStatusLabel(status as Parameters<typeof inventoryStatusLabel>[0], "stock"),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not prepare the print view");
    } finally {
      setPrinting(false);
    }
  };

  if (loading) return <LoadingState />;

  if (!operator) {
    return (
      <div className="operator-empty-state">
        <h1>Operator details unavailable</h1>
        <p>The record may have been removed or could not be loaded.</p>
        <div><Button onClick={() => void load()}>Try again</Button><Button variant="outline" onClick={() => navigate("/operators")}>Back to Operators</Button></div>
      </div>
    );
  }

  const units = operator.units ?? [];
  const replacements = operator.replacements ?? [];
  const nameParts = operator.name.trim().split(/\s+/).filter(Boolean);
  const initials = `${nameParts[0]?.[0] ?? "O"}${nameParts.length > 1 ? nameParts.at(-1)?.[0] ?? "" : ""}`.toUpperCase();
  const phone = operator.phone?.replace(/[^+\d]/g, "");
  const email = operator.email?.trim();
  const location = [operator.area, operator.city].filter(Boolean).join(", ");
  const hasCoordinates = Number.isFinite(Number(operator.latitude)) && Number.isFinite(Number(operator.longitude));
  const mapUrl = hasCoordinates ? `https://www.google.com/maps/search/?api=1&query=${operator.latitude},${operator.longitude}` : undefined;
  const edit = () => navigate(`/operators/${operator.id}/edit`);

  const documents = (
    <section className="operator-panel operator-documents-panel" ref={documentPanel}>
      <PanelHeading icon={FileText} title="Documents" action={
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="operator-add-document"><Plus /> Add Document</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {OPERATOR_UPLOAD_SLOTS.map((slot) => (
              <DropdownMenuItem key={slot.key} onSelect={() => {
                const input = documentPanel.current?.querySelector<HTMLInputElement>(`input[data-document-category="${slot.key}"]`);
                if (input && !input.disabled) input.click();
                else toast.info("Document controls are loading");
              }}>{slot.label}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      } />
      <div className="operator-document-body"><OperatorDocuments key={operator.id} operatorId={operator.id} compact onDocsChange={setFiled} /></div>
    </section>
  );

  return (
    <div className="operator-detail">
      <header className="operator-profile">
        <svg className="operator-profile-waves" viewBox="0 0 600 190" fill="none" aria-hidden="true">
          {Array.from({ length: 18 }, (_, index) => <path key={index} d={`M0 ${105 + index * 3} C100 ${-25 + index * 4}, 155 ${195 - index}, 280 ${95 + index * 2} S430 ${-35 + index * 4}, 600 ${30 + index * 4}`} />)}
        </svg>
        <div className="operator-profile-toolbar">
          <nav className="operator-breadcrumb" aria-label="Breadcrumb">
            <button onClick={() => navigate("/operators")}><LayoutGrid /> Operators</button>
            <ChevronRight aria-hidden />
            <span aria-current="page">Operator {operator.code || operator.operator_code}</span>
          </nav>
          <div className="operator-toolbar-actions">
            <Button size="sm" variant="outline" disabled={printing} onClick={() => void printSheet()}><Printer /> {printing ? "Preparing…" : "Print"}</Button>
            <Button size="sm" onClick={edit}><Pencil /> Edit Operator</Button>
          </div>
        </div>

        <div className="operator-profile-main">
          <div className="operator-avatar" aria-label={photoUrl ? `Photo of ${operator.name}` : `Initials for ${operator.name}`}>
            {photoUrl ? <img src={photoUrl} alt="" /> : initials}
          </div>
          <div className="operator-identity">
            <div className="operator-record-state">
              <span>{operator.code || operator.operator_code}</span>
              <Badge className={cn("border capitalize", statusClass(operator.status))}>{humanise(operator.status)}</Badge>
            </div>
            <h1>{operator.name}</h1>
            <div className="operator-location"><MapPin aria-hidden /><span>Hub {dash(operator.hub_name)}</span><span aria-hidden>·</span><span>{location || "Location not recorded"}</span></div>
            <div className="operator-contact-strip">
              <ContactItem icon={Phone} label="Call" value={dash(operator.phone)} href={phone ? `tel:${phone}` : undefined} />
              <ContactItem icon={Mail} label="Email" value={dash(email)} href={email ? `mailto:${email}` : undefined} />
              <ContactItem icon={MapPin} label="Location" value={location || "Not recorded"} href={mapUrl} external />
              <ContactItem icon={CalendarDays} label="Date of birth" value={formatDate(operator.date_of_birth)} />
            </div>
          </div>
          <div className="operator-profile-aside">
            {/* The company's mark on the record, top right — the same logo as
                the sidebar and the printed operator sheet. */}
            <div className="operator-brand"><BrandLogo className="operator-brand-logo" /></div>
            <p className="operator-motto">“Connecting people,<br /> powering homes”</p>
            <button className="operator-executive" disabled={!operator.service_incharge_id} onClick={() => navigate(`/employees/${operator.service_incharge_id}`)}>
              <span className="operator-executive-icon"><UserRound aria-hidden /></span>
              <span><span className="operator-executive-label">Field Technician</span><strong>{operator.service_incharge_name || "Not assigned"}</strong></span>
              {operator.service_incharge_id > 0 && <ChevronRight className="operator-executive-arrow" aria-hidden />}
            </button>
          </div>
        </div>
      </header>

      <div className="operator-overview-stats">
        <StatCard title="STB count" value={(operator.stb_count ?? 0).toLocaleString("en-IN")} subtitle={`${operator.setup_box_count ?? 0} setup box · ${operator.internet_count ?? 0} internet`} icon={Radar} accent="sky" subtitleColor="muted" />
        <StatCard title="Boxes and ONTs with them" value={units.length.toLocaleString("en-IN")} subtitle={units.length ? "Numbered stock units currently held" : "Nothing sold to them yet"} icon={HardDrive} accent="violet" subtitleColor="muted" />
        <StatCard title="Box adjustments" value={replacements.length.toLocaleString("en-IN")} subtitle={replacements.length ? `${replacements.filter((item) => item.mode === "cash").length} paid in cash` : "None on record"} icon={ArrowLeftRight} accent="teal" subtitleColor="muted" />
        <StatCard title="Service calls" value={(operator.service_stats?.total ?? 0).toLocaleString("en-IN")} subtitle={operator.service_stats?.open ? `${operator.service_stats.open} still open` : `${operator.service_stats?.resolved ?? 0} resolved, none open`} icon={Wrench} accent="amber" subtitleColor="muted" />
      </div>

      <div className="operator-workspace">
        <Tabs value={tab} onValueChange={(value) => setTab(value as TabKey)} className="operator-tabs">
          <TabsList className="operator-tab-list" aria-label="Operator details">
            {TABS.map(({ key, label, icon: Icon }) => <TabsTrigger key={key} value={key}><Icon aria-hidden />{label}</TabsTrigger>)}
          </TabsList>
          <TabsContent value="information">
            <div className="operator-information-grid">
              <InformationCard title="Personal Information" icon={UserRound} onEdit={() => setSection("personal")}>
                <Field label="Contact person" value={dash(operator.contact_person)} />
                <Field label="Email" value={dash(email)} />
                <Field label="Phone" value={dash(operator.phone)} />
                <Field label="Field Technician" value={dash(operator.service_incharge_name)} />
              </InformationCard>
              <InformationCard title="Address Information" icon={MapPin} onEdit={() => setSection("address")}>
                <Field label="Address" value={dash(operator.address)} />
                <Field label="City" value={dash(operator.city)} />
                <Field label="Taluk" value={dash(operator.taluk)} />
                <Field label="District" value={dash(operator.district)} />
                <Field label="State" value={dash(operator.state)} />
                <Field label="Pincode" value={dash(operator.pincode)} />
              </InformationCard>
              <InformationCard title="Network IDs" icon={Wifi} onEdit={() => setSection("network")}>
                <Field label="TCCL" value={dash(operator.code)} />
                <Field label="TIC" value={dash(operator.tic_id)} />
                <Field label="BSNL" value={dash(operator.bsnl_id)} />
                <Field label="TCOA" value={dash(operator.tcoa_id)} />
                <Field label="RailWire" value={dash(operator.railwire_id)} />
                <Field label="Network name" value={dash(operator.network_name)} />
              </InformationCard>
              <InformationCard title="KYC Information" icon={ShieldCheck} onEdit={() => setSection("kyc")}>
                <Field label="Aadhaar" value={dash(operator.aadhaar_no)} />
                <Field label="PAN" value={dash(operator.pan_no)} />
                <Field label="Date of birth" value={formatDate(operator.date_of_birth)} />
                <Field label="Blood group" value={dash(operator.blood_group)} />
              </InformationCard>
            </div>
            <details className="operator-panel operator-connections">
              <summary><Wifi aria-hidden /> Connection counts & dates <ChevronRight aria-hidden /></summary>
              <dl className="operator-connection-grid">
                <Field label="STB count" value={String(operator.stb_count ?? 0)} />
                <Field label="Setup box count" value={String(operator.setup_box_count ?? 0)} />
                {(operator.internet_breakdown ?? []).map((row) => <Field key={row.provider} label={row.provider} value={row.count.toLocaleString("en-IN")} />)}
                <Field label="Internet total" value={String(operator.internet_count ?? 0)} />
                {/* Counts, not dates.
                    Activated and deactivated are HOW MANY connections are live
                    and how many were switched off — the two numbers the form
                    asks for. The activation/deactivation DATES sat directly
                    under them reading as more of the same, so a panel of counts
                    ended in two figures that were not counts at all. */}
                <Field label="Activated" value={String(operator.activated_count ?? 0)} />
                <Field label="Deactivated" value={String(operator.deactivated_count ?? 0)} />
                <Field label="Added" value={formatDate(operator.created_at)} />
              </dl>
            </details>
          </TabsContent>
          <TabsContent value="documents">{documents}</TabsContent>
          <TabsContent value="service"><IssueHistoryPanel operatorId={operator.id} /></TabsContent>
          <TabsContent value="boxes"><EquipmentPanel operator={operator} /></TabsContent>
          <TabsContent value="activity"><ActivityPanel operator={operator} /></TabsContent>
        </Tabs>

        <aside className="operator-sidebar">
          {tab !== "documents" && documents}
        </aside>
      </div>

      {/* One dialog for the page, driven by whichever card was pressed. Mounting
          one per card would be five dialogs sitting in the tree for a control
          used on almost none of them. */}
      {section && (
        <SectionEditDialog
          open
          onOpenChange={(next) => { if (!next) setSection(null); }}
          title={SECTIONS[section].title}
          icon={SECTIONS[section].icon}
          description={
            "note" in SECTIONS[section] && SECTIONS[section].note
              ? (SECTIONS[section] as { note: string }).note
              : "Changes apply everywhere this operator appears."
          }
          fields={SECTIONS[section].fields}
          record={operator as unknown as Record<string, unknown>}
          onSave={async (patch) => {
            // Only this card's keys are sent, so a card can never overwrite a
            // field it did not show. Blank clears; the server reads "" as such.
            await operatorApi.update(operator.id, patch);
            toast.success(`${SECTIONS[section].title} updated`);
            await load();
          }}
        />
      )}
    </div>
  );
}

/** An object URL turned into a data URL, which a separate print document can embed. */
async function blobUrlToDataUrl(url: string): Promise<string> {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function LoadingState() {
  return <div className="operator-detail space-y-4" aria-label="Loading operator"><Skeleton className="h-7 w-56" /><Skeleton className="h-40 w-full rounded-xl" /><div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-24" />)}</div><Skeleton className="h-96 w-full rounded-xl" /></div>;
}

function PanelHeading({ icon: Icon, title, action }: { icon: LucideIcon; title: string; action?: ReactNode }) {
  return <div className="operator-panel-heading"><h2><Icon aria-hidden /> {title}</h2>{action}</div>;
}

function ContactItem({ icon: Icon, label, value, href, external }: { icon: LucideIcon; label: string; value: string; href?: string; external?: boolean }) {
  const content = <><span className="operator-contact-icon"><Icon aria-hidden /></span><span className="operator-contact-text"><strong>{value}</strong><span>{label}</span></span></>;
  return href ? <a className="operator-contact-item" href={href} target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined}>{content}</a> : <div className="operator-contact-item">{content}</div>;
}

function InformationCard({ title, icon: Icon, onEdit, children }: { title: string; icon: LucideIcon; onEdit: () => void; children: ReactNode }) {
  return <section className="operator-panel operator-information-card"><div className="operator-panel-heading"><h2><span className="operator-card-icon"><Icon aria-hidden /></span>{title}</h2><Button variant="outline" size="sm" onClick={onEdit}><Pencil aria-hidden /> Edit</Button></div><dl className="operator-fields">{children}</dl></section>;
}

function Field({ label, value }: { label: string; value: string }) {
  return <div className="operator-field"><dt>{label}</dt><dd>{value}</dd></div>;
}

function EquipmentPanel({ operator }: { operator: OperatorDetailType }) {
  const navigate = useNavigate();
  const units = operator.units ?? [];
  // An operator with hundreds of boxes used to render every one of them into
  // the page. The heading still counts them ALL — the pager changes what is
  // drawn, never what the total says.
  //
  // The picker is back now that cards keep their own remembered size: choosing
  // 25 boxes here no longer resizes every record list in the app, which is the
  // reason it was left off before.
  const paging = useCardPagedRows(units);

  return (
    <section className="operator-panel operator-equipment">
      <PanelHeading icon={HardDrive} title={`Boxes and ONTs with this operator (${units.length})`} />
      <ScrollableX>
        <table className="w-full text-sm">
          <thead><tr>{["ID", "Serial number", "Stock name", "Status"].map((label) => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>
            {units.length === 0 && <EmptyTableRow colSpan={4} message="No boxes or ONTs have been sold to this operator" />}
            {paging.rows.map((unit) => (
              <tr key={unit.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/machines/${unit.id}`))}>
                <td>{unit.machine_id}</td>
                <td>{dash(unit.serial_no)}</td>
                <td>{dash(unit.name || [unit.make, unit.model].filter(Boolean).join(" "))}</td>
                <td><Badge className={cn("border capitalize", statusClass(unit.status))}>{inventoryStatusLabel(unit.status, "stock")}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableX>
      {paging.total > CARD_PAGE_SIZES[0] && (
        <PaginationBar
          page={paging.page}
          totalPages={paging.totalPages}
          total={paging.total}
          onPage={paging.setPage}
          perPage={paging.size}
          onPerPage={paging.setSize}
          sizes={CARD_PAGE_SIZES}
          itemLabel="boxes"
        />
      )}
    </section>
  );
}

function ActivityPanel({ operator }: { operator: OperatorDetailType }) {
  const replacements = operator.replacements ?? [];
  return <section className="operator-panel"><PanelHeading icon={Activity} title="Activity" /><ol className="operator-activity">{operator.updated_at && <li><RefreshCw /><div><strong>Operator record updated</strong><time>{formatDate(operator.updated_at)}</time></div></li>}{operator.service_stats?.last_raised && <li><Wrench /><div><strong>Latest service call raised</strong><time>{formatDate(operator.service_stats.last_raised)}</time></div></li>}{replacements.map((replacement) => <li key={replacement.id}><ArrowLeftRight /><div><strong>{replacement.mode === "swap" ? "Box replaced" : "Cash adjustment recorded"}</strong><p>{replacement.notes || (replacement.mode === "swap" ? `${dash(replacement.old_code)} → ${dash(replacement.new_code)}` : inr(replacement.cash_amount))}</p><time>{formatDate(replacement.replaced_on)}</time></div></li>)}<li><UserRound /><div><strong>Operator added</strong><time>{formatDate(operator.created_at)}</time></div></li></ol></section>;
}
