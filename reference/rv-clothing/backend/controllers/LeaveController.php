<?php
declare(strict_types=1);

/**
 * TM-06 Leave (database/020_hr.sql).
 *
 * A staff member asks from the Staff app (leave.request, their own record) or a manager asks for them.
 * The request waits in the Approvals queue (kind `leave`); someone other than the asker with leave.approve
 * decides it there, or from the Leave screen (which calls the same Approvals::decide).
 *
 *   days        working days only: the person's weekly off, holidays of their location and days outside their
 *               employment are left out; a half day is one day counted 0.5
 *   balance     yearly quota (+ last year's unused days when the type carries forward) − approved − pending;
 *               a paid type with a quota refuses a request over the balance (the screen offers Loss of pay)
 *   overlap     a day already in another pending / approved request is refused
 *   approval    marks each day `on_leave` in attendance; refuses if the person worked that day
 *   cancel      pending any time; approved only before it starts (the days are released)
 */
class LeaveController
{
    private const SORT = ['created' => 'lr.created_at', 'from' => 'lr.from_date', 'staff' => 's.name', 'days' => 'lr.days', 'no' => 'lr.req_no'];
    private const STATUSES = ['pending_approval', 'approved', 'rejected', 'cancelled'];

    // ── Leave types ───────────────────────────────────────────────────────────

    // GET /leave/types
    public function types(Request $request): void
    {
        $rows = Database::fetchAll('SELECT * FROM leave_types ORDER BY is_active DESC, paid DESC, id');
        Response::success(Cast::rows($rows, ['annual_quota'], ['paid', 'carry_forward', 'is_active'], ['id']));
    }

    // POST /leave/types
    public function addType(Request $request): void
    {
        $d = $this->readType($request, null);
        $row = Database::transaction(function () use ($request, $d) {
            if (Database::value('SELECT 1 FROM leave_types WHERE code = ?', [$d['code']])) throw AppException::conflict('Leave code ' . $d['code'] . ' is already used.');
            $id = Database::insert('leave_types', $d);
            Audit::log($request, 'leave_type_added', 'leave_types', $id, null, $d);
            return Database::fetch('SELECT * FROM leave_types WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, ['annual_quota'], ['paid', 'carry_forward', 'is_active'], ['id']), 'Leave type added', 201);
    }

    // PUT /leave/types/{id}
    public function saveType(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->readType($request, $id);
        $row = Database::transaction(function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM leave_types WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Leave type');
            if (Database::value('SELECT 1 FROM leave_types WHERE code = ? AND id <> ?', [$d['code'], $id])) throw AppException::conflict('Leave code ' . $d['code'] . ' is already used.');
            EditVersion::claim('leave_types', $id, EditVersion::from($request->body()), 'This leave type');
            Database::update('leave_types', $d, ['id' => $id]);
            [$o, $n] = Audit::diff($old, $d);
            if ($n) Audit::log($request, 'leave_type_changed', 'leave_types', $id, $o, $n);
            return Database::fetch('SELECT * FROM leave_types WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, ['annual_quota'], ['paid', 'carry_forward', 'is_active'], ['id']), 'Leave type saved');
    }

    // ── My leave (Staff app) ──────────────────────────────────────────────────

    // GET /leave/me — balances, my requests and the coming holidays
    public function me(Request $request): void
    {
        $staff = AttendanceController::ownStaff($request, false);
        if (!$staff) Response::success(['me' => null, 'balances' => [], 'requests' => [], 'holidays' => [], 'year' => (int)date('Y')]);
        $year = (int)date('Y');
        $reqs = Database::fetchAll('SELECT lr.*, lt.code AS type_code, lt.name AS type_name, lt.paid FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
              WHERE lr.staff_id = ? ORDER BY lr.from_date DESC, lr.id DESC LIMIT 40', [$staff['id']]);
        $hol = Database::fetchAll('SELECT holiday_date, name FROM holidays WHERE holiday_date >= ? AND (location_id IS NULL OR location_id <=> ?) ORDER BY holiday_date LIMIT 6', [date('Y-m-d'), $staff['location_id']]);
        Response::success([
            'me' => ['id' => (int)$staff['id'], 'name' => $staff['name'], 'code' => $staff['code']],
            'year' => $year,
            'balances' => self::balancesFor((int)$staff['id'], $year),
            'requests' => self::castRequests($reqs),
            'holidays' => $hol,
        ]);
    }

    // GET /leave/preview?staff_id=&leave_type_id=&from_date=&to_date=&half_day= — what a request would count, before sending it
    public function preview(Request $request): void
    {
        $staff = $this->targetStaff($request, (int)$request->query('staff_id', 0) ?: null);
        $in = new Input(['leave_type_id' => $request->query('leave_type_id'), 'from_date' => $request->query('from_date'), 'to_date' => $request->query('to_date'), 'half_day' => $request->query('half_day')]);
        $typeId = $in->int('leave_type_id', true, 1, PHP_INT_MAX, 'Leave type');
        $from = $in->date('from_date', true, 'From');
        $to = $in->date('to_date', false, 'To') ?? $from;
        $half = $in->bool('half_day');
        $in->done();
        $ignore = (int)$request->query('request_id', 0) ?: null;
        if ($ignore) {
            $editing = $this->loadVisible($request, $ignore);
            if ($editing['status'] !== 'pending_approval') throw AppException::invalidState('Only a pending request is edited.');
        }
        $plan = self::plan($staff, $typeId, $from, $to, $half, $ignore);
        unset($plan['type_row']);
        Response::success($plan);
    }

    // ── Requests ──────────────────────────────────────────────────────────────

    // GET /leave/requests?status=&staff_id=&location_id=&from=&to=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $p = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, self::STATUSES, true)) { $where .= ' AND lr.status = ?'; $p[] = $status; }
        if ($sid = (int)$request->query('staff_id', 0)) { $where .= ' AND lr.staff_id = ?'; $p[] = $sid; }
        if ($lid = (int)$request->query('location_id', 0)) { $where .= ' AND s.location_id = ?'; $p[] = $lid; }
        if ($tid = (int)$request->query('leave_type_id', 0)) { $where .= ' AND lr.leave_type_id = ?'; $p[] = $tid; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND lr.to_date >= ?'; $p[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND lr.from_date <= ?'; $p[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ? OR lr.req_no LIKE ?)'; array_push($p, "%$search%", "%$search%", "%$search%"); }
        $where .= self::staffScope($request, $p);
        $sp = [];
        $counts = Cast::counts('SELECT lr.status AS k, COUNT(*) AS c FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE 1 = 1' . self::staffScope($request, $sp) . ' GROUP BY lr.status', $sp);
        [$rows, $pg] = ListQuery::run($request,
            'lr.*, s.name AS staff_name, s.code AS staff_code, s.role_title, l.name AS location_name, lt.code AS type_code, lt.name AS type_name, lt.paid, ru.name AS requested_by_name',
            'FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id JOIN leave_types lt ON lt.id = lr.leave_type_id LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users ru ON ru.user_id = lr.requested_by' . $where,
            $p, self::SORT, 'created', 'desc');
        Response::paginated(self::castRequests($rows), $pg, 200, ['summary' => ['counts' => [
            'pending_approval' => $counts['pending_approval'] ?? 0, 'approved' => $counts['approved'] ?? 0, 'rejected' => $counts['rejected'] ?? 0, 'cancelled' => $counts['cancelled'] ?? 0,
            'all' => array_sum($counts)]]]);
    }

    // GET /leave/requests/{id}
    public function show(Request $request): void
    {
        $r = $this->loadVisible($request, (int)$request->param('id'));
        $days = Database::fetchAll('SELECT leave_date, fraction FROM leave_request_days WHERE leave_request_id = ? ORDER BY leave_date', [$r['id']]);
        $approval = $r['approval_id'] ? Database::fetch('SELECT a.status, a.request_no, a.decision_note, a.decided_at, du.name AS decided_by_name FROM approval_requests a LEFT JOIN users du ON du.user_id = a.decided_by WHERE a.id = ?', [$r['approval_id']]) : null;
        $year = (int)substr($r['from_date'], 0, 4);
        $bal = array_values(array_filter(self::balancesFor((int)$r['staff_id'], $year), fn($b) => $b['leave_type_id'] === (int)$r['leave_type_id']));
        $r['days_list'] = Cast::rows($days, ['fraction']);
        $r['approval'] = $approval;
        $r['balance'] = $bal[0] ?? null;
        $r['can_decide'] = $r['status'] === 'pending_approval'
            && ((int)$r['requested_by'] !== (int)$request->user['user_id'] || Approvals::ownerSelfApproves($request->user))
            && Permission::can($request->user, 'leave.approve')
            && WorkShiftController::isApprover($request, (int)$r['staff_id'], 'leave');
        $r['can_cancel'] = self::cancellable($r) === null;
        $r['can_curtail'] = $r['status'] === 'approved'
            && $r['from_date'] <= date('Y-m-d')
            && Permission::canAny($request->user, ['leave.approve', 'attendance.manage']);
        $r['can_edit'] = $r['status'] === 'pending_approval' && ((int)$r['requested_by'] === (int)$request->user['user_id'] || Permission::canAny($request->user, ['leave.approve', 'attendance.manage']));
        Response::success($r);
    }

    // POST /leave/requests (Idempotency-Key) { staff_id?, leave_type_id, from_date, to_date?, half_day?, reason? }
    private function readLeave(Request $request): array
    {
        $in = new Input($request->body());
        $staffId = $in->int('staff_id', false, 1);
        $typeId = $in->int('leave_type_id', true, 1, PHP_INT_MAX, 'Leave type');
        $from = $in->date('from_date', true, 'From');
        $to = $in->date('to_date', false, 'To') ?? $from;
        $half = $in->bool('half_day');
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $staff = $this->targetStaff($request, $staffId);
        return compact('staff', 'typeId', 'from', 'to', 'half', 'reason');
    }

    public function store(Request $request): void
    {
        ['staff' => $staff, 'typeId' => $typeId, 'from' => $from, 'to' => $to, 'half' => $half, 'reason' => $reason] = $this->readLeave($request);
        Idempotency::run($request, 'leave.request', function () use ($request, $staff, $typeId, $from, $to, $half, $reason) {
            Database::fetch('SELECT id FROM staff WHERE id = ? FOR UPDATE', [$staff['id']]); // requests for one person wait for each other
            $plan = self::plan($staff, $typeId, $from, $to, $half, null);
            if (!$plan['ok']) throw AppException::validation([$plan['error_field'] => $plan['message']]);
            $type = $plan['type_row'];
            $no = Sequence::next('leave');
            $id = Database::insert('leave_requests', ['req_no' => $no, 'staff_id' => (int)$staff['id'], 'leave_type_id' => $typeId, 'from_date' => $from, 'to_date' => $to,
                'half_day' => $half ? 1 : 0, 'days' => $plan['days'], 'reason' => $reason, 'status' => 'pending_approval', 'requested_by' => (int)$request->user['user_id']]);
            foreach ($plan['dates'] as $d) Database::insert('leave_request_days', ['leave_request_id' => $id, 'leave_date' => $d, 'fraction' => $half ? 0.5 : 1]);
            $label = $staff['name'] . ' - ' . $type['name'] . ' ' . self::rangeLabel($from, $to) . ' (' . self::dayWord($plan['days']) . ')' . ($reason ? ': ' . $reason : '');
            $aid = Approvals::request($request, 'leave', 'leave_request', $id, (float)$plan['days'], mb_substr($label, 0, 255), ['staff_id' => (int)$staff['id'], 'req_no' => $no], $staff['location_id'] === null ? null : (int)$staff['location_id']);
            Database::update('leave_requests', ['approval_id' => $aid], ['id' => $id]);
            Audit::log($request, 'leave_requested', 'leave_requests', $id, null, ['req_no' => $no, 'staff' => $staff['name'], 'from' => $from, 'to' => $to, 'days' => $plan['days'], 'type' => $type['code']]);
            return [self::row($id), 'Leave ' . $no . ' sent for approval', 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = $this->readLeave($request);
        Idempotency::run($request, 'leave.update', function () use ($request, $id, $data) {
            $old = Database::fetch('SELECT * FROM leave_requests WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Leave request');
            if ((int)$old['requested_by'] !== (int)$request->user['user_id'] && !Permission::canAny($request->user, ['leave.approve', 'attendance.manage'])) throw AppException::forbidden('Only the requester or a leave manager edits this request.');
            if ($old['status'] !== 'pending_approval') throw AppException::invalidState('Only a pending leave request is edited. Cancel future approved leave or correct Attendance after it starts.');
            $staff = $data['staff'];
            Database::fetch('SELECT id FROM staff WHERE id = ? FOR UPDATE', [$staff['id']]);
            $plan = self::plan($staff, $data['typeId'], $data['from'], $data['to'], $data['half'], $id);
            if (!$plan['ok']) throw AppException::validation([$plan['error_field'] => $plan['message']]);
            RecordEdit::save($request, 'leave_requests', $old, ['staff_id' => (int)$staff['id'], 'leave_type_id' => $data['typeId'], 'from_date' => $data['from'], 'to_date' => $data['to'], 'half_day' => $data['half'] ? 1 : 0, 'days' => $plan['days'], 'reason' => $data['reason']], 'leave_updated');
            Database::execute('DELETE FROM leave_request_days WHERE leave_request_id = ?', [$id]);
            foreach ($plan['dates'] as $date) Database::insert('leave_request_days', ['leave_request_id' => $id, 'leave_date' => $date, 'fraction' => $data['half'] ? 0.5 : 1]);
            if ($old['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = 'Leave request edited; approval renewed' WHERE id = ? AND status = 'pending_approval'", [$old['approval_id']]);
            $aid = Approvals::request($request, 'leave', 'leave_request', $id, (float)$plan['days'], mb_substr($staff['name'] . ' - ' . $plan['type_row']['name'] . ' ' . self::rangeLabel($data['from'], $data['to']), 0, 255), ['staff_id' => (int)$staff['id'], 'req_no' => $old['req_no']], $staff['location_id'] === null ? null : (int)$staff['location_id']);
            Database::update('leave_requests', ['approval_id' => $aid], ['id' => $id]);
            RecordEdit::bumpTimestamp('leave_requests', $id, $old);
            return [self::row($id), 'Leave saved and sent for approval again'];
        }, true);
    }

    // POST /leave/requests/{id}/cancel { reason?, dates?, from_date? }
    public function cancel(Request $request): void
    {
        $body = $request->body();
        if (isset($body['dates']) || isset($body['from_date'])) {
            $this->curtail($request);
            return;
        }
        $id = (int)$request->param('id');
        $in = new Input($body);
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $row = Database::transaction(function () use ($request, $id, $reason) {
            $r = Database::fetch('SELECT lr.*, s.user_id AS staff_user_id, s.location_id, s.name AS staff_name FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE lr.id = ? FOR UPDATE', [$id]);
            if (!$r) throw AppException::notFound('Leave request');
            $own = (int)$r['staff_user_id'] === (int)$request->user['user_id'] || (int)$r['requested_by'] === (int)$request->user['user_id'];
            if (!$own) {
                Permission::requireAny($request, ['leave.approve', 'attendance.manage']);
                if ($r['location_id'] !== null) Scope::assert($request, (int)$r['location_id']);
            }
            if ($why = self::cancellable($r)) throw AppException::invalidState($why);
            if ($r['status'] === 'approved') {
                Database::execute('DELETE FROM attendance_records WHERE leave_request_id = ? AND check_in_at IS NULL', [$id]);
                Database::execute("UPDATE attendance_records SET leave_request_id = NULL, status = 'present' WHERE leave_request_id = ?", [$id]);
            }
            if ($r['approval_id']) {
                Database::execute("UPDATE approval_requests SET status = 'cancelled', decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ? AND status = 'pending_approval'",
                    [(int)$request->user['user_id'], 'Leave cancelled', $r['approval_id']]);
            }
            Database::update('leave_requests', ['status' => 'cancelled', 'cancel_reason' => $reason, 'cancelled_by' => (int)$request->user['user_id'], 'cancelled_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            Audit::log($request, 'leave_cancelled', 'leave_requests', $id, ['status' => $r['status']], ['status' => 'cancelled', 'reason' => $reason]);
            return self::row($id);
        });
        Response::success($row, 'Leave cancelled');
    }

    /**
     * POST /leave/requests/{id}/curtail { reason, dates?: string[], from_date?: string }
     * Allows a leave/attendance manager to release specific or remaining days of an already-started approved leave,
     * breaking the started-leave deadlock (GA4B-12).
     */
    public function curtail(Request $request): void
    {
        Permission::requireAny($request, ['leave.approve', 'attendance.manage']);
        $id = (int)$request->param('id');
        $body = $request->body();
        $rawDates = isset($body['dates']) && is_array($body['dates']) ? array_values(array_map('strval', $body['dates'])) : null;
        $copy = $body;
        unset($copy['dates']);
        $in = new Input($copy);
        $reason = $in->str('reason', true, 255, 'Reason');
        $fromDate = $in->date('from_date', false, 'From date');
        $in->done();

        $row = Database::transaction(function () use ($request, $id, $reason, $rawDates, $fromDate) {
            $r = Database::fetch('SELECT lr.*, s.location_id, s.name AS staff_name FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE lr.id = ? FOR UPDATE', [$id]);
            if (!$r) throw AppException::notFound('Leave request');
            if ($r['location_id'] !== null) Scope::assert($request, (int)$r['location_id']);
            if ($r['status'] !== 'approved') {
                throw AppException::invalidState('Only an approved leave request can be curtailed.');
            }
            $allDays = Database::fetchAll('SELECT leave_date, fraction FROM leave_request_days WHERE leave_request_id = ? ORDER BY leave_date', [$id]);
            $existingDates = array_column($allDays, 'leave_date');
            if ($rawDates !== null) {
                $toRelease = array_values(array_intersect($existingDates, $rawDates));
            } elseif ($fromDate !== null) {
                $toRelease = array_values(array_filter($existingDates, fn($d) => $d >= $fromDate));
            } else {
                $today = date('Y-m-d');
                $futureOrToday = array_values(array_filter($existingDates, fn($d) => $d >= $today));
                $toRelease = $futureOrToday ?: $existingDates;
            }
            if (!$toRelease) {
                throw AppException::validation(['dates' => 'Select at least one leave day to curtail / release']);
            }
            self::releaseLeaveDates($request, $r, $toRelease, $reason, 'leave_curtailed');
            return self::row($id);
        });
        Response::success($row, $row['status'] === 'cancelled' ? 'Leave cancelled and all days released' : 'Leave curtailed and days released');
    }

    /** Atomically detaches one date from an approved leave request when AttendanceController::mark overrides an on_leave day. */
    public static function detachLeaveDay(Request $request, int $leaveRequestId, string $date, string $reason): void
    {
        $r = Database::fetch('SELECT * FROM leave_requests WHERE id = ? FOR UPDATE', [$leaveRequestId]);
        if (!$r) return;
        self::releaseLeaveDates($request, $r, [$date], $reason, 'leave_day_overridden', false);
    }

    private static function releaseLeaveDates(Request $request, array $r, array $toRelease, string $reason, string $auditAction, bool $cleanAttendance = true): void
    {
        $id = (int)$r['id'];
        $ph = Database::placeholders($toRelease);
        Database::execute("DELETE FROM leave_request_days WHERE leave_request_id = ? AND leave_date IN ($ph)", [$id, ...$toRelease]);
        if ($cleanAttendance) {
            Database::execute("DELETE FROM attendance_records WHERE leave_request_id = ? AND work_date IN ($ph) AND check_in_at IS NULL", [$id, ...$toRelease]);
            Database::execute("UPDATE attendance_records SET leave_request_id = NULL, status = 'present' WHERE leave_request_id = ? AND work_date IN ($ph)", [$id, ...$toRelease]);
        }
        $rem = Database::fetchAll('SELECT leave_date, fraction FROM leave_request_days WHERE leave_request_id = ? ORDER BY leave_date', [$id]);
        if (!$rem) {
            Database::update('leave_requests', [
                'status'        => 'cancelled',
                'days'          => 0,
                'cancel_reason' => $reason,
                'cancelled_by'  => (int)$request->user['user_id'],
                'cancelled_at'  => date('Y-m-d H:i:s'),
            ], ['id' => $id]);
            Audit::log($request, $auditAction, 'leave_requests', $id, [
                'status' => $r['status'], 'days' => $r['days'], 'from_date' => $r['from_date'], 'to_date' => $r['to_date'],
            ], [
                'status' => 'cancelled', 'days' => 0, 'released_dates' => $toRelease, 'reason' => $reason,
            ]);
        } else {
            $newDays = round(array_sum(array_map(fn($x) => (float)$x['fraction'], $rem)), 1);
            $newFrom = $rem[0]['leave_date'];
            $newTo = $rem[count($rem) - 1]['leave_date'];
            Database::update('leave_requests', [
                'days'          => $newDays,
                'from_date'     => $newFrom,
                'to_date'       => $newTo,
                'cancel_reason' => $reason,
            ], ['id' => $id]);
            Audit::log($request, $auditAction, 'leave_requests', $id, [
                'days' => $r['days'], 'from_date' => $r['from_date'], 'to_date' => $r['to_date'],
            ], [
                'days' => $newDays, 'from_date' => $newFrom, 'to_date' => $newTo, 'released_dates' => $toRelease, 'reason' => $reason,
            ]);
        }
    }

    // POST /leave/requests/{id}/approve { note? } and /reject { note }
    public function approve(Request $request): void { $this->decide($request, true); }
    public function reject(Request $request): void { $this->decide($request, false); }

    private function decide(Request $request, bool $approve): void
    {
        $r = $this->loadVisible($request, (int)$request->param('id'));
        if (!$r['approval_id'] || $r['status'] !== 'pending_approval') throw AppException::invalidState('This request was already ' . str_replace('_', ' ', $r['status']) . '.');
        $in = new Input($request->body());
        $note = $in->str('note', !$approve, 255, 'Reason');
        $in->done();
        WorkShiftController::assertApprover($request, (int)$r['staff_id'], 'leave');
        Approvals::decide($request, (int)$r['approval_id'], $approve, $note);
        Response::success(self::row((int)$r['id']), $approve ? 'Leave approved' : 'Leave rejected');
    }

    // ── Approvals handlers ────────────────────────────────────────────────────

    /** Approvals (kind leave) on approve: mark each counted day on leave. */
    public static function onApproved(Request $request, array $approval): void
    {
        $r = Database::fetch('SELECT lr.*, s.name AS staff_name, s.exit_date FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE lr.id = ? FOR UPDATE', [(int)$approval['ref_id']]);
        if (!$r) throw AppException::notFound('Leave request');
        WorkShiftController::assertApprover($request, (int)$r['staff_id'], 'leave');
        if ($r['status'] !== 'pending_approval') throw AppException::invalidState('This leave request is ' . str_replace('_', ' ', $r['status']) . ', so it cannot be approved.');
        $days = Database::fetchAll('SELECT leave_date FROM leave_request_days WHERE leave_request_id = ? ORDER BY leave_date', [$r['id']]);
        $uid = (int)$request->user['user_id'];
        foreach ($days as $d) {
            $date = $d['leave_date'];
            $rec = Database::fetch('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ? FOR UPDATE', [$r['staff_id'], $date]);
            $half = (bool)(int)$r['half_day'];
            if ($rec && $rec['status'] === 'on_leave' && (int)$rec['leave_request_id'] !== (int)$r['id']) {
                throw AppException::businessRule($r['staff_name'] . ' is already on leave on ' . date('d M', strtotime($date)) . '. Reject this request or cancel the other one.');
            }
            if ($rec && !$half && in_array($rec['status'], ['present', 'half_day'], true)) {
                throw AppException::businessRule($r['staff_name'] . ' was marked present on ' . date('d M', strtotime($date)) . '. Correct the attendance first, or reject this request.');
            }
            $data = ['status' => 'on_leave', 'leave_request_id' => (int)$r['id'], 'marked_by' => $uid, 'note' => mb_substr('Leave ' . $r['req_no'], 0, 255)];
            if (!$half || !$rec) $data += ['source' => 'manual'];
            if (!$half) $data += ['check_in_at' => null, 'check_out_at' => null, 'in_lat' => null, 'in_lng' => null, 'in_accuracy' => null, 'out_lat' => null, 'out_lng' => null, 'out_accuracy' => null,
                'photo_file_id' => null, 'out_photo_file_id' => null, 'late_minutes' => 0, 'worked_minutes' => 0, 'overtime_minutes' => 0];
            if ($rec) Database::update('attendance_records', $data, ['id' => (int)$rec['id']]);
            else Database::insert('attendance_records', $data + ['staff_id' => (int)$r['staff_id'], 'work_date' => $date]);
        }
        Database::update('leave_requests', ['status' => 'approved'], ['id' => (int)$r['id']]);
        Audit::log($request, 'leave_approved', 'leave_requests', (int)$r['id'], ['status' => 'pending_approval'], ['status' => 'approved', 'days' => $r['days']]);
    }

    /** Approvals (kind leave) on reject. */
    public static function onRejected(Request $request, array $approval): void
    {
        $r = Database::fetch('SELECT * FROM leave_requests WHERE id = ? FOR UPDATE', [(int)$approval['ref_id']]);
        if (!$r || $r['status'] !== 'pending_approval') return;
        WorkShiftController::assertApprover($request, (int)$r['staff_id'], 'leave');
        Database::update('leave_requests', ['status' => 'rejected'], ['id' => (int)$r['id']]);
        Audit::log($request, 'leave_rejected', 'leave_requests', (int)$r['id'], ['status' => 'pending_approval'], ['status' => 'rejected']);
    }

    // ── Balances and the month view (managers) ────────────────────────────────

    // GET /leave/balances?year=&location_id=&search=
    public function balances(Request $request): void
    {
        $year = (int)$request->query('year', date('Y'));
        if ($year < 2000 || $year > 2100) $year = (int)date('Y');
        $p = [$year . '-12-31', $year . '-01-01'];
        $where = ' WHERE s.is_active = 1 AND (s.joining_date IS NULL OR s.joining_date <= ?) AND (s.exit_date IS NULL OR s.exit_date >= ?)';
        if ($lid = (int)$request->query('location_id', 0)) { $where .= ' AND s.location_id = ?'; $p[] = $lid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ?)'; array_push($p, "%$search%", "%$search%"); }
        $where .= self::staffScope($request, $p);
        $staff = Database::fetchAll('SELECT s.id, s.code, s.name, s.role_title, l.name AS location_name FROM staff s LEFT JOIN locations l ON l.id = s.location_id' . $where . ' ORDER BY s.name LIMIT 500', $p);
        $types = Cast::rows(Database::fetchAll('SELECT id, code, name, annual_quota, paid FROM leave_types WHERE is_active = 1 ORDER BY paid DESC, id'), ['annual_quota'], ['paid'], ['id']);
        $rows = [];
        foreach ($staff as $s) $rows[] = ['staff_id' => (int)$s['id'], 'code' => $s['code'], 'name' => $s['name'], 'role_title' => $s['role_title'], 'location_name' => $s['location_name'], 'balances' => self::balancesFor((int)$s['id'], $year)];
        Response::success(['year' => $year, 'types' => $types, 'rows' => $rows]);
    }

    // GET /leave/calendar?month= — who is away on which day
    public function calendar(Request $request): void
    {
        $month = AttendanceController::monthParam((string)$request->query('month', date('Y-m')));
        $from = $month . '-01';
        $to = date('Y-m-t', strtotime($from));
        $p = [$from, $to];
        $rows = Database::fetchAll("SELECT d.leave_date, d.fraction, lr.id AS request_id, lr.req_no, lr.status, s.id AS staff_id, s.name AS staff_name, lt.code AS type_code
              FROM leave_request_days d JOIN leave_requests lr ON lr.id = d.leave_request_id JOIN staff s ON s.id = lr.staff_id JOIN leave_types lt ON lt.id = lr.leave_type_id
             WHERE d.leave_date BETWEEN ? AND ? AND lr.status IN ('pending_approval','approved')" . self::staffScope($request, $p) . ' ORDER BY d.leave_date, s.name', $p);
        $hol = AttendanceCalendar::holidayMap($from, $to);
        $byDate = [];
        foreach ($rows as $r) $byDate[$r['leave_date']][] = ['request_id' => (int)$r['request_id'], 'req_no' => $r['req_no'], 'staff_id' => (int)$r['staff_id'], 'name' => $r['staff_name'], 'type' => $r['type_code'], 'status' => $r['status'], 'fraction' => (float)$r['fraction']];
        $days = [];
        foreach (AttendanceCalendar::dates($from, $to) as $d) {
            $days[] = ['date' => $d, 'day' => (int)substr($d, 8, 2), 'dow' => (int)date('w', strtotime($d . ' 12:00:00')), 'holiday' => isset($hol[$d]) ? $hol[$d][0][0] : null, 'people' => $byDate[$d] ?? []];
        }
        Response::success(['month' => $month, 'days' => $days, 'weekly_off_day' => AttendanceCalendar::weeklyOffDefault()]);
    }

    // ── The rules ─────────────────────────────────────────────────────────────

    /**
     * What a request would count and whether it can be made. Pure reading — create() uses the same answer.
     * @return array{ok:bool,message:?string,error_field:?string,days:float,dates:string[],skipped:array,balance:?array,insufficient:bool,type_row:?array,lop_type_id:?int}
     */
    public static function plan(array $staff, int $typeId, string $from, string $to, bool $half, ?int $ignoreRequestId): array
    {
        $out = ['ok' => false, 'message' => null, 'error_field' => null, 'days' => 0.0, 'dates' => [], 'skipped' => [], 'balance' => null, 'insufficient' => false, 'type_row' => null, 'lop_type_id' => null];
        $fail = function (string $field, string $msg) use (&$out) { $out['error_field'] = $field; $out['message'] = $msg; return $out; };
        $type = Database::fetch('SELECT * FROM leave_types WHERE id = ?', [$typeId]);
        if (!$type || !(int)$type['is_active']) return $fail('leave_type_id', 'Choose a leave type that is in use.');
        $out['type_row'] = $type;
        $lop = Database::value('SELECT id FROM leave_types WHERE paid = 0 AND is_active = 1 ORDER BY id LIMIT 1');
        $out['lop_type_id'] = $lop ? (int)$lop : null;
        if ($to < $from) return $fail('to_date', 'The last day is before the first day.');
        if ($half && $to !== $from) return $fail('half_day', 'A half day is for a single day. Set the same date in both boxes.');
        $span = (strtotime($to) - strtotime($from)) / 86400 + 1;
        if ($span > 92) return $fail('to_date', 'Leave can be asked for at most 3 months at a time.');
        if ($from < date('Y-m-d', strtotime('-62 days'))) return $fail('from_date', 'Leave can only be asked for from the last two months onwards.');
        if ($from > date('Y-m-d', strtotime('+1 year'))) return $fail('from_date', 'That date is too far ahead.');

        $hol = AttendanceCalendar::holidayMap($from, $to);
        $default = AttendanceCalendar::weeklyOffDefault();
        $off = $staff['weekly_off_day'] !== null ? (int)$staff['weekly_off_day'] : $default;
        $loc = $staff['location_id'] === null ? null : (int)$staff['location_id'];
        foreach (AttendanceCalendar::dates($from, $to) as $d) {
            if ($staff['joining_date'] && $d < $staff['joining_date']) { $out['skipped'][] = ['date' => $d, 'reason' => 'before joining']; continue; }
            if ($staff['exit_date'] && $d > $staff['exit_date']) { $out['skipped'][] = ['date' => $d, 'reason' => 'after leaving']; continue; }
            if ($h = AttendanceCalendar::holidayName($hol, $d, $loc)) { $out['skipped'][] = ['date' => $d, 'reason' => 'holiday: ' . $h]; continue; }
            if ((int)date('w', strtotime($d . ' 12:00:00')) === $off) { $out['skipped'][] = ['date' => $d, 'reason' => 'weekly off']; continue; }
            $out['dates'][] = $d;
        }
        if (!$out['dates']) {
            return $fail('from_date', $half ? 'That day is already a holiday or weekly off - no leave is needed.' : 'Every one of those days is a holiday, weekly off or outside the job - no leave is needed.');
        }
        $out['days'] = $half ? 0.5 : (float)count($out['dates']);

        // Another request over the same days?
        $in = Database::placeholders($out['dates']);
        $params = array_merge([(int)$staff['id']], $out['dates'], [$ignoreRequestId ?? 0]);
        $clash = Database::fetch("SELECT lr.req_no, lr.from_date, lr.to_date, d.leave_date FROM leave_request_days d JOIN leave_requests lr ON lr.id = d.leave_request_id
              WHERE lr.staff_id = ? AND lr.status IN ('pending_approval','approved') AND d.leave_date IN ($in) AND lr.id <> ? ORDER BY d.leave_date LIMIT 1", $params);
        if ($clash) return $fail('from_date', $staff['name'] . ' already has leave ' . $clash['req_no'] . ' on ' . date('d M', strtotime($clash['leave_date'])) . ' (' . self::rangeLabel($clash['from_date'], $clash['to_date']) . ').');
        // Worked those days?
        $worked = Database::fetch("SELECT work_date FROM attendance_records WHERE staff_id = ? AND work_date IN ($in) AND status IN ('present','half_day')" . ($half ? ' AND 1 = 0' : '') . ' ORDER BY work_date LIMIT 1',
            array_merge([(int)$staff['id']], $out['dates']));
        if ($worked) return $fail('from_date', $staff['name'] . ' is marked present on ' . date('d M', strtotime($worked['work_date'])) . '. Correct the attendance instead of taking leave.');

        // Balance of a paid type with a quota.
        if ((int)$type['paid'] === 1 && (float)$type['annual_quota'] > 0) {
            $perYear = [];
            foreach ($out['dates'] as $d) $perYear[(int)substr($d, 0, 4)] = ($perYear[(int)substr($d, 0, 4)] ?? 0) + ($half ? 0.5 : 1);
            foreach ($perYear as $y => $need) {
                $b = self::typeBalance((int)$staff['id'], $type, $y, $ignoreRequestId);
                $out['balance'] = ['year' => $y, 'left' => $b['balance'], 'after' => round($b['balance'] - $need, 1), 'quota' => $b['quota'] + $b['carried']];
                if ($need > $b['balance'] + 0.001) {
                    $out['insufficient'] = true;
                    $left = rtrim(rtrim(number_format(max(0, $b['balance']), 1), '0'), '.');
                    $msg = "Only $left day" . ($left === '1' ? '' : 's') . ' of ' . $type['name'] . " left for $y, and this needs " . self::dayWord($need) . '.' . ($lop ? ' Ask for Loss of pay instead, or fewer days.' : '');
                    return $fail('leave_type_id', $msg);
                }
            }
        }
        $out['ok'] = true;
        return $out;
    }

    /** quota, carried, used (approved), pending and what is left of one type in a year. */
    public static function typeBalance(int $staffId, array $type, int $year, ?int $ignoreRequestId = null): array
    {
        $sum = fn(int $y, array $statuses) => (float)Database::value(
            'SELECT COALESCE(SUM(d.fraction), 0) FROM leave_request_days d JOIN leave_requests lr ON lr.id = d.leave_request_id
              WHERE lr.staff_id = ? AND lr.leave_type_id = ? AND YEAR(d.leave_date) = ? AND lr.id <> ? AND lr.status IN (' . Database::placeholders($statuses) . ')',
            array_merge([$staffId, (int)$type['id'], $y, $ignoreRequestId ?? 0], $statuses));
        $quota = (float)$type['annual_quota'];
        $carried = 0.0;
        if ((int)$type['carry_forward'] === 1 && $quota > 0) {
            $joined = Database::value('SELECT joining_date FROM staff WHERE id = ?', [$staffId]);
            if ($joined === null || (string)$joined < "$year-01-01") {
                $carried = max(0.0, $quota - $sum($year - 1, ['approved']));
            }
        }
        $used = $sum($year, ['approved']);
        $pending = $sum($year, ['pending_approval']);
        return ['quota' => $quota, 'carried' => $carried, 'used' => $used, 'pending' => $pending, 'balance' => round($quota + $carried - $used - $pending, 1)];
    }

    /** Every active type's balance for a person. */
    public static function balancesFor(int $staffId, int $year): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT * FROM leave_types WHERE is_active = 1 ORDER BY paid DESC, id') as $t) {
            $b = self::typeBalance($staffId, $t, $year);
            $out[] = ['leave_type_id' => (int)$t['id'], 'code' => $t['code'], 'name' => $t['name'], 'paid' => (bool)(int)$t['paid'], 'unlimited' => (float)$t['annual_quota'] <= 0] + $b;
        }
        return $out;
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /** The person a request is for: the signed-in user's own record, or (for managers) another one in their locations. */
    private function targetStaff(Request $request, ?int $staffId): array
    {
        $own = AttendanceController::ownStaff($request, false);
        if ($staffId === null || ($own && (int)$own['id'] === $staffId)) {
            Permission::assert($request, 'leave.request');
            if (!$own) throw AppException::businessRule('Your login is not linked to a staff record. Ask the office to link it in Masters → Staff.');
            return $own;
        }
        Permission::requireAny($request, ['leave.approve', 'attendance.manage']);
        $s = Database::fetch('SELECT * FROM staff WHERE id = ?', [$staffId]);
        if (!$s) throw AppException::notFound('Staff member');
        if (!(int)$s['is_active']) throw AppException::invalidState($s['name'] . ' no longer works here.');
        if ($s['location_id'] !== null) Scope::assert($request, (int)$s['location_id'], $s['name'] . '\'s location');
        return $s;
    }

    /** A request the signed-in user may see: any in their locations for managers, else their own. */
    private function loadVisible(Request $request, int $id): array
    {
        $r = Database::fetch('SELECT lr.*, s.name AS staff_name, s.code AS staff_code, s.role_title, s.user_id AS staff_user_id, s.location_id, l.name AS location_name,
                lt.code AS type_code, lt.name AS type_name, lt.paid, ru.name AS requested_by_name
              FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id JOIN leave_types lt ON lt.id = lr.leave_type_id LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users ru ON ru.user_id = lr.requested_by WHERE lr.id = ?', [$id]);
        if (!$r) throw AppException::notFound('Leave request');
        $own = (int)$r['staff_user_id'] === (int)$request->user['user_id'];
        if (!$own) {
            Permission::requireAny($request, ['leave.approve', 'attendance.manage']);
            if ($r['location_id'] !== null) Scope::assert($request, (int)$r['location_id']);
        }
        $r = self::castRequests([$r])[0];
        unset($r['staff_user_id']);
        return $r;
    }

    private static function cancellable(array $r): ?string
    {
        if ($r['status'] === 'pending_approval') return null;
        if ($r['status'] === 'approved') return $r['from_date'] <= date('Y-m-d') ? 'This leave has already started. Correct the days in Attendance instead.' : null;
        return 'This request is already ' . str_replace('_', ' ', $r['status']) . '.';
    }

    private static function staffScope(Request $request, array &$params): string
    {
        $ids = Scope::locations($request->user);
        if ($ids === null) return '';
        if (!$ids) return ' AND s.location_id IS NULL';
        array_push($params, ...$ids);
        return ' AND (s.location_id IS NULL OR s.location_id IN (' . Database::placeholders($ids) . '))';
    }

    private static function row(int $id): array
    {
        $r = Database::fetch('SELECT lr.*, s.name AS staff_name, s.code AS staff_code, lt.code AS type_code, lt.name AS type_name, lt.paid FROM leave_requests lr
              JOIN staff s ON s.id = lr.staff_id JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?', [$id]);
        return self::castRequests([$r])[0];
    }

    private static function castRequests(array $rows): array
    {
        return Cast::rows($rows, ['days'], ['half_day', 'paid'], ['id', 'staff_id', 'leave_type_id', 'approval_id', 'requested_by', 'location_id']);
    }

    private function readType(Request $request, ?int $id): array
    {
        $in = new Input($request->body());
        $code = strtoupper((string)$in->str('code', true, 10, 'Code'));
        $name = $in->str('name', true, 60, 'Name');
        $quota = $in->num('annual_quota', false, 0, 365, 'Days a year') ?? 0;
        $paid = $in->bool('paid', true);
        $carry = $in->bool('carry_forward', false);
        $active = $in->bool('is_active', true);
        if ($code !== '' && !preg_match('/^[A-Z0-9]{1,10}$/', $code)) $in->fail('code', 'Use letters and digits only, like CL');
        if ($quota * 2 != floor($quota * 2)) $in->fail('annual_quota', 'Days can go in halves (12 or 7.5)');
        $in->done();
        return ['code' => $code, 'name' => $name, 'annual_quota' => $quota, 'paid' => $paid ? 1 : 0, 'carry_forward' => $carry ? 1 : 0, 'is_active' => $active ? 1 : 0];
    }

    private static function rangeLabel(string $from, string $to): string
    {
        return $from === $to ? date('d M', strtotime($from)) : date('d M', strtotime($from)) . ' to ' . date('d M', strtotime($to));
    }

    private static function dayWord(float $d): string
    {
        $s = rtrim(rtrim(number_format($d, 1), '0'), '.');
        return $s . ($s === '1' ? ' day' : ' days');
    }
}
