<?php
declare(strict_types=1);

/** Store: Indents (items asked for and given to staff) and Material approvals (items used without an indent). */
class AdminIndentController
{
    private const COLUMNS = "i.*, e.name AS staff, c.name AS customer_name, k.service, k.user_ref, t.ticket_number, j.job_no, j.kind AS job_kind, u.name AS asked_by, g.name AS given_by,
        (SELECT COUNT(*) FROM indent_items l WHERE l.indent_id = i.id) AS line_count, (SELECT GROUP_CONCAT(DISTINCT p.name ORDER BY p.name SEPARATOR ', ') FROM indent_items l JOIN products p ON p.id = l.product_id WHERE l.indent_id = i.id) AS item_names";
    private const FROM = 'FROM indents i JOIN employees e ON e.id = i.employee_id LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN customer_connections k ON k.id = i.connection_id LEFT JOIN tickets t ON t.id = i.ticket_id LEFT JOIN connection_jobs j ON j.id = i.job_id LEFT JOIN users u ON u.user_id = i.created_by LEFT JOIN users g ON g.user_id = i.issued_by WHERE i.tenant_id = ?';

    public function index(Request $r): void
    {
        $w = self::FROM; $p = [Vv::tenant()];
        if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND i.employee_id = ?'; $p[] = $e; }
        if (isset(Materials::REASONS[$x = (string)$r->query('reason', '')])) { $w .= ' AND i.reason = ?'; $p[] = $x; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND DATE(i.created_at) $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (i.indent_no LIKE ? OR e.name LIKE ? OR c.name LIKE ? OR t.ticket_number LIKE ? OR j.job_no LIKE ? OR EXISTS (SELECT 1 FROM indent_items l JOIN products p ON p.id = l.product_id WHERE l.indent_id = i.id AND (p.name LIKE ? OR l.mac LIKE ?)))'; array_push($p, $l, $l, $l, $l, $l, $l, $l); }
        $counts = Vv::counts(Database::fetchAll("SELECT i.status AS k, COUNT(*) AS n $w GROUP BY i.status", $p)); $counts['all'] = array_sum($counts);
        if (in_array($s = (string)$r->query('status', ''), ['requested', 'issued', 'cancelled'], true)) { $w .= ' AND i.status = ?'; $p[] = $s; }
        [$rows, $page] = ListQuery::run($r, self::COLUMNS, $w, $p, ['number' => 'i.id', 'staff' => 'e.name', 'customer' => 'c.name', 'status' => 'i.status'], 'number', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['counts' => $counts]);
    }

    private static function format(array $i): array
    {
        return ['id' => (int)$i['id'], 'indent_no' => $i['indent_no'], 'status' => $i['status'], 'reason' => $i['reason'], 'employee_id' => (int)$i['employee_id'], 'staff' => $i['staff'], 'customer_id' => $i['customer_id'] === null ? null : (int)$i['customer_id'], 'customer_name' => $i['customer_name'], 'connection_id' => $i['connection_id'] === null ? null : (int)$i['connection_id'], 'service' => $i['service'], 'user_ref' => $i['user_ref'],
            'ticket_id' => $i['ticket_id'] === null ? null : (int)$i['ticket_id'], 'ticket_number' => $i['ticket_number'], 'job_id' => $i['job_id'] === null ? null : (int)$i['job_id'], 'job_no' => $i['job_no'], 'job_kind' => $i['job_kind'], 'note' => $i['note'], 'cancel_reason' => $i['cancel_reason'], 'asked_by' => $i['asked_by'], 'given_by' => $i['given_by'], 'created_at' => $i['created_at'], 'issued_at' => $i['issued_at'], 'line_count' => (int)$i['line_count'], 'item_names' => (string)$i['item_names']];
    }

    private function one(int $id): array
    {
        $i = Database::fetch('SELECT ' . self::COLUMNS . ' ' . self::FROM . ' AND i.id = ?', [Vv::tenant(), $id]);
        if (!$i) Response::error('Indent not found', 404);
        $items = Database::fetchAll('SELECT l.id, l.product_id, p.name, p.unit, p.is_serialised, p.kind, l.qty, l.qty_issued, l.machine_id, l.mac, m.make, ' . Stock::onHandSql() . ' AS on_hand FROM indent_items l JOIN products p ON p.id = l.product_id LEFT JOIN machines m ON m.id = l.machine_id WHERE l.indent_id = ? ORDER BY l.id', [$id]);
        return self::format($i) + ['items' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'product_id' => (int)$x['product_id'], 'name' => $x['name'], 'unit' => $x['unit'], 'serialised' => (bool)$x['is_serialised'], 'kind' => $x['kind'], 'qty' => (float)$x['qty'], 'qty_issued' => (float)$x['qty_issued'], 'machine_id' => $x['machine_id'] === null ? null : (int)$x['machine_id'], 'mac' => $x['mac'], 'make' => (string)$x['make'], 'on_hand' => (float)$x['on_hand']], $items)];
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    /** A new indent. With every MAC chosen it is given out in the same step. */
    public function store(Request $r): void
    {
        $b = $r->body(); $now = Vv::flag($b, 'issue');
        $e = Tickets::readStaff(['staff' => [$b['employee_id'] ?? 0]], true)[0];
        $d = ['employee_id' => $e, 'reason' => Vv::oneOf($b, 'reason', 'what it is for', array_keys(Materials::REASONS), 'general'), 'note' => Vv::text($b, 'note', 'Note', 500)];
        if ($t = Vv::id($b, 'ticket_id', 'the ticket')) { $x = Tickets::row($t); $d += ['ticket_id' => $t, 'customer_id' => $x['customer_id'], 'connection_id' => $x['connection_id']]; }
        elseif ($k = Vv::id($b, 'connection_id', 'the customer')) { $x = Connections::one($k); $d += ['customer_id' => $x['customer_id'], 'connection_id' => $k]; }
        $lines = Materials::readLines($b, 'items', $now);
        $id = Vv::save(function () use ($r, $d, $lines, $now): int { $id = Materials::request($r, $d, $lines); if ($now) Materials::issue($r, $id, $lines); return $id; });
        Response::success($this->one($id), $now ? 'Items given out' : 'Indent saved', 201);
    }

    public function issue(Request $r): void
    {
        $id = (int)$r->param('id');
        Materials::issue($r, $id, Materials::readLines($r->body(), 'items', true));
        Response::success($this->one($id), 'Items given out');
    }

    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id'); $why = Vv::text($r->body(), 'reason', 'Reason', 255, true);
        Vv::save(function () use ($r, $id, $why): void {
            $i = Vv::lock('indents', $id, 'Indent');
            if ($i['status'] !== 'requested') Response::error($i['status'] === 'issued' ? 'The items are given out already. Take back what was not used under Returns.' : 'This indent is cancelled already', 409);
            Database::update('indents', ['status' => 'cancelled', 'cancel_reason' => $why], ['id' => $id]);
            Vv::audit($r, 'cancel', 'indents', $id, null, ['reason' => $why]);
        });
        Response::success($this->one($id), 'Indent cancelled');
    }

    public function held(Request $r): void { Response::success(Materials::held((int)$r->param('employee_id'))); }

    /** Unused items back on the shelf. */
    public function handBack(Request $r): void
    {
        $b = $r->body(); $e = Vv::id($b, 'employee_id', 'the staff', true); Vv::find('employees', $e, 'Employee');
        Materials::handBack($r, $e, Materials::readLines($b, 'items', true));
        Response::success(Materials::held($e), 'Items are back in the store');
    }

    // ── Material approvals ────────────────────────────────────────────────────

    public function pending(Request $r): void
    {
        $me = Vv::employeeId($r);
        Response::success(array_map(static fn(array $m): array => ['id' => (int)$m['id'], 'item_name' => $m['item_name'], 'quantity' => (float)$m['quantity'], 'uom' => $m['uom'], 'on_hand' => (float)$m['on_hand'], 'ticket_id' => $m['ticket_id'] === null ? null : (int)$m['ticket_id'], 'job_id' => $m['job_id'] === null ? null : (int)$m['job_id'], 'job_kind' => $m['job_kind'], 'number' => $m['ticket_number'] ?? $m['job_no'], 'customer_name' => $m['customer_name'], 'staff' => $m['staff'], 'recorded_at' => $m['recorded_at'], 'mine' => $me !== null && $me === (int)$m['employee_id']],
            Database::fetchAll("SELECT m.*, p.name AS item_name, " . Stock::onHandSql() . " AS on_hand, t.ticket_number, j.job_no, j.kind AS job_kind, c.name AS customer_name, e.name AS staff FROM ticket_materials m JOIN products p ON p.id = m.product_id LEFT JOIN tickets t ON t.id = m.ticket_id LEFT JOIN connection_jobs j ON j.id = m.job_id LEFT JOIN customers c ON c.id = COALESCE(t.customer_id, j.customer_id) LEFT JOIN employees e ON e.id = m.employee_id WHERE m.tenant_id = ? AND m.status = 'pending' ORDER BY m.id", [Vv::tenant()])));
    }

    public function approve(Request $r): void { Materials::approve($r, (int)$r->param('id')); Response::success(null, 'Approved. The stock is reduced.'); }
    public function reject(Request $r): void { Materials::sendBack($r, (int)$r->param('id'), Vv::text($r->body(), 'reason', 'Reason', 255, true)); Response::success(null, 'Sent back'); }
}
