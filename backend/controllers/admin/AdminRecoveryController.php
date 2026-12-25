<?php
declare(strict_types=1);

/** Tickets: Recovery. Whose items should come back, who is collecting them, and what the store still waits for. */
class AdminRecoveryController
{
    private const TICKETS = 'FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN customer_connections k ON k.id = t.connection_id LEFT JOIN hubs h ON h.id = t.hub_id';
    /** Inactive for 3 months, or leaving in the next 3 days, or gone already with our ONT still there. */
    private const DECIDE = "((k.status = 'active' AND k.plan_end IS NOT NULL AND CURDATE() >= DATE_ADD(k.plan_end, INTERVAL 3 MONTH)) OR (k.status = 'active' AND k.disconnect_on IS NOT NULL AND k.disconnect_on <= DATE_ADD(CURDATE(), INTERVAL 3 DAY)) OR (k.status = 'disconnected' AND EXISTS (SELECT 1 FROM machines m WHERE m.connection_id = k.id AND m.status = 'active')))
        AND NOT EXISTS (SELECT 1 FROM tickets o WHERE o.connection_id = k.id AND o.kind = 'recovery' AND (o.status IN ('new','assigned','accepted','fixed') OR (o.status = 'closed' AND k.status = 'disconnected')))";

    public function index(Request $r): void
    {
        $tab = (string)$r->query('tab', 'decide'); $counts = $this->counts($r);
        if ($tab === 'decide') {
            [$w, $p] = $this->decide($r);
            [$rows, $page] = ListQuery::run($r, "k.id, k.customer_id, k.service, k.user_ref, k.plan_end, k.make, k.mac, k.disconnect_on, k.status, c.name, c.phone, h.name AS hub_name, " . Connections::stateSql() . ' AS state', $w, $p, ['name' => 'c.name', 'plan_end' => 'k.plan_end', 'area' => 'h.name'], 'plan_end', 'asc');
            Response::paginated(array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'customer_id' => (int)$x['customer_id']] + $x, $rows), $page, 200, ['counts' => $counts]);
        }
        $w = self::TICKETS . " WHERE t.tenant_id = ? AND t.kind = 'recovery' AND t.status " . ($tab === 'store' ? "= 'fixed'" : ($tab === 'done' ? "IN ('closed','cancelled')" : 'IN ' . Tickets::OPEN)); $p = [Vv::tenant()];
        $this->filter($r, $w, $p, 't.hub_id', 't.service');
        [$rows, $page] = ListQuery::run($r, "t.id, (SELECT COUNT(*) FROM recovery_items i WHERE i.ticket_id = t.id) AS items, (SELECT COUNT(*) FROM recovery_items i WHERE i.ticket_id = t.id AND i.recovered = 1) AS collected, (SELECT COUNT(*) FROM item_returns x WHERE x.ticket_id = t.id AND x.status = 'pending') AS waiting", $w, $p, ['number' => 't.id', 'name' => 'c.name', 'area' => 'h.name'], 'number', 'desc');
        Response::paginated(array_map(static fn(array $x): array => Tickets::row((int)$x['id']) + ['items' => (int)$x['items'], 'collected' => (int)$x['collected'], 'waiting' => (int)$x['waiting']], $rows), $page, 200, ['counts' => $counts]);
    }

    private function filter(Request $r, string &$w, array &$p, string $hub, string $service): void
    {
        Vv::byService($r, $service, $w, $p);
        if ($h = (int)$r->query('hub_id', 0)) { $w .= " AND $hub = ?"; $p[] = $h; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (c.name LIKE ? OR c.phone LIKE ? OR k.user_ref LIKE ? OR k.mac LIKE ?)'; array_push($p, $l, $l, Vv::like(Connections::ref($q)), $l); }
    }

    /** @return array{0:string,1:array} */
    private function decide(Request $r): array
    {
        $w = "FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id WHERE k.tenant_id = ? AND " . self::DECIDE; $p = [Vv::tenant()];
        $this->filter($r, $w, $p, 'k.hub_id', 'k.service');
        return [$w, $p];
    }

    private function counts(Request $r): array
    {
        [$w, $p] = $this->decide($r); $t = self::TICKETS . " WHERE t.tenant_id = ? AND t.kind = 'recovery'"; $tp = [Vv::tenant()]; $this->filter($r, $t, $tp, 't.hub_id', 't.service');
        $n = Vv::counts(Database::fetchAll("SELECT t.status AS k, COUNT(*) AS n $t GROUP BY t.status", $tp));
        return ['decide' => Database::count("SELECT COUNT(*) AS cnt $w", $p), 'open' => ($n['new'] ?? 0) + ($n['assigned'] ?? 0) + ($n['accepted'] ?? 0), 'store' => $n['fixed'] ?? 0, 'done' => ($n['closed'] ?? 0) + ($n['cancelled'] ?? 0)];
    }

    /** Recovery tickets for the ticked customers, all to the same staff. */
    public function store(Request $r): void
    {
        $b = $r->body(); $ids = array_values(array_unique(array_filter(array_map('intval', (array)($b['connection_ids'] ?? []))))); if (!$ids) Vv::fail('connection_ids', 'Choose the customers');
        if (count($ids) > 100) Vv::fail('connection_ids', 'At most 100 at a time');
        $staff = Tickets::readStaff($b); $due = Vv::date($b, 'due_on', 'Date'); if ($due && $due < date('Y-m-d')) Vv::fail('due_on', 'The date cannot be before today');
        $n = Vv::save(function () use ($r, $ids, $staff, $due, $b): int {
            $n = 0;
            foreach ($ids as $id) {
                $k = Connections::one($id);
                if (Database::fetch("SELECT id FROM tickets WHERE connection_id = ? AND kind = 'recovery' AND tenant_id = ? AND status IN ('new','assigned','accepted','fixed') LIMIT 1", [$id, Vv::tenant()])) continue;
                Tickets::create($r, ['kind' => 'recovery', 'title' => 'Collect our items', 'connection' => $k, 'staff' => $staff, 'due_on' => $due, 'note' => Vv::text($b, 'note', 'Note', 1000)]); $n++;
            }
            return $n;
        });
        Response::success(['tickets' => $n], $n === 1 ? 'Recovery ticket saved' : "$n recovery tickets saved", 201);
    }
}
