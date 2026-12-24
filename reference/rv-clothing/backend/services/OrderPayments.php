<?php
declare(strict_types=1);

/**
 * Money received against a sales order, wherever it was taken (developer brief v2 D1, XBR-01–03; database/027_collection.sql).
 *
 * An advance at Namakkal and the balance at Karur at handover are two order_payments rows, each with its location —
 * the money counts where it was received (D8) — and each is also an accounting payment (reference ORD:<so_no>) that is
 * allocated to the order's invoices as they are made. One order, one sale, however many places took money.
 */
final class OrderPayments
{
    public const METHODS = ['cash', 'upi', 'card', 'bank'];

    /** Take money for an order at a location; allocates at once to any invoice of the order still unpaid. Call in a transaction. */
    public static function take(Request $request, array $so, int $locationId, string $method, float $amount, string $kind, ?string $reference, ?string $date = null): array
    {
        $uid = (int)$request->user['user_id'];
        // The drawer the money goes into: the taker's own open shift, else the only one open here.
        $shift = $date === null || $date === date('Y-m-d') ? PosShifts::forReturn($request, $locationId, null) : null;
        $receipt = self::post($so, $locationId, $method, $amount, $kind, $reference, $date ?? date('Y-m-d'), $uid, $shift ? (int)$shift['id'] : null);
        Audit::log($request, 'order_payment', 'sales_orders', (int)$so['id'], null, $receipt + ['method' => $method, 'location_id' => $locationId]);
        return $receipt;
    }

    /** Record a verified receipt and its accounting payment together. Caller holds the order transaction. */
    public static function post(array $so, int $locationId, string $method, float $amount, string $kind, ?string $reference, string $date, ?int $uid, ?int $shiftId = null, ?string $gatewayKey = null): array
    {
        $amount = round($amount, 2);
        if ($amount <= 0) throw AppException::validation(['amount' => 'Enter the amount received']);
        if (!in_array($method, self::METHODS, true)) throw AppException::validation(['method' => 'Choose a receipt method']);
        if ($gatewayKey !== null) {
            $existing = Database::fetch('SELECT id, so_id, receipt_no, amount, payment_id FROM order_payments WHERE gateway_key = ? FOR UPDATE', [$gatewayKey]);
            if ($existing) {
                if ((int)$existing['so_id'] !== (int)$so['id'] || (float)$existing['amount'] !== $amount) {
                    throw AppException::conflict('This gateway receipt is already linked to another order or amount.');
                }
                return Cast::row($existing, ['amount'], [], ['id', 'payment_id']);
            }
        }
        $no = Sequence::next('order_payment');
        $pid = Database::insert('payments', [
            'payment_no' => Sequence::next('payment_in'), 'direction' => 'in', 'party_id' => (int)$so['party_id'], 'payment_date' => $date, 'amount' => $amount,
            'method' => $method, 'reference' => 'ORD:' . $so['so_no'], 'notes' => ucfirst($kind) . ' for ' . $so['so_no'] . " ($no)" . ($reference ? " · $reference" : ''),
            'account_id' => MoneyBook::defaultAccountId($method, $locationId),
            'location_id' => $locationId, 'created_by' => $uid,
        ]);
        $id = Database::insert('order_payments', ['receipt_no' => $no, 'so_id' => (int)$so['id'], 'location_id' => $locationId, 'kind' => $kind, 'method' => $method,
            'amount' => $amount, 'reference' => $reference, 'payment_id' => $pid, 'received_by' => $uid, 'shift_id' => $shiftId, 'gateway_key' => $gatewayKey]);
        self::allocate((int)$so['id']);
        return ['id' => $id, 'receipt_no' => $no, 'amount' => $amount, 'payment_id' => $pid];
    }

    /** The order became smaller than what was paid: somebody has to give the rest back. One open task per order; it closes when the money is right. */
    public static function watchOverpaid(int $soId): float
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ?', [$soId]);
        if (!$so) return 0.0;
        $over = $so['status'] === 'cancelled'
            ? (float)Database::value("SELECT COALESCE(SUM(p.amount - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) - COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'), 0)), 0)
                FROM payments p JOIN order_payments op ON op.payment_id = p.id WHERE op.so_id = ? AND p.status = 'posted'", [$soId])
            : self::position($so)['to_give_back'];
        $open = Database::value("SELECT id FROM sync_issues WHERE source = 'sales' AND ref_type = 'sales_order' AND ref_id = ? AND issue_type = 'payment' AND status = 'open' LIMIT 1", [$soId]);
        if ($over <= 0.004) {
            if ($open) Database::execute("UPDATE sync_issues SET status = 'resolved', resolution = 'Money given back', resolved_at = NOW() WHERE id = ?", [(int)$open]);
        } elseif ($so['status'] !== 'cancelled') {
            $say = sprintf('%s: %s was paid more than the order is now worth. Give it back, or keep it as an advance.', $so['so_no'], number_format($over, 2));
            if ($open) Database::execute('UPDATE sync_issues SET details = ? WHERE id = ?', [$say, (int)$open]);
            else Database::insert('sync_issues', ['source' => 'sales', 'issue_type' => 'payment', 'ref_type' => 'sales_order', 'ref_id' => $soId, 'location_id' => (int)$so['fulfil_location_id'], 'details' => $say, 'status' => 'open']);
        }
        return round($over, 2);
    }

    /** A cancelled order's money becomes the student's advance: out of the order's receipts, into the student's ledger, no cash moves. */
    public static function keepForStudent(Request $request, array $so): float
    {
        $kept = 0.0;
        foreach (Database::fetchAll("SELECT p.* FROM payments p JOIN order_payments op ON op.payment_id = p.id WHERE op.so_id = ? AND p.status = 'posted' AND p.direction = 'in' ORDER BY p.id FOR UPDATE", [(int)$so['id']]) as $p) {
            $left = self::unallocatedLocked($p);
            if ($left <= 0.004) continue;
            Database::insert('payments', ['payment_no' => Sequence::next('payment_out'), 'direction' => 'out', 'party_id' => (int)$p['party_id'], 'payment_date' => date('Y-m-d'), 'amount' => $left, 'method' => 'advance',
                'reference' => 'STU:' . (int)$so['student_id'], 'notes' => 'Kept as the student\'s advance: ' . $so['so_no'] . ' cancelled', 'location_id' => $p['location_id'], 'refund_of_id' => (int)$p['id'], 'created_by' => (int)$request->user['user_id']]);
            $kept = round($kept + $left, 2);
        }
        if ($kept > 0) {
            AdvanceController::lockStudent((int)$so['student_id']);
            AdvanceController::entry($request, (int)$so['student_id'], 'deposit', $kept, 'adjustment', $so['so_no'], $so['origin_location_id'] !== null ? (int)$so['origin_location_id'] : (int)$so['fulfil_location_id'],
                ['purpose' => 'Kept from cancelled order ' . $so['so_no']]);
        }
        return $kept;
    }

    /** What the student has free for a new order: the advance less what other open orders already count on. */
    public static function freeCredit(int $studentId): float
    {
        $held = (float)Database::value("SELECT COALESCE(SUM(GREATEST(so.student_credit - COALESCE((SELECT SUM(a.amount) FROM student_advances a WHERE a.kind = 'applied' AND a.sales_order_id = so.id), 0), 0)), 0)
            FROM sales_orders so WHERE so.student_id = ? AND so.status <> 'cancelled'", [$studentId])
            + (float)Database::value("SELECT COALESCE(SUM(x.left_over), 0) FROM (SELECT GREATEST(SUM(CASE a.kind WHEN 'deposit' THEN a.amount ELSE -a.amount END), 0) AS left_over
                FROM student_advances a JOIN sales_orders so ON so.id = a.sales_order_id WHERE a.student_id = ? AND so.status <> 'cancelled' AND so.student_credit = 0 GROUP BY a.sales_order_id) x", [$studentId]);
        return round(max(0.0, AdvanceController::available($studentId) - $held), 2);
    }

    /** Put the order's unallocated payments on its unpaid invoices, oldest first. */
    public static function allocate(int $soId): void
    {
        $order = Database::fetch('SELECT so_no, party_id FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        $pays = Database::fetchAll(
            "SELECT p.* FROM payments p WHERE p.party_id = ? AND p.status = 'posted' AND p.direction = 'in' AND p.refund_of_id IS NULL
                AND (p.id IN (SELECT payment_id FROM order_payments WHERE so_id = ?) OR p.reference = ?) ORDER BY p.id FOR UPDATE",
            [$order['party_id'], $soId, 'ADV:' . $order['so_no']]);
        foreach ($pays as $p) {
            $left = self::unallocatedLocked($p);
            if ($left <= 0) continue;
            foreach (Database::fetchAll("SELECT id, total, paid FROM invoices WHERE so_id = ? AND doc_type <> 'credit_note' AND status IN ('unpaid','part_paid') ORDER BY id FOR UPDATE", [$soId]) as $inv) {
                $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
                $put = min($due, $left);
                if ($put <= 0) continue;
                Database::insert('payment_allocations', ['payment_id' => (int)$p['id'], 'doc_type' => 'invoice', 'doc_id' => (int)$inv['id'], 'amount' => $put]);
                InvoiceService::refreshPaid('invoice', (int)$inv['id']);
                $left = round($left - $put, 2);
                if ($left <= 0) break;
            }
        }
    }

    /** The portion of a historical header advance with a posted accounting receipt. */
    public static function legacyPosted(int $orderId, bool $beforeRefunds = false, bool $lock = false): float
    {
        $refunds = $beforeRefunds ? '' : " - COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'),0)";
        $query = "SELECT COALESCE(SUM(p.amount$refunds),0)
            FROM sales_orders so JOIN payments p ON p.reference = CONCAT('ADV:', so.so_no) AND p.party_id = so.party_id
            WHERE so.id = ? AND p.status = 'posted' AND p.direction = 'in' AND p.refund_of_id IS NULL";
        return round((float)Database::value($query . ($lock ? ' FOR UPDATE' : ''), [$orderId]), 2);
    }

    /** The ledger's unallocated amount, read against current rows after locking the parent payment. */
    public static function unallocatedLocked(array $payment): float
    {
        $allocated = Database::value('SELECT COALESCE(SUM(amount),0) FROM payment_allocations WHERE payment_id = ? FOR UPDATE', [$payment['id']]);
        $refunded = Database::value("SELECT COALESCE(SUM(amount),0) FROM payments WHERE refund_of_id = ? AND status = 'posted' FOR UPDATE", [$payment['id']]);
        return round((float)$payment['amount'] - (float)$allocated - (float)$refunded, 2);
    }

    /**
     * Posted money by location and other paid amounts, with the historical header shown for reconciliation.
     */
    public static function position(array $so): array
    {
        $id = (int)$so['id'];
        $byLoc = Cast::rows(Database::fetchAll(
            "SELECT op.location_id, l.name AS location_name, op.kind,
                    SUM(p.amount - COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'),0)) AS amount
               FROM order_payments op JOIN locations l ON l.id = op.location_id JOIN payments p ON p.id = op.payment_id
              WHERE op.so_id = ? AND p.status = 'posted' GROUP BY op.location_id, l.name, op.kind ORDER BY MIN(op.id)", [$id]), ['amount'], [], ['location_id']);
        $orderPaid = round(array_sum(array_column($byLoc, 'amount')), 2);
        $studentTaken = (float)Database::value("SELECT COALESCE(SUM(IF(kind = 'refund', -amount, amount)),0) FROM student_advances WHERE kind IN ('deposit','refund') AND sales_order_id = ?", [$id]);
        $studentTaken = round($studentTaken + (float)($so['student_credit'] ?? Database::value('SELECT student_credit FROM sales_orders WHERE id = ?', [$id])), 2);
        $studentApplied = (float)Database::value("SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
            JOIN invoices i ON i.id = a.doc_id AND a.doc_type = 'invoice' WHERE i.so_id = ? AND i.status <> 'cancelled' AND p.status = 'posted' AND p.method = 'advance'", [$id]);
        $legacy = (float)$so['advance_amount'];
        $legacyPosted = $legacy > 0 ? self::legacyPosted($id) : 0.0;
        $other = (float)Database::value(
            "SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.doc_id AND a.doc_type = 'invoice'
              WHERE i.so_id = ? AND p.status = 'posted' AND p.method <> 'advance' AND (p.reference IS NULL OR (p.reference NOT LIKE 'ADV:%' AND p.reference NOT LIKE 'ORD:%'))", [$id]);
        $advance = round($legacyPosted + max($studentApplied, $studentTaken) + array_sum(array_column(array_filter($byLoc, fn($r) => $r['kind'] === 'advance'), 'amount')), 2);
        $paid = round(array_sum(array_column(array_filter($byLoc, fn($r) => $r['kind'] === 'balance'), 'amount')) + $other, 2);
        $total = (float)$so['total'];
        // Credit notes and write-offs already set against the order's invoices are not asked for again. A dispatch taken back is
        // credited too, but its pieces are still to be sent and billed, so that credit does not count.
        $credited = round((float)Database::value(
            "SELECT COALESCE(SUM(s.amount),0) FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id AND s.doc_type = 'invoice'
              WHERE i.so_id = ? AND i.status <> 'cancelled' AND s.status = 'active'
                AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.invoice_id = i.id AND d.status = 'cancelled')", [$id]), 2);
        $due = round($total - $credited, 2);
        return ['total' => $total, 'credited' => $credited, 'advance' => $advance, 'paid' => $paid, 'received' => round($advance + $paid, 2), 'balance' => round(max(0.0, $due - $advance - $paid), 2),
                'to_give_back' => $so && ($so['status'] ?? '') === 'cancelled' ? 0.0 : round(max(0.0, $advance + $paid - $due), 2),
                'by_location' => $byLoc, 'order_payments' => $orderPaid, 'legacy_advance_amount' => $legacy,
                'legacy_advance_unreconciled' => round(max(0.0, $legacy - ($legacy > 0 ? self::legacyPosted($id, true) : 0)), 2)];
    }
}
