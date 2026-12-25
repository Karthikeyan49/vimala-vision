<?php
declare(strict_types=1);

/** Areas: where customers live, and who usually works there. The table keeps its old name, `hubs`. */
class AdminHubController
{
    private const CUSTOMERS = '(SELECT COUNT(DISTINCT k.customer_id) FROM customer_connections k WHERE k.hub_id = h.id AND k.status IN ' . Connections::REAL . ')';
    private const TICKETS   = '(SELECT COUNT(*) FROM tickets t WHERE t.hub_id = h.id AND t.status IN ' . Tickets::OPEN . ')';

    public function index(Request $r): void
    {
        $where = 'h.tenant_id = ?'; $p = [Vv::tenant()];
        $status = (string)$r->query('status', 'active');
        if (in_array($status, ['active', 'inactive'], true)) { $where .= ' AND h.status = ?'; $p[] = $status; }
        if ($q = trim((string)$r->query('search', ''))) { $where .= ' AND (h.name LIKE ? OR h.hub_code LIKE ?)'; $l = Vv::like($q); array_push($p, $l, $l); }
        // The numbers follow the header's service button; the areas themselves belong to every service.
        $svc = Vv::service($r); $ks = $svc ? " AND k.service = '$svc'" : ''; $ts = $svc ? " AND t.service = '$svc'" : '';
        $customers = str_replace('k.status IN', "1=1$ks AND k.status IN", self::CUSTOMERS); $tickets = str_replace('t.status IN', "1=1$ts AND t.status IN", self::TICKETS);
        [$rows, $page] = ListQuery::run($r, "h.*, e.name AS staff_name, $customers AS customers, $tickets AS open_tickets", "FROM hubs h LEFT JOIN employees e ON e.id = h.technician_id WHERE $where", $p,
            ['name' => 'h.name', 'code' => 'h.hub_code', 'customers' => $customers, 'open_tickets' => $tickets, 'staff' => 'e.name'], 'name');
        Response::paginated(array_map([$this, 'format'], $rows), $page);
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    private function one(int $id): array
    {
        $h = Database::fetch('SELECT h.*, e.name AS staff_name, ' . self::CUSTOMERS . ' AS customers, ' . self::TICKETS . ' AS open_tickets FROM hubs h LEFT JOIN employees e ON e.id = h.technician_id WHERE h.id = ? AND h.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$h) Response::error('Area not found', 404);
        $states = Database::fetchAll('SELECT ' . Connections::stateSql() . ' AS k, COUNT(*) AS n FROM customer_connections k WHERE k.hub_id = ? AND k.status IN ' . Connections::REAL . ' GROUP BY 1', [$id]);
        $services = Database::fetchAll('SELECT k.service AS k, COUNT(*) AS n FROM customer_connections k WHERE k.hub_id = ? AND k.status IN ' . Connections::REAL . ' GROUP BY k.service', [$id]);
        return $this->format($h) + ['states' => Vv::counts($states), 'services' => Vv::counts($services)];
    }

    private function read(array $b, int $id = 0): array
    {
        $name = Vv::text($b, 'name', 'Name', 150, true);
        if (Database::fetch('SELECT id FROM hubs WHERE tenant_id = ? AND name = ? AND id <> ?', [Vv::tenant(), $name, $id])) Vv::fail('name', 'There is already an area with this name');
        [$lat, $lng] = Vv::latLng($b);
        $staff = Vv::id($b, 'technician_id', 'a person');
        if ($staff) Vv::find('employees', $staff, 'Staff');
        return ['name' => $name, 'latitude' => $lat ?? 0, 'longitude' => $lng ?? 0, 'technician_id' => $staff ?? 0, 'status' => Vv::oneOf($b, 'status', 'the status', ['active', 'inactive'], 'active'), 'notes' => Vv::text($b, 'notes', 'Notes', 1000) ?: null];
    }

    public function store(Request $r): void
    {
        [$id] = Mptv::insertWithCode('hubs', 'hub_code', 'AREA', Vv::tenant(), $this->read($r->body()) + ['tenant_id' => Vv::tenant()]);
        Response::success($this->one($id), 'Area saved', 201);
    }

    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('hubs', $id, 'Area');
        Database::update('hubs', $this->read($r->body(), $id), ['id' => $id, 'tenant_id' => Vv::tenant()]);
        Response::success($this->one($id), 'Area saved');
    }

    /** An area with customers or tickets stays, so their records keep its name. */
    public function destroy(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('hubs', $id, 'Area');
        foreach (['customer_connections' => 'customers', 'tickets' => 'tickets', 'employees' => 'staff', 'customers' => 'customers', 'machines' => 'items'] as $table => $what) {
            if (Database::fetch("SELECT 1 AS x FROM `$table` WHERE hub_id = ? LIMIT 1", [$id])) Response::error("This area has $what, so it cannot be deleted. Mark it as not in use instead.", 409);
        }
        Database::execute('DELETE FROM employee_hubs WHERE hub_id = ?', [$id]);
        Database::execute('DELETE FROM hubs WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
        Response::success(null, 'Area deleted');
    }

    private function format(array $h): array
    {
        $has = abs((float)$h['latitude']) > 0.0001;
        return ['id' => (int)$h['id'], 'hub_code' => $h['hub_code'], 'name' => $h['name'], 'latitude' => $has ? (float)$h['latitude'] : null, 'longitude' => $has ? (float)$h['longitude'] : null, 'technician_id' => ((int)$h['technician_id']) ?: null,
            'staff_name' => $h['staff_name'] ?? null, 'status' => $h['status'], 'notes' => $h['notes'], 'customers' => (int)($h['customers'] ?? 0), 'open_tickets' => (int)($h['open_tickets'] ?? 0)];
    }
}
