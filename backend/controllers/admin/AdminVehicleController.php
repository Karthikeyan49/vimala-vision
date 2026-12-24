<?php
declare(strict_types=1);

/**
 * MP TV v2 §3.5 — company vehicles and their movements.
 *
 * Deliberately shaped like AdminMachineMovementController: a vehicle is out when
 * its last trip has no `returned_at`, exactly as a machine is out when its last
 * movement was a check-out. One mental model for "who has the company's kit".
 *
 * GET    /admin/vehicles                    — list (status, hub_id, search)
 * POST   /admin/vehicles                    — add
 * GET    /admin/vehicles/{id}               — one vehicle + its trip history
 * PUT    /admin/vehicles/{id}               — update
 * DELETE /admin/vehicles/{id}               — permanently delete only if never used
 * GET    /admin/vehicles/movements          — every trip, newest first
 * GET    /admin/vehicles/movements/open     — what is out right now
 * POST   /admin/vehicles/movements          — take a vehicle out
 * POST   /admin/vehicles/movements/{id}/return — bring it back
 * GET    /admin/vehicles/{id}/maintenance   — service history, newest first
 * POST   /admin/vehicles/{id}/maintenance   — record a service, and move the schedule on
 */
class AdminVehicleController
{
    /** Split so the list count can skip the select list — see ListQuery. */
    private const SELECT_COLUMNS = "v.*, h.name AS hub_name,
               m.id AS open_movement_id, m.taken_at AS out_since,
               e.name AS driver_name";

    private const FROM_BASE = "FROM vehicles v
          LEFT JOIN hubs h ON h.id = v.hub_id AND h.tenant_id = v.tenant_id
          -- The open trip, if there is one. LEFT JOIN on returned_at IS NULL
          -- rather than a subquery so 'is it out' and 'who has it' come back in
          -- the same row; a vehicle can only have one open trip (enforced below).
          LEFT JOIN vehicle_movements m
                 ON m.vehicle_id = v.id AND m.tenant_id = v.tenant_id AND m.returned_at IS NULL
          LEFT JOIN employees e ON e.id = m.employee_id AND e.tenant_id = v.tenant_id";

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'registration' => 'v.registration',
        'code'         => 'v.vehicle_code',
        'make'         => 'v.make',
        'model'        => 'v.model',
        'hub'          => 'h.name',
        'status'       => 'v.status',
        'created'      => 'v.created_at',
        // Every remaining column on the fleet list. The papers and the
        // service date are the whole reason somebody opens this page —
        // "what is due next" is a sort, and it could not be asked.
        'vehicle_type' => 'v.vehicle_type',
        'insurance'    => 'v.insurance_expiry',
        'fitness'      => 'v.fitness_expiry',
        // `next_maintenance_date` is the column; the list heads the column
        // "Next service", which is what the fleet calls it.
        'next_service' => 'v.next_maintenance_date',
        // Out-or-in is the open trip, not a column of its own: m.id is NULL
        // while a vehicle is in, so ordering on it groups the two states.
        'out'          => 'm.id',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::FROM_BASE . ' WHERE v.tenant_id = ?';
        $params   = [$tenantId];

        // §6 — "Add Vehicle" picks from what has been bought and not yet set
        // up, rather than asking for a registration somebody already typed on
        // the purchase.
        if ($request->query('awaiting') === '1' && self::hasMaintenanceColumns()) {
            $sql .= ' AND v.inwarded_at IS NULL';
        }
        if ($s = $request->query('status'))  { $sql .= ' AND v.status = ?';  $params[] = (string)$s; }
        if ($h = $request->query('hub_id'))  { $sql .= ' AND v.hub_id = ?';  $params[] = (int)$h; }
        // A vehicle bought on a purchase is created `on_order`: it has no plate
        // and has not arrived, so it is not part of the fleet yet — it lives on
        // its purchase request until received. The fleet list and the purchase
        // line-item picker pass this so an unreceived placeholder does not show
        // up as a real vehicle to look at or to buy against.
        if ($request->query('exclude_on_order') === '1') { $sql .= " AND v.status <> 'on_order'"; }
        if ($q = $request->query('search')) {
            $sql .= ' AND (v.registration LIKE ? OR v.vehicle_code LIKE ? OR v.make LIKE ? OR v.model LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, self::SELECT_COLUMNS, $sql, $params, self::SORTABLE, 'id',
            'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE v.id = ? AND v.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Vehicle not found', 404);

        $data = $this->format($row);
        $data['movements'] = array_map([$this, 'formatMovement'], Database::fetchAll(
            "SELECT vm.*, e.name AS employee_name, t.ticket_number
               FROM vehicle_movements vm
               LEFT JOIN employees e ON e.id = vm.employee_id AND e.tenant_id = vm.tenant_id
              LEFT JOIN tickets   t ON t.id = vm.ticket_id   AND t.tenant_id = vm.tenant_id
              WHERE vm.vehicle_id = ? AND vm.tenant_id = ?
              ORDER BY vm.taken_at ASC, vm.id ASC",
            [$id, $tenantId]
        ));

        $data['usage']     = $this->usage($id, $tenantId);
        $data['documents'] = self::docs()->status($id, $tenantId);

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        // Two ways in, the same split as an asset (AdminMachineController). The
        // normal inward is a vehicle physically here: its registration is known
        // and compulsory. `awaiting_receipt` is one ordered but not yet arrived —
        // its number plate is captured at receiving (migration 172), so a Make or
        // a Model is enough to label it, and it lands `on_order`.
        $awaiting     = !empty($body['awaiting_receipt']);
        $registration = strtoupper(trim((string)($body['registration'] ?? '')));
        $make         = trim((string)($body['make']  ?? ''));
        $model        = trim((string)($body['model'] ?? ''));

        if ($awaiting) {
            if ($make === '' && $model === '') Response::error('Give the vehicle a Make or a Model', 422);
        } else {
            if ($registration === '') Response::error('Registration number is required', 422);
        }

        if ($registration !== '') {
            $dup = Database::fetch(
                'SELECT id FROM vehicles WHERE registration = ? AND tenant_id = ? LIMIT 1',
                [$registration, $tenantId]
            );
            if ($dup) Response::error('A vehicle with this registration already exists', 409);
        }

        $type = (string)($body['vehicle_type'] ?? 'bike');
        if (!in_array($type, Mptv::VEHICLE_TYPES, true)) $type = 'bike';
        $status = $awaiting ? 'on_order' : (string)($body['status'] ?? 'active');
        if (!$awaiting && !in_array($status, Mptv::VEHICLE_STATUSES, true)) $status = 'active';

        $hubId = $this->integer($body['hub_id'] ?? 0, 'hub_id', 0, 2147483647);
        if ($hubId > 0) Mptv::requireHub($hubId, $tenantId);

        $fields = [
            'tenant_id'    => $tenantId,
            // NULL, not '': an ordered vehicle has no plate yet, and the unique
            // index tolerates any number of NULLs but not two ''s.
            'registration' => $registration !== '' ? $registration : null,
            'make'         => $make,
            'model'        => $model,
            'vehicle_type' => $type,
            'hub_id'       => $hubId,
            'status'       => $status,
            'notes'        => trim((string)($body['notes'] ?? '')),
        ];

        // Migration 142 — a van needs servicing exactly as a GPON node does, on
        // the same scale and stamped by the same helper, so the two cannot
        // report differently. A vehicle added straight from this page is set up
        // as it is created, so it counts as inwarded. An awaiting-receipt one is
        // booked in later, at receiving, which is what stamps this.
        if (self::hasMaintenanceColumns() && !$awaiting) {
            $fields += $this->maintenanceFields($body, []);
            $fields['inwarded_at'] = date('Y-m-d H:i:s');
        }
        $fields += $this->paperFields($body, true);
        $fields += $this->priceFields($body, true);

        // The ITEM this unit is one of. Siblings share it, so the Items page can
        // name every row with one ITM number whatever kind it is, while the
        // per-unit AST/STK/VEH code goes on identifying the thing itself.
        // Blank on a server that has not run migration 183 — see nextItemCode.
        $itemCode = Mptv::vehicleItemCode(
            $tenantId, (string)($fields['make'] ?? ''), (string)($fields['model'] ?? '')
        );
        if ($itemCode !== '') $fields['item_code'] = $itemCode;

        [$id] = Mptv::insertWithCode('vehicles', 'vehicle_code', 'VEH', $tenantId, $fields);

        Response::success($this->fetchOne($id, $tenantId), 'Vehicle added', 201);
    }

    public function update(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $vehicle = Database::fetch('SELECT * FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$vehicle) Response::error('Vehicle not found', 404);

        $updates = [];
        foreach (['make', 'model', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (isset($body['registration'])) {
            $reg = strtoupper(trim((string)$body['registration']));
            if ($reg === '') Response::error('Registration cannot be empty', 422);
            $dup = Database::fetch(
                'SELECT id FROM vehicles WHERE registration = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                [$reg, $tenantId, $id]
            );
            if ($dup) Response::error('A vehicle with this registration already exists', 409);
            $updates['registration'] = $reg;
        }
        if (isset($body['vehicle_type']) && in_array($body['vehicle_type'], Mptv::VEHICLE_TYPES, true)) {
            $updates['vehicle_type'] = $body['vehicle_type'];
        }
        if (isset($body['status']) && in_array($body['status'], Mptv::VEHICLE_STATUSES, true)) {
            if ($body['status'] === 'retired') {
                $openTrip = Database::count(
                    'SELECT COUNT(*) AS cnt FROM vehicle_movements WHERE vehicle_id = ? AND tenant_id = ? AND returned_at IS NULL',
                    [$id, $tenantId]
                );
                if ($openTrip > 0) Response::error('Return this vehicle before making it inactive.', 409);
            }
            $updates['status'] = $body['status'];
        }
        if (array_key_exists('hub_id', $body)) {
            $hubId = $this->integer($body['hub_id'], 'hub_id', 0, 2147483647);
            if ($hubId > 0) Mptv::requireHub($hubId, $tenantId);
            $updates['hub_id'] = $hubId;
        }

        $updates += $this->paperFields($body, false);
        $updates += $this->priceFields($body, false);

        if (self::hasMaintenanceColumns()) {
            $updates += $this->maintenanceFields($body, $vehicle);

            // §6 — the operational set-up happens here, so completing it is what
            // marks the vehicle inwarded. A vehicle bought through a purchase
            // arrives with this empty and appears on "waiting to be set up"
            // until somebody fills it in.
            // The status is left alone on purpose: receiving is what made the
            // vehicle active, and setting up its service schedule is not a
            // reason to change where it is in its life.
            if (($vehicle['inwarded_at'] ?? null) === null && $updates) {
                $updates['inwarded_at'] = date('Y-m-d H:i:s');
            }
        }

        if ($updates) Database::update('vehicles', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        Response::success($this->fetchOne($id, $tenantId), 'Vehicle updated');
    }

    public function destroy(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId = Database::tenantId();

        try {
            InventoryDeletionGuard::assertVehicleUnused($id, $tenantId);
            Database::execute('DELETE FROM vehicles WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        } catch (AppException $e) {
            Response::error($e->getMessage(), $e->getCode());
        } catch (Throwable $e) {
            error_log('[Vehicle delete] ' . $e->getMessage());
            Response::error('This vehicle is linked to other data. Make it inactive instead.', 409);
        }

        Response::success(null, 'Unused vehicle permanently deleted');
    }

    // ── Movements ────────────────────────────────────────────────────────────

    public function movements(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql = "SELECT vm.*, v.registration, v.vehicle_code, e.name AS employee_name, t.ticket_number
                  FROM vehicle_movements vm
                  JOIN vehicles  v ON v.id = vm.vehicle_id  AND v.tenant_id = vm.tenant_id
                  LEFT JOIN employees e ON e.id = vm.employee_id AND e.tenant_id = vm.tenant_id
                  LEFT JOIN tickets   t ON t.id = vm.ticket_id   AND t.tenant_id = vm.tenant_id
                 WHERE vm.tenant_id = ?";
        $params = [$tenantId];

        // §5 — a technician sees their own trips, not the company's.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND vm.employee_id = ?';
            $params[] = $ownId;
        }
        if ($v = $request->query('vehicle_id'))  { $sql .= ' AND vm.vehicle_id = ?';  $params[] = (int)$v; }
        if ($e = $request->query('employee_id')) { $sql .= ' AND vm.employee_id = ?'; $params[] = (int)$e; }
        if ($request->query('open') === '1')     { $sql .= ' AND vm.returned_at IS NULL'; }

        $sql .= ' ORDER BY vm.taken_at DESC';
        Response::success(array_map([$this, 'formatMovement'], Database::fetchAll($sql, $params)));
    }

    public function takeOut(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $vehicleId  = $this->integer($body['vehicle_id'] ?? null, 'vehicle_id', 1, 2147483647);
        $employeeId = $this->integer($body['employee_id'] ?? null, 'employee_id', 1, 2147483647);

        $vehicle = Database::fetch('SELECT id, registration, status FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1', [$vehicleId, $tenantId]);
        if (!$vehicle) Response::error('Vehicle not found', 404);
        if ($vehicle['status'] !== 'active') {
            Response::error('This vehicle is ' . str_replace('_', ' ', (string)$vehicle['status']) . ' and cannot be taken out.', 409);
        }

        // One open trip per vehicle. Without this the ledger cannot answer "who
        // has it" — two open rows and the question has two answers.
        $open = Database::fetch(
            "SELECT vm.id, e.name AS employee_name
               FROM vehicle_movements vm
               LEFT JOIN employees e ON e.id = vm.employee_id AND e.tenant_id = vm.tenant_id
              WHERE vm.vehicle_id = ? AND vm.tenant_id = ? AND vm.returned_at IS NULL LIMIT 1",
            [$vehicleId, $tenantId]
        );
        if ($open) {
            Response::error(
                $vehicle['registration'] . ' is already out with ' . ($open['employee_name'] ?: 'someone') . '.',
                409
            );
        }

        // §5 — movements() already narrows the READ to a technician's own trips,
        // so the write has to agree: `employee_id` is a plain integer in the body
        // and without this a technician can book a vehicle out in a colleague's
        // name, which is also what the "one open trip per vehicle" rule above
        // then holds against that colleague. Managers and admins are unscoped.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && $employeeId !== $ownId) {
            Response::error('You can only take a vehicle out in your own name', 403);
        }

        $employee = Database::fetch('SELECT id, status FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$employeeId, $tenantId]);
        if (!$employee) Response::error('Employee not found', 404);
        if ($employee['status'] !== 'active') Response::error('That employee is inactive', 409);

        $ticketId = $this->integer($body['ticket_id'] ?? 0, 'ticket_id', 0, 2147483647);
        if ($ticketId > 0) {
            $t = Database::fetch('SELECT id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$ticketId, $tenantId]);
            if (!$t) Response::error('Ticket not found', 404);
        }

        $takenAt = trim((string)($body['taken_at'] ?? '')) ?: date('Y-m-d H:i:s');
        $this->dateTime($takenAt, 'taken_at');
        $odometerStart = $body['odometer_start'] ?? null;
        if ($odometerStart !== null && $odometerStart !== '') {
            $odometerStart = $this->integer($odometerStart, 'odometer_start', 0, 2147483647);
        } else {
            $odometerStart = null;
        }

        $id = Database::insert('vehicle_movements', [
            'tenant_id'      => $tenantId,
            'vehicle_id'     => $vehicleId,
            'employee_id'    => $employeeId,
            'ticket_id'      => $ticketId > 0 ? $ticketId : null,
            'purpose'        => trim((string)($body['purpose'] ?? '')),
            'destination'    => trim((string)($body['destination'] ?? '')),
            'taken_at'       => $takenAt,
            'odometer_start' => $odometerStart,
            'notes'          => trim((string)($body['notes'] ?? '')),
        ]);

        Response::success($this->fetchMovement($id, $tenantId), 'Vehicle taken out', 201);
    }

    public function bringBack(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Trip ID', 1, 2147483647);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $movement = Database::fetch('SELECT * FROM vehicle_movements WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$movement) Response::error('Trip not found', 404);

        // A trip id is a plain integer, so without this a technician can close a
        // colleague's open trip and stamp it with an odometer reading they never
        // drove — the distance every vehicle report sums. 404 rather than 403 so
        // the refusal does not confirm somebody else's trip exists.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$movement['employee_id'] !== $ownId) {
            Response::error('Trip not found', 404);
        }

        if (!empty($movement['returned_at'])) Response::error('This trip is already closed.', 409);

        $endInput = $body['odometer_end'] ?? null;
        $end = $endInput !== null && $endInput !== ''
            ? $this->integer($endInput, 'odometer_end', 0, 2147483647)
            : null;
        $start = $movement['odometer_start'] !== null ? (int)$movement['odometer_start'] : null;
        // A reading that went backwards is a typo, and accepting it would put a
        // negative distance into every report that sums these.
        if ($end !== null && $start !== null && $end < $start) {
            Response::error('Closing odometer (' . $end . ') is below the opening reading (' . $start . ').', 422);
        }

        $returnedAt = trim((string)($body['returned_at'] ?? '')) ?: date('Y-m-d H:i:s');
        $this->dateTime($returnedAt, 'returned_at');
        if (strtotime($returnedAt) < strtotime((string)$movement['taken_at'])) {
            Response::error('returned_at cannot precede taken_at', 422);
        }

        Database::update('vehicle_movements', [
            'returned_at'  => $returnedAt,
            'odometer_end' => $end,
            'notes'        => trim((string)($body['notes'] ?? (string)$movement['notes'])),
        ], ['id' => $id, 'tenant_id' => $tenantId]);

        Response::success($this->fetchMovement($id, $tenantId), 'Vehicle returned');
    }

    // ── Maintenance history (migration 182) ──────────────────────────────────

    /**
     * What kind of visit to the garage this was.
     *
     * Kept here rather than on Mptv because nothing else asks: a machine's
     * servicing is scheduled, not typed up afterwards. `routine` is a service
     * that was due, `repair` is one that was not, and `inspection` is an FC or
     * pollution check — a visit that produces a certificate and no work.
     */
    private const SERVICE_TYPES = ['routine', 'repair', 'inspection'];

    /**
     * Every service this vehicle has had, newest first.
     *
     * Migration 182 exists because `vehicles.last_maintenance_date` is one date
     * that the next service overwrites — it says a van was serviced in March and
     * nothing about the two services before it. This is the record; the 142
     * columns remain the schedule.
     */
    public function maintenance(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId = Database::tenantId();

        // Newest first is the order the detail card renders in — a service
        // history is read from the last visit backwards, not from the first.
        $rows = Database::fetchAll(
            "SELECT vm.*
               FROM mptv_vehicle_maintenance vm
              WHERE vm.vehicle_id = ? AND vm.tenant_id = ?
              ORDER BY vm.service_date DESC, vm.id DESC",
            [$id, $tenantId]
        );

        Response::success(array_map([$this, 'formatMaintenance'], $rows));
    }

    /**
     * Record a service AND move the schedule on.
     *
     * The two are one action, not two: a service that is filed without moving
     * `next_maintenance_date` leaves the van showing as overdue after it has
     * just come back from the garage, and a schedule moved without a history row
     * is the exact hole migration 182 was written to close. Hence the
     * transaction — neither half is allowed to land alone.
     */
    public function storeMaintenance(Request $request): void
    {
        $vehicleId = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId  = Database::tenantId();
        $body      = $request->body();

        // SELECT * — the 142 columns are read below and a server that has not
        // run that migration does not have them to name.
        $vehicle = Database::fetch('SELECT * FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1', [$vehicleId, $tenantId]);
        if (!$vehicle) Response::error('Vehicle not found', 404);

        // A service without a date cannot be ordered, cannot be reported on, and
        // cannot move the schedule — so it is the one compulsory field.
        $serviceDate = $this->nullableDate($body['service_date'] ?? null);
        if ($serviceDate === null) Response::error('Service date is required', 422);

        $serviceType = trim((string)($body['service_type'] ?? '')) ?: 'routine';
        if (!in_array($serviceType, self::SERVICE_TYPES, true)) {
            Response::error('Service type must be routine, repair or inspection', 422);
        }

        // Same shape as odometer_start on a trip: blank means nobody wrote the
        // reading down, which is NULL and not zero.
        $odometer = $body['odometer'] ?? null;
        $odometer = ($odometer !== null && $odometer !== '')
            ? $this->integer($odometer, 'odometer', 0, 2147483647)
            : null;

        $cost = $body['cost'] ?? null;
        if ($cost === null || $cost === '') {
            $cost = 0.0;
        } elseif (!is_numeric($cost)) {
            Response::error('Cost must be a number', 422);
        } else {
            $cost = round((float)$cost, 2);
            if ($cost < 0) Response::error('Cost cannot be negative', 422);
        }

        $row = [
            'tenant_id'    => $tenantId,
            'vehicle_id'   => $vehicleId,
            'service_date' => $serviceDate,
            'service_type' => $serviceType,
            'odometer'     => $odometer,
            'garage'       => trim((string)($body['garage'] ?? '')),
            'cost'         => $cost,
            'notes'        => trim((string)($body['notes'] ?? '')),
            'created_by'   => (int)($request->user['user_id'] ?? 0) ?: null,
        ];

        // Everything above can still answer 422; nothing below may, because a
        // Response inside the transaction would exit without committing it.
        Database::beginTransaction();
        try {
            $id = Database::insert('mptv_vehicle_maintenance', $row);

            // CASCADE C11, and the 142 columns stay authoritative: the due date
            // is recomputed by the same helper that stamps a machine and a
            // freshly added vehicle, from the vehicle's OWN frequency. A second
            // scheme here would let the vehicle page and the overdue dashboard
            // disagree about the same van.
            //
            // Guarded like store() and update(): a build that reaches a server
            // ahead of migration 142 should cost the schedule, not the history.
            //
            // The posted date is taken as the latest service, exactly as a date
            // typed into the vehicle form is — this endpoint records the visit
            // that just happened, and the form remains the way to correct one.
            if (self::hasMaintenanceColumns()) {
                $required = !empty($vehicle['maintenance_required']);
                $freq     = (string)($vehicle['maintenance_frequency'] ?? 'monthly');
                if (!in_array($freq, Mptv::MAINTENANCE_FREQUENCIES, true)) $freq = 'monthly';

                Database::update('vehicles', [
                    'last_maintenance_date' => $serviceDate,
                    'next_maintenance_date' => Mptv::nextMaintenanceDate($required, $serviceDate, $freq),
                ], ['id' => $vehicleId, 'tenant_id' => $tenantId]);
            }

            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[Vehicle] maintenance store failed: ' . $e->getMessage());
            Response::error('Failed to record the service', 500);
        }

        Response::success($this->fetchMaintenance($id, $tenantId), 'Service recorded', 201);
    }

    private function fetchMaintenance(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT * FROM mptv_vehicle_maintenance WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        return $row ? $this->formatMaintenance($row) : [];
    }

    private function formatMaintenance(array $row): array
    {
        return [
            'id'           => (int)$row['id'],
            'vehicle_id'   => (int)$row['vehicle_id'],
            'service_date' => $row['service_date'],
            'service_type' => $row['service_type'],
            // NULL stays NULL: "no reading was taken" and "the clock read 0" are
            // different answers, and only one of them is ever true.
            'odometer'     => $row['odometer'] !== null ? (int)$row['odometer'] : null,
            'garage'       => (string)$row['garage'],
            'cost'         => (float)$row['cost'],
            'notes'        => $row['notes'],
            'created_by'   => $row['created_by'] !== null ? (int)$row['created_by'] : null,
            'created_at'   => $row['created_at'],
        ];
    }

    // ── Insurance and fitness records (migration 161) ──────────────────────

    /** Record the current insurance without granting access to full editing. */
    public function storeInsurance(Request $request): void
    {
        $vehicleId = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId  = Database::tenantId();
        $body      = $request->body();

        $this->requireVehicle($vehicleId, $tenantId);
        $this->requirePaperColumns();

        $expiry = $this->nullableDate($body['insurance_expiry'] ?? null);
        if ($expiry === null) Response::error('Insurance expiry date is required', 422);

        Database::update('vehicles', [
            'insurance_provider'  => trim((string)($body['insurance_provider'] ?? '')),
            'insurance_company'   => trim((string)($body['insurance_company'] ?? '')),
            'insurance_policy_no' => trim((string)($body['insurance_policy_no'] ?? '')),
            'insurance_expiry'    => $expiry,
        ], ['id' => $vehicleId, 'tenant_id' => $tenantId]);

        Response::success($this->fetchOne($vehicleId, $tenantId), 'Insurance recorded');
    }

    /** Record the fitness-certificate expiry without exposing other fields. */
    public function storeFitness(Request $request): void
    {
        $vehicleId = $this->integer($request->param('id'), 'Vehicle ID', 1, 2147483647);
        $tenantId  = Database::tenantId();
        $body      = $request->body();

        $this->requireVehicle($vehicleId, $tenantId);
        $this->requirePaperColumns();

        $expiry = $this->nullableDate($body['fitness_expiry'] ?? null);
        if ($expiry === null) Response::error('FC expiry date is required', 422);

        Database::update('vehicles', [
            'fitness_expiry' => $expiry,
        ], ['id' => $vehicleId, 'tenant_id' => $tenantId]);

        Response::success($this->fetchOne($vehicleId, $tenantId), 'FC recorded');
    }

    // ── internals ────────────────────────────────────────────────────────────

    private function requireVehicle(int $id, int $tenantId): void
    {
        $vehicle = Database::fetch(
            'SELECT id FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$vehicle) Response::error('Vehicle not found', 404);
    }

    private function requirePaperColumns(): void
    {
        if (!self::hasPaperColumns()) {
            Response::error('Vehicle paper fields are unavailable until migration 161 is applied', 503);
        }
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE v.id = ? AND v.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function fetchMovement(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            "SELECT vm.*, v.registration, v.vehicle_code, e.name AS employee_name, t.ticket_number
               FROM vehicle_movements vm
               JOIN vehicles  v ON v.id = vm.vehicle_id AND v.tenant_id = vm.tenant_id
               LEFT JOIN employees e ON e.id = vm.employee_id AND e.tenant_id = vm.tenant_id
               LEFT JOIN tickets   t ON t.id = vm.ticket_id   AND t.tenant_id = vm.tenant_id
              WHERE vm.id = ? AND vm.tenant_id = ? LIMIT 1",
            [$id, $tenantId]
        );
        return $row ? $this->formatMovement($row) : [];
    }

    private function integer(mixed $value, string $field, int $min, int $max): int
    {
        if (filter_var($value, FILTER_VALIDATE_INT) === false) {
            Response::error("$field must be an integer", 422);
        }
        $number = (int)$value;
        if ($number < $min || $number > $max) {
            Response::error("$field must be between $min and $max", 422);
        }
        return $number;
    }

    private function dateTime(string $value, string $field): void
    {
        if (strtotime($value) === false) Response::error("$field must be a valid date and time", 422);
    }

    /**
     * The maintenance trio, recomputed together.
     *
     * Identical to the machines rule (CASCADE C11) and deliberately so: change
     * any one of required / last / frequency and the due date has to move, or
     * the vehicle keeps a date computed under a rule that no longer applies.
     * `$existing` supplies whichever of the three the caller did not send.
     */
    private function maintenanceFields(array $body, array $existing): array
    {
        $touched = array_key_exists('maintenance_required', $body)
                || array_key_exists('last_maintenance_date', $body)
                || array_key_exists('maintenance_frequency', $body);
        if (!$touched) return [];

        $required = array_key_exists('maintenance_required', $body)
            ? (!empty($body['maintenance_required']) ? 1 : 0)
            : (int)($existing['maintenance_required'] ?? 0);

        $last = array_key_exists('last_maintenance_date', $body)
            ? $this->nullableDate($body['last_maintenance_date'])
            : ($existing['last_maintenance_date'] ?? null);

        $freq = array_key_exists('maintenance_frequency', $body)
            ? (string)$body['maintenance_frequency']
            : (string)($existing['maintenance_frequency'] ?? 'monthly');
        if (!in_array($freq, Mptv::MAINTENANCE_FREQUENCIES, true)) $freq = 'monthly';

        return [
            'maintenance_required'  => $required,
            'maintenance_frequency' => $freq,
            'last_maintenance_date' => $last,
            'next_maintenance_date' => Mptv::nextMaintenanceDate((bool)$required, $last, $freq),
        ];
    }

    /** '' and null both mean "not set"; anything else must be a real date. */
    private function nullableDate(mixed $value): ?string
    {
        $v = trim((string)($value ?? ''));
        if ($v === '') return null;
        $d = DateTimeImmutable::createFromFormat('!Y-m-d', $v);
        if (!$d || $d->format('Y-m-d') !== $v) {
            Response::error('Dates must be a real date in YYYY-MM-DD form', 422);
        }
        return $v;
    }

    /**
     * Has migration 142 run here?
     *
     * Vehicles is opened to log a van out before a job, so a build that arrives
     * ahead of its migration should cost the service schedule, not the page.
     */
    private static function hasMaintenanceColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['vehicles', 'maintenance_required']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Vehicle] maintenance column probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private function format(array $row): array
    {
        return [
            'id'           => (int)$row['id'],
            'vehicle_code' => $row['vehicle_code'],
            // The item this vehicle belongs to. '' until migration 183.
            'item_code'    => (string)($row['item_code'] ?? ''),
            'registration' => $row['registration'],
            'make'         => $row['make'],
            'model'        => $row['model'],
            'vehicle_type' => $row['vehicle_type'],
            'hub_id'       => (int)$row['hub_id'],
            'hub_name'     => $row['hub_name'] ?? null,
            'status'       => $row['status'],
            'notes'        => $row['notes'],
            // Migration 142. Absent on a server that has not run it yet, which
            // is why every one of these is guarded rather than cast blindly.
            'maintenance_required'  => isset($row['maintenance_required']) ? (bool)$row['maintenance_required'] : false,
            'maintenance_frequency' => $row['maintenance_frequency'] ?? 'monthly',
            'last_maintenance_date' => $row['last_maintenance_date'] ?? null,
            'next_maintenance_date' => $row['next_maintenance_date'] ?? null,
            'purchase_request_id'   => isset($row['purchase_request_id']) && $row['purchase_request_id'] !== null
                                         ? (int)$row['purchase_request_id'] : null,
            'purchased_on'          => $row['purchased_on'] ?? null,
            'inwarded_at'           => $row['inwarded_at'] ?? null,
            // Migration 161 — the papers. Guarded like the 142 columns above:
            // a build can reach a database that has not run the migration, and
            // a blank field is better than a 500 on the fleet list.
            // Migration 168 — guarded like everything else that arrived late.
            'unit_price' => isset($row['unit_price']) ? (float)$row['unit_price'] : 0.0,
            'hsn_code'   => (string)($row['hsn_code'] ?? ''),
            'gst_rate'   => isset($row['gst_rate']) && $row['gst_rate'] !== null ? (float)$row['gst_rate'] : null,
            'insurance_provider'  => (string)($row['insurance_provider'] ?? ''),
            'insurance_company'   => (string)($row['insurance_company'] ?? ''),
            'insurance_policy_no' => (string)($row['insurance_policy_no'] ?? ''),
            'insurance_expiry'    => $row['insurance_expiry'] ?? null,
            'fitness_expiry'      => $row['fitness_expiry'] ?? null,
            // Derived, never stored — the ledger is the truth about where it is.
            'is_out'       => !empty($row['open_movement_id']),
            'driver_name'  => $row['driver_name'] ?? null,
            'out_since'    => $row['out_since'] ?? null,
            'created_at'   => $row['created_at'],
        ];
    }

    /**
     * How far this vehicle has actually run, and how hard it is worked.
     *
     * Summed from the movement ledger rather than read off a column: migration
     * 121 records the odometer at BOTH ends of every trip, so the distance is
     * already a fact the system holds — it had simply never been added up.
     *
     * Trips with only one reading contribute nothing to the distance and are
     * counted separately, because a fleet where half the trips are unmeasured
     * should say so rather than quietly report half the kilometres as the
     * total. `highest_reading` is the last odometer anybody wrote down, which
     * is what a workshop asks for when scheduling the next service.
     */
    private function usage(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            "SELECT COUNT(*) AS trips,
                    SUM(CASE WHEN vm.odometer_start IS NOT NULL AND vm.odometer_end IS NOT NULL
                                  AND vm.odometer_end >= vm.odometer_start
                             THEN vm.odometer_end - vm.odometer_start ELSE 0 END) AS km,
                    SUM(CASE WHEN vm.odometer_start IS NULL OR vm.odometer_end IS NULL
                             THEN 1 ELSE 0 END) AS unmeasured,
                    GREATEST(COALESCE(MAX(vm.odometer_end), 0),
                             COALESCE(MAX(vm.odometer_start), 0)) AS highest_reading,
                    SUM(CASE WHEN vm.taken_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
                                  AND vm.odometer_start IS NOT NULL AND vm.odometer_end IS NOT NULL
                                  AND vm.odometer_end >= vm.odometer_start
                             THEN vm.odometer_end - vm.odometer_start ELSE 0 END) AS km_30d,
                    MAX(vm.taken_at) AS last_taken
               FROM vehicle_movements vm
              WHERE vm.vehicle_id = ? AND vm.tenant_id = ?",
            [$id, $tenantId]
        );

        return [
            'trips'           => (int)($row['trips'] ?? 0),
            'km'              => (int)($row['km'] ?? 0),
            // Named for what it is. "3 trips had no reading" is the caveat on
            // the number above it, not a footnote to be dropped.
            'unmeasured_trips' => (int)($row['unmeasured'] ?? 0),
            'highest_reading' => (int)($row['highest_reading'] ?? 0) ?: null,
            'km_30d'          => (int)($row['km_30d'] ?? 0),
            'last_taken'      => $row['last_taken'] ?? null,
        ];
    }

    /**
     * Insurance and fitness, when migration 161 has run.
     *
     * Dates are nullable and a blank clears them: "we do not know when this
     * expires" is a real answer, and forcing a date would get a made-up one.
     */
    private function paperFields(array $body, bool $forInsert): array
    {
        if (!self::hasPaperColumns()) return [];

        $out  = [];
        $take = static fn (string $key): bool => $forInsert || array_key_exists($key, $body);

        foreach (['insurance_provider', 'insurance_company', 'insurance_policy_no'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }
        foreach (['insurance_expiry', 'fitness_expiry'] as $f) {
            if (!$take($f)) continue;
            $raw = trim((string)($body[$f] ?? ''));
            if ($raw === '') { $out[$f] = null; continue; }
            $d = DateTime::createFromFormat('Y-m-d', $raw);
            // createFromFormat accepts 2026-02-31 and rolls it forward, so the
            // round trip is the actual check.
            if (!$d || $d->format('Y-m-d') !== $raw) {
                Response::error(str_replace('_', ' ', $f) . ' must be a real date in YYYY-MM-DD form', 422);
            }
            $out[$f] = $raw;
        }
        return $out;
    }

    /**
     * Price and the two tax fields — migration 168.
     *
     * The same shape `products` and `machines` already use, so the Items page
     * can ask all three kinds the same two questions and get comparable
     * answers. `gst_rate` is NULL when nothing was typed and NEVER 0: NULL
     * falls back to the tenant default at print time, whereas a stored 0 would
     * print a tax invoice showing no tax and look finished.
     */
    private function priceFields(array $body, bool $forInsert): array
    {
        if (!self::hasPriceColumns()) return [];

        $out  = [];
        $take = static fn (string $key): bool => $forInsert || array_key_exists($key, $body);

        if ($take('unit_price')) {
            $raw = $body['unit_price'] ?? null;
            if ($raw === null || $raw === '') {
                $out['unit_price'] = 0;
            } elseif (!is_numeric($raw)) {
                Response::error('Unit price must be a number', 422);
            } else {
                $price = (float)$raw;
                if ($price < 0) Response::error('Unit price cannot be negative', 422);
                $out['unit_price'] = round($price, 2);
            }
        }
        if ($take('hsn_code')) {
            $hsn = strtoupper(trim((string)($body['hsn_code'] ?? '')));
            if ($hsn !== '' && !preg_match('/^[0-9]{4,8}$/', $hsn)) {
                Response::error('An HSN code is 4 to 8 digits', 422);
            }
            $out['hsn_code'] = $hsn;
        }
        if ($take('gst_rate')) {
            $raw = $body['gst_rate'] ?? null;
            if ($raw === null || $raw === '') {
                $out['gst_rate'] = null;
            } elseif (!is_numeric($raw)) {
                Response::error('GST rate must be a number', 422);
            } else {
                $rate = (float)$raw;
                if ($rate < 0 || $rate > 100) Response::error('GST rate must be between 0 and 100', 422);
                $out['gst_rate'] = round($rate, 2);
            }
        }

        return $out;
    }

    /** Whether migration 168 has been applied. Probed once per request. */
    private static function hasPriceColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['vehicles', 'unit_price']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Vehicle] price column probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 161 has been applied. Probed once per request. */
    private static function hasPaperColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['vehicles', 'insurance_expiry']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Vehicle] paper column probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    // ── Documents (migration 161 note) ──────────────────────────────────────

    /**
     * The two papers a vehicle has to carry.
     *
     * Both required, because a vehicle without either is one nobody should be
     * driving. They ride the shared EntityDocuments helper, so an operator's
     * Aadhaar and a van's RC book are filed, streamed and deleted by exactly
     * the same code.
     */
    public const REQUIRED_DOCS = [
        'insurance' => 'Insurance certificate',
        'rc_book'   => 'Registration certificate (RC)',
    ];

    private static function docs(): EntityDocuments
    {
        return new EntityDocuments('vehicle', 'vehicles', self::REQUIRED_DOCS);
    }

    public function documents(Request $request): void
    {
        self::docs()->index((int)$request->param('id'), Database::tenantId());
    }

    public function uploadDocument(Request $request): void
    {
        self::docs()->upload(
            (int)$request->param('id'),
            Database::tenantId(),
            (int)($request->user['user_id'] ?? 0) ?: null
        );
    }

    public function documentFile(Request $request): void
    {
        self::docs()->file(
            (int)$request->param('id'),
            (int)$request->param('attachment_id'),
            Database::tenantId(),
            $request->query('download') === '1'
        );
    }

    public function deleteDocument(Request $request): void
    {
        self::docs()->delete(
            (int)$request->param('id'),
            (int)$request->param('attachment_id'),
            Database::tenantId()
        );
    }

    private function formatMovement(array $row): array
    {
        $start = $row['odometer_start'] !== null ? (int)$row['odometer_start'] : null;
        $end   = $row['odometer_end']   !== null ? (int)$row['odometer_end']   : null;

        return [
            'id'             => (int)$row['id'],
            'vehicle_id'     => (int)$row['vehicle_id'],
            'registration'   => $row['registration']   ?? null,
            'vehicle_code'   => $row['vehicle_code']   ?? null,
            'employee_id'    => (int)$row['employee_id'],
            'employee_name'  => $row['employee_name']  ?? null,
            'ticket_id'      => $row['ticket_id'] !== null ? (int)$row['ticket_id'] : null,
            'ticket_number'  => $row['ticket_number']  ?? null,
            'purpose'        => $row['purpose'],
            'destination'    => $row['destination'],
            'taken_at'       => $row['taken_at'],
            'returned_at'    => $row['returned_at'],
            'odometer_start' => $start,
            'odometer_end'   => $end,
            // Computed, never stored (DB-NORMALIZATION Rule B).
            'distance_km'    => ($start !== null && $end !== null) ? max(0, $end - $start) : null,
            'is_open'        => empty($row['returned_at']),
            'notes'          => $row['notes'],
        ];
    }
}
