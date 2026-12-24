<?php
declare(strict_types=1);

/**
 * Sales invoices and credit notes (AC-01). An invoice is CREATED from a
 * completed sale — never typed in again — and the unique key
 * (source_type, source_id, doc_type) makes "one sale, one invoice" hold even
 * when a request is retried. Posted invoices are corrected by credit note,
 * never deleted.
 */
final class InvoiceService
{
    /** The invoice for a dispatch: only the quantities shipped (UAT-14). */
    public static function forDispatch(int $dispatchId, ?int $userId): int
    {
        $existing = Database::value("SELECT id FROM invoices WHERE source_type = 'dispatch' AND source_id = ? AND doc_type = 'sales'", [$dispatchId]);
        if ($existing) return (int)$existing;
        $d = Database::fetch('SELECT d.*, so.party_id, so.discount_amount, so.freight_charge, so.freight_tax_rate, so.freight_tax_amount, so.ship_to, so.shipping_state_code FROM dispatches d JOIN sales_orders so ON so.id = d.so_id WHERE d.id = ?', [$dispatchId]);
        $orderLines = Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? ORDER BY id', [$d['so_id']]);
        $orderLines = SalesOrderService::withSavedRates((int)$d['so_id'], $orderLines, (float)$d['discount_amount']);
        $orderMoney = SalesOrderService::totals($orderLines, (float)$d['discount_amount']);
        $priced = array_combine(array_column($orderLines, 'id'), $orderMoney['lines']);
        $quantities = array_column($orderLines, 'qty', 'id');
        $shipped = [];
        $priorGoods = 0.0;
        foreach (Database::fetchAll("SELECT dl.* FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                                      WHERE d.so_id = ? AND d.status <> 'cancelled' AND dl.dispatch_id < ? ORDER BY dl.id", [$d['so_id'], $dispatchId]) as $l) {
            $lineId = (int)$l['so_line_id'];
            $priorLine = $shipped[$lineId] ?? 0.0;
            $shipped[$lineId] = $priorLine + (float)$l['qty'];
            if (isset($priced[$lineId])) {
                $priorGoods = round($priorGoods + self::slice($priced[$lineId], (float)$quantities[$lineId], $priorLine, (float)$l['qty'])['total'], 2);
            }
        }
        $lines = [];
        foreach (Database::fetchAll('SELECT * FROM dispatch_lines WHERE dispatch_id = ? ORDER BY id', [$dispatchId]) as $l) {
            $lineId = (int)$l['so_line_id'];
            $prior = $shipped[$lineId] ?? 0.0;
            $shipped[$lineId] = $prior + (float)$l['qty'];
            $snapshot = self::slice($priced[$lineId], (float)$quantities[$lineId], $prior, (float)$l['qty']);
            Database::update('dispatch_lines', ['money_snapshot' => json_encode($snapshot, JSON_THROW_ON_ERROR)], ['id' => $l['id']]);
            $lines[] = $snapshot;
        }
        $pos = $d['shipping_state_code'] ?? InvoicePrintController::buyer((int)$d['party_id'], $d['ship_to'])['state_code'];
        $taxable = array_sum(array_column($lines, 'taxable'));
        $tax = array_sum(array_column($lines, 'tax'));
        $goodsTotal = round($taxable + $tax, 2);
        $orderGoodsTotal = (float)($orderMoney['goods_total'] ?? $orderMoney['total']);
        $invFreight = 0.0;
        $invFreightTax = 0.0;
        $invFreightRate = 0.0;
        if ((float)($d['freight_charge'] ?? 0) > 0 && $orderGoodsTotal > 0) {
            $freightSlice = self::slice([
                'gross' => (float)$d['freight_charge'],
                'discount' => 0.0,
                'order_discount' => 0.0,
                'taxable' => (float)$d['freight_charge'],
                'tax' => (float)($d['freight_tax_amount'] ?? 0),
                'tax_rate' => (float)($d['freight_tax_rate'] ?? 0),
            ], $orderGoodsTotal, $priorGoods, $goodsTotal);
            $invFreight = $freightSlice['taxable'];
            $invFreightTax = $freightSlice['tax'];
            $invFreightRate = (float)($d['freight_tax_rate'] ?? 0);
        }
        $credit = (int)(Database::value('SELECT credit_days FROM parties WHERE id = ?', [$d['party_id']]) ?? 0);
        $taxable = round($taxable + $invFreight, 2);
        $tax = round($tax + $invFreightTax, 2);
        $total = round($taxable + $tax, 2);
        $id = Database::insert('invoices', [
            'invoice_no' => Sequence::next('invoice'), 'doc_type' => 'sales', 'party_id' => (int)$d['party_id'], 'source_type' => 'dispatch',
            'source_id' => $dispatchId, 'so_id' => (int)$d['so_id'], 'location_id' => (int)$d['location_id'], 'invoice_date' => date('Y-m-d'),
            'due_date' => date('Y-m-d', strtotime("+$credit days")), 'taxable' => $taxable, 'tax_amount' => $tax,
            'freight_charge' => $invFreight, 'freight_tax_rate' => $invFreightRate, 'freight_tax_amount' => $invFreightTax,
            'total' => $total,
            'status' => 'unpaid', 'created_by' => $userId, 'place_of_supply' => $pos,
        ]);
        Database::execute('UPDATE dispatches SET invoice_id = ? WHERE id = ?', [$id, $dispatchId]);
        // Money taken against the order at any counter (brief v2 D1): advances first, then what was paid at handover.
        OrderPayments::allocate((int)$d['so_id']);
        // A student's advance (meeting 2: "taken off at delivery") pays what is still due.
        self::applyStudentAdvance((int)$d['so_id'], $id, $userId);
        return $id;
    }

    /** A quantity slice receives the difference of cumulative cents, so split quantities sum to the source. */
    public static function slice(array $money, float $quantity, float $before, float $take): array
    {
        $from = $quantity > 0 ? min(1.0, $before / $quantity) : 0.0;
        $to = $quantity > 0 ? min(1.0, ($before + $take) / $quantity) : 0.0;
        $part = ['tax_rate' => (float)$money['tax_rate']];
        foreach (['gross', 'discount', 'order_discount', 'taxable', 'tax'] as $key) {
            $amount = (float)($money[$key] ?? 0);
            $part[$key] = round(round($amount * $to, 2) - round($amount * $from, 2), 2);
        }
        // The total is sliced on its own (not rebuilt from two separately rounded halves, which drifts by a paisa), and the tax is what is left of it.
        $total = (float)($money['total'] ?? ((float)($money['taxable'] ?? 0) + (float)($money['tax'] ?? 0)));
        $part['total'] = round(round($total * $to, 2) - round($total * $from, 2), 2);
        $part['tax'] = round($part['total'] - $part['taxable'], 2);
        return $part;
    }

    /** Posted line values for return valuation. Older dispatches use their retained invoice total. */
    public static function returnSourceLines(string $type, array $source): array
    {
        $id = (int)$source['id'];
        if ($type === 'dispatch') {
            $rows = Database::fetchAll('SELECT dl.id, dl.qty, dl.money_snapshot, sl.rate, sl.discount_pct, sl.tax_rate, sl.price_rule_id, sl.tax_included
                                        FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id WHERE dl.dispatch_id = ? ORDER BY dl.id', [$id]);
            foreach ($rows as &$row) $row['fixed_rate'] = $row['tax_rate'];   // an invoice without line values was made before the rate followed the discount
            unset($row);
            $base = SalesOrderService::totals($rows, 0);
            $invoice = $source['invoice_id'] ? Database::value('SELECT total FROM invoices WHERE id = ?', [$source['invoice_id']]) : null;
            $fallback = SalesOrderService::totals($rows, $invoice === null ? 0 : max(0, round($base['total'] - (float)$invoice, 2)))['lines'];
            return array_combine(array_column($rows, 'id'), array_map(
                fn($i, $row) => $row['money_snapshot'] ? json_decode($row['money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : $fallback[$i], array_keys($rows), $rows
            ));
        }
        $rows = Database::fetchAll('SELECT id, qty, rate, discount, promo_discount, line_total, tax_rate FROM pos_bill_lines WHERE bill_id = ? ORDER BY id', [$id]);
        $total = round(array_sum(array_column($rows, 'line_total')), 2);
        $baseTax = array_map(fn($l) => Pricing::line(1, (float)$l['line_total'], 0, (float)$l['tax_rate'], true)['tax'], $rows);
        $originalTax = array_sum($baseTax);
        $value = $taxWeight = $priorGross = $priorTax = 0.0;
        $posted = [];
        foreach ($rows as $i => $row) {
            $m = ['gross' => round((float)$row['qty'] * (float)$row['rate'], 2), 'discount' => round((float)$row['discount'] + (float)$row['promo_discount'], 2)];
            $value += (float)$row['line_total'];
            $taxWeight += $baseTax[$i];
            $gross = $total > 0 ? round((float)$source['net_amount'] * $value / $total, 2) : 0;
            $tax = $originalTax > 0 ? round((float)$source['tax_amount'] * $taxWeight / $originalTax, 2) : 0;
            $m['total'] = round($gross - $priorGross, 2);
            $m['tax'] = round($tax - $priorTax, 2);
            $m['taxable'] = round($m['total'] - $m['tax'], 2);
            $m['order_discount'] = round((float)$row['line_total'] - $m['total'], 2);
            $posted[$row['id']] = $m + ['tax_rate' => (float)$row['tax_rate']];
            $priorGross = $gross;
            $priorTax = $tax;
        }
        return $posted;
    }

    /** A credit note for a sales return against a dispatched (invoiced) order. */
    public static function creditNote(int $returnId, float $amount, ?int $userId): int
    {
        $existing = Database::value("SELECT id FROM invoices WHERE source_type = 'sales_return' AND source_id = ? AND doc_type = 'credit_note'", [$returnId]);
        if ($existing) return (int)$existing;
        $r = Database::fetch('SELECT * FROM sales_returns WHERE id = ?', [$returnId]);
        $originalId = Database::value('SELECT invoice_id FROM ' . ($r['source_type'] === 'dispatch' ? 'dispatches' : 'pos_bills') . ' WHERE id = ?', [$r['source_id']]);
        $original = $originalId ? Database::fetch('SELECT id, total, status, place_of_supply FROM invoices WHERE id = ? FOR UPDATE', [$originalId]) : null;
        if ($original) {
            if ($original['status'] === 'cancelled') throw AppException::invalidState('This invoice is cancelled.');
            $credited = (float)Database::value("SELECT COALESCE(SUM(c.total),0) FROM invoices c
                WHERE c.doc_type = 'credit_note' AND c.status <> 'cancelled' AND (c.ref_invoice_id = ? OR (c.ref_invoice_id IS NULL
                    AND c.source_type = 'sales_return' AND EXISTS (SELECT 1 FROM sales_returns r WHERE r.id = c.source_id AND r.source_type = ? AND r.source_id = ?))) FOR UPDATE",
                [$originalId, $r['source_type'], $r['source_id']]);
            if ($amount > (float)$original['total'] - $credited + 0.004) throw AppException::businessRule('The credit would exceed the original invoice value.');
        }
        $pos = $original['place_of_supply'] ?? null;
        $pos ??= InvoicePrintController::buyer($r['party_id'] !== null ? (int)$r['party_id'] : null)['state_code'];
        $rows = Database::fetchAll('SELECT id, money_snapshot FROM sales_return_lines WHERE return_id = ? ORDER BY id', [$returnId]);
        $snapshots = array_map(fn($line) => $line['money_snapshot'] ? json_decode($line['money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : null, $rows);
        $value = round(array_sum(array_column($snapshots, 'total')), 2);
        $remaining = $amount;
        $cumulative = 0.0;
        $tax = 0.0;
        foreach ($snapshots as $i => $m) {
            if (!$m || $value <= 0 || $m['total'] <= 0) continue;
            $cumulative += $m['total'];
            $share = round($remaining - ($amount - round($amount * $cumulative / $value, 2)), 2);
            $remaining = round($remaining - $share, 2);
            $credit = self::slice($m, $m['total'], 0.0, $share);
            $credit['taxable'] = round($share - $credit['tax'], 2);
            $credit['total'] = $share;
            $tax += $credit['tax'];
            Database::update('sales_return_lines', ['credit_money_snapshot' => json_encode($credit, JSON_THROW_ON_ERROR)], ['id' => $rows[$i]['id']]);
        }
        $id = Database::insert('invoices', [
            'invoice_no' => Sequence::next('credit_note'), 'doc_type' => 'credit_note', 'party_id' => $r['party_id'], 'source_type' => 'sales_return',
            'source_id' => $returnId, 'so_id' => $r['so_id'], 'location_id' => (int)$r['location_id'], 'invoice_date' => $r['return_date'],
            'taxable' => round($amount - $tax, 2), 'tax_amount' => round($tax, 2), 'total' => $amount, 'paid' => 0, 'status' => 'unpaid', 'created_by' => $userId,
            'ref_invoice_id' => $originalId ?: null, 'place_of_supply' => $pos,
        ]);
        Database::execute('UPDATE sales_returns SET credit_note_id = ? WHERE id = ?', [$id, $returnId]);
        return $id;
    }

    /**
     * Recompute paid / status of one invoice or supplier bill: its posted payment allocations plus
     * its active settlements that are not money (debit / credit notes, TDS, write-off — the
     * doc_settlements table). Anything that settles a document adds a row there and calls this.
     */
    public static function refreshPaid(string $docType, int $docId): void
    {
        $table = $docType === 'invoice' ? 'invoices' : 'supplier_bills';
        $paid = (float)Database::value(
            "SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.doc_type = ? AND a.doc_id = ? AND p.status = 'posted'",
            [$docType, $docId]
        ) + (float)Database::value(
            "SELECT COALESCE(SUM(amount),0) FROM doc_settlements WHERE doc_type = ? AND doc_id = ? AND status = 'active'",
            [$docType, $docId]
        );
        $paid = round($paid, 2);
        Database::execute(
            "UPDATE `$table` SET paid = ?, status = IF(status = 'cancelled', 'cancelled', IF(? + 0.004 >= total, 'paid', IF(? > 0, 'part_paid', 'unpaid'))) WHERE id = ?",
            [$paid, $paid, $paid, $docId]
        );
    }

    /**
     * The student's advance against the invoice of their order: an "advance" payment allocated to the
     * invoice and an "applied" entry in the student's ledger, both for the same amount — as far as the
     * balance goes. Row-locks the student, so a counter bill cannot spend the same advance at once.
     */
    public static function applyStudentAdvance(int $soId, int $invoiceId, ?int $userId): float
    {
        $so = Database::fetch('SELECT so.party_id, so.so_no, so.student_id, so.fulfil_location_id, st.name AS student_name FROM sales_orders so JOIN students st ON st.id = so.student_id WHERE so.id = ?', [$soId]);
        if (!$so) return 0.0;
        $sid = (int)$so['student_id'];
        Database::fetch('SELECT id FROM students WHERE id = ? FOR UPDATE', [$sid]);
        $balance = AdvanceController::available($sid);
        $inv = Database::fetch('SELECT invoice_no, total, paid FROM invoices WHERE id = ? FOR UPDATE', [$invoiceId]);
        $apply = round(min($balance, (float)$inv['total'] - (float)$inv['paid']), 2);
        if ($apply <= 0) return 0.0;
        $pid = Database::insert('payments', [
            'payment_no' => Sequence::next('payment_in'), 'direction' => 'in', 'party_id' => (int)$so['party_id'], 'payment_date' => date('Y-m-d'),
            'amount' => $apply, 'method' => 'advance', 'reference' => 'STU:' . $sid, 'notes' => 'Advance of ' . $so['student_name'] . ' on ' . $so['so_no'], 'created_by' => $userId,
        ]);
        Database::insert('payment_allocations', ['payment_id' => $pid, 'doc_type' => 'invoice', 'doc_id' => $invoiceId, 'amount' => $apply]);
        Database::insert('student_advances', [
            'entry_no' => Sequence::next('student_advance'), 'student_id' => $sid, 'kind' => 'applied', 'amount' => $apply, 'method' => 'adjustment',
            'reference' => $inv['invoice_no'], 'location_id' => (int)$so['fulfil_location_id'], 'sales_order_id' => $soId,
            'purpose' => 'Delivery of ' . $so['so_no'], 'created_by' => $userId,
        ]);
        self::refreshPaid('invoice', $invoiceId);
        return $apply;
    }

}
