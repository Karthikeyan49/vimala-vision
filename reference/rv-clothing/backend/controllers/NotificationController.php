<?php
declare(strict_types=1);

/**
 * The header bell (chennis-raymondshop's pattern): alerts are COMPUTED from the
 * live data for what this user may act on, each with a stable key so "read"
 * and "clear" are remembered per user in notification_reads.
 *
 * Also publishes the read-only approval consumer helpers shared by the bell and
 * the owner dashboard (GA4C-08 / D-38) so P13 writers and P14 consumers agree on
 * permission, location scope, department route eligibility, and aging.
 */
class NotificationController
{
    /** Permissions that allow opening ST-08 Approvals (mirrors backend/routes/14_approvals.php). */
    private const APPROVAL_VIEW_EXTRAS = [
        'refunds.request', 'purchase.manage', 'purchase.requisition', 'stock.count',
        'stock.adjust', 'stock.transfer', 'sales.manage', 'expenses.record',
        'leave.request', 'production.approve', 'settlements.approve',
    ];

    /** Map approval kind -> approval_routes.kind for department-level approver checks. */
    private const DEPT_ROUTE_KIND = [
        'leave' => 'leave',
        'salary_advance' => 'payroll',
    ];

    // GET /notifications
    public function index(Request $request): void
    {
        $alerts = $this->alerts($request);
        $uid = (int)$request->user['user_id'];
        $reads = [];
        if ($alerts) {
            $keys = array_column($alerts, 'key');
            foreach (Database::fetchAll('SELECT alert_key, cleared FROM notification_reads WHERE user_id = ? AND alert_key IN (' . Database::placeholders($keys) . ')', array_merge([$uid], $keys)) as $r) {
                $reads[$r['alert_key']] = (int)$r['cleared'];
            }
        }
        $out = [];
        $now = date(DATE_ATOM);
        foreach ($alerts as $a) {
            if (($reads[$a['key']] ?? 0) === 1) continue;
            // The shape the header bell (NotificationBell) reads.
            $out[] = [
                'key'     => $a['key'],
                'type'    => $a['type'],
                'title'   => $a['title'],
                'message' => $a['text'],
                'link'    => $a['url'],
                'time'    => self::isoTime($a['time'] ?? null, $now),
                'read'    => array_key_exists($a['key'], $reads),
            ];
        }
        Response::success($out);
    }

    // PUT /notifications/read { key } | { keys: [] }
    public function read(Request $request): void
    {
        $keys = array_values(array_filter(array_merge((array)$request->input('keys', []), [$request->input('key')]), 'is_string'));
        $this->mark($request, $keys, 0);
        Response::success(null, 'Marked read');
    }

    // PUT /notifications/read-all
    public function readAll(Request $request): void
    {
        $this->mark($request, array_column($this->alerts($request), 'key'), 0);
        Response::success(null, 'All read');
    }

    // PUT /notifications/clear-all
    public function clearAll(Request $request): void
    {
        $this->mark($request, array_column($this->alerts($request), 'key'), 1);
        Response::success(null, 'Cleared');
    }

    /** @return string[] all permissions that may open the Approvals inbox. */
    public static function approvalViewPermissions(): array
    {
        $decide = array_values(array_unique(array_column(Approvals::KINDS, 1)));
        return array_values(array_unique(array_merge(self::APPROVAL_VIEW_EXTRAS, $decide)));
    }

    public static function canOpenApprovals(array $user): bool
    {
        return Permission::canAny($user, self::approvalViewPermissions());
    }

    /** @return string[] approval kinds this user has permission to decide. */
    public static function decidableKinds(array $user): array
    {
        $out = [];
        foreach (Approvals::KINDS as $k => $def) {
            if (Permission::can($user, $def[1])) $out[] = $k;
        }
        return $out;
    }

    /**
     * Read-only consumer of eligible pending approvals waiting for `$user` (GA4C-08 / D-38).
     * Enforces kind permission, two-person rule (owner may decide their own requests), location scope,
     * and configured department approval_routes for leave / salary_advance.
     *
     * @param int[] $selectedLocations optional explicit dashboard location filter (already intersected with Scope)
     * @return array{count:int,aged:int,oldest_at:?string,items:array<int,array<string,mixed>>}
     */
    public static function pendingApprovalsForUser(array $user, array $selectedLocations = [], ?int $limit = 10): array
    {
        $kinds = self::decidableKinds($user);
        if (!$kinds) return ['count' => 0, 'aged' => 0, 'oldest_at' => null, 'items' => []];

        $me = (int)$user['user_id'];
        $params = $kinds;
        $isOwner = Approvals::ownerSelfApproves($user);
        $where = " WHERE a.status = 'pending_approval' AND a.kind IN (" . Database::placeholders($kinds) . ')';
        if (!$isOwner) {
            $where .= ' AND a.requested_by <> ?';
            $params[] = $me;
        }

        $allowed = Scope::locations($user);
        if ($selectedLocations) {
            $locs = $allowed !== null ? array_values(array_intersect($selectedLocations, $allowed)) : $selectedLocations;
            if (!$locs) return ['count' => 0, 'aged' => 0, 'oldest_at' => null, 'items' => []];
            array_push($params, ...$locs);
            $where .= ' AND a.location_id IN (' . Database::placeholders($locs) . ')';
        } elseif ($allowed !== null) {
            if (!$allowed) {
                $where .= ' AND a.location_id IS NULL';
            } else {
                array_push($params, ...$allowed);
                $where .= ' AND (a.location_id IS NULL OR a.location_id IN (' . Database::placeholders($allowed) . '))';
            }
        }

        $rows = Database::fetchAll(
            'SELECT a.id, a.request_no, a.kind, a.ref_type, a.ref_id, a.amount, a.reason, a.payload, a.location_id, a.requested_by, a.created_at,
                    ru.name AS requested_by_name, l.name AS location_name
               FROM approval_requests a
               JOIN users ru ON ru.user_id = a.requested_by
               LEFT JOIN locations l ON l.id = a.location_id' . $where . '
              ORDER BY a.id DESC',
            $params
        );
        if (!$rows) return ['count' => 0, 'aged' => 0, 'oldest_at' => null, 'items' => []];

        $deptRoutes = $isOwner ? [] : self::loadDeptApprovalRoutes();
        $staffDepts = [];
        $weeklyOff = (int)Settings::get('weekly_off_day', '0');

        $eligible = [];
        $aged = 0;
        $oldestAt = null;
        foreach ($rows as $r) {
            $routeKind = self::DEPT_ROUTE_KIND[$r['kind']] ?? null;
            if (!$isOwner && $routeKind !== null && !empty($deptRoutes[$routeKind])) {
                $staffId = self::resolveApprovalStaffId($r);
                if ($staffId > 0) {
                    if (!array_key_exists($staffId, $staffDepts)) {
                        $staffDepts[$staffId] = (string)(Database::value('SELECT department FROM staff WHERE id = ?', [$staffId]) ?? '');
                    }
                    $dept = $staffDepts[$staffId];
                    $who = array_values(array_unique(array_merge(
                        $deptRoutes[$routeKind][$dept] ?? [],
                        $deptRoutes[$routeKind]['*'] ?? []
                    )));
                    if ($who && !in_array($me, $who, true)) continue;
                }
            }
            $bdays = self::businessDaysSince((string)$r['created_at'], $weeklyOff);
            $ageHours = max(0, (int)floor((time() - (strtotime((string)$r['created_at']) ?: time())) / 3600));
            if ($bdays >= 2) $aged++;
            if ($oldestAt === null || strcmp((string)$r['created_at'], $oldestAt) < 0) {
                $oldestAt = (string)$r['created_at'];
            }
            $r['id'] = (int)$r['id'];
            $r['ref_id'] = (int)$r['ref_id'];
            $r['kind_label'] = Approvals::KINDS[$r['kind']][0] ?? $r['kind'];
            $r['business_days'] = $bdays;
            $r['age_hours'] = $ageHours;
            $eligible[] = $r;
        }

        return [
            'count'     => count($eligible),
            'aged'      => $aged,
            'oldest_at' => $oldestAt,
            'items'     => $limit !== null ? array_slice($eligible, 0, $limit) : $eligible,
        ];
    }

    /**
     * Read-only consumer of recent decided outcomes for requests submitted by `$user` (GA4C-08 / D-38).
     *
     * @return array{count:int,items:array<int,array<string,mixed>>}
     */
    public static function recentApprovalOutcomesForUser(array $user, int $days = 7, int $limit = 8): array
    {
        $me = (int)$user['user_id'];
        $count = (int)Database::value(
            "SELECT COUNT(*) FROM approval_requests
              WHERE requested_by = ? AND status IN ('approved','rejected') AND decided_at >= DATE_SUB(NOW(), INTERVAL ? DAY)",
            [$me, $days]
        );
        if ($count === 0) return ['count' => 0, 'items' => []];
        $rows = Database::fetchAll(
            "SELECT a.id, a.request_no, a.kind, a.status, a.decided_at, a.decision_note, du.name AS decided_by_name
               FROM approval_requests a
               LEFT JOIN users du ON du.user_id = a.decided_by
              WHERE a.requested_by = ? AND a.status IN ('approved','rejected') AND a.decided_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
              ORDER BY a.decided_at DESC, a.id DESC LIMIT " . max(1, $limit),
            [$me, $days]
        );
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['kind_label'] = Approvals::KINDS[$r['kind']][0] ?? $r['kind'];
        }
        unset($r);
        return ['count' => $count, 'items' => $rows];
    }

    /** Business days elapsed since `$timestamp`, skipping the configured weekly off day (0 = Sunday .. 6 = Saturday). */
    public static function businessDaysSince(?string $timestamp, int $weeklyOffDay = 0): int
    {
        if (!$timestamp) return 0;
        $start = strtotime($timestamp);
        if ($start === false) return 0;
        $now = time();
        if ($now <= $start) return 0;
        $cursor = strtotime(date('Y-m-d', $start) . ' +1 day');
        $today = strtotime(date('Y-m-d', $now));
        $days = 0;
        while ($cursor <= $today) {
            if ((int)date('w', $cursor) !== $weeklyOffDay) $days++;
            $cursor = strtotime('+1 day', $cursor);
        }
        return $days;
    }

    /** Format a DB timestamp as DATE_ATOM (ISO-8601 with offset); falls back to observation time. */
    public static function isoTime(?string $ts, ?string $fallback = null): string
    {
        $fallback ??= date(DATE_ATOM);
        if ($ts === null || $ts === '') return $fallback;
        $parsed = strtotime($ts);
        return $parsed !== false ? date(DATE_ATOM, $parsed) : $fallback;
    }

    private static function loadDeptApprovalRoutes(): array
    {
        $map = [];
        try {
            foreach (Database::fetchAll("SELECT kind, department, user_id FROM approval_routes WHERE kind IN ('leave','payroll')") as $r) {
                $map[$r['kind']][$r['department']][] = (int)$r['user_id'];
            }
        } catch (Throwable) {
            // Optional table; ignore when absent.
        }
        return $map;
    }

    private static function resolveApprovalStaffId(array $row): int
    {
        $payload = $row['payload'] ? json_decode((string)$row['payload'], true) : null;
        if (is_array($payload) && !empty($payload['staff_id'])) return (int)$payload['staff_id'];
        if ($row['ref_type'] === 'leave_request') {
            return (int)(Database::value('SELECT staff_id FROM leave_requests WHERE id = ?', [(int)$row['ref_id']]) ?? 0);
        }
        if ($row['ref_type'] === 'salary_advance') {
            return (int)(Database::value('SELECT staff_id FROM salary_advances WHERE id = ?', [(int)$row['ref_id']]) ?? 0);
        }
        return 0;
    }

    private function mark(Request $request, array $keys, int $cleared): void
    {
        $uid = (int)$request->user['user_id'];
        foreach (array_slice($keys, 0, 200) as $k) {
            Database::execute('INSERT INTO notification_reads (user_id, alert_key, cleared) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE cleared = GREATEST(cleared, VALUES(cleared))', [$uid, mb_substr($k, 0, 120), $cleared]);
        }
    }

    /** Nullable location scope: company-wide rows (NULL) stay visible; location-bound rows follow Scope. */
    private static function nullableScopeSql(array $user, string $col, array &$params): string
    {
        $ids = Scope::locations($user);
        if ($ids === null) return '';
        if (!$ids) return " AND $col IS NULL";
        array_push($params, ...$ids);
        return " AND ($col IS NULL OR $col IN (" . Database::placeholders($ids) . '))';
    }

    /** Every alert this user may act on now. The key changes when the situation does. */
    private function alerts(Request $request): array
    {
        $u = $request->user;
        $can = fn($p) => Permission::can($u, $p);
        $out = [];
        $add = function (string $key, string $type, string $title, string $text, string $url, ?string $time = null) use (&$out) {
            $out[] = ['key' => $key, 'type' => $type, 'title' => $title, 'text' => $text, 'url' => $url, 'time' => $time];
        };

        // ── Approvals inbox (GA4C-08 / D-38) ─────────────────────────────────
        if (self::canOpenApprovals($u)) {
            $pending = self::pendingApprovalsForUser($u, [], 8);
            if ($pending['aged'] > 0) {
                $n = $pending['aged'];
                $add(
                    "apr_aged:$n:" . date('Y-m-d'),
                    'approval_aged',
                    'Approvals waiting 2+ business days',
                    "$n approval request" . ($n === 1 ? ' has' : 's have') . ' been waiting more than 2 business days',
                    '/settings/approvals?box=mine',
                    $pending['oldest_at']
                );
            }
            foreach ($pending['items'] as $a) {
                $where = $a['location_name'] ? " ({$a['location_name']})" : '';
                $ageNote = $a['business_days'] >= 2 ? ' · 2+ business days' : '';
                $add(
                    "apr_pending:{$a['id']}",
                    'approval_pending',
                    $a['kind_label'] . ' waiting',
                    "{$a['request_no']} · asked by {$a['requested_by_name']}$where$ageNote",
                    '/settings/approvals/' . $a['id'],
                    (string)$a['created_at']
                );
            }
            $outcomes = self::recentApprovalOutcomesForUser($u, 7, 5);
            foreach ($outcomes['items'] as $o) {
                $statusWord = $o['status'] === 'approved' ? 'approved' : 'rejected';
                $by = $o['decided_by_name'] ? " by {$o['decided_by_name']}" : '';
                $add(
                    "apr_outcome:{$o['id']}:{$o['status']}",
                    'approval_outcome',
                    'Approval ' . $statusWord,
                    "{$o['request_no']} ({$o['kind_label']}) was $statusWord$by",
                    '/settings/approvals/' . $o['id'],
                    (string)$o['decided_at']
                );
            }
        }

        if ($can('stock.view')) {
            $p = [];
            $pcs = Settings::num('default_low_stock_pcs', 20);
            $m = Settings::num('default_low_stock_m', 100);
            $n = (int)Database::value(
                "SELECT COUNT(*) FROM (SELECT 1 FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = b.location_id
                   LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
                  WHERE l.type IN ('warehouse','shop','stall') AND it.is_active = 1" . Scope::sql($u, 'b.location_id', $p) . "
                  GROUP BY b.location_id, b.variant_id HAVING SUM(b.on_hand) - SUM(b.reserved) <= MAX(COALESCE(rr.min_qty, IF(it.uom = 'm', $m, $pcs)))) x", $p);
            if ($n) {
                // Cashiers hold stock.view without replenish.view: route them to Stock Overview instead of an inaccessible route.
                $lowUrl = $can('replenish.view') ? '/inventory/replenishment' : '/inventory/stock';
                $add("low:$n:" . date('Y-m-d'), 'low_stock', 'Low stock', "$n SKU / location" . ($n === 1 ? ' is' : 's are') . ' at or below minimum', $lowUrl);
            }
        }
        if ($can('stock.receive')) {
            $p = [];
            foreach (Database::fetchAll("SELECT t.id, t.transfer_no, t.dispatched_at, fl.name AS from_name FROM stock_transfers t JOIN locations fl ON fl.id = t.from_location_id
                                          WHERE t.status IN ('dispatched','part_received')" . Scope::sql($u, 't.to_location_id', $p) . ' ORDER BY t.id DESC LIMIT 10', $p) as $t) {
                $add("tr:{$t['id']}", 'transfer', 'Transfer to receive', "{$t['transfer_no']} from {$t['from_name']} is in transit", '/inventory/transfers/' . (int)$t['id'], $t['dispatched_at'] ?: null);
            }
        }
        if ($can('purchase.view')) {
            $p = [];
            foreach (Database::fetchAll("SELECT po.id, po.po_no, po.expected_date, s.name FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id
                                          WHERE po.status IN ('ordered','part_received') AND po.expected_date < CURDATE()" . Scope::sql($u, 'po.location_id', $p) . ' ORDER BY po.expected_date LIMIT 10', $p) as $po) {
                $add("po_late:{$po['id']}", 'po_late', 'PO past its ETA', "{$po['po_no']} from {$po['name']} has not fully arrived", '/purchase/orders/' . (int)$po['id']);
            }
        }
        if ($can('accounts.view') && $can('purchase.view') && ($u['role'] ?? '') !== 'owner') {
            // The accountant follows up the money of a new order: terms, advance, when the bill comes.
            $p = [];
            foreach (Database::fetchAll("SELECT po.id, po.po_no, po.total, po.expected_date, s.name, a.at FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id
                                          JOIN (SELECT entity_id, MAX(created_at) AS at FROM audit_log WHERE entity = 'purchase_orders' AND action IN ('po_placed','po_approved','po_created') GROUP BY entity_id) a ON a.entity_id = po.id
                                          WHERE po.status IN ('ordered','part_received') AND a.at >= NOW() - INTERVAL 7 DAY" . Scope::sql($u, 'po.location_id', $p) . ' ORDER BY a.at DESC LIMIT 10', $p) as $po) {
                $add("po_new:{$po['id']}", 'po_new', 'New purchase order', "{$po['po_no']} · {$po['name']} · Rs. " . number_format((float)$po['total'], 2) . ($po['expected_date'] ? ', expected ' . date('d M', strtotime($po['expected_date'])) : ''), '/purchase/orders/' . (int)$po['id'], $po['at']);
            }
        }
        if ($can('production.view')) {
            $p = [];
            // "They promised it today: what happened?" The unit's own day, before our due date.
            foreach (Database::fetchAll("SELECT w.id, w.wo_no, w.expected_return_date, l.name FROM work_orders w JOIN locations l ON l.id = w.unit_location_id
                                          WHERE w.status IN ('fabric_issued','in_progress','part_received') AND w.expected_return_date <= CURDATE() AND w.due_date >= CURDATE()" . Scope::sqlEither($u, 'w.unit_location_id', 'w.receipt_location_id', $p) . ' LIMIT 10', $p) as $w) {
                $add("wo_promised:{$w['id']}:{$w['expected_return_date']}", 'wo_promised', 'Unit promised it', "{$w['name']} promised {$w['wo_no']} for " . date('d M', strtotime($w['expected_return_date'])) . ': follow up and update it', '/production/work-orders/' . (int)$w['id']);
            }
            $p = [];
            foreach (Database::fetchAll("SELECT w.id, w.wo_no, l.name FROM work_orders w JOIN locations l ON l.id = w.unit_location_id
                                          WHERE w.status NOT IN ('completed','closed','cancelled') AND w.due_date < CURDATE()" . Scope::sqlEither($u, 'w.unit_location_id', 'w.receipt_location_id', $p) . ' LIMIT 10', $p) as $w) {
                $add("wo_late:{$w['id']}", 'wo_late', 'Work card late', "{$w['wo_no']} at {$w['name']} is past its due date", '/production/work-orders/' . (int)$w['id']);
            }
        }
        if ($can('production.manage') && ($can('production.view') || $can('production.plan'))) {
            // School production plans: fabric has come in (held for the plan) and more job cards can be released.
            foreach (Database::fetchAll("SELECT p.id, p.plan_no FROM school_production_plans p WHERE " . ProductionPlans::IN_FORCE . " AND p.status = 'approved'
                                          AND EXISTS (SELECT 1 FROM plan_lines l WHERE l.plan_id = p.id AND l.to_make > l.released_qty)
                                          AND EXISTS (SELECT 1 FROM plan_fabric_holds h WHERE h.plan_id = p.id AND h.metres > 0) ORDER BY p.id LIMIT 10") as $pl) {
                $n = 0.0;
                $pHold = [(int)$pl['id']];
                foreach (Database::fetchColumn('SELECT DISTINCT location_id FROM plan_fabric_holds WHERE plan_id = ? AND metres > 0' . Scope::sql($u, 'location_id', $pHold), $pHold) as $loc) {
                    $n = max($n, (float)array_sum(array_column(ProductionPlans::suggest((int)$pl['id'], (int)$loc), 'suggested')));
                }
                if ($n > 0) $add("plan_release:{$pl['id']}:" . (int)$n, 'plan_release', 'Fabric is in', "{$pl['plan_no']}: fabric in hand for " . Stock::fmt($n) . ' pieces — release the next work cards', '/production/plans/' . (int)$pl['id']);
            }
        }
        if ($can('production.approve')) {
            $p = [];
            foreach (Database::fetchAll("SELECT id, wo_no, updated_at FROM work_orders WHERE variance_status = 'pending'" . Scope::sqlEither($u, 'unit_location_id', 'receipt_location_id', $p) . ' LIMIT 10', $p) as $w) {
                $url = $can('production.view') ? '/production/work-orders/' . (int)$w['id'] : '/settings/approvals?box=mine';
                $add("wo_var:{$w['id']}", 'variance', 'Yield above plan', "{$w['wo_no']} needs yield-variance approval", $url, $w['updated_at'] ?: null);
            }
        }
        if ($can('stock.approve')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM stock_adjustments WHERE status = 'pending'" . Scope::sql($u, 'location_id', $p), $p);
            if ($n) {
                $url = $can('stock.view') ? '/inventory/stock?tab=adjustments' : '/settings/approvals?box=mine';
                $add("adj:$n", 'adjustment', 'Adjustments to approve', "$n stock adjustment" . ($n === 1 ? '' : 's') . ' waiting', $url);
            }
        }
        if ($can('sales.manage') && $can('sales.view')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id WHERE so.status NOT IN ('draft','cancelled','delivered') AND (sl.printed_name IS NOT NULL OR sl.logo_ref IS NOT NULL) AND sl.proof_approved = 0" . Scope::sql($u, 'so.fulfil_location_id', $p), $p);
            if ($n) $add("proof:$n", 'proof', 'Proofs to approve', "$n personalised line" . ($n === 1 ? '' : 's') . ' wait for an approved proof', '/sales/orders');
        }
        if ($can('sync.resolve') || $can('integrations.manage')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM sync_issues WHERE status = 'open'" . self::nullableScopeSql($u, 'location_id', $p), $p);
            if ($n) $add("sync:$n", 'sync', 'Sync exceptions', "$n POS / website sync issue" . ($n === 1 ? '' : 's') . ' need review', '/settings/integrations?tab=errors');
        }
        if ($can('settlements.approve')) {
            $p = [];
            $n = (int)Database::value("SELECT COUNT(*) FROM pos_settlements WHERE status = 'closed'" . Scope::sql($u, 'location_id', $p), $p);
            if ($n) {
                $url = ($can('accounts.view') || $can('settlements.close')) ? '/accounts/payments?tab=pos' : '/sales/shifts';
                $add("settle:$n", 'settlement', 'Cash variance', "$n POS day" . ($n === 1 ? '' : 's') . ' closed with a variance', $url);
            }
        }
        foreach (TeamsAlerts::forUser($request) as $ta) {
            $out[] = $ta;
        }
        return $out;
    }
}
