import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, Download, Info, RefreshCw } from "lucide-react";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Screen, TabbedList, FigureRow } from "@/components/erp/Screen";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field } from "@/components/raymond/Field";
import { MoneyInput, MonthInput } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { apiBlob } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, todayIso } from "@/lib/format";
import { monthWord } from "@/pages/accounts/words";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { toast } from "sonner";
import { SalesByShop } from "./SalesByShop";

type GstTab = "gstr1" | "gstr3b" | "purchase_register" | "sales_by_shop";
type Gstr1Section = "b2b" | "b2cl" | "b2cs" | "cdnr" | "cdnur" | "hsn" | "docs";

interface TaxHeads {
  taxable?: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess?: number;
}

const TAX_HEADS = ["igst", "cgst", "sgst"] as const;
type TaxHead = typeof TAX_HEADS[number];

interface WorksheetInput {
  opening_itc: number;
  adjustment: number;
  reason: string;
  version: number;
  entered_by: number;
  entered_by_name: string | null;
  approved_at: string | null;
  approved_by_name: string | null;
  approved_opening_itc: number | null;
  approved_adjustment: number | null;
  pending: boolean;
}

interface Worksheet {
  inputs: Partial<Record<TaxHead, WorksheetInput>>;
  document_itc: TaxHeads;
  adjusted_itc: TaxHeads;
  pending_review: number;
  can_manage: boolean;
  user_id: number;
}

interface Gstr1SectionData {
  rows: Record<string, unknown>[];
  totals: Record<string, number>;
}

interface Gstr1Response {
  month: string;
  from: string;
  to: string;
  business_state: string;
  b2cl_limit: number;
  sections: Record<Gstr1Section, Gstr1SectionData>;
  net: { taxable: number; igst: number; cgst: number; sgst: number; tax: number };
  warnings: { level: "warn" | "info"; doc: string; message: string }[];
  tool_columns: Record<Gstr1Section, { label: string; key: string }[]>;
}

interface Gstr3bResponse {
  month: string;
  from: string;
  to: string;
  outward: {
    a_taxable: { taxable: number; igst: number; cgst: number; sgst: number; cess: number };
    b_zero_rated: { taxable: number; igst: number };
    c_nil_exempt: { taxable: number };
    d_reverse_charge: { taxable: number; igst: number; cgst: number; sgst: number };
    e_non_gst: { taxable: number };
  };
  inter_state_unregistered: { pos: string; place_of_supply: string; taxable: number; igst: number }[];
  itc: {
    a5_all_other: TaxHeads;
    b2_reversed_others: TaxHeads;
    c_net: TaxHeads;
    d_ineligible: TaxHeads;
  };
  tax_payable: {
    liability: TaxHeads;
    itc_used: {
      igst: { igst: number; cgst: number; sgst: number };
      cgst: { igst: number; cgst: number };
      sgst: { igst: number; sgst: number };
    };
    cash: TaxHeads;
    cash_total: number;
    itc_carried: TaxHeads;
  };
  output_tax: number;
  input_tax: number;
  worksheet?: Worksheet;
  warnings: { level: string; message: string }[];
}

interface PurchaseRegisterRow {
  kind: "bill" | "expense" | "debit_note";
  doc_id: number;
  doc_no: string;
  doc_date: string;
  party_name: string;
  gstin: string;
  bill_type: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  total: number;
  eligible: boolean;
  sign: number;
  source_bill_no?: string | null;
  itc_review?: string | null;
  itc_reversal?: TaxHeads;
}

interface PurchaseRegisterResponse {
  month: string;
  rows: PurchaseRegisterRow[];
  totals: {
    itc: TaxHeads;
    reversal: TaxHeads;
    blocked: TaxHeads;
    taxable: number;
  };
  warnings: { level: string; message: string }[];
}

const SECTION_LABELS: { key: Gstr1Section; label: string }[] = [
  { key: "b2b", label: "B2B (Registered)" },
  { key: "b2cl", label: "B2CL (> ₹1L Inter-state)" },
  { key: "b2cs", label: "B2CS (Small & Counter)" },
  { key: "cdnr", label: "CDNR (Reg. Notes)" },
  { key: "cdnur", label: "CDNUR (Unreg. Notes)" },
  { key: "hsn", label: "HSN Summary" },
  { key: "docs", label: "13 · Document Series" },
];

export default function GstReturns() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [month, setMonth] = useState(() => {
    const m = searchParams.get("month") || searchParams.get("open");
    return m && /^\d{4}-\d{2}$/.test(m) ? m : todayIso().slice(0, 7);
  });
  const [tab, setTab] = useState<GstTab>("gstr1");
  const [section, setSection] = useState<Gstr1Section>("b2b");

  const [gstr1, setGstr1] = useState<Gstr1Response | null>(null);
  const [gstr3b, setGstr3b] = useState<Gstr3bResponse | null>(null);
  const [pr, setPr] = useState<PurchaseRegisterResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r1, r3b, rPr] = await Promise.all([
        api.get<Gstr1Response>("/gst/gstr1", { month }),
        api.get<Gstr3bResponse>("/gst/gstr3b", { month }),
        api.get<PurchaseRegisterResponse>("/gst/purchase-register", { month }),
      ]);
      setGstr1(r1.data);
      setGstr3b(r3b.data);
      setPr(rPr.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const downloadCsv = async (path: string, filename: string) => {
    try {
      const blob = await apiBlob(path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const activeSectionData = gstr1?.sections[section];
  const activeCols = gstr1?.tool_columns[section] ?? [];
  const allWarnings = [...(gstr1?.warnings ?? []), ...(gstr3b?.warnings ?? [])];

  return (
    <Screen
      code="AC-09"
      title="GST Returns (GSTR-1, GSTR-3B & ITC)"
      description="Monthly GSTR-1 sections in GST Offline Tool CSV layout, GSTR-3B outward & ITC set-off worksheet, and Purchase ITC Register."
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 shadow-sm">
        <Field label="Return month">
          <MonthInput
            value={month}
            onChange={(v) => {
              setMonth(v);
              setSearchParams({ month: v }, { replace: true });
            }}
          />
        </Field>
      </div>
      {gstr1?.month === month && gstr3b?.month === month && (
        <FigureRow
          items={[
            { label: "Net taxable sales", value: inr(gstr1.net.taxable), sub: "GSTR-1" },
            { label: "GST on sales", value: inr(gstr3b.output_tax), sub: "GSTR-3B table 3.1", tone: "warn" },
            { label: "Net input credit (ITC)", value: inr(gstr3b.input_tax), sub: "GSTR-3B table 4(C)", tone: "good" },
            {
              label: "Tax to pay in cash",
              value: inr(gstr3b.tax_payable.cash_total),
              sub: "GSTR-3B table 6.1",
              tone: gstr3b.tax_payable.cash_total > 0 ? "warn" : "good",
            },
          ]}
        />
      )}

      {allWarnings.length > 0 && (
        <div className="rounded-xl border border-warning/50 bg-warning/10 p-3.5 text-sm text-foreground space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-warning" />
            <span>Check before filing ({allWarnings.length})</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {allWarnings.map((w, idx) => (
              <li key={idx}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      <TabbedList>
        <ListTabs
          ariaLabel="GST return tabs"
          value={tab}
          onValueChange={(v) => setTab(v as GstTab)}
          tabs={[
            { value: "gstr1", label: "GSTR-1 (sales)" },
            { value: "gstr3b", label: "GSTR-3B (month summary)" },
            { value: "purchase_register", label: "Purchase register (ITC)", count: pr?.rows.length },
            { value: "sales_by_shop", label: "Sales by shop (auditor sheet)" },
          ]}
        />
        <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        {tab === "gstr1" && gstr1 && (
          <div className="p-4 space-y-4">
            {/* Section Selector Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex flex-wrap gap-1.5">
                {SECTION_LABELS.map((s) => {
                  const sec = gstr1.sections[s.key];
                  const count = sec.totals.documents ?? sec.totals.total ?? sec.rows.length;
                  return (
                    <Button
                      key={s.key}
                      size="sm"
                      variant={section === s.key ? "default" : "outline"}
                      onClick={() => setSection(s.key)}
                    >
                      {s.label}
                      <Badge variant="secondary" className="ml-1.5 text-xs">
                        {count}
                      </Badge>
                    </Button>
                  );
                })}
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void downloadCsv(
                    `/gst/gstr1?month=${encodeURIComponent(month)}&section=${section}&format=csv`,
                    `gstr1-${section}-${month}.csv`,
                  )
                }
              >
                <Download className="mr-1.5 h-3.5 w-3.5" /> Download {section.toUpperCase()} CSV (Offline Tool)
              </Button>
            </div>

            {/* Section Totals Bar */}
            {activeSectionData && section !== "docs" && (
              <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-muted/20 px-4 py-2 text-sm">
                <span>
                  Taxable: <strong>{inr(activeSectionData.totals.taxable ?? 0)}</strong>
                </span>
                <span>
                  IGST: <strong>{inr(activeSectionData.totals.igst ?? 0)}</strong>
                </span>
                <span>
                  CGST: <strong>{inr(activeSectionData.totals.cgst ?? 0)}</strong>
                </span>
                <span>
                  SGST: <strong>{inr(activeSectionData.totals.sgst ?? 0)}</strong>
                </span>
                {section === "hsn" && (
                  <span>
                    Total quantity: <strong>{activeSectionData.totals.qty ?? 0}</strong>
                  </span>
                )}
              </div>
            )}

            {/* Section Table in Offline Tool Column Order */}
            {activeSectionData && (
              <MiniTable
                key={`${tab}-${section}`}
                rows={activeSectionData.rows}
                defaultSort={
                  activeCols.some((c) => c.key === "doc_date")
                    ? "doc_date"
                    : activeCols.some((c) => c.key === "ref_date")
                      ? "ref_date"
                      : null
                }
                defaultDir="desc"
                empty={`No rows in GSTR-1 ${section.toUpperCase()} for ${monthWord(month)}.`}
                columns={activeCols.map((c) => ({
                  label: c.label,
                  sortKey: c.key === "doc_date" || c.key === "ref_date" ? c.key : undefined,
                  sortValue:
                    c.key === "doc_date" || c.key === "ref_date"
                      ? (r) => (r[c.key] as string | null | undefined)
                      : undefined,
                  align: ["doc_value", "taxable", "igst", "cgst", "sgst", "cess", "total_value", "qty", "rate", "total", "cancelled"].includes(c.key)
                    ? "right"
                    : "left",
                  render: (r) => {
                    const val = r[c.key];
                    if (val === null || val === undefined || val === "") return "—";
                    if (["doc_value", "taxable", "igst", "cgst", "sgst", "cess", "total_value"].includes(c.key)) {
                      return inr(Number(val));
                    }
                    if (c.key === "doc_date" || c.key === "ref_date") return formatDate(String(val));
                    return String(val);
                  },
                }))}
              />
            )}
          </div>
        )}

        {tab === "gstr3b" && gstr3b?.month === month && (
          <div className="p-4 space-y-6">
            {/* Table 3.1 */}
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">3.1 Details of Outward Supplies and Inward Supplies Liable to Reverse Charge</h3>
              <MiniTable
                rows={[
                  {
                    nature: "(a) Outward taxable supplies (other than zero rated, nil rated and exempted)",
                    ...gstr3b.outward.a_taxable,
                  },
                  {
                    nature: "(b) Outward taxable supplies (zero rated)",
                    taxable: gstr3b.outward.b_zero_rated.taxable,
                    igst: gstr3b.outward.b_zero_rated.igst,
                    cgst: 0,
                    sgst: 0,
                  },
                  {
                    nature: "(c) Other outward supplies (Nil rated, exempted)",
                    taxable: gstr3b.outward.c_nil_exempt.taxable,
                    igst: 0,
                    cgst: 0,
                    sgst: 0,
                  },
                  {
                    nature: "(d) Inward supplies (liable to reverse charge)",
                    ...gstr3b.outward.d_reverse_charge,
                  },
                  {
                    nature: "(e) Non-GST outward supplies",
                    taxable: gstr3b.outward.e_non_gst.taxable,
                    igst: 0,
                    cgst: 0,
                    sgst: 0,
                  },
                ]}
                columns={[
                  { label: "Nature of Supplies", render: (r) => <span className="font-medium">{r.nature}</span> },
                  { label: "Total Taxable Value (₹)", align: "right", render: (r) => inr(r.taxable) },
                  { label: "Integrated Tax / IGST (₹)", align: "right", render: (r) => inr(r.igst) },
                  { label: "Central Tax / CGST (₹)", align: "right", render: (r) => inr(r.cgst) },
                  { label: "State/UT Tax / SGST (₹)", align: "right", render: (r) => inr(r.sgst) },
                ]}
              />
            </div>

            {/* Table 3.2 */}
            {gstr3b.inter_state_unregistered.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">3.2 Inter-State Supplies made to Unregistered Persons</h3>
                <MiniTable
                  rows={gstr3b.inter_state_unregistered}
                  columns={[
                    { label: "Place of Supply (State/UT)", render: (r) => r.place_of_supply },
                    { label: "Total Taxable Value (₹)", align: "right", render: (r) => inr(r.taxable) },
                    { label: "Amount of Integrated Tax / IGST (₹)", align: "right", render: (r) => inr(r.igst) },
                  ]}
                />
              </div>
            )}

            {/* Table 4 Eligible ITC */}
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">4. Eligible Input Tax Credit (ITC)</h3>
              <MiniTable
                rows={[
                  { head: "(A)(5) All other ITC (Supplier bills & GST expenses)", ...gstr3b.itc.a5_all_other },
                  { head: "(B)(2) ITC Reversed — Others (supplier debit notes)", ...gstr3b.itc.b2_reversed_others },
                  { head: "(C) Net ITC Available [(A) − (B)]", ...gstr3b.itc.c_net, bold: true },
                  { head: "(D) Ineligible / Blocked Credit (Section 17(5) / missing GSTIN)", ...gstr3b.itc.d_ineligible },
                ] as { head: string; igst: number; cgst: number; sgst: number; bold?: boolean }[]}
                columns={[
                  {
                    label: "Details",
                    render: (r) => <span className={r.bold ? "font-bold text-foreground" : "font-medium"}>{r.head}</span>,
                  },
                  { label: "IGST (₹)", align: "right", render: (r) => <span className={r.bold ? "font-bold" : ""}>{inr(r.igst)}</span> },
                  { label: "CGST (₹)", align: "right", render: (r) => <span className={r.bold ? "font-bold" : ""}>{inr(r.cgst)}</span> },
                  { label: "SGST (₹)", align: "right", render: (r) => <span className={r.bold ? "font-bold" : ""}>{inr(r.sgst)}</span> },
                ]}
              />
            </div>

            {gstr3b.worksheet && (
              <section aria-labelledby="gst-worksheet-title" className="space-y-3">
                <h3 id="gst-worksheet-title" className="text-sm font-semibold">Opening ITC and adjustments</h3>
                <p className="text-sm text-muted-foreground">
                  The cash estimate uses the document totals and approved worksheet inputs for {month}. Pending review: {gstr3b.worksheet.pending_review}.
                </p>
                {TAX_HEADS.map((head) => {
                  const worksheet = gstr3b.worksheet!;
                  const input = worksheet.inputs[head];
                  return <WorksheetHead key={`${month}:${head}:${input?.version ?? 0}`} head={head} month={month} worksheet={worksheet} onSaved={load} />;
                })}
              </section>
            )}

            {/* Table 6.1 Payment of Tax */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">6.1 Payment of Tax (ITC Set-Off per Rule 88A)</h3>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Info className="h-3.5 w-3.5" /> IGST credit sets off IGST first, then CGST/SGST.
                </span>
              </div>
              <MiniTable
                rows={(["igst", "cgst", "sgst"] as const).map((h) => ({
                  head: h.toUpperCase(),
                  liability: gstr3b.tax_payable.liability[h],
                  by_igst: gstr3b.tax_payable.itc_used.igst[h] ?? 0,
                  by_cgst: h === "sgst" ? 0 : gstr3b.tax_payable.itc_used.cgst[h] ?? 0,
                  by_sgst: h === "cgst" ? 0 : gstr3b.tax_payable.itc_used.sgst[h] ?? 0,
                  cash: gstr3b.tax_payable.cash[h],
                  carried: gstr3b.tax_payable.itc_carried[h],
                }))}
                columns={[
                  { label: "Tax Head", render: (r) => <span className="font-semibold">{r.head}</span> },
                  { label: "Tax Payable (₹)", align: "right", render: (r) => inr(r.liability) },
                  { label: "Paid via IGST ITC", align: "right", render: (r) => inr(r.by_igst) },
                  { label: "Paid via CGST ITC", align: "right", render: (r) => inr(r.by_cgst) },
                  { label: "Paid via SGST ITC", align: "right", render: (r) => inr(r.by_sgst) },
                  { label: "Tax Payable in Cash (₹)", align: "right", render: (r) => <span className="font-bold text-warning">{inr(r.cash)}</span> },
                  { label: "ITC Carried Forward (₹)", align: "right", render: (r) => <span className="text-success">{inr(r.carried)}</span> },
                ]}
              />
            </div>
          </div>
        )}

        {tab === "sales_by_shop" && <SalesByShop month={month} />}

        {tab === "purchase_register" && pr && (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="text-sm text-muted-foreground">
                Net taxable: <strong>{inr(pr.totals.taxable)}</strong> · Eligible ITC: IGST <strong>{inr(pr.totals.itc.igst)}</strong>, CGST{" "}
                <strong>{inr(pr.totals.itc.cgst)}</strong>, SGST <strong>{inr(pr.totals.itc.sgst)}</strong> · Reversals:{" "}
                <strong>{inr(pr.totals.reversal.igst + pr.totals.reversal.cgst + pr.totals.reversal.sgst)}</strong>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void downloadCsv(
                    `/gst/purchase-register?month=${encodeURIComponent(month)}&format=csv`,
                    `purchase-register-${month}.csv`,
                  )
                }
              >
                <Download className="mr-1.5 h-3.5 w-3.5" /> Export purchase register CSV
              </Button>
            </div>

            <MiniTable
              rows={pr.rows}
              defaultSort="doc_date"
              defaultDir="desc"
              empty={`No GST purchases or expenses in ${month}.`}
              columns={[
                { label: "Date", sortKey: "doc_date", render: (r) => formatDate(r.doc_date) },
                { label: "Document", sortKey: "doc_no", render: (r) => <span className="font-mono text-xs font-semibold">{r.doc_no}</span> },
                { label: "Source supplier bill", render: (r) => r.source_bill_no ?? "—" },
                {
                  label: "Type",
                  render: (r) => (
                    <Badge variant={r.kind === "debit_note" ? "destructive" : "outline"} className="text-xs">
                      {r.kind === "debit_note" ? "Debit note (reversal)" : r.kind === "expense" ? "Expense" : "Supplier bill"}
                    </Badge>
                  ),
                },
                { label: "Supplier / party", render: (r) => r.party_name },
                { label: "GSTIN", render: (r) => <span className="font-mono text-xs">{r.gstin || "Unregistered"}</span> },
                { label: "Taxable (₹)", align: "right", render: (r) => inr(r.sign * r.taxable) },
                { label: "IGST (₹)", align: "right", render: (r) => inr(r.sign * r.igst) },
                { label: "CGST (₹)", align: "right", render: (r) => inr(r.sign * r.cgst) },
                { label: "SGST (₹)", align: "right", render: (r) => inr(r.sign * r.sgst) },
                { label: "Total (₹)", align: "right", render: (r) => <span className="font-semibold">{inr(r.sign * r.total)}</span> },
                {
                  label: "ITC claimed",
                  align: "right",
                  render: (r) =>
                    r.kind === "debit_note" ? (
                      <div className="space-y-1">
                        <Badge variant="secondary" className="text-xs">{r.eligible ? "Reversed" : r.itc_review ? "Needs review" : "No credit reversed"}</Badge>
                        {r.eligible && r.itc_reversal && <div>{inr(TAX_HEADS.reduce((sum, head) => sum + (r.itc_reversal?.[head] ?? 0), 0))}</div>}
                        {r.itc_review && <p className="max-w-64 whitespace-normal text-xs">{r.itc_review}</p>}
                      </div>
                    ) : r.eligible ? (
                      <Badge variant="default" className="text-xs">Yes</Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs text-muted-foreground">Blocked</Badge>
                    ),
                },
              ]}
            />
          </div>
        )}
        </div>
      </TabbedList>
    </Screen>
  );
}

function WorksheetHead({ head, month, worksheet, onSaved }: { head: TaxHead; month: string; worksheet: Worksheet; onSaved: () => Promise<void> }) {
  const { user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const input = worksheet.inputs[head];
  const [opening, setOpening] = useState(String(input?.opening_itc ?? 0));
  const [adjustment, setAdjustment] = useState(String(input?.adjustment ?? 0));
  const [reason, setReason] = useState(input?.reason ?? "");
  const [busy, setBusy] = useState(false);

  const update = async (action: "submit" | "approve") => {
    setBusy(true);
    try {
      const payload = action === "submit" ? { opening_itc: Number(opening || 0), adjustment: Number(adjustment || 0), reason } : {};
      const res = await api.put("/gst/gstr3b/worksheet", { month, tax_head: head, action, version: input?.version ?? 0, ...payload });
      toast.success(res.message ?? "Worksheet updated");
      await onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold">{head.toUpperCase()}</h4>
        <Badge variant="outline">{input?.pending ? "Pending review" : input ? "Approved" : "No worksheet input"}</Badge>
      </div>
      <p className="text-sm">Document ITC {inr(worksheet.document_itc[head])} · Worksheet ITC {inr(worksheet.adjusted_itc[head])}</p>
      {input && (
        <p className="text-sm text-muted-foreground">
          Opening {inr(input.opening_itc)} · Adjustment {inr(input.adjustment)} · {input.reason}
          {input.entered_by_name && ` · Entered by ${input.entered_by_name}`}
          {input.approved_by_name && ` · Approved amounts in use: ${inr(input.approved_opening_itc)} opening and ${inr(input.approved_adjustment)} adjustment (${input.approved_by_name})`}
        </p>
      )}
      {worksheet.can_manage && (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void update("submit"); }}>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={`${head.toUpperCase()} opening ITC`}><MoneyInput value={opening} onChange={setOpening} /></Field>
            <Field label={`${head.toUpperCase()} adjustment`}><MoneyInput value={adjustment} onChange={setAdjustment} allowNegative /></Field>
          </div>
          <Field label={`${head.toUpperCase()} reason`} required><Textarea rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={busy || !reason.trim()}>Submit for review</Button>
            {input?.pending && (input.entered_by !== worksheet.user_id || isOwner) && (
              <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void update("approve")}>Approve {head.toUpperCase()}</Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
