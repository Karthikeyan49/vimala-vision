<?php
declare(strict_types=1);

/**
 * Reports added with the developer brief v2.0 (docs/BRIEF-V2-PLAN.md):
 * Phase 1-3 (brief_v2.php) and Phase 6 Combined Analysis (analysis.php).
 */
final class BriefReports
{
    /** Sales per school group and branch (I6, ANA-05, D8): counter bills and handover-invoiced orders, group total first. */
    public static function schoolGroupSales(Request $r, array $f): array
    {
        $agg = [];
        if (!$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p = [$f['from'], $f['to']];
            $typeSql = $f['channel'] === 'stall' ? " AND l.type = 'stall'" : ($f['channel'] === 'retail_pos' ? " AND l.type <> 'stall'" : '');
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            $bills = "SELECT " . PosSchool::SCHOOL . " AS sid, COUNT(DISTINCT b.id) AS docs, ROUND(SUM($posNet), 2) AS value
                        FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN locations l ON l.id = b.location_id
                        JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id " . PosSchool::eventJoin() . "
                       WHERE b.status <> 'void' AND " . PosSchool::SCHOOL . " IS NOT NULL AND DATE(b.billed_at) BETWEEN ? AND ?$typeSql"
                . ReportController::loc($f, 'b.location_id', $p)
                . ($f['school_id'] ? ' AND ' . PosSchool::SCHOOL . ' = ' . (int)$f['school_id'] : '')
                . ' GROUP BY sid';
            foreach (Database::fetchAll($bills, $p) as $x) {
                $agg[(int)$x['sid']] = ['bills' => (int)$x['docs'], 'counter' => (float)$x['value'], 'orders' => 0, 'order_value' => 0.0];
            }
            if ($f['include_returns']) {
                $pr = [$f['from'], $f['to']];
                $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                $posRet = "SELECT " . PosSchool::SCHOOL . " AS sid, ROUND(SUM($retNet), 2) AS val
                             FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                             JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id
                             JOIN locations l ON l.id = sr.location_id
                             LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                             JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id " . PosSchool::eventJoin() . "
                            WHERE " . PosSchool::SCHOOL . " IS NOT NULL AND sr.return_date BETWEEN ? AND ?$typeSql"
                    . ReportController::loc($f, 'sr.location_id', $pr)
                    . ($f['school_id'] ? ' AND ' . PosSchool::SCHOOL . ' = ' . (int)$f['school_id'] : '')
                    . ' GROUP BY sid';
                foreach (Database::fetchAll($posRet, $pr) as $x) {
                    $sid = (int)$x['sid'];
                    $agg[$sid] ??= ['bills' => 0, 'counter' => 0.0, 'orders' => 0, 'order_value' => 0.0];
                    $agg[$sid]['counter'] -= (float)$x['val'];
                }
            }
        }
        if (!$f['channel'] || !in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p2 = [$f['from'], $f['to']];
            // D8 / GA3-10: an order sale counts once at handover (the dispatch invoice location i.location_id), excluding POS on-account mirror invoices.
            $chSql = $f['channel'] ? ' AND so.channel = ?' : '';
            if ($f['channel']) $p2[] = $f['channel'];
            $docSql = $f['include_returns'] ? "i.doc_type IN ('sales','debit_note','credit_note')" : "i.doc_type IN ('sales','debit_note')";
            $orders = "SELECT COALESCE(so.school_id, d.school_id) AS sid, COUNT(DISTINCT IF(i.doc_type IN ('sales','debit_note'), i.id, NULL)) AS docs,
                              SUM(IF(i.doc_type = 'credit_note', -i.total, i.total)) AS value
                         FROM invoices i
                         LEFT JOIN dispatches d ON i.source_type = 'dispatch' AND d.id = i.source_id
                         LEFT JOIN sales_orders so ON so.id = i.so_id
                         LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                        WHERE $docSql AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                          AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                          AND COALESCE(so.school_id, d.school_id) IS NOT NULL
                          AND i.invoice_date BETWEEN ? AND ?"
                . ReportController::loc($f, 'i.location_id', $p2) . $chSql
                . ($f['school_id'] ? ' AND COALESCE(so.school_id, d.school_id) = ' . (int)$f['school_id'] : '')
                . ' GROUP BY sid';
            foreach (Database::fetchAll($orders, $p2) as $x) {
                $sid = (int)$x['sid'];
                $agg[$sid] ??= ['bills' => 0, 'counter' => 0.0, 'orders' => 0, 'order_value' => 0.0];
                $agg[$sid]['orders'] = (int)$x['docs'];
                $agg[$sid]['order_value'] = round((float)$x['value'], 2);
            }
        }
        if (!$agg) return self::groupOut([]);
        $schools = Database::fetchAll('SELECT s.id, s.name, g.id AS gid, g.name AS gname FROM schools s LEFT JOIN school_groups g ON g.id = s.group_id WHERE s.id IN (' . Database::placeholders(array_keys($agg)) . ')', array_keys($agg));
        $rows = [];
        $groups = [];
        foreach ($schools as $s) {
            $sid = (int)$s['id'];
            $a = $agg[$sid];
            $g = $s['gname'] ?? 'No group';
            $counterVal = round($a['counter'], 2);
            $orderVal = round($a['order_value'], 2);
            $row = [
                'group' => $g, 'branch' => $s['name'], 'bills' => $a['bills'], 'counter' => $counterVal,
                'orders' => $a['orders'], 'order_value' => $orderVal, 'total' => round($counterVal + $orderVal, 2),
                '_open' => "/schools?school=$sid",
            ];
            $rows[] = $row;
            $groups[$g] ??= ['group' => $g, 'branch' => 'Group total', 'bills' => 0, 'counter' => 0.0, 'orders' => 0, 'order_value' => 0.0, 'total' => 0.0, 'is_group' => true];
            foreach (['bills', 'counter', 'orders', 'order_value', 'total'] as $k) {
                $groups[$g][$k] = $k === 'bills' || $k === 'orders' ? $groups[$g][$k] + $row[$k] : round($groups[$g][$k] + $row[$k], 2);
            }
        }
        $out = [];
        ksort($groups);
        foreach ($groups as $g => $tot) {
            $out[] = $tot;
            $branches = array_values(array_filter($rows, fn($x) => $x['group'] === $g));
            usort($branches, fn($a, $b) => $b['total'] <=> $a['total']);
            foreach ($branches as $b) $out[] = $b;
        }
        return self::groupOut($out);
    }

    private static function groupOut(array $rows): array
    {
        $branches = array_values(array_filter($rows, fn($x) => empty($x['is_group'])));
        return ReportController::out([
            ReportController::col('group', 'School group'), ReportController::col('branch', 'Branch'), ReportController::col('bills', 'Bills', 'number'),
            ReportController::col('counter', 'Counter sales', 'money'), ReportController::col('orders', 'Invoices', 'number'), ReportController::col('order_value', 'Order value', 'money'),
            ReportController::col('total', 'Total', 'money'),
        ], $rows, ['counter' => round(array_sum(array_column($branches, 'counter')), 2), 'order_value' => round(array_sum(array_column($branches, 'order_value')), 2),
                   'total' => round(array_sum(array_column($branches, 'total')), 2)],
            ['formula' => 'D8 attribution: counter bills count at the stall/counter; order sales count once at the handover invoice location. Group total rows sum only the branches under them (excluded from grand totals to prevent double-counting).']);
    }

    /**
     * Where an order's sale, stock and money belong (brief v2 XBR-03, D8): booked at (origin), stock from (each dispatch's
     * location), money received at each place, and handed over at. Each order appears once — no double counting across locations.
     */
    public static function orderAttribution(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to'], $f['from'], $f['to'], $f['from'], $f['to']];
        $locSql = '';
        if ($f['location_ids']) {
            $ph = Database::placeholders($f['location_ids']);
            $locSql = " AND (COALESCE(so.origin_location_id, so.fulfil_location_id) IN ($ph)
                          OR so.fulfil_location_id IN ($ph)
                          OR EXISTS (SELECT 1 FROM dispatches dx WHERE dx.so_id = so.id AND dx.status <> 'cancelled' AND dx.location_id IN ($ph))
                          OR EXISTS (SELECT 1 FROM order_payments opx WHERE opx.so_id = so.id AND opx.location_id IN ($ph)))";
            array_push($p, ...$f['location_ids'], ...$f['location_ids'], ...$f['location_ids'], ...$f['location_ids']);
        } elseif ($f['restricted']) {
            $locSql = ' AND 1 = 0';
        }
        $extra = '';
        if ($f['school_id']) { $extra .= ' AND so.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['party_id']) { $extra .= ' AND so.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['channel'] && $f['channel'] !== 'counter') { $extra .= ' AND so.channel = ?'; $p[] = $f['channel']; }
        if ($f['channel'] === 'counter') return ReportController::out([ReportController::col('so_no', 'Order')], []);

        $sql = "SELECT so.id, so.so_no, so.order_date, so.total, p.name AS customer, ol.name AS origin, fl.name AS fulfil
                  FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN locations ol ON ol.id = so.origin_location_id JOIN locations fl ON fl.id = so.fulfil_location_id
                 WHERE so.status NOT IN ('draft','cancelled')
                   AND (so.order_date BETWEEN ? AND ?
                        OR EXISTS (SELECT 1 FROM dispatches d WHERE d.so_id = so.id AND d.status <> 'cancelled' AND DATE(COALESCE(d.delivered_at, d.packed_at)) BETWEEN ? AND ?)
                        OR EXISTS (SELECT 1 FROM order_payments op WHERE op.so_id = so.id AND DATE(op.created_at) BETWEEN ? AND ?))
                   $locSql$extra
                   AND (EXISTS (SELECT 1 FROM order_payments op WHERE op.so_id = so.id) OR EXISTS (SELECT 1 FROM dispatches d WHERE d.so_id = so.id AND d.status <> 'cancelled'))
                 ORDER BY so.order_date DESC, so.id DESC";
        $rows = [];
        $saleByLoc = [];
        $moneyByLoc = [];
        foreach (Database::fetchAll($sql, $p) as $o) {
            $oid = (int)$o['id'];
            $money = Database::fetchAll('SELECT op.location_id, l.name, SUM(op.amount) AS amt FROM order_payments op JOIN locations l ON l.id = op.location_id WHERE op.so_id = ? GROUP BY op.location_id, l.name ORDER BY MIN(op.id)', [$oid]);
            $hand = Database::fetchAll("SELECT DISTINCT d.location_id, l.name FROM dispatches d JOIN locations l ON l.id = d.location_id WHERE d.so_id = ? AND d.status <> 'cancelled'", [$oid]);
            $inv = Database::fetchAll("SELECT i.location_id, l.name, SUM(IF(i.doc_type = 'credit_note', -i.total, i.total)) AS amt
                                         FROM invoices i JOIN locations l ON l.id = i.location_id
                                        WHERE i.so_id = ? AND i.status <> 'cancelled' GROUP BY i.location_id, l.name ORDER BY MIN(i.id)", [$oid]);
            $sold = round(array_sum(array_map(fn($x) => (float)$x['amt'], $inv)), 2);
            $received = round(array_sum(array_map(fn($x) => (float)$x['amt'], $money)), 2);
            foreach ($money as $m) $moneyByLoc[$m['name']] = round(($moneyByLoc[$m['name']] ?? 0) + (float)$m['amt'], 2);
            foreach ($inv as $iv) $saleByLoc[$iv['name']] = round(($saleByLoc[$iv['name']] ?? 0) + (float)$iv['amt'], 2);
            $handedNames = array_values(array_unique(array_merge(array_column($inv, 'name'), array_column($hand, 'name'))));
            $rows[] = [
                'so_no' => $o['so_no'], 'order_date' => $o['order_date'], 'customer' => $o['customer'],
                'origin' => $o['origin'] ?? $o['fulfil'],
                'stock_from' => implode(', ', array_column($hand, 'name')) ?: '—',
                'money' => implode(' · ', array_map(fn($m) => $m['name'] . ' ' . number_format((float)$m['amt'], 2), $money)) ?: '—',
                'handed_at' => implode(', ', $handedNames) ?: 'Not yet',
                'total' => (float)$o['total'], 'sold' => $sold, 'received' => $received,
                '_open' => "/sales/orders?open=$oid",
            ];
        }
        return ReportController::out([
            ReportController::col('so_no', 'Order'), ReportController::col('order_date', 'Date', 'date'), ReportController::col('customer', 'Customer'),
            ReportController::col('origin', 'Booked at'), ReportController::col('stock_from', 'Stock from'), ReportController::col('money', 'Money received at'),
            ReportController::col('handed_at', 'Sale counted at (handover)'), ReportController::col('total', 'Order value', 'money'),
            ReportController::col('sold', 'Invoiced', 'money'), ReportController::col('received', 'Received', 'money'),
        ], $rows, [
            'total' => round(array_sum(array_column($rows, 'total')), 2),
            'sold' => round(array_sum(array_column($rows, 'sold')), 2),
            'received' => round(array_sum(array_column($rows, 'received')), 2),
            'sale_by_location' => $saleByLoc,
            'money_by_location' => $moneyByLoc,
        ], ['formula' => 'D8 rule: each order is listed once; sales count at the handover invoice location, money counts where received, and booking origin is shown separately.']);
    }

    /** Money received by location (D8): counter bills, order payments and student advances, side by side. */
    public static function moneyByLocation(Request $r, array $f): array
    {
        $p1 = [$f['from'], $f['to']];
        $bills = Database::fetchAll("SELECT b.location_id, SUM(b.cash_amount + b.upi_amount + b.card_amount) AS amt FROM pos_bills b WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?"
            . ReportController::loc($f, 'b.location_id', $p1) . ' GROUP BY b.location_id', $p1);
        $p2 = [$f['from'], $f['to']];
        $orders = Database::fetchAll('SELECT op.location_id, SUM(op.amount) AS amt FROM order_payments op WHERE DATE(op.created_at) BETWEEN ? AND ?'
            . ReportController::loc($f, 'op.location_id', $p2) . ' GROUP BY op.location_id', $p2);
        // Money given back counts against the place that gave it.
        $p4 = [$f['from'], $f['to']];
        $back = Database::fetchAll('SELECT r.location_id, -SUM(r.cash_refund + r.upi_refund) AS amt FROM (' . MoneyBook::POS_REFUNDS_SQL . ') r
            WHERE r.return_date BETWEEN ? AND ?' . ReportController::loc($f, 'r.location_id', $p4) . ' GROUP BY r.location_id', $p4);
        $p5 = [$f['from'], $f['to']];
        $orderBack = Database::fetchAll("SELECT p.location_id, -SUM(p.amount) AS amt FROM payments p WHERE p.status = 'posted' AND p.direction = 'out' AND p.method <> 'advance' AND p.location_id IS NOT NULL
            AND (p.reference LIKE 'RET:%' OR p.refund_of_id IN (SELECT payment_id FROM order_payments)) AND p.payment_date BETWEEN ? AND ?" . ReportController::loc($f, 'p.location_id', $p5) . ' GROUP BY p.location_id', $p5);
        $p3 = [$f['from'], $f['to']];
        $adv = Database::fetchAll("SELECT a.location_id, SUM(IF(a.kind = 'deposit', a.amount, IF(a.kind = 'refund', -a.amount, 0))) AS amt FROM student_advances a
                                     WHERE a.location_id IS NOT NULL AND a.method IN ('cash','upi','bank') AND DATE(a.created_at) BETWEEN ? AND ?" . ReportController::loc($f, 'a.location_id', $p3) . ' GROUP BY a.location_id', $p3);
        $agg = [];
        foreach ([['bills', $bills], ['bills', $back], ['orders', $orders], ['orders', $orderBack], ['advances', $adv]] as [$k, $set]) foreach ($set as $x) $agg[(int)$x['location_id']][$k] = ($agg[(int)$x['location_id']][$k] ?? 0.0) + (float)$x['amt'];
        $names = $agg ? array_column(Database::fetchAll('SELECT id, name FROM locations WHERE id IN (' . Database::placeholders(array_keys($agg)) . ')', array_keys($agg)), 'name', 'id') : [];
        $rows = [];
        foreach ($agg as $lid => $a) {
            $row = ['location' => $names[$lid] ?? '#' . $lid, 'bills' => round($a['bills'] ?? 0, 2), 'orders' => round($a['orders'] ?? 0, 2), 'advances' => round($a['advances'] ?? 0, 2)];
            $row['total'] = round($row['bills'] + $row['orders'] + $row['advances'], 2);
            $row['_open'] = "/accounts/payments";
            $row['_links'] = ['bills' => '/accounts/payments?tab=pos', 'orders' => '/accounts/payments?tab=receivables'];
            $rows[] = $row;
        }
        usort($rows, fn($a, $b) => $b['total'] <=> $a['total']);
        return ReportController::out([
            ReportController::col('location', 'Received at'), ReportController::col('bills', 'Counter bills', 'money'), ReportController::col('orders', 'Order payments', 'money'),
            ReportController::col('advances', 'Student advances', 'money'), ReportController::col('total', 'Total', 'money'),
        ], $rows, ['total' => round(array_sum(array_column($rows, 'total')), 2)]);
    }

    /** Supplier bill against what was counted (I3): differences raised in the period and how they stand. */
    public static function receiptDifferences(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $rows = Database::fetchAll(
            "SELECT g.id AS grn_id, s.name AS supplier, g.grn_no, g.receipt_date, g.supplier_bill_no, l.name AS location, " . Stock::LABEL_SQL . " AS item, d.kind, d.qty, ROUND(d.qty * d.rate, 2) AS value,
                    d.status, d.resolution_note
               FROM receipt_differences d JOIN goods_receipts g ON g.id = d.grn_id JOIN parties s ON s.id = d.supplier_id JOIN locations l ON l.id = d.location_id
               JOIN item_variants v ON v.id = d.variant_id JOIN items i ON i.id = v.item_id
              WHERE g.status <> 'cancelled' AND g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'd.location_id', $p) . ' ORDER BY d.status = \'awaiting\' DESC, s.name, g.receipt_date', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/purchase/receipts?open=' . (int)$x['grn_id'];
            unset($x['grn_id']);
            $x['kind'] = ['shortage' => 'Shortage', 'excess' => 'Excess', 'wrong_item' => 'Wrong item'][$x['kind']] ?? $x['kind'];
            $x['status'] = ['awaiting' => 'Awaiting supplier', 'supplier_sent' => 'Supplier sent it', 'debit_note' => 'Debit note', 'written_off' => 'Written off', 'accepted' => 'Kept'][$x['status']] ?? $x['status'];
        }
        unset($x);
        $open = array_filter($rows, fn($x) => $x['status'] === 'Awaiting supplier');
        return ReportController::out([
            ReportController::col('supplier', 'Supplier'), ReportController::col('grn_no', 'Receipt'), ReportController::col('receipt_date', 'Date', 'date'), ReportController::col('supplier_bill_no', 'Bill no.'),
            ReportController::col('location', 'Received at'), ReportController::col('item', 'Item'), ReportController::col('kind', 'Difference'), ReportController::col('qty', 'Qty', 'qty'),
            ReportController::col('value', 'Value', 'money'), ReportController::col('status', 'Status'), ReportController::col('resolution_note', 'Note'),
        ], $rows, ['value' => round(array_sum(array_column($open, 'value')), 2)]);
    }

    /** Labels printed and reprinted (I7, BAR-06): per place and person, with the reprint reasons. */
    public static function labelPrints(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $rows = Database::fetchAll(
            "SELECT DATE(lp.printed_at) AS day, lp.location_id, l.name AS location, u.name AS printed_by, j.job_no, COALESCE(" . Stock::LABEL_SQL . ", CONCAT('Bundle tag ', bt.tag_no)) AS item,
                    lp.qty, IF(lp.reprint = 1, 'Reprint', 'First print') AS kind, lp.reason, lp.variant_id
               FROM label_prints lp LEFT JOIN locations l ON l.id = lp.location_id LEFT JOIN users u ON u.user_id = lp.printed_by LEFT JOIN label_jobs j ON j.id = lp.job_id
               LEFT JOIN bundle_tags bt ON bt.id = lp.bundle_tag_id LEFT JOIN item_variants v ON v.id = COALESCE(lp.variant_id, bt.variant_id) LEFT JOIN items i ON i.id = v.item_id
              WHERE DATE(lp.printed_at) BETWEEN ? AND ?" . ReportController::loc($f, 'lp.location_id', $p) . ' ORDER BY lp.printed_at DESC', $p);
        foreach ($rows as &$x) {
            if ($x['variant_id']) {
                $x['_open'] = '/inventory/stock?open=' . (int)$x['variant_id'] . ($x['location_id'] ? ':' . (int)$x['location_id'] : '');
            }
            unset($x['location_id'], $x['variant_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('day', 'Date', 'date'), ReportController::col('location', 'Printed at'), ReportController::col('printed_by', 'By'), ReportController::col('job_no', 'Job'),
            ReportController::col('item', 'Item'), ReportController::col('qty', 'Labels', 'number'), ReportController::col('kind', 'Print'), ReportController::col('reason', 'Reprint reason'),
        ], $rows, ['qty' => array_sum(array_map('intval', array_column($rows, 'qty')))]);
    }

    // ── Phase 6 Combined Analysis (A1–A3) ───────────────────────────────────

    /** A1: Expenses grouped by marketing campaign, with sent/queued reach and cost per message. */
    public static function expensesByCampaign(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $w = ReportController::loc($f, 'e.location_id', $p);
        $rows = Database::fetchAll(
            "SELECT cm.id AS ref_id, cm.campaign_no, cm.name AS campaign, cm.channel, cm.status AS campaign_status,
                    COUNT(*) AS entries,
                    SUM(IF(e.status = 'posted', e.taxable, 0)) AS taxable,
                    SUM(IF(e.status = 'posted', e.tax_amount, 0)) AS tax,
                    SUM(IF(e.status = 'posted', e.total, 0)) AS posted,
                    SUM(IF(e.status IN ('draft','pending_approval'), e.total, 0)) AS pending,
                    cm.total_queued AS recipients
               FROM expenses e
               JOIN campaigns cm ON cm.id = e.ref_id
              WHERE e.ref_type = 'campaign' AND e.status IN ('posted','draft','pending_approval')
                AND e.expense_date BETWEEN ? AND ?$w
              GROUP BY cm.id, cm.campaign_no, cm.name, cm.channel, cm.status, cm.total_queued
              ORDER BY posted DESC, pending DESC, cm.id DESC", $p);
        foreach ($rows as &$x) {
            $id = (int)$x['ref_id'];
            $rec = (int)$x['recipients'];
            $x['campaign_status'] = ucfirst(str_replace('_', ' ', (string)$x['campaign_status']));
            $x['cost_per_msg'] = $rec > 0 ? round((float)$x['posted'] / $rec, 2) : null;
            $x['_open'] = '/accounts/expenses?ref_type=campaign&ref_id=' . $id . '&from=' . $f['from'] . '&to=' . $f['to'];
            unset($x['ref_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('campaign_no', 'Campaign no'),
            ReportController::col('campaign', 'Campaign'),
            ReportController::col('channel', 'Channel'),
            ReportController::col('campaign_status', 'Campaign status'),
            ReportController::col('entries', 'Entries', 'number'),
            ReportController::col('taxable', 'Taxable (posted)', 'money'),
            ReportController::col('tax', 'GST (posted)', 'money'),
            ReportController::col('posted', 'Posted total', 'money'),
            ReportController::col('pending', 'Draft / pending', 'money'),
            ReportController::col('recipients', 'Messages queued', 'number'),
            ReportController::col('cost_per_msg', 'Cost / msg', 'money'),
        ], $rows, [
            'entries' => array_sum(array_map('intval', array_column($rows, 'entries'))),
            'posted' => round(array_sum(array_column($rows, 'posted')), 2),
            'pending' => round(array_sum(array_column($rows, 'pending')), 2),
        ]);
    }

    /** A1: Expenses grouped by school (with school group), linking to filtered expense rows and School 360. */
    public static function expensesBySchool(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $w = ReportController::loc($f, 'e.location_id', $p);
        if ($f['school_id']) { $w .= ' AND s.id = ?'; $p[] = $f['school_id']; }
        $rows = Database::fetchAll(
            "SELECT s.id AS ref_id, s.code, s.name AS school, COALESCE(g.name, 'No group') AS school_group,
                    COUNT(*) AS entries,
                    SUM(IF(e.status = 'posted', e.taxable, 0)) AS taxable,
                    SUM(IF(e.status = 'posted', e.tax_amount, 0)) AS tax,
                    SUM(IF(e.status = 'posted', e.total, 0)) AS posted,
                    SUM(IF(e.status IN ('draft','pending_approval'), e.total, 0)) AS pending
               FROM expenses e
               JOIN schools s ON s.id = e.ref_id
               LEFT JOIN school_groups g ON g.id = s.group_id
              WHERE e.ref_type = 'school' AND e.status IN ('posted','draft','pending_approval')
                AND e.expense_date BETWEEN ? AND ?$w
              GROUP BY s.id, s.code, s.name, g.name
              ORDER BY posted DESC, pending DESC, s.name", $p);
        foreach ($rows as &$x) {
            $id = (int)$x['ref_id'];
            $x['_open'] = '/accounts/expenses?ref_type=school&ref_id=' . $id . '&from=' . $f['from'] . '&to=' . $f['to'];
            $x['_links'] = ['school' => "/schools?school=$id"];
            unset($x['ref_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('code', 'Code'),
            ReportController::col('school', 'School'),
            ReportController::col('school_group', 'School group'),
            ReportController::col('entries', 'Entries', 'number'),
            ReportController::col('taxable', 'Taxable (posted)', 'money'),
            ReportController::col('tax', 'GST (posted)', 'money'),
            ReportController::col('posted', 'Posted total', 'money'),
            ReportController::col('pending', 'Draft / pending', 'money'),
        ], $rows, [
            'entries' => array_sum(array_map('intval', array_column($rows, 'entries'))),
            'posted' => round(array_sum(array_column($rows, 'posted')), 2),
            'pending' => round(array_sum(array_column($rows, 'pending')), 2),
        ]);
    }

    /** A1: Expenses grouped by production job card (work order), linking to filtered expense rows and work order drawer. */
    public static function expensesByJob(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $w = ReportController::loc($f, 'COALESCE(e.location_id, wo.unit_location_id)', $p);
        if ($f['school_id']) { $w .= ' AND wo.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['item_id']) { $w .= ' AND wo.output_item_id = ?'; $p[] = $f['item_id']; }
        $rows = Database::fetchAll(
            "SELECT wo.id AS ref_id, wo.wo_no, COALESCE(it.name, '') AS style, COALESCE(u.name, '') AS unit,
                    COALESCE(sc.name, '') AS school, wo.status AS job_status,
                    COUNT(*) AS entries,
                    SUM(IF(e.status = 'posted', e.taxable, 0)) AS taxable,
                    SUM(IF(e.status = 'posted', e.tax_amount, 0)) AS tax,
                    SUM(IF(e.status = 'posted', e.total, 0)) AS posted,
                    SUM(IF(e.status IN ('draft','pending_approval'), e.total, 0)) AS pending
               FROM expenses e
               JOIN work_orders wo ON wo.id = e.ref_id
               LEFT JOIN items it ON it.id = wo.output_item_id
               LEFT JOIN locations u ON u.id = wo.unit_location_id
               LEFT JOIN schools sc ON sc.id = wo.school_id
              WHERE e.ref_type = 'job_card' AND e.status IN ('posted','draft','pending_approval')
                AND e.expense_date BETWEEN ? AND ?$w
              GROUP BY wo.id, wo.wo_no, it.name, u.name, sc.name, wo.status
              ORDER BY posted DESC, pending DESC, wo.id DESC", $p);
        foreach ($rows as &$x) {
            $id = (int)$x['ref_id'];
            $x['job_status'] = ucfirst(str_replace('_', ' ', (string)$x['job_status']));
            $x['_open'] = '/accounts/expenses?ref_type=job_card&ref_id=' . $id . '&from=' . $f['from'] . '&to=' . $f['to'];
            $x['_links'] = ['wo_no' => "/production/work-orders?open=$id"];
            unset($x['ref_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('wo_no', 'Work card'),
            ReportController::col('style', 'Style'),
            ReportController::col('unit', 'Unit'),
            ReportController::col('school', 'School'),
            ReportController::col('job_status', 'Job status'),
            ReportController::col('entries', 'Entries', 'number'),
            ReportController::col('taxable', 'Taxable (posted)', 'money'),
            ReportController::col('tax', 'GST (posted)', 'money'),
            ReportController::col('posted', 'Posted total', 'money'),
            ReportController::col('pending', 'Draft / pending', 'money'),
        ], $rows, [
            'entries' => array_sum(array_map('intval', array_column($rows, 'entries'))),
            'posted' => round(array_sum(array_column($rows, 'posted')), 2),
            'pending' => round(array_sum(array_column($rows, 'pending')), 2),
        ]);
    }

    /**
     * A2 (ANA-02..04, T13): Stock age, receipt-to-first-sale days, ledger stock-out days,
     * in-stock sales rate and days of cover per variant and location over the period.
     */
    public static function stockAge(Request $r, array $f): array
    {
        $from = $f['from'];
        $to = $f['to'];
        $today = date('Y-m-d');
        $asOfDate = min($to, $today);
        $p = [$to . ' 23:59:59'];
        $locFilter = $f['location_ids']
            ? ReportController::loc($f, 'm.location_id', $p)
            : " AND l.tracks_stock = 1 AND l.type <> 'unit'" . ReportController::loc($f, 'm.location_id', $p);
        $itemFilter = ReportController::item($f, 'i', $p);

        $moves = Database::fetchAll(
            "SELECT m.variant_id, m.location_id, l.name AS location, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom,
                    m.bucket, m.movement_type, m.qty, DATE(m.moved_at) AS move_day
               FROM stock_movements m
               JOIN item_variants v ON v.id = m.variant_id
               JOIN items i ON i.id = v.item_id
               JOIN locations l ON l.id = m.location_id
              WHERE i.stock_tracked = 1 AND m.bucket IN ('on_hand','preparation','quarantine') AND m.moved_at <= ?$locFilter$itemFilter
              ORDER BY m.variant_id, m.location_id, m.moved_at, m.id",
            $p
        );
        if (!$moves) {
            return ReportController::out(self::stockAgeCols(), [], ['by_unit' => []], ['formula' => self::STOCK_AGE_FORMULA]);
        }

        // Live reserved qty per (variant_id, location_id) adjusts free balance on today's date when period covers today.
        $resRows = Database::fetchAll(
            'SELECT variant_id, location_id, COALESCE(SUM(reserved), 0) AS reserved FROM stock_balances GROUP BY variant_id, location_id'
        );
        $reservedMap = [];
        foreach ($resRows as $rr) {
            $reservedMap[(int)$rr['variant_id'] . ':' . (int)$rr['location_id']] = (float)$rr['reserved'];
        }

        $grouped = [];
        foreach ($moves as $m) {
            $k = (int)$m['variant_id'] . ':' . (int)$m['location_id'];
            $grouped[$k]['meta'] ??= [
                'variant_id' => (int)$m['variant_id'],
                'location_id' => (int)$m['location_id'],
                'location' => $m['location'],
                'sku' => $m['sku'],
                'item' => $m['item'],
                'uom' => $m['uom'],
            ];
            $grouped[$k]['moves'][] = $m;
        }

        $rows = [];
        foreach ($grouped as $k => $g) {
            $meta = $g['meta'];
            $reservedToday = ($to >= $today) ? ($reservedMap[$k] ?? 0.0) : 0.0;
            $opening = 0.0;
            $received = 0.0;
            $soldNet = 0.0;
            $returned = 0.0;
            $remaining = 0.0;
            $preparation = 0.0;
            $firstEverDay = null;
            $dailyDelta = [];
            $inflowLots = [];
            $allInDays = [];
            $periodInDays = [];
            $saleDays = [];

            foreach ($g['moves'] as $m) {
                $day = (string)$m['move_day'];
                $qty = (float)$m['qty'];
                $type = (string)$m['movement_type'];
                $bucket = (string)$m['bucket'];
                // Goods that only changed place are as old as the day they came to the business.
                $lotDay = $type === 'transfer_in' && $qty > 0 ? Stock::cameOn((int)$m['variant_id'], $day) : $day;

                if ($bucket === 'quarantine') {
                    if ($type === 'sales_return' && $qty > 0 && $day >= $from && $day <= $to) {
                        $returned += $qty;
                    }
                    continue;
                }

                if ($bucket === 'preparation') {
                    $preparation += $qty;
                    if ($firstEverDay === null || $day < $firstEverDay) $firstEverDay = $day;
                    if ($day < $from) {
                        $opening += $qty;
                    } elseif ($qty > 0 && !in_array($type, ['restock', 'pos_void', 'prep_complete'], true)) {
                        $received += $qty;
                    }
                    if ($qty > 0 && $type !== 'prep_complete') {
                        $inflowLots[] = ['day' => $lotDay, 'qty' => $qty];
                        if (!in_array($type, ['restock', 'pos_void'], true)) {
                            $allInDays[] = $day;
                            if ($day >= $from) $periodInDays[] = $day;
                        }
                    }
                    continue;
                }

                // bucket = on_hand
                if ($firstEverDay === null || $day < $firstEverDay) $firstEverDay = $day;
                $remaining += $qty;
                if ($day < $from) {
                    $opening += $qty;
                } else {
                    $dailyDelta[$day] = ($dailyDelta[$day] ?? 0.0) + $qty;
                    if ($qty > 0 && !in_array($type, ['restock', 'pos_void', 'prep_complete'], true)) {
                        $received += $qty;
                    }
                    if (in_array($type, ['pos_sale', 'dispatch', 'pos_void'], true)) {
                        $soldNet -= $qty;
                    }
                }
                if ($qty > 0 && $type !== 'prep_complete') {
                    $inflowLots[] = ['day' => $lotDay, 'qty' => $qty];
                    if (!in_array($type, ['restock', 'pos_void'], true)) {
                        $allInDays[] = $day;
                        if ($day >= $from) $periodInDays[] = $day;
                    }
                }
                if (in_array($type, ['pos_sale', 'dispatch'], true) && $qty < 0) {
                    $saleDays[] = $day;
                }
            }

            $sold = max(0.0, round($soldNet, 3));
            $opening = round($opening, 3);
            $received = round($received, 3);
            $returned = round($returned, 3);
            $preparation = round($preparation, 3);
            $remaining = round($remaining, 3);
            $ownedRemaining = round($remaining + $preparation, 3);
            if ($firstEverDay === null || (abs($opening) < 0.0005 && $received <= 0 && $sold <= 0 && $returned <= 0 && abs($ownedRemaining) < 0.0005)) {
                continue;
            }

            // Receipt-to-first-sale (days): when opening = 0, use first period receipt -> first sale >= it;
            // when opening > 0, pair earliest inward lot before/during period with first sale >= it.
            $refInDay = ($opening <= 0.0005 && $periodInDays) ? $periodInDays[0] : ($allInDays[0] ?? $periodInDays[0] ?? null);
            $firstSaleAfterIn = null;
            if ($refInDay !== null) {
                foreach ($saleDays as $sd) {
                    if ($sd >= $refInDay) { $firstSaleAfterIn = $sd; break; }
                }
            }
            $daysToFirstSale = ($refInDay !== null && $firstSaleAfterIn !== null)
                ? (int)round((strtotime($firstSaleAfterIn . ' UTC') - strtotime($refInDay . ' UTC')) / 86400)
                : null;

            // Unsold age (FIFO weighted average age in days at asOfDate, across on-hand + preparation).
            $unsoldAge = null;
            if ($ownedRemaining > 0.0005) {
                $totalIn = array_sum(array_column($inflowLots, 'qty'));
                $consumed = max(0.0, $totalIn - $ownedRemaining);
                $weightedAge = 0.0;
                $countedQty = 0.0;
                $asOfTs = strtotime($asOfDate . ' UTC');
                foreach ($inflowLots as $lot) {
                    if ($consumed >= $lot['qty'] - 0.0005) {
                        $consumed -= $lot['qty'];
                        continue;
                    }
                    $left = $lot['qty'] - max(0.0, $consumed);
                    $consumed = 0.0;
                    $ageDays = max(0, (int)round(($asOfTs - strtotime($lot['day'] . ' UTC')) / 86400));
                    $weightedAge += $left * $ageDays;
                    $countedQty += $left;
                }
                if ($countedQty > 0.0005) $unsoldAge = round($weightedAge / $countedQty, 1);
            }

            // Ledger stock-out days: walk each calendar day from max($from, $firstEverDay) .. $asOfDate.
            $walkStart = $firstEverDay > $from ? $firstEverDay : $from;
            $walkEnd = $asOfDate;
            $inStockDays = 0;
            $outStockDays = 0;
            if ($walkStart <= $walkEnd) {
                $bal = $firstEverDay < $from ? $opening : 0.0;
                $curTs = strtotime($walkStart . ' UTC');
                $endTs = strtotime($walkEnd . ' UTC');
                while ($curTs <= $endTs) {
                    $dStr = gmdate('Y-m-d', $curTs);
                    $bal += $dailyDelta[$dStr] ?? 0.0;
                    $free = $dStr === $today ? ($bal - $reservedToday) : $bal;
                    if ($free <= 0.0005) $outStockDays++;
                    else $inStockDays++;
                    $curTs += 86400;
                }
            }

            $salesRate = $inStockDays > 0 ? round($sold / $inStockDays, 2) : 0.0;
            $freeAtEnd = $to >= $today ? max(0.0, round($remaining - $reservedToday, 3)) : max(0.0, $remaining);
            $daysOfCover = ($freeAtEnd > 0.0005 && $salesRate > 0) ? round($freeAtEnd / $salesRate, 1) : null;

            if ($sold <= 0.0005) {
                $status = $inStockDays === 0 ? 'Out of stock (no sales)' : 'In stock — not selling';
            } elseif ($freeAtEnd <= 0.0005) {
                $status = $outStockDays > 0 ? "Out of stock ({$outStockDays}d out)" : 'Out of stock';
            } elseif ($outStockDays > 0) {
                $status = "Restocked ({$outStockDays}d out)";
            } else {
                $status = 'In stock — selling';
            }

            $vid = $meta['variant_id'];
            $lid = $meta['location_id'];
            $rows[] = [
                'location' => $meta['location'],
                'sku' => $meta['sku'],
                'item' => $meta['item'],
                'uom' => $meta['uom'],
                'opening' => $opening,
                'received' => $received,
                'sold' => $sold,
                'returned' => $returned,
                'preparation' => $preparation,
                'remaining' => $remaining,
                'days_to_first_sale' => $daysToFirstSale,
                'unsold_age_days' => $unsoldAge,
                'in_stock_days' => $inStockDays,
                'days_out_of_stock' => $outStockDays,
                'sales_rate' => $salesRate,
                'days_of_cover' => $daysOfCover,
                'status' => $status,
                '_open' => "/inventory/stock?location_id=$lid&open=$vid:$lid",
            ];
        }

        usort($rows, fn($a, $b) => ($b['days_out_of_stock'] <=> $a['days_out_of_stock']) ?: ($b['remaining'] <=> $a['remaining']) ?: strcmp($a['item'], $b['item']));
        return ReportController::out(self::stockAgeCols(), $rows, [
            'by_unit' => self::byUnit($rows, 'remaining'),
            'sold_by_unit' => self::byUnit($rows, 'sold'),
            'stockout_skus' => count(array_filter($rows, fn($x) => $x['days_out_of_stock'] > 0)),
            'not_selling_skus' => count(array_filter($rows, fn($x) => $x['status'] === 'In stock — not selling')),
        ], ['formula' => self::STOCK_AGE_FORMULA]);
    }

    private const STOCK_AGE_FORMULA = 'Sales rate = Period sold ÷ In-stock days (days with free balance > 0). Days of cover = Remaining free stock ÷ Sales rate. Days out of stock = active calendar days where ledger end-of-day free balance was ≤ 0.';

    private static function stockAgeCols(): array
    {
        return [
            ReportController::col('location', 'Location'),
            ReportController::col('sku', 'SKU'),
            ReportController::col('item', 'Item'),
            ReportController::col('uom', 'Unit'),
            ReportController::col('opening', 'Opening', 'qty'),
            ReportController::col('received', 'Received', 'qty'),
            ReportController::col('sold', 'Sold', 'qty'),
            ReportController::col('returned', 'Returned', 'qty'),
            ReportController::col('preparation', 'Preparation', 'qty'),
            ReportController::col('remaining', 'Remaining', 'qty'),
            ReportController::col('days_to_first_sale', 'Days to 1st sale', 'number'),
            ReportController::col('unsold_age_days', 'Unsold age (d)', 'number'),
            ReportController::col('in_stock_days', 'In-stock days', 'number'),
            ReportController::col('days_out_of_stock', 'Out-of-stock days', 'number'),
            ReportController::col('sales_rate', 'Rate / in-stock day', 'number'),
            ReportController::col('days_of_cover', 'Days cover (rem / rate)', 'number'),
            ReportController::col('status', 'Diagnosis'),
        ];
    }

    private static function byUnit(array $rows, string $col): array
    {
        $out = [];
        foreach ($rows as $x) {
            $u = (string)($x['uom'] ?? '');
            $out[$u] = round(($out[$u] ?? 0) + (float)($x[$col] ?? 0), 3);
        }
        return $out;
    }
}
