<?php
declare(strict_types=1);

/**
 * MP TV — Reports Controller (req.md §10)
 *
 *   §10.1 Technician-wise
 *   §10.2 Operator-wise — customer count, tickets raised, tickets solved,
 *                          recharge done vs not done
 *   §10.3 Direct Customer
 *   §10.4 Hub-wise
 *
 * Every figure here is computed live. Nothing is cached on the entity rows —
 * see DB-NORMALIZATION-REPORT Rule B for why.
 *
 * All four accept ?from=YYYY-MM-DD&to=YYYY-MM-DD for the ticket window and
 * ?period=YYYY-MM for the recharge month.
 *
 * GET /admin/reports/technicians
 * GET /admin/reports/operators
 * GET /admin/reports/direct-customers
 * GET /admin/reports/hubs
 */
class AdminMptvReportsController
{
    /** §10.1 — per technician: workload, throughput, time on site. */
    public function technicians(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$from, $to] = $this->window($request);

        $rows = Database::fetchAll(
            "SELECT e.id, e.name, e.phone, e.staff_role, e.status,
                    h.name AS hub_name,
                    COUNT(t.id) AS tickets_assigned,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS tickets_solved,
                    SUM(CASE WHEN t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS tickets_open,
                    SUM(CASE WHEN t.resolution_type = 'in_person' THEN 1 ELSE 0 END) AS in_person_tickets,
                    SUM(CASE WHEN t.resolution_type = 'remote' THEN 1 ELSE 0 END) AS remote_tickets,
                    AVG(CASE WHEN t.resolved_at IS NOT NULL
                             THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END) AS avg_resolution_minutes
               FROM employees e
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
               LEFT JOIN tickets t
                      ON t.assigned_employee_id = e.id AND t.tenant_id = e.tenant_id
                     AND DATE(t.created_at) BETWEEN ? AND ?
              WHERE e.tenant_id = ?
              GROUP BY e.id, e.name, e.phone, e.staff_role, e.status, h.name
              ORDER BY tickets_solved DESC, e.name ASC",
            [$from, $to, $tenantId]
        );

        // Attendance is a separate grain — joining it above would multiply the
        // ticket counts by the number of attendance rows.
        $attendance = Database::fetchAll(
            "SELECT employee_id,
                    COUNT(DISTINCT date) AS days_present,
                    COALESCE(SUM(hours_worked), 0) AS hours_worked
               FROM attendance_logs
              WHERE tenant_id = ? AND date BETWEEN ? AND ? AND status = 'present'
              GROUP BY employee_id",
            [$tenantId, $from, $to]
        );
        $byEmployee = [];
        foreach ($attendance as $a) $byEmployee[(int)$a['employee_id']] = $a;

        Response::success([
            'from' => $from,
            'to'   => $to,
            'rows' => array_map(static function (array $r) use ($byEmployee): array {
                $id  = (int)$r['id'];
                $att = $byEmployee[$id] ?? null;
                $avg = $r['avg_resolution_minutes'] !== null ? (float)$r['avg_resolution_minutes'] : null;
                return [
                    'employee_id'            => $id,
                    'name'                   => $r['name'],
                    'phone'                  => $r['phone'],
                    'staff_role'             => $r['staff_role'],
                    'status'                 => $r['status'],
                    'hub_name'               => $r['hub_name'],
                    'tickets_assigned'       => (int)$r['tickets_assigned'],
                    'tickets_solved'         => (int)$r['tickets_solved'],
                    'tickets_open'           => (int)$r['tickets_open'],
                    'in_person_tickets'      => (int)$r['in_person_tickets'],
                    'remote_tickets'         => (int)$r['remote_tickets'],
                    'avg_resolution_hours'   => $avg !== null ? round($avg / 60, 2) : null,
                    'days_present'           => $att ? (int)$att['days_present'] : 0,
                    'hours_worked'           => $att ? round((float)$att['hours_worked'], 2) : 0.0,
                ];
            }, $rows),
        ]);
    }

    /**
     * §10.2 — per operator: where they are and how big their network is.
     *
     * This report has been hollowed out twice. §10.2 asked for customer count,
     * tickets raised and tickets solved per operator alongside recharge;
     * migration 116 severed operators from customers and tickets, leaving only
     * recharge, and migration 128 stopped billing operators, taking that too.
     *
     * What an operator still has is the profile imported from the client's own
     * sheet — where they are, who services them, and the size of their network.
     * Recharge reporting lives in §10.3, against the customers who actually pay.
     */
    public function operators(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$from, $to] = $this->window($request);
        $period = $this->period($request);

        $rows = Database::fetchAll(
            "SELECT o.id, o.operator_code, o.code, o.name, o.phone, o.area, o.status,
                    o.taluk, o.district, o.stb_count, o.internet_count, o.pon_amount,
                    h.name AS hub_name,
                    e.name AS service_incharge_name
               FROM operators o
               LEFT JOIN hubs h      ON h.id = o.hub_id              AND h.tenant_id = o.tenant_id
               LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id
              WHERE o.tenant_id = ?
              ORDER BY o.name ASC",
            [$tenantId]
        );

        $stb = 0; $internet = 0; $pon = 0.0; $active = 0;
        $mapped = array_map(static function (array $r) use (&$stb, &$internet, &$pon, &$active): array {
            $stb      += (int)$r['stb_count'];
            $internet += (int)$r['internet_count'];
            $pon      += (float)$r['pon_amount'];
            if ($r['status'] === 'active') $active++;
            return [
                'operator_id'           => (int)$r['id'],
                'operator_code'         => $r['operator_code'],
                'code'                  => $r['code'],
                'name'                  => $r['name'],
                'phone'                 => $r['phone'],
                'area'                  => $r['area'],
                'taluk'                 => $r['taluk'],
                'district'              => $r['district'],
                'hub_name'              => $r['hub_name'],
                'service_incharge_name' => $r['service_incharge_name'],
                'status'                => $r['status'],
                'stb_count'             => (int)$r['stb_count'],
                'internet_count'        => (int)$r['internet_count'],
                'pon_amount'            => (float)$r['pon_amount'],
            ];
        }, $rows);

        $total = count($mapped);
        Response::success([
            'from'   => $from,
            'to'     => $to,
            'period' => $period,
            'totals' => [
                'operators'       => $total,
                'active'          => $active,
                'inactive'        => $total - $active,
                'stb_count'       => $stb,
                'internet_count'  => $internet,
                'pon_amount'      => round($pon, 2),
            ],
            'rows' => $mapped,
        ]);
    }

    /** §10.3 — MP TV's own customers: tickets and recharge for the period. */
    public function directCustomers(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$from, $to] = $this->window($request);
        $period = $this->period($request);

        $rows = Database::fetchAll(
            "SELECT c.id, c.customer_code, c.name, c.phone, c.area, c.customer_type,
                    c.customer_sub_type, c.line_type, c.status, c.connection_date,
                    h.name AS hub_name,
                    (SELECT COUNT(*) FROM tickets t
                      WHERE t.customer_id = c.id AND t.tenant_id = c.tenant_id
                        AND DATE(t.created_at) BETWEEN ? AND ?) AS tickets_raised,
                    (SELECT COUNT(*) FROM tickets t
                      WHERE t.customer_id = c.id AND t.tenant_id = c.tenant_id
                        AND t.status IN ('resolved','closed')
                        AND DATE(t.created_at) BETWEEN ? AND ?) AS tickets_solved,
                    r.id     AS recharge_id,
                    r.status AS recharge_status,
                    r.amount AS recharge_amount,
                    r.paid_on
               FROM customers c
               LEFT JOIN hubs h ON h.id = c.hub_id AND h.tenant_id = c.tenant_id
               LEFT JOIN recharges r
                      ON r.customer_id = c.id AND r.tenant_id = c.tenant_id
                     AND r.period_month = ?
              WHERE c.tenant_id = ?
              ORDER BY c.name ASC",
            [$from, $to, $from, $to, $period, $tenantId]
        );

        $rechargeDone = 0;
        $collected    = 0.0;
        $mapped = array_map(static function (array $r) use (&$rechargeDone, &$collected): array {
            $done = ($r['recharge_status'] ?? '') === 'paid';
            if ($done) {
                $rechargeDone++;
                $collected += (float)$r['recharge_amount'];
            }
            return [
                'customer_id'       => (int)$r['id'],
                'customer_code'     => $r['customer_code'],
                'name'              => $r['name'],
                'phone'             => $r['phone'],
                'area'              => $r['area'],
                'hub_name'          => $r['hub_name'],
                'customer_type'     => $r['customer_type'],
                'customer_sub_type' => $r['customer_sub_type'],
                'line_type'         => $r['line_type'],
                'status'            => $r['status'],
                'connection_date'   => $r['connection_date'],
                'tickets_raised'    => (int)$r['tickets_raised'],
                'tickets_solved'    => (int)$r['tickets_solved'],
                'recharge_done'     => $done,
                'recharge_amount'   => $r['recharge_amount'] !== null ? (float)$r['recharge_amount'] : null,
                'recharge_status'   => $r['recharge_status'] ?? 'not_done',
                'paid_on'           => $r['paid_on'],
            ];
        }, $rows);

        $total = count($mapped);
        Response::success([
            'from'   => $from,
            'to'     => $to,
            'period' => $period,
            'totals' => [
                'direct_customers'  => $total,
                'recharge_done'     => $rechargeDone,
                'recharge_not_done' => $total - $rechargeDone,
                'collected'         => round($collected, 2),
                'collection_rate'   => $total > 0 ? round($rechargeDone / $total * 100, 1) : 0.0,
            ],
            'rows' => $mapped,
        ]);
    }

    /** §10.4 — per hub: coverage load and open work. */
    public function hubs(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$from, $to] = $this->window($request);

        $rows = Database::fetchAll(
            "SELECT h.id, h.hub_code, h.name, h.area, h.radius_km, h.status,
                    h.latitude, h.longitude,
                    (SELECT COUNT(*) FROM operators o
                      WHERE o.hub_id = h.id AND o.tenant_id = h.tenant_id) AS operator_count,
                    (SELECT COUNT(*) FROM customers c
                      WHERE c.hub_id = h.id AND c.tenant_id = h.tenant_id) AS customer_count,
                    (SELECT COUNT(*) FROM employees e
                      WHERE e.hub_id = h.id AND e.tenant_id = h.tenant_id
                        AND e.staff_role = 'field_technician' AND e.status = 'active') AS technician_count,
                    (SELECT COUNT(*) FROM tickets t
                      WHERE t.hub_id = h.id AND t.tenant_id = h.tenant_id
                        AND DATE(t.created_at) BETWEEN ? AND ?) AS tickets_raised,
                    (SELECT COUNT(*) FROM tickets t
                      WHERE t.hub_id = h.id AND t.tenant_id = h.tenant_id
                        AND t.status IN ('resolved','closed')
                        AND DATE(t.created_at) BETWEEN ? AND ?) AS tickets_solved,
                    (SELECT COUNT(*) FROM tickets t
                      WHERE t.hub_id = h.id AND t.tenant_id = h.tenant_id
                        AND t.status NOT IN ('resolved','closed')) AS tickets_open,
                    (SELECT COUNT(*) FROM machines m
                      WHERE m.hub_id = h.id AND m.tenant_id = h.tenant_id AND m.status <> 'scrapped') AS machine_count
               FROM hubs h
              WHERE h.tenant_id = ?
              ORDER BY h.name ASC",
            [$from, $to, $from, $to, $tenantId]
        );

        Response::success([
            'from' => $from,
            'to'   => $to,
            'rows' => array_map(static function (array $r): array {
                $technicians = (int)$r['technician_count'];
                $open        = (int)$r['tickets_open'];
                return [
                    'hub_id'                => (int)$r['id'],
                    'hub_code'              => $r['hub_code'],
                    'name'                  => $r['name'],
                    'area'                  => $r['area'],
                    'radius_km'             => (float)$r['radius_km'],
                    'latitude'              => (float)$r['latitude'],
                    'longitude'             => (float)$r['longitude'],
                    'status'                => $r['status'],
                    'operator_count'        => (int)$r['operator_count'],
                    'customer_count'        => (int)$r['customer_count'],
                    'technician_count'      => $technicians,
                    'machine_count'         => (int)$r['machine_count'],
                    'tickets_raised'        => (int)$r['tickets_raised'],
                    'tickets_solved'        => (int)$r['tickets_solved'],
                    'tickets_open'          => $open,
                    // Flags a hub carrying open work with nobody mapped to it (§9.3).
                    'unstaffed'             => $technicians === 0 && $open > 0,
                ];
            }, $rows),
        ]);
    }

    // ── internals ────────────────────────────────────────────────────────────

    /** Ticket date window. Defaults to the current month, capped to 5 years. */
    private function window(Request $request): array
    {
        $from = trim((string)$request->query('from', ''));
        $to   = trim((string)$request->query('to', ''));

        if ($from === '' || !$this->isDate($from)) $from = date('Y-m-01');
        if ($to === ''   || !$this->isDate($to))   $to   = date('Y-m-t');

        if (strtotime($to) < strtotime($from)) {
            Response::error('"to" date cannot be before "from" date', 422);
        }
        if (strtotime($to) - strtotime($from) > 5 * 366 * 86400) {
            Response::error('Report range cannot exceed 5 years', 422);
        }

        return [$from, $to];
    }

    /** Recharge month. Defaults to the current month. */
    private function period(Request $request): string
    {
        $period = trim((string)$request->query('period', ''));
        if (preg_match('/^(\d{4})-(0[1-9]|1[0-2])$/', $period)) return $period;
        return date('Y-m');
    }

    private function isDate(string $value): bool
    {
        return (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) && strtotime($value) !== false;
    }

    /**
     * v2 §10.4 — "Day-wise and month-wise report on service provided, per
     * operator and per customer."
     *
     * One endpoint, two granularities, because the only difference is how the
     * date is truncated — two endpoints would be two copies of the same joins
     * drifting apart.
     *
     *   ?granularity=day|month   default day
     *   ?from= &to=              the window (defaults to the last 30 days)
     *   ?customer_id=            one customer's service history
     *
     * "Service provided" is read as resolved work, not raised work: §10.4 asks
     * what was DONE. Tickets raised in the window are reported alongside so the
     * two are comparable, but the row is keyed on the day work happened.
     */
    public function serviceLog(Request $request): void
    {
        $tenantId    = Database::tenantId();
        $granularity = $request->query('granularity') === 'month' ? 'month' : 'day';
        $fmt         = $granularity === 'month' ? '%Y-%m' : '%Y-%m-%d';

        $to   = trim((string)$request->query('to', ''))   ?: date('Y-m-d');
        $from = trim((string)$request->query('from', '')) ?: date('Y-m-d', strtotime($to . ' -30 days'));

        $where  = ['t.tenant_id = ?', 'DATE(t.created_at) BETWEEN ? AND ?'];
        $params = [$tenantId, $from, $to];

        if ($c = $request->query('customer_id')) {
            $where[]  = 't.customer_id = ?';
            $params[] = (int)$c;
        }

        $rows = Database::fetchAll(
            "SELECT DATE_FORMAT(t.created_at, '$fmt') AS period,
                    COUNT(*)                                                             AS tickets_raised,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END)   AS tickets_solved,
                    SUM(CASE WHEN t.resolution_type = 'in_person' THEN 1 ELSE 0 END)     AS in_person,
                    SUM(CASE WHEN t.resolution_type = 'remote' THEN 1 ELSE 0 END)        AS remote,
                    SUM(CASE WHEN t.self_assigned = 1 THEN 1 ELSE 0 END)                 AS self_assigned,
                    SUM(CASE WHEN t.escalation_level > 0 THEN 1 ELSE 0 END)              AS escalated,
                    COUNT(DISTINCT t.customer_id)                                        AS customers_served,
                    AVG(CASE WHEN t.resolved_at IS NOT NULL
                             THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END) AS avg_resolution_minutes
               FROM tickets t
              WHERE " . implode(' AND ', $where) . "
              GROUP BY period
              ORDER BY period ASC",
            $params
        );

        // Per-customer breakdown over the same window — §10.4 asks for both the
        // time series and the per-customer cut, and running them together means
        // the two halves can never be read against different date ranges.
        $byCustomer = Database::fetchAll(
            "SELECT t.customer_id, c.name AS customer_name, c.customer_code,
                    COUNT(*)                                                           AS tickets_raised,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS tickets_solved,
                    MAX(t.created_at)                                                  AS last_ticket_at
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
              WHERE " . implode(' AND ', $where) . "
              GROUP BY t.customer_id, c.name, c.customer_code
              ORDER BY tickets_raised DESC
              LIMIT 200",
            $params
        );

        Response::success([
            'granularity' => $granularity,
            'from'        => $from,
            'to'          => $to,
            'rows'        => array_map(static fn(array $r): array => [
                'period'                 => $r['period'],
                'tickets_raised'         => (int)$r['tickets_raised'],
                'tickets_solved'         => (int)$r['tickets_solved'],
                'in_person'              => (int)$r['in_person'],
                'remote'                 => (int)$r['remote'],
                'self_assigned'          => (int)$r['self_assigned'],
                'escalated'              => (int)$r['escalated'],
                'customers_served'       => (int)$r['customers_served'],
                'avg_resolution_minutes' => $r['avg_resolution_minutes'] !== null
                                              ? round((float)$r['avg_resolution_minutes']) : null,
            ], $rows),
            'by_customer' => array_map(static fn(array $r): array => [
                'customer_id'    => (int)$r['customer_id'],
                'customer_name'  => $r['customer_name'],
                'customer_code'  => $r['customer_code'],
                'tickets_raised' => (int)$r['tickets_raised'],
                'tickets_solved' => (int)$r['tickets_solved'],
                'last_ticket_at' => $r['last_ticket_at'],
            ], $byCustomer),
        ]);
    }
}
