<?php
declare(strict_types=1);

/**
 * MD-04 Locations — Karur warehouse, shops, production units and temporary
 * school stalls. Checks (blueprint MD-04):
 *   • an e-commerce channel is not a physical warehouse (type 'online' never tracks stock)
 *   • an inactive stall keeps its transaction history (deactivate, never delete)
 *   • transfer origin and destination must differ (enforced on the transfer)
 */
class LocationController
{
    private const SORTABLE = ['code' => 'l.code', 'name' => 'l.name', 'type' => 'l.type'];

    // GET /locations?group=stores|stalls|units&status=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $group = (string)$request->query('group', '');
        if ($group === 'stores') $where .= " AND l.type IN ('warehouse','shop')";
        if ($group === 'stalls') $where .= " AND l.type = 'stall'";
        if ($group === 'units') $where .= " AND l.type = 'unit'";
        if ($group === 'schools') $where .= " AND l.type = 'school'";
        if ($group === 'samples') $where .= " AND l.type = 'samples'";
        if ($group === 'online') $where .= " AND l.type = 'online'";
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND l.is_active = 1';
        if ($status === 'inactive') $where .= ' AND l.is_active = 0';
        if ($status === 'expired') $where .= " AND l.type = 'stall' AND l.stall_end < CURDATE()";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (l.code LIKE ? OR l.name LIKE ? OR l.address LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            'l.*, p.name AS parent_name, u.name AS manager_name, jp.name AS party_name, ls.name AS school_name,
             (SELECT COUNT(*) FROM user_locations ul WHERE ul.location_id = l.id) AS staff_count',
            'FROM locations l LEFT JOIN locations p ON p.id = l.parent_id LEFT JOIN users u ON u.user_id = l.manager_user_id LEFT JOIN parties jp ON jp.id = l.party_id
             LEFT JOIN schools ls ON ls.id = l.school_id' . $where,
            $params, self::SORTABLE, 'type');
        $counts = Database::fetch("SELECT COUNT(*) AS a, SUM(type IN ('warehouse','shop')) AS s, SUM(type = 'stall') AS st, SUM(type = 'unit') AS u, SUM(type = 'school') AS sc, SUM(type = 'samples') AS sm FROM locations");
        Response::paginated(Cast::rows($rows, [], ['tracks_stock', 'pos_enabled', 'is_active'], ['parent_id', 'manager_user_id', 'party_id', 'school_id', 'daily_capacity_pcs', 'working_days_per_week', 'staff_count', 'version']), $pg, 200, [
            'summary' => ['counts' => ['all' => (int)$counts['a'], 'stores' => (int)$counts['s'], 'stalls' => (int)$counts['st'], 'units' => (int)$counts['u'], 'schools' => (int)$counts['sc'], 'samples' => (int)$counts['sm']]],
        ]);
    }

    // GET /locations/{id}
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $l = Database::fetch('SELECT l.*, p.name AS parent_name, u.name AS manager_name, jp.name AS party_name, ls.name AS school_name FROM locations l
              LEFT JOIN locations p ON p.id = l.parent_id LEFT JOIN users u ON u.user_id = l.manager_user_id LEFT JOIN parties jp ON jp.id = l.party_id
              LEFT JOIN schools ls ON ls.id = l.school_id WHERE l.id = ?', [$id]);
        if (!$l) throw AppException::notFound('Location');
        Scope::assert($request, $id);
        $staff = Database::fetchAll('SELECT u.user_id, u.name, u.role FROM user_locations ul JOIN users u ON u.user_id = ul.user_id WHERE ul.location_id = ? ORDER BY u.name', [$id]);
        $stock = Database::fetch(
            "SELECT COALESCE(SUM(IF(i.uom = 'm', b.on_hand, 0)),0) AS metres, COALESCE(SUM(IF(i.uom = 'pc', b.on_hand, 0)),0) AS pieces,
                    COALESCE(SUM(IF(i.uom = 'set', b.on_hand, 0)),0) AS sets
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id WHERE b.location_id = ?", [$id]);
        $devices = Database::fetchAll('SELECT id, device_code, name, is_active, last_sync_at FROM pos_devices WHERE location_id = ?', [$id]);
        $buckets = Database::fetchAll(
            'SELECT i.uom, SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved, SUM(b.in_transit) AS in_transit,
                    SUM(b.quarantine) AS quarantine, SUM(b.preparation) AS preparation
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
              WHERE b.location_id = ? GROUP BY i.uom', [$id]);
        Response::success([
            'location' => Cast::row($l, [], ['tracks_stock', 'pos_enabled', 'is_active'], ['parent_id', 'manager_user_id', 'party_id', 'school_id', 'daily_capacity_pcs', 'working_days_per_week', 'version']),
            'staff' => Cast::rows($staff, [], [], ['user_id']), 'stock' => Cast::row($stock, ['metres', 'pieces', 'sets']), 'devices' => $devices,
            'stock_by_uom' => array_map(fn($r) => ['uom' => $r['uom']] + Stock::bucketTotals($r), $buckets),
        ]);
    }

    // POST /locations
    public function store(Request $request): void
    {
        $data = $this->read($request);
        $row = Database::transaction(function () use ($request, $data) {
            if (Database::value('SELECT 1 FROM locations WHERE code = ?', [$data['code']])) throw AppException::conflict('Location code ' . $data['code'] . ' is already used.');
            $id = Database::insert('locations', $data);
            Audit::log($request, 'location_created', 'locations', $id, null, $data);
            return Database::fetch('SELECT * FROM locations WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['tracks_stock', 'pos_enabled', 'is_active'], ['parent_id', 'manager_user_id', 'party_id', 'school_id', 'daily_capacity_pcs', 'working_days_per_week', 'version']), 'Location created', 201);
    }

    // PUT /locations/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = $this->read($request, $id);
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $loaded) {
            $row = Database::fetch('SELECT * FROM locations WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Location');
            EditVersion::assert($row, $loaded, 'Location ' . $row['name']);
            if (Database::value('SELECT 1 FROM locations WHERE code = ? AND id <> ?', [$data['code'], $id])) throw AppException::conflict('Location code ' . $data['code'] . ' is already used.');
            $hasStock = (bool)Database::value('SELECT 1 FROM stock_movements WHERE location_id = ? LIMIT 1', [$id]);
            if ($hasStock && $data['type'] !== $row['type']) throw AppException::businessRule('The type cannot change after stock has moved at this location.');
            if ($hasStock && !$data['tracks_stock']) throw AppException::businessRule('This location has stock history, so it must keep tracking stock.');
            if (!$data['is_active'] && Database::value('SELECT 1 FROM stock_balances WHERE location_id = ?
                AND (on_hand <> 0 OR reserved <> 0 OR in_transit <> 0 OR quarantine <> 0 OR preparation <> 0) LIMIT 1 FOR UPDATE', [$id])) {
                throw AppException::businessRule('Move or count out the remaining stock before closing this location.');
            }
            [$old, $new] = Audit::diff($row, $data);
            if ($new) {
                EditVersion::update('locations', $data, $id, (int)$row['version'], 'Location ' . $row['name']);
                Audit::log($request, 'location_updated', 'locations', $id, $old, $new);
            }
            return Database::fetch('SELECT * FROM locations WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['tracks_stock', 'pos_enabled', 'is_active'], ['parent_id', 'manager_user_id', 'party_id', 'school_id', 'daily_capacity_pcs', 'working_days_per_week', 'version']), 'Location saved');
    }

    // PUT /locations/{id}/staff  { user_ids: [] } — who works here (Assign staff).
    public function assignStaff(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $ids = $in->ids('user_ids', false, 200, 'user');
        $in->done();
        Database::transaction(function () use ($request, $id, $ids) {
            if (!Database::value('SELECT 1 FROM locations WHERE id = ?', [$id])) throw AppException::notFound('Location');
            EditVersion::claim('locations', $id, EditVersion::from($request->body()), 'This location');
            $before = array_map('intval', Database::fetchColumn('SELECT user_id FROM user_locations WHERE location_id = ?', [$id]));
            Database::execute('DELETE FROM user_locations WHERE location_id = ?', [$id]);
            foreach ($ids as $uid) {
                if (!Database::value('SELECT 1 FROM users WHERE user_id = ?', [$uid])) throw AppException::validation(['user_ids' => 'User not found']);
                Database::execute('INSERT INTO user_locations (user_id, location_id) VALUES (?, ?)', [$uid, $id]);
            }
            $changed = array_values(array_merge(array_diff($before, $ids), array_diff($ids, $before)));
            foreach ($changed as $uid) {
                foreach (Devices::active($uid) as $device) Devices::signOut($uid, $device['device_id'], 'location_access_changed');
            }
            Audit::log($request, 'location_staff_changed', 'locations', $id, $before, $ids);
        });
        Response::success(null, 'Staff assigned');
    }

    private function read(Request $request, ?int $id = null): array
    {
        $in = new Input($request->body());
        // 'school': a school's own stockroom (brief v2 I6); 'samples': sample stock location (brief v2 C2, never POS-sellable).
        $type = $in->enum('type', ['warehouse', 'shop', 'stall', 'unit', 'online', 'school', 'samples'], true, null, 'Type');
        $data = [
            'code'            => strtoupper((string)$in->str('code', true, 20, 'Location code')),
            'name'            => $in->str('name', true, 120, 'Name'),
            'type'            => $type,
            'parent_id'       => $in->int('parent_id', false, 1),
            'address'         => $in->str('address', false, 255),
            'phone'           => $in->phone('phone', false),
            'manager_user_id' => $in->int('manager_user_id', false, 1),
            'party_id'        => $in->int('party_id', false, 1),
            'daily_capacity_pcs' => $type === 'unit' ? $in->int('daily_capacity_pcs', false, 1, 1000000, 'Daily capacity') : null,
            'working_days_per_week' => $type === 'unit' ? ($in->int('working_days_per_week', false, 1, 7, 'Working days per week') ?? 6) : 6,
            'school_id'       => $in->int('school_id', false, 1),
            'tracks_stock'    => $in->bool('tracks_stock', true) ? 1 : 0,
            'pos_enabled'     => $in->bool('pos_enabled', false) ? 1 : 0,
            'stall_start'     => $in->date('stall_start', false),
            'stall_end'       => $in->date('stall_end', false),
            'is_active'       => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        if ($type === 'online') { $data['tracks_stock'] = 0; $data['pos_enabled'] = 0; }
        if ($type === 'unit' || $type === 'samples') $data['pos_enabled'] = 0;
        if ($type === 'stall' && (!$data['stall_start'] || !$data['stall_end'])) throw AppException::validation(['stall_start' => 'A stall needs its start and end dates']);
        if ($data['stall_start'] && $data['stall_end'] && $data['stall_end'] < $data['stall_start']) throw AppException::validation(['stall_end' => 'End date is before the start date']);
        if ($type !== 'stall') { $data['stall_start'] = null; $data['stall_end'] = null; }
        if ($data['parent_id'] !== null && $data['parent_id'] === $id) throw AppException::validation(['parent_id' => 'A location cannot be its own parent']);
        if ($type === 'school' && !$data['school_id']) throw AppException::validation(['school_id' => 'Choose the school whose stockroom this is']);
        if ($data['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$data['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
        if (!in_array($type, ['school', 'stall'], true)) $data['school_id'] = null;
        if ($data['party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ? AND is_job_worker = 1', [$data['party_id']])) {
            throw AppException::validation(['party_id' => 'Choose a contact marked as job worker']);
        }
        return $data;
    }
}
