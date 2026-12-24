<?php
declare(strict_types=1);

/**
 * Manufacturing and job-work reports (docs/ERP-GAP-ANALYSIS.md PR-f), plugged into the Reports Hub (group "production").
 * Contract: backend/reports/README.md.
 */

return [
    'challan_register' => ['production', 'Job-work challan register', 'Every challan sent to a job worker in the period, what is still pending and how old it is (rule 45: one year)', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT c.id AS challan_id, w.id AS wo_id, c.challan_no, c.issue_date, pt.name AS job_worker, l.name AS unit, w.wo_no, IF(c.purpose = 'rework', 'Rework', 'Job work') AS purpose, c.value,
                           c.status, c.ewb_no, DATEDIFF(CURDATE(), c.issue_date) AS age,
                           (SELECT COALESCE(SUM(x.qty - x.consumed_qty - x.returned_qty - x.scrap_qty), 0) FROM jobwork_challan_lines x WHERE x.challan_id = c.id) AS pending
                      FROM jobwork_challans c JOIN parties pt ON pt.id = c.party_id JOIN locations l ON l.id = c.unit_location_id JOIN work_orders w ON w.id = c.work_order_id
                     WHERE c.issue_date BETWEEN ? AND ?";
            if ($f['party_id']) { $sql .= ' AND c.party_id = ?'; $p[] = $f['party_id']; }
            $sql .= ReportController::loc($f, 'c.unit_location_id', $p) . ' ORDER BY c.issue_date DESC, c.id DESC';
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $open = $x['status'] !== 'returned';
                $x['age_days'] = $open ? (int)$x['age'] : null;
                $x['alert'] = !$open ? '' : ((int)$x['age'] > JobworkChallan::LIMIT_DAYS ? 'Past one year' : ((int)$x['age'] >= JobworkChallan::WARN_DAYS ? 'Due within ' . (JobworkChallan::LIMIT_DAYS - (int)$x['age']) . ' days' : ''));
                $x['status'] = str_replace('_', ' ', $x['status']);
                $x['_open'] = '/production/challans?open=' . (int)$x['challan_id'];
                $x['_links'] = ['wo_no' => '/production/work-orders?open=' . (int)$x['wo_id']];
                unset($x['age'], $x['challan_id'], $x['wo_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('challan_no', 'Challan'), ReportController::col('issue_date', 'Date', 'date'), ReportController::col('job_worker', 'Job worker'), ReportController::col('unit', 'Unit'),
                ReportController::col('wo_no', 'Work card'), ReportController::col('purpose', 'For'), ReportController::col('value', 'Value', 'money'), ReportController::col('pending', 'Pending qty', 'number'),
                ReportController::col('status', 'Status'), ReportController::col('age_days', 'Age (days)', 'number'), ReportController::col('alert', 'Alert'), ReportController::col('ewb_no', 'E-way bill'),
            ], $rows, ['value' => round(array_sum(array_column($rows, 'value')), 2), 'challans' => count($rows)]);
        }, 'period'],

    'itc04' => ['production', 'ITC-04 (job work)', 'Table 4: goods sent to job workers; Table 5A: goods received back against those challans', 'reports.financial',
        function (Request $r, array $f): array {
            $d = JobworkChallan::itc04($f['from'], $f['to'], $f['party_id'], $f['location_ids'] ?: ($f['restricted'] ? [] : null));
            $rows = [];
            foreach ($d['table4'] as $x) {
                $rows[] = ['table' => '4 — sent', 'challan_no' => $x['challan_no'], 'challan_date' => $x['issue_date'], 'event_date' => $x['issue_date'], 'job_worker' => $x['job_worker'],
                    'gstin' => $x['job_worker_gstin'], 'state' => $x['job_worker_state_label'], 'sent_from' => $x['sent_from'], 'supplier_doc' => $x['supplier_doc'],
                    'description' => $x['description'], 'hsn' => $x['hsn_code'], 'qty' => $x['qty'], 'uqc' => $x['uqc'],
                    'value' => $x['taxable_value'], 'nature' => 'Goods sent for job work', '_open' => '/production/challans?q=' . urlencode((string)$x['challan_no'])];
            }
            foreach ($d['table5a'] as $x) {
                $rows[] = ['table' => '5A — received back', 'challan_no' => $x['challan_no'], 'challan_date' => $x['challan_date'], 'event_date' => $x['return_date'], 'job_worker' => $x['job_worker'],
                    'gstin' => $x['job_worker_gstin'], 'state' => null, 'sent_from' => null, 'supplier_doc' => null,
                    'description' => $x['description'], 'hsn' => $x['hsn_code'], 'qty' => $x['qty'], 'uqc' => $x['uqc'], 'value' => $x['value'], 'nature' => $x['nature'],
                    '_open' => '/production/challans?q=' . urlencode((string)$x['challan_no'])];
            }
            return ReportController::out([
                ReportController::col('table', 'Table'), ReportController::col('challan_no', 'Original challan'), ReportController::col('challan_date', 'Challan date', 'date'),
                ReportController::col('event_date', 'Date', 'date'), ReportController::col('job_worker', 'Job worker'), ReportController::col('gstin', 'GSTIN'), ReportController::col('state', 'State'),
                ReportController::col('sent_from', 'Sent from'), ReportController::col('supplier_doc', 'Supplier bill/DC no. & date'),
                ReportController::col('description', 'Description of goods'), ReportController::col('hsn', 'HSN'), ReportController::col('qty', 'Quantity', 'qty'), ReportController::col('uqc', 'UQC'),
                ReportController::col('value', 'Taxable value', 'money'), ReportController::col('nature', 'Nature'),
            ], $rows, $d['totals']);
        }, 'period'],

    'cost_variance' => ['production', 'Cost variance (actual vs standard)', 'Actual cost per good piece of each work card that received pieces in the period (consumed trims, overhead and other costs included), against its standard cost', 'reports.financial',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT DISTINCT w.id FROM work_orders w JOIN wo_receipts rc ON rc.wo_id = w.id WHERE rc.received_date BETWEEN ? AND ? AND w.status <> 'cancelled'";
            if ($f['school_id']) { $sql .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $sql .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            $sql .= ReportController::loc($f, 'w.unit_location_id', $p) . ' ORDER BY w.id DESC LIMIT 300';
            $rows = [];
            foreach (Database::fetchColumn($sql, $p) as $id) {
                $c = Costing::workOrderCost((int)$id);
                $w = Database::fetch('SELECT s.name AS school, l.name AS unit FROM work_orders w JOIN locations l ON l.id = w.unit_location_id LEFT JOIN schools s ON s.id = w.school_id WHERE w.id = ?', [$id]);
                $rows[] = [
                    'wo_no' => $c['wo_no'],
                    'school' => $w['school'],
                    'style' => $c['style_name'],
                    'unit' => $w['unit'],
                    'good_pcs' => $c['good_pcs'],
                    'fabric' => $c['fabric_cost'],
                    'trims' => $c['consumed_trim_cost'],
                    'job' => $c['job_cost'],
                    'wages' => $c['wage_cost'],
                    'overhead' => $c['overhead_cost'],
                    'other' => $c['other_cost'],
                    'total' => $c['actual_total_cost'],
                    'provisional_trims' => $c['provisional_trim_cost'],
                    'actual_pp' => $c['actual_cost_per_piece'],
                    'standard_pp' => $c['standard_per_piece'],
                    'variance' => $c['actual_variance_amount'],
                    'variance_pct' => $c['actual_variance_pct'],
                    '_open' => '/production/work-orders/' . (int)$id,
                    '_links' => ['wo_no' => '/production/work-orders/' . (int)$id],
                ];
            }
            $s = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 2);
            return ReportController::out([
                ReportController::col('wo_no', 'Work card'), ReportController::col('school', 'School'), ReportController::col('style', 'Garment'), ReportController::col('unit', 'Unit'),
                ReportController::col('good_pcs', 'Good pieces', 'qty'), ReportController::col('fabric', 'Fabric', 'money'), ReportController::col('trims', 'Trims (consumed)', 'money'),
                ReportController::col('job', 'Job charge', 'money'), ReportController::col('wages', 'Stage wages', 'money'),
                ReportController::col('overhead', 'Overhead', 'money'), ReportController::col('other', 'Other cost', 'money'),
                ReportController::col('total', 'Actual total', 'money'), ReportController::col('provisional_trims', 'Trims WIP', 'money'),
                ReportController::col('actual_pp', 'Actual / piece', 'money'), ReportController::col('standard_pp', 'Standard / piece', 'money'),
                ReportController::col('variance', 'Variance', 'money'), ReportController::col('variance_pct', 'Variance %', 'pct'),
            ], $rows, [
                'fabric' => $s('fabric'), 'trims' => $s('trims'), 'job' => $s('job'), 'wages' => $s('wages'),
                'overhead' => $s('overhead'), 'other' => $s('other'), 'total' => $s('total'), 'variance' => $s('variance'),
            ], ['formula' => 'Actual total = Fabric + Consumed trims + Job charge + Stage wages + Overhead + Other cost. Unconsumed trims at unit are shown separately in Trims WIP.']);
        }, 'period'],

    'trims_consumption' => ['production', 'Trims use', 'Trims issued to units, returned and used up in the period, by trim', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT e.variant_id, v.variant_sku AS sku, CONCAT(i.name, ' (', v.variant_sku, ')') AS trim, i.uom,
                           SUM(IF(e.event = 'issue', e.qty, 0)) AS issued, SUM(IF(e.event = 'return', e.qty, 0)) AS returned, SUM(IF(e.event = 'consume', e.qty, 0)) AS used,
                           COUNT(DISTINCT e.wo_id) AS job_cards
                      FROM wo_trim_events e JOIN work_orders w ON w.id = e.wo_id JOIN item_variants v ON v.id = e.variant_id JOIN items i ON i.id = v.item_id
                     WHERE e.event_date BETWEEN ? AND ?";
            if ($f['school_id']) { $sql .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $sql .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            $sql .= ReportController::loc($f, 'w.unit_location_id', $p) . ' GROUP BY e.variant_id ORDER BY trim';
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $x['net_out'] = round((float)$x['issued'] - (float)$x['returned'], 3);
                $x['_open'] = '/inventory/stock?q=' . urlencode((string)$x['sku']);
                unset($x['sku']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('trim', 'Trim'), ReportController::col('uom', 'Unit'), ReportController::col('issued', 'Issued', 'qty'), ReportController::col('returned', 'Returned', 'qty'),
                ReportController::col('net_out', 'Net issued', 'qty'), ReportController::col('used', 'Used up (closed cards)', 'qty'), ReportController::col('job_cards', 'Work cards', 'number'),
            ], $rows, []);
        }, 'period'],

    'unit_output' => ['production', 'Unit output', 'Good and rejected pieces received from each unit, by day or week (group by: week)', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $week = $f['group_by'] === 'week';
            $period = $week ? "DATE_FORMAT(DATE_SUB(rc.received_date, INTERVAL WEEKDAY(rc.received_date) DAY), '%Y-%m-%d')" : 'rc.received_date';
            $sql = "SELECT w.unit_location_id, $period AS period, l.name AS unit, COUNT(DISTINCT rc.id) AS receipts, SUM(rl.good_qty) AS good, SUM(rl.rejected_qty) AS rejected,
                           SUM(rl.rework_qty) AS rework, SUM(rl.seconds_qty) AS seconds, SUM(rl.scrap_pcs) AS scrap
                      FROM wo_receipts rc JOIN wo_receipt_lines rl ON rl.receipt_id = rc.id JOIN work_orders w ON w.id = rc.wo_id JOIN locations l ON l.id = w.unit_location_id
                     WHERE rc.received_date BETWEEN ? AND ?";
            if ($f['school_id']) { $sql .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $sql .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            $sql .= ReportController::loc($f, 'w.unit_location_id', $p) . ' GROUP BY period, w.unit_location_id ORDER BY period DESC, unit';
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/production/work-orders?unit_id=' . (int)$x['unit_location_id'];
                unset($x['unit_location_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('period', $week ? 'Week starting' : 'Day', 'date'), ReportController::col('unit', 'Unit'), ReportController::col('receipts', 'Receipts', 'number'),
                ReportController::col('good', 'Good pieces', 'qty'), ReportController::col('rejected', 'Rejected', 'qty'), ReportController::col('rework', 'For rework', 'qty'),
                ReportController::col('seconds', 'Seconds', 'qty'), ReportController::col('scrap', 'Scrapped', 'qty'),
            ], $rows, ['good' => round(array_sum(array_column($rows, 'good')), 3), 'rejected' => round(array_sum(array_column($rows, 'rejected')), 3)]);
        }, 'period'],

    'wip_by_stage' => ['production', 'Work in progress by stage', 'Open work cards by process stage and unit: pieces planned, received and still to come', 'reports.view',
        function (Request $r, array $f): array {
            $p = [];
            $sql = "SELECT w.unit_location_id, w.current_stage AS raw_stage, w.current_stage AS stage, l.name AS unit, COUNT(*) AS cards, SUM(w.planned_pcs) AS planned,
                           COALESCE(SUM((SELECT SUM(x.good_qty) FROM work_order_lines x WHERE x.wo_id = w.id)), 0) AS received,
                           COALESCE(SUM((SELECT SUM(GREATEST(x.planned_qty - x.good_qty, 0)) FROM work_order_lines x WHERE x.wo_id = w.id)), 0) AS pending,
                           SUM(w.expected_return_date < CURDATE()) AS overdue, MIN(w.first_issued_on) AS oldest_issue
                      FROM work_orders w JOIN locations l ON l.id = w.unit_location_id
                     WHERE w.status IN ('released','fabric_issued','in_progress','part_received')";
            if ($f['school_id']) { $sql .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $sql .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            $sql .= ReportController::loc($f, 'w.unit_location_id', $p) . " GROUP BY w.current_stage, w.unit_location_id ORDER BY FIELD(w.current_stage, 'cutting','stitching','finishing','qc','packed','done'), unit";
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $x['stage'] = ucfirst((string)($x['stage'] ?? 'not started'));
                $x['_open'] = '/production/work-orders?unit_id=' . (int)$x['unit_location_id'] . ($x['raw_stage'] ? '&stage=' . urlencode((string)$x['raw_stage']) : '');
                unset($x['unit_location_id'], $x['raw_stage']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('stage', 'Stage'), ReportController::col('unit', 'Unit'), ReportController::col('cards', 'Work cards', 'number'), ReportController::col('planned', 'Planned pcs', 'qty'),
                ReportController::col('received', 'Received pcs', 'qty'), ReportController::col('pending', 'Pending pcs', 'qty'), ReportController::col('overdue', 'Overdue cards', 'number'), ReportController::col('oldest_issue', 'Oldest issue', 'date'),
            ], $rows, ['cards' => array_sum(array_map('intval', array_column($rows, 'cards'))), 'pending' => round(array_sum(array_column($rows, 'pending')), 3)]);
        }, 'balance'],

    // School production plans (docs/SCHOOL-PRODUCTION-PLAN.md §7): what each plan approved against what happened.
    'plan_vs_actual' => ['production', 'School plan vs actual', 'Each school job card in force by pattern and size: approved quota, from stock, to make, released, made and still to release', 'reports.view',
        function (Request $r, array $f): array {
            $p = [];
            $sql = "SELECT sp.id AS plan_id, sp.school_id, l.item_id, v.standard_cost, sp.plan_no, s.name AS school, sp.season, pt.code AS pattern, g.label AS class_group, v.size, l.approved_qty AS approved, l.stock_allocated AS from_stock,
                           l.to_make, l.released_qty AS released,
                           COALESCE((SELECT SUM(wl.good_qty) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE wl.plan_line_id = l.id AND w.status <> 'cancelled'), 0) AS made,
                           GREATEST(l.to_make - l.released_qty, 0) AS to_release, l.required_m AS fabric_m
                      FROM plan_lines l JOIN school_production_plans sp ON sp.id = l.plan_id JOIN schools s ON s.id = sp.school_id
                      JOIN patterns pt ON pt.id = l.pattern_id LEFT JOIN pattern_groups g ON g.id = l.group_id JOIN item_variants v ON v.id = l.variant_id
                     WHERE sp.revision > 0 AND sp.status <> 'cancelled'";
            if ($f['school_id']) { $sql .= ' AND sp.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $sql .= ' AND l.item_id = ?'; $p[] = $f['item_id']; }
            $sql .= ' ORDER BY sp.id DESC, pt.code, g.sort, v.sort_order';
            $rows = Database::fetchAll($sql, $p);
            foreach ($rows as &$x) {
                $x['short'] = round(max(0, (float)$x['approved'] - (float)$x['from_stock'] - (float)$x['made']), 3);
                $sheet = Costing::activeSheet((int)$x['item_id'], $x['school_id'] !== null ? (int)$x['school_id'] : null, $x['size']);
                $unitCost = $sheet ? (float)$sheet['total_cost'] : ($x['standard_cost'] !== null ? (float)$x['standard_cost'] : null);
                $x['est_unit_cost'] = $unitCost !== null ? round($unitCost, 2) : null;
                $x['est_cost'] = $unitCost !== null ? round((float)$x['to_make'] * $unitCost, 2) : null;
                $x['cost_basis'] = $sheet ? 'Active cost sheet' : ($unitCost !== null ? 'Standard cost' : 'No cost');
                $x['_open'] = '/production/plans/' . (int)$x['plan_id'];
                unset($x['plan_id'], $x['item_id'], $x['school_id'], $x['standard_cost']);
            }
            unset($x);
            $t = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 3);
            $m = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 2);
            return ReportController::out([
                ReportController::col('plan_no', 'Plan'), ReportController::col('school', 'School'), ReportController::col('season', 'Season'), ReportController::col('pattern', 'Pattern'),
                ReportController::col('class_group', 'Classes'), ReportController::col('size', 'Size'), ReportController::col('approved', 'Approved', 'qty'), ReportController::col('from_stock', 'From stock', 'qty'),
                ReportController::col('to_make', 'To make', 'qty'), ReportController::col('released', 'Released', 'qty'), ReportController::col('made', 'Made', 'qty'),
                ReportController::col('to_release', 'Still to release', 'qty'), ReportController::col('short', 'Still short', 'qty'), ReportController::col('fabric_m', 'Fabric (m)', 'qty'),
                ReportController::col('est_unit_cost', 'Est. cost / pc', 'money'), ReportController::col('est_cost', 'Est. make cost', 'money'), ReportController::col('cost_basis', 'Cost basis'),
            ], $rows, ['approved' => $t('approved'), 'from_stock' => $t('from_stock'), 'to_make' => $t('to_make'), 'released' => $t('released'), 'made' => $t('made'), 'to_release' => $t('to_release'), 'short' => $t('short'), 'est_cost' => $m('est_cost')]);
        }, 'balance'],

    // GA1-43: In-House Stage Wages Register (D-08: frozen stage rates, optional worker attribution, costing-only default).
    'stage_wages' => ['production', 'In-house stage wages register', 'Frozen stage wage amounts recorded when in-house work cards complete each process stage, by unit, worker, garment and stage', 'reports.financial',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $hasLineStaff = ReportController::hasColumn('wo_stage_lines', 'staff_id');
            $hasEventStaff = ReportController::hasColumn('wo_stage_events', 'staff_id');
            $staffJoin = $hasLineStaff
                ? 'LEFT JOIN staff st ON st.id = sl.staff_id LEFT JOIN staff su ON su.user_id = se.updated_by'
                : ($hasEventStaff
                    ? 'LEFT JOIN staff st ON st.id = se.staff_id LEFT JOIN staff su ON su.user_id = se.updated_by'
                    : 'LEFT JOIN staff su ON su.user_id = se.updated_by');
            $staffIdExpr = $hasLineStaff ? 'COALESCE(sl.staff_id, su.id)' : ($hasEventStaff ? 'COALESCE(se.staff_id, su.id)' : 'su.id');
            $staffNameExpr = ($hasLineStaff || $hasEventStaff)
                ? "COALESCE(st.name, su.name, usr.name, 'Unassigned')"
                : "COALESCE(su.name, usr.name, 'Unassigned')";
            $extra = '';
            if ($f['school_id']) { $extra .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $extra .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            if ($f['staff_id']) { $extra .= " AND $staffIdExpr = ?"; $p[] = $f['staff_id']; }
            $locSql = ReportController::loc($f, 'w.unit_location_id', $p);

            $groupBy = in_array($f['group_by'], ['unit', 'stage', 'staff'], true) ? $f['group_by'] : '';
            if ($groupBy !== '') {
                $gCol = ['unit' => 'u.name', 'stage' => 'sl.stage', 'staff' => $staffNameExpr][$groupBy];
                $gLabel = ['unit' => 'Unit', 'stage' => 'Stage', 'staff' => 'Worker / recorded by'][$groupBy];
                $rows = Database::fetchAll(
                    "SELECT $gCol AS subject, COUNT(DISTINCT sl.wo_id) AS cards, SUM(sl.qty) AS qty, ROUND(SUM(sl.amount), 2) AS amount
                       FROM wo_stage_lines sl
                       JOIN wo_stage_events se ON se.id = sl.event_id
                       JOIN work_orders w ON w.id = sl.wo_id
                       JOIN locations u ON u.id = w.unit_location_id
                       LEFT JOIN users usr ON usr.user_id = se.updated_by
                       $staffJoin
                      WHERE w.work_type = 'in_house' AND w.status <> 'cancelled'
                        AND DATE(se.created_at) BETWEEN ? AND ?$extra$locSql
                      GROUP BY subject ORDER BY amount DESC, subject",
                    $p
                );
                foreach ($rows as &$x) {
                    if ($groupBy === 'stage') $x['subject'] = ucfirst((string)$x['subject']);
                    $x['avg_rate'] = (float)$x['qty'] > 0 ? round((float)$x['amount'] / (float)$x['qty'], 2) : null;
                    $x['payroll_basis'] = 'Costing only (D-08)';
                    $x['_open'] = '/production/work-orders';
                }
                unset($x);
                return ReportController::out([
                    ReportController::col('subject', $gLabel),
                    ReportController::col('cards', 'Work cards', 'number'),
                    ReportController::col('qty', 'Pieces', 'qty'),
                    ReportController::col('avg_rate', 'Avg rate / pc', 'money'),
                    ReportController::col('amount', 'Stage wages', 'money'),
                    ReportController::col('payroll_basis', 'Payout basis'),
                ], $rows, [
                    'qty' => round(array_sum(array_column($rows, 'qty')), 3),
                    'amount' => round(array_sum(array_column($rows, 'amount')), 2),
                ], ['formula' => 'D-08: Uses frozen stage_wage_rates saved on wo_stage_lines at stage completion. Default is costing-only unless a piece-payout agreement is configured.']);
            }

            $rows = Database::fetchAll(
                "SELECT DATE(se.created_at) AS day, w.id AS wo_id, w.wo_no, u.name AS unit, $staffNameExpr AS staff,
                        COALESCE(sc.name, '') AS school, i.name AS style, v.size, sl.stage, sl.qty, sl.rate, sl.amount
                   FROM wo_stage_lines sl
                   JOIN wo_stage_events se ON se.id = sl.event_id
                   JOIN work_orders w ON w.id = sl.wo_id
                   JOIN locations u ON u.id = w.unit_location_id
                   JOIN item_variants v ON v.id = sl.variant_id
                   JOIN items i ON i.id = v.item_id
                   LEFT JOIN schools sc ON sc.id = w.school_id
                   LEFT JOIN users usr ON usr.user_id = se.updated_by
                   $staffJoin
                  WHERE w.work_type = 'in_house' AND w.status <> 'cancelled'
                    AND DATE(se.created_at) BETWEEN ? AND ?$extra$locSql
                  ORDER BY se.created_at DESC, sl.id DESC LIMIT 5000",
                $p
            );
            foreach ($rows as &$x) {
                $x['stage'] = ucfirst((string)$x['stage']);
                $x['payroll_basis'] = 'Costing only (D-08)';
                $x['_open'] = '/production/work-orders/' . (int)$x['wo_id'];
                unset($x['wo_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('day', 'Date', 'date'), ReportController::col('wo_no', 'Work card'), ReportController::col('unit', 'Unit'),
                ReportController::col('staff', 'Worker / recorded by'), ReportController::col('school', 'School'), ReportController::col('style', 'Garment'),
                ReportController::col('size', 'Size'), ReportController::col('stage', 'Stage'), ReportController::col('qty', 'Pieces', 'qty'),
                ReportController::col('rate', 'Frozen rate', 'money'), ReportController::col('amount', 'Wage amount', 'money'), ReportController::col('payroll_basis', 'Payout basis'),
            ], $rows, [
                'qty' => round(array_sum(array_column($rows, 'qty')), 3),
                'amount' => round(array_sum(array_column($rows, 'amount')), 2),
            ], ['formula' => 'D-08: Uses frozen stage_wage_rates saved on wo_stage_lines at stage completion. Default is costing-only unless a piece-payout agreement is configured.']);
        }, 'period'],

    // GA1-43: School Season Cost & Profitability Report
    'school_season_economics' => ['production', 'School season cost & profitability', 'School order and stall/counter sales net of returns against work-card production cost and linked school expenses', 'reports.financial',
        function (Request $r, array $f): array {
            $schoolFilter = $f['school_id'] ? ' AND s.id = ' . (int)$f['school_id'] : '';
            $agg = [];
            $touch = function (int $sid) use (&$agg): void {
                $agg[$sid] ??= ['order_sales' => 0.0, 'counter_sales' => 0.0, 'returns' => 0.0, 'taxable' => 0.0, 'cost' => 0.0, 'margin' => 0.0, 'production_cost' => 0.0, 'school_expenses' => 0.0];
            };

            // 1, 2, 4. Sales before GST, cost of the pieces sold and the school's expenses, all worked out in one place.
            foreach (SchoolProfit::between($f['from'], $f['to'], $f['school_id'] ? (int)$f['school_id'] : null, null, $f, (bool)$f['include_returns']) as $sid => $x) {
                $agg[$sid] = ['order_sales' => round($x['orders'] - ($x['returns'] - $x['counter_back']), 2), 'counter_sales' => round($x['counter'] - $x['counter_back'], 2), 'returns' => $x['returns'], 'taxable' => $x['taxable'], 'cost' => $x['cost'], 'margin' => $x['margin'], 'production_cost' => 0.0, 'school_expenses' => $x['expenses']];
            }

            // 3. Actual production cost of work cards for each school that received pieces in the period.
            $p3 = [$f['from'], $f['to']];
            $woIds = Database::fetchAll(
                "SELECT DISTINCT w.id, w.school_id FROM work_orders w JOIN wo_receipts rc ON rc.wo_id = w.id
                  WHERE w.school_id IS NOT NULL AND w.status <> 'cancelled' AND rc.received_date BETWEEN ? AND ?"
                    . ($f['school_id'] ? ' AND w.school_id = ' . (int)$f['school_id'] : '')
                    . ReportController::loc($f, 'w.unit_location_id', $p3),
                $p3
            );
            foreach ($woIds as $w) {
                $sid = (int)$w['school_id'];
                $touch($sid);
                $agg[$sid]['production_cost'] = round($agg[$sid]['production_cost'] + SchoolProfit::making([(int)$w['id']]), 2);
            }

            $rows = [];
            if ($agg) {
                $schools = Database::fetchAll(
                    "SELECT s.id, s.name, s.season, COALESCE(g.name, 'No group') AS school_group
                       FROM schools s LEFT JOIN school_groups g ON g.id = s.group_id
                      WHERE s.id IN (" . Database::placeholders(array_keys($agg)) . ")$schoolFilter ORDER BY school_group, s.name",
                    array_keys($agg)
                );
                foreach ($schools as $sc) {
                    $sid = (int)$sc['id'];
                    $a = $agg[$sid];
                    $netSales = $a['taxable'];
                    $contrib = $a['margin'];
                    $rows[] = [
                        'school_group' => $sc['school_group'],
                        'school' => $sc['name'],
                        'season' => $sc['season'],
                        'order_sales' => $a['order_sales'],
                        'counter_sales' => $a['counter_sales'],
                        'returns' => $a['returns'],
                        'net_sales' => $netSales,
                        'cost_of_sales' => $a['cost'],
                        'production_cost' => $a['production_cost'],
                        'school_expenses' => $a['school_expenses'],
                        'contribution' => $contrib,
                        'contribution_pct' => $netSales > 0 ? round($contrib / $netSales * 100, 1) : null,
                        '_open' => "/schools?school=$sid",
                    ];
                }
            }
            $s = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 2);
            $totSales = $s('net_sales');
            $totContrib = $s('contribution');
            return ReportController::out([
                ReportController::col('school_group', 'School group'), ReportController::col('school', 'School'), ReportController::col('season', 'Season'),
                ReportController::col('order_sales', 'Order sales', 'money'), ReportController::col('counter_sales', 'Stall / counter sales', 'money'),
                ReportController::col('returns', 'Returns (taken off)', 'money'), ReportController::col('net_sales', 'Net sales before GST', 'money'), ReportController::col('cost_of_sales', 'Cost of pieces sold', 'money'),
                ReportController::col('production_cost', 'Spent on making (period)', 'money'), ReportController::col('school_expenses', 'School expenses', 'money'), ReportController::col('contribution', 'Net contribution', 'money'),
                ReportController::col('contribution_pct', 'Contribution %', 'pct'),
            ], $rows, [
                'order_sales' => $s('order_sales'), 'counter_sales' => $s('counter_sales'), 'net_sales' => $totSales,
                'production_cost' => $s('production_cost'), 'school_expenses' => $s('school_expenses'),
                'contribution' => $totContrib, 'contribution_pct' => $totSales > 0 ? round($totContrib / $totSales * 100, 1) : null,
            ], ['formula' => 'Net contribution = sales before GST (orders + counter, less returns) − cost of the pieces sold, made or bought − posted school expenses. Spent on making is shown for information: pieces not sold yet are stock.']);
        }, 'period'],

    // GA1-43: Unit Performance & Turnaround Scorecard
    'unit_turnaround' => ['production', 'Unit performance & turnaround', 'Per production unit: on-time completion %, average turnaround vs expected days, defect/rework/scrap % and fabric waste %', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $extra = '';
            if ($f['school_id']) { $extra .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $extra .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            if ($f['party_id']) { $extra .= ' AND u.party_id = ?'; $p[] = $f['party_id']; }
            $locSql = ReportController::loc($f, 'w.unit_location_id', $p);
            $cards = Database::fetchAll(
                "SELECT w.id, w.unit_location_id, u.name AS unit, w.work_type,
                        COALESCE(w.first_issued_on, w.start_date) AS started_on, w.expected_return_date,
                        MAX(rc.received_date) AS last_received,
                        SUM(rc.used_metres) AS used_m, SUM(rc.scrap_metres) AS scrap_m,
                        COALESCE((SELECT SUM(rl.good_qty) FROM wo_receipt_lines rl JOIN wo_receipts r2 ON r2.id = rl.receipt_id WHERE r2.wo_id = w.id AND r2.received_date BETWEEN ? AND ?), 0) AS good_pcs,
                        COALESCE((SELECT SUM(rl.rejected_qty) FROM wo_receipt_lines rl JOIN wo_receipts r2 ON r2.id = rl.receipt_id WHERE r2.wo_id = w.id AND r2.received_date BETWEEN ? AND ?), 0) AS rejected_pcs,
                        COALESCE((SELECT SUM(rl.rework_qty) FROM wo_receipt_lines rl JOIN wo_receipts r2 ON r2.id = rl.receipt_id WHERE r2.wo_id = w.id AND r2.received_date BETWEEN ? AND ?), 0) AS rework_pcs,
                        COALESCE((SELECT SUM(rl.scrap_pcs) FROM wo_receipt_lines rl JOIN wo_receipts r2 ON r2.id = rl.receipt_id WHERE r2.wo_id = w.id AND r2.received_date BETWEEN ? AND ?), 0) AS scrap_pcs
                   FROM work_orders w
                   JOIN locations u ON u.id = w.unit_location_id
                   JOIN wo_receipts rc ON rc.wo_id = w.id AND rc.received_date BETWEEN ? AND ?
                  WHERE w.status <> 'cancelled'$extra$locSql
                  GROUP BY w.id, w.unit_location_id, u.name, w.work_type, w.first_issued_on, w.start_date, w.expected_return_date",
                array_merge([$f['from'], $f['to'], $f['from'], $f['to'], $f['from'], $f['to'], $f['from'], $f['to']], $p)
            );
            $byUnit = [];
            foreach ($cards as $c) {
                $uid = (int)$c['unit_location_id'];
                $byUnit[$uid] ??= [
                    'unit_id' => $uid, 'unit' => $c['unit'], 'work_type' => $c['work_type'] === 'in_house' ? 'In-house' : 'Job work',
                    'cards' => 0, 'with_eta' => 0, 'on_time' => 0, 'late' => 0, 'turn_sum' => 0.0, 'turn_cnt' => 0, 'exp_sum' => 0.0, 'exp_cnt' => 0,
                    'good_pcs' => 0.0, 'rejected_pcs' => 0.0, 'rework_pcs' => 0.0, 'scrap_pcs' => 0.0, 'used_m' => 0.0, 'scrap_m' => 0.0,
                ];
                $u =& $byUnit[$uid];
                $u['cards']++;
                if ($c['expected_return_date'] && $c['last_received']) {
                    $u['with_eta']++;
                    if ($c['last_received'] <= $c['expected_return_date']) $u['on_time']++;
                    else $u['late']++;
                }
                if ($c['started_on'] && $c['last_received']) {
                    $u['turn_sum'] += max(0, (int)round((strtotime((string)$c['last_received']) - strtotime((string)$c['started_on'])) / 86400));
                    $u['turn_cnt']++;
                }
                if ($c['started_on'] && $c['expected_return_date']) {
                    $u['exp_sum'] += max(0, (int)round((strtotime((string)$c['expected_return_date']) - strtotime((string)$c['started_on'])) / 86400));
                    $u['exp_cnt']++;
                }
                foreach (['good_pcs', 'rejected_pcs', 'rework_pcs', 'scrap_pcs', 'used_m', 'scrap_m'] as $k) {
                    $u[$k] = round($u[$k] + (float)$c[$k], 3);
                }
                unset($u);
            }
            $rows = [];
            foreach ($byUnit as $u) {
                $inspected = $u['good_pcs'] + $u['rejected_pcs'];
                $fabTotal = $u['used_m'] + $u['scrap_m'];
                $rows[] = [
                    'unit' => $u['unit'], 'work_type' => $u['work_type'], 'cards' => $u['cards'],
                    'on_time' => $u['on_time'], 'late' => $u['late'],
                    'on_time_pct' => $u['with_eta'] > 0 ? round(100 * $u['on_time'] / $u['with_eta'], 1) : null,
                    'avg_turnaround_days' => $u['turn_cnt'] > 0 ? round($u['turn_sum'] / $u['turn_cnt'], 1) : null,
                    'avg_expected_days' => $u['exp_cnt'] > 0 ? round($u['exp_sum'] / $u['exp_cnt'], 1) : null,
                    'good_pcs' => $u['good_pcs'], 'rejected_pcs' => $u['rejected_pcs'], 'rework_pcs' => $u['rework_pcs'], 'scrap_pcs' => $u['scrap_pcs'],
                    'defect_pct' => $inspected > 0 ? round(100 * $u['rejected_pcs'] / $inspected, 1) : 0.0,
                    'wastage_pct' => $fabTotal > 0 ? round(100 * $u['scrap_m'] / $fabTotal, 1) : 0.0,
                    '_open' => '/production/work-orders?unit_id=' . $u['unit_id'],
                ];
            }
            usort($rows, fn($a, $b) => ($a['on_time_pct'] ?? 999) <=> ($b['on_time_pct'] ?? 999) ?: strcmp($a['unit'], $b['unit']));
            return ReportController::out([
                ReportController::col('unit', 'Unit'), ReportController::col('work_type', 'Type'), ReportController::col('cards', 'Work cards', 'number'),
                ReportController::col('on_time', 'On time', 'number'), ReportController::col('late', 'Late', 'number'), ReportController::col('on_time_pct', 'On-time %', 'pct'),
                ReportController::col('avg_turnaround_days', 'Avg days', 'number'), ReportController::col('avg_expected_days', 'Expected days', 'number'),
                ReportController::col('good_pcs', 'Good pcs', 'qty'), ReportController::col('rejected_pcs', 'Rejected', 'qty'),
                ReportController::col('rework_pcs', 'Rework', 'qty'), ReportController::col('scrap_pcs', 'Scrap pcs', 'qty'),
                ReportController::col('defect_pct', 'Defect %', 'pct'), ReportController::col('wastage_pct', 'Fabric waste %', 'pct'),
            ], $rows, [
                'units' => count($rows),
                'cards' => array_sum(array_map('intval', array_column($rows, 'cards'))),
                'good_pcs' => round(array_sum(array_column($rows, 'good_pcs')), 3),
                'rejected_pcs' => round(array_sum(array_column($rows, 'rejected_pcs')), 3),
            ]);
        }, 'period'],

    // GA1-43: Overdue Work Cards & Job-Work Ageing Report (60-day job-work ageing & Rule 45 challan alerts).
    'overdue_work_cards' => ['production', 'Overdue work cards & job-work ageing', 'Open work cards by age, days past expected return and oldest open job-work challan (60-day & Rule 45 alerts)', 'reports.view',
        function (Request $r, array $f): array {
            $minDays = $f['days'] ?? 0;
            $p = [];
            $extra = '';
            if ($f['school_id']) { $extra .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
            if ($f['item_id']) { $extra .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
            if ($f['party_id']) { $extra .= ' AND u.party_id = ?'; $p[] = $f['party_id']; }
            $locSql = ReportController::loc($f, 'w.unit_location_id', $p);
            $rows = Database::fetchAll(
                "SELECT w.id AS wo_id, w.wo_no, u.name AS unit, COALESCE(jp.name, IF(w.work_type = 'in_house', 'In-house', '')) AS job_worker,
                        COALESCE(sc.name, '') AS school, it.name AS style, COALESCE(w.current_stage, 'not started') AS stage,
                        COALESCE(w.first_issued_on, w.start_date) AS issued_on, w.expected_return_date,
                        DATEDIFF(CURDATE(), COALESCE(w.first_issued_on, w.start_date)) AS age_days,
                        IF(w.expected_return_date IS NOT NULL, GREATEST(DATEDIFF(CURDATE(), w.expected_return_date), 0), 0) AS days_overdue,
                        COALESCE((SELECT SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)) FROM work_order_lines wl WHERE wl.wo_id = w.id), 0) AS pending_pcs,
                        (SELECT MAX(DATEDIFF(CURDATE(), c.issue_date)) FROM jobwork_challans c WHERE c.work_order_id = w.id AND c.status <> 'returned') AS challan_age_days
                   FROM work_orders w
                   JOIN locations u ON u.id = w.unit_location_id
                   LEFT JOIN parties jp ON jp.id = u.party_id
                   LEFT JOIN schools sc ON sc.id = w.school_id
                   JOIN items it ON it.id = w.output_item_id
                  WHERE w.status IN ('released','fabric_issued','in_progress','part_received')$extra$locSql
                  ORDER BY days_overdue DESC, age_days DESC, w.id",
                $p
            );
            $out = [];
            $overdue = 0;
            $over60 = 0;
            $rule45 = 0;
            foreach ($rows as $x) {
                $age = (int)($x['age_days'] ?? 0);
                $od = (int)($x['days_overdue'] ?? 0);
                $chAge = $x['challan_age_days'] !== null ? (int)$x['challan_age_days'] : null;
                if ($minDays > 0 && $age < $minDays && $od < $minDays) continue;
                if ($od > 0) $overdue++;
                if ($age >= 60) $over60++;
                if ($chAge !== null && $chAge >= JobworkChallan::WARN_DAYS) $rule45++;
                $bucket = $age <= 30 ? '0–30' : ($age <= 60 ? '31–60' : ($age <= 180 ? '61–180' : ($age <= 300 ? '181–300' : '300+')));
                $alert = $chAge !== null && $chAge > JobworkChallan::LIMIT_DAYS
                    ? 'Rule 45 past 365d'
                    : ($chAge !== null && $chAge >= JobworkChallan::WARN_DAYS
                        ? 'Rule 45 approaching'
                        : ($od > 0 && $age >= 60 ? 'Overdue & >60d' : ($od > 0 ? 'Overdue' : ($age >= 60 ? 'Open >60d' : ''))));
                $out[] = [
                    'wo_no' => $x['wo_no'], 'unit' => $x['unit'], 'job_worker' => $x['job_worker'], 'school' => $x['school'],
                    'style' => $x['style'], 'stage' => ucfirst((string)$x['stage']), 'issued_on' => $x['issued_on'],
                    'expected_return_date' => $x['expected_return_date'], 'age_days' => $age, 'age_bucket' => $bucket,
                    'days_overdue' => $od, 'pending_pcs' => (float)$x['pending_pcs'], 'challan_age_days' => $chAge, 'alert' => $alert,
                    '_open' => '/production/work-orders/' . (int)$x['wo_id'],
                ];
            }
            return ReportController::out([
                ReportController::col('wo_no', 'Work card'), ReportController::col('unit', 'Unit'), ReportController::col('job_worker', 'Job worker'),
                ReportController::col('school', 'School'), ReportController::col('style', 'Style'), ReportController::col('stage', 'Stage'),
                ReportController::col('issued_on', 'Issued on', 'date'), ReportController::col('expected_return_date', 'Expected back', 'date'),
                ReportController::col('age_days', 'Age (days)', 'number'), ReportController::col('age_bucket', 'Age bucket'),
                ReportController::col('days_overdue', 'Days overdue', 'number'), ReportController::col('pending_pcs', 'Pending pcs', 'qty'),
                ReportController::col('challan_age_days', 'Challan age (d)', 'number'), ReportController::col('alert', 'Alert'),
            ], $out, [
                'cards' => count($out), 'overdue_cards' => $overdue, 'over_60_days' => $over60, 'rule_45_warn' => $rule45,
                'pending_pcs' => round(array_sum(array_column($out, 'pending_pcs')), 3),
            ]);
        }, 'balance'],
];
