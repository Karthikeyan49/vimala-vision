<?php
declare(strict_types=1);

/**
 * AC-08 Credit & debit notes, and write-off (AC-d).
 *
 *   • A customer credit note without goods (rate difference, discount after sale, other) is an invoices row
 *     doc_type credit_note, source_type manual, linked to the invoice it corrects. It settles that invoice
 *     through doc_settlements('invoice', invoice, 'credit_note', note) and InvoiceService::refreshPaid; with no
 *     invoice, or more than the invoice has due, the rest stays open on account and can be applied later.
 *   • Manual notes receive a stable internal source_id from `manual_note_identities`, independent of the
 *     printable sequence prefix (GA4A-10).
 *   • Credit notes linked to an invoice share a unified cap across manual notes and sales-return credit notes
 *     under an invoice row lock (GA4A-08).
 *   • A customer debit note (an extra charge, bounced-cheque charges) is a receivable like an invoice.
 *   • A write-off closes a small balance on an invoice through a reversible settlement (never editing `paid`),
 *     routing above `write_off_approval_amount` (or any positive write-off when unconfigured/0) to a second approver (D-24).
 *   • Vendor debit notes are written by Purchase and listed here.
 */
class NoteController
{
    private const REASONS = ['rate_difference' => 'Rate difference', 'discount' => 'Discount after sale', 'extra_charge' => 'Extra charge', 'bounce_charges' => 'Cheque bounce charges', 'other' => 'Other'];

    // GET /notes?tab=customer|vendor&kind=credit|debit&status=&party_id=&search=&from=&to=
    public function index(Request $request): void
    {
        $tab = (string)$request->query('tab', 'customer');
        $search = trim((string)$request->query('search', ''));
        $params = [];
        if ($tab === 'vendor') {
            AccountsController::assertLocation($request, null);
            $where = ' WHERE 1 = 1';
            if ($st = (string)$request->query('status', '')) { $where .= ' AND d.status = ?'; $params[] = $st; }
            if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND d.supplier_id = ?'; $params[] = $pid; }
            if ($f = (string)$request->query('from', '')) { $where .= ' AND d.dn_date >= ?'; $params[] = $f; }
            if ($t = (string)$request->query('to', '')) { $where .= ' AND d.dn_date <= ?'; $params[] = $t; }
            if ($search !== '') { $where .= ' AND (d.dn_no LIKE ? OR p.name LIKE ? OR d.supplier_bill_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
            [$rows, $pg] = ListQuery::run($request,
                "d.id, d.dn_no AS note_no, 'debit_note' AS doc_type, 'vendor' AS side, d.supplier_id AS party_id, p.name AS party_name, d.dn_date AS note_date, d.reason, d.supplier_bill_no AS ref_no,
                 d.taxable, d.tax_amount, d.total, d.adjusted AS applied, d.total - d.adjusted AS open, d.status",
                'FROM debit_notes d JOIN parties p ON p.id = d.supplier_id' . $where, $params, ['date' => 'd.dn_date', 'no' => 'd.dn_no', 'total' => 'd.total', 'party' => 'p.name'], 'date', 'desc');
        } else {
            $where = " WHERE i.doc_type IN ('credit_note', 'debit_note')";
            $where .= Scope::sql($request->user, 'i.location_id', $params);
            $kind = (string)$request->query('kind', '');
            if ($kind === 'credit' || $kind === 'debit') { $where .= ' AND i.doc_type = ?'; $params[] = $kind . '_note'; }
            if ($st = (string)$request->query('status', '')) { $where .= ' AND i.status = ?'; $params[] = $st; }
            if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND i.party_id = ?'; $params[] = $pid; }
            if ($f = (string)$request->query('from', '')) { $where .= ' AND i.invoice_date >= ?'; $params[] = $f; }
            if ($t = (string)$request->query('to', '')) { $where .= ' AND i.invoice_date <= ?'; $params[] = $t; }
            if ($search !== '') { $where .= ' AND (i.invoice_no LIKE ? OR p.name LIKE ? OR r.invoice_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
            [$rows, $pg] = ListQuery::run($request,
                "i.id, i.invoice_no AS note_no, i.doc_type, 'customer' AS side, i.party_id, p.name AS party_name, i.invoice_date AS note_date, COALESCE(i.note_reason, IF(i.source_type = 'sales_return', 'goods_return', NULL)) AS reason,
                 r.invoice_no AS ref_no, i.ref_invoice_id, i.source_type, i.taxable, i.tax_amount, i.total, i.paid AS applied, GREATEST(i.total - i.paid, 0) AS open, i.status",
                'FROM invoices i LEFT JOIN parties p ON p.id = i.party_id LEFT JOIN invoices r ON r.id = i.ref_invoice_id' . $where, $params,
                ['date' => 'i.invoice_date', 'no' => 'i.invoice_no', 'total' => 'i.total', 'party' => 'p.name'], 'date', 'desc');
        }
        $scopeParams = [];
        $scopeSql = Scope::sql($request->user, 'location_id', $scopeParams);
        $customerCount = (int)Database::value("SELECT COUNT(*) FROM invoices WHERE doc_type IN ('credit_note','debit_note')$scopeSql", $scopeParams);
        $vendorCount = Scope::locations($request->user) === null ? (int)Database::value('SELECT COUNT(*) FROM debit_notes') : 0;
        $openCredit = (float)Database::value("SELECT COALESCE(SUM(total - paid),0) FROM invoices WHERE doc_type = 'credit_note' AND status IN ('unpaid','part_paid')$scopeSql", $scopeParams);
        $openDebit = (float)Database::value("SELECT COALESCE(SUM(total - paid),0) FROM invoices WHERE doc_type = 'debit_note' AND status IN ('unpaid','part_paid')$scopeSql", $scopeParams);
        Response::paginated(Cast::rows($rows, ['taxable', 'tax_amount', 'total', 'applied', 'open'], [], ['party_id', 'ref_invoice_id']), $pg, 200, [
            'summary' => [
                'counts' => ['customer' => $customerCount, 'vendor' => $vendorCount],
                'open_credit' => $openCredit,
                'open_debit' => $openDebit,
                'write_off_limit' => self::writeOffLimit(),
            ],
        ]);
    }

    // GET /notes/{id} — a customer note, with everything its print needs.
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $n = Database::fetch(
            "SELECT i.*, p.name AS party_name, p.gstin AS party_gstin, p.address AS party_address, p.city AS party_city, p.pin AS party_pin, p.mobile AS party_mobile, p.state_code AS party_state_code
               FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.id = ? AND i.doc_type IN ('credit_note', 'debit_note')", [$id]);
        if (!$n) throw AppException::notFound('Note');
        AccountsController::assertLocation($request, $n['location_id']);
        $ref = null;
        if ($n['ref_invoice_id']) {
            $ref = Database::fetch('SELECT i.id, i.invoice_no, i.invoice_date, i.total, p.gstin, p.state_code FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.id = ?', [$n['ref_invoice_id']]);
        } elseif ($n['source_type'] === 'sales_return') {
            $ref = Database::fetch(
                "SELECT i.id, i.invoice_no, i.invoice_date, i.total, p.gstin, p.state_code
                   FROM sales_returns r
                   JOIN invoices i ON i.source_type = r.source_type AND i.source_id = r.source_id AND i.doc_type = 'sales'
                   LEFT JOIN parties p ON p.id = i.party_id
                  WHERE r.id = ? AND r.source_type IN ('dispatch', 'pos_bill')",
                [$n['source_id']]
            );
        }
        $pos = $n['place_of_supply'] ?: Gst::placeOfSupply($n['party_state_code'], $n['party_gstin']);
        if ($n['source_type'] === 'sales_return') {
            $lines = GstReturns::returnLines($n);
            if (!$lines) $lines = [];
        } else {
            $lines = [['hsn' => '', 'desc' => self::REASONS[$n['note_reason']] ?? 'Adjustment', 'uqc' => '', 'qty' => 0.0, 'rate' => (float)($n['tax_rate'] ?? 0), 'taxable' => (float)$n['taxable'], 'tax' => (float)$n['tax_amount']]];
        }
        $taxable = round(array_sum(array_column($lines, 'taxable')), 2);
        $tax = round(array_sum(array_column($lines, 'tax')), 2);
        $split = Gst::split($tax, $pos);
        $settlements = Cast::rows(Database::fetchAll(
            "SELECT s.id, s.doc_id AS invoice_id, i.invoice_no, s.amount, s.status, s.created_at, s.reversed_at, s.reversed_on FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id
              WHERE s.doc_type = 'invoice' AND s.source_type = 'credit_note' AND s.source_id = ? ORDER BY s.id DESC", [$id]), ['amount'], [], ['invoice_id']);
        $out = Cast::row($n, ['taxable', 'tax_amount', 'total', 'paid', 'tax_rate'], [], ['party_id', 'ref_invoice_id', 'source_id']) + [
            'lines' => $lines, 'tax_taxable' => $taxable, 'tax_total' => $tax, 'cgst' => $split['cgst'], 'sgst' => $split['sgst'], 'igst' => $split['igst'], 'intra' => $split['intra'],
            'place_of_supply' => $pos, 'place_of_supply_label' => Gst::stateLabel($pos), 'reason_label' => self::REASONS[$n['note_reason']] ?? ($n['source_type'] === 'sales_return' ? 'Goods returned' : null),
            'ref' => $ref ? ['id' => (int)$ref['id'], 'invoice_no' => $ref['invoice_no'], 'invoice_date' => $ref['invoice_date']] : null,
            'applied_to' => $settlements, 'open' => max(0.0, round((float)$n['total'] - (float)$n['paid'], 2)),
            'business' => [
                'name' => Settings::get('business_legal_name') ?: Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'),
                'gstin' => Settings::get('business_gstin'), 'state' => Gst::businessState(), 'state_label' => Gst::stateLabel(Gst::businessState()), 'signatory' => Settings::get('authorised_signatory'),
            ],
        ];
        Response::success($out);
    }

    /**
     * POST /notes (Idempotency-Key required)
     * { kind: credit|debit, party_id?, invoice_id?, note_date?, reason, taxable, tax_rate?, remarks? }
     */
    public function create(Request $request): void
    {
        $in = new Input($request->body());
        $kind = $in->enum('kind', ['credit', 'debit'], true, null, 'Note type');
        $partyId = $in->int('party_id', false, 1);
        $invoiceId = $in->int('invoice_id', false, 1);
        $date = $in->date('note_date', false, 'Note date') ?? date('Y-m-d');
        $reason = $in->enum('reason', array_keys(self::REASONS), true, null, 'Reason');
        $taxable = $in->money('taxable', true, false, 99999999.99, 'Taxable value');
        $rate = $in->num('tax_rate', false, 0, 40, 'GST rate');
        $remarks = $in->str('remarks', false, 255);
        $in->done();
        if (!$partyId && !$invoiceId) throw AppException::validation(['party_id' => 'Choose the customer or the invoice']);
        if ($kind === 'credit' && $reason === 'extra_charge') throw AppException::validation(['reason' => 'An extra charge is a debit note']);
        if ($kind === 'debit' && in_array($reason, ['discount'], true)) throw AppException::validation(['reason' => 'A discount is a credit note']);
        Idempotency::run($request, 'notes.create', function () use ($request, $kind, $partyId, $invoiceId, $date, $reason, $taxable, $rate, $remarks) {
            $id = self::createCustomerNote($request, ['kind' => $kind, 'party_id' => $partyId, 'invoice_id' => $invoiceId, 'note_date' => $date, 'reason' => $reason, 'taxable' => $taxable, 'tax_rate' => $rate, 'remarks' => $remarks]);
            $n = Database::fetch('SELECT * FROM invoices WHERE id = ?', [$id]);
            return [Cast::row($n, ['taxable', 'tax_amount', 'total', 'paid', 'tax_rate'], [], ['party_id', 'ref_invoice_id']), "{$n['invoice_no']} created", 201];
        }, true);
    }

    /** Allocate a stable internal identity for a manual note independent of the formatted number prefix. */
    private static function nextManualSourceId(string $docType): int
    {
        for ($i = 0; $i < 5; $i++) {
            $sid = Database::insert('manual_note_identities', ['id' => null]);
            if (!Database::value("SELECT 1 FROM invoices WHERE source_type = 'manual' AND source_id = ? AND doc_type = ?", [$sid, $docType])) {
                return $sid;
            }
            $max = (int)Database::value("SELECT COALESCE(MAX(source_id), 0) FROM invoices WHERE source_type = 'manual' AND source_id < 4000000000");
            if ($max >= $sid) {
                Database::execute('INSERT IGNORE INTO manual_note_identities (id) VALUES (?)', [$max]);
            }
        }
        throw new AppException('Could not allocate an internal manual note ID', 500, 'server_error');
    }

    /** Total non-cancelled credit notes already issued against $inv (manual + linked/legacy sales returns, counted once). */
    public static function creditedAgainstInvoice(array $inv): float
    {
        if (in_array($inv['source_type'], ['dispatch', 'pos_bill'], true) && (int)$inv['source_id'] > 0) {
            return round((float)Database::value(
                "SELECT COALESCE(SUM(c.total), 0) FROM invoices c
                  WHERE c.doc_type = 'credit_note' AND c.status <> 'cancelled'
                    AND (c.ref_invoice_id = ? OR (c.ref_invoice_id IS NULL AND c.source_type = 'sales_return'
                         AND EXISTS (SELECT 1 FROM sales_returns r WHERE r.id = c.source_id AND r.source_type = ? AND r.source_id = ?))) FOR UPDATE",
                [(int)$inv['id'], $inv['source_type'], (int)$inv['source_id']]
            ), 2);
        }
        return round((float)Database::value(
            "SELECT COALESCE(SUM(c.total), 0) FROM invoices c WHERE c.doc_type = 'credit_note' AND c.ref_invoice_id = ? AND c.status <> 'cancelled' FOR UPDATE",
            [(int)$inv['id']]
        ), 2);
    }

    /** Create a customer credit / debit note and, for a credit note on an invoice, settle it. Call inside a transaction. */
    public static function createCustomerNote(Request $request, array $d): int
    {
        $inv = null;
        if (!empty($d['invoice_id'])) {
            $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$d['invoice_id']]);
            if (!$inv || !in_array($inv['doc_type'], ['sales', 'debit_note'], true)) throw AppException::validation(['invoice_id' => 'Choose a sales invoice']);
            AccountsController::assertLocation($request, $inv['location_id']);
            if ($inv['status'] === 'cancelled') throw AppException::validation(['invoice_id' => 'That invoice is cancelled']);
            if (!empty($d['party_id']) && (int)$inv['party_id'] !== (int)$d['party_id']) throw AppException::validation(['invoice_id' => 'That invoice belongs to another customer']);
            $d['party_id'] = (int)$inv['party_id'];
        } else {
            AccountsController::assertLocation($request, $d['location_id'] ?? null);
        }
        $party = Database::fetch('SELECT id, name, gstin, state_code, credit_days FROM parties WHERE id = ?', [(int)$d['party_id']]);
        if (!$party) throw AppException::validation(['party_id' => 'Choose the customer']);
        $credit = $d['kind'] === 'credit';
        $rate = $d['tax_rate'];
        if ($rate === null) $rate = $inv ? ($inv['tax_rate'] !== null ? (float)$inv['tax_rate'] : ((float)$inv['taxable'] > 0 ? round((float)$inv['tax_amount'] / (float)$inv['taxable'] * 100, 2) : 0.0)) : 0.0;
        $tax = round($d['taxable'] * $rate / 100, 2);
        $total = round($d['taxable'] + $tax, 2);
        if ($inv && $credit) {
            $already = self::creditedAgainstInvoice($inv);
            if ($total + $already > (float)$inv['total'] + 0.004) {
                throw AppException::businessRule('Credit notes on ' . $inv['invoice_no'] . ' cannot be more than the invoice (' . number_format((float)$inv['total'], 2) . '; ' . number_format($already, 2) . ' already credited).');
            }
        }
        $docType = $credit ? 'credit_note' : 'debit_note';
        $no = Sequence::next($credit ? 'credit_note' : 'cust_debit_note');
        $sourceId = self::nextManualSourceId($docType);
        $pos = $inv ? ($inv['place_of_supply'] ?: null) : null;
        if (!$pos) $pos = Gst::placeOfSupply($party['state_code'], $party['gstin']);
        $nid = Database::insert('invoices', [
            'invoice_no' => $no, 'doc_type' => $docType, 'party_id' => (int)$party['id'], 'source_type' => 'manual', 'source_id' => $sourceId,
            'so_id' => $inv['so_id'] ?? null, 'location_id' => $inv['location_id'] ?? ($d['location_id'] ?? null), 'invoice_date' => $d['note_date'],
            'due_date' => $credit ? null : date('Y-m-d', strtotime($d['note_date'] . ' +' . (int)($party['credit_days'] ?? 0) . ' days')),
            'taxable' => $d['taxable'], 'tax_amount' => $tax, 'total' => $total, 'paid' => 0, 'status' => 'unpaid', 'created_by' => (int)$request->user['user_id'],
            'ref_invoice_id' => $inv['id'] ?? null, 'note_reason' => $d['reason'], 'tax_rate' => $rate, 'place_of_supply' => $pos, 'remarks' => $d['remarks'] ?? null,
        ]);
        Audit::log($request, $credit ? 'credit_note_created' : 'debit_note_created', 'invoices', $nid, null, ['note_no' => $no, 'invoice' => $inv['invoice_no'] ?? null, 'total' => $total, 'reason' => $d['reason']]);
        if ($credit && $inv) {
            $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
            $apply = round(min($total, max(0.0, $due)), 2);
            if ($apply > 0) self::settle($request, $nid, (int)$inv['id'], $apply, $d['note_date']);
        }
        return $nid;
    }

    /** A credit note settles (part of) an invoice: the settlement row, then both documents are recomputed. */
    private static function settle(Request $request, int $noteId, int $invoiceId, float $amount, ?string $settlementDate = null): void
    {
        Database::insert('doc_settlements', ['doc_type' => 'invoice', 'doc_id' => $invoiceId, 'source_type' => 'credit_note', 'source_id' => $noteId, 'amount' => $amount,
            'settlement_date' => $settlementDate, 'note' => 'Credit note', 'created_by' => (int)$request->user['user_id']]);
        InvoiceService::refreshPaid('invoice', $invoiceId);
        self::refreshNote($noteId);
    }

    /** A credit note's own used amount = what it has settled on invoices. */
    public static function refreshNote(int $noteId): void
    {
        $used = round((float)Database::value("SELECT COALESCE(SUM(amount),0) FROM doc_settlements WHERE source_type = 'credit_note' AND source_id = ? AND status = 'active'", [$noteId])
            // money or a voucher given back for it
            + (float)Database::value("SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.doc_type = 'invoice' AND a.doc_id = ? AND p.direction = 'out' AND p.status = 'posted'", [$noteId]), 2);
        Database::execute("UPDATE invoices SET paid = ?, status = IF(status = 'cancelled', 'cancelled', IF(? + 0.004 >= total, 'paid', IF(? > 0, 'part_paid', 'unpaid'))) WHERE id = ?", [$used, $used, $used, $noteId]);
    }

    // POST /notes/{id}/apply { allocations: [{ invoice_id, amount }], date? }  (Idempotency-Key required) — use an open credit note on invoices
    public function apply(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('allocations', true, 50, 'invoice');
        $date = $in->date('date', false, 'Date');
        $allocs = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $allocs[] = ['invoice_id' => $li->int('invoice_id', true, 1), 'amount' => $li->money('amount', true)];
            $in->absorb($li, "allocations.$i");
        }
        $in->done();
        Idempotency::run($request, 'notes.apply', function () use ($request, $id, $allocs, $date) {
            $n = Database::fetch("SELECT * FROM invoices WHERE id = ? AND doc_type = 'credit_note' FOR UPDATE", [$id]);
            if (!$n) throw AppException::notFound('Credit note');
            AccountsController::assertLocation($request, $n['location_id']);
            if ($n['status'] === 'cancelled') throw AppException::invalidState('This credit note is cancelled.');
            $left = round((float)$n['total'] - (float)$n['paid'], 2);
            foreach ($allocs as $a) {
                if ($a['amount'] > $left + 0.004) throw AppException::businessRule('This credit note has only ' . number_format(max(0, $left), 2) . ' left to apply.');
                $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [$a['invoice_id']]);
                if (!$inv || !in_array($inv['doc_type'], ['sales', 'debit_note'], true) || (int)$inv['party_id'] !== (int)$n['party_id']) throw AppException::validation(['allocations' => 'An invoice is not this customer\'s']);
                AccountsController::assertLocation($request, $inv['location_id']);
                if ($inv['status'] === 'cancelled') throw AppException::validation(['allocations' => 'A cancelled invoice cannot be settled']);
                $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
                if ($a['amount'] > $due + 0.004) throw AppException::businessRule($inv['invoice_no'] . ' has only ' . number_format($due, 2) . ' due.');
                self::settle($request, $id, (int)$inv['id'], $a['amount'], $date);
                $left = round($left - $a['amount'], 2);
            }
            Audit::log($request, 'credit_note_applied', 'invoices', $id, null, ['allocations' => $allocs]);
            return [['id' => $id, 'open' => $left], 'Credit note applied', 200];
        }, true);
    }

    // POST /notes/{id}/cancel { reason } — only a note made here, and a debit note only while nothing has been paid on it.
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $n = Database::fetch("SELECT * FROM invoices WHERE id = ? AND doc_type IN ('credit_note', 'debit_note') FOR UPDATE", [$id]);
            if (!$n) throw AppException::notFound('Note');
            AccountsController::assertLocation($request, $n['location_id']);
            if ($n['status'] === 'cancelled') throw AppException::invalidState('Already cancelled.');
            if ($n['source_type'] !== 'manual') throw AppException::invalidState('A credit note from a goods return is cancelled by reversing the return.');
            if ($n['doc_type'] === 'debit_note' && (float)$n['paid'] > 0) throw AppException::invalidState('Payments or credits are already allocated to this debit note — void them first.');
            if ($n['doc_type'] === 'credit_note') {
                foreach (Database::fetchAll("SELECT id, doc_id FROM doc_settlements WHERE source_type = 'credit_note' AND source_id = ? AND status = 'active'", [$id]) as $s) {
                    Database::execute("UPDATE doc_settlements SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversed_on = CURDATE() WHERE id = ?", [(int)$request->user['user_id'], $s['id']]);
                    InvoiceService::refreshPaid('invoice', (int)$s['doc_id']);
                }
            }
            Database::execute("UPDATE invoices SET status = 'cancelled', cancel_reason = ?, paid = 0 WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'note_cancelled', 'invoices', $id, null, ['reason' => $reason]);
        });
        Response::success(null, 'Note cancelled');
    }

    /** Configured small-balance write-off limit (D-24). 0 / unconfigured => every positive write-off requires second approval. */
    private static function writeOffLimit(): float
    {
        $raw = Settings::get('write_off_approval_amount');
        if ($raw === null || $raw === '' || !is_numeric($raw)) return 0.0;
        return max(0.0, round((float)$raw, 2));
    }

    // POST /invoices/{id}/write-off { amount, reason, date? }  (Idempotency-Key required)
    public function writeOff(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $reason = $in->str('reason', true, 255, 'Reason');
        $date = $in->date('date', false, 'Date') ?? date('Y-m-d');
        $in->done();
        Idempotency::run($request, 'invoices.write_off', function () use ($request, $id, $amount, $reason, $date) {
            $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [$id]);
            if (!$inv || !in_array($inv['doc_type'], ['sales', 'debit_note'], true)) throw AppException::notFound('Invoice');
            AccountsController::assertLocation($request, $inv['location_id']);
            if ($inv['status'] === 'cancelled') throw AppException::invalidState('This invoice is cancelled.');
            $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
            if ($due <= 0.004) throw AppException::businessRule('Nothing is due on ' . $inv['invoice_no'] . '.');
            if ($amount > $due + 0.004) throw AppException::businessRule('Only ' . number_format($due, 2) . ' is due on ' . $inv['invoice_no'] . ' — a write-off cannot be more.');
            $limit = self::writeOffLimit();
            if ($limit <= 0.0 || $amount > $limit + 0.004) {
                $aid = Approvals::request(
                    $request,
                    'invoice_write_off',
                    'invoice',
                    $id,
                    $amount,
                    mb_substr("Write-off {$inv['invoice_no']}: $reason", 0, 255),
                    ['invoice_id' => $id, 'invoice_no' => $inv['invoice_no'], 'amount' => $amount, 'reason' => $reason, 'settlement_date' => $date],
                    $inv['location_id'] !== null ? (int)$inv['location_id'] : null
                );
                Audit::log($request, 'invoice_write_off_requested', 'invoices', $id, null, ['amount' => $amount, 'reason' => $reason, 'approval_id' => $aid]);
                return [['approval_id' => $aid, 'status' => 'pending_approval', 'due' => $due], 'Write-off sent for approval', 201];
            }
            $sid = Database::insert('doc_settlements', [
                'doc_type' => 'invoice', 'doc_id' => $id, 'source_type' => 'write_off', 'source_id' => null,
                'amount' => $amount, 'settlement_date' => $date, 'note' => $reason, 'created_by' => (int)$request->user['user_id'],
            ]);
            InvoiceService::refreshPaid('invoice', $id);
            Audit::log($request, 'invoice_written_off', 'invoices', $id, null, ['amount' => $amount, 'reason' => $reason, 'settlement' => $sid, 'date' => $date]);
            return [['settlement_id' => $sid, 'due' => round($due - $amount, 2), 'status' => 'active'], 'Written off', 201];
        }, true);
    }

    /** Approvals handler (D-24): second approver approved an invoice write-off. */
    public static function onWriteOffApproved(Request $request, array $row): void
    {
        $payload = is_array($row['payload'] ?? null) ? $row['payload'] : [];
        $invId = (int)($payload['invoice_id'] ?? $row['ref_id']);
        $amount = round((float)($payload['amount'] ?? $row['amount'] ?? 0), 2);
        $reason = (string)($payload['reason'] ?? $row['reason'] ?? 'Approved write-off');
        $setDate = (string)($payload['settlement_date'] ?? date('Y-m-d'));
        $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [$invId]);
        if (!$inv || $inv['status'] === 'cancelled') throw AppException::invalidState('This invoice can no longer be written off.');
        $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
        if ($amount <= 0 || $amount > $due + 0.004) throw AppException::businessRule('Only ' . number_format(max(0, $due), 2) . ' is still due on ' . $inv['invoice_no'] . '.');
        $sid = Database::insert('doc_settlements', [
            'doc_type' => 'invoice', 'doc_id' => $invId, 'source_type' => 'write_off', 'source_id' => null,
            'amount' => $amount, 'settlement_date' => $setDate, 'note' => $reason, 'created_by' => (int)($row['requested_by'] ?? $request->user['user_id']),
        ]);
        InvoiceService::refreshPaid('invoice', $invId);
        Audit::log($request, 'invoice_written_off', 'invoices', $invId, null, ['amount' => $amount, 'reason' => $reason, 'settlement' => $sid, 'approval' => $row['request_no'] ?? null]);
    }

    /** Approvals handler (D-24): write-off request rejected. */
    public static function onWriteOffRejected(Request $request, array $row): void
    {
        Audit::log($request, 'invoice_write_off_rejected', 'invoices', (int)$row['ref_id'], null, ['note' => $row['decision_note'] ?? null, 'approval' => $row['request_no'] ?? null]);
    }

    // POST /settlements/{id}/reverse { reason, date? } — undo a write-off, credit note application, or vendor debit note adjustment
    public function reverseSettlement(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $date = $in->date('date', false, 'Reversal date');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason, $date) {
            $s = Database::fetch('SELECT * FROM doc_settlements WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Settlement');
            if ($s['status'] !== 'active') throw AppException::invalidState('Already reversed.');
            if ($s['source_type'] === 'debit_note') {
                DebitNoteController::reverseAdjustmentRecord($request, $id, $reason, null, $date);
                return;
            }
            if (!in_array($s['source_type'], ['write_off', 'credit_note'], true)) {
                throw AppException::invalidState('Only a write-off, credit note application or supplier debit note adjustment can be reversed here; void the payment for TDS.');
            }
            if ($s['doc_type'] === 'invoice') {
                $inv = Database::fetch('SELECT location_id, invoice_date FROM invoices WHERE id = ? FOR UPDATE', [(int)$s['doc_id']]);
                if ($inv) AccountsController::assertLocation($request, $inv['location_id']);
            }
            $revDate = $date ?? date('Y-m-d');
            if ($date !== null && $s['settlement_date'] && $revDate < $s['settlement_date']) {
                throw AppException::validation(['date' => 'Reversal date cannot be earlier than the settlement date (' . $s['settlement_date'] . ')']);
            }
            Database::execute(
                "UPDATE doc_settlements SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversed_on = ?, note = CONCAT(COALESCE(note, ''), ' — reversed: ', ?) WHERE id = ?",
                [(int)$request->user['user_id'], $revDate, $reason, $id]
            );
            InvoiceService::refreshPaid($s['doc_type'], (int)$s['doc_id']);
            if ($s['source_type'] === 'credit_note' && $s['source_id']) self::refreshNote((int)$s['source_id']);
            Audit::log($request, 'settlement_reversed', 'doc_settlements', $id, ['amount' => $s['amount'], 'type' => $s['source_type']], ['reason' => $reason, 'reversed_on' => $revDate]);
        });
        Response::success(null, 'Reversed');
    }
}
