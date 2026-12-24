<?php
declare(strict_types=1);

class LeaveRequest
{
    public const STATUSES = ['submitted', 'approved', 'rejected'];

    public static function all(array $filters = []): array
    {
        $where = ['lr.tenant_id = ?'];
        $params = [Database::tenantId()];

        if (!empty($filters['status']) && in_array($filters['status'], self::STATUSES, true)) {
            $where[] = 'lr.status = ?';
            $params[] = $filters['status'];
        }
        if (!empty($filters['employee_key'])) {
            $where[] = 'lr.employee_key = ?';
            $params[] = $filters['employee_key'];
        }
        if (!empty($filters['from'])) {
            $where[] = 'lr.end_date >= ?';
            $params[] = $filters['from'];
        }
        if (!empty($filters['to'])) {
            $where[] = 'lr.start_date <= ?';
            $params[] = $filters['to'];
        }

        $rows = Database::fetchAll(
            'SELECT lr.*, e.name AS employee_name, e.department,
                    lt.name AS leave_type_name, lt.is_paid,
                    au.name AS approved_by_name, ru.name AS rejected_by_name,
                    su.name AS submitted_by_name
             FROM hr_leave_requests lr
             JOIN employees e
               ON e.id = lr.employee_key AND e.tenant_id = lr.tenant_id
             JOIN hr_leave_types lt
               ON lt.leave_type_id = lr.leave_type_id AND lt.tenant_id = lr.tenant_id
             LEFT JOIN users au ON au.user_id = lr.approved_by  AND au.tenant_id = lr.tenant_id
             LEFT JOIN users ru ON ru.user_id = lr.rejected_by  AND ru.tenant_id = lr.tenant_id
             LEFT JOIN users su ON su.user_id = lr.submitted_by AND su.tenant_id = lr.tenant_id
             WHERE ' . implode(' AND ', $where) . '
             ORDER BY
               CASE lr.status WHEN "submitted" THEN 0 WHEN "approved" THEN 1 ELSE 2 END,
               lr.start_date DESC, lr.leave_request_id DESC',
            $params
        );

        return array_map([self::class, 'format'], $rows);
    }

    public static function find(int $id): ?array
    {
        $row = Database::fetch(
            'SELECT lr.*, e.name AS employee_name, e.department,
                    lt.name AS leave_type_name, lt.is_paid,
                    au.name AS approved_by_name, ru.name AS rejected_by_name,
                    su.name AS submitted_by_name
             FROM hr_leave_requests lr
             JOIN employees e
               ON e.id = lr.employee_key AND e.tenant_id = lr.tenant_id
             JOIN hr_leave_types lt
               ON lt.leave_type_id = lr.leave_type_id AND lt.tenant_id = lr.tenant_id
             LEFT JOIN users au ON au.user_id = lr.approved_by  AND au.tenant_id = lr.tenant_id
             LEFT JOIN users ru ON ru.user_id = lr.rejected_by  AND ru.tenant_id = lr.tenant_id
             LEFT JOIN users su ON su.user_id = lr.submitted_by AND su.tenant_id = lr.tenant_id
             WHERE lr.leave_request_id = ? AND lr.tenant_id = ?
             LIMIT 1',
            [$id, Database::tenantId()]
        );

        return $row ? self::format($row) : null;
    }

    public static function lock(int $id): ?array
    {
        return Database::fetch(
            'SELECT * FROM hr_leave_requests
             WHERE leave_request_id = ? AND tenant_id = ?
             FOR UPDATE',
            [$id, Database::tenantId()]
        );
    }

    public static function create(array $data): int
    {
        // tenant_id named explicitly: insertTenant() only supplies it when
        // TENANCY_ENABLED is defined and true, which it is not here, and the
        // column is NOT NULL with no default. Same fault as LeaveType::create.
        return Database::insertTenant('hr_leave_requests', [
            'tenant_id' => Database::tenantId(),
            'employee_key' => $data['employee_key'],
            'leave_type_id' => $data['leave_type_id'],
            'start_date' => $data['start_date'],
            'end_date' => $data['end_date'],
            'requested_days' => $data['requested_days'],
            // A permission is the same record measured in hours. 'day' is the
            // column default, so every existing caller keeps working untouched.
            'duration_unit' => $data['duration_unit'] ?? 'day',
            'requested_hours' => $data['requested_hours'] ?? null,
            'balance_year' => $data['balance_year'],
            'reason' => $data['reason'],
            'status' => 'submitted',
            'submitted_by' => $data['submitted_by'],
            'submitted_at' => date('Y-m-d H:i:s'),
            'created_at' => date('Y-m-d H:i:s'),
        ]);
    }

    public static function hasOverlap(string $employeeKey, string $startDate, string $endDate): bool
    {
        return Database::fetch(
            'SELECT leave_request_id
             FROM hr_leave_requests
             WHERE employee_key = ? AND tenant_id = ?
               AND status IN ("submitted", "approved")
               AND start_date <= ? AND end_date >= ?
             LIMIT 1',
            [$employeeKey, Database::tenantId(), $endDate, $startDate]
        ) !== null;
    }

    public static function approve(int $id, ?int $actorId): void
    {
        Database::execute(
            'UPDATE hr_leave_requests
             SET status = "approved", approved_by = ?, approved_at = NOW(),
                 rejected_by = NULL, rejected_at = NULL, rejection_reason = NULL, updated_at = NOW()
             WHERE leave_request_id = ? AND tenant_id = ?',
            [$actorId, $id, Database::tenantId()]
        );
    }

    public static function reject(int $id, ?int $actorId, string $reason): void
    {
        Database::execute(
            'UPDATE hr_leave_requests
             SET status = "rejected", rejected_by = ?, rejected_at = NOW(),
                 rejection_reason = ?, approved_by = NULL, approved_at = NULL, updated_at = NOW()
             WHERE leave_request_id = ? AND tenant_id = ?',
            [$actorId, $reason, $id, Database::tenantId()]
        );
    }

    public static function format(array $row): array
    {
        return [
            'leave_request_id' => (int)$row['leave_request_id'],
            'employee_key' => (string)$row['employee_key'],
            'employee_name' => $row['employee_name'] ?? null,
            'department' => $row['department'] ?? null,
            'leave_type_id' => (int)$row['leave_type_id'],
            'leave_type_name' => $row['leave_type_name'] ?? null,
            'is_paid' => isset($row['is_paid']) ? (bool)$row['is_paid'] : null,
            'start_date' => (string)$row['start_date'],
            'end_date' => (string)$row['end_date'],
            'requested_days' => (float)$row['requested_days'],
            'duration_unit' => (string)($row['duration_unit'] ?? 'day'),
            'requested_hours' => isset($row['requested_hours']) && $row['requested_hours'] !== null
                ? (float)$row['requested_hours'] : null,
            'balance_year' => (int)$row['balance_year'],
            'reason' => $row['reason'],
            'status' => (string)$row['status'],
            'submitted_by' => $row['submitted_by'] ? (int)$row['submitted_by'] : null,
            'submitted_by_name' => $row['submitted_by_name'] ?? null,
            'submitted_at' => $row['submitted_at'],
            'approved_by' => $row['approved_by'] ? (int)$row['approved_by'] : null,
            // The name behind the id. "Who accepted this" is the first question
            // asked of an approved request and the id could not answer it.
            'approved_by_name' => $row['approved_by_name'] ?? null,
            'approved_at' => $row['approved_at'],
            'rejected_by' => $row['rejected_by'] ? (int)$row['rejected_by'] : null,
            'rejected_by_name' => $row['rejected_by_name'] ?? null,
            'rejected_at' => $row['rejected_at'],
            'rejection_reason' => $row['rejection_reason'],
            'created_at' => $row['created_at'],
            'updated_at' => $row['updated_at'],
        ];
    }
}
