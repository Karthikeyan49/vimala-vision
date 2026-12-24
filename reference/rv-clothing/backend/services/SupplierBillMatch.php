<?php
declare(strict_types=1);

/**
 * A supplier's bill against the goods that came.
 *
 * The bill is entered as it is printed. Pieces that were billed but never came, came damaged or went back are taken off
 * once, by a debit note:  we owe = billed - debited = pieces we kept.
 * So a bill may be for everything the supplier invoiced, or only for what we kept when he left the rest out. A debit note is
 * made only for pieces that are (or will be) on a bill.
 */
final class SupplierBillMatch
{
    /** @return array{accepted: float, full: float, kept: float, billed: float, debited: float} for one goods receipt line */
    public static function line(array $gl): array
    {
        $id = (int)$gl['id'];
        $ok = in_array($gl['qc_status'], ['passed', 'partial'], true);
        $replaces = (float)$gl['replaces_qty'];
        $accepted = max(0.0, ($ok ? (float)$gl['qty_accepted'] : 0.0) - $replaces);
        $full = max($accepted, ($ok ? (float)$gl['qty_accepted'] + (float)$gl['qty_rejected'] : 0.0) - $replaces, (float)($gl['qty_billed'] ?? 0) - $replaces);
        $billed = (float)Database::value("SELECT COALESCE(SUM(m.qty), 0) FROM supplier_bill_receipt_lines m JOIN supplier_bills b ON b.id = m.bill_id WHERE m.grn_line_id = ? AND b.status <> 'cancelled'", [$id]);
        $back = (float)Database::value("SELECT COALESCE(SUM(l.qty - l.replaced_qty), 0) FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.return_id
            WHERE l.grn_line_id = ? AND l.from_bucket <> 'rejected' AND r.status IN ('dispatched','credited')", [$id]);
        $debited = (float)Database::value("SELECT COALESCE(SUM(l.qty - l.replaced_qty), 0) FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.return_id JOIN debit_notes d ON d.id = r.debit_note_id
                WHERE l.grn_line_id = ? AND d.status <> 'cancelled'", [$id])
            + (float)Database::value("SELECT COALESCE(SUM(x.qty), 0) FROM receipt_differences x JOIN debit_notes d ON d.id = x.ref_debit_note_id
                WHERE x.grn_line_id = ? AND x.status = 'debit_note' AND x.ref_return_id IS NULL AND d.status <> 'cancelled'", [$id]);
        return ['accepted' => $accepted, 'full' => round($full, 3), 'kept' => round(max(0.0, $accepted - $back), 3), 'billed' => round($billed, 3), 'debited' => round($debited, 3)];
    }

    /** How many of $qty pieces may be charged back: none that the supplier left off his bill. */
    public static function chargeable(int $grnLineId, float $qty, bool $good): float
    {
        $gl = Database::fetch('SELECT * FROM goods_receipt_lines WHERE id = ?', [$grnLineId]);
        if (!$gl) return $qty;
        $x = self::line($gl);
        if ($x['billed'] + 0.0005 < $x['accepted']) return $qty;   // not billed yet: the bill is still to come, with these pieces on it
        return round(max(0.0, min($qty, $x['billed'] - max(0.0, $x['kept'] - ($good ? $qty : 0.0)) - $x['debited'])), 3);
    }

    /**
     * Match a bill to receipts of one supplier; the PO, the place and the number of receipts do not matter.
     * @param array $allocations grn line id => pieces on the bill (empty = whole receipts)
     * @return array{lines: array, difference: float}
     */
    public static function match(Request $request, array $bill, array $grns, array $allocations): array
    {
        $in = Database::placeholders($grns);
        $receipts = Database::fetchAll("SELECT * FROM goods_receipts WHERE id IN ($in) ORDER BY id FOR UPDATE", $grns);
        if (count($receipts) !== count($grns)) throw AppException::validation(['grn_id' => 'Choose existing goods receipts']);
        foreach ($receipts as $g) {
            Scope::assert($request, (int)$g['location_id']);
            if ((int)$g['supplier_id'] !== $bill['supplier_id']) throw AppException::validation(['grn_id' => 'All receipts must be from this supplier']);
            if (!in_array($g['status'], ['accepted', 'returned'], true)) throw AppException::validation(['grn_id' => $g['grn_no'] . ' must be accepted before billing']);
        }
        if (Database::value("SELECT b.id FROM supplier_bills b WHERE b.status <> 'cancelled' AND b.grn_id IN ($in) AND NOT EXISTS (SELECT 1 FROM supplier_bill_receipt_lines m WHERE m.bill_id = b.id) LIMIT 1 FOR UPDATE", $grns)) {
            throw AppException::businessRule('A prior bill has no receipt allocation. Reconcile it before billing these receipts again.');
        }
        $rows = Database::fetchAll("SELECT gl.*, pl.qty AS ordered_qty, pl.rate AS ordered_rate, pl.discount_pct AS ordered_discount, pl.tax_rate AS ordered_tax, pl.variant_id AS ordered_variant
            FROM goods_receipt_lines gl LEFT JOIN purchase_order_lines pl ON pl.id = gl.po_line_id WHERE gl.grn_id IN ($in) ORDER BY gl.id FOR UPDATE", $grns);
        $ways = ['full' => [], 'kept' => [], 'printed' => []];
        $debited = 0.0;
        $used = [];
        foreach ($rows as $l) {
            $id = (int)$l['id'];
            if ($allocations && !isset($allocations[$id])) continue;
            $x = self::line($l);
            if ($l['ordered_variant'] !== null) {
                $agreed = PurchaseRates::net((float)$l['ordered_rate'], (float)$l['ordered_discount']);
                if ((int)$l['variant_id'] !== (int)$l['ordered_variant'] || abs((float)$l['rate'] - $agreed) * max(1.0, $x['full']) > 0.01001 * max(1.0, $x['full']) || abs((float)$l['tax_rate'] - (float)$l['ordered_tax']) > 0.001) {
                    throw AppException::validation(['receipt_lines' => "Receipt line $id differs from the PO price or GST. Correct the source before billing."]);
                }
            }
            foreach (['full' => max(0.0, $x['full'] - $x['billed']), 'kept' => max(0.0, $x['kept'] + $x['debited'] - $x['billed']),
                // more came than he invoiced: the bill is for what is printed on it
                'printed' => max(0.0, ($l['qty_billed'] !== null ? min($x['full'], (float)$l['qty_billed']) : $x['full']) - $x['billed'])] as $way => $qty) {
                if ($allocations) {
                    if ($allocations[$id] > max(0.0, $x['full'] - $x['billed']) + 0.0005) throw AppException::validation(['receipt_lines' => "Receipt line $id has insufficient unbilled quantity"]);
                    $qty = $allocations[$id];
                }
                if ($qty <= 0.0004) continue;
                $net = round($qty * (float)$l['rate'], 2);
                $ways[$way][] = ['grn_id' => (int)$l['grn_id'], 'grn_line_id' => $id, 'qty' => round($qty, 3), 'taxable' => $net, 'tax_amount' => round($net * (float)$l['tax_rate'] / 100, 2), '_rate' => (float)$l['tax_rate']];
                $used[(int)$l['grn_id']] = true;
            }
            $debited += $x['debited'];
        }
        if (count($used) !== count($grns)) throw AppException::validation(['receipt_lines' => 'Every selected receipt needs eligible, unbilled quantity.']);
        $sum = fn(array $w, string $k): float => round(array_sum(array_column($w, $k)), 2);
        foreach ($ways as $w) {
            if (!$w) continue;
            // Suppliers round roll by roll or on the total: a paisa a line is not a difference.
            $slack = 0.01001 + 0.01 * count($w);
            $freightTax = $bill['freight'] > 0 ? round($bill['freight'] * max(array_column($w, '_rate')) / 100, 2) : 0.0;
            $taxOk = abs($bill['tax_amount'] - $sum($w, 'tax_amount')) <= $slack || abs($bill['tax_amount'] - $sum($w, 'tax_amount') - $freightTax) <= $slack;
            if (abs($bill['taxable'] - $sum($w, 'taxable')) <= $slack && $taxOk) return ['lines' => self::clean($w), 'difference' => 0.0];
        }
        $best = abs($bill['taxable'] - $sum($ways['full'], 'taxable')) <= abs($bill['taxable'] - $sum($ways['kept'], 'taxable')) ? $ways['full'] : ($ways['kept'] ?: $ways['full']);
        if ($bill['difference_reason'] !== null) {
            if (!Permission::can($request->user, 'purchase.approve') && !Permission::can($request->user, 'accounts.manage')) throw AppException::forbidden('Accepting a bill that differs from the goods needs the accountant or the owner.');
            return ['lines' => self::clean($best), 'difference' => round($bill['taxable'] - $sum($best, 'taxable'), 2)];
        }
        $say = fn(array $w) => '₹' . number_format($sum($w, 'taxable'), 2) . ' with GST ₹' . number_format($sum($w, 'tax_amount'), 2);
        $msg = 'Selected goods total ' . $say($ways['full']) . ($ways['kept'] && $sum($ways['kept'], 'taxable') !== $sum($ways['full'], 'taxable') ? ' for everything the supplier invoiced, or ' . $say($ways['kept']) . ' for ' . ($debited > 0.0004 ? 'what we kept and what is on a debit note' : 'only what was accepted') : '')
            . '. Enter the invoice as printed; if its price really is different, say why under "Reason for the difference".';
        throw AppException::validation(['taxable' => $msg]);
    }

    private static function clean(array $w): array
    {
        foreach ($w as &$l) unset($l['_rate']);
        unset($l);
        return $w;
    }

    /** A price difference that was accepted changes what the goods cost, on the pieces of these receipts. */
    public static function costDifference(Request $request, int $billId, array $lines, float $difference, string $date): void
    {
        $all = array_sum(array_column($lines, 'taxable'));
        if (abs($difference) < 0.005 || $all <= 0) return;
        $left = $difference;
        foreach ($lines as $i => $l) {
            $part = $i === count($lines) - 1 ? round($left, 2) : round($difference * $l['taxable'] / $all, 2);
            $left -= $part;
            $gl = Database::fetch('SELECT gl.variant_id, gl.lot_no, gl.qty_accepted, g.location_id FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id WHERE gl.id = ?', [$l['grn_line_id']]);
            if ($part != 0.0 && (float)$gl['qty_accepted'] > 0) Database::insert('stock_cost_adjustments', ['variant_id' => (int)$gl['variant_id'], 'location_id' => (int)$gl['location_id'], 'lot_no' => $gl['lot_no'], 'source_type' => 'bill_difference', 'source_id' => $billId,
                'qty_basis' => (float)$gl['qty_accepted'], 'amount' => $part, 'adj_date' => $date, 'created_by' => (int)$request->user['user_id']]);
        }
    }
}
