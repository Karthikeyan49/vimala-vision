<?php
declare(strict_types=1);

/**
 * Store: Returns. An old item is "return pending" in the technician's name until the store receives it. Then it goes back
 * on the shelf, to service, back to the supplier at half price, or it is scrapped.
 */
class AdminReturnController
{
    private const FROM = 'FROM item_returns x LEFT JOIN employees e ON e.id = x.employee_id LEFT JOIN customers c ON c.id = x.customer_id LEFT JOIN customer_connections k ON k.id = x.connection_id LEFT JOIN tickets t ON t.id = x.ticket_id LEFT JOIN products p ON p.id = x.product_id LEFT JOIN machines m ON m.id = x.machine_id LEFT JOIN mptv_vendors v ON v.id = x.vendor_id LEFT JOIN users u ON u.user_id = x.received_by WHERE x.tenant_id = ?';
    private const COLUMNS = 'x.*, e.name AS staff, c.name AS customer_name, k.service, k.user_ref, t.ticket_number, p.name AS product_name, p.is_serialised, COALESCE(NULLIF(m.buy_price, 0), p.buy_price, 0) AS buy_price, v.name AS vendor_name, u.name AS receiver';
    private const CONDITIONS = ['working', 'not_working', 'damaged'];
    private const NEXT = ['in_stock', 'in_service', 'exchanged', 'scrapped'];

    public function index(Request $r): void
    {
        $w = self::FROM; $p = [Vv::tenant()];
        if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND x.employee_id = ?'; $p[] = $e; }
        if (in_array($s = (string)$r->query('reason', ''), ['replacement', 'epon_gpon', 'recovery', 'shifting', 'other'], true)) { $w .= ' AND x.reason = ?'; $p[] = $s; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (x.return_no LIKE ? OR x.item_name LIKE ? OR x.mac LIKE ? OR x.make LIKE ? OR c.name LIKE ? OR e.name LIKE ? OR t.ticket_number LIKE ?)'; array_push($p, $l, $l, $l, $l, $l, $l, $l); }
        $counts = Vv::counts(Database::fetchAll("SELECT x.status AS k, COUNT(*) AS n $w GROUP BY x.status", $p)); $counts['done'] = ($counts['in_stock'] ?? 0) + ($counts['exchanged'] ?? 0) + ($counts['scrapped'] ?? 0);
        $tab = (string)$r->query('status', 'pending');
        if ($tab === 'done') $w .= " AND x.status IN ('in_stock','exchanged','scrapped')"; elseif (in_array($tab, ['pending', ...self::NEXT], true)) { $w .= ' AND x.status = ?'; $p[] = $tab; }
        [$rows, $page] = ListQuery::run($r, self::COLUMNS, $w, $p, ['number' => 'x.id', 'staff' => 'e.name', 'item' => 'x.item_name', 'customer' => 'c.name'], 'number', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['counts' => $counts]);
    }

    private static function format(array $x): array
    {
        $int = static fn($v) => $v === null ? null : (int)$v;
        return ['id' => (int)$x['id'], 'return_no' => $x['return_no'], 'status' => $x['status'], 'reason' => $x['reason'], 'item_name' => $x['item_name'], 'make' => $x['make'], 'mac' => $x['mac'], 'qty' => (float)$x['qty'], 'uom' => $x['uom'], 'product_id' => $int($x['product_id']), 'product_name' => $x['product_name'], 'serialised' => $x['is_serialised'] === null ? null : (bool)$x['is_serialised'], 'machine_id' => $int($x['machine_id']),
            'employee_id' => $int($x['employee_id']), 'staff' => $x['staff'], 'customer_id' => $int($x['customer_id']), 'customer_name' => $x['customer_name'], 'service' => $x['service'], 'user_ref' => $x['user_ref'], 'ticket_id' => $int($x['ticket_id']), 'ticket_number' => $x['ticket_number'], 'condition' => $x['item_condition'], 'received_mac' => $x['received_mac'], 'mac_differs' => $x['received_mac'] !== '' && $x['mac'] !== '' && $x['received_mac'] !== $x['mac'],
            'received_at' => $x['received_at'], 'receiver' => $x['receiver'], 'vendor_id' => $int($x['vendor_id']), 'vendor_name' => $x['vendor_name'], 'sent_on' => $x['sent_on'], 'amount' => (float)$x['amount'], 'half_price' => round((float)$x['buy_price'] / 2, 2), 'done_on' => $x['done_on'], 'note' => $x['note'], 'created_at' => $x['created_at'], 'days' => Vv::days(substr($x['created_at'], 0, 10), date('Y-m-d'))];
    }

    private static function one(int $id): array
    {
        $x = Database::fetch('SELECT ' . self::COLUMNS . ' ' . self::FROM . ' AND x.id = ?', [Vv::tenant(), $id]);
        if (!$x) Response::error('Return not found', 404);
        return self::format($x) + ['history' => $x['machine_id'] ? self::where((int)$x['machine_id']) : []];
    }

    /** Where one ONT or router has been. */
    public static function where(int $machineId): array
    {
        $out = Database::fetchAll('SELECT h.id, h.what, h.ref, h.note, h.done_by, h.created_at, e.name AS staff, c.name AS customer_name, h.customer_id FROM unit_history h LEFT JOIN employees e ON e.id = h.employee_id LEFT JOIN customers c ON c.id = h.customer_id WHERE h.machine_id = ? AND h.tenant_id = ? ORDER BY h.id DESC', [$machineId, Vv::tenant()]);
        // Buying and selling are kept in their own records.
        $blank = ['note' => '', 'done_by' => '', 'staff' => null, 'customer_name' => null, 'customer_id' => null];
        foreach (Database::fetchAll("SELECT s.id, s.sale_code, s.created_at, s.customer_id, c.name FROM mptv_sale_items li JOIN mptv_sales s ON s.id = li.sale_id LEFT JOIN customers c ON c.id = s.customer_id WHERE li.unit_id = ? AND s.tenant_id = ? AND s.status <> 'void'", [$machineId, Vv::tenant()]) as $s) $out[] = ['id' => "s{$s['id']}", 'what' => 'sold', 'ref' => $s['sale_code'], 'created_at' => $s['created_at'], 'customer_id' => $s['customer_id'], 'customer_name' => $s['name']] + $blank;
        $g = Database::fetch('SELECT g.id, g.grn_number, g.created_at, v.name FROM machines m JOIN mptv_goods_receipts g ON g.id = m.goods_receipt_id LEFT JOIN purchase_requests q ON q.id = g.purchase_request_id LEFT JOIN mptv_vendors v ON v.id = q.vendor_id WHERE m.id = ?', [$machineId]);
        if ($g) $out[] = ['id' => 'g', 'what' => 'received', 'ref' => $g['grn_number'], 'note' => $g['name'] ? "Bought from {$g['name']}" : '', 'created_at' => $g['created_at']] + $blank;
        usort($out, static fn(array $a, array $b): int => $b['created_at'] <=> $a['created_at']);
        return $out;
    }

    public function show(Request $r): void { Response::success(self::one((int)$r->param('id'))); }

    /** Something that came to the store without a ticket: a customer brings an old ONT. */
    public function store(Request $r): void
    {
        $b = $r->body(); $k = Vv::id($b, 'connection_id', 'the customer'); $k = $k ? Connections::one($k) : null;
        $e = Vv::id($b, 'employee_id', 'the staff'); if ($e) Vv::find('employees', $e, 'Employee');
        $p = Vv::find('products', Vv::id($b, 'product_id', 'the item', true), 'Item');
        $mac = $p['is_serialised'] ? Connections::mac($b, 'mac', true) : ''; $qty = $p['is_serialised'] ? 1.0 : (float)Vv::number($b, 'qty', 'Quantity', 0.001, 99999);
        $id = Vv::save(function () use ($r, $b, $k, $e, $p, $mac, $qty): int {
            $unit = $mac !== '' ? Database::fetch('SELECT * FROM machines WHERE tenant_id = ? AND mac_address = ? LIMIT 1 FOR UPDATE', [Vv::tenant(), $mac]) : null;
            if ($unit && $unit['status'] === 'in_stock') Response::error("MAC $mac is in the store already", 409);
            if ($unit && $unit['status'] === 'issued') Response::error("MAC $mac is with a technician and not used yet. Take it back as an unused item.", 409);
            if ($unit && $unit['status'] === 'returned') Response::error("MAC $mac is waiting as a return already", 409);
            return Materials::expect($r, ['staff' => array_filter([$e]), 'customer_id' => $k['customer_id'] ?? null, 'connection_id' => $k['id'] ?? null], $unit ?: null, ['item_name' => $p['name'], 'product_id' => (int)$p['id'], 'make' => Vv::text($b, 'make', 'Make', 80) ?: ($unit['make'] ?? ''), 'mac' => $mac, 'qty' => $qty, 'uom' => (string)$p['unit'], 'reason' => Vv::oneOf($b, 'reason', 'the reason', ['replacement', 'epon_gpon', 'recovery', 'shifting', 'other'], 'other'), 'note' => Vv::text($b, 'note', 'Note', 500)]);
        });
        if (Vv::flag($b, 'receive')) $this->take($r, $id, $b);
        Response::success(self::one($id), 'Return saved', 201);
    }

    /** The item is on the store's table. Its MAC is read off it and compared. */
    public function receive(Request $r): void { $id = (int)$r->param('id'); $this->take($r, $id, $r->body()); Response::success(self::one($id), 'Received'); }

    private function take(Request $r, int $id, array $b): void
    {
        $cond = Vv::oneOf($b, 'condition', 'the condition', self::CONDITIONS); $next = Vv::oneOf($b, 'next', 'what to do next', self::NEXT); $note = Vv::text($b, 'note', 'Note', 500);
        $seen = Connections::mac($b, 'received_mac');
        Vv::save(function () use ($r, $id, $b, $cond, $next, $note, $seen): void {
            $x = Vv::lock('item_returns', $id, 'Return');
            if ($x['status'] !== 'pending') Response::error('This item was received already', 409);
            if ($x['mac'] !== '' && $seen === '') Vv::fail('received_mac', 'Read the MAC off the item');
            if ($x['mac'] !== '' && $seen !== $x['mac']) Vv::warn($b, "This is another one: MAC $seen came back, but {$x['mac']} was expected.");
            if ($next === 'in_stock' && $cond !== 'working') Vv::fail('next', 'Only a working item goes back on the shelf');
            Database::update('item_returns', ['item_condition' => $cond, 'received_mac' => $seen, 'received_at' => date('Y-m-d H:i:s'), 'received_by' => Vv::userId($r), 'note' => $note ?: $x['note']], ['id' => $id]);
            $this->move($r, $id, $next, $b);
            if ($x['ticket_id']) $this->closeRecovery($r, (int)$x['ticket_id']);
        });
    }

    /** Back from the service centre. */
    public function back(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body(); $next = Vv::oneOf($b, 'next', 'what to do next', ['in_stock', 'exchanged', 'scrapped']);
        Vv::save(function () use ($r, $id, $b, $next): void {
            $x = Vv::lock('item_returns', $id, 'Return');
            if ($x['status'] !== 'in_service') Response::error('This item is not in service', 409);
            if ($n = Vv::text($b, 'note', 'Note', 500)) Database::update('item_returns', ['note' => mb_substr(trim($x['note'] . "\n" . $n), 0, 500)], ['id' => $id]);
            $this->move($r, $id, $next, $b);
        });
        Response::success(self::one($id), 'Saved');
    }

    private function move(Request $r, int $id, string $next, array $b): void
    {
        $x = Vv::lock('item_returns', $id, 'Return'); $today = date('Y-m-d'); $new = ['status' => $next];
        $unit = $x['machine_id'] ? Vv::lock('machines', (int)$x['machine_id'], 'ONT or router') : null;
        $vendor = in_array($next, ['in_service', 'exchanged'], true) ? Vv::id($b, 'vendor_id', 'the supplier or service centre', $next === 'exchanged') : null; if ($vendor) Vv::find('mptv_vendors', $vendor, 'Supplier');
        if ($vendor) $new['vendor_id'] = $vendor;
        if ($next === 'in_service') $new['sent_on'] = $today; else $new['done_on'] = $today;
        if ($next === 'in_stock') {
            // An item from before this system has no record in the store yet: the store says which item it is.
            $pid = (int)($x['product_id'] ?? 0) ?: (int)Vv::id($b, 'product_id', 'which item of the store it is', true); $p = Vv::lock('products', $pid, 'Item'); $new['product_id'] = $pid;
            if ($p['is_serialised']) {
                $mac = $x['received_mac'] ?: $x['mac'];
                if ($unit && $unit['mac_address'] === $mac) Database::update('machines', ['status' => 'in_stock', 'employee_id' => null, 'customer_id' => null, 'connection_id' => null], ['id' => (int)$unit['id']]);
                else {
                    if ($mac === '') Vv::fail('received_mac', 'The MAC is needed to put it back');
                    // Another one came back than expected: that one goes on the shelf, the missing one stays missing.
                    $other = Database::fetch('SELECT * FROM machines WHERE tenant_id = ? AND mac_address = ? LIMIT 1', [Vv::tenant(), $mac]);
                    if ($other && $other['status'] === 'in_stock') Response::error("MAC $mac is in the store already", 409);
                    if ($other) { Database::update('machines', ['status' => 'in_stock', 'employee_id' => null, 'customer_id' => null, 'connection_id' => null], ['id' => (int)$other['id']]); $new['machine_id'] = (int)$other['id']; }
                    else $new['machine_id'] = Stock::addUnit($p, $mac, $x['make'] ?: 'Not known', ['notes' => 'Came back from a customer']);
                }
            } else {
                Database::execute('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?', [$x['qty'], $pid]);
                Stock::note($r, $pid, (float)$x['qty'], 'return', "{$x['return_no']}: back in the store", $id);
            }
        } elseif ($unit) Database::update('machines', ['status' => $next === 'in_service' ? 'under_repair' : $next, 'employee_id' => null], ['id' => (int)$unit['id']]);
        if ($next === 'exchanged') {
            $new['amount'] = Vv::money($b, 'amount', 'Amount given for it');
            if ($new['amount'] > 0) VendorLedger::post(Vv::tenant(), $vendor, 'adjustment', -$new['amount'], $today, ['reference' => $x['return_no'], 'notes' => "{$x['item_name']} {$x['mac']} given back"]);
        }
        Database::update('item_returns', $new, ['id' => $id]);
        $mid = $new['machine_id'] ?? $x['machine_id'];
        if ($mid) Materials::log($r, (int)$mid, ['in_stock' => 'back_in_stock', 'in_service' => 'to_service', 'exchanged' => 'exchanged', 'scrapped' => 'scrapped'][$next], null, null, $x['return_no'], Vv::text($b, 'note', 'Note', 255));
        Vv::audit($r, $next, 'item_returns', $id, ['status' => $x['status']], $new);
    }

    /** The recovery ticket closes with its last item. */
    private function closeRecovery(Request $r, int $ticketId): void
    {
        $t = Vv::lock('tickets', $ticketId, 'Ticket');
        if ($t['kind'] !== 'recovery' || $t['status'] !== 'fixed' || Database::fetch("SELECT id FROM item_returns WHERE ticket_id = ? AND status = 'pending' LIMIT 1", [$ticketId])) return;
        Database::update('tickets', ['status' => 'closed', 'closed_at' => date('Y-m-d H:i:s')], ['id' => $ticketId]);
        Tickets::log($ticketId, 'The store received every item', Vv::userName($r));
    }

    /** One ONT or router, found by its MAC, with everywhere it has been. */
    public function unit(Request $r): void
    {
        $m = Database::fetch("SELECT m.id, m.machine_id AS code, m.product_id, COALESCE(p.name, m.name) AS name, m.make, m.mac_address AS mac, m.status, m.customer_id, c.name AS customer_name, e.name AS staff, k.service, k.user_ref, m.created_at FROM machines m LEFT JOIN products p ON p.id = m.product_id LEFT JOIN customers c ON c.id = m.customer_id LEFT JOIN employees e ON e.id = m.employee_id LEFT JOIN customer_connections k ON k.id = m.connection_id WHERE m.id = ? AND m.tenant_id = ? AND m.inventory_class = 'stock'", [(int)$r->param('id'), Vv::tenant()]);
        if (!$m) Response::error('Not found', 404);
        Response::success(['id' => (int)$m['id'], 'product_id' => $m['product_id'] === null ? null : (int)$m['product_id'], 'customer_id' => $m['customer_id'] === null ? null : (int)$m['customer_id']] + $m + ['history' => self::where((int)$m['id'])]);
    }
}
