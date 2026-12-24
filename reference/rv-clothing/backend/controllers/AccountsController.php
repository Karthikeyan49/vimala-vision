<?php
declare(strict_types=1);

/**
 * AC-01 Invoices & Supplier Bills and AC-02 Payments & Outstanding.
 * Checks (blueprint AC-01, AC-02):
 *   • one sale creates one invoice even after a retry (InvoiceService, unique key)
 *   • the same supplier + bill number gives a duplicate warning
 *   • posted sales are corrected by return / credit note, never deleted
 *   • one payment may settle several documents, never more than is due
 *   • offline UPI stays "pending verification" until accounts reconcile it
 *   • a POS day with a cash/UPI variance needs a reason and a supervisor's approval
 */
class AccountsController
{
    private const BILL_LOCATION = 'COALESCE(b.location_id, (SELECT location_id FROM goods_receipts WHERE id = b.grn_id), (SELECT location_id FROM purchase_orders WHERE id = b.po_id))';

    /** A null location denotes a company-wide financial record. */
    public static function assertLocation(Request $request, int|string|null $locationId): void
    {
        if ($locationId !== null) Scope::assert($request, (int)$locationId);
        elseif (Scope::locations($request->user) !== null) throw AppException::forbidden('This financial record requires all-location access.');
    }

    private static function locationFilter(Request $request, string $column, array &$params): string
    {
        $sql = Scope::sql($request->user, $column, $params);
        if ($loc = (int)$request->query('location_id', 0)) {
            $sql .= " AND $column = ?";
            $params[] = $loc;
        }
        return $sql;
    }

    private static function billLocation(array $bill): int|null
    {
        $loc = $bill['location_id'] ?? ($bill['grn_id'] ? Database::value('SELECT location_id FROM goods_receipts WHERE id = ?', [$bill['grn_id']]) : null)
            ?? ($bill['po_id'] ? Database::value('SELECT location_id FROM purchase_orders WHERE id = ?', [$bill['po_id']]) : null);
        return $loc === null ? null : (int)$loc;
    }

    public static function assertBillScope(Request $request, int $id): void
    {
        $bill = Database::fetch('SELECT location_id, grn_id, po_id FROM supplier_bills WHERE id = ?', [$id]);
        if (!$bill) throw AppException::notFound('Supplier bill');
        self::assertLocation($request, self::billLocation($bill));
    }
    // ── AC-01 ───────────────────────────────────────────────────────────────

    // GET /invoices?tab=sales|credit_notes|debit_notes&status=&party_id=&search=&from=&to=
    public function invoices(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $tab = (string)$request->query('tab', 'sales');
        $where .= ' AND i.doc_type = ?';
        $params[] = $tab === 'credit_notes' ? 'credit_note' : ($tab === 'debit_notes' ? 'debit_note' : 'sales');
        if ($st = (string)$request->query('status', '')) { if (in_array($st, ['unpaid', 'part_paid', 'paid', 'cancelled'], true)) { $where .= ' AND i.status = ?'; $params[] = $st; } }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND i.party_id = ?'; $params[] = $pid; }
        if ($f = (string)$request->query('from', '')) { $where .= ' AND i.invoice_date >= ?'; $params[] = $f; }
        if ($t = (string)$request->query('to', '')) { $where .= ' AND i.invoice_date <= ?'; $params[] = $t; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (i.invoice_no LIKE ? OR p.name LIKE ? OR so.so_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= self::locationFilter($request, 'i.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "i.*, p.name AS party_name, so.so_no,
             CASE i.source_type WHEN 'dispatch' THEN (SELECT dispatch_no FROM dispatches WHERE id = i.source_id)
                                WHEN 'pos_bill' THEN (SELECT bill_no FROM pos_bills WHERE id = i.source_id)
                                WHEN 'sales_return' THEN (SELECT return_no FROM sales_returns WHERE id = i.source_id) ELSE NULL END AS source_no,
             GREATEST(i.total - i.paid, 0) AS due",
            'FROM invoices i LEFT JOIN parties p ON p.id = i.party_id LEFT JOIN sales_orders so ON so.id = i.so_id' . $where,
            $params, ['date' => 'i.invoice_date', 'due' => '(i.due_date IS NULL) ASC, i.due_date', 'no' => 'i.invoice_no', 'total' => 'i.total', 'party' => 'p.name'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['taxable', 'tax_amount', 'total', 'paid', 'due'], [], ['party_id', 'source_id', 'so_id', 'location_id']), $pg, 200, ['summary' => ['counts' => $this->docCounts($request)]]);
    }

    // GET /invoices/{id}
    public function invoice(Request $request): void
    {
        Response::success(self::loadInvoice((int)$request->param('id'), $request));
    }

    private static function loadInvoice(int $id, Request $request): array
    {
        $i = Database::fetch('SELECT i.*, p.name AS party_name, p.gstin AS party_gstin, p.address AS party_address, p.mobile AS party_mobile, so.so_no, so.customer_po_ref, l.name AS location_name
                                FROM invoices i LEFT JOIN parties p ON p.id = i.party_id LEFT JOIN sales_orders so ON so.id = i.so_id LEFT JOIN locations l ON l.id = i.location_id WHERE i.id = ?', [$id]);
        if (!$i) throw AppException::notFound('Invoice');
        self::assertLocation($request, $i['location_id']);
        $i = Cast::row($i, ['taxable', 'tax_amount', 'total', 'paid', 'tax_rate'], [], ['party_id', 'source_id', 'so_id', 'ref_invoice_id']);
        if ($i['source_type'] === 'dispatch') {
            $i['lines'] = Cast::rows(Database::fetchAll(
                "SELECT dl.qty, sl.rate, sl.discount_pct, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(dl.money_snapshot, '$.tax_rate')), sl.tax_rate) AS tax_rate, v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, sl.printed_name
                   FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                  WHERE dl.dispatch_id = ?", [$i['source_id']]), ['qty', 'rate', 'discount_pct', 'tax_rate']);
        } elseif ($i['source_type'] === 'manual') {
            $i['lines'] = [];
        } elseif ($i['source_type'] === 'pos_bill') {
            $i['pos_bill'] = Cast::row(Database::fetch('SELECT id, bill_no, location_id FROM pos_bills WHERE id = ?', [$i['source_id']]), [], [], ['id', 'location_id']);
            $i['lines'] = [];
        } else {
            $i['lines'] = Cast::rows(Database::fetchAll(
                "SELECT x.qty, x.rate, 0 AS discount_pct, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.tax_rate')), 0) AS tax_rate, v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, NULL AS printed_name
                   FROM sales_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id WHERE x.return_id = ?", [$i['source_id']]), ['qty', 'rate', 'discount_pct', 'tax_rate']);
        }
        $i['payments'] = Cast::rows(Database::fetchAll(
            "SELECT p.id, p.payment_no, p.payment_date, p.method, p.reference, p.status, a.amount FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
              WHERE a.doc_type = 'invoice' AND a.doc_id = ? ORDER BY p.payment_date DESC, p.id DESC", [$id]), ['amount']);
        $i['settlements'] = Cast::rows(Database::fetchAll(
            "SELECT s.id, s.source_type, s.source_id, s.amount, s.status, s.note, s.created_at,
                    CASE s.source_type WHEN 'credit_note' THEN (SELECT invoice_no FROM invoices WHERE id = s.source_id) WHEN 'debit_note' THEN (SELECT dn_no FROM debit_notes WHERE id = s.source_id) ELSE NULL END AS source_no
               FROM doc_settlements s WHERE s.doc_type = 'invoice' AND s.doc_id = ? ORDER BY s.id DESC", [$id]), ['amount'], [], ['source_id']);
        $i['applied_to'] = Cast::rows(Database::fetchAll(
            "SELECT s.id, s.doc_id AS invoice_id, i2.invoice_no, s.amount, s.status FROM doc_settlements s JOIN invoices i2 ON i2.id = s.doc_id
              WHERE s.doc_type = 'invoice' AND s.source_type = 'credit_note' AND s.source_id = ? ORDER BY s.id DESC", [$id]), ['amount'], [], ['invoice_id']);
        $i['ref_invoice_no'] = $i['ref_invoice_id'] ? Database::value('SELECT invoice_no FROM invoices WHERE id = ?', [$i['ref_invoice_id']]) : null;
        $i['business'] = ['name' => Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin'), 'footer' => Settings::get('invoice_footer')];
        return $i;
    }

    public function updateInvoice(Request $request): void
    {
        $id = (int)$request->param('id');
        foreach (array_keys($request->body()) as $key) if (!in_array($key, ['remarks', 'version'], true)) throw AppException::validation([$key => 'Posted invoices allow notes only. Correct money or stock with a credit note or return.']);
        $in = new Input($request->body());
        $remarks = $in->str('remarks', false, 255, 'Notes');
        $in->done();
        Idempotency::run($request, 'invoices.update_notes', function () use ($request, $id, $remarks) {
            $old = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Invoice');
            self::assertLocation($request, $old['location_id']);
            if ($old['status'] === 'cancelled') throw AppException::invalidState('Cancelled invoices are retained as evidence. Use a new document.');
            RecordEdit::save($request, 'invoices', $old, ['remarks' => $remarks], 'invoice_notes_updated');
            return [self::loadInvoice($id, $request), 'Invoice notes saved'];
        }, true);
    }

    // GET /supplier-bills?status=&supplier_id=&from=&to=&search=
    public function bills(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($st = (string)$request->query('status', '')) { if (in_array($st, ['unpaid', 'part_paid', 'paid', 'cancelled'], true)) { $where .= ' AND b.status = ?'; $params[] = $st; } }
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND b.supplier_id = ?'; $params[] = $sid; }
        if ($f = (string)$request->query('from', '')) { $where .= ' AND b.bill_date >= ?'; $params[] = $f; }
        if ($t = (string)$request->query('to', '')) { $where .= ' AND b.bill_date <= ?'; $params[] = $t; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (b.bill_no LIKE ? OR p.name LIKE ? OR po.po_no LIKE ? OR g.grn_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        $where .= self::locationFilter($request, self::BILL_LOCATION, $params);
        [$rows, $pg] = ListQuery::run($request,
            'b.*, p.name AS supplier_name, po.po_no, g.grn_no, GREATEST(b.total - b.paid, 0) AS due, DATEDIFF(b.due_date, CURDATE()) AS due_in_days',
            'FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id LEFT JOIN purchase_orders po ON po.id = b.po_id LEFT JOIN goods_receipts g ON g.id = b.grn_id' . $where,
            $params, ['date' => 'b.bill_date', 'due' => '(b.due_date IS NULL) ASC, b.due_date', 'total' => 'b.total', 'no' => 'b.bill_no', 'party' => 'p.name'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['taxable', 'tax_amount', 'freight', 'total', 'paid', 'due'], [], ['supplier_id', 'po_id', 'grn_id', 'credit_days', 'due_in_days']), $pg, 200, ['summary' => ['counts' => $this->docCounts($request)]]);
    }

    // POST /supplier-bills { supplier_id, bill_no, bill_date, bill_type?, po_id?, grn_id?, due_date?, taxable, tax_amount?, freight?, itc_eligible?, remarks?, confirm_duplicate? }
    // A bill for goods is linked to its PO or goods receipt; a service or expense bill needs no link.
    public function createBill(Request $request): void
    {
        $in = new Input($request->body());
        $d = [
            'supplier_id' => $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier'),
            'bill_no'     => $in->str('bill_no', true, 60, 'Bill number'),
            'bill_date'   => $in->date('bill_date', false, 'Bill date'),
            'bill_type'   => $in->enum('bill_type', ['goods', 'service', 'expense'], false, 'goods'),
            'po_id'       => $in->int('po_id', false, 1),
            'grn_id'      => $in->int('grn_id', false, 1),
            'location_id' => $in->int('location_id', false, 1),
            'due_date'    => $in->date('due_date', false),
            'taxable'     => $in->money('taxable', true, true, 99999999.99, 'Taxable value'),
            'tax_amount'  => $in->money('tax_amount', false, true) ?? 0.0,
            'freight'     => $in->money('freight', false, true) ?? 0.0,
            'itc_eligible' => $in->bool('itc_eligible', true) ? 1 : 0,
            'round_off'   => $in->num('round_off', false, -1, 1, 'Round-off') ?? 0.0,
            'difference_reason' => $in->str('difference_reason', false, 255, 'Reason for the difference'),
            'remarks'     => $in->str('remarks', false, 2000),
        ];
        $freightToCost = $in->bool('freight_to_cost', false);
        $grns = $in->ids('grn_ids', false, 50, 'receipt');
        $allocations = [];
        foreach ($in->rows('receipt_lines', false, 300, 'receipt line') as $i => $row) {
            $li = new Input($row);
            $lineId = $li->int('grn_line_id', true, 1);
            $qty = $li->qty('qty', true);
            $in->absorb($li, "receipt_lines.$i");
            if ($lineId && isset($allocations[$lineId])) $in->fail("receipt_lines.$i.grn_line_id", 'A receipt line is listed twice');
            if ($lineId) $allocations[$lineId] = $qty;
        }
        if ($d['grn_id']) $grns[] = $d['grn_id'];
        $grns = array_values(array_unique($grns));
        sort($grns);
        $d['grn_id'] ??= $grns[0] ?? null;
        $confirm = $in->bool('confirm_duplicate');
        $in->done();
        if ($d['bill_type'] === 'goods' && !$d['po_id'] && !$d['grn_id']) throw AppException::validation(['po_id' => 'Link the bill to its PO or goods receipt']);
        Idempotency::run($request, 'supplier_bills.create', function () use ($request, $d, $confirm, $grns, $allocations, $freightToCost) {
            $sup = Database::fetch('SELECT id, credit_days FROM parties WHERE id = ? AND (is_supplier = 1 OR is_job_worker = 1) FOR UPDATE', [$d['supplier_id']]);
            if (!$sup) throw AppException::validation(['supplier_id' => 'Choose a supplier']);
            $g = null;
            if ($d['grn_id']) {
                $g = Database::fetch('SELECT * FROM goods_receipts WHERE id = ?', [$d['grn_id']]);
                if (!$g || (int)$g['supplier_id'] !== $d['supplier_id']) throw AppException::validation(['grn_id' => 'That goods receipt is not from this supplier']);
                if ($d['po_id'] === null && $g['po_id'] !== null) $d['po_id'] = (int)$g['po_id'];
            }
            if ($d['bill_date'] === null) {
                $d['bill_date'] = $g['supplier_bill_date'] ?? null;
                if ($d['bill_date'] === null) throw AppException::validation(['bill_date' => 'Bill date is required']);
            }
            $po = null;
            if ($d['po_id']) {
                $po = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$d['po_id']]);
                if (!$po || (int)$po['supplier_id'] !== $d['supplier_id']) {
                    throw AppException::validation(['po_id' => 'That PO is not from this supplier']);
                }
                Scope::assert($request, (int)$po['location_id']);
            }
            $sourceLocation = $g['location_id'] ?? $po['location_id'] ?? null;
            if ($sourceLocation !== null && $d['location_id'] !== null && $d['location_id'] !== (int)$sourceLocation) throw AppException::validation(['location_id' => 'Use the receipt or PO location']);
            $d['location_id'] ??= $sourceLocation !== null ? (int)$sourceLocation : null;
            self::assertLocation($request, $d['location_id']);
            $match = [];
            if ($grns) {
                if ($d['bill_type'] !== 'goods') throw AppException::validation(['bill_type' => 'Only goods bills can be matched to receipts']);
                // One invoice may cover several orders or places: then it belongs to none of the orders alone.
                $pos = array_unique(array_map('intval', Database::fetchColumn('SELECT COALESCE(po_id, 0) FROM goods_receipts WHERE id IN (' . Database::placeholders($grns) . ')', $grns)));
                if (count($pos) > 1) { $d['po_id'] = null; $po = null; }
                $m = SupplierBillMatch::match($request, $d, $grns, $allocations);
                $match = $m['lines'];
                $d['price_difference'] = $m['difference'];
            } elseif ($allocations) {
                throw AppException::validation(['grn_ids' => 'Select the receipts for these lines']);
            } elseif ($d['bill_type'] === 'goods' && $po && Database::value("SELECT id FROM goods_receipts WHERE po_id = ? AND status <> 'cancelled' LIMIT 1 FOR UPDATE", [$po['id']])) {
                throw AppException::validation(['grn_id' => 'Select accepted goods receipts for this PO']);
            }
            if (abs($d['price_difference'] ?? 0.0) < 0.005) $d['difference_reason'] = null;
            $dup = Database::fetch("SELECT id, bill_date FROM supplier_bills WHERE supplier_id = ? AND bill_no = ? AND status <> 'cancelled'", [$d['supplier_id'], $d['bill_no']]);
            if ($dup && !$confirm) {
                throw new AppException("Bill {$d['bill_no']} from this supplier is already recorded (dated {$dup['bill_date']}). Record it again?", 409, 'duplicate_warning', ['duplicates' => [$dup]]);
            }
            $resolvedDays = ($g && $g['due_days'] !== null)
                ? (int)$g['due_days']
                : (($po && $po['credit_days'] !== null) ? (int)$po['credit_days'] : (int)($sup['credit_days'] ?? 0));
            if ($d['due_date'] === null) {
                $d['due_date'] = date('Y-m-d', strtotime($d['bill_date'] . ' +' . $resolvedDays . ' days'));
                $d['credit_days'] = $resolvedDays;
            } else {
                $d['credit_days'] = (int)max(0, round((strtotime($d['due_date']) - strtotime($d['bill_date'])) / 86400));
            }
            $d['total'] = round($d['taxable'] + $d['tax_amount'] + $d['freight'] + $d['round_off'], 2);
            $d['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('supplier_bills', $d);
            foreach ($match as $line) Database::insert('supplier_bill_receipt_lines', ['bill_id' => $id] + $line);
            SupplierBillMatch::costDifference($request, $id, $match, (float)($d['price_difference'] ?? 0), $d['bill_date']);
            if ($freightToCost && $d['freight'] > 0.004 && $match) {
                $goods = array_sum(array_column($match, 'taxable'));
                $left = $d['freight'];
                foreach (array_values($grns) as $k => $g1) {
                    $part = $k === count($grns) - 1 ? $left : round($d['freight'] * array_sum(array_column(array_filter($match, fn($x) => $x['grn_id'] === $g1), 'taxable')) / max(0.01, $goods), 2);
                    $left = round($left - $part, 2);
                    if ($part > 0.004) LandedCostController::add($request, $g1, 'Freight on bill ' . $d['bill_no'], $part, 'value', ['supplier_id' => $d['supplier_id'], 'bill_ref' => $d['bill_no'], 'supplier_bill_id' => $id], $d['bill_date']);
                }
            }
            Audit::log($request, 'supplier_bill_recorded', 'supplier_bills', $id, null, $d);
            $advAllocated = $d['po_id'] ? self::b1AllocatePoAdvances($request, (int)$d['po_id'], $id) : 0.0;
            $msg = $advAllocated > 0.004
                ? 'Supplier bill recorded (₹' . number_format($advAllocated, 2) . ' allocated from PO advance)'
                : 'Supplier bill recorded';
            if ($po && $d['freight'] > (float)$po['freight'] + 0.01) $msg .= '. Freight is ₹' . number_format($d['freight'] - (float)$po['freight'], 2) . ' more than on ' . $po['po_no'];
            if (abs($d['price_difference'] ?? 0) > 0.004) $msg .= '. ₹' . number_format(abs($d['price_difference']), 2) . ($d['price_difference'] > 0 ? ' more' : ' less') . ' than agreed, put in the cost of the goods';
            return [Cast::row(Database::fetch('SELECT * FROM supplier_bills WHERE id = ?', [$id]), ['taxable', 'tax_amount', 'freight', 'total', 'paid'], ['itc_eligible'], ['supplier_id', 'po_id', 'grn_id', 'credit_days']), $msg, 201];
        }, true);
    }

    // POST /supplier-bills/{id}/cancel { reason }
    public function cancelBill(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $b = Database::fetch('SELECT * FROM supplier_bills WHERE id = ? FOR UPDATE', [$id]);
            if (!$b) throw AppException::notFound('Supplier bill');
            self::assertLocation($request, self::billLocation($b));
            if ($b['status'] === 'cancelled') throw AppException::invalidState('Already cancelled.');
            if ((float)$b['paid'] > 0) throw AppException::invalidState('Payments or credits are allocated to this bill — void or reverse them first.');
            Database::execute("UPDATE supplier_bills SET status = 'cancelled', remarks = CONCAT(COALESCE(remarks,''), ?) WHERE id = ?", ["\nCancelled: $reason", $id]);
            Database::execute("DELETE FROM stock_cost_adjustments WHERE source_type = 'bill_difference' AND source_id = ?", [$id]);
            // The job-work receipts and rework adjustments on it can be billed again.
            Database::execute('DELETE FROM job_work_bill_items WHERE bill_id = ?', [$id]);
            Database::execute('UPDATE job_work_adjustments SET bill_id = NULL WHERE bill_id = ?', [$id]);
            Audit::log($request, 'supplier_bill_cancelled', 'supplier_bills', $id, null, ['reason' => $reason]);
        });
        Response::success(null, 'Bill cancelled');
    }

    // ── AC-a Finance summary ────────────────────────────────────────────────

    /**
     * GET /finance/summary?from=&to=&month=YYYY-MM — the money check on one page. Money in and out between
     * the dates; what is still open as of today; cash and bank balances; the month's sales, collections,
     * purchases, expenses and the GST estimate; money not yet allocated.
     */
    public function summary(Request $request): void
    {
        self::assertLocation($request, null);
        $from = (string)$request->query('from', date('Y-m-01'));
        $to = (string)$request->query('to', date('Y-m-d'));
        foreach ([$from, $to] as $d) if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)) throw AppException::validation(['from' => 'Dates are YYYY-MM-DD']);
        $month = (string)$request->query('month', substr($to, 0, 7));
        [$mFrom, $mTo] = GstReturns::range($month);
        if ($from > $to) throw AppException::validation(['from' => 'From date must be on or before the to date']);
        $trendStart = date('Y-m-d', strtotime("$mFrom -5 months"));
        $movements = MoneyBook::movements(min($from, $trendStart), max($to, $mTo));
        $period = array_filter($movements, fn($r) => $r['mv_date'] >= $from && $r['mv_date'] <= $to);
        $cashFlow = MoneyBook::movementTotals($period);
        $byMonth = [];
        foreach ($movements as $movement) $byMonth[substr($movement['mv_date'], 0, 7)][] = $movement;
        $posInvoice = MoneyBook::POS_INVOICE_SOURCE;
        $methods = Settings::PAYMENT_METHODS;
        $counter = Database::fetch(
            "SELECT COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(upi_amount),0) AS upi, COUNT(*) AS bills
               FROM pos_bills WHERE status <> 'void' AND billed_at >= ? AND billed_at < DATE_ADD(?, INTERVAL 1 DAY)", [$from, $to]);
        $refunds = array_sum(array_column(array_filter($period, fn($r) => in_array($r['provider'], ['pos_cash_refund_out', 'pos_upi_refund_out'], true)), 'amount'));
        $byMethod = fn(string $dir) => array_map(fn($r) => ['key' => $r['method'], 'label' => $methods[$r['method']] ?? $r['method'], 'total' => round((float)$r['total'], 2)],
            Database::fetchAll("SELECT method, SUM(amount) AS total FROM payments WHERE direction = ? AND status = 'posted' AND payment_date BETWEEN ? AND ? GROUP BY method ORDER BY total DESC", [$dir, $from, $to]));
        $received = $byMethod('in');
        $paid = $byMethod('out');
        $paidTo = array_map(fn($r) => ['key' => $r['k'], 'label' => $r['k'] === 'job_worker' ? 'Job-work units' : 'Suppliers', 'total' => round((float)$r['total'], 2)], Database::fetchAll(
            "SELECT IF(pt.is_job_worker = 1 AND pt.is_supplier = 0, 'job_worker', 'supplier') AS k, SUM(p.amount) AS total
               FROM payments p JOIN parties pt ON pt.id = p.party_id
              WHERE p.direction = 'out' AND p.status = 'posted' AND p.payment_date BETWEEN ? AND ? GROUP BY k", [$from, $to]));
        $counterIn = round((float)$counter['cash'] + (float)$counter['upi'] - $refunds, 2);
        $receivedIn = round(array_sum(array_column($received, 'total')), 2);
        $out = round(array_sum(array_column($paid, 'total')), 2);
        $open = Database::fetch(
            "SELECT (SELECT COALESCE(SUM(total - paid),0) FROM invoices WHERE doc_type IN ('sales','debit_note') AND status IN ('unpaid','part_paid')) AS to_collect,
                    (SELECT COALESCE(SUM(total - paid),0) FROM invoices WHERE doc_type IN ('sales','debit_note') AND status IN ('unpaid','part_paid') AND COALESCE(due_date, invoice_date) < CURDATE()) AS to_collect_overdue,
                    (SELECT COALESCE(SUM(total - paid),0) FROM supplier_bills WHERE status IN ('unpaid','part_paid')) AS to_pay,
                    (SELECT COALESCE(SUM(total - paid),0) FROM supplier_bills WHERE status IN ('unpaid','part_paid') AND due_date < CURDATE()) AS to_pay_overdue,
                    (SELECT COUNT(*) FROM pos_bills WHERE upi_amount > 0 AND upi_verified = 0 AND status <> 'void') AS upi_unverified");

        $debtors = Cast::rows(Database::fetchAll(
            "SELECT p.id AS party_id, p.name, SUM(i.total - i.paid) AS amount, SUM(IF(COALESCE(i.due_date, i.invoice_date) < CURDATE(), i.total - i.paid, 0)) AS overdue, COUNT(*) AS documents
               FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid')
              GROUP BY p.id, p.name ORDER BY amount DESC LIMIT 5"), ['amount', 'overdue'], [], ['party_id', 'documents']);
        $creditors = Cast::rows(Database::fetchAll(
            "SELECT p.id AS party_id, p.name, SUM(b.total - b.paid) AS amount, SUM(IF(b.due_date < CURDATE(), b.total - b.paid, 0)) AS overdue, COUNT(*) AS documents
               FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.status IN ('unpaid','part_paid')
              GROUP BY p.id, p.name ORDER BY amount DESC LIMIT 5"), ['amount', 'overdue'], [], ['party_id', 'documents']);
        $msme = Database::fetch(
            "SELECT COALESCE(SUM(b.total - b.paid),0) AS amount, COUNT(*) AS bills, COUNT(DISTINCT b.supplier_id) AS vendors
               FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id
              WHERE p.msme_type IS NOT NULL AND b.status IN ('unpaid','part_paid') AND DATEDIFF(CURDATE(), b.bill_date) > 45");
        $due7 = Database::fetch(
            "SELECT COALESCE(SUM(total - paid),0) AS amount, COUNT(*) AS bills
               FROM supplier_bills
              WHERE status IN ('unpaid','part_paid') AND due_date >= CURDATE() AND due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)");

        $balances = MoneyBook::balances(date('Y-m-d'));
        $accounts = [];
        $totals = ['cash' => 0.0, 'bank' => 0.0, 'upi' => 0.0, 'card' => 0.0];
        foreach (MoneyBook::accounts() as $a) {
            if (!$a['is_active']) continue;
            $accounts[] = ['id' => $a['id'], 'code' => $a['code'], 'name' => $a['name'], 'type' => $a['type'], 'balance' => $balances[$a['id']] ?? 0.0];
            $totals[$a['type']] += $balances[$a['id']] ?? 0.0;
        }

        $mo = Database::fetch(
            "SELECT (SELECT COALESCE(SUM(total),0) FROM invoices WHERE doc_type IN ('sales','debit_note') AND source_type <> '$posInvoice' AND status <> 'cancelled' AND invoice_date BETWEEN ? AND ?) AS invoiced,
                    (SELECT COALESCE(SUM(total),0) FROM invoices WHERE doc_type = 'credit_note' AND status <> 'cancelled' AND invoice_date BETWEEN ? AND ?) AS credit_notes,
                    (SELECT COALESCE(SUM(net_amount),0) FROM pos_bills WHERE status <> 'void' AND DATE(billed_at) BETWEEN ? AND ?) AS counter,
                    (SELECT COALESCE(SUM(total),0) FROM supplier_bills WHERE status <> 'cancelled' AND bill_date BETWEEN ? AND ?) AS purchases,
                    (SELECT COALESCE(SUM(total),0) FROM expenses WHERE status = 'posted' AND expense_date BETWEEN ? AND ?) AS expenses",
            [$mFrom, $mTo, $mFrom, $mTo, $mFrom, $mTo, $mFrom, $mTo, $mFrom, $mTo]);
        $gst = GstReturns::gstr3b($month);

        $ua = AccountsLedger::UNALLOCATED_SQL;
        $un = Database::fetch(
            "SELECT COALESCE(SUM(IF(p.direction = 'in', x.open, 0)),0) AS receipts, COALESCE(SUM(IF(p.direction = 'out', x.open, 0)),0) AS payments, COUNT(*) AS payments_count
               FROM payments p JOIN (SELECT p.id, ($ua) AS open FROM payments p) x ON x.id = p.id
              WHERE p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance' AND x.open > 0.004");
        $adv = (float)Database::value("SELECT COALESCE(SUM(CASE kind WHEN 'deposit' THEN amount ELSE -amount END),0) FROM student_advances");
        $cn = (float)Database::value("SELECT COALESCE(SUM(total - paid),0) FROM invoices WHERE doc_type = 'credit_note' AND status IN ('unpaid','part_paid')");

        // Six months of the four figures that matter.
        $trend = [];
        for ($i = 5; $i >= 0; $i--) {
            $m = date('Y-m', strtotime(substr($mFrom, 0, 7) . "-01 -$i months"));
            [$a, $b] = GstReturns::range($m);
            $t = Database::fetch(
                "SELECT (SELECT COALESCE(SUM(IF(doc_type = 'credit_note', -total, total)),0) FROM invoices WHERE source_type <> '$posInvoice' AND status <> 'cancelled' AND invoice_date BETWEEN ? AND ?)
                      + (SELECT COALESCE(SUM(net_amount),0) FROM pos_bills WHERE status <> 'void' AND DATE(billed_at) BETWEEN ? AND ?) AS sales,
                        (SELECT COALESCE(SUM(total),0) FROM supplier_bills WHERE status <> 'cancelled' AND bill_date BETWEEN ? AND ?) AS purchases,
                        (SELECT COALESCE(SUM(total),0) FROM expenses WHERE status = 'posted' AND expense_date BETWEEN ? AND ?) AS expenses", [$a, $b, $a, $b, $a, $b, $a, $b]);
            $trend[] = ['month' => $m, 'collections' => MoneyBook::customerCollections($byMonth[$m] ?? [])] + Cast::row($t, ['sales', 'purchases', 'expenses']);
        }

        Response::success([
            'from' => $from, 'to' => $to, 'month' => $month,
            'cash_flow' => $cashFlow,
            'money_in' => [
                'total' => round($counterIn + $receivedIn, 2),
                'counter' => ['cash' => round((float)$counter['cash'], 2), 'upi' => round((float)$counter['upi'], 2), 'refunds' => round($refunds, 2), 'bills' => (int)$counter['bills'], 'total' => $counterIn],
                'received' => ['by_method' => $received, 'total' => $receivedIn],
            ],
            'money_out' => ['total' => $out, 'by_method' => $paid, 'by_payee' => $paidTo],
            'net' => round($counterIn + $receivedIn - $out, 2),
            'open' => Cast::row($open, ['to_collect', 'to_collect_overdue', 'to_pay', 'to_pay_overdue'], [], ['upi_unverified']),
            'receivables' => ['total' => round((float)$open['to_collect'], 2), 'overdue' => round((float)$open['to_collect_overdue'], 2), 'top' => $debtors],
            'payables' => ['total' => round((float)$open['to_pay'], 2), 'overdue' => round((float)$open['to_pay_overdue'], 2), 'top' => $creditors,
                           'msme_over_45' => ['amount' => round((float)$msme['amount'], 2), 'bills' => (int)$msme['bills'], 'vendors' => (int)$msme['vendors']],
                           'due_7_days' => ['amount' => round((float)$due7['amount'], 2), 'count' => (int)$due7['bills']]],
            'accounts' => ['list' => $accounts, 'cash' => round($totals['cash'], 2), 'bank' => round($totals['bank'] + $totals['card'], 2), 'upi' => round($totals['upi'], 2),
                           'total' => round(array_sum($totals), 2)],
            'this_month' => [
                'from' => $mFrom, 'to' => $mTo, 'invoiced' => round((float)$mo['invoiced'], 2), 'credit_notes' => round((float)$mo['credit_notes'], 2), 'counter' => round((float)$mo['counter'], 2),
                'gross_sales' => round((float)$mo['invoiced'] + (float)$mo['counter'], 2),
                'sales' => round((float)$mo['invoiced'] - (float)$mo['credit_notes'] + (float)$mo['counter'], 2), 'collections' => MoneyBook::customerCollections($byMonth[$month] ?? []),
                'purchases' => round((float)$mo['purchases'], 2), 'expenses' => round((float)$mo['expenses'], 2),
                'gst' => ['output' => $gst['output_tax'], 'input' => $gst['input_tax'], 'net' => round($gst['output_tax'] - $gst['input_tax'], 2)],
            ],
            'unallocated' => ['receipts' => round((float)$un['receipts'], 2), 'payments' => round((float)$un['payments'], 2), 'count' => (int)$un['payments_count'],
                              'student_advances' => round($adv, 2), 'credit_notes' => round($cn, 2)],
            'trend' => $trend,
        ]);
    }

    // GET /outstanding?tab=receivables|payables|on_account&party_id=&search=
    public function outstanding(Request $request): void
    {
        $tab = (string)$request->query('tab', 'receivables');
        $params = [];
        $search = trim((string)$request->query('search', ''));
        if ($tab === 'on_account') {
            $ua = AccountsLedger::UNALLOCATED_SQL;
            $where = " WHERE p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance' AND ($ua) > 0.004";
            if ($search !== '') { $where .= ' AND (pt.name LIKE ? OR p.payment_no LIKE ?)'; array_push($params, "%$search%", "%$search%"); }
            if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND p.party_id = ?'; $params[] = $pid; }
            $where .= self::locationFilter($request, 'p.location_id', $params);
            [$rows, $pg] = ListQuery::run($request,
                "p.id, 'payment' AS doc_type, p.payment_no AS doc_no, p.payment_date AS doc_date, NULL AS due_date, p.amount AS total, (p.amount - ($ua)) AS paid, ($ua) AS balance,
                 p.party_id, pt.name AS party_name, IF(p.direction = 'in', 'credit', 'debit') AS side, p.direction, p.method, 0 AS overdue_days",
                'FROM payments p JOIN parties pt ON pt.id = p.party_id' . $where, $params, ['date' => 'p.payment_date', 'due' => 'p.payment_date', 'party' => 'pt.name', 'balance' => 'balance'], 'date', 'desc');
            $rows = array_map(fn($r) => Cast::row($r, ['total', 'paid', 'balance'], [], ['party_id', 'overdue_days']) + ['ageing' => 'On account'], $rows);
        } elseif ($tab === 'payables') {
            $where = " WHERE b.status IN ('unpaid','part_paid')";
            if ($search !== '') { $where .= ' AND (p.name LIKE ? OR b.bill_no LIKE ? OR po.po_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
            if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND b.supplier_id = ?'; $params[] = $pid; }
            $dueFilter = (string)$request->query('due', '');
            if ($dueFilter === 'overdue') $where .= ' AND b.due_date < CURDATE()';
            elseif ($dueFilter === 'week') $where .= ' AND b.due_date >= CURDATE() AND b.due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)';
            elseif ($dueFilter === 'month') $where .= ' AND b.due_date >= CURDATE() AND b.due_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)';
            elseif ($dueFilter === 'not_due') $where .= ' AND b.due_date > CURDATE()';
            $where .= self::locationFilter($request, self::BILL_LOCATION, $params);
            [$rows, $pg] = ListQuery::run($request,
                "b.id, 'supplier_bill' AS doc_type, b.bill_no AS doc_no, b.bill_date AS doc_date, b.due_date, b.credit_days, b.po_id, po.po_no,
                 b.total, b.paid, (b.total - b.paid) AS balance,
                 b.supplier_id AS party_id, p.name AS party_name, 'credit' AS side, GREATEST(DATEDIFF(CURDATE(), b.due_date), 0) AS overdue_days,
                 DATEDIFF(b.due_date, CURDATE()) AS due_in_days, b.taxable, p.tds_rate, p.tds_section,
                 (SELECT COALESCE(SUM(s.amount),0) FROM doc_settlements s WHERE s.doc_type = 'supplier_bill' AND s.doc_id = b.id AND s.source_type = 'tds' AND s.status = 'active') AS tds_done",
                'FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id LEFT JOIN purchase_orders po ON po.id = b.po_id' . $where,
                $params, ['due' => '(b.due_date IS NULL) ASC, b.due_date', 'date' => 'b.bill_date', 'party' => 'p.name', 'balance' => 'balance'], 'due');
        } else {
            $where = " WHERE i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid')";
            if ($search !== '') { $where .= ' AND (p.name LIKE ? OR i.invoice_no LIKE ?)'; array_push($params, "%$search%", "%$search%"); }
            if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND i.party_id = ?'; $params[] = $pid; }
            $where .= self::locationFilter($request, 'i.location_id', $params);
            [$rows, $pg] = ListQuery::run($request,
                "i.id, 'invoice' AS doc_type, i.invoice_no AS doc_no, i.invoice_date AS doc_date, i.due_date, i.total, i.paid, (i.total - i.paid) AS balance,
                 i.party_id, p.name AS party_name, 'debit' AS side, GREATEST(DATEDIFF(CURDATE(), COALESCE(i.due_date, i.invoice_date)), 0) AS overdue_days",
                'FROM invoices i JOIN parties p ON p.id = i.party_id' . $where, $params, ['due' => '(i.due_date IS NULL) ASC, i.due_date', 'date' => 'i.invoice_date', 'party' => 'p.name', 'balance' => 'balance'], 'due');
        }
        if ($tab !== 'on_account') {
            $rows = array_map(function ($r) {
                $r = Cast::row($r, ['total', 'paid', 'balance', 'taxable', 'tds_rate', 'tds_done'], [], ['party_id', 'overdue_days', 'credit_days', 'po_id', 'due_in_days']);
                $d = $r['overdue_days'];
                $r['ageing'] = $d <= 0 ? 'Not due' : ($d <= 30 ? '1–30 days' : ($d <= 60 ? '31–60 days' : ($d <= 90 ? '61–90 days' : '90+ days')));
                return $r;
            }, $rows);
        }
        $ua = AccountsLedger::UNALLOCATED_SQL;
        $sp = [];
        $is = self::locationFilter($request, 'i.location_id', $sp);
        $bs = self::locationFilter($request, self::BILL_LOCATION, $sp);
        $ps = self::locationFilter($request, 'p.location_id', $sp);
        $cs = self::locationFilter($request, 'location_id', $sp);
        $sum = Database::fetch("WITH open_sales AS (SELECT total - paid AS due FROM invoices i WHERE doc_type IN ('sales','debit_note') AND status IN ('unpaid','part_paid') $is),
            open_bills AS (SELECT total - paid AS due, due_date FROM supplier_bills b WHERE status IN ('unpaid','part_paid') $bs),
            open_money AS (SELECT direction, GREATEST(($ua), 0) AS balance FROM payments p WHERE status = 'posted' AND refund_of_id IS NULL AND method <> 'advance' $ps)
            SELECT (SELECT COALESCE(SUM(due),0) FROM open_sales) AS receivable, (SELECT COALESCE(SUM(due),0) FROM open_bills) AS payable,
                (SELECT COALESCE(SUM(due),0) FROM open_bills WHERE due_date < CURDATE()) AS overdue,
                (SELECT COALESCE(SUM(due),0) FROM open_bills WHERE due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)) AS due_7_days,
                (SELECT COALESCE(SUM(balance),0) FROM open_money WHERE direction = 'in') AS on_account_in,
                (SELECT COALESCE(SUM(balance),0) FROM open_money WHERE direction = 'out') AS on_account_out,
                (SELECT COUNT(*) FROM pos_bills WHERE upi_amount > 0 AND upi_verified = 0 AND status <> 'void' $cs) AS upi_unverified", $sp);
        Response::paginated($rows, $pg, 200, ['summary' => ['balance_basis' => 'gross_open_documents', 'totals' => Cast::row($sum, ['receivable', 'payable', 'overdue', 'due_7_days', 'on_account_in', 'on_account_out'], [], ['upi_unverified'])]]);
    }

    // GET /payments?direction=in|out&party_id=&search=&status=&on_account=1&method=
    public function payments(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $ua = AccountsLedger::UNALLOCATED_SQL;
        $dir = (string)$request->query('direction', '');
        if (in_array($dir, ['in', 'out'], true)) { $where .= ' AND p.direction = ?'; $params[] = $dir; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND p.party_id = ?'; $params[] = $pid; }
        if (in_array($m = (string)$request->query('method', ''), array_keys(Settings::PAYMENT_METHODS), true)) { $where .= ' AND p.method = ?'; $params[] = $m; }
        if ($request->query('on_account') === '1') $where .= " AND p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance' AND ($ua) > 0.004";
        if (in_array($status = (string)$request->query('status', ''), ['posted', 'void'], true)) { $where .= ' AND p.status = ?'; $params[] = $status; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND p.payment_date >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND p.payment_date <= ?'; $params[] = $to; }
        $where .= self::locationFilter($request, 'p.location_id', $params);
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (p.payment_no LIKE ? OR pt.name LIKE ? OR p.reference LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            "p.*, pt.name AS party_name, u.name AS created_by_name, ma.name AS account_name, l.name AS location_name,
             IF(p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance', GREATEST(($ua), 0), 0) AS unallocated,
             (SELECT GROUP_CONCAT(IF(a.doc_type = 'invoice', (SELECT invoice_no FROM invoices WHERE id = a.doc_id), (SELECT bill_no FROM supplier_bills WHERE id = a.doc_id)) SEPARATOR ', ')
                FROM payment_allocations a WHERE a.payment_id = p.id) AS documents,
             (SELECT payment_no FROM payments o WHERE o.id = p.refund_of_id) AS refund_of_no",
            'FROM payments p JOIN parties pt ON pt.id = p.party_id LEFT JOIN users u ON u.user_id = p.created_by LEFT JOIN money_accounts ma ON ma.id = p.account_id LEFT JOIN locations l ON l.id = p.location_id' . $where,
            $params, ['date' => 'p.payment_date', 'amount' => 'p.amount', 'unallocated' => 'unallocated'], 'date', 'desc');
        $np = [];
        $tabs = Database::fetch("SELECT COUNT(*) AS total FROM payments p WHERE p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance' AND ($ua) > 0.004"
            . self::locationFilter($request, 'p.location_id', $np), $np);
        $rows = Cast::rows($rows, ['amount', 'unallocated', 'tds_amount'], [], ['party_id', 'account_id', 'location_id', 'refund_of_id', 'po_id']);
        foreach ($rows as &$r) {
            $r['purpose_label'] = !empty($r['purpose'])
                ? (PurchaseController::PAYMENT_PURPOSES[$r['purpose']] ?? ucfirst((string)$r['purpose']))
                : null;
        }
        unset($r);
        Response::paginated($rows, $pg, 200, ['summary' => ['counts' => ['on_account' => (int)$tabs['total']]]]);
    }

    // GET /payments/{id}
    public function payment(Request $request): void
    {
        Response::success(self::loadPayment((int)$request->param('id'), $request));
    }

    private static function loadPayment(int $id, Request $request): array
    {
        $ua = AccountsLedger::UNALLOCATED_SQL;
        $p = Database::fetch("SELECT p.*, pt.name AS party_name, ma.name AS account_name, l.name AS location_name, o.payment_no AS refund_of_no, ($ua) AS open
                                FROM payments p JOIN parties pt ON pt.id = p.party_id LEFT JOIN money_accounts ma ON ma.id = p.account_id
                                LEFT JOIN locations l ON l.id = p.location_id LEFT JOIN payments o ON o.id = p.refund_of_id WHERE p.id = ?", [$id]);
        if (!$p) throw AppException::notFound('Payment');
        self::assertLocation($request, $p['location_id']);
        $p['edit_token'] = self::paymentEditToken($p);
        $p = Cast::row($p, ['amount', 'tds_amount', 'open'], [], ['party_id', 'account_id', 'location_id', 'refund_of_id', 'po_id']);
        $p['unallocated'] = ($p['status'] === 'posted' && !$p['refund_of_id'] && $p['method'] !== 'advance') ? max(0.0, $p['open']) : 0.0;
        $p['purpose_label'] = !empty($p['purpose'])
            ? (PurchaseController::PAYMENT_PURPOSES[$p['purpose']] ?? ucfirst((string)$p['purpose']))
            : null;
        unset($p['open']);
        $p['allocations'] = Cast::rows(Database::fetchAll(
            "SELECT a.id, a.doc_type, a.doc_id, a.amount, IF(a.doc_type = 'invoice', (SELECT invoice_no FROM invoices WHERE id = a.doc_id), (SELECT bill_no FROM supplier_bills WHERE id = a.doc_id)) AS doc_no
               FROM payment_allocations a WHERE a.payment_id = ? ORDER BY a.id DESC", [$id]), ['amount'], [], ['doc_id']);
        $p['refunds'] = Cast::rows(Database::fetchAll("SELECT id, payment_no, payment_date, amount, method, status FROM payments WHERE refund_of_id = ? ORDER BY payment_date DESC, id DESC", [$id]), ['amount']);
        $p['tds'] = Cast::rows(Database::fetchAll("SELECT s.id, s.doc_id, s.amount, s.status, s.tds_section, s.tds_rate, b.bill_no,
            (s.tds_rate IS NULL) AS historical_tds_unknown FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id WHERE s.source_type = 'tds' AND s.source_id = ?", [$id]), ['amount', 'tds_rate'], ['historical_tds_unknown']);
        $p['tds_section'] = $p['tds'][0]['tds_section'] ?? null;
        $p['tds_rate'] = $p['tds'][0]['tds_rate'] ?? null;
        $p['order_receipt'] = Cast::row(Database::fetch('SELECT op.id, op.receipt_no, op.reference, so.id AS so_id, so.so_no FROM order_payments op JOIN sales_orders so ON so.id = op.so_id WHERE op.payment_id = ?', [$id]), [], [], ['id', 'so_id']);
        $p['cheque'] = Cast::row(Database::fetch('SELECT * FROM cheques WHERE payment_id = ?', [$id]), ['amount', 'bounce_charges']);
        return $p;
    }

    private static function paymentEditToken(array $p): string
    {
        return hash('sha256', json_encode(array_intersect_key($p, array_flip(['id', 'status', 'reference', 'notes']))));
    }

    private static function readPaymentText(Input $in): array
    {
        return ['reference' => $in->str('reference', false, 80), 'notes' => $in->str('notes', false, 2000)];
    }

    public function updatePayment(Request $request): void
    {
        $id = (int)$request->param('id');
        foreach (array_keys($request->body()) as $key) if (!in_array($key, ['reference', 'notes', 'edit_token'], true)) throw AppException::validation([$key => 'Posted payments allow reference and narration only. Void and re-enter to correct money, party or date.']);
        Idempotency::run($request, 'payments.update_header', function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Payment');
            self::assertLocation($request, $old['location_id']);
            if ($old['status'] !== 'posted') throw AppException::invalidState('Voided payments cannot be edited. Re-enter the payment.');
            if (($request->body()['edit_token'] ?? '') !== self::paymentEditToken($old)) throw EditVersion::conflict('This payment');
            $in = new Input(array_merge(['reference' => $old['reference'], 'notes' => $old['notes']], $request->body()));
            $data = self::readPaymentText($in);
            $in->done();
            if (in_array($old['method'], ['advance', 'cheque'], true) && (string)$data['reference'] !== (string)$old['reference']) throw AppException::invalidState('The advance or cheque reference identifies its source instrument. Edit narration only, or void and re-enter.');
            if ($data['reference'] !== $old['reference'] && (preg_match('/^(ADV|ORD):/i', (string)$old['reference']) || preg_match('/^(ADV|ORD):/i', (string)$data['reference']))) {
                throw AppException::invalidState('The order reference identifies the receipt source. Edit narration only.');
            }
            if (in_array($old['method'], ['upi', 'bank'], true) && !$data['reference']) throw AppException::validation(['reference' => 'Enter the UPI / bank reference']);
            RecordEdit::save($request, 'payments', $old, $data, 'payment_header_updated');
            return [self::loadPayment($id, $request), 'Payment references saved'];
        }, true);
    }

    /**
     * POST /payments  (Idempotency-Key required)
     * { direction, party_id, payment_date, amount, method, reference?, notes?, account_id?, location_id?, cheque_date?, cheque_bank?,
     *   legacy_order_id?, allocations?: [{doc_type, doc_id, amount, tds?}] }
     * Allocations are optional: what is not allocated stays on account and is allocated later (POST /payments/{id}/allocate).
     */
    public function recordPayment(Request $request): void
    {
        $in = new Input($request->body());
        $dir = $in->enum('direction', ['in', 'out'], true, null, 'Direction');
        $party = $in->int('party_id', true, 1, PHP_INT_MAX, 'Party');
        $date = $in->date('payment_date', true, 'Payment date');
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $method = $in->enum('method', array_keys(Settings::PAYMENT_METHODS), true, null, 'Method');
        ['reference' => $ref, 'notes' => $notes] = self::readPaymentText($in);
        $accountId = $in->int('account_id', false, 1);
        $locationId = $in->int('location_id', false, 1);
        $legacyOrder = $in->int('legacy_order_id', false, 1);
        $chequeDate = $in->date('cheque_date', false, 'Cheque date');
        $chequeBank = $in->str('cheque_bank', false, 80);
        $allocs = self::parseAllocations($in, $in->rows('allocations', false, 100, 'document'));
        $in->done();
        if (in_array($method, ['upi', 'bank', 'cheque'], true) && !$ref) throw AppException::validation(['reference' => 'Enter the UPI / bank / cheque reference']);
        $sum = round(array_sum(array_column($allocs, 'amount')), 2);
        if ($sum > $amount + 0.004) throw AppException::validation(['allocations' => 'Allocated ' . $sum . ' is more than the payment ' . $amount]);
        $allowed = Scope::locations($request->user);
        $locationId ??= $allowed !== null && count($allowed) === 1 ? $allowed[0] : null;
        self::assertLocation($request, $locationId);
        if ($ref && str_starts_with(strtoupper($ref), 'ADV:')) throw AppException::validation(['reference' => 'Use the actual receipt reference and choose the legacy order to reconcile.']);
        if ($legacyOrder && ($dir !== 'in' || $allocs || !$ref || !$locationId || !in_array($method, OrderPayments::METHODS, true))) {
            throw AppException::validation(['legacy_order_id' => 'Reconcile a legacy order with the original receipt method, reference and location.']);
        }
        Idempotency::run($request, 'payments.create', function () use ($request, $dir, $party, $date, $amount, $method, $ref, $notes, $accountId, $locationId, $chequeDate, $chequeBank, $allocs, $legacyOrder) {
            if (!Database::value('SELECT 1 FROM parties WHERE id = ?', [$party])) throw AppException::validation(['party_id' => 'Choose the party']);
            if ($legacyOrder) {
                $order = Database::fetch('SELECT so_no, party_id, advance_amount, fulfil_location_id FROM sales_orders WHERE id = ? FOR UPDATE', [$legacyOrder]);
                if (!$order || (int)$order['party_id'] !== $party) throw AppException::validation(['legacy_order_id' => 'Choose an order for this customer']);
                Scope::assert($request, (int)$order['fulfil_location_id']);
                $unposted = round((float)$order['advance_amount'] - OrderPayments::legacyPosted($legacyOrder, true, true), 2);
                if ($unposted <= 0 || abs($amount - $unposted) > 0.004) throw AppException::businessRule('Enter the full remaining unreconciled legacy advance.');
                $notes = trim(($notes ? $notes . "\n" : '') . 'Original receipt reference: ' . $ref);
                $ref = 'ADV:' . $order['so_no'];
            }
            $pid = self::insertPayment($request, ['direction' => $dir, 'party_id' => $party, 'payment_date' => $date, 'amount' => $amount, 'method' => $method, 'reference' => $ref,
                'notes' => $notes, 'account_id' => $accountId, 'location_id' => $locationId, 'cheque_date' => $chequeDate, 'cheque_bank' => $chequeBank]);
            $payment = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$pid]);
            if ($legacyOrder) OrderPayments::allocate($legacyOrder);
            else self::applyAllocations($request, $payment, $allocs);
            $payment = Database::fetch('SELECT * FROM payments WHERE id = ?', [$pid]);
            Audit::log($request, $dir === 'in' ? 'payment_received' : 'payment_made', 'payments', $pid, null, ['payment_no' => $payment['payment_no'], 'amount' => $amount, 'method' => $method, 'allocations' => $allocs]);
            return [Cast::row($payment, ['amount', 'tds_amount']), "Payment {$payment['payment_no']} recorded", 201];
        }, true);
    }

    /** @return array<int, array{doc_type:string, doc_id:int, amount:float, tds:float}> */
    private static function parseAllocations(Input $in, array $rows): array
    {
        $allocs = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $allocs[] = ['doc_type' => $li->enum('doc_type', ['invoice', 'supplier_bill'], true), 'doc_id' => $li->int('doc_id', true, 1), 'amount' => $li->money('amount', true), 'tds' => $li->money('tds', false, true) ?? 0.0];
            $in->absorb($li, "allocations.$i");
        }
        return $allocs;
    }

    /** The payments row (and, for a cheque, its cheques row). Call inside a transaction. */
    /** The counter shift whose drawer pays: cash or UPI at a shop or stall with a shift open, unless another cash box or bank is named. */
    private static function drawerFor(Request $request, string $method, ?int $accountId, ?int $locationId): ?int
    {
        if (!$locationId || !in_array($method, ['cash', 'upi'], true)) return null;
        if ($accountId !== null && (int)(MoneyBook::account($accountId)['location_id'] ?? 0) !== $locationId) return null;
        return PosShifts::forReturn($request, $locationId, null)['id'] ?? null;
    }

    private static function insertPayment(Request $request, array $d): int
    {
        $method = $d['method'];
        $accountId = $d['account_id'] ?? null;
        if ($accountId !== null) {
            $acc = MoneyBook::account((int)$accountId);
            if (!$acc || !$acc['is_active']) throw AppException::validation(['account_id' => 'Choose a cash or bank account']);
            if ($acc['location_id'] !== null) Scope::assert($request, (int)$acc['location_id']);
            $isCash = $acc['type'] === 'cash';
            if (($method === 'cash') !== $isCash) throw AppException::validation(['account_id' => $method === 'cash' ? 'Cash goes through a cash account' : 'This method goes through a bank or UPI account']);
        } else {
            $accountId = MoneyBook::defaultAccountId($method, $d['location_id'] ?? null);
        }
        $no = Sequence::next($d['direction'] === 'in' ? 'payment_in' : 'payment_out');
        $pid = Database::insert('payments', [
            'payment_no' => $no, 'direction' => $d['direction'], 'party_id' => $d['party_id'], 'po_id' => $d['po_id'] ?? null, 'purpose' => $d['purpose'] ?? null, 'payment_date' => $d['payment_date'], 'amount' => $d['amount'],
            'method' => $method, 'reference' => $d['reference'] ?? null, 'notes' => $d['notes'] ?? null, 'account_id' => $accountId, 'location_id' => $d['location_id'] ?? null,
            'refund_of_id' => $d['refund_of_id'] ?? null, 'shift_id' => $d['shift_id'] ?? null, 'created_by' => (int)$request->user['user_id'],
        ]);
        if ($method === 'cheque') {
            Database::insert('cheques', [
                'direction' => $d['direction'], 'cheque_no' => (string)$d['reference'], 'bank_name' => $d['cheque_bank'] ?? null, 'cheque_date' => $d['cheque_date'] ?? $d['payment_date'],
                'amount' => $d['amount'], 'party_id' => $d['party_id'], 'payment_id' => $pid, 'account_id' => $accountId,
                'status' => $d['direction'] === 'in' ? 'received' : 'issued', 'created_by' => (int)$request->user['user_id'],
            ]);
        }
        return $pid;
    }

    /**
     * Allocate part of a payment to documents (and deduct TDS on a vendor's bill). Locks the documents; nothing
     * can be allocated beyond what the payment has left or what the document has due.
     */
    private static function applyAllocations(Request $request, array $payment, array $allocs): void
    {
        if (!$allocs) return;
        $dir = $payment['direction'];
        $party = (int)$payment['party_id'];
        $left = OrderPayments::unallocatedLocked($payment);
        $vendor = Database::fetch('SELECT tds_rate, tds_section FROM parties WHERE id = ?', [$party]);
        $tdsTotal = 0.0;
        $seen = [];
        foreach ($allocs as $a) {
            $expected = $dir === 'in' ? 'invoice' : 'supplier_bill';
            if ($a['doc_type'] !== $expected) throw AppException::validation(['allocations' => $dir === 'in' ? 'Money received settles sales invoices' : 'Money paid settles supplier bills']);
            if (isset($seen[$a['doc_id']])) throw AppException::validation(['allocations' => 'A document is listed twice']);
            $seen[$a['doc_id']] = true;
            $table = $a['doc_type'] === 'invoice' ? 'invoices' : 'supplier_bills';
            $partyCol = $a['doc_type'] === 'invoice' ? 'party_id' : 'supplier_id';
            $doc = Database::fetch("SELECT * FROM `$table` WHERE id = ? FOR UPDATE", [$a['doc_id']]);
            if (!$doc || (int)$doc[$partyCol] !== $party) throw AppException::validation(['allocations' => 'A document does not belong to this party']);
            self::assertLocation($request, $a['doc_type'] === 'invoice' ? $doc['location_id'] : self::billLocation($doc));
            if ($a['doc_type'] === 'invoice' && $doc['doc_type'] === 'credit_note') throw AppException::validation(['allocations' => 'A credit note is not paid this way']);
            if ($doc['status'] === 'cancelled') throw AppException::validation(['allocations' => 'A cancelled document cannot be paid']);
            $no = $doc['invoice_no'] ?? $doc['bill_no'];
            $due = round((float)$doc['total'] - (float)$doc['paid'], 2);
            if ($a['amount'] + $a['tds'] > $due + 0.004) {
                throw AppException::businessRule("$no has only " . number_format($due, 2) . ' due — the payment would over-allocate it.');
            }
            if ($a['amount'] > $left + 0.004) throw AppException::businessRule('This payment has only ' . number_format(max(0, $left), 2) . ' left to allocate.');
            $left = round($left - $a['amount'], 2);
            Database::insert('payment_allocations', ['payment_id' => (int)$payment['id'], 'doc_type' => $a['doc_type'], 'doc_id' => $a['doc_id'], 'amount' => $a['amount'], 'created_by' => (int)$request->user['user_id']]);
            if ($a['tds'] > 0) {
                if ($dir !== 'out' || $a['doc_type'] !== 'supplier_bill') throw AppException::validation(['allocations' => 'TDS is deducted only when paying a supplier bill']);
                $rate = (float)($vendor['tds_rate'] ?? 0);
                if ($rate <= 0) throw AppException::validation(['allocations' => 'This supplier has no TDS rate — set it on the supplier first.']);
                $done = (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM doc_settlements WHERE doc_type = 'supplier_bill' AND doc_id = ? AND source_type = 'tds' AND status = 'active'", [$a['doc_id']]);
                $cap = ceil((float)$doc['taxable'] * $rate / 100);
                if ($done + $a['tds'] > $cap + 0.004) throw AppException::businessRule("TDS on $no can be at most " . number_format($cap, 2) . " ({$rate}% of the taxable value " . number_format((float)$doc['taxable'], 2) . ').');
                Database::insert('doc_settlements', ['doc_type' => 'supplier_bill', 'doc_id' => $a['doc_id'], 'source_type' => 'tds', 'source_id' => (int)$payment['id'], 'amount' => $a['tds'], 'tds_section' => $vendor['tds_section'], 'tds_rate' => $rate,
                    'note' => 'TDS ' . ($vendor['tds_section'] ?: '') . ' @ ' . $rate . '%', 'created_by' => (int)$request->user['user_id']]);
                $tdsTotal += $a['tds'];
            }
            InvoiceService::refreshPaid($a['doc_type'], $a['doc_id']);
        }
        if ($tdsTotal > 0) Database::execute('UPDATE payments SET tds_amount = tds_amount + ? WHERE id = ?', [round($tdsTotal, 2), (int)$payment['id']]);
    }

    // POST /payments/{id}/allocate { allocations: [{doc_type, doc_id, amount, tds?}] }  (Idempotency-Key required)
    public function allocatePayment(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $allocs = self::parseAllocations($in, $in->rows('allocations', true, 100, 'document'));
        $in->done();
        Idempotency::run($request, 'payments.allocate', function () use ($request, $id, $allocs) {
            $p = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$id]);
            if (!$p) throw AppException::notFound('Payment');
            self::assertLocation($request, $p['location_id']);
            if ($p['status'] !== 'posted') throw AppException::invalidState('A voided payment cannot be allocated.');
            if ($p['refund_of_id'] || $p['method'] === 'advance') throw AppException::invalidState('This payment is already fully used.');
            self::applyAllocations($request, $p, $allocs);
            Audit::log($request, 'payment_allocated', 'payments', $id, null, ['allocations' => $allocs]);
            $left = round((float)Database::value('SELECT ' . AccountsLedger::UNALLOCATED_SQL . ' FROM payments p WHERE p.id = ?', [$id]), 2);
            return [['id' => $id, 'unallocated' => $left], 'Allocated', 200];
        }, true);
    }

    // POST /payments/{id}/refund { amount?, payment_date?, method, reference?, account_id?, notes? }  (Idempotency-Key required)
    // Returns money that was never allocated: an opposite payment linked to it.
    public function refundPayment(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', false);
        $date = $in->date('payment_date', false) ?? date('Y-m-d');
        $method = $in->enum('method', array_keys(Settings::PAYMENT_METHODS), true, null, 'Method');
        $ref = $in->str('reference', false, 80);
        $notes = $in->str('notes', false, 2000);
        $accountId = $in->int('account_id', false, 1);
        $chequeDate = $in->date('cheque_date', false);
        $in->done();
        if (in_array($method, ['upi', 'bank', 'cheque'], true) && !$ref) throw AppException::validation(['reference' => 'Enter the UPI / bank / cheque reference']);
        Idempotency::run($request, 'payments.refund', function () use ($request, $id, $amount, $date, $method, $ref, $notes, $accountId, $chequeDate) {
            $p = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$id]);
            if (!$p) throw AppException::notFound('Payment');
            self::assertLocation($request, $p['location_id']);
            if ($p['status'] !== 'posted' || $p['refund_of_id'] || $p['method'] === 'advance') throw AppException::invalidState('Only posted money on account can be refunded.');
            $open = OrderPayments::unallocatedLocked($p);
            $amount ??= $open;
            if ($open <= 0.004) throw AppException::businessRule('Nothing is left on account — the whole payment is allocated.');
            if ($amount > $open + 0.004) throw AppException::businessRule('Only ' . number_format($open, 2) . ' is on account — that is the most that can be refunded.');
            $rid = self::insertPayment($request, ['direction' => $p['direction'] === 'in' ? 'out' : 'in', 'party_id' => (int)$p['party_id'], 'payment_date' => $date, 'amount' => $amount,
                'method' => $method, 'reference' => $ref, 'notes' => $notes ?? ('Refund of ' . $p['payment_no']), 'account_id' => $accountId, 'location_id' => $p['location_id'] !== null ? (int)$p['location_id'] : null,
                'refund_of_id' => $id, 'cheque_date' => $chequeDate, 'shift_id' => self::drawerFor($request, $method, $accountId, $p['location_id'] !== null ? (int)$p['location_id'] : null)]);
            $row = Database::fetch('SELECT * FROM payments WHERE id = ?', [$rid]);
            if ($soId = Database::value('SELECT so_id FROM order_payments WHERE payment_id = ?', [$id])) OrderPayments::watchOverpaid((int)$soId);
            Audit::log($request, 'payment_refunded', 'payments', $rid, null, ['of' => $p['payment_no'], 'amount' => $amount]);
            return [Cast::row($row, ['amount', 'tds_amount']), "Refund {$row['payment_no']} recorded", 201];
        }, true);
    }

    // POST /payments/{id}/void { reason }
    public function voidPayment(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(fn() => self::voidPaymentRecord($request, $id, $reason));
        Response::success(null, 'Payment voided');
    }

    /**
     * Void a posted payment: its allocations stop counting, the TDS it settled is reversed, a student's
     * advance goes back on the advance. Call inside a transaction. $bounce: the cheque module is voiding it.
     */
    public static function voidPaymentRecord(Request $request, int $id, string $reason, bool $bounce = false): array
    {
        $p = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$id]);
        if (!$p) throw AppException::notFound('Payment');
        self::assertLocation($request, $p['location_id']);
        if ($p['status'] === 'void') throw AppException::invalidState('Already void.');
        if (Database::value("SELECT 1 FROM payments WHERE refund_of_id = ? AND status = 'posted'", [$id])) throw AppException::invalidState('This payment has been refunded — void the refund first.');
        $chq = Database::fetch('SELECT * FROM cheques WHERE payment_id = ? FOR UPDATE', [$id]);
        if ($chq && !$bounce) {
            if ($chq['status'] === 'cleared') throw AppException::invalidState('The cheque has cleared the bank — raise a refund or a note instead of voiding it.');
            if ($chq['status'] !== 'bounced') Database::execute("UPDATE cheques SET status = 'cancelled' WHERE id = ?", [$chq['id']]);
        }
        Database::execute("UPDATE payments SET status = 'void', void_reason = ? WHERE id = ?", [$reason, $id]);
        $tds = Database::fetchAll("SELECT id, doc_id FROM doc_settlements WHERE source_type = 'tds' AND source_id = ? AND status = 'active'", [$id]);
        foreach ($tds as $s) Database::execute("UPDATE doc_settlements SET status = 'reversed', reversed_by = ?, reversed_at = NOW() WHERE id = ?", [(int)$request->user['user_id'], $s['id']]);
        foreach (Database::fetchAll('SELECT doc_type, doc_id FROM payment_allocations WHERE payment_id = ?', [$id]) as $a) InvoiceService::refreshPaid($a['doc_type'], (int)$a['doc_id']);
        foreach ($tds as $s) InvoiceService::refreshPaid('supplier_bill', (int)$s['doc_id']);
        Database::execute("DELETE FROM bank_clearances WHERE doc_type = 'payment' AND doc_id = ?", [$id]);
        // A student's advance that paid an invoice goes back on their advance when the payment is voided.
        if ($p['method'] === 'advance' && preg_match('/^STU:(\d+)$/', (string)$p['reference'], $m)) {
            AdvanceController::lockStudent((int)$m[1]);
            AdvanceController::entry($request, (int)$m[1], 'deposit', (float)$p['amount'], 'adjustment', $p['payment_no'], null,
                ['note' => 'Back on the advance: payment ' . $p['payment_no'] . ' voided — ' . $reason]);
        }
        Audit::log($request, 'payment_voided', 'payments', $id, ['amount' => $p['amount']], ['reason' => $reason]);
        return $p;
    }

    // ── AC-g Job-work bills ─────────────────────────────────────────────────

    /** Work-order receipts of a job worker's units not yet on a bill: good pieces × the work order's job rate. */
    private static function pendingJobWork(int $workerId, Request $request): array
    {
        $params = [$workerId];
        $scope = self::locationFilter($request, 'w.unit_location_id', $params);
        return Cast::rows(Database::fetchAll(
            "SELECT r.id AS receipt_id, r.receipt_no, r.received_date, r.good_pcs AS pcs, w.id AS wo_id, w.wo_no, w.job_rate AS rate, ROUND(r.good_pcs * COALESCE(w.job_rate, 0), 2) AS amount,
                    it.name AS item_name, u.name AS unit_name, w.unit_location_id
               FROM wo_receipts r JOIN work_orders w ON w.id = r.wo_id JOIN locations u ON u.id = w.unit_location_id JOIN items it ON it.id = w.output_item_id
              WHERE w.work_type = 'job_work' AND u.party_id = ? AND r.good_pcs > 0
                AND NOT EXISTS (SELECT 1 FROM job_work_bill_items j WHERE j.receipt_id = r.id) $scope
              ORDER BY r.received_date, r.id", $params), ['pcs', 'rate', 'amount'], [], ['receipt_id', 'wo_id', 'unit_location_id']);
    }

    /** Unbilled rework billing adjustments for a job worker's units (positive for rework back good, negative for sent-back ending seconds/scrap). */
    private static function pendingJobWorkAdjustments(int $workerId, Request $request): array
    {
        $params = [$workerId];
        $scope = self::locationFilter($request, 'w.unit_location_id', $params);
        return Cast::rows(Database::fetchAll(
            "SELECT a.id AS adjustment_id, a.wo_id, w.wo_no, a.variant_id, v.size, v.variant_sku,
                    a.rework_event_id, e.event, e.event_date, e.note,
                    a.pcs, COALESCE(a.rate, w.job_rate) AS rate,
                    ROUND(a.pcs * COALESCE(a.rate, w.job_rate, 0), 2) AS amount,
                    it.name AS item_name, u.name AS unit_name, w.unit_location_id, w.status AS work_status
               FROM job_work_adjustments a
               JOIN work_orders w ON w.id = a.wo_id
               JOIN locations u ON u.id = w.unit_location_id
               JOIN items it ON it.id = w.output_item_id
               JOIN item_variants v ON v.id = a.variant_id
               JOIN wo_rework_events e ON e.id = a.rework_event_id
              WHERE w.work_type = 'job_work' AND u.party_id = ? AND a.bill_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM debit_notes d WHERE d.id = a.debit_note_id AND d.status <> 'cancelled') $scope
              ORDER BY e.event_date, a.id", $params
        ), ['pcs', 'rate', 'amount'], [], ['adjustment_id', 'wo_id', 'variant_id', 'rework_event_id', 'unit_location_id']);
    }

    // GET /job-work-bills/pending?worker_id=
    public function pendingJobWorkBills(Request $request): void
    {
        $wid = (int)$request->query('worker_id', 0);
        if (!$wid) throw AppException::validation(['worker_id' => 'Choose the job worker']);
        $rows = self::pendingJobWork($wid, $request);
        $adj = self::pendingJobWorkAdjustments($wid, $request);
        $total = round(array_sum(array_column($rows, 'amount')) + array_sum(array_column($adj, 'amount')), 2);
        $withoutRate = count(array_filter($rows, fn($r) => $r['rate'] === null || $r['rate'] <= 0))
            + count(array_filter($adj, fn($a) => $a['rate'] === null || $a['rate'] <= 0));
        Response::success(['receipts' => $rows, 'adjustments' => $adj, 'total' => $total, 'without_rate' => $withoutRate,
            'deductions_remaining' => round(-array_sum(array_column(array_filter($adj, fn($r) => $r['amount'] < 0), 'amount')), 2)]);
    }

    /**
     * POST /supplier-bills/from-job-work (Idempotency-Key required)
     * { supplier_id, receipt_ids?: [..], adjustment_ids?: [..], bill_no?, bill_date, tax_rate?, due_date?, remarks? } — each receipt or adjustment is billed once.
     */
    public function createJobWorkBill(Request $request): void
    {
        $in = new Input($request->body());
        $sid = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Job worker');
        $receipts = $in->ids('receipt_ids', false, 200, 'receipt');
        $adjustments = $in->ids('adjustment_ids', false, 200, 'adjustment');
        if (!$receipts && !$adjustments && !$in->errors()) $in->fail('receipt_ids', 'Select at least one receipt or rework adjustment');
        $billNo = $in->str('bill_no', false, 60, 'Bill number');
        $date = $in->date('bill_date', false, 'Bill date') ?? date('Y-m-d');
        $rate = $in->num('tax_rate', false, 0, 40, 'GST rate') ?? 0.0;
        $due = $in->date('due_date', false);
        $remarks = $in->str('remarks', false, 2000);
        $settle = $in->bool('settle_deductions');
        $in->done();
        if ($settle) Permission::assert($request, 'purchase.manage');
        Idempotency::run($request, 'supplier_bills.job_work', function () use ($request, $sid, $receipts, $adjustments, $billNo, $date, $rate, $due, $remarks, $settle) {
            $w = Database::fetch('SELECT id, name, credit_days, state_code, gstin FROM parties WHERE id = ? AND is_job_worker = 1 FOR UPDATE', [$sid]);
            if (!$w) throw AppException::validation(['supplier_id' => 'Choose a job worker']);
            $pending = [];
            foreach (self::pendingJobWork($sid, $request) as $p) $pending[$p['receipt_id']] = $p;
            $lines = [];
            foreach ($receipts as $rid) {
                if (!isset($pending[$rid])) {
                    $billed = Database::value('SELECT b.bill_no FROM job_work_bill_items j JOIN supplier_bills b ON b.id = j.bill_id WHERE j.receipt_id = ?', [$rid]);
                    throw AppException::businessRule($billed ? "Receipt #$rid is already billed on $billed." : "Receipt #$rid is not one of this job worker's receipts.");
                }
                if ($pending[$rid]['rate'] === null || $pending[$rid]['rate'] <= 0) throw AppException::businessRule($pending[$rid]['wo_no'] . ' has no job rate — set it on the work card before billing.');
                $lines[] = $pending[$rid];
            }
            $pendingAdj = [];
            foreach (self::pendingJobWorkAdjustments($sid, $request) as $a) $pendingAdj[$a['adjustment_id']] = $a;
            $adjLines = [];
            foreach ($adjustments as $aid) {
                $row = Database::fetch('SELECT id, bill_id FROM job_work_adjustments WHERE id = ? FOR UPDATE', [$aid]);
                if (!isset($pendingAdj[$aid])) {
                    $billed = ($row && $row['bill_id'])
                        ? Database::value("SELECT bill_no FROM supplier_bills WHERE id = ? AND status <> 'cancelled'", [(int)$row['bill_id']])
                        : null;
                    throw AppException::businessRule($billed ? "Adjustment #$aid is already billed on $billed." : "Adjustment #$aid is not one of this job worker's adjustments.");
                }
                if ($pendingAdj[$aid]['rate'] === null || $pendingAdj[$aid]['rate'] <= 0) {
                    throw AppException::businessRule($pendingAdj[$aid]['wo_no'] . ' has no job rate — set it on the work card before billing.');
                }
                $adjLines[] = $pendingAdj[$aid];
            }
            $taxable = round(array_sum(array_column($lines, 'amount')) + array_sum(array_column($adjLines, 'amount')), 2);
            $locations = array_unique(array_column(array_merge($lines, $adjLines), 'unit_location_id'));
            if (count($locations) !== 1) self::assertLocation($request, null);
            if ($settle) {
                if ($receipts || !$adjLines || array_filter($adjLines, fn($a) => $a['amount'] >= 0 || !in_array($a['work_status'], ['completed', 'closed'], true))) {
                    throw AppException::validation(['adjustment_ids' => 'Select only negative adjustments from completed or closed work cards']);
                }
                $no = Sequence::next('debit_note');
                $id = Database::insert('debit_notes', ['dn_no' => $no, 'supplier_id' => $sid, 'dn_date' => $date, 'reason' => 'quality_claim',
                    'taxable' => -$taxable, 'tax_amount' => 0, 'total' => -$taxable, 'place_of_supply' => Gst::placeOfSupply($w['state_code'], $w['gstin']),
                    'remarks' => $remarks, 'created_by' => (int)$request->user['user_id']]);
                foreach ($adjLines as $a) {
                    Database::insert('debit_note_lines', ['debit_note_id' => $id, 'variant_id' => $a['variant_id'], 'description' => $a['wo_no'] . ' rework deduction',
                        'qty' => -$a['pcs'], 'rate' => $a['rate'], 'taxable' => -$a['amount']]);
                    Database::insert('job_work_debit_note_adjustments', ['debit_note_id' => $id, 'adjustment_id' => $a['adjustment_id']]);
                    Database::update('job_work_adjustments', ['debit_note_id' => $id, 'rate' => $a['rate'], 'amount' => $a['amount']], ['id' => $a['adjustment_id']]);
                }
                Audit::log($request, 'debit_note_created', 'debit_notes', $id, null, ['dn_no' => $no, 'adjustments' => $adjustments, 'total' => -$taxable]);
                return [['id' => $id, 'debit_note_id' => $id, 'dn_no' => $no, 'total' => -$taxable], 'Debit note ' . $no . ' raised', 201];
            }
            if ($taxable <= 0) {
                throw AppException::businessRule('Deductions are more than the receipts on this bill — add receipts, or leave the deduction to the next bill (or raise a debit note against the job worker).');
            }
            $tax = round($taxable * $rate / 100, 2);
            $billNo ??= Sequence::next('jw_bill');
            if (Database::value("SELECT 1 FROM supplier_bills WHERE supplier_id = ? AND bill_no = ? AND status <> 'cancelled'", [$sid, $billNo])) throw AppException::conflict("Bill $billNo is already recorded for this job worker.");
            $woIds = array_values(array_unique(array_merge(array_column($lines, 'wo_id'), array_column($adjLines, 'wo_id'))));
            $jwDays = $due !== null ? (int)max(0, round((strtotime($due) - strtotime($date)) / 86400)) : (int)($w['credit_days'] ?? 0);
            $bid = Database::insert('supplier_bills', [
                'supplier_id' => $sid, 'bill_type' => 'job_work', 'bill_no' => $billNo, 'bill_date' => $date, 'source_type' => 'work_order', 'source_id' => count($woIds) === 1 ? $woIds[0] : null,
                'due_date' => $due ?? date('Y-m-d', strtotime("$date +" . (int)($w['credit_days'] ?? 0) . ' days')), 'credit_days' => $jwDays, 'taxable' => $taxable, 'tax_amount' => $tax, 'freight' => 0, 'total' => round($taxable + $tax, 2),
                'remarks' => $remarks, 'created_by' => (int)$request->user['user_id'],
                'location_id' => count($locations) === 1 ? reset($locations) : null,
            ]);
            foreach ($lines as $l) Database::insert('job_work_bill_items', ['bill_id' => $bid, 'receipt_id' => $l['receipt_id'], 'wo_id' => $l['wo_id'], 'pcs' => $l['pcs'], 'rate' => $l['rate'], 'amount' => $l['amount']]);
            foreach ($adjLines as $a) {
                $updated = Database::execute(
                    'UPDATE job_work_adjustments SET bill_id = ?, rate = ?, amount = ? WHERE id = ? AND bill_id IS NULL',
                    [$bid, $a['rate'], $a['amount'], $a['adjustment_id']]
                );
                if ($updated !== 1) throw AppException::businessRule("Adjustment #{$a['adjustment_id']} is already billed.");
            }
            Audit::log($request, 'job_work_bill_created', 'supplier_bills', $bid, null, ['bill_no' => $billNo, 'receipts' => $receipts, 'adjustments' => $adjustments, 'taxable' => $taxable]);
            return [Cast::row(Database::fetch('SELECT * FROM supplier_bills WHERE id = ?', [$bid]), ['taxable', 'tax_amount', 'freight', 'total', 'paid'], ['supplier_id', 'source_id', 'credit_days']) + ['receipts' => count($lines), 'adjustments' => count($adjLines)], "Job-work bill $billNo recorded", 201];
        }, true);
    }

    // GET /supplier-bills/{id} — one bill with the receipts it bills and what settled it
    public function bill(Request $request): void
    {
        $id = (int)$request->param('id');
        $b = Database::fetch('SELECT b.*, DATEDIFF(b.due_date, CURDATE()) AS due_in_days, p.name AS supplier_name, p.tds_rate, p.tds_section, po.po_no, g.grn_no FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id LEFT JOIN purchase_orders po ON po.id = b.po_id LEFT JOIN goods_receipts g ON g.id = b.grn_id WHERE b.id = ?', [$id]);
        if (!$b) throw AppException::notFound('Supplier bill');
        self::assertLocation($request, self::billLocation($b));
        $b = Cast::row($b, ['taxable', 'tax_amount', 'freight', 'total', 'paid', 'tds_rate'], ['itc_eligible'], ['supplier_id', 'po_id', 'grn_id', 'source_id', 'credit_days', 'due_in_days']);
        $b['due'] = max(0.0, round($b['total'] - $b['paid'], 2));
        $b['receipt_matches'] = Cast::rows(Database::fetchAll('SELECT m.*, g.grn_no, gl.variant_id, v.variant_sku FROM supplier_bill_receipt_lines m
            JOIN goods_receipts g ON g.id = m.grn_id JOIN goods_receipt_lines gl ON gl.id = m.grn_line_id JOIN item_variants v ON v.id = gl.variant_id
            WHERE m.bill_id = ? ORDER BY m.grn_id, m.grn_line_id', [$id]), ['qty', 'taxable', 'tax_amount'], [], ['grn_id', 'grn_line_id', 'variant_id']);
        $b['receipts'] = Cast::rows(Database::fetchAll(
            'SELECT j.receipt_id, j.wo_id, r.receipt_no, w.wo_no, j.pcs, j.rate, j.amount FROM job_work_bill_items j JOIN wo_receipts r ON r.id = j.receipt_id JOIN work_orders w ON w.id = j.wo_id WHERE j.bill_id = ? ORDER BY j.id', [$id]), ['pcs', 'rate', 'amount'], [], ['receipt_id', 'wo_id']);
        $b['adjustments'] = Cast::rows(Database::fetchAll(
            "SELECT a.id AS adjustment_id, a.wo_id, w.wo_no, a.variant_id, v.size, v.variant_sku,
                    a.rework_event_id, e.event, e.event_date, a.pcs, a.rate, a.amount
               FROM job_work_adjustments a
               JOIN work_orders w ON w.id = a.wo_id
               JOIN item_variants v ON v.id = a.variant_id
               JOIN wo_rework_events e ON e.id = a.rework_event_id
              WHERE a.bill_id = ?
              ORDER BY a.id", [$id]
        ), ['pcs', 'rate', 'amount'], [], ['adjustment_id', 'wo_id', 'variant_id', 'rework_event_id']);
        $b['payments'] = Cast::rows(Database::fetchAll(
            "SELECT p.id, p.payment_no, p.payment_date, p.method, p.status, a.amount FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.doc_type = 'supplier_bill' AND a.doc_id = ? ORDER BY p.payment_date DESC, p.id DESC", [$id]), ['amount']);
        $b['settlements'] = Cast::rows(Database::fetchAll("SELECT id, source_type, source_id, amount, status, note, tds_section, tds_rate,
            (source_type = 'tds' AND tds_rate IS NULL) AS historical_tds_unknown FROM doc_settlements WHERE doc_type = 'supplier_bill' AND doc_id = ? ORDER BY id DESC", [$id]), ['amount', 'tds_rate'], ['historical_tds_unknown']);
        Response::success($b);
    }

    // POST /pos/bills/{id}/verify-upi { reference? } — reconcile an (offline) UPI receipt.
    public function verifyUpi(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $ref = $in->str('reference', false, 60);
        $in->done();
        Database::transaction(function () use ($request, $id, $ref) {
            $b = Database::fetch('SELECT * FROM pos_bills WHERE id = ? FOR UPDATE', [$id]);
            if (!$b || (float)$b['upi_amount'] <= 0) throw AppException::notFound('UPI bill');
            self::assertLocation($request, $b['location_id']);
            Database::execute('UPDATE pos_bills SET upi_verified = 1, upi_ref = COALESCE(?, upi_ref) WHERE id = ?', [$ref, $id]);
            Database::execute("UPDATE sync_issues SET status = 'resolved', resolution = 'UPI verified', resolved_by = ?, resolved_at = NOW() WHERE ref_type = 'pos_bill' AND ref_id = ? AND issue_type = 'payment' AND status = 'open'",
                [(int)$request->user['user_id'], $id]);
            Audit::log($request, 'upi_verified', 'pos_bills', $id, null, ['reference' => $ref]);
        });
        Response::success(null, 'UPI receipt verified');
    }

    // GET /pos-settlements?location_id=
    public function settlements(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND s.location_id = ?'; $params[] = $loc; }
        $where .= Scope::sql($request->user, 's.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            's.*, l.name AS location_name, cu.name AS closed_by_name, au.name AS approved_by_name',
            'FROM pos_settlements s JOIN locations l ON l.id = s.location_id JOIN users cu ON cu.user_id = s.closed_by LEFT JOIN users au ON au.user_id = s.approved_by' . $where,
            $params, ['date' => 's.business_date'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['opening_cash', 'expected_cash', 'cash_counted', 'expected_upi', 'upi_total', 'card_other', 'variance'], [], ['location_id']), $pg);
    }

    // GET /pos-settlements/expected and POST /pos-settlements (the day close) are ShiftController::dayExpected / dayClose,
    // which add the shifts' cash; expectedFor() below is the sales side they share.

    // POST /pos-settlements/{id}/approve
    public function approveSettlement(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $s = Database::fetch('SELECT * FROM pos_settlements WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Settlement');
            self::assertLocation($request, $s['location_id']);
            if ($s['status'] === 'approved') throw AppException::invalidState('Already approved.');
            $isSelf = (int)$s['closed_by'] === (int)$request->user['user_id'];
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::businessRule('A supervisor other than the person who closed the day must approve the variance.');
            }
            Database::execute("UPDATE pos_settlements SET status = 'approved', approved_by = ? WHERE id = ?", [(int)$request->user['user_id'], $id]);
            $auditNew = ['variance' => $s['variance']];
            if ($isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'pos_variance_approved', 'pos_settlements', $id, null, $auditNew);
        });
        Response::success(null, 'Variance approved');
    }

    /** Cash and UPI the counter should hold for a day, after refunds. */
    public static function expectedFor(int $loc, string $date): array
    {
        $s = Database::fetch("SELECT COUNT(*) AS bills, COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(upi_amount),0) AS upi,
                                     COALESCE(SUM(upi_amount > 0 AND upi_verified = 0 AND offline = 1),0) AS upi_pending
                                FROM pos_bills WHERE location_id = ? AND DATE(billed_at) = ? AND status <> 'void'", [$loc, $date]);
        $back = Database::fetch('SELECT SUM(cash_refund) AS cash, SUM(upi_refund) AS upi
            FROM (' . MoneyBook::POS_REFUNDS_SQL . ') r WHERE r.location_id = ? AND r.return_date = ?', [$loc, $date]);
        $refunds = (float)$back['cash'];
        $upiBack = (float)$back['upi'];
        // Student advances taken or refunded at this counter today are in the drawer too (meeting 2).
        $adv = Database::fetch("SELECT COALESCE(SUM(IF(kind = 'deposit' AND method = 'cash', amount, 0)),0) AS dc, COALESCE(SUM(IF(kind = 'deposit' AND method = 'upi', amount, 0)),0) AS du,
                                       COALESCE(SUM(IF(kind = 'refund' AND method = 'cash', amount, 0)),0) AS rc, COALESCE(SUM(IF(kind = 'refund' AND method = 'upi', amount, 0)),0) AS ru
                                  FROM student_advances WHERE location_id = ? AND DATE(created_at) = ?", [$loc, $date]);
        return ['date' => $date, 'location_id' => $loc, 'bills' => (int)$s['bills'], 'cash_sales' => (float)$s['cash'], 'upi_sales' => round((float)$s['upi'] - $upiBack, 2),
                'cash_refunds' => $refunds, 'upi_pending_verification' => (int)$s['upi_pending'],
                'advance_cash' => (float)$adv['dc'], 'advance_upi' => (float)$adv['du'], 'advance_refund_cash' => (float)$adv['rc'], 'advance_refund_upi' => (float)$adv['ru'],
                'closed' => (bool)Database::value('SELECT 1 FROM pos_settlements WHERE location_id = ? AND business_date = ?', [$loc, $date])];
    }

    private function docCounts(Request $request): array
    {
        $ip = $bp = [];
        $i = Cast::counts('SELECT i.doc_type AS k, COUNT(*) AS c FROM invoices i WHERE 1 = 1' . self::locationFilter($request, 'i.location_id', $ip) . ' GROUP BY i.doc_type', $ip);
        $b = Database::value('SELECT COUNT(*) FROM supplier_bills b WHERE 1 = 1' . self::locationFilter($request, self::BILL_LOCATION, $bp), $bp);
        return ['sales' => $i['sales'] ?? 0, 'credit_notes' => $i['credit_note'] ?? 0, 'debit_notes' => $i['debit_note'] ?? 0, 'bills' => (int)$b];
    }

    /** Bridge for PO advances recorded from PurchaseController inside a transaction. */
    public static function b1InsertPayment(Request $request, array $d): int
    {
        return self::insertPayment($request, $d);
    }

    /** Allocate unallocated advances linked to $poId to $billId, oldest advance first. */
    public static function b1AllocatePoAdvances(Request $request, int $poId, int $billId): float
    {
        $bill = Database::fetch('SELECT id, supplier_id, total, paid, status FROM supplier_bills WHERE id = ? FOR UPDATE', [$billId]);
        if (!$bill || $bill['status'] === 'cancelled') return 0.0;
        $need = round(max((float)$bill['total'] - (float)$bill['paid'], 0.0), 2);
        if ($need <= 0.004) return 0.0;

        $advances = Database::fetchAll(
            "SELECT p.id, p.amount
               FROM payments p
              WHERE p.po_id = ? AND p.party_id = ? AND p.direction = 'out' AND p.status = 'posted' AND p.refund_of_id IS NULL
              ORDER BY p.payment_date ASC, p.id ASC FOR UPDATE",
            [$poId, (int)$bill['supplier_id']]
        );
        $allocated = 0.0;
        foreach ($advances as $p) {
            $avail = OrderPayments::unallocatedLocked($p);
            if ($avail <= 0.004) continue;
            $take = round(min($avail, $need), 2);
            Database::insert('payment_allocations', [
                'payment_id' => (int)$p['id'],
                'doc_type'   => 'supplier_bill',
                'doc_id'     => $billId,
                'amount'     => $take,
                'created_by' => (int)$request->user['user_id'],
            ]);
            $allocated = round($allocated + $take, 2);
            $need = round($need - $take, 2);
            if ($need <= 0.004) break;
        }
        if ($allocated > 0.004) {
            InvoiceService::refreshPaid('supplier_bill', $billId);
        }
        return $allocated;
    }
}
