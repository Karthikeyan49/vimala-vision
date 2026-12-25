<?php
declare(strict_types=1);

/**
 * Customers and their connections. A customer is a person or a house; a connection is one RailWire, BSNL, TIC or TCCL
 * line. Customers are never deleted, so there is no delete here.
 */
class AdminCustomerController
{
    private const SORTABLE = [
        'name' => 'c.name', 'code' => 'c.customer_code', 'user_ref' => 'k.user_ref', 'area' => 'h.name', 'phone' => 'c.phone',
        'plan' => 'k.plan_name', 'plan_end' => 'k.plan_end', 'amount' => 'k.amount', 'connected_on' => 'k.connected_on',
    ];

    public function index(Request $r): void
    {
        $this->respondList($r);
    }

    /** Customers whose plan ended 3 months ago or more: decide on recovery. */
    public function inactive(Request $r): void
    {
        $this->respondList($r, 'inactive');
    }

    private function respondList(Request $r, ?string $fixedState = null): void
    {
        $t     = Vv::tenant();
        $state = Connections::stateSql('x');
        // The connection shown in the row: the customer's first one that fits the chosen service, status and area.
        $fit = "x.customer_id = c.id AND x.status IN " . Connections::REAL; $fitP = [];
        if ($s = Vv::service($r))                  { $fit .= ' AND x.service = ?'; $fitP[] = $s; }
        if ($hub = (int)$r->query('hub_id', 0))    { $fit .= ' AND x.hub_id = ?'; $fitP[] = $hub; }
        if ($plan = (int)$r->query('plan_id', 0))  { $fit .= ' AND x.plan_id = ?'; $fitP[] = $plan; }
        if ($r->query('no_location') === '1')      { $fit .= ' AND x.latitude IS NULL'; }
        $tech = (string)$r->query('technology', '');
        if (in_array($tech, ['EPON', 'GPON'], true)) { $fit .= ' AND x.technology = ?'; $fitP[] = $tech; }
        $narrow = $fitP !== [] || $r->query('no_location') === '1';

        $stateFilter = $fixedState ?? (string)$r->query('state', '');
        $stateSql = ''; $stateP = [];
        if ($stateFilter !== '' && $stateFilter !== 'all') {
            if (!in_array($stateFilter, Connections::STATES, true)) Response::error('Unknown status', 422);
            $stateSql = " AND $state = ?"; $stateP = [$stateFilter];
        }

        $where = 'c.tenant_id = ? AND c.status <> \'removed\''; $whereP = [$t];
        if ($q = trim((string)$r->query('search', ''))) {
            $like = Vv::like($q); $digits = preg_replace('/\D/', '', $q) ?? '';
            $where .= ' AND (c.name LIKE ? OR c.customer_code LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ?
                        OR EXISTS (SELECT 1 FROM customer_connections s WHERE s.customer_id = c.id AND s.status IN ' . Connections::REAL . ' AND (s.user_ref LIKE ? OR s.mac LIKE ?)))';
            array_push($whereP, $like, $like, strlen($digits) >= 4 ? Vv::like($digits) : $like, strlen($digits) >= 4 ? Vv::like($digits) : $like, Vv::like(Connections::ref($q)), $like);
        }

        $pick = "(SELECT x.id FROM customer_connections x WHERE $fit$stateSql ORDER BY FIELD(x.status, 'active', 'pending', 'disconnected'), x.id LIMIT 1)";
        $from = "FROM customers c
                 LEFT JOIN customer_connections k ON k.id = $pick
                 LEFT JOIN hubs h ON h.id = k.hub_id
                WHERE $where" . ($narrow || $stateSql !== '' ? ' AND k.id IS NOT NULL' : '');
        [$rows, $page] = ListQuery::run(
            $r,
            'c.id, c.customer_code, c.name, c.phone, k.id AS connection_id, k.service, k.user_ref, k.plan_name, k.amount, k.plan_end, k.connected_on,
             k.address, k.latitude, k.longitude, h.name AS hub_name, ' . Connections::stateSql('k') . ' AS state,
             (SELECT COUNT(*) FROM customer_connections n WHERE n.customer_id = c.id AND n.status IN ' . Connections::REAL . ') AS connections,
             (SELECT COALESCE(SUM(rc.amount - rc.paid_amount), 0) FROM recharges rc WHERE rc.customer_id = c.id AND ' . Recharges::toCollectSql('rc') . ') AS due',
            $from, [...$fitP, ...$stateP, ...$whereP], self::SORTABLE, 'name'
        );
        // The tabs count customers under the same filters, whatever tab is open.
        $counts = Database::fetchAll(
            "SELECT $state AS k, COUNT(DISTINCT c.id) AS n FROM customers c JOIN customer_connections x ON $fit WHERE $where GROUP BY k",
            [...$fitP, ...$whereP]
        );
        $all = $narrow
            ? Database::count("SELECT COUNT(DISTINCT c.id) AS cnt FROM customers c JOIN customer_connections x ON $fit WHERE $where", [...$fitP, ...$whereP])
            : Database::count("SELECT COUNT(*) AS cnt FROM customers c WHERE $where", $whereP);

        Response::paginated(array_map(static fn(array $x): array => [
            'id' => (int)$x['id'], 'customer_code' => $x['customer_code'], 'name' => $x['name'], 'phone' => $x['phone'],
            'connection_id' => $x['connection_id'] !== null ? (int)$x['connection_id'] : null,
            'service' => $x['service'], 'user_ref' => $x['user_ref'], 'plan_name' => $x['plan_name'], 'amount' => (float)$x['amount'],
            'plan_end' => $x['plan_end'], 'connected_on' => $x['connected_on'], 'address' => $x['address'], 'hub_name' => $x['hub_name'],
            'has_location' => $x['latitude'] !== null, 'state' => $x['connection_id'] !== null ? $x['state'] : null,
            'connections' => (int)$x['connections'], 'due' => (float)$x['due'],
        ], $rows), $page, 200, ['counts' => ['all' => $all] + Vv::counts($counts)]);
    }

    /** The history card: everything about one customer. */
    public function show(Request $r): void
    {
        $id = (int)$r->param('id');
        Response::success($this->card($id));
    }

    private function card(int $id): array
    {
        $t = Vv::tenant();
        $c = Database::fetch("SELECT * FROM customers WHERE id = ? AND tenant_id = ? AND status <> 'removed'", [$id, $t]);
        if (!$c) Response::error('Customer not found', 404);

        $recharges = Database::fetchAll(
            "SELECT rc.id, rc.connection_id, rc.service, rc.plan_name, rc.months, rc.period_start, rc.period_end, rc.amount, rc.paid_amount, rc.status, rc.paid_on, rc.paid_via, rc.carried, rc.pay_on, rc.pay_next, rc.portal_due, rc.portal_done_at, rc.portal_done_by, rc.note, k.user_ref
               FROM recharges rc JOIN customer_connections k ON k.id = rc.connection_id
              WHERE rc.customer_id = ? AND rc.tenant_id = ? AND rc.status <> 'cancelled' ORDER BY rc.period_start DESC, rc.id DESC LIMIT 36", [$id, $t]);
        $due = Database::fetch("SELECT COALESCE(SUM(amount - paid_amount), 0) AS due, COUNT(*) AS n FROM recharges x WHERE customer_id = ? AND tenant_id = ? AND " . Recharges::toCollectSql('x'), [$id, $t]);
        $free = Database::count("SELECT COUNT(*) AS cnt FROM customer_items WHERE customer_id = ? AND tenant_id = ? AND direction = 'given' AND reason = 'replacement' AND is_free = 1", [$id, $t]);
        $tickets = Database::fetchAll(
            "SELECT t.id, t.ticket_number, t.kind, t.title, t.status, t.temp_fix, t.created_at, t.resolved_at, t.power_reading, e.name AS staff
               FROM tickets t LEFT JOIN employees e ON e.id = t.assigned_employee_id
              WHERE t.customer_id = ? AND t.tenant_id = ? ORDER BY t.id DESC LIMIT 30", [$id, $t]);
        $open = Database::count("SELECT COUNT(*) AS cnt FROM tickets WHERE customer_id = ? AND tenant_id = ? AND status IN " . Tickets::OPEN, [$id, $t]);

        return [
            'id' => (int)$c['id'], 'customer_code' => $c['customer_code'], 'name' => $c['name'], 'phone' => $c['phone'], 'phone2' => $c['phone2'],
            'email' => $c['email'], 'gstin' => $c['gstin'], 'permanent_address' => $c['permanent_address'], 'locality' => $c['area'], 'notes' => $c['notes'],
            'created_at' => $c['created_at'],
            'connections'       => Connections::of($id),
            'amount_due'        => (float)$due['due'], 'months_due' => (int)$due['n'],
            'free_replacements' => $free,
            'open_tickets'      => $open,
            'recharges'         => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'connection_id' => (int)$x['connection_id'], 'amount' => (float)$x['amount'], 'paid_amount' => (float)$x['paid_amount'], 'months' => (int)$x['months'], 'carried' => (bool)$x['carried'], 'pay_next' => (bool)$x['pay_next']] + $x, $recharges),
            'tickets'           => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'temp_fix' => (bool)$x['temp_fix']] + $x, $tickets),
            'items'             => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'qty' => (float)$x['qty'], 'is_free' => (bool)$x['is_free'], 'amount' => (float)$x['amount']] + $x, Database::fetchAll(
                'SELECT i.id, i.direction, i.reason, i.item_name, i.make, i.mac, i.qty, i.uom, i.is_free, i.amount, i.on_date, i.note, i.ticket_id, e.name AS staff
                   FROM customer_items i LEFT JOIN employees e ON e.id = i.employee_id WHERE i.customer_id = ? AND i.tenant_id = ? ORDER BY i.on_date DESC, i.id DESC', [$id, $t])),
            'history'           => Database::fetchAll('SELECT id, connection_id, kind, note, old_value, new_value, done_by, created_at FROM connection_history WHERE customer_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 60', [$id, $t]),
        ];
    }

    private function readPerson(array $b): array
    {
        $email = Vv::text($b, 'email', 'Email', 100);
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) Vv::fail('email', 'That email address is not valid');
        $gstin = strtoupper(Vv::text($b, 'gstin', 'GSTIN', 20));
        if ($gstin !== '' && !preg_match('/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/', $gstin)) Vv::fail('gstin', 'A GSTIN has 15 numbers and letters');
        return [
            'name' => Vv::text($b, 'name', 'Name', 150, true), 'phone' => Vv::phone($b, 'phone', 'Mobile', true), 'phone2' => Vv::phone($b, 'phone2', 'Second mobile'),
            'email' => $email ?: null, 'gstin' => $gstin, 'permanent_address' => Vv::text($b, 'permanent_address', 'Permanent address', 500) ?: null,
            'area' => Vv::text($b, 'locality', 'Locality', 150), 'notes' => Vv::text($b, 'notes', 'Notes', 1000) ?: null,
        ];
    }

    public function store(Request $r): void
    {
        $b = $r->body();
        $person = $this->readPerson($b);
        // A person who has asked for a new connection has none yet: the application adds it.
        $conn   = Vv::flag($b, 'person_only') ? null : Connections::read((array)($b['connection'] ?? []));
        // One family, two lines: usually the second connection belongs on the customer who is already here.
        $same = Database::fetch("SELECT name, customer_code FROM customers WHERE tenant_id = ? AND status <> 'removed' AND (phone = ? OR phone2 = ?) LIMIT 1", [Vv::tenant(), $person['phone'], $person['phone']]);
        if ($same) Vv::warn($b, "Mobile {$person['phone']} is already saved for {$same['name']} ({$same['customer_code']}). To give that customer one more connection, open the customer and press Add connection.");

        $id = Vv::save(function () use ($r, $person, $conn): int {
            [$id] = Mptv::insertWithCode('customers', 'customer_code', 'CUST', Vv::tenant(), $person + ['tenant_id' => Vv::tenant(), 'user_id' => null, 'status' => 'active']);
            if (!$conn) { Connections::note($id, null, 'added', 'Customer added', Vv::userName($r)); return $id; }
            $kid = Database::insert('customer_connections', $conn + ['tenant_id' => Vv::tenant(), 'customer_id' => $id, 'status' => 'active', 'created_by' => Vv::userId($r)]);
            Connections::note($id, $kid, 'added', "Customer added with {$conn['service']} {$conn['user_ref']}", Vv::userName($r));
            Connections::syncCustomer($id);
            return $id;
        });
        Response::success($this->card($id), 'Customer saved', 201);
    }

    /** Saves the person, and the connection the form was opened with if it sent one. */
    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body();
        $person = $this->readPerson($b);
        Vv::save(function () use ($r, $id, $b, $person): void {
            $old = Vv::lock('customers', $id, 'Customer');
            Database::update('customers', $person, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Vv::audit($r, 'customer_edit', 'customers', $id, array_intersect_key($old, $person), $person);
            if (!empty($b['connection']['id'])) $this->saveConnection($r, $id, (int)$b['connection']['id'], (array)$b['connection']);
        });
        Response::success($this->card($id), 'Customer saved');
    }

    // ── Connections ───────────────────────────────────────────────────────────

    public function addConnection(Request $r): void
    {
        $id = (int)$r->param('id');
        Vv::find('customers', $id, 'Customer');
        $conn = Connections::read($r->body());
        Vv::save(function () use ($r, $id, $conn): void {
            $kid = Database::insert('customer_connections', $conn + ['tenant_id' => Vv::tenant(), 'customer_id' => $id, 'status' => 'active', 'created_by' => Vv::userId($r)]);
            Connections::note($id, $kid, 'added', "Connection added: {$conn['service']} {$conn['user_ref']}", Vv::userName($r));
            Connections::syncCustomer($id);
        });
        Response::success($this->card($id), 'Connection added', 201);
    }

    public function updateConnection(Request $r): void
    {
        $kid = (int)$r->param('id');
        $k   = Connections::one($kid);
        Vv::save(fn() => $this->saveConnection($r, $k['customer_id'], $kid, $r->body()));
        Response::success($this->card($k['customer_id']), 'Connection saved');
    }

    private function saveConnection(Request $r, int $customerId, int $kid, array $b): void
    {
        $old = Vv::lock('customer_connections', $kid, 'Connection');
        if ((int)$old['customer_id'] !== $customerId) Response::error('Connection not found', 404);
        $new = Connections::read($b, $old, $old['status'] !== 'pending');
        if ($new['plan_end'] !== $old['plan_end'] && ($a = Recharges::ahead($kid))) Vv::fail('plan_end', 'The month from ' . Vv::show($a[0]['period_start']) . ' is paid and not recharged yet. Mark it as recharged, or cancel its bill, before changing the date.');
        Database::update('customer_connections', $new, ['id' => $kid, 'tenant_id' => Vv::tenant()]);

        $changed = [];
        $words = ['service' => 'Service', 'user_ref' => 'User ID', 'plan_name' => 'Plan', 'amount' => 'Amount', 'plan_end' => 'Plan end', 'address' => 'Installation address', 'mac' => 'MAC', 'make' => 'Make', 'power_level' => 'Power level', 'technology' => 'EPON or GPON'];
        foreach ($words as $f => $word) {
            $a = $f === 'amount' ? (float)$old[$f] : (string)$old[$f]; $z = $f === 'amount' ? (float)$new[$f] : (string)$new[$f];
            if ($a !== $z) $changed[] = $word . ' ' . ($f === 'plan_end' ? (Vv::show((string)$a) ?: 'empty') : ($a === '' ? 'empty' : $a)) . ' to ' . ($f === 'plan_end' ? (Vv::show((string)$z) ?: 'empty') : ($z === '' ? 'empty' : $z));
        }
        if ($changed) Connections::note($customerId, $kid, 'edited', 'Changed: ' . implode('; ', $changed), Vv::userName($r), array_intersect_key($old, $new), $new);
        Connections::syncCustomer($customerId);
    }

    /** The customer is leaving: a date for the visit, or closed today. Items stay on the recovery list until they are back. */
    public function disconnect(Request $r): void
    {
        $kid = (int)$r->param('id'); $b = $r->body();
        $reason = Vv::text($b, 'reason', 'Reason', 200, true);
        $on     = Vv::date($b, 'disconnect_on', 'Date', true);
        $k = Vv::save(function () use ($r, $kid, $reason, $on): array {
            $k = Vv::lock('customer_connections', $kid, 'Connection');
            if ($k['status'] !== 'active') Response::error('Only an active connection can be disconnected', 409);
            if ($a = Recharges::ahead($kid)) Vv::warn($r->body(), Vv::inr((float)array_sum(array_column($a, 'paid_amount'))) . ' is paid for a month that is not recharged yet. To give it back, cancel that bill first.');
            $now = $on <= date('Y-m-d');
            Database::update('customer_connections', ['disconnect_on' => $on] + ($now ? ['status' => 'disconnected', 'disconnected_on' => $on] : []), ['id' => $kid]);
            Connections::note((int)$k['customer_id'], $kid, 'disconnect', ($now ? 'Disconnected on ' : 'To disconnect on ') . Vv::show($on) . ": $reason", Vv::userName($r));
            Connections::syncCustomer((int)$k['customer_id']);
            return $k;
        });
        Response::success($this->card((int)$k['customer_id']), $on <= date('Y-m-d') ? 'Connection disconnected' : 'Disconnection date saved');
    }

    /** The customer is back, or is staying after all. */
    public function reconnect(Request $r): void
    {
        $kid = (int)$r->param('id');
        $k = Vv::save(function () use ($r, $kid): array {
            $k = Vv::lock('customer_connections', $kid, 'Connection');
            if ($k['status'] !== 'disconnected' && $k['disconnect_on'] === null) Response::error('This connection is active already', 409);
            Database::update('customer_connections', ['status' => 'active', 'disconnect_on' => null, 'disconnected_on' => null], ['id' => $kid]);
            Connections::note((int)$k['customer_id'], $kid, 'reconnect', $k['status'] === 'disconnected' ? 'Connected again' : 'Disconnection cancelled', Vv::userName($r));
            Connections::syncCustomer((int)$k['customer_id']);
            return $k;
        });
        Response::success($this->card((int)$k['customer_id']), 'Connection is active');
    }
}
