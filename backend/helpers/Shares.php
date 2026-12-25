<?php
declare(strict_types=1);

/**
 * The client keeps a part of each recharge and owes the rest to the provider. The part is set for each service with
 * the day it starts, so a change leaves the days before it alone. Nothing is assumed: without a share there is no split.
 *
 * Two ways a recharge is paid:
 *   collected  the customer paid us. We owe the provider their part.
 *   online     the customer paid the provider (all of BSNL). The provider owes us our part. None of it is our cash.
 */
final class Shares
{
    /**
     * Bill lines that are our own work or goods: no provider has a part in them. Any other line is a recharge, also the
     * advance of a new connection, until the first month is taken out of it and the rest becomes `installation`.
     */
    public const OWN_LINES = "('installation','item','work','charge')";

    /** The share in force on a day, as SQL. Null when none is set. */
    private static function percentSql(string $service, string $day): string
    {
        return "(SELECT h.percent FROM provider_shares h WHERE h.tenant_id = ? AND h.status = 'posted' AND h.service = $service AND h.from_date <= $day ORDER BY h.from_date DESC, h.id DESC LIMIT 1)";
    }

    /**
     * One row for every line of a bill and for every online recharge: way, id, service, on_date, amount, own (1: not a
     * recharge), percent. By line, because one bill can hold the months of two services. The days are asked for inside,
     * where the indexes help. @return array{0:string,1:array} the SELECT and its parameters
     */
    private static function rows(?string $from, ?string $to): array
    {
        $t = Vv::tenant(); $one = [$t, $t, $from ?? '1950-01-01', $to ?? '2099-12-31'];
        $bill = "COALESCE(NULLIF(b.service, ''), k.service, '')"; $line = "COALESCE(g.service, NULLIF(b.service, ''), k.service, '')"; $lines = '(SELECT COALESCE(SUM(l.amount), 0) FROM collection_lines l WHERE l.collection_id = b.id)'; $paid = ' AND b.collected_on BETWEEN ? AND ?';
        return ["SELECT 'collected' AS way, b.id, $line AS service, b.collected_on AS on_date, l.amount, CASE WHEN l.kind IN " . self::OWN_LINES . " THEN 1 ELSE 0 END AS own, " . self::percentSql($line, 'b.collected_on') . " AS percent
                  FROM collections b JOIN collection_lines l ON l.collection_id = b.id LEFT JOIN recharges g ON g.id = l.recharge_id LEFT JOIN customer_connections k ON k.id = b.connection_id WHERE b.tenant_id = ? AND b.status = 'posted'$paid
                UNION ALL
                SELECT 'collected', b.id, $bill, b.collected_on, b.amount - $lines, 0, " . self::percentSql($bill, 'b.collected_on') . "
                  FROM collections b LEFT JOIN customer_connections k ON k.id = b.connection_id WHERE b.tenant_id = ? AND b.status = 'posted'$paid AND b.amount > $lines
                UNION ALL
                SELECT 'online', g.id, g.service, g.paid_on, g.paid_amount - COALESCE((SELECT STRAIGHT_JOIN SUM(l.amount) FROM collection_lines l JOIN collections b ON b.id = l.collection_id WHERE l.tenant_id = g.tenant_id AND l.recharge_id = g.id AND b.status = 'posted'), 0),
                       0, " . self::percentSql('g.service', 'g.paid_on') . "
                  FROM recharges g WHERE g.tenant_id = ? AND g.paid_via = 'online' AND g.paid_on BETWEEN ? AND ?", [...$one, ...$one, ...$one]];
    }

    /** Our part of one line, to the paisa. The provider gets what is left, so the two always add up to it. */
    public static function ours(float $amount, float $percent): float { return round($amount * $percent / 100, 2); }

    /**
     * Totals of each service from $from to $to (either may be null).
     * @return array<string,array{collected:float,collected_ours:float,collected_unset:float,bills:int,online:float,online_ours:float,online_unset:float,online_count:int,own:float}>
     */
    public static function totals(?string $from, ?string $to): array
    {
        [$rows, $p] = self::rows($from, $to); $out = [];
        foreach (Database::fetchAll("SELECT x.service, x.way, COUNT(DISTINCT x.id) AS n, SUM(x.amount) AS amount, SUM(CASE WHEN x.own = 1 THEN x.amount ELSE 0 END) AS own, SUM(CASE WHEN x.own = 0 AND x.percent IS NULL THEN x.amount ELSE 0 END) AS unset_amount,
                    SUM(CASE WHEN x.own = 1 OR x.percent IS NULL THEN 0 ELSE ROUND(x.amount * x.percent / 100, 2) END) AS ours
               FROM ($rows) x WHERE x.amount > 0 GROUP BY x.service, x.way", $p) as $r) {
            $s = $r['service'];
            $out[$s] ??= ['collected' => 0.0, 'collected_ours' => 0.0, 'collected_unset' => 0.0, 'bills' => 0, 'online' => 0.0, 'online_ours' => 0.0, 'online_unset' => 0.0, 'online_count' => 0, 'own' => 0.0];
            if ($r['way'] === 'collected') {
                $out[$s]['collected'] = round((float)$r['amount'] - (float)$r['own'], 2); $out[$s]['own'] = (float)$r['own'];
                $out[$s]['collected_ours'] = (float)$r['ours']; $out[$s]['collected_unset'] = (float)$r['unset_amount']; $out[$s]['bills'] = (int)$r['n'];
            } else {
                $out[$s]['online'] = (float)$r['amount']; $out[$s]['online_ours'] = (float)$r['ours']; $out[$s]['online_unset'] = (float)$r['unset_amount']; $out[$s]['online_count'] = (int)$r['n'];
            }
        }
        return $out;
    }

    /**
     * Bills of a period with their split, for the GST register: collection id => one part for each service.
     * `ours` is null while the share of one of its lines is not set.
     * @return array<int,array<string,array{recharge:float,own:float,ours:?float}>>
     */
    public static function bills(string $from, string $to): array
    {
        [$rows, $p] = self::rows($from, $to); $out = [];
        foreach (Database::fetchAll("SELECT x.id, x.service, x.amount, x.own, x.percent FROM ($rows) x WHERE x.way = 'collected' AND x.amount > 0", $p) as $r) {
            $part = &$out[(int)$r['id']][$r['service']]; $part ??= ['recharge' => 0.0, 'own' => 0.0, 'ours' => 0.0]; $a = (float)$r['amount'];
            if ((int)$r['own'] === 1) $part['own'] = round($part['own'] + $a, 2);
            else { $part['recharge'] = round($part['recharge'] + $a, 2); $part['ours'] = $r['percent'] === null || $part['ours'] === null ? null : round($part['ours'] + self::ours($a, (float)$r['percent']), 2); }
            unset($part);
        }
        return $out;
    }

    /** Services that took recharge money in this period and have no share for it. '' is a bill with no service on it. */
    public static function missing(array $totals): array
    {
        return array_values(array_map('strval', array_keys(array_filter($totals, static fn(array $t): bool => $t['collected_unset'] > 0 || $t['online_unset'] > 0))));
    }

    /** Services with customers and no share at all today, so they can be set before the first bill. */
    public static function notSet(?string $day = null): array
    {
        $have = array_column(Database::fetchAll("SELECT DISTINCT service FROM provider_shares WHERE tenant_id = ? AND status = 'posted' AND from_date <= ?", [Vv::tenant(), $day ?? date('Y-m-d')]), 'service');
        return array_values(array_diff(Vv::SERVICES, $have));
    }

    public static function current(string $service, string $day): ?array
    {
        return Database::fetch("SELECT * FROM provider_shares WHERE tenant_id = ? AND service = ? AND status = 'posted' AND from_date <= ? ORDER BY from_date DESC, id DESC LIMIT 1", [Vv::tenant(), $service, $day]);
    }

    /** Paid to and received from each provider: [service => ['out' => , 'in' => ]]. */
    public static function payments(?string $from, ?string $to): array
    {
        $w = "tenant_id = ? AND status = 'posted'"; $p = [Vv::tenant()];
        if ($from) { $w .= ' AND paid_on >= ?'; $p[] = $from; }
        if ($to)   { $w .= ' AND paid_on <= ?'; $p[] = $to; }
        $out = [];
        foreach (Database::fetchAll("SELECT service, direction, SUM(amount) AS a FROM provider_payments WHERE $w GROUP BY service, direction", $p) as $r) $out[$r['service']][$r['direction']] = (float)$r['a'];
        return $out;
    }

    /**
     * What is still to be paid to a provider at the end of a day: their part of what we collected, less our part of
     * what they were paid online, less what we paid them, plus what they paid us. Minus: they owe us. Null: a share is missing.
     * @return array<string,?float>
     */
    public static function owed(string $to): array
    {
        $totals = self::totals(null, $to); $paid = self::payments(null, $to); $out = [];
        foreach (Vv::SERVICES as $s) {
            $t = $totals[$s] ?? null; $p = $paid[$s] ?? [];
            $out[$s] = $t !== null && ($t['collected_unset'] > 0 || $t['online_unset'] > 0) ? null
                : round(($t['collected'] ?? 0) - ($t['collected_ours'] ?? 0) - ($t['online_ours'] ?? 0) - ($p['out'] ?? 0) + ($p['in'] ?? 0), 2);
        }
        return $out;
    }
}
