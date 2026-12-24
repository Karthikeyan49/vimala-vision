import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Boxes, IndianRupee, Package, PackageOpen, Ruler, Tags } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { Badge } from "@/components/ui/badge";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { productApi } from "@/lib/api/mptv/products";
import { stockIssueApi } from "@/lib/api/mptv/stockIssues";
import { dash, formatDateTime, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Product } from "@/types/mptv/products";
import type { StockIssue } from "@/types/mptv/stockIssues";

/**
 * Product detail — req.md §7.
 *
 * The catalogue row carries a price and a stock figure. What it cannot say is
 * where the stock went, and that is the question asked about consumables far
 * more often than the price is: the issues below are this product in the hands
 * of technicians, still owed or already used.
 */
/**
 * What is on the shelf right now.
 *
 * `stock_qty` is everything ever RECEIVED and only ever goes up; it counts
 * stock sitting in a technician's van. Three fields on this page were labelled
 * "on the shelf" / "Stock on hand" while showing it. The server now sends the
 * derived figure (AdminProductsController::ON_HAND_SQL); the fallback keeps the
 * page readable against an older API rather than rendering a blank.
 */
function shelf(product: { on_hand?: number | null; stock_qty: number }): number {
  return product.on_hand ?? product.stock_qty;
}

export default function ProductDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [product, setProduct] = useState<Product | null>(null);
  const [issues, setIssues]   = useState<StockIssue[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    productApi.get(id)
      .then((res) => setProduct(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Product not found");
        navigate("/products");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  // A serialised product moves as machines, not as issues, so an empty list
  // here is an ordinary result rather than a failure worth shouting about.
  useEffect(() => {
    if (!id) return;
    stockIssueApi.list({ product_id: String(id), per_page: "all" })
      .then((r) => setIssues(r.data ?? []))
      .catch(() => setIssues([]));
  }, [id]);

  if (loading) return <PageLoadingSkeleton />;
  if (!product) return null;

  const outstanding = issues.reduce((sum, i) => sum + i.outstanding, 0);
  const consumed    = issues.reduce((sum, i) => sum + i.qty_consumed, 0);

  // A serialised item's units live in `machines`, so its shelf/sold counts come
  // from the server's machine-derived figures — not `stock_qty` (always 0 for
  // it) and not the bulk-issue rows (which it never uses). A Box/ONT only leaves
  // the shelf by being SOLD to an operator or customer, never issued to a
  // technician, so its "out" figure is what is sold. A plain-stock item keeps
  // the shelf figure and the issue-ledger tallies (out with staff, consumed).
  const ser       = !!product.is_serialised;
  const inStock   = ser ? (product.serialised_in_stock ?? 0) : shelf(product);
  const out       = ser ? (product.serialised_sold     ?? 0) : outstanding;
  const received  = ser ? (product.serialised_received ?? 0) : product.stock_qty;
  const unit      = product.unit ?? "";

  return (
    <RecordDetailPage>
      {/* An item is identified by its SKU and priced by its unit, so both go in
          the strip rather than being hunted for in the catalogue card below. */}
      <RecordProfileHeader
        backTo="/products"
        backLabel="Sales Items"
        crumb={product.sku || product.name}
        icon={Package}
        eyebrow={product.sku}
        status={
          <>
            <Badge
              className={cn(
                "border capitalize",
                statusClass(product.is_active ? "active" : "inactive"),
              )}
            >
              {product.is_active ? "Active" : "Inactive"}
            </Badge>
            {product.is_serialised && (
              <Badge className={cn("border", statusClass("serialised"))}>Serialised</Badge>
            )}
          </>
        }
        title={product.name}
        subtitle={
          <>
            <Tags className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(product.category)}</span>
          </>
        }
        facts={[
          { icon: Package, label: "SKU", value: product.sku ?? "" },
          { icon: Tags, label: "Category", value: product.category ?? "" },
          { icon: Ruler, label: "Unit", value: product.unit ?? "" },
          { icon: IndianRupee, label: "Unit price", value: inr(product.unit_price) },
        ]}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard surface="tint" accent="sky"
          title="In stock"
          value={`${inStock.toLocaleString("en-IN")} ${unit}`.trim()}
          subtitle="on the shelf, not counting stock out with staff"
          icon={Boxes}
        />
        <StatCard surface="tint" accent="violet"
          title={ser ? "Sold" : "Out with technicians"}
          value={`${out.toLocaleString("en-IN")} ${unit}`.trim()}
          subtitle={ser ? "gone to operators & customers" : "issued and not accounted for"}
          icon={PackageOpen}
          subtitleColor={out > 0 ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="emerald"
          title="Unit price"
          value={inr(product.unit_price)}
          subtitle={`per ${product.unit ?? "unit"}`}
          icon={IndianRupee}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Catalogue">
            <DetailFieldGrid>
              <InlineField label="Name"       value={product.name} />
              <InlineField label="SKU"        value={product.sku} />
              <InlineField label="Category"   value={product.category} />
              <InlineField label="Unit"       value={product.unit} />
              <InlineField label="Unit price" display={inr(product.unit_price)} />
              <InlineField label="Stock on hand" display={`${inStock} ${unit}`.trim()} />
              <InlineField label="Total received" display={`${received} ${unit}`.trim()} />
              <InlineField label="Active"     value={product.is_active} />
              <InlineField
                label="Receiving"
                display={product.is_serialised
                  ? "As serialised assets"
                  : "As a stock quantity"}
              />
            </DetailFieldGrid>
            {product.description && (
              <p className="text-sm text-card-foreground whitespace-pre-line mt-4 pt-4 border-t">
                {product.description}
              </p>
            )}
          </SectionCard>

          <SectionCard
            title="Issued to technicians"
            subtitle={`${issues.length} issue${issues.length === 1 ? "" : "s"} · ${consumed.toLocaleString("en-IN")} ${product.unit ?? ""} consumed on site`}
            bodyPadding=""
          >
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Technician", "Ticket", "Issued", "Returned", "Consumed", "Outstanding", "Issued at"].map((h) => (
                      <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {issues.length === 0 && (
                    <EmptyTableRow colSpan={7} message="This product has never been issued" />
                  )}
                  {/* Rows no longer open anything: the Stock Issues page is gone,
                      and a row that looks clickable but leads nowhere is worse
                      than a plain one. The figures still read here. */}
                  {issues.map((i) => (
                    <tr key={i.id}>
                      <td className="py-3 px-4 text-card-foreground">{dash(i.employee_name)}</td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(i.ticket_number)}</td>
                      <td className="py-3 px-4 text-muted-foreground">{i.qty_issued}</td>
                      <td className="py-3 px-4 text-muted-foreground">{i.qty_returned}</td>
                      <td className="py-3 px-4 text-muted-foreground">{i.qty_consumed}</td>
                      <td className="py-3 px-4">
                        <span className={cn("font-medium", i.outstanding > 0 ? "text-destructive" : "text-card-foreground")}>
                          {i.outstanding}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">{formatDateTime(i.issued_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableX>
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="Where the stock is">
            <dl className="space-y-3 text-sm">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">On the shelf</dt>
                <dd className="text-card-foreground">{inStock} {unit}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">{ser ? "Sold to operators / customers" : "With technicians"}</dt>
                <dd className="text-card-foreground">{out} {unit}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 border-t pt-3">
                <dt className="text-muted-foreground">{ser ? "Total received" : "Consumed on site"}</dt>
                <dd className="text-card-foreground">{ser ? received : consumed} {unit}</dd>
              </div>
            </dl>
            <p className="text-xs text-muted-foreground mt-4 pt-4 border-t">
              {ser
                ? "A serialised item leaves the shelf only by being sold — each unit goes to an operator or a customer, so what is sold is counted apart from what is still on hand."
                : "Consumed material is installed at a customer and will not come back — it settles an issue without being chased, which is why it is counted apart from what is outstanding."}
            </p>
          </SectionCard>
        </div>
      </div>
    </RecordDetailPage>
  );
}
