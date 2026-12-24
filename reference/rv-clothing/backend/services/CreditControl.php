<?php
declare(strict_types=1);

/**
 * Customer credit limit control (docs/ERP-GAP-ANALYSIS.md SL-b).
 *
 *   exposure = open invoice dues
 *            + the party's opening balance when it is a receivable
 *            - receipts not yet allocated to an invoice
 *            - credit notes not yet used
 *            + value of confirmed orders not yet invoiced
 *   overdue  = open invoices past their due date (invoice date + the party's credit days)
 *
 * A party with no limit (NULL or 0) is never checked. What happens when the check finds a problem
 * follows the credit_check_mode setting: off → nothing, warn → the screen shows the reasons, block →
 * the order goes to status `credit_hold` and a `credit_override` approval is asked; the approver (another
 * person with sales.credit_override) releases it. A rejection leaves the order on hold with the note.
 */
final class CreditControl
{
    public const OPEN_ORDER_STATUSES = "('confirmed','to_produce','ready','part_dispatched')";

    public static function mode(): string
    {
        $m = (string)Settings::get('credit_check_mode', 'warn');
        return in_array($m, ['off', 'warn', 'block'], true) ? $m : 'warn';
    }

    // ── The figures, as SQL, so the list, the 360 and the check agree ──────────────────────────

    /** Open sales invoices and customer debit notes of the party (total − paid) — the receivables the statement ages. */
    public static function duesSql(string $p = 'p'): string
    {
        return "(SELECT COALESCE(SUM(i.total - i.paid),0) FROM invoices i WHERE i.party_id = $p.id AND i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid'))";
    }

    /** The part of the dues past the due date. */
    public static function overdueSql(string $p = 'p'): string
    {
        return "(SELECT COALESCE(SUM(i.total - i.paid),0) FROM invoices i WHERE i.party_id = $p.id AND i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid')
                  AND COALESCE(i.due_date, DATE_ADD(i.invoice_date, INTERVAL COALESCE($p.credit_days, 0) DAY)) < CURDATE())";
    }

    /** Days the oldest open invoice is past due (0 when none is). */
    public static function overdueDaysSql(string $p = 'p'): string
    {
        return "(SELECT COALESCE(MAX(DATEDIFF(CURDATE(), COALESCE(i.due_date, DATE_ADD(i.invoice_date, INTERVAL COALESCE($p.credit_days, 0) DAY)))),0) FROM invoices i
                  WHERE i.party_id = $p.id AND i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid')
                  AND COALESCE(i.due_date, DATE_ADD(i.invoice_date, INTERVAL COALESCE($p.credit_days, 0) DAY)) < CURDATE())";
    }

    /** Money received from the party and not yet put against an invoice. */
    public static function unallocatedSql(string $p = 'p'): string
    {
        $open = str_replace('p.', 'pay.', AccountsLedger::UNALLOCATED_SQL);
        return "(SELECT COALESCE(SUM(GREATEST(($open),0)),0) FROM payments pay
                   WHERE pay.party_id = $p.id AND pay.direction = 'in' AND pay.status = 'posted' AND pay.refund_of_id IS NULL AND pay.method <> 'advance')";
    }

    /**
     * Credit notes of the party not yet set against an invoice or refunded. A note's `paid` is what it has
     * been used for (NoteController::refreshNote keeps it equal to its active settlements), so the unused
     * part is simply total − paid.
     */
    public static function creditNotesSql(string $p = 'p'): string
    {
        return "(SELECT COALESCE(SUM(GREATEST(cn.total - cn.paid, 0)),0)
                   FROM invoices cn WHERE cn.party_id = $p.id AND cn.doc_type = 'credit_note' AND cn.status <> 'cancelled')";
    }

    /** Orders confirmed and not yet invoiced: the value still to ship. */
    public static function openOrdersSql(string $p = 'p', ?int $excludeSoId = null): string
    {
        $ex = $excludeSoId ? ' AND so.id <> ' . (int)$excludeSoId : '';
        return "(SELECT COALESCE(SUM(l.amount * GREATEST(l.qty - l.dispatched_qty, 0) / NULLIF(l.qty, 0) * COALESCE(so.total / NULLIF(so.subtotal + so.tax_amount, 0), 1)),0)
                   FROM sales_orders so JOIN sales_order_lines l ON l.so_id = so.id
                  WHERE so.party_id = $p.id AND so.status IN " . self::OPEN_ORDER_STATUSES . "$ex)";
    }

    /** What the party owes now: dues + opening receivable − unused receipts − unused credit notes. Never below 0 in the list. */
    public static function outstandingSql(string $p = 'p'): string
    {
        return '(' . self::duesSql($p) . " + GREATEST($p.opening_balance, 0) - " . self::unallocatedSql($p) . ' - ' . self::creditNotesSql($p) . ')';
    }

    public static function exposureSql(string $p = 'p', ?int $excludeSoId = null): string
    {
        return '(' . self::outstandingSql($p) . ' + ' . self::openOrdersSql($p, $excludeSoId) . ')';
    }

    /** The value of what is still to be shipped on one order (its lines less what left, after the order discount). */
    public static function orderOpenValue(int $soId): float
    {
        return round((float)Database::value(
            'SELECT COALESCE(SUM(l.amount * GREATEST(l.qty - l.dispatched_qty, 0) / NULLIF(l.qty, 0) * COALESCE(so.total / NULLIF(so.subtotal + so.tax_amount, 0), 1)),0)
               FROM sales_orders so JOIN sales_order_lines l ON l.so_id = so.id WHERE so.id = ?', [$soId]), 2);
    }

    /** The financial year's first day (fy_start_month, April by default). */
    public static function fyStart(?string $today = null): string
    {
        $month = max(1, min(12, (int)Settings::num('fy_start_month', 4)));
        $t = $today ? strtotime($today) : time();
        $year = (int)date('Y', $t);
        if ((int)date('n', $t) < $month) $year--;
        return sprintf('%04d-%02d-01', $year, $month);
    }

    // ── The check ──────────────────────────────────────────────────────────────────────────────

    /** The figures for one party. */
    public static function position(int $partyId, ?int $excludeSoId = null): array
    {
        $r = Database::fetch(
            'SELECT p.credit_limit, p.credit_days, ' . self::duesSql() . ' AS dues, GREATEST(p.opening_balance, 0) AS opening, ' . self::unallocatedSql() . ' AS unallocated, '
            . self::creditNotesSql() . ' AS credit_notes, ' . self::openOrdersSql('p', $excludeSoId) . ' AS open_orders, ' . self::overdueSql() . ' AS overdue, '
            . self::overdueDaysSql() . ' AS overdue_days FROM parties p WHERE p.id = ?', [$partyId]
        );
        if (!$r) throw AppException::notFound('Customer');
        $r = Cast::row($r, ['credit_limit', 'dues', 'opening', 'unallocated', 'credit_notes', 'open_orders', 'overdue'], [], ['credit_days', 'overdue_days']);
        $r['outstanding'] = round(max(0.0, $r['dues'] + $r['opening'] - $r['unallocated'] - $r['credit_notes']), 2);
        $r['exposure'] = round(max(0.0, $r['dues'] + $r['opening'] - $r['unallocated'] - $r['credit_notes'] + $r['open_orders']), 2);
        return $r;
    }

    /**
     * Would adding $extra of new business take the party past its limit or while it has overdue invoices?
     * $excludeSoId leaves one order out of the open orders (the order being checked is passed as $extra).
     * @return array{level:string, mode:string, reasons:string[], limit:?float, exposure:float, after:float, available:?float, overdue:float, overdue_days:int}
     */
    public static function check(int $partyId, float $extra = 0.0, ?int $excludeSoId = null): array
    {
        $mode = self::mode();
        $pos = self::position($partyId, $excludeSoId);
        $limit = $pos['credit_limit'];
        $beforeCredits = $pos['dues'] + $pos['opening'] + $pos['open_orders'];
        $after = round(max(0.0, $beforeCredits + max(0.0, $extra) - $pos['unallocated'] - $pos['credit_notes']), 2);
        $out = [
            'level' => 'ok', 'mode' => $mode, 'reasons' => [], 'limit' => $limit && $limit > 0 ? $limit : null, 'exposure' => $pos['exposure'], 'after' => $after,
            'available' => $limit && $limit > 0 ? round($limit - $pos['exposure'], 2) : null, 'overdue' => round($pos['overdue'], 2), 'overdue_days' => $pos['overdue_days'],
        ];
        if ($mode === 'off' || !$limit || $limit <= 0) return $out;
        if ($after > $limit + 0.004) {
            $out['reasons'][] = 'Credit limit ' . self::inr($limit) . '. Outstanding and open orders ' . self::inr($beforeCredits)
                . ($extra > 0 ? ' plus this order ' . self::inr($extra) : '')
                . ($pos['unallocated'] > 0 ? ' minus unused receipts ' . self::inr($pos['unallocated']) : '')
                . ($pos['credit_notes'] > 0 ? ' minus unused credit notes ' . self::inr($pos['credit_notes']) : '')
                . ' = ' . self::inr($after) . ', which is ' . self::inr($after - $limit) . ' over.';
        }
        if ($pos['overdue'] > 0.004) {
            $out['reasons'][] = self::inr($pos['overdue']) . ' is overdue' . ($pos['overdue_days'] > 0 ? ' (the oldest by ' . $pos['overdue_days'] . ' day' . ($pos['overdue_days'] === 1 ? '' : 's') . ')' : '') . '.';
        }
        if ($out['reasons']) $out['level'] = $mode === 'block' ? 'block' : 'warn';
        return $out;
    }

    /**
     * Apply the check to an order at confirm / dispatch / amendment.
     * Returns ['hold' => bool, 'warning' => ?string, 'check' => array, 'approval_id' => ?int]. On a hold the order is
     * set to `credit_hold` and the override approval is asked — all inside the caller's transaction.
     * An order already released by an approval (credit_overridden) is not blocked again for the same business.
     */
    public static function gate(Request $request, int $soId, string $context, ?float $extra = null): array
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        $extra ??= self::orderOpenValue($soId);
        $check = self::check((int)$so['party_id'], $extra, $soId);
        $res = ['hold' => false, 'warning' => null, 'check' => $check, 'approval_id' => null];
        if ($check['level'] === 'ok') return $res;
        if ($check['level'] === 'warn' || (int)$so['credit_overridden'] === 1) {
            $res['warning'] = ($check['level'] === 'warn' ? '' : 'Credit override already approved for this order. ') . implode(' ', $check['reasons']);
            return $res;
        }
        $reason = mb_substr(implode(' ', $check['reasons']), 0, 255);
        $amount = $extra;
        $res['approval_id'] = Approvals::request($request, 'credit_override', 'sales_order', $soId, round($amount, 2), $reason,
            ['context' => $context, 'so_no' => $so['so_no'], 'party_id' => (int)$so['party_id']], (int)$so['fulfil_location_id']);
        Database::execute("UPDATE sales_orders SET status = 'credit_hold', hold_note = ?, version = version + 1 WHERE id = ?", [mb_substr('Waiting for credit approval — ' . $reason, 0, 255), $soId]);
        Audit::log($request, 'so_credit_hold', 'sales_orders', $soId, ['status' => $so['status']], ['context' => $context, 'reasons' => $check['reasons']]);
        $res['hold'] = true;
        $res['warning'] = $reason;
        return $res;
    }

    /** The approver said yes: the order goes where it was going (confirmed, then reserved) and is marked as released. */
    public static function onApproved(Request $request, array $row): void
    {
        $soId = (int)$row['ref_id'];
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so || $so['status'] !== 'credit_hold') return;   // cancelled or released in the meantime
        Database::execute("UPDATE sales_orders SET status = 'confirmed', credit_overridden = 1, hold_note = NULL, version = version + 1 WHERE id = ?", [$soId]);
        SalesOrderService::reserve($soId, $request);
        Audit::log($request, 'so_credit_released', 'sales_orders', $soId, ['status' => 'credit_hold'], ['approval' => $row['request_no'] ?? null]);
    }

    /** The approver said no: the order stays on hold; the note says why. */
    public static function onRejected(Request $request, array $row): void
    {
        $soId = (int)$row['ref_id'];
        $note = trim((string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? ''));
        Database::execute("UPDATE sales_orders SET hold_note = ?, version = version + 1 WHERE id = ? AND status = 'credit_hold'",
            [mb_substr('Credit override refused' . ($note !== '' ? ': ' . $note : '') . '. Collect the dues, raise the limit or cancel the order.', 0, 255), $soId]);
        Audit::log($request, 'so_credit_refused', 'sales_orders', $soId, null, ['approval' => $row['request_no'] ?? null, 'note' => $note]);
    }

    private static function inr(float $v): string
    {
        return '₹' . number_format($v, 2, '.', ',');
    }
}
