<?php
declare(strict_types=1);

/**
 * What a vendor charged before, and what they quoted (PU-k): the last PO rate, the best valid RFQ
 * quote, and the vendor-item line (vendor code, MOQ, lead days). The PO form pre-fills the rate from
 * it and a PO line above the vendor's last rate comes back as a warning.
 *
 * Rates here are NET of the line discount (what one unit really costs before GST).
 */
final class PurchaseRates
{
    /** PO statuses whose rates count as "what we paid": the order was really placed. */
    private const PLACED = "('ordered','part_received','received','closed')";

    public static function net(float $rate, float $discountPct): float
    {
        return round($rate * (1 - $discountPct / 100), 2);
    }

    /** The latest placed PO line of this vendor for the variant (before PO $beforePoId, when given). */
    public static function lastPo(int $supplierId, int $variantId, ?int $beforePoId = null): ?array
    {
        $params = [$supplierId, $variantId];
        $before = '';
        if ($beforePoId !== null) { $before = ' AND po.id < ?'; $params[] = $beforePoId; }
        $r = Database::fetch(
            'SELECT po.id AS po_id, po.po_no, po.po_date, po.created_at, pl.rate, pl.discount_pct, pl.tax_rate
               FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
              WHERE po.supplier_id = ? AND pl.variant_id = ? AND po.status IN ' . self::PLACED . $before . '
              ORDER BY po.po_date DESC, po.created_at DESC, po.id DESC LIMIT 1',
            $params
        );
        if (!$r) return null;
        return [
            'po_id' => (int)$r['po_id'], 'po_no' => $r['po_no'], 'po_date' => $r['po_date'], 'created_at' => $r['created_at'], 'rate' => (float)$r['rate'],
            'discount_pct' => (float)$r['discount_pct'], 'tax_rate' => (float)$r['tax_rate'], 'net_rate' => self::net((float)$r['rate'], (float)$r['discount_pct']),
        ];
    }

    /** The latest non-cancelled direct goods receipt (no PO) of this vendor for the variant (GA2-16). */
    public static function lastDirectReceipt(int $supplierId, int $variantId): ?array
    {
        $r = Database::fetch(
            "SELECT g.id AS grn_id, g.grn_no, g.receipt_date, g.created_at, gl.rate, gl.discount_pct, gl.tax_rate
               FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
              WHERE g.supplier_id = ? AND gl.variant_id = ? AND g.po_id IS NULL AND g.status <> 'cancelled' AND gl.rate > 0
              ORDER BY g.receipt_date DESC, g.created_at DESC, g.id DESC, gl.id DESC LIMIT 1",
            [$supplierId, $variantId]
        );
        if (!$r) return null;
        // goods_receipt_lines.rate is already stored net of discount_pct.
        return [
            'grn_id' => (int)$r['grn_id'], 'grn_no' => $r['grn_no'], 'receipt_date' => $r['receipt_date'], 'created_at' => $r['created_at'], 'rate' => (float)$r['rate'],
            'discount_pct' => (float)$r['discount_pct'], 'tax_rate' => (float)$r['tax_rate'], 'net_rate' => (float)$r['rate'],
        ];
    }

    /** Most recent purchase price from either a placed PO or a direct goods receipt. */
    public static function lastPurchase(int $supplierId, int $variantId, ?int $beforePoId = null): ?array
    {
        $po = self::lastPo($supplierId, $variantId, $beforePoId);
        $grn = self::lastDirectReceipt($supplierId, $variantId);
        if ($po && $grn) {
            $grnNewer = $grn['receipt_date'] > $po['po_date']
                || ($grn['receipt_date'] === $po['po_date'] && (string)$grn['created_at'] >= (string)$po['created_at']);
            return $grnNewer
                ? ['source' => 'direct_grn', 'doc_no' => $grn['grn_no'], 'doc_date' => $grn['receipt_date']] + $grn
                : ['source' => 'last_po', 'doc_no' => $po['po_no'], 'doc_date' => $po['po_date']] + $po;
        }
        if ($po) return ['source' => 'last_po', 'doc_no' => $po['po_no'], 'doc_date' => $po['po_date']] + $po;
        if ($grn) return ['source' => 'direct_grn', 'doc_no' => $grn['grn_no'], 'doc_date' => $grn['receipt_date']] + $grn;
        return null;
    }

    /** The lowest net rate among this vendor's quotes that are still valid, from RFQs not cancelled. */
    public static function bestQuote(int $supplierId, int $variantId): ?array
    {
        $r = Database::fetch(
            "SELECT q.rate, q.discount_pct, q.tax_rate, rv.valid_until, rv.lead_days, rf.id AS rfq_id, rf.rfq_no, rv.quoted_at,
                    ROUND(q.rate * (1 - q.discount_pct / 100), 2) AS net_rate
               FROM rfq_quotes q JOIN rfq_vendors rv ON rv.id = q.rfq_vendor_id JOIN rfq_lines rl ON rl.id = q.rfq_line_id JOIN rfqs rf ON rf.id = rl.rfq_id
              WHERE rv.supplier_id = ? AND rl.variant_id = ? AND rv.status = 'quoted' AND rf.status IN ('sent','part_awarded','awarded','closed')
                AND (rv.valid_until IS NULL OR rv.valid_until >= CURDATE())
              ORDER BY net_rate ASC, rv.quoted_at DESC LIMIT 1",
            [$supplierId, $variantId]
        );
        if (!$r) return null;
        return [
            'rfq_id' => (int)$r['rfq_id'], 'rfq_no' => $r['rfq_no'], 'rate' => (float)$r['rate'], 'discount_pct' => (float)$r['discount_pct'],
            'tax_rate' => (float)$r['tax_rate'], 'net_rate' => (float)$r['net_rate'], 'valid_until' => $r['valid_until'],
            'lead_days' => $r['lead_days'] !== null ? (int)$r['lead_days'] : null, 'quoted_at' => $r['quoted_at'],
        ];
    }

    public static function vendorItem(int $supplierId, int $variantId): ?array
    {
        $r = Database::fetch('SELECT id, vendor_sku, moq, lead_days, preferred, notes, pack_name, pack_qty, purchase_uom, conversion_factor FROM vendor_items WHERE supplier_id = ? AND variant_id = ?', [$supplierId, $variantId]);
        return $r ? Cast::row($r, ['moq', 'pack_qty', 'conversion_factor'], ['preferred'], ['id', 'lead_days']) : null;
    }

    /** Everything the PO form needs for one vendor + variant; `suggested` is the rate to pre-fill. */
    public static function forVariant(int $supplierId, int $variantId): array
    {
        $lastPo = self::lastPo($supplierId, $variantId);
        $lastGrn = self::lastDirectReceipt($supplierId, $variantId);
        $last = self::lastPurchase($supplierId, $variantId);
        $quote = self::bestQuote($supplierId, $variantId);
        $suggested = null;
        $source = null;
        if ($quote && (!$last || $quote['net_rate'] <= $last['net_rate'])) { $suggested = $quote['rate']; $source = 'quote'; }
        elseif ($last) { $suggested = $last['source'] === 'direct_grn' ? $last['net_rate'] : $last['rate']; $source = $last['source']; }
        $suggestedDisc = $source === 'quote' ? $quote['discount_pct'] : ($source === 'direct_grn' ? 0.0 : ($last ? $last['discount_pct'] : 0.0));
        $suggestedTax = $source === 'quote' ? $quote['tax_rate'] : ($last ? $last['tax_rate'] : null);
        return [
            'variant_id' => $variantId, 'last_po' => $lastPo, 'last_direct_grn' => $lastGrn, 'best_quote' => $quote, 'vendor_item' => self::vendorItem($supplierId, $variantId),
            'suggested' => ['rate' => $suggested, 'discount_pct' => $suggestedDisc, 'tax_rate' => $suggestedTax, 'source' => $source],
        ];
    }

    /** The lines of a PO whose net rate is above the vendor's previous one: [{variant_id, label, rate, last_rate, last_po_no}]. */
    public static function warnings(int $supplierId, int $poId, array $lines): array
    {
        $out = [];
        foreach ($lines as $l) {
            $last = self::lastPurchase($supplierId, (int)$l['variant_id'], $poId);
            if (!$last) continue;
            $net = self::net((float)$l['rate'], (float)($l['discount_pct'] ?? 0));
            if ($net > $last['net_rate'] + 0.005) {
                $out[] = [
                    'variant_id' => (int)$l['variant_id'], 'label' => Stock::variant((int)$l['variant_id'])['label'], 'rate' => $net,
                    'last_rate' => $last['net_rate'], 'last_po_no' => $last['doc_no'], 'last_po_date' => $last['doc_date'],
                    'increase_pct' => $last['net_rate'] > 0 ? round(($net - $last['net_rate']) / $last['net_rate'] * 100, 1) : null,
                ];
            }
        }
        return $out;
    }
}
