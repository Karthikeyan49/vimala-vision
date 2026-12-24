<?php
declare(strict_types=1);

/**
 * Counter (POS) reports for the Reports Hub (group "sales"). Contract: backend/reports/README.md.
 * Voided bills never count in sales; they have their own report. Dates are the bill's date.
 */
$sum = fn(array $rows, string $k) => round(array_sum(array_map(fn($r) => (float)($r[$k] ?? 0), $rows)), 2);

return [
    'tender_summary' => ['sales', 'Counter tender summary', 'Counter sales by payment method, before returns', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll(
                "SELECT l.name AS location, COUNT(*) AS bills, SUM(b.net_amount) AS gross_sales,
                        SUM(b.cash_amount) AS cash, SUM(b.cash_amount > 0) AS cash_bills, SUM(b.upi_amount) AS upi, SUM(b.upi_amount > 0) AS upi_bills,
                        SUM(b.card_amount) AS card, SUM(b.card_amount > 0) AS card_bills, SUM(b.advance_amount) AS advance, SUM(b.advance_amount > 0) AS advance_bills,
                        SUM(b.exchange_credit) AS exchange, SUM(b.exchange_credit > 0) AS exchange_bills, SUM(b.voucher_amount) AS voucher, SUM(b.voucher_amount > 0) AS voucher_bills,
                        SUM(b.account_amount) AS on_account, SUM(b.account_amount > 0) AS account_bills
                   FROM pos_bills b JOIN locations l ON l.id = b.location_id
                  WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY l.id, l.name ORDER BY l.name', $p);
            $labels = ['cash' => 'Cash', 'upi' => 'UPI', 'card' => 'Card', 'advance' => 'Student advance', 'exchange' => 'Exchange credit', 'voucher' => 'Credit voucher', 'on_account' => 'On account'];
            $out = [];
            $tot = array_fill_keys(array_keys($labels), 0.0);
            foreach ($rows as $row) {
                foreach ($labels as $k => $label) {
                    $amt = round((float)$row[$k], 2);
                    if ($amt <= 0) continue;
                    $out[] = ['location' => $row['location'], 'tender' => $label, 'bills' => (int)$row[$k === 'on_account' ? 'account_bills' : $k . '_bills'], 'amount' => $amt,
                              'share' => (float)$row['gross_sales'] > 0 ? round($amt * 100 / (float)$row['gross_sales'], 1) : 0, '_open' => '/sales/pos?tab=today'];
                    $tot[$k] += $amt;
                }
            }
            return ReportController::out([ReportController::col('location', 'Counter'), ReportController::col('tender', 'Tender'), ReportController::col('bills', 'Bills', 'number'),
                ReportController::col('amount', 'Amount', 'money'), ReportController::col('share', 'Share of sales %', 'pct')], $out,
                ['gross_sales' => $sum($rows, 'gross_sales'), 'bills' => (int)$sum($rows, 'bills')] + array_map(fn($x) => round($x, 2), $tot));
        }, 'period'],

    'hourly_sales' => ['sales', 'Hourly counter sales', 'Bills, pieces and sales for each hour of the day — when the counter is busy', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll(
                "SELECT HOUR(b.billed_at) AS h, COUNT(*) AS bills, SUM(b.net_amount) AS net, COALESCE(SUM((SELECT SUM(l.qty) FROM pos_bill_lines l WHERE l.bill_id = b.id)),0) AS items
                   FROM pos_bills b WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY h ORDER BY h', $p);
            $out = array_map(fn($x) => ['hour' => sprintf('%02d:00 – %02d:00', $x['h'], ((int)$x['h'] + 1) % 24), 'bills' => (int)$x['bills'], 'items' => (float)$x['items'], 'net' => (float)$x['net'],
                'average' => (int)$x['bills'] ? round((float)$x['net'] / (int)$x['bills'], 2) : 0, '_open' => '/sales/pos?tab=today'], $rows);
            return ReportController::out([ReportController::col('hour', 'Hour'), ReportController::col('bills', 'Bills', 'number'), ReportController::col('items', 'Pieces', 'number'),
                ReportController::col('net', 'Sales', 'money'), ReportController::col('average', 'Average bill', 'money')], $out, ['bills' => (int)$sum($out, 'bills'), 'net' => $sum($out, 'net')]);
        }, 'period'],

    'discounts_overrides' => ['sales', 'Discounts & price overrides', 'Bill discounts, line discounts and changed prices at the counter, with who gave them and why', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $ov = ReportController::loc($f, 'b.location_id', $p);
            $p2 = [$f['from'], $f['to']];
            $ov2 = ReportController::loc($f, 'b.location_id', $p2);
            $p3 = [$f['from'], $f['to']];
            $ov3 = ReportController::loc($f, 'b.location_id', $p3);
            $label = "CONCAT(i.name, IF(v.size IS NULL, '', CONCAT(' · ', v.size)))";
            $base = "FROM pos_bill_lines l JOIN pos_bills b ON b.id = l.bill_id JOIN item_variants v ON v.id = l.variant_id JOIN items i ON i.id = v.item_id
                     JOIN locations lc ON lc.id = b.location_id JOIN users u ON u.user_id = b.cashier_id";
            $rows = array_merge(
                Database::fetchAll("SELECT DATE(b.billed_at) AS day, 'Price changed' AS kind, b.bill_no, lc.name AS location, u.name AS cashier, $label AS detail,
                                           ROUND((l.original_rate - l.rate) * l.qty, 2) AS amount, l.override_reason AS reason, COALESCE(ou.name, u.name) AS given_by
                                    $base LEFT JOIN users ou ON ou.user_id = l.override_by
                                   WHERE l.original_rate IS NOT NULL AND DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'$ov", $p),
                Database::fetchAll("SELECT DATE(b.billed_at) AS day, 'Line discount' AS kind, b.bill_no, lc.name AS location, u.name AS cashier, $label AS detail,
                                           l.discount AS amount, NULL AS reason, u.name AS given_by
                                    $base WHERE l.discount > 0 AND l.bundle_id IS NULL AND DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'$ov2", $p2),
                Database::fetchAll("SELECT DATE(b.billed_at) AS day, 'Bill discount' AS kind, b.bill_no, lc.name AS location, u.name AS cashier, CONCAT(ROUND(b.discount * 100 / NULLIF(b.subtotal, 0), 1), '% of the bill') AS detail,
                                           b.discount AS amount, b.discount_reason AS reason, u.name AS given_by
                                      FROM pos_bills b JOIN locations lc ON lc.id = b.location_id JOIN users u ON u.user_id = b.cashier_id
                                     WHERE b.discount > 0 AND DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'$ov3", $p3));
            foreach ($rows as &$x) $x['_open'] = '/sales/pos?tab=today';
            unset($x);
            usort($rows, fn($a, $b) => [$b['day'], $a['bill_no']] <=> [$a['day'], $b['bill_no']]);
            return ReportController::out([ReportController::col('day', 'Date', 'date'), ReportController::col('kind', 'What'), ReportController::col('bill_no', 'Bill'), ReportController::col('location', 'Counter'),
                ReportController::col('cashier', 'Cashier'), ReportController::col('detail', 'Item / bill'), ReportController::col('amount', 'Amount given up', 'money'),
                ReportController::col('reason', 'Reason'), ReportController::col('given_by', 'Given by')], $rows,
                ['amount' => $sum($rows, 'amount'), 'entries' => count($rows)]);
        }, 'period'],

    'voids_returns' => ['sales', 'Voids & returns', 'Counter bills voided and goods returned, with the reason and how the customer was settled', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $voids = Database::fetchAll(
                "SELECT DATE(b.voided_at) AS day, 'Void' AS kind, b.bill_no AS doc_no, b.bill_no, l.name AS location, COALESCE(vu.name, u.name) AS by_name, b.net_amount AS value,
                        b.void_reason AS reason, 'Bill cancelled' AS settled
                   FROM pos_bills b JOIN locations l ON l.id = b.location_id JOIN users u ON u.user_id = b.cashier_id LEFT JOIN users vu ON vu.user_id = b.voided_by
                  WHERE b.status = 'void' AND DATE(COALESCE(b.voided_at, b.billed_at)) BETWEEN ? AND ?" . ReportController::loc($f, 'b.location_id', $p), $p);
            $p2 = [$f['from'], $f['to']];
            $returns = Database::fetchAll(
                "SELECT r.return_date AS day, 'Return' AS kind, r.return_no AS doc_no, b.bill_no, l.name AS location, u.name AS by_name,
                        (SELECT COALESCE(SUM(ROUND(x.qty * x.rate, 2)),0) FROM sales_return_lines x WHERE x.return_id = r.id) AS value, r.reason,
                        CASE WHEN r.notes LIKE 'Undone:%' THEN 'Return cancelled'
                             WHEN m.settle = 'voucher' THEN CONCAT('Voucher ', COALESCE(cv.code, ''))
                             WHEN r.refund_type = 'exchange' OR m.settle = 'exchange' THEN 'Exchange'
                             WHEN m.upi_refund > 0 THEN 'UPI refund'
                             WHEN COALESCE(m.cash_refund, IF(r.refund_type = 'refund', r.refund_amount, 0)) > 0 THEN 'Cash refund'
                             WHEN IFNULL(m.account_offset, 0) > 0 THEN 'Taken off the amount owed' ELSE 'No refund' END AS settled
                   FROM sales_returns r JOIN pos_bills b ON b.id = r.source_id JOIN locations l ON l.id = r.location_id LEFT JOIN users u ON u.user_id = r.created_by
                   LEFT JOIN pos_return_meta m ON m.return_id = r.id LEFT JOIN credit_vouchers cv ON cv.id = m.voucher_id
                  WHERE r.source_type = 'pos_bill' AND r.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'r.location_id', $p2), $p2);
            $rows = array_merge($voids, $returns);
            foreach ($rows as &$x) $x['_open'] = '/sales/pos?tab=today';
            unset($x);
            usort($rows, fn($a, $b) => strcmp((string)$b['day'], (string)$a['day']));
            return ReportController::out([ReportController::col('day', 'Date', 'date'), ReportController::col('kind', 'What'), ReportController::col('doc_no', 'Document'), ReportController::col('bill_no', 'Bill'),
                ReportController::col('location', 'Counter'), ReportController::col('by_name', 'By'), ReportController::col('value', 'Value', 'money'), ReportController::col('reason', 'Reason'),
                ReportController::col('settled', 'Settled as')], $rows,
                ['voids' => count($voids), 'void_value' => $sum($voids, 'value'), 'returns' => count($returns), 'return_value' => $sum($returns, 'value')]);
        }, 'period'],

    'cashier_summary' => ['sales', 'Cashier summary', 'Per cashier: bills, sales, average bill, all discounts (bill + line + promo + loyalty), voids, returns and tenders', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to'], $f['from'], $f['to'], $f['from'], $f['to']];
            $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b2');
            $rows = Database::fetchAll(
                "SELECT u.name AS cashier, l.name AS location, SUM(b.status <> 'void') AS bills,
                        COALESCE(SUM(IF(b.status <> 'void', b.net_amount, 0)),0) AS net,
                        COALESCE(SUM(IF(b.status <> 'void', b.discount + COALESCE(la.line_disc, 0), 0)),0) AS discounts,
                        SUM(b.status = 'void') AS voids, COALESCE(SUM(IF(b.status = 'void', b.net_amount, 0)),0) AS void_value,
                        (SELECT COUNT(*) FROM sales_returns sr WHERE sr.source_type = 'pos_bill' AND sr.created_by = b.cashier_id AND sr.location_id = b.location_id AND sr.return_date BETWEEN ? AND ?) AS returns,
                        (SELECT GREATEST(COALESCE(SUM(COALESCE((SELECT SUM($retNet) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0)), 0), 0)
                           FROM sales_returns sr JOIN pos_bills b2 ON b2.id = sr.source_id
                          WHERE sr.source_type = 'pos_bill' AND sr.created_by = b.cashier_id AND sr.location_id = b.location_id AND sr.return_date BETWEEN ? AND ?) AS return_value,
                        COALESCE(SUM(IF(b.status <> 'void', b.cash_amount, 0)),0) AS cash, COALESCE(SUM(IF(b.status <> 'void', b.upi_amount, 0)),0) AS upi,
                        COALESCE(SUM(IF(b.status <> 'void', b.card_amount, 0)),0) AS card, COALESCE(SUM(IF(b.status <> 'void', b.voucher_amount, 0)),0) AS voucher,
                        COALESCE(SUM(IF(b.status <> 'void', b.advance_amount, 0)),0) AS advance, COALESCE(SUM(IF(b.status <> 'void', b.exchange_credit, 0)),0) AS exchange,
                        COALESCE(SUM(IF(b.status <> 'void', b.account_amount, 0)),0) AS on_account,
                        SUM(b.status <> 'void' AND b.sync_status = 'needs_review') AS needs_review
                   FROM pos_bills b
                   JOIN users u ON u.user_id = b.cashier_id
                   JOIN locations l ON l.id = b.location_id
                   LEFT JOIN (
                     SELECT bill_id, SUM(discount + COALESCE(promo_discount, 0) + COALESCE(loyalty_discount, 0)) AS line_disc
                       FROM pos_bill_lines GROUP BY bill_id
                   ) la ON la.bill_id = b.id
                  WHERE DATE(b.billed_at) BETWEEN ? AND ?" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY b.cashier_id, u.name, b.location_id, l.name ORDER BY net DESC', $p);
            foreach ($rows as &$x) {
                $x['bills'] = (int)$x['bills'];
                $x['returns'] = (int)$x['returns'];
                $x['average'] = $x['bills'] ? round((float)$x['net'] / $x['bills'], 2) : 0;
                $x['_open'] = '/sales/pos?tab=today';
            }
            unset($x);
            return ReportController::out([
                ReportController::col('cashier', 'Cashier'), ReportController::col('location', 'Counter'), ReportController::col('bills', 'Bills', 'number'), ReportController::col('net', 'Sales', 'money'),
                ReportController::col('average', 'Average bill', 'money'), ReportController::col('discounts', 'Discounts', 'money'), ReportController::col('voids', 'Voids', 'number'), ReportController::col('void_value', 'Voided value', 'money'),
                ReportController::col('returns', 'Returns', 'number'), ReportController::col('return_value', 'Returned value', 'money'),
                ReportController::col('cash', 'Cash', 'money'), ReportController::col('upi', 'UPI', 'money'), ReportController::col('card', 'Card', 'money'),
                ReportController::col('voucher', 'Voucher', 'money'), ReportController::col('advance', 'Advance', 'money'), ReportController::col('exchange', 'Exchange', 'money'),
                ReportController::col('on_account', 'On account', 'money'), ReportController::col('needs_review', 'Needs review', 'number'),
            ], $rows, [
                'bills' => (int)$sum($rows, 'bills'), 'net' => $sum($rows, 'net'), 'discounts' => $sum($rows, 'discounts'),
                'voids' => (int)$sum($rows, 'voids'), 'returns' => (int)$sum($rows, 'returns'), 'return_value' => $sum($rows, 'return_value'),
            ]);
        }, 'period'],

    'shift_register' => ['sales', 'Shift register', 'Every counter shift: float, sales, expected and counted cash, difference and Z report number', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll(
                "SELECT s.shift_no, DATE(s.opened_at) AS day, d.name AS counter, l.name AS location, u.name AS cashier, s.opened_at, s.closed_at, s.opening_float, s.status,
                        (SELECT COUNT(*) FROM pos_bills b WHERE b.shift_id = s.id AND b.status <> 'void') AS bills,
                        (SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b WHERE b.shift_id = s.id AND b.status <> 'void') AS sales,
                        (SELECT COALESCE(SUM(IF(m.type = 'paid_in', m.amount, 0)),0) FROM pos_cash_movements m WHERE m.shift_id = s.id) AS paid_in,
                        (SELECT COALESCE(SUM(IF(m.type = 'paid_out', m.amount, 0)),0) FROM pos_cash_movements m WHERE m.shift_id = s.id) AS paid_out,
                        (SELECT COALESCE(SUM(IF(m.type = 'drop', m.amount, 0)),0) FROM pos_cash_movements m WHERE m.shift_id = s.id) AS drops,
                        s.expected_cash, s.counted_cash, s.variance, s.variance_reason,
                        IF(s.z_no IS NULL, NULL, CONCAT('Z-', d.device_code, '-', LPAD(s.z_no, 4, '0'))) AS z_report
                   FROM pos_shifts s JOIN pos_devices d ON d.id = s.device_id JOIN locations l ON l.id = s.location_id JOIN users u ON u.user_id = s.user_id
                  WHERE DATE(s.opened_at) BETWEEN ? AND ?" . ReportController::loc($f, 's.location_id', $p) . ' ORDER BY s.opened_at DESC', $p);
            foreach ($rows as &$x) $x['_open'] = '/sales/shifts?q=' . urlencode((string)$x['shift_no']);
            unset($x);
            return ReportController::out([ReportController::col('shift_no', 'Shift'), ReportController::col('day', 'Date', 'date'), ReportController::col('counter', 'Counter'), ReportController::col('cashier', 'Opened by'),
                ReportController::col('status', 'Status'), ReportController::col('opening_float', 'Float', 'money'), ReportController::col('bills', 'Bills', 'number'), ReportController::col('sales', 'Sales', 'money'),
                ReportController::col('paid_in', 'Paid in', 'money'), ReportController::col('paid_out', 'Paid out', 'money'), ReportController::col('drops', 'Drops', 'money'),
                ReportController::col('expected_cash', 'Cash expected', 'money'), ReportController::col('counted_cash', 'Cash counted', 'money'), ReportController::col('variance', 'Difference', 'money'),
                ReportController::col('z_report', 'Z report')], $rows,
                ['shifts' => count($rows), 'sales' => $sum($rows, 'sales'), 'paid_out' => $sum($rows, 'paid_out'), 'drops' => $sum($rows, 'drops'), 'variance' => $sum($rows, 'variance')]);
        }, 'period'],

    // GA3-37: Stall Performance & ROI Comparison
    'stall_performance' => ['sales', 'Stall performance & ROI', 'School stalls side by side: pieces sent, net sold, sell-through %, net revenue (all tenders less returns), cost, stall expenses and net margin', 'reports.financial',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['to'], $f['from']];
            $extra = '';
            if ($f['school_id']) { $extra .= ' AND se.school_id = ?'; $p[] = $f['school_id']; }
            $events = Database::fetchAll(
                "SELECT se.id, se.event_no, se.location_id, l.name AS stall, sc.name AS school, se.open_date, se.close_date, se.status
                   FROM stall_events se
                   JOIN locations l ON l.id = se.location_id
                   JOIN schools sc ON sc.id = se.school_id
                  WHERE se.open_date <= ? AND COALESCE(se.close_date, CURDATE()) >= ?$extra"
                    . ReportController::loc($f, 'se.location_id', $p) . ' ORDER BY se.open_date DESC, se.id DESC',
                $p
            );
            $retExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            $rows = [];
            foreach ($events as $ev) {
                $lid = (int)$ev['location_id'];
                $dFrom = max($f['from'], (string)$ev['open_date']);
                $dTo = $ev['close_date'] ? min($f['to'], (string)$ev['close_date']) : $f['to'];
                if ($dFrom > $dTo) { $dFrom = $f['from']; $dTo = $f['to']; }
                $sentQty = (float)Database::value(
                    "SELECT COALESCE(SUM(m.qty), 0) FROM stock_movements m
                      WHERE m.location_id = ? AND m.bucket = 'on_hand' AND m.movement_type = 'transfer_in' AND m.qty > 0
                        AND DATE(m.moved_at) BETWEEN ? AND ?",
                    [$lid, (string)$ev['open_date'], $dTo]
                );
                $salesRow = Database::fetch(
                    "SELECT COUNT(*) AS bills, COALESCE(SUM(b.net_amount),0) AS gross_sales
                       FROM pos_bills b WHERE b.location_id = ? AND b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?",
                    [$lid, $dFrom, $dTo]
                );
                $soldLines = Database::fetchAll(
                    "SELECT pl.variant_id, SUM(pl.qty) AS qty, ROUND(SUM(($posNet) / (1 + pl.tax_rate / 100)), 2) AS taxable
                       FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
                      WHERE b.location_id = ? AND b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?
                      GROUP BY pl.variant_id",
                    [$lid, $dFrom, $dTo]
                );
                $retRow = Database::fetch(
                    "SELECT GREATEST(COALESCE(SUM(t.line_val),0) - COALESCE(SUM(t.clawback),0), 0) AS val,
                            COALESCE(SUM(t.qty), 0) AS qty
                       FROM (
                         SELECT 0 AS clawback,
                                COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0) AS line_val,
                                COALESCE((SELECT SUM(x.qty) FROM sales_return_lines x WHERE x.return_id = sr.id), 0) AS qty
                           FROM sales_returns sr JOIN pos_bills b ON b.id = sr.source_id
                          WHERE sr.source_type = 'pos_bill' AND sr.location_id = ? AND sr.return_date BETWEEN ? AND ?
                       ) t",
                    [$lid, $dFrom, $dTo]
                );
                $soldQty = round(array_sum(array_map(fn($x) => (float)$x['qty'], $soldLines)) - (float)($retRow['qty'] ?? 0), 3);
                $cogs = 0.0;
                foreach ($soldLines as $sl) {
                    [$unit] = SalesReports::unitCost((int)$sl['variant_id']);
                    if ($unit !== null) $cogs += $unit * (float)$sl['qty'];
                }
                $cogs = round($cogs, 2);
                $expenses = round((float)Database::value(
                    "SELECT COALESCE(SUM(e.total), 0) FROM expenses e
                      WHERE e.status = 'posted' AND e.location_id = ? AND e.expense_date BETWEEN ? AND ?",
                    [$lid, $dFrom, $dTo]
                ), 2);
                $gross = round((float)($salesRow['gross_sales'] ?? 0), 2);
                $retVal = round((float)($retRow['val'] ?? 0), 2);
                $netRev = round($gross - $retVal, 2);
                $netMargin = round($netRev - $cogs - $expenses, 2);
                $rows[] = [
                    'event_no' => $ev['event_no'], 'school' => $ev['school'], 'stall' => $ev['stall'],
                    'open_date' => $ev['open_date'], 'close_date' => $ev['close_date'], 'status' => $ev['status'],
                    'sent_qty' => round($sentQty, 3), 'sold_qty' => $soldQty,
                    'sell_through_pct' => $sentQty > 0 ? round(100 * $soldQty / $sentQty, 1) : null,
                    'bills' => (int)($salesRow['bills'] ?? 0), 'gross_sales' => $gross, 'returns' => $retVal,
                    'net_revenue' => $netRev, 'cogs' => $cogs, 'expenses' => $expenses,
                    'net_margin' => $netMargin, 'margin_pct' => $netRev > 0 ? round(100 * $netMargin / $netRev, 1) : null,
                    '_open' => '/schools/stalls/' . (int)$ev['id'],
                ];
            }
            $totNet = $sum($rows, 'net_revenue');
            $totMargin = $sum($rows, 'net_margin');
            return ReportController::out([
                ReportController::col('event_no', 'Event'), ReportController::col('school', 'School'), ReportController::col('stall', 'Stall'),
                ReportController::col('open_date', 'Opened', 'date'), ReportController::col('close_date', 'Closed', 'date'), ReportController::col('status', 'Status'),
                ReportController::col('sent_qty', 'Sent qty', 'qty'), ReportController::col('sold_qty', 'Net sold', 'qty'), ReportController::col('sell_through_pct', 'Sell-through %', 'pct'),
                ReportController::col('bills', 'Bills', 'number'), ReportController::col('gross_sales', 'Gross sales', 'money'), ReportController::col('returns', 'Returns', 'money'),
                ReportController::col('net_revenue', 'Net revenue', 'money'), ReportController::col('cogs', 'Est. cost', 'money'), ReportController::col('expenses', 'Expenses', 'money'),
                ReportController::col('net_margin', 'Net margin', 'money'), ReportController::col('margin_pct', 'Margin %', 'pct'),
            ], $rows, [
                'stalls' => count($rows), 'net_revenue' => $totNet, 'cogs' => $sum($rows, 'cogs'), 'expenses' => $sum($rows, 'expenses'),
                'net_margin' => $totMargin, 'margin_pct' => $totNet > 0 ? round(100 * $totMargin / $totNet, 1) : null,
            ], ['formula' => 'Net revenue = all 7 POS tenders − POS returns in the stall period. Net margin = Net revenue − estimated COGS − posted stall expenses.']);
        }, 'period'],

    // GA3-37: Offers / Promotions Performance
    'offers_performance' => ['sales', 'Offers & promotions performance', 'Bills, pieces, gross sales, promo discount cost, return clawbacks and net revenue per offer', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $extra = '';
            if ($f['school_id']) { $extra .= ' AND b.school_id = ?'; $p[] = $f['school_id']; }
            $rows = Database::fetchAll(
                "SELECT pr.id AS promo_id, pr.code, pr.name AS offer, pr.type, pr.status,
                        COUNT(DISTINCT b.id) AS bills,
                        ROUND(SUM(pl.qty), 3) AS pieces,
                        ROUND(SUM(pl.qty * pl.rate), 2) AS gross_sales,
                        ROUND(SUM(COALESCE(pl.promo_discount, 0)), 2) AS discount_cost,
                        ROUND(SUM(pl.line_total), 2) AS net_sales,
                        COALESCE((SELECT SUM(sr.offer_clawback) FROM sales_returns sr
                                   WHERE sr.source_type = 'pos_bill'
                                     AND sr.return_date BETWEEN ? AND ?
                                     AND EXISTS (SELECT 1 FROM pos_bill_lines pl2 WHERE pl2.bill_id = sr.source_id AND pl2.promotion_id = pr.id)), 0) AS clawbacks
                   FROM promotions pr
                   JOIN pos_bill_lines pl ON pl.promotion_id = pr.id
                   JOIN pos_bills b ON b.id = pl.bill_id
                  WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$extra" . ReportController::loc($f, 'b.location_id', $p) . '
                  GROUP BY pr.id, pr.code, pr.name, pr.type, pr.status ORDER BY net_sales DESC',
                array_merge([$f['from'], $f['to']], $p)
            );
            foreach ($rows as &$x) {
                $x['effective_discount_pct'] = (float)$x['gross_sales'] > 0 ? round(100 * (float)$x['discount_cost'] / (float)$x['gross_sales'], 1) : 0.0;
                $x['_open'] = '/sales/offers/' . (int)$x['promo_id'];
                unset($x['promo_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('code', 'Code'), ReportController::col('offer', 'Offer'), ReportController::col('type', 'Type'), ReportController::col('status', 'Status'),
                ReportController::col('bills', 'Bills', 'number'), ReportController::col('pieces', 'Pieces', 'qty'),
                ReportController::col('gross_sales', 'Gross sales', 'money'), ReportController::col('discount_cost', 'Promo discount', 'money'),
                ReportController::col('effective_discount_pct', 'Discount %', 'pct'), ReportController::col('clawbacks', 'Return clawbacks', 'money'),
                ReportController::col('net_sales', 'Net sales', 'money'),
            ], $rows, [
                'offers' => count($rows), 'bills' => (int)$sum($rows, 'bills'),
                'discount_cost' => $sum($rows, 'discount_cost'), 'clawbacks' => $sum($rows, 'clawbacks'), 'net_sales' => $sum($rows, 'net_sales'),
            ]);
        }, 'period'],
];
