<?php
declare(strict_types=1);

/**
 * Requests — manpower, material, equipment, information, permission (developer brief v2 P3; REQ-01, REQ-02).
 *
 * A request goes to the raiser's department head first (staff.supervisor_id) and, when the head sends it on, to the
 * owner (D10). It is pending → approved / declined → resolved, with the decision, who made it and the actions taken.
 * A task it is linked to shows "blocked by request" until the request is resolved (or declined / cancelled).
 *
 *   GET  /work-requests?view=mine|to_decide|all&status=open|resolved|all&search=
 *   POST /work-requests { type, title, reason?, impact?, task_id?, job_card_no?, required_by? }   (the linked task or job card)
 *   POST /work-requests/{id}/escalate { note? } · /approve { note? } · /decline { note } · /resolve { actions } · /cancel { note? }
 */
class WorkRequestController
{
    public const TYPES = ['manpower' => 'Manpower', 'material' => 'Material', 'equipment' => 'Equipment', 'information' => 'Information', 'permission' => 'Permission'];

    public function index(Request $request): void
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        $sid = $me ? (int)$me['id'] : 0;
        $params = [];
        $where = ' WHERE 1 = 1';
        $view = (string)$request->query('view', 'mine');
        $owner = self::isOwner($request);
        if ($view === 'to_decide') { $where .= " AND r.status = 'pending' AND (r.decision_staff_id = ?" . ($owner ? ' OR r.escalated = 1' : '') . ')'; $params[] = $sid; }
        elseif ($view === 'all' && (Permission::can($request->user, 'tasks.manage') || $owner)) { /* every request */ }
        else { $where .= ' AND (r.raised_by_staff_id = ? OR r.created_by = ?)'; array_push($params, $sid, (int)$request->user['user_id']); }
        $status = (string)$request->query('status', 'open');
        if ($status === 'open') $where .= " AND r.status IN ('pending','approved')";
        if ($status === 'resolved') $where .= " AND r.status IN ('resolved','declined','cancelled')";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (r.request_no LIKE ? OR r.title LIKE ? OR wo.wo_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request, self::SELECT, self::FROM . $where, $params, ['date' => 'r.created_at', 'needed' => '(r.required_by IS NULL) ASC, r.required_by', 'status' => 'r.status'], 'date', 'desc');
        Response::paginated(self::cast($rows), $pg);
    }

    private static function readRequest(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'type' => $in->enum('type', array_keys(self::TYPES), true, null, 'Kind of request'),
            'title' => $in->str('title', true, 190, 'What is needed'),
            'reason' => $in->str('reason', false, 2000, 'Why'),
            'impact' => $in->str('impact', false, 255, 'If not met'),
            'task_id' => $in->int('task_id', false, 1),
            'job_card_no' => $in->str('job_card_no', false, 30, 'Work card'),
            'required_by' => $in->date('required_by', false, 'Needed by'),
        ];
        $in->done();
        return $d;
    }

    private static function resolveLinks(array $d): array
    {
        if ($d['task_id'] && !Database::value('SELECT 1 FROM tasks WHERE id = ?', [$d['task_id']])) throw AppException::validation(['task_id' => 'Task not found']);
        $no = $d['job_card_no'];
        unset($d['job_card_no']);
        $d['work_order_id'] = null;
        if ($no !== null) {
            $wo = Database::value('SELECT id FROM work_orders WHERE wo_no = ?', [$no]);
            if (!$wo) throw AppException::validation(['job_card_no' => 'Work card ' . $no . ' not found']);
            $d['work_order_id'] = (int)$wo;
        }
        return $d;
    }

    public function store(Request $request): void
    {
        $d = self::readRequest($request);
        Idempotency::run($request, 'work_requests.create', function () use ($request, $d) {
            $me = StaffController::forUser((int)$request->user['user_id']);
            $d = self::resolveLinks($d);
            $head = $me && $me['supervisor_id'] ? (int)$me['supervisor_id'] : null;
            // No head: it goes straight to the owner (D10).
            $id = Database::insert('work_requests', $d + ['request_no' => Sequence::next('work_request'), 'raised_by_staff_id' => $me['id'] ?? null, 'decision_staff_id' => $head,
                'escalated' => $head ? 0 : 1, 'created_by' => (int)$request->user['user_id']]);
            if ($d['task_id']) Database::insert('task_updates', ['task_id' => $d['task_id'], 'kind' => 'note', 'note' => 'Blocked by request: ' . $d['title'], 'user_id' => (int)$request->user['user_id']]);
            Audit::log($request, 'work_request_raised', 'work_requests', $id, null, $d);
            $r = self::one($id);
            return [$r, $r['request_no'] . ' sent to ' . ($r['decision_name'] ?? 'the owner'), 201];
        }, true);
    }

    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $old = Database::fetch('SELECT * FROM work_requests WHERE id = ?', [$id]);
        if (!$old) throw AppException::notFound('Work request');
        $me = StaffController::forUser((int)$request->user['user_id']);
        $manager = Permission::can($request->user, 'tasks.manage') || self::isOwner($request);
        if (!$manager && (int)$old['created_by'] !== (int)$request->user['user_id'] && (!$me || (int)$old['decision_staff_id'] !== (int)$me['id'])) throw AppException::forbidden('This request belongs to another person.');
        $row = self::one($id);
        $row['can_edit'] = $old['status'] === 'pending' && ($manager || (int)$old['created_by'] === (int)$request->user['user_id']);
        Response::success($row);
    }

    public function update(Request $request): void
    {
        $d = self::readRequest($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'work_requests.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Work request');
            if ((int)$old['created_by'] !== (int)$request->user['user_id'] && !Permission::can($request->user, 'tasks.manage') && !self::isOwner($request)) throw AppException::forbidden('Only the requester or a task manager edits this request.');
            if ($old['status'] !== 'pending') throw AppException::invalidState('Only a pending request is edited. Cancel and raise a corrected request after a decision.');
            RecordEdit::save($request, 'work_requests', $old, self::resolveLinks($d), 'work_request_updated');
            return [self::one($id), 'Request saved'];
        }, true);
    }

    /** POST /work-requests/{id}/escalate · /approve · /decline · /resolve · /cancel */
    public function step(Request $request): void
    {
        $id = (int)$request->param('id');
        $to = basename($request->path());
        $in = new Input($request->body());
        $note = $in->str($to === 'resolve' ? 'actions' : 'note', $to === 'decline' || $to === 'resolve', 2000, $to === 'resolve' ? 'What was done' : 'Note');
        $in->done();
        Idempotency::run($request, 'work_requests.' . $to, function () use ($request, $id, $to, $note) {
            $r = Database::fetch('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [$id]);
            if (!$r) throw AppException::notFound('Request');
            $me = StaffController::forUser((int)$request->user['user_id']);
            $uid = (int)$request->user['user_id'];
            $isDecider = ($me && (int)($r['decision_staff_id'] ?? 0) === (int)$me['id']) || ((int)$r['escalated'] === 1 && self::isOwner($request)) || self::isOwner($request);
            $isRaiser = ($me && (int)($r['raised_by_staff_id'] ?? 0) === (int)$me['id']) || (int)$r['created_by'] === $uid;
            $set = [];
            switch ($to) {
                case 'escalate':
                    if ($r['status'] !== 'pending' || (int)$r['escalated'] === 1) throw AppException::invalidState('This request is not with a head.');
                    if (!$isDecider && !$isRaiser) throw AppException::forbidden('The head (or who raised it) sends it on.');
                    $set = ['escalated' => 1, 'decision_staff_id' => null, 'decision_note' => $note];
                    break;
                case 'approve':
                case 'decline':
                    if ($r['status'] !== 'pending') throw AppException::invalidState('This request is ' . $r['status'] . '.');
                    if (!$isDecider) throw AppException::forbidden('Only ' . ((int)$r['escalated'] ? 'the owner' : 'the head') . ' decides this request.');
                    if ($isRaiser && !self::isOwner($request)) throw AppException::forbidden('You cannot decide your own request.');
                    $set = ['status' => $to === 'approve' ? 'approved' : 'declined', 'decision_note' => $note, 'decided_by' => $uid, 'decided_at' => date('Y-m-d H:i:s')];
                    break;
                case 'resolve':
                    if ($r['status'] !== 'approved') throw AppException::invalidState('Only an approved request is resolved.');
                    $isRaiserHead = $me && $r['raised_by_staff_id']
                        && (int)Database::value('SELECT supervisor_id FROM staff WHERE id = ?', [(int)$r['raised_by_staff_id']]) === (int)$me['id'];
                    if (!$isDecider && !$isRaiser && !$isRaiserHead && !Permission::can($request->user, 'tasks.manage')) throw AppException::forbidden();
                    $set = ['status' => 'resolved', 'actions_taken' => $note, 'resolved_at' => date('Y-m-d H:i:s')];
                    break;
                case 'cancel':
                    if (!in_array($r['status'], ['pending', 'approved'], true)) throw AppException::invalidState('This request is ' . $r['status'] . '.');
                    if (!$isRaiser && !self::isOwner($request)) throw AppException::forbidden('Who raised it cancels it.');
                    $set = ['status' => 'cancelled', 'decision_note' => $note];
                    break;
                default:
                    throw AppException::notFound('Action');
            }
            Database::update('work_requests', $set, ['id' => $id]);
            if ($r['task_id'] && in_array($set['status'] ?? '', ['resolved', 'declined', 'cancelled'], true)) {
                Database::insert('task_updates', ['task_id' => (int)$r['task_id'], 'kind' => 'note', 'note' => 'Request ' . $r['request_no'] . ' ' . $set['status'], 'user_id' => $uid]);
            }
            Audit::log($request, 'work_request_' . $to, 'work_requests', $id, ['status' => $r['status']], $set);
            return [self::one($id), ['escalate' => 'Sent to the owner', 'approve' => 'Approved', 'decline' => 'Declined', 'resolve' => 'Resolved', 'cancel' => 'Cancelled'][$to], 200];
        }, true);
    }

    public static function mine(int $staffId): array
    {
        return self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE r.raised_by_staff_id = ? AND r.status IN ('pending','approved') ORDER BY r.id DESC LIMIT 50", [$staffId]));
    }

    public static function toDecide(Request $request, int $staffId): array
    {
        $owner = self::isOwner($request);
        return self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE r.status = 'pending' AND (r.decision_staff_id = ?" . ($owner ? ' OR r.escalated = 1' : '') . ') ORDER BY r.required_by IS NULL, r.required_by, r.id LIMIT 50', [$staffId]));
    }

    public static function forTask(int $taskId): array
    {
        return self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE r.task_id = ? ORDER BY r.id', [$taskId]));
    }

    /** The owner: the role with every permission. */
    private static function isOwner(Request $request): bool
    {
        return ($request->user['role'] ?? '') === 'owner';
    }

    private static function one(int $id): array
    {
        return self::cast([Database::fetch('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE r.id = ?', [$id])])[0];
    }

    private const SELECT = 'r.*, rs.name AS raised_by_name, ds.name AS decision_name, du.name AS decided_by_name, t.task_no, t.title AS task_title, wo.wo_no AS job_card_no';
    private const FROM = 'FROM work_requests r LEFT JOIN staff rs ON rs.id = r.raised_by_staff_id LEFT JOIN staff ds ON ds.id = r.decision_staff_id
        LEFT JOIN users du ON du.user_id = r.decided_by LEFT JOIN tasks t ON t.id = r.task_id LEFT JOIN work_orders wo ON wo.id = r.work_order_id';

    private static function cast(array $rows): array
    {
        foreach ($rows as &$r) {
            $r['type_label'] = self::TYPES[$r['type']] ?? $r['type'];
            $r['with'] = in_array($r['status'], ['pending'], true) ? ((int)$r['escalated'] ? 'Owner' : ($r['decision_name'] ?? 'Owner')) : null;
        }
        unset($r);
        return Cast::rows($rows, [], ['escalated'], ['task_id', 'work_order_id', 'raised_by_staff_id', 'decision_staff_id', 'decided_by', 'created_by']);
    }
}
