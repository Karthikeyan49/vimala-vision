<?php
declare(strict_types=1);

/**
 * Attendance boundaries — req.md §3.3, the places office staff may clock in from.
 *
 * The table has existed since migration 120 and there was never any way to put a
 * row in it. So `attendance_boundaries` sat empty, every non-technician's
 * geofence verdict came back "nothing to check against", and §3.3 was a rule
 * nobody could break because nobody could express it.
 *
 * A field technician is NOT governed by these — §3.4 judges them against their
 * own assigned hub, which is already a circle with a radius. These rows are for
 * everyone else: the office, the store, wherever the Help Desk sits.
 *
 * GET    /admin/hr/attendance/boundaries        — list
 * POST   /admin/hr/attendance/boundaries        — create
 * PUT    /admin/hr/attendance/boundaries/{id}   — update
 * DELETE /admin/hr/attendance/boundaries/{id}   — remove
 *
 * The path sits under /admin/hr/attendance on purpose: StaffAccess resolves the
 * module by prefix, so these inherit `hr_attendance` — held by L3 and admin
 * only, which is exactly §3.3's "the Owner or an L3 defines it".
 */
class AdminAttendanceBoundaryController
{
    /**
     * A phone's own position is typically accurate to 5–50 m, and worse indoors.
     * A 20 m boundary would therefore reject people who are genuinely standing
     * inside it, which trains everyone to distrust the check. 50 m is the
     * smallest radius that is about the device rather than about the building.
     */
    private const MIN_RADIUS_M = 50;

    /**
     * Beyond this the circle stops meaning "at the office" — 5 km covers a whole
     * town, and a rule that is always satisfied is not a rule.
     */
    private const MAX_RADIUS_M = 5000;

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $rows = Database::fetchAll(
            "SELECT * FROM attendance_boundaries
              WHERE tenant_id = ?
              ORDER BY status ASC, name ASC",
            [$tenantId]
        );

        Response::success(array_map([$this, 'format'], $rows));
    }

    public function store(Request $request): void
    {
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $name = trim((string)($body['name'] ?? ''));
        if ($name === '') Response::error('Give this place a name', 422);

        [$lat, $lng] = $this->requireLatLng($body);
        $radius      = $this->requireRadius($body);

        $dup = Database::fetch(
            'SELECT id FROM attendance_boundaries WHERE tenant_id = ? AND name = ? LIMIT 1',
            [$tenantId, $name]
        );
        if ($dup) Response::error('A boundary called "' . $name . '" already exists', 409);

        $id = Database::insert('attendance_boundaries', [
            'tenant_id' => $tenantId,
            'name'      => $name,
            'latitude'  => $lat,
            'longitude' => $lng,
            'radius_m'  => $radius,
            'status'    => in_array($body['status'] ?? '', ['active', 'inactive'], true)
                             ? (string)$body['status'] : 'active',
            'notes'     => trim((string)($body['notes'] ?? '')) ?: null,
        ]);

        Response::success($this->fetchOne($id, $tenantId), 'Boundary added', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $row = Database::fetch(
            'SELECT * FROM attendance_boundaries WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Boundary not found', 404);

        $updates = [];

        if (isset($body['name'])) {
            $name = trim((string)$body['name']);
            if ($name === '') Response::error('Name cannot be empty', 422);
            $dup = Database::fetch(
                'SELECT id FROM attendance_boundaries WHERE tenant_id = ? AND name = ? AND id <> ? LIMIT 1',
                [$tenantId, $name, $id]
            );
            if ($dup) Response::error('A boundary called "' . $name . '" already exists', 409);
            $updates['name'] = $name;
        }

        // Latitude and longitude move together or not at all — half a coordinate
        // is a boundary somewhere nobody intended.
        if (array_key_exists('latitude', $body) || array_key_exists('longitude', $body)) {
            [$lat, $lng] = $this->requireLatLng($body + [
                'latitude'  => $row['latitude'],
                'longitude' => $row['longitude'],
            ]);
            $updates['latitude']  = $lat;
            $updates['longitude'] = $lng;
        }

        if (array_key_exists('radius_m', $body)) {
            $updates['radius_m'] = $this->requireRadius($body);
        }

        if (isset($body['status']) && in_array($body['status'], ['active', 'inactive'], true)) {
            $updates['status'] = (string)$body['status'];
        }

        if (array_key_exists('notes', $body)) {
            $updates['notes'] = trim((string)$body['notes']) ?: null;
        }

        if ($updates) {
            $set = implode(', ', array_map(static fn(string $c): string => "`$c` = ?", array_keys($updates)));
            Database::execute(
                "UPDATE attendance_boundaries SET $set WHERE id = ? AND tenant_id = ?",
                [...array_values($updates), $id, $tenantId]
            );
        }

        Response::success($this->fetchOne($id, $tenantId), 'Boundary updated');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT id, name FROM attendance_boundaries WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Boundary not found', 404);

        /*
         * Attendance rows keep `boundary_name` as TEXT, copied at the moment of
         * the punch, so removing a boundary cannot rewrite history — last
         * month's check-ins still say where they were judged. That is why this
         * is a real delete rather than a soft one.
         *
         * Deleting the LAST active boundary is worth a warning though: from that
         * moment nobody is geofenced, silently.
         */
        $remaining = (int)(Database::fetch(
            "SELECT COUNT(*) AS c FROM attendance_boundaries
              WHERE tenant_id = ? AND status = 'active' AND id <> ?",
            [$tenantId, $id]
        )['c'] ?? 0);

        Database::execute(
            'DELETE FROM attendance_boundaries WHERE id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );

        Response::success(
            ['remaining_active' => $remaining],
            $remaining === 0
                ? 'Boundary removed. No active boundary is left, so office staff are no longer checked against anywhere.'
                : 'Boundary removed'
        );
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    /** @return array{0:float,1:float} */
    private function requireLatLng(array $body): array
    {
        $latInput = $body['latitude'] ?? null;
        $lngInput = $body['longitude'] ?? null;

        if ($latInput === null || $latInput === '' || $lngInput === null || $lngInput === '') {
            Response::error('A boundary needs a latitude and a longitude', 422);
        }
        if (!is_numeric($latInput) || !is_numeric($lngInput)) {
            Response::error('Latitude and longitude must be numeric', 422);
        }
        $lat = (float)$latInput;
        $lng = (float)$lngInput;
        if (!is_finite($lat) || !is_finite($lng)) {
            Response::error('Latitude and longitude must be finite', 422);
        }
        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
            Response::error('Those coordinates are outside the possible range', 422);
        }
        // 0,0 is in the Atlantic — always an empty field rather than a place.
        if ($lat === 0.0 && $lng === 0.0) {
            Response::error('0, 0 is not a real location — set the coordinates first', 422);
        }

        return [$lat, $lng];
    }

    private function requireRadius(array $body): int
    {
        $input = $body['radius_m'] ?? null;
        if (filter_var($input, FILTER_VALIDATE_INT) === false) {
            Response::error('The radius must be a whole number of metres', 422);
        }
        $r = (int)$input;
        if ($r < self::MIN_RADIUS_M) {
            Response::error(
                'The radius must be at least ' . self::MIN_RADIUS_M
                . ' m — a phone cannot place itself more accurately than that, so a smaller '
                . 'circle would turn people away who are genuinely inside it.',
                422
            );
        }
        if ($r > self::MAX_RADIUS_M) {
            Response::error(
                'The radius must be ' . self::MAX_RADIUS_M . ' m or less — beyond that it '
                . 'stops meaning "at this place".',
                422
            );
        }
        return $r;
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT * FROM attendance_boundaries WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'         => (int)$row['id'],
            'name'       => $row['name'],
            'latitude'   => (float)$row['latitude'],
            'longitude'  => (float)$row['longitude'],
            'radius_m'   => (int)$row['radius_m'],
            'status'     => $row['status'],
            'notes'      => $row['notes'],
            'created_at' => $row['created_at'],
            'updated_at' => $row['updated_at'] ?? null,
        ];
    }
}
