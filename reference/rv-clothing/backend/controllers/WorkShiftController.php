<?php
declare(strict_types=1);

/**
 * Work shifts and approval routing (developer brief v2 P5; HR-02, "Approval routing"; database/028_work.sql).
 *
 * A shift (name, start, end, grace) is given to staff; attendance marks late against its start and grace, and early
 * and overtime against its end. The approver table says who approves leave, overtime, payroll and exceptions for each
 * department (or `*` for all). When a department has approvers for a kind, only they (and the owner) may approve it —
 * enforced today for leave (`leave`) and salary advances (`payroll`).
 * Being a department head grants nothing here — salary access stays with the payroll permissions.
 *
 *   GET /work-shifts   POST /work-shifts { name, start_time, end_time, grace_minutes? }   PUT /work-shifts/{id}
 *   POST /work-shifts/{id}/assign { staff_ids }   (an empty shift id 0 clears: POST /work-shifts/0/assign)
 *   GET /approval-routes   POST /approval-routes { department, kind, user_id }   DELETE /approval-routes/{id}
 */
class WorkShiftController
{
    public const KINDS = ['leave' => 'Leave', 'overtime' => 'Overtime', 'payroll' => 'Payroll', 'exception' => 'Exceptions'];

    public function index(Request $request): void
    {
        Response::success(Cast::rows(Database::fetchAll('SELECT w.*, (SELECT COUNT(*) FROM staff s WHERE s.work_shift_id = w.id AND s.is_active = 1) AS staff_count,
              (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR \', \') FROM staff s WHERE s.work_shift_id = w.id AND s.is_active = 1) AS staff_names
              FROM work_shifts w ORDER BY w.is_active DESC, w.start_time'), [], ['is_active'], ['grace_minutes', 'staff_count', 'version']));
    }

    public function save(Request $request): void
    {
        $id = (int)($request->param('id') ?? 0) ?: null;
        $in = new Input($request->body());
        $d = [
            'name' => $in->str('name', true, 60, 'Shift'),
            'start_time' => $in->str('start_time', true, 5, 'Starts'),
            'end_time' => $in->str('end_time', true, 5, 'Ends'),
            'grace_minutes' => $in->int('grace_minutes', false, 0, 120, 'Grace') ?? 10,
            'is_active' => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        foreach (['start_time', 'end_time'] as $k) if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string)$d[$k])) throw AppException::validation([$k => 'Time as HH:MM']);
        if ($d['start_time'] === $d['end_time']) throw AppException::validation(['end_time' => 'A shift ends after it starts']);
        $row = Database::transaction(function () use ($request, $id, $d) {
            if ($id) {
                $old = Database::fetch('SELECT * FROM work_shifts WHERE id = ? FOR UPDATE', [$id]);
                if (!$old) throw AppException::notFound('Shift');
                Database::update('work_shifts', $d + ['version' => (int)$old['version'] + 1], ['id' => $id]);
                Audit::log($request, 'work_shift_updated', 'work_shifts', $id, $old, $d);
            } else {
                $id = Database::insert('work_shifts', $d);
                Audit::log($request, 'work_shift_created', 'work_shifts', $id, null, $d);
            }
            return Database::fetch('SELECT * FROM work_shifts WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['is_active'], ['grace_minutes', 'version']), 'Shift saved', $request->param('id') ? 200 : 201);
    }

    public function assign(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $staff = $in->ids('staff_ids', true, 500, 'staff');
        $in->done();
        Database::transaction(function () use ($request, $id, $staff) {
            if ($id && !Database::value('SELECT 1 FROM work_shifts WHERE id = ? AND is_active = 1', [$id])) throw AppException::notFound('Shift');
            if ($staff) Database::execute('UPDATE staff SET work_shift_id = ? WHERE id IN (' . Database::placeholders($staff) . ')', [$id ?: null, ...$staff]);
            Audit::log($request, 'work_shift_assigned', 'work_shifts', $id ?: null, null, ['staff_ids' => $staff]);
        });
        Response::success(null, count($staff) . ' staff ' . ($id ? 'given the shift' : 'taken off their shift'));
    }

    public function routes(Request $request): void
    {
        Response::success(Cast::rows(Database::fetchAll('SELECT r.*, u.name AS user_name, u.role FROM approval_routes r JOIN users u ON u.user_id = r.user_id ORDER BY r.kind, r.department, u.name'),
            [], [], ['user_id', 'created_by']));
    }

    public function addRoute(Request $request): void
    {
        $in = new Input($request->body());
        $dept = $in->str('department', true, 30, 'Department');
        $kind = $in->enum('kind', array_keys(self::KINDS), true, null, 'Approves');
        $user = $in->int('user_id', true, 1, PHP_INT_MAX, 'Approver');
        $in->done();
        if ($dept !== '*' && !in_array($dept, TeamController::DEPARTMENTS, true)) throw AppException::validation(['department' => 'Choose a department, or every department']);
        if (!Database::value('SELECT 1 FROM users WHERE user_id = ? AND is_active = 1', [$user])) throw AppException::validation(['user_id' => 'User not found']);
        $id = Database::transaction(function () use ($request, $dept, $kind, $user) {
            if (Database::value('SELECT 1 FROM approval_routes WHERE department = ? AND kind = ? AND user_id = ?', [$dept, $kind, $user])) throw AppException::conflict('Already set.');
            $id = Database::insert('approval_routes', ['department' => $dept, 'kind' => $kind, 'user_id' => $user, 'created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'approval_route_added', 'approval_routes', $id, null, ['department' => $dept, 'kind' => $kind, 'user_id' => $user]);
            return $id;
        });
        Response::success(['id' => $id], 'Approver added', 201);
    }

    public function removeRoute(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $r = Database::fetch('SELECT * FROM approval_routes WHERE id = ?', [$id]);
            if (!$r) throw AppException::notFound('Approver');
            Database::execute('DELETE FROM approval_routes WHERE id = ?', [$id]);
            Audit::log($request, 'approval_route_removed', 'approval_routes', $id, $r, null);
        });
        Response::success(null, 'Approver removed');
    }

    /** Whether any approval route is configured for the staff member's department (or '*') for `$kind`. */
    public static function hasRoute(int $staffId, string $kind): bool
    {
        $dept = (string)(Database::value('SELECT department FROM staff WHERE id = ?', [$staffId]) ?? '');
        $who = Database::fetchColumn('SELECT user_id FROM approval_routes WHERE kind = ? AND department IN (?, \'*\')', [$kind, $dept]);
        return !empty($who);
    }

    /** Boolean check: whether `$request` is an allowed approver for `$staffId` and `$kind` (owner or routed user, or true when no route is set). */
    public static function isApprover(Request $request, int $staffId, string $kind): bool
    {
        if (($request->user['role'] ?? '') === 'owner') return true;
        $dept = (string)(Database::value('SELECT department FROM staff WHERE id = ?', [$staffId]) ?? '');
        $who = array_map('intval', Database::fetchColumn('SELECT user_id FROM approval_routes WHERE kind = ? AND department IN (?, \'*\')', [$kind, $dept]));
        if ($who && !in_array((int)$request->user['user_id'], $who, true)) {
            return false;
        }
        return true;
    }

    /** When the person's department (or every department) has approvers for this kind, only they or the owner may approve. */
    public static function assertApprover(Request $request, int $staffId, string $kind): void
    {
        if (self::isApprover($request, $staffId, $kind)) return;
        $dept = (string)(Database::value('SELECT department FROM staff WHERE id = ?', [$staffId]) ?? '');
        throw AppException::forbidden('Only the approvers set for ' . ($dept ?: 'this department') . ' approve ' . $kind . '.');
    }
}
