<?php
declare(strict_types=1);

/**
 * TM-08 Tasks and My Work (developer brief v2 P1; WRK-01, WRK-07–10; database/028_work.sql).
 *
 * A task is a job given to one main worker, with helpers, a head who is accountable and a reviewer — the head, else
 * the worker's supervisor (D9). It moves pending → in progress → reported done → verified, or is returned for
 * correction. "Reported done" is not "verified": only the reviewer (never the worker) verifies. A task can have
 * subtasks; it is reported done only when they are finished. A deadline moved or a worker changed keeps the old and
 * new value with the reason. A task linked to an open request shows "blocked by request".
 *
 *   GET  /tasks?view=mine|team|all&status=open|reported|returned|done|all&overdue=1&department=&ref_type=&ref_id=&search=
 *   GET  /tasks/{id}     POST /tasks     PUT /tasks/{id}
 *   POST /tasks/{id}/start · /report { note? } · /verify { note? } · /return { reason } · /cancel { reason } · /notes { note, file_id? }
 *   GET  /my-work        the day's checklists first, then my tasks, what I check, my requests (WRK-01)
 *   GET  /tasks/board    a head's team: each person's load, waiting for checking, blocked, overdue (WRK-07)
 */
class TaskController
{
    private const SORT = ['task' => 't.task_no', 'created' => 't.created_at', 'due' => '(t.due_date IS NULL) ASC, t.due_date', 'priority' => 't.priority', 'status' => 't.status', 'worker' => 'w.name'];
    public const OPEN = ['pending', 'in_progress', 'returned'];
    private const BLOCKED = "EXISTS (SELECT 1 FROM work_requests wr WHERE wr.task_id = t.id AND wr.status IN ('pending','approved'))";

    public function index(Request $request): void
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        $params = [];
        $where = ' WHERE 1 = 1';
        $view = (string)$request->query('view', 'mine');
        $manage = Permission::can($request->user, 'tasks.manage');
        $where .= self::viewSql($view, $me, $manage, $params);
        $status = (string)$request->query('status', 'open');
        $map = ['open' => "t.status IN ('pending','in_progress','returned')", 'reported' => "t.status = 'reported_done'", 'returned' => "t.status = 'returned'",
                'done' => "t.status = 'verified'", 'cancelled' => "t.status = 'cancelled'"];
        if (isset($map[$status])) $where .= ' AND ' . $map[$status];
        if ((string)$request->query('overdue', '') === '1') $where .= " AND t.due_date < CURDATE() AND t.status IN ('pending','in_progress','returned','reported_done')";
        if ((string)$request->query('blocked', '') === '1') $where .= ' AND ' . self::BLOCKED;
        if ($d = (string)$request->query('department', '')) { $where .= ' AND t.department = ?'; $params[] = $d; }
        if ($rt = (string)$request->query('ref_type', '')) { $where .= ' AND t.ref_type = ? AND t.ref_id = ?'; array_push($params, $rt, (int)$request->query('ref_id', 0)); }
        if ($p = (int)$request->query('parent_id', 0)) { $where .= ' AND t.parent_task_id = ?'; $params[] = $p; }
        elseif ((string)$request->query('subtasks', '') !== '1' && $view !== 'mine') $where .= ' AND t.parent_task_id IS NULL';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (t.task_no LIKE ? OR t.title LIKE ? OR w.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request, self::SELECT, self::FROM . $where, $params, self::SORT, 'due', 'asc');
        $cp = [];
        $cw = ' WHERE 1 = 1' . self::viewSql($view, $me, $manage, $cp);
        $c = Database::fetch("SELECT COALESCE(SUM(t.status IN ('pending','in_progress','returned')),0) AS o, COALESCE(SUM(t.status = 'reported_done'),0) AS r,
                COALESCE(SUM(t.status = 'returned'),0) AS rt, COALESCE(SUM(t.status = 'verified'),0) AS d,
                COALESCE(SUM(t.due_date < CURDATE() AND t.status IN ('pending','in_progress','returned','reported_done')),0) AS late
              " . self::FROM . $cw, $cp);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => ['open' => (int)$c['o'], 'reported' => (int)$c['r'], 'returned' => (int)$c['rt'], 'done' => (int)$c['d'], 'overdue' => (int)$c['late']]]]);
    }

    public function show(Request $request): void
    {
        $t = self::load((int)$request->param('id'));
        self::assertCanSee($request, $t);
        Response::success($t);
    }

    public function store(Request $request): void
    {
        $d = $this->read($request->body(), null);
        Idempotency::run($request, 'tasks.create', function () use ($request, $d) {
            $me = StaffController::forUser((int)$request->user['user_id']);
            $parent = $d['parent_task_id'] ? Database::fetch('SELECT * FROM tasks WHERE id = ?', [$d['parent_task_id']]) : null;
            if ($d['parent_task_id'] && !$parent) throw AppException::validation(['parent_task_id' => 'Parent task not found']);
            // A subtask can be made by the parent's worker or head; a task by someone who manages tasks or heads the worker.
            $worker = self::staff($d['worker_staff_id']);
            $isHead = $me && ((int)($worker['supervisor_id'] ?? 0) === (int)$me['id'] || ($d['head_staff_id'] ?? 0) === (int)$me['id']);
            $onParent = $parent && $me && in_array((int)$me['id'], [(int)$parent['worker_staff_id'], (int)($parent['head_staff_id'] ?? 0)], true);
            if (!Permission::can($request->user, 'tasks.manage') && !$isHead && !$onParent) throw AppException::forbidden('Only a head (or someone who manages tasks) gives a task.');
            $helpers = $d['helper_ids'];
            unset($d['helper_ids']);
            $d['head_staff_id'] ??= $parent['head_staff_id'] ?? ($worker['supervisor_id'] !== null ? (int)$worker['supervisor_id'] : ($me['id'] ?? null));
            $d['reviewer_staff_id'] ??= $d['head_staff_id'] ?? ($worker['supervisor_id'] !== null ? (int)$worker['supervisor_id'] : null);
            $d['department'] ??= $worker['department'];
            if ($d['reviewer_staff_id'] === $d['worker_staff_id'] && !(Approvals::ownerSelfApproves($request->user) && (int)($worker['user_id'] ?? 0) === (int)$request->user['user_id'])) {
                throw AppException::validation(['reviewer_staff_id' => 'The worker cannot check their own task — choose another reviewer']);
            }
            $d['task_no'] = Sequence::next('task');
            $d['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('tasks', $d);
            self::setHelpers($id, $helpers, $d['worker_staff_id']);
            self::log($request, $id, 'status', 'Given to ' . $worker['name'], null, 'pending');
            Audit::log($request, 'task_created', 'tasks', $id, null, ['task_no' => $d['task_no'], 'worker' => $d['worker_staff_id']]);
            return [self::load($id), $d['task_no'] . ' given to ' . $worker['name'], 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $body = $request->body();
        $in = new Input($body);
        $reason = $in->str('reason', false, 255, 'Reason');
        $loaded = EditVersion::from($body);
        unset($body['reason']);
        $d = $this->read($body, $id);
        $t = Database::transaction(function () use ($request, $id, $d, $reason, $loaded) {
            $old = Database::fetch('SELECT * FROM tasks WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Task');
            self::assertManager($request, $old);
            if (in_array($old['status'], ['verified', 'cancelled'], true)) throw AppException::invalidState('This task is ' . $old['status'] . '.');
            EditVersion::assert($old, $loaded, 'Task ' . $old['task_no']);
            // A moved deadline and a new worker keep the old and new value, with the reason (WRK-10).
            if ((string)$old['due_date'] !== (string)$d['due_date'] && $old['due_date'] !== null) {
                if (!$reason) throw AppException::validation(['reason' => 'Say why the deadline moves']);
                self::log($request, $id, 'deadline', $reason, $old['due_date'], $d['due_date']);
            }
            if ((int)$old['worker_staff_id'] !== (int)$d['worker_staff_id']) {
                if (!$reason) throw AppException::validation(['reason' => 'Say why the task goes to someone else']);
                self::log($request, $id, 'reassign', $reason, self::staff((int)$old['worker_staff_id'])['name'], self::staff((int)$d['worker_staff_id'])['name']);
            }
            $helpers = $d['helper_ids'];
            unset($d['helper_ids'], $d['parent_task_id']);
            $d['reviewer_staff_id'] ??= $old['reviewer_staff_id'] !== null ? (int)$old['reviewer_staff_id'] : null;
            $d['head_staff_id'] ??= $old['head_staff_id'] !== null ? (int)$old['head_staff_id'] : null;
            $d['department'] ??= $old['department'];
            $worker = self::staff((int)$d['worker_staff_id']);
            if ($d['reviewer_staff_id'] === $d['worker_staff_id'] && !(Approvals::ownerSelfApproves($request->user) && (int)($worker['user_id'] ?? 0) === (int)$request->user['user_id'])) {
                throw AppException::validation(['reviewer_staff_id' => 'The worker cannot check their own task']);
            }
            EditVersion::update('tasks', $d, $id, (int)$old['version'], 'Task ' . $old['task_no']);
            if ($helpers !== null) {
                $before = array_map('intval', Database::fetchColumn('SELECT staff_id FROM task_members WHERE task_id = ? ORDER BY staff_id', [$id]));
                self::setHelpers($id, $helpers, (int)$d['worker_staff_id']);
                $after = array_map('intval', Database::fetchColumn('SELECT staff_id FROM task_members WHERE task_id = ? ORDER BY staff_id', [$id]));
                if ($before !== $after) self::log($request, $id, 'helpers', null, implode(',', $before), implode(',', $after));
            }
            return self::load($id);
        });
        Response::success($t, 'Task saved');
    }

    /** POST /tasks/{id}/start · /report · /verify · /return · /cancel */
    public function step(Request $request): void
    {
        $id = (int)$request->param('id');
        $to = basename($request->path());
        $in = new Input($request->body());
        $note = $in->str($to === 'return' || $to === 'cancel' ? 'reason' : 'note', in_array($to, ['return', 'cancel'], true), 255, $to === 'return' ? 'What to correct' : 'Note');
        $in->done();
        Idempotency::run($request, 'tasks.' . $to, function () use ($request, $id, $to, $note) {
            $t = Database::fetch('SELECT * FROM tasks WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Task');
            $me = StaffController::forUser((int)$request->user['user_id']);
            $mine = $me && ((int)$t['worker_staff_id'] === (int)$me['id'] || Database::value('SELECT 1 FROM task_members WHERE task_id = ? AND staff_id = ?', [$id, (int)$me['id']]));
            $set = [];
            $msg = '';
            switch ($to) {
                case 'start':
                    if (!$mine) throw AppException::forbidden('Only the worker or a helper starts the task.');
                    if (!in_array($t['status'], ['pending', 'returned'], true)) throw AppException::invalidState('This task is ' . str_replace('_', ' ', $t['status']) . '.');
                    $set = ['status' => 'in_progress'];
                    $msg = 'Started';
                    break;
                case 'report':
                    if (!$me || (int)$t['worker_staff_id'] !== (int)$me['id']) throw AppException::forbidden('The main worker reports the task done.');
                    if (!in_array($t['status'], ['pending', 'in_progress', 'returned'], true)) throw AppException::invalidState('This task is ' . str_replace('_', ' ', $t['status']) . '.');
                    $open = (int)Database::value("SELECT COUNT(*) FROM tasks WHERE parent_task_id = ? AND status NOT IN ('verified','cancelled')", [$id]);
                    if ($open) throw AppException::businessRule("$open subtask" . ($open === 1 ? ' is' : 's are') . ' not finished yet.');
                    if (Database::value("SELECT 1 FROM work_requests WHERE task_id = ? AND status IN ('pending','approved')", [$id])) throw AppException::businessRule('A request on this task is still open.');
                    $set = ['status' => 'reported_done', 'reported_at' => date('Y-m-d H:i:s')];
                    $msg = 'Reported done — waiting to be checked';
                    break;
                case 'verify':
                case 'return':
                    self::assertReviewer($request, $t, $me);
                    if ($t['status'] !== 'reported_done') throw AppException::invalidState('Only a task reported done is checked.');
                    $set = $to === 'verify' ? ['status' => 'verified', 'verified_at' => date('Y-m-d H:i:s'), 'verified_by' => (int)$request->user['user_id'], 'return_reason' => null]
                                            : ['status' => 'returned', 'return_reason' => $note, 'returned_count' => (int)$t['returned_count'] + 1, 'reported_at' => null];
                    $msg = $to === 'verify' ? 'Verified' : 'Returned for correction';
                    break;
                case 'cancel':
                    self::assertManager($request, $t);
                    if (in_array($t['status'], ['verified', 'cancelled'], true)) throw AppException::invalidState('This task is ' . $t['status'] . '.');
                    $set = ['status' => 'cancelled'];
                    $msg = 'Cancelled';
                    break;
                default:
                    throw AppException::notFound('Action');
            }
            Database::update('tasks', $set + ['version' => (int)$t['version'] + 1], ['id' => $id]);
            self::log($request, $id, 'status', $note, $t['status'], $set['status']);
            if ($to === 'verify' && ($t['recurrence'] ?? 'none') !== 'none') {
                self::spawnNextFromTask($t, (int)$request->user['user_id']);
            }
            $auditNew = ['status' => $set['status'], 'note' => $note];
            if (in_array($to, ['verify', 'return'], true) && $me && (int)$t['worker_staff_id'] === (int)$me['id'] && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'task_' . $to, 'tasks', $id, ['status' => $t['status']], $auditNew);
            return [self::load($id), $msg, 200];
        }, true);
    }

    public function note(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 500, 'Note');
        $file = $in->int('file_id', false, 1);
        $in->done();
        if ($note === null && $file === null) {
            throw AppException::validation(['note' => 'Enter a note or attach an evidence photo']);
        }
        $t = self::load($id);
        self::assertCanSee($request, $t);
        if ($file !== null) {
            $f = Database::fetch('SELECT id, entity_type, entity_id FROM files WHERE id = ? AND deleted_at IS NULL', [$file]);
            if (!$f || ($f['entity_type'] === 'task' && (int)$f['entity_id'] !== $id)) {
                throw AppException::validation(['file_id' => 'Evidence file not found']);
            }
        }
        Database::insert('task_updates', ['task_id' => $id, 'kind' => $file ? 'evidence' : 'note', 'note' => $note, 'file_id' => $file, 'user_id' => (int)$request->user['user_id']]);
        Response::success(self::load($id), 'Added', 201);
    }

    /** GET /my-work — the day's checklists first, then my tasks (WRK-01). */
    public function myWork(Request $request): void
    {
        if ((string)$request->query('no_ensure', '') !== '1') {
            ChecklistController::ensureRuns();
        }
        $me = StaffController::forUser((int)$request->user['user_id']);
        if (!$me) {
            $isOwnerOrMgr = ($request->user['role'] ?? '') === 'owner' || Permission::can($request->user, 'tasks.manage');
            $toDecide = $isOwnerOrMgr ? WorkRequestController::toDecide($request, 0) : [];
            $toCheck = $isOwnerOrMgr
                ? self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE t.status = 'reported_done' ORDER BY t.reported_at LIMIT 100"))
                : [];
            Response::success(['me' => null, 'checklists' => [], 'tasks' => [], 'to_check' => $toCheck, 'requests' => [], 'to_decide' => $toDecide]);
            return;
        }
        $sid = (int)$me['id'];
        $checklists = Cast::rows(Database::fetchAll(
            "SELECT r.id, r.run_date, r.status, t.name AS template_name, (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id) AS total_count,
                    (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id AND i.done = 1) AS done_count,
                    (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id AND i.carried_from_item_id IS NOT NULL) AS carried_count
               FROM checklist_runs r JOIN checklist_templates t ON t.id = r.template_id WHERE r.staff_id = ? AND r.run_date = CURDATE() ORDER BY t.name", [$sid]), [], [], ['total_count', 'done_count', 'carried_count']);
        $tasks = self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE (t.worker_staff_id = ? OR EXISTS (SELECT 1 FROM task_members m WHERE m.task_id = t.id AND m.staff_id = ?))
              AND t.status IN ('pending','in_progress','returned','reported_done') ORDER BY t.status = 'reported_done', t.due_date IS NULL, t.due_date, FIELD(t.priority, 'urgent','high','normal','low') LIMIT 200", [$sid, $sid]));
        $isOwner = Approvals::ownerSelfApproves($request->user);
        $toCheckSql = $isOwner
            ? 'SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE t.status = 'reported_done' AND (t.worker_staff_id = ? OR t.reviewer_staff_id = ? OR (t.reviewer_staff_id IS NULL AND t.head_staff_id = ?)) ORDER BY t.reported_at LIMIT 100"
            : 'SELECT ' . self::SELECT . ' ' . self::FROM . " WHERE t.status = 'reported_done' AND t.worker_staff_id <> ? AND (t.reviewer_staff_id = ? OR (t.reviewer_staff_id IS NULL AND t.head_staff_id = ?)) ORDER BY t.reported_at LIMIT 100";
        $toCheck = self::cast(Database::fetchAll($toCheckSql, [$sid, $sid, $sid]));
        Response::success(['me' => ['id' => $sid, 'name' => $me['name'], 'department' => $me['department']], 'checklists' => $checklists, 'tasks' => $tasks, 'to_check' => $toCheck,
            'requests' => WorkRequestController::mine($sid), 'to_decide' => WorkRequestController::toDecide($request, $sid)]);
    }

    /** GET /tasks/board?department= — a head's team (WRK-07): each person's load, waiting for checking, blocked and overdue. */
    public function board(Request $request): void
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        $manage = Permission::can($request->user, 'tasks.manage');
        $params = [];
        $where = " WHERE t.status IN ('pending','in_progress','returned','reported_done')" . self::viewSql($manage ? 'all' : 'team', $me, $manage, $params);
        if ($d = (string)$request->query('department', '')) { $where .= ' AND t.department = ?'; $params[] = $d; }
        $people = Cast::rows(Database::fetchAll(
            "SELECT w.id AS staff_id, w.name, w.department, COUNT(*) AS open_tasks, SUM(t.status = 'in_progress') AS in_progress, SUM(t.status = 'reported_done') AS to_check,
                    SUM(t.status = 'returned') AS returned, SUM(t.due_date < CURDATE()) AS overdue, SUM(" . self::BLOCKED . ") AS blocked,
                    (SELECT COUNT(*) FROM task_members m JOIN tasks t2 ON t2.id = m.task_id WHERE m.staff_id = w.id AND t2.status IN ('pending','in_progress','returned')) AS helping
               " . self::FROM . $where . ' GROUP BY w.id, w.name, w.department ORDER BY overdue DESC, open_tasks DESC', $params),
            [], [], ['staff_id', 'open_tasks', 'in_progress', 'to_check', 'returned', 'overdue', 'blocked', 'helping']);
        $list = fn(string $extra) => self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . $where . $extra . ' ORDER BY t.due_date LIMIT 100', $params));
        Response::success(['people' => $people, 'to_check' => $list(" AND t.status = 'reported_done'"), 'blocked' => $list(' AND ' . self::BLOCKED), 'overdue' => $list(' AND t.due_date < CURDATE()')]);
    }

    // ── Internals ───────────────────────────────────────────────────────────────────────────────

    private static function viewSql(string $view, ?array $me, bool $manage, array &$params): string
    {
        $sid = $me ? (int)$me['id'] : 0;
        if ($view === 'all' && $manage) return '';
        if ($view === 'team') {
            array_push($params, $sid, $sid, $sid);
            return ' AND (t.head_staff_id = ? OR t.reviewer_staff_id = ? OR w.supervisor_id = ?)';
        }
        array_push($params, $sid, $sid);
        return ' AND (t.worker_staff_id = ? OR EXISTS (SELECT 1 FROM task_members m WHERE m.task_id = t.id AND m.staff_id = ?))';
    }

    private function read(array $body, ?int $id): array
    {
        $in = new Input($body);
        $d = [
            'title' => $in->str('title', true, 190, 'Task'),
            'expected_result' => $in->str('expected_result', false, 2000, 'Expected result'),
            'department' => $in->enum('department', ['sales', 'operations', 'production', 'marketing', 'design', 'accounts', 'other'], false, null, 'Department'),
            'head_staff_id' => $in->int('head_staff_id', false, 1),
            'worker_staff_id' => $in->int('worker_staff_id', true, 1, PHP_INT_MAX, 'Main worker'),
            'reviewer_staff_id' => $in->int('reviewer_staff_id', false, 1),
            'priority' => $in->enum('priority', ['low', 'normal', 'high', 'urgent'], false, 'normal'),
            'start_date' => $in->date('start_date', false, 'Start'),
            'due_date' => $in->date('due_date', false, 'Due'),
            'parent_task_id' => $id ? null : $in->int('parent_task_id', false, 1),
            'ref_type' => $in->enum('ref_type', ['school', 'lead', 'order', 'job_card', 'sample_kit', 'campaign', 'meeting'], false, null, 'Linked to'),
            'ref_id' => $in->int('ref_id', false, 1),
            'recurrence' => $in->enum('recurrence', ['none', 'daily', 'weekly', 'monthly'], false, 'none', 'Recurrence'),
            'next_run_date' => $in->date('next_run_date', false, 'Next run date'),
            'helper_ids' => $in->has('helper_ids') ? $in->ids('helper_ids', false, 30, 'helper') : null,
        ];
        $in->raw('version');
        $in->done();
        if ($d['recurrence'] !== 'none' && $d['next_run_date'] === null) {
            $d['next_run_date'] = self::nextDate($d['due_date'] ?? date('Y-m-d'), (string)$d['recurrence']);
        } elseif ($d['recurrence'] === 'none') {
            $d['next_run_date'] = null;
        }
        if ($d['start_date'] && $d['due_date'] && $d['due_date'] < $d['start_date']) throw AppException::validation(['due_date' => 'Due before it starts']);
        if ($d['ref_type'] && !$d['ref_id']) throw AppException::validation(['ref_id' => 'Choose what it is linked to']);
        foreach (['head_staff_id', 'worker_staff_id', 'reviewer_staff_id'] as $k) if ($d[$k]) self::staff($d[$k]);
        if ($id === null && $d['helper_ids'] === null) $d['helper_ids'] = [];
        return $d;
    }

    private static function setHelpers(int $id, ?array $ids, int $worker): void
    {
        if ($ids === null) return;
        Database::execute('DELETE FROM task_members WHERE task_id = ?', [$id]);
        foreach (array_unique($ids) as $sid) {
            if ($sid === $worker) continue;
            self::staff($sid);
            Database::insert('task_members', ['task_id' => $id, 'staff_id' => $sid]);
        }
    }

    private static function staff(int $id): array
    {
        $s = Database::fetch('SELECT id, name, department, supervisor_id, user_id FROM staff WHERE id = ? AND is_active = 1', [$id]);
        if (!$s) throw AppException::validation(['worker_staff_id' => 'Staff member not found']);
        return $s;
    }

    private static function log(Request $request, int $id, string $kind, ?string $note, ?string $old, ?string $new): void
    {
        Database::insert('task_updates', ['task_id' => $id, 'kind' => $kind, 'note' => $note, 'old_value' => $old, 'new_value' => $new, 'user_id' => (int)$request->user['user_id']]);
    }

    /** The head, someone who manages tasks, or the worker's supervisor may change or cancel a task. */
    private static function assertManager(Request $request, array $t): void
    {
        if (Permission::can($request->user, 'tasks.manage')) return;
        $me = StaffController::forUser((int)$request->user['user_id']);
        $sup = (int)(Database::value('SELECT supervisor_id FROM staff WHERE id = ?', [(int)$t['worker_staff_id']]) ?? 0);
        if ($me && ((int)($t['head_staff_id'] ?? 0) === (int)$me['id'] || $sup === (int)$me['id'])) return;
        throw AppException::forbidden('Only the head changes this task.');
    }

    /** The reviewer (else the head), a task manager, or the owner — never a non-owner worker (D9). */
    private static function assertReviewer(Request $request, array $t, ?array $me): void
    {
        $isSelf = $me && (int)$t['worker_staff_id'] === (int)$me['id'];
        if ($isSelf && !Approvals::ownerSelfApproves($request->user)) throw AppException::forbidden('You cannot check your own task.');
        if (Approvals::ownerSelfApproves($request->user)) return;
        if (Permission::can($request->user, 'tasks.manage')) return;
        $who = (int)($t['reviewer_staff_id'] ?? $t['head_staff_id'] ?? 0);
        if (!$me || $who !== (int)$me['id']) throw AppException::forbidden('Only the reviewer checks this task.');
    }

    private static function assertCanSee(Request $request, array $t): void
    {
        if (Permission::can($request->user, 'tasks.manage')) return;
        $me = StaffController::forUser((int)$request->user['user_id']);
        if (!$me) throw AppException::forbidden();
        $sid = (int)$me['id'];
        if (in_array($sid, [(int)$t['worker_staff_id'], (int)($t['head_staff_id'] ?? 0), (int)($t['reviewer_staff_id'] ?? 0), (int)($t['worker_supervisor_id'] ?? 0)], true)) return;
        if (in_array($sid, array_column($t['helpers'], 'staff_id'), true)) return;
        throw AppException::forbidden();
    }

    public static function load(int $id): array
    {
        $t = Database::fetch('SELECT ' . self::SELECT . ', w.supervisor_id AS worker_supervisor_id ' . self::FROM . ' WHERE t.id = ?', [$id]);
        if (!$t) throw AppException::notFound('Task');
        $t = self::cast([$t])[0];
        $t['worker_supervisor_id'] = $t['worker_supervisor_id'] !== null ? (int)$t['worker_supervisor_id'] : null;
        $t['helpers'] = Cast::rows(Database::fetchAll('SELECT m.staff_id, s.name FROM task_members m JOIN staff s ON s.id = m.staff_id WHERE m.task_id = ? ORDER BY s.name', [$id]), [], [], ['staff_id']);
        $t['subtasks'] = self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE t.parent_task_id = ? ORDER BY t.id', [$id]));
        $t['updates'] = Cast::rows(Database::fetchAll('SELECT u.*, us.name AS user_name FROM task_updates u LEFT JOIN users us ON us.user_id = u.user_id WHERE u.task_id = ? ORDER BY u.id DESC', [$id]), [], [], ['file_id', 'user_id']);
        $t['requests'] = WorkRequestController::forTask($id);
        $t['parent'] = $t['parent_task_id'] ? Database::fetch('SELECT id, task_no, title, status FROM tasks WHERE id = ?', [(int)$t['parent_task_id']]) : null;
        $t['ref_label'] = self::resolveRefLabel($t['ref_type'] ?? null, $t['ref_id'] !== null ? (int)$t['ref_id'] : null);
        return $t;
    }

    /** Spawn due recurring tasks (safe for nightly cron). */
    public static function spawnRecurring(): int
    {
        $rows = Database::fetchAll(
            "SELECT * FROM tasks WHERE recurrence <> 'none' AND status = 'verified' AND next_run_date IS NOT NULL AND next_run_date <= CURDATE() LIMIT 100"
        );
        $made = 0;
        foreach ($rows as $t) {
            if (self::spawnNextFromTask($t, $t['created_by'] !== null ? (int)$t['created_by'] : null)) $made++;
        }
        return $made;
    }

    private static function nextDate(string $baseDate, string $recurrence): ?string
    {
        $ts = strtotime($baseDate);
        if ($ts === false) return null;
        return match ($recurrence) {
            'daily'   => date('Y-m-d', strtotime('+1 day', $ts)),
            'weekly'  => date('Y-m-d', strtotime('+7 days', $ts)),
            'monthly' => date('Y-m-d', strtotime('+1 month', $ts)),
            default   => null,
        };
    }

    private static function spawnNextFromTask(array $t, ?int $uid): ?int
    {
        $rec = (string)($t['recurrence'] ?? 'none');
        if ($rec === 'none') return null;
        $due = $t['next_run_date'] ?: self::nextDate((string)($t['due_date'] ?: date('Y-m-d')), $rec);
        if (!$due) return null;
        $nextAfter = self::nextDate($due, $rec);
        $newId = Database::insert('tasks', [
            'task_no'           => Sequence::next('task'),
            'title'             => $t['title'],
            'expected_result'   => $t['expected_result'],
            'department'        => $t['department'],
            'head_staff_id'     => $t['head_staff_id'],
            'worker_staff_id'   => (int)$t['worker_staff_id'],
            'reviewer_staff_id' => $t['reviewer_staff_id'],
            'priority'          => $t['priority'],
            'start_date'        => date('Y-m-d'),
            'due_date'          => $due,
            'ref_type'          => $t['ref_type'],
            'ref_id'            => $t['ref_id'],
            'recurrence'        => $rec,
            'next_run_date'     => $nextAfter,
            'created_by'        => $uid,
        ]);
        $helpers = Database::fetchColumn('SELECT staff_id FROM task_members WHERE task_id = ?', [(int)$t['id']]);
        foreach ($helpers as $hid) {
            Database::insert('task_members', ['task_id' => $newId, 'staff_id' => (int)$hid]);
        }
        Database::insert('task_updates', ['task_id' => $newId, 'kind' => 'status', 'note' => 'Recurring task from ' . $t['task_no'], 'new_value' => 'pending', 'user_id' => $uid]);
        Database::execute('UPDATE tasks SET next_run_date = NULL WHERE id = ?', [(int)$t['id']]);
        return $newId;
    }

    private static function resolveRefLabel(?string $refType, ?int $refId): ?string
    {
        if (!$refType || !$refId) return null;
        return match ($refType) {
            'school'     => Database::value('SELECT name FROM schools WHERE id = ?', [$refId]),
            'lead'       => Database::value("SELECT CONCAT(lead_no, ' · ', name) FROM leads WHERE id = ?", [$refId]),
            'order'      => Database::value('SELECT so_no FROM sales_orders WHERE id = ?', [$refId]),
            'job_card'   => Database::value('SELECT wo_no FROM work_orders WHERE id = ?', [$refId]),
            'sample_kit' => Database::value("SELECT CONCAT(kit_no, ' · ', name) FROM sample_kits WHERE id = ?", [$refId]),
            'campaign'   => Database::value("SELECT CONCAT(campaign_no, ' · ', name) FROM campaigns WHERE id = ?", [$refId]),
            'meeting'    => Database::value("SELECT CONCAT(meeting_no, ' · ', title) FROM meetings WHERE id = ?", [$refId]),
            default      => null,
        };
    }

    private const SELECT = "t.*, w.name AS worker_name, h.name AS head_name, rv.name AS reviewer_name, vu.name AS verified_by_name,
        (SELECT COUNT(*) FROM tasks c WHERE c.parent_task_id = t.id) AS subtask_count,
        (SELECT COUNT(*) FROM tasks c WHERE c.parent_task_id = t.id AND c.status IN ('verified','cancelled')) AS subtasks_done,
        (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ') FROM task_members m JOIN staff s ON s.id = m.staff_id WHERE m.task_id = t.id) AS helper_names,
        " . self::BLOCKED . " AS blocked, (t.due_date < CURDATE() AND t.status IN ('pending','in_progress','returned','reported_done')) AS overdue";

    private const FROM = 'FROM tasks t JOIN staff w ON w.id = t.worker_staff_id LEFT JOIN staff h ON h.id = t.head_staff_id LEFT JOIN staff rv ON rv.id = t.reviewer_staff_id
        LEFT JOIN users vu ON vu.user_id = t.verified_by';

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, [], ['blocked', 'overdue'], ['head_staff_id', 'worker_staff_id', 'reviewer_staff_id', 'parent_task_id', 'ref_id', 'verified_by', 'returned_count',
            'created_by', 'version', 'subtask_count', 'subtasks_done']);
    }
}
