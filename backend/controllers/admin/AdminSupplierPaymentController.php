<?php
declare(strict_types=1);

/**
 * Supplier payments. The payment is one or more lines of the supplier ledger (mptv_vendor_ledger), the same lines the
 * Suppliers page and the purchase orders read, so there is one balance. A payment is set against the oldest unpaid
 * orders first; what is left is an advance.
 */
class AdminSupplierPaymentController
{
    /** Orders that are owed: the same rule as the ledger's purchase lines. */
    private const OWED = "('approved','partially_received','purchased')";
    /** Not the opposite line that cancelled a payment. */
    private const FROM = "FROM mptv_vendor_ledger l JOIN mptv_vendors v ON v.id = l.vendor_id LEFT JOIN supplier_payment_info x ON x.ledger_id = l.id
        LEFT JOIN purchase_requests o ON o.id = COALESCE(l.purchase_request_id, x.purchase_request_id) LEFT JOIN users u ON u.user_id = l.created_by";
    private const PAYMENTS = "l.kind = 'payment' AND NOT EXISTS (SELECT 1 FROM supplier_payment_info c WHERE c.reversal_id = l.id)";

    public function index(Request $r): void
    {
        $w = 'l.tenant_id = ? AND ' . self::PAYMENTS; $p = [Vv::tenant()];
        if ($v = (int)$r->query('vendor_id', 0)) { $w .= ' AND l.vendor_id = ?'; $p[] = $v; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND l.entry_date $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (v.name LIKE ? OR v.vendor_code LIKE ? OR l.reference LIKE ? OR l.notes LIKE ? OR o.po_number LIKE ? OR o.pr_number LIKE ? OR o.bill_no LIKE ?)'; array_push($p, $l, $l, $l, $l, $l, $l, $l); }
        $sum = Database::fetch("SELECT COUNT(*) AS n, SUM(COALESCE(x.status, 'posted') = 'cancelled') AS cancelled, SUM(CASE WHEN COALESCE(x.status, 'posted') = 'posted' THEN -l.amount ELSE 0 END) AS amount " . self::FROM . " WHERE $w", $p) ?? [];
        $status = (string)$r->query('status', 'posted');
        if (in_array($status, ['posted', 'cancelled'], true)) { $w .= " AND COALESCE(x.status, 'posted') = ?"; $p[] = $status; }
        [$rows, $page] = ListQuery::run($r, 'l.*, x.account_id, x.status AS state, x.cancel_reason, x.purchase_request_id AS old_order, v.name AS supplier, v.vendor_code, o.po_number, o.pr_number, o.bill_no, o.id AS order_id, u.name AS made_by', self::FROM . " WHERE $w", $p, ['date' => 'l.entry_date', 'supplier' => 'v.name', 'amount' => '-l.amount'], 'date', 'desc');
        $rules = Books::methodRules(); $names = array_column(Books::accounts(), 'name', 'id');
        Response::paginated(array_map(static fn($x) => self::format($x, $rules, $names), $rows), $page, 200, ['posted' => (int)($sum['n'] ?? 0) - (int)($sum['cancelled'] ?? 0), 'cancelled' => (int)($sum['cancelled'] ?? 0), 'amount' => (float)($sum['amount'] ?? 0)] + self::owing());
    }

    private static function format(array $l, array $rules, array $names): array
    {
        $acc = $l['account_id'] !== null ? (int)$l['account_id'] : Books::accountOf($rules, $l['payment_method'], $l['entry_date']);
        return ['id' => (int)$l['id'], 'paid_on' => $l['entry_date'], 'supplier_id' => (int)$l['vendor_id'], 'supplier' => $l['supplier'], 'supplier_code' => $l['vendor_code'], 'amount' => round(-(float)$l['amount'], 2), 'account_name' => $names[$acc] ?? '', 'method' => Books::METHODS[Books::method($l['payment_method'])],
            'reference' => $l['reference'], 'note' => (string)$l['notes'], 'order_id' => $l['order_id'] !== null ? (int)$l['order_id'] : null, 'order_no' => $l['po_number'] ?: $l['pr_number'], 'bill_no' => (string)$l['bill_no'], 'status' => $l['state'] === 'cancelled' ? 'cancelled' : 'posted', 'cancel_reason' => (string)$l['cancel_reason'], 'made_by' => $l['made_by']];
    }

    /** What we owe all suppliers now, from their ledgers. */
    private static function owing(): array
    {
        $x = Database::fetch('SELECT COALESCE(SUM(CASE WHEN b > 0 THEN b ELSE 0 END), 0) AS owed, COALESCE(SUM(b > 0), 0) AS n FROM (SELECT SUM(amount) AS b FROM mptv_vendor_ledger WHERE tenant_id = ? GROUP BY vendor_id) t', [Vv::tenant()]);
        return ['owed' => (float)$x['owed'], 'suppliers' => (int)$x['n']];
    }

    /** GET /admin/supplier-payments/to-pay: suppliers we owe, the largest first. */
    public function toPay(Request $r): void
    {
        $w = 'v.tenant_id = ? AND v.id IN (SELECT vendor_id FROM mptv_vendor_ledger WHERE tenant_id = ? GROUP BY vendor_id HAVING SUM(amount) > 0.004)'; $p = [Vv::tenant(), Vv::tenant()];
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (v.name LIKE ? OR v.vendor_code LIKE ? OR v.phone LIKE ?)'; array_push($p, $l, $l, $l); }
        [$rows, $page] = ListQuery::run($r, "v.id, v.name, v.vendor_code, v.phone, v.payment_terms, (SELECT SUM(l.amount) FROM mptv_vendor_ledger l WHERE l.vendor_id = v.id) AS owed,
            (SELECT MIN(l.entry_date) FROM mptv_vendor_ledger l JOIN purchase_requests o ON o.id = l.purchase_request_id WHERE l.vendor_id = v.id AND l.kind = 'purchase' AND l.amount > (SELECT COALESCE(SUM(-y.amount), 0) FROM mptv_vendor_ledger y WHERE y.purchase_request_id = o.id AND y.kind = 'payment')) AS oldest",
            "FROM mptv_vendors v WHERE $w", $p, ['name' => 'v.name', 'owed' => 'owed', 'oldest' => 'oldest'], 'owed', 'desc');
        Response::paginated(array_map(static fn($v) => ['id' => (int)$v['id'], 'name' => $v['name'], 'code' => $v['vendor_code'], 'phone' => $v['phone'], 'payment_terms' => $v['payment_terms'], 'owed' => (float)$v['owed'], 'oldest' => $v['oldest']], $rows), $page, 200, self::owing());
    }

    /** GET /admin/supplier-payments/supplier/{id}: what the payment form needs. */
    public function supplier(Request $r): void
    {
        $v = Vv::find('mptv_vendors', (int)$r->param('id'), 'Supplier');
        Response::success(['id' => (int)$v['id'], 'name' => $v['name'], 'code' => $v['vendor_code'], 'owed' => self::balance((int)$v['id']), 'orders' => self::orders((int)$v['id'])]);
    }

    private static function balance(int $vendorId): float
    {
        return (float)Database::fetch('SELECT COALESCE(SUM(amount), 0) AS b FROM mptv_vendor_ledger WHERE vendor_id = ? AND tenant_id = ?', [$vendorId, Vv::tenant()])['b'];
    }

    /** Orders with something left to pay, the oldest first. */
    private static function orders(int $vendorId): array
    {
        $rows = Database::fetchAll("SELECT o.id, COALESCE(o.po_number, o.pr_number) AS order_no, o.bill_no, o.request_date,
                (SELECT COALESCE(SUM(l.amount), 0) FROM mptv_vendor_ledger l WHERE l.purchase_request_id = o.id AND l.kind = 'purchase') AS total,
                (SELECT COALESCE(SUM(-l.amount), 0) FROM mptv_vendor_ledger l WHERE l.purchase_request_id = o.id AND l.kind = 'payment') AS paid
           FROM purchase_requests o WHERE o.vendor_id = ? AND o.tenant_id = ? AND o.status IN " . self::OWED . ' ORDER BY o.request_date, o.id', [$vendorId, Vv::tenant()]);
        $out = [];
        foreach ($rows as $o) if (($left = round((float)$o['total'] - (float)$o['paid'], 2)) > 0) $out[] = ['id' => (int)$o['id'], 'order_no' => $o['order_no'], 'bill_no' => $o['bill_no'], 'date' => $o['request_date'], 'total' => (float)$o['total'], 'left' => $left];
        return $out;
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $vendorId = Vv::id($b, 'supplier_id', 'the supplier', true); $first = Vv::id($b, 'order_id', 'the order'); $amount = Vv::money($b, 'amount', 'Amount', true); $date = Vv::pastDate($b, 'paid_on', 'Date');
        $account = Books::readAccount($b, 'account_id', 'what it was paid from', $date, 'paid_on'); $ref = Vv::text($b, 'reference', 'Reference', 60); $note = Vv::text($b, 'note', 'Note');
        $ids = Vv::save(static function () use ($r, $b, $vendorId, $first, $amount, $date, $account, $ref, $note): array {
            $v = Vv::lock('mptv_vendors', $vendorId, 'Supplier'); $owed = self::balance($vendorId);
            if ($amount > max(0, $owed) + 0.004) Vv::warn($b, ($owed > 0 ? 'We owe ' . $v['name'] . ' only ' . Vv::inr($owed) : 'We owe ' . $v['name'] . ' nothing now') . '. The rest is kept as an advance.');
            $orders = self::orders($vendorId);
            if ($first && !in_array($first, array_column($orders, 'id'), true)) Vv::fail('order_id', 'Nothing is left to pay on that order');
            usort($orders, static fn($x, $y) => [$x['id'] !== $first] <=> [$y['id'] !== $first]);
            $left = $amount; $ids = [];
            $post = static function (float $sum, ?int $order) use ($r, $vendorId, $date, $account, $ref, $note, &$ids): void {
                $id = VendorLedger::post(Vv::tenant(), $vendorId, 'payment', -$sum, $date, ['payment_method' => $account['kind'] === 'cash' ? 'Cash' : 'Bank', 'reference' => $ref, 'purchase_request_id' => $order, 'notes' => $note ?: null, 'created_by' => Vv::userId($r)]);
                Database::insert('supplier_payment_info', ['tenant_id' => Vv::tenant(), 'ledger_id' => $id, 'account_id' => (int)$account['id']]);
                Vv::audit($r, 'add', 'mptv_vendor_ledger', $id, null, ['vendor_id' => $vendorId, 'amount' => $sum, 'order' => $order, 'paid_on' => $date, 'account_id' => (int)$account['id']]);
                $ids[] = $id;
            };
            foreach ($orders as $o) {
                if ($left <= 0) break;
                $part = round(min($left, $o['left']), 2); $left = round($left - $part, 2);
                $post($part, $o['id']);
            }
            if ($left > 0) $post($left, null);
            return $ids;
        });
        Response::success(['ids' => $ids], 'Payment saved', 201);
    }

    /**
     * Cancels a payment: an opposite line on the same day, so the balance, the order and the cash book are as if it had
     * never been paid. Both lines stay in the supplier's account.
     */
    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id'); $reason = Vv::text($r->body(), 'reason', 'Reason', 255, true);
        Vv::save(static function () use ($r, $id, $reason): void {
            $l = Vv::lock('mptv_vendor_ledger', $id, 'Payment'); $info = Database::fetch('SELECT * FROM supplier_payment_info WHERE ledger_id = ?', [$id]);
            if ($l['kind'] !== 'payment' || (float)$l['amount'] >= 0) Response::error('This is not a payment', 409);
            if (($info['status'] ?? '') === 'cancelled') Response::error('This payment is cancelled already', 409);
            $back = VendorLedger::post(Vv::tenant(), (int)$l['vendor_id'], 'payment', -(float)$l['amount'], $l['entry_date'], ['payment_method' => $l['payment_method'], 'reference' => $l['reference'], 'notes' => "Cancelled: $reason", 'created_by' => Vv::userId($r)]);
            // The order is unpaid again, and may itself be cancelled: neither line points at it any more.
            Database::update('mptv_vendor_ledger', ['purchase_request_id' => null], ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Database::execute('UPDATE mptv_purchase_payment_phases SET ledger_entry_id = NULL, paid_on = NULL WHERE ledger_entry_id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
            $set = ['status' => 'cancelled', 'reversal_id' => $back, 'purchase_request_id' => $l['purchase_request_id'], 'cancel_reason' => $reason, 'cancelled_by' => Vv::userId($r), 'cancelled_at' => date('Y-m-d H:i:s')];
            if ($info) Database::update('supplier_payment_info', $set, ['ledger_id' => $id]);
            else Database::insert('supplier_payment_info', $set + ['tenant_id' => Vv::tenant(), 'ledger_id' => $id]);
            Vv::audit($r, 'cancel', 'mptv_vendor_ledger', $id, $l, ['reason' => $reason]);
        });
        Response::success(null, 'Payment cancelled');
    }
}
