<?php
declare(strict_types=1);

/**
 * PU-g Debit notes — what lowers the payable to a vendor: goods sent back (made by a purchase return), a rate
 * charged above the PO, a shortage, a quality claim.
 *
 *   open → part_adjusted → adjusted          cancelled (nothing adjusted)
 *
 * A GST debit note carries the vendor's GSTIN, the original bill number and date, the place of supply, HSN and the
 * CGST + SGST or IGST split. It is used up two ways: adjusted against the vendor's open bills (a `doc_settlements`
 * row; the bill's paid / status follow through InvoiceService::refreshPaid), or refunded by the vendor in money
 * (`debit_note_refunds`, read by the cash / bank books through backend/finance/purchase.php and by AccountsLedger).
 * Both adjustments and refunds support audited reversals that recompute the debit note, bill and ledger together.
 */
class DebitNoteController
{
    private const SORT = ['dn_no' => 'dn.dn_no', 'date' => 'dn.dn_date', 'supplier' => 's.name', 'total' => 'dn.total', 'status' => 'dn.status'];
    private const MANUAL_REASONS = ['rate_difference', 'shortage', 'quality_claim', 'other'];

    // GET /debit-notes?status=open|adjusted|cancelled&supplier_id=&reason=&search=
    public function index(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if ($status === 'open') $where .= " AND dn.status IN ('open','part_adjusted')";
        elseif (in_array($status, ['adjusted', 'cancelled'], true)) { $where .= ' AND dn.status = ?'; $params[] = $status; }
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND dn.supplier_id = ?'; $params[] = $sid; }
        $reason = (string)$request->query('reason', '');
        if ($reason !== '') { $where .= ' AND dn.reason = ?'; $params[] = $reason; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (dn.dn_no LIKE ? OR s.name LIKE ? OR dn.supplier_bill_no LIKE ? OR pr.return_no LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request,
            'dn.id, dn.dn_no, dn.dn_date, dn.supplier_id, dn.reason, dn.taxable, dn.tax_amount, dn.total, dn.adjusted, dn.status, dn.supplier_bill_no, dn.purchase_return_id, s.name AS supplier_name, pr.return_no',
            'FROM debit_notes dn JOIN parties s ON s.id = dn.supplier_id LEFT JOIN purchase_returns pr ON pr.id = dn.purchase_return_id' . $where,
            $params, self::SORT, 'date', 'desc');
        $c = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM debit_notes GROUP BY status', []);
        Response::paginated(Cast::rows($rows, ['taxable', 'tax_amount', 'total', 'adjusted'], [], ['supplier_id', 'purchase_return_id']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'open' => ($c['open'] ?? 0) + ($c['part_adjusted'] ?? 0), 'adjusted' => $c['adjusted'] ?? 0, 'cancelled' => $c['cancelled'] ?? 0,
        ]]]);
    }

    // GET /debit-notes/{id}
    public function show(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        Response::success(self::load((int)$request->param('id')));
    }

    // GET /debit-notes/{id}/bills — the vendor's open bills it can be adjusted against.
    public function bills(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $dn = Database::fetch('SELECT supplier_id FROM debit_notes WHERE id = ?', [(int)$request->param('id')]);
        if (!$dn) throw AppException::notFound('Debit note');
        Response::success(Cast::rows(Database::fetchAll(
            "SELECT id, bill_no, bill_date, due_date, total, paid, (total - paid) AS outstanding, status FROM supplier_bills
              WHERE supplier_id = ? AND status IN ('unpaid','part_paid') ORDER BY (due_date IS NULL) ASC, due_date, id", [(int)$dn['supplier_id']]
        ), ['total', 'paid', 'outstanding']));
    }

    /**
     * POST /debit-notes  (Idempotency-Key required)
     * { supplier_id, reason: rate_difference|shortage|quality_claim|other, dn_date?, bill_id?, remarks?,
     *   lines: [{ description, variant_id?, hsn_code?, qty?, rate?, taxable?, tax_rate? }] }
     * A line is qty × rate, or a plain `taxable` amount (a rate difference is often one figure).
     */
    public function store(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $in = new Input($request->body());
        $supplier = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $reason = $in->enum('reason', self::MANUAL_REASONS, true, null, 'Reason');
        $date = $in->date('dn_date', false, 'Date') ?? date('Y-m-d');
        $billId = $in->int('bill_id', false, 1);
        $remarks = $in->str('remarks', false, 2000);
        $lines = [];
        foreach ($in->rows('lines', true, 100, 'line') as $i => $raw) {
            $li = new Input($raw);
            $line = [
                'variant_id' => $li->int('variant_id', false, 1), 'description' => $li->str('description', false, 160, 'Description'), 'hsn_code' => $li->str('hsn_code', false, 10, 'HSN'),
                'qty' => $li->qty('qty', false, false, 'Qty'), 'rate' => $li->money('rate', false, true), 'taxable' => $li->money('taxable', false, false), 'tax_rate' => $li->num('tax_rate', false, 0, 28),
            ];
            if ($line['variant_id'] === null && $line['description'] === null) $li->fail('description', 'Describe what the debit note is for');
            if ($line['taxable'] === null && ($line['qty'] === null || $line['rate'] === null)) $li->fail('taxable', 'Enter quantity and rate, or the amount');
            $in->absorb($li, "lines.$i");
            $lines[] = $line;
        }
        $in->done();
        Idempotency::run($request, 'debit_notes.create', function () use ($request, $supplier, $reason, $date, $billId, $remarks, $lines) {
            $sup = Database::fetch('SELECT id, is_supplier, is_job_worker, gstin, state_code FROM parties WHERE id = ?', [$supplier]);
            if (!$sup || (!(int)$sup['is_supplier'] && !(int)$sup['is_job_worker'])) throw AppException::validation(['supplier_id' => 'Choose a supplier']);
            $bill = null;
            if ($billId !== null) {
                $bill = Database::fetch("SELECT id, supplier_id, bill_no, bill_date FROM supplier_bills WHERE id = ? AND status <> 'cancelled'", [$billId]);
                if (!$bill || (int)$bill['supplier_id'] !== $supplier) throw AppException::validation(['bill_id' => 'Choose one of this supplier\'s bills']);
            }
            $built = [];
            foreach ($lines as $i => $l) {
                $desc = $l['description'];
                $hsn = $l['hsn_code'];
                $tax = $l['tax_rate'];
                if ($l['variant_id'] !== null) {
                    $v = Stock::variant($l['variant_id']);
                    $item = Database::fetch('SELECT i.hsn_code, i.tax_rate FROM items i JOIN item_variants x ON x.item_id = i.id WHERE x.id = ?', [$l['variant_id']]);
                    $desc ??= $v['label'];
                    $hsn ??= $item['hsn_code'];
                    $tax ??= $item['tax_rate'] !== null ? (float)$item['tax_rate'] : null;
                }
                $taxable = $l['taxable'] ?? round((float)$l['qty'] * (float)$l['rate'], 2);
                if ($taxable <= 0) throw AppException::validation(["lines.$i.taxable" => 'The amount must be more than zero']);
                $tax = (float)($tax ?? 0);
                $built[] = ['variant_id' => $l['variant_id'], 'description' => $desc, 'hsn_code' => $hsn, 'qty' => $l['qty'], 'rate' => $l['rate'], 'tax_rate' => $tax, 'taxable' => $taxable, 'tax_amount' => round($taxable * $tax / 100, 2)];
            }
            $id = self::insert($request, [
                'supplier_id' => $supplier, 'dn_date' => $date, 'reason' => $reason, 'purchase_return_id' => null, 'bill_id' => $bill['id'] ?? null,
                'supplier_bill_no' => $bill['bill_no'] ?? null, 'supplier_bill_date' => $bill['bill_date'] ?? null, 'place_of_supply' => Gst::placeOfSupply($sup['state_code'], $sup['gstin']), 'remarks' => $remarks,
            ], $built);
            return [self::load($id), 'Debit note ' . Database::value('SELECT dn_no FROM debit_notes WHERE id = ?', [$id]) . ' raised', 201];
        }, true);
    }

    /** POST /debit-notes/{id}/adjust  (Idempotency-Key required)  { bill_id, amount, date? } — takes the amount off one of the vendor's open bills. */
    public function adjust(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $billId = $in->int('bill_id', true, 1, PHP_INT_MAX, 'Bill');
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $date = $in->date('date', false, 'Date');
        $in->done();
        AccountsController::assertBillScope($request, $billId);
        Idempotency::run($request, 'debit_notes.adjust', function () use ($request, $id, $billId, $amount, $date) {
            $dn = self::lock($id);
            if (!in_array($dn['status'], ['open', 'part_adjusted'], true)) throw AppException::invalidState('This debit note is ' . str_replace('_', ' ', $dn['status']) . '.');
            $bill = Database::fetch('SELECT * FROM supplier_bills WHERE id = ? FOR UPDATE', [$billId]);
            if (!$bill || (int)$bill['supplier_id'] !== (int)$dn['supplier_id']) throw AppException::validation(['bill_id' => 'Choose one of this supplier\'s bills']);
            if (!in_array($bill['status'], ['unpaid', 'part_paid'], true)) throw AppException::validation(['bill_id' => 'Bill ' . $bill['bill_no'] . ' is already ' . $bill['status'] . '.']);
            $left = round((float)$dn['total'] - (float)$dn['adjusted'], 2);
            if ($amount > $left + 0.004) throw AppException::businessRule('Only ₹' . number_format($left, 2) . ' of this debit note is left to adjust.');
            $due = round((float)$bill['total'] - (float)$bill['paid'], 2);
            if ($amount > $due + 0.004) throw AppException::businessRule('Bill ' . $bill['bill_no'] . ' has only ₹' . number_format($due, 2) . ' left to pay.');
            Database::insert('doc_settlements', [
                'doc_type' => 'supplier_bill', 'doc_id' => $billId, 'source_type' => 'debit_note', 'source_id' => $id, 'amount' => $amount,
                'settlement_date' => $date, 'note' => 'Debit note ' . $dn['dn_no'], 'created_by' => (int)$request->user['user_id'],
            ]);
            InvoiceService::refreshPaid('supplier_bill', $billId);
            self::recompute($id);
            Audit::log($request, 'debit_note_adjusted', 'debit_notes', $id, null, ['bill_id' => $billId, 'amount' => $amount, 'date' => $date]);
            return [self::load($id), '₹' . number_format($amount, 2) . ' taken off bill ' . $bill['bill_no']];
        }, true);
    }

    /** POST /debit-notes/{id}/adjustments/{settlementId}/reverse  { reason, date? } — undo a vendor debit-note bill adjustment. */
    public function reverseAdjustment(Request $request): void
    {
        $id = (int)$request->param('id');
        $settlementId = (int)$request->param('settlementId');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $date = $in->date('date', false, 'Reversal date');
        $in->done();
        $dn = Database::transaction(fn() => self::reverseAdjustmentRecord($request, $settlementId, $reason, $id, $date));
        Response::success($dn, 'Adjustment reversed');
    }

    /** Reverse a vendor debit-note adjustment settlement inside an open transaction. Returns refreshed debit note detail. */
    public static function reverseAdjustmentRecord(Request $request, int $settlementId, string $reason, ?int $expectedDnId = null, ?string $reversedOn = null): array
    {
        $s = Database::fetch('SELECT * FROM doc_settlements WHERE id = ? FOR UPDATE', [$settlementId]);
        if (!$s || $s['source_type'] !== 'debit_note' || $s['doc_type'] !== 'supplier_bill') throw AppException::notFound('Adjustment');
        if ($expectedDnId !== null && (int)$s['source_id'] !== $expectedDnId) throw AppException::notFound('Adjustment');
        if ($s['status'] !== 'active') throw AppException::invalidState('Already reversed.');
        $dnId = (int)$s['source_id'];
        $billId = (int)$s['doc_id'];
        AccountsController::assertBillScope($request, $billId);
        $dn = self::lock($dnId);
        $bill = Database::fetch('SELECT * FROM supplier_bills WHERE id = ? FOR UPDATE', [$billId]);
        if (!$bill) throw AppException::notFound('Supplier bill');
        $revDate = $reversedOn ?? date('Y-m-d');
        $minDate = $s['settlement_date'] ?: max((string)$dn['dn_date'], (string)$bill['bill_date']);
        if ($reversedOn !== null && $revDate < $minDate) {
            throw AppException::validation(['date' => "Reversal date cannot be earlier than the adjustment date ($minDate)"]);
        }
        Database::execute(
            "UPDATE doc_settlements SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversed_on = ?, note = CONCAT(COALESCE(note, ''), ' — reversed: ', ?) WHERE id = ?",
            [(int)$request->user['user_id'], $revDate, $reason, $settlementId]
        );
        InvoiceService::refreshPaid('supplier_bill', $billId);
        self::recompute($dnId);
        Audit::log($request, 'debit_note_adjustment_reversed', 'debit_notes', $dnId, ['settlement_id' => $settlementId, 'bill_id' => $billId, 'amount' => (float)$s['amount']], ['reason' => $reason, 'reversed_on' => $revDate]);
        Audit::log($request, 'settlement_reversed', 'doc_settlements', $settlementId, ['amount' => $s['amount'], 'type' => 'debit_note'], ['reason' => $reason, 'reversed_on' => $revDate]);
        return self::load($dnId);
    }

    /**
     * POST /debit-notes/{id}/refund  (Idempotency-Key required)
     * { amount, method: cash|upi|bank|cheque|card, reference?, account_id?, refund_date? } — the vendor paid us back.
     */
    public function refund(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $method = $in->enum('method', ['cash', 'upi', 'bank', 'cheque', 'card'], true, null, 'Method');
        $ref = $in->str('reference', false, 80);
        $account = $in->int('account_id', false, 1);
        $date = $in->date('refund_date', false, 'Date') ?? date('Y-m-d');
        $in->done();
        Idempotency::run($request, 'debit_notes.refund', function () use ($request, $id, $amount, $method, $ref, $account, $date) {
            $dn = self::lock($id);
            if (!in_array($dn['status'], ['open', 'part_adjusted'], true)) throw AppException::invalidState('This debit note is ' . str_replace('_', ' ', $dn['status']) . '.');
            $left = round((float)$dn['total'] - (float)$dn['adjusted'], 2);
            if ($amount > $left + 0.004) throw AppException::businessRule('Only ₹' . number_format($left, 2) . ' of this debit note is left to refund.');
            if ($account !== null) {
                $a = Database::fetch('SELECT id, is_active FROM money_accounts WHERE id = ?', [$account]);
                if (!$a || !(int)$a['is_active']) throw AppException::validation(['account_id' => 'Choose an active cash or bank account']);
            }
            $rid = Database::insert('debit_note_refunds', [
                'debit_note_id' => $id, 'refund_date' => $date, 'amount' => $amount, 'method' => $method, 'reference' => $ref, 'account_id' => $account, 'created_by' => (int)$request->user['user_id'],
            ]);
            self::recompute($id);
            Audit::log($request, 'debit_note_refunded', 'debit_notes', $id, null, ['refund_id' => $rid, 'amount' => $amount, 'method' => $method, 'refund_date' => $date]);
            return [self::load($id), '₹' . number_format($amount, 2) . ' refund recorded'];
        }, true);
    }

    /** POST /debit-notes/{id}/refunds/{refundId}/reverse  { reason, date? } — dated reversal of a vendor DN refund. */
    public function reverseRefund(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $id = (int)$request->param('id');
        $refundId = (int)$request->param('refundId');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $date = $in->date('date', false, 'Reversal date');
        $in->done();
        $dn = Database::transaction(function () use ($request, $id, $refundId, $reason, $date) {
            $dn = self::lock($id);
            $r = Database::fetch('SELECT * FROM debit_note_refunds WHERE id = ? AND debit_note_id = ? FOR UPDATE', [$refundId, $id]);
            if (!$r) throw AppException::notFound('Refund');
            if ($r['status'] !== 'active') throw AppException::invalidState('This refund is already reversed.');
            $revDate = $date ?? max((string)$r['refund_date'], date('Y-m-d'));
            if ($date !== null && $revDate < $r['refund_date']) {
                throw AppException::validation(['date' => 'Reversal date cannot be earlier than the refund date (' . $r['refund_date'] . ')']);
            }
            Database::execute(
                "UPDATE debit_note_refunds SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversed_on = ?, reverse_reason = ? WHERE id = ?",
                [(int)$request->user['user_id'], $revDate, $reason, $refundId]
            );
            self::recompute($id);
            Audit::log($request, 'debit_note_refund_reversed', 'debit_notes', $id, ['refund_id' => $refundId, 'amount' => (float)$r['amount']], ['reason' => $reason, 'reversed_on' => $revDate]);
            return self::load($id);
        });
        Response::success($dn, 'Refund reversed');
    }

    // POST /debit-notes/{id}/cancel { reason } — only while nothing has been adjusted or refunded.
    public function cancel(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $dn = Database::transaction(function () use ($request, $id, $reason) {
            $dn = self::lock($id);
            if ($dn['status'] === 'cancelled') throw AppException::invalidState('This debit note is already cancelled.');
            if ($dn['purchase_return_id'] !== null) {
                throw AppException::invalidState('This debit note belongs to a dispatched purchase return and cannot be cancelled independently.');
            }
            if ((float)$dn['adjusted'] > 0.004 || $dn['status'] !== 'open') throw AppException::invalidState('Part of this debit note is already adjusted or refunded, so it cannot be cancelled.');
            Database::execute("UPDATE debit_notes SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'debit_note_cancelled', 'debit_notes', $id, null, ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($dn, 'Debit note cancelled');
    }

    // ── Used by the purchase return & receipt differences ────────────────────

    /** Raise a linked debit note when settling a receipt shortage/difference (GA2-12). Returns its id. */
    public static function createForDifference(Request $request, array $diff, ?string $note): int
    {
        $sup = Database::fetch('SELECT gstin, state_code FROM parties WHERE id = ?', [(int)$diff['supplier_id']]);
        $grn = Database::fetch('SELECT id, grn_no, supplier_bill_no, supplier_bill_date FROM goods_receipts WHERE id = ?', [(int)$diff['grn_id']]);
        $bill = Database::fetch(
            "SELECT b.id, b.bill_no, b.bill_date FROM supplier_bills b
              WHERE b.status <> 'cancelled'
                AND (b.grn_id = ? OR EXISTS (SELECT 1 FROM supplier_bill_receipt_lines sbrl WHERE sbrl.bill_id = b.id AND sbrl.grn_id = ?))
              ORDER BY b.id LIMIT 1",
            [(int)$diff['grn_id'], (int)$diff['grn_id']]
        );
        if ($diff['grn_line_id'] !== null && $diff['kind'] === 'shortage') $diff['qty'] = SupplierBillMatch::chargeable((int)$diff['grn_line_id'], (float)$diff['qty'], false);
        if ((float)$diff['qty'] <= 0.0004) return 0;   // the supplier left these pieces off his bill: nothing to charge back
        $v = Stock::variant((int)$diff['variant_id']);
        $item = Database::fetch('SELECT i.hsn_code, i.tax_rate FROM items i JOIN item_variants x ON x.item_id = i.id WHERE x.id = ?', [(int)$diff['variant_id']]);
        $glTax = $diff['grn_line_id'] !== null ? Database::value('SELECT tax_rate FROM goods_receipt_lines WHERE id = ?', [(int)$diff['grn_line_id']]) : null;
        $taxRate = $glTax !== null ? (float)$glTax : (float)($item['tax_rate'] ?? 0);
        $taxable = round((float)$diff['qty'] * (float)$diff['rate'], 2);
        $desc = mb_substr($v['label'] . ' (' . $diff['kind'] . ' on ' . ($grn['grn_no'] ?? ('GRN #' . $diff['grn_id'])) . ')', 0, 160);
        return self::insert($request, [
            'supplier_id' => (int)$diff['supplier_id'],
            'dn_date' => date('Y-m-d'),
            'reason' => 'shortage',
            'purchase_return_id' => null,
            'bill_id' => $bill['id'] ?? null,
            'supplier_bill_no' => $bill['bill_no'] ?? ($grn['supplier_bill_no'] ?? null),
            'supplier_bill_date' => $bill['bill_date'] ?? ($grn['supplier_bill_date'] ?? null),
            'place_of_supply' => Gst::placeOfSupply($sup['state_code'] ?? null, $sup['gstin'] ?? null),
            'remarks' => trim('Receipt difference on ' . ($grn['grn_no'] ?? '') . ($note ? ' — ' . $note : '')),
        ], [[
            'variant_id' => (int)$diff['variant_id'],
            'description' => $desc,
            'hsn_code' => $item['hsn_code'] ?? null,
            'qty' => (float)$diff['qty'],
            'rate' => (float)$diff['rate'],
            'tax_rate' => $taxRate,
            'taxable' => $taxable,
            'tax_amount' => round($taxable * $taxRate / 100, 2),
        ]]);
    }

    /** What a job worker has to pay us (lost pieces, extra cloth) at an agreed rate. Returns the note's number. */
    public static function forUnit(Request $request, int $partyId, string $what, float $qty, float $rate): string
    {
        $sup = Database::fetch('SELECT gstin, state_code FROM parties WHERE id = ?', [$partyId]);
        $taxable = round($qty * $rate, 2);
        $id = self::insert($request, ['supplier_id' => $partyId, 'dn_date' => date('Y-m-d'), 'reason' => 'other', 'purchase_return_id' => null, 'bill_id' => null, 'supplier_bill_no' => null, 'supplier_bill_date' => null,
            'place_of_supply' => Gst::placeOfSupply($sup['state_code'] ?? null, $sup['gstin'] ?? null), 'remarks' => $what],
            [['variant_id' => null, 'description' => $what, 'hsn_code' => null, 'qty' => $qty, 'rate' => $rate, 'tax_rate' => 0, 'taxable' => $taxable, 'tax_amount' => 0]]);
        return (string)Database::value('SELECT dn_no FROM debit_notes WHERE id = ?', [$id]);
    }

    /** The debit note of a dispatched return, at the GRN rate with the item's HSN and tax. Returns its id, or 0 when the supplier never billed the pieces. */
    public static function createForReturn(Request $request, array $return, array $returnLines): int
    {
        $sup = Database::fetch('SELECT gstin, state_code FROM parties WHERE id = ?', [(int)$return['supplier_id']]);
        $bill = $return['grn_id'] !== null ? Database::fetch("SELECT id, bill_no, bill_date FROM supplier_bills WHERE grn_id = ? AND status <> 'cancelled' ORDER BY id LIMIT 1", [(int)$return['grn_id']]) : null;
        $built = [];
        foreach ($returnLines as $l) {
            $v = Stock::variant((int)$l['variant_id']);
            $item = Database::fetch('SELECT i.hsn_code FROM items i JOIN item_variants x ON x.item_id = i.id WHERE x.id = ?', [(int)$l['variant_id']]);
            if (($l['grn_line_id'] ?? null) !== null) $l['qty'] = SupplierBillMatch::chargeable((int)$l['grn_line_id'], (float)$l['qty'], $l['from_bucket'] !== 'rejected');
            if ((float)$l['qty'] <= 0.0004) continue;
            $taxable = round((float)$l['qty'] * (float)$l['rate'], 2);
            $built[] = [
                'variant_id' => (int)$l['variant_id'], 'description' => mb_substr($v['label'] . ((string)$l['lot_no'] !== '' ? ' · lot ' . $l['lot_no'] : ''), 0, 160), 'hsn_code' => $item['hsn_code'],
                'qty' => (float)$l['qty'], 'rate' => (float)$l['rate'], 'tax_rate' => (float)$l['tax_rate'], 'taxable' => $taxable, 'tax_amount' => round($taxable * (float)$l['tax_rate'] / 100, 2),
            ];
        }
        if (!$built) return 0;
        return self::insert($request, [
            'supplier_id' => (int)$return['supplier_id'], 'dn_date' => $return['return_date'], 'reason' => 'purchase_return', 'purchase_return_id' => (int)$return['id'],
            'bill_id' => $bill['id'] ?? null, 'supplier_bill_no' => $bill['bill_no'] ?? null, 'supplier_bill_date' => $bill['bill_date'] ?? null,
            'place_of_supply' => Gst::placeOfSupply($sup['state_code'] ?? null, $sup['gstin'] ?? null), 'remarks' => 'Goods returned: ' . $return['return_no'],
        ], $built);
    }

    private static function insert(Request $request, array $head, array $lines): int
    {
        $taxable = round(array_sum(array_column($lines, 'taxable')), 2);
        $tax = round(array_sum(array_column($lines, 'tax_amount')), 2);
        $head += ['dn_no' => Sequence::next('debit_note'), 'taxable' => $taxable, 'tax_amount' => $tax, 'total' => round($taxable + $tax, 2), 'status' => 'open', 'created_by' => (int)$request->user['user_id']];
        $id = Database::insert('debit_notes', $head);
        foreach ($lines as $l) Database::insert('debit_note_lines', ['debit_note_id' => $id] + $l);
        Audit::log($request, 'debit_note_created', 'debit_notes', $id, null, ['dn_no' => $head['dn_no'], 'total' => $head['total'], 'reason' => $head['reason']]);
        return $id;
    }

    private static function lock(int $id): array
    {
        $dn = Database::fetch('SELECT * FROM debit_notes WHERE id = ? FOR UPDATE', [$id]);
        if (!$dn) throw AppException::notFound('Debit note');
        return $dn;
    }

    /** `adjusted` = active bill adjustments + active refunds; the status and the return follow. */
    private static function recompute(int $id): void
    {
        $dn = Database::fetch('SELECT * FROM debit_notes WHERE id = ?', [$id]);
        $adj = (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM doc_settlements WHERE source_type = 'debit_note' AND source_id = ? AND status = 'active'", [$id])
            + (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM debit_note_refunds WHERE debit_note_id = ? AND status = 'active'", [$id]);
        $adj = round($adj, 2);
        $status = $dn['status'] === 'cancelled' ? 'cancelled' : ($adj + 0.004 >= (float)$dn['total'] ? 'adjusted' : ($adj > 0 ? 'part_adjusted' : 'open'));
        Database::execute('UPDATE debit_notes SET adjusted = ?, status = ? WHERE id = ?', [$adj, $status, $id]);
        if ($dn['purchase_return_id'] !== null) {
            if ($status === 'adjusted') Database::execute("UPDATE purchase_returns SET status = 'credited' WHERE id = ? AND status = 'dispatched'", [(int)$dn['purchase_return_id']]);
            elseif ($status !== 'cancelled') Database::execute("UPDATE purchase_returns SET status = 'dispatched' WHERE id = ? AND status = 'credited'", [(int)$dn['purchase_return_id']]);
        }
    }

    public static function load(int $id): array
    {
        $d = Database::fetch(
            'SELECT dn.*, s.name AS supplier_name, s.code AS supplier_code, s.gstin AS supplier_gstin, s.address AS supplier_address, s.city AS supplier_city, s.pin AS supplier_pin,
                    s.mobile AS supplier_mobile, s.pan AS supplier_pan, pr.return_no, u.name AS created_by_name
               FROM debit_notes dn JOIN parties s ON s.id = dn.supplier_id LEFT JOIN purchase_returns pr ON pr.id = dn.purchase_return_id LEFT JOIN users u ON u.user_id = dn.created_by WHERE dn.id = ?', [$id]
        );
        if (!$d) throw AppException::notFound('Debit note');
        $d = Cast::row($d, ['taxable', 'tax_amount', 'total', 'adjusted'], [], ['supplier_id', 'purchase_return_id', 'bill_id']);
        $d['lines'] = Cast::rows(Database::fetchAll('SELECT * FROM debit_note_lines WHERE debit_note_id = ? ORDER BY id', [$id]), ['qty', 'rate', 'tax_rate', 'taxable', 'tax_amount'], [], ['variant_id']);
        $d['remaining'] = max(0.0, round($d['total'] - $d['adjusted'], 2));
        $place = $d['place_of_supply'] ?: Gst::businessState();
        $d['place_of_supply_label'] = Gst::stateLabel($place);
        $d['gst'] = Gst::split($d['tax_amount'], $place);
        $d['adjustments'] = Cast::rows(Database::fetchAll(
            "SELECT s.id, s.amount, s.status, s.note, s.settlement_date, s.created_at, s.reversed_at, s.reversed_on,
                    b.id AS bill_id, b.bill_no, b.bill_date, u.name AS created_by_name
               FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id
               LEFT JOIN users u ON u.user_id = s.created_by
              WHERE s.source_type = 'debit_note' AND s.source_id = ?
              ORDER BY s.id DESC", [$id]
        ), ['amount'], [], ['bill_id']);
        $d['refunds'] = Cast::rows(Database::fetchAll(
            'SELECT r.id, r.refund_date, r.amount, r.method, r.reference, r.account_id, r.status, r.reversed_at, r.reversed_on, r.reverse_reason, a.name AS account_name
               FROM debit_note_refunds r LEFT JOIN money_accounts a ON a.id = r.account_id
              WHERE r.debit_note_id = ? ORDER BY r.refund_date DESC, r.id DESC', [$id]
        ), ['amount'], [], ['account_id']);
        return $d;
    }
}
