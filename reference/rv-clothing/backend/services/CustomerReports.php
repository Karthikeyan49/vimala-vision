<?php
declare(strict_types=1);

/**
 * The reports of requiremt2.md 6.3 §8 (backend/reports/customers.php): sales by school, class and boy / girl (the
 * class at the sale, kept on each bill); the highest-spending customers; sales by garment, pattern and size; bought
 * vs made; next year from this year's students; measurement lists and standard / alteration / custom quantities.
 */
final class CustomerReports
{
    private static function gender(?string $g): string
    {
        return ['male' => 'Boys', 'female' => 'Girls', 'other' => 'Other'][$g ?? ''] ?? '—';
    }

    public static function schoolClassSales(Request $r, array $f): array
    {
        $out = [];
        $seenStudents = [];
        $touch = function (array $x) use (&$out): string {
            [$c] = ClassLabels::split($x['class_name']);
            $k = (int)$x['school_id'] . '|' . $c . '|' . $x['gender'];
            $out[$k] ??= [
                'school_id' => (int)$x['school_id'], 'school_group' => $x['school_group'], 'school' => $x['school'],
                'class' => $c !== '' ? ClassLabels::show($c) : 'Not given', 'rank' => ClassLabels::rank($c),
                'gender' => self::gender($x['gender']), 'customers' => 0, 'bills' => 0, 'pieces' => 0.0, 'value' => 0.0,
            ];
            return $k;
        };

        // 1. POS bills (prorated net of bill header discount) + distinct students.
        $p = [$f['from'], $f['to']];
        $posNet = ReportController::posLineNetExpr('bl', 'b');
        $sql = "SELECT sc.id AS school_id, COALESCE(g.name, 'No group') AS school_group, sc.name AS school, IF(lst.id IS NULL, b.class_name, lst.class_name) AS class_name, IF(lst.id IS NULL, b.gender, lst.gender) AS gender,
                       COALESCE(bl.student_id, b.student_id) AS student_id, b.id AS doc_id, SUM(bl.qty) AS pieces, ROUND(SUM($posNet), 2) AS value
                  FROM pos_bills b JOIN pos_bill_lines bl ON bl.bill_id = b.id LEFT JOIN students lst ON lst.id = bl.student_id JOIN item_variants iv ON iv.id = bl.variant_id JOIN items it ON it.id = iv.item_id " . PosSchool::eventJoin() . " JOIN schools sc ON sc.id = " . PosSchool::SCHOOL . " LEFT JOIN school_groups g ON g.id = sc.group_id
                 WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?" . ReportController::loc($f, 'b.location_id', $p);
        if ($f['school_id']) { $sql .= ' AND sc.id = ?'; $p[] = $f['school_id']; }
        foreach (Database::fetchAll($sql . ' GROUP BY 1, 2, 3, 4, 5, 6, 7', $p) as $x) {
            $k = $touch($x);
            if ($x['student_id']) $seenStudents[$k][(int)$x['student_id']] = true;
            $out[$k]['bills']++;
            $out[$k]['pieces'] += (float)$x['pieces'];
            $out[$k]['value'] += (float)$x['value'];
        }

        // 2. Invoiced student orders (excluding POS on-account mirror invoices, honoring order discount & GST).
        $p2 = [$f['from'], $f['to']];
        $lineVal = ReportController::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'i');
        $sql2 = "SELECT sc.id AS school_id, COALESCE(g.name, 'No group') AS school_group, sc.name AS school, st.class_name, st.gender,
                        so.student_id, i.id AS doc_id, SUM(dl.qty) AS pieces, ROUND(SUM($lineVal), 2) AS value
                   FROM invoices i
                   JOIN dispatches d ON i.source_type = 'dispatch' AND d.id = i.source_id
                   JOIN dispatch_lines dl ON dl.dispatch_id = d.id
                   JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                   JOIN sales_orders so ON so.id = i.so_id
                   JOIN students st ON st.id = so.student_id
                   JOIN schools sc ON sc.id = so.school_id
                   LEFT JOIN school_groups g ON g.id = sc.group_id
                  WHERE i.doc_type = 'sales' AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                    AND i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p2);
        if ($f['school_id']) { $sql2 .= ' AND so.school_id = ?'; $p2[] = $f['school_id']; }
        foreach (Database::fetchAll($sql2 . ' GROUP BY sc.id, g.name, sc.name, st.class_name, st.gender, so.student_id, i.id', $p2) as $x) {
            $k = $touch($x);
            if ($x['student_id']) $seenStudents[$k][(int)$x['student_id']] = true;
            $out[$k]['bills']++;
            $out[$k]['pieces'] += (float)$x['pieces'];
            $out[$k]['value'] += (float)$x['value'];
        }

        // 3. Deduct POS & order returns when include_returns is enabled.
        if ($f['include_returns']) {
            $pr = [$f['from'], $f['to']];
            $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            $rSql = "SELECT sc.id AS school_id, COALESCE(g.name, 'No group') AS school_group, sc.name AS school, IF(lst.id IS NULL, b.class_name, lst.class_name) AS class_name, IF(lst.id IS NULL, b.gender, lst.gender) AS gender,
                            SUM(x.qty) AS pieces, ROUND(SUM($retNet), 2) AS value
                       FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                       JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id LEFT JOIN students lst ON lst.id = pl.student_id
                       JOIN item_variants iv ON iv.id = x.variant_id JOIN items it ON it.id = iv.item_id " . PosSchool::eventJoin() . "
                       JOIN schools sc ON sc.id = " . PosSchool::SCHOOL . " LEFT JOIN school_groups g ON g.id = sc.group_id
                      WHERE sr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'sr.location_id', $pr);
            if ($f['school_id']) { $rSql .= ' AND sc.id = ?'; $pr[] = $f['school_id']; }
            foreach (Database::fetchAll($rSql . ' GROUP BY 1, 2, 3, 4, 5', $pr) as $x) {
                $k = $touch($x);
                $out[$k]['pieces'] -= (float)$x['pieces'];
                $out[$k]['value'] -= (float)$x['value'];
            }
            $pr2 = [$f['from'], $f['to']];
            $retOrd = ReportController::hasColumn('sales_return_lines', 'credit_money_snapshot')
                ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.total')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.total')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate, 2))"
                : 'ROUND(x.qty * x.rate, 2)';
            $rSql2 = "SELECT sc.id AS school_id, COALESCE(g.name, 'No group') AS school_group, sc.name AS school, st.class_name, st.gender,
                             SUM(x.qty) AS pieces, ROUND(SUM($retOrd), 2) AS value
                        FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                        JOIN sales_orders so ON so.id = sr.so_id JOIN students st ON st.id = so.student_id
                        JOIN schools sc ON sc.id = so.school_id LEFT JOIN school_groups g ON g.id = sc.group_id
                       WHERE sr.source_type = 'dispatch' AND sr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'sr.location_id', $pr2);
            if ($f['school_id']) { $rSql2 .= ' AND so.school_id = ?'; $pr2[] = $f['school_id']; }
            foreach (Database::fetchAll($rSql2 . ' GROUP BY sc.id, g.name, sc.name, st.class_name, st.gender', $pr2) as $x) {
                $k = $touch($x);
                $out[$k]['pieces'] -= (float)$x['pieces'];
                $out[$k]['value'] -= (float)$x['value'];
            }
        }

        foreach ($out as $k => &$row) {
            $row['customers'] = count($seenStudents[$k] ?? []);
            $row['pieces'] = round($row['pieces'], 3);
            $row['value'] = round($row['value'], 2);
        }
        unset($row);
        $rows = array_values($out);
        $byGroup = [];
        foreach ($rows as &$row) {
            $g = (string)$row['school_group'];
            $byGroup[$g] = round(($byGroup[$g] ?? 0.0) + (float)$row['value'], 2);
            $row['_open'] = '/schools?school=' . (int)$row['school_id'];
            unset($row['school_id']);
        }
        unset($row);
        usort($rows, fn($a, $b) => [$a['school_group'], $a['school'], $a['rank'], $a['class'], $a['gender']] <=> [$b['school_group'], $b['school'], $b['rank'], $b['class'], $b['gender']]);
        foreach ($rows as &$row) unset($row['rank']);
        unset($row);
        return ReportController::out([
            ReportController::col('school_group', 'School group'), ReportController::col('school', 'School'), ReportController::col('class', 'Class'), ReportController::col('gender', 'Boys / girls'),
            ReportController::col('customers', 'Customers', 'number'), ReportController::col('bills', 'Bills / orders', 'number'), ReportController::col('pieces', 'Pieces', 'qty'), ReportController::col('value', 'Sales', 'money'),
        ], $rows, ['by_group' => $byGroup, 'pieces' => round(array_sum(array_column($rows, 'pieces')), 3), 'value' => round(array_sum(array_column($rows, 'value')), 2)]);
    }

    public static function topCustomers(Request $r, array $f): array
    {
        // Push school_id and location_ids into SQL BEFORE sorting & slicing top 200 (GA3-36).
        $pSub = [$f['from'], $f['to']];
        $subLoc = ReportController::loc($f, 'b2.location_id', $pSub);
        $pMain = $f['school_id'] ? [$f['school_id'], $f['from'], $f['to']] : [$f['from'], $f['to']];   // the school join comes before the dates
        $mainLoc = ReportController::loc($f, 'b.location_id', $pMain);
        $schoolJoin = '';
        if ($f['school_id']) {
            $schoolJoin = ' JOIN students st_f ON st_f.id = b.student_id AND st_f.school_id = ?';
        }
        $bills = "SELECT b.student_id AS id, COUNT(*) AS bills, SUM(b.net_amount) AS value, MAX(b.net_amount) AS top_bill, MAX(b.billed_at) AS last_at,
                         (SELECT COALESCE(SUM(bl.qty),0) FROM pos_bill_lines bl JOIN pos_bills b2 ON b2.id = bl.bill_id
                           WHERE b2.student_id = b.student_id AND b2.status <> 'void' AND DATE(b2.billed_at) BETWEEN ? AND ?$subLoc) AS pieces
                    FROM pos_bills b$schoolJoin
                   WHERE b.student_id IS NOT NULL AND b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$mainLoc GROUP BY b.student_id";
        $agg = [];
        foreach (Database::fetchAll($bills, array_merge($pSub, $pMain)) as $x) {
            $agg[(int)$x['id']] = ['bills' => (int)$x['bills'], 'orders' => 0, 'value' => (float)$x['value'], 'top_bill' => (float)$x['top_bill'], 'pieces' => (float)$x['pieces'], 'last_at' => substr((string)$x['last_at'], 0, 10)];
        }
        // Invoiced student orders (excluding POS on-account mirror invoices).
        $p2 = $f['school_id'] ? [$f['school_id'], $f['from'], $f['to']] : [$f['from'], $f['to']];
        $ordSchool = '';
        if ($f['school_id']) { $ordSchool = ' JOIN students st_o ON st_o.id = so.student_id AND st_o.school_id = ?'; }
        $orders = "SELECT so.student_id AS id, COUNT(DISTINCT i.id) AS orders, SUM(i.total) AS value, MAX(i.total) AS top_bill, MAX(i.invoice_date) AS last_at
                     FROM invoices i JOIN sales_orders so ON so.id = i.so_id$ordSchool
                    WHERE so.student_id IS NOT NULL AND i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                      AND i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p2) . ' GROUP BY so.student_id';
        foreach (Database::fetchAll($orders, $p2) as $x) {
            $a = $agg[(int)$x['id']] ?? ['bills' => 0, 'orders' => 0, 'value' => 0.0, 'top_bill' => 0.0, 'pieces' => 0.0, 'last_at' => ''];
            $a['orders'] = (int)$x['orders'];
            $a['value'] += (float)$x['value'];
            $a['top_bill'] = max($a['top_bill'], (float)$x['top_bill']);
            $a['last_at'] = max($a['last_at'], (string)$x['last_at']);
            $agg[(int)$x['id']] = $a;
        }
        // Deduct POS & order returns when include_returns is enabled.
        if ($f['include_returns']) {
            $pr = $f['school_id'] ? [$f['school_id'], $f['from'], $f['to']] : [$f['from'], $f['to']];
            $retSchool = '';
            if ($f['school_id']) { $retSchool = ' JOIN students st_r ON st_r.id = b.student_id AND st_r.school_id = ?'; }
            $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            foreach (Database::fetchAll(
                "SELECT b.student_id AS id, SUM(x.qty) AS pieces, ROUND(SUM($retNet), 2) AS val
                   FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                   JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id$retSchool
                   LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                  WHERE b.student_id IS NOT NULL AND sr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'sr.location_id', $pr) . ' GROUP BY b.student_id', $pr
            ) as $x) {
                $id = (int)$x['id'];
                if (!isset($agg[$id])) continue;
                $agg[$id]['pieces'] = round($agg[$id]['pieces'] - (float)$x['pieces'], 3);
                $agg[$id]['value'] = round($agg[$id]['value'] - (float)$x['val'], 2);
            }
            $pr2 = [$f['from'], $f['to']];
            $ordRetSchool = '';
            if ($f['school_id']) { $ordRetSchool = ' JOIN students st_ro ON st_ro.id = so.student_id AND st_ro.school_id = ?'; $pr2[] = $f['school_id']; }
            foreach (Database::fetchAll(
                "SELECT so.student_id AS id, SUM(i.total) AS val
                   FROM invoices i JOIN sales_orders so ON so.id = i.so_id$ordRetSchool
                   LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                  WHERE so.student_id IS NOT NULL AND i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                    AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                    AND i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $pr2) . ' GROUP BY so.student_id', $pr2
            ) as $x) {
                $id = (int)$x['id'];
                if (!isset($agg[$id])) continue;
                $agg[$id]['value'] = round($agg[$id]['value'] - (float)$x['val'], 2);
            }
        }
        if (!$agg) return self::topOut([]);
        uasort($agg, fn($a, $b) => $b['value'] <=> $a['value']);
        $ids = array_slice(array_keys($agg), 0, 200);
        $people = [];
        foreach (Database::fetchAll('SELECT s.id, s.name, s.kind, s.phone, s.class_name, sc.name AS school, cp.name AS client FROM students s LEFT JOIN schools sc ON sc.id = s.school_id LEFT JOIN parties cp ON cp.id = s.party_id WHERE s.id IN (' . Database::placeholders($ids) . ')', $ids) as $x) $people[(int)$x['id']] = $x;
        $rows = [];
        foreach ($ids as $id) {
            $x = $people[$id] ?? null;
            if (!$x) continue;
            $rows[] = ['name' => $x['name'], 'kind' => ['student' => 'Student', 'corporate' => 'Corporate', 'regular' => 'Regular'][$x['kind']] ?? $x['kind'],
                'of' => $x['school'] ?? $x['client'] ?? '', 'class' => $x['class_name'], 'phone' => $x['phone'],
                '_open' => '/sales/students/' . (int)$id] + $agg[$id];
        }
        return self::topOut($rows);
    }

    private static function topOut(array $rows): array
    {
        return ReportController::out([
            ReportController::col('name', 'Customer'), ReportController::col('kind', 'Type'), ReportController::col('of', 'School / client'), ReportController::col('class', 'Class now'), ReportController::col('phone', 'Mobile'),
            ReportController::col('bills', 'Bills', 'number'), ReportController::col('orders', 'Orders', 'number'), ReportController::col('pieces', 'Pieces (counter)', 'qty'),
            ReportController::col('top_bill', 'Highest bill', 'money'), ReportController::col('value', 'Spent', 'money'), ReportController::col('last_at', 'Last bought', 'date'),
        ], $rows, ['value' => round(array_sum(array_column($rows, 'value')), 2), 'customers' => count($rows)]);
    }

    public static function patternSizeSales(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $posNet = ReportController::posLineNetExpr('bl', 'b');
        $sql = "SELECT i.sku, i.name AS item, COALESCE(pt.name, '') AS pattern, v.size, v.sort_order, SUM(bl.qty) AS pieces, ROUND(SUM($posNet), 2) AS value, 'counter' AS src
                  FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id JOIN item_variants v ON v.id = bl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns pt ON pt.id = bl.pattern_id
                 WHERE b.status <> 'void' AND i.item_type = 'garment' AND DATE(b.billed_at) BETWEEN ? AND ?" . ReportController::loc($f, 'b.location_id', $p) . ReportController::item($f, 'i', $p)
             . ' GROUP BY i.sku, i.name, pt.name, v.size, v.sort_order';
        $rows = Database::fetchAll($sql, $p);
        $p2 = [$f['from'], $f['to']];
        $lineVal = ReportController::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'inv');
        $sql2 = "SELECT i.sku, i.name AS item, COALESCE(pt.name, '') AS pattern, v.size, v.sort_order, SUM(dl.qty) AS pieces, ROUND(SUM($lineVal), 2) AS value, 'order' AS src
                   FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                   JOIN invoices inv ON inv.id = d.invoice_id AND inv.doc_type = 'sales' AND inv.source_type <> 'pos_bill' AND inv.status <> 'cancelled'
                   JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN sales_orders so ON so.id = d.so_id
                   JOIN item_variants v ON v.id = dl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns pt ON pt.id = sl.pattern_id
                  WHERE d.status <> 'cancelled' AND i.item_type = 'garment' AND inv.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'inv.location_id', $p2) . ReportController::item($f, 'i', $p2)
              . ' GROUP BY i.sku, i.name, pt.name, v.size, v.sort_order';
        $out = [];
        $apply = function (array $list, int $sign) use (&$out) {
            foreach ($list as $x) {
                $k = $x['item'] . '|' . $x['pattern'] . '|' . $x['size'];
                $out[$k] ??= ['item' => $x['item'], 'pattern' => $x['pattern'] ?: '—', 'size' => $x['size'], 'sort' => (int)$x['sort_order'], 'counter' => 0.0, 'orders' => 0.0, 'pieces' => 0.0, 'value' => 0.0,
                    '_open' => '/inventory/items?q=' . urlencode((string)$x['sku'])];
                $out[$k][$x['src'] === 'counter' ? 'counter' : 'orders'] += $sign * (float)$x['pieces'];
                $out[$k]['pieces'] += $sign * (float)$x['pieces'];
                $out[$k]['value'] += $sign * (float)$x['value'];
            }
        };
        $apply($rows, 1);
        $apply(Database::fetchAll($sql2, $p2), 1);
        if ($f['include_returns']) {
            $pr = [$f['from'], $f['to']];
            $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            $apply(Database::fetchAll(
                "SELECT i.sku, i.name AS item, COALESCE(pt.name, '') AS pattern, v.size, v.sort_order, SUM(x.qty) AS pieces, ROUND(SUM($retNet), 2) AS value, 'counter' AS src
                   FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                   JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id
                   LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                   JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns pt ON pt.id = pl.pattern_id
                  WHERE i.item_type = 'garment' AND sr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'sr.location_id', $pr) . ReportController::item($f, 'i', $pr)
                . ' GROUP BY i.sku, i.name, pt.name, v.size, v.sort_order', $pr
            ), -1);
            $pr2 = [$f['from'], $f['to']];
            $retOrd = ReportController::hasColumn('sales_return_lines', 'credit_money_snapshot')
                ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.total')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.total')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate, 2))"
                : 'ROUND(x.qty * x.rate, 2)';
            $apply(Database::fetchAll(
                "SELECT i.sku, i.name AS item, COALESCE(pt.name, '') AS pattern, v.size, v.sort_order, SUM(x.qty) AS pieces, ROUND(SUM($retOrd), 2) AS value, 'order' AS src
                   FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                   LEFT JOIN dispatch_lines dl ON sr.source_type = 'dispatch' AND dl.id = x.source_line_id
                   LEFT JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                   JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns pt ON pt.id = sl.pattern_id
                  WHERE sr.source_type = 'dispatch' AND i.item_type = 'garment' AND sr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'sr.location_id', $pr2) . ReportController::item($f, 'i', $pr2)
                . ' GROUP BY i.sku, i.name, pt.name, v.size, v.sort_order', $pr2
            ), -1);
        }
        $rows = array_values($out);
        foreach ($rows as &$row) {
            $row['counter'] = round($row['counter'], 3);
            $row['orders'] = round($row['orders'], 3);
            $row['pieces'] = round($row['pieces'], 3);
            $row['value'] = round($row['value'], 2);
        }
        unset($row);
        usort($rows, fn($a, $b) => [$a['item'], $a['pattern'], $a['sort'], $a['size']] <=> [$b['item'], $b['pattern'], $b['sort'], $b['size']]);
        foreach ($rows as &$row) unset($row['sort']);
        unset($row);
        return ReportController::out([
            ReportController::col('item', 'Garment'), ReportController::col('pattern', 'Pattern'), ReportController::col('size', 'Size'),
            ReportController::col('counter', 'Counter', 'qty'), ReportController::col('orders', 'Orders', 'qty'), ReportController::col('pieces', 'Pieces', 'qty'), ReportController::col('value', 'Sales', 'money'),
        ], $rows, ['pieces' => round(array_sum(array_column($rows, 'pieces')), 3), 'value' => round(array_sum(array_column($rows, 'value')), 2)]);
    }

    public static function boughtVsMade(Request $r, array $f): array
    {
        $labels = ['purchased' => 'Bought (traded)', 'manufactured' => 'Made here', 'both' => 'Bought and made'];
        $rows = [];
        foreach ($labels as $k => $label) $rows[$k] = ['sourcing' => $label, 'items' => 0, 'sold_pcs' => 0.0, 'sold_value' => 0.0, 'bought_in' => 0.0, 'made' => 0.0, 'open_buy' => 0.0, 'open_make' => 0.0, 'open_stock' => 0.0, '_open' => '/inventory/items?sourcing=' . $k];
        $p = [$f['from'], $f['to']];
        foreach (Database::fetchAll("SELECT i.sourcing, COUNT(DISTINCT i.id) AS items, SUM(bl.qty) AS q, SUM(bl.line_total) AS v FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id JOIN item_variants iv ON iv.id = bl.variant_id JOIN items i ON i.id = iv.item_id
                   WHERE b.status <> 'void' AND i.item_type = 'garment' AND DATE(b.billed_at) BETWEEN ? AND ?" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY i.sourcing', $p) as $x) {
            $rows[$x['sourcing']]['sold_pcs'] += (float)$x['q']; $rows[$x['sourcing']]['sold_value'] += (float)$x['v']; $rows[$x['sourcing']]['items'] = max($rows[$x['sourcing']]['items'], (int)$x['items']);
        }
        $p = [$f['from'], $f['to']];
        foreach (Database::fetchAll("SELECT i.sourcing, SUM(dl.qty) AS q, SUM(dl.qty * sl.amount / NULLIF(sl.qty, 0)) AS v FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                   JOIN item_variants iv ON iv.id = dl.variant_id JOIN items i ON i.id = iv.item_id WHERE d.status <> 'cancelled' AND i.item_type = 'garment' AND d.dispatch_date BETWEEN ? AND ?" . ReportController::loc($f, 'd.location_id', $p) . ' GROUP BY i.sourcing', $p) as $x) {
            $rows[$x['sourcing']]['sold_pcs'] += (float)$x['q']; $rows[$x['sourcing']]['sold_value'] += (float)$x['v'];
        }
        $p = [$f['from'], $f['to']];
        foreach (Database::fetchAll("SELECT i.sourcing, SUM(gl.qty_accepted) AS q FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id JOIN item_variants iv ON iv.id = gl.variant_id JOIN items i ON i.id = iv.item_id
                   WHERE g.status <> 'cancelled' AND i.item_type = 'garment' AND g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'g.location_id', $p) . ' GROUP BY i.sourcing', $p) as $x) {
            $rows[$x['sourcing']]['bought_in'] += (float)$x['q'];
        }
        $p = [$f['from'], $f['to']];
        foreach (Database::fetchAll("SELECT i.sourcing, SUM(rl.good_qty) AS q FROM wo_receipt_lines rl JOIN wo_receipts r ON r.id = rl.receipt_id JOIN item_variants iv ON iv.id = rl.variant_id JOIN items i ON i.id = iv.item_id
                   WHERE r.received_date BETWEEN ? AND ?" . ReportController::loc($f, 'r.location_id', $p) . ' GROUP BY i.sourcing', $p) as $x) {
            $rows[$x['sourcing']]['made'] += (float)$x['q'];
        }
        // How open order lines are being met now.
        foreach (Database::fetchAll("SELECT i.sourcing, sl.fulfilment, SUM(GREATEST(sl.qty - sl.dispatched_qty, 0)) AS q FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN item_variants iv ON iv.id = sl.variant_id JOIN items i ON i.id = iv.item_id
                   WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched') AND i.item_type = 'garment' GROUP BY i.sourcing, sl.fulfilment") as $x) {
            $col = in_array($x['fulfilment'], ['buy', 'buy_process'], true) ? 'open_buy' : ($x['fulfilment'] === 'make' ? 'open_make' : 'open_stock');
            $rows[$x['sourcing']][$col] += (float)$x['q'];
        }
        return ReportController::out([
            ReportController::col('sourcing', 'Items that are'), ReportController::col('sold_pcs', 'Sold (pieces)', 'qty'), ReportController::col('sold_value', 'Sold (value)', 'money'),
            ReportController::col('bought_in', 'Bought in', 'qty'), ReportController::col('made', 'Made (work cards)', 'qty'),
            ReportController::col('open_stock', 'Open orders: from stock', 'qty'), ReportController::col('open_buy', 'Open orders: to buy', 'qty'), ReportController::col('open_make', 'Open orders: to make', 'qty'),
        ], array_values($rows), ['sold_value' => round(array_sum(array_column($rows, 'sold_value')), 2)]);
    }

    public static function nextYear(Request $r, array $f): array
    {
        $p = [];
        $sql = "SELECT s.id, s.school_id, sc.name AS school, sc.season, s.class_name, s.gender FROM students s JOIN schools sc ON sc.id = s.school_id WHERE s.kind = 'student' AND s.is_active = 1";
        if ($f['school_id']) { $sql .= ' AND s.school_id = ?'; $p[] = $f['school_id']; }
        $students = Database::fetchAll($sql, $p);
        // What each bought this season (from the period chosen): pieces and value.
        $p = [$f['from'], $f['to']];
        $bought = [];
        foreach (Database::fetchAll("SELECT b.student_id, SUM(bl.qty) AS q, SUM(bl.line_total) AS v FROM pos_bills b JOIN pos_bill_lines bl ON bl.bill_id = b.id
                   WHERE b.status <> 'void' AND b.student_id IS NOT NULL AND DATE(b.billed_at) BETWEEN ? AND ? GROUP BY b.student_id", $p) as $x) $bought[(int)$x['student_id']] = [(float)$x['q'], (float)$x['v']];
        $out = [];
        foreach ($students as $s) {
            $next = ClassLabels::next($s['class_name']);
            $leaves = ClassLabels::isLast($s['class_name']);
            [$c] = ClassLabels::split($next ?? '');
            $label = $leaves ? 'Passing out' : ($c !== '' ? ClassLabels::show($c) : 'Class not known');
            $k = $s['school'] . '|' . $label;
            $out[$k] ??= ['school' => $s['school'], 'next_season' => StudentController::nextSeason($s['season']), 'class' => $label, 'rank' => $leaves ? 200 : ClassLabels::rank($c), 'boys' => 0, 'girls' => 0, 'students' => 0, 'bought' => 0, 'pieces' => 0.0, 'value' => 0.0, '_open' => '/schools?school=' . (int)$s['school_id']];
            $out[$k]['students']++;
            if ($s['gender'] === 'male') $out[$k]['boys']++;
            if ($s['gender'] === 'female') $out[$k]['girls']++;
            if (isset($bought[(int)$s['id']])) { $out[$k]['bought']++; $out[$k]['pieces'] += $bought[(int)$s['id']][0]; $out[$k]['value'] += $bought[(int)$s['id']][1]; }
        }
        $rows = array_values($out);
        usort($rows, fn($a, $b) => [$a['school'], $a['rank']] <=> [$b['school'], $b['rank']]);
        foreach ($rows as &$row) unset($row['rank']);
        unset($row);
        return ReportController::out([
            ReportController::col('school', 'School'), ReportController::col('next_season', 'Season'), ReportController::col('class', 'Class next season'),
            ReportController::col('boys', 'Boys', 'number'), ReportController::col('girls', 'Girls', 'number'), ReportController::col('students', 'Students', 'number'),
            ReportController::col('bought', 'Bought this period', 'number'), ReportController::col('pieces', 'Pieces they bought', 'qty'), ReportController::col('value', 'Value they bought', 'money'),
        ], $rows, ['students' => array_sum(array_column($rows, 'students'))]);
    }

    public static function measurementList(Request $r, array $f): array
    {
        $p = [];
        $sql = "m.status = 'approved'";
        if ($f['school_id']) { $sql .= ' AND m.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['party_id']) { $sql .= ' AND m.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['item_id']) { $sql .= ' AND m.item_id = ?'; $p[] = $f['item_id']; }
        $rows = Database::fetchAll("SELECT m.id, m.record_no, st.name AS person, st.phone, COALESCE(sc.name, cp.name, 'Regular') AS of_name, m.class_name, m.gender, i.name AS item, p.name AS pattern,
                  tv.size AS trial_size, fv.size AS final_size, m.fit_type, m.measurements, m.item_id, m.instructions, m.measured_on, so.so_no
             FROM measurement_records m JOIN students st ON st.id = m.customer_id JOIN items i ON i.id = m.item_id LEFT JOIN schools sc ON sc.id = m.school_id LEFT JOIN parties cp ON cp.id = m.party_id
             LEFT JOIN patterns p ON p.id = m.pattern_id LEFT JOIN item_variants tv ON tv.id = m.trial_variant_id LEFT JOIN item_variants fv ON fv.id = m.final_variant_id LEFT JOIN sales_orders so ON so.id = m.so_id
            WHERE $sql ORDER BY of_name, i.name, m.class_name, st.name LIMIT 5000", $p);
        $labels = [];
        foreach ($rows as &$x) {
            $labels[$x['item_id']] ??= array_column(MeasurementController::fieldsFor((int)$x['item_id']), 'label', 'code');
            $vals = MeasurementController::decode($x['measurements']);
            $x['measurements'] = implode(', ', array_map(fn($k, $v) => ($labels[$x['item_id']][$k] ?? $k) . ' ' . $v, array_keys($vals), $vals));
            $x['gender'] = self::gender($x['gender']);
            $x['fit_type'] = ['standard' => 'Standard', 'alteration' => 'Alteration', 'custom' => 'Custom'][$x['fit_type']];
            $x['_open'] = '/sales/measurements?q=' . urlencode((string)$x['record_no']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('of_name', 'School / client'), ReportController::col('person', 'Person'), ReportController::col('class_name', 'Class'), ReportController::col('gender', 'Boys / girls'),
            ReportController::col('item', 'Garment'), ReportController::col('pattern', 'Pattern'), ReportController::col('trial_size', 'Trial size'), ReportController::col('final_size', 'Final size'),
            ReportController::col('fit_type', 'Fit'), ReportController::col('measurements', 'Measurements'), ReportController::col('instructions', 'Instructions'), ReportController::col('so_no', 'Order'),
        ], $rows, ['people' => count(array_unique(array_column($rows, 'person')))]);
    }

    public static function fitSummary(Request $r, array $f): array
    {
        $p = [];
        $sql = "m.status = 'approved'";
        if ($f['school_id']) { $sql .= ' AND m.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['party_id']) { $sql .= ' AND m.party_id = ?'; $p[] = $f['party_id']; }
        $rows = Database::fetchAll("SELECT sc.id AS school_id, COALESCE(sc.name, cp.name, 'Regular customers') AS of_name, i.name AS item, COALESCE(p.name, '') AS pattern,
                  SUM(IF(m.fit_type = 'standard', m.qty, 0)) AS standard, SUM(IF(m.fit_type = 'alteration', m.qty, 0)) AS alteration, SUM(IF(m.fit_type = 'custom', m.qty, 0)) AS custom,
                  SUM(m.qty) AS total, COUNT(DISTINCT m.customer_id) AS people, SUM(IF(m.so_id IS NULL, m.qty, 0)) AS not_ordered
             FROM measurement_records m JOIN items i ON i.id = m.item_id LEFT JOIN schools sc ON sc.id = m.school_id LEFT JOIN parties cp ON cp.id = m.party_id LEFT JOIN patterns p ON p.id = m.pattern_id
            WHERE $sql GROUP BY sc.id, of_name, i.name, p.name ORDER BY of_name, i.name, p.name", $p);
        foreach ($rows as &$x) {
            $x['_open'] = $x['school_id'] ? '/sales/measurements?school_id=' . (int)$x['school_id'] : '/sales/measurements';
            unset($x['school_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('of_name', 'School / client'), ReportController::col('item', 'Garment'), ReportController::col('pattern', 'Pattern'), ReportController::col('people', 'People', 'number'),
            ReportController::col('standard', 'Standard size', 'qty'), ReportController::col('alteration', 'Standard + alteration', 'qty'), ReportController::col('custom', 'Custom-stitched', 'qty'),
            ReportController::col('total', 'Pieces', 'qty'), ReportController::col('not_ordered', 'Not yet ordered', 'qty'),
        ], $rows, ['standard' => array_sum(array_column($rows, 'standard')), 'alteration' => array_sum(array_column($rows, 'alteration')), 'custom' => array_sum(array_column($rows, 'custom'))]);
    }
}
