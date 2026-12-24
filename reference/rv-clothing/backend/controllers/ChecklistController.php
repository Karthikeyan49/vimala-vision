<?php
declare(strict_types=1);

/**
 * TM-01 Daily checklists — mopping, cleaning the mirrors, opening cash: tasks assigned to
 * named staff, ticked on the phone, and VERIFIED by a supervisor in the system.
 *
 * The flow, in the shop's words:
 *   template   "Opening — Karur Shop": the tasks, who does them, which days.
 *   run        one person's list for one day. Made the first time anyone opens today's list
 *              (GET /checklists/today) and never twice (unique template + person + day).
 *   pending    → the person ticks every task and presses Done → done
 *   done       → a supervisor verifies it (verified) or sends it back with a note (pending again)
 *   missed     a run still pending when its day is over.
 *
 * Checks:
 *   • only the assigned person ticks their own run (StaffController::forUser)
 *   • the verifier is never the person who did the work, and is that person's supervisor
 *     (staff.supervisor_id) unless they hold checklists.manage
 *   • editing a template later never rewrites a past day: a run keeps its own copy of the tasks
 */
class ChecklistController
{
    private const KINDS = ['opening', 'closing', 'daily', 'weekly'];
    private const BACKFILL_DAYS = 14;
    private const RUN_SORT = ['date' => 'r.run_date', 'staff' => 's.name', 'template' => 't.name', 'status' => 'r.status', 'done' => '(r.done_at IS NULL) ASC, r.done_at', 'verified' => '(r.verified_at IS NULL) ASC, r.verified_at'];

    // ── Runs ──────────────────────────────────────────────────────────────────

    /**
     * GET /checklists/today?date=
     * mine      the signed-in person's own lists for the day, with their tasks (the phone's Tasks tab)
     * board     everyone's lists the viewer may see (manager: all; verifier: their own people)
     * to_verify done lists waiting for this viewer to verify, of any day
     */
    public function today(Request $request): void
    {
        if ((string)$request->query('no_ensure', '') !== '1') {
            self::ensureRuns();
        }
        $today = date('Y-m-d');
        $in = new Input(['date' => $request->query('date')]);
        $date = $in->date('date', false) ?? $today;
        $in->done();
        $me = StaffController::forUser((int)$request->user['user_id']);
        $all = Permission::can($request->user, 'checklists.manage');
        $verifier = Permission::can($request->user, 'checklists.verify');

        $mine = $me ? self::attachItems(self::listRuns('r.run_date = ? AND r.staff_id = ?', [$date, $me['id']])) : [];

        $board = [];
        $toVerify = [];
        if ($all || $verifier) {
            [$scope, $sp] = self::scope($request->user, $all, $me);
            $board = self::listRuns('r.run_date = ?' . $scope, [$date, ...$sp]);
            $own = ($me && !Approvals::ownerSelfApproves($request->user)) ? ' AND r.staff_id <> ' . (int)$me['id'] : '';
            $toVerify = self::listRuns("r.status = 'done'" . $scope . $own, $sp, 100);
        }
        $counts = array_fill_keys(['pending', 'in_progress', 'done', 'verified', 'returned', 'missed'], 0);
        foreach ($board as $r) $counts[$r['status']]++;

        Response::success([
            'date' => $date,
            'is_today' => $date === $today,
            'me' => $me ? self::person($me) : null,
            'mine' => $mine,
            'board' => $board,
            'to_verify' => $toVerify,
            'summary' => ['counts' => $counts + ['total' => count($board)], 'to_verify' => count($toVerify)],
        ]);
    }

    // GET /checklists/runs/{id} — one list with its tasks.
    public function run(Request $request): void
    {
        $run = self::loadRun((int)$request->param('id'));
        self::assertCanSee($request, $run);
        Response::success($run);
    }

    /**
     * POST /checklists/runs/{id}/tick { item_id, done, note?, done_by_staff_id?, helper_ids? } — the assigned person ticks (or un-ticks)
     * one task. Who actually did it is kept apart from who ticked it, with any helpers (brief v2 P2, WRK-05). The first tick puts
     * the list in progress.
     */
    public function tick(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $itemId = $in->int('item_id', true, 1, PHP_INT_MAX, 'Task');
        $done = $in->bool('done', true);
        $note = $in->str('note', false, 255, 'Note');
        $doer = $in->int('done_by_staff_id', false, 1);
        $helpers = $in->ids('helper_ids', false, 10, 'helper');
        $fileId = $in->int('file_id', false, 1, PHP_INT_MAX, 'Photo');
        $in->done();
        $run = Database::transaction(function () use ($request, $id, $itemId, $done, $note, $doer, $helpers, $fileId) {
            $row = self::lockOwnRun($request, $id);
            self::assertOpen($row);
            $item = Database::fetch('SELECT id, done, needs_photo, file_id FROM checklist_run_items WHERE id = ? AND run_id = ? FOR UPDATE', [$itemId, $id]);
            if (!$item) throw AppException::notFound('Task');
            if ($fileId !== null) {
                $f = Database::fetch('SELECT id, entity_type, entity_id FROM files WHERE id = ? AND deleted_at IS NULL', [$fileId]);
                if (!$f || ($f['entity_type'] === 'checklist_run' && (int)$f['entity_id'] !== $id)) {
                    throw AppException::validation(['file_id' => 'Uploaded photo was not found for this checklist run']);
                }
            }
            $effectiveFileId = $fileId ?? ($item['file_id'] !== null ? (int)$item['file_id'] : null);
            if ($done && (int)$item['needs_photo'] === 1 && $effectiveFileId === null) {
                throw AppException::validation(['file_id' => 'This task requires a photo before marking it done']);
            }
            foreach (array_merge($doer ? [$doer] : [], $helpers) as $sid) if (!Database::value('SELECT 1 FROM staff WHERE id = ?', [$sid])) throw AppException::validation(['done_by_staff_id' => 'Staff member not found']);
            Database::execute('UPDATE checklist_run_items SET done = ?, done_at = ?, note = COALESCE(?, note), file_id = COALESCE(?, file_id), done_by_staff_id = ?, entered_by = ?, helper_staff_ids = ? WHERE id = ?',
                [$done ? 1 : 0, $done ? date('Y-m-d H:i:s') : null, $note, $fileId, $done ? ($doer ?? (int)$row['staff_id']) : null, $done ? (int)$request->user['user_id'] : null,
                 $done && $helpers ? implode(',', $helpers) : null, $itemId]);
            if ($done && in_array($row['status'], ['pending', 'returned'], true)) Database::execute("UPDATE checklist_runs SET status = 'in_progress' WHERE id = ?", [$id]);
            return self::loadRun($id);
        });
        Response::success($run, $done ? 'Ticked' : 'Un-ticked');
    }

    // POST /checklists/runs/{id}/done — every task ticked → the list goes to the supervisor.
    public function markDone(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'checklists.done', function () use ($request, $id) {
            $row = self::lockOwnRun($request, $id);
            self::assertOpen($row);
            $left = (int)Database::value('SELECT COUNT(*) FROM checklist_run_items WHERE run_id = ? AND done = 0', [$id]);
            if ($left > 0) throw AppException::businessRule($left === 1 ? 'One task is still not ticked.' : "$left tasks are still not ticked.");
            $missingPhoto = (int)Database::value('SELECT COUNT(*) FROM checklist_run_items WHERE run_id = ? AND needs_photo = 1 AND file_id IS NULL', [$id]);
            if ($missingPhoto > 0) {
                throw AppException::businessRule($missingPhoto === 1 ? 'One task still needs a photo proof before marking done.' : "$missingPhoto tasks still need photo proof before marking done.");
            }
            Database::execute("UPDATE checklist_runs SET status = 'done', done_at = ?, verified_by = NULL, verified_at = NULL WHERE id = ?", [date('Y-m-d H:i:s'), $id]);
            Audit::log($request, 'checklist_done', 'checklist_runs', $id, ['status' => $row['status']], ['status' => 'done']);
            return [self::loadRun($id), 'Marked done — your supervisor will verify it'];
        });
    }

    /** POST /checklists/runs/{id}/verify { note? } — the supervisor signs a done list off. */
    public function verify(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255, 'Note');
        $in->done();
        Idempotency::run($request, 'checklists.verify', function () use ($request, $id, $note) {
            $row = self::lockForVerifier($request, $id);
            Database::execute("UPDATE checklist_runs SET status = 'verified', verified_by = ?, verified_at = ?, verify_note = ? WHERE id = ?",
                [(int)$request->user['user_id'], date('Y-m-d H:i:s'), $note, $id]);
            $auditNew = ['status' => 'verified', 'staff_id' => (int)$row['staff_id']];
            if (!empty($row['_self_approved'])) $auditNew['self_approved'] = true;
            Audit::log($request, 'checklist_verified', 'checklist_runs', $id, ['status' => 'done'], $auditNew);
            return [self::loadRun($id), 'Verified'];
        });
    }

    /**
     * POST /checklists/runs/{id}/send-back { note, item_ids? } — not good enough: back to the person
     * as pending, with the reason. `item_ids` un-ticks the tasks that were not really done.
     */
    public function sendBack(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', true, 255, 'Reason');
        $itemIds = $in->ids('item_ids', false, 100, 'task');
        $in->done();
        Idempotency::run($request, 'checklists.send_back', function () use ($request, $id, $note, $itemIds) {
            $row = self::lockForVerifier($request, $id);
            if ($itemIds) {
                Database::execute('UPDATE checklist_run_items SET done = 0, done_at = NULL WHERE run_id = ? AND id IN (' . Database::placeholders($itemIds) . ')', [$id, ...$itemIds]);
            }
            Database::execute("UPDATE checklist_runs SET status = 'returned', done_at = NULL, verified_by = NULL, verified_at = NULL, verify_note = ? WHERE id = ?", [$note, $id]);
            $auditNew = ['status' => 'returned', 'note' => $note, 'staff_id' => (int)$row['staff_id']];
            if (!empty($row['_self_approved'])) $auditNew['self_approved'] = true;
            Audit::log($request, 'checklist_sent_back', 'checklist_runs', $id, ['status' => 'done'], $auditNew);
            return [self::loadRun($id), 'Sent back to ' . $row['staff_name']];
        });
    }

    /**
     * GET /checklists/history?from=&to=&staff_id=&status=&search= — past lists, newest first.
     * summary.counts per status for the tabs; summary.by_staff is each person's done % in the range.
     */
    public function history(Request $request): void
    {
        self::ensureRuns();
        $in = new Input(['from' => $request->query('from'), 'to' => $request->query('to')]);
        $to = $in->date('to', false) ?? date('Y-m-d');
        $from = $in->date('from', false) ?? date('Y-m-d', strtotime($to . ' -13 days'));
        $in->done();
        $me = StaffController::forUser((int)$request->user['user_id']);
        [$scope, $sp] = self::scope($request->user, Permission::can($request->user, 'checklists.manage'), $me);
        // The tab counts and the per-person figures follow every filter except the status tab itself.
        $base = 'r.run_date BETWEEN ? AND ?' . $scope;
        $baseParams = [$from, $to, ...$sp];
        if ($staff = (int)$request->query('staff_id', 0)) { $base .= ' AND r.staff_id = ?'; $baseParams[] = $staff; }
        if ($loc = (int)$request->query('location_id', 0)) { $base .= ' AND COALESCE(s.location_id, t.location_id) = ?'; $baseParams[] = $loc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $base .= ' AND (s.name LIKE ? OR t.name LIKE ?)'; array_push($baseParams, "%$search%", "%$search%"); }

        $where = ' WHERE ' . $base;
        $params = $baseParams;
        $status = (string)$request->query('status', '');
        if (in_array($status, ['pending', 'in_progress', 'done', 'verified', 'returned', 'missed'], true)) { $where .= ' AND r.status = ?'; $params[] = $status; }

        [$rows, $pg] = ListQuery::run($request, self::RUN_COLUMNS, self::RUN_FROM . $where, $params, self::RUN_SORT, 'date', 'desc');
        $counts = Cast::counts('SELECT r.status AS k, COUNT(*) AS c ' . self::RUN_FROM . ' WHERE ' . $base . ' GROUP BY r.status', $baseParams);
        $byStaff = Database::fetchAll(
            "SELECT s.id AS staff_id, s.name, COUNT(*) AS runs, SUM(r.status = 'verified') AS verified, SUM(r.status = 'done') AS done,
                    SUM(r.status = 'missed') AS missed, SUM(r.status = 'pending') AS pending,
                    SUM(r.status = 'in_progress') AS in_progress, SUM(r.status = 'returned') AS returned " . self::RUN_FROM . ' WHERE ' . $base . ' GROUP BY s.id, s.name ORDER BY s.name', $baseParams);
        foreach ($byStaff as &$b) {
            foreach (['runs', 'verified', 'done', 'missed', 'pending', 'in_progress', 'returned'] as $k) $b[$k] = (int)$b[$k];
            $closed = $b['verified'] + $b['done'] + $b['missed'];
            $b['done_pct'] = $closed > 0 ? round(($b['verified'] + $b['done']) * 100 / $closed, 1) : null;
            $b['verified_pct'] = $closed > 0 ? round($b['verified'] * 100 / $closed, 1) : null;
        }
        unset($b);
        Response::paginated(self::castRuns($rows), $pg, 200, ['summary' => [
            'from' => $from, 'to' => $to,
            'counts' => ['all' => array_sum($counts), 'pending' => $counts['pending'] ?? 0, 'in_progress' => $counts['in_progress'] ?? 0, 'done' => $counts['done'] ?? 0,
                         'verified' => $counts['verified'] ?? 0, 'returned' => $counts['returned'] ?? 0, 'missed' => $counts['missed'] ?? 0],
            'by_staff' => $byStaff,
        ]]);
    }

    // ── Templates ─────────────────────────────────────────────────────────────

    // GET /checklists/templates?status=active|inactive
    public function templates(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND t.is_active = 1';
        if ($status === 'inactive') $where .= ' AND t.is_active = 0';
        $allowed = Scope::locations($request->user);
        if ($allowed !== null) {
            if (!$allowed) {
                $where .= ' AND t.location_id IS NULL';
            } else {
                $where .= ' AND (t.location_id IS NULL OR t.location_id IN (' . Database::placeholders($allowed) . '))';
                array_push($params, ...$allowed);
            }
        }
        $rows = Database::fetchAll(
            "SELECT t.*, l.name AS location_name,
                    (SELECT COUNT(*) FROM checklist_template_items i WHERE i.template_id = t.id) AS task_count,
                    (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ') FROM checklist_assignments a JOIN staff s ON s.id = a.staff_id WHERE a.template_id = t.id) AS staff_names,
                    (SELECT COUNT(*) FROM checklist_assignments a WHERE a.template_id = t.id) AS staff_count
               FROM checklist_templates t LEFT JOIN locations l ON l.id = t.location_id$where ORDER BY t.is_active DESC, FIELD(t.kind, 'opening', 'daily', 'weekly', 'closing'), t.name",
            $params
        );
        Response::success(Cast::rows($rows, [], ['is_active'], ['location_id', 'weekday', 'task_count', 'staff_count', 'version']));
    }

    // GET /checklists/templates/{id}
    public function template(Request $request): void
    {
        Response::success(self::loadTemplate((int)$request->param('id')));
    }

    /**
     * POST /checklists/templates  (Idempotency-Key required)
     * { name, kind, weekday?, due_time?, location_id?, is_active?, items: [{ task, needs_photo? }], staff_ids: [] }
     */
    public function createTemplate(Request $request): void
    {
        $d = $this->readTemplate($request);
        Idempotency::run($request, 'checklists.template', function () use ($request, $d) {
            $head = $d['head'] + ['created_by' => (int)$request->user['user_id']];
            $id = Database::insert('checklist_templates', $head);
            self::writeItems($id, $d['items']);
            self::writeAssignments($id, $d['staff_ids']);
            self::refreshTodaysRuns($id);
            Audit::log($request, 'checklist_template_created', 'checklist_templates', $id, null, $d['head'] + ['tasks' => count($d['items']), 'staff' => count($d['staff_ids'])]);
            return [self::loadTemplate($id), 'Checklist saved', 201];
        }, true);
    }

    // PUT /checklists/templates/{id} — same body; items with an `id` keep it, the rest are new, missing ones are removed.
    public function updateTemplate(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->readTemplate($request);
        $loaded = EditVersion::from($request->body());
        $out = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM checklist_templates WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Checklist');
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw AppException::conflict('This checklist was changed by someone else. Reload it and try again.');
            Database::update('checklist_templates', $d['head'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
            self::writeItems($id, $d['items']);
            self::writeAssignments($id, $d['staff_ids']);
            self::refreshTodaysRuns($id);
            Audit::log($request, 'checklist_template_updated', 'checklist_templates', $id, array_intersect_key($row, $d['head']), $d['head'] + ['tasks' => count($d['items']), 'staff' => count($d['staff_ids'])]);
            return self::loadTemplate($id);
        });
        Response::success($out, 'Checklist saved');
    }

    // ── Runs: making them ─────────────────────────────────────────────────────

    /**
     * Make today's lists (and any day since an assignment began, up to two weeks back, as missed) for
     * every active assignment due, then close the pending ones of earlier days as missed. Idempotent:
     * the unique key means two phones opening the app at once still make one run each.
     */
    public static function ensureRuns(): void
    {
        $today = date('Y-m-d');
        $first = date('Y-m-d', strtotime("-" . self::BACKFILL_DAYS . " days"));
        Database::transaction(function () use ($today, $first) {
            $due = Database::fetchAll(
                "SELECT a.template_id, a.staff_id, DATE(a.created_at) AS since, t.kind, t.weekday
                   FROM checklist_assignments a JOIN checklist_templates t ON t.id = a.template_id JOIN staff s ON s.id = a.staff_id
                  WHERE t.is_active = 1 AND s.is_active = 1");
            if ($due) {
                $have = [];
                foreach (Database::fetchAll('SELECT template_id, staff_id, run_date FROM checklist_runs WHERE run_date >= ?', [$first]) as $r) {
                    $have[$r['template_id'] . '|' . $r['staff_id'] . '|' . $r['run_date']] = true;
                }
                foreach ($due as $a) {
                    for ($d = max($first, (string)$a['since']); $d <= $today; $d = date('Y-m-d', strtotime($d . ' +1 day'))) {
                        if ($a['kind'] === 'weekly' && (int)date('N', strtotime($d)) !== (int)$a['weekday']) continue;
                        if (isset($have[$a['template_id'] . '|' . $a['staff_id'] . '|' . $d])) continue;
                        $made = Database::execute('INSERT IGNORE INTO checklist_runs (template_id, staff_id, run_date, status) VALUES (?, ?, ?, ?)',
                            [(int)$a['template_id'], (int)$a['staff_id'], $d, $d < $today ? 'missed' : 'pending']);
                        if ($made === 1) {
                            $runId = (int)Database::lastInsertId();
                            Database::execute(
                                'INSERT INTO checklist_run_items (run_id, template_item_id, task, sort_order, needs_photo)
                                 SELECT ?, i.id, i.task, i.sort_order, i.needs_photo FROM checklist_template_items i WHERE i.template_id = ? ORDER BY i.sort_order, i.id',
                                [$runId, (int)$a['template_id']]);
                            if ($d === $today) self::carryForward($runId, (int)$a['template_id'], (int)$a['staff_id'], $today);
                        }
                    }
                }
            }
            Database::execute("UPDATE checklist_runs SET status = 'missed' WHERE status IN ('pending','in_progress','returned') AND run_date < ?", [$today]);
        });
    }

    /**
     * At day change, the tasks left undone on the person's last list of the same checklist come along to today's list with the
     * reason (brief v2 P2, WRK-06). The old list stays exactly as it was — nothing is completed silently. A task that is on
     * today's list anyway (a daily task) is marked as carried instead of being added twice.
     */
    private static function carryForward(int $runId, int $templateId, int $staffId, string $today): void
    {
        $prev = Database::fetch('SELECT id, run_date FROM checklist_runs WHERE template_id = ? AND staff_id = ? AND run_date < ? AND status <> \'verified\' ORDER BY run_date DESC LIMIT 1',
            [$templateId, $staffId, $today]);
        if (!$prev) return;
        $reason = 'Not done on ' . date('d M', strtotime((string)$prev['run_date']));
        foreach (Database::fetchAll('SELECT id, template_item_id, task, sort_order, needs_photo FROM checklist_run_items WHERE run_id = ? AND done = 0 ORDER BY sort_order, id', [(int)$prev['id']]) as $i) {
            $same = $i['template_item_id'] !== null
                ? Database::value('SELECT id FROM checklist_run_items WHERE run_id = ? AND template_item_id = ? AND carried_from_item_id IS NULL', [$runId, (int)$i['template_item_id']]) : null;
            if ($same) {
                Database::execute('UPDATE checklist_run_items SET carried_from_item_id = ?, carry_reason = ? WHERE id = ?', [(int)$i['id'], $reason, (int)$same]);
            } else {
                Database::insert('checklist_run_items', ['run_id' => $runId, 'template_item_id' => $i['template_item_id'], 'task' => $i['task'], 'sort_order' => (int)$i['sort_order'] - 1000,
                    'needs_photo' => (int)$i['needs_photo'], 'carried_from_item_id' => (int)$i['id'], 'carry_reason' => $reason]);
            }
        }
    }

    // ── Internals ─────────────────────────────────────────────────────────────

    private const RUN_COLUMNS = "r.id, r.template_id, r.staff_id, r.run_date, r.status, r.done_at, r.verified_by, r.verified_at, r.verify_note,
        t.name AS template_name, t.kind, t.weekday, t.due_time, s.name AS staff_name, s.code AS staff_code, s.role_title, s.supervisor_id,
        COALESCE(s.location_id, t.location_id) AS location_id, l.name AS location_name, sup.name AS supervisor_name, vu.name AS verified_by_name,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id) AS total_count,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id AND i.done = 1) AS done_count";
    private const RUN_FROM = 'FROM checklist_runs r JOIN checklist_templates t ON t.id = r.template_id JOIN staff s ON s.id = r.staff_id
        LEFT JOIN locations l ON l.id = COALESCE(s.location_id, t.location_id) LEFT JOIN staff sup ON sup.id = s.supervisor_id LEFT JOIN users vu ON vu.user_id = r.verified_by';

    /** Lists matching a WHERE fragment on r/s/t, shop then person. */
    private static function listRuns(string $where, array $params, int $limit = 500): array
    {
        return self::castRuns(Database::fetchAll('SELECT ' . self::RUN_COLUMNS . ' ' . self::RUN_FROM . ' WHERE ' . $where
            . ' ORDER BY l.name, s.name, FIELD(t.kind, \'opening\', \'daily\', \'weekly\', \'closing\'), t.name LIMIT ' . $limit, $params));
    }

    private static function castRuns(array $rows): array
    {
        foreach ($rows as &$r) {
            $r['due_time'] = $r['due_time'] !== null ? substr($r['due_time'], 0, 5) : null;
            // Late: finished after its time, or its time has passed and it is not finished.
            $r['late'] = $r['due_time'] !== null && ($r['done_at'] ?? date('Y-m-d H:i:s')) > $r['run_date'] . ' ' . $r['due_time'] . ':59';
        }
        unset($r);
        return Cast::rows($rows, [], [], ['template_id', 'staff_id', 'verified_by', 'location_id', 'supervisor_id', 'weekday', 'total_count', 'done_count']);
    }

    /** What a viewer may see: a manager within their location scope, a verifier only the people they supervise. */
    private static function scope(array $user, bool $all, ?array $me): array
    {
        if ($all) {
            $sp = [];
            $sql = Scope::sql($user, 'COALESCE(s.location_id, t.location_id)', $sp);
            return [$sql, $sp];
        }
        return [' AND s.supervisor_id = ?', [$me ? (int)$me['id'] : 0]];
    }

    private static function attachItems(array $runs): array
    {
        if (!$runs) return [];
        $ids = array_column($runs, 'id');
        $items = Cast::rows(Database::fetchAll(
            'SELECT i.id, i.run_id, i.template_item_id, i.task, i.sort_order, i.needs_photo, i.done, i.done_at, i.note, i.file_id, i.done_by_staff_id, ds.name AS done_by_name,
                    i.entered_by, eu.name AS entered_by_name, i.helper_staff_ids, i.carried_from_item_id, i.carry_reason
               FROM checklist_run_items i LEFT JOIN staff ds ON ds.id = i.done_by_staff_id LEFT JOIN users eu ON eu.user_id = i.entered_by WHERE i.run_id IN ('
            . Database::placeholders($ids) . ') ORDER BY i.run_id, i.sort_order, i.id', $ids), [], ['needs_photo', 'done'], ['run_id', 'template_item_id', 'file_id', 'done_by_staff_id', 'entered_by', 'carried_from_item_id']);
        $by = [];
        foreach ($items as $i) $by[$i['run_id']][] = $i;
        foreach ($runs as &$r) $r['items'] = $by[$r['id']] ?? [];
        unset($r);
        return $runs;
    }

    public static function loadRun(int $id): array
    {
        $rows = self::listRuns('r.id = ?', [$id], 1);
        if (!$rows) throw AppException::notFound('Checklist');
        return self::attachItems($rows)[0];
    }

    /** The run, locked, when the signed-in person is its assignee, their supervisor, or a checklists.manage user in scope. */
    private static function lockOwnRun(Request $request, int $id): array
    {
        $row = Database::fetch(
            'SELECT r.*, s.supervisor_id, COALESCE(s.location_id, t.location_id) AS loc_id
               FROM checklist_runs r
               JOIN staff s ON s.id = r.staff_id
               JOIN checklist_templates t ON t.id = r.template_id
              WHERE r.id = ? FOR UPDATE',
            [$id]
        );
        if (!$row) throw AppException::notFound('Checklist');
        $me = StaffController::forUser((int)$request->user['user_id']);
        $isAssignee = $me && (int)$me['id'] === (int)$row['staff_id'];
        $isSupervisor = $me && $row['supervisor_id'] !== null && (int)$row['supervisor_id'] === (int)$me['id'];
        $isManager = Permission::can($request->user, 'checklists.manage');
        if (!$isAssignee && !$isSupervisor && !$isManager) {
            throw AppException::forbidden('This checklist belongs to someone else.');
        }
        if (!$isAssignee && !$isSupervisor && $isManager && $row['loc_id'] !== null) {
            Scope::assert($request, (int)$row['loc_id']);
        }
        return $row;
    }

    private static function assertOpen(array $row): void
    {
        if ($row['status'] === 'missed') throw AppException::invalidState('That day has passed — this checklist was missed and can no longer be ticked.');
        if ($row['status'] === 'done') throw AppException::invalidState('This checklist is already marked done and waits for your supervisor.');
        if ($row['status'] === 'verified') throw AppException::invalidState('This checklist is already verified.');
        // pending, in progress and returned (for correction) are open.
        if ($row['run_date'] < date('Y-m-d')) throw AppException::invalidState('That day has passed — this checklist was missed and can no longer be ticked.');
    }

    /** A done run, locked, that the signed-in user may verify or send back — owner may decide their own, others must be supervisor/manager. */
    private static function lockForVerifier(Request $request, int $id): array
    {
        $row = Database::fetch('SELECT r.*, s.name AS staff_name, s.user_id AS staff_user_id, s.supervisor_id FROM checklist_runs r JOIN staff s ON s.id = r.staff_id WHERE r.id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Checklist');
        $uid = (int)$request->user['user_id'];
        $me = StaffController::forUser($uid);
        $isOwn = ($row['staff_user_id'] !== null && (int)$row['staff_user_id'] === $uid) || ($me && (int)$me['id'] === (int)$row['staff_id']);
        $isOwner = Approvals::ownerSelfApproves($request->user);
        if ($isOwn && !$isOwner) {
            throw AppException::forbidden('You cannot verify your own checklist. Your supervisor does that.');
        }
        $supervises = $me && $row['supervisor_id'] !== null && (int)$row['supervisor_id'] === (int)$me['id'];
        if (!$isOwner && !$supervises && !Permission::can($request->user, 'checklists.manage')) {
            throw AppException::forbidden('Only ' . $row['staff_name'] . '\'s supervisor can verify this checklist.');
        }
        if ($row['status'] !== 'done') throw AppException::invalidState($row['status'] === 'verified' ? 'This checklist is already verified.' : 'This checklist is not marked done yet.');
        $row['_self_approved'] = $isOwn && $isOwner;
        return $row;
    }

    private static function assertCanSee(Request $request, array $run): void
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        if ($me && (int)$me['id'] === (int)$run['staff_id']) return;
        if (Permission::can($request->user, 'checklists.manage')) {
            if (!empty($run['location_id'])) Scope::assert($request, (int)$run['location_id']);
            return;
        }
        if (Permission::can($request->user, 'checklists.verify') && $me && (int)($run['supervisor_id'] ?? 0) === (int)$me['id']) return;
        throw AppException::forbidden();
    }

    private static function person(array $s): array
    {
        $x = Database::fetch('SELECT l.name AS location_name, sup.name AS supervisor_name FROM staff s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN staff sup ON sup.id = s.supervisor_id WHERE s.id = ?', [$s['id']]);
        return ['id' => (int)$s['id'], 'code' => $s['code'], 'name' => $s['name'], 'role_title' => $s['role_title'], 'department' => $s['department'],
                'location_id' => $s['location_id'], 'location_name' => $x['location_name'] ?? null, 'supervisor_id' => $s['supervisor_id'], 'supervisor_name' => $x['supervisor_name'] ?? null];
    }

    public static function loadTemplate(int $id): array
    {
        $t = Database::fetch('SELECT t.*, l.name AS location_name FROM checklist_templates t LEFT JOIN locations l ON l.id = t.location_id WHERE t.id = ?', [$id]);
        if (!$t) throw AppException::notFound('Checklist');
        $t = Cast::row($t, [], ['is_active'], ['location_id', 'weekday', 'version']);
        $t['due_time'] = $t['due_time'] !== null ? substr($t['due_time'], 0, 5) : null;
        $t['items'] = Cast::rows(Database::fetchAll('SELECT id, task, sort_order, needs_photo FROM checklist_template_items WHERE template_id = ? ORDER BY sort_order, id', [$id]), [], ['needs_photo'], ['sort_order']);
        $t['staff'] = Cast::rows(Database::fetchAll(
            'SELECT s.id, s.code, s.name, s.role_title, s.location_id, s.is_active FROM checklist_assignments a JOIN staff s ON s.id = a.staff_id WHERE a.template_id = ? ORDER BY s.name', [$id]), [], ['is_active'], ['location_id']);
        $t['staff_ids'] = array_column($t['staff'], 'id');
        return $t;
    }

    private function readTemplate(Request $request): array
    {
        $in = new Input($request->body());
        $kind = $in->enum('kind', self::KINDS, true, null, 'Kind');
        $head = [
            'name'        => $in->str('name', true, 120, 'Name'),
            'location_id' => $in->int('location_id', false, 1),
            'kind'        => $kind,
            'weekday'     => $kind === 'weekly' ? $in->int('weekday', true, 1, 7, 'Weekday') : null,
            'due_time'    => $in->str('due_time', false, 5, 'Finish by'),
            'is_active'   => $in->bool('is_active', true) ? 1 : 0,
        ];
        if ($head['due_time'] !== null && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $head['due_time'])) throw AppException::validation(['due_time' => 'Give the time as 09:30']);
        $items = [];
        foreach ($in->rows('items', true, 60, 'task') as $n => $raw) {
            $row = new Input($raw);
            $task = $row->str('task', true, 190, 'Task');
            $id = $row->int('id', false, 1);
            $photo = $row->bool('needs_photo', false);
            $in->absorb($row, "items.$n");
            $items[] = ['id' => $id, 'task' => $task, 'needs_photo' => $photo ? 1 : 0];
        }
        $staffIds = $in->ids('staff_ids', false, 200, 'person');
        $in->done();
        if ($head['location_id'] && !Database::value('SELECT 1 FROM locations WHERE id = ?', [$head['location_id']])) throw AppException::validation(['location_id' => 'Location not found']);
        if ($staffIds) {
            $found = (int)Database::value('SELECT COUNT(*) FROM staff WHERE is_active = 1 AND id IN (' . Database::placeholders($staffIds) . ')', $staffIds);
            if ($found !== count($staffIds)) throw AppException::validation(['staff_ids' => 'One of the chosen people is not an active staff member']);
        }
        return ['head' => $head, 'items' => $items, 'staff_ids' => $staffIds];
    }

    /** Make the template's task list exactly `$items` (in this order), keeping the ids of tasks that stay. */
    private static function writeItems(int $templateId, array $items): void
    {
        $existing = array_map('intval', Database::fetchColumn('SELECT id FROM checklist_template_items WHERE template_id = ?', [$templateId]));
        $keep = [];
        foreach ($items as $n => $it) {
            if ($it['id'] !== null && in_array($it['id'], $existing, true)) {
                Database::update('checklist_template_items', ['task' => $it['task'], 'sort_order' => $n + 1, 'needs_photo' => $it['needs_photo']], ['id' => $it['id']]);
                $keep[] = $it['id'];
            } else {
                $keep[] = Database::insert('checklist_template_items', ['template_id' => $templateId, 'task' => $it['task'], 'sort_order' => $n + 1, 'needs_photo' => $it['needs_photo']]);
            }
        }
        $drop = array_diff($existing, $keep);
        if ($drop) Database::execute('DELETE FROM checklist_template_items WHERE id IN (' . Database::placeholders($drop) . ')', array_values($drop));
    }

    private static function writeAssignments(int $templateId, array $staffIds): void
    {
        $existing = array_map('intval', Database::fetchColumn('SELECT staff_id FROM checklist_assignments WHERE template_id = ?', [$templateId]));
        $drop = array_diff($existing, $staffIds);
        if ($drop) Database::execute('DELETE FROM checklist_assignments WHERE template_id = ? AND staff_id IN (' . Database::placeholders($drop) . ')', [$templateId, ...array_values($drop)]);
        foreach (array_diff($staffIds, $existing) as $sid) Database::insert('checklist_assignments', ['template_id' => $templateId, 'staff_id' => $sid]);
    }

    /**
     * After a template changes, today's lists follow it: new tasks appear, renamed ones are renamed, removed
     * ones go (unless already ticked), and the list of someone no longer assigned — or of a switched-off
     * checklist — is dropped if nothing was ticked on it. Past days are never touched.
     */
    private static function refreshTodaysRuns(int $templateId): void
    {
        $today = date('Y-m-d');
        Database::execute("DELETE ri FROM checklist_run_items ri JOIN checklist_runs r ON r.id = ri.run_id
            WHERE r.template_id = ? AND r.run_date = ? AND r.status IN ('pending','in_progress','returned') AND ri.done = 0 AND ri.template_item_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM checklist_template_items ti WHERE ti.id = ri.template_item_id)", [$templateId, $today]);
        Database::execute("UPDATE checklist_run_items ri JOIN checklist_runs r ON r.id = ri.run_id JOIN checklist_template_items ti ON ti.id = ri.template_item_id
            SET ri.task = ti.task, ri.sort_order = ti.sort_order, ri.needs_photo = ti.needs_photo
            WHERE r.template_id = ? AND r.run_date = ? AND r.status IN ('pending','in_progress','returned') AND ri.done = 0", [$templateId, $today]);
        Database::execute("INSERT INTO checklist_run_items (run_id, template_item_id, task, sort_order, needs_photo)
            SELECT r.id, ti.id, ti.task, ti.sort_order, ti.needs_photo FROM checklist_runs r JOIN checklist_template_items ti ON ti.template_id = r.template_id
            WHERE r.template_id = ? AND r.run_date = ? AND r.status IN ('pending','in_progress','returned')
              AND NOT EXISTS (SELECT 1 FROM checklist_run_items x WHERE x.run_id = r.id AND x.template_item_id = ti.id)", [$templateId, $today]);
        Database::execute("DELETE r FROM checklist_runs r JOIN checklist_templates t ON t.id = r.template_id
            WHERE r.template_id = ? AND r.run_date >= ? AND r.status IN ('pending','in_progress','returned')
              AND (t.is_active = 0 OR NOT EXISTS (SELECT 1 FROM checklist_assignments a WHERE a.template_id = r.template_id AND a.staff_id = r.staff_id))
              AND NOT EXISTS (SELECT 1 FROM checklist_run_items i WHERE i.run_id = r.id AND i.done = 1)", [$templateId, $today]);
        Database::execute('DELETE i FROM checklist_run_items i LEFT JOIN checklist_runs r ON r.id = i.run_id WHERE r.id IS NULL');
    }
}
