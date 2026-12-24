<?php
declare(strict_types=1);

/**
 * TM-09 Head reports and meetings (developer brief v2 P4; RPT-01–03; database/028_work.sql).
 *
 * A head's report for a day, week or month: the facts are pulled automatically when it is made — checklists done and
 * verified, tasks done, carried, overdue and corrected, requests, and the department's own figures (sales or pieces
 * made) — and the head adds comments only. draft → submitted → reviewed (by the owner or a task manager, not the head).
 *
 * A meeting's decisions become tasks with an owner and a deadline; the next meeting of the department lists the
 * previous one's actions and where each stands (RPT-02).
 *
 *   GET  /team-reports?department=&status=     POST /team-reports { department, period, date? }     GET /team-reports/{id}
 *   PUT  /team-reports/{id} { comments }       POST /team-reports/{id}/refresh · /submit · /review { note? }
 *   GET  /meetings?department=                 POST /meetings { title, department?, held_on, chair_staff_id?, attendee_ids?, notes?, actions: [{decision, owner_staff_id, due_date?}] }
 *   GET  /meetings/{id}                        POST /meetings/{id}/close
 */
class TeamController
{
    public const DEPARTMENTS = ['sales', 'operations', 'production', 'marketing', 'design', 'accounts', 'other'];

    public function reports(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        // A head sees their own reports; the owner and task managers see every department's.
        if (!self::isManager($request)) { $me = StaffController::forUser((int)$request->user['user_id']); $where .= ' AND (r.head_staff_id = ? OR r.created_by = ?)'; array_push($params, (int)($me['id'] ?? 0), (int)$request->user['user_id']); }
        if ($d = (string)$request->query('department', '')) { $where .= ' AND r.department = ?'; $params[] = $d; }
        if (in_array($s = (string)$request->query('status', ''), ['draft', 'submitted', 'reviewed'], true)) { $where .= ' AND r.status = ?'; $params[] = $s; }
        [$rows, $pg] = ListQuery::run($request, 'r.id, r.report_no, r.department, r.period, r.period_start, r.period_end, r.status, r.submitted_at, r.reviewed_at, h.name AS head_name',
            'FROM team_reports r LEFT JOIN staff h ON h.id = r.head_staff_id' . $where, $params, ['date' => 'r.period_start', 'status' => 'r.status', 'submitted' => '(r.submitted_at IS NULL) ASC, r.submitted_at', 'reviewed' => '(r.reviewed_at IS NULL) ASC, r.reviewed_at'], 'date', 'desc');
        Response::paginated($rows, $pg, 200, ['summary' => ['can_create' => self::isHeadOrManager($request)]]);
    }

    public function report(Request $request): void
    {
        $r = self::loadReport((int)$request->param('id'));
        $me = StaffController::forUser((int)$request->user['user_id']);
        $isOwnerOrHead = self::isManager($request)
            || (int)$r['created_by'] === (int)$request->user['user_id']
            || ($me && (int)$r['head_staff_id'] === (int)$me['id']);
        if (!$isOwnerOrHead) {
            throw AppException::forbidden('You can only view your own department reports.');
        }
        $r['can_edit'] = $r['status'] === 'draft' && $isOwnerOrHead;
        Response::success($r);
    }

    public function createReport(Request $request): void
    {
        $in = new Input($request->body());
        $dept = $in->enum('department', self::DEPARTMENTS, true, null, 'Department');
        $period = $in->enum('period', ['day', 'week', 'month'], true, null, 'Period');
        $date = $in->date('date', false, 'Date') ?? date('Y-m-d');
        $in->done();
        Idempotency::run($request, 'team_reports.create', function () use ($request, $dept, $period, $date) {
            $me = self::assertHead($request);
            [$from, $to] = self::range($period, $date);
            if (Database::value('SELECT 1 FROM team_reports WHERE department = ? AND period = ? AND period_start = ?', [$dept, $period, $from])) {
                throw AppException::conflict('A ' . $period . ' report for ' . $dept . ' from ' . $from . ' already exists.');
            }
            $id = Database::insert('team_reports', ['report_no' => Sequence::next('team_report'), 'department' => $dept, 'head_staff_id' => $me['id'] ?? null, 'period' => $period,
                'period_start' => $from, 'period_end' => $to, 'facts' => json_encode(self::facts($dept, $from, $to)), 'created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'team_report_created', 'team_reports', $id, null, ['department' => $dept, 'period' => $period, 'from' => $from]);
            return [self::loadReport($id), 'Report made — the facts are pulled in; add your comments', 201];
        }, true);
    }

    public function updateReport(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $comments = $in->str('comments', false, 5000, 'Comments');
        $in->done();
        Idempotency::run($request, 'team_reports.update', function () use ($request, $id, $comments) {
            $r = self::lockReport($request, $id, true);
            if ($r['status'] !== 'draft') throw AppException::invalidState('A submitted report is not changed.');
            $body = $request->body();
            if (array_key_exists('original_comments', $body) && (string)$body['original_comments'] !== (string)$r['comments']) throw EditVersion::conflict('This report');
            Database::update('team_reports', ['comments' => $comments], ['id' => $id]);
            Audit::log($request, 'team_report_updated', 'team_reports', $id, ['comments' => $r['comments']], ['comments' => $comments]);
            return [self::loadReport($id), 'Saved'];
        });
    }

    /** POST /team-reports/{id}/refresh · /submit · /review */
    public function reportStep(Request $request): void
    {
        $id = (int)$request->param('id');
        $to = basename($request->path());
        $in = new Input($request->body());
        $note = $in->str('note', false, 255, 'Note');
        $in->done();
        Idempotency::run($request, 'team_reports.' . $to, function () use ($request, $id, $to, $note) {
            $r = self::lockReport($request, $id, $to !== 'review');
            $uid = (int)$request->user['user_id'];
            $auditNew = null;
            if ($to === 'refresh') {
                if ($r['status'] !== 'draft') throw AppException::invalidState('Only a draft is refreshed.');
                Database::update('team_reports', ['facts' => json_encode(self::facts($r['department'], $r['period_start'], $r['period_end']))], ['id' => $id]);
            } elseif ($to === 'submit') {
                if ($r['status'] !== 'draft') throw AppException::invalidState('Already submitted.');
                Database::update('team_reports', ['status' => 'submitted', 'submitted_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            } else {
                if ($r['status'] !== 'submitted') throw AppException::invalidState('Only a submitted report is reviewed.');
                $me = StaffController::forUser($uid);
                $isOwner = Approvals::ownerSelfApproves($request->user);
                $isSelfHead = $me && (int)$me['id'] === (int)$r['head_staff_id'];
                if ($isSelfHead && !$isOwner) throw AppException::forbidden('The head does not review their own report.');
                if (!self::isManager($request)) throw AppException::forbidden('The owner reviews heads\' reports.');
                Database::update('team_reports', ['status' => 'reviewed', 'reviewed_by' => $uid, 'reviewed_at' => date('Y-m-d H:i:s'), 'review_note' => $note], ['id' => $id]);
                if ($isOwner && ($isSelfHead || (int)$r['created_by'] === $uid)) {
                    $auditNew = ['self_approved' => true];
                }
            }
            Audit::log($request, 'team_report_' . $to, 'team_reports', $id, null, $auditNew);
            return [self::loadReport($id), ['refresh' => 'Facts pulled again', 'submit' => 'Submitted', 'review' => 'Reviewed'][$to], 200];
        }, true);
    }

    /** The facts of a department over a period, pulled from the records (RPT-01). */
    public static function facts(string $dept, string $from, string $to): array
    {
        ChecklistController::ensureRuns();
        $staff = array_map('intval', Database::fetchColumn('SELECT id FROM staff WHERE department = ? AND is_active = 1', [$dept]));
        $in = $staff ? implode(',', $staff) : '0';
        $cl = Database::fetch("SELECT COUNT(*) AS runs, COALESCE(SUM(status IN ('done','verified')),0) AS done, COALESCE(SUM(status = 'verified'),0) AS verified,
                                      COALESCE(SUM(status = 'missed'),0) AS missed, COALESCE(SUM(status = 'returned'),0) AS returned,
                                      (SELECT COUNT(*) FROM checklist_run_items i JOIN checklist_runs r2 ON r2.id = i.run_id WHERE r2.staff_id IN ($in) AND r2.run_date BETWEEN ? AND ? AND i.carried_from_item_id IS NOT NULL) AS carried
                                 FROM checklist_runs WHERE staff_id IN ($in) AND run_date BETWEEN ? AND ?", [$from, $to, $from, $to]);
        $tk = Database::fetch("SELECT COALESCE(SUM(status = 'verified' AND DATE(verified_at) BETWEEN ? AND ?),0) AS done,
                                      COALESCE(SUM(status IN ('pending','in_progress','returned','reported_done') AND due_date < ?),0) AS overdue,
                                      COALESCE(SUM(status IN ('pending','in_progress','returned','reported_done') AND COALESCE(start_date, DATE(created_at)) < ?),0) AS carried,
                                      COALESCE(SUM(status = 'reported_done'),0) AS waiting_check,
                                      COALESCE(SUM(returned_count > 0 AND DATE(updated_at) BETWEEN ? AND ?),0) AS corrected,
                                      COALESCE(SUM(DATE(created_at) BETWEEN ? AND ?),0) AS given
                                 FROM tasks WHERE status <> 'cancelled' AND (department = ? OR worker_staff_id IN ($in))", [$from, $to, $to, $from, $from, $to, $from, $to, $dept]);
        $rq = Database::fetch("SELECT COUNT(*) AS raised, COALESCE(SUM(status = 'pending'),0) AS pending, COALESCE(SUM(status = 'approved'),0) AS approved,
                                      COALESCE(SUM(status = 'declined'),0) AS declined, COALESCE(SUM(status = 'resolved'),0) AS resolved
                                 FROM work_requests WHERE raised_by_staff_id IN ($in) AND DATE(created_at) BETWEEN ? AND ?", [$from, $to]);
        $figures = [];
        if ($dept === 'sales') {
            $figures['counter_sales'] = round((float)Database::value("SELECT COALESCE(SUM(net_amount),0) FROM pos_bills WHERE status <> 'void' AND salesperson_id IN ($in) AND DATE(billed_at) BETWEEN ? AND ?", [$from, $to]), 2);
            $figures['orders_value'] = round((float)Database::value("SELECT COALESCE(SUM(total),0) FROM sales_orders WHERE status NOT IN ('draft','cancelled') AND salesperson_id IN ($in) AND order_date BETWEEN ? AND ?", [$from, $to]), 2);
        } elseif ($dept === 'production') {
            $figures['pieces_made'] = round((float)Database::value('SELECT COALESCE(SUM(good_pcs),0) FROM wo_receipts WHERE received_date BETWEEN ? AND ?', [$from, $to]), 3);
            $figures['job_cards_closed'] = (int)Database::value("SELECT COUNT(*) FROM work_orders WHERE status IN ('completed','closed') AND DATE(updated_at) BETWEEN ? AND ?", [$from, $to]);
        } elseif ($dept === 'marketing') {
            $figures['field_trips'] = (int)Database::value('SELECT COUNT(*) FROM field_trips WHERE trip_date BETWEEN ? AND ?', [$from, $to]);
            $figures['field_visits'] = (int)Database::value('SELECT COUNT(*) FROM field_visits WHERE DATE(visited_at) BETWEEN ? AND ?', [$from, $to]);
            $figures['leads_created'] = (int)Database::value('SELECT COUNT(*) FROM leads WHERE DATE(created_at) BETWEEN ? AND ?', [$from, $to]);
            $figures['quotations_sent'] = (int)Database::value("SELECT COUNT(*) FROM quotations WHERE status <> 'draft' AND quote_date BETWEEN ? AND ?", [$from, $to]);
            $figures['opps_won'] = (int)Database::value("SELECT COUNT(*) FROM lead_opportunities WHERE stage = 'won' AND DATE(closed_at) BETWEEN ? AND ?", [$from, $to]);
        } elseif ($dept === 'design') {
            $figures['dev_items_active'] = (int)Database::value("SELECT COUNT(*) FROM product_dev_items WHERE stage NOT IN ('in_production','dropped')");
            $figures['dev_versions_added'] = (int)Database::value('SELECT COUNT(*) FROM product_dev_versions WHERE DATE(created_at) BETWEEN ? AND ?', [$from, $to]);
            $figures['sample_kits_issued'] = (int)Database::value("SELECT COUNT(*) FROM sample_kit_moves WHERE move_type = 'issued' AND DATE(moved_at) BETWEEN ? AND ?", [$from, $to]);
        } elseif ($dept === 'operations') {
            $figures['dispatches_shipped'] = (int)Database::value("SELECT COUNT(*) FROM dispatches WHERE status IN ('shipped','delivered') AND COALESCE(dispatch_date, DATE(created_at)) BETWEEN ? AND ?", [$from, $to]);
            $figures['transfers_completed'] = (int)Database::value("SELECT COUNT(*) FROM stock_transfers WHERE status = 'received' AND DATE(received_at) BETWEEN ? AND ?", [$from, $to]);
        } elseif ($dept === 'accounts') {
            $figures['payments_collected'] = round((float)Database::value("SELECT COALESCE(SUM(amount),0) FROM payments WHERE direction = 'in' AND status = 'posted' AND payment_date BETWEEN ? AND ?", [$from, $to]), 2);
            $figures['supplier_bills'] = round((float)Database::value("SELECT COALESCE(SUM(total),0) FROM supplier_bills WHERE status <> 'cancelled' AND bill_date BETWEEN ? AND ?", [$from, $to]), 2);
            $figures['expenses_total'] = round((float)Database::value("SELECT COALESCE(SUM(total),0) FROM expenses WHERE status = 'posted' AND expense_date BETWEEN ? AND ?", [$from, $to]), 2);
        }
        $pct = fn($a, $b) => $b > 0 ? round($a / $b * 100, 1) : null;
        return [
            'people' => count($staff),
            'checklists' => array_map('intval', $cl) + ['done_pct' => $pct((int)$cl['done'], (int)$cl['runs']), 'verified_pct' => $pct((int)$cl['verified'], (int)$cl['runs'])],
            'tasks' => array_map('intval', $tk),
            'requests' => array_map('intval', $rq),
            'figures' => $figures,
            'pulled_at' => date('Y-m-d H:i:s'),
        ];
    }

    public function meetings(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($d = (string)$request->query('department', '')) { $where .= ' AND m.department = ?'; $params[] = $d; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (m.meeting_no LIKE ? OR m.title LIKE ? OR m.held_on LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request, "m.id, m.meeting_no, m.title, m.department, m.held_on, m.status, c.name AS chair_name,
              (SELECT COUNT(*) FROM meeting_actions a WHERE a.meeting_id = m.id) AS actions,
              (SELECT COUNT(*) FROM meeting_actions a JOIN tasks t ON t.id = a.task_id WHERE a.meeting_id = m.id AND t.status = 'verified') AS actions_done",
            'FROM meetings m LEFT JOIN staff c ON c.id = m.chair_staff_id' . $where, $params, ['date' => 'm.held_on'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['actions', 'actions_done']), $pg, 200, ['summary' => ['can_create' => self::isHeadOrManager($request)]]);
    }

    public function meeting(Request $request): void
    {
        $m = self::loadMeeting((int)$request->param('id'));
        $me = StaffController::forUser((int)$request->user['user_id']);
        $m['can_edit'] = $m['status'] === 'open' && (self::isManager($request) || (int)$m['created_by'] === (int)$request->user['user_id'] || ($me && (int)$m['chair_staff_id'] === (int)$me['id']));
        Response::success($m);
    }

    private static function readMeeting(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'title' => $in->str('title', true, 190, 'Meeting'),
            'department' => $in->enum('department', self::DEPARTMENTS, false, null, 'Department'),
            'held_on' => $in->str('held_on', false, 19, 'Held on') ?? date('Y-m-d H:i:s'),
            'chair_staff_id' => $in->int('chair_staff_id', false, 1),
            'attendee_ids' => $in->ids('attendee_ids', false, 60, 'attendee'),
            'notes' => $in->str('notes', false, 5000, 'Notes'),
        ];
        $actions = $in->rows('actions', false, 50, 'decision');
        $in->done();
        if (strtotime($d['held_on']) === false) throw AppException::validation(['held_on' => 'Not a date']);
        foreach (array_merge($d['attendee_ids'], $d['chair_staff_id'] ? [$d['chair_staff_id']] : []) as $staffId) {
            if (!Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staffId])) throw AppException::validation(['attendee_ids' => 'Choose active staff members']);
        }
        return [$d, $actions];
    }

    public function createMeeting(Request $request): void
    {
        [$d, $actions] = self::readMeeting($request);
        Idempotency::run($request, 'meetings.create', function () use ($request, $d, $actions) {
            $me = self::assertHead($request);
            $prev = Database::value('SELECT id FROM meetings WHERE department <=> ? ORDER BY held_on DESC, id DESC LIMIT 1', [$d['department']]);
            $id = Database::insert('meetings', ['meeting_no' => Sequence::next('meeting'), 'title' => $d['title'], 'department' => $d['department'],
                'held_on' => date('Y-m-d H:i:s', strtotime($d['held_on'])), 'chair_staff_id' => $d['chair_staff_id'] ?? ($me['id'] ?? null),
                'attendee_ids' => $d['attendee_ids'] ? implode(',', $d['attendee_ids']) : null, 'notes' => $d['notes'], 'previous_meeting_id' => $prev ?: null,
                'created_by' => (int)$request->user['user_id']]);
            foreach ($actions as $i => $a) self::addAction($request, $id, $a, "actions.$i", $me);
            Audit::log($request, 'meeting_created', 'meetings', $id, null, ['title' => $d['title'], 'actions' => count($actions)]);
            return [self::loadMeeting($id), 'Meeting saved — ' . count($actions) . ' decision' . (count($actions) === 1 ? '' : 's') . ' given as tasks', 201];
        }, true);
    }

    public function updateMeeting(Request $request): void
    {
        [$d, $actions] = self::readMeeting($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'meetings.update', function () use ($request, $id, $d, $actions) {
            $m = Database::fetch('SELECT * FROM meetings WHERE id = ? FOR UPDATE', [$id]);
            if (!$m) throw AppException::notFound('Meeting');
            $me = self::assertHead($request);
            if (!self::isManager($request) && (int)$m['created_by'] !== (int)$request->user['user_id'] && (!$me || (int)$me['id'] !== (int)$m['chair_staff_id'])) throw AppException::forbidden('Only the chair, author or a task manager edits this meeting.');
            if ($m['status'] !== 'open') throw AppException::invalidState('Closed meetings are kept as evidence. Correct a decision through its task or record a new meeting.');
            RecordEdit::save($request, 'meetings', $m, array_merge($d, ['held_on' => date('Y-m-d H:i:s', strtotime($d['held_on'])), 'attendee_ids' => $d['attendee_ids'] ? implode(',', $d['attendee_ids']) : null]), 'meeting_updated');
            foreach ($actions as $i => $a) {
                self::addAction($request, $id, $a, "actions.$i", $me);
            }
            return [self::loadMeeting($id), $actions ? 'Meeting saved — ' . count($actions) . ' new decision' . (count($actions) === 1 ? '' : 's') . ' added' : 'Meeting saved'];
        }, true);
    }

    // POST /meetings/{id}/actions { decision, owner_staff_id, due_date? }
    public function addMeetingAction(Request $request): void
    {
        $id = (int)$request->param('id');
        $body = $request->body();
        $out = Database::transaction(function () use ($request, $id, $body) {
            $m = Database::fetch('SELECT * FROM meetings WHERE id = ? FOR UPDATE', [$id]);
            if (!$m) throw AppException::notFound('Meeting');
            $me = self::assertHead($request);
            if (!self::isManager($request) && (int)$m['created_by'] !== (int)$request->user['user_id'] && (!$me || (int)$me['id'] !== (int)$m['chair_staff_id'])) {
                throw AppException::forbidden('Only the chair, author or a task manager adds decisions to this meeting.');
            }
            if ($m['status'] !== 'open') throw AppException::invalidState('Closed meetings cannot receive new decisions.');
            self::addAction($request, $id, $body, 'decision', $me);
            Audit::log($request, 'meeting_action_added', 'meetings', $id, null, ['decision' => mb_substr((string)($body['decision'] ?? ''), 0, 120)]);
            return self::loadMeeting($id);
        });
        Response::success($out, 'Decision added as task', 201);
    }

    public function closeMeeting(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $m = Database::fetch('SELECT * FROM meetings WHERE id = ? FOR UPDATE', [$id]);
            if (!$m) throw AppException::notFound('Meeting');
            $me = self::assertHead($request);
            if (!self::isManager($request) && (int)$m['created_by'] !== (int)$request->user['user_id'] && (!$me || (int)$me['id'] !== (int)$m['chair_staff_id'])) {
                throw AppException::forbidden('Only the chair, author or a task manager closes this meeting.');
            }
            if ($m['status'] !== 'open') throw AppException::invalidState('Not open.');
            Database::execute("UPDATE meetings SET status = 'closed' WHERE id = ?", [$id]);
            Audit::log($request, 'meeting_closed', 'meetings', $id);
        });
        Response::success(self::loadMeeting($id), 'Closed');
    }

    /** One decision → a task for its owner, linked to the meeting. */
    private static function addAction(Request $request, int $meetingId, array $a, string $key, ?array $me): void
    {
        $decision = trim((string)($a['decision'] ?? ''));
        $owner = (int)($a['owner_staff_id'] ?? 0);
        $due = $a['due_date'] ?? null;
        if ($decision === '') throw AppException::validation([$key => 'Write the decision']);
        $s = Database::fetch('SELECT id, name, department, supervisor_id FROM staff WHERE id = ? AND is_active = 1', [$owner]);
        if (!$s) throw AppException::validation([$key => 'Choose who owns it']);
        if ($due !== null && $due !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$due)) throw AppException::validation([$key => 'Due date YYYY-MM-DD']);
        $head = $me['id'] ?? ($s['supervisor_id'] !== null ? (int)$s['supervisor_id'] : null);
        $taskId = Database::insert('tasks', ['task_no' => Sequence::next('task'), 'title' => mb_substr($decision, 0, 190), 'department' => $s['department'], 'head_staff_id' => $head,
            'worker_staff_id' => $owner, 'reviewer_staff_id' => $head !== $owner ? $head : ($s['supervisor_id'] !== null ? (int)$s['supervisor_id'] : null),
            'due_date' => $due ?: null, 'ref_type' => 'meeting', 'ref_id' => $meetingId, 'created_by' => (int)$request->user['user_id']]);
        Database::insert('task_updates', ['task_id' => $taskId, 'kind' => 'status', 'note' => 'From a meeting decision', 'new_value' => 'pending', 'user_id' => (int)$request->user['user_id']]);
        Database::insert('meeting_actions', ['meeting_id' => $meetingId, 'decision' => mb_substr($decision, 0, 255), 'owner_staff_id' => $owner, 'due_date' => $due ?: null, 'task_id' => $taskId]);
    }

    public static function loadMeeting(int $id): array
    {
        $m = Database::fetch('SELECT m.*, c.name AS chair_name FROM meetings m LEFT JOIN staff c ON c.id = m.chair_staff_id WHERE m.id = ?', [$id]);
        if (!$m) throw AppException::notFound('Meeting');
        $m = Cast::row($m, [], [], ['chair_staff_id', 'previous_meeting_id', 'created_by']);
        $ids = $m['attendee_ids'] ? array_map('intval', explode(',', $m['attendee_ids'])) : [];
        $m['attendees'] = $ids ? Database::fetchAll('SELECT id, name FROM staff WHERE id IN (' . Database::placeholders($ids) . ') ORDER BY name', $ids) : [];
        $m['actions'] = self::actions($id);
        // The previous meeting's actions and where they stand (RPT-02).
        $m['previous'] = $m['previous_meeting_id'] ? ['id' => $m['previous_meeting_id'], 'meeting_no' => Database::value('SELECT meeting_no FROM meetings WHERE id = ?', [$m['previous_meeting_id']]),
            'actions' => self::actions((int)$m['previous_meeting_id'])] : null;
        return $m;
    }

    private static function actions(int $meetingId): array
    {
        return Cast::rows(Database::fetchAll('SELECT a.*, s.name AS owner_name, t.task_no, t.status AS task_status, t.due_date AS task_due,
                                                     (t.due_date < CURDATE() AND t.status IN (\'pending\',\'in_progress\',\'returned\',\'reported_done\')) AS overdue
                                                FROM meeting_actions a JOIN staff s ON s.id = a.owner_staff_id LEFT JOIN tasks t ON t.id = a.task_id WHERE a.meeting_id = ? ORDER BY a.id', [$meetingId]),
            [], ['overdue'], ['meeting_id', 'owner_staff_id', 'task_id']);
    }

    private static function isManager(Request $request): bool
    {
        return ($request->user['role'] ?? '') === 'owner' || Permission::can($request->user, 'tasks.manage');
    }

    private static function isHeadOrManager(Request $request): bool
    {
        if (self::isManager($request)) return true;
        $me = StaffController::forUser((int)$request->user['user_id']);
        return $me !== null && (bool)Database::value('SELECT 1 FROM staff WHERE supervisor_id = ? AND is_active = 1 LIMIT 1', [(int)$me['id']]);
    }

    /** A department head — someone others report to — or a task manager. @return array|null the signed-in staff row */
    private static function assertHead(Request $request): ?array
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        if (self::isManager($request)) return $me;
        if ($me && Database::value('SELECT 1 FROM staff WHERE supervisor_id = ? AND is_active = 1 LIMIT 1', [(int)$me['id']])) return $me;
        throw AppException::forbidden('Only a department head makes reports and holds meetings.');
    }

    private static function lockReport(Request $request, int $id, bool $mustBeHead): array
    {
        $r = Database::fetch('SELECT * FROM team_reports WHERE id = ? FOR UPDATE', [$id]);
        if (!$r) throw AppException::notFound('Report');
        if ($mustBeHead) {
            $me = StaffController::forUser((int)$request->user['user_id']);
            $isHead = $me && (int)$me['id'] === (int)$r['head_staff_id'];
            if (!$isHead && !self::isManager($request) && (int)$r['created_by'] !== (int)$request->user['user_id']) throw AppException::forbidden('Only the head works on this report.');
        }
        return $r;
    }

    public static function loadReport(int $id): array
    {
        $r = Database::fetch('SELECT r.*, h.name AS head_name, u.name AS reviewed_by_name FROM team_reports r LEFT JOIN staff h ON h.id = r.head_staff_id LEFT JOIN users u ON u.user_id = r.reviewed_by WHERE r.id = ?', [$id]);
        if (!$r) throw AppException::notFound('Report');
        $r = Cast::row($r, [], [], ['head_staff_id', 'reviewed_by', 'created_by']);
        $r['facts'] = json_decode((string)$r['facts'], true);
        return $r;
    }

    /** day: that day; week: Monday to Sunday; month: the calendar month. */
    public static function range(string $period, string $date): array
    {
        $t = strtotime($date);
        if ($period === 'day') return [date('Y-m-d', $t), date('Y-m-d', $t)];
        if ($period === 'week') { $mon = strtotime('monday this week', $t); return [date('Y-m-d', $mon), date('Y-m-d', strtotime('+6 days', $mon))]; }
        return [date('Y-m-01', $t), date('Y-m-t', $t)];
    }
}
