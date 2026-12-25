<?php
declare(strict_types=1);

/**
 * The first page: four cards, collection by day, and the "Needs attention" list of the plan (section 7).
 * Every part is left out for a login that may not open the page behind it, so no number leaks through here.
 */
class AdminDashboardController
{
    public function index(Request $r): void
    {
        [$from, $to] = Vv::range($r, date('Y-m-d'));
        $service = Vv::service($r);
        $money = Vv::mayAny($r, ['collections', 'recharge_due']);
        $out = ['from' => $from, 'to' => $to, 'service' => $service, 'cards' => [], 'attention' => $this->attention($r, $service)];

        if (Vv::may($r, 'collections')) {
            [$w, $p] = $this->posted($service, $from, $to);
            $c = Database::fetch("SELECT COALESCE(SUM(amount), 0) AS a, COUNT(*) AS n FROM collections c WHERE $w", $p);
            // The same number of days just before, to compare with.
            $days = Vv::days($from, $to) + 1;
            [$w2, $p2] = $this->posted($service, Vv::addDays($from, -$days), Vv::addDays($from, -1));
            $before = Database::fetch("SELECT COALESCE(SUM(amount), 0) AS a FROM collections c WHERE $w2", $p2);
            $out['cards']['collected'] = ['amount' => (float)$c['a'], 'count' => (int)$c['n'], 'before' => (float)$before['a'], 'days' => $days];

            // At least two weeks of days, so one day is not a chart with one bar.
            $chartFrom = min($from, Vv::addDays($to, -13));
            if (Vv::days($chartFrom, $to) > 61) $chartFrom = Vv::addDays($to, -61);
            [$w3, $p3] = $this->posted($service, $chartFrom, $to);
            $by = array_column(Database::fetchAll("SELECT collected_on AS d, SUM(amount) AS a FROM collections c WHERE $w3 GROUP BY collected_on", $p3), 'a', 'd');
            for ($d = $chartFrom; $d <= $to; $d = Vv::addDays($d, 1)) $out['by_day'][] = ['date' => $d, 'amount' => (float)($by[$d] ?? 0), 'chosen' => $d >= $from];
            $out['by_service'] = $this->group("SELECT COALESCE(c.service, 'Other') AS label, SUM(c.amount) AS a, COUNT(*) AS n FROM collections c WHERE $w GROUP BY label ORDER BY a DESC", $p);
            $out['by_method']  = $this->group("SELECT c.method AS label, SUM(c.amount) AS a, COUNT(*) AS n FROM collections c WHERE $w GROUP BY label ORDER BY a DESC", $p);
        }
        if ($money) {
            $w = "rc.tenant_id = ? AND rc.status IN ('unpaid','part')"; $p = [Vv::tenant()];
            if ($service) { $w .= ' AND rc.service = ?'; $p[] = $service; }
            $d = Database::fetch("SELECT COALESCE(SUM(rc.amount - rc.paid_amount), 0) AS a, COUNT(*) AS n, COUNT(DISTINCT rc.customer_id) AS c FROM recharges rc WHERE $w", $p);
            $out['cards']['to_collect'] = ['amount' => (float)$d['a'], 'months' => (int)$d['n'], 'customers' => (int)$d['c']];
        }
        if (Vv::may($r, 'tickets')) {
            $w = 't.tenant_id = ?'; $p = [Vv::tenant()];
            if ($service) { $w .= ' AND t.service = ?'; $p[] = $service; }
            $t = Database::fetch("SELECT COALESCE(SUM(t.status IN " . Tickets::OPEN . "), 0) AS o, COALESCE(SUM(t.status IN " . Tickets::OPEN . " AND t.priority = 'urgent'), 0) AS u, COALESCE(SUM(t.status = 'new'), 0) AS n FROM tickets t WHERE $w", $p);
            $out['cards']['open_tickets'] = ['count' => (int)$t['o'], 'urgent' => (int)$t['u'], 'new' => (int)$t['n']];
            $out['by_staff'] = array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'name' => $x['name'], 'open' => (int)$x['open_n'], 'fixed' => (int)$x['fixed_n']], Database::fetchAll(
                "SELECT e.id, e.name, SUM(t.status IN " . Tickets::OPEN . ") AS open_n, SUM(t.status IN ('fixed','closed') AND DATE(t.resolved_at) BETWEEN ? AND ?) AS fixed_n
                   FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id JOIN employees e ON e.id = m.employee_id
                  WHERE $w GROUP BY e.id, e.name HAVING open_n + fixed_n > 0 ORDER BY open_n DESC, fixed_n DESC, e.name LIMIT 20", [$from, $to, ...$p]));
        }
        if (Vv::may($r, 'customers')) {
            $w = 'k.tenant_id = ? AND k.status IN ' . Connections::REAL; $p = [Vv::tenant()];
            if ($service) { $w .= ' AND k.service = ?'; $p[] = $service; }
            $c = Database::fetch('SELECT COUNT(DISTINCT CASE WHEN ' . Connections::stateSql() . " IN ('active','ending') THEN k.customer_id END) AS a, COUNT(DISTINCT k.customer_id) AS n FROM customer_connections k WHERE $w", $p);
            $out['cards']['active_customers'] = ['count' => (int)$c['a'], 'all' => (int)$c['n']];
        }
        Response::success($out);
    }

    private function posted(?string $service, string $from, string $to): array
    {
        $w = "c.tenant_id = ? AND c.status = 'posted' AND c.collected_on BETWEEN ? AND ?"; $p = [Vv::tenant(), $from, $to];
        if ($service) { $w .= ' AND c.service = ?'; $p[] = $service; }
        return [$w, $p];
    }

    private function group(string $sql, array $p): array
    {
        return array_map(static fn(array $x): array => ['label' => $x['label'], 'amount' => (float)$x['a'], 'count' => (int)$x['n']], Database::fetchAll($sql, $p));
    }

    /** The plan's list, each line with its own page. A line this login may not open is not sent. */
    private function attention(Request $r, ?string $service): array
    {
        $t = Vv::tenant(); $lines = [];
        $svc = static fn(string $col): string => $service ? " AND $col = '" . $service . "'" : '';   // $service is one of four fixed words
        $add = static function (string $key, string $title, int $count, string $detail, string $link, string $tone = 'warn') use (&$lines): void {
            $lines[] = compact('key', 'title', 'count', 'detail', 'link', 'tone');
        };

        if (Vv::may($r, 'tickets')) {
            $x = Database::fetch('SELECT COUNT(*) AS n, COALESCE(SUM(temp_date < CURDATE()), 0) AS late FROM tickets WHERE tenant_id = ? AND temp_fix = 1 AND temp_date <= CURDATE() AND status IN ' . Tickets::OPEN . $svc('service'), [$t]);
            $add('temporary', 'Temporary fixes to finish today', (int)$x['n'], (int)$x['late'] ? "{$x['late']} from an earlier day" : 'Marked to finish properly', '/tickets?status=temporary', (int)$x['late'] ? 'bad' : 'warn');
        }
        if (Vv::may($r, 'recharge_due')) {
            // BSNL customers pay online themselves, so they are not in the call list.
            $x = Database::fetch('SELECT COALESCE(SUM(k.plan_end = CURDATE()), 0) AS d0, COALESCE(SUM(k.plan_end = DATE_ADD(CURDATE(), INTERVAL 1 DAY)), 0) AS d1, COALESCE(SUM(k.plan_end = DATE_ADD(CURDATE(), INTERVAL 3 DAY)), 0) AS d3,
                    COALESCE(SUM(' . Connections::stateSql() . " = 'ending'), 0) AS ending, COALESCE(SUM(" . Connections::stateSql() . " = 'expired'), 0) AS expired
                  FROM customer_connections k WHERE k.tenant_id = ? AND k.status = 'active' AND k.service <> 'BSNL'" . $svc('k.service'), [$t]);
            $add('ending', 'Recharge ending soon', (int)$x['ending'], "Today {$x['d0']} · Tomorrow {$x['d1']} · In 3 days {$x['d3']}", '/due?tab=ending');
            $add('expired', 'Expired and not recharged', (int)$x['expired'], 'Plan ended, not recharged yet', '/due?tab=expired', 'bad');
        }
        if (Vv::may($r, 'inactive_customers')) {
            $n = Database::count("SELECT COUNT(*) AS cnt FROM customer_connections k WHERE k.tenant_id = ? AND k.status = 'active' AND " . Connections::stateSql() . " = 'inactive'
                AND NOT EXISTS (SELECT 1 FROM tickets q WHERE q.connection_id = k.id AND q.kind = 'recovery' AND q.status IN " . Tickets::OPEN . ')' . $svc('k.service'), [$t]);
            $add('inactive', 'No recharge for 3 months', $n, 'Decide on recovery', '/inactive-customers', 'bad');
        }
        if (Vv::may($r, 'recovery')) {
            $n = Database::count("SELECT COUNT(*) AS cnt FROM customer_connections k WHERE k.tenant_id = ? AND k.disconnect_on BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 3 DAY) AND k.status = 'active'" . $svc('k.service'), [$t]);
            $add('disconnect', 'Disconnect in 3 days', $n, 'Collect our items', '/recovery?tab=decide');
        }
        if (Vv::may($r, 'returns')) {
            $x = Database::fetch("SELECT COUNT(*) AS n, COUNT(DISTINCT employee_id) AS people FROM item_returns WHERE tenant_id = ? AND status = 'pending'", [$t]);
            $add('returns', 'Returns pending with staff', (int)$x['n'], (int)$x['people'] === 1 ? 'With 1 person' : "With {$x['people']} people", '/returns');
        }
        if (Vv::may($r, 'stock')) {
            $n = Database::count('SELECT COUNT(*) AS cnt FROM products p WHERE p.tenant_id = ? AND p.is_active = 1 AND ' . Stock::lowSql(), [$t]);
            $add('stock', 'Stock below critical level', $n, 'Order these items', '/inventory/stock?show=low');
        }
        if (Vv::mayAny($r, ['hr_attendance', 'live_map'])) {
            $late = Punches::missing(); $off = Punches::locationOff();
            $add('staff', 'Staff not punched in, or location off', count($late) + count($off), count($late) . ' not punched in · ' . count($off) . ' location off', Vv::may($r, 'hr_attendance') ? '/hr/attendance' : '/live-map');
        }
        if (Vv::may($r, 'daily_upload')) {
            $done = array_column(Database::fetchAll("SELECT DISTINCT service FROM uploads WHERE tenant_id = ? AND status = 'applied' AND DATE(applied_at) = CURDATE()", [$t]), 'service');
            $left = array_values(array_diff($service ? [$service] : Vv::SERVICES, $done));
            $add('upload', "Today's upload not done yet", count($left), $left ? implode(', ', $left) : 'All done', '/daily-upload');
        }
        return $lines;
    }
}
