<?php
declare(strict_types=1);

/**
 * Tickets: the rules both the office screens and the phone app follow.
 *
 * Kinds: issue, collection, recovery, office, recharge. One or two people work on a ticket; both see it and both count in
 * the performance report. `assigned_employee_id` is the first of them, `ticket_technicians` holds them all.
 * Recharge ("recharge now, I pay later") is done by the office in the provider's portal, so no staff are sent.
 */
final class Tickets
{
    public const KINDS    = ['issue', 'collection', 'recovery', 'office', 'recharge'];
    public const STATUSES = ['new', 'assigned', 'accepted', 'fixed', 'closed', 'cancelled'];
    /** Still to be done. */
    public const OPEN     = "('new','assigned','accepted')";
    public const KIND_WORDS = ['issue' => 'Issue', 'collection' => 'Collection', 'recovery' => 'Recovery', 'office' => 'Office', 'recharge' => 'Recharge'];

    private const SORTABLE = ['number' => 't.id', 'created' => 't.created_at', 'customer' => 'c.name', 'status' => "FIELD(t.status,'new','assigned','accepted','fixed','closed','cancelled')", 'due' => 't.due_on', 'area' => 'h.name'];

    private const COLUMNS = "t.*, c.name AS customer_name, c.phone AS customer_phone, c.phone2 AS customer_phone2, c.customer_code, k.user_ref, k.plan_name, k.plan_end, k.address AS install_address,
        k.latitude, k.longitude, k.make AS k_make, k.mac AS k_mac, k.technology, k.power_level, h.name AS hub_name";
    private const FROM = 'FROM tickets t
        LEFT JOIN customers c ON c.id = t.customer_id
        LEFT JOIN customer_connections k ON k.id = t.connection_id
        LEFT JOIN hubs h ON h.id = t.hub_id';

    // ── Lists ─────────────────────────────────────────────────────────────────

    /** @return array{0:array,1:array,2:array} rows, paging, counts of the tabs */
    public static function list(Request $r, ?int $employeeId = null): array
    {
        $where = 't.tenant_id = ?'; $p = [Vv::tenant()];
        Vv::byService($r, 't.service', $where, $p);
        if ($employeeId !== null) { $where .= ' AND EXISTS (SELECT 1 FROM ticket_technicians m WHERE m.ticket_id = t.id AND m.employee_id = ?)'; $p[] = $employeeId; }
        $kind = (string)$r->query('kind', '');
        if (in_array($kind, self::KINDS, true)) { $where .= ' AND t.kind = ?'; $p[] = $kind; }
        if ($e = (int)$r->query('employee_id', 0)) { $where .= ' AND EXISTS (SELECT 1 FROM ticket_technicians m WHERE m.ticket_id = t.id AND m.employee_id = ?)'; $p[] = $e; }
        if ($h = (int)$r->query('hub_id', 0)) { $where .= ' AND t.hub_id = ?'; $p[] = $h; }
        if ($c = (int)$r->query('customer_id', 0)) { $where .= ' AND t.customer_id = ?'; $p[] = $c; }
        if ($r->query('urgent') === '1') $where .= " AND t.priority = 'urgent'";
        if ($pr = trim((string)$r->query('problem', ''))) { $where .= ' AND t.problem = ?'; $p[] = $pr; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) {
            $d = (string)$r->query($k, '');
            if (Vv::isDate($d)) { $where .= " AND DATE(t.created_at) $op ?"; $p[] = $d; }
        }
        if ($q = trim((string)$r->query('search', ''))) {
            $like = Vv::like($q);
            $where .= ' AND (t.ticket_number LIKE ? OR t.title LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR k.user_ref LIKE ? OR h.name LIKE ?)';
            array_push($p, $like, $like, $like, $like, Vv::like(Connections::ref($q)), $like);
        }
        $counts = Database::fetch("SELECT COUNT(*) AS a, SUM(t.status = 'new') AS n, SUM(t.status = 'assigned') AS s, SUM(t.status = 'accepted') AS c, SUM(t.status = 'fixed') AS f, SUM(t.status = 'closed') AS d,
                SUM(t.status = 'cancelled') AS x, SUM(t.status IN " . self::OPEN . ") AS o, SUM(t.temp_fix = 1 AND t.status IN " . self::OPEN . ') AS t ' . self::FROM . " WHERE $where", $p) ?? [];
        $tab = (string)$r->query('status', 'open');
        if (in_array($tab, self::STATUSES, true)) { $where .= ' AND t.status = ?'; $p[] = $tab; }
        elseif ($tab === 'open') $where .= ' AND t.status IN ' . self::OPEN;
        elseif ($tab === 'temporary') $where .= ' AND t.temp_fix = 1 AND t.status IN ' . self::OPEN;

        [$rows, $page] = ListQuery::run($r, self::COLUMNS, self::FROM . " WHERE $where", $p, self::SORTABLE, 'number', 'desc');
        $int = static fn($k) => (int)($counts[$k] ?? 0);
        return [self::formatAll($rows), $page, ['all' => $int('a'), 'open' => $int('o'), 'new' => $int('n'), 'assigned' => $int('s'), 'accepted' => $int('c'), 'fixed' => $int('f'), 'closed' => $int('d'), 'cancelled' => $int('x'), 'temporary' => $int('t')]];
    }

    /** Who is on these tickets: [ticket_id => [['id' => 3, 'name' => 'Kumar'], ...]], the first person first. */
    public static function crews(array $ids): array
    {
        if (!$ids) return [];
        $out = [];
        foreach (Database::fetchAll('SELECT m.ticket_id, m.employee_id, e.name, e.phone FROM ticket_technicians m JOIN employees e ON e.id = m.employee_id
              WHERE m.tenant_id = ? AND m.ticket_id IN (' . implode(',', array_map('intval', $ids)) . ') ORDER BY m.id', [Vv::tenant()]) as $m) {
            $out[(int)$m['ticket_id']][] = ['id' => (int)$m['employee_id'], 'name' => $m['name'], 'phone' => $m['phone']];
        }
        return $out;
    }

    public static function formatAll(array $rows): array
    {
        $crews = self::crews(array_column($rows, 'id'));
        return array_map(static fn(array $t): array => self::format($t, $crews[(int)$t['id']] ?? []), $rows);
    }

    private static function format(array $t, array $crew): array
    {
        $open = in_array($t['status'], ['new', 'assigned', 'accepted'], true);
        return [
            'id' => (int)$t['id'], 'ticket_number' => $t['ticket_number'], 'kind' => $t['kind'], 'title' => $t['title'], 'problem' => $t['problem'], 'note' => $t['description'],
            'status' => $t['status'], 'urgent' => $t['priority'] === 'urgent', 'service' => $t['service'],
            'temp_fix' => (bool)$t['temp_fix'], 'temp_reason' => $t['temp_reason'], 'temp_date' => $t['temp_date'], 'temp_count' => (int)$t['temp_count'],
            'temp_late' => (bool)$t['temp_fix'] && $open && $t['temp_date'] !== null && ($t['temp_date'] < date('Y-m-d') || ($t['temp_date'] === date('Y-m-d') && (int)date('G') >= 18)),
            'customer_id' => $t['customer_id'] !== null ? (int)$t['customer_id'] : null, 'customer_name' => $t['customer_name'], 'customer_phone' => $t['customer_phone'], 'customer_phone2' => $t['customer_phone2'], 'customer_code' => $t['customer_code'],
            'connection_id' => $t['connection_id'] !== null ? (int)$t['connection_id'] : null, 'user_ref' => $t['user_ref'], 'plan_name' => $t['plan_name'], 'plan_end' => $t['plan_end'],
            'address' => $t['install_address'], 'latitude' => $t['latitude'] !== null ? (float)$t['latitude'] : null, 'longitude' => $t['longitude'] !== null ? (float)$t['longitude'] : null,
            'make' => $t['k_make'], 'mac' => $t['k_mac'], 'technology' => $t['technology'], 'power_level' => $t['power_level'],
            'hub_id' => $t['hub_id'] !== null ? (int)$t['hub_id'] : null, 'hub_name' => $t['hub_name'],
            'staff' => $crew, 'due_on' => $t['due_on'], 'found' => $t['found'], 'power_reading' => $t['power_reading'], 'cancel_reason' => $t['cancel_reason'],
            'finish_lat' => $t['finish_lat'] !== null ? (float)$t['finish_lat'] : null, 'finish_lng' => $t['finish_lng'] !== null ? (float)$t['finish_lng'] : null,
            'created_at' => $t['created_at'], 'assigned_at' => $t['assigned_at'], 'accepted_at' => $t['accepted_at'], 'fixed_at' => $t['resolved_at'], 'closed_at' => $t['closed_at'],
            'raised_by' => $t['raised_by'],
            // Recharge now, pay later: who asked, for what, and when they pay (no day: with next month).
            'recharge' => $t['kind'] === 'recharge' ? ['asked_by' => $t['asked_by'], 'plan_id' => $t['ask_plan_id'] !== null ? (int)$t['ask_plan_id'] : null, 'plan_name' => $t['ask_plan_name'], 'months' => (int)$t['ask_months'], 'amount' => (float)$t['ask_amount'], 'pay_on' => $t['pay_on']] : null,
            // Minutes from the call until it was fixed, or until now.
            'waiting_minutes' => max(0, intdiv(($open ? time() : (strtotime((string)($t['resolved_at'] ?? $t['closed_at'] ?? $t['updated_at'])) ?: time())) - (int)strtotime($t['created_at']), 60)),
        ];
    }

    public static function row(int $id): array
    {
        $t = Database::fetch('SELECT ' . self::COLUMNS . ' ' . self::FROM . ' WHERE t.id = ? AND t.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$t) Response::error('Ticket not found', 404);
        return self::formatAll([$t])[0];
    }

    public static function detail(int $id): array
    {
        $t = self::row($id);
        $after = self::photosAfter($id);
        $photos = array_map(static fn(array $a): array => [
            'id' => (int)$a['attachment_id'], 'type' => str_replace('_photo', '', (string)$a['category']), 'taken_at' => $a['created_at'], 'by' => $a['by_name'],
            'removed' => $a['file_path'] === '', 'this_visit' => (int)$a['attachment_id'] > $after, 'size' => (int)$a['size_bytes'],
        ], Database::fetchAll("SELECT a.*, u.name AS by_name FROM attachments a LEFT JOIN users u ON u.user_id = a.uploaded_by WHERE a.entity_type = 'ticket' AND a.entity_id = ? AND a.tenant_id = ? ORDER BY a.attachment_id", [$id, Vv::tenant()]));
        return $t + [
            'photos'    => $photos,
            'asked'     => Database::fetchAll("SELECT i.id, i.indent_no, i.status, (SELECT GROUP_CONCAT(CONCAT(p.name, ' × ', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM l.qty))) SEPARATOR ', ') FROM indent_items l JOIN products p ON p.id = l.product_id WHERE l.indent_id = i.id) AS items FROM indents i WHERE i.ticket_id = ? AND i.status = 'requested' ORDER BY i.id", [$id]),
            'materials' => Database::fetchAll(
                "SELECT m.id, m.notes AS mac, m.quantity AS qty, m.uom, m.status, COALESCE(p.name, m.asset_type) AS name, m.recorded_at, e.name AS by_name
                   FROM ticket_materials m LEFT JOIN products p ON p.id = m.product_id LEFT JOIN employees e ON e.id = m.recorded_by
                  WHERE m.ticket_id = ? AND m.tenant_id = ? AND m.status <> 'rejected' ORDER BY m.id", [$id, Vv::tenant()]),
            'recovery'  => $t['kind'] === 'recovery' ? self::recoveryItems($id) : [],
            'items'     => Database::fetchAll('SELECT id, direction, reason, item_name, make, mac, qty, uom, on_date FROM customer_items WHERE ticket_id = ? AND tenant_id = ? ORDER BY id', [$id, Vv::tenant()]),
            'history'   => Database::fetchAll('SELECT id, author_name AS done_by, note, created_at FROM ticket_notes WHERE ticket_id = ? ORDER BY id DESC', [$id]),
        ];
    }

    // ── Changing a ticket ─────────────────────────────────────────────────────

    public static function log(int $id, string $note, string $by): void
    {
        Database::insert('ticket_notes', ['tenant_id' => Vv::tenant(), 'ticket_id' => $id, 'author_name' => mb_substr($by, 0, 100), 'author_role' => 'admin', 'note' => $note]);
    }

    /** One or two staff from a form: [3, 7]. */
    public static function readStaff(array $b, bool $required = false): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)($b['staff'] ?? [])))));
        if ($required && !$ids) Vv::fail('staff', 'Choose at least one person');
        if (count($ids) > 2) Vv::fail('staff', 'At most two people can be on one ticket');
        foreach ($ids as $e) {
            $row = Database::fetch('SELECT name, status FROM employees WHERE id = ? AND tenant_id = ?', [$e, Vv::tenant()]);
            if (!$row) Vv::fail('staff', 'That person was not found');
            if ($row['status'] !== 'active') Vv::fail('staff', "{$row['name']} is not active");
        }
        return $ids;
    }

    /** Creates a ticket. $d: kind, title, problem, connection (row or null), hub_id, staff, due_on, urgent, note, more (other columns). */
    public static function create(Request $r, array $d): int
    {
        return (int)Vv::save(function () use ($r, $d): int {
            $k = $d['connection'] ?? null; $staff = $d['staff'] ?? []; $now = date('Y-m-d H:i:s');
            [$id, $no] = Mptv::insertWithCode('tickets', 'ticket_number', 'TKT', Vv::tenant(), [
                'tenant_id' => Vv::tenant(), 'kind' => $d['kind'], 'title' => mb_substr($d['title'], 0, 255), 'problem' => $d['problem'] ?? '', 'description' => ($d['note'] ?? '') ?: null,
                'customer_id' => $k['customer_id'] ?? null, 'connection_id' => $k['id'] ?? null, 'service' => $k['service'] ?? null, 'hub_id' => $k['hub_id'] ?? $d['hub_id'] ?? null,
                'priority' => !empty($d['urgent']) ? 'urgent' : 'medium', 'due_on' => $d['due_on'] ?? null, 'status' => $staff ? 'assigned' : 'new',
                'assigned_employee_id' => $staff[0] ?? null, 'assigned_at' => $staff ? $now : null, 'raised_by' => mb_substr($d['raised_by'] ?? Vv::userName($r), 0, 30), 'raised_by_user_id' => Vv::userId($r),
                'subject_type' => 'customer',
            ] + ($d['more'] ?? []));
            self::setCrew($r, $id, $staff);
            if ($d['kind'] === 'recovery' && $k) self::listRecovery($id, $k);
            self::log($id, self::KIND_WORDS[$d['kind']] . ' ticket raised' . (($d['note'] ?? '') !== '' ? ': ' . $d['note'] : ''), Vv::userName($r));
            if ($staff) self::log($id, 'Given to ' . self::names($staff), Vv::userName($r));
            self::push($id, $no, $d['title'], $staff);
            return $id;
        });
    }

    private static function setCrew(Request $r, int $id, array $staff): void
    {
        Database::execute('DELETE FROM ticket_technicians WHERE ticket_id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
        foreach ($staff as $e) Database::insert('ticket_technicians', ['tenant_id' => Vv::tenant(), 'ticket_id' => $id, 'employee_id' => $e, 'added_by' => Vv::userId($r)]);
    }

    private static function names(array $staff): string
    {
        if (!$staff) return 'nobody';
        $rows = Database::fetchAll('SELECT id, name FROM employees WHERE id IN (' . implode(',', array_map('intval', $staff)) . ')');
        $by = array_column($rows, 'name', 'id');
        return implode(' and ', array_map(static fn($e) => $by[$e] ?? '?', $staff));
    }

    public static function assign(Request $r, int $id, array $staff): void
    {
        Vv::save(function () use ($r, $id, $staff): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            self::assertOpen($t);
            if ($t['kind'] === 'recharge') Response::error('The office does this in the portal. Nobody has to go.', 409);
            $before = array_column(self::crews([$id])[$id] ?? [], 'id');
            if ($before === $staff) return;
            self::setCrew($r, $id, $staff);
            // A new first person has to accept it themselves.
            $same = $staff && (int)$t['assigned_employee_id'] === $staff[0];
            Database::update('tickets', ['assigned_employee_id' => $staff[0] ?? null, 'assigned_at' => $staff ? ($same ? $t['assigned_at'] : date('Y-m-d H:i:s')) : null]
                + ($same ? [] : ['status' => $staff ? 'assigned' : 'new', 'accepted_at' => null, 'accepted_by_employee_id' => null]), ['id' => $id]);
            self::log($id, $staff ? 'Given to ' . self::names($staff) : 'Taken back from staff', Vv::userName($r));
            self::push($id, $t['ticket_number'], $t['title'], array_values(array_diff($staff, $before)));
        });
    }

    public static function accept(Request $r, int $id, ?int $employeeId): void
    {
        Vv::save(function () use ($r, $id, $employeeId): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            if ($t['status'] === 'accepted') return;
            if ($t['status'] !== 'assigned') Response::error($t['status'] === 'new' ? 'Give the ticket to someone first' : 'This ticket is finished', 409);
            Database::update('tickets', ['status' => 'accepted', 'accepted_at' => date('Y-m-d H:i:s'), 'accepted_by_employee_id' => $employeeId ?? $t['assigned_employee_id'], 'started_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            self::log($id, 'Accepted', Vv::userName($r));
        });
    }

    public static function assertOpen(array $t): void
    {
        if (!in_array($t['status'], ['new', 'assigned', 'accepted'], true)) Response::error('This ticket is already ' . $t['status'], 409);
    }

    /** Photos count for the visit they were taken on: after a temporary fix or a reopening, both are needed again. This is the last photo of the visit before. */
    public static function photosAfter(int $id): int
    {
        return (int)(Database::fetch('SELECT photos_after FROM tickets WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()])['photos_after'] ?? 0);
    }

    private static function lastPhoto(int $id): int
    {
        return (int)(Database::fetch("SELECT MAX(attachment_id) AS m FROM attachments WHERE entity_type = 'ticket' AND entity_id = ? AND tenant_id = ?", [$id, Vv::tenant()])['m'] ?? 0);
    }

    /** @return array<string> which of the two required photos are still missing */
    public static function missingPhotos(int $id): array
    {
        $have = array_column(Database::fetchAll("SELECT DISTINCT category FROM attachments WHERE entity_type = 'ticket' AND entity_id = ? AND tenant_id = ? AND category IN ('issue_photo','power_photo') AND attachment_id > ?", [$id, Vv::tenant(), self::photosAfter($id)]), 'category');
        return array_values(array_diff(['issue_photo', 'power_photo'], $have));
    }

    public static function addPhoto(Request $r, int $id, string $type): int
    {
        $t = self::row($id);
        self::assertOpen($t);
        if (!in_array($type, ['issue', 'power', 'other'], true)) Response::error('Choose which photo this is', 422);
        $file = FileStore::putAttendanceProof($_FILES['photo'] ?? []);
        return FileStore::createAttachment('ticket', $id, $type . '_photo', $file, Vv::userId($r));
    }

    public static function streamPhoto(int $id, int $photoId): never
    {
        $a = Database::fetch("SELECT * FROM attachments WHERE attachment_id = ? AND entity_type = 'ticket' AND entity_id = ? AND tenant_id = ?", [$photoId, $id, Vv::tenant()]);
        if (!$a) Response::error('Photo not found', 404);
        if ($a['file_path'] === '') Response::error('This photo was removed in a photo clean-up', 410);
        FileStore::stream((string)$a['file_path'], $a['original_name'], $a['mime_type'], false);
        exit;
    }

    /**
     * Finishes an issue, or marks it as a temporary fix. An issue needs both photos, the power reading and what was
     * wrong. `Fixed fully` waits for the office to close it; a temporary fix stays open, urgent, with its date.
     */
    public static function finishIssue(Request $r, int $id, array $b, ?int $employeeId, bool $needPlace): string
    {
        $result = Vv::oneOf($b, 'result', 'Fixed fully or Temporary fix', ['full', 'temporary']);
        $power  = Vv::text($b, 'power_reading', 'Power reading', 20, true);
        $found  = Vv::text($b, 'found', 'What was wrong', 255, true);
        [$lat, $lng] = Vv::latLng($b);
        if ($needPlace && $lat === null) Vv::fail('latitude', 'Switch on location on the phone, then finish the job');
        $reason = ''; $date = null;
        if ($result === 'temporary') {
            $reason = Vv::text($b, 'temp_reason', 'Reason', 255, true);
            $date   = Vv::date($b, 'temp_date', 'Finish on', true);
            if ($date <= date('Y-m-d')) Vv::fail('temp_date', 'Choose tomorrow or a later day');
        }
        $lines = Materials::readLines($b, 'items', true, false); $why = Vv::oneOf($b, 'items_reason', 'why the item was changed', ['replacement', 'epon_gpon'], 'replacement');
        return Vv::save(function () use ($r, $id, $employeeId, $result, $power, $found, $lat, $lng, $reason, $date, $lines, $why): string {
            $t = Vv::lock('tickets', $id, 'Ticket');
            self::assertOpen($t);
            if ($t['kind'] !== 'issue') Response::error('This is not an issue ticket', 409);
            $missing = self::missingPhotos($id);
            if ($missing) Response::error('Two photos are needed: ' . implode(' and ', array_map(static fn($m) => $m === 'issue_photo' ? 'the issue' : 'the power level', $missing)) . (count($missing) > 1 ? ' are' : ' is') . ' missing', 422);
            $now = date('Y-m-d H:i:s');
            $common = ['power_reading' => $power, 'found' => $found, 'finish_lat' => $lat, 'finish_lng' => $lng, 'accepted_at' => $t['accepted_at'] ?? $now, 'accepted_by_employee_id' => $t['accepted_by_employee_id'] ?? $employeeId];
            if ($result === 'full') {
                Database::update('tickets', $common + ['status' => 'fixed', 'resolved_at' => $now, 'finished_by' => $employeeId, 'temp_fix' => 0], ['id' => $id]);
                self::log($id, "Fixed fully. $found. Power $power", Vv::userName($r));
            } else {
                Database::update('tickets', $common + ['status' => 'accepted', 'priority' => 'urgent', 'temp_fix' => 1, 'temp_reason' => $reason, 'temp_date' => $date, 'temp_set_at' => $now, 'photos_after' => self::lastPhoto($id), 'temp_count' => (int)$t['temp_count'] + 1, 'due_on' => $date], ['id' => $id]);
                self::log($id, "Temporary fix: $reason. Finish on " . Vv::show($date) . ". $found. Power $power", Vv::userName($r));
            }
            if ($t['connection_id']) Database::update('customer_connections', ['power_level' => $power], ['id' => (int)$t['connection_id']]);
            if ($lines) Materials::use($r, ['staff' => self::crewIds($id, $employeeId), 'ticket_id' => $id, 'customer_id' => $t['customer_id'] ? (int)$t['customer_id'] : null, 'connection_id' => $t['connection_id'] ? (int)$t['connection_id'] : null, 'reason' => $why], $lines);
            return $result;
        });
    }

    /** The people on a ticket, the one who does it now first. @return int[] */
    private static function crewIds(int $id, ?int $first): array
    {
        return array_values(array_unique(array_filter([$first, ...array_column(self::crews([$id])[$id] ?? [], 'id')])));
    }

    /** The money is in: nothing is left to do on the ticket. */
    public static function finishCollection(Request $r, int $id, string $bill, ?int $employeeId): void
    {
        $t = Vv::lock('tickets', $id, 'Ticket');
        if ($t['kind'] !== 'collection' || !in_array($t['status'], ['new', 'assigned', 'accepted'], true)) return;
        $now = date('Y-m-d H:i:s');
        Database::update('tickets', ['status' => 'closed', 'accepted_at' => $t['accepted_at'] ?? $now, 'accepted_by_employee_id' => $t['accepted_by_employee_id'] ?? $employeeId, 'resolved_at' => $now, 'closed_at' => $now, 'finished_by' => $employeeId, 'found' => "Collected, bill $bill"], ['id' => $id]);
        self::log($id, "Collected, bill $bill", Vv::userName($r));
    }

    // ── Recharge now, pay later ───────────────────────────────────────────────

    /**
     * What a Recharge ticket asks for, from a form: who asked, the plan, the exact amount, and when they pay. `pay_when` is
     * `date` with `pay_on`, or `next`: with next month. @return array<string,mixed> columns of the ticket
     */
    public static function readRecharge(array $b, array $k): array
    {
        if ($k['service'] === 'BSNL') Vv::fail('connection_id', 'BSNL customers pay online themselves');
        if ($k['status'] !== 'active') Vv::fail('connection_id', 'This connection is not active');
        $planId = array_key_exists('ask_plan_id', $b) ? Vv::id($b, 'ask_plan_id', 'a plan') : $k['plan_id'];
        $plan = $planId ? Vv::find('mptv_recharge_plans', $planId, 'Plan') : null; $same = $planId === $k['plan_id'];
        if ($plan && $plan['service'] !== '' && $plan['service'] !== $k['service']) Vv::fail('ask_plan_id', "That plan is for {$plan['service']}");
        if (!$plan && $k['plan_name'] === '' && array_key_exists('ask_plan_id', $b)) Vv::fail('ask_plan_id', 'Choose the plan');
        $when = Vv::oneOf($b, 'pay_when', 'when they will pay', ['date', 'next']); $payOn = $when === 'date' ? Vv::date($b, 'pay_on', 'The day they pay', true) : null;
        if ($payOn !== null && $payOn < date('Y-m-d')) Vv::fail('pay_on', 'The day they pay cannot be before today');
        if ($payOn !== null && $payOn > Vv::addMonths(date('Y-m-d'), 12)) Vv::fail('pay_on', 'The day they pay can be at most one year away');
        return ['asked_by' => Vv::text($b, 'asked_by', 'Who asked', 120) ?: mb_substr((string)$k['customer_name'], 0, 120), 'ask_plan_id' => $planId, 'ask_plan_name' => $same && $k['plan_name'] !== '' ? $k['plan_name'] : (string)($plan['name'] ?? $k['plan_name']), 'ask_months' => $same || !$plan ? $k['months'] : max(1, (int)$plan['months']),
            'ask_amount' => Vv::money($b, 'ask_amount', 'Amount', true), 'pay_on' => $payOn];
    }

    /** Only one at a time, and never for a month that is paid already: it would be asked for twice. */
    public static function assertNoRecharge(int $connectionId): void
    {
        if ($t = Recharges::askedTicket($connectionId)) Response::error("There is an open Recharge ticket for this connection already: {$t['ticket_number']}", 409);
        if ($a = Recharges::ahead($connectionId)) Response::error('The month from ' . Vv::show($a[0]['period_start']) . ' is paid already and not recharged yet. Mark it as recharged first.', 409);
    }

    /** The office recharged it in the portal: the month is given, unpaid, with the promised day. Returns the month's id. */
    public static function finishRecharge(Request $r, int $id, string $on, ?string $end): int
    {
        return (int)Vv::save(function () use ($r, $id, $on, $end): int {
            $t = Vv::lock('tickets', $id, 'Ticket'); self::assertOpen($t);
            if ($t['kind'] !== 'recharge') Response::error('This is not a Recharge ticket', 409);
            $x = Vv::find('recharges', Recharges::giveLater($r, $t, $on, $end), 'Month');
            self::closeRecharge($r, $id, 'Recharged ' . Vv::show($x['period_start']) . ' to ' . Vv::show($x['period_end']) . '. ' . Vv::inr((float)$x['amount']) . ' to be paid ' . ($x['pay_next'] ? 'with next month, ' : 'on ') . Vv::show($x['pay_on']), Vv::employeeId($r));
            return (int)$x['id'];
        });
    }

    public static function closeRecharge(Request $r, int $id, string $found, ?int $employeeId): void
    {
        $now = date('Y-m-d H:i:s');
        Database::update('tickets', ['status' => 'closed', 'accepted_at' => $now, 'resolved_at' => $now, 'closed_at' => $now, 'finished_by' => $employeeId, 'found' => mb_substr($found, 0, 255)], ['id' => $id]);
        self::log($id, $found, Vv::userName($r));
    }

    /** What a recovery has to bring back: the ONT we know of, and the other words of the list. */
    private static function listRecovery(int $id, array $k): void
    {
        $put = static fn(string $label, string $make = '', string $mac = '') => Database::insert('recovery_items', ['tenant_id' => Vv::tenant(), 'ticket_id' => $id, 'label' => $label, 'make' => $make, 'mac' => $mac]);
        $units = Database::fetchAll("SELECT COALESCE(p.name, m.name) AS name, m.make, m.mac_address FROM machines m LEFT JOIN products p ON p.id = m.product_id WHERE m.tenant_id = ? AND m.connection_id = ? AND m.status = 'active' ORDER BY m.id", [Vv::tenant(), (int)$k['id']]);
        foreach ($units as $u) $put($u['name'], $u['make'], $u['mac_address']);
        $known = array_column($units, 'mac_address');
        foreach (Database::fetchAll("SELECT label FROM list_options WHERE tenant_id = ? AND list_key = 'recovery_item' AND is_active = 1 ORDER BY sort, id", [Vv::tenant()]) as $w) {
            if (strcasecmp($w['label'], 'ONT') === 0) { if (!$units || ($k['mac'] !== '' && !in_array($k['mac'], $known, true))) $put('ONT', $k['make'], $k['mac']); }
            else $put($w['label']);
        }
    }

    public static function recoveryItems(int $id): array
    {
        return array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'label' => $x['label'], 'make' => $x['make'], 'mac' => $x['mac'], 'qty' => (float)$x['qty'], 'recovered' => $x['recovered'] === null ? null : (bool)$x['recovered'], 'reason' => $x['reason'], 'return_id' => $x['return_id'] === null ? null : (int)$x['return_id'], 'return_no' => $x['return_no'], 'return_status' => $x['return_status']],
            Database::fetchAll('SELECT i.*, r.return_no, r.status AS return_status FROM recovery_items i LEFT JOIN item_returns r ON r.id = i.return_id WHERE i.tenant_id = ? AND i.ticket_id = ? ORDER BY i.id', [Vv::tenant(), $id]));
    }

    /**
     * Every item is ticked as recovered, or has a reason why not. What came along is in the technician's name until the
     * store receives it, and the connection is disconnected.
     */
    public static function finishRecovery(Request $r, int $id, array $b, ?int $employeeId): void
    {
        $said = []; foreach ((array)($b['items'] ?? []) as $x) if (is_array($x) && !empty($x['id'])) $said[(int)$x['id']] = $x;
        Vv::save(function () use ($r, $id, $said, $employeeId): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            self::assertOpen($t);
            if ($t['kind'] !== 'recovery') Response::error('This is not a recovery ticket', 409);
            if (!$t['assigned_employee_id'] && !$employeeId) Response::error('Give the ticket to staff first', 409);
            $crew = self::crewIds($id, $employeeId); $c = ['staff' => $crew, 'ticket_id' => $id, 'customer_id' => (int)$t['customer_id'], 'connection_id' => (int)$t['connection_id']]; $got = 0;
            foreach (self::recoveryItems($id) as $i) {
                $x = $said[$i['id']] ?? []; $yes = $x['recovered'] ?? null;
                if ($yes === null || $yes === '') Vv::fail('items', "Tick {$i['label']}: recovered or not");
                if (!filter_var($yes, FILTER_VALIDATE_BOOLEAN)) {
                    $why = Vv::text($x, 'reason', "The reason for {$i['label']}", 255, true);
                    Database::update('recovery_items', ['recovered' => 0, 'reason' => $why], ['id' => $i['id']]);
                    continue;
                }
                $mac = $i['mac'] !== '' ? $i['mac'] : Connections::mac($x); $got++;
                $unit = $mac !== '' ? Database::fetch("SELECT * FROM machines WHERE tenant_id = ? AND mac_address = ? AND status = 'active' LIMIT 1", [Vv::tenant(), $mac]) : null;
                $ret = Materials::expect($r, $c, $unit ?: null, ['item_name' => $i['label'], 'make' => $i['make'] ?: ($unit['make'] ?? ''), 'mac' => $mac, 'qty' => $i['qty'], 'product_id' => $unit['product_id'] ?? null, 'reason' => 'recovery']);
                Database::update('recovery_items', ['recovered' => 1, 'mac' => $mac, 'return_id' => $ret], ['id' => $i['id']]);
            }
            $now = date('Y-m-d H:i:s');
            // Nothing came back: there is nothing for the store to receive.
            Database::update('tickets', ['status' => $got ? 'fixed' : 'closed', 'resolved_at' => $now, 'closed_at' => $got ? null : $now, 'accepted_at' => $t['accepted_at'] ?? $now, 'accepted_by_employee_id' => $t['accepted_by_employee_id'] ?? $crew[0] ?? null, 'finished_by' => $employeeId ?? $crew[0] ?? null, 'found' => $got ? "$got items collected" : 'Nothing could be collected'], ['id' => $id]);
            Database::update('customer_connections', ['status' => 'disconnected', 'disconnected_on' => date('Y-m-d'), 'disconnect_on' => null], ['id' => (int)$t['connection_id']]);
            Connections::note((int)$t['customer_id'], (int)$t['connection_id'], 'disconnected', "Disconnected, items collected with {$t['ticket_number']}", Vv::userName($r));
            Connections::syncCustomer((int)$t['customer_id']);
            self::log($id, $got ? "$got items collected" : 'Nothing could be collected', Vv::userName($r));
        });
    }

    /** Office work: done, with a note. */
    public static function finishOffice(Request $r, int $id, string $note, ?int $employeeId): void
    {
        Vv::save(function () use ($r, $id, $note, $employeeId): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            self::assertOpen($t);
            Database::update('tickets', ['status' => 'fixed', 'resolved_at' => date('Y-m-d H:i:s'), 'finished_by' => $employeeId, 'found' => mb_substr($note, 0, 255)], ['id' => $id]);
            self::log($id, 'Done' . ($note !== '' ? ": $note" : ''), Vv::userName($r));
        });
    }

    public static function close(Request $r, int $id): void
    {
        Vv::save(function () use ($r, $id): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            if ($t['status'] !== 'fixed') Response::error($t['status'] === 'closed' ? 'This ticket is closed already' : 'Finish the ticket before closing it', 409);
            Database::update('tickets', ['status' => 'closed', 'closed_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            self::log($id, 'Closed', Vv::userName($r));
        });
    }

    public static function reopen(Request $r, int $id, string $reason): void
    {
        Vv::save(function () use ($r, $id, $reason): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            if (!in_array($t['status'], ['fixed', 'closed'], true)) Response::error('Only a finished ticket can be opened again', 409);
            if (in_array($t['kind'], ['collection', 'recovery', 'recharge'], true)) Response::error('Raise a new ticket for this', 409);
            Database::update('tickets', ['status' => $t['assigned_employee_id'] ? 'assigned' : 'new', 'resolved_at' => null, 'closed_at' => null, 'accepted_at' => null, 'accepted_by_employee_id' => null, 'finished_by' => null, 'reopened_at' => date('Y-m-d H:i:s'), 'photos_after' => self::lastPhoto($id), 'priority' => 'urgent'], ['id' => $id]);
            self::log($id, "Opened again: $reason", Vv::userName($r));
        });
    }

    public static function cancel(Request $r, int $id, string $reason): void
    {
        Vv::save(function () use ($r, $id, $reason): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            self::assertOpen($t);
            Database::update('tickets', ['status' => 'cancelled', 'cancel_reason' => $reason, 'temp_fix' => 0], ['id' => $id]);
            self::log($id, "Cancelled: $reason", Vv::userName($r));
        });
    }

    /** The phone rings for a new job. A phone that is not signed up for this is no reason to fail the save. */
    private static function push(int $id, string $no, string $title, array $staff): void
    {
        foreach ($staff as $e) {
            try { WebPush::sendJobAssigned(Vv::tenant(), $e, $id, $no, $title); } catch (\Throwable $x) { error_log('[Tickets] push: ' . $x->getMessage()); }
        }
    }
}
