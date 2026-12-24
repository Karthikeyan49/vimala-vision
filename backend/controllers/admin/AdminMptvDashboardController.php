<?php
declare(strict_types=1);

/**
 * MP TV — Dashboard Controller (req.md §4)
 *
 * One endpoint returns everything the common dashboard needs, so the page makes
 * a single round trip instead of eight (shared hosting, slow DB).
 *
 *   §4.2 pending follow-ups for today, flashed in danger style
 *   §4.3 those alerts appear in EVERY login
 *   §4.4 month-wise view: 1..N months, per month, filterable Direct / Operator
 *
 * GET /admin/mptv/dashboard          — stats + alerts + recent activity
 * GET /admin/mptv/dashboard/monthly  — §4.4 month-wise operations
 */
class AdminMptvDashboardController
{
    public function stats(Request $request): void
    {
        $tenantId = Database::tenantId();
        $period   = date('Y-m');
        $role     = Mptv::actorRole($request);
        // Non-null only for a Field Technician (§5). Everything below that reads
        // it narrows to that person's own work; the rest of the payload is the
        // company view an admin or manager is entitled to.
        $ownId    = Mptv::scopeToOwnEmployee($request);

        // ── Headline counts ──────────────────────────────────────────────────
        $counts = Database::fetch(
            "SELECT
               (SELECT COUNT(*) FROM customers WHERE tenant_id = ? AND status = 'active') AS direct_customers,
               (SELECT COUNT(*) FROM operators WHERE tenant_id = ? AND status = 'active')                             AS operators,
               (SELECT COUNT(*) FROM hubs      WHERE tenant_id = ? AND status = 'active')                             AS hubs,
               (SELECT COUNT(*) FROM tickets   WHERE tenant_id = ? AND status NOT IN ('resolved','closed')
                                                 AND (? = 0 OR assigned_employee_id = ?))                             AS open_tickets,
               (SELECT COUNT(*) FROM tickets   WHERE tenant_id = ? AND DATE(created_at) = CURDATE()
                                                 AND (? = 0 OR assigned_employee_id = ?))                             AS tickets_today,
               (SELECT COUNT(*) FROM tickets   WHERE tenant_id = ? AND status IN ('resolved','closed')
                                                 AND DATE(resolved_at) = CURDATE()
                                                 AND (? = 0 OR assigned_employee_id = ?))                             AS resolved_today,
               (SELECT COUNT(*) FROM employees WHERE tenant_id = ? AND status = 'active'
                                                 AND staff_role = 'field_technician')                                 AS technicians,
               (SELECT COUNT(*) FROM machines  WHERE tenant_id = ? AND status = 'in_stock')                           AS machines_in_stock,
               (SELECT COUNT(*) FROM machines  WHERE tenant_id = ? AND status = 'issued')                             AS machines_issued",
            [
                // customers, operators, hubs — one bind each. There were four
                // here while customers were counted twice (direct + operator).
                $tenantId, $tenantId, $tenantId,
                $tenantId, (int)$ownId, (int)$ownId,   // open_tickets
                $tenantId, (int)$ownId, (int)$ownId,   // tickets_today
                $tenantId, (int)$ownId, (int)$ownId,   // resolved_today
                $tenantId, $tenantId, $tenantId,
            ]
        ) ?: [];

        // ── §8.2 recharge position for the current month ─────────────────────
        $expectedDirect = Database::count(
            "SELECT COUNT(*) AS cnt FROM customers WHERE tenant_id = ? AND status = 'active'",
            [$tenantId]
        );
        // Operators used to be counted here as a second class of payer.
        // Migration 128 stopped billing them, so a customer is the only payer.
        $recharge = Database::fetch(
            "SELECT
               SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS direct_done,
               SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END)  AS collected,
               SUM(CASE WHEN status <> 'paid' THEN amount ELSE 0 END) AS pending
             FROM recharges WHERE tenant_id = ? AND period_month = ?",
            [$tenantId, $period]
        ) ?: [];

        $directDone = (int)($recharge['direct_done'] ?? 0);

        // ── §4.2 / §4.3 pending follow-ups — the flashing danger row ─────────
        $timer2 = Mptv::settingInt('escalation_timer_2_minutes', 60, 30, 60);
        $pendingFollowups = Database::fetchAll(
            /*
             * The operator is joined as well as the customer.
             *
             * A ticket is raised about ONE of the two — `subject_type` says
             * which, and the other id is NULL (migration 131). The dashboard
             * listed only the customer, so every ticket the Help Desk took from
             * an operator showed a dash in the one column that says who it is
             * about: half this table, unattributed, on the page that opens
             * first. Operators are not reachable through the customer either —
             * migration 116 severed that link, so there is no customers.operator_id
             * to follow. The ticket's own operator_id is the whole relationship.
             */
            "SELECT t.id, t.ticket_number, t.title, t.status, t.priority, t.resolution_type,
                    t.escalation_level, t.created_at, t.subject_type,
                    c.name AS customer_name, o.name AS operator_name, e.name AS employee_name,
                    TIMESTAMPDIFF(MINUTE, t.created_at, NOW()) AS age_minutes
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
               LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
               LEFT JOIN employees e ON e.id = t.assigned_employee_id AND e.tenant_id = t.tenant_id
              WHERE t.tenant_id = ?
                AND t.status NOT IN ('resolved','closed')
                AND (t.escalation_level > 0
                     OR (t.followup_started_at IS NULL
                         AND t.created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)))
                AND (? = 0 OR t.assigned_employee_id = ?)
              ORDER BY t.escalation_level DESC, t.created_at ASC
              LIMIT 25",
            [$tenantId, $timer2, (int)$ownId, (int)$ownId]
        );

        // ── §6.1 / §6.4 inventory alerts ─────────────────────────────────────
        $expiringMachines = Database::count(
            "SELECT COUNT(*) AS cnt FROM machines
              WHERE tenant_id = ? AND status <> 'scrapped' AND expiry_date IS NOT NULL
                AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)",
            [$tenantId]
        );
        $maintenanceDue = Database::count(
            "SELECT COUNT(*) AS cnt FROM machines
              WHERE tenant_id = ? AND status <> 'scrapped' AND maintenance_required = 1
                AND (next_maintenance_date IS NULL OR next_maintenance_date <= CURDATE())",
            [$tenantId]
        );

        // ── Recent activity ──────────────────────────────────────────────────
        $recentTickets = Database::fetchAll(
            // Same join, same reason as the follow-up query above.
            "SELECT t.id, t.ticket_number, t.title, t.status, t.priority, t.resolution_type, t.created_at,
                    t.subject_type, c.name AS customer_name, o.name AS operator_name, e.name AS employee_name
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
               LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
               LEFT JOIN employees e ON e.id = t.assigned_employee_id AND e.tenant_id = t.tenant_id
              WHERE t.tenant_id = ?
                AND (? = 0 OR t.assigned_employee_id = ?)
              ORDER BY t.created_at DESC LIMIT 10",
            [$tenantId, (int)$ownId, (int)$ownId]
        );

        // Ticket mix by status, for the dashboard chart.
        $byStatus = Database::fetchAll(
            'SELECT status, COUNT(*) AS cnt FROM tickets
              WHERE tenant_id = ? AND (? = 0 OR assigned_employee_id = ?) GROUP BY status',
            [$tenantId, (int)$ownId, (int)$ownId]
        );

        // §3.1 — a technician's own GPS session, so the dashboard can show whether
        // attendance is currently ON without a second round trip.
        $openSession = $ownId ? Database::fetch(
            'SELECT a.id, a.ticket_id, a.check_in_time, t.ticket_number
               FROM attendance_logs a
               LEFT JOIN tickets t ON t.id = a.ticket_id AND t.tenant_id = a.tenant_id
              WHERE a.employee_id = ? AND a.tenant_id = ?
                AND a.check_in_time IS NOT NULL AND a.check_out_time IS NULL
              ORDER BY a.check_in_time DESC LIMIT 1',
            [$ownId, $tenantId]
        ) : null;

        Response::success([
            'period' => $period,
            'role'   => $role,
            'scope'  => $ownId ? 'own' : 'company',
            'open_session' => $openSession ?: null,
            'stats'  => [
                'direct_customers'   => (int)($counts['direct_customers'] ?? 0),
                'operators'          => (int)($counts['operators']          ?? 0),
                'hubs'               => (int)($counts['hubs']               ?? 0),
                'open_tickets'       => (int)($counts['open_tickets']       ?? 0),
                'tickets_today'      => (int)($counts['tickets_today']      ?? 0),
                'resolved_today'     => (int)($counts['resolved_today']     ?? 0),
                'technicians'        => (int)($counts['technicians']        ?? 0),
                'machines_in_stock'  => (int)($counts['machines_in_stock']  ?? 0),
                'machines_issued'    => (int)($counts['machines_issued']    ?? 0),
            ],
            'recharge' => [
                'period'                    => $period,
                'direct_expected'           => $expectedDirect,
                'direct_done'               => $directDone,
                'direct_not_done'           => max(0, $expectedDirect - $directDone),
                'collected'                 => round((float)($recharge['collected'] ?? 0), 2),
                'pending'                   => round((float)($recharge['pending']   ?? 0), 2),
                'direct_collection_rate'    => $expectedDirect > 0 ? round($directDone / $expectedDirect * 100, 1) : 0.0,
            ],
            'alerts' => [
                'pending_followup_count' => count($pendingFollowups),
                'pending_followups'      => $pendingFollowups,
                'escalated_count'        => count(array_filter($pendingFollowups, static fn($t) => (int)$t['escalation_level'] > 0)),
                'expiring_machines'      => $expiringMachines,
                'maintenance_due'        => $maintenanceDue,
            ],
            'recent_tickets'    => $recentTickets,
            'tickets_by_status' => array_map(static fn(array $r): array => [
                'status' => $r['status'],
                'count'  => (int)$r['cnt'],
            ], $byStatus),
            // §5.2 — the figures only this role acts on. Computed per role so a
            // Help Desk login does not pay for the Account Manager's queries.
            'focus' => $this->focusFor($role, $tenantId, $period, $ownId),
        ]);
    }

    /**
     * The role's own numbers.
     *
     * Each role was given a distinct job by the client, so each gets the
     * figures that job turns on rather than a filtered copy of one dashboard:
     * L1 is measured on what it logs, L2 on what is waiting to be diagnosed,
     * L3 on what is escalating, and the Account Manager on money.
     */
    private function focusFor(string $role, int $tenantId, string $period, ?int $ownId): array
    {
        $one = static fn(string $sql, array $p = []): int => Database::count($sql, $p);

        if ($role === 'l1_helpdesk') {
            return [
                'kind'                => 'helpdesk',
                'raised_today'        => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND DATE(created_at) = CURDATE()", [$tenantId]),
                'awaiting_pickup'     => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND status = 'open' AND assigned_employee_id IS NULL", [$tenantId]),
                'operators_added'     => $one("SELECT COUNT(*) AS cnt FROM operators WHERE tenant_id = ? AND DATE(created_at) = CURDATE()", [$tenantId]),
                'customers_added'     => $one("SELECT COUNT(*) AS cnt FROM customers WHERE tenant_id = ? AND DATE(created_at) = CURDATE()", [$tenantId]),
                'stock_out'           => $one("SELECT COUNT(*) AS cnt FROM stock_issues WHERE tenant_id = ? AND closed_at IS NULL", [$tenantId]),
                // A unit is out when its LATEST movement is an 'out'. There is no
                // returned_at column — the pair is direction + moved_at — so this
                // mirrors AdminMachineMovementController::outstanding exactly.
                'movements_open'      => $one(
                    "SELECT COUNT(*) AS cnt
                       FROM machine_movements mm
                       JOIN (SELECT machine_id, MAX(id) AS last_id
                               FROM machine_movements WHERE tenant_id = ?
                              GROUP BY machine_id) last ON last.last_id = mm.id
                      WHERE mm.tenant_id = ? AND mm.direction = 'out'",
                    [$tenantId, $tenantId]
                ),
            ];
        }

        if ($role === 'l2_technical') {
            return [
                'kind'                => 'technical',
                'awaiting_diagnosis'  => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND status = 'open' AND followup_started_at IS NULL", [$tenantId]),
                'in_progress'         => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND status = 'in_progress'", [$tenantId]),
                'assigned_to_me'      => $ownId ? $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND assigned_employee_id = ? AND status NOT IN ('resolved','closed')", [$tenantId, $ownId]) : 0,
                'unassigned'          => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND assigned_employee_id IS NULL AND status NOT IN ('resolved','closed')", [$tenantId]),
                'visits_today'        => $one("SELECT COUNT(*) AS cnt FROM attendance_logs WHERE tenant_id = ? AND DATE(check_in_time) = CURDATE()", [$tenantId]),
                'resolved_this_month' => $one("SELECT COUNT(*) AS cnt FROM tickets WHERE tenant_id = ? AND status IN ('resolved','closed') AND DATE_FORMAT(resolved_at, '%Y-%m') = ?", [$tenantId, $period]),
            ];
        }

        if ($role === 'account_manager') {
            // Two registers, one figure. The bills in `asset_purchases` are the
            // historical "precious materials" sheet, closed to new entries;
            // everything bought since is a purchase request that reached
            // `purchased` (migration 140). Reading only the first would show
            // this month's spend falling to zero while money was going out.
            $spend = Database::fetch(
                "SELECT COALESCE(SUM(amount + cgst + sgst + igst), 0) AS spend, COUNT(*) AS bills
                   FROM asset_purchases WHERE tenant_id = ? AND DATE_FORMAT(purchase_date, '%Y-%m') = ?",
                [$tenantId, $period]
            ) ?: [];

            // Guarded: this is the landing page, and a build that arrives before
            // its migration should cost the newer half of the number, not the
            // whole dashboard.
            $prSpend = ['spend' => 0, 'bills' => 0];
            try {
                $prSpend = Database::fetch(
                    "SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) AS spend,
                            COUNT(DISTINCT pr.id) AS bills
                       FROM purchase_requests pr
                       JOIN purchase_request_items i
                         ON i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id
                      WHERE pr.tenant_id = ? AND pr.status = 'purchased'
                        AND DATE_FORMAT(pr.request_date, '%Y-%m') = ?",
                    [$tenantId, $period]
                ) ?: $prSpend;
            } catch (\Throwable $e) {
                error_log('[Dashboard] purchase-request spend unavailable: ' . $e->getMessage());
            }

            return [
                'kind'                 => 'accounts',
                'asset_spend_month'    => round((float)($spend['spend'] ?? 0) + (float)($prSpend['spend'] ?? 0), 2),
                'asset_bills_month'    => (int)($spend['bills'] ?? 0) + (int)($prSpend['bills'] ?? 0),
                'machines_in_stock'    => $one("SELECT COUNT(*) AS cnt FROM machines WHERE tenant_id = ? AND status = 'in_stock'", [$tenantId]),
                'purchase_requests_open' => $one("SELECT COUNT(*) AS cnt FROM purchase_requests WHERE tenant_id = ? AND status NOT IN ('purchased','rejected')", [$tenantId]),
                'stock_outstanding'    => $one("SELECT COUNT(*) AS cnt FROM stock_issues WHERE tenant_id = ? AND closed_at IS NULL", [$tenantId]),
            ];
        }

        // L3 and admin work from the full payload above — escalations, collection
        // and hub load are already there, so a focus block would only duplicate it.
        return ['kind' => 'full'];
    }

    /**
     * req.md §4.4 — month-wise view. The user picks 1..N months and sees
     * operations per month.
     *
     * ?months=6                      how many months back, 1..24
     */
    public function monthly(Request $request): void
    {
        $tenantId = Database::tenantId();
        $months   = max(1, min(24, (int)$request->query('months', 6)));

        // §4.4 used to let this be scoped to Direct or to one Operator. Tickets
        // no longer carry an operator, so the whole board is one scope now.
        $ticketWhere  = ['t.tenant_id = ?'];
        $ticketParams = [$tenantId, $months - 1];

        $tickets = Database::fetchAll(
            "SELECT DATE_FORMAT(t.created_at, '%Y-%m') AS period_month,
                    COUNT(*) AS tickets_raised,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS tickets_solved,
                    SUM(CASE WHEN t.resolution_type = 'in_person' THEN 1 ELSE 0 END)   AS in_person,
                    SUM(CASE WHEN t.resolution_type = 'remote' THEN 1 ELSE 0 END)      AS remote,
                    SUM(CASE WHEN t.escalation_level > 0 THEN 1 ELSE 0 END)            AS escalated,
                    AVG(CASE WHEN t.resolved_at IS NOT NULL
                             THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END) AS avg_resolution_minutes
               FROM tickets t
              WHERE " . implode(' AND ', $ticketWhere) . "
                AND t.created_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL ? MONTH), '%Y-%m-01')
              GROUP BY period_month
              ORDER BY period_month ASC",
            $ticketParams
        );

        // Recharge scope — §8.1: customers and operators both pay MP TV, and
        // both still do. This half is unchanged by the severing.
        $rechargeWhere  = ['r.tenant_id = ?'];
        $rechargeParams = [$tenantId, $months - 1];

        $recharges = Database::fetchAll(
            "SELECT r.period_month,
                    SUM(CASE WHEN r.status = 'paid' THEN r.amount ELSE 0 END)  AS collected,
                    SUM(CASE WHEN r.status <> 'paid' THEN r.amount ELSE 0 END) AS pending,
                    SUM(CASE WHEN r.status = 'paid' THEN 1 ELSE 0 END)         AS paid_count,
                    COUNT(*) AS recharge_count
               FROM recharges r
              WHERE " . implode(' AND ', $rechargeWhere) . "
                AND r.period_month >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL ? MONTH), '%Y-%m')
              GROUP BY r.period_month
              ORDER BY r.period_month ASC",
            $rechargeParams
        );

        // Merge onto a continuous month axis so a quiet month is a zero, not a gap.
        $byMonth = [];
        for ($i = $months - 1; $i >= 0; $i--) {
            $key = date('Y-m', strtotime("-$i month"));
            $byMonth[$key] = [
                'period_month'         => $key,
                'tickets_raised'       => 0,
                'tickets_solved'       => 0,
                'in_person'            => 0,
                'remote'               => 0,
                'escalated'            => 0,
                'avg_resolution_hours' => null,
                'collected'            => 0.0,
                'pending'              => 0.0,
                'paid_count'           => 0,
                'recharge_count'       => 0,
            ];
        }
        foreach ($tickets as $t) {
            $key = $t['period_month'];
            if (!isset($byMonth[$key])) continue;
            $avg = $t['avg_resolution_minutes'] !== null ? (float)$t['avg_resolution_minutes'] : null;
            $byMonth[$key]['tickets_raised']       = (int)$t['tickets_raised'];
            $byMonth[$key]['tickets_solved']       = (int)$t['tickets_solved'];
            $byMonth[$key]['in_person']            = (int)$t['in_person'];
            $byMonth[$key]['remote']               = (int)$t['remote'];
            $byMonth[$key]['escalated']            = (int)$t['escalated'];
            $byMonth[$key]['avg_resolution_hours'] = $avg !== null ? round($avg / 60, 2) : null;
        }
        foreach ($recharges as $r) {
            $key = $r['period_month'];
            if (!isset($byMonth[$key])) continue;
            $byMonth[$key]['collected']      = round((float)$r['collected'], 2);
            $byMonth[$key]['pending']        = round((float)$r['pending'], 2);
            $byMonth[$key]['paid_count']     = (int)$r['paid_count'];
            $byMonth[$key]['recharge_count'] = (int)$r['recharge_count'];
        }

        Response::success([
            'months' => $months,
            'rows'   => array_values($byMonth),
        ]);
    }
}
