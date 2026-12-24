<?php
declare(strict_types=1);

/**
 * Suggested admin routes are listed in the delivery report. This controller
 * intentionally keeps route registration separate from the module files.
 */
class AdminLeaveController
{
    public function index(Request $request): void
    {
        Response::success(LeaveRequest::all([
            'status' => trim((string)$request->query('status', '')),
            'employee_key' => trim((string)$request->query('employeeId', '')),
            'from' => trim((string)$request->query('from', '')),
            'to' => trim((string)$request->query('to', '')),
        ]));
    }

    public function store(Request $request): void
    {
        $employeeKey = Employee::normalizeEmployeeKey($request->input('employeeId', ''), true);
        if (!Employee::findByKey($employeeKey)) {
            Response::error('Employee not found', 404);
        }
        $this->createLeaveRequest($request, $employeeKey);
    }

    /**
     * A staff member applies for their OWN leave, from the Dashboard card.
     *
     * Gated by the `dashboard_leave` module — the leave sibling of "Mark
     * Attendance". The employee is resolved from the login and never read from
     * the body, so this endpoint can only ever file leave for the caller. The
     * request lands in the same table the Leave Register reads, so it shows up
     * there for a manager to approve.
     */
    public function applyMine(Request $request): void
    {
        $this->createLeaveRequest($request, $this->requireOwnEmployeeKey($request));
    }

    /**
     * The caller's own requests, plus the active types the apply form needs.
     *
     * Degrades like the attendance card rather than 403-ing: an admin login with
     * no employee record gets `linked: false` and an empty list, so the Dashboard
     * can say "nothing of your own to apply for" instead of erroring.
     */
    public function mine(Request $request): void
    {
        $employeeKey = $this->ownEmployeeKey($request);
        if ($employeeKey === null) {
            Response::success(['linked' => false, 'requests' => [], 'types' => LeaveType::all(true)]);
        }
        Response::success([
            'linked'   => true,
            'requests' => LeaveRequest::all(['employee_key' => $employeeKey]),
            'types'    => LeaveType::all(true),
        ]);
    }

    /** The employee key behind the login, or null when it is not linked to one. */
    private function ownEmployeeKey(Request $request): ?string
    {
        $row = Database::fetch(
            'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? AND status = ? LIMIT 1',
            [(int)($request->user['user_id'] ?? 0), Database::tenantId(), 'active']
        );
        return $row ? Employee::normalizeEmployeeKey((string)$row['id'], true) : null;
    }

    /**
     * The employee behind the login, or a 403 that says why.
     *
     * Mirrors AdminHrAttendanceController::requireOwnEmployee — a leave applied
     * from the Dashboard is filed against whoever is signed in, and an admin
     * login with no employee row of its own has nothing to apply for here.
     */
    private function requireOwnEmployeeKey(Request $request): string
    {
        $key = $this->ownEmployeeKey($request);
        if ($key === null) {
            Response::error('Your login is not linked to an active employee record, so leave cannot be applied here.', 403);
        }
        return $key;
    }

    /** Shared by store() and applyMine(): validate the body and file the request. */
    private function createLeaveRequest(Request $request, string $employeeKey): void
    {
        $leaveTypeId = (int)$request->input('leaveTypeId', 0);
        $leaveType = LeaveType::find($leaveTypeId);
        if (!$leaveType || !(bool)$leaveType['is_active']) {
            Response::error('Leave type not found or inactive', 404);
        }

        $startDate = $this->validDate($request->input('startDate', ''), 'startDate');
        $endDate = $this->validDate($request->input('endDate', ''), 'endDate');
        if ($endDate < $startDate) {
            Response::error('endDate must be on or after startDate', 422);
        }

        // A permission is hours off on ONE day. Both halves of that sentence
        // are enforced here: a range makes no sense for it (nobody asks for
        // "two hours off, Monday to Thursday"), and an hours figure that is
        // zero, negative, or longer than a working day is somebody meaning to
        // file a leave instead.
        $isPermission = $request->input('durationUnit', 'day') === 'hour';
        $hours = null;
        if ($isPermission) {
            if ($endDate !== $startDate) {
                Response::error('A permission covers a single day; use leave for a date range', 422);
            }
            $hours = round((float)$request->input('hours', 0), 2);
            if ($hours <= 0 || $hours > 8) {
                Response::error('Permission hours must be between 0.25 and 8', 422);
            }
        }
        if (substr($startDate, 0, 4) !== substr($endDate, 0, 4)) {
            Response::error('A leave request cannot cross calendar years; submit one request per year', 422);
        }
        if (LeaveRequest::hasOverlap($employeeKey, $startDate, $endDate)) {
            Response::error('Employee already has submitted or approved leave in this date range', 409);
        }

        $start = new DateTimeImmutable($startDate);
        $end = new DateTimeImmutable($endDate);
        $days = (float)$start->diff($end)->days + 1.0;
        $reason = trim((string)$request->input('reason', ''));
        $actorId = $this->actorId($request);

        $id = LeaveRequest::create([
            'employee_key' => $employeeKey,
            'leave_type_id' => $leaveTypeId,
            'start_date' => $startDate,
            'end_date' => $endDate,
            // Zero days for a permission, on purpose: an hour off does not
            // spend a day of anybody's quota, and requested_days is what the
            // balance ledger deducts from.
            'requested_days' => $isPermission ? 0.0 : $days,
            'duration_unit' => $isPermission ? 'hour' : 'day',
            'requested_hours' => $hours,
            'balance_year' => (int)substr($startDate, 0, 4),
            'reason' => $reason !== '' ? substr($reason, 0, 1000) : null,
            'submitted_by' => $actorId,
        ]);

        Response::success(
            LeaveRequest::find($id),
            $isPermission ? 'Permission request submitted' : 'Leave request submitted',
            201
        );
    }

    public function approve(Request $request): void
    {
        $id = $this->requestId($request);
        Database::beginTransaction();
        try {
            $leaveRequest = LeaveRequest::lock($id);
            if (!$leaveRequest) {
                throw new DomainException('Leave request not found', 404);
            }
            if ($leaveRequest['status'] !== 'submitted') {
                throw new DomainException('Only submitted leave requests can be approved', 409);
            }

            // A permission spends no quota, so there is nothing to deduct and
            // no balance row to touch. Running the deduction anyway would post
            // a zero-value entry to the balance ledger — an audit line that
            // records that nothing happened.
            if (($leaveRequest['duration_unit'] ?? 'day') !== 'hour') {
                LeaveBalance::deductForApproval($leaveRequest, $this->actorId($request));
            }
            LeaveRequest::approve($id, $this->actorId($request));
            $marked = $this->markAttendanceAsLeave($leaveRequest, $this->actorId($request));
            Database::commit();
        } catch (DomainException $e) {
            Database::rollBack();
            Response::error($e->getMessage(), $e->getCode() ?: 409);
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[Leave] approval failed: ' . $e->getMessage());
            Response::error('Could not approve leave request', 500);
        }

        if (($leaveRequest['duration_unit'] ?? 'day') === 'hour') {
            Response::success(
                LeaveRequest::find($id),
                $marked > 0
                    ? 'Permission approved — shown on the attendance register'
                    : 'Permission approved'
            );
        }

        Response::success(
            LeaveRequest::find($id),
            $marked > 0
                ? 'Leave approved — ' . $marked . ' day' . ($marked === 1 ? '' : 's')
                    . ' marked as leave on the attendance register'
                : 'Leave request approved'
        );
    }

    /**
     * Write the approved days onto the attendance register.
     *
     * ## Why approval has to touch attendance at all
     *
     * The two registers did not know about each other. Somebody's leave could
     * be approved here and the attendance page would still mark them ABSENT for
     * those days — the nightly auto-absent sweep has no idea a request exists,
     * and nothing ever told it. The person then appears on an absence report
     * for days their manager personally signed off, and the only way to correct
     * it was to go and hand-mark every date a second time.
     *
     * The register's own reconciliation column, `attendance_conflicts`, exists
     * precisely to count this disagreement. It was counting a disagreement the
     * system created and then declined to resolve.
     *
     * ## What it writes, and what it leaves alone
     *
     *   - A day with NO attendance row gets one, status `leave`.
     *   - A day already marked `absent`, or auto-marked, is corrected to
     *     `leave`: that is exactly the row the approval contradicts.
     *   - A day where somebody actually CHECKED IN is left alone. They were at
     *     work; the approval does not make that untrue, and overwriting a real
     *     check-in with "leave" would erase hours somebody worked. It stays as
     *     an attendance_conflict for a human to look at, which is what that
     *     column is for.
     *
     * ## A permission is the other case
     *
     * An approved permission means somebody was at work and had a few hours
     * excused. Every rule above inverts for it: the check-in is the thing that
     * must survive (they did come in), the status replaces `present` rather
     * than `absent`, and the day is written even when a real check-in exists —
     * which for leave is precisely the case left alone. So it is handled on its
     * own branch rather than bent into this one.
     *
     * Runs inside the approval's transaction, so leave that is approved and
     * attendance that says so either both happen or neither does.
     *
     * @return int how many days were written or corrected
     */
    private function markAttendanceAsLeave(array $leaveRequest, ?int $actorId): int
    {
        if (($leaveRequest['duration_unit'] ?? 'day') === 'hour') {
            return $this->markAttendanceAsPermission($leaveRequest, $actorId);
        }

        $tenantId   = Database::tenantId();
        $employeeId = (int)$leaveRequest['employee_key'];
        $start      = new DateTimeImmutable((string)$leaveRequest['start_date']);
        $end        = new DateTimeImmutable((string)$leaveRequest['end_date']);

        // A request cannot cross calendar years (store() refuses it), so this
        // walk is bounded by construction. The guard is belt and braces against
        // a hand-edited row.
        if ($end < $start || $start->diff($end)->days > 366) return 0;

        $note = 'Approved leave' . (($leaveRequest['reason'] ?? '') !== ''
            ? ': ' . mb_substr((string)$leaveRequest['reason'], 0, 180)
            : '');

        $marked = 0;
        for ($day = $start; $day <= $end; $day = $day->modify('+1 day')) {
            $date = $day->format('Y-m-d');

            $existing = Database::fetch(
                'SELECT id, status, check_in FROM hr_attendance
                  WHERE tenant_id = ? AND employee_id = ? AND date = ? LIMIT 1',
                [$tenantId, $employeeId, $date]
            );

            if ($existing) {
                // They were physically at work. Approval does not rewrite that.
                if ($existing['check_in'] !== null) continue;
                if ($existing['status'] === 'leave') continue;

                Database::update(
                    'hr_attendance',
                    ['status' => 'leave', 'note' => $note, 'marked_by' => $actorId],
                    ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]
                );
                $marked++;
                continue;
            }

            Database::insert('hr_attendance', [
                'tenant_id'   => $tenantId,
                'employee_id' => $employeeId,
                'date'        => $date,
                'status'      => 'leave',
                // 'leave' rather than 'manual': nobody keyed this in, an
                // approval produced it, and the source column is how the
                // attendance screen tells those apart.
                'source'      => 'leave',
                'note'        => $note,
                'marked_by'   => $actorId,
            ]);
            $marked++;
        }

        return $marked;
    }

    /**
     * Write an approved permission onto the attendance register.
     *
     * The whole point of the status is that it says something the other words
     * could not: this person WAS here, and these hours were excused by name.
     * So the check-in, check-out and worked hours are all preserved — they are
     * true, and payroll reads them. Only the label changes, plus the hours
     * figure that says how much of the day the approval covers.
     *
     * A permission is one day by construction (store() refuses a range), so
     * this writes exactly one row.
     *
     * @return int 1 if the register was written, 0 if it was not
     */
    private function markAttendanceAsPermission(array $leaveRequest, ?int $actorId): int
    {
        $tenantId   = Database::tenantId();
        $employeeId = (int)$leaveRequest['employee_key'];
        $date       = (string)$leaveRequest['start_date'];
        $hours      = (float)($leaveRequest['requested_hours'] ?? 0);

        $note = 'Permission ' . rtrim(rtrim(number_format($hours, 2, '.', ''), '0'), '.') . 'h'
            . (($leaveRequest['reason'] ?? '') !== ''
                ? ': ' . mb_substr((string)$leaveRequest['reason'], 0, 170)
                : '');

        $existing = Database::fetch(
            'SELECT id FROM hr_attendance
              WHERE tenant_id = ? AND employee_id = ? AND date = ? LIMIT 1',
            [$tenantId, $employeeId, $date]
        );

        if ($existing) {
            Database::update(
                'hr_attendance',
                [
                    'status'           => 'permission',
                    'permission_hours' => $hours,
                    'note'             => $note,
                    'marked_by'        => $actorId,
                ],
                ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]
            );
            return 1;
        }

        // No row yet — the day may not have been swept, or the permission was
        // approved ahead of time. The row is created without a check-in: the
        // approval knows the hours were granted, not when the person arrived,
        // and inventing a check-in time would be inventing payroll data.
        Database::insert('hr_attendance', [
            'tenant_id'        => $tenantId,
            'employee_id'      => $employeeId,
            'date'             => $date,
            'status'           => 'permission',
            'permission_hours' => $hours,
            'source'           => 'leave',
            'note'             => $note,
            'marked_by'        => $actorId,
        ]);

        return 1;
    }

    public function reject(Request $request): void
    {
        $id = $this->requestId($request);
        $reason = trim((string)$request->input('reason', ''));
        if ($reason === '') {
            Response::error('Rejection reason is required', 422);
        }

        Database::beginTransaction();
        try {
            $leaveRequest = LeaveRequest::lock($id);
            if (!$leaveRequest) {
                throw new DomainException('Leave request not found', 404);
            }
            if ($leaveRequest['status'] !== 'submitted') {
                throw new DomainException('Only submitted leave requests can be rejected', 409);
            }

            LeaveRequest::reject($id, $this->actorId($request), substr($reason, 0, 1000));
            Database::commit();
        } catch (DomainException $e) {
            Database::rollBack();
            Response::error($e->getMessage(), $e->getCode() ?: 409);
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[Leave] rejection failed: ' . $e->getMessage());
            Response::error('Could not reject leave request', 500);
        }

        Response::success(LeaveRequest::find($id), 'Leave request rejected');
    }

    public function calendar(Request $request): void
    {
        $from = $this->validDate($request->query('from', date('Y-m-01')), 'from');
        $to = $this->validDate($request->query('to', date('Y-m-t')), 'to');
        if ($to < $from) {
            Response::error('to must be on or after from', 422);
        }

        Response::success(LeaveRequest::all(['from' => $from, 'to' => $to]));
    }

    public function register(Request $request): void
    {
        $year = (int)$request->query('year', date('Y'));
        if ($year < 2000 || $year > 2100) {
            Response::error('year must be between 2000 and 2100', 422);
        }
        $from = $this->validDate($request->query('from', sprintf('%04d-01-01', $year)), 'from');
        $to = $this->validDate($request->query('to', sprintf('%04d-12-31', $year)), 'to');
        if ($to < $from || substr($from, 0, 4) !== (string)$year || substr($to, 0, 4) !== (string)$year) {
            Response::error('from and to must be an ordered date range within the selected year', 422);
        }

        $tenantId = Database::tenantId();
        $rows = Database::fetchAll(
            /*
             * `employees` has no `employee_key` column and no `is_active` — its
             * primary key is `id` and its state column is `status`. The HR leave
             * tables use `employee_key` as a LOGICAL key meaning `employees.id`,
             * with no foreign key to say so, and this query read it as if the
             * column were really there. MySQL answered with "Unknown column
             * e.employee_key", so the Leave Register has never returned anything
             * but a 500 on this schema.
             */
            'SELECT e.id AS employee_key, e.name AS employee_name, e.department, e.designation,
                    lt.leave_type_id, lt.name AS leave_type_name, lt.is_paid,
                    COALESCE(lb.opening_balance, lt.annual_quota) AS opening_balance,
                    COALESCE(lb.accrued_days, 0) AS accrued_days,
                    COALESCE(lb.adjusted_days, 0) AS adjusted_days,
                    COALESCE(lb.used_days, 0) AS used_days,
                    COALESCE(req.approved_days, 0) AS approved_days,
                    COALESCE(req.pending_days, 0) AS pending_days,
                    COALESCE(tx.transaction_count, 0) AS transaction_count
               FROM employees e
               CROSS JOIN hr_leave_types lt
          LEFT JOIN hr_leave_balances lb
                 ON lb.tenant_id = e.tenant_id
                AND lb.employee_key = e.id
                AND lb.leave_type_id = lt.leave_type_id
                AND lb.balance_year = ?
          LEFT JOIN (
                SELECT employee_key, leave_type_id,
                       SUM(CASE WHEN status = \'approved\' THEN DATEDIFF(LEAST(end_date, ?), GREATEST(start_date, ?)) + 1 ELSE 0 END) AS approved_days,
                       SUM(CASE WHEN status = \'submitted\' THEN DATEDIFF(LEAST(end_date, ?), GREATEST(start_date, ?)) + 1 ELSE 0 END) AS pending_days
                  FROM hr_leave_requests
                 WHERE tenant_id = ? AND start_date <= ? AND end_date >= ?
                 GROUP BY employee_key, leave_type_id
          ) req ON req.employee_key = e.id AND req.leave_type_id = lt.leave_type_id
          LEFT JOIN (
                SELECT b.employee_key, b.leave_type_id, COUNT(t.transaction_id) AS transaction_count
                  FROM hr_leave_balances b
             LEFT JOIN hr_leave_balance_transactions t
                    ON t.tenant_id = b.tenant_id AND t.balance_id = b.balance_id
                 WHERE b.tenant_id = ? AND b.balance_year = ?
                 GROUP BY b.employee_key, b.leave_type_id
          ) tx ON tx.employee_key = e.id AND tx.leave_type_id = lt.leave_type_id
              WHERE e.tenant_id = ? AND lt.tenant_id = ? AND e.status = \'active\' AND lt.is_active = 1
              ORDER BY e.name, lt.name',
            [$year, $to, $from, $to, $from, $tenantId, $to, $from, $tenantId, $year, $tenantId, $tenantId]
        );

        /*
         * A whole request, not eleven columns of one.
         *
         * This query used to name its own short list of fields — id, employee,
         * type, dates, days, status, reason — and it is the ONLY source the
         * Leave Register page has for a request. So everything it left out was
         * missing from the screen with nothing to say it was missing:
         *
         *   approved_by_name  the Accepted by column, permanently a dash on a
         *                     request that plainly had been accepted. The id
         *                     has been stored on every approval since the table
         *                     was made; nothing ever joined it to a name.
         *   duration_unit     a permission — hours off on one day — was drawn
         *   requested_hours   through the whole-day branch and reported as
         *                     "1 day", because the field that says which it is
         *                     never arrived and the page read the absence as
         *                     "day".
         *   approved_at       the Decided on export column.
         *   rejected_by_name  who turned it down, and why.
         *   rejection_reason
         *
         * LeaveRequest::all() has selected all of this correctly all along. So
         * this asks for the same columns and formats through the same function,
         * and there is one description of a leave request rather than two that
         * disagree about which fields exist.
         */
        $requestRows = Database::fetchAll(
            'SELECT r.*,
                    e.name AS employee_name, e.department,
                    lt.name AS leave_type_name, lt.is_paid,
                    au.name AS approved_by_name,
                    ru.name AS rejected_by_name,
                    su.name AS submitted_by_name,
                    DATEDIFF(LEAST(r.end_date, ?), GREATEST(r.start_date, ?)) + 1 AS days_in_window
               FROM hr_leave_requests r
               JOIN hr_leave_types lt ON lt.leave_type_id = r.leave_type_id AND lt.tenant_id = r.tenant_id
          LEFT JOIN employees e  ON e.id       = r.employee_key AND e.tenant_id  = r.tenant_id
          LEFT JOIN users au     ON au.user_id = r.approved_by  AND au.tenant_id = r.tenant_id
          LEFT JOIN users ru     ON ru.user_id = r.rejected_by  AND ru.tenant_id = r.tenant_id
          LEFT JOIN users su     ON su.user_id = r.submitted_by AND su.tenant_id = r.tenant_id
              WHERE r.tenant_id = ? AND r.start_date <= ? AND r.end_date >= ?
              ORDER BY r.start_date DESC, r.leave_request_id DESC',
            [$to, $from, $tenantId, $to, $from]
        );

        $requests = array_map(static function (array $row): array {
            $formatted = LeaveRequest::format($row);
            // The register counts a request against the window on screen rather
            // than its whole span: leave that starts in December and ends in
            // January is a day of this year and thirty of the next, and the
            // year picker above the table is what decides which is being asked.
            $formatted['requested_days'] = (float)$row['days_in_window'];
            return $formatted;
        }, $requestRows);

        /*
         * There is no table called `attendance`. HR attendance is `hr_attendance`,
         * and it keys on `employee_id` (an int matching employees.id) — which is
         * the same number `hr_leave_requests.employee_key` holds. Written as it
         * was, this threw "Table doesn't exist" and took the Leave Register down
         * with it, so the register 500'd even on the fixed query above.
         *
         * Status is stored lower case here ('present', 'absent', 'half_day',
         * 'leave'), matching the vocabulary the rest of HR writes.
         */
        $attendance = Database::fetchAll(
            'SELECT r.employee_key,
                    COUNT(DISTINCT CASE WHEN a.status = \'leave\' THEN a.date END) AS attendance_leave_days,
                    COUNT(DISTINCT CASE WHEN a.status <> \'leave\' THEN a.date END) AS attendance_conflicts
               FROM hr_leave_requests r
          LEFT JOIN hr_attendance a
                 ON a.tenant_id = r.tenant_id AND a.employee_id = r.employee_key
                AND a.date BETWEEN GREATEST(r.start_date, ?) AND LEAST(r.end_date, ?)
              WHERE r.tenant_id = ? AND r.status = \'approved\'
                AND r.start_date <= ? AND r.end_date >= ?
              GROUP BY r.employee_key',
            [$from, $to, $tenantId, $to, $from]
        );

        // This reconciliation used to compare leave taken against the leave
        // days payroll had already paid for. Migration 149 dropped the payroll
        // table, so there is nothing left to compare against — the attendance
        // side of the check still runs, and the payroll figures below stay
        // empty rather than the endpoint 500-ing on a missing table.

        $byEmployee = [];
        foreach ($attendance as $row) $byEmployee[$row['employee_key']]['attendance'] = $row;
        foreach ($requests as $row) $byEmployee[$row['employee_key']]['requests'][] = $row;

        $employees = [];
        foreach ($rows as $row) {
            $key = (string)$row['employee_key'];
            if (!isset($employees[$key])) {
                $attendanceRow = $byEmployee[$key]['attendance'] ?? [];
                $payrollRow = $byEmployee[$key]['payroll'] ?? [];
                $employees[$key] = [
                    'employee_key' => $key,
                    'employee_name' => $row['employee_name'],
                    'department' => $row['department'],
                    'designation' => $row['designation'],
                    'attendance_leave_days' => (float)($attendanceRow['attendance_leave_days'] ?? 0),
                    'attendance_conflicts' => (int)($attendanceRow['attendance_conflicts'] ?? 0),
                    'payroll_months' => array_values(array_filter(explode(',', (string)($payrollRow['payroll_months'] ?? '')))),
                    'payroll_leave_days' => (float)($payrollRow['payroll_leave_days'] ?? 0),
                    'types' => [],
                    'requests' => $byEmployee[$key]['requests'] ?? [],
                ];
            }
            $opening = (float)$row['opening_balance'];
            $accrued = (float)$row['accrued_days'];
            $adjusted = (float)$row['adjusted_days'];
            $taken = (float)$row['approved_days'];
            $employees[$key]['types'][] = [
                'leave_type_id' => (int)$row['leave_type_id'],
                'leave_type_name' => $row['leave_type_name'],
                'is_paid' => (bool)$row['is_paid'],
                'opening' => $opening,
                'accrued' => $accrued,
                'adjusted' => $adjusted,
                'taken' => $taken,
                'pending' => (float)$row['pending_days'],
                'closing' => $opening + $accrued + $adjusted - (float)$row['used_days'],
                'transaction_count' => (int)$row['transaction_count'],
            ];
        }

        Response::success([
            'year' => $year,
            'from' => $from,
            'to' => $to,
            'employees' => array_values($employees),
        ]);
    }

    public function types(Request $request): void
    {
        Response::success(LeaveType::all($request->query('active') === '1'));
    }

    public function storeType(Request $request): void
    {
        $data = $this->typePayload($request, true);
        $data['created_by'] = $this->actorId($request);

        try {
            $id = LeaveType::create($data);
        } catch (Throwable $e) {
            if ($this->isDuplicate($e)) {
                Response::error('A leave type with this name already exists', 409);
            }
            error_log('[Leave] type create failed: ' . $e->getMessage());
            Response::error('Could not create leave type', 500);
        }

        Response::success(LeaveType::format(LeaveType::find($id) ?? []), 'Leave type created', 201);
    }

    public function updateType(Request $request): void
    {
        $id = (int)$request->param('id');
        if ($id < 1 || !LeaveType::find($id)) {
            Response::error('Leave type not found', 404);
        }

        try {
            LeaveType::update($id, $this->typePayload($request, false));
        } catch (Throwable $e) {
            if ($this->isDuplicate($e)) {
                Response::error('A leave type with this name already exists', 409);
            }
            error_log('[Leave] type update failed: ' . $e->getMessage());
            Response::error('Could not update leave type', 500);
        }

        Response::success(LeaveType::format(LeaveType::find($id) ?? []), 'Leave type updated');
    }

    public function balances(Request $request): void
    {
        $year = (int)$request->query('year', date('Y'));
        if ($year < 2000 || $year > 2100) {
            Response::error('year must be between 2000 and 2100', 422);
        }
        $employeeKey = trim((string)$request->query('employeeId', ''));
        if ($employeeKey !== '' && !Employee::findByKey($employeeKey)) {
            Response::error('Employee not found', 404);
        }

        Response::success(LeaveBalance::all($year, $employeeKey ?: null));
    }

    public function accrue(Request $request): void
    {
        $employeeKey = Employee::normalizeEmployeeKey($request->input('employeeId', ''), true);
        if (!Employee::findByKey($employeeKey)) {
            Response::error('Employee not found', 404);
        }

        $leaveTypeId = (int)$request->input('leaveTypeId', 0);
        $year = (int)$request->input('year', date('Y'));
        $daysInput = $request->input('days', 0);
        if (!is_numeric($daysInput)) Response::error('days must be numeric', 422);
        $days = (float)$daysInput;
        if (!is_finite($days)) Response::error('days must be finite', 422);
        $days = round($days, 2);
        if ($leaveTypeId < 1) {
            Response::error('leaveTypeId is required', 422);
        }
        if ($year < 2000 || $year > 2100) {
            Response::error('year must be between 2000 and 2100', 422);
        }
        if ($days <= 0 || $days > 365) {
            Response::error('days must be greater than 0 and at most 365', 422);
        }

        $notes = trim((string)$request->input('notes', ''));
        Database::beginTransaction();
        try {
            $balance = LeaveBalance::accrue(
                $employeeKey,
                $leaveTypeId,
                $year,
                $days,
                $this->actorId($request),
                $notes !== '' ? substr($notes, 0, 500) : null
            );
            Database::commit();
        } catch (DomainException $e) {
            Database::rollBack();
            Response::error($e->getMessage(), $e->getCode() ?: 422);
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[Leave] accrual failed: ' . $e->getMessage());
            Response::error('Could not accrue leave balance', 500);
        }

        Response::success($balance, 'Leave balance accrued');
    }

    private function typePayload(Request $request, bool $creating): array
    {
        $provided = $request->only(['name', 'annualQuota', 'isPaid', 'isActive']);
        $data = [];

        if ($creating || array_key_exists('name', $provided)) {
            $name = trim((string)($provided['name'] ?? ''));
            if ($name === '') {
                Response::error('Leave type name is required', 422);
            }
            $data['name'] = substr($name, 0, 100);
        }
        if ($creating || array_key_exists('annualQuota', $provided)) {
            $quota = round((float)($provided['annualQuota'] ?? 0), 2);
            if ($quota < 0 || $quota > 365) {
                Response::error('annualQuota must be between 0 and 365', 422);
            }
            $data['annual_quota'] = $quota;
        }
        if ($creating || array_key_exists('isPaid', $provided)) {
            $data['is_paid'] = $this->boolValue($provided['isPaid'] ?? true) ? 1 : 0;
        }
        if (!$creating && array_key_exists('isActive', $provided)) {
            $data['is_active'] = $this->boolValue($provided['isActive']) ? 1 : 0;
        }

        return $data;
    }

    private function validDate(mixed $value, string $field): string
    {
        $date = trim((string)$value);
        $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
        $errors = DateTimeImmutable::getLastErrors();
        if (
            !$parsed
            || ($errors !== false && ($errors['warning_count'] > 0 || $errors['error_count'] > 0))
            || $parsed->format('Y-m-d') !== $date
        ) {
            Response::error("{$field} must be a valid date in YYYY-MM-DD format", 422);
        }
        return $date;
    }

    private function requestId(Request $request): int
    {
        $id = (int)$request->param('id');
        if ($id < 1) {
            Response::error('Invalid leave request ID', 400);
        }
        return $id;
    }

    private function actorId(Request $request): ?int
    {
        return isset($request->user['user_id']) ? (int)$request->user['user_id'] : null;
    }

    private function boolValue(mixed $value): bool
    {
        if (is_bool($value)) {
            return $value;
        }
        return in_array(strtolower(trim((string)$value)), ['1', 'true', 'yes', 'on'], true);
    }

    private function isDuplicate(Throwable $e): bool
    {
        return str_contains($e->getMessage(), 'Duplicate entry')
            || (int)$e->getCode() === 23000;
    }
}
