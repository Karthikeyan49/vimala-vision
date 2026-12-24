<?php
declare(strict_types=1);

/**
 * Phase 5 CRM pipeline, stage-time, and lost-reason reports (C1).
 * Exposed via ReportController catalog under group `sales`.
 */

$crmStaffUserId = static function (Request $r): ?int {
    $sid = (int)$r->query('staff_id', 0);
    if ($sid <= 0) return null;
    $uid = Database::value('SELECT user_id FROM staff WHERE id = ?', [$sid]);
    return $uid ? (int)$uid : -1; // -1 filters out rows if staff has no login
};

$crmBucketInit = static function (string $key, string $staff, string $office): array {
    return [
        '_key'            => $key,
        'staff'           => $staff,
        'office'          => $office,
        'leads'           => 0,
        'opportunities'   => 0,
        'visits'          => 0,
        'meetings'        => 0,
        'samples'         => 0,
        'followups'       => 0,
        'interested'      => 0,
        'won'             => 0,
        'lost'            => 0,
        'avg_stage_hours' => null,
        '_sec_sum'        => 0.0,
        '_sec_cnt'        => 0,
        '_reasons'        => [],
    ];
};

$crmResolveKey = static function (string $groupBy, int $uid, string $uname, int $lid, string $lname): array {
    if ($groupBy === 'office') {
        return ["loc:$lid", 'All staff', $lname ?: 'Unassigned'];
    }
    if ($groupBy === 'staff') {
        return ["usr:$uid", $uname ?: 'Unassigned', 'All offices'];
    }
    return ["usr:$uid|loc:$lid", $uname ?: 'Unassigned', $lname ?: 'Unassigned'];
};

return [
    'crm_pipeline' => [
        'sales',
        'CRM pipeline by staff & office',
        'Leads, visits, meetings, samples presented, follow-ups, interested, won, lost reasons and average time in stage by staff, office and period',
        'leads.view',
        function (Request $r, array $f) use ($crmStaffUserId, $crmBucketInit, $crmResolveKey): array {
            $fromDt  = $f['from'] . ' 00:00:00';
            $toDt    = $f['to'] . ' 23:59:59';
            $season  = trim((string)$r->query('season', ''));
            $userId  = (int)$r->query('user_id', 0) ?: $crmStaffUserId($r);
            $groupBy = in_array((string)$r->query('group_by', ''), ['office', 'staff', ''], true)
                ? (string)$r->query('group_by', '')
                : '';

            $buckets = [];
            $touch = static function (string $k, string $sname, string $oname) use (&$buckets, $crmBucketInit): void {
                if (!isset($buckets[$k])) {
                    $buckets[$k] = $crmBucketInit($k, $sname, $oname);
                }
            };

            // 1. Opportunities & current stages / lost reasons in period
            $p1 = [$fromDt, $toDt, $fromDt, $toDt, $fromDt, $toDt];
            $w1 = '';
            if ($season !== '') {
                $w1 .= ' AND o.season = ?';
                $p1[] = $season;
            }
            if ($userId !== null) {
                $w1 .= ' AND o.owner_user_id = ?';
                $p1[] = $userId;
            }
            $w1 .= ReportController::loc($f, 'COALESCE(o.location_id, ld.location_id)', $p1);

            $opps = Database::fetchAll(
                "SELECT o.id, o.lead_id, o.stage, o.lost_reason,
                        COALESCE(o.owner_user_id, ld.owner_user_id, 0) AS uid,
                        COALESCE(u.name, 'Unassigned') AS staff_name,
                        COALESCE(o.location_id, ld.location_id, 0) AS lid,
                        COALESCE(loc.name, 'Unassigned') AS office_name
                   FROM lead_opportunities o
                   JOIN leads ld ON ld.id = o.lead_id
                   LEFT JOIN users u ON u.user_id = COALESCE(o.owner_user_id, ld.owner_user_id)
                   LEFT JOIN locations loc ON loc.id = COALESCE(o.location_id, ld.location_id)
                  WHERE (o.created_at BETWEEN ? AND ? OR o.stage_changed_at BETWEEN ? AND ? OR o.closed_at BETWEEN ? AND ?)$w1",
                $p1
            );

            $seenLeads = [];
            foreach ($opps as $o) {
                [$k, $sn, $on] = $crmResolveKey($groupBy, (int)$o['uid'], (string)$o['staff_name'], (int)$o['lid'], (string)$o['office_name']);
                $touch($k, $sn, $on);
                $buckets[$k]['opportunities']++;
                $leadKey = $k . ':' . (int)$o['lead_id'];
                if (!isset($seenLeads[$leadKey])) {
                    $seenLeads[$leadKey] = true;
                    $buckets[$k]['leads']++;
                }
                if ($o['stage'] === 'interested') $buckets[$k]['interested']++;
                if ($o['stage'] === 'won')        $buckets[$k]['won']++;
                if ($o['stage'] === 'lost') {
                    $buckets[$k]['lost']++;
                    $rsn = trim((string)($o['lost_reason'] ?? ''));
                    if ($rsn !== '') {
                        $buckets[$k]['_reasons'][$rsn] = ($buckets[$k]['_reasons'][$rsn] ?? 0) + 1;
                    }
                }
            }

            // 2. Field visits in period
            $p2 = [$fromDt, $toDt];
            $w2 = '';
            if ($season !== '') {
                $w2 .= ' AND (o.season = ? OR o.id IS NULL)';
                $p2[] = $season;
            }
            if ($userId !== null) {
                $w2 .= ' AND COALESCE(s.user_id, o.owner_user_id) = ?';
                $p2[] = $userId;
            }
            $w2 .= ReportController::loc($f, 'COALESCE(o.location_id, ld.location_id, s.location_id)', $p2);

            $visits = Database::fetchAll(
                "SELECT fv.id,
                        COALESCE(s.user_id, o.owner_user_id, 0) AS uid,
                        COALESCE(s.name, u.name, 'Unassigned') AS staff_name,
                        COALESCE(o.location_id, ld.location_id, s.location_id, 0) AS lid,
                        COALESCE(loc.name, 'Unassigned') AS office_name
                   FROM field_visits fv
                   LEFT JOIN staff s ON s.id = fv.staff_id
                   LEFT JOIN lead_opportunities o ON o.id = fv.opportunity_id
                   LEFT JOIN leads ld ON ld.id = COALESCE(fv.lead_id, o.lead_id)
                   LEFT JOIN users u ON u.user_id = COALESCE(s.user_id, o.owner_user_id)
                   LEFT JOIN locations loc ON loc.id = COALESCE(o.location_id, ld.location_id, s.location_id)
                  WHERE fv.visited_at BETWEEN ? AND ?$w2",
                $p2
            );
            foreach ($visits as $v) {
                [$k, $sn, $on] = $crmResolveKey($groupBy, (int)$v['uid'], (string)$v['staff_name'], (int)$v['lid'], (string)$v['office_name']);
                $touch($k, $sn, $on);
                $buckets[$k]['visits']++;
            }

            // 3. Opportunity timeline events (meetings, samples shown, followups, stage durations)
            $p3 = [$fromDt, $toDt];
            $w3 = '';
            if ($season !== '') {
                $w3 .= ' AND o.season = ?';
                $p3[] = $season;
            }
            if ($userId !== null) {
                $w3 .= ' AND COALESCE(e.by_user_id, o.owner_user_id) = ?';
                $p3[] = $userId;
            }
            $w3 .= ReportController::loc($f, 'COALESCE(o.location_id, ld.location_id)', $p3);

            $events = Database::fetchAll(
                "SELECT e.event_type, e.to_stage, e.seconds_in_from,
                        COALESCE(e.by_user_id, o.owner_user_id, 0) AS uid,
                        COALESCE(u.name, 'Unassigned') AS staff_name,
                        COALESCE(o.location_id, ld.location_id, 0) AS lid,
                        COALESCE(loc.name, 'Unassigned') AS office_name
                   FROM lead_opportunity_events e
                   JOIN lead_opportunities o ON o.id = e.opportunity_id
                   JOIN leads ld ON ld.id = o.lead_id
                   LEFT JOIN users u ON u.user_id = COALESCE(e.by_user_id, o.owner_user_id)
                   LEFT JOIN locations loc ON loc.id = COALESCE(o.location_id, ld.location_id)
                  WHERE e.at BETWEEN ? AND ?$w3",
                $p3
            );
            foreach ($events as $e) {
                [$k, $sn, $on] = $crmResolveKey($groupBy, (int)$e['uid'], (string)$e['staff_name'], (int)$e['lid'], (string)$e['office_name']);
                $touch($k, $sn, $on);
                if ($e['event_type'] === 'meeting' || $e['to_stage'] === 'meeting_planned') {
                    $buckets[$k]['meetings']++;
                }
                if ($e['event_type'] === 'sample_shown' || $e['to_stage'] === 'samples_presented') {
                    $buckets[$k]['samples']++;
                }
                if ($e['event_type'] === 'followup') {
                    $buckets[$k]['followups']++;
                }
                if ($e['seconds_in_from'] !== null) {
                    $buckets[$k]['_sec_sum'] += (float)$e['seconds_in_from'];
                    $buckets[$k]['_sec_cnt']++;
                }
            }

            // 4. Lead call/follow-up contact attempts in period
            $p4 = [$fromDt, $toDt];
            $w4 = '';
            if ($season !== '') {
                $w4 .= ' AND EXISTS (SELECT 1 FROM lead_opportunities o WHERE o.lead_id = ld.id AND o.season = ?)';
                $p4[] = $season;
            }
            if ($userId !== null) {
                $w4 .= ' AND COALESCE(ca.created_by, ld.owner_user_id) = ?';
                $p4[] = $userId;
            }
            $w4 .= ReportController::loc($f, 'ld.location_id', $p4);
            $attempts = Database::fetchAll(
                "SELECT ca.id,
                        COALESCE(ca.created_by, ld.owner_user_id, 0) AS uid,
                        COALESCE(u.name, 'Unassigned') AS staff_name,
                        COALESCE(ld.location_id, 0) AS lid,
                        COALESCE(loc.name, 'Unassigned') AS office_name
                   FROM contact_attempts ca
                   JOIN leads ld ON ld.id = ca.ref_id AND ca.ref_type = 'lead'
                   LEFT JOIN users u ON u.user_id = COALESCE(ca.created_by, ld.owner_user_id)
                   LEFT JOIN locations loc ON loc.id = ld.location_id
                  WHERE ca.created_at BETWEEN ? AND ?$w4",
                $p4
            );
            foreach ($attempts as $a) {
                [$k, $sn, $on] = $crmResolveKey($groupBy, (int)$a['uid'], (string)$a['staff_name'], (int)$a['lid'], (string)$a['office_name']);
                $touch($k, $sn, $on);
                $buckets[$k]['followups']++;
            }

            $rows = [];
            foreach ($buckets as $b) {
                $reasons = [];
                foreach ($b['_reasons'] as $rText => $cnt) {
                    $reasons[] = "$rText ($cnt)";
                }
                $rows[] = [
                    'staff'           => $b['staff'],
                    'office'          => $b['office'],
                    'leads'           => $b['leads'],
                    'opportunities'   => $b['opportunities'],
                    'visits'          => $b['visits'],
                    'meetings'        => $b['meetings'],
                    'samples'         => $b['samples'],
                    'followups'       => $b['followups'],
                    'interested'      => $b['interested'],
                    'won'             => $b['won'],
                    'lost'            => $b['lost'],
                    'lost_reasons'    => implode('; ', $reasons) ?: '—',
                    'avg_stage_hours' => $b['_sec_cnt'] > 0 ? round($b['_sec_sum'] / $b['_sec_cnt'] / 3600.0, 2) : null,
                ];
            }
            usort($rows, static fn($a, $b) => [$a['office'], $a['staff']] <=> [$b['office'], $b['staff']]);

            $sum = static fn(string $col) => (int)array_sum(array_column($rows, $col));
            return ReportController::out([
                ReportController::col('staff', 'Staff'),
                ReportController::col('office', 'Office'),
                ReportController::col('leads', 'Leads', 'number'),
                ReportController::col('opportunities', 'Opportunities', 'number'),
                ReportController::col('visits', 'Visits', 'number'),
                ReportController::col('meetings', 'Meetings', 'number'),
                ReportController::col('samples', 'Samples shown', 'number'),
                ReportController::col('followups', 'Follow-ups', 'number'),
                ReportController::col('interested', 'Interested', 'number'),
                ReportController::col('won', 'Won', 'number'),
                ReportController::col('lost', 'Lost', 'number'),
                ReportController::col('lost_reasons', 'Lost reasons'),
                ReportController::col('avg_stage_hours', 'Avg hrs/stage', 'number'),
            ], $rows, [
                'leads'         => $sum('leads'),
                'opportunities' => $sum('opportunities'),
                'visits'        => $sum('visits'),
                'meetings'      => $sum('meetings'),
                'samples'       => $sum('samples'),
                'followups'     => $sum('followups'),
                'interested'    => $sum('interested'),
                'won'           => $sum('won'),
                'lost'          => $sum('lost'),
            ]);
        },
        'period',
    ],

    'crm_stage_times' => [
        'sales',
        'CRM stage duration & lost reasons',
        'Time spent in each pipeline stage and lost reasons across staff, office, season and period',
        'leads.view',
        function (Request $r, array $f) use ($crmStaffUserId): array {
            $fromDt = $f['from'] . ' 00:00:00';
            $toDt   = $f['to'] . ' 23:59:59';
            $season = trim((string)$r->query('season', ''));
            $userId = (int)$r->query('user_id', 0) ?: $crmStaffUserId($r);

            $p = [$fromDt, $toDt];
            $w = '';
            if ($season !== '') {
                $w .= ' AND o.season = ?';
                $p[] = $season;
            }
            if ($userId !== null) {
                $w .= ' AND COALESCE(e.by_user_id, o.owner_user_id) = ?';
                $p[] = $userId;
            }
            $w .= ReportController::loc($f, 'COALESCE(o.location_id, ld.location_id)', $p);

            $rows = Database::fetchAll(
                "SELECT e.from_stage AS stage,
                        COALESCE(u.name, 'Unassigned') AS staff,
                        COALESCE(loc.name, 'Unassigned') AS office,
                        o.season,
                        COUNT(*) AS transitions,
                        ROUND(AVG(e.seconds_in_from) / 3600.0, 2) AS avg_hours,
                        ROUND(AVG(e.seconds_in_from) / 86400.0, 2) AS avg_days,
                        MAX(ROUND(e.seconds_in_from / 3600.0, 2)) AS max_hours,
                        GROUP_CONCAT(DISTINCT NULLIF(IF(e.to_stage = 'lost', COALESCE(o.lost_reason, e.note), NULL), '') SEPARATOR '; ') AS lost_reasons
                   FROM lead_opportunity_events e
                   JOIN lead_opportunities o ON o.id = e.opportunity_id
                   JOIN leads ld ON ld.id = o.lead_id
                   LEFT JOIN users u ON u.user_id = COALESCE(e.by_user_id, o.owner_user_id)
                   LEFT JOIN locations loc ON loc.id = COALESCE(o.location_id, ld.location_id)
                  WHERE e.from_stage IS NOT NULL AND e.seconds_in_from IS NOT NULL
                    AND e.at BETWEEN ? AND ?$w
                  GROUP BY e.from_stage, u.name, loc.name, o.season
                  ORDER BY o.season DESC, FIELD(e.from_stage,'new','contacted','meeting_planned','samples_presented','quotation','interested','won','lost'), office, staff",
                $p
            );

            foreach ($rows as &$row) {
                $row['lost_reasons'] = ($row['lost_reasons'] ?? '') !== '' ? $row['lost_reasons'] : '—';
            }
            unset($row);

            return ReportController::out([
                ReportController::col('stage', 'Stage left'),
                ReportController::col('staff', 'Staff'),
                ReportController::col('office', 'Office'),
                ReportController::col('season', 'Season'),
                ReportController::col('transitions', 'Transitions', 'number'),
                ReportController::col('avg_hours', 'Avg hours', 'number'),
                ReportController::col('avg_days', 'Avg days', 'number'),
                ReportController::col('max_hours', 'Max hours', 'number'),
                ReportController::col('lost_reasons', 'Lost reasons (if lost)'),
            ], $rows, [
                'transitions' => (int)array_sum(array_column($rows, 'transitions')),
            ]);
        },
        'period',
    ],
];
