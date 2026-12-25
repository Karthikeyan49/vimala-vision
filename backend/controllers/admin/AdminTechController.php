<?php
declare(strict_types=1);

/**
 * The technician's phone. Every address here is /admin/tech/… and gives a technician their own work and nothing else:
 * a ticket, job or customer that is not theirs is "not found", whatever number is asked for.
 */
class AdminTechController
{
    private function me(Request $r): int
    {
        $id = Vv::employeeId($r);
        if (!$id) Response::error('This login has no staff record. Tell the office.', 403);
        return $id;
    }

    private function ticket(Request $r): int
    {
        $id = (int)$r->param('id');
        if (!Database::fetch('SELECT 1 AS x FROM ticket_technicians WHERE ticket_id = ? AND employee_id = ? AND tenant_id = ?', [$id, $this->me($r), Vv::tenant()])) Response::error('Ticket not found', 404);
        return $id;
    }

    private function job(Request $r): int
    {
        $id = (int)$r->param('id'); $me = $this->me($r);
        if (!Database::fetch('SELECT 1 AS x FROM connection_jobs WHERE id = ? AND tenant_id = ? AND (employee_id = ? OR employee2_id = ?)', [$id, Vv::tenant(), $me, $me])) Response::error('Job not found', 404);
        return $id;
    }

    /** Today: temporary fixes first, then urgent, then the rest. */
    public function today(Request $r): void
    {
        $me = $this->me($r); $a = Punches::row($me); $today = date('Y-m-d');
        $rows = Database::fetchAll('SELECT t.id FROM tickets t JOIN ticket_technicians m ON m.ticket_id = t.id WHERE t.tenant_id = ? AND m.employee_id = ? AND t.status IN ' . Tickets::OPEN . "
              ORDER BY (t.temp_fix = 1 AND t.temp_date <= CURDATE()) DESC, t.temp_date, t.priority = 'urgent' DESC, t.due_on IS NULL, t.due_on, t.id", [Vv::tenant(), $me]);
        $tickets = array_map(static fn(array $x): array => Tickets::row((int)$x['id']), $rows);
        $jobs = array_map(static fn(array $x): array => array_diff_key(Jobs::detail((int)$x['id']), ['history' => 1, 'bills' => 1]), Database::fetchAll("SELECT id FROM connection_jobs WHERE tenant_id = ? AND (employee_id = ? OR employee2_id = ?) AND status IN ('allotted','materials') ORDER BY visit_on IS NULL, visit_on, id", [Vv::tenant(), $me, $me]));
        Response::success([
            'punches' => Punches::format($a), 'next' => Punches::next($a), 'working' => Punches::working($me), 'tickets' => $tickets, 'jobs' => $jobs,
            // What the morning popup opens: everything that was promised for today or before.
            'temporary' => array_values(array_map(static fn($t) => $t['id'], array_filter($tickets, static fn($t) => $t['temp_fix'] && $t['temp_date'] !== null && $t['temp_date'] <= $today))),
            'done_today' => Database::count("SELECT COUNT(DISTINCT t.id) AS cnt FROM tickets t JOIN ticket_technicians m ON m.ticket_id = t.id WHERE t.tenant_id = ? AND m.employee_id = ? AND t.status IN ('fixed','closed') AND DATE(t.resolved_at) = CURDATE()", [Vv::tenant(), $me]),
            'cash' => self::cash($me), 'returns' => Database::count("SELECT COUNT(*) AS cnt FROM item_returns WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'", [Vv::tenant(), $me]),
        ]);
    }

    private static function cash(int $me): float
    {
        return (float)(Database::fetch("SELECT COALESCE(SUM(amount), 0) AS v FROM collections WHERE tenant_id = ? AND employee_id = ? AND with_staff = 1 AND status = 'posted'", [Vv::tenant(), $me])['v'] ?? 0);
    }

    // ── Tickets ───────────────────────────────────────────────────────────────

    public function showTicket(Request $r): void { Response::success(Tickets::detail($this->ticket($r))); }
    public function done(Request $r): void
    {
        $me = $this->me($r);
        Response::success(array_map(static fn(array $x): array => Tickets::row((int)$x['id']), Database::fetchAll("SELECT DISTINCT t.id, t.resolved_at FROM tickets t JOIN ticket_technicians m ON m.ticket_id = t.id WHERE t.tenant_id = ? AND m.employee_id = ? AND t.status IN ('fixed','closed') ORDER BY t.resolved_at DESC LIMIT 40", [Vv::tenant(), $me])));
    }
    public function accept(Request $r): void { $id = $this->ticket($r); Tickets::accept($r, $id, $this->me($r)); Response::success(Tickets::detail($id), 'Accepted'); }
    public function addPhoto(Request $r): void { FileStore::assertUploadArrived(); $id = $this->ticket($r); Tickets::addPhoto($r, $id, (string)$r->input('type', '')); Response::success(null, 'Photo saved', 201); }
    public function photo(Request $r): void { Tickets::streamPhoto($this->ticket($r), (int)$r->param('photo_id')); }

    public function finish(Request $r): void
    {
        $id = $this->ticket($r); $me = $this->me($r); $b = $r->body(); $t = Tickets::row($id);
        switch ($t['kind']) {
            case 'issue':    $how = Tickets::finishIssue($r, $id, $b, $me, true); Response::success(Tickets::detail($id), $how === 'full' ? 'Fixed. Well done.' : 'Saved. It comes back on ' . Vv::show(Tickets::row($id)['temp_date']));
            case 'office':   Tickets::finishOffice($r, $id, Vv::text($b, 'found', 'What was done', 255, true), $me); Response::success(Tickets::detail($id), 'Work done');
            case 'recovery': Tickets::finishRecovery($r, $id, $b, $me); Response::success(Tickets::detail($id), 'Saved. Give the items to the store.');
        }
        Response::error('Collect the payment to finish this ticket', 409);
    }

    // ── New connections and shifting ──────────────────────────────────────────

    public function showJob(Request $r): void { Response::success(Jobs::detail($this->job($r))); }
    public function install(Request $r): void { $id = $this->job($r); Jobs::install($r, $id, $r->body(), $this->me($r)); Response::success(Jobs::detail($id), 'Saved'); }

    // ── Items ─────────────────────────────────────────────────────────────────

    public function materials(Request $r): void
    {
        $me = $this->me($r);
        Response::success([
            'held' => Materials::held($me),
            'returns' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'qty' => (float)$x['qty']] + $x, Database::fetchAll("SELECT r.id, r.return_no, r.item_name, r.make, r.mac, r.qty, r.uom, r.reason, r.created_at, c.name AS customer_name FROM item_returns r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.tenant_id = ? AND r.employee_id = ? AND r.status = 'pending' ORDER BY r.id", [Vv::tenant(), $me])),
            'asked' => Database::fetchAll("SELECT i.id, i.indent_no, i.created_at, (SELECT GROUP_CONCAT(CONCAT(p.name, ' × ', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM l.qty))) SEPARATOR ', ') FROM indent_items l JOIN products p ON p.id = l.product_id WHERE l.indent_id = i.id) AS items FROM indents i WHERE i.tenant_id = ? AND i.employee_id = ? AND i.status = 'requested' ORDER BY i.id DESC", [Vv::tenant(), $me]),
        ]);
    }

    /** Names of items, for asking and for "used something else". No prices and no stock. */
    public function items(Request $r): void
    {
        $this->me($r); $q = trim((string)$r->query('search', '')); $w = 'tenant_id = ? AND is_active = 1'; $p = [Vv::tenant()];
        if ($r->query('counted') === '1') $w .= ' AND is_serialised = 0';
        if ($q !== '') { $w .= ' AND (name LIKE ? OR category LIKE ?)'; array_push($p, Vv::like($q), Vv::like($q)); }
        Response::success(array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'name' => $x['name'], 'unit' => $x['unit'], 'serialised' => (bool)$x['is_serialised']], Database::fetchAll("SELECT id, name, unit, is_serialised FROM products WHERE $w ORDER BY name LIMIT 60", $p)));
    }

    public function askItems(Request $r): void
    {
        $me = $this->me($r); $b = $r->body(); $d = ['employee_id' => $me, 'reason' => 'general', 'note' => Vv::text($b, 'note', 'Note', 500)];
        if ($t = Vv::id($b, 'ticket_id', 'the ticket')) {
            if (!Database::fetch('SELECT 1 AS x FROM ticket_technicians WHERE ticket_id = ? AND employee_id = ?', [$t, $me])) Response::error('Ticket not found', 404);
            $x = Tickets::row($t); $d = ['ticket_id' => $t, 'customer_id' => $x['customer_id'], 'connection_id' => $x['connection_id'], 'reason' => 'replacement'] + $d;
        }
        Materials::request($r, $d, Materials::readLines($b));
        Response::success(null, 'Asked from the store', 201);
    }

    // ── Collecting ────────────────────────────────────────────────────────────

    /** The collection tickets given to me, and the cash I still hold. */
    public function collect(Request $r): void
    {
        $me = $this->me($r);
        $rows = Database::fetchAll("SELECT t.id FROM tickets t JOIN ticket_technicians m ON m.ticket_id = t.id WHERE t.tenant_id = ? AND m.employee_id = ? AND t.kind = 'collection' AND t.status IN " . Tickets::OPEN . ' ORDER BY t.due_on IS NULL, t.due_on, t.id', [Vv::tenant(), $me]);
        Response::success([
            'tickets' => array_map(static function (array $x): array { $t = Tickets::row((int)$x['id']); $o = Recharges::open($t['connection_id']); return $t + ['due' => $o['due'] + ($o['next_expected'] ? $o['next']['amount'] : 0), 'months' => count($o['unpaid']) + ($o['next_expected'] ? 1 : 0)]; }, $rows),
            'cash' => self::cash($me),
            'bills' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'amount' => (float)$x['amount'], 'with_staff' => (bool)$x['with_staff']] + $x, Database::fetchAll("SELECT b.id, b.receipt_no, b.amount, b.method, b.collected_on, b.with_staff, c.name AS customer_name FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.tenant_id = ? AND b.employee_id = ? AND b.status = 'posted' AND (b.with_staff = 1 OR b.collected_on = CURDATE()) ORDER BY b.id DESC LIMIT 60", [Vv::tenant(), $me])),
        ]);
    }

    public function collectOpen(Request $r): void { $t = Tickets::row($this->ticket($r)); if ($t['kind'] !== 'collection') Response::error('This is not a collection ticket', 409); Response::success(['ticket' => $t] + Recharges::open($t['connection_id'])); }

    public function takePayment(Request $r): void
    {
        $id = $this->ticket($r); $t = Tickets::row($id); $me = $this->me($r);
        if ($t['kind'] !== 'collection') Response::error('This is not a collection ticket', 409);
        $bill = Vv::save(function () use ($r, $id, $t, $me): int {
            $b = Recharges::collect($r, AdminCollectionController::read($r->body(), $t['connection_id'], $id), $me);
            Tickets::finishCollection($r, $id, (string)Database::fetch('SELECT receipt_no FROM collections WHERE id = ?', [$b])['receipt_no'], $me);
            return $b;
        });
        Response::success(AdminCollectionController::bill($bill), 'Payment saved', 201);
    }

    public function bill(Request $r): void
    {
        $id = (int)$r->param('id');
        if (!Database::fetch('SELECT 1 AS x FROM collections WHERE id = ? AND employee_id = ? AND tenant_id = ?', [$id, $this->me($r), Vv::tenant()])) Response::error('Bill not found', 404);
        Response::success(AdminCollectionController::bill($id));
    }

    // ── Attendance ────────────────────────────────────────────────────────────

    public function attendance(Request $r): void
    {
        $me = $this->me($r); $a = Punches::row($me);
        Response::success(['today' => Punches::format($a), 'next' => Punches::next($a), 'offices' => Punches::offices(), 'days' => array_map(static fn(array $x): array => ['date' => $x['date'], 'status' => $x['status']] + Punches::format($x), Database::fetchAll('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date >= ? ORDER BY date DESC', [Vv::tenant(), $me, date('Y-m-01', strtotime('-1 month'))]))]);
    }

    public function punch(Request $r): void
    {
        $b = $r->body(); $kind = Vv::oneOf($b, 'punch', 'the punch', array_keys(Punches::PUNCHES)); $me = $this->me($r);
        $a = Punches::punch($r, $me, $kind, $b);
        Response::success(['today' => Punches::format($a), 'next' => Punches::next($a)], Punches::WORDS[$kind] . ' saved at ' . date('g:i a'));
    }
}
