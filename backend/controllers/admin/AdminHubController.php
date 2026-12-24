<?php
declare(strict_types=1);

/**
 * MP TV — Admin Hub Controller (req.md §9)
 *
 * A Hub is a headend covering a radius (e.g. Ranipet ≈ 20 km). Operators,
 * Customers and Technicians are all mapped to one.
 *
 * GET    /admin/hubs                — list (filters: status, search)
 * GET    /admin/hubs/map            — every hub + live counts, for the map view (§9.4)
 * GET    /admin/hubs/nearest        — hubs ordered by distance from ?lat=&lng= (§9.3)
 * GET    /admin/hubs/{id}           — one hub with its operators/customers/technicians
 * POST   /admin/hubs                — create
 * PUT    /admin/hubs/{id}           — update
 * DELETE /admin/hubs/{id}           — delete (409 if anything references it)
 */
class AdminHubController
{
    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'name'       => 'h.name',
        'code'       => 'h.hub_code',
        'area'       => 'h.area',
        'taluk'      => 'h.taluk',
        'district'   => 'h.district',
        'technician' => 'e.name',
        'radius'     => 'h.radius_km',
        'status'     => 'h.status',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $sql    = 'FROM hubs h
                  LEFT JOIN employees e ON e.id = h.technician_id AND e.tenant_id = h.tenant_id
                 WHERE h.tenant_id = ?';
        $params = [$tenantId];

        if ($status = $request->query('status')) {
            $sql .= ' AND h.status = ?';
            $params[] = (string)$status;
        }
        if ($q = $request->query('search')) {
            $sql .= ' AND (h.name LIKE ? OR h.area LIKE ? OR h.hub_code LIKE ?'
                  . ' OR h.taluk LIKE ? OR h.district LIKE ? OR h.tcoa_incharge LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 6; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, 'h.*, e.name AS technician_name', $sql, $params, self::SORTABLE, 'id',
            'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /**
     * Hub Map View — req.md §9.4: all hubs, their locations and coverage radius,
     * plus what each one carries so the map can size its markers.
     */
    public function map(Request $request): void
    {
        $tenantId = Database::tenantId();

        $rows = Database::fetchAll(
            "SELECT h.*,
                    (SELECT name FROM employees e
                      WHERE e.id = h.technician_id AND e.tenant_id = h.tenant_id LIMIT 1) AS technician_name,
                    -- Drafts excluded: a half-filled record that happens to have
                    -- picked a hub is not yet an operator that hub serves.
                    (SELECT COUNT(*) FROM operators o WHERE o.hub_id = h.id AND o.tenant_id = h.tenant_id
                       AND o.status <> 'draft') AS operator_count,
                    (SELECT COUNT(*) FROM customers c WHERE c.hub_id = h.id AND c.tenant_id = h.tenant_id) AS customer_count,
                    (SELECT COUNT(*) FROM employees e WHERE e.hub_id = h.id AND e.tenant_id = h.tenant_id
                       AND e.staff_role = 'field_technician' AND e.status = 'active') AS technician_count,
                    (SELECT COUNT(*) FROM tickets t WHERE t.hub_id = h.id AND t.tenant_id = h.tenant_id
                       AND t.status NOT IN ('resolved','closed')) AS open_ticket_count
               FROM hubs h
              WHERE h.tenant_id = ?
              ORDER BY h.name ASC",
            [$tenantId]
        );

        $hubs = array_map(function (array $r): array {
            $hub = $this->format($r);
            $hub['operator_count']    = (int)$r['operator_count'];
            $hub['customer_count']    = (int)$r['customer_count'];
            $hub['technician_count']  = (int)$r['technician_count'];
            $hub['open_ticket_count'] = (int)$r['open_ticket_count'];
            return $hub;
        }, $rows);

        /*
         * §9.4 — what each hub actually COVERS, not just where it is.
         *
         * A circle drawn at `radius_km` says how far the hub claims to reach; it
         * cannot show whether anyone is out there. The points below are the
         * answer to the question people actually ask of this map — is there a
         * gap between two hubs, is this operator on the wrong side of the
         * highway — and none of it is visible from circles alone.
         *
         * Only rows with real coordinates come back. 0,0 is in the Atlantic;
         * plotting it would put a Tamil Nadu operator off the coast of Africa
         * and quietly ruin the fitted view for everything else. The counts
         * beside them say how many were left out, so a thin map reads as
         * "coordinates missing" rather than "no operators here".
         */
        $withCoords = "latitude IS NOT NULL AND longitude IS NOT NULL
                       AND NOT (latitude = 0 AND longitude = 0)
                       AND status <> 'draft'";

        $operators = Database::fetchAll(
            "SELECT id, operator_code AS code, name, area, hub_id, status, latitude, longitude
               FROM operators
              WHERE tenant_id = ? AND {$withCoords}",
            [$tenantId]
        );

        $customers = Database::fetchAll(
            "SELECT id, COALESCE(NULLIF(code, ''), customer_code) AS code, name, area, hub_id, status, latitude, longitude
               FROM customers
              WHERE tenant_id = ? AND {$withCoords}",
            [$tenantId]
        );

        $point = static fn(array $r, string $kind): array => [
            'id'        => (int)$r['id'],
            'kind'      => $kind,
            'code'      => $r['code'],
            'name'      => $r['name'],
            'area'      => $r['area'],
            'hub_id'    => (int)$r['hub_id'],
            'status'    => $r['status'],
            'latitude'  => (float)$r['latitude'],
            'longitude' => (float)$r['longitude'],
        ];

        /*
         * What each hub COVERS, by name rather than by coordinate.
         *
         * The geographic layer above can only plot the 195 operators that have
         * a latitude — but every one of the 555 has an AREA, and the area is
         * what the client actually thinks in ("who covers Mosur?"). Aggregated
         * here so the coverage drawings can show the whole network instead of
         * the third of it that has been geocoded.
         *
         * Grouped in SQL rather than in PHP: 555 rows in, ~390 out, and the
         * page would otherwise re-derive the same counts on every render.
         */
        $areas = [];
        foreach (Database::fetchAll(
            "SELECT hub_id, TRIM(area) AS area, COUNT(*) AS operator_count
               FROM operators
              WHERE tenant_id = ? AND TRIM(COALESCE(area, '')) <> ''
              GROUP BY hub_id, TRIM(area)",
            [$tenantId]
        ) as $r) {
            $key = $r['hub_id'] . '|' . $r['area'];
            $areas[$key] = [
                'hub_id'         => (int)$r['hub_id'],
                'area'           => $r['area'],
                'operator_count' => (int)$r['operator_count'],
                'customer_count' => 0,
            ];
        }
        foreach (Database::fetchAll(
            "SELECT hub_id, TRIM(area) AS area, COUNT(*) AS customer_count
               FROM customers
              WHERE tenant_id = ? AND TRIM(COALESCE(area, '')) <> ''
              GROUP BY hub_id, TRIM(area)",
            [$tenantId]
        ) as $r) {
            $key = $r['hub_id'] . '|' . $r['area'];
            if (isset($areas[$key])) {
                $areas[$key]['customer_count'] = (int)$r['customer_count'];
            } else {
                // An area with customers but no operator is still covered
                // ground, and leaving it out would understate the hub.
                $areas[$key] = [
                    'hub_id'         => (int)$r['hub_id'],
                    'area'           => $r['area'],
                    'operator_count' => 0,
                    'customer_count' => (int)$r['customer_count'],
                ];
            }
        }

        $totalOperators = (int)(Database::fetch(
            'SELECT COUNT(*) AS c FROM operators WHERE tenant_id = ?', [$tenantId]
        )['c'] ?? 0);
        $totalCustomers = (int)(Database::fetch(
            'SELECT COUNT(*) AS c FROM customers WHERE tenant_id = ?', [$tenantId]
        )['c'] ?? 0);

        Response::success([
            'hubs'      => $hubs,
            'operators' => array_map(static fn(array $r): array => $point($r, 'operator'), $operators),
            'customers' => array_map(static fn(array $r): array => $point($r, 'customer'), $customers),
            'areas'     => array_values($areas),
            'coverage'  => [
                'operators_plotted' => count($operators),
                'operators_total'   => $totalOperators,
                'customers_plotted' => count($customers),
                'customers_total'   => $totalCustomers,
            ],
        ]);
    }

    /**
     * req.md §9.3 — hubs ordered by shortest path in km from a point, with a
     * `covers` flag when the point falls inside that hub's radius.
     */
    public function nearest(Request $request): void
    {
        $lat = $request->query('lat');
        $lng = $request->query('lng');
        if ($lat === null || $lng === null || $lat === '' || $lng === '') {
            Response::error('lat and lng query parameters are required', 422);
        }

        $rows = Mptv::hubsByDistance(Database::tenantId(), (float)$lat, (float)$lng, 20);

        Response::success(array_map(static function (array $r): array {
            $distance = (float)$r['distance_km'];
            return [
                'id'          => (int)$r['id'],
                'hub_code'    => $r['hub_code'],
                'name'        => $r['name'],
                'area'        => $r['area'],
                'latitude'    => (float)$r['latitude'],
                'longitude'   => (float)$r['longitude'],
                'radius_km'   => (float)$r['radius_km'],
                'distance_km' => round($distance, 2),
                'covers'      => $distance <= (float)$r['radius_km'],
            ];
        }, $rows));
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT h.*, e.name AS technician_name FROM hubs h
               LEFT JOIN employees e ON e.id = h.technician_id AND e.tenant_id = h.tenant_id
              WHERE h.id = ? AND h.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Hub not found', 404);

        $data = $this->format($row);
        $data['operators'] = Database::fetchAll(
            'SELECT id, operator_code, code, name, area, phone, status FROM operators
              WHERE hub_id = ? AND tenant_id = ? ORDER BY name ASC',
            [$id, $tenantId]
        );
        $data['technicians'] = Database::fetchAll(
            "SELECT id, name, phone, staff_role, status FROM employees
              WHERE hub_id = ? AND tenant_id = ? AND staff_role = 'field_technician' ORDER BY name ASC",
            [$id, $tenantId]
        );
        $data['customer_count'] = Database::count(
            'SELECT COUNT(*) AS cnt FROM customers WHERE hub_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $name = trim((string)($body['name'] ?? ''));
        $area = trim((string)($body['area'] ?? ''));
        if ($name === '') Response::error('Hub name is required', 422);
        if ($area === '') Response::error('Area is required', 422);

        $this->validateCoordinates($body);
        [$lat, $lng] = Mptv::requireLatLng($body);
        $radius = $this->radius($body['radius_km'] ?? 20);

        [$id] = Mptv::insertWithCode('hubs', 'hub_code', 'HUB', $tenantId, [
            'tenant_id' => $tenantId,
            'name'      => $name,
            'area'      => $area,
            'latitude'  => $lat,
            'longitude' => $lng,
            'radius_km' => $radius,
            'status'    => in_array($body['status'] ?? '', ['active', 'inactive'], true) ? $body['status'] : 'active',
            'notes'     => trim((string)($body['notes'] ?? '')),
        ] + $this->profileFields($body, true, $tenantId));

        $this->postTechnicianToHub($id, (int)($body['technician_id'] ?? 0), $tenantId);

        $row = Database::fetch(
            'SELECT h.*, e.name AS technician_name FROM hubs h
               LEFT JOIN employees e ON e.id = h.technician_id AND e.tenant_id = h.tenant_id
              WHERE h.id = ? LIMIT 1',
            [$id]
        );
        Response::success($this->format($row), 'Hub created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $hub = Database::fetch('SELECT * FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$hub) Response::error('Hub not found', 404);

        $updates = [];
        if (isset($body['name'])) {
            $name = trim((string)$body['name']);
            if ($name === '') Response::error('Hub name cannot be empty', 422);
            $updates['name'] = $name;
        }
        if (isset($body['area']))  $updates['area']  = trim((string)$body['area']);
        if (isset($body['notes'])) $updates['notes'] = trim((string)$body['notes']);

        if (array_key_exists('latitude', $body) || array_key_exists('longitude', $body)) {
            $this->validateCoordinates($body, $hub);
            [$lat, $lng] = Mptv::requireLatLng($body, $hub);
            $updates['latitude']  = $lat;
            $updates['longitude'] = $lng;
        }
        if (isset($body['radius_km'])) {
            $updates['radius_km'] = $this->radius($body['radius_km']);
        }
        if (isset($body['status']) && in_array($body['status'], ['active', 'inactive'], true)) {
            $updates['status'] = $body['status'];
        }
        $updates += $this->profileFields($body, false, $tenantId);

        if (!empty($updates)) {
            Database::update('hubs', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        if (array_key_exists('technician_id', $updates)) {
            $this->postTechnicianToHub($id, (int)$updates['technician_id'], $tenantId);
        }

        $row = Database::fetch(
            'SELECT h.*, e.name AS technician_name FROM hubs h
               LEFT JOIN employees e ON e.id = h.technician_id AND e.tenant_id = h.tenant_id
              WHERE h.id = ? LIMIT 1',
            [$id]
        );
        Response::success($this->format($row), 'Hub updated');
    }

    /**
     * DOMAIN R16 — a hub that still carries operators, customers or technicians
     * cannot be deleted; doing so would orphan records whose hub is mandatory.
     */
    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $hub = Database::fetch('SELECT id FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$hub) Response::error('Hub not found', 404);

        /*
         * `technician` counts BOTH ways a technician can belong to this hub.
         *
         * It used to count `employees.hub_id` alone — the primary hub — and
         * migration 151 made coverage a set: a technician's other hubs live in
         * `employee_hubs` and this guard had never heard of them. So a hub that
         * was nobody's PRIMARY, but was secondary coverage for three
         * technicians, passed the check and was deleted, leaving three rows
         * pointing at a hub that no longer existed.
         *
         * That was not a tidy-up problem. The edit form seeds its hub picker
         * from those ids, the picker cannot draw a hub it cannot look up, and
         * the save runs Mptv::requireHub over everything it is sent — so the
         * dead id was invisible on screen, unremovable, and refused every save
         * with "Hub not found". The record became permanently uneditable, and
         * nothing on the page said why.
         *
         * DISTINCT because the two sources overlap: a technician's primary hub
         * is normally also a row in `employee_hubs`, and counting them twice
         * would report "2 technicians" for one person.
         */
        $blockers = [];
        $counts = [
            'operator'   => Database::count('SELECT COUNT(*) AS cnt FROM operators WHERE hub_id = ? AND tenant_id = ?', [$id, $tenantId]),
            'customer'   => Database::count('SELECT COUNT(*) AS cnt FROM customers WHERE hub_id = ? AND tenant_id = ?', [$id, $tenantId]),
            'technician' => Database::count(
                'SELECT COUNT(*) AS cnt FROM (
                     SELECT id AS employee_id FROM employees
                      WHERE hub_id = ? AND tenant_id = ?
                     UNION
                     SELECT employee_id FROM employee_hubs
                      WHERE hub_id = ? AND tenant_id = ?
                 ) AS covering',
                [$id, $tenantId, $id, $tenantId]
            ),
        ];
        foreach ($counts as $label => $n) {
            if ($n > 0) $blockers[] = $n . ' ' . $label . ($n > 1 ? 's' : '');
        }
        if ($blockers) {
            Response::error('Cannot delete this hub — it still has ' . implode(', ', $blockers) . '. Reassign them first.', 409);
        }

        Database::execute('DELETE FROM hubs WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Hub deleted');
    }

    private function validateCoordinates(array $body, ?array $existing = null): void
    {
        $lat = array_key_exists('latitude', $body) ? $body['latitude'] : ($existing['latitude'] ?? null);
        $lng = array_key_exists('longitude', $body) ? $body['longitude'] : ($existing['longitude'] ?? null);
        if (!is_numeric($lat) || !is_numeric($lng)) {
            Response::error('Latitude and longitude must be numeric', 422);
        }
        if (!is_finite((float)$lat) || !is_finite((float)$lng)) {
            Response::error('Latitude and longitude must be finite', 422);
        }
    }

    private function radius(mixed $value): float
    {
        if (!is_numeric($value)) Response::error('Coverage radius must be numeric', 422);
        $radius = (float)$value;
        if (!is_finite($radius)) Response::error('Coverage radius must be finite', 422);
        if ($radius <= 0 || $radius > 9999.99) {
            Response::error('Coverage radius must be greater than 0 and no more than 9999.99 km', 422);
        }
        return $radius;
    }

    private function format(array $row): array
    {
        return [
            'id'         => (int)$row['id'],
            'hub_code'   => $row['hub_code'],
            'name'       => $row['name'],
            'area'       => $row['area'],
            'latitude'   => (float)$row['latitude'],
            'longitude'  => (float)$row['longitude'],
            'radius_km'  => (float)$row['radius_km'],
            'status'     => $row['status'],
            'notes'      => $row['notes'],
            'created_at' => $row['created_at'],
            'updated_at' => $row['updated_at'] ?? null,

            // ── hub sheet fields (migration 126) ────────────────────────────
            'address'         => $row['address'] ?? null,
            'taluk'           => $row['taluk']    ?? '',
            'district'        => $row['district'] ?? '',
            'state'           => $row['state']    ?? '',
            'technician_id'   => (int)($row['technician_id'] ?? 0),
            'technician_name' => $row['technician_name'] ?? null,
            'tcoa_incharge'   => $row['tcoa_incharge'] ?? '',

            // ── the premises (migration 144) ─────────────────────────────────
            'eb_service_number' => $row['eb_service_number'] ?? '',
            'phone'             => $row['phone'] ?? '',
            'rent_amount'       => (float)($row['rent_amount'] ?? 0),
            'rent_due_day'      => (int)($row['rent_due_day'] ?? 0),
            'landlord_name'     => $row['landlord_name'] ?? '',
            'landlord_phone'    => $row['landlord_phone'] ?? '',
            'other_materials'   => $row['other_materials'] ?? '',
        ];
    }

    /**
     * The hub-sheet fields of migration 126, validated once for both create and
     * update. Same `$requireAll` contract as the operator controller's: absent
     * means "leave it" on update, "default it" on create.
     */
    private function profileFields(array $body, bool $requireAll, int $tenantId): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach ([
            'address', 'taluk', 'district', 'tcoa_incharge',
            'eb_service_number', 'phone', 'landlord_name', 'landlord_phone',
            'other_materials',
        ] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }

        // Both hub numbers are optional, but a number that is given has to be
        // one that dials — see helpers/Phone.php.
        foreach (['phone' => 'Hub phone', 'landlord_phone' => 'Landlord phone'] as $f => $label) {
            if (isset($out[$f])) $out[$f] = Phone::optional($out[$f], $label);
        }

        if ($take('rent_amount')) {
            $raw = $body['rent_amount'] ?? 0;
            if (!is_numeric($raw)) Response::error('Rent must be numeric', 422);
            $amt = (float)$raw;
            if (!is_finite($amt) || $amt < 0 || $amt > 9_999_999_999.99) {
                Response::error('Rent must be finite, non-negative, and within the supported limit', 422);
            }
            $out['rent_amount'] = round($amt, 2);
        }

        if ($take('rent_due_day')) {
            $input = $body['rent_due_day'] ?? 0;
            if (filter_var($input, FILTER_VALIDATE_INT) === false) {
                Response::error('Rent due day must be a whole number', 422);
            }
            $day = (int)$input;
            // 0 spells "not set". 29-31 are allowed and simply do not occur in
            // every month; that is the landlord's arrangement, not ours to
            // second-guess by rejecting it.
            if ($day < 0 || $day > 31) Response::error('Rent due day must be between 1 and 31', 422);
            $out['rent_due_day'] = $day;
        }

        if ($take('state')) {
            // Most hubs are in Tamil Nadu and four are across the Andhra border,
            // so the default is a convenience, not an assumption.
            $state = trim((string)($body['state'] ?? ''));
            $out['state'] = $state !== '' ? $state : 'Tamil Nadu';
        }

        if ($take('technician_id')) {
            $input = $body['technician_id'] ?? 0;
            if (filter_var($input, FILTER_VALIDATE_INT) === false || (int)$input < 0) {
                Response::error('technician_id must be a non-negative integer', 422);
            }
            $empId = (int)$input;
            if ($empId > 0) {
                $emp = Database::fetch(
                    'SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$empId, $tenantId]
                );
                if (!$emp) Response::error('Technician is not a known employee', 422);
            }
            $out['technician_id'] = max(0, $empId);
        }

        return $out;
    }

    /**
     * One technician-to-hub link, written from whichever end names it.
     *
     * There were two. HR posts a technician to a hub by setting
     * `employees.hub_id`, and that is what the hub's "Technicians posted here"
     * reads. The hub form names a technician by setting `hubs.technician_id`,
     * which is read by nothing but the hub's own row — so a technician chosen
     * while creating a hub was saved, and then appeared nowhere on the hub.
     *
     * Choosing a technician on the hub now posts them to it, which is the same
     * assignment HR makes and the same column it writes. The two screens are
     * two doors onto one relationship rather than two relationships.
     *
     * Deliberately one-way: clearing the hub's technician clears the hub's own
     * pointer and leaves `employees.hub_id` alone. Where somebody works is HR's
     * record, and a hub that stops naming its lead has not sent anybody home.
     */
    private function postTechnicianToHub(int $hubId, int $technicianId, int $tenantId): void
    {
        if ($hubId <= 0 || $technicianId <= 0) return;

        Database::execute(
            'UPDATE employees SET hub_id = ?, updated_at = NOW()
              WHERE id = ? AND tenant_id = ? AND (hub_id IS NULL OR hub_id <> ?)',
            [$hubId, $technicianId, $tenantId, $hubId]
        );
    }
}
