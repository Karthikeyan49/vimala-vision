import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, Download, RefreshCw, Save } from "lucide-react";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Screen, TabbedList, FigureRow } from "@/components/erp/Screen";
import { MiniTable, Checks } from "@/components/erp/RecordDrawer";
import { Field } from "@/components/raymond/Field";
import { DateRangeInput, SwitchRow } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { apiBlob } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, humanise, inr, monthStartIso, todayIso } from "@/lib/format";
import { plainNote } from "@/pages/accounts/words";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { versionOf, type VersionMap } from "@/lib/editVersion";

type TallyTab = "export" | "ledgers" | "history";

const VOUCHER_TYPES: { key: string; label: string }[] = [
  { key: "sales", label: "Sales (invoices & counter)" },
  { key: "purchase", label: "Purchases & job-work bills" },
  { key: "receipt", label: "Receipts & advances" },
  { key: "payment", label: "Supplier payments (incl. TDS)" },
  { key: "credit_note", label: "Credit notes & counter returns" },
  { key: "debit_note", label: "Customer & supplier debit notes" },
  { key: "expense", label: "Posted expenses" },
  { key: "contra", label: "Contra transfers" },
  { key: "journal", label: "Journal settlements & voucher credit" },
];

interface MoneyReconciliation {
  account_id: number;
  account: string;
  book_in: number;
  export_in: number;
  difference_in: number;
  book_out: number;
  export_out: number;
  difference_out: number;
}

interface TallyPreviewData {
  from: string;
  to: string;
  types: string[];
  count: number;
  amount: number;
  by_type: Record<string, { count: number; amount: number }>;
  skipped: { number: string; type: string; reason: string }[];
  warnings: string[];
  money_reconciliation?: { accounts: MoneyReconciliation[]; unmapped_sources: Record<string, number> };
  party_reconciliation?: {
    matched_parties: number;
    differences: { party_id: number; party: string; code: string; book_movement: number; export_movement: number; difference: number }[];
  } | null;
  previous_exports: {
    id: number;
    from_date: string;
    to_date: string;
    types: string;
    voucher_count: number;
    total_amount: number;
    created_by_name: string | null;
    created_at: string;
  }[];
  sample: {
    type: string;
    vch: string;
    date: string;
    number: string;
    party: string | null;
    amount: number;
    narration: string;
    bill_references?: string[];
  }[];
}

interface LedgerMappingRow {
  key: string;
  label: string;
  ledger_name: string;
  default: string;
  group: string;
  is_active?: boolean;
}

interface CategoryMappingRow {
  id: number;
  name: string;
  tally_ledger: string | null;
  is_active: boolean;
}

interface LedgersResponse {
  ledgers: LedgerMappingRow[];
  accounts: LedgerMappingRow[];
  categories: CategoryMappingRow[];
  company: string;
  versions: VersionMap;
  can_manage: boolean;
}

interface ExportLogRow {
  id: number;
  from_date: string;
  to_date: string;
  types: string;
  voucher_count: number;
  total_amount: number;
  with_masters: boolean;
  skipped: number;
  created_by_name: string | null;
  created_at: string;
}

export default function TallyExport() {
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<TallyTab>(() => (searchParams.get("open") ? "history" : "export"));

  const [from, setFrom] = useState(() => monthStartIso());
  const [to, setTo] = useState(() => todayIso());
  const [selectedTypes, setSelectedTypes] = useState<string[]>(() => VOUCHER_TYPES.map((t) => t.key));
  const [includeMasters, setIncludeMasters] = useState(true);

  const [preview, setPreview] = useState<TallyPreviewData | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const [company, setCompany] = useState("");
  const [savedCompany, setSavedCompany] = useState("");
  const [canManage, setCanManage] = useState(false);
  const [stdLedgers, setStdLedgers] = useState<LedgerMappingRow[]>([]);
  const [accLedgers, setAccLedgers] = useState<LedgerMappingRow[]>([]);
  const [catLedgers, setCatLedgers] = useState<CategoryMappingRow[]>([]);
  const [mapEdits, setMapEdits] = useState<Record<string, string>>({});
  const [catEdits, setCatEdits] = useState<Record<number, string>>({});
  // The edit lock: the version of each saved ledger name and category, sent back on save.
  const [ledgerVersions, setLedgerVersions] = useState<VersionMap>({});
  const [catVersions, setCatVersions] = useState<VersionMap>({});
  const [savingLedgers, setSavingLedgers] = useState(false);
  const previewIsCurrent = preview?.from === from && preview?.to === to && preview.types.length === selectedTypes.length
    && selectedTypes.every((type) => preview.types.includes(type));

  const historyList = useServerList<ExportLogRow>(listFetcher<ExportLogRow>("/tally/exports"), {
    defaultSort: "exported",
    defaultDir: "desc",
  });

  const loadPreview = useCallback(async () => {
    if (selectedTypes.length === 0) return;
    setLoadingPreview(true);
    try {
      const res = await api.get<TallyPreviewData>("/tally/preview", {
        from,
        to,
        types: selectedTypes.join(","),
      });
      setPreview(res.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingPreview(false);
    }
  }, [from, to, selectedTypes]);

  const loadLedgers = useCallback(async () => {
    try {
      const res = await api.get<LedgersResponse>("/tally/ledgers");
      setCompany(res.data.company ?? "");
      setSavedCompany(res.data.company ?? "");
      setCanManage(res.data.can_manage);
      setStdLedgers(res.data.ledgers ?? []);
      setAccLedgers(res.data.accounts ?? []);
      setCatLedgers(res.data.categories ?? []);
      setMapEdits({});
      const cv: VersionMap = {};
      for (const cat of res.data.categories ?? []) {
        const v = versionOf(cat);
        if (v) cv[String(cat.id)] = v;
      }
      setCatEdits({});
      setCatVersions(cv);
      setLedgerVersions(res.data.versions ?? {});
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    if (tab === "ledgers") void loadLedgers();
  }, [tab, loadLedgers]);

  const toggleType = (key: string, checked: boolean) => {
    setSelectedTypes((prev) => (checked ? Array.from(new Set([...prev, key])) : prev.filter((k) => k !== key)));
  };

  const downloadXml = async () => {
    if (!preview || !previewIsCurrent || preview.count === 0) {
      toast.error("No vouchers in this period to export");
      return;
    }
    setDownloading(true);
    try {
      const qs = new URLSearchParams({
        from,
        to,
        types: selectedTypes.join(","),
        masters: includeMasters ? "1" : "0",
      });
      const blob = await apiBlob(`/tally/export?${qs.toString()}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tally-${from}-to-${to}.xml`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${preview.count} Tally vouchers`);
      void loadPreview();
      historyList.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDownloading(false);
    }
  };

  const saveLedgers = async () => {
    setSavingLedgers(true);
    try {
      const changed = [...Object.keys(mapEdits), ...(company !== savedCompany ? ["company"] : [])];
      await api.put("/tally/ledgers", {
        map: mapEdits,
        categories: catEdits,
        company: company !== savedCompany ? company : undefined,
        versions: Object.fromEntries(changed.map((key) => [key, ledgerVersions[key] ?? 0])),
        category_versions: catVersions,
      });
      toast.success("Tally ledger mapping saved");
      void loadLedgers();
      void loadPreview();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingLedgers(false);
    }
  };

  const historyColumns: Column<ExportLogRow>[] = [
    { key: "id", label: "#", sortKey: "id", render: (r) => <span className="font-mono text-xs">#{r.id}</span> },
    { key: "period", label: "Period", sortKey: "period", render: (r) => `${formatDate(r.from_date)} – ${formatDate(r.to_date)}` },
    {
      key: "types",
      label: "Voucher types",
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.types.split(",").map((t) => (
            <Badge key={t} variant="outline" className="text-xs">
              {humanise(t)}
            </Badge>
          ))}
        </div>
      ),
    },
    { key: "vouchers", label: "Vouchers", align: "right", render: (r) => <span className="font-semibold tabular-nums">{r.voucher_count}</span> },
    { key: "amount", label: "Total value", align: "right", render: (r) => <span className="tabular-nums">{inr(r.total_amount)}</span> },
    { key: "masters", label: "Masters", render: (r) => (r.with_masters ? "Included" : "Vouchers only") },
    { key: "by", label: "Exported by", sortKey: "exported", render: (r) => `${r.created_by_name || "Accounts"} · ${formatDate(r.created_at)}` },
  ];

  return (
    <Screen
      code="AC-10"
      title="Tally Prime / ERP 9 XML Export"
      description="Export balanced Sales, Purchase, Receipt, Payment, Credit/Debit Note and Contra vouchers as Tally Import Data XML, with ledger mapping and re-export guard."
      actions={
        tab === "export" ? (
          <Button onClick={() => void downloadXml()} disabled={downloading || loadingPreview || !previewIsCurrent || !preview || preview.count === 0}>
            <Download className="mr-1.5 h-4 w-4" />
            {downloading ? "Generating XML…" : `Download Tally XML (${preview?.count ?? 0} Vouchers)`}
          </Button>
        ) : tab === "ledgers" && canManage ? (
          <Button onClick={() => void saveLedgers()} disabled={savingLedgers || (!Object.keys(mapEdits).length && !Object.keys(catEdits).length && company === savedCompany)}>
            <Save className="mr-1.5 h-4 w-4" /> {savingLedgers ? "Saving…" : "Save ledger names"}
          </Button>
        ) : null
      }
    >
      {tab !== "history" && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <DateRangeInput
            from={from}
            to={to}
            onChange={(f, t) => {
              setFrom(f);
              setTo(t);
            }}
          />
          <Button size="sm" variant="outline" onClick={() => void loadPreview()} disabled={loadingPreview}>
            <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loadingPreview && "animate-spin")} /> Refresh preview
          </Button>
        </div>
      )}

      {preview && (
        <FigureRow
          items={[
            { label: "Vouchers ready", value: preview.count, tone: preview.count > 0 ? "good" : "default" },
            { label: "Total value", value: inr(preview.amount) },
            {
              label: "Skipped vouchers",
              value: preview.skipped.length,
              tone: preview.skipped.length > 0 ? "warn" : "default",
            },
            {
              label: "Earlier exports of these dates",
              value: preview.previous_exports.length,
              tone: preview.previous_exports.length > 0 ? "warn" : "default",
            },
          ]}
        />
      )}

      {preview && preview.warnings.length > 0 && (
        <div className="rounded-xl border border-warning/50 bg-warning/10 p-3.5 text-sm text-foreground space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-warning" />
            <span>Check before you export</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {preview.warnings.map((w, idx) => (
              <li key={idx}>{w.replace(/^[a-z]+(_[a-z]+)+(?=:)/, (code) => plainNote(code))}</li>
            ))}
          </ul>
        </div>
      )}

      <TabbedList>
        <ListTabs
          ariaLabel="Tally export tabs"
          value={tab}
          onValueChange={(v) => setTab(v as TallyTab)}
          tabs={[
            { value: "export", label: "Export and preview" },
            { value: "ledgers", label: "Ledger names" },
            { value: "history", label: "Export history" },
          ]}
        />

        {tab === "export" && (
          <div data-list-card="" className="bg-card rounded-xl border shadow-sm p-4 space-y-5">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Voucher types to include</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {VOUCHER_TYPES.map((vt) => {
                  const checked = selectedTypes.includes(vt.key);
                  const stat = preview?.by_type[vt.key];
                  return (
                    <label
                      key={vt.key}
                      className={cn(
                        "flex cursor-pointer flex-col justify-between rounded-lg border p-2.5 text-xs transition-colors",
                        checked
                          ? "border-primary bg-primary/5 shadow-xs"
                          : "border-input bg-card hover:border-primary/50 hover:bg-muted/40",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <Checkbox checked={checked} onCheckedChange={(v) => toggleType(vt.key, Boolean(v))} />
                        <span className="font-medium leading-tight">{vt.label}</span>
                      </div>
                      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                        <span>{stat?.count ?? 0} vouchers</span>
                        <span className="font-semibold tabular-nums text-foreground">{inr(stat?.amount ?? 0)}</span>
                      </div>
                    </label>
                  );
                })}
              </div>
              <SwitchRow
                label="Include party and tax ledger masters"
                checked={includeMasters}
                onChange={setIncludeMasters}
              />
            </div>

            <Checks
              items={[
                "Exported vouchers balance to ₹0.00. Review the preview for skipped source records and return settlement differences.",
                "Compare cash and bank movement against the ERP books before importing. Verify bill-wise references in a Tally test company before using the file in your books.",
              ]}
            />

            {preview && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">
                  Voucher preview ({preview.sample.length} of {preview.count} vouchers)
                </h3>
                <MiniTable
                  rows={preview.sample}
                  empty="No vouchers match the selected date range and types."
                  columns={[
                    { label: "Date", render: (v) => <span className="whitespace-nowrap">{formatDate(v.date)}</span> },
                    { label: "Tally voucher", render: (v) => <Badge variant="outline" className="text-xs">{v.vch}</Badge> },
                    { label: "Voucher no", render: (v) => <span className="font-mono text-xs font-semibold">{v.number}</span> },
                    { label: "Party / main ledger", render: (v) => v.party || "—" },
                    { label: "Narration and bill references", render: (v) => <span className="[overflow-wrap:anywhere]">{v.narration}{!!v.bill_references?.length && <small className="block text-xs text-muted-foreground">Bills: {v.bill_references.join(", ")}</small>}</span> },
                    { label: "Amount (₹)", align: "right", render: (v) => <span className="font-semibold">{inr(v.amount)}</span> },
                  ]}
                />
              </div>
            )}
            {!!preview?.money_reconciliation?.accounts.length && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Money account reconciliation</h3>
                <MiniTable rows={preview.money_reconciliation.accounts} columns={[
                  { label: "Account", render: (row) => row.account },
                  { label: "Book receipts", align: "right", render: (row) => inr(row.book_in) },
                  { label: "Exported receipts", align: "right", render: (row) => inr(row.export_in) },
                  { label: "Receipt difference", align: "right", render: (row) => inr(row.difference_in) },
                  { label: "Book payments", align: "right", render: (row) => inr(row.book_out) },
                  { label: "Exported payments", align: "right", render: (row) => inr(row.export_out) },
                  { label: "Payment difference", align: "right", render: (row) => inr(row.difference_out) },
                ]} />
              </div>
            )}
            {preview?.party_reconciliation && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Party book reconciliation</h3>
                <p className="text-sm text-muted-foreground">{preview.party_reconciliation.matched_parties} parties with matching movement.</p>
                {preview.party_reconciliation.differences.length > 0 && (
                  <MiniTable rows={preview.party_reconciliation.differences} columns={[
                    { label: "Party", render: (row) => row.code ? `${row.party} · ${row.code}` : row.party },
                    { label: "Party book movement", align: "right", render: (row) => inr(row.book_movement) },
                    { label: "Exported movement", align: "right", render: (row) => inr(row.export_movement) },
                    { label: "Difference", align: "right", render: (row) => inr(row.difference) },
                  ]} />
                )}
              </div>
            )}
          </div>
        )}

        {tab === "ledgers" && (
          <div data-list-card="" className="bg-card rounded-xl border shadow-sm p-4 space-y-6">
            <div className="max-w-md">
              <Field label="Tally company name" hint="Leave blank to import into whichever company is currently open in Tally.">
                {canManage ? <Input value={company} maxLength={120} onChange={(e) => setCompany(e.target.value)} placeholder="e.g. RV Clothing Co" /> : <p>{company || "Current Tally company"}</p>}
              </Field>
            </div>
            <p className="text-sm text-muted-foreground">Clear a ledger name and save to restore its default. The voucher preview uses the saved mappings.</p>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Sales, purchase, GST and TDS ledgers</h3>
                <MiniTable
                  rows={stdLedgers}
                  columns={[
                    { label: "Entry in this app", render: (l) => <span className="font-medium">{l.label}</span> },
                    { label: "Tally group", render: (l) => <span className="text-xs text-muted-foreground">{l.group}</span> },
                    {
                      label: "Tally ledger name",
                      render: (l) => canManage ? (
                        <Input
                          value={mapEdits[l.key] ?? l.ledger_name}
                          onChange={(e) => setMapEdits((edits) => ({ ...edits, [l.key]: e.target.value }))}
                          className="h-8 text-xs"
                          aria-label={l.label}
                          placeholder={l.default}
                          maxLength={120}
                        />
                      ) : l.ledger_name,
                    },
                  ]}
                />
              </div>

              <div className="space-y-6">
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">Cash and bank ledgers</h3>
                  <MiniTable
                    rows={accLedgers}
                    columns={[
                      { label: "Money account", render: (l) => <span className="font-medium">{l.label}</span> },
                      { label: "Tally group", render: (l) => <span className="text-xs text-muted-foreground">{l.group}</span> },
                      {
                        label: "Tally ledger name",
                        render: (l) => canManage ? (
                          <Input
                            value={mapEdits[l.key] ?? l.ledger_name}
                            onChange={(e) => setMapEdits((edits) => ({ ...edits, [l.key]: e.target.value }))}
                            className="h-8 text-xs"
                            aria-label={l.label}
                            placeholder={l.default}
                            maxLength={120}
                          />
                        ) : l.ledger_name,
                      },
                    ]}
                  />
                </div>

                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">Expense category ledgers</h3>
                  <MiniTable
                    rows={catLedgers}
                    columns={[
                      { label: "Expense category", render: (c) => <span className="font-medium">{c.name}</span> },
                      {
                        label: "Tally ledger name (under Indirect Expenses)",
                        render: (c) => canManage ? (
                          <Input
                            value={catEdits[c.id] ?? c.tally_ledger ?? c.name}
                            onChange={(e) => setCatEdits((edits) => ({ ...edits, [c.id]: e.target.value }))}
                            className="h-8 text-xs"
                            aria-label={c.name}
                            placeholder={c.name}
                            maxLength={120}
                          />
                        ) : c.tally_ledger ?? c.name,
                      },
                    ]}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === "history" && (
          <ListShell
            list={historyList}
            columns={historyColumns}
            empty="No Tally exports recorded yet"
            itemLabel="exports"
          />
        )}
      </TabbedList>
    </Screen>
  );
}
