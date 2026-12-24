<?php
declare(strict_types=1);

/**
 * the business — Machine Movement Controller (req.md §6.5)
 *
 * "When a Field Technician takes a machine out for a problem, log out and in
 *  with the technician name."
 *
 * This is a two-sided ledger, not a flag. `machines.status` is kept in sync as a
 * cache (see DB-NORMALIZATION-REPORT V4) but the ledger is the record of truth.
 *
 * GET    /admin/machine-movements            — list (machine_id, employee_id,
 *                                               direction, ticket_id, from, to)
 * GET    /admin/machine-movements/outstanding — machines currently out
 * GET    /admin/machine-movements/{id}       — one movement, for its detail page
 * POST   /admin/machine-movements            — log an out or an in
 * DELETE /admin/machine-movements/{id}       — reverse the LAST movement only
 */
class AdminMachineMovementController
{
    /** Split so the list count can skip the select list — see ListQuery. */
    private const SELECT_COLUMNS = 'mm.*, m.machine_id AS machine_code, m.make, m.serial_no, m.model,
                                        e.name AS employee_name, t.ticket_number';

    private const FROM_BASE = 'FROM machine_movements mm
                                   LEFT JOIN machines  m ON m.id = mm.machine_id  AND m.tenant_id = mm.tenant_id
                                   LEFT JOIN employees e ON e.id = mm.employee_id AND e.tenant_id = mm.tenant_id
                                   LEFT JOIN tickets   t ON t.id = mm.ticket_id   AND t.tenant_id = mm.tenant_id';

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'moved_at'   => 'mm.moved_at',
        'machine'    => 'm.machine_id',
        'serial'     => 'm.serial_no',
        'technician' => 'e.name',
        'ticket'     => 't.ticket_number',
        'direction'  => 'mm.direction',
        'purpose'    => 'mm.purpose',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::FROM_BASE . ' WHERE mm.tenant_id = ?';
        $params   = [$tenantId];

        // §5 — a Field Technician's ledger is their own trips. Before the query
        // filters, so ?employee_id= cannot be pointed at a colleague.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND mm.employee_id = ?';
            $params[] = $ownId;
        }

        if ($m = $request->query('machine_id'))  { $sql .= ' AND mm.machine_id = ?';  $params[] = (int)$m; }
        if ($e = $request->query('employee_id')) { $sql .= ' AND mm.employee_id = ?'; $params[] = (int)$e; }
        if ($t = $request->query('ticket_id'))   { $sql .= ' AND mm.ticket_id = ?';   $params[] = (int)$t; }
        if ($d = $request->query('direction')) {
            if (!in_array($d, ['out', 'in'], true)) Response::error('direction must be "out" or "in"', 422);
            $sql .= ' AND mm.direction = ?';
            $params[] = (string)$d;
        }
        if ($from = $request->query('from')) { $sql .= ' AND DATE(mm.moved_at) >= ?'; $params[] = (string)$from; }
        if ($to   = $request->query('to'))   { $sql .= ' AND DATE(mm.moved_at) <= ?'; $params[] = (string)$to; }
        if ($q = $request->query('search')) {
            $sql .= ' AND (m.machine_id LIKE ? OR m.serial_no LIKE ? OR e.name LIKE ? OR mm.purpose LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            self::SELECT_COLUMNS,
            $sql,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        // The last movement per machine, in one query rather than per row. Two
        // separate questions are answered from it:
        //
        //   still_out   is this machine currently in someone's hands — the
        //               ledger is routinely filtered to "Out only", which hides
        //               the matching "in" and made a returned machine look
        //               outstanding.
        //
        //   is_latest   is THIS row the machine's most recent movement, and so
        //               the only one that may be reversed. The page used to
        //               decide that by taking the first occurrence in the array,
        //               which was true only while the array was the entire
        //               newest-first ledger. Paged and sortable, that test
        //               breaks: page 2 would offer Reverse on a row that is not
        //               the latest, and sorting by any other column would put an
        //               arbitrary row first. The server knows the answer, so it
        //               is the server that says it.
        $lastId   = [];
        $stillOut = [];
        foreach (Database::fetchAll(
            "SELECT mm.id, mm.machine_id, mm.direction
               FROM machine_movements mm
               JOIN (SELECT machine_id, MAX(id) AS last_id
                       FROM machine_movements WHERE tenant_id = ?
                      GROUP BY machine_id) last ON last.last_id = mm.id
              WHERE mm.tenant_id = ?",
            [$tenantId, $tenantId]
        ) as $r) {
            $machine = (int)$r['machine_id'];
            $lastId[$machine] = (int)$r['id'];
            if ($r['direction'] === 'out') {
                $stillOut[$machine] = true;
            }
        }

        Response::paginated(array_map(function (array $r) use ($stillOut, $lastId): array {
            $row     = $this->format($r);
            $machine = (int)$r['machine_id'];
            // Only meaningful on an "out" row: an "in" row is the return itself.
            $row['still_out'] = $r['direction'] === 'out' && isset($stillOut[$machine]);
            $row['is_latest'] = ($lastId[$machine] ?? 0) === (int)$r['id'];
            return $row;
        }, $rows), $pagination);
    }

    /** Everything currently in a technician's hands — i.e. last movement was 'out'. */
    public function outstanding(Request $request): void
    {
        $tenantId = Database::tenantId();

        // §5 — for a technician this is "what am I carrying", not the company's
        // whole outstanding list. The clause is spliced in before ORDER BY.
        $ownId  = Mptv::scopeToOwnEmployee($request);
        $mine   = $ownId ? ' AND mm.employee_id = ?' : '';
        $params = $ownId ? [$tenantId, $tenantId, $ownId] : [$tenantId, $tenantId];

        $rows = Database::fetchAll(
            "SELECT mm.*, m.machine_id AS machine_code, m.make, m.serial_no, m.model,
                    e.name AS employee_name, t.ticket_number,
                    TIMESTAMPDIFF(HOUR, mm.moved_at, NOW()) AS hours_out
               FROM machine_movements mm
               JOIN (
                     SELECT machine_id, MAX(id) AS last_id
                       FROM machine_movements
                      WHERE tenant_id = ?
                      GROUP BY machine_id
               ) last ON last.last_id = mm.id
               LEFT JOIN machines  m ON m.id = mm.machine_id  AND m.tenant_id = mm.tenant_id
               LEFT JOIN employees e ON e.id = mm.employee_id AND e.tenant_id = mm.tenant_id
               LEFT JOIN tickets   t ON t.id = mm.ticket_id   AND t.tenant_id = mm.tenant_id
              WHERE mm.tenant_id = ? AND mm.direction = 'out'" . $mine . "
              ORDER BY mm.moved_at ASC",
            $params
        );

        Response::success(array_map(function (array $r): array {
            $row = $this->format($r);
            $row['hours_out'] = (int)$r['hours_out'];
            return $row;
        }, $rows));
    }

    /**
     * One movement, with the same machine and technician joins the list uses.
     *
     * Also returns the movement immediately before and after this one on the
     * same machine: an `out` means nothing without knowing whether an `in`
     * followed it, and that pairing is the only reason to open a single row.
     */
    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE mm.id = ? AND mm.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Movement not found', 404);

        // §5 — a technician reads their own movements, not the company's.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$row['employee_id'] !== $ownId) {
            Response::error('Movement not found', 404);
        }

        $data = $this->format($row);

        $data['previous'] = null;
        $prev = Database::fetch(
            self::SELECT_BASE . ' WHERE mm.machine_id = ? AND mm.tenant_id = ? AND mm.id < ?
                                  ORDER BY mm.id DESC LIMIT 1',
            [(int)$row['machine_id'], $tenantId, $id]
        );
        if ($prev) $data['previous'] = $this->format($prev);

        $data['next'] = null;
        $next = Database::fetch(
            self::SELECT_BASE . ' WHERE mm.machine_id = ? AND mm.tenant_id = ? AND mm.id > ?
                                  ORDER BY mm.id ASC LIMIT 1',
            [(int)$row['machine_id'], $tenantId, $id]
        );
        if ($next) $data['next'] = $this->format($next);

        // Nothing after an `out` means the unit is still in somebody's hands.
        $data['still_out'] = $row['direction'] === 'out' && $data['next'] === null;

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $machineInput = $body['machine_id'] ?? null;
        $employeeInput = $body['employee_id'] ?? null;
        if (filter_var($machineInput, FILTER_VALIDATE_INT) === false) Response::error('Machine must be a positive integer', 422);
        if (filter_var($employeeInput, FILTER_VALIDATE_INT) === false) Response::error('Technician must be a positive integer', 422);
        $machineId  = (int)$machineInput;
        $employeeId = (int)$employeeInput;
        $direction  = (string)($body['direction'] ?? '');

        if ($machineId <= 0 || $machineId > 2_147_483_647) Response::error('Machine ID must be between 1 and 2147483647', 422);
        if ($employeeId <= 0 || $employeeId > 2_147_483_647) Response::error('Technician ID must be between 1 and 2147483647', 422);
        if (!in_array($direction, ['out', 'in'], true)) {
            Response::error('Direction must be "out" or "in"', 422);
        }

        $machine = Database::fetch(
            'SELECT id, machine_id, make, serial_no, status, customer_id, inventory_class
               FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$machineId, $tenantId]
        );
        if (!$machine) Response::error('Machine not found', 404);
        if ($direction === 'out' && ($machine['inventory_class'] ?? '') !== 'asset') {
            Response::error('Only assets can be issued to a technician', 409);
        }
        if ($machine['status'] === 'scrapped') {
            Response::error('This asset has been scrapped and cannot be moved', 409);
        }
        // Migration 142 — a unit that has been bought but has not arrived cannot
        // leave the store, because it is not in the store. Blocked here as well
        // as in the picker: the machine id travels in the body.
        if ($machine['status'] === 'on_order') {
            Response::error('This asset is still on order and has not been received yet', 409);
        }
        if ($direction === 'out' && $machine['status'] !== 'in_stock') {
            Response::error('Only an in-stock asset can be issued to a technician', 409);
        }

        // §5 — outstanding() already narrows the READ to a technician's own
        // machines; the write has to agree, because `employee_id` is a plain
        // integer in the body. Without this a technician can sign a machine out
        // to a colleague, or log it back IN under their name — and this ledger
        // is the only record of who is holding a physical unit. The tech portal
        // already sends its own id (TechMachines.tsx), so nothing legitimate
        // changes; a manager or admin is unscoped and unaffected.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && $employeeId !== $ownId) {
            Response::error('You can only log an asset movement for yourself', 403);
        }

        $employee = Database::fetch(
            'SELECT id, name, status, staff_role FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$employeeId, $tenantId]
        );
        if (!$employee) Response::error('Technician not found', 404);
        if ($employee['status'] !== 'active') Response::error('Cannot log a movement for an inactive technician', 409);
        if ($direction === 'out' && ($employee['staff_role'] ?? '') !== 'field_technician') {
            Response::error('Assets can only be issued to a field technician', 409);
        }

        $ticketInput = $body['ticket_id'] ?? null;
        if ($ticketInput !== null && $ticketInput !== '' && filter_var($ticketInput, FILTER_VALIDATE_INT) === false) {
            Response::error('ticket_id must be a positive integer', 422);
        }
        $ticketId = (int)($ticketInput ?: 0);
        if ($ticketId < 0 || $ticketId > 2_147_483_647) Response::error('ticket_id is outside the supported range', 422);
        if ($ticketId > 0 && !Database::fetch('SELECT id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$ticketId, $tenantId])) {
            Response::error('Ticket not found', 404);
        }

        // DOMAIN R12 — the ledger must stay balanced.
        //
        // The whole row, not just the direction: when this is a log-in, that row
        // IS the trip being closed, and what was read off the unit when it left
        // is the thing the returned unit has to match.
        $last = Database::fetch(
            'SELECT id, direction, verified_make, verified_serial_no, moved_at
               FROM machine_movements
              WHERE machine_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 1',
            [$machineId, $tenantId]
        );
        $currentlyOut = $last !== null && $last['direction'] === 'out';

        if ($direction === 'out' && $currentlyOut) {
            Response::error('This asset is already checked out. Log it back in before taking it out again.', 409);
        }
        if ($direction === 'in' && !$currentlyOut) {
            Response::error('This asset is not currently checked out, so it cannot be logged back in.', 409);
        }

        $movedAt = trim((string)($body['moved_at'] ?? ''));
        if ($movedAt === '') $movedAt = date('Y-m-d H:i:s');
        $parsedMovedAt = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $movedAt);
        if (!$parsedMovedAt || $parsedMovedAt->format('Y-m-d H:i:s') !== $movedAt) {
            Response::error('moved_at must be a valid YYYY-MM-DD HH:MM:SS value', 422);
        }

        // v2 §6.5 — the make and serial are read off the unit at the counter and
        // checked against the record, on the way OUT and on the way back IN.
        //
        // Comparison is case-insensitive and ignores surrounding space: serials
        // get typed by hand off a sticker, and "sn-9001 " failing to match
        // "SN-9001" would train people to skip the check entirely.
        //
        // A mismatch does NOT block the movement. Refusing the write would leave
        // the wrong unit physically in the van and nothing recorded about it —
        // the ledger has to be able to say "this came back and it was the wrong
        // one". It is stored as serial_matched = 0 and called out in the note.
        $norm = static fn(?string $v): string => strtolower(trim((string)$v));
        $seenMake   = trim((string)($body['verified_make']      ?? ''));
        $seenSerial = trim((string)($body['verified_serial_no'] ?? ''));

        $matched = 1;
        if ($seenSerial !== '' && $norm($seenSerial) !== $norm($machine['serial_no'])) $matched = 0;
        if ($seenMake   !== '' && $norm($seenMake)   !== $norm($machine['make']))      $matched = 0;

        // Nothing typed at all is recorded as unverified rather than as a pass,
        // so "nobody checked" and "checked and matched" stay distinguishable.
        $verificationDone = $seenSerial !== '' || $seenMake !== '';

        // v2 §6.5, the sentence itself — "the machine that comes back must be
        // the one that went out."
        //
        // The check above answers a different question: does the sticker agree
        // with our record. Both sides of a trip were asked only that, so a
        // technician could take out unit A and hand back unit B and have both
        // movements pass, as long as B's sticker matched the record. The
        // two-sided ledger existed to catch exactly that and could not.
        //
        // So a log-in is also compared against what was read when the unit LEFT.
        // Same normalisation as above: these are typed by hand off a sticker,
        // and failing "sn-9001 " against "SN-9001" would teach people to skip
        // the check.
        //
        // Only a field that was filled in on BOTH sides is compared. A blank on
        // either end is an unanswered question, not a pass and not a failure —
        // and the trips already in the ledger have blanks on the way out.
        $returnMatched = null;
        if ($direction === 'in' && $last !== null) {
            $outMake   = trim((string)($last['verified_make']      ?? ''));
            $outSerial = trim((string)($last['verified_serial_no'] ?? ''));

            $comparable = ($outSerial !== '' && $seenSerial !== '')
                || ($outMake !== '' && $seenMake !== '');

            if ($comparable) {
                $returnMatched = 1;
                if ($outSerial !== '' && $seenSerial !== '' && $norm($outSerial) !== $norm($seenSerial)) {
                    $returnMatched = 0;
                }
                if ($outMake !== '' && $seenMake !== '' && $norm($outMake) !== $norm($seenMake)) {
                    $returnMatched = 0;
                }
            }
        }

        Database::beginTransaction();
        try {
            // Claim the asset before writing the ledger row. The conditional
            // update is the concurrency boundary: two desks can load the same
            // available dropdown, but only the first Save changes in_stock to
            // issued. The second gets a conflict rather than two open `out`
            // movements for one physical unit.
            if ($direction === 'out') {
                $claimed = Database::execute(
                    "UPDATE machines SET status = 'issued'
                       WHERE id = ? AND tenant_id = ? AND status = 'in_stock'",
                    [$machineId, $tenantId]
                );
                if ($claimed !== 1) {
                    throw new RuntimeException('ASSET_ALREADY_ISSUED');
                }
            }

            $row = [
                'tenant_id'   => $tenantId,
                'machine_id'  => $machineId,
                'direction'   => $direction,
                'employee_id' => $employeeId,
                'ticket_id'   => $ticketId > 0 ? $ticketId : null,
                'purpose'     => trim((string)($body['purpose'] ?? '')),
                'moved_at'    => $movedAt,
                'notes'       => trim((string)($body['notes'] ?? '')),
                // v2 §6.5 — what was actually read, not just whether it passed.
                'verified_make'      => $seenMake,
                'verified_serial_no' => $seenSerial,
                'serial_matched'     => $verificationDone ? $matched : 1,
            ];

            // NULL on an `out` row and on any `in` whose trip has nothing to
            // compare — see migration 139 on why that is not 1.
            //
            // Added only when the column is actually there. Logging a machine
            // out is what a technician does at the counter before every job, so
            // a build that reached the server ahead of its migration would stop
            // the vans rather than lose a checkbox.
            if (self::hasReturnMatchedColumn()) {
                $row['return_matched'] = $returnMatched;
            }

            $id = Database::insert('machine_movements', $row);

            // v2 §6.5 — a mismatch is the whole reason the check exists, so it
            // goes on the ticket timeline where somebody will actually see it.
            if ($verificationDone && $matched === 0 && $ticketId > 0) {
                Mptv::logTicketNote(
                    $ticketId,
                    'MACHINE MISMATCH — record says ' . $machine['make'] . ' / ' . $machine['serial_no']
                    . ', unit presented was ' . ($seenMake ?: '?') . ' / ' . ($seenSerial ?: '?') . '.',
                    Mptv::actorName($request)
                );
            }

            // The more serious of the two, and named as its own thing: this is
            // not a label disagreeing with a record, it is a different physical
            // unit coming back, which means one of them is unaccounted for.
            if ($returnMatched === 0 && $ticketId > 0) {
                Mptv::logTicketNote(
                    $ticketId,
                    'DIFFERENT UNIT RETURNED — went out as '
                    . (trim((string)$last['verified_make']) ?: '?') . ' / '
                    . (trim((string)$last['verified_serial_no']) ?: '?')
                    . ', came back as ' . ($seenMake ?: '?') . ' / ' . ($seenSerial ?: '?') . '.',
                    Mptv::actorName($request)
                );
            }

            // CASCADE C9 / C10 — keep machines.status consistent with the ledger.
            if ($direction === 'in') {
                $newStatus = $machine['customer_id'] ? 'active' : 'in_stock';
                Database::update('machines', ['status' => $newStatus], ['id' => $machineId, 'tenant_id' => $tenantId]);
            }

            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            if ($e->getMessage() === 'ASSET_ALREADY_ISSUED') {
                Response::error('This asset was issued while the available list was open', 409);
            }
            error_log('[MachineMovement] store failed: ' . $e->getMessage());
            Response::error('Failed to record the movement', 500);
        }

        // CASCADE C18 — put it on the ticket's timeline so the fault history reads whole.
        if ($ticketId > 0) {
            Mptv::logTicketNote(
                $ticketId,
                'Machine ' . $machine['machine_id'] . ' logged ' . strtoupper($direction)
                . ' by ' . $employee['name'] . '.',
                Mptv::actorName($request)
            );
        }

        Response::success($this->fetchOne($id, $tenantId), 'Movement recorded', 201);
    }

    /**
     * Reversal, not free deletion: only the most recent movement for a machine
     * can be undone, otherwise the out/in chain would be left inconsistent.
     */
    public function destroy(Request $request): void
    {
        $idInput = $request->param('id');
        if (filter_var($idInput, FILTER_VALIDATE_INT) === false) {
            Response::error('Movement ID must be a positive integer', 422);
        }
        $id = (int)$idInput;
        if ($id <= 0 || $id > 2_147_483_647) {
            Response::error('Movement ID must be between 1 and 2147483647', 422);
        }
        $tenantId = Database::tenantId();

        $movement = Database::fetch(
            'SELECT * FROM machine_movements WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$movement) Response::error('Movement not found', 404);

        $last = Database::fetch(
            'SELECT id FROM machine_movements WHERE machine_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 1',
            [(int)$movement['machine_id'], $tenantId]
        );
        if (!$last || (int)$last['id'] !== $id) {
            Response::error('Only the most recent movement for an asset can be reversed.', 409);
        }

        $machine = Database::fetch(
            'SELECT id, customer_id FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [(int)$movement['machine_id'], $tenantId]
        );

        Database::beginTransaction();
        try {
            Database::execute('DELETE FROM machine_movements WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);

            // Recompute status from whatever movement is now last.
            $prev = Database::fetch(
                'SELECT direction FROM machine_movements WHERE machine_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 1',
                [(int)$movement['machine_id'], $tenantId]
            );
            $status = ($prev && $prev['direction'] === 'out')
                ? 'issued'
                : (($machine && $machine['customer_id']) ? 'active' : 'in_stock');

            Database::update('machines', ['status' => $status], ['id' => (int)$movement['machine_id'], 'tenant_id' => $tenantId]);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[MachineMovement] reversal failed: ' . $e->getMessage());
            Response::error('Failed to reverse the movement', 500);
        }

        Response::success(null, 'Movement reversed');
    }

    // ── internals ────────────────────────────────────────────────────────────

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE mm.id = ? AND mm.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'            => (int)$row['id'],
            'machine_id'    => (int)$row['machine_id'],
            'machine_code'  => $row['machine_code'] ?? null,
            'make'          => $row['make'] ?? null,
            'serial_no'     => $row['serial_no'] ?? null,
            'model'         => $row['model'] ?? null,
            'direction'     => $row['direction'],
            'employee_id'   => (int)$row['employee_id'],
            'employee_name' => $row['employee_name'] ?? null,
            'ticket_id'     => $row['ticket_id'] !== null ? (int)$row['ticket_id'] : null,
            'ticket_number' => $row['ticket_number'] ?? null,
            'purpose'       => $row['purpose'],
            'moved_at'      => $row['moved_at'],
            // v2 §6.5
            'verified_make'      => $row['verified_make']      ?? '',
            'verified_serial_no' => $row['verified_serial_no'] ?? '',
            'serial_matched'     => (bool)($row['serial_matched'] ?? true),
            // Deliberately tri-state: true, false, or null for "not asked".
            // Collapsing null to true would report every trip logged before
            // migration 139 as a verified return.
            'return_matched'     => isset($row['return_matched']) && $row['return_matched'] !== null
                                        ? (bool)$row['return_matched']
                                        : null,
            'notes'         => $row['notes'],
            'created_at'    => $row['created_at'],
        ];
    }

    /**
     * Is migration 139 on this database yet?
     *
     * Asked once per request and remembered. The alternative is a write that
     * throws on an unknown column, and this is the write that lets a technician
     * take a machine out of the store.
     */
    private static function hasReturnMatchedColumn(): bool
    {
        static $present = null;
        if ($present !== null) {
            return $present;
        }
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machine_movements', 'return_matched']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MachineMovement] return_matched probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }
}
