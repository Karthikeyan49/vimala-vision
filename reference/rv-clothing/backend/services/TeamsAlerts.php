<?php
declare(strict_types=1);

/**
 * Teams & HR live alerts (GA4B-17 / D-B5 / D-38).
 *
 * Computes permission- and location-scoped alerts for the header bell (NotificationController)
 * and Staff phone app (StaffToday):
 *   - Checklists waiting verification & yesterday's missed runs
 *   - Overdue & waiting-check tasks
 *   - Pending / escalated work requests waiting for this user's decision
 *   - Overdue leads & season opportunities
 *   - Overdue sample kits & pending sample write-off approvals
 *   - Campaigns waiting approval
 *   - Submitted head reports waiting review
 */
final class TeamsAlerts
{
    /**
     * Return alerts in NotificationController's internal shape:
     *   [ ['key', 'type', 'title', 'text', 'url', 'time'], ... ]
     */
    public static function forUser(Request $request): array
    {
        $u = $request->user;
        $uid = (int)($u['user_id'] ?? 0);
        if ($uid <= 0) return [];

        $can = fn(string $p): bool => Permission::can($u, $p);
        $isOwner = Approvals::ownerSelfApproves($u);
        $me = StaffController::forUser($uid);
        $sid = $me ? (int)$me['id'] : 0;
        $today = date('Y-m-d');

        $out = [];
        $add = function (string $key, string $type, string $title, string $text, string $url, ?string $time = null) use (&$out): void {
            $out[] = ['key' => $key, 'type' => $type, 'title' => $title, 'text' => $text, 'url' => $url, 'time' => $time];
        };

        // 1. Checklists waiting verification & yesterday's missed runs
        if ($can('checklists.verify') || $can('checklists.manage')) {
            $allCl = $can('checklists.manage');
            $sp = [];
            if ($allCl) {
                $scopeSql = Scope::sql($u, 'COALESCE(s.location_id, t.location_id)', $sp);
            } else {
                $scopeSql = ' AND s.supervisor_id = ?';
                $sp[] = $sid;
            }
            $ownSql = ($sid > 0 && !$isOwner) ? ' AND r.staff_id <> ' . $sid : '';

            $toVerify = (int)Database::value(
                "SELECT COUNT(*) FROM checklist_runs r
                   JOIN checklist_templates t ON t.id = r.template_id
                   JOIN staff s ON s.id = r.staff_id
                  WHERE r.status = 'done'$scopeSql$ownSql",
                $sp
            );
            if ($toVerify > 0) {
                $add(
                    "cl_verify:$toVerify:$today",
                    'checklist_verify',
                    'Checklists waiting verification',
                    "$toVerify finished checklist" . ($toVerify === 1 ? ' waits' : 's wait') . ' for supervisor sign-off',
                    '/teams/checklists'
                );
            }

            $missedYest = (int)Database::value(
                "SELECT COUNT(*) FROM checklist_runs r
                   JOIN checklist_templates t ON t.id = r.template_id
                   JOIN staff s ON s.id = r.staff_id
                  WHERE r.status = 'missed' AND r.run_date = DATE_SUB(CURDATE(), INTERVAL 1 DAY)$scopeSql",
                $sp
            );
            if ($missedYest > 0) {
                $add(
                    "cl_missed:$missedYest:$today",
                    'checklist_missed',
                    "Yesterday's missed checklists",
                    "$missedYest checklist" . ($missedYest === 1 ? ' was' : 's were') . ' missed yesterday',
                    '/teams/checklists?tab=history&status=missed'
                );
            }
        }

        // 2. Tasks overdue & waiting check
        if ($can('tasks.do') || $can('tasks.manage')) {
            $manageTasks = $can('tasks.manage');
            if ($sid > 0) {
                $overdueMine = (int)Database::value(
                    "SELECT COUNT(*) FROM tasks t
                      WHERE t.status IN ('pending','in_progress','returned','reported_done')
                        AND t.due_date < CURDATE()
                        AND (t.worker_staff_id = ? OR EXISTS (SELECT 1 FROM task_members m WHERE m.task_id = t.id AND m.staff_id = ?))",
                    [$sid, $sid]
                );
                if ($overdueMine > 0) {
                    $add(
                        "task_overdue_mine:$overdueMine:$today",
                        'task_overdue',
                        'Overdue tasks',
                        "$overdueMine assigned task" . ($overdueMine === 1 ? ' is' : 's are') . ' past due date',
                        '/teams/tasks?tab=tasks&overdue=1'
                    );
                }
                $toCheckSql = $isOwner
                    ? "SELECT COUNT(*) FROM tasks t
                        WHERE t.status = 'reported_done'
                          AND (t.worker_staff_id = ? OR t.reviewer_staff_id = ? OR (t.reviewer_staff_id IS NULL AND t.head_staff_id = ?))"
                    : "SELECT COUNT(*) FROM tasks t
                        WHERE t.status = 'reported_done' AND t.worker_staff_id <> ?
                          AND (t.reviewer_staff_id = ? OR (t.reviewer_staff_id IS NULL AND t.head_staff_id = ?))";
                $toCheck = (int)Database::value($toCheckSql, [$sid, $sid, $sid]);
                if ($toCheck > 0) {
                    $add(
                        "task_check:$toCheck",
                        'task_check',
                        'Tasks waiting your check',
                        "$toCheck reported task" . ($toCheck === 1 ? ' waits' : 's wait') . ' for verification',
                        '/teams/tasks?tab=tasks&status=reported'
                    );
                }
            } elseif ($manageTasks) {
                $overdueAll = (int)Database::value(
                    "SELECT COUNT(*) FROM tasks t WHERE t.status IN ('pending','in_progress','returned','reported_done') AND t.due_date < CURDATE()"
                );
                if ($overdueAll > 0) {
                    $add(
                        "task_overdue_all:$overdueAll:$today",
                        'task_overdue',
                        'Overdue team tasks',
                        "$overdueAll team task" . ($overdueAll === 1 ? ' is' : 's are') . ' past due date',
                        '/teams/tasks?tab=tasks&view=all&overdue=1'
                    );
                }
                $toCheckAll = (int)Database::value("SELECT COUNT(*) FROM tasks WHERE status = 'reported_done'");
                if ($toCheckAll > 0) {
                    $add(
                        "task_check_all:$toCheckAll",
                        'task_check',
                        'Tasks waiting check',
                        "$toCheckAll reported task" . ($toCheckAll === 1 ? ' waits' : 's wait') . ' for verification',
                        '/teams/tasks?tab=tasks&view=all&status=reported'
                    );
                }
            }

            // 3. Work requests waiting for decision (includes Owner escalations even without staff row)
            $wrCount = (int)Database::value(
                "SELECT COUNT(*) FROM work_requests r
                  WHERE r.status = 'pending' AND (r.decision_staff_id = ?" . ($isOwner ? ' OR r.escalated = 1' : '') . ')',
                [$sid]
            );
            if ($wrCount > 0) {
                $add(
                    "wr_decide:$wrCount",
                    'work_request',
                    'Work requests to decide',
                    "$wrCount work request" . ($wrCount === 1 ? ' waits' : 's wait') . ' for approval',
                    '/teams/tasks?tab=requests&view=to_decide'
                );
            }
        }

        // 4. Overdue leads & season opportunities
        if ($can('leads.view')) {
            $lp = [];
            $lScope = self::nullableScopeSql($u, 'l.location_id', $lp);
            $ownerOnly = ($isOwner || $can('leads.manage')) ? '' : ' AND l.owner_user_id = ?';
            if ($ownerOnly !== '') $lp[] = $uid;
            $overdueLeads = (int)Database::value(
                "SELECT COUNT(*) FROM leads l
                  WHERE l.stage NOT IN ('won','lost') AND l.next_followup IS NOT NULL AND l.next_followup < CURDATE()$lScope$ownerOnly",
                $lp
            );
            if ($overdueLeads > 0) {
                $add(
                    "lead_overdue:$overdueLeads:$today",
                    'lead_overdue',
                    'Overdue lead follow-ups',
                    "$overdueLeads lead" . ($overdueLeads === 1 ? ' is' : 's are') . ' past follow-up date',
                    '/teams/leads'
                );
            }

            $op = [];
            $oScope = self::nullableScopeSql($u, 'o.location_id', $op);
            $oOwner = ($isOwner || $can('leads.manage')) ? '' : ' AND o.owner_user_id = ?';
            if ($oOwner !== '') $op[] = $uid;
            $overdueOpps = (int)Database::value(
                "SELECT COUNT(*) FROM lead_opportunities o
                  WHERE o.stage NOT IN ('won','lost') AND o.next_action_date IS NOT NULL AND o.next_action_date < CURDATE()$oScope$oOwner",
                $op
            );
            if ($overdueOpps > 0) {
                $add(
                    "opp_overdue:$overdueOpps:$today",
                    'opp_overdue',
                    'Overdue season opportunities',
                    "$overdueOpps season opportunit" . ($overdueOpps === 1 ? 'y is' : 'ies are') . ' past next-action date',
                    '/teams/leads?tab=opportunities'
                );
            }
        }

        // 5. Overdue sample kits & pending write-off approvals
        if ($can('samples.view')) {
            $sp = [];
            $skScope = Scope::sql($u, 'sk.location_id', $sp);
            $overdueKits = (int)Database::value(
                "SELECT COUNT(*) FROM sample_kits sk
                  WHERE sk.status = 'out' AND sk.expected_return_date IS NOT NULL AND sk.expected_return_date < CURDATE()$skScope",
                $sp
            );
            if ($overdueKits > 0) {
                $add(
                    "sk_overdue:$overdueKits:$today",
                    'sample_kit_overdue',
                    'Overdue sample kits',
                    "$overdueKits sample kit" . ($overdueKits === 1 ? ' is' : 's are') . ' past expected return date',
                    '/teams/sample-kits?status=out'
                );
            }
        }
        if ($can('samples.approve')) {
            $sp = $isOwner ? [] : [$uid];
            $ownWoSql = $isOwner ? '' : ' AND (m.requested_by IS NULL OR m.requested_by <> ?)';
            $skScope = Scope::sql($u, 'sk.location_id', $sp);
            $pendingWo = (int)Database::value(
                "SELECT COUNT(*) FROM sample_kit_moves m
                   JOIN sample_kits sk ON sk.id = m.kit_id
                  WHERE m.move_type = 'written_off' AND m.approval_status = 'pending_approval'$ownWoSql$skScope",
                $sp
            );
            if ($pendingWo > 0) {
                $add(
                    "sk_wo:$pendingWo",
                    'sample_write_off',
                    'Sample write-offs to approve',
                    "$pendingWo sample write-off request" . ($pendingWo === 1 ? ' waits' : 's wait') . ' for approval',
                    '/teams/sample-kits?status=pending_approvals'
                );
            }
        }

        // 6. Campaigns waiting approval (two-person rule for non-owners: created_by != uid)
        if ($can('campaigns.approve')) {
            $pendingCamps = $isOwner
                ? (int)Database::value("SELECT COUNT(*) FROM campaigns WHERE status = 'pending_approval'")
                : (int)Database::value(
                    "SELECT COUNT(*) FROM campaigns WHERE status = 'pending_approval' AND created_by <> ?",
                    [$uid]
                );
            if ($pendingCamps > 0) {
                $add(
                    "camp_apr:$pendingCamps",
                    'campaign_approval',
                    'Campaigns waiting approval',
                    "$pendingCamps marketing campaign" . ($pendingCamps === 1 ? ' waits' : 's wait') . ' for approval',
                    '/teams/campaigns?status=pending_approval'
                );
            }
        }

        // 7. Submitted head reports waiting review
        if ($isOwner || $can('tasks.manage')) {
            $rp = [];
            $notOwn = ($sid > 0 && !$isOwner) ? ' AND (head_staff_id IS NULL OR head_staff_id <> ?)' : '';
            if ($notOwn !== '') $rp[] = $sid;
            $submittedReports = (int)Database::value(
                "SELECT COUNT(*) FROM team_reports WHERE status = 'submitted'$notOwn",
                $rp
            );
            if ($submittedReports > 0) {
                $add(
                    "hrp_review:$submittedReports",
                    'head_report',
                    'Head reports waiting review',
                    "$submittedReports submitted head report" . ($submittedReports === 1 ? ' waits' : 's wait') . ' for sign-off',
                    '/teams/reports?status=submitted'
                );
            }
        }

        return $out;
    }

    private static function nullableScopeSql(array $user, string $col, array &$params): string
    {
        $ids = Scope::locations($user);
        if ($ids === null) return '';
        if (!$ids) return " AND $col IS NULL";
        array_push($params, ...$ids);
        return " AND ($col IS NULL OR $col IN (" . Database::placeholders($ids) . '))';
    }
}
