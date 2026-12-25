<?php
declare(strict_types=1);

/**
 * Items on their way: from the store to a person (indent), from the person to a customer (used on a job), and back
 * (return). Counted items move as quantities in `stock_issues`; an ONT or router moves as itself, by its MAC.
 */
final class Materials
{
    public const REASONS = ['new' => 'New connection', 'replacement' => 'Replacement', 'epon_gpon' => 'EPON to GPON', 'shifting' => 'Shifting', 'general' => 'General work'];

    // ── What the forms send ───────────────────────────────────────────────────

    /** Lines of items: [{product_id, qty, machine_id|mac}]. Each ONT or router is its own line. */
    public static function readLines(array $b, string $key = 'items', bool $needUnits = false, bool $required = true): array
    {
        $out = []; $seen = [];
        foreach ((array)($b[$key] ?? []) as $i => $l) {
            if (!is_array($l) || empty($l['product_id'])) continue;
            $p = Vv::find('products', (int)$l['product_id'], 'Item');
            $n = $i + 1;
            if (!is_numeric($l['qty'] ?? null) || (float)$l['qty'] <= 0 || (float)$l['qty'] > 99999) Vv::fail($key, "Line $n: enter the quantity of {$p['name']}");
            $qty = round((float)$l['qty'], 3);
            if (!$p['is_serialised']) { $out[] = ['product' => $p, 'qty' => $qty, 'unit' => null]; continue; }
            if (floor($qty) !== $qty) Vv::fail($key, "Line $n: {$p['name']} is counted in whole pieces");
            $unit = null;
            if (!empty($l['machine_id'])) $unit = Vv::find('machines', (int)$l['machine_id'], 'ONT or router');
            elseif (!empty($l['mac'])) {
                $mac = Connections::mac(['mac' => $l['mac']]);
                $unit = Database::fetch('SELECT * FROM machines WHERE mac_address = ? AND tenant_id = ? LIMIT 1', [$mac, Vv::tenant()]);
                if (!$unit) Vv::fail($key, "Line $n: MAC $mac is not in the store's list");
            }
            if (!$unit) {
                if ($needUnits) Vv::fail($key, "Line $n: choose the MAC of each {$p['name']}");
                $out[] = ['product' => $p, 'qty' => $qty, 'unit' => null]; continue;
            }
            if ((int)$unit['product_id'] !== (int)$p['id']) Vv::fail($key, "Line $n: MAC {$unit['mac_address']} is not a {$p['name']}");
            if (isset($seen[$unit['id']])) Vv::fail($key, "MAC {$unit['mac_address']} is entered twice");
            $seen[$unit['id']] = true;
            $out[] = ['product' => $p, 'qty' => 1.0, 'unit' => $unit];
        }
        if (!$out && $required) Vv::fail($key, 'Add at least one item');
        return $out;
    }

    // ── Asking and giving ─────────────────────────────────────────────────────

    /** A new indent, not given out yet. $d: employee_id, customer_id, connection_id, ticket_id, job_id, reason, note. */
    public static function request(Request $r, array $d, array $lines): int
    {
        return (int)Vv::save(function () use ($r, $d, $lines): int {
            [$id] = Mptv::insertWithCode('indents', 'indent_no', 'IND', Vv::tenant(), $d + ['tenant_id' => Vv::tenant(), 'status' => 'requested', 'created_by' => Vv::userId($r)]);
            foreach ($lines as $l) Database::insert('indent_items', ['tenant_id' => Vv::tenant(), 'indent_id' => $id, 'product_id' => (int)$l['product']['id'], 'qty' => $l['qty'], 'machine_id' => $l['unit']['id'] ?? null, 'mac' => $l['unit']['mac_address'] ?? '']);
            return $id;
        });
    }

    /** Gives the items to the person. The balance goes down now, and each ONT or router is in their name. */
    public static function issue(Request $r, int $id, array $lines): void
    {
        Vv::save(function () use ($r, $id, $lines): void {
            $i = Vv::lock('indents', $id, 'Indent');
            if ($i['status'] !== 'requested') Response::error('This indent is ' . $i['status'] . ' already', 409);
            Database::execute('DELETE FROM indent_items WHERE indent_id = ?', [$id]);
            foreach ($lines as $l) {
                $p = $l['product']; $u = $l['unit'];
                if ($p['is_serialised']) {
                    if (!$u) Vv::fail('items', "Choose the MAC of each {$p['name']}");
                    $u = self::holdUnit((int)$u['id']);
                    Database::update('machines', ['status' => 'issued', 'employee_id' => (int)$i['employee_id'], 'customer_id' => null, 'connection_id' => null], ['id' => (int)$u['id']]);
                    self::log($r, (int)$u['id'], 'issued', (int)$i['employee_id'], $i['customer_id'] ? (int)$i['customer_id'] : null, $i['indent_no']);
                } else {
                    Stock::take((int)$p['id'], $l['qty']);
                    Database::insert('stock_issues', ['tenant_id' => Vv::tenant(), 'product_id' => (int)$p['id'], 'employee_id' => (int)$i['employee_id'], 'ticket_id' => $i['ticket_id'], 'job_id' => $i['job_id'], 'indent_id' => $id, 'qty_issued' => $l['qty'], 'uom' => (string)$p['unit'], 'issued_at' => date('Y-m-d H:i:s')]);
                }
                Database::insert('indent_items', ['tenant_id' => Vv::tenant(), 'indent_id' => $id, 'product_id' => (int)$p['id'], 'qty' => $l['qty'], 'qty_issued' => $l['qty'], 'machine_id' => $u['id'] ?? null, 'mac' => $u['mac_address'] ?? '']);
            }
            Database::update('indents', ['status' => 'issued', 'issued_by' => Vv::userId($r), 'issued_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            if ($i['job_id']) Jobs::materialsGiven($r, (int)$i['job_id'], $i['indent_no']);
            if ($i['ticket_id']) Tickets::log((int)$i['ticket_id'], "Items given out: {$i['indent_no']}", Vv::userName($r));
            Vv::audit($r, 'issue', 'indents', $id, null, ['lines' => count($lines)]);
        });
    }

    /** On the shelf, and not promised to a sale. */
    private static function holdUnit(int $id): array
    {
        $u = Vv::lock('machines', $id, 'ONT or router');
        if ($u['status'] !== 'in_stock') Response::error("MAC {$u['mac_address']} is not in the store now", 409);
        if (Database::fetch("SELECT 1 AS x FROM mptv_sale_items li JOIN mptv_sales s ON s.id = li.sale_id WHERE li.unit_id = ? AND s.status <> 'void' AND li.released_at IS NULL LIMIT 1", [$id])) Response::error("MAC {$u['mac_address']} is on a sale", 409);
        return $u;
    }

    /** Everything a person has with them now. */
    public static function held(int $employeeId): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT p.id, p.name, p.unit, p.kind, SUM(i.qty_issued - i.qty_returned - i.qty_consumed) AS qty FROM stock_issues i JOIN products p ON p.id = i.product_id WHERE i.tenant_id = ? AND i.employee_id = ? AND i.closed_at IS NULL GROUP BY p.id, p.name, p.unit, p.kind HAVING qty > 0 ORDER BY p.name', [Vv::tenant(), $employeeId]) as $x) {
            $out[] = ['product_id' => (int)$x['id'], 'name' => $x['name'], 'unit' => $x['unit'], 'kind' => $x['kind'], 'serialised' => false, 'qty' => (float)$x['qty'], 'machine_id' => null, 'make' => '', 'mac' => ''];
        }
        foreach (Database::fetchAll("SELECT m.id, m.product_id, COALESCE(p.name, m.name) AS name, p.unit, m.make, m.mac_address FROM machines m LEFT JOIN products p ON p.id = m.product_id WHERE m.tenant_id = ? AND m.employee_id = ? AND m.status = 'issued' AND m.inventory_class = 'stock' ORDER BY name, m.id", [Vv::tenant(), $employeeId]) as $x) {
            $out[] = ['product_id' => (int)$x['product_id'], 'name' => $x['name'], 'unit' => $x['unit'] ?: 'Piece', 'kind' => 'returnable', 'serialised' => true, 'qty' => 1.0, 'machine_id' => (int)$x['id'], 'make' => $x['make'], 'mac' => $x['mac_address']];
        }
        return $out;
    }

    // ── Using on a job ────────────────────────────────────────────────────────

    /**
     * Writes down what was used at a customer. What the staff hold is taken from their name; anything more waits for the
     * store's approval before the stock goes down. $c: staff (ids, the first did it), ticket_id, job_id, customer_id,
     * connection_id, reason, free, amount.
     */
    public static function use(Request $r, array $c, array $lines): void
    {
        foreach ($lines as $l) {
            $p = $l['product']; $u = $l['unit'];
            $row = ['tenant_id' => Vv::tenant(), 'ticket_id' => $c['ticket_id'] ?? null, 'job_id' => $c['job_id'] ?? null, 'employee_id' => $c['staff'][0] ?? null, 'recorded_by' => $c['staff'][0] ?? null, 'product_id' => (int)$p['id'], 'item_kind' => $p['is_serialised'] ? 'serial' : 'stock', 'uom' => (string)$p['unit']];
            if ($p['is_serialised']) {
                if (!$u) Vv::fail('items', "Choose the MAC of the {$p['name']}");
                $u = Vv::lock('machines', (int)$u['id'], 'ONT or router');
                if ($u['status'] !== 'issued' || !in_array((int)$u['employee_id'], $c['staff'], true)) Response::error("MAC {$u['mac_address']} is not with the staff on this job. The store gives it to them first.", 409);
                self::place($r, $u, $p, $c);
                Database::insert('ticket_materials', $row + ['quantity' => 1, 'status' => 'approved', 'approved_at' => date('Y-m-d H:i:s'), 'consumed_machine_ids' => json_encode([(int)$u['id']]), 'notes' => $u['mac_address']]);
                continue;
            }
            $left = self::consume($c['staff'], (int)$p['id'], $l['qty'], $c);
            $had = round($l['qty'] - $left, 3);
            if ($had > 0) { $m = Database::insert('ticket_materials', $row + ['quantity' => $had, 'status' => 'approved', 'approved_at' => date('Y-m-d H:i:s')]); self::onCard($r, $c, $p, $had, null, $m); }
            if ($left > 0) { $m = Database::insert('ticket_materials', $row + ['quantity' => $left, 'status' => 'pending']); self::onCard($r, $c, $p, $left, null, $m); }
        }
    }

    /** Takes a quantity from what these people hold, this job's own items first, then the oldest. Returns what they did not have. */
    private static function consume(array $staff, int $productId, float $qty, array $c): float
    {
        if (!$staff) return $qty;
        $in = implode(',', array_map('intval', $staff));
        $rows = Database::fetchAll("SELECT * FROM stock_issues WHERE tenant_id = ? AND product_id = ? AND employee_id IN ($in) AND closed_at IS NULL ORDER BY (COALESCE(ticket_id, 0) = ? OR COALESCE(job_id, 0) = ?) DESC, id FOR UPDATE", [Vv::tenant(), $productId, (int)($c['ticket_id'] ?? 0) ?: -1, (int)($c['job_id'] ?? 0) ?: -1]);
        foreach ($rows as $i) {
            if ($qty <= 0) break;
            $has = round($i['qty_issued'] - $i['qty_returned'] - $i['qty_consumed'], 3); $n = min($has, $qty);
            if ($n <= 0) continue;
            $qty = round($qty - $n, 3);
            Database::update('stock_issues', ['qty_consumed' => round($i['qty_consumed'] + $n, 3), 'closed_at' => $n >= $has ? date('Y-m-d H:i:s') : null], ['id' => (int)$i['id']]);
        }
        return $qty;
    }

    /** An ONT or router now stands at the customer. The one it replaces is asked back. */
    private static function place(Request $r, array $u, array $p, array $c): void
    {
        $kid = $c['connection_id'] ?? null; $k = $kid ? Vv::lock('customer_connections', $kid, 'Connection') : null;
        if ($k && in_array($c['reason'], ['replacement', 'epon_gpon'], true)) self::askBack($r, $k, $c, (int)$u['id'], (int)$p['id']);
        Database::update('machines', ['status' => 'active', 'employee_id' => null, 'customer_id' => $c['customer_id'], 'connection_id' => $kid, 'installed_date' => date('Y-m-d')], ['id' => (int)$u['id']]);
        self::log($r, (int)$u['id'], 'installed', $c['staff'][0] ?? null, $c['customer_id'], self::refOf($c), self::REASONS[$c['reason']] ?? '');
        self::onCard($r, $c, $p, 1, $u, null);
        // The connection shows the ONT; a router behind it does not take its place.
        if ($k && (strcasecmp((string)$p['category'], 'Router') !== 0 || $k['mac'] === '')) Database::update('customer_connections', ['make' => $u['make'], 'mac' => $u['mac_address']] + ($c['reason'] === 'epon_gpon' ? ['technology' => 'GPON'] : []), ['id' => $kid]);
    }

    /** The old piece is in the technician's name until the store receives it. */
    private static function askBack(Request $r, array $k, array $c, int $newUnit, int $productId): void
    {
        $old = Database::fetch("SELECT m.* FROM machines m LEFT JOIN products p ON p.id = m.product_id WHERE m.tenant_id = ? AND m.connection_id = ? AND m.status = 'active' AND m.id <> ? ORDER BY m.product_id = ? DESC, m.mac_address = ? DESC, m.id DESC LIMIT 1 FOR UPDATE", [Vv::tenant(), (int)$k['id'], $newUnit, $productId, $k['mac']]);
        if (!$old && $k['mac'] === '') return;
        self::expect($r, $c, $old ?: null, ['item_name' => $old ? ($old['name'] ?: 'ONT') : 'ONT', 'make' => $old['make'] ?? $k['make'], 'mac' => $old['mac_address'] ?? $k['mac'], 'product_id' => $old['product_id'] ?? null, 'reason' => $c['reason']]);
    }

    /** One return waiting for the store. $unit: the store's own record of it, when there is one. */
    public static function expect(Request $r, array $c, ?array $unit, array $d): int
    {
        $staff = $c['staff'][0] ?? null;
        [$id, $no] = Mptv::insertWithCode('item_returns', 'return_no', 'RET', Vv::tenant(), $d + ['tenant_id' => Vv::tenant(), 'employee_id' => $staff, 'customer_id' => $c['customer_id'] ?? null, 'connection_id' => $c['connection_id'] ?? null, 'ticket_id' => $c['ticket_id'] ?? null, 'job_id' => $c['job_id'] ?? null, 'machine_id' => $unit['id'] ?? null, 'status' => 'pending', 'created_by' => Vv::userId($r)]);
        if ($unit) {
            Database::update('machines', ['status' => 'returned', 'employee_id' => $staff, 'customer_id' => null, 'connection_id' => null], ['id' => (int)$unit['id']]);
            self::log($r, (int)$unit['id'], 'taken_back', $staff, $c['customer_id'] ?? null, $no);
        }
        if (!empty($c['customer_id'])) Database::insert('customer_items', ['tenant_id' => Vv::tenant(), 'customer_id' => $c['customer_id'], 'connection_id' => $c['connection_id'] ?? null, 'direction' => 'returned', 'reason' => $d['reason'], 'product_id' => $d['product_id'] ?? null, 'machine_id' => $unit['id'] ?? null, 'item_name' => $d['item_name'], 'make' => $d['make'] ?? '', 'mac' => $d['mac'] ?? '', 'qty' => $d['qty'] ?? 1, 'uom' => $d['uom'] ?? 'Piece', 'is_free' => 0,
            'ticket_id' => $c['ticket_id'] ?? null, 'job_id' => $c['job_id'] ?? null, 'employee_id' => $staff, 'on_date' => date('Y-m-d'), 'created_by' => Vv::userId($r)]);
        return $id;
    }

    /** On the customer's card: items kept at the customer. Tape and sleeves used on the way are not. */
    private static function onCard(Request $r, array $c, array $p, float $qty, ?array $u, ?int $materialId): void
    {
        if (empty($c['customer_id']) || $p['kind'] === 'common') return;
        Database::insert('customer_items', ['tenant_id' => Vv::tenant(), 'customer_id' => $c['customer_id'], 'connection_id' => $c['connection_id'] ?? null, 'direction' => 'given', 'reason' => $c['reason'], 'product_id' => (int)$p['id'], 'machine_id' => $u['id'] ?? null, 'item_name' => $p['name'], 'make' => $u['make'] ?? '', 'mac' => $u['mac_address'] ?? '', 'qty' => $qty, 'uom' => (string)$p['unit'],
            'is_free' => empty($c['charged']) ? 1 : 0, 'ticket_id' => $c['ticket_id'] ?? null, 'job_id' => $c['job_id'] ?? null, 'employee_id' => $c['staff'][0] ?? null, 'on_date' => date('Y-m-d'), 'created_by' => Vv::userId($r)] + ($materialId ? ['material_id' => $materialId] : []));
    }

    private static function refOf(array $c): string
    {
        if (!empty($c['ticket_id'])) return (string)(Database::fetch('SELECT ticket_number AS n FROM tickets WHERE id = ?', [$c['ticket_id']])['n'] ?? '');
        if (!empty($c['job_id'])) return (string)(Database::fetch('SELECT job_no AS n FROM connection_jobs WHERE id = ?', [$c['job_id']])['n'] ?? '');
        return '';
    }

    // ── Approving what was used without an indent ─────────────────────────────

    public static function approve(Request $r, int $id): void
    {
        Vv::save(function () use ($r, $id): void {
            $m = Vv::lock('ticket_materials', $id, 'Item');
            if ($m['status'] !== 'pending') Response::error('This item is ' . ($m['status'] === 'approved' ? 'approved' : 'sent back') . ' already', 409);
            $me = Vv::employeeId($r);
            if ($me !== null && $me === (int)$m['employee_id']) Response::error('Somebody else approves what you used', 403);
            Stock::take((int)$m['product_id'], (float)$m['quantity']);
            $issue = Database::insert('stock_issues', ['tenant_id' => Vv::tenant(), 'product_id' => $m['product_id'], 'employee_id' => (int)$m['employee_id'], 'ticket_id' => $m['ticket_id'], 'job_id' => $m['job_id'], 'qty_issued' => $m['quantity'], 'qty_consumed' => $m['quantity'], 'uom' => $m['uom'], 'issued_at' => date('Y-m-d H:i:s'), 'closed_at' => date('Y-m-d H:i:s'), 'ticket_material_id' => $id]);
            Database::update('ticket_materials', ['status' => 'approved', 'approved_by' => $me, 'approved_at' => date('Y-m-d H:i:s'), 'stock_issue_id' => $issue], ['id' => $id]);
            Vv::audit($r, 'approve', 'ticket_materials', $id, ['status' => 'pending'], ['status' => 'approved']);
        });
    }

    public static function sendBack(Request $r, int $id, string $reason): void
    {
        Vv::save(function () use ($r, $id, $reason): void {
            $m = Vv::lock('ticket_materials', $id, 'Item');
            if ($m['status'] !== 'pending') Response::error('Only an item that waits for approval can be sent back', 409);
            Database::update('ticket_materials', ['status' => 'rejected', 'reject_reason' => $reason], ['id' => $id]);
            Database::execute('DELETE FROM customer_items WHERE material_id = ?', [$id]);
            $p = Vv::find('products', (int)$m['product_id'], 'Item');
            if ($m['ticket_id']) Tickets::log((int)$m['ticket_id'], "{$p['name']}: sent back by the store: $reason", Vv::userName($r));
            if ($m['job_id']) Jobs::log((int)$m['job_id'], "{$p['name']}: sent back by the store: $reason", Vv::userName($r));
            Vv::audit($r, 'reject', 'ticket_materials', $id, ['status' => 'pending'], ['reason' => $reason]);
        });
    }

    // ── Back to the store ─────────────────────────────────────────────────────

    /** Unused items back on the shelf. */
    public static function handBack(Request $r, int $employeeId, array $lines): void
    {
        Vv::save(function () use ($r, $employeeId, $lines): void {
            foreach ($lines as $l) {
                $p = $l['product'];
                if ($p['is_serialised']) {
                    if (!$l['unit']) Vv::fail('items', "Choose the MAC of the {$p['name']}");
                    $u = Vv::lock('machines', (int)$l['unit']['id'], 'ONT or router');
                    if ($u['status'] !== 'issued' || (int)$u['employee_id'] !== $employeeId) Response::error("MAC {$u['mac_address']} is not with this person", 409);
                    Database::update('machines', ['status' => 'in_stock', 'employee_id' => null], ['id' => (int)$u['id']]);
                    self::log($r, (int)$u['id'], 'handed_back', $employeeId, null, '', 'Not used');
                    continue;
                }
                $qty = $l['qty'];
                foreach (Database::fetchAll('SELECT * FROM stock_issues WHERE tenant_id = ? AND product_id = ? AND employee_id = ? AND closed_at IS NULL ORDER BY id FOR UPDATE', [Vv::tenant(), (int)$p['id'], $employeeId]) as $i) {
                    if ($qty <= 0) break;
                    $has = round($i['qty_issued'] - $i['qty_returned'] - $i['qty_consumed'], 3); $n = min($has, $qty);
                    $qty = round($qty - $n, 3);
                    Database::update('stock_issues', ['qty_returned' => round($i['qty_returned'] + $n, 3), 'closed_at' => $n >= $has ? date('Y-m-d H:i:s') : null], ['id' => (int)$i['id']]);
                }
                if ($qty > 0) Response::error("{$p['name']}: this person has only " . Stock::q($l['qty'] - $qty) . " {$p['unit']}", 409);
            }
            Vv::audit($r, 'hand_back', 'stock_issues', null, null, ['employee_id' => $employeeId, 'lines' => count($lines)]);
        });
    }

    public static function log(Request $r, int $machineId, string $what, ?int $employeeId, ?int $customerId, string $ref = '', string $note = ''): void
    {
        Database::insert('unit_history', ['tenant_id' => Vv::tenant(), 'machine_id' => $machineId, 'what' => $what, 'employee_id' => $employeeId, 'customer_id' => $customerId, 'ref' => $ref, 'note' => mb_substr($note, 0, 255), 'done_by' => mb_substr(Vv::userName($r), 0, 120)]);
    }
}
