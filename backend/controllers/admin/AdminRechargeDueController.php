<?php
declare(strict_types=1);

/** Recharge: Due and expired, with the morning call list. BSNL customers pay online themselves, so they are never here. */
class AdminRechargeDueController
{
    private const RESULTS = ['online', 'send', 'next_month', 'not_reachable'];
    /** Tab => which connections. All of them are active connections with a plan date, without BSNL. */
    private const TABS = [
        'today'     => 'k.plan_end = CURDATE()',
        'tomorrow'  => 'k.plan_end = DATE_ADD(CURDATE(), INTERVAL 1 DAY)',
        'yesterday' => 'k.plan_end = DATE_SUB(CURDATE(), INTERVAL 1 DAY)',
        'ending'    => 'k.plan_end BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 3 DAY)',
        'expired'   => 'k.plan_end < CURDATE() AND CURDATE() < DATE_ADD(k.plan_end, INTERVAL 3 MONTH)',
        'unpaid'    => "EXISTS (SELECT 1 FROM recharges u WHERE u.connection_id = k.id AND u.status IN ('unpaid','part'))",
    ];
    /** What is called each morning: ending today, ending tomorrow, ended yesterday. */
    private const CALLS = 'k.plan_end BETWEEN DATE_SUB(CURDATE(), INTERVAL 1 DAY) AND DATE_ADD(CURDATE(), INTERVAL 1 DAY)';

    public function index(Request $r): void
    {
        $last = '(SELECT MAX(x.id) FROM call_logs x WHERE x.connection_id = k.id AND x.plan_end = k.plan_end)';
        $w = "FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id LEFT JOIN call_logs l ON l.id = $last WHERE k.tenant_id = ? AND k.status = 'active' AND k.service <> 'BSNL' AND k.plan_end IS NOT NULL"; $p = [Vv::tenant()];
        Vv::byService($r, 'k.service', $w, $p);
        if ($h = (int)$r->query('hub_id', 0)) { $w .= ' AND k.hub_id = ?'; $p[] = $h; }
        if ($q = trim((string)$r->query('search', ''))) { $x = Vv::like($q); $w .= ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ? OR k.user_ref LIKE ?)'; array_push($p, $x, $x, $x, Vv::like(Connections::ref($q))); }
        $sel = implode(', ', array_map(static fn($k, $c) => "SUM($c) AS `$k`", array_keys(self::TABS), self::TABS)) . ', SUM(' . self::CALLS . ') AS calls, SUM(' . self::CALLS . ' AND l.id IS NULL) AS to_call';
        $counts = array_map('intval', Database::fetch("SELECT $sel $w", $p) ?? []);
        $tab = (string)$r->query('tab', 'calls');
        $w .= ' AND (' . (self::TABS[$tab] ?? self::CALLS) . ')';
        $call = (string)$r->query('call', '');
        if ($call === 'none') $w .= ' AND l.id IS NULL'; elseif (in_array($call, self::RESULTS, true)) { $w .= ' AND l.result = ?'; $p[] = $call; }
        [$rows, $page] = ListQuery::run($r, "k.id, k.customer_id, k.service, k.user_ref, k.plan_name, k.amount, k.plan_end, k.latitude, k.longitude, c.name, c.phone, c.phone2, h.name AS hub_name, l.result, l.reason, l.called_name, l.called_at, l.ticket_id, (SELECT COUNT(*) FROM recharges u WHERE u.connection_id = k.id AND u.status IN ('unpaid','part')) AS months, (SELECT COALESCE(SUM(u.amount - u.paid_amount), 0) FROM recharges u WHERE u.connection_id = k.id AND u.status IN ('unpaid','part')) AS unpaid, " . Connections::stateSql() . ' AS state', $w, $p,
            ['name' => 'c.name', 'plan_end' => 'k.plan_end', 'area' => 'h.name', 'amount' => 'k.amount'], 'plan_end', 'asc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['counts' => $counts]);
    }

    private static function format(array $x): array
    {
        return ['id' => (int)$x['id'], 'customer_id' => (int)$x['customer_id'], 'name' => $x['name'], 'phone' => $x['phone'], 'phone2' => $x['phone2'], 'service' => $x['service'], 'user_ref' => $x['user_ref'], 'plan_name' => $x['plan_name'], 'amount' => (float)$x['amount'], 'plan_end' => $x['plan_end'], 'state' => $x['state'], 'hub_name' => $x['hub_name'], 'has_location' => $x['latitude'] !== null,
            'unpaid_months' => (int)$x['months'], 'unpaid' => (float)$x['unpaid'], 'call' => $x['result'] ? ['result' => $x['result'], 'reason' => $x['reason'], 'by' => $x['called_name'], 'at' => $x['called_at'], 'ticket_id' => $x['ticket_id'] === null ? null : (int)$x['ticket_id']] : null];
    }

    /**
     * What the customer said. "Send someone" makes a Collection ticket with the map. "Next month" gives the month now,
     * unpaid, so that both months show at the next visit.
     */
    public function call(Request $r): void
    {
        $kid = (int)$r->param('id'); $b = $r->body(); $k = Connections::one($kid);
        if ($k['service'] === 'BSNL') Response::error('BSNL customers pay online themselves', 409);
        if ($k['status'] !== 'active') Response::error('This connection is not active', 409);
        $result = Vv::oneOf($b, 'result', 'what the customer said', self::RESULTS);
        $reason = Vv::text($b, 'reason', 'Reason', 255, $result === 'next_month');
        $staff = $result === 'send' ? Tickets::readStaff($b) : []; $due = $result === 'send' ? Vv::date($b, 'due_on', 'Date') : null;
        if ($due && $due < date('Y-m-d')) Vv::fail('due_on', 'The date cannot be before today');
        if ($result === 'next_month' && $k['plan_end'] !== null && $k['plan_end'] > Vv::addDays(date('Y-m-d'), Connections::ENDING_DAYS)) Response::error('The plan runs until ' . Vv::show($k['plan_end']) . '. Nothing is due yet.', 409);
        $ticket = Vv::save(function () use ($r, $kid, $k, $result, $reason, $staff, $due): ?int {
            $ticket = null; $row = Vv::lock('customer_connections', $kid, 'Connection');
            if ($result === 'send') {
                $open = Database::fetch("SELECT id FROM tickets WHERE connection_id = ? AND kind = 'collection' AND tenant_id = ? AND status IN " . Tickets::OPEN . ' LIMIT 1', [$kid, Vv::tenant()]);
                if ($open) { $ticket = (int)$open['id']; if ($staff) Tickets::assign($r, $ticket, $staff); }
                else $ticket = Tickets::create($r, ['kind' => 'collection', 'title' => 'Collect payment', 'connection' => $k, 'staff' => $staff, 'due_on' => $due, 'note' => $reason]);
            }
            Database::insert('call_logs', ['tenant_id' => Vv::tenant(), 'customer_id' => $k['customer_id'], 'connection_id' => $kid, 'plan_end' => $k['plan_end'], 'result' => $result, 'reason' => $reason, 'ticket_id' => $ticket, 'called_by' => Vv::userId($r), 'called_name' => mb_substr(Vv::userName($r), 0, 120)]);
            if ($result === 'next_month') {
                if ((float)$k['amount'] <= 0) Response::error('Save the amount of the plan on the customer first', 409);
                Recharges::give($r, $row, (float)$k['amount'], (int)$k['months'], date('Y-m-d'), ['carried' => 1, 'note' => mb_substr($reason, 0, 255)]);
            }
            $said = ['online' => 'Will pay online', 'send' => 'Asked to send someone', 'next_month' => 'Will pay next month', 'not_reachable' => 'Not reachable'][$result];
            Connections::note($k['customer_id'], $kid, 'call', $said . ($reason !== '' ? ": $reason" : ''), Vv::userName($r));
            return $ticket;
        });
        Response::success(['ticket_id' => $ticket], ['online' => 'Saved', 'send' => 'Collection ticket saved', 'next_month' => 'Saved. The month is added as unpaid.', 'not_reachable' => 'Saved'][$result]);
    }
}
