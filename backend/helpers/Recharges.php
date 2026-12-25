<?php
declare(strict_types=1);

/**
 * Paid and unpaid months, and the bill for them.
 *
 * One row of `recharges` is one period the customer was given: from, to, amount, and how much of it is paid. Giving a
 * period moves the plan's end date. "Will pay next month" gives the period unpaid, so both months show at the next visit.
 */
final class Recharges
{
    /** Gives a connection a period and moves its end date. Returns the new row's id. */
    public static function give(Request $r, array $k, float $amount, int $months, string $on, array $more = []): int
    {
        $carried = !empty($more['carried']);
        [$start, $end] = isset($more['period_start']) ? [$more['period_start'], $more['period_end']] : Connections::nextPeriod($k['plan_end'], $months, $on, $carried);
        if (Database::fetch('SELECT id FROM recharges WHERE connection_id = ? AND period_start = ?', [(int)$k['id'], $start])) Response::error('The month from ' . Vv::show($start) . ' is saved already. Open the customer again.', 409);
        $id = Database::insert('recharges', ['tenant_id' => Vv::tenant(), 'customer_id' => (int)$k['customer_id'], 'connection_id' => (int)$k['id'], 'service' => $k['service'], 'plan_id' => $k['plan_id'], 'plan_name' => $k['plan_name'], 'months' => $months,
            'period_start' => $start, 'period_end' => $end, 'amount' => $amount, 'created_by' => Vv::userId($r)] + array_diff_key($more, ['period_start' => 1, 'period_end' => 1]) + ['source' => 'office']);
        if ($k['plan_end'] === null || $end > $k['plan_end']) Database::update('customer_connections', ['plan_start' => $start, 'plan_end' => $end], ['id' => (int)$k['id']]);
        return $id;
    }

    /** What can be collected for a connection now: the unpaid months, and the month after them. */
    public static function open(int $connectionId): array
    {
        $k = Connections::one($connectionId);
        $unpaid = array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'service' => $x['service'], 'user_ref' => $x['user_ref'], 'plan_name' => $x['plan_name'], 'period_start' => $x['period_start'], 'period_end' => $x['period_end'], 'left' => round((float)$x['amount'] - (float)$x['paid_amount'], 2), 'amount' => (float)$x['amount'], 'carried' => (bool)$x['carried']],
            Database::fetchAll("SELECT x.*, c.user_ref FROM recharges x JOIN customer_connections c ON c.id = x.connection_id WHERE x.tenant_id = ? AND x.customer_id = ? AND x.status IN ('unpaid','part') ORDER BY x.period_start, x.id", [Vv::tenant(), $k['customer_id']]));
        [$from, $to] = Connections::nextPeriod($k['plan_end'], $k['months']);
        return ['connection' => $k, 'unpaid' => $unpaid, 'next' => ['period_start' => $from, 'period_end' => $to, 'months' => $k['months'], 'amount' => $k['amount'], 'plan_name' => $k['plan_name']],
            // Paid already until later than the next few days: another month is possible, but nobody expects it.
            'next_expected' => $k['state'] !== 'active', 'due' => round(array_sum(array_column($unpaid, 'left')), 2)];
    }

    /**
     * Takes money and makes the bill. $d: connection_id, recharge_ids, next (bool), next_amount, amount, method, reference, on, ticket_id.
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
            if ($d['next']) {
                if ($k['status'] !== 'active') Response::error('This connection is disconnected', 409);
                if ($d['next_amount'] <= 0) Vv::fail('next_amount', 'Enter the amount of the new month');
                $rows[] = Vv::find('recharges', self::give($r, $k, $d['next_amount'], (int)$k['months'], $d['on']), 'Month');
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
            return self::bill($r, ['customer_id' => (int)$k['customer_id'], 'connection_id' => (int)$k['id'], 'service' => $k['service'], 'method' => $d['method'], 'reference' => $d['reference'], 'collected_on' => $d['on'], 'ticket_id' => $d['ticket_id'] ?? null, 'note' => $d['note'] ?? ''], $lines, $staff);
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
        if (!$with) Money::post($r, Money::accountFor($c['method']), $c['collected_on'], 'in', $amount, 'collection', $id, $no, $name, Money::METHODS[$c['method']]);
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

    /** A wrong bill. The months become unpaid again and the money leaves the book today. */
    public static function cancelBill(Request $r, int $id, string $reason): void
    {
        Vv::save(function () use ($r, $id, $reason): void {
            $c = Vv::lock('collections', $id, 'Bill');
            if ($c['status'] === 'cancelled') Response::error('This bill is cancelled already', 409);
            if ($c['handover_id']) Response::error('The cash of this bill was handed over already. Cancel that handover first.', 409);
            foreach (Database::fetchAll('SELECT * FROM collection_lines WHERE collection_id = ?', [$id]) as $l) if ($l['recharge_id']) self::paid((int)$l['recharge_id'], -(float)$l['amount'], null, '');
            Database::update('collections', ['status' => 'cancelled', 'with_staff' => 0, 'cancel_reason' => $reason, 'cancelled_by' => Vv::userId($r), 'cancelled_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            Money::reverse($r, 'collection', $id, $reason);
            Connections::note((int)$c['customer_id'], $c['connection_id'] ? (int)$c['connection_id'] : null, 'payment', "Bill {$c['receipt_no']} cancelled: $reason", Vv::userName($r));
            Vv::audit($r, 'cancel', 'collections', $id, ['amount' => $c['amount']], ['reason' => $reason]);
        });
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
            if ($k['plan_end'] === $x['period_end']) Database::update('customer_connections', ['plan_start' => $before['period_start'] ?? null, 'plan_end' => $before['period_end'] ?? Vv::addDays($x['period_start'], -1)], ['id' => (int)$k['id']]);
            Connections::note((int)$x['customer_id'], (int)$k['id'], 'recharge', 'Month ' . Vv::show($x['period_start']) . ' to ' . Vv::show($x['period_end']) . " removed: $reason", Vv::userName($r));
            Vv::audit($r, 'remove', 'recharges', $id, $x, ['reason' => $reason]);
            return (int)$x['customer_id'];
        });
    }
}
