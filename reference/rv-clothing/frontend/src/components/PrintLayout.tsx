import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/forms";
import { Skeleton } from "@/components/ui/skeleton";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useSmartBack } from "@/hooks/useSmartBack";
import { BRAND } from "@/brand";
import { cn } from "@/lib/utils";
import "@/styles/print.css";

/**
 * The frame for a printable document. Print routes (`layout: "print"` in a
 * route file) render WITHOUT the dashboard shell, inside this.
 *
 *   <PrintLayout title={`Customer card · ${order.order_no}`} paper="A5" backTo={`/orders/${id}`}
 *                loading={loading} error={error}>
 *     <PrintShopHeader heading={shop?.card_heading ?? "Customer Card"} />
 *     …the card…
 *   </PrintLayout>
 *
 * On screen: a toolbar (Back, title, Print) over a paper-sized sheet. On paper:
 * the toolbar disappears, the sheet loses its chrome, and `@page` is set to the
 * chosen size with an 8mm margin.
 */
export type PrintPaper = "A4" | "A5";
/** Sheets the layout can print on; the roll is only for receipts made for it (CollectionReceiptPrint). */
export type PrintSheet = PrintPaper | "80mm";

/** True when the page is opened inside another site's or window's frame. */
const EMBEDDED = typeof window !== "undefined" && window.self !== window.top;
/** Set by the app's print pop-up, which renders the page straight into its frame. */
export const PrintEmbedContext = createContext(false);
/** The label of the copy being drawn ("Original for consignee"…), when the layout prints several. */
const CopyLabelContext = createContext<string | null>(null);

export interface PrintLayoutProps {
  title: string;
  paper?: PrintSheet;
  orientation?: "portrait" | "landscape";
  /** Where Back goes when there is no in-app history (a print tab opened directly). */
  backTo: string;
  loading?: boolean;
  error?: string | null;
  /** Extra toolbar buttons (hidden in print). */
  actions?: ReactNode;
  /** Open the print dialog once loaded. */
  autoPrint?: boolean;
  /**
   * Print the sheet once per copy, a page apart, each labelled in its letterhead (CHALLAN_COPY_LABELS,
   * INVOICE_COPY_LABELS). The toolbar offers 1 to labels.length; the default is the Business Profile setting.
   */
  copies?: readonly string[];
  children: ReactNode;
}

const SHEET_WIDTH: Record<PrintSheet, Record<"portrait" | "landscape", string>> = {
  A4: { portrait: "max-w-[210mm]", landscape: "max-w-[297mm]" },
  A5: { portrait: "max-w-[148mm]", landscape: "max-w-[210mm]" },
  "80mm": { portrait: "max-w-[80mm]", landscape: "max-w-[80mm]" },
};

export function PrintLayout({
  title,
  paper = "A4",
  orientation = "portrait",
  backTo,
  loading = false,
  error = null,
  actions,
  autoPrint = false,
  copies,
  children,
}: PrintLayoutProps) {
  const goBack = useSmartBack(backTo);
  const embedded = useContext(PrintEmbedContext) || EMBEDDED;
  const ready = !loading && !error;
  const profile = useBusinessProfile();
  const [copyCount, setCopyCount] = useState<number | null>(null);
  const n = copies?.length ? Math.max(1, Math.min(copies.length, copyCount ?? profile?.print_invoice_copies ?? 1)) : 1;

  useEffect(() => {
    if (embedded) return;
    const previous = document.title;
    document.title = `${title} — ${BRAND.product}`;
    return () => {
      document.title = previous;
    };
  }, [title, embedded]);

  useEffect(() => {
    if (!autoPrint || !ready || embedded) return;
    const timer = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(timer);
  }, [autoPrint, ready, embedded]);

  return (
    // Sized to the window, not h-full: html/body do not scroll (index.css) and #root has no height,
    // so this box is the print page's scroll container, in the pop-up frame and on its own.
    <div className="h-dvh overflow-auto bg-muted/40 print:h-auto print:overflow-visible print:bg-transparent">
      <style>{paper === "80mm" ? "@page { size: 80mm auto; margin: 3mm; }" : `@page { size: ${paper} ${orientation}; margin: 8mm; }`}</style>

      {/* Inside the app's print pop-up (an iframe) the pop-up has its own Print and Close. */}
      <div className={cn("sticky top-0 z-10 border-b bg-card shadow-sm print:hidden", embedded && "hidden")}>
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <Button variant="outline" size="sm" onClick={goBack}>
            <ArrowLeft className="h-4 w-4 mr-1" /> Back
          </Button>
          <p className="min-w-0 truncate text-sm font-medium text-card-foreground" title={typeof title === "string" ? title : undefined}>{title}</p>
          <div className="flex shrink-0 items-center gap-2">
            {copies && copies.length > 1 && (
              <div className="flex items-center gap-1.5 text-xs">Copies
                <SegmentedControl size="sm" fullWidth={false} ariaLabel="Copies" value={String(n)} onChange={(v) => setCopyCount(Number(v))}
                  options={copies.map((_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
              </div>
            )}
            {actions}
            <Button size="sm" onClick={() => window.print()} disabled={!ready}>
              <Printer className="h-4 w-4" /> Print
            </Button>
          </div>
        </div>
      </div>

      <div className="px-4 py-6 print:p-0">
        <div
          data-paper={paper}
          className={cn(
            "print-sheet mx-auto rounded-xl border bg-card p-[8mm] text-card-foreground shadow-sm",
            "print:rounded-none print:border-0 print:p-0 print:shadow-none",
            SHEET_WIDTH[paper][orientation],
          )}
        >
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : error ? (
            <p className="py-16 text-center text-sm text-destructive">{error}</p>
          ) : copies?.length ? (
            Array.from({ length: n }, (_, i) => (
              <div key={i} style={i < n - 1 ? { breakAfter: "page", pageBreakAfter: "always" } : undefined}
                className={i < n - 1 ? "mb-10 border-b border-dashed pb-10 print:mb-0 print:border-0 print:pb-0" : undefined}>
                <CopyLabelContext.Provider value={n > 1 ? copies[i] : null}>{children}</CopyLabelContext.Provider>
              </div>
            ))
          ) : (
            children
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The letterhead from Settings → Business Profile: logo, legal and trade name, address, contacts, GSTIN,
 * PAN and state on the left; the document heading, the copy label and any document details (children) on
 * the right. Shows the reference-data name and address until the profile has loaded.
 */
export function PrintShopHeader({ heading, className, copyLabel, children }: { heading?: string | null; className?: string; copyLabel?: string | null; children?: ReactNode }) {
  const { business: shop } = useReference();
  const p = useBusinessProfile();
  const contextLabel = useContext(CopyLabelContext);
  const label = copyLabel ?? contextLabel;
  const name = p?.print_name || shop?.name || BRAND.name;
  const address = p ? p.address : shop?.address;
  const contact = (p ? [p.phone, p.email, p.website] : [shop?.phone]).filter(Boolean).join(" · ");
  const gstin = p ? p.gstin : shop?.gstin;
  const tax = [gstin ? `GSTIN ${gstin}` : null, p?.pan ? `PAN ${p.pan}` : null, p?.state_label ? `State ${p.state_label}` : null].filter(Boolean).join(" · ");
  return (
    <div className={cn("flex items-start justify-between gap-4 border-b-2 border-foreground pb-3", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {/* The uploaded logo wins; without one the RV mark. Nothing until the profile is here, so the mark never flashes first. */}
        {p && <img src={p.logo || BRAND.markSrc} alt="" className="h-14 w-14 shrink-0 object-contain" />}
        <div className="min-w-0">
          <p className="text-xl font-bold leading-tight text-foreground">{name}</p>
          {p?.trade_name && p.trade_name !== name && <p className="text-xs">Trade name: {p.trade_name}</p>}
          {address && <p className="whitespace-pre-line text-xs">{address}</p>}
          {contact && <p className="text-xs">{contact}</p>}
          {tax && <p className="text-xs">{tax}</p>}
        </div>
      </div>
      {(heading || label || children) && (
        <div className="max-w-[50%] text-right">
          {heading && <p className="text-base font-bold uppercase leading-tight tracking-wide text-foreground">{heading}</p>}
          {label && <p className="text-[11px] font-semibold uppercase text-muted-foreground">{label}</p>}
          {children && <div className="mt-1 space-y-0.5 text-xs">{children}</div>}
        </div>
      )}
    </div>
  );
}

/** "For <business>" and the signature line with the authorised signatory's name from the Business Profile. */
export function PrintSignatory({ className, label }: { className?: string; label?: string }) {
  const { business: shop } = useReference();
  const p = useBusinessProfile();
  const name = p?.print_name || shop?.name || BRAND.name;
  return (
    <div className={cn("ml-auto w-fit text-right text-xs", className)}>
      <p>For <strong>{name}</strong></p>
      <p className="mt-10 border-t px-6 pt-1">{label ?? (p?.authorised_signatory || "Authorised signatory")}</p>
    </div>
  );
}

export default PrintLayout;
