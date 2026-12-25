<?php
declare(strict_types=1);

/** The store at a glance: what is low, what is with staff, and what was bought. */
class AdminInventoryDashboardController
{
    public function index(Request $r): void
    {
        $t = Vv::tenant(); $on = Stock::onHandSql(); $low = Stock::lowSql();
        $sum = Database::fetch("SELECT COUNT(*) AS items, COALESCE(SUM($on * p.buy_price), 0) AS value, COALESCE(SUM($low), 0) AS low, COALESCE(SUM($on <= 0), 0) AS none FROM products p WHERE p.tenant_id = ? AND p.is_active = 1", [$t]);
        $month = Database::fetch("SELECT COUNT(DISTINCT q.id) AS n, COALESCE(SUM(l.amount + l.cgst + l.sgst + l.igst), 0) AS v FROM purchase_requests q JOIN purchase_request_items l ON l.purchase_request_id = q.id WHERE q.tenant_id = ? AND q.po_number IS NOT NULL AND q.status <> 'rejected' AND q.request_date >= ?", [$t, date('Y-m-01')]);
        $num = static fn(array $rows, array $keys): array => array_map(static function (array $x) use ($keys): array { foreach ($keys as $k) $x[$k] = (float)$x[$k]; return $x; }, $rows);
        Response::success([
            'items' => (int)$sum['items'], 'value' => (float)$sum['value'], 'low' => (int)$sum['low'], 'none' => (int)$sum['none'], 'bought' => (float)$month['v'], 'orders' => (int)$month['n'],
            'low_items' => $num(Database::fetchAll("SELECT p.id, p.name, p.unit, p.critical_level, $on AS on_hand FROM products p WHERE p.tenant_id = ? AND p.is_active = 1 AND $low ORDER BY $on / p.critical_level, p.name LIMIT 12", [$t]), ['critical_level', 'on_hand']),
            'with_staff' => $num(Database::fetchAll("SELECT e.id, e.name, COALESCE(c.n, 0) AS counted, COALESCE(u.n, 0) AS units FROM employees e
                LEFT JOIN (SELECT employee_id, COUNT(DISTINCT product_id) AS n FROM stock_issues WHERE tenant_id = ? AND closed_at IS NULL AND qty_issued - qty_returned - qty_consumed > 0 GROUP BY employee_id) c ON c.employee_id = e.id
                LEFT JOIN (SELECT employee_id, COUNT(*) AS n FROM machines WHERE tenant_id = ? AND status = 'issued' AND employee_id IS NOT NULL AND inventory_class = 'stock' GROUP BY employee_id) u ON u.employee_id = e.id
                WHERE e.tenant_id = ? AND (c.n > 0 OR u.n > 0) ORDER BY u.n DESC, c.n DESC, e.name LIMIT 12", [$t, $t, $t]), ['counted', 'units']),
            'units' => Vv::counts(Database::fetchAll("SELECT status AS k, COUNT(*) AS n FROM machines WHERE tenant_id = ? AND inventory_class = 'stock' GROUP BY status", [$t])),
            'on_the_way' => $num(Database::fetchAll("SELECT q.id, q.po_number, v.name AS supplier, q.needed_by, (SELECT COALESCE(SUM(l.amount + l.cgst + l.sgst + l.igst), 0) FROM purchase_request_items l WHERE l.purchase_request_id = q.id) AS total FROM purchase_requests q LEFT JOIN mptv_vendors v ON v.id = q.vendor_id WHERE q.tenant_id = ? AND q.status IN ('approved','partially_received') ORDER BY q.needed_by IS NULL, q.needed_by, q.id DESC LIMIT 8", [$t]), ['total']),
        ]);
    }
}
