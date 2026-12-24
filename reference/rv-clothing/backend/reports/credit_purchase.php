<?php
declare(strict_types=1);

/**
 * V3-5 Credit purchases report plug-in:
 * Per vendor in the period: default credit days, bills, billed, paid,
 * paid on time %, average days to pay, open balance, overdue amount.
 */
return [
    'credit_purchase' => [
        'purchase',
        'Credit purchases',
        'Per-supplier billed vs paid amounts, on-time settlement %, average days to pay, and overdue payables in the period',
        'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT b.id, b.supplier_id, s.name AS vendor, s.credit_days, b.bill_date, b.due_date, b.total, b.paid, b.status
                      FROM supplier_bills b
                      JOIN parties s ON s.id = b.supplier_id
                      LEFT JOIN purchase_orders po ON po.id = b.po_id
                      LEFT JOIN goods_receipts g ON g.id = b.grn_id
                     WHERE b.status <> 'cancelled' AND b.bill_date BETWEEN ? AND ?" . ReportController::loc($f, 'COALESCE(po.location_id, g.location_id)', $p);
            if (!empty($f['party_id'])) {
                $sql .= ' AND b.supplier_id = ?';
                $p[] = (int)$f['party_id'];
            }
            $sql .= ' ORDER BY s.name, b.bill_date, b.id';
            $bills = Database::fetchAll($sql, $p);
            if (!$bills) {
                return ReportController::out(
                    [
                        ReportController::col('vendor', 'Supplier'),
                        ReportController::col('credit_days', 'Credit days', 'number'),
                        ReportController::col('bills', 'Bills', 'number'),
                        ReportController::col('billed', 'Billed', 'money'),
                        ReportController::col('paid', 'Paid', 'money'),
                        ReportController::col('paid_on_time_pct', 'Paid on time %', 'pct'),
                        ReportController::col('avg_days_to_pay', 'Avg days to pay', 'number'),
                        ReportController::col('open_balance', 'Open balance', 'money'),
                        ReportController::col('overdue', 'Overdue', 'money'),
                    ],
                    [],
                    ['vendors' => 0, 'bills' => 0, 'billed' => 0.0, 'paid' => 0.0, 'open_balance' => 0.0, 'overdue' => 0.0]
                );
            }

            $billIds = array_map(fn($b) => (int)$b['id'], $bills);
            $ph = Database::placeholders($billIds);
            $settledAt = [];
            foreach (Database::fetchAll(
                "SELECT a.doc_id AS bill_id, MAX(p.payment_date) AS dt
                   FROM payment_allocations a
                   JOIN payments p ON p.id = a.payment_id
                  WHERE a.doc_type = 'supplier_bill' AND a.doc_id IN ($ph) AND p.status = 'posted'
                  GROUP BY a.doc_id",
                $billIds
            ) as $row) {
                $bid = (int)$row['bill_id'];
                if ($row['dt'] && (!isset($settledAt[$bid]) || $row['dt'] > $settledAt[$bid])) {
                    $settledAt[$bid] = $row['dt'];
                }
            }
            foreach (Database::fetchAll(
                "SELECT ds.doc_id AS bill_id, MAX(COALESCE(p.payment_date, dn.dn_date, DATE(ds.created_at))) AS dt
                   FROM doc_settlements ds
                   LEFT JOIN payments p ON ds.source_type = 'tds' AND p.id = ds.source_id
                   LEFT JOIN debit_notes dn ON ds.source_type = 'debit_note' AND dn.id = ds.source_id
                  WHERE ds.doc_type = 'supplier_bill' AND ds.doc_id IN ($ph) AND ds.status = 'active'
                  GROUP BY ds.doc_id",
                $billIds
            ) as $row) {
                $bid = (int)$row['bill_id'];
                if ($row['dt'] && (!isset($settledAt[$bid]) || $row['dt'] > $settledAt[$bid])) {
                    $settledAt[$bid] = $row['dt'];
                }
            }

            $today = date('Y-m-d');
            $byVendor = [];
            foreach ($bills as $b) {
                $vid = (int)$b['supplier_id'];
                if (!isset($byVendor[$vid])) {
                    $byVendor[$vid] = [
                        'vendor_id' => $vid,
                        'vendor' => $b['vendor'],
                        'credit_days' => $b['credit_days'] !== null ? (int)$b['credit_days'] : null,
                        'bills' => 0,
                        'billed' => 0.0,
                        'paid' => 0.0,
                        'open_balance' => 0.0,
                        'overdue' => 0.0,
                        'settled' => 0,
                        'on_time' => 0,
                        'pay_days_sum' => 0,
                    ];
                }
                $tot = round((float)$b['total'], 2);
                $pd = round((float)$b['paid'], 2);
                $bal = round(max($tot - $pd, 0.0), 2);
                $byVendor[$vid]['bills']++;
                $byVendor[$vid]['billed'] = round($byVendor[$vid]['billed'] + $tot, 2);
                $byVendor[$vid]['paid'] = round($byVendor[$vid]['paid'] + $pd, 2);
                $byVendor[$vid]['open_balance'] = round($byVendor[$vid]['open_balance'] + $bal, 2);
                if ($bal > 0.004 && $b['due_date'] !== null && $b['due_date'] < $today) {
                    $byVendor[$vid]['overdue'] = round($byVendor[$vid]['overdue'] + $bal, 2);
                }
                $bid = (int)$b['id'];
                if (($b['status'] === 'paid' || $bal <= 0.004) && isset($settledAt[$bid])) {
                    $sDate = $settledAt[$bid];
                    $byVendor[$vid]['settled']++;
                    if ($b['due_date'] === null || $sDate <= $b['due_date']) {
                        $byVendor[$vid]['on_time']++;
                    }
                    $days = max(0, (int)round((strtotime($sDate) - strtotime((string)$b['bill_date'])) / 86400));
                    $byVendor[$vid]['pay_days_sum'] += $days;
                }
            }

            $rows = [];
            $totBills = 0;
            $totBilled = 0.0;
            $totPaid = 0.0;
            $totOpen = 0.0;
            $totOverdue = 0.0;
            foreach ($byVendor as $v) {
                $settled = $v['settled'];
                $rows[] = [
                    'vendor_id' => $v['vendor_id'],
                    'vendor' => $v['vendor'],
                    'credit_days' => $v['credit_days'],
                    'bills' => $v['bills'],
                    'billed' => $v['billed'],
                    'paid' => $v['paid'],
                    'paid_on_time_pct' => $settled > 0 ? round(100 * $v['on_time'] / $settled, 1) : null,
                    'avg_days_to_pay' => $settled > 0 ? round($v['pay_days_sum'] / $settled, 1) : null,
                    'open_balance' => $v['open_balance'],
                    'overdue' => $v['overdue'],
                    '_open' => '/purchase/vendors?open=' . $v['vendor_id'],
                ];
                $totBills += $v['bills'];
                $totBilled = round($totBilled + $v['billed'], 2);
                $totPaid = round($totPaid + $v['paid'], 2);
                $totOpen = round($totOpen + $v['open_balance'], 2);
                $totOverdue = round($totOverdue + $v['overdue'], 2);
            }

            return ReportController::out(
                [
                    ReportController::col('vendor', 'Supplier'),
                    ReportController::col('credit_days', 'Credit days', 'number'),
                    ReportController::col('bills', 'Bills', 'number'),
                    ReportController::col('billed', 'Billed', 'money'),
                    ReportController::col('paid', 'Paid', 'money'),
                    ReportController::col('paid_on_time_pct', 'Paid on time %', 'pct'),
                    ReportController::col('avg_days_to_pay', 'Avg days to pay', 'number'),
                    ReportController::col('open_balance', 'Open balance', 'money'),
                    ReportController::col('overdue', 'Overdue', 'money'),
                ],
                $rows,
                [
                    'vendors' => count($rows),
                    'bills' => $totBills,
                    'billed' => $totBilled,
                    'paid' => $totPaid,
                    'open_balance' => $totOpen,
                    'overdue' => $totOverdue,
                ]
            );
        },
        'period',
    ],
];
