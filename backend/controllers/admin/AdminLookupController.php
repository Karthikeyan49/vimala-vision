<?php
declare(strict_types=1);

/**
 * What the record dropdowns offer, 30 at a time: GET /admin/lookup/{kind}?search=&page=.
 * Each kind is open to whoever fills a form that needs it, and gives only what the dropdown shows.
 */
class AdminLookupController
{
    /** Kind => the modules whose forms use it. '*' is every office login. */
    private const WHO = [
        'customer'   => ['customers', 'new_connections', 'sales', 'other_income', 'collections', 'tickets'],
        'connection' => ['customers', 'tickets', 'recharge_due', 'collections', 'shifting', 'new_connections', 'indents', 'returns'],
        'staff'      => ['*'],
        'area'       => ['*'],
        'plan'       => ['customers', 'new_connections', 'plans', 'recharge_due', 'collections'],
        'supplier'   => ['vendors', 'purchase_requests', 'purchase_orders', 'supplier_payments', 'expenses', 'returns', 'products'],
        'item'       => ['products', 'stock', 'indents', 'returns', 'purchase_requests', 'purchase_orders', 'sales', 'tickets', 'new_connections', 'shifting'],
        'ticket'     => ['tickets', 'indents'],
        'account'    => ['cash_bank', 'expenses', 'other_income', 'provider_share', 'supplier_payments', 'cash_handover', 'profit_loss'],
        'unit'       => ['stock', 'indents', 'returns', 'sales', 'new_connections', 'shifting', 'tickets'],
    ];

    public function index(Request $r): void
    {
        $kind = (string)$r->param('kind');
        if (!isset(self::WHO[$kind]) || !method_exists($this, $kind)) Response::error('Unknown list', 404);
        $role = AdminMiddleware::mptvRole($r);
        if (StaffAccess::isPhoneOnlyRole($role)) Response::error('Your role does not have access to this.', 403);
        if (self::WHO[$kind] !== ['*'] && !Vv::mayAny($r, self::WHO[$kind])) Response::error('Your role does not have access to this.', 403);
        [$select, $from, $params, $order] = $this->$kind($r, trim((string)$r->query('search', '')));
        // One record by its number: the name of what a form or a filter already holds.
        if ($id = (int)$r->query('id', 0)) {
            $row = Database::fetch("SELECT * FROM (SELECT $select $from) one WHERE value = ?", [...$params, $id]);
            Response::success($row ? self::clean($row) : null);
        }
        $page = max(1, min(1000, (int)$r->query('page', 1)));
        $total = Database::count("SELECT COUNT(*) AS cnt $from", $params);
        $rows  = Database::fetchAll("SELECT $select $from ORDER BY $order LIMIT 30 OFFSET " . (($page - 1) * 30), $params);
        Response::paginated(array_map([self::class, 'clean'], $rows), ['page' => $page, 'per_page' => 30, 'total' => $total, 'total_pages' => max(1, (int)ceil($total / 30)), 'sort' => '', 'dir' => 'asc']);
    }

    private static function clean(array $x): array
    {
        foreach ($x as $k => $v) if ($v !== null && (str_ends_with($k, '_id') || in_array($k, ['value', 'amount', 'months', 'on_hand', 'price', 'sell_price', 'serialised'], true)) && is_numeric($v)) $x[$k] = $v + 0;
        $x['value'] = (string)$x['value'];
        return $x;
    }

    /** @return array{0:string,1:string,2:array,3:string} select, from and where, params, order */
    private function customer(Request $r, string $q): array
    {
        $w = "c.tenant_id = ? AND c.status <> 'removed'"; $p = [Vv::tenant()];
        if ($q !== '') { $w .= ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.customer_code LIKE ? OR c.code LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l, Vv::like(Connections::ref($q))); }
        return ["c.id AS value, c.name AS label, c.customer_code AS hint, CONCAT_WS(' · ', NULLIF(c.phone, ''), h.name) AS meta, c.gstin, c.phone", "FROM customers c LEFT JOIN hubs h ON h.id = c.hub_id WHERE $w", $p, 'c.name, c.id'];
    }

    private function connection(Request $r, string $q): array
    {
        $w = "k.tenant_id = ? AND c.status <> 'removed' AND k.status IN " . ($r->query('all') === '1' ? Connections::REAL : "('active')"); $p = [Vv::tenant()];
        Vv::byService($r, 'k.service', $w, $p);
        if ($c = (int)$r->query('customer_id', 0)) { $w .= ' AND k.customer_id = ?'; $p[] = $c; }
        if ($q !== '') { $w .= ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ? OR k.user_ref LIKE ? OR c.customer_code LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l, Vv::like(Connections::ref($q)), $l); }
        return ["k.id AS value, c.name AS label, k.user_ref AS hint, CONCAT_WS(' · ', NULLIF(c.phone, ''), h.name) AS meta, k.service AS badge, k.service, k.customer_id, c.phone, k.address, h.name AS area, k.plan_name, k.plan_end, k.amount, k.make, k.mac, k.latitude, k.longitude, " . Connections::stateSql() . ' AS state',
            "FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id WHERE $w", $p, 'c.name, k.id'];
    }

    private function staff(Request $r, string $q): array
    {
        $w = "e.tenant_id = ? AND e.status = 'active'"; $p = [Vv::tenant()];
        if ($r->query('role') === 'technician') $w .= " AND e.staff_role = 'field_technician'";
        if ($q !== '') { $w .= ' AND (e.name LIKE ? OR e.phone LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l); }
        return ["e.id AS value, e.name AS label, NULL AS hint, NULLIF(e.phone, '') AS meta, CASE e.staff_role WHEN 'field_technician' THEN 'Technician' WHEN 'office' THEN 'Office staff' WHEN 'store' THEN 'Store' WHEN 'accounts' THEN 'Accounts' ELSE '' END AS badge,
                 (SELECT CONCAT(COUNT(*), ' open') FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id WHERE m.employee_id = e.id AND t.status IN " . Tickets::OPEN . ') AS aside', "FROM employees e WHERE $w", $p, "e.staff_role = 'field_technician' DESC, e.name, e.id"];
    }

    private function area(Request $r, string $q): array
    {
        $w = "h.tenant_id = ? AND h.status = 'active'"; $p = [Vv::tenant()];
        if ($q !== '') { $w .= ' AND (h.name LIKE ? OR h.hub_code LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l); }
        return ['h.id AS value, h.name AS label, h.hub_code AS hint, NULL AS meta', "FROM hubs h WHERE $w", $p, 'h.name, h.id'];
    }

    private function plan(Request $r, string $q): array
    {
        $w = 'p.tenant_id = ? AND p.is_active = 1'; $p = [Vv::tenant()];
        if ($s = Vv::service($r)) { $w .= " AND p.service IN (?, '')"; $p[] = $s; }
        if ($q !== '') { $w .= ' AND p.name LIKE ?'; $p[] = Vv::like($q); }
        return ["p.id AS value, p.name AS label, NULL AS hint, CONCAT('₹', FORMAT(p.amount, 2), ' · ', p.months, IF(p.months = 1, ' month', ' months')) AS meta, NULLIF(p.service, '') AS badge, p.amount, p.months, p.service", "FROM mptv_recharge_plans p WHERE $w", $p, 'p.service, p.amount, p.id'];
    }

    private function account(Request $r, string $q): array
    {
        $w = 'a.tenant_id = ? AND a.is_active = 1'; $p = [Vv::tenant()];
        if ($q !== '') { $w .= ' AND a.name LIKE ?'; $p[] = Vv::like($q); }
        return ["a.id AS value, a.name AS label, NULL AS hint, IF(a.kind = 'cash', 'Cash', 'Bank') AS meta, a.kind", "FROM money_accounts a WHERE $w", $p, 'a.sort, a.id'];
    }

    private function supplier(Request $r, string $q): array
    {
        $w = "v.tenant_id = ? AND v.status = 'active'"; $p = [Vv::tenant()];
        if ($q !== '') { $w .= ' AND (v.name LIKE ? OR v.phone LIKE ? OR v.vendor_code LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l); }
        return ["v.id AS value, v.name AS label, v.vendor_code AS hint, CONCAT_WS(' · ', NULLIF(v.phone, ''), NULLIF(v.city, '')) AS meta, v.gstin", "FROM mptv_vendors v WHERE $w", $p, 'v.name, v.id'];
    }

    private function item(Request $r, string $q): array
    {
        $w = 'p.tenant_id = ? AND p.is_active = 1' . ($r->query('counted') === '1' ? ' AND p.is_serialised = 0' : ''); $p = [Vv::tenant()];
        if ($q !== '') { $w .= ' AND (p.name LIKE ? OR p.sku LIKE ? OR p.category LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l); }
        return ["p.id AS value, p.name AS label, p.sku AS hint, NULLIF(p.category, '') AS meta, p.unit, p.is_serialised AS serialised, p.buy_price AS price, p.unit_price AS sell_price, p.gst_rate, p.hsn_code, p.kind", "FROM products p WHERE $w", $p, 'p.name, p.id'];
    }

    private function ticket(Request $r, string $q): array
    {
        $w = 't.tenant_id = ? AND t.status IN ' . Tickets::OPEN; $p = [Vv::tenant()];
        if ($c = (int)$r->query('connection_id', 0)) { $w .= ' AND t.connection_id = ?'; $p[] = $c; }
        if ($q !== '') { $w .= ' AND (t.ticket_number LIKE ? OR t.title LIKE ? OR c.name LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l); }
        return ['t.id AS value, t.ticket_number AS label, NULL AS hint, CONCAT_WS(\' · \', t.title, c.name) AS meta, t.connection_id, t.assigned_employee_id AS employee_id', "FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id WHERE $w", $p, 't.id DESC'];
    }

    /** One ONT or router on the shelf that no sale holds. */
    private function unit(Request $r, string $q): array
    {
        $w = "m.tenant_id = ? AND m.inventory_class = 'stock' AND m.status = 'in_stock'
              AND NOT EXISTS (SELECT 1 FROM mptv_sale_items li JOIN mptv_sales s ON s.id = li.sale_id WHERE li.unit_id = m.id AND s.status <> 'void' AND li.released_at IS NULL)"; $p = [Vv::tenant()];
        if ($i = (int)$r->query('product_id', 0)) { $w .= ' AND m.product_id = ?'; $p[] = $i; }
        if ($q !== '') { $w .= ' AND (m.mac_address LIKE ? OR m.serial_no LIKE ? OR m.make LIKE ? OR m.name LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l, $l, $l); }
        return ["m.id AS value, COALESCE(NULLIF(m.mac_address, ''), m.serial_no) AS label, m.make AS hint, m.name AS meta, m.product_id, m.make, m.mac_address AS mac, m.unit_price AS sell_price, m.gst_rate", "FROM machines m WHERE $w", $p, 'm.name, m.id'];
    }
}
