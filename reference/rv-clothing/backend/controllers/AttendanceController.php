<?php
declare(strict_types=1);

/**
 * TM-05 Attendance (database/020_hr.sql).
 *
 *   Staff app   check in / check out for the signed-in user's own staff record: the server's clock, GPS if the
 *               phone allows it, an optional selfie (POST /files, entity attendance, then linked here).
 *   Managers    today's register, the monthly grid, marking and correcting a day (always with a note, audited),
 *               holidays and the weekly off. A manager sees and changes the staff of their own locations
 *               (people with no location belong to everyone).
 *
 * Rules: late = checked in after the work start + the grace period (settings); a day with no row that is not a
 * holiday, weekly off or leave counts as absent (services/AttendanceCalendar.php); worked time beyond the person's
 * shift hours is overtime; days on an approved leave are changed by cancelling the leave, not by marking.
 */
class AttendanceController
{
    private const MANUAL_STATUSES = ['present', 'absent', 'half_day', 'holiday', 'week_off'];
    private const SELF_FIELDS = 's.id, s.code, s.name, s.role_title, s.department, s.location_id, s.joining_date, s.exit_date, s.weekly_off_day, s.shift_hours, s.is_active';

    // ── The signed-in person ──────────────────────────────────────────────────

    /** GET /attendance/me?month=YYYY-MM — today's state and the month so far. */
    public function me(Request $request): void
    {
        $month = self::monthParam((string)$request->query('month', date('Y-m')));
        $staff = self::ownStaff($request, false);
        if (!$staff) {
            Response::success(['me' => null, 'shift' => null, 'state' => 'no_staff', 'today' => null, 'rules' => self::rules(), 'location_interval_minutes' => 0, 'last_location_at' => null, 'month' => ['month' => $month, 'days' => [], 'totals' => null]]);
        }
        $today = date('Y-m-d');
        $from = $month . '-01';
        $to = date('Y-m-t', strtotime($from));
        $cells = AttendanceCalendar::build([$staff], $from, $to)[(int)$staff['id']];
        $todayCell = AttendanceCalendar::build([$staff], $today, $today)[(int)$staff['id']][$today];
        $open = self::openRecord((int)$staff['id']);
        $state = self::stateOf($todayCell, $open);
        $place = Database::value('SELECT name FROM locations WHERE id = ?', [$staff['location_id']]);
        $supName = !empty($staff['supervisor_id']) ? Database::value('SELECT name FROM staff WHERE id = ?', [$staff['supervisor_id']]) : null;
        $shiftRow = AttendanceCalendar::shiftFor((int)$staff['id']);
        $shift = $shiftRow ? [
            'id'            => (int)$shiftRow['id'],
            'name'          => $shiftRow['name'],
            'start_time'    => substr((string)$shiftRow['start_time'], 0, 5),
            'end_time'      => substr((string)$shiftRow['end_time'], 0, 5),
            'grace_minutes' => (int)$shiftRow['grace_minutes'],
        ] : null;
        Response::success([
            'me' => [
                'id'              => (int)$staff['id'],
                'code'            => $staff['code'],
                'name'            => $staff['name'],
                'role_title'      => $staff['role_title'],
                'department'      => $staff['department'] ?? null,
                'location_id'     => $staff['location_id'] === null ? null : (int)$staff['location_id'],
                'location_name'   => $place ?: null,
                'supervisor_id'   => !empty($staff['supervisor_id']) ? (int)$staff['supervisor_id'] : null,
                'supervisor_name' => $supName ?: null,
                'shift_hours'     => (float)$staff['shift_hours'],
            ],
            'shift' => $shift,
            'state' => $state,
            'today' => $todayCell + ['open_since' => $open['check_in_at'] ?? null, 'open_date' => $open['work_date'] ?? null],
            'rules' => self::rules(),
            'location_interval_minutes' => (int)Settings::num('field_location_interval_minutes', 0),
            'last_location_at' => Database::value('SELECT MAX(recorded_at) FROM staff_location_points WHERE user_id = ?', [(int)$request->user['user_id']]) ?: null,
            'month' => ['month' => $month, 'days' => array_values(array_map(fn($c) => $c + ['code' => AttendanceCalendar::code($c)], $cells)), 'totals' => AttendanceCalendar::totals($cells)],
        ]);
    }

    /** POST /attendance/check-in (Idempotency-Key) { lat?, lng?, accuracy? } */
    public function checkIn(Request $request): void
    {
        $in = new Input($request->body());
        [$lat, $lng, $acc] = self::point($in);
        $in->done();
        Idempotency::run($request, 'attendance.check_in', function () use ($request, $lat, $lng, $acc) {
            $me = self::ownStaff($request, true);
            Database::fetch('SELECT id FROM staff WHERE id = ? FOR UPDATE', [$me['id']]); // two taps on the button wait for each other
            $now = date('Y-m-d H:i:s');
            $today = date('Y-m-d');
            if ($me['joining_date'] && $me['joining_date'] > $today) throw AppException::businessRule('Your joining date is ' . date('d M Y', strtotime($me['joining_date'])) . '.');
            if ($me['exit_date'] && $me['exit_date'] < $today) throw AppException::businessRule('Your last working day was ' . date('d M Y', strtotime($me['exit_date'])) . '.');
            $open = self::openRecord((int)$me['id']);
            if ($open) throw AppException::businessRule('You are already checked in since ' . date('h:i A', strtotime($open['check_in_at'])) . '. Check out first.');
            $rec = Database::fetch('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ? FOR UPDATE', [$me['id'], $today]);
            if ($rec && $rec['check_in_at']) {
                throw AppException::businessRule('You already checked in and out today (' . date('h:i A', strtotime($rec['check_in_at'])) . ' to ' . date('h:i A', strtotime((string)$rec['check_out_at'])) . ').');
            }
            $halfLeave = false;
            if ($rec && $rec['status'] === 'on_leave') {
                $halfLeave = (bool)Database::value('SELECT half_day FROM leave_requests WHERE id = ?', [$rec['leave_request_id']]);
                if (!$halfLeave) throw AppException::businessRule('You are on approved leave today. If you are working, ask your manager to correct it.');
            }
            $late = $halfLeave ? 0 : AttendanceCalendar::lateMinutes($now, AttendanceCalendar::shiftFor((int)$me['id']));
            $fields = ['check_in_at' => $now, 'in_lat' => $lat, 'in_lng' => $lng, 'in_accuracy' => $acc, 'late_minutes' => $late, 'source' => 'app', 'marked_by' => (int)$request->user['user_id']];
            if ($rec) {
                $status = in_array($rec['status'], ['half_day', 'on_leave'], true) ? $rec['status'] : 'present';
                Database::update('attendance_records', $fields + ['status' => $status], ['id' => (int)$rec['id']]);
                $id = (int)$rec['id'];
                Audit::log($request, 'attendance_check_in', 'attendance_records', $id, ['status' => $rec['status']], ['status' => $status, 'check_in_at' => $now]);
            } else {
                $id = Database::insert('attendance_records', $fields + ['staff_id' => (int)$me['id'], 'work_date' => $today, 'status' => 'present']);
                Audit::log($request, 'attendance_check_in', 'attendance_records', $id, null, ['check_in_at' => $now, 'late_minutes' => $late]);
            }
            $msg = 'Checked in at ' . date('h:i A', strtotime($now)) . ($late > 0 ? ' - ' . self::minutes($late) . ' late' : '');
            return [self::recordOut($id), $msg, 201];
        }, true);
    }

    /** POST /attendance/check-out (Idempotency-Key) { lat?, lng?, accuracy? } */
    public function checkOut(Request $request): void
    {
        $in = new Input($request->body());
        [$lat, $lng, $acc] = self::point($in);
        $in->done();
        Idempotency::run($request, 'attendance.check_out', function () use ($request, $lat, $lng, $acc) {
            $me = self::ownStaff($request, true);
            Database::fetch('SELECT id FROM staff WHERE id = ? FOR UPDATE', [$me['id']]);
            $open = self::openRecord((int)$me['id'], true);
            if (!$open) {
                $done = Database::fetch('SELECT check_out_at FROM attendance_records WHERE staff_id = ? AND work_date = ? AND check_out_at IS NOT NULL', [$me['id'], date('Y-m-d')]);
                if ($done) throw AppException::businessRule('You already checked out at ' . date('h:i A', strtotime($done['check_out_at'])) . '.');
                throw AppException::businessRule('You have not checked in yet.');
            }
            $now = date('Y-m-d H:i:s');
            $worked = max(0, (int)floor((strtotime($now) - strtotime($open['check_in_at'])) / 60));
            $ot = max(0, $worked - (int)round((float)$me['shift_hours'] * 60));
            $early = 0;
            // With a work shift, leaving early and overtime are against the shift's end (brief v2 P5).
            if ($shift = AttendanceCalendar::shiftFor((int)$me['id'])) ['early' => $early, 'overtime' => $ot] = AttendanceCalendar::shiftOut($shift, (string)$open['check_in_at'], $now);
            $otStatus = $ot > 0 ? (WorkShiftController::hasRoute((int)$me['id'], 'overtime') ? 'pending' : 'approved') : 'none';
            Database::update('attendance_records', [
                'check_out_at'     => $now,
                'out_lat'          => $lat,
                'out_lng'          => $lng,
                'out_accuracy'     => $acc,
                'worked_minutes'   => $worked,
                'overtime_minutes' => $ot,
                'overtime_status'  => $otStatus,
                'early_minutes'    => $early,
            ], ['id' => (int)$open['id']]);
            Audit::log($request, 'attendance_check_out', 'attendance_records', (int)$open['id'], null, ['check_out_at' => $now, 'worked_minutes' => $worked, 'overtime_minutes' => $ot, 'overtime_status' => $otStatus]);
            return [self::recordOut((int)$open['id']), 'Checked out at ' . date('h:i A', strtotime($now)) . ' - ' . self::minutes($worked) . ' today', 200];
        }, true);
    }

    /** POST /attendance/records/{id}/overtime { approve: bool, note? } — approve or reject pending overtime minutes (D-B3). */
    public function overtime(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $hasApprove = $in->has('approve');
        $decision = $in->enum('decision', ['approved', 'rejected'], !$hasApprove, null, 'Decision');
        $approve = $hasApprove ? $in->bool('approve', true) : ($decision === 'approved');
        $note = $in->str('note', false, 255, 'Note');
        $in->done();
        $row = Database::transaction(function () use ($request, $id, $approve, $note) {
            $rec = Database::fetch('SELECT ar.*, s.user_id AS staff_user_id, s.location_id, s.name AS staff_name FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id WHERE ar.id = ? FOR UPDATE', [$id]);
            if (!$rec) throw AppException::notFound('Attendance record');
            if ($rec['location_id'] !== null) Scope::assert($request, (int)$rec['location_id']);
            $isSelf = (int)($rec['staff_user_id'] ?? 0) === (int)$request->user['user_id'];
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::forbidden('You cannot approve your own overtime.');
            }
            WorkShiftController::assertApprover($request, (int)$rec['staff_id'], 'overtime');
            if ((int)$rec['overtime_minutes'] <= 0) {
                throw AppException::invalidState('This attendance record has no overtime minutes to decide.');
            }
            $newStatus = $approve ? 'approved' : 'rejected';
            Database::update('attendance_records', [
                'overtime_status'     => $newStatus,
                'overtime_decided_by' => (int)$request->user['user_id'],
                'overtime_decided_at' => date('Y-m-d H:i:s'),
                'overtime_note'       => $note,
            ], ['id' => $id]);
            $auditNew = [
                'overtime_status'  => $newStatus,
                'overtime_minutes' => (int)$rec['overtime_minutes'],
                'note'             => $note,
            ];
            if ($isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, $approve ? 'overtime_approved' : 'overtime_rejected', 'attendance_records', $id, [
                'overtime_status' => $rec['overtime_status'] ?? 'pending',
            ], $auditNew);
            return self::recordOut($id);
        });
        Response::success($row, $approve ? 'Overtime approved' : 'Overtime rejected');
    }

    /** POST /attendance/records/{id}/photo { file_id, when: in|out } — link the selfie uploaded through /files to the check-in / check-out. */
    public function photo(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $fileId = $in->int('file_id', true, 1, PHP_INT_MAX, 'Photo');
        $when = $in->enum('when', ['in', 'out'], false, 'in', 'Photo of');
        $in->done();
        $row = Database::transaction(function () use ($request, $id, $fileId, $when) {
            $rec = Database::fetch('SELECT ar.*, s.user_id AS staff_user_id, s.location_id FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id WHERE ar.id = ? FOR UPDATE', [$id]);
            if (!$rec) throw AppException::notFound('Attendance record');
            $own = (int)$rec['staff_user_id'] === (int)$request->user['user_id'];
            if ($own) Permission::assert($request, 'attendance.mark');
            else { Permission::assert($request, 'attendance.manage'); if ($rec['location_id'] !== null) Scope::assert($request, (int)$rec['location_id']); }
            if (!Database::value("SELECT 1 FROM files WHERE id = ? AND entity_type = 'attendance' AND entity_id = ? AND kind = 'photo' AND deleted_at IS NULL", [$fileId, $id])) {
                throw AppException::validation(['file_id' => 'That photo was not uploaded for this attendance record']);
            }
            Database::update('attendance_records', [$when === 'in' ? 'photo_file_id' : 'out_photo_file_id' => $fileId], ['id' => $id]);
            Audit::log($request, 'attendance_photo', 'attendance_records', $id, null, ['file_id' => $fileId, 'when' => $when]);
            return self::recordOut($id);
        });
        Response::success($row, 'Photo saved');
    }

    // ── Managers ──────────────────────────────────────────────────────────────

    /** GET /attendance/day?date=&location_id=&search= — everyone's day. */
    public function day(Request $request): void
    {
        $date = self::date((string)$request->query('date', date('Y-m-d')), 'date');
        $staff = AttendanceCalendar::staffFor($request, $date, $date, ((int)$request->query('location_id', 0)) ?: null, trim((string)$request->query('search', '')));
        $cells = AttendanceCalendar::build($staff, $date, $date);
        $ids = array_map(fn($s) => (int)$s['id'], $staff);
        $extra = [];
        if ($ids) {
            foreach (Database::fetchAll('SELECT ar.id, ar.in_lat, ar.in_lng, ar.in_accuracy, ar.out_lat, ar.out_lng, ar.photo_file_id, ar.out_photo_file_id, ar.leave_request_id, ar.overtime_status, ar.overtime_note, u.name AS marked_by_name
                   FROM attendance_records ar LEFT JOIN users u ON u.user_id = ar.marked_by WHERE ar.work_date = ? AND ar.staff_id IN (' . Database::placeholders($ids) . ')', array_merge([$date], $ids)) as $e) {
                $extra[(int)$e['id']] = $e;
            }
        }
        $counts = ['present' => 0, 'absent' => 0, 'half_day' => 0, 'on_leave' => 0, 'holiday' => 0, 'week_off' => 0, 'late' => 0, 'not_in' => 0, 'total' => 0];
        $rows = [];
        foreach ($staff as $s) {
            $c = $cells[(int)$s['id']][$date];
            $counts['total']++;
            if (isset($counts[$c['status']])) $counts[$c['status']]++;
            if ($c['late_minutes'] > 0) $counts['late']++;
            if ($c['status'] === 'absent' && !$c['recorded']) $counts['not_in']++;
            $e = $c['record_id'] ? ($extra[$c['record_id']] ?? []) : [];
            $short = $c['check_out_at'] !== null && $c['worked_minutes'] < (float)$s['shift_hours'] * 30;
            $canApproveOt = $c['overtime_minutes'] > 0
                && ((int)($s['user_id'] ?? 0) !== (int)$request->user['user_id'] || Approvals::ownerSelfApproves($request->user))
                && WorkShiftController::isApprover($request, (int)$s['id'], 'overtime');
            $rows[] = [
                'staff_id' => (int)$s['id'], 'code' => $s['code'], 'name' => $s['name'], 'role_title' => $s['role_title'], 'department' => $s['department'],
                'location_id' => $s['location_id'] === null ? null : (int)$s['location_id'], 'location_name' => $s['location_name'], 'shift_hours' => (float)$s['shift_hours'],
                'is_active' => (bool)(int)$s['is_active'], 'short_day' => $short,
                'in_lat' => isset($e['in_lat']) ? (float)$e['in_lat'] : null, 'in_lng' => isset($e['in_lng']) ? (float)$e['in_lng'] : null, 'in_accuracy' => isset($e['in_accuracy']) ? (float)$e['in_accuracy'] : null,
                'out_lat' => isset($e['out_lat']) ? (float)$e['out_lat'] : null, 'out_lng' => isset($e['out_lng']) ? (float)$e['out_lng'] : null,
                'photo_file_id' => isset($e['photo_file_id']) ? (int)$e['photo_file_id'] : null, 'out_photo_file_id' => isset($e['out_photo_file_id']) ? (int)$e['out_photo_file_id'] : null,
                'marked_by_name' => $e['marked_by_name'] ?? null,
                'can_approve_ot' => $canApproveOt,
            ] + $c;
        }
        Response::success(['date' => $date, 'is_today' => $date === date('Y-m-d'), 'weekday' => AttendanceCalendar::WEEKDAYS[(int)date('w', strtotime($date . ' 12:00:00'))], 'rows' => $rows,
            'summary' => $counts, 'rules' => self::rules(), 'holiday' => self::holidayOn($date)]);
    }

    /** GET /attendance/month?month=&location_id=&search= — the grid: people × days. */
    public function month(Request $request): void
    {
        $month = self::monthParam((string)$request->query('month', date('Y-m')));
        $from = $month . '-01';
        $to = date('Y-m-t', strtotime($from));
        $staff = AttendanceCalendar::staffFor($request, $from, $to, ((int)$request->query('location_id', 0)) ?: null, trim((string)$request->query('search', '')));
        $cells = AttendanceCalendar::build($staff, $from, $to);
        $dates = AttendanceCalendar::dates($from, $to);
        $hol = AttendanceCalendar::holidayMap($from, $to);
        $head = array_map(fn($d) => ['date' => $d, 'day' => (int)substr($d, 8, 2), 'dow' => (int)date('w', strtotime($d . ' 12:00:00')),
            'holiday' => isset($hol[$d]) ? $hol[$d][0][0] : null], $dates);
        $dayPresent = array_fill(0, count($dates), 0.0);
        $rows = [];
        foreach ($staff as $s) {
            $mine = $cells[(int)$s['id']];
            $codes = [];
            foreach ($dates as $i => $d) {
                $codes[] = AttendanceCalendar::code($mine[$d]);
                if ($mine[$d]['status'] === 'present') $dayPresent[$i] += 1;
                elseif ($mine[$d]['status'] === 'half_day') $dayPresent[$i] += 0.5;
            }
            $rows[] = ['staff_id' => (int)$s['id'], 'code' => $s['code'], 'name' => $s['name'], 'role_title' => $s['role_title'], 'location_name' => $s['location_name'],
                'is_active' => (bool)(int)$s['is_active'], 'days' => $codes, 'totals' => AttendanceCalendar::totals($mine)];
        }
        Response::success(['month' => $month, 'dates' => $head, 'rows' => $rows, 'day_present' => $dayPresent, 'rules' => self::rules(), 'is_current' => $month === date('Y-m')]);
    }

    /** GET /attendance/staff/{id}?month= — one person's month with the details behind each day. */
    public function person(Request $request): void
    {
        $month = self::monthParam((string)$request->query('month', date('Y-m')));
        $from = $month . '-01';
        $to = date('Y-m-t', strtotime($from));
        $staff = AttendanceCalendar::staffFor($request, $from, $to, null, '', (int)$request->param('id'));
        if (!$staff) {
            if (!Database::value('SELECT 1 FROM staff WHERE id = ?', [(int)$request->param('id')])) throw AppException::notFound('Staff member');
            throw AppException::forbidden('That person is not in your locations, or was not working in ' . date('F Y', strtotime($from)) . '.');
        }
        $sid = (int)$staff[0]['id'];
        $cells = AttendanceCalendar::build($staff, $from, $to)[$sid];
        $extra = [];
        foreach (Database::fetchAll(
            'SELECT ar.id, ar.in_lat, ar.in_lng, ar.in_accuracy, ar.out_lat, ar.out_lng, ar.photo_file_id, ar.out_photo_file_id, ar.leave_request_id, ar.overtime_status, ar.overtime_note, u.name AS marked_by_name
               FROM attendance_records ar LEFT JOIN users u ON u.user_id = ar.marked_by
              WHERE ar.staff_id = ? AND ar.work_date BETWEEN ? AND ?',
            [$sid, $from, $to]
        ) as $e) {
            $extra[(int)$e['id']] = $e;
        }
        $canApproveOtBase = ((int)($staff[0]['user_id'] ?? 0) !== (int)$request->user['user_id'] || Approvals::ownerSelfApproves($request->user))
            && WorkShiftController::isApprover($request, $sid, 'overtime');
        $days = [];
        foreach ($cells as $c) {
            $e = $c['record_id'] ? ($extra[$c['record_id']] ?? []) : [];
            $days[] = $c + [
                'code'              => AttendanceCalendar::code($c),
                'in_lat'            => isset($e['in_lat']) ? (float)$e['in_lat'] : null,
                'in_lng'            => isset($e['in_lng']) ? (float)$e['in_lng'] : null,
                'out_lat'           => isset($e['out_lat']) ? (float)$e['out_lat'] : null,
                'out_lng'           => isset($e['out_lng']) ? (float)$e['out_lng'] : null,
                'photo_file_id'     => isset($e['photo_file_id']) ? (int)$e['photo_file_id'] : null,
                'out_photo_file_id' => isset($e['out_photo_file_id']) ? (int)$e['out_photo_file_id'] : null,
                'marked_by_name'    => $e['marked_by_name'] ?? null,
                'can_approve_ot'    => $canApproveOtBase && $c['overtime_minutes'] > 0,
            ];
        }
        Response::success(['staff' => $staff[0], 'month' => $month, 'days' => $days, 'totals' => AttendanceCalendar::totals($cells), 'can_approve_ot' => $canApproveOtBase]);
    }

    /**
     * POST /attendance/mark { staff_ids: [..] | staff_id, date, status: present|absent|half_day|holiday|week_off, note,
     *                         check_in_time?: "HH:MM", check_out_time?: "HH:MM", overtime_minutes?, next_day?: bool, override_leave?: bool }
     * Marks or corrects a day (one person with times, or many people with one status). The note is required: it is
     * kept with the old values in the audit trail.
     */
    public function mark(Request $request): void
    {
        $in = new Input($request->body());
        $ids = $in->ids('staff_ids', false, 300, 'staff');
        if (!$ids && $in->has('staff_id')) { $one = $in->int('staff_id', true, 1, PHP_INT_MAX, 'Staff member'); if ($one) $ids = [$one]; }
        if (!$ids && !$in->errors()) $in->fail('staff_ids', 'Choose who to mark');
        $date = $in->date('date', true, 'Date');
        $status = $in->enum('status', self::MANUAL_STATUSES, true, null, 'Status');
        $note = $in->str('note', true, 255, 'Note');
        $inTime = self::time($in, 'check_in_time', 'Check-in time');
        $outTime = self::time($in, 'check_out_time', 'Check-out time');
        $otInput = $in->int('overtime_minutes', false, 0, 960, 'Overtime minutes');
        $nextDay = $in->bool('next_day', false);
        $overrideLeave = $in->bool('override_leave', false);
        $in->done();
        if ($date > date('Y-m-d')) throw AppException::validation(['date' => 'You cannot mark a day that has not come yet']);
        if (($inTime || $outTime || $otInput !== null) && count($ids) > 1) throw AppException::validation(['check_in_time' => 'Times can be set for one person at a time']);
        if (($inTime || $outTime) && !in_array($status, ['present', 'half_day'], true)) throw AppException::validation(['check_in_time' => 'Times only go with Present or Half day']);
        if ($outTime && !$inTime) throw AppException::validation(['check_in_time' => 'Give the check-in time too']);

        $result = Database::transaction(function () use ($request, $ids, $date, $status, $note, $inTime, $outTime, $otInput, $nextDay, $overrideLeave) {
            $saved = 0;
            $skipped = [];
            $uid = (int)$request->user['user_id'];
            foreach ($ids as $sid) {
                $s = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$sid]);
                if (!$s) { if (count($ids) === 1) throw AppException::notFound('Staff member'); $skipped[] = ['staff_id' => $sid, 'name' => '#' . $sid, 'reason' => 'Not found']; continue; }
                if ($s['location_id'] !== null) Scope::assert($request, (int)$s['location_id'], $s['name'] . '\'s location');
                $shift = AttendanceCalendar::shiftFor($sid);
                $crossesMidnight = $shift && substr((string)$shift['end_time'], 0, 5) < substr((string)$shift['start_time'], 0, 5);
                if ($inTime && $outTime && $outTime <= $inTime && !$crossesMidnight && !$nextDay) {
                    throw AppException::validation(['check_out_time' => 'Check-out must be after check-in']);
                }
                $reason = null;
                if ($s['joining_date'] && $date < $s['joining_date']) $reason = 'Joined on ' . date('d M Y', strtotime($s['joining_date']));
                elseif ($s['exit_date'] && $date > $s['exit_date']) $reason = 'Left on ' . date('d M Y', strtotime($s['exit_date']));
                $rec = Database::fetch('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ? FOR UPDATE', [$sid, $date]);
                if (!$reason && $rec && $rec['leave_request_id'] && $rec['status'] === 'on_leave') {
                    if ($overrideLeave) {
                        WorkShiftController::assertApprover($request, $sid, 'exception');
                        LeaveController::detachLeaveDay($request, (int)$rec['leave_request_id'], $date, $note);
                    } else {
                        $reason = 'On approved leave ' . Database::value('SELECT req_no FROM leave_requests WHERE id = ?', [$rec['leave_request_id']]) . ' - cancel the leave to change this day';
                    }
                }
                if ($reason) {
                    if (count($ids) === 1) throw AppException::businessRule($s['name'] . ': ' . $reason . '.');
                    $skipped[] = ['staff_id' => $sid, 'name' => $s['name'], 'reason' => $reason];
                    continue;
                }
                $data = ['status' => $status, 'source' => 'manual', 'marked_by' => $uid, 'note' => $note];
                if ($overrideLeave && $rec && $rec['leave_request_id']) {
                    $data['leave_request_id'] = null;
                }
                $keepTimes = in_array($status, ['present', 'half_day'], true);
                if ($keepTimes && $inTime) {
                    $inAt = $date . ' ' . $inTime . ':00';
                    $outDate = ($outTime !== null && $outTime <= $inTime && ($crossesMidnight || $nextDay))
                        ? date('Y-m-d', strtotime($date . ' +1 day'))
                        : $date;
                    $outAt = $outTime ? $outDate . ' ' . $outTime . ':00' : null;
                    $worked = $outAt ? max(0, (int)floor((strtotime($outAt) - strtotime($inAt)) / 60)) : 0;
                    $early = 0;
                    $calcOt = max(0, $worked - (int)round((float)$s['shift_hours'] * 60));
                    if ($shift && $outAt) {
                        ['early' => $early, 'overtime' => $calcOt] = AttendanceCalendar::shiftOut($shift, $inAt, $outAt);
                    }
                    $ot = $otInput ?? ($outAt ? $calcOt : 0);
                    $otStatus = $ot > 0 ? (WorkShiftController::hasRoute($sid, 'overtime') ? 'pending' : 'approved') : 'none';
                    $data += [
                        'check_in_at'      => $inAt,
                        'check_out_at'     => $outAt,
                        'worked_minutes'   => $worked,
                        'late_minutes'     => $status === 'present' ? AttendanceCalendar::lateMinutes($inAt, $shift) : 0,
                        'early_minutes'    => $early,
                        'overtime_minutes' => $ot,
                        'overtime_status'  => $otStatus,
                    ];
                } elseif (!$keepTimes) {
                    $data += ['check_in_at' => null, 'check_out_at' => null, 'in_lat' => null, 'in_lng' => null, 'in_accuracy' => null, 'out_lat' => null, 'out_lng' => null, 'out_accuracy' => null,
                        'photo_file_id' => null, 'out_photo_file_id' => null, 'worked_minutes' => 0, 'late_minutes' => 0, 'early_minutes' => 0, 'overtime_minutes' => 0, 'overtime_status' => 'none'];
                } elseif ($otInput !== null) {
                    $data['overtime_minutes'] = $otInput;
                    $data['overtime_status'] = $otInput > 0 ? (WorkShiftController::hasRoute($sid, 'overtime') ? 'pending' : 'approved') : 'none';
                }
                if ($rec) {
                    [$old, $new] = self::diff($rec, $data);
                    Database::update('attendance_records', $data, ['id' => (int)$rec['id']]);
                    Audit::log($request, 'attendance_corrected', 'attendance_records', (int)$rec['id'], $old + ['staff' => $s['name'], 'date' => $date], $new);
                    $rid = (int)$rec['id'];
                } else {
                    $rid = Database::insert('attendance_records', $data + ['staff_id' => $sid, 'work_date' => $date]);
                    Audit::log($request, 'attendance_marked', 'attendance_records', $rid, null, ['staff' => $s['name'], 'date' => $date] + $data);
                }
                $saved++;
            }
            return ['saved' => $saved, 'skipped' => $skipped, 'date' => $date, 'status' => $status];
        });
        Response::success($result, $result['saved'] === 1 && !$result['skipped'] ? 'Attendance saved' : $result['saved'] . ' marked' . ($result['skipped'] ? ', ' . count($result['skipped']) . ' skipped' : ''));
    }

    // ── Weekly off and timings ────────────────────────────────────────────────

    /** GET /attendance/config */
    public function config(Request $request): void
    {
        $overrides = Database::fetchAll('SELECT id, code, name, weekly_off_day FROM staff WHERE is_active = 1 AND weekly_off_day IS NOT NULL ORDER BY name LIMIT 300');
        $all = Settings::versions();
        Response::success(self::rules() + ['versions' => ['weekly_off_day' => $all['weekly_off_day'] ?? 0, 'work_start_time' => $all['work_start_time'] ?? 0, 'late_after_minutes' => $all['late_after_minutes'] ?? 0], 'overrides' => Cast::rows($overrides, [], [], ['id', 'weekly_off_day']), 'weekdays' => AttendanceCalendar::WEEKDAYS]);
    }

    /** PUT /attendance/config { weekly_off_day, work_start_time, late_after_minutes } — the business-wide defaults (the same settings as Settings → Business rules). */
    public function saveConfig(Request $request): void
    {
        $in = new Input($request->body());
        $off = $in->int('weekly_off_day', false, 0, 6, 'Weekly off');
        $start = $in->str('work_start_time', false, 5, 'Work starts at');
        $late = $in->int('late_after_minutes', false, 0, 600, 'Late after');
        $in->done();
        $values = [];
        if ($off !== null) $values['weekly_off_day'] = (string)$off;
        if ($start !== null) {
            if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $start)) throw AppException::validation(['work_start_time' => 'Use HH:MM (24-hour), like 09:30']);
            $values['work_start_time'] = $start;
        }
        if ($late !== null) $values['late_after_minutes'] = (string)$late;
        if (!$values) throw AppException::validation(['weekly_off_day' => 'Nothing to change']);
        $versions = $request->input('versions');
        Settings::update($values, $request, is_array($versions) ? $versions : []);
        $this->config($request);
    }

    // ── Holidays ──────────────────────────────────────────────────────────────

    /** GET /holidays?year= */
    public function holidays(Request $request): void
    {
        $year = (int)$request->query('year', date('Y'));
        if ($year < 2000 || $year > 2100) $year = (int)date('Y');
        $rows = Database::fetchAll('SELECT h.id, h.holiday_date, h.name, h.location_id, h.version, l.name AS location_name FROM holidays h LEFT JOIN locations l ON l.id = h.location_id
             WHERE h.holiday_date BETWEEN ? AND ? ORDER BY h.holiday_date, h.id', ["$year-01-01", "$year-12-31"]);
        foreach ($rows as &$r) $r['weekday'] = AttendanceCalendar::WEEKDAYS[(int)date('w', strtotime($r['holiday_date'] . ' 12:00:00'))];
        unset($r);
        Response::success(['year' => $year, 'rows' => Cast::rows($rows, [], [], ['id', 'location_id'])]);
    }

    /** POST /holidays { holiday_date, name, location_id? } */
    public function addHoliday(Request $request): void
    {
        $d = $this->readHoliday($request, null);
        $row = Database::transaction(function () use ($request, $d) {
            $id = Database::insert('holidays', $d + ['created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'holiday_added', 'holidays', $id, null, $d);
            return Database::fetch('SELECT * FROM holidays WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], [], ['id', 'location_id']), 'Holiday added', 201);
    }

    /** PUT /holidays/{id} */
    public function saveHoliday(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->readHoliday($request, $id);
        $row = Database::transaction(function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM holidays WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Holiday');
            if ($old['location_id'] !== null) Scope::assert($request, (int)$old['location_id']);
            else self::assertEveryLocation($request);
            EditVersion::claim('holidays', $id, EditVersion::from($request->body()), 'This holiday');
            Database::update('holidays', $d, ['id' => $id]);
            [$o, $n] = Audit::diff($old, $d);
            if ($n) Audit::log($request, 'holiday_changed', 'holidays', $id, $o, $n);
            return Database::fetch('SELECT * FROM holidays WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], [], ['id', 'location_id']), 'Holiday saved');
    }

    /** DELETE /holidays/{id} */
    public function deleteHoliday(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM holidays WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Holiday');
            if ($old['location_id'] !== null) Scope::assert($request, (int)$old['location_id']);
            else self::assertEveryLocation($request);
            Database::execute('DELETE FROM holidays WHERE id = ?', [$id]);
            Audit::log($request, 'holiday_removed', 'holidays', $id, $old, null);
        });
        Response::success(null, 'Holiday removed');
    }

    // ── Helpers (also used by the leave and payroll code) ─────────────────────

    /** The signed-in user's active staff row (all columns the attendance rules need). */
    public static function ownStaff(Request $request, bool $required): ?array
    {
        $row = Database::fetch('SELECT * FROM staff WHERE user_id = ? AND is_active = 1', [(int)$request->user['user_id']]);
        if (!$row && $required) throw AppException::businessRule('Your login is not linked to a staff record. Ask the office to link it in Masters → Staff.');
        return $row;
    }

    public static function rules(): array
    {
        return ['weekly_off_day' => AttendanceCalendar::weeklyOffDefault(), 'weekly_off_name' => AttendanceCalendar::WEEKDAYS[AttendanceCalendar::weeklyOffDefault()],
            'work_start_time' => AttendanceCalendar::workStart(), 'late_after_minutes' => AttendanceCalendar::lateGrace()];
    }

    /** A check-in that has no check-out yet and is recent enough to be today's shift (a night shift ends after midnight). */
    public static function openRecord(int $staffId, bool $lock = false): ?array
    {
        return Database::fetch('SELECT * FROM attendance_records WHERE staff_id = ? AND check_in_at IS NOT NULL AND check_out_at IS NULL AND check_in_at >= ? ORDER BY check_in_at DESC LIMIT 1' . ($lock ? ' FOR UPDATE' : ''),
            [$staffId, date('Y-m-d H:i:s', time() - 20 * 3600)]);
    }

    public static function assertEveryLocation(Request $request): void
    {
        if (Scope::locations($request->user) !== null) throw AppException::forbidden('A holiday for every location can only be set by someone who works across all locations. Choose a location.');
    }

    private function readHoliday(Request $request, ?int $id): array
    {
        $in = new Input($request->body());
        $date = $in->date('holiday_date', true, 'Date');
        $name = $in->str('name', true, 100, 'Holiday');
        $loc = $in->int('location_id', false, 1, PHP_INT_MAX, 'Location');
        $in->done();
        if ($loc) {
            if (!Database::value('SELECT 1 FROM locations WHERE id = ?', [$loc])) throw AppException::validation(['location_id' => 'Location not found']);
            Scope::assert($request, $loc);
        } else {
            self::assertEveryLocation($request);
        }
        $dupe = Database::value('SELECT id FROM holidays WHERE holiday_date = ? AND ((location_id IS NULL AND ? IS NULL) OR location_id = ?) AND id <> ?', [$date, $loc, $loc, $id ?? 0]);
        if ($dupe) throw AppException::conflict(date('d M Y', strtotime($date)) . ' is already a holiday' . ($loc ? ' for that location' : '') . '.');
        return ['holiday_date' => $date, 'name' => $name, 'location_id' => $loc];
    }

    private static function holidayOn(string $date): ?array
    {
        $r = Database::fetch('SELECT h.name, l.name AS location_name FROM holidays h LEFT JOIN locations l ON l.id = h.location_id WHERE h.holiday_date = ? ORDER BY h.location_id IS NULL DESC LIMIT 1', [$date]);
        return $r ?: null;
    }

    private static function recordOut(int $id): array
    {
        $r = Database::fetch('SELECT * FROM attendance_records WHERE id = ?', [$id]);
        return Cast::row($r, ['in_lat', 'in_lng', 'in_accuracy', 'out_lat', 'out_lng', 'out_accuracy'], [], ['id', 'staff_id', 'photo_file_id', 'out_photo_file_id', 'late_minutes', 'early_minutes', 'worked_minutes', 'overtime_minutes', 'leave_request_id']);
    }

    /** not_in | in | out | leave | off (a holiday / weekly off with nobody checked in — checking in is still allowed) */
    private static function stateOf(array $todayCell, ?array $open): string
    {
        if ($open) return 'in';
        if ($todayCell['check_in_at'] !== null && $todayCell['check_out_at'] !== null) return 'out';
        if ($todayCell['status'] === 'on_leave' && !$todayCell['leave_half']) return 'leave';
        if (in_array($todayCell['status'], ['holiday', 'week_off'], true)) return 'off';
        return 'not_in';
    }

    /** GPS: latitude and longitude together (up to 7 decimals), and the accuracy in metres. */
    private static function point(Input $in): array
    {
        $num = function (string $key, float $min, float $max, string $label) use ($in): ?float {
            $v = $in->raw($key);
            if ($v === null || $v === '') return null;
            if (is_bool($v) || !is_numeric($v) || (float)$v < $min || (float)$v > $max) { $in->fail($key, "$label is not valid"); return null; }
            return (float)$v;
        };
        $lat = $num('lat', -90, 90, 'Latitude');
        $lng = $num('lng', -180, 180, 'Longitude');
        $acc = $num('accuracy', 0, 100000, 'GPS accuracy');
        if (($lat === null) !== ($lng === null)) $in->fail('lat', 'Send both latitude and longitude');
        return [$lat === null ? null : round($lat, 7), $lng === null ? null : round($lng, 7), $acc === null ? null : round($acc, 1)];
    }

    private static function time(Input $in, string $key, string $label): ?string
    {
        $v = $in->str($key, false, 5, $label);
        if ($v !== null && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $v)) { $in->fail($key, "$label must be HH:MM (24-hour)"); return null; }
        return $v;
    }

    public static function monthParam(string $m): string
    {
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $m) || $m < '2000-01' || $m > '2100-12') throw AppException::validation(['month' => 'Month must look like 2026-06']);
        return $m;
    }

    private static function date(string $d, string $field): string
    {
        $x = DateTimeImmutable::createFromFormat('!Y-m-d', $d);
        if (!$x || $x->format('Y-m-d') !== $d) throw AppException::validation([$field => 'Date must look like 2026-06-30']);
        return $d;
    }

    private static function minutes(int $m): string
    {
        return $m >= 60 ? intdiv($m, 60) . ' h ' . ($m % 60) . ' min' : $m . ' min';
    }

    /** Changed fields only, numbers compared as numbers. */
    private static function diff(array $row, array $data): array
    {
        $old = $new = [];
        foreach ($data as $k => $v) {
            $b = $row[$k] ?? null;
            if ((string)$b !== (string)$v) { $old[$k] = $b; $new[$k] = $v; }
        }
        return [$old, $new];
    }
}
