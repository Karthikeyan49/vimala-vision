<?php
declare(strict_types=1);

/**
 * DB-01 Dashboard — one starting point for orders, low stock, production and
 * payments (FR-001). Checks (blueprint DB-01):
 *   • every KPI respects the user's permitted locations (Scope) AND chosen filters
 *   • nothing is edited from here: each metric opens an accessible owning screen
 *   • "Collected" is money really received, from the money book (services/MoneyBook.php); sales by shop, by school and
 *     by item ARE the reports of the same name, so a figure here and its report cannot differ (reports.view)
 *   • Counter Cash / UPI sums named gross cash + UPI tenders separately from net sales (D-40)
 *   • pending/outcome approvals surface here using the shared bell eligibility contract (D-38)
 */
class DashboardController
{
    /** A longer period than this shows its last days in the chart. */
    private const CHART_DAYS = 92;
    private const TOP_ROWS = 5;

    // GET /dashboard?from=&to=&location_ids=&school_id=&channel=
    public function show(Request $request): void
    {
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        $ok = fn($d) => (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $d);
        $from = $ok($from) ? $from : date('Y-m-01');
        $to = $ok($to) ? $to : date('Y-m-d');
        $span = max(1, (int)((strtotime($to) - strtotime($from)) / 86400) + 1);
        $prevTo = date('Y-m-d', strtotime("$from -1 day"));
        $prevFrom = date('Y-m-d', strtotime("$prevTo -" . ($span - 1) . ' days'));

        $reqLocs = array_values(array_filter(array_map('intval', explode(',', (string)$request->query('location_ids', '')))));
        $locs = $reqLocs;
        $allowed = Scope::locations($request->user);
        if ($allowed !== null) {
            $locs = $locs ? array_values(array_intersect($locs, $allowed)) : $allowed;
            $reqLocs = $reqLocs ? array_values(array_intersect($reqLocs, $allowed)) : [];
        }
        $restricted = $allowed !== null;
        $school = (int)$request->query('school_id', 0) ?: null;
        $channel = (string)$request->query('channel', '');
        $singleLoc = count($reqLocs) === 1 ? $reqLocs[0] : (count($locs) === 1 ? $locs[0] : null);
        $reportFilter = array_filter([
            'from' => $from,
            'to' => $to,
            'location_ids' => $reqLocs ? implode(',', $reqLocs) : null,
            'school_id' => $school,
            'channel' => $channel ?: null,
        ]);
        $reportQs = $reportFilter ? '?' . http_build_query($reportFilter) : '';
        $u = $request->user;
        $can = fn(string $p) => Permission::can($u, $p);
        $canReports = $can('reports.view') || $can('reports.financial');
        $openReports = $can('reports.view');   // every report the dashboard opens or shows needs this one

        $locSql = function (string $col, array &$p) use ($locs, $restricted): string {
            if (!$locs) return $restricted ? ' AND 1 = 0' : '';
            array_push($p, ...$locs);
            return " AND $col IN (" . Database::placeholders($locs) . ')';
        };
        // Counter bills: with no place chosen every place is named, so that the bills' (location, time) index is used.
        $billLocs = $locs ?: ($restricted ? [0] : Database::fetchColumn('SELECT id FROM locations'));
        $billLocSql = function (array &$p) use ($billLocs): string {
            array_push($p, ...$billLocs);
            return ' AND b.location_id IN (' . Database::placeholders($billLocs) . ')';
        };
        $locEitherSql = function (string $colA, string $colB, array &$p) use ($locs, $restricted): string {
            if (!$locs) return $restricted ? ' AND 1 = 0' : '';
            $ph = Database::placeholders($locs);
            array_push($p, ...$locs, ...$locs);
            return " AND ($colA IN ($ph) OR $colB IN ($ph))";
        };
        $locNullableSql = function (string $col, array &$p) use ($reqLocs, $locs, $restricted): string {
            if ($reqLocs) {
                if (!$locs) return ' AND 1 = 0';
                array_push($p, ...$locs);
                return " AND $col IN (" . Database::placeholders($locs) . ')';
            }
            if (!$restricted) return '';
            if (!$locs) return " AND $col IS NULL";
            array_push($p, ...$locs);
            return " AND ($col IS NULL OR $col IN (" . Database::placeholders($locs) . '))';
        };

        $sales = function (string $a, string $b) use ($locSql, $billLocSql, $school, $channel): array {
            $p = [$a, $b];
            $schoolSql = $school ? ' AND b.school_id = ' . (int)$school : '';
            $counter = ($channel === '' || $channel === 'counter')
                ? Database::fetch(
                    "SELECT COUNT(*) AS n, COALESCE(SUM(net_amount),0) AS v,
                            COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(upi_amount),0) AS upi,
                            COALESCE(SUM(card_amount),0) AS card, COALESCE(SUM(account_amount),0) AS account_amt,
                            COALESCE(SUM(voucher_amount),0) AS voucher_amt
                       FROM pos_bills b
                      WHERE b.billed_at >= ? AND b.billed_at < ? + INTERVAL 1 DAY AND b.status <> 'void'$schoolSql" . $billLocSql($p),
                    $p
                )
                : ['n' => 0, 'v' => 0, 'cash' => 0, 'upi' => 0, 'card' => 0, 'account_amt' => 0, 'voucher_amt' => 0];
            $pRet = [$a, $b];
            $retLineNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            $ret = ($channel === '' || $channel === 'counter')
                ? Database::fetch(
                    "SELECT GREATEST(COALESCE(SUM(COALESCE((
                               SELECT SUM($retLineNet) FROM sales_return_lines x
                               LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = r.id
                           ), r.refund_amount)), 0), 0) AS total_ret,
                            COALESCE(SUM(m.cash_refund), 0) AS cash_ret, COALESCE(SUM(m.upi_refund), 0) AS upi_ret
                       FROM sales_returns r
                       JOIN pos_bills b ON b.id = r.source_id
                       LEFT JOIN pos_return_meta m ON m.return_id = r.id
                      WHERE r.source_type = 'pos_bill' AND (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%')
                        AND r.return_date BETWEEN ? AND ?$schoolSql" . $locSql('r.location_id', $pRet),
                    $pRet
                )
                : ['total_ret' => 0, 'cash_ret' => 0, 'upi_ret' => 0];
            $p2 = [$a, $b];
            $chSql = $channel !== '' && $channel !== 'counter' ? ' AND so.channel = ' . Database::getInstance()->quote($channel) : ($channel === 'counter' ? ' AND 1 = 0' : '');
            $schoolSql2 = $school ? ' AND so.school_id = ' . (int)$school : '';
            $orders = Database::fetch(
                "SELECT COUNT(*) AS n, COALESCE(SUM(i.total),0) AS v
                   FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                  WHERE i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?$chSql$schoolSql2" . $locSql('i.location_id', $p2),
                $p2
            );
            $cash = round((float)$counter['cash'], 2);
            $upi = round((float)$counter['upi'], 2);
            $cashUpi = round($cash + $upi, 2);
            $counterTotal = round((float)$counter['v'], 2);
            $otherTenders = round(max(0.0, $counterTotal - $cashUpi), 2);
            $cashRefunds = round((float)($ret['cash_ret'] ?? 0), 2);
            $upiRefunds = round((float)($ret['upi_ret'] ?? 0), 2);
            $counterReturns = round((float)($ret['total_ret'] ?? 0), 2);
            return [
                'counter'         => $counterTotal,
                'counter_bills'   => (int)$counter['n'],
                'cash'            => $cash,
                'upi'             => $upi,
                'cash_upi'        => $cashUpi,
                'other_tenders'   => $otherTenders,
                'cash_refunds'    => $cashRefunds,
                'upi_refunds'     => $upiRefunds,
                'counter_returns' => $counterReturns,
                'counter_net_sales' => round($counterTotal - $counterReturns, 2),
                'net_cash_upi'    => round($cashUpi - $cashRefunds - $upiRefunds, 2),
                'orders'          => round((float)$orders['v'], 2),
                'invoices'        => (int)$orders['n'],
                'total'           => round($counterTotal + (float)$orders['v'], 2),
            ];
        };

        $soFilter = array_filter([
            'channel'     => ($channel !== '' && $channel !== 'counter') ? $channel : null,
            'school_id'   => $school,
            'location_id' => $singleLoc,
        ]);
        $soQs = $soFilter ? '?' . http_build_query($soFilter) : '';

        $data = ['period' => ['from' => $from, 'to' => $to, 'prev_from' => $prevFrom, 'prev_to' => $prevTo], 'metrics' => [], 'alerts' => []];

        if ($can('pos.use') || $can('sales.view') || $canReports) {
            $now = $sales($from, $to);
            $prev = $sales($prevFrom, $prevTo);
            $data['sales'] = ['current' => $now, 'previous' => $prev];

            // Accessible destination for net sales (never send a cashier to /reports which needs reports.view).
            $salesOpen = null;
            if ($openReports) {
                // Without the returns, as this figure is; the figure after returns stands beside it (by_location).
                $salesOpen = ($channel !== '' ? '/reports/sales_by_channel' : '/reports/location_sales') . $reportQs . '&include_returns=0';
            } elseif ($can('sales.view')) {
                $salesOpen = '/sales/orders' . $soQs;
            } elseif ($can('pos.use')) {
                $salesOpen = self::billsLink($from, $to, $locs);
            }
            $data['metrics'][] = [
                'key' => 'sales', 'label' => 'Sales (counter + orders)',
                'value' => $now['total'], 'previous' => $prev['total'], 'format' => 'money',
                'open' => $salesOpen,
            ];

            // D-40: Gross nonvoid Cash + UPI receipts; show returns/net movement and other tenders distinctly.
            $cashUpiDetail = 'Cash ' . number_format($now['cash'], 2) . ' · UPI ' . number_format($now['upi'], 2)
                . ' · Other tenders ' . number_format($now['other_tenders'], 2)
                . ' · Counter returns ' . number_format($now['counter_returns'], 2)
                . ' · Net counter sales ' . number_format($now['counter_net_sales'], 2);
            if ($now['cash_refunds'] > 0) {
                $cashUpiDetail .= ' · Cash refunds ' . number_format($now['cash_refunds'], 2);
            }
            if ($now['upi_refunds'] > 0) $cashUpiDetail .= ' · UPI refunds ' . number_format($now['upi_refunds'], 2);
            $counterOpen = null;
            if ($can('pos.use')) {
                $counterOpen = self::billsLink($from, $to, $locs);
            } elseif ($openReports) {
                $counterQs = http_build_query(array_filter([
                    'from' => $from, 'to' => $to,
                    'location_ids' => $reqLocs ? implode(',', $reqLocs) : null,
                    'school_id' => $school, 'channel' => 'counter',
                ]));
                $counterOpen = '/reports/location_sales?' . $counterQs;
            }
            $data['metrics'][] = [
                'key' => 'counter_cash_upi', 'label' => 'Counter cash / UPI',
                'value' => $now['cash_upi'], 'previous' => $prev['cash_upi'], 'format' => 'money',
                'detail' => $cashUpiDetail, 'open' => $counterOpen,
            ];

            // The chart follows the chosen dates. One day is shown with the two weeks around it: ending today, or on that
            // day when it is older than that.
            $today = date('Y-m-d');
            $chartTo = $span > 1 || $to < date('Y-m-d', strtotime('-13 days')) ? $to : max($to, $today);
            $chartFrom = $span > 1 ? max($from, date('Y-m-d', strtotime("$to -" . (self::CHART_DAYS - 1) . ' days'))) : date('Y-m-d', strtotime("$chartTo -13 days"));
            $p = [$chartFrom, $chartTo];
            $tSchool = $school ? ' AND b.school_id = ' . (int)$school : '';
            $trend = ($channel === '' || $channel === 'counter')
                ? Database::fetchAll("SELECT DATE(billed_at) AS day, SUM(net_amount) AS v, COUNT(*) AS n FROM pos_bills b WHERE billed_at >= ? AND billed_at < ? + INTERVAL 1 DAY AND status <> 'void'$tSchool" . $billLocSql($p) . ' GROUP BY day', $p)
                : [];
            $p2 = [$chartFrom, $chartTo];
            $trendO = ($channel === 'counter')
                ? []
                : Database::fetchAll(
                    // Always through the order, as in the Sales card: an on-account counter bill's invoice has none and is already in the counter part.
                    "SELECT i.invoice_date AS day, SUM(i.total) AS v, COUNT(*) AS n FROM invoices i JOIN sales_orders so ON so.id = i.so_id" .
                    " WHERE i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?" .
                    ($school ? ' AND so.school_id = ' . (int)$school : '') .
                    ($channel !== '' && $channel !== 'counter' ? ' AND so.channel = ' . Database::getInstance()->quote($channel) : '') .
                    $locSql('i.location_id', $p2) . ' GROUP BY day',
                    $p2
                );
            $days = [];
            for ($d = $chartFrom; $d <= $chartTo; $d = date('Y-m-d', strtotime("$d +1 day"))) {
                $dQs = http_build_query(array_filter(['from' => $d, 'to' => $d, 'location_ids' => $reqLocs ? implode(',', $reqLocs) : null, 'school_id' => $school, 'channel' => $channel ?: null]));
                $days[$d] = ['day' => $d, 'counter' => 0.0, 'orders' => 0.0, 'bills' => 0, 'invoices' => 0, 'open' => $openReports ? '/reports/location_sales?' . $dQs : null];
            }
            foreach ($trend as $t) if (isset($days[$t['day']])) { $days[$t['day']]['counter'] = (float)$t['v']; $days[$t['day']]['bills'] = (int)$t['n']; }
            foreach ($trendO as $t) if (isset($days[$t['day']])) { $days[$t['day']]['orders'] = (float)$t['v']; $days[$t['day']]['invoices'] = (int)$t['n']; }
            $data['trend'] = array_values($days);
            $data['trend_open'] = $openReports
                ? '/reports/sales_by_channel?' . http_build_query(array_filter(['from' => $chartFrom, 'to' => $chartTo, 'location_ids' => $reqLocs ? implode(',', $reqLocs) : null, 'school_id' => $school, 'channel' => $channel ?: null])) . '&include_returns=0'
                : null;
        }

        if ($openReports) $data += $this->reportFigures($request, $from, $to, $prevFrom, $locs, $billLocs, $restricted, $school, $channel);

        if ($can('stock.view')) {
            $p = [];
            $pcs = Settings::num('default_low_stock_pcs', 20);
            $m = Settings::num('default_low_stock_m', 100);
            $low = Database::fetchAll(
                "SELECT b.location_id, b.variant_id, l.name AS location, v.variant_sku, it.name AS item, v.size, it.uom, it.is_active, SUM(b.on_hand) - SUM(b.reserved) AS available,
                        MAX(COALESCE(rr.min_qty, IF(it.uom = 'm', $m, $pcs))) AS min_qty,
                        COUNT(*) OVER () AS total, SUM(it.is_active) OVER () AS active_total
                   FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = b.location_id
                   LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
                  WHERE l.type IN ('warehouse','shop','stall')" . ($openReports ? '' : ' AND it.is_active = 1') . ($school ? ' AND it.school_id = ' . (int)$school : '') . $locSql('b.location_id', $p) . "
                  GROUP BY b.location_id, b.variant_id HAVING available <= min_qty
                  ORDER BY it.is_active DESC, (SUM(b.on_hand) - SUM(b.reserved)) / NULLIF(MAX(COALESCE(rr.min_qty, IF(it.uom = 'm', $m, $pcs))), 0), it.name, b.variant_id, b.location_id LIMIT 8", $p);
            $lowCount = (int)($low[0]['total'] ?? 0);
            $lowActiveCount = (int)($low[0]['active_total'] ?? 0);
            $lowTop = Cast::rows(array_filter($low, static fn($row) => $row['is_active']), ['available', 'min_qty'], [], ['location_id', 'variant_id']);
            foreach ($lowTop as &$x) {
                unset($x['total'], $x['active_total'], $x['is_active']);
                $x['_open'] = '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id'];
            }
            unset($x);
            $data['low_stock'] = $lowTop;
            $lowStockQs = http_build_query(array_filter(['only' => 'low', 'location_id' => $singleLoc, 'school_id' => $school]));
            $lowOpen = $can('replenish.view')
                ? '/inventory/replenishment?' . http_build_query(array_filter(['view' => 'low', 'location_id' => $singleLoc, 'school_id' => $school]))
                : '/inventory/stock?' . $lowStockQs;
            $data['low_stock_open'] = $lowOpen;
            // The report includes inactive items. Actionable stock alerts use active items.
            $lowReport = $openReports
                ? rtrim('/reports/low_stock?' . http_build_query(array_filter(['location_ids' => implode(',', $reqLocs), 'school_id' => $school])), '?')
                : $lowOpen;
            $data['metrics'][] = ['key' => 'low_stock', 'label' => 'Low stock', 'value' => $lowCount, 'format' => 'count', 'open' => $lowReport, 'tone' => $lowCount ? 'warning' : 'ok'];
            if ($lowActiveCount) {
                $x = $lowTop[0];
                $lowTodo = ['count' => $lowActiveCount, 'first' => $x['item'] . ($x['size'] ? ' · ' . $x['size'] : '') . ' · ' . $x['location'], 'open' => $lowOpen];
            }

            $p = [];
            $transfersOpen = ($can('stock.view') || $can('stock.transfer') || $can('stock.receive'))
                ? '/inventory/transfers?status=in_transit' . ($singleLoc ? '&location_id=' . $singleLoc : '')
                : null;
            $data['metrics'][] = [
                'key' => 'transfers', 'label' => 'Transfers in transit', 'format' => 'count', 'open' => $transfersOpen,
                'value' => (int)Database::value("SELECT COUNT(*) FROM stock_transfers t WHERE t.status IN ('dispatched','part_received')" . $locEitherSql('t.from_location_id', 't.to_location_id', $p), $p),
            ];
            $p = [];
            $units = Database::fetchAll(
                "SELECT i.uom, SUM(b.on_hand) AS q FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
                  WHERE l.type <> 'unit'" . ($school ? ' AND i.school_id = ' . (int)$school : '') . $locSql('b.location_id', $p) . ' GROUP BY i.uom', $p);
            $data['stock_totals'] = Cast::rows($units, ['q']);
        }

        if ($can('purchase.view')) {
            $p1 = [];
            $p2 = [];
            $poOpen = '/purchase/orders?status=awaiting' . ($singleLoc ? '&location_id=' . $singleLoc : '');
            $data['metrics'][] = [
                'key' => 'pending_po', 'label' => 'POs awaiting goods', 'format' => 'count', 'open' => $poOpen,
                'value' => (int)Database::value("SELECT COUNT(*) FROM purchase_orders WHERE status IN ('ordered','part_received')" . $locSql('location_id', $p1), $p1),
                'detail' => (int)Database::value("SELECT COUNT(*) FROM purchase_orders WHERE status IN ('ordered','part_received') AND expected_date < CURDATE()" . $locSql('location_id', $p2), $p2) . ' past ETA',
            ];
        }

        if ($can('production.view')) {
            $p = [];
            $woSchool = $school ? ' AND w.school_id = ' . (int)$school : '';
            $wo = Database::fetch("SELECT SUM(status IN " . WorkOrderController::OPEN . ") AS open, SUM(status IN " . WorkOrderController::OPEN . " AND due_date < CURDATE()) AS late,
                                          SUM(variance_status = 'pending') AS variance FROM work_orders w WHERE 1 = 1$woSchool" . $locEitherSql('w.unit_location_id', 'w.receipt_location_id', $p), $p);
            $jobsOpen = '/production/work-orders?' . http_build_query(array_filter(['open' => 1, 'school_id' => $school, 'location_id' => $singleLoc]));
            $data['metrics'][] = [
                'key' => 'jobs', 'label' => 'Open work cards', 'value' => (int)$wo['open'], 'format' => 'count', 'open' => $jobsOpen,
                'detail' => (int)$wo['late'] . ' late', 'tone' => (int)$wo['late'] ? 'warning' : 'ok',
            ];
        }

        if ($can('sales.view')) {
            $p = [];
            $soExtra = ($school ? ' AND so.school_id = ' . (int)$school : '')
                . ($channel === 'counter' ? ' AND 1 = 0' : ($channel !== '' ? ' AND so.channel = ' . Database::getInstance()->quote($channel) : ''));
            $so = Database::fetch("SELECT SUM(status IN ('confirmed','to_produce','ready','part_dispatched')) AS open,
                                          SUM(status IN ('confirmed','to_produce','ready','part_dispatched') AND required_date <= CURDATE() + INTERVAL 7 DAY) AS due
                                     FROM sales_orders so WHERE 1 = 1$soExtra" . $locSql('so.fulfil_location_id', $p), $p);
            // The report lists what is still to send, soonest first, for the chosen place; the order list has no place filter.
            $soOpen = $openReports
                ? rtrim('/reports/pending_orders?' . http_build_query(array_filter(['location_ids' => implode(',', $reqLocs), 'school_id' => $school, 'channel' => $channel ?: null])), '?')
                : '/sales/orders' . $soQs;
            $data['metrics'][] = [
                'key' => 'orders_due', 'label' => 'Orders due in 7 days', 'value' => (int)$so['due'], 'format' => 'count', 'open' => $soOpen,
                'detail' => (int)$so['open'] . ' open orders',
            ];
        }

        if ($can('accounts.view')) {
            $pInv = [];
            $invJoin = $school ? ' LEFT JOIN sales_orders so ON so.id = i.so_id' : '';
            $invSchool = $school ? ' AND so.school_id = ' . (int)$school : '';
            // The same documents as the "To collect" list and the Finance summary: invoices and customers' debit notes.
            $recv = Database::fetch(
                "SELECT COUNT(*) AS n, COALESCE(SUM(i.total - i.paid),0) AS v FROM invoices i$invJoin
                  WHERE i.doc_type IN ('sales','debit_note') AND i.status IN ('unpaid','part_paid')$invSchool" . $locSql('i.location_id', $pInv),
                $pInv
            );
            $pBill = [];
            $supplierLocSql = '';
            if ($reqLocs || $restricted) {
                $supplierLocSql = $locNullableSql('COALESCE(po.location_id, gr.location_id)', $pBill);
            }
            $pay = (float)Database::value(
                "SELECT COALESCE(SUM(sb.total - sb.paid),0)
                   FROM supplier_bills sb
                   LEFT JOIN purchase_orders po ON po.id = sb.po_id
                   LEFT JOIN goods_receipts gr ON gr.id = sb.grn_id
                  WHERE sb.status IN ('unpaid','part_paid')$supplierLocSql",
                $pBill
            );
            $data['metrics'][] = [
                'key' => 'outstanding', 'label' => 'To collect', 'value' => round((float)$recv['v'], 2), 'format' => 'money', 'documents' => (int)$recv['n'],
                // Only the ageing report can be cut by location.
                'open' => $reqLocs && $can('reports.financial') ? '/reports/receivables?location_ids=' . implode(',', $reqLocs) : '/accounts/payments?tab=receivables',
                'detail' => 'To pay ' . number_format($pay, 2), 'to_pay' => round($pay, 2), 'to_pay_open' => '/accounts/payments?tab=payables',
            ];
        }

        // ── Actionable alerts (approvals + scoped exceptions) ────────────────
        if (NotificationController::canOpenApprovals($u)) {
            $pending = NotificationController::pendingApprovalsForUser($u, $reqLocs, 5);
            $outcomes = NotificationController::recentApprovalOutcomesForUser($u, 7, 5);
            $data['approvals'] = [
                'pending'         => $pending['count'],
                'aged'            => $pending['aged'],
                'oldest_at'       => $pending['oldest_at'] ? NotificationController::isoTime($pending['oldest_at']) : null,
                'recent_outcomes' => $outcomes['count'],
                'open'            => '/settings/approvals?box=mine',
            ];
            if ($pending['count'] > 0) {
                $n = $pending['count'];
                $agedNote = $pending['aged'] > 0 ? " ({$pending['aged']} waiting 2+ business days)" : '';
                $data['alerts'][] = [
                    'tone' => $pending['aged'] > 0 ? 'danger' : 'warning',
                    'key' => 'approvals',
                    'text' => "$n approval request" . ($n === 1 ? '' : 's') . " waiting for your decision$agedNote",
                    'open' => '/settings/approvals?box=mine',
                ];
            }
            if ($outcomes['count'] > 0) {
                $n = $outcomes['count'];
                $data['alerts'][] = [
                    'tone' => 'info',
                    'key' => 'decided',
                    'text' => "$n of your approval request" . ($n === 1 ? ' was' : 's were') . ' decided in the last 7 days',
                    'open' => '/settings/approvals?box=requested',
                ];
            }
        }
        if ($can('sync.resolve') || $can('integrations.manage')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM sync_issues WHERE status = 'open'" . $locNullableSql('location_id', $p), $p);
            if ($n) $data['alerts'][] = ['key' => 'sync', 'tone' => 'warning', 'text' => "$n sync exception" . ($n === 1 ? '' : 's') . ' need review', 'open' => '/settings/integrations?tab=errors'];
        }
        if ($can('stock.approve')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM stock_adjustments WHERE status = 'pending'" . $locSql('location_id', $p), $p);
            if ($n) {
                $adjOpen = $can('stock.view') ? '/inventory/stock?tab=adjustments' . ($singleLoc ? '&location_id=' . $singleLoc : '') : '/settings/approvals?box=mine';
                $data['alerts'][] = ['key' => 'adjustments', 'tone' => 'warning', 'text' => "$n stock adjustment" . ($n === 1 ? '' : 's') . ' waiting for approval', 'open' => $adjOpen];
            }
        }
        if ($can('production.approve')) {
            $p = [];
            $woSchool = $school ? ' AND school_id = ' . (int)$school : '';
            $n = (int)Database::value("SELECT COUNT(*) FROM work_orders WHERE variance_status = 'pending'$woSchool" . $locEitherSql('unit_location_id', 'receipt_location_id', $p), $p);
            if ($n) {
                $varOpen = $can('production.view') ? '/production/work-orders?status=part_received' . ($singleLoc ? '&location_id=' . $singleLoc : '') : '/settings/approvals?box=mine';
                $data['alerts'][] = ['key' => 'yield', 'tone' => 'warning', 'text' => "$n work card" . ($n === 1 ? '' : 's') . ' above plan need yield approval', 'open' => $varOpen];
            }
        }
        // The filters narrow it like the rest; a counter-only view has no such work in it.
        $data['todo'] = $channel === 'counter' ? [] : TodoList::forUser($u, $reqLocs, $school, $lowTodo ?? null);
        Response::success($data);
    }

    /** The counter's own bill list: every bill of the chosen day at these places. It cannot show a period, so that opens today's. */
    private static function billsLink(string $from, string $to, array $locs): string
    {
        if ($from !== $to) return '/sales/pos?tab=today';
        return '/sales/pos?' . http_build_query(array_filter(['tab' => 'bills', 'date' => $from, 'location_ids' => implode(',', $locs)]));
    }

    /**
     * The figures that belong to a report: money collected and how it was paid, and sales by shop, item and school.
     * The last three run the report itself with the dashboard's own filters.
     */
    private function reportFigures(Request $request, string $from, string $to, string $prevFrom, array $locs, array $billLocs, bool $restricted, ?int $school, string $channel): array
    {
        $reports = new ReportController();
        // The report's own filters and queries are private to it: borrowed here so that there is one definition of each.
        $f = (fn() => $this->filters($request))->call($reports);
        $f['from'] = $from;
        $f['to'] = $to;
        $link = static fn(string $key, array $over = []): string => "/reports/$key?" . http_build_query(array_filter($over + [
            'from' => $from, 'to' => $to, 'location_ids' => $request->query('location_ids', '') !== '' ? implode(',', $locs) : null, 'school_id' => $school, 'channel' => $channel ?: null,
        ]));
        $list = static fn(array $rows, float $total, string $open): array => [
            'rows' => array_slice($rows, 0, self::TOP_ROWS), 'count' => count($rows), 'total' => round($total, 2), 'open' => $open,
        ];

        // Money and shops are not kept by school or channel: with such a filter on, no number is better than a wrong one.
        $whole = !$school && $channel === '';
        $out = ['collected' => null, 'modes' => null, 'by_location' => null];
        if ($whole) {
            $out = $this->collected($from, $to, $prevFrom, $locs, $billLocs, $restricted, $link('money_by_location'));
            $payments = Permission::can($request->user, 'accounts.view')
                ? '/accounts/payments?' . http_build_query(array_filter(['tab' => 'payments', 'from' => $from, 'to' => $to, 'location_id' => count($locs) === 1 ? $locs[0] : null]))
                : $out['collected']['open'];
            $out['collected']['sources'] = [
                ['key' => 'counter', 'label' => 'At the counter', 'value' => $out['collected']['counter'], 'open' => $out['collected']['open']],
                ['key' => 'payments', 'label' => 'On orders and invoices', 'value' => $out['collected']['payments'], 'open' => $payments],
                ['key' => 'advances', 'label' => 'Student advances', 'value' => $out['collected']['advances'], 'open' => $out['collected']['open']],
            ];

            $r = (fn() => $this->location_sales($request, $f))->call($reports);
            $ids = array_column(Database::fetchAll('SELECT id, name FROM locations'), 'id', 'name');
            $shops = [];
            foreach ($r['rows'] as $x) {
                $shops[$x['location']] ??= ['name' => $x['location'], 'value' => 0.0, 'documents' => 0, 'open' => $link('location_sales', ['location_ids' => $ids[$x['location']] ?? null])];
                $shops[$x['location']]['value'] = round($shops[$x['location']]['value'] + (float)$x['value'], 2);
                $shops[$x['location']]['documents'] += (int)$x['documents'];
            }
            usort($shops, static fn($a, $b) => $b['value'] <=> $a['value']);
            $out['by_location'] = $list($shops, (float)$r['totals']['value'], $link('location_sales')) + ['returns' => (float)$r['totals']['returns']];
        }

        $r = SalesReports::itemSales($request, $f);
        $sold = array_values(array_filter($r['rows'], static fn($x) => $x['net_value'] > 0));
        $top = array_slice($sold, 0, self::TOP_ROWS);
        $skus = array_column($top, 'sku');
        $ids = $skus ? array_column(Database::fetchAll('SELECT id, sku FROM items WHERE sku IN (' . Database::placeholders($skus) . ')', $skus), 'id', 'sku') : [];
        $top = array_map(static fn($x) => ['name' => $x['item'], 'sku' => $x['sku'], 'uom' => $x['uom'], 'qty' => $x['net_qty'], 'value' => $x['net_value'],
            'open' => $link('item_sales', ['item_id' => $ids[$x['sku']] ?? null])], $top);
        $out['top_items'] = ['count' => count($sold)] + $list($top, (float)$r['totals']['net_value'], $link('item_sales'));

        // One line for each school; the report splits it by source and unit.
        $r = (fn() => $this->school_sales($request, $f))->call($reports);
        $schools = [];
        foreach ($r['rows'] as $x) {
            $id = (int)preg_replace('/\D+/', '', (string)$x['_open']);
            $schools[$id] ??= ['id' => $id, 'name' => $x['school'], 'value' => 0.0, 'open' => $link('school_sales', ['school_id' => $id])];
            $schools[$id]['value'] = round($schools[$id]['value'] + (float)$x['value'], 2);
        }
        usort($schools, static fn($a, $b) => $b['value'] <=> $a['value']);
        $out['by_school'] = $list($schools, (float)$r['totals']['value'], $link('school_sales'));
        return $out;
    }

    /**
     * Money really received from customers, from the money book's own movements: cash, UPI and card at the counter,
     * payments on orders and invoices, and advances taken for students; less what was given back. A credit sale, a
     * voucher, an exchange and an advance used later move no money and are not in it, so nothing counts twice.
     * One query for the period and the one before it, added up by the database.
     */
    private function collected(string $from, string $to, string $prevFrom, array $locs, array $billLocs, bool $restricted, string $open): array
    {
        $range = ['from' => $prevFrom, 'to' => $to];
        $providers = MoneyBook::providers();
        $sql = $params = [];
        $add = static function (string $key, array $q, string $refund = 'NULL', string $toCustomer = '1', string $join = '', bool $bills = false) use (&$sql, &$params, $from, $prevFrom, $to, $locs, $billLocs, $restricted): void {
            $where = '1 = 1';
            array_push($params, $from, ...($q['params'] ?? []));
            if ($bills) { $where = 'q.mv_at >= ? AND q.mv_at < ? + INTERVAL 1 DAY'; array_push($params, $prevFrom, $to); }
            $in = $bills ? $billLocs : $locs;
            if ($in) { $where .= ' AND q.location_id IN (' . Database::placeholders($in) . ')'; array_push($params, ...$in); }
            elseif ($restricted) $where .= ' AND 1 = 0';
            $sql[] = "SELECT '$key' AS provider, q.method, q.direction, $refund AS given_back, $toCustomer AS customer, q.mv_date >= ? AS now, SUM(q.amount) AS amount
                        FROM ({$q['sql']}) q $join WHERE $where GROUP BY q.method, q.direction, given_back, customer, now";
        };
        foreach (['pos_cash_in', 'pos_upi_in', 'pos_card_in'] as $key) $add($key, $providers[$key]($range), bills: true);
        foreach (['pos_cash_refund_out', 'pos_upi_refund_out'] as $key) $add($key, $providers[$key]($range));
        // Money paid out is the customer's when it returns a receipt or settles a credit note; the rest went to suppliers.
        $add('payment', $providers['payment']($range), 'IF(q.refund_of_id IS NULL, NULL, 1)',
            "q.direction = 'in' OR q.refund_of_id IS NOT NULL OR EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = q.doc_id AND a.doc_type = 'invoice')");
        $add('student_advance', $providers['student_advance']($range));

        $now = $before = [];
        foreach (Database::fetchAll(implode(' UNION ALL ', $sql), $params) as $r) {
            $r['amount'] = round((float)$r['amount'], 2);
            $r['refund_of_id'] = $r['given_back'];
            if ((int)$r['now']) $now[] = $r; else $before[] = $r;
        }
        $back = static fn(array $rows): float => round(array_sum(array_map(static fn($r) => $r['direction'] === 'out' && (int)$r['customer'] ? $r['amount'] : 0, $rows)), 2);
        $net = static fn(array $rows): float => round(MoneyBook::customerCollections($rows) - $back($rows), 2);
        $part = static fn(array $keys): float => $net(array_filter($now, static fn($r) => in_array($r['provider'], $keys, true)));

        $modes = [];
        foreach (['cash', 'upi', 'card', 'bank', 'cheque'] as $method) {
            $rows = array_filter($now, static fn($r) => $r['method'] === $method);
            if ($net($rows) || $back($rows)) $modes[] = ['mode' => $method, 'label' => Settings::PAYMENT_METHODS[$method], 'value' => $net($rows), 'given_back' => $back($rows)];
        }
        return [
            'collected' => [
                'value' => $net($now), 'previous' => $net($before), 'received' => MoneyBook::customerCollections($now), 'given_back' => $back($now),
                'counter' => $part(['pos_cash_in', 'pos_upi_in', 'pos_card_in', 'pos_cash_refund_out', 'pos_upi_refund_out']),
                'payments' => $part(['payment']), 'advances' => $part(['student_advance']), 'open' => $open,
            ],
            'modes' => $modes,
        ];
    }
}
