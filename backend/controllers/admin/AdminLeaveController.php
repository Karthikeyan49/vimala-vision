<?php
declare(strict_types=1);

/** Staff: Leave. Everybody asks for their own; somebody else says yes or no. */
class AdminLeaveController
{
    private const KINDS = ['full', 'half', 'permission'];
    private const FROM = 'FROM leaves l JOIN employees e ON e.id = l.employee_id LEFT JOIN users u ON u.user_id = l.decided_by WHERE l.tenant_id = ?';

    public function index(Request $r): void
    {
        $w = self::FROM; $p = [Vv::tenant()]; if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND l.employee_id = ?'; $p[] = $e; } if ($q = trim((string)$r->query('search', ''))) { $w .= ' AND (e.name LIKE ? OR l.reason LIKE ?)'; array_push($p, Vv::like($q), Vv::like($q)); }
        $counts = Vv::counts(Database::fetchAll("SELECT l.status AS k, COUNT(*) AS n $w GROUP BY l.status", $p));
        if (in_array($s = (string)$r->query('status', ''), ['pending', 'approved', 'rejected', 'cancelled'], true)) { $w .= ' AND l.status = ?'; $p[] = $s; }
        [$rows, $page] = ListQuery::run($r, 'l.*, e.name AS staff, u.name AS decider', $w, $p, ['from' => 'l.from_date', 'staff' => 'e.name', 'number' => 'l.id'], 'number', 'desc');
        $me = Vv::employeeId($r);
        Response::paginated(array_map(static fn(array $x): array => self::format($x) + ['mine' => (int)$x['employee_id'] === $me], $rows), $page, 200, ['counts' => $counts]);
    }

    private static function format(array $x): array { return ['id' => (int)$x['id'], 'employee_id' => (int)$x['employee_id'], 'staff' => $x['staff'] ?? null, 'kind' => $x['kind'], 'from_date' => $x['from_date'], 'to_date' => $x['to_date'], 'days' => $x['kind'] === 'full' ? Vv::days($x['from_date'], $x['to_date']) + 1 : null, 'hours' => (float)$x['hours'], 'reason' => $x['reason'], 'status' => $x['status'], 'decider' => $x['decider'] ?? null, 'decided_at' => $x['decided_at'], 'decided_note' => $x['decided_note'], 'created_at' => $x['created_at']]; }

    private static function add(Request $r, int $employeeId, bool $approved): int
    {
        $b = $r->body(); $kind = Vv::oneOf($b, 'kind', 'the kind of leave', self::KINDS); $from = Vv::date($b, 'from_date', 'Date', true); $to = $kind === 'full' ? (Vv::date($b, 'to_date', 'Last day') ?? $from) : $from;
        if ($to < $from) Vv::fail('to_date', 'The last day cannot be before the first day'); if (Vv::days($from, $to) > 60) Vv::fail('to_date', 'At most 60 days at a time');
        if (!$approved && $from < Vv::addDays(date('Y-m-d'), -7)) Vv::fail('from_date', 'Tell the office about days longer ago');
        $new = ['tenant_id' => Vv::tenant(), 'employee_id' => $employeeId, 'kind' => $kind, 'from_date' => $from, 'to_date' => $to, 'hours' => $kind === 'permission' ? Vv::number($b, 'hours', 'Hours', 0.5, 4) : 0, 'reason' => Vv::text($b, 'reason', 'Reason', 255, true), 'created_by' => Vv::userId($r)];
        if ($approved) $new += ['status' => 'approved', 'decided_by' => Vv::userId($r), 'decided_at' => date('Y-m-d H:i:s')];
        return Vv::save(function () use ($r, $employeeId, $from, $to, $new): int {
            Vv::lock('employees', $employeeId, 'Employee');
            if ($x = Database::fetch("SELECT from_date, to_date FROM leaves WHERE employee_id = ? AND status IN ('pending','approved') AND from_date <= ? AND to_date >= ? LIMIT 1", [$employeeId, $to, $from])) Vv::fail('from_date', 'There is leave already from ' . Vv::show($x['from_date']) . ' to ' . Vv::show($x['to_date']));
            $id = Database::insert('leaves', $new); Vv::audit($r, 'create', 'leaves', $id, null, $new); return $id;
        });
    }

    /** Written by the office for somebody: approved at once. */
    public function store(Request $r): void
    {
        $e = Vv::id($r->body(), 'employee_id', 'the staff', true); Vv::find('employees', $e, 'Employee'); if ($e === Vv::employeeId($r)) Response::error('Ask for your own leave under My attendance. Somebody else approves it.', 403);
        self::add($r, $e, true); Response::success(null, 'Leave saved', 201);
    }

    public function decide(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body(); $to = Vv::oneOf($b, 'status', 'yes or no', ['approved', 'rejected', 'cancelled']); $note = Vv::text($b, 'note', 'Reason', 255, $to !== 'approved');
        Vv::save(function () use ($r, $id, $to, $note): void {
            $l = Vv::lock('leaves', $id, 'Leave'); if ((int)$l['employee_id'] === Vv::employeeId($r)) Response::error('Somebody else decides on your own leave', 403);
            if ($to === 'cancelled' ? $l['status'] !== 'approved' : $l['status'] !== 'pending') Response::error('This leave is ' . $l['status'] . ' already', 409);
            Database::update('leaves', ['status' => $to, 'decided_by' => Vv::userId($r), 'decided_at' => date('Y-m-d H:i:s'), 'decided_note' => $note], ['id' => $id]); Vv::audit($r, $to, 'leaves', $id, ['status' => $l['status']], ['status' => $to]);
        });
        Response::success(null, ['approved' => 'Leave approved', 'rejected' => 'Leave refused', 'cancelled' => 'Leave cancelled'][$to]);
    }

    // ── My own ────────────────────────────────────────────────────────────────

    private static function self(Request $r): int { return Vv::employeeId($r) ?? Response::error('This login has no staff record, so it has no leave.', 403); }

    public function mine(Request $r): void { Response::success(array_map([self::class, 'format'], Database::fetchAll('SELECT l.*, NULL AS staff, u.name AS decider FROM leaves l LEFT JOIN users u ON u.user_id = l.decided_by WHERE l.tenant_id = ? AND l.employee_id = ? ORDER BY l.from_date DESC, l.id DESC LIMIT 30', [Vv::tenant(), self::self($r)]))); }
    public function ask(Request $r): void { self::add($r, self::self($r), false); Response::success(null, 'Leave asked for', 201); }

    public function withdraw(Request $r): void
    {
        $id = (int)$r->param('id'); $me = self::self($r);
        Vv::save(function () use ($r, $id, $me): void {
            $l = Vv::lock('leaves', $id, 'Leave'); if ((int)$l['employee_id'] !== $me) Response::error('Leave not found', 404); if ($l['status'] !== 'pending') Response::error('This leave is ' . $l['status'] . ' already. Tell the office.', 409);
            Database::update('leaves', ['status' => 'cancelled'], ['id' => $id]); Vv::audit($r, 'withdraw', 'leaves', $id);
        });
        Response::success(null, 'Leave taken back');
    }
}
