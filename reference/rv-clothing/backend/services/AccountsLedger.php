<?php
declare(strict_types=1);

/**
 * A party's account (AC-b): one running balance for a customer, a vendor or both.
 *
 * Sign: positive = they owe us, negative = we owe them. Debits (they owe more): sales invoices, customer
 * debit notes, payments we made (a vendor payment, a refund to a customer), vendor debit notes, and
 * dated reversals of credits. Credits (they owe less): credit notes, receipts, supplier bills, vendor
 * debit-note refunds, TDS / write-offs on a document, and dated reversals of debits.
 * A credit or debit note applied to an invoice / bill only allocates the note — the note's own line
 * already moved the balance — so those settlements are not ledger lines.
 *
 * The party's opening balance stands for everything before `opening_as_of`; documents dated earlier are
 * ignored, later ones add to it. Historical statements, ageing and unallocated balances are computed as
 * of the requested end date from dated postings, settlements and reversals.
 */
final class AccountsLedger
{
    /** Open balance of a payment: what was not allocated to a document and not refunded. */
    public const UNALLOCATED_SQL = "p.amount - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0)
                                   - COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'), 0)";

    /**
     * The ledger entries of a party as a UNION. Columns:
     * d (date), ts, kind, doc_type, doc_id, doc_no, dr, cr, narration.
     */
    private static function entries(int $partyId, ?string $asOf = null): array
    {
        $asOf ??= date('Y-m-d');
        $qAsOf = Database::getInstance()->quote($asOf);
        $fromAsOf = "AND (pt.opening_as_of IS NULL OR $qAsOf < pt.opening_as_of OR %s >= pt.opening_as_of)";
        $sql = [];
        $params = [];
        $add = function (string $s) use (&$sql, &$params, $partyId) { $sql[] = $s; $params[] = $partyId; };
        $add("SELECT i.invoice_date AS d, i.created_at AS ts, CASE i.doc_type WHEN 'sales' THEN 'Sales invoice' WHEN 'debit_note' THEN 'Debit note' ELSE 'Credit note' END AS kind,
                     'invoice' AS doc_type, i.id AS doc_id, i.invoice_no AS doc_no, IF(i.doc_type = 'credit_note', 0, i.total) AS dr, IF(i.doc_type = 'credit_note', i.total, 0) AS cr,
                     COALESCE(i.remarks, '') AS narration
                FROM invoices i JOIN parties pt ON pt.id = i.party_id WHERE i.party_id = ? AND i.status <> 'cancelled' " . sprintf($fromAsOf, 'i.invoice_date'));
        $add("SELECT b.bill_date, b.created_at, IF(b.bill_type = 'job_work', 'Job-work bill', 'Supplier bill'), 'supplier_bill', b.id, b.bill_no, 0, b.total, ''
                FROM supplier_bills b JOIN parties pt ON pt.id = b.supplier_id WHERE b.supplier_id = ? AND b.status <> 'cancelled' " . sprintf($fromAsOf, 'b.bill_date'));
        $add("SELECT d.dn_date, d.created_at, 'Supplier debit note', 'debit_note', d.id, d.dn_no, d.total, 0, COALESCE(d.reason, '')
                FROM debit_notes d JOIN parties pt ON pt.id = d.supplier_id WHERE d.supplier_id = ? AND d.status <> 'cancelled' " . sprintf($fromAsOf, 'd.dn_date'));
        // Vendor debit-note refunds reduce the vendor's debit-note balance (credit); dated reversals restore it (debit).
        $add("SELECT r.refund_date, r.created_at, 'Supplier debit note refund', 'debit_note_refund', d.id, d.dn_no, 0, r.amount,
                     CONCAT_WS(' · ', 'Refund', UPPER(r.method), NULLIF(r.reference, ''))
                FROM debit_note_refunds r JOIN debit_notes d ON d.id = r.debit_note_id JOIN parties pt ON pt.id = d.supplier_id
               WHERE d.supplier_id = ? AND d.status <> 'cancelled'
                 AND (r.status = 'active' OR (r.status = 'reversed' AND COALESCE(r.reversed_on, DATE(r.reversed_at)) IS NOT NULL)) " . sprintf($fromAsOf, 'r.refund_date'));
        $add("SELECT COALESCE(r.reversed_on, DATE(r.reversed_at)), COALESCE(r.reversed_at, TIMESTAMP(r.reversed_on, TIME(r.created_at))),
                     'Supplier debit note refund reversed', 'debit_note_refund', d.id, d.dn_no, r.amount, 0,
                     CONCAT_WS(' · ', 'Refund reversed', NULLIF(r.reverse_reason, ''), NULLIF(r.reference, ''))
                FROM debit_note_refunds r JOIN debit_notes d ON d.id = r.debit_note_id JOIN parties pt ON pt.id = d.supplier_id
               WHERE d.supplier_id = ? AND d.status <> 'cancelled'
                 AND r.status = 'reversed' AND COALESCE(r.reversed_on, DATE(r.reversed_at)) IS NOT NULL " . sprintf($fromAsOf, 'COALESCE(r.reversed_on, DATE(r.reversed_at))'));
        $add("SELECT p.payment_date, p.created_at, CASE WHEN p.refund_of_id IS NOT NULL THEN 'Refund' WHEN p.direction = 'in' THEN 'Receipt' ELSE 'Payment' END, 'payment', p.id, p.payment_no,
                     IF(p.direction = 'out', p.amount + p.tds_amount, 0), IF(p.direction = 'in', p.amount, 0),
                     CONCAT_WS(' · ', UPPER(p.method), NULLIF(p.reference, ''))
                FROM payments p JOIN parties pt ON pt.id = p.party_id WHERE p.party_id = ? AND p.status = 'posted' " . sprintf($fromAsOf, 'p.payment_date'));
        // TDS deducted at payment is part of the payment's debit above (cash + TDS settle the bill).
        // Write-offs, round-offs and vouchers — plus their dated reversals so historical statements reconcile.
        $setDate = 'COALESCE(s.settlement_date, DATE(s.created_at))';
        $revDate = 'COALESCE(s.reversed_on, DATE(s.reversed_at))';
        $add("SELECT $setDate, s.created_at, CASE s.source_type WHEN 'write_off' THEN 'Write-off' WHEN 'round_off' THEN 'Round-off' ELSE 'Voucher' END, 'settlement', s.id, CONCAT('SET-', s.id), 0, s.amount, COALESCE(s.note, '')
                FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id JOIN parties pt ON pt.id = i.party_id
               WHERE s.doc_type = 'invoice' AND i.party_id = ? AND i.status <> 'cancelled'
                 AND (s.status = 'active' OR (s.status = 'reversed' AND $revDate IS NOT NULL))
                 AND s.source_type IN ('write_off', 'round_off', 'voucher') " . sprintf($fromAsOf, $setDate));
        $add("SELECT $revDate, COALESCE(s.reversed_at, s.created_at), CASE s.source_type WHEN 'write_off' THEN 'Write-off reversed' WHEN 'round_off' THEN 'Round-off reversed' ELSE 'Voucher reversed' END, 'settlement', s.id, CONCAT('SET-', s.id), s.amount, 0, COALESCE(s.note, '')
                FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id JOIN parties pt ON pt.id = i.party_id
               WHERE s.doc_type = 'invoice' AND i.party_id = ? AND i.status <> 'cancelled'
                 AND s.status = 'reversed' AND $revDate IS NOT NULL
                 AND s.source_type IN ('write_off', 'round_off', 'voucher') " . sprintf($fromAsOf, $revDate));
        $add("SELECT $setDate, s.created_at, CASE s.source_type WHEN 'write_off' THEN 'Write-off' WHEN 'round_off' THEN 'Round-off' ELSE 'Voucher' END, 'settlement', s.id, CONCAT('SET-', s.id), s.amount, 0, COALESCE(s.note, '')
                FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id JOIN parties pt ON pt.id = b.supplier_id
               WHERE s.doc_type = 'supplier_bill' AND b.supplier_id = ? AND b.status <> 'cancelled'
                 AND (s.status = 'active' OR (s.status = 'reversed' AND $revDate IS NOT NULL))
                 AND s.source_type IN ('write_off', 'round_off', 'voucher') " . sprintf($fromAsOf, $setDate));
        $add("SELECT $revDate, COALESCE(s.reversed_at, s.created_at), CASE s.source_type WHEN 'write_off' THEN 'Write-off reversed' WHEN 'round_off' THEN 'Round-off reversed' ELSE 'Voucher reversed' END, 'settlement', s.id, CONCAT('SET-', s.id), 0, s.amount, COALESCE(s.note, '')
                FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id JOIN parties pt ON pt.id = b.supplier_id
               WHERE s.doc_type = 'supplier_bill' AND b.supplier_id = ? AND b.status <> 'cancelled'
                 AND s.status = 'reversed' AND $revDate IS NOT NULL
                 AND s.source_type IN ('write_off', 'round_off', 'voucher') " . sprintf($fromAsOf, $revDate));
        return Database::fetchAll(implode(' UNION ALL ', $sql) . ' ORDER BY d, ts, doc_id', $params);
    }

    /** The party row with its opening balance, or a 404. */
    public static function party(int $id): array
    {
        $p = Database::fetch('SELECT id, code, name, is_supplier, is_customer, is_school, is_institution, is_job_worker, mobile, email, gstin, address, city, pin, credit_days, credit_limit,
                                     opening_balance, opening_as_of, state_code, msme_type, tds_section, tds_rate, version FROM parties WHERE id = ?', [$id]);
        if (!$p) throw AppException::notFound('Party');
        return Cast::row($p, ['credit_limit', 'opening_balance', 'tds_rate'], ['is_supplier', 'is_customer', 'is_school', 'is_institution', 'is_job_worker'], ['id', 'version']);
    }

    /**
     * The statement for a period.
     * @return array<string, mixed>
     */
    public static function statement(int $partyId, string $from, string $to): array
    {
        $party = self::party($partyId);
        // Only apply opening balance once its effective date has arrived on or before the statement end.
        $openingEffective = $party['opening_as_of'] === null || $party['opening_as_of'] <= $to;
        $opening = $openingEffective ? (float)$party['opening_balance'] : 0.0;
        $lines = [];
        $dr = $cr = 0.0;
        foreach (self::entries($partyId, $to) as $e) {
            $net = round((float)$e['dr'] - (float)$e['cr'], 2);
            if ($e['d'] < $from) {
                $opening += $net;
                continue;
            }
            if ($e['d'] > $to) continue;
            $lines[] = ['date' => $e['d'], 'kind' => $e['kind'], 'doc_type' => $e['doc_type'], 'doc_id' => (int)$e['doc_id'], 'doc_no' => $e['doc_no'], 'narration' => $e['narration'],
                        'debit' => (float)$e['dr'], 'credit' => (float)$e['cr']];
        }
        $opening = round($opening, 2);
        $running = $opening;
        foreach ($lines as &$l) {
            $running = round($running + $l['debit'] - $l['credit'], 2);
            $l['balance'] = $running;
            $dr += $l['debit'];
            $cr += $l['credit'];
        }
        unset($l);
        return [
            'party' => $party, 'from' => $from, 'to' => $to, 'opening' => $opening, 'opening_as_of' => $party['opening_as_of'],
            'lines' => $lines, 'total_debit' => round($dr, 2), 'total_credit' => round($cr, 2), 'closing' => $running,
            'ageing' => self::ageing($partyId, $to), 'unallocated' => self::unallocated($partyId, $to),
            'business' => ['name' => Settings::get('business_legal_name') ?: Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin')],
        ];
    }

    /**
     * Open documents by days past due as on a date: computed from dated payment allocations,
     * dated settlements and dated reversals as of $asOf (never today's live paid/status).
     * Buckets 0–30 (includes not yet due), 31–60, 61–90, over 90.
     */
    public static function ageing(int $partyId, string $asOf): array
    {
        $buckets = fn() => ['b0_30' => 0.0, 'b31_60' => 0.0, 'b61_90' => 0.0, 'b90_plus' => 0.0, 'total' => 0.0, 'not_due' => 0.0];
        $out = ['receivable' => $buckets(), 'payable' => $buckets(), 'items' => []];
        $put = function (string $side, string $docNo, string $docType, int $id, ?string $due, string $date, float $open, string $kind) use (&$out, $asOf) {
            $days = max(0, (int)floor((strtotime($asOf) - strtotime($due ?: $date)) / 86400));
            $k = $days <= 30 ? 'b0_30' : ($days <= 60 ? 'b31_60' : ($days <= 90 ? 'b61_90' : 'b90_plus'));
            $out[$side][$k] = round($out[$side][$k] + $open, 2);
            $out[$side]['total'] = round($out[$side]['total'] + $open, 2);
            if (($due ?: $date) >= $asOf) $out[$side]['not_due'] = round($out[$side]['not_due'] + $open, 2);
            $out['items'][] = ['side' => $side, 'kind' => $kind, 'doc_type' => $docType, 'doc_id' => $id, 'doc_no' => $docNo, 'date' => $date, 'due_date' => $due ?: $date, 'open' => $open, 'days_overdue' => $days];
        };

        $invRows = Database::fetchAll(
            "SELECT i.id, i.invoice_no, i.doc_type, i.invoice_date, i.due_date, i.total,
                    COALESCE((
                        SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                         WHERE a.doc_type = 'invoice' AND a.doc_id = i.id AND p.status = 'posted'
                           AND GREATEST(p.payment_date, i.invoice_date) <= ?
                    ), 0)
                  + COALESCE((
                        SELECT SUM(s.amount) FROM doc_settlements s
                          LEFT JOIN invoices cn ON s.source_type = 'credit_note' AND cn.id = s.source_id
                         WHERE s.doc_type = 'invoice' AND s.doc_id = i.id
                           AND COALESCE(s.settlement_date, IF(s.source_type = 'credit_note', GREATEST(COALESCE(cn.invoice_date, i.invoice_date), i.invoice_date), DATE(s.created_at))) <= ?
                           AND (s.status = 'active' OR (s.status = 'reversed' AND COALESCE(s.reversed_on, DATE(s.reversed_at)) > ?))
                    ), 0) AS paid_as_of
               FROM invoices i
               JOIN parties pt ON pt.id = i.party_id
              WHERE i.party_id = ? AND i.doc_type IN ('sales', 'debit_note') AND i.status <> 'cancelled'
                AND i.invoice_date <= ?
                AND (pt.opening_as_of IS NULL OR ? < pt.opening_as_of OR i.invoice_date >= pt.opening_as_of)
              ORDER BY i.invoice_date, i.id",
            [$asOf, $asOf, $asOf, $partyId, $asOf, $asOf]
        );
        foreach ($invRows as $r) {
            $open = round((float)$r['total'] - (float)$r['paid_as_of'], 2);
            if ($open <= 0.004) continue;
            $put('receivable', $r['invoice_no'], 'invoice', (int)$r['id'], $r['due_date'], $r['invoice_date'], $open, $r['doc_type'] === 'sales' ? 'Sales invoice' : 'Debit note');
        }

        $billRows = Database::fetchAll(
            "SELECT b.id, b.bill_no, b.bill_date, b.due_date, b.total,
                    COALESCE((
                        SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                         WHERE a.doc_type = 'supplier_bill' AND a.doc_id = b.id AND p.status = 'posted'
                           AND GREATEST(p.payment_date, b.bill_date) <= ?
                    ), 0)
                  + COALESCE((
                        SELECT SUM(s.amount) FROM doc_settlements s
                          LEFT JOIN payments pp ON s.source_type = 'tds' AND pp.id = s.source_id
                          LEFT JOIN debit_notes dn ON s.source_type = 'debit_note' AND dn.id = s.source_id
                         WHERE s.doc_type = 'supplier_bill' AND s.doc_id = b.id
                           AND COALESCE(s.settlement_date, IF(s.source_type = 'tds', GREATEST(COALESCE(pp.payment_date, b.bill_date), b.bill_date), IF(s.source_type = 'debit_note', GREATEST(COALESCE(dn.dn_date, b.bill_date), b.bill_date), DATE(s.created_at)))) <= ?
                           AND (s.status = 'active' OR (s.status = 'reversed' AND COALESCE(s.reversed_on, DATE(s.reversed_at)) > ?))
                    ), 0) AS paid_as_of
               FROM supplier_bills b
               JOIN parties pt ON pt.id = b.supplier_id
              WHERE b.supplier_id = ? AND b.status <> 'cancelled'
                AND b.bill_date <= ?
                AND (pt.opening_as_of IS NULL OR ? < pt.opening_as_of OR b.bill_date >= pt.opening_as_of)
              ORDER BY b.bill_date, b.id",
            [$asOf, $asOf, $asOf, $partyId, $asOf, $asOf]
        );
        foreach ($billRows as $r) {
            $open = round((float)$r['total'] - (float)$r['paid_as_of'], 2);
            if ($open <= 0.004) continue;
            $put('payable', $r['bill_no'], 'supplier_bill', (int)$r['id'], $r['due_date'], $r['bill_date'], $open, 'Supplier bill');
        }
        return $out;
    }

    /**
     * Money and notes not yet matched to a document as of $asOf: receipts / payments on account,
     * open credit notes, and unadjusted vendor debit notes.
     * @return array{receipts:float, payments:float, credit_notes:float, debit_notes:float, items:array}
     */
    public static function unallocated(int $partyId, ?string $asOf = null): array
    {
        $asOf ??= date('Y-m-d');
        $items = [];
        $rec = $pay = $cn = $dn = 0.0;

        $payRows = Database::fetchAll(
            "SELECT p.id, p.payment_no, p.payment_date, p.direction, p.method, p.amount,
                    COALESCE((
                        SELECT SUM(a.amount) FROM payment_allocations a
                          LEFT JOIN invoices ti ON a.doc_type = 'invoice' AND ti.id = a.doc_id
                          LEFT JOIN supplier_bills tb ON a.doc_type = 'supplier_bill' AND tb.id = a.doc_id
                         WHERE a.payment_id = p.id
                           AND GREATEST(p.payment_date, COALESCE(ti.invoice_date, tb.bill_date, p.payment_date)) <= ?
                    ), 0) AS alloc_as_of,
                    COALESCE((
                        SELECT SUM(r.amount) FROM payments r
                         WHERE r.refund_of_id = p.id AND r.status = 'posted' AND r.payment_date <= ?
                    ), 0) AS refunded_as_of
               FROM payments p
               JOIN parties pt ON pt.id = p.party_id
              WHERE p.party_id = ? AND p.status = 'posted' AND p.refund_of_id IS NULL AND p.method <> 'advance'
                AND p.payment_date <= ?
                AND (pt.opening_as_of IS NULL OR ? < pt.opening_as_of OR p.payment_date >= pt.opening_as_of)
              ORDER BY p.payment_date, p.id",
            [$asOf, $asOf, $partyId, $asOf, $asOf]
        );
        foreach ($payRows as $r) {
            $open = round((float)$r['amount'] - (float)$r['alloc_as_of'] - (float)$r['refunded_as_of'], 2);
            if ($open <= 0.004) continue;
            if ($r['direction'] === 'in') $rec += $open; else $pay += $open;
            $items[] = ['kind' => $r['direction'] === 'in' ? 'Receipt on account' : 'Payment on account', 'doc_type' => 'payment', 'doc_id' => (int)$r['id'], 'doc_no' => $r['payment_no'], 'date' => $r['payment_date'], 'amount' => (float)$r['amount'], 'open' => $open];
        }

        $cnRows = Database::fetchAll(
            "SELECT i.id, i.invoice_no, i.invoice_date, i.total,
                    COALESCE((
                        SELECT SUM(s.amount) FROM doc_settlements s
                          JOIN invoices t ON t.id = s.doc_id
                         WHERE s.doc_type = 'invoice' AND s.source_type = 'credit_note' AND s.source_id = i.id
                           AND COALESCE(s.settlement_date, GREATEST(i.invoice_date, t.invoice_date)) <= ?
                           AND (s.status = 'active' OR (s.status = 'reversed' AND COALESCE(s.reversed_on, DATE(s.reversed_at)) > ?))
                    ), 0) AS applied_as_of
               FROM invoices i
               JOIN parties pt ON pt.id = i.party_id
              WHERE i.party_id = ? AND i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                AND i.invoice_date <= ?
                AND (pt.opening_as_of IS NULL OR ? < pt.opening_as_of OR i.invoice_date >= pt.opening_as_of)
              ORDER BY i.invoice_date, i.id",
            [$asOf, $asOf, $partyId, $asOf, $asOf]
        );
        foreach ($cnRows as $r) {
            $open = round((float)$r['total'] - (float)$r['applied_as_of'], 2);
            if ($open <= 0.004) continue;
            $cn += $open;
            $items[] = ['kind' => 'Credit note not yet applied', 'doc_type' => 'invoice', 'doc_id' => (int)$r['id'], 'doc_no' => $r['invoice_no'], 'date' => $r['invoice_date'], 'amount' => (float)$r['total'], 'open' => $open];
        }

        $dnRows = Database::fetchAll(
            "SELECT d.id, d.dn_no, d.dn_date, d.total,
                    COALESCE((
                        SELECT SUM(s.amount) FROM doc_settlements s
                          JOIN supplier_bills b ON b.id = s.doc_id
                         WHERE s.doc_type = 'supplier_bill' AND s.source_type = 'debit_note' AND s.source_id = d.id
                           AND COALESCE(s.settlement_date, GREATEST(d.dn_date, b.bill_date)) <= ?
                           AND (s.status = 'active' OR (s.status = 'reversed' AND COALESCE(s.reversed_on, DATE(s.reversed_at)) > ?))
                    ), 0)
                  + COALESCE((
                        SELECT SUM(rf.amount) FROM debit_note_refunds rf
                         WHERE rf.debit_note_id = d.id AND rf.refund_date <= ?
                           AND (rf.status = 'active' OR (rf.status = 'reversed' AND COALESCE(rf.reversed_on, DATE(rf.reversed_at)) > ?))
                    ), 0) AS used_as_of
               FROM debit_notes d
               JOIN parties pt ON pt.id = d.supplier_id
              WHERE d.supplier_id = ? AND d.status <> 'cancelled'
                AND d.dn_date <= ?
                AND (pt.opening_as_of IS NULL OR ? < pt.opening_as_of OR d.dn_date >= pt.opening_as_of)
              ORDER BY d.dn_date, d.id",
            [$asOf, $asOf, $asOf, $asOf, $partyId, $asOf, $asOf]
        );
        foreach ($dnRows as $r) {
            $open = round((float)$r['total'] - (float)$r['used_as_of'], 2);
            if ($open <= 0.004) continue;
            $dn += $open;
            $items[] = ['kind' => 'Supplier debit note not yet adjusted', 'doc_type' => 'debit_note', 'doc_id' => (int)$r['id'], 'doc_no' => $r['dn_no'], 'date' => $r['dn_date'], 'amount' => (float)$r['total'], 'open' => $open];
        }

        return ['receipts' => round($rec, 2), 'payments' => round($pay, 2), 'credit_notes' => round($cn, 2), 'debit_notes' => round($dn, 2), 'items' => $items];
    }

    /**
     * Ledger balance (+ they owe us) of every party with activity, as on a date, optionally for one party.
     * @return array<int, float>
     */
    public static function balances(?string $asOf = null, ?int $onlyParty = null): array
    {
        $asOf ??= date('Y-m-d');
        $filter = fn(string $col) => $onlyParty ? " AND $col = " . (int)$onlyParty : '';
        $qAsOf = Database::getInstance()->quote($asOf);
        $fromAsOf = fn(string $date) => "AND (pt.opening_as_of IS NULL OR $qAsOf < pt.opening_as_of OR $date >= pt.opening_as_of) AND $date <= $qAsOf";
        $setDate = 'COALESCE(s.settlement_date, DATE(s.created_at))';
        $revDate = 'COALESCE(s.reversed_on, DATE(s.reversed_at))';
        $refRevDate = 'COALESCE(r.reversed_on, DATE(r.reversed_at))';
        $sql = [
            "SELECT i.party_id AS pid, IF(i.doc_type = 'credit_note', -i.total, i.total) AS amt FROM invoices i JOIN parties pt ON pt.id = i.party_id WHERE i.status <> 'cancelled' AND i.party_id IS NOT NULL " . $fromAsOf('i.invoice_date') . $filter('i.party_id'),
            "SELECT b.supplier_id, -b.total FROM supplier_bills b JOIN parties pt ON pt.id = b.supplier_id WHERE b.status <> 'cancelled' " . $fromAsOf('b.bill_date') . $filter('b.supplier_id'),
            "SELECT d.supplier_id, d.total FROM debit_notes d JOIN parties pt ON pt.id = d.supplier_id WHERE d.status <> 'cancelled' " . $fromAsOf('d.dn_date') . $filter('d.supplier_id'),
            "SELECT d.supplier_id, -r.amount FROM debit_note_refunds r JOIN debit_notes d ON d.id = r.debit_note_id JOIN parties pt ON pt.id = d.supplier_id WHERE d.status <> 'cancelled' AND (r.status = 'active' OR (r.status = 'reversed' AND $refRevDate IS NOT NULL)) " . $fromAsOf('r.refund_date') . $filter('d.supplier_id'),
            "SELECT d.supplier_id, r.amount FROM debit_note_refunds r JOIN debit_notes d ON d.id = r.debit_note_id JOIN parties pt ON pt.id = d.supplier_id WHERE d.status <> 'cancelled' AND r.status = 'reversed' AND $refRevDate IS NOT NULL " . $fromAsOf($refRevDate) . $filter('d.supplier_id'),
            "SELECT p.party_id, IF(p.direction = 'out', p.amount + p.tds_amount, -p.amount) FROM payments p JOIN parties pt ON pt.id = p.party_id WHERE p.status = 'posted' " . $fromAsOf('p.payment_date') . $filter('p.party_id'),
            "SELECT i.party_id, -s.amount FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id JOIN parties pt ON pt.id = i.party_id WHERE s.doc_type = 'invoice' AND i.status <> 'cancelled' AND (s.status = 'active' OR (s.status = 'reversed' AND $revDate IS NOT NULL)) AND s.source_type IN ('write_off', 'round_off', 'voucher') AND i.party_id IS NOT NULL " . $fromAsOf($setDate) . $filter('i.party_id'),
            "SELECT i.party_id, s.amount FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id JOIN parties pt ON pt.id = i.party_id WHERE s.doc_type = 'invoice' AND i.status <> 'cancelled' AND s.status = 'reversed' AND $revDate IS NOT NULL AND s.source_type IN ('write_off', 'round_off', 'voucher') AND i.party_id IS NOT NULL " . $fromAsOf($revDate) . $filter('i.party_id'),
            "SELECT b.supplier_id, s.amount FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id JOIN parties pt ON pt.id = b.supplier_id WHERE s.doc_type = 'supplier_bill' AND b.status <> 'cancelled' AND (s.status = 'active' OR (s.status = 'reversed' AND $revDate IS NOT NULL)) AND s.source_type IN ('write_off', 'round_off', 'voucher') " . $fromAsOf($setDate) . $filter('b.supplier_id'),
            "SELECT b.supplier_id, -s.amount FROM doc_settlements s JOIN supplier_bills b ON b.id = s.doc_id JOIN parties pt ON pt.id = b.supplier_id WHERE s.doc_type = 'supplier_bill' AND b.status <> 'cancelled' AND s.status = 'reversed' AND $revDate IS NOT NULL AND s.source_type IN ('write_off', 'round_off', 'voucher') " . $fromAsOf($revDate) . $filter('b.supplier_id'),
        ];
        $rows = Database::fetchAll('SELECT pid, ROUND(SUM(amt), 2) AS bal FROM (' . implode(' UNION ALL ', $sql) . ') x GROUP BY pid');
        $out = [];
        foreach ($rows as $r) $out[(int)$r['pid']] = (float)$r['bal'];
        $open = Database::fetchAll('SELECT id, opening_balance FROM parties WHERE opening_balance <> 0' . ($onlyParty ? ' AND id = ' . (int)$onlyParty : '') . ' AND (opening_as_of IS NULL OR opening_as_of <= ?)', [$asOf]);
        foreach ($open as $r) $out[(int)$r['id']] = round(($out[(int)$r['id']] ?? 0) + (float)$r['opening_balance'], 2);
        return $out;
    }
}
