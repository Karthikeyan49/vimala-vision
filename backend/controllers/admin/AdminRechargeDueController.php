<?php
declare(strict_types=1);

/**
 * Recharge: Due and expired. The call list with the reminders of "Pay later", what is paid already and has to be
 * recharged in the portal, and everybody who owes something. BSNL customers pay online themselves, so they are never here.
 */
class AdminRechargeDueController
{
    private const RESULTS = ['online', 'send', 'later', 'next_month', 'not_reachable'];
    /** The filter "Plan ends". */
    private const ENDS = ['today' => 'k.plan_end = CURDATE()', 'tomorrow' => 'k.plan_end = DATE_ADD(CURDATE(), INTERVAL 1 DAY)', 'yesterday' => 'k.plan_end = DATE_SUB(CURDATE(), INTERVAL 1 DAY)'];
    /** What is called each morning because of the plan: ending today, ending tomorrow, ended yesterday. */
    private const PLAN_CALL = "(k.status = 'active' AND k.plan_end BETWEEN DATE_SUB(CURDATE(), INTERVAL 1 DAY) AND DATE_ADD(CURDATE(), INTERVAL 1 DAY))";
    /** Somebody is on the way already, or the customer has asked for the recharge: no need to call again. */
    private const SENT = "EXISTS (SELECT 1 FROM tickets s WHERE s.connection_id = k.id AND s.kind IN ('collection','recharge') AND s.status IN " . Tickets::OPEN . ')';

    /** Tab => which connections. A customer who left still owes what is unpaid, so those two tabs keep them. */
    private static function tabs(): array
    {
        $on = static fn(string $c): string => "(k.status = 'active' AND $c)";
        return array_map($on, self::ENDS) + [
            'calls'    => '(' . self::PLAN_CALL . ' OR ' . Recharges::laterDueSql() . ')',
            'recharge' => Recharges::portalDueSql(),
            'later'    => Recharges::laterDueSql(),
            'ending'   => $on(Connections::stateSql() . " = 'ending'"),
            'expired'  => $on(Connections::stateSql() . " = 'expired'"),
            'unpaid'   => 'EXISTS (SELECT 1 FROM recharges u WHERE u.connection_id = k.id AND ' . Recharges::toCollectSql('u') . ')',
        ];
    }

    public function index(Request $r): void
    {
        $later = '(SELECT MIN(lp.pay_on) FROM recharges lp WHERE lp.connection_id = k.id AND lp.carried = 1 AND ' . Recharges::toCollectSql('lp') . ')';
        // A call counts for what the customer is called about now: the end of the plan, or before that the day they promised.
        $last = "(SELECT MAX(x.id) FROM call_logs x WHERE x.connection_id = k.id AND x.plan_end = k.plan_end AND DATE(x.called_at) >= CASE WHEN k.plan_end <= DATE_ADD(CURDATE(), INTERVAL " . Connections::ENDING_DAYS . " DAY) THEN DATE_SUB(k.plan_end, INTERVAL " . Connections::ENDING_DAYS . " DAY) ELSE COALESCE($later, x.plan_end) END)";
        $w = "FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id LEFT JOIN call_logs l ON l.id = $last
              LEFT JOIN recharges pr ON pr.id = (SELECT pf.id FROM recharges pf WHERE pf.connection_id = k.id AND pf.portal_due IS NOT NULL AND pf.portal_done_at IS NULL ORDER BY pf.period_start LIMIT 1)
             WHERE k.tenant_id = ? AND k.status IN ('active','disconnected') AND k.service <> 'BSNL' AND k.plan_end IS NOT NULL"; $p = [Vv::tenant()];
        Vv::byService($r, 'k.service', $w, $p);
        if ($h = (int)$r->query('hub_id', 0)) { $w .= ' AND k.hub_id = ?'; $p[] = $h; }
        if ($q = trim((string)$r->query('search', ''))) { $x = Vv::like($q); $w .= ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ? OR k.user_ref LIKE ?)'; array_push($p, $x, $x, $x, Vv::like(Connections::ref($q))); }
        $tabs = self::tabs();
        $sel = implode(', ', array_map(static fn($k, $c) => "SUM($c) AS `$k`", array_keys($tabs), $tabs)) . ", SUM({$tabs['calls']} AND l.id IS NULL AND NOT " . self::SENT . ') AS to_call';
        $counts = array_map('intval', Database::fetch("SELECT $sel $w", $p) ?? []);
        $tab = (string)$r->query('tab', 'calls');
        $w .= ' AND ' . ($tabs[$tab] ?? $tabs['calls']);
        if (isset(self::ENDS[$e = (string)$r->query('ends', '')])) $w .= ' AND ' . self::ENDS[$e];
        $call = (string)$r->query('call', '');
        if ($call === 'none') $w .= ' AND l.id IS NULL'; elseif (in_array($call, self::RESULTS, true)) { $w .= ' AND l.result = ?'; $p[] = $call; }
        $unpaid = 'FROM recharges u WHERE u.connection_id = k.id AND ' . Recharges::toCollectSql('u');
        [$rows, $page] = ListQuery::run($r, "k.id, k.customer_id, k.service, k.user_ref, k.plan_name, k.amount, k.plan_end, k.latitude, k.longitude, c.name, c.phone, c.phone2, h.name AS hub_name, l.result, l.reason, l.called_name, l.called_at, l.ticket_id,
                (SELECT COUNT(*) $unpaid) AS months, (SELECT COALESCE(SUM(u.amount - u.paid_amount), 0) $unpaid) AS unpaid, $later AS later_on, (SELECT COALESCE(SUM(u.amount - u.paid_amount), 0) $unpaid AND u.carried = 1 AND u.pay_on <= CURDATE()) AS later_due,
                (SELECT MAX(s.id) FROM tickets s WHERE s.connection_id = k.id AND s.kind = 'collection' AND s.status IN " . Tickets::OPEN . ") AS sent_id, (SELECT MAX(s.id) FROM tickets s WHERE s.connection_id = k.id AND s.kind = 'recharge' AND s.status IN " . Tickets::OPEN . ") AS asked_id,
                pr.id AS pr_id, pr.period_start AS pr_start, pr.period_end AS pr_end, pr.portal_due, pr.amount - pr.paid_amount AS pr_left, pr.plan_name AS pr_plan, " . Connections::stateSql() . ' AS state', $w, $p,
            // These two lists start with what is longest overdue.
            ['name' => 'c.name', 'plan_end' => $tab === 'recharge' ? 'pr.portal_due' : ($tab === 'later' ? 'later_on' : 'k.plan_end'), 'area' => 'h.name', 'amount' => 'k.amount', 'due' => 'pr.portal_due', 'later' => 'later_on'], 'plan_end', 'asc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['counts' => $counts]);
    }

    private static function format(array $x): array
    {
        $id = static fn($v): ?int => $v === null ? null : (int)$v;
        return ['id' => (int)$x['id'], 'customer_id' => (int)$x['customer_id'], 'name' => $x['name'], 'phone' => $x['phone'], 'phone2' => $x['phone2'], 'service' => $x['service'], 'user_ref' => $x['user_ref'], 'plan_name' => $x['plan_name'], 'amount' => (float)$x['amount'], 'plan_end' => $x['plan_end'], 'state' => $x['state'], 'hub_name' => $x['hub_name'], 'has_location' => $x['latitude'] !== null,
            'unpaid_months' => (int)$x['months'], 'unpaid' => (float)$x['unpaid'], 'later_on' => $x['later_on'], 'later_due' => (float)$x['later_due'], 'collection_ticket' => $id($x['sent_id']), 'recharge_ticket' => $id($x['asked_id']),
            // The paid month that is recharged in the portal next. `left`: a part of it is still to be collected.
            'paid' => $x['pr_id'] === null ? null : ['id' => (int)$x['pr_id'], 'plan_name' => $x['pr_plan'], 'period_start' => $x['pr_start'], 'period_end' => $x['pr_end'], 'due' => $x['portal_due'], 'left' => (float)$x['pr_left']],
            'call' => $x['result'] ? ['result' => $x['result'], 'reason' => $x['reason'], 'by' => $x['called_name'], 'at' => $x['called_at'], 'ticket_id' => $id($x['ticket_id'])] : null];
    }

    /**
     * What the customer said. "Send someone" makes a Collection ticket with the map. "Will pay next month" and "Will pay on
     * a day" follow one rule: when the plan is ending, a Recharge ticket is made, and the month is given, unpaid, as soon as it
     * is recharged in the portal (`recharged`: false means that is still to be done). Older unpaid months get the new day too.
     */
    public function call(Request $r): void
    {
        $kid = (int)$r->param('id'); $b = $r->body(); $k = Connections::one($kid); $today = date('Y-m-d');
        if ($k['service'] === 'BSNL') Response::error('BSNL customers pay online themselves', 409);
        $owes = Recharges::unpaidOf($kid) > 0;
        if ($k['status'] !== 'active' && !($k['status'] === 'disconnected' && $owes)) Response::error('This connection is not active', 409);
        $result = Vv::oneOf($b, 'result', 'what the customer said', self::RESULTS); $later = in_array($result, ['next_month', 'later'], true);
        $reason = Vv::text($b, 'reason', 'Reason', 255, $result === 'next_month');
        $staff = $result === 'send' ? Tickets::readStaff($b) : []; $due = $result === 'send' ? Vv::date($b, 'due_on', 'Date') : null;
        if ($due && $due < $today) Vv::fail('due_on', 'The date cannot be before today');
        $ending = $k['status'] === 'active' && ($k['plan_end'] === null || $k['plan_end'] <= Vv::addDays($today, Connections::ENDING_DAYS));
        if ($later && !$ending && !$owes) Response::error('The plan runs until ' . Vv::show($k['plan_end']) . '. Nothing is due yet.', 409);
        if ($later && $ending && (float)$k['amount'] <= 0) Response::error('Save the amount of the plan on the customer first', 409);
        $ask = $later && $ending ? Tickets::readRecharge(['pay_when' => $result === 'later' ? 'date' : 'next', 'pay_on' => $b['pay_on'] ?? '', 'ask_amount' => (string)$k['amount'], 'asked_by' => $k['customer_name']], $k) : null;
        $payOn = $ask ? $ask['pay_on'] : ($result === 'later' ? Vv::date($b, 'pay_on', 'The day they pay', true) : null);
        if ($payOn !== null && $payOn < $today) Vv::fail('pay_on', 'The day they pay cannot be before today');
        $now = !array_key_exists('recharged', $b) || Vv::flag($b, 'recharged');
        $ticket = Vv::save(function () use ($r, $kid, $k, $result, $reason, $staff, $due, $ask, $payOn, $later, $now, $today): ?int {
            $ticket = null; Vv::lock('customer_connections', $kid, 'Connection');
            if ($result === 'send') {
                $open = Database::fetch("SELECT id FROM tickets WHERE connection_id = ? AND kind = 'collection' AND tenant_id = ? AND status IN " . Tickets::OPEN . ' LIMIT 1', [$kid, Vv::tenant()]);
                if ($open) { $ticket = (int)$open['id']; if ($staff) Tickets::assign($r, $ticket, $staff); }
                else $ticket = Tickets::create($r, ['kind' => 'collection', 'title' => 'Collect payment', 'connection' => $k, 'staff' => $staff, 'due_on' => $due, 'note' => $reason]);
            }
            if ($ask) { Tickets::assertNoRecharge($kid); $ticket = Tickets::create($r, ['kind' => 'recharge', 'title' => 'Recharge now, pay later', 'connection' => $k, 'due_on' => $today, 'note' => $reason, 'more' => $ask]); }
            Database::insert('call_logs', ['tenant_id' => Vv::tenant(), 'customer_id' => $k['customer_id'], 'connection_id' => $kid, 'plan_end' => $k['plan_end'], 'result' => $result, 'reason' => $reason, 'ticket_id' => $ticket, 'called_by' => Vv::userId($r), 'called_name' => mb_substr(Vv::userName($r), 0, 120)]);
            $new = $ask && $now ? Tickets::finishRecharge($r, $ticket, $today, null) : null;
            if ($later) {
                // "With next month": when the plan ends that runs then.
                $end = $ask && !$new ? Connections::nextPeriod($k['plan_end'], $ask['ask_months'], $today)[1] : (string)Vv::find('customer_connections', $kid, 'Connection')['plan_end'];
                Recharges::promise($r, $kid, $payOn, $end, $new ? [$new] : []);
            }
            $said = ['online' => 'Will pay online', 'send' => 'Asked to send someone', 'later' => 'Will pay on ' . Vv::show($payOn), 'next_month' => 'Will pay next month', 'not_reachable' => 'Not reachable'][$result];
            Connections::note($k['customer_id'], $kid, 'call', $said . ($reason !== '' ? ": $reason" : ''), Vv::userName($r));
            return $ticket;
        });
        Response::success(['ticket_id' => $ticket], $result === 'send' ? 'Collection ticket saved' : (!$ask ? 'Saved' : ($now ? 'Saved. The month is added as unpaid.' : 'Recharge ticket saved. Mark it when it is recharged in the portal.')));
    }

    /** A month that was paid before is recharged in the portal now. */
    public function recharged(Request $r): void
    {
        $k = Connections::one((int)$r->param('id')); $b = $r->body(); $id = Vv::id($b, 'recharge_id', 'the month', true);
        if ((int)Vv::find('recharges', $id, 'Month')['connection_id'] !== $k['id']) Response::error('Month not found', 404);
        $x = Recharges::portalDone($r, $id, Vv::date($b, 'period_end', 'New end date'));
        Response::success(['period_start' => $x['period_start'], 'period_end' => $x['period_end']], 'Marked as recharged. The plan runs until ' . Vv::show($x['period_end']) . '.');
    }
}
