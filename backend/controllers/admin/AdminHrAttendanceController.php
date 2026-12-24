<?php
declare(strict_types=1);

/**
 * the business — HR attendance (the daily register).
 *
 * Distinct from AdminAttendanceLogController, which records §3.1 proof-of-visit
 * sessions against a ticket. This is "was this person at work today", one row
 * per employee per day, and it is what a payroll or leave conversation is based
 * on. The two answer different questions and are not derivable from each other:
 * a technician can have three job visits and still have left at noon.
 *
 * GET  /admin/hr/attendance            — register (month, date, employee_id, status)
 * GET  /admin/hr/attendance/summary    — per-employee totals for a month
 * GET  /admin/hr/attendance/me         — my own row for today + this month
 * POST /admin/hr/attendance/check-in   — mark myself in
 * POST /admin/hr/attendance/check-out  — mark myself out
 * POST /admin/hr/attendance/mark       — a manager records/corrects someone's day
 */
class AdminHrAttendanceController
{
    /**
     * What a manager may mark by hand.
     *
     * `permission` is intentionally NOT here. It is written only by an approved
     * permission request (AdminLeaveController::markAttendanceAsPermission),
     * because the status asserts that somebody signed those hours off — and a
     * hand-typed one would assert an approval that does not exist. The register
     * displays it; this endpoint will not accept it.
     */
    public const STATUSES = ['present', 'absent', 'half_day', 'leave', 'week_off', 'holiday'];

    private const SELECT_BASE = "SELECT a.*, e.name AS employee_name, e.staff_role, h.name AS hub_name
          FROM hr_attendance a
          JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
          LEFT JOIN hubs  h ON h.id = e.hub_id     AND h.tenant_id = e.tenant_id";

    // ── Register ─────────────────────────────────────────────────────────────

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::SELECT_BASE . ' WHERE a.tenant_id = ?';
        $params   = [$tenantId];

        // §5 — a technician sees their own register, not the whole company's.
        // Before the query filters, so ?employee_id= cannot point elsewhere.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND a.employee_id = ?';
            $params[] = $ownId;
        }

        if ($e = $request->query('employee_id')) { $sql .= ' AND a.employee_id = ?'; $params[] = (int)$e; }
        if ($d = $request->query('date'))        { $sql .= ' AND a.date = ?';        $params[] = (string)$d; }
        if ($m = $request->query('month')) {
            // A range on the column, not DATE_FORMAT() of it, so the index is used.
            if (!preg_match('/^\d{4}-\d{2}$/', (string)$m)) Response::error('month must be YYYY-MM', 422);
            $sql .= ' AND a.date >= ? AND a.date < ?';
            $params[] = $m . '-01';
            $params[] = date('Y-m-d', strtotime($m . '-01 +1 month'));
        }
        if ($s = $request->query('status'))      { $sql .= ' AND a.status = ?';      $params[] = (string)$s; }
        // Whose register this is, by role. Validated against the closed list
        // rather than passed through: staff_role decides what somebody may
        // touch, and an unrecognised value here would quietly return nothing
        // and read as "nobody was in".
        if ($r = $request->query('staff_role')) {
            if (!StaffRole::isValid((string)$r)) {
                Response::error('staff_role must be one of: ' . implode(', ', StaffRole::allKeys()), 422);
            }
            $sql .= ' AND e.staff_role = ?';
            $params[] = (string)$r;
        }
        $from = (string)($request->query('from') ?? '');
        $to   = (string)($request->query('to') ?? '');
        if ($from !== '') { $sql .= ' AND a.date >= ?'; $params[] = $from; }
        if ($to !== '')   { $sql .= ' AND a.date <= ?'; $params[] = $to; }

        // The register is one row per person per day, so "everything" grows by
        // the head count every day: three years of 120 staff is 130,000 rows,
        // which ran this request out of memory (checklist 4.1). Asked for no
        // dates at all, it shows the last 31 days; asked for a range, at most
        // a year — the screens send a month or a from/to well inside that.
        $dated = $request->query('date') || $request->query('month') || $from !== '' || $to !== '';
        if (!$dated) {
            $sql .= ' AND a.date >= ?';
            $params[] = date('Y-m-d', strtotime('-30 days'));
        } elseif (!$request->query('employee_id') && !$ownId) {
            $start = $from !== '' ? strtotime($from) : strtotime('-1 year', $to !== '' ? strtotime($to) : time());
            $end   = $to !== '' ? strtotime($to) : time();
            if ($start !== false && $end !== false && $end - $start > 366 * 86400) {
                Response::error('Pick a date range of one year or less for the whole register, or choose one person.', 422);
            }
        }

        $rows = Database::fetchAll($sql . ' ORDER BY a.date DESC, e.name ASC', $params);
        Response::success(array_map([$this, 'format'], $rows));
    }

    /**
     * Per-employee totals for a month — the view a manager actually reads.
     *
     * Every active employee appears, including those with no rows at all, because
     * a person missing from the register is exactly who you are looking for.
     */
    /**
     * One day of the register.
     *
     * Scoped like index(): a technician reads their own days. 404 rather than
     * 403, so a refusal does not confirm somebody else's row exists.
     */
    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE a.id = ? AND a.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Attendance row not found', 404);

        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$row['employee_id'] !== $ownId) {
            Response::error('Attendance row not found', 404);
        }

        Response::success($this->format($row));
    }

    public function summary(Request $request): void
    {
        $tenantId = Database::tenantId();
        $month    = (string)($request->query('month') ?: date('Y-m'));

        if (!preg_match('/^\d{4}-\d{2}$/', $month)) {
            Response::error('month must be YYYY-MM', 422);
        }

        $sql = "SELECT e.id AS employee_id, e.name AS employee_name, e.staff_role,
                       h.name AS hub_name,
                       SUM(a.status = 'present')  AS present_days,
                       SUM(a.status = 'absent')   AS absent_days,
                       SUM(a.status = 'half_day') AS half_days,
                       SUM(a.status = 'leave')    AS leave_days,
                       COALESCE(SUM(a.hours_worked), 0) AS total_hours,
                       COALESCE(SUM(a.late_minutes), 0) AS total_late_minutes
                  FROM employees e
                  LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
                  LEFT JOIN hr_attendance a
                         ON a.employee_id = e.id AND a.tenant_id = e.tenant_id
                        AND DATE_FORMAT(a.date, '%Y-%m') = ?
                 WHERE e.tenant_id = ? AND e.status = 'active'";
        $params = [$month, $tenantId];

        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND e.id = ?';
            $params[] = $ownId;
        }

        $rows = Database::fetchAll($sql . ' GROUP BY e.id ORDER BY e.name ASC', $params);

        Response::success([
            'month' => $month,
            'rows'  => array_map(static fn(array $r): array => [
                'employee_id'        => (int)$r['employee_id'],
                'employee_name'      => $r['employee_name'],
                'staff_role'         => $r['staff_role'],
                'hub_name'           => $r['hub_name'],
                'present_days'       => (int)$r['present_days'],
                'absent_days'        => (int)$r['absent_days'],
                'half_days'          => (int)$r['half_days'],
                'leave_days'         => (int)$r['leave_days'],
                'total_hours'        => round((float)$r['total_hours'], 2),
                'total_late_minutes' => (int)$r['total_late_minutes'],
            ], $rows),
        ]);
    }

    // ── Self service ─────────────────────────────────────────────────────────

    /** Today's own row plus this month's, for the "my attendance" panel. */
    public function me(Request $request): void
    {
        $tenantId   = Database::tenantId();
        $employeeId = $this->ownEmployeeId($request);

        // An admin has no employee record; say so rather than 403 — they are
        // allowed on the page, they just have nothing of their own to mark.
        if (!$employeeId) {
            Response::success(['linked' => false, 'today' => null, 'month' => []]);
            return;
        }

        $today = Database::fetch(
            'SELECT * FROM hr_attendance WHERE employee_id = ? AND tenant_id = ? AND date = ? LIMIT 1',
            [$employeeId, $tenantId, date('Y-m-d')]
        );
        $month = Database::fetchAll(
            "SELECT * FROM hr_attendance
              WHERE employee_id = ? AND tenant_id = ? AND DATE_FORMAT(date, '%Y-%m') = ?
              ORDER BY date DESC",
            [$employeeId, $tenantId, date('Y-m')]
        );

        Response::success([
            'linked' => true,
            'today'  => $today ? $this->format($today) : null,
            'month'  => array_map([$this, 'format'], $month),
        ]);
    }

    public function checkIn(Request $request): void
    {
        $tenantId   = Database::tenantId();
        $employeeId = $this->requireOwnEmployee($request);
        $today      = date('Y-m-d');
        $now        = date('Y-m-d H:i:s');

        $existing = Database::fetch(
            'SELECT * FROM hr_attendance WHERE employee_id = ? AND tenant_id = ? AND date = ? LIMIT 1',
            [$employeeId, $tenantId, $today]
        );
        if ($existing && !empty($existing['check_in'])) {
            Response::error('You have already checked in today.', 409);
        }

        // v2 §3.3 / §3.4 — checked BEFORE the row is touched, so a refused
        // check-in leaves no half-written attendance behind.
        [$lat, $lng, $within, $boundary] = $this->geofence($request, $employeeId);

        $lateMinutes = $this->lateMinutes($now);

        if ($existing) {
            Database::update('hr_attendance', [
                'check_in'        => $now,
                'status'          => 'present',
                'late_minutes'    => $lateMinutes,
                'source'          => 'self',
                'check_in_lat'    => $lat,
                'check_in_lng'    => $lng,
                'check_in_within' => $within === null ? null : ($within ? 1 : 0),
                'boundary_name'   => $boundary,
            ], ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]);
            $id = (int)$existing['id'];
        } else {
            $id = Database::insert('hr_attendance', [
                'tenant_id'    => $tenantId,
                'employee_id'  => $employeeId,
                'date'         => $today,
                'status'       => 'present',
                'check_in'     => $now,
                'late_minutes' => $lateMinutes,
                'source'       => 'self',
                'marked_by'    => (int)($request->user['user_id'] ?? 0) ?: null,
                'check_in_lat'    => $lat,
                'check_in_lng'    => $lng,
                'check_in_within' => $within === null ? null : ($within ? 1 : 0),
                'boundary_name'   => $boundary,
            ]);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Checked in');
    }

    public function checkOut(Request $request): void
    {
        $tenantId   = Database::tenantId();
        $employeeId = $this->requireOwnEmployee($request);
        $today      = date('Y-m-d');
        $now        = date('Y-m-d H:i:s');

        $existing = Database::fetch(
            'SELECT * FROM hr_attendance WHERE employee_id = ? AND tenant_id = ? AND date = ? LIMIT 1',
            [$employeeId, $tenantId, $today]
        );
        if (!$existing || empty($existing['check_in'])) {
            Response::error('Check in first — there is nothing to check out of.', 409);
        }
        if (!empty($existing['check_out'])) {
            Response::error('You have already checked out today.', 409);
        }

        // §3.3 is explicit that BOTH check-in and check-out happen inside the
        // boundary, so the same test runs again rather than trusting the morning.
        [$outLat, $outLng, $outWithin] = $this->geofence($request, $employeeId);

        $hours = round((strtotime($now) - strtotime((string)$existing['check_in'])) / 3600, 2);

        // Half a day, measured against the day the owner configured rather than
        // a fixed four hours. On an 09:00-18:00 setting that is the same 4.5
        // hours it always was; on a six-hour day it is three, which is what
        // "half day" has to mean for the register to be read for payroll.
        $day       = $this->workingDay();
        $fullHours = ($day['end'] - $day['start']) / 60;

        Database::update('hr_attendance', [
            'check_out'    => $now,
            'hours_worked' => max(0, $hours),
            'early_minutes' => $this->earlyMinutes($now),
            'status'       => $hours < ($fullHours / 2) ? 'half_day' : 'present',
            // v2 §3.3 — where the day was closed, and the verdict at that moment.
            'check_out_lat'    => $outLat,
            'check_out_lng'    => $outLng,
            'check_out_within' => $outWithin === null ? null : ($outWithin ? 1 : 0),
        ], ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]);

        Response::success($this->fetchOne((int)$existing['id'], $tenantId), 'Checked out');
    }

    // ── Manager entry ────────────────────────────────────────────────────────

    /**
     * Record or correct one person's day. Idempotent on (employee, date) — the
     * UNIQUE key means marking the same day twice edits it instead of duplicating.
     */
    public function mark(Request $request): void
    {
        $tenantId = Database::tenantId();
        $body     = $request->body();

        // Self-service is check-in/check-out. Marking somebody's day is a
        // manager's act, so a technician cannot reach it even for themselves.
        if (Mptv::scopeToOwnEmployee($request)) {
            Response::error('Only a manager can record attendance for a day.', 403);
        }

        $employeeInput = $body['employee_id'] ?? null;
        if (filter_var($employeeInput, FILTER_VALIDATE_INT) === false || (int)$employeeInput <= 0) {
            Response::error('employee_id must be a positive integer', 422);
        }
        $employeeId = (int)$employeeInput;
        $date       = trim((string)($body['date'] ?? ''));
        $status     = strtolower(trim((string)($body['status'] ?? '')));

        if ($employeeId <= 0)                          Response::error('employee_id is required', 422);
        $parsedDate = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
        if (!$parsedDate || $parsedDate->format('Y-m-d') !== $date) Response::error('date must be a valid YYYY-MM-DD date', 422);
        if (!in_array($status, self::STATUSES, true))   Response::error('status must be one of: ' . implode(', ', self::STATUSES), 422);
        if ($date > date('Y-m-d'))                      Response::error('Attendance cannot be recorded for a future date', 422);

        $employee = Database::fetch(
            'SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$employeeId, $tenantId]
        );
        if (!$employee) Response::error('Employee not found', 404);

        [$id, $existing] = $this->writeDay(
            $tenantId,
            $employeeId,
            $date,
            $status,
            $body['check_in']  ?? null,
            $body['check_out'] ?? null,
            $body['note']      ?? null,
            (int)($request->user['user_id'] ?? 0) ?: null
        );

        Response::success($this->fetchOne($id, $tenantId), $existing ? 'Updated' : 'Recorded', $existing ? 200 : 201);
    }

    /**
     * Several people, several days, one request.
     *
     * A month-end catch-up is the same handful of staff across the same handful
     * of dates, and doing it one dialog at a time was the same eight fields
     * retyped forty times. The shape here is deliberately a GRID rather than a
     * list of rows: the dates chosen apply to every person listed, because that
     * is how the day is actually described out loud — "these four were in on
     * Monday, Tuesday and Wednesday".
     *
     * Partial success is real and is reported rather than hidden. One bad row
     * out of forty must not throw away the thirty-nine that were fine, and the
     * caller has to be told which ones did not land — silently writing most of
     * an attendance sheet is worse than writing none of it.
     */
    public function markBulk(Request $request): void
    {
        $tenantId = Database::tenantId();
        $body     = $request->body();

        if (Mptv::scopeToOwnEmployee($request)) {
            Response::error('Only a manager can record attendance for a day.', 403);
        }

        $dates   = is_array($body['dates']   ?? null) ? $body['dates']   : [];
        $entries = is_array($body['entries'] ?? null) ? $body['entries'] : [];

        if (!$dates)   Response::error('Pick at least one date', 422);
        if (!$entries) Response::error('Add at least one staff member', 422);
        // A ceiling, so a mis-built request cannot ask for a hundred thousand
        // writes on shared hosting.
        if (count($dates) * count($entries) > 500) {
            Response::error('That is more than 500 rows in one go. Split it into smaller batches.', 422);
        }

        $today = date('Y-m-d');
        $clean = [];
        foreach ($dates as $raw) {
            $date   = trim((string)$raw);
            $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
            if (!$parsed || $parsed->format('Y-m-d') !== $date) {
                Response::error('"' . $date . '" is not a valid date', 422);
            }
            if ($date > $today) {
                Response::error('Attendance cannot be recorded for a future date (' . $date . ')', 422);
            }
            $clean[$date] = true;
        }
        $dates = array_keys($clean);

        $markedBy = (int)($request->user['user_id'] ?? 0) ?: null;
        $written  = 0;
        $updated  = 0;
        $failures = [];

        foreach ($entries as $index => $entry) {
            $employeeId = (int)($entry['employee_id'] ?? 0);
            $status     = strtolower(trim((string)($entry['status'] ?? '')));

            if ($employeeId <= 0) {
                $failures[] = 'Row ' . ($index + 1) . ': no staff member chosen';
                continue;
            }
            if (!in_array($status, self::STATUSES, true)) {
                $failures[] = 'Row ' . ($index + 1) . ': status must be one of ' . implode(', ', self::STATUSES);
                continue;
            }

            $employee = Database::fetch(
                'SELECT id, name FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$employeeId, $tenantId]
            );
            if (!$employee) {
                $failures[] = 'Row ' . ($index + 1) . ': staff member not found';
                continue;
            }

            foreach ($dates as $date) {
                try {
                    [, $existed] = $this->writeDay(
                        $tenantId,
                        $employeeId,
                        $date,
                        $status,
                        $entry['check_in']  ?? null,
                        $entry['check_out'] ?? null,
                        $entry['note']      ?? null,
                        $markedBy
                    );
                    if ($existed) $updated++; else $written++;
                } catch (\Throwable $e) {
                    $failures[] = $employee['name'] . ' on ' . $date . ': could not be saved';
                }
            }
        }

        Response::success([
            'created'  => $written,
            'updated'  => $updated,
            'failed'   => count($failures),
            'failures' => array_slice($failures, 0, 20),
        ], 'Attendance saved');
    }

    /**
     * Remove one recorded day.
     *
     * A real delete, not a status change: an attendance row written against the
     * wrong person or the wrong date is not a day that happened differently, it
     * is a day that did not happen at all, and leaving it as "absent" would put
     * a mark on somebody's record for a mistake at this desk.
     *
     * Self-service is check-in/check-out, so this is a manager's act for the
     * same reason `mark` is — a technician must not be able to erase their own
     * day.
     */
    public function destroy(Request $request): void
    {
        $tenantId = Database::tenantId();
        $id       = (int)$request->param('id');

        if (Mptv::scopeToOwnEmployee($request)) {
            Response::error('Only a manager can remove a recorded day.', 403);
        }

        $row = Database::fetch(
            'SELECT id FROM hr_attendance WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Attendance record not found', 404);

        Database::execute('DELETE FROM hr_attendance WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Attendance record deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * Write one person's one day, creating or replacing.
     *
     * Shared by `mark` and `markBulk` so the two cannot disagree about what a
     * recorded day is — the derived columns (hours, late, early) are computed
     * here and nowhere else.
     *
     * @return array{0:int,1:bool} [row id, whether it already existed]
     */
    private function writeDay(
        int $tenantId,
        int $employeeId,
        string $date,
        string $status,
        mixed $checkInRaw,
        mixed $checkOutRaw,
        mixed $noteRaw,
        ?int $markedBy
    ): array {
        $checkIn  = $this->timeOnDate($date, $checkInRaw);
        $checkOut = $this->timeOnDate($date, $checkOutRaw);
        $hours    = ($checkIn && $checkOut)
            ? max(0, round((strtotime($checkOut) - strtotime($checkIn)) / 3600, 2))
            : null;

        $existing = Database::fetch(
            'SELECT id FROM hr_attendance WHERE employee_id = ? AND tenant_id = ? AND date = ? LIMIT 1',
            [$employeeId, $tenantId, $date]
        );

        $fields = [
            'status'        => $status,
            'check_in'      => $checkIn,
            'check_out'     => $checkOut,
            'hours_worked'  => $hours,
            'late_minutes'  => $checkIn ? $this->lateMinutes($checkIn) : 0,
            'early_minutes' => $checkOut ? $this->earlyMinutes($checkOut) : 0,
            'source'        => 'manual',
            'note'          => trim((string)($noteRaw ?? '')) ?: null,
            'marked_by'     => $markedBy,
        ];

        if ($existing) {
            Database::update('hr_attendance', $fields, ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]);
            return [(int)$existing['id'], true];
        }

        return [Database::insert('hr_attendance', $fields + [
            'tenant_id'   => $tenantId,
            'employee_id' => $employeeId,
            'date'        => $date,
        ]), false];
    }

    private function ownEmployeeId(Request $request): ?int
    {
        $row = Database::fetch(
            'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? AND status = ? LIMIT 1',
            [(int)($request->user['user_id'] ?? 0), Database::tenantId(), 'active']
        );
        return $row ? (int)$row['id'] : null;
    }

    private function requireOwnEmployee(Request $request): int
    {
        $id = $this->ownEmployeeId($request);
        if (!$id) {
            Response::error('This login is not linked to an active staff record, so it has no attendance of its own.', 403);
        }
        return $id;
    }

    /**
     * The working day, as the owner has it set in Settings.
     *
     * Every one of these used to be a hard-coded `9 * 60` inside lateMinutes()
     * with no setting behind it, no end of day at all, and no grace — so 09:01
     * was a minute late, there was nothing to measure a short day against, and
     * the start could not be changed without an edit to this file.
     *
     * @return array{start:int, end:int, grace:int} minutes from midnight
     */
    private function workingDay(): array
    {
        $start = Mptv::settingInt('hr_day_start_minutes', 9 * 60, 0, 1439);
        $end   = Mptv::settingInt('hr_day_end_minutes',  18 * 60, 1, 1440);
        // A stored pair that got inverted by hand must not make every day
        // negative; the default span is restored instead.
        if ($end <= $start) { $start = 9 * 60; $end = 18 * 60; }
        return ['start' => $start, 'end' => $end, 'grace' => Mptv::settingInt('hr_grace_minutes', 10, 0, 240)];
    }

    /** Minutes from midnight for a datetime string. */
    private static function minuteOfDay(string $at): int
    {
        $ts = strtotime($at);
        return (int)date('G', $ts) * 60 + (int)date('i', $ts);
    }

    /**
     * How late a check-in is, in minutes, or 0.
     *
     * Two things beyond "now minus nine o'clock":
     *
     * 1 · The grace period is real. Somebody at 09:04 against a ten-minute grace
     *     is on time, not four minutes late, and marking them late is how a
     *     register stops being trusted.
     *
     * 2 · Lateness is only counted INSIDE the working day. A check-in after the
     *     day has ended is not lateness — it is a different shift, an overnight
     *     callout, or a correction, and treating it as lateness produced the
     *     figures actually sitting in this database: a 23:05 check-in recorded
     *     as 845 minutes late, and 13:01 as 241. Neither is a person who arrived
     *     late; both are the formula run past the end of the day it describes.
     *     Outside the window it returns 0 and `outsideWindow()` says why.
     */
    private function lateMinutes(string $checkInAt): int
    {
        $day     = $this->workingDay();
        $minutes = self::minuteOfDay($checkInAt);
        if ($minutes > $day['end']) return 0;
        return max(0, $minutes - ($day['start'] + $day['grace']));
    }

    /** True when a punch falls outside the configured day — recorded, not judged. */
    private function outsideWindow(string $at): bool
    {
        $day     = $this->workingDay();
        $minutes = self::minuteOfDay($at);
        return $minutes < $day['start'] || $minutes > $day['end'];
    }

    /**
     * Minutes a check-out is short of the end of the working day, or 0.
     *
     * The counterpart to lateMinutes, and the half that did not exist: with no
     * end of day configured, nothing could tell a full day from an hour. Someone
     * who leaves after the day ends is not early, so it floors at 0.
     */
    private function earlyMinutes(string $checkOutAt): int
    {
        $day     = $this->workingDay();
        $minutes = self::minuteOfDay($checkOutAt);
        if ($minutes < $day['start']) return 0;
        return max(0, $day['end'] - $minutes);
    }

    /** Accepts "09:30" or a full datetime; anchors either to $date. */
    private function timeOnDate(string $date, mixed $value): ?string
    {
        $v = trim((string)$value);
        if ($v === '') return null;
        if (preg_match('/^\d{2}:\d{2}(:\d{2})?$/', $v)) {
            return $date . ' ' . (strlen($v) === 5 ? $v . ':00' : $v);
        }
        $ts = strtotime($v);
        return $ts ? date('Y-m-d H:i:s', $ts) : null;
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE a.id = ? AND a.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'            => (int)$row['id'],
            'employee_id'   => (int)$row['employee_id'],
            'employee_name' => $row['employee_name'] ?? null,
            'staff_role'    => $row['staff_role'] ?? null,
            // v2 §3.3 / §3.4 — null means nothing was checked, not "failed".
            'check_in_within'  => array_key_exists('check_in_within', $row)  && $row['check_in_within']  !== null ? (bool)$row['check_in_within']  : null,
            'check_out_within' => array_key_exists('check_out_within', $row) && $row['check_out_within'] !== null ? (bool)$row['check_out_within'] : null,
            'boundary_name'    => $row['boundary_name'] ?? null,
            /*
             * Where the day was actually marked from.
             *
             * These columns have been written since migration 120 and were
             * returned by nothing, so the only place the position ever appeared
             * was a toast at the instant somebody pressed the button — gone a
             * second later, and never on the register that is read afterwards.
             * Recording a coordinate nobody can look at is not a record.
             */
            'check_in_lat'   => isset($row['check_in_lat'])   && $row['check_in_lat']   !== null ? (float)$row['check_in_lat']   : null,
            'check_in_lng'   => isset($row['check_in_lng'])   && $row['check_in_lng']   !== null ? (float)$row['check_in_lng']   : null,
            'check_out_lat'  => isset($row['check_out_lat'])  && $row['check_out_lat']  !== null ? (float)$row['check_out_lat']  : null,
            'check_out_lng'  => isset($row['check_out_lng'])  && $row['check_out_lng']  !== null ? (float)$row['check_out_lng']  : null,
            'hub_name'      => $row['hub_name'] ?? null,
            'date'          => $row['date'],
            'status'        => $row['status'],
            'check_in'      => $row['check_in'],
            'check_out'     => $row['check_out'],
            'hours_worked'  => $row['hours_worked'] !== null ? (float)$row['hours_worked'] : null,
            'late_minutes'  => (int)($row['late_minutes'] ?? 0),
            'early_minutes' => (int)($row['early_minutes'] ?? 0),
            // Set only on a `permission` day (migration 181). Null everywhere
            // else, including on days where somebody simply left early — an
            // early finish is not a granted permission and must not read as one.
            'permission_hours' => isset($row['permission_hours']) && $row['permission_hours'] !== null
                ? (float)$row['permission_hours'] : null,
            'source'        => $row['source'] ?? 'manual',
            'note'          => $row['note'] ?? null,
        ];
    }

    /**
     * v2 §3.3 / §3.4 — is this person allowed to mark attendance from here?
     *
     * Ends the request with 422 when they are demonstrably outside. Returns
     * [lat, lng, within, boundaryName] otherwise, including the case where there
     * is nothing to check against — see Mptv::attendanceGeofence() for why an
     * unconfigured boundary admits rather than refuses.
     *
     * Coordinates are required only once a boundary exists. Before that, asking
     * for them would break check-in on every desktop browser that declines the
     * permission prompt, for a rule nobody has configured yet.
     */
    private function geofence(Request $request, int $employeeId): array
    {
        $body = $request->body();
        $latInput = $body['latitude'] ?? null;
        $lngInput = $body['longitude'] ?? null;
        $lat = $latInput !== null && $latInput !== '' && is_numeric($latInput) ? (float)$latInput : null;
        $lng = $lngInput !== null && $lngInput !== '' && is_numeric($lngInput) ? (float)$lngInput : null;

        /*
         * Coordinates are mandatory — §3.3/§3.4 say attendance is marked from an
         * allowed place, and a position that may be absent cannot enforce that.
         *
         * This is a TIGHTENING. Until now the clients sent no body at all, the
         * two values came back null, `attendanceGeofence` returned "unknown"
         * rather than "outside", and every row was written with no position and
         * no verdict. The columns have existed since migration 120 and were
         * never once filled. Refusing here is what makes the feature real; the
         * job-visit flow has always refused the same way.
         */
        if ($lat === null || $lng === null) {
            Response::error(
                'Your location is needed to mark attendance. Allow location access and try again.',
                422
            );
        }
        if (!is_finite($lat) || !is_finite($lng)) {
            Response::error('Latitude and longitude must be finite numbers', 422);
        }
        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
            Response::error('Latitude or longitude is outside the possible range', 422);
        }

        $employee = Database::fetch(
            'SELECT id, staff_role, hub_id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$employeeId, Database::tenantId()]
        ) ?: [];

        [$within, $name] = Mptv::attendanceGeofence($employee, $lat, $lng);

        /*
         * Being outside the hub no longer REFUSES the marking.
         *
         * A Field Technician's day starts wherever the first job is, and the
         * radius rule meant somebody who drove straight to a fault could not
         * mark attendance at all — the tool refused the one thing it exists to
         * record. Daily attendance is now allowed from anywhere.
         *
         * What does not change: the position is still mandatory (a check-in
         * with no GPS is not evidence of anything), and the verdict is still
         * worked out and stored in `check_in_within` / `boundary_name`, so a
         * report can still show who marked in from outside their hub. The fact
         * is kept; it just stops being a veto.
         */
        return [$lat, $lng, $within, $name];
    }
}
