<?php
declare(strict_types=1);

/** Items: what the store keeps, how much there is, and the level at which to buy more. */
class AdminProductsController
{
    public function index(Request $r): void
    {
        $where = 'p.tenant_id = ?'; $params = [Vv::tenant()];
        $active = (string)$r->query('active', '1');
        if ($active === '1' || $active === '0') { $where .= ' AND p.is_active = ?'; $params[] = (int)$active; }
        if ($t = trim((string)$r->query('type', ''))) { $where .= ' AND p.category = ?'; $params[] = $t; }
        $kind = (string)$r->query('kind', '');
        if (isset(Stock::KINDS[$kind])) { $where .= ' AND p.kind = ?'; $params[] = $kind; }
        if ($q = trim((string)$r->query('search', ''))) {
            $l = Vv::like($q);
            $where .= ' AND (p.name LIKE ? OR p.sku LIKE ? OR p.category LIKE ? OR EXISTS (SELECT 1 FROM machines u WHERE u.product_id = p.id AND (u.mac_address LIKE ? OR u.serial_no LIKE ?)))';
            array_push($params, $l, $l, $l, $l, $l);
        }
        $on = Stock::onHandSql(); $low = Stock::lowSql();
        $counts = Database::fetch("SELECT COUNT(*) AS a, COALESCE(SUM($low), 0) AS l, COALESCE(SUM($on <= 0), 0) AS z, COALESCE(SUM($on * p.buy_price), 0) AS v FROM products p WHERE $where", $params);
        $show = (string)$r->query('show', '');
        if ($show === 'low')  $where .= " AND $low";
        if ($show === 'none') $where .= " AND $on <= 0";
        [$rows, $page] = ListQuery::run($r, "p.*, $on AS on_hand, " . Stock::withStaffSql() . ' AS with_staff', "FROM products p WHERE $where", $params,
            ['name' => 'p.name', 'sku' => 'p.sku', 'type' => 'p.category', 'on_hand' => $on, 'buy_price' => 'p.buy_price', 'price' => 'p.unit_price', 'level' => 'p.critical_level'], 'name');
        Response::paginated(array_map([$this, 'format'], $rows), $page, 200, ['counts' => ['all' => (int)$counts['a'], 'low' => (int)$counts['l'], 'none' => (int)$counts['z']], 'value' => (float)$counts['v']]);
    }

    /** Every ONT and router with its MAC and where it is now. */
    public function units(Request $r): void
    {
        $where = "m.tenant_id = ? AND m.inventory_class = 'stock'"; $params = [Vv::tenant()];
        if ($p = (int)$r->query('product_id', 0))  { $where .= ' AND m.product_id = ?'; $params[] = $p; }
        if ($e = (int)$r->query('employee_id', 0)) { $where .= ' AND m.employee_id = ?'; $params[] = $e; }
        if ($q = trim((string)$r->query('search', ''))) {
            $l = Vv::like($q); $where .= ' AND (m.mac_address LIKE ? OR m.serial_no LIKE ? OR m.make LIKE ? OR m.name LIKE ? OR c.name LIKE ? OR e.name LIKE ?)';
            array_push($params, $l, $l, $l, $l, $l, $l);
        }
        $from = 'FROM machines m LEFT JOIN customers c ON c.id = m.customer_id LEFT JOIN employees e ON e.id = m.employee_id';
        $counts = Vv::counts(Database::fetchAll("SELECT m.status AS k, COUNT(*) AS n $from WHERE $where GROUP BY m.status", $params));
        $s = (string)$r->query('status', '');
        if (in_array($s, Stock::UNIT_STATES, true)) { $where .= ' AND m.status = ?'; $params[] = $s; }
        [$rows, $page] = ListQuery::run($r, 'm.id, m.machine_id, m.product_id, m.name, m.make, m.mac_address, m.serial_no, m.status, m.customer_id, m.employee_id, c.name AS customer_name, e.name AS staff_name, m.updated_at',
            "$from WHERE $where", $params, ['name' => 'm.name', 'mac' => 'm.mac_address', 'make' => 'm.make', 'status' => 'm.status', 'updated' => 'm.updated_at'], 'updated', 'desc');
        Response::paginated(array_map(static fn(array $m): array => ['id' => (int)$m['id'], 'code' => $m['machine_id'], 'product_id' => $m['product_id'] !== null ? (int)$m['product_id'] : null, 'name' => $m['name'], 'make' => $m['make'], 'mac' => $m['mac_address'],
            'serial_no' => $m['serial_no'], 'status' => $m['status'], 'customer_id' => $m['customer_id'] !== null ? (int)$m['customer_id'] : null, 'customer_name' => $m['customer_name'], 'staff_name' => $m['staff_name'], 'updated_at' => $m['updated_at']], $rows), $page, 200, ['counts' => $counts]);
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    private function one(int $id): array
    {
        $p = Database::fetch('SELECT p.*, ' . Stock::onHandSql() . ' AS on_hand, ' . Stock::withStaffSql() . ' AS with_staff FROM products p WHERE p.id = ? AND p.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$p) Response::error('Item not found', 404);
        $t = Vv::tenant();
        // Everything that came in and went out, newest first, wherever it was recorded.
        $moves = Database::fetchAll(
            "SELECT * FROM (
                SELECT g.received_on AS d, g.created_at AS at, l.quantity AS q, 'Received' AS what, CONCAT_WS(' · ', g.grn_number, v.name) AS detail, CONCAT('/goods-receipt/', g.id) AS link
                  FROM mptv_goods_receipt_lines l JOIN mptv_goods_receipts g ON g.id = l.goods_receipt_id JOIN purchase_request_items i ON i.id = l.purchase_request_item_id JOIN purchase_requests q ON q.id = g.purchase_request_id LEFT JOIN mptv_vendors v ON v.id = q.vendor_id
                 WHERE i.product_id = ? AND g.tenant_id = ? AND g.status <> 'void'
                UNION ALL SELECT DATE(s.created_at), s.created_at, CASE s.direction WHEN 'in' THEN s.quantity ELSE -s.quantity END, CASE s.ref_type WHEN 'opening' THEN 'Added by hand' WHEN 'return' THEN 'Returned' ELSE 'Corrected' END, s.note, NULL FROM stock_movements s WHERE s.product_id = ? AND s.tenant_id = ?
                UNION ALL SELECT DATE(o.issued_at), o.issued_at, -o.qty_issued, 'Given to staff', CONCAT_WS(' · ', e.name, k.ticket_number), NULL FROM stock_issues o LEFT JOIN employees e ON e.id = o.employee_id LEFT JOIN tickets k ON k.id = o.ticket_id WHERE o.product_id = ? AND o.tenant_id = ? AND o.sale_id IS NULL
                UNION ALL SELECT DATE(o.updated_at), o.updated_at, o.qty_returned, 'Given back by staff', e.name, NULL FROM stock_issues o LEFT JOIN employees e ON e.id = o.employee_id WHERE o.product_id = ? AND o.tenant_id = ? AND o.qty_returned > 0
             ) moves ORDER BY at DESC LIMIT 60", [$id, $t, $id, $t, $id, $t, $id, $t]);
        return $this->format($p) + ['movements' => array_map(static fn(array $m): array => ['quantity' => (float)$m['q']] + $m, $moves),
            'states' => $p['is_serialised'] ? Vv::counts(Database::fetchAll('SELECT status AS k, COUNT(*) AS n FROM machines WHERE product_id = ? AND tenant_id = ? GROUP BY status', [$id, $t])) : null];
    }

    private function read(array $b, int $id = 0): array
    {
        $name = Vv::text($b, 'name', 'Name', 150, true);
        if (Database::fetch('SELECT id FROM products WHERE tenant_id = ? AND name = ? AND id <> ?', [Vv::tenant(), $name, $id])) Vv::fail('name', 'There is already an item with this name');
        $hsn = Vv::text($b, 'hsn_code', 'HSN code', 8);
        if ($hsn !== '' && !preg_match('/^\d{4,8}$/', $hsn)) Vv::fail('hsn_code', 'An HSN code has 4 to 8 digits');
        $kind = Vv::oneOf($b, 'kind', 'the kind of item', array_keys(Stock::KINDS), 'common');
        $gst = Vv::number($b, 'gst_rate', 'GST', 0, 100, false);
        return [
            'name' => $name, 'category' => Vv::text($b, 'type', 'Type', 80), 'kind' => $kind, 'is_serialised' => $kind === 'returnable' ? 1 : 0, 'unit' => $kind === 'returnable' ? 'Piece' : (Vv::text($b, 'unit', 'Unit', 30) ?: 'Piece'),
            'critical_level' => Vv::number($b, 'critical_level', 'Critical level', 0, 999999, false) ?? 0, 'buy_price' => Vv::money($b, 'buy_price', 'Buying price'), 'unit_price' => Vv::money($b, 'price', 'Selling price'),
            'gst_rate' => $gst, 'buy_gst_rate' => $gst, 'hsn_code' => $hsn, 'description' => Vv::text($b, 'note', 'Note', 500), 'is_active' => ($b['is_active'] ?? true) ? 1 : 0,
        ];
    }

    public function store(Request $r): void
    {
        $row = $this->read($r->body());
        [$id] = Mptv::insertProductWithItemCode(Vv::tenant(), $row + ['tenant_id' => Vv::tenant(), 'stock_qty' => 0]);
        Response::success($this->one($id), 'Item saved', 201);
    }

    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $new = $this->read($r->body(), $id);
        Vv::save(function () use ($r, $id, $new): void {
            $old = Vv::lock('products', $id, 'Item');
            if ((int)$old['is_serialised'] !== $new['is_serialised']) {
                $used = (float)$old['stock_qty'] != 0.0 || Database::fetch('SELECT 1 AS x FROM machines WHERE product_id = ? LIMIT 1', [$id]) || Database::fetch('SELECT 1 AS x FROM stock_issues WHERE product_id = ? LIMIT 1', [$id]);
                if ($used) Vv::fail('kind', 'This item already has stock, so it cannot change between returnable and counted. Add a new item instead.');
            }
            Database::update('products', $new, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Database::execute('UPDATE machines SET name = ?, item_type = ?, category = ?, unit_price = ?, buy_price = ?, gst_rate = ?, buy_gst_rate = ?, hsn_code = ? WHERE product_id = ? AND tenant_id = ?', [$new['name'], $new['name'], $new['category'], $new['unit_price'], $new['buy_price'], $new['gst_rate'], $new['buy_gst_rate'], $new['hsn_code'], $id, Vv::tenant()]);
            Vv::audit($r, 'item_edit', 'products', $id, array_intersect_key($old, $new), $new);
        });
        Response::success($this->one($id), 'Item saved');
    }

    /** Stock counted by hand: the opening stock, or a correction after counting. */
    public function addStock(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body();
        $why = Vv::oneOf($b, 'why', 'why', ['opening', 'correction'], 'opening');
        $note = Vv::text($b, 'note', 'Reason', 200, $why === 'correction');
        Vv::save(function () use ($r, $id, $b, $why, $note): void {
            $p = Vv::lock('products', $id, 'Item');
            if ($p['is_serialised']) {
                if ($why === 'correction') Response::error('An ONT or router is corrected one by one, on its own page', 409);
                $macs = array_values(array_filter(array_map('strval', (array)($b['macs'] ?? []))));
                if (!$macs) Vv::fail('macs', 'Enter the MAC of each one');
                if (count($macs) > 500) Vv::fail('macs', 'At most 500 at a time');
                $make = Vv::text($b, 'make', 'Make', 80, true); $seen = [];
                foreach ($macs as $m) {
                    $mac = Connections::mac(['macs' => $m], 'macs', true);
                    if (isset($seen[$mac])) Vv::fail('macs', "MAC $mac is in the list twice");
                    $seen[$mac] = true;
                    Stock::addUnit($p, $mac, $make, ['notes' => $note]);
                }
                Stock::note($r, $id, count($macs), 'opening', $note ?: 'Added by hand');
                return;
            }
            $qty = $b['quantity'] ?? '';
            if (!is_numeric($qty) || (float)$qty == 0.0 || (float)(int)$qty !== (float)$qty || abs((float)$qty) > 1000000) Vv::fail('quantity', 'Quantity must be a whole number');
            $qty = (int)$qty;
            if ($why === 'opening' && $qty < 0) Vv::fail('quantity', 'Quantity must be more than 0');
            $have = Stock::onHand($id);
            if ($have + $qty < 0) Vv::fail('quantity', 'Only ' . Stock::q($have) . ' in the store');
            Database::execute('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?', [$qty, $id]);
            Stock::note($r, $id, $qty, $why === 'opening' ? 'opening' : 'correction', $note ?: 'Added by hand');
            Vv::audit($r, 'stock_' . $why, 'products', $id, ['on_hand' => $have], ['on_hand' => $have + $qty, 'note' => $note]);
        });
        Response::success($this->one($id), 'Stock saved', 201);
    }

    public function destroy(Request $r): void
    {
        $id = (int)$r->param('id'); $p = Vv::find('products', $id, 'Item');
        foreach (['machines', 'stock_issues', 'purchase_request_items', 'mptv_sale_items', 'ticket_materials', 'stock_movements', 'customer_items'] as $t) {
            if (Database::fetch("SELECT 1 AS x FROM `$t` WHERE product_id = ? LIMIT 1", [$id])) Response::error("{$p['name']} has been used, so it cannot be deleted. Mark it as not in use instead.", 409);
        }
        if ((float)$p['stock_qty'] != 0.0) Response::error("{$p['name']} still has stock", 409);
        Database::execute('DELETE FROM products WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
        Response::success(null, 'Item deleted');
    }

    private function format(array $p): array
    {
        $on = round((float)($p['on_hand'] ?? 0), 3); $level = (float)$p['critical_level'];
        return ['id' => (int)$p['id'], 'sku' => $p['sku'], 'name' => $p['name'], 'type' => $p['category'], 'kind' => $p['kind'], 'unit' => $p['unit'] ?: 'Piece', 'serialised' => (bool)$p['is_serialised'], 'critical_level' => $level, 'buy_price' => (float)$p['buy_price'], 'price' => (float)$p['unit_price'],
            'gst_rate' => $p['gst_rate'] !== null ? (float)$p['gst_rate'] : null, 'hsn_code' => $p['hsn_code'], 'note' => $p['description'], 'is_active' => (bool)$p['is_active'], 'on_hand' => $on, 'with_staff' => round((float)($p['with_staff'] ?? 0), 3),
            'level' => $on <= 0 ? 'none' : ($level > 0 && $on <= $level ? 'low' : 'ok')];
    }
}
