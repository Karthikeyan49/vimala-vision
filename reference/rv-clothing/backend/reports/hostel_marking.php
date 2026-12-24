<?php
declare(strict_types=1);

/**
 * V3-2 Hostel dhobi marking work report (docs/BRIEF-V3-PLAN.md §4), plugged into
 * the Reports Hub (group "sales"). Contract: backend/reports/README.md.
 */
return [
    'dhobi_marking' => ['sales', 'Dhobi marking work', 'Inside and outside dhobi marking jobs by method and worker: pieces, done, pending, marking cost and overdue', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'] . ' 00:00:00', $f['to'] . ' 23:59:59'];
            $sql = "SELECT j.method,
                           COALESCE(op.name, IF(j.worker_type = 'outside', 'Outside shop', 'Our staff')) AS worker,
                           COUNT(*) AS jobs,
                           ROUND(SUM(j.qty), 3) AS pieces,
                           ROUND(SUM(CASE WHEN j.status IN ('stitched', 'checked') THEN j.qty ELSE COALESCE(j.returned_qty, 0) END), 3) AS done,
                           ROUND(SUM(CASE WHEN j.status IN ('to_do', 'sent_out') THEN GREATEST(j.qty - COALESCE(j.returned_qty, 0), 0) ELSE 0 END), 3) AS pending,
                           ROUND(SUM(COALESCE(j.cost, 0)), 2) AS cost,
                           SUM(CASE WHEN j.status = 'sent_out' AND j.expected_back IS NOT NULL AND j.expected_back < CURDATE() THEN 1 ELSE 0 END) AS overdue
                      FROM stitch_jobs j
                      JOIN item_variants v ON v.id = j.variant_id
                      JOIN items i ON i.id = v.item_id
                      LEFT JOIN parties op ON op.id = j.outside_party_id
                     WHERE j.status <> 'cancelled'
                       AND j.created_at BETWEEN ? AND ?";
            if (!empty($f['school_id'])) { $sql .= ' AND j.school_id = ?'; $p[] = (int)$f['school_id']; }
            if (!empty($f['party_id'])) { $sql .= ' AND j.outside_party_id = ?'; $p[] = (int)$f['party_id']; }
            if (!empty($f['item_id'])) { $sql .= ' AND i.id = ?'; $p[] = (int)$f['item_id']; }
            if (!empty($f['category'])) { $sql .= ' AND i.item_type = ?'; $p[] = $f['category']; }
            $sql .= ReportController::loc($f, 'j.location_id', $p)
                . " GROUP BY j.method, worker ORDER BY j.method, worker";
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $rawMethod = (string)$x['method'];
                $x['method'] = ucfirst($rawMethod);
                $x['_open'] = '/sales/collections?tab=stitching&method=' . urlencode($rawMethod);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('method', 'Method'),
                ReportController::col('worker', 'Worker / shop'),
                ReportController::col('jobs', 'Jobs', 'number'),
                ReportController::col('pieces', 'Pieces', 'qty'),
                ReportController::col('done', 'Done', 'qty'),
                ReportController::col('pending', 'Pending', 'qty'),
                ReportController::col('cost', 'Marking cost', 'money'),
                ReportController::col('overdue', 'Overdue', 'number'),
            ], $rows, [
                'jobs' => array_sum(array_map('intval', array_column($rows, 'jobs'))),
                'pieces' => round(array_sum(array_map('floatval', array_column($rows, 'pieces'))), 3),
                'done' => round(array_sum(array_map('floatval', array_column($rows, 'done'))), 3),
                'pending' => round(array_sum(array_map('floatval', array_column($rows, 'pending'))), 3),
                'cost' => round(array_sum(array_map('floatval', array_column($rows, 'cost'))), 2),
                'overdue' => array_sum(array_map('intval', array_column($rows, 'overdue'))),
            ]);
        }, 'period'],
];
