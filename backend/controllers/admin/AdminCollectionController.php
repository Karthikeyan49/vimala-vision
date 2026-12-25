<?php
declare(strict_types=1);

/** Recharge: Collections. One bill for the months a customer paid; the rules are in helpers/Recharges.php. */
class AdminCollectionController
{
    private const FROM = 'FROM collections b JOIN customers c ON c.id = b.customer_id LEFT JOIN customer_connections k ON k.id = b.connection_id LEFT JOIN hubs h ON h.id = k.hub_id LEFT JOIN employees e ON e.id = b.employee_id LEFT JOIN users u ON u.user_id = b.user_id LEFT JOIN cash_handovers x ON x.id = b.handover_id WHERE b.tenant_id = ?';
    private const COLUMNS = 'b.*, c.name AS customer_name, c.phone AS customer_phone, c.customer_code, k.user_ref, k.address, h.name AS hub_name, COALESCE(e.name, u.name) AS staff, x.handover_no';

    /** What the payment form sends, for the office and for the phone. */
    public static function read(array $b, int $connectionId, ?int $ticketId = null): array
    {
        return ['connection_id' => $connectionId, 'recharge_ids' => array_values(array_unique(array_filter(array_map('intval', (array)($b['recharge_ids'] ?? []))))), 'next' => Vv::flag($b, 'next'), 'next_amount' => Vv::flag($b, 'next') ? Vv::money($b, 'next_amount', 'Amount of the new month', true) : 0.0,
            'next_count' => (int)(Vv::number($b, 'next_count', 'Number of new months', 1, 12, false) ?? 1), 'amount' => Vv::money($b, 'amount', 'Amount', true), 'method' => Vv::oneOf($b, 'method', 'how it was paid', array_keys(Money::METHODS)), 'reference' => Vv::text($b, 'reference', 'Reference', 80), 'on' => Vv::pastDate($b, 'collected_on', 'Date'), 'ticket_id' => $ticketId, 'note' => Vv::text($b, 'note', 'Note', 255)];
    }

    private static function format(array $b): array
    {
        return ['id' => (int)$b['id'], 'receipt_no' => $b['receipt_no'], 'customer_id' => (int)$b['customer_id'], 'customer_name' => $b['customer_name'], 'customer_phone' => $b['customer_phone'], 'customer_code' => $b['customer_code'], 'connection_id' => $b['connection_id'] === null ? null : (int)$b['connection_id'], 'service' => $b['service'], 'user_ref' => $b['user_ref'], 'address' => $b['address'], 'hub_name' => $b['hub_name'],
            'amount' => (float)$b['amount'], 'method' => $b['method'], 'reference' => $b['reference'], 'collected_on' => $b['collected_on'], 'staff' => $b['staff'], 'with_staff' => (bool)$b['with_staff'], 'handover_id' => $b['handover_id'] === null ? null : (int)$b['handover_id'], 'handover_no' => $b['handover_no'], 'ticket_id' => $b['ticket_id'] === null ? null : (int)$b['ticket_id'], 'status' => $b['status'], 'cancel_reason' => $b['cancel_reason'], 'note' => $b['note'], 'created_at' => $b['created_at']];
    }

    public static function bill(int $id): array
    {
        $b = Database::fetch('SELECT ' . self::COLUMNS . ' ' . self::FROM . ' AND b.id = ?', [Vv::tenant(), $id]);
        if (!$b) Response::error('Bill not found', 404);
        return self::format($b) + ['lines' => array_map(static fn(array $l): array => ['id' => (int)$l['id'], 'kind' => $l['kind'], 'description' => $l['description'], 'amount' => (float)$l['amount'], 'period_start' => $l['period_start'], 'period_end' => $l['period_end']], Database::fetchAll('SELECT l.*, x.period_start, x.period_end FROM collection_lines l LEFT JOIN recharges x ON x.id = l.recharge_id WHERE l.collection_id = ? ORDER BY l.id', [$id])),
            'left' => (float)(Database::fetch("SELECT COALESCE(SUM(amount - paid_amount), 0) AS v FROM recharges x WHERE customer_id = ? AND " . Recharges::toCollectSql('x'), [(int)$b['customer_id']])['v'] ?? 0)];
    }

    public function index(Request $r): void
    {
        $w = self::FROM; $p = [Vv::tenant()];
        Vv::byService($r, 'b.service', $w, $p);
        if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND b.employee_id = ?'; $p[] = $e; }
        if ($h = (int)$r->query('hub_id', 0)) { $w .= ' AND k.hub_id = ?'; $p[] = $h; }
        if (isset(Money::METHODS[$m = (string)$r->query('method', '')])) { $w .= ' AND b.method = ?'; $p[] = $m; }
        if ($r->query('with_staff') === '1') $w .= " AND b.with_staff = 1 AND b.status = 'posted'";
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND b.collected_on $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (b.receipt_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR k.user_ref LIKE ? OR b.reference LIKE ?)'; array_push($p, $l, $l, $l, Vv::like(Connections::ref($q)), $l); }
        $sum = Database::fetch("SELECT COALESCE(SUM(b.amount), 0) AS total, COALESCE(SUM(CASE WHEN b.method = 'cash' THEN b.amount ELSE 0 END), 0) AS cash, COALESCE(SUM(CASE WHEN b.method = 'gpay' THEN b.amount ELSE 0 END), 0) AS gpay, COALESCE(SUM(CASE WHEN b.method = 'online' THEN b.amount ELSE 0 END), 0) AS online, COALESCE(SUM(CASE WHEN b.with_staff = 1 THEN b.amount ELSE 0 END), 0) AS with_staff $w AND b.status = 'posted'", $p);
        $w .= $r->query('status') === 'cancelled' ? " AND b.status = 'cancelled'" : ($r->query('status') === 'all' ? '' : " AND b.status = 'posted'");
        [$rows, $page] = ListQuery::run($r, self::COLUMNS, $w, $p, ['number' => 'b.id', 'date' => 'b.collected_on', 'customer' => 'c.name', 'amount' => 'b.amount', 'staff' => 'staff'], 'number', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, array_map('floatval', $sum));
    }

    public function show(Request $r): void { Response::success(self::bill((int)$r->param('id'))); }
    public function open(Request $r): void { Response::success(Recharges::open((int)$r->param('connection_id'))); }

    public function store(Request $r): void
    {
        $b = $r->body(); $kid = Vv::id($b, 'connection_id', 'the customer', true); $t = Vv::id($b, 'ticket_id', 'the ticket');
        $staff = Vv::id($b, 'employee_id', 'who collected');
        if ($staff) Vv::find('employees', $staff, 'Employee');
        $id = Vv::save(function () use ($r, $b, $kid, $t, $staff): int {
            $id = Recharges::collect($r, self::read($b, $kid, $t), $staff);
            // The customer paid at the office: nobody has to go any more.
            $no = (string)Database::fetch('SELECT receipt_no FROM collections WHERE id = ?', [$id])['receipt_no'];
            foreach (Database::fetchAll("SELECT id FROM tickets WHERE tenant_id = ? AND connection_id = ? AND kind = 'collection' AND status IN " . Tickets::OPEN, [Vv::tenant(), $kid]) as $x) Tickets::finishCollection($r, (int)$x['id'], $no, $staff);
            return $id;
        });
        Response::success(self::bill($id), 'Payment saved', 201);
    }

    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id'); $back = Recharges::cancelBill($r, $id, Vv::text($r->body(), 'reason', 'Reason', 255, true));
        Response::success(self::bill($id), 'Bill cancelled. ' . ($back ? ($back === 1 ? 'The month that was not recharged yet is' : "$back months that were not recharged yet are") . ' taken back.' : 'The months are unpaid again.'));
    }

    /** Takes away a month that was given by mistake. */
    public function removeMonth(Request $r): void { Recharges::remove($r, (int)$r->param('id'), Vv::text($r->body(), 'reason', 'Reason', 255, true)); Response::success(null, 'Month removed'); }
}
