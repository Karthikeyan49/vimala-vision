<?php
declare(strict_types=1);

/**
 * Paid and unpaid months, and the bill for them.
 *
 * One row of `recharges` is one period the customer was given: from, to, amount, and how much of it is paid. Giving a
 * period moves the plan's end date.
 *
 * Pay later (`carried` = 1): recharged first, paid on `pay_on`. With `pay_next` that day is the end of the plan, so it is
 * asked for with the next recharge. The row stays unpaid and is one row, so it cannot be counted twice. From `pay_on` it
 * is in the reminder list until it is paid or a new day is promised.
 *
 * Paid in advance: the money is here, but nobody can recharge the portal early. `portal_due` is the day a person has to do
 * it, `portal_done_at` says it is done. Until then the row waits in "Recharge today: already paid".
 */
final class Recharges
{
    /** Not paid, or only in part. */
    public const UNPAID = "('unpaid','part')";
    /** What we have to collect. BSNL customers pay BSNL themselves. $x is the alias of `recharges`. */
    public static function toCollectSql(string $x): string { return "($x.status IN " . self::UNPAID . " AND $x.service <> 'BSNL')"; }
    /** A connection with a "Pay later" month whose day has come. $k is the alias of the connection. */
    public static function laterDueSql(string $k = 'k', string $day = '<= CURDATE()'): string { return "EXISTS (SELECT 1 FROM recharges lt WHERE lt.connection_id = $k.id AND lt.carried = 1 AND lt.pay_on $day AND " . self::toCollectSql('lt') . ')'; }
    /** A connection with a paid month that has to be recharged in the portal today, or should have been before. */
    public static function portalDueSql(string $k = 'k', string $day = '<= CURDATE()'): string { return "($k.status = 'active' AND EXISTS (SELECT 1 FROM recharges pd WHERE pd.connection_id = $k.id AND pd.portal_done_at IS NULL AND pd.portal_due $day))"; }

    /**
     * The day a month that is paid already is recharged in the portal: the last day of the plan before it, so that the
     * customer is never cut off. For a plan that has ended it is today.
     */
    public static function portalDay(string $periodStart, ?string $today = null): string { return max(Vv::addDays($periodStart, -1), $today ?? date('Y-m-d')); }

    /** Gives a connection a period and moves its end date. Returns the new row's id. `to_recharge`: paid, but not in the portal yet. */
    public static function give(Request $r, array $k, float $amount, int $months, string $on, array $more = []): int
    {
        $carried = !empty($more['carried']);
        [$start, $end] = isset($more['period_start']) ? [$more['period_start'], $more['period_end']] : Connections::nextPeriod($k['plan_end'], $months, $on, $carried);
        if (Database::fetch('SELECT id FROM recharges WHERE connection_id = ? AND period_start = ?', [(int)$k['id'], $start])) Response::error('The month from ' . Vv::show($start) . ' is saved already. Open the customer again.', 409);
        if (!empty($more['to_recharge'])) $more['portal_due'] = self::portalDay($start);
        unset($more['to_recharge']);
        $id = Database::insert('recharges', ['tenant_id' => Vv::tenant(), 'customer_id' => (int)$k['customer_id'], 'connection_id' => (int)$k['id'], 'service' => $k['service'], 'plan_id' => $k['plan_id'], 'plan_name' => $k['plan_name'], 'months' => $months,
            'period_start' => $start, 'period_end' => $end, 'amount' => $amount, 'before_end' => $k['plan_end'], 'created_by' => Vv::userId($r)] + array_diff_key($more, ['period_start' => 1, 'period_end' => 1]) + ['source' => 'office']);
        if ($k['plan_end'] === null || $end > $k['plan_end']) Database::update('customer_connections', ['plan_start' => $start, 'plan_end' => $end], ['id' => (int)$k['id']]);
        return $id;
    }

    /** What can be collected for a connection now: the unpaid months, and the month after them. */
    public static function open(int $connectionId): array
    {
        $k = Connections::one($connectionId);
        $unpaid = array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'service' => $x['service'], 'user_ref' => $x['user_ref'], 'plan_name' => $x['plan_name'], 'period_start' => $x['period_start'], 'period_end' => $x['period_end'], 'left' => round((float)$x['amount'] - (float)$x['paid_amount'], 2), 'amount' => (float)$x['amount'], 'carried' => (bool)$x['carried'], 'pay_on' => $x['pay_on'], 'pay_next' => (bool)$x['pay_next']],
            Database::fetchAll("SELECT x.*, c.user_ref FROM recharges x JOIN customer_connections c ON c.id = x.connection_id WHERE x.tenant_id = ? AND x.customer_id = ? AND " . self::toCollectSql('x') . ' ORDER BY x.period_start, x.id', [Vv::tenant(), $k['customer_id']]));
        $ahead = array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'period_start' => $x['period_start'], 'period_end' => $x['period_end'], 'portal_due' => $x['portal_due'], 'left' => round((float)$x['amount'] - (float)$x['paid_amount'], 2)], self::ahead($connectionId));
        // The office was asked to recharge now and to be paid later: this month is not asked for before that is done.
        $asked = self::askedTicket($connectionId);
        [$from, $to] = Connections::nextPeriod($k['plan_end'], $k['months']);
        return ['connection' => $k, 'unpaid' => $unpaid, 'next' => ['period_start' => $from, 'period_end' => $to, 'months' => $k['months'], 'amount' => $k['amount'], 'plan_name' => $k['plan_name']],
            // Paid already until later than the next few days: another month is possible, but nobody expects it.
            'next_expected' => $k['state'] !== 'active' && !$asked, 'ahead' => $ahead, 'asked' => $asked ? ['id' => (int)$asked['id'], 'ticket_number' => $asked['ticket_number'], 'pay_on' => $asked['pay_on'], 'amount' => (float)$asked['ask_amount']] : null,
            'due' => round(array_sum(array_column($unpaid, 'left')), 2)];
    }

    /** What a visit collects now: every unpaid month of the customer, and the next one when the plan is ending. The exact total. */
    public static function toCollect(int $connectionId): array
    {
        $o = self::open($connectionId);
        $lines = array_map(static fn(array $u): array => ['recharge_id' => $u['id']] + $u, $o['unpaid']);
        if ($o['next_expected'] && $o['connection']['status'] === 'active' && $o['connection']['service'] !== 'BSNL') $lines[] = ['recharge_id' => null, 'service' => $o['connection']['service'], 'user_ref' => $o['connection']['user_ref'], 'plan_name' => $o['next']['plan_name'], 'period_start' => $o['next']['period_start'], 'period_end' => $o['next']['period_end'], 'left' => $o['next']['amount'], 'amount' => $o['next']['amount'], 'carried' => false, 'pay_on' => null, 'pay_next' => false];
        return ['due' => round(array_sum(array_column($lines, 'left')), 2), 'months' => count($lines), 'lines' => $lines];
    }

    /** What is unpaid on one connection. */
    public static function unpaidOf(int $connectionId): float
    {
        return (float)(Database::fetch('SELECT COALESCE(SUM(x.amount - x.paid_amount), 0) AS v FROM recharges x WHERE x.tenant_id = ? AND x.connection_id = ? AND ' . self::toCollectSql('x'), [Vv::tenant(), $connectionId])['v'] ?? 0);
    }

    /** The months of a connection that are paid but not recharged in the portal yet, the first one first. */
    public static function ahead(int $connectionId): array
    {
        return Database::fetchAll('SELECT * FROM recharges WHERE tenant_id = ? AND connection_id = ? AND portal_due IS NOT NULL AND portal_done_at IS NULL ORDER BY period_start, id', [Vv::tenant(), $connectionId]);
    }

    /** The open ticket "recharge now, pay later" of a connection. There is never more than one. */
    public static function askedTicket(int $connectionId): ?array
    {
        return Database::fetch("SELECT * FROM tickets WHERE tenant_id = ? AND connection_id = ? AND kind = 'recharge' AND status IN " . Tickets::OPEN . ' ORDER BY id LIMIT 1', [Vv::tenant(), $connectionId]) ?: null;
    }

    /**
     * Takes money and makes the bill. $d: connection_id, recharge_ids, next (bool), next_count, next_amount (of one new month), amount, method, reference, on, ticket_id.
     * $staff: the technician who holds the cash until the office receives it, or null when the office took it.
     */
    public static function collect(Request $r, array $d, ?int $staff): int
    {
        return (int)Vv::save(function () use ($r, $d, $staff): int {
            $k = Vv::lock('customer_connections', $d['connection_id'], 'Connection');
            if ($k['service'] === 'BSNL') Response::error('BSNL customers pay online themselves', 409);
            if (!in_array($k['status'], ['active', 'disconnected'], true)) Response::error('This connection is not active yet', 409);
            $rows = [];
            foreach ($d['recharge_ids'] as $id) {
                $x = Vv::lock('recharges', $id, 'Month');
                if ((int)$x['customer_id'] !== (int)$k['customer_id']) Response::error('That month belongs to another customer', 409);
                if ($x['status'] === 'paid') Response::error('The month from ' . Vv::show($x['period_start']) . ' is paid already. Open the customer again.', 409);
                $rows[] = $x;
            }
            $old = round(array_sum(array_map(static fn($x) => $x['amount'] - $x['paid_amount'], $rows)), 2); $count = $d['next'] ? max(1, (int)($d['next_count'] ?? 1)) : 0;
            if ($d['next']) {
                if ($k['status'] !== 'active') Response::error('This connection is disconnected', 409);
                if ($d['next_amount'] <= 0) Vv::fail('next_amount', 'Enter the amount of the new month');
                // A month that nothing is paid for is not given here: that is "Pay later", with a promised day.
                if ($d['amount'] <= $old + 0.001) Vv::fail('amount', 'This pays only the old months. Untick the new month, or raise a Recharge ticket if the customer pays for it later.');
                if ($count > 1 && $d['amount'] + 0.001 < $old + $count * $d['next_amount']) Vv::fail('amount', 'Several new months are paid in full: ' . Vv::inr($old + $count * $d['next_amount']) . '. Or take one new month.');
                for ($i = 0; $i < $count; $i++) {
                    $rows[] = Vv::find('recharges', self::give($r, $k, $d['next_amount'], (int)$k['months'], $d['on'], ['to_recharge' => true]), 'Month');
                    $k = Vv::lock('customer_connections', (int)$k['id'], 'Connection');
                }
            }
            if (!$rows) Vv::fail('recharge_ids', 'Tick at least one month');
            usort($rows, static fn($a, $b) => [$a['period_start'], $a['id']] <=> [$b['period_start'], $b['id']]);
            $total = round(array_sum(array_map(static fn($x) => $x['amount'] - $x['paid_amount'], $rows)), 2);
            if ($d['amount'] > $total + 0.001) Vv::fail('amount', 'Only ' . Vv::inr($total) . ' is due for these months');
            $left = $d['amount']; $lines = [];
            foreach ($rows as $x) {
                $pay = round(min($left, $x['amount'] - $x['paid_amount']), 2);
                if ($pay <= 0) continue;
                $left = round($left - $pay, 2);
                $lines[] = ['recharge_id' => (int)$x['id'], 'kind' => 'recharge', 'description' => $x['service'] . ' ' . $x['plan_name'] . ', ' . Vv::show($x['period_start']) . ' to ' . Vv::show($x['period_end']), 'amount' => $pay];
            }
            $id = self::bill($r, ['customer_id' => (int)$k['customer_id'], 'connection_id' => (int)$k['id'], 'service' => $k['service'], 'method' => $d['method'], 'reference' => $d['reference'], 'collected_on' => $d['on'], 'ticket_id' => $d['ticket_id'] ?? null, 'note' => $d['note'] ?? ''], $lines, $staff);
            // Asked to pay later, and paid before it was recharged: nothing is left to pay later.
            if ($count && $asked = self::askedTicket((int)$k['id'])) Tickets::closeRecharge($r, (int)$asked['id'], 'Paid already, bill ' . Vv::find('collections', $id, 'Bill')['receipt_no'], null);
            return $id;
        });
    }

    /** Writes one bill with its lines, marks the months, and puts the money where it is. */
    public static function bill(Request $r, array $c, array $lines, ?int $staff): int
    {
        $amount = round(array_sum(array_column($lines, 'amount')), 2);
        if ($amount <= 0) Vv::fail('amount', 'Enter the amount');
        $with = $staff !== null && $c['method'] === 'cash';
        [$id, $no] = Mptv::insertWithCode('collections', 'receipt_no', 'BILL', Vv::tenant(), $c + ['tenant_id' => Vv::tenant(), 'amount' => $amount, 'employee_id' => $staff ?? Vv::employeeId($r), 'user_id' => Vv::userId($r), 'with_staff' => $with ? 1 : 0]);
        foreach ($lines as $l) {
            Database::insert('collection_lines', $l + ['tenant_id' => Vv::tenant(), 'collection_id' => $id]);
            if (!empty($l['recharge_id'])) self::paid((int)$l['recharge_id'], (float)$l['amount'], $c['collected_on'], $staff !== null ? 'staff' : 'office');
        }
        $name = (string)(Database::fetch('SELECT name FROM customers WHERE id = ?', [$c['customer_id']])['name'] ?? '');
        Connections::note($c['customer_id'], $c['connection_id'], 'payment', Vv::inr($amount) . ' collected by ' . Money::METHODS[$c['method']] . ", bill $no", Vv::userName($r));
        Vv::audit($r, 'collect', 'collections', $id, null, ['bill' => $no, 'amount' => $amount, 'method' => $c['method']]);
        return $id;
    }

    /** Adds (or takes back) a payment on one month. */
    public static function paid(int $rechargeId, float $amount, ?string $on, string $via): void
    {
        $x = Vv::lock('recharges', $rechargeId, 'Month');
        $paid = max(0, round((float)$x['paid_amount'] + $amount, 2));
        $status = $paid <= 0 ? 'unpaid' : ($paid + 0.001 >= (float)$x['amount'] ? 'paid' : 'part');
        Database::update('recharges', ['paid_amount' => $paid, 'status' => $status, 'paid_on' => $status === 'paid' ? $on : null, 'paid_via' => $paid > 0 ? $via : ''], ['id' => $rechargeId]);
    }

    /**
     * A wrong bill. The months become unpaid again and the money leaves the book today. A month that was paid only by this
     * bill and is not recharged in the portal yet is taken back: the customer has neither paid for it nor got it.
     * @return int how many months were taken back
     */
    public static function cancelBill(Request $r, int $id, string $reason): int
    {
        return (int)Vv::save(function () use ($r, $id, $reason): int {
            $c = Vv::lock('collections', $id, 'Bill');
            if ($c['status'] === 'cancelled') Response::error('This bill is cancelled already', 409);
            if ($c['handover_id']) Response::error('The cash of this bill was handed over already. Cancel that handover first.', 409);
            $lines = Database::fetchAll('SELECT * FROM collection_lines WHERE collection_id = ? AND recharge_id IS NOT NULL', [$id]);
            foreach ($lines as $l) self::paid((int)$l['recharge_id'], -(float)$l['amount'], null, '');
            $back = self::takeBack($r, array_map(static fn($l) => (int)$l['recharge_id'], $lines), "bill {$c['receipt_no']} cancelled");
            Database::update('collections', ['status' => 'cancelled', 'with_staff' => 0, 'cancel_reason' => $reason, 'cancelled_by' => Vv::userId($r), 'cancelled_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            Connections::note((int)$c['customer_id'], $c['connection_id'] ? (int)$c['connection_id'] : null, 'payment', "Bill {$c['receipt_no']} cancelled: $reason", Vv::userName($r));
            Vv::audit($r, 'cancel', 'collections', $id, ['amount' => $c['amount']], ['reason' => $reason]);
            return $back;
        });
    }

    // ── Paid in advance: the recharge in the portal ───────────────────────────

    /** Somebody recharged it in the portal. $end: the new end date the portal shows, when it is another one. */
    public static function portalDone(Request $r, int $id, ?string $end): array
    {
        return Vv::save(function () use ($r, $id, $end): array {
            $x = Vv::find('recharges', $id, 'Month'); $k = Vv::lock('customer_connections', (int)$x['connection_id'], 'Connection'); $x = Vv::lock('recharges', $id, 'Month');
            if ($x['portal_due'] === null) Response::error('This month needs no recharge in the portal', 409);
            if ($x['portal_done_at'] !== null) Response::error('This is marked already, by ' . $x['portal_done_by'], 409);
            if ($k['status'] !== 'active') Response::error('This connection is disconnected', 409);
            $first = self::ahead((int)$k['id'])[0];
            if ((int)$first['id'] !== $id) Response::error('The month from ' . Vv::show($first['period_start']) . ' comes first', 409);
            $last = Vv::addDays($x['period_end'], 60);
            if ($end !== null && ($end < $x['period_start'] || $end > $last)) Vv::fail('period_end', 'The new end date must be from ' . Vv::show($x['period_start']) . ' to ' . Vv::show($last));
            self::recharged((int)$k['id'], 1, $end ?? $x['period_end'], Vv::userName($r));
            Vv::audit($r, 'recharged', 'recharges', $id, ['period_end' => $x['period_end']], ['period_end' => $end ?? $x['period_end']]);
            Connections::note((int)$x['customer_id'], (int)$k['id'], 'recharge', 'Recharged in the portal, paid before: ' . Vv::show($x['period_start']) . ' to ' . Vv::show($end ?? $x['period_end']), Vv::userName($r));
            return Vv::find('recharges', $id, 'Month');
        });
    }

    /** The first $count paid months are in the portal, and the last of them ends on $end there. The months after it follow on. */
    public static function recharged(int $connectionId, int $count, string $end, string $by): void
    {
        $rows = array_slice(self::ahead($connectionId), 0, $count); if (!$rows) return;
        foreach ($rows as $x) Database::update('recharges', ['portal_done_at' => date('Y-m-d H:i:s'), 'portal_done_by' => mb_substr($by, 0, 120)], ['id' => (int)$x['id']]);
        $last = end($rows);
        self::moveEnd($connectionId, $last['period_end'], $end);
        self::layOut($connectionId, Vv::addDays($end, 1), $end);
    }

    /** The running period ends on another day in the portal. What is asked for "with the next month" moves with it. */
    public static function moveEnd(int $connectionId, string $from, string $to): void
    {
        if ($from === $to) return;
        Database::execute('UPDATE recharges SET period_end = ? WHERE tenant_id = ? AND connection_id = ? AND period_end = ? AND period_start <= ?', [$to, Vv::tenant(), $connectionId, $from, $to]);
        Database::execute('UPDATE recharges SET pay_on = ? WHERE tenant_id = ? AND connection_id = ? AND pay_next = 1 AND pay_on = ? AND status IN ' . self::UNPAID, [$to, Vv::tenant(), $connectionId, $from]);
    }

    /** Puts the paid months that are not in the portal yet one after the other from $start on, and the plan's end date behind them. */
    public static function layOut(int $connectionId, string $start, string $before): void
    {
        $rows = []; $end = $before;
        foreach (self::ahead($connectionId) as $x) {
            $rows[(int)$x['id']] = ['period_start' => $start, 'period_end' => Vv::addDays(Vv::addMonths($start, max(1, (int)$x['months'])), -1), 'portal_due' => self::portalDay($start, substr((string)$x['created_at'], 0, 10)), 'before_end' => $end];
            $end = $rows[(int)$x['id']]['period_end']; $start = Vv::addDays($end, 1);
        }
        self::write($rows);
        $last = Database::fetch('SELECT period_start FROM recharges WHERE tenant_id = ? AND connection_id = ? AND period_end = ? ORDER BY period_start DESC LIMIT 1', [Vv::tenant(), $connectionId, $end]);
        Database::execute('UPDATE customer_connections SET plan_end = ?, plan_start = COALESCE(?, CASE WHEN plan_start <= ? THEN plan_start END) WHERE id = ?', [$end, $last['period_start'] ?? null, $end, $connectionId]);
    }

    /** Saves rows by id. The first days are cleared first: two rows of one connection may never start on the same day, not even for a moment. */
    public static function write(array $rows): void
    {
        $n = 0;
        foreach ($rows as $id => $v) if (isset($v['period_start'])) Database::update('recharges', ['period_start' => Vv::addDays('1950-01-01', $n++)], ['id' => $id]);
        foreach ($rows as $id => $v) Database::update('recharges', $v, ['id' => $id]);
    }

    /** Takes back those of these months that nothing is paid for and that are not in the portal. Later paid months move up. */
    private static function takeBack(Request $r, array $ids, string $why): int
    {
        $n = 0; $seen = [];
        foreach (array_unique($ids) as $id) {
            $x = Vv::lock('recharges', $id, 'Month');
            if ($x['portal_due'] === null || $x['portal_done_at'] !== null || (float)$x['paid_amount'] > 0) continue;
            $kid = (int)$x['connection_id'];
            if (!isset($seen[$kid])) { Vv::lock('customer_connections', $kid, 'Connection'); $first = self::ahead($kid)[0]; $seen[$kid] = [$first['period_start'], $first['before_end'] ?? Vv::addDays($first['period_start'], -1)]; }
            Database::execute('UPDATE collection_lines SET recharge_id = NULL WHERE recharge_id = ?', [$id]);
            Database::execute('DELETE FROM recharges WHERE id = ?', [$id]);
            Connections::note((int)$x['customer_id'], $kid, 'recharge', 'Month ' . Vv::show($x['period_start']) . ' to ' . Vv::show($x['period_end']) . " taken back: $why, and it was not recharged yet", Vv::userName($r));
            Vv::audit($r, 'take_back', 'recharges', $id, $x, ['reason' => $why]); $n++;
        }
        foreach ($seen as $kid => [$start, $before]) self::layOut($kid, $start, $before);
        return $n;
    }

    // ── Pay later ─────────────────────────────────────────────────────────────

    /**
     * The office recharged it in the portal because the customer asked, and is paid later. The month is given and stays
     * unpaid. $t: a Recharge ticket. $on: the day it was recharged. $end: the portal's own end date, when it is another one.
     */
    public static function giveLater(Request $r, array $t, string $on, ?string $end, array $more = []): int
    {
        $k = Vv::lock('customer_connections', (int)$t['connection_id'], 'Connection');
        if ($k['service'] === 'BSNL') Response::error('BSNL customers pay online themselves', 409);
        if ($k['status'] !== 'active') Response::error('This connection is not active', 409);
        if ($a = self::ahead((int)$k['id'])) Response::error('The month from ' . Vv::show($a[0]['period_start']) . ' is paid already and not recharged yet. Do that one first.', 409);
        $months = max(1, (int)$t['ask_months']); [$start, $stop] = Connections::nextPeriod($k['plan_end'], $months, $on);
        if ($end !== null) { if ($end < $start || $end > Vv::addDays($stop, 60)) Vv::fail('period_end', 'The new end date must be from ' . Vv::show($start) . ' to ' . Vv::show(Vv::addDays($stop, 60))); $stop = $end; }
        $plan = ['plan_id' => $t['ask_plan_id'], 'plan_name' => $t['ask_plan_name']]; $amount = (float)$t['ask_amount'];
        $id = self::give($r, $plan + $k, $amount, $months, $on, $more + ['period_start' => $start, 'period_end' => $stop, 'carried' => 1, 'pay_on' => $t['pay_on'] ?? $stop, 'pay_next' => $t['pay_on'] === null ? 1 : 0, 'ticket_id' => (int)$t['id'], 'source' => 'ticket', 'portal_done_at' => date('Y-m-d H:i:s'), 'portal_done_by' => mb_substr(Vv::userName($r), 0, 120)]);
        // Another plan was asked for: it is the customer's plan from now on. Another price for the same plan is only for this month.
        if ((int)$t['ask_plan_id'] !== (int)$k['plan_id'] || $t['ask_plan_name'] !== $k['plan_name']) Database::update('customer_connections', $plan + ['amount' => $amount, 'months' => $months], ['id' => (int)$k['id']]);
        Connections::note((int)$k['customer_id'], (int)$k['id'], 'recharge', 'Recharged ' . Vv::show($start) . ' to ' . Vv::show($stop) . ', pay later: ' . Vv::inr($amount) . ($t['pay_on'] ? ' on ' . Vv::show($t['pay_on']) : ' with next month'), Vv::userName($r));
        Connections::syncCustomer((int)$k['customer_id']);
        return $id;
    }

    /** The customer promised another day for everything that is open now. $payOn null: with the next month, at the plan's end. Returns how many months. */
    public static function promise(Request $r, int $connectionId, ?string $payOn, string $planEnd, array $except = []): int
    {
        $n = 0;
        foreach (Database::fetchAll('SELECT x.* FROM recharges x WHERE x.tenant_id = ? AND x.connection_id = ? AND ' . self::toCollectSql('x') . ' ORDER BY x.period_start', [Vv::tenant(), $connectionId]) as $x) {
            if (in_array((int)$x['id'], $except, true)) continue;
            Database::update('recharges', ['carried' => 1, 'pay_on' => $payOn ?? $planEnd, 'pay_next' => $payOn === null ? 1 : 0], ['id' => (int)$x['id']]); $n++;
        }
        return $n;
    }

    /** Takes away a month that was given by mistake: only the last one, and only when nothing was paid for it. */
    public static function remove(Request $r, int $id, string $reason): int
    {
        return (int)Vv::save(function () use ($r, $id, $reason): int {
            $x = Vv::lock('recharges', $id, 'Month');
            if ((float)$x['paid_amount'] > 0) Response::error('Something was paid for this month. Cancel the bill first.', 409);
            $k = Vv::lock('customer_connections', (int)$x['connection_id'], 'Connection');
            if (Database::fetch('SELECT id FROM recharges WHERE connection_id = ? AND period_start > ? LIMIT 1', [(int)$k['id'], $x['period_start']])) Response::error('A later month is saved. Remove that one first.', 409);
            if (Database::fetch('SELECT id FROM collection_lines WHERE recharge_id = ? LIMIT 1', [$id])) Database::execute('UPDATE collection_lines SET recharge_id = NULL WHERE recharge_id = ?', [$id]);
            Database::execute('DELETE FROM recharges WHERE id = ?', [$id]);
            $before = Database::fetch('SELECT period_start, period_end FROM recharges WHERE connection_id = ? ORDER BY period_start DESC LIMIT 1', [(int)$k['id']]);
            if ($k['plan_end'] === $x['period_end']) Database::update('customer_connections', ['plan_start' => $before['period_start'] ?? null, 'plan_end' => $x['before_end'] ?? $before['period_end'] ?? Vv::addDays($x['period_start'], -1)], ['id' => (int)$k['id']]);
            Connections::note((int)$x['customer_id'], (int)$k['id'], 'recharge', 'Month ' . Vv::show($x['period_start']) . ' to ' . Vv::show($x['period_end']) . " removed: $reason", Vv::userName($r));
            Vv::audit($r, 'remove', 'recharges', $id, $x, ['reason' => $reason]);
            return (int)$x['customer_id'];
        });
    }
}
