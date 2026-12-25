<?php
declare(strict_types=1);

/** Plans: the name, service, price and length that a recharge uses. */
class AdminPlanController
{
    public function index(Request $r): void
    {
        $where = 'p.tenant_id = ?'; $params = [Vv::tenant()];
        if ($s = Vv::service($r)) { $where .= " AND p.service IN (?, '')"; $params[] = $s; }
        $status = (string)$r->query('status', 'active');
        if ($status === 'active' || $status === 'inactive') { $where .= ' AND p.is_active = ?'; $params[] = $status === 'active' ? 1 : 0; }
        if ($q = trim((string)$r->query('search', ''))) { $where .= ' AND p.name LIKE ?'; $params[] = Vv::like($q); }
        [$rows, $page] = ListQuery::run(
            $r,
            'p.*, (SELECT COUNT(*) FROM customer_connections k WHERE k.plan_id = p.id AND k.status IN ' . Connections::REAL . ') AS customers',
            "FROM mptv_recharge_plans p WHERE $where", $params,
            ['name' => 'p.name', 'service' => 'p.service', 'amount' => 'p.amount', 'months' => 'p.months'], 'service'
        );
        Response::paginated(array_map([$this, 'format'], $rows), $page);
    }

    public function show(Request $r): void { Response::success($this->format(Vv::find('mptv_recharge_plans', (int)$r->param('id'), 'Plan'))); }

    private function read(array $b, int $id = 0): array
    {
        $row = [
            'service' => Vv::oneOf($b, 'service', 'the service', Vv::SERVICES), 'name' => Vv::text($b, 'name', 'Name', 120, true),
            'amount' => Vv::money($b, 'amount', 'Price', true), 'months' => (int)Vv::number($b, 'months', 'Months', 1, 36), 'is_active' => ($b['is_active'] ?? true) ? 1 : 0,
        ];
        if (Database::fetch('SELECT id FROM mptv_recharge_plans WHERE tenant_id = ? AND service = ? AND name = ? AND id <> ? LIMIT 1', [Vv::tenant(), $row['service'], $row['name'], $id])) {
            Vv::fail('name', "{$row['service']} already has a plan with this name");
        }
        return $row;
    }

    public function store(Request $r): void
    {
        $id = Database::insert('mptv_recharge_plans', $this->read($r->body()) + ['tenant_id' => Vv::tenant(), 'created_by' => Vv::userId($r)]);
        Response::success($this->format(Vv::find('mptv_recharge_plans', $id, 'Plan')), 'Plan saved', 201);
    }

    /** A new price is for the next recharge. What customers already owe or paid does not change. */
    public function update(Request $r): void
    {
        $id = (int)$r->param('id');
        $old = Vv::find('mptv_recharge_plans', $id, 'Plan'); $new = $this->read($r->body(), $id);
        Vv::save(function () use ($r, $id, $old, $new): void {
            Database::update('mptv_recharge_plans', $new, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Database::execute('UPDATE customer_connections SET plan_name = ?, amount = CASE WHEN amount = ? THEN ? ELSE amount END WHERE plan_id = ? AND tenant_id = ?', [$new['name'], $old['amount'], $new['amount'], $id, Vv::tenant()]);
            Vv::audit($r, 'plan_edit', 'mptv_recharge_plans', $id, ['amount' => $old['amount'], 'name' => $old['name']], $new);
        });
        Response::success($this->format(Vv::find('mptv_recharge_plans', $id, 'Plan')), 'Plan saved');
    }

    private function format(array $p): array
    {
        return ['id' => (int)$p['id'], 'service' => $p['service'], 'name' => $p['name'], 'amount' => (float)$p['amount'], 'months' => (int)$p['months'], 'is_active' => (bool)$p['is_active'], 'customers' => (int)($p['customers'] ?? 0)];
    }
}
