<?php
declare(strict_types=1);

/**
 * MP TV — Inventory Dashboard.
 *
 * One page for the whole inventory lifecycle: what was bought, what arrived,
 * what is on the shelf, what is out with somebody, and what is about to become
 * a fault.
 *
 * Written as its own endpoint rather than another section of the generic module
 * dashboard because the questions here are not "how many" — they are "which
 * ones, held by whom, since when". A count of six machines out is a number; the
 * six rows naming the technicians holding them for 440 hours is the thing
 * somebody can act on this morning.
 *
 * Everything is computed in SQL over the whole table. Summing a page of 25 rows
 * client-side is how a dashboard ends up reporting one page as the year.
 *
 * GET /admin/inventory/dashboard
 */
class AdminInventoryDashboardController
{
    /** Rows in each "which ones" list. Enough to act on, short enough to read. */
    private const LIST_LIMIT = 8;

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        // A machine or a vehicle that has been out this long is not "in use",
        // it is unaccounted for. Configurable per request so the number can be
        // argued about without a deploy.
        $staleHours = (int)($request->query('stale_hours') ?? 48);
        if ($staleHours < 1 || $staleHours > 8760) $staleHours = 48;

        $data = [
            'stock'       => $this->stock($tenantId),
            'machines'    => $this->machines($tenantId, $staleHours),
            'vehicles'    => $this->vehicles($tenantId, $staleHours),
            'maintenance' => $this->maintenance($tenantId),
            'purchases'   => $this->purchases($tenantId),
            'stale_hours' => $staleHours,
        ];

        // The alerts are assembled last, from what the sections already found,
        // so a number on a card and the alert about it can never disagree.
        $data['alerts'] = $this->alerts($data);

        Response::success($data);
    }

    // ── Stock ───────────────────────────────────────────────────────────────

    /**
     * What is actually on the shelf.
     *
     * `products.stock_qty` is NOT that number. Only a goods receipt writes it,
     * and it only ever goes up: issuing material to a technician and using it
     * on a job both live in `stock_issues` and never touch the product row. So
     * stock_qty is everything ever received, and reporting it as stock on hand
     * would overstate the shelf by everything currently in a van plus every
     * metre of cable ever buried.
     *
     * On hand is therefore derived here rather than stored:
     *
     *     stock_qty − (everything ever consumed) − (everything still out)
     *
     * Both come from the issue ledger, and they cannot double-count: an open
     * issue's outstanding quantity already has its consumed part subtracted.
     * Deriving it is also what makes the low-stock alerts mean anything — read
     * off stock_qty they would only ever fire for an item nobody had bought.
     */
    private const GONE_SUBQUERY = '(SELECT si.product_id,
                                           SUM(si.qty_consumed)
                                         + SUM(CASE WHEN si.closed_at IS NULL
                                                    THEN si.qty_issued - si.qty_returned - si.qty_consumed
                                                    ELSE 0 END) AS gone
                                      FROM stock_issues si
                                     WHERE si.tenant_id = ?
                                     GROUP BY si.product_id)';

    private function stock(int $tenantId): array
    {
        $onHand = 'GREATEST(p.stock_qty - COALESCE(s.gone, 0), 0)';

        $totals = Database::fetch(
            'SELECT COUNT(*) AS items,
                    COALESCE(SUM(p.stock_qty), 0) AS received,
                    COALESCE(SUM(' . $onHand . '), 0) AS units,
                    COALESCE(SUM(' . $onHand . ' * p.unit_price), 0) AS value,
                    SUM(CASE WHEN ' . $onHand . ' <= 0 THEN 1 ELSE 0 END) AS out_of_stock
               FROM products p
               LEFT JOIN ' . self::GONE_SUBQUERY . ' s ON s.product_id = p.id
              WHERE p.tenant_id = ? AND p.is_active = 1',
            [$tenantId, $tenantId]
        ) ?: [];

        // Out with staff is the open half of the issue ledger: issued, minus
        // what came back, minus what was used on the job.
        $issued = Database::fetch(
            'SELECT COUNT(*) AS open_issues,
                    COALESCE(SUM(qty_issued - qty_returned - qty_consumed), 0) AS qty_out
               FROM stock_issues WHERE tenant_id = ? AND closed_at IS NULL',
            [$tenantId]
        ) ?: [];

        // "Low" is anything at or below 5 while the catalogue has no reorder
        // level of its own. Named in one place so it can become a column later
        // without hunting through queries.
        $low = Database::fetchAll(
            'SELECT p.id, p.name, p.sku, p.unit, ' . $onHand . ' AS stock_qty
               FROM products p
               LEFT JOIN ' . self::GONE_SUBQUERY . ' s ON s.product_id = p.id
              WHERE p.tenant_id = ? AND p.is_active = 1 AND ' . $onHand . ' <= 5
              ORDER BY stock_qty ASC, p.name ASC
              LIMIT ' . self::LIST_LIMIT,
            [$tenantId, $tenantId]
        );

        return [
            'items'        => (int)($totals['items'] ?? 0),
            // On hand, not received — see GONE_SUBQUERY.
            'units'        => (float)($totals['units'] ?? 0),
            'received'     => (float)($totals['received'] ?? 0),
            'value'        => round((float)($totals['value'] ?? 0), 2),
            'out_of_stock' => (int)($totals['out_of_stock'] ?? 0),
            'open_issues'  => (int)($issued['open_issues'] ?? 0),
            'qty_out'      => (float)($issued['qty_out'] ?? 0),
            'low_stock'    => array_map(static fn(array $r): array => [
                'id'        => (int)$r['id'],
                'name'      => $r['name'],
                'sku'       => $r['sku'],
                'stock_qty' => (int)$r['stock_qty'],
                'unit'      => $r['unit'],
            ], $low),
        ];
    }

    // ── Machines ────────────────────────────────────────────────────────────

    private function machines(int $tenantId, int $staleHours): array
    {
        $counts = Database::fetch(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN status = 'on_order'     THEN 1 ELSE 0 END) AS on_order,
                    SUM(CASE WHEN status = 'in_stock'     THEN 1 ELSE 0 END) AS in_stock,
                    SUM(CASE WHEN status = 'issued'       THEN 1 ELSE 0 END) AS issued,
                    SUM(CASE WHEN status = 'active'       THEN 1 ELSE 0 END) AS installed,
                    SUM(CASE WHEN status = 'under_repair' THEN 1 ELSE 0 END) AS under_repair
               FROM machines WHERE tenant_id = ? AND status <> 'scrapped'",
            [$tenantId]
        ) ?: [];

        $awaiting = $this->countGuarded(
            "SELECT COUNT(*) AS c FROM machines
              WHERE tenant_id = ? AND inwarded_at IS NULL AND status <> 'scrapped'",
            [$tenantId]
        );

        // Who is holding what, and for how long. The last movement per machine
        // decides: an `out` with nothing after it is a unit still outside.
        $out = Database::fetchAll(
            "SELECT m.id, m.machine_id, m.make, m.serial_no, m.model,
                    mv.moved_at, mv.purpose, e.name AS employee_name,
                    TIMESTAMPDIFF(HOUR, mv.moved_at, NOW()) AS hours_out
               FROM machine_movements mv
               JOIN machines m ON m.id = mv.machine_id AND m.tenant_id = mv.tenant_id
               LEFT JOIN employees e ON e.id = mv.employee_id AND e.tenant_id = mv.tenant_id
              WHERE mv.tenant_id = ?
                AND mv.direction = 'out'
                AND mv.id = (SELECT MAX(x.id) FROM machine_movements x
                              WHERE x.machine_id = mv.machine_id AND x.tenant_id = mv.tenant_id)
              ORDER BY mv.moved_at ASC",
            [$tenantId]
        );

        $stale = array_values(array_filter($out, static fn(array $r): bool => (int)$r['hours_out'] >= $staleHours));

        return [
            'total'           => (int)($counts['total'] ?? 0),
            'on_order'        => (int)($counts['on_order'] ?? 0),
            'in_stock'        => (int)($counts['in_stock'] ?? 0),
            'issued'          => (int)($counts['issued'] ?? 0),
            'installed'       => (int)($counts['installed'] ?? 0),
            'under_repair'    => (int)($counts['under_repair'] ?? 0),
            'awaiting_inward' => $awaiting,
            'out_count'       => count($out),
            'stale_count'     => count($stale),
            'holders'         => count(array_unique(array_map(static fn(array $r) => $r['employee_name'] ?? '?', $out))),
            'longest_out'     => $out ? (int)$out[0]['hours_out'] : 0,
            'out'             => array_map([$this, 'formatOutMachine'], array_slice($out, 0, self::LIST_LIMIT)),
        ];
    }

    private function formatOutMachine(array $r): array
    {
        return [
            'id'            => (int)$r['id'],
            'machine_id'    => $r['machine_id'],
            'make'          => $r['make'],
            'serial_no'     => $r['serial_no'],
            'model'         => $r['model'],
            'employee_name' => $r['employee_name'],
            'purpose'       => $r['purpose'],
            'moved_at'      => $r['moved_at'],
            'hours_out'     => (int)$r['hours_out'],
        ];
    }

    // ── Vehicles ────────────────────────────────────────────────────────────

    private function vehicles(int $tenantId, int $staleHours): array
    {
        $counts = Database::fetch(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN status = 'on_order'   THEN 1 ELSE 0 END) AS on_order,
                    SUM(CASE WHEN status = 'active'     THEN 1 ELSE 0 END) AS active,
                    SUM(CASE WHEN status = 'in_service' THEN 1 ELSE 0 END) AS in_service
               FROM vehicles WHERE tenant_id = ? AND status <> 'retired'",
            [$tenantId]
        ) ?: [];

        $awaiting = $this->countGuarded(
            "SELECT COUNT(*) AS c FROM vehicles
              WHERE tenant_id = ? AND inwarded_at IS NULL AND status <> 'retired'",
            [$tenantId]
        );

        // An open trip is one with no return time. Same rule the Vehicles page
        // uses, so the two can never disagree about what is out.
        $out = Database::fetchAll(
            'SELECT v.id, v.registration, v.make, v.model,
                    vm.taken_at, vm.purpose, vm.destination, e.name AS employee_name,
                    TIMESTAMPDIFF(HOUR, vm.taken_at, NOW()) AS hours_out
               FROM vehicle_movements vm
               JOIN vehicles v ON v.id = vm.vehicle_id AND v.tenant_id = vm.tenant_id
               LEFT JOIN employees e ON e.id = vm.employee_id AND e.tenant_id = vm.tenant_id
              WHERE vm.tenant_id = ? AND vm.returned_at IS NULL
              ORDER BY vm.taken_at ASC',
            [$tenantId]
        );

        $stale = array_values(array_filter($out, static fn(array $r): bool => (int)$r['hours_out'] >= $staleHours));

        return [
            'total'          => (int)($counts['total'] ?? 0),
            'on_order'       => (int)($counts['on_order'] ?? 0),
            'active'         => (int)($counts['active'] ?? 0),
            'in_service'     => (int)($counts['in_service'] ?? 0),
            'awaiting_setup' => $awaiting,
            'out_count'      => count($out),
            'stale_count'    => count($stale),
            'available'      => max(0, (int)($counts['active'] ?? 0) - count($out)),
            'longest_out'    => $out ? (int)$out[0]['hours_out'] : 0,
            'out'            => array_map(static fn(array $r): array => [
                'id'            => (int)$r['id'],
                'registration'  => $r['registration'],
                'make'          => $r['make'],
                'model'         => $r['model'],
                'employee_name' => $r['employee_name'],
                'purpose'       => $r['purpose'],
                'destination'   => $r['destination'],
                'taken_at'      => $r['taken_at'],
                'hours_out'     => (int)$r['hours_out'],
            ], array_slice($out, 0, self::LIST_LIMIT)),
        ];
    }

    // ── Maintenance ─────────────────────────────────────────────────────────

    /**
     * Due, approaching, overdue — and expiring, which is a different question.
     *
     * Machines and vehicles are asked the same question through the same
     * columns (migration 142), so one list can carry both and nobody has to
     * remember that vans are tracked somewhere else.
     */
    private function maintenance(int $tenantId): array
    {
        $rows = [];

        $machines = Database::fetchAll(
            "SELECT id, machine_id AS code, CONCAT_WS(' ', make, model) AS label,
                    next_maintenance_date, expiry_date
               FROM machines
              WHERE tenant_id = ? AND status <> 'scrapped'
                AND maintenance_required = 1 AND next_maintenance_date IS NOT NULL
                AND next_maintenance_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
              ORDER BY next_maintenance_date ASC
              LIMIT 50",
            [$tenantId]
        );
        foreach ($machines as $m) {
            $rows[] = $this->maintenanceRow($m, 'machine');
        }

        // Guarded: vehicles only got these columns in migration 142, and a
        // dashboard should degrade rather than 500 on a server without it.
        try {
            $vehicles = Database::fetchAll(
                "SELECT id, vehicle_code AS code, CONCAT_WS(' ', registration, make, model) AS label,
                        next_maintenance_date, NULL AS expiry_date
                   FROM vehicles
                  WHERE tenant_id = ? AND status <> 'retired'
                    AND maintenance_required = 1 AND next_maintenance_date IS NOT NULL
                    AND next_maintenance_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
                  ORDER BY next_maintenance_date ASC
                  LIMIT 50",
                [$tenantId]
            );
            foreach ($vehicles as $v) {
                $rows[] = $this->maintenanceRow($v, 'vehicle');
            }
        } catch (\Throwable $e) {
            error_log('[InventoryDashboard] vehicle maintenance unavailable: ' . $e->getMessage());
        }

        // Soonest first across both kinds — the list is a work queue, not two
        // lists stapled together.
        usort($rows, static fn(array $a, array $b): int => strcmp((string)$a['due_on'], (string)$b['due_on']));

        $expiring = Database::fetchAll(
            "SELECT id, machine_id AS code, CONCAT_WS(' ', make, model) AS label, expiry_date,
                    DATEDIFF(expiry_date, CURDATE()) AS days_left
               FROM machines
              WHERE tenant_id = ? AND status <> 'scrapped' AND expiry_date IS NOT NULL
                AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
              ORDER BY expiry_date ASC
              LIMIT " . self::LIST_LIMIT,
            [$tenantId]
        );

        $overdue     = array_values(array_filter($rows, static fn(array $r) => $r['state'] === 'overdue'));
        $due         = array_values(array_filter($rows, static fn(array $r) => $r['state'] === 'due'));
        $approaching = array_values(array_filter($rows, static fn(array $r) => $r['state'] === 'approaching'));

        return [
            'overdue_count'     => count($overdue),
            'due_count'         => count($due),
            'approaching_count' => count($approaching),
            'expiring_count'    => count($expiring),
            'items'             => array_slice(array_merge($overdue, $due, $approaching), 0, self::LIST_LIMIT),
            'expiring'          => array_map(static fn(array $r): array => [
                'id'          => (int)$r['id'],
                'code'        => $r['code'],
                'label'       => trim((string)$r['label']),
                'expiry_date' => $r['expiry_date'],
                'days_left'   => (int)$r['days_left'],
            ], $expiring),
        ];
    }

    /**
     * Overdue is past the date, due is the next week, approaching is the month.
     * Three bands rather than a raw date, because "act now" and "plan for it"
     * are different jobs for different people.
     */
    private function maintenanceRow(array $r, string $kind): array
    {
        $due  = (string)$r['next_maintenance_date'];
        $days = (int)floor((strtotime($due) - strtotime(date('Y-m-d'))) / 86400);

        return [
            'kind'      => $kind,
            'id'        => (int)$r['id'],
            'code'      => $r['code'],
            'label'     => trim((string)$r['label']),
            'due_on'    => $due,
            'days_left' => $days,
            'state'     => $days < 0 ? 'overdue' : ($days <= 7 ? 'due' : 'approaching'),
        ];
    }

    // ── Purchases ───────────────────────────────────────────────────────────

    private function purchases(int $tenantId): array
    {
        $counts = Database::fetch(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN status = 'draft'              THEN 1 ELSE 0 END) AS draft,
                    SUM(CASE WHEN status = 'submitted'          THEN 1 ELSE 0 END) AS submitted,
                    SUM(CASE WHEN status = 'approved'           THEN 1 ELSE 0 END) AS approved,
                    SUM(CASE WHEN status = 'partially_received' THEN 1 ELSE 0 END) AS partially_received,
                    SUM(CASE WHEN status = 'purchased'          THEN 1 ELSE 0 END) AS completed
               FROM purchase_requests WHERE tenant_id = ?",
            [$tenantId]
        ) ?: [];

        // Spend follows the same rule as everywhere else: the line amount plus
        // its taxes, never a stored total.
        $spend = $this->rowGuarded(
            "SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) AS spend,
                    COUNT(DISTINCT pr.id) AS orders
               FROM purchase_requests pr
               JOIN purchase_request_items i ON i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id
              WHERE pr.tenant_id = ? AND pr.status IN ('partially_received','purchased')
                AND DATE_FORMAT(pr.request_date, '%Y-%m') = ?",
            [$tenantId, date('Y-m')]
        );

        // Twelve months of it, so a card can carry a shape rather than a number.
        $trend = $this->allGuarded(
            "SELECT DATE_FORMAT(pr.request_date, '%Y-%m') AS month,
                    COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) AS spend,
                    COUNT(DISTINCT pr.id) AS orders
               FROM purchase_requests pr
               JOIN purchase_request_items i ON i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id
              WHERE pr.tenant_id = ? AND pr.request_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH)
              GROUP BY month ORDER BY month ASC",
            [$tenantId]
        );

        // What somebody is waiting for a delivery on, oldest first — the
        // approval that has been sitting longest is the one to chase.
        $awaitingReceipt = $this->allGuarded(
            "SELECT pr.id, pr.pr_number, pr.bill_no, pr.vendor, pr.request_date, pr.status,
                    DATEDIFF(CURDATE(), pr.request_date) AS days_open,
                    (SELECT COUNT(*) FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS line_count
               FROM purchase_requests pr
              WHERE pr.tenant_id = ? AND pr.status IN ('approved','partially_received')
              ORDER BY pr.request_date ASC
              LIMIT " . self::LIST_LIMIT,
            [$tenantId]
        );

        return [
            'draft'              => (int)($counts['draft'] ?? 0),
            'submitted'          => (int)($counts['submitted'] ?? 0),
            'approved'           => (int)($counts['approved'] ?? 0),
            'partially_received' => (int)($counts['partially_received'] ?? 0),
            'completed'          => (int)($counts['completed'] ?? 0),
            'spend_month'        => round((float)($spend['spend'] ?? 0), 2),
            'orders_month'       => (int)($spend['orders'] ?? 0),
            'trend'              => array_map(static fn(array $r): array => [
                'month'  => $r['month'],
                'spend'  => round((float)$r['spend'], 2),
                'orders' => (int)$r['orders'],
            ], $trend),
            'awaiting_receipt'   => array_map(static fn(array $r): array => [
                'id'           => (int)$r['id'],
                'pr_number'    => $r['pr_number'],
                'bill_no'      => $r['bill_no'] ?? '',
                'vendor'       => $r['vendor'] ?? null,
                'request_date' => $r['request_date'],
                'status'       => $r['status'],
                'days_open'    => (int)$r['days_open'],
                'line_count'   => (int)$r['line_count'],
            ], $awaitingReceipt),
        ];
    }

    // ── Alerts ──────────────────────────────────────────────────────────────

    /**
     * What somebody should do something about today.
     *
     * Assembled from the numbers the sections already produced rather than from
     * fresh queries, so an alert can never contradict the card above it. Ordered
     * by how bad it is, because a dashboard that lists everything equally is a
     * dashboard nobody reads twice.
     */
    private function alerts(array $d): array
    {
        $out = [];
        $add = static function (string $kind, string $severity, string $title, string $detail, string $link) use (&$out): void {
            $out[] = compact('kind', 'severity', 'title', 'detail', 'link');
        };

        if (($d['maintenance']['overdue_count'] ?? 0) > 0) {
            $add('maintenance', 'critical', 'Maintenance overdue',
                $d['maintenance']['overdue_count'] . ' past its service date', '/machines');
        }
        if (($d['machines']['stale_count'] ?? 0) > 0) {
            $add('movement', 'critical', 'Machines out too long',
                $d['machines']['stale_count'] . ' out beyond ' . $d['stale_hours'] . ' hours', '/machine-movements');
        }
        if (($d['vehicles']['stale_count'] ?? 0) > 0) {
            $add('movement', 'critical', 'Vehicles not back',
                $d['vehicles']['stale_count'] . ' still out beyond ' . $d['stale_hours'] . ' hours', '/vehicles');
        }
        if (($d['stock']['out_of_stock'] ?? 0) > 0) {
            $add('stock', 'warn', 'Items at zero',
                $d['stock']['out_of_stock'] . ' with nothing on the shelf', '/inventory/stock');
        }
        if (($d['maintenance']['due_count'] ?? 0) > 0) {
            $add('maintenance', 'warn', 'Service due this week',
                $d['maintenance']['due_count'] . ' due within seven days', '/machines');
        }
        if (($d['maintenance']['expiring_count'] ?? 0) > 0) {
            $add('expiry', 'warn', 'Machines expiring',
                $d['maintenance']['expiring_count'] . ' expire within thirty days', '/machines');
        }
        if (($d['purchases']['partially_received'] ?? 0) > 0) {
            $add('purchase', 'warn', 'Deliveries incomplete',
                $d['purchases']['partially_received'] . ' purchase(s) still owed goods', '/purchase-requests');
        }
        if (($d['machines']['awaiting_inward'] ?? 0) > 0) {
            $add('inward', 'info', 'Machines waiting to be inwarded',
                $d['machines']['awaiting_inward'] . ' received but not placed', '/machines');
        }
        if (($d['vehicles']['awaiting_setup'] ?? 0) > 0) {
            $add('inward', 'info', 'Vehicles waiting to be set up',
                $d['vehicles']['awaiting_setup'] . ' received but not configured', '/vehicles');
        }
        if (($d['purchases']['submitted'] ?? 0) > 0) {
            $add('purchase', 'info', 'Approvals waiting',
                $d['purchases']['submitted'] . ' purchase(s) submitted for approval', '/purchase-requests');
        }
        if (($d['stock']['open_issues'] ?? 0) > 0) {
            $add('stock', 'info', 'Material out with technicians',
                $d['stock']['open_issues'] . ' issue(s) not yet closed', '/stock-issues');
        }

        return $out;
    }

    // ── Guards ──────────────────────────────────────────────────────────────
    //
    // Every query that touches a column added by migrations 140-142 goes
    // through one of these. The dashboard is a landing page: a build that
    // arrives before its migration should lose a card, not the page.

    private function countGuarded(string $sql, array $params): int
    {
        $row = $this->rowGuarded($sql, $params);
        return (int)($row['c'] ?? 0);
    }

    private function rowGuarded(string $sql, array $params): array
    {
        try {
            return Database::fetch($sql, $params) ?: [];
        } catch (\Throwable $e) {
            error_log('[InventoryDashboard] query unavailable: ' . $e->getMessage());
            return [];
        }
    }

    private function allGuarded(string $sql, array $params): array
    {
        try {
            return Database::fetchAll($sql, $params);
        } catch (\Throwable $e) {
            error_log('[InventoryDashboard] list unavailable: ' . $e->getMessage());
            return [];
        }
    }
}
