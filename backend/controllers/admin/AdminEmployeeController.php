<?php
declare(strict_types=1);

/**
 * MP TV — Admin Employee Controller (req.md §2 roles, §9.2 hub mapping)
 *
 * MP TV staff: Field Technicians (raise + resolve in-person tickets, GPS
 * attendance), Executive Managers (view tickets, resolve remote ones),
 * Report Managers (receive escalations, own the reports).
 *
 * §9.2 — each Technician is mapped to a Hub.
 *
 * GET    /admin/employees                — list (status, staff_role, hub_id, search)
 * GET    /admin/employees/{id}           — one employee + workload
 * POST   /admin/employees                — create
 * PUT    /admin/employees/{id}           — update
 * DELETE /admin/employees/{id}           — deactivate (409 if open tickets assigned)
 */
class AdminEmployeeController
{
    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'name'        => 'e.name',
        'designation' => 'e.designation',
        'role'        => 'e.staff_role',
        'phone'       => 'e.phone',
        'email'       => 'e.email',
        'hub'         => 'h.name',
        'department'  => 'e.department',
        'status'      => 'e.status',
        // `created_at`, not a joining date — `employees` has no such column
        // (database/create_employees.sql). Offering one would 500 on click.
        'added'       => 'e.created_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $sql = 'FROM employees e
                  LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
                 WHERE e.tenant_id = ?';
        $params = [$tenantId];

        if ($status = $request->query('status'))  { $sql .= ' AND e.status = ?';     $params[] = (string)$status; }
        if ($hubId  = $request->query('hub_id'))  { $sql .= ' AND e.hub_id = ?';     $params[] = (int)$hubId; }
        if ($role   = $request->query('staff_role')) {
            // Custom roles count. Mptv::STAFF_ROLES is the six built in; the
            // owner may have added more, and a filter that rejected them would
            // make a role unfindable on the very list it appears in.
            if (!StaffRole::isValid($role)) {
                Response::error('staff_role must be one of: ' . implode(', ', StaffRole::allKeys()), 422);
            }
            $sql .= ' AND e.staff_role = ?';
            $params[] = (string)$role;
        }
        if ($q = $request->query('search')) {
            $sql .= ' AND (e.name LIKE ? OR e.email LIKE ? OR e.phone LIKE ? OR e.designation LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, 'e.*, h.name AS hub_name', $sql, $params, self::SORTABLE, 'id',
            'desc'
        );

        $formatted = array_map([$this, 'format'], $rows);
        // The edit form opens straight off the list row, so it needs the full
        // hub set here — batched, not one query per technician.
        $this->attachHubIds($formatted, $tenantId);
        Response::paginated($formatted, $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT e.*, h.name AS hub_name
               FROM employees e
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.id = ? AND e.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Employee not found', 404);

        $formatted = [$this->format($row)];
        $this->attachHubIds($formatted, $tenantId);
        $data = $formatted[0];

        /*
         * The hubs themselves, not just their ids.
         *
         * A field technician may serve several hubs (employee_hubs), and the
         * record page had only ever been given `hub_name` — the PRIMARY one —
         * so a technician covering three hubs read on screen as belonging to
         * one. The ids were already here; without the names the page could not
         * draw them, and the second and third hub existed only in the edit form.
         *
         * Ordered with the primary first, because that is the one the header
         * names and the rest are "+2 more".
         */
        $data['hubs'] = [];
        if (!empty($data['hub_ids'])) {
            $ids = array_map('intval', $data['hub_ids']);
            $in  = implode(',', array_fill(0, count($ids), '?'));
            $hubs = Database::fetchAll(
                "SELECT id, hub_code, name, area, status FROM hubs
                  WHERE tenant_id = ? AND id IN ($in)",
                array_merge([$tenantId], $ids)
            );
            $byId = [];
            foreach ($hubs as $hub) $byId[(int)$hub['id']] = $hub;
            foreach ($ids as $hubId) {
                if (!isset($byId[$hubId])) continue;
                $hub = $byId[$hubId];
                $data['hubs'][] = [
                    'id'       => (int)$hub['id'],
                    'hub_code' => (string)($hub['hub_code'] ?? ''),
                    'name'     => (string)($hub['name'] ?? ''),
                    'area'     => (string)($hub['area'] ?? ''),
                    'status'   => (string)($hub['status'] ?? ''),
                    // Which one every other screen means when it says "their hub".
                    'primary'  => $hubId === (int)$data['hub_id'],
                ];
            }
        }

        // Live workload — never stored (DB-NORMALIZATION-REPORT Rule B).
        // Counted as the lead or as part of a team (migration 207).
        $data['open_tickets'] = Database::count(
            "SELECT COUNT(*) AS cnt FROM tickets t
              WHERE " . Mptv::onTicketSql('t') . " AND t.tenant_id = ? AND t.status NOT IN ('resolved','closed')",
            array_merge(Mptv::onTicketParams($id), [$tenantId])
        );
        $data['resolved_tickets'] = Database::count(
            "SELECT COUNT(*) AS cnt FROM tickets t
              WHERE " . Mptv::onTicketSql('t') . " AND t.tenant_id = ? AND t.status IN ('resolved','closed')",
            array_merge(Mptv::onTicketParams($id), [$tenantId])
        );
        $data['machines_out'] = array_map(static fn(array $movement): array => [
            'id'           => (int)$movement['id'],
            'machine_id'   => (int)$movement['machine_id'],
            'moved_at'     => (string)$movement['moved_at'],
            'purpose'      => (string)($movement['purpose'] ?? ''),
            'machine_code' => (string)($movement['machine_code'] ?? ''),
            'asset_name'   => $movement['asset_name'] ?? null,
            'make'         => $movement['make'] ?? null,
            'model'        => $movement['model'] ?? null,
            'serial_no'    => $movement['serial_no'] ?? null,
            'status'       => (string)($movement['status'] ?? 'issued'),
            'hub_id'       => $movement['hub_id'] !== null ? (int)$movement['hub_id'] : null,
            'hub_name'     => $movement['hub_name'] ?? null,
        ], Database::fetchAll(
            "SELECT mm.id, mm.machine_id, mm.moved_at, mm.purpose,
                    m.machine_id AS machine_code, m.name AS asset_name,
                    m.make, m.model, m.serial_no, m.status,
                    m.hub_id, h.name AS hub_name
               FROM machine_movements mm
               JOIN (SELECT machine_id, MAX(id) AS last_id FROM machine_movements
                      WHERE tenant_id = ? GROUP BY machine_id) last ON last.last_id = mm.id
               LEFT JOIN machines m ON m.id = mm.machine_id AND m.tenant_id = mm.tenant_id
               LEFT JOIN hubs h ON h.id = m.hub_id AND h.tenant_id = mm.tenant_id
              WHERE mm.tenant_id = ? AND mm.employee_id = ? AND mm.direction = 'out'
                AND m.inventory_class = 'asset'
              ORDER BY mm.moved_at DESC, mm.id DESC",
            [$tenantId, $tenantId, $id]
        ));
        $data['recent_attendance'] = Database::fetchAll(
            'SELECT id, date, check_in_time, check_out_time, hours_worked, status, location_name, ticket_id
               FROM attendance_logs WHERE employee_id = ? AND tenant_id = ?
              ORDER BY date DESC, id DESC LIMIT 15',
            [$id, $tenantId]
        );
        $data['documents'] = self::docs()->status($id, $tenantId);
        $data['field_work'] = $this->fieldWork($id, $tenantId);

        Response::success($data);
    }

    /**
     * The technician's own numbers.
     *
     * This page already showed who somebody IS — name, bank, statutory
     * details. For a field technician the question people actually arrive with
     * is how they are working: what is still on their van, what they have used
     * this month, how long their jobs take. All of it already existed in three
     * ledgers and none of it was on the screen.
     *
     * Every piece is guarded on its own table, so this returns whatever the
     * schema can answer rather than failing whole.
     */
    private function fieldWork(int $id, int $tenantId): array
    {
        $out = [
            'stock_outstanding' => [],
            'materials_30d'     => ['lines' => 0, 'value' => 0.0],
            'avg_fix_hours'     => null,
            'visits_30d'        => 0,
            'operators_served'  => [],
        ];

        // What is still on their van. `stock_issues` open rows, with the
        // outstanding quantity worked out the same way the inventory dashboard
        // does it — issued, less what came back, less what was used.
        if (self::tableExists('stock_issues')) {
            $out['stock_outstanding'] = array_map(static fn (array $r): array => [
                'product_id'  => (int)$r['product_id'],
                'product_name' => $r['product_name'] ?? 'Item',
                'sku'         => $r['sku'] ?? '',
                'uom'         => (string)$r['uom'],
                'outstanding' => round((float)$r['outstanding'], 3),
                'oldest'      => $r['oldest'],
            ], Database::fetchAll(
                'SELECT si.product_id, p.name AS product_name, p.sku, si.uom,
                        SUM(si.qty_issued - si.qty_returned - si.qty_consumed) AS outstanding,
                        MIN(si.issued_at) AS oldest
                   FROM stock_issues si
                   LEFT JOIN products p ON p.id = si.product_id AND p.tenant_id = si.tenant_id
                  WHERE si.tenant_id = ? AND si.employee_id = ? AND si.closed_at IS NULL
                  GROUP BY si.product_id, p.name, p.sku, si.uom
                 HAVING outstanding > 0
                  ORDER BY oldest ASC',
                [$tenantId, $id]
            ));
        }

        // What they have used on jobs in the last month, approved only — a
        // pending claim has not moved any stock and should not read as if it
        // had.
        if (self::tableExists('ticket_materials')) {
            $row = Database::fetch(
                // `lines` is a RESERVED word in MariaDB (LOAD DATA ... LINES),
                // so an unquoted alias by that name is a syntax error and this
                // whole endpoint 500'd — taking the technician detail page with
                // it. Aliased as line_count rather than back-quoted, so nothing
                // downstream has to remember to quote it either.
                "SELECT COUNT(*) AS line_count,
                        COALESCE(SUM(tm.quantity * COALESCE(p.unit_price, 0)), 0) AS value
                   FROM ticket_materials tm
                   LEFT JOIN products p ON p.id = tm.product_id AND p.tenant_id = tm.tenant_id
                  WHERE tm.tenant_id = ? AND tm.recorded_by = ?
                    AND tm.status = 'approved'
                    AND tm.recorded_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)",
                [$tenantId, $id]
            );
            $out['materials_30d'] = [
                'lines' => (int)($row['line_count'] ?? 0),
                'value' => round((float)($row['value'] ?? 0), 2),
            ];
        }

        // How long their jobs take. Weighted properly by construction: one
        // AVG over the resolved tickets, not an average of per-day averages.
        $fix = Database::fetch(
            "SELECT ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at)) / 60, 2) AS hours,
                    SUM(CASE WHEN t.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) AS recent
               FROM tickets t
              WHERE t.tenant_id = ? AND " . Mptv::onTicketSql('t') . "
                AND t.resolved_at IS NOT NULL",
            array_merge([$tenantId], Mptv::onTicketParams($id))
        );
        $out['avg_fix_hours'] = $fix['hours'] !== null ? (float)$fix['hours'] : null;
        $out['visits_30d']    = (int)($fix['recent'] ?? 0);

        // Operators are the technician's real service portfolio. Keep this a
        // ticket-derived view rather than a second assignment table: a name
        // appears here only after the technician has actually worked for it.
        $out['operators_served'] = array_map(static fn (array $row): array => [
            'id'             => (int)$row['id'],
            'name'           => (string)$row['name'],
            'operator_code'  => (string)$row['operator_code'],
            'tickets'        => (int)$row['tickets'],
            'last_ticket_at' => $row['last_ticket_at'] ?? null,
        ], Database::fetchAll(
            'SELECT o.id, o.name, o.operator_code, COUNT(*) AS tickets, MAX(t.created_at) AS last_ticket_at
               FROM tickets t
               JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
              WHERE t.tenant_id = ? AND ' . Mptv::onTicketSql('t') . '
              GROUP BY o.id, o.name, o.operator_code
              ORDER BY last_ticket_at DESC, o.name ASC
              LIMIT 20',
            array_merge([$tenantId], Mptv::onTicketParams($id))
        ));

        return $out;
    }

    private static function tableExists(string $table): bool
    {
        static $seen = [];
        if (array_key_exists($table, $seen)) return $seen[$table];
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                [$table]
            );
            return $seen[$table] = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Employee] table probe failed for ' . $table . ': ' . $e->getMessage());
            return $seen[$table] = false;
        }
    }

    // ── Documents ───────────────────────────────────────────────────────────

    /**
     * The two ID scans HR keeps on every employee.
     *
     * Both required: an employee file without them is one that cannot be
     * verified. They ride the shared EntityDocuments helper — the same code
     * that files an operator's Aadhaar and a van's RC book — so there is one
     * upload rule, one compressor and one streaming path rather than three.
     */
    public const REQUIRED_DOCS = [
        'aadhar_card' => 'Aadhaar Card',
        'pan_card'    => 'PAN Card',
    ];

    /**
     * Optional, and deliberately outside the completeness count.
     *
     * A certificate is not something every role has — a field technician may
     * hold a fibre-splicing certificate and an office hand none — so counting
     * it as required would show most of the staff list as incomplete forever,
     * which is how a completeness figure stops being read.
     */
    public const OPTIONAL_DOCS = [
        'certificate' => 'Certificate',
    ];

    /** Stored as images rather than PDFs — see the note in EntityDocuments. */
    public const PHOTO_DOCS = [
        'employee_photo' => 'Photograph',
    ];

    private static function docs(): EntityDocuments
    {
        return new EntityDocuments(
            'employee', 'employees',
            self::REQUIRED_DOCS, self::OPTIONAL_DOCS + self::PHOTO_DOCS,
            // A portrait is an image; the PDF compressor is a PDF tool and
            // running it over a JPEG either no-ops or corrupts it. Images take
            // the image compressor instead — see EntityDocuments::store().
            self::PHOTO_DOCS,
        );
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

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $name  = trim((string)($body['name']  ?? ''));
        $email = strtolower(trim((string)($body['email'] ?? '')));
        $phone = trim((string)($body['phone'] ?? ''));

        /*
         * Phone identifies an employee; email is optional.
         *
         * A Field Technician frequently has no email address, and this refused
         * to create one without it — so the people the portal exists for could
         * not be added to the system at all. Phone is what they sign in with
         * (AuthController looks up by phone before email), which makes it the
         * honest identifier here too.
         */
        if ($name  === '') Response::error('Name is required', 422);
        // This is the login ID, so it has to be a number that dials.
        $phone = Phone::required($phone);
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Email is not valid', 422);
        }

        $staffRole = (string)($body['staff_role'] ?? 'field_technician');
        if (!StaffRole::isValid($staffRole)) {
            Response::error('Role must be one of: ' . implode(', ', StaffRole::allKeys()), 422);
        }

        // §9.2 — a technician without a hub can never be picked by the
        // hub-based assignment in §9.3, so the hub is mandatory for that role.
        // A field technician may now serve several hubs; the first is the
        // primary employees.hub_id and the rest live in employee_hubs. Other
        // roles keep a single hub (or none).
        $hubIds = $this->parseHubIds($body);
        $hubId  = (int)($body['hub_id'] ?? 0);
        if ($staffRole === 'field_technician') {
            if ($hubIds !== null && count($hubIds) > 0) {
                // Named, so a refusal is diagnosable. "Hub not found" on its own
                // sent somebody hunting through a picker for a hub that was
                // not drawn in it; the id at least says which one to look for.
                foreach ($hubIds as $h) Mptv::requireHub($h, $tenantId, 'Hub #' . $h);
                $hubId = $hubIds[0];
            } else {
                Mptv::requireHub($hubId, $tenantId, 'Hub');
            }
        } elseif ($hubId > 0) {
            Mptv::requireHub($hubId, $tenantId, 'Hub');
        }
        // The final hub set to record: the multi-select if given, else the single hub.
        $finalHubs = ($hubIds !== null && count($hubIds) > 0)
            ? $hubIds
            : ($hubId > 0 ? [$hubId] : []);

        // Uniqueness follows the identifier: phone always, email only when given.
        $dup = Database::fetch('SELECT id FROM employees WHERE phone = ? AND tenant_id = ? LIMIT 1', [$phone, $tenantId]);
        if ($dup) Response::error('An employee with this phone number already exists', 409);
        if ($email !== '') {
            $dup = Database::fetch('SELECT id FROM employees WHERE email = ? AND tenant_id = ? LIMIT 1', [$email, $tenantId]);
            if ($dup) Response::error('An employee with this email already exists', 409);
        }

        $id = Database::insert('employees', [
            'tenant_id'   => $tenantId,
            'name'        => $name,
            'email'       => $email,
            'phone'       => $phone,
            'designation' => trim((string)($body['designation'] ?? '')),
            'department'  => trim((string)($body['department']  ?? '')),
            'staff_role'  => $staffRole,
            /*
             * NULL, not 0, when there is no hub.
             *
             * hub_id has a foreign key to hubs.id, so 0 is not a value it can
             * hold — and only a Field Technician is ever asked for a hub. Every
             * other role therefore reached this INSERT with 0 and was rejected
             * by the constraint, which surfaced as a bare "Internal server
             * error": five of the six roles could not be created at all.
             * Migration 163 makes the column nullable so "none" has a spelling.
             */
            'hub_id'      => $hubId > 0 ? $hubId : null,
            'status'      => in_array($body['status'] ?? '', ['active', 'inactive'], true) ? $body['status'] : 'active',
            'notes'       => trim((string)($body['notes'] ?? '')),
        ] + $this->kycFields($body, true));

        $this->syncEmployeeHubs($id, $finalHubs, $tenantId);

        Response::success($this->fetchOne($id, $tenantId), 'Employee created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $emp = Database::fetch('SELECT * FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$emp) Response::error('Employee not found', 404);

        $updates = [];
        foreach (['name', 'phone', 'designation', 'department', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (isset($updates['name']) && $updates['name'] === '')   Response::error('Name cannot be empty', 422);
        // Normalised, not just non-empty: a PUT is the other door into this
        // column and it has to hold the same ten digits a POST does.
        if (isset($updates['phone'])) $updates['phone'] = Phone::required($updates['phone']);

        if (isset($body['email'])) {
            $email = strtolower(trim((string)$body['email']));
            // Clearing the email is allowed — it is optional, so '' means "none".
            if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Email is not valid', 422);
            }
            /*
             * Only a real address can collide.
             *
             * This check used to run on '' as well, and '' is not a value — it
             * is the absence of one. The column is NOT NULL with a plain index,
             * so every employee without an address stores the same empty string;
             * the query then found one of the others and refused the save with
             * "An employee with this email already exists" while the Email box
             * on screen was visibly empty. On staging that was 3 of 12
             * employees, and the form said most field staff have no email — so
             * the people it broke were exactly the ones it was written for.
             *
             * store() has always had this guard. Only the edit path was missing
             * it, which is why an employee could be created and then never
             * saved again.
             */
            if ($email !== '') {
                $dup = Database::fetch(
                    'SELECT id FROM employees WHERE email = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                    [$email, $tenantId, $id]
                );
                if ($dup) Response::error('An employee with this email already exists', 409);
            }
            $updates['email'] = $email;
        }

        $staffRole = $emp['staff_role'];
        if (isset($body['staff_role'])) {
            if (!StaffRole::isValid((string)$body['staff_role'])) {
                Response::error('Role must be one of: ' . implode(', ', StaffRole::allKeys()), 422);
            }
            $staffRole = (string)$body['staff_role'];
            $updates['staff_role'] = $staffRole;
            /*
             * Admin-ness is owner-only to hand out or take away.
             *
             * This route sits behind a bare `admin` guard, and for a
             * module-governed staff login a Human Resources `employees = edit`
             * grant satisfies that guard. The role below is mirrored onto
             * users.user_type, so without this check anyone able to edit
             * employees could set their own role to Admin and become an
             * owner-level login on their next request.
             */
            if ($staffRole !== (string)$emp['staff_role']
                && ($staffRole === 'admin' || (string)$emp['staff_role'] === 'admin')) {
                AdminMiddleware::assertOwner($request);
            }
        }

        // hub_ids (multi) takes precedence over hub_id when sent; its first
        // entry becomes the primary employees.hub_id.
        $hubIds = $this->parseHubIds($body);
        $hubId  = array_key_exists('hub_id', $body) ? (int)$body['hub_id'] : (int)$emp['hub_id'];
        if ($hubIds !== null && count($hubIds) > 0) {
            // Named — same reason as the store() path above.
            foreach ($hubIds as $h) Mptv::requireHub($h, $tenantId, 'Hub #' . $h);
            $hubId = $hubIds[0];
            $updates['hub_id'] = $hubId;
        } elseif (array_key_exists('hub_id', $body)) {
            if ($hubId > 0) Mptv::requireHub($hubId, $tenantId, 'Hub');
            // Same reasoning as the INSERT: clearing a hub means NULL, not 0.
            $updates['hub_id'] = $hubId > 0 ? $hubId : null;
        } elseif ($hubIds !== null && count($hubIds) === 0) {
            /*
             * An explicitly empty hub_ids means "this person serves no hub" —
             * which is what the form sends the moment a technician is moved to
             * any other role. syncEmployeeHubs below empties employee_hubs for
             * exactly that reason; without this the primary hub_id was left
             * behind, and the Staff list went on showing a promoted technician
             * still sitting at their old hub.
             */
            $hubId = 0;
            $updates['hub_id'] = null;
        }
        // §9.2 holds however the role/hub pair was reached.
        if ($staffRole === 'field_technician' && $hubId <= 0) {
            Response::error('A Field Technician must be mapped to a Hub', 422);
        }

        $updates += $this->kycFields($body, false);

        if (isset($body['status']) && in_array($body['status'], ['active', 'inactive'], true)) {
            if ($body['status'] === 'inactive') {
                $this->assertNoOpenWork($id, $tenantId);
            }
            $updates['status'] = $body['status'];
        }

        if (array_key_exists('user_id', $body)) {
            $userId = (int)$body['user_id'];
            // Re-pointing an employee at another login also re-types that login
            // below, so changing the link is owner-only for the same reason.
            if ($userId !== (int)($emp['user_id'] ?? 0)) {
                AdminMiddleware::assertOwner($request);
            }
            if ($userId > 0) {
                if (!Database::fetch('SELECT user_id FROM users WHERE user_id = ? AND tenant_id = ? LIMIT 1', [$userId, $tenantId])) {
                    Response::error('Login user not found', 404);
                }
                $updates['user_id'] = $userId;
            } else {
                $updates['user_id'] = null;
            }
        }

        if (!empty($updates)) {
            Database::update('employees', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        /*
         * Keep the linked login's access level in step with the role.
         *
         * An employee's admin-ness lives on `users.user_type = 'admin'` — the
         * owner-level bypass AdminMiddleware reads — while this form only writes
         * `employees.staff_role`. Choosing Admin here therefore has to flip the
         * login's user_type too, exactly as User Management does; otherwise the
         * account authenticates as an employee whose role ('admin') is not one the
         * middleware recognises, and every /admin route refuses it — the
         * "Your role does not have access to this. Required: field_technician"
         * dead end. Moving a login OUT of Admin hands it back to the
         * module-governed employee pool.
         *
         * Runs when the role changed or a login was (re)linked. The
         * `user_type IN (employee, admin)` guard means it can only ever flip
         * between those two — a customer/operator/dealer login accidentally
         * linked to an employee row is left untouched rather than clobbered.
         */
        $linkedUserId = array_key_exists('user_id', $updates)
            ? (int)($updates['user_id'] ?? 0)
            : (int)($emp['user_id'] ?? 0);
        $roleChanged  = isset($body['staff_role']) && $staffRole !== (string)$emp['staff_role'];
        if ($linkedUserId > 0 && ($roleChanged || array_key_exists('user_id', $updates))) {
            Database::execute(
                'UPDATE users SET user_type = ? WHERE user_id = ? AND tenant_id = ? AND user_type IN (?, ?)',
                [$staffRole === 'admin' ? 'admin' : 'employee', $linkedUserId, $tenantId, 'employee', 'admin']
            );
        }

        // Re-sync the hub set when either hub field was part of the request; a
        // request that touched neither leaves the mapping alone.
        if ($hubIds !== null) {
            $finalHubs = count($hubIds) > 0 ? $hubIds : ($hubId > 0 ? [$hubId] : []);
            $this->syncEmployeeHubs($id, $finalHubs, $tenantId);
        } elseif (array_key_exists('hub_id', $body)) {
            $this->syncEmployeeHubs($id, $hubId > 0 ? [$hubId] : [], $tenantId);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Employee updated');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $emp = Database::fetch('SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$emp) Response::error('Employee not found', 404);

        $this->assertNoOpenWork($id, $tenantId);

        Database::update('employees', ['status' => 'inactive'], ['id' => $id, 'tenant_id' => $tenantId]);
        Response::success(null, 'Employee deactivated');
    }

    /**
     * Remove the record for good.
     *
     * Separate from `destroy`, which despite the verb only sets the status to
     * inactive — the right default, because most of the time the person has
     * left and their history has to stay readable. But it left the desk with no
     * way to remove a row created by mistake: a typo'd duplicate sat in the
     * list as "inactive" forever, and "Delete" and "Make inactive" were two
     * names for one action, which is how a menu teaches people not to trust it.
     *
     * Blockers are COUNTED and named rather than left to MySQL. `tickets` and
     * `machine_movements` both hold a RESTRICT foreign key, so the raw DELETE
     * came back as a constraint failure that reached the desk as "internal
     * server error" for anybody who had ever been assigned anything — which is
     * everybody real. Attendance, leave and compliance rows CASCADE by their
     * own definition and go with the record deliberately: they describe the
     * person, not the business, and mean nothing without them.
     */
    public function purge(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $emp = Database::fetch(
            'SELECT id, name, status FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$emp) Response::error('Employee not found', 404);

        $blockers = [];
        foreach ([
            ['tickets',            'assigned_employee_id', 'ticket'],
            // Migration 207 — being on a ticket's team is history too.
            ['ticket_technicians', 'employee_id',          'ticket team place'],
            ['machine_movements',  'employee_id',          'machine movement'],
        ] as [$table, $column, $noun]) {
            // A table may or may not exist depending on which migrations a given
            // database has had; a missing one must not become a 500 of its own.
            try {
                $row = Database::fetch(
                    "SELECT COUNT(*) AS n FROM `{$table}` WHERE `{$column}` = ? AND tenant_id = ?",
                    [$id, $tenantId]
                );
            } catch (\Throwable $e) {
                continue;
            }
            $n = (int)($row['n'] ?? 0);
            if ($n > 0) $blockers[] = $n . ' ' . $noun . ($n === 1 ? '' : 's');
        }

        if ($blockers) {
            $what = count($blockers) === 1
                ? $blockers[0]
                : implode(' and ', $blockers);
            Response::error(
                $what . ' reference this employee, so deleting the record would strand them. '
                . ($emp['status'] === 'inactive'
                    ? 'They are already inactive, which is how somebody who has left is retired.'
                    : 'Make them inactive instead — they then leave the lists and the dropdowns, and their history stays readable.'),
                409
            );
        }

        Database::execute('DELETE FROM employees WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Employee deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * Deactivating someone who still holds open tickets or unreturned machines
     * would strand both. Blocked with a message that says what to clear.
     */
    private function assertNoOpenWork(int $id, int $tenantId): void
    {
        // As the lead or as part of a team (migration 207).
        $openTickets = Database::count(
            "SELECT COUNT(*) AS cnt FROM tickets t
              WHERE " . Mptv::onTicketSql('t') . " AND t.tenant_id = ? AND t.status NOT IN ('resolved','closed')",
            array_merge(Mptv::onTicketParams($id), [$tenantId])
        );
        if ($openTickets > 0) {
            Response::error('Cannot deactivate — ' . $openTickets . ' ticket(s) are still assigned to this employee.', 409);
        }

        $machinesOut = Database::count(
            "SELECT COUNT(*) AS cnt FROM machine_movements mm
               JOIN (SELECT machine_id, MAX(id) AS last_id FROM machine_movements
                      WHERE tenant_id = ? GROUP BY machine_id) last ON last.last_id = mm.id
              WHERE mm.tenant_id = ? AND mm.employee_id = ? AND mm.direction = 'out'",
            [$tenantId, $tenantId, $id]
        );
        if ($machinesOut > 0) {
            Response::error('Cannot deactivate — ' . $machinesOut . ' asset(s) are still checked out to this employee.', 409);
        }
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT e.*, h.name AS hub_name
               FROM employees e
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.id = ? AND e.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) return [];
        $formatted = [$this->format($row)];
        $this->attachHubIds($formatted, $tenantId);
        return $formatted[0];
    }

    /**
     * The full hub set of migration 151, attached to already-formatted rows.
     *
     * Batched — one query for the whole page — so the list does not fire a query
     * per technician. The primary hub_id leads the list even for older rows whose
     * join-table backfill has not run, so the edit form always shows at least the
     * hub the technician already had.
     */
    private function attachHubIds(array &$rows, int $tenantId): void
    {
        if (!$rows) return;
        $ids = array_values(array_filter(array_map(static fn ($r) => (int)($r['id'] ?? 0), $rows)));
        $byEmployee = [];
        if ($ids) {
            $placeholders = implode(',', array_fill(0, count($ids), '?'));
            $links = Database::fetchAll(
                "SELECT employee_id, hub_id FROM employee_hubs
                  WHERE tenant_id = ? AND employee_id IN ($placeholders)",
                array_merge([$tenantId], $ids)
            );
            foreach ($links as $link) {
                $byEmployee[(int)$link['employee_id']][] = (int)$link['hub_id'];
            }
        }
        /*
         * Only hubs that actually exist.
         *
         * This list is what the edit form seeds its hub picker from, and the
         * save then runs Mptv::requireHub over every id it gets back. So an id
         * in here that does not resolve is not a cosmetic gap — it is an id the
         * form cannot draw (the picker has no hub to name), cannot remove (you
         * cannot untick a row that was never drawn), and will be refused with
         * "Hub not found" on every save from then on. The record becomes
         * uneditable, and the message names a hub the user never chose.
         *
         * Migration 186 removes the links that had already been orphaned and
         * adds the foreign key that stops new ones. This filter is the part
         * that does not depend on the data being clean: whatever is in the
         * join table, this endpoint will not hand out an id it would reject.
         */
        $live = [];
        $candidates = [];
        foreach ($rows as $row) {
            if (($row['hub_id'] ?? 0) > 0) $candidates[(int)$row['hub_id']] = true;
            foreach ($byEmployee[(int)($row['id'] ?? 0)] ?? [] as $hubId) $candidates[$hubId] = true;
        }
        if ($candidates) {
            $keys = array_keys($candidates);
            $in   = implode(',', array_fill(0, count($keys), '?'));
            foreach (Database::fetchAll(
                "SELECT id FROM hubs WHERE tenant_id = ? AND id IN ($in)",
                array_merge([$tenantId], $keys)
            ) as $hub) {
                $live[(int)$hub['id']] = true;
            }
        }

        foreach ($rows as &$row) {
            $all = [];
            if (($row['hub_id'] ?? 0) > 0 && isset($live[(int)$row['hub_id']])) {
                $all[] = (int)$row['hub_id'];
            }
            foreach ($byEmployee[$row['id']] ?? [] as $hubId) {
                if (isset($live[$hubId]) && !in_array($hubId, $all, true)) $all[] = $hubId;
            }
            $row['hub_ids'] = $all;
        }
        unset($row);
    }

    /** Replace a technician's hub set. Primary stays employees.hub_id. */
    private function syncEmployeeHubs(int $employeeId, array $hubIds, int $tenantId): void
    {
        Database::execute(
            'DELETE FROM employee_hubs WHERE employee_id = ? AND tenant_id = ?',
            [$employeeId, $tenantId]
        );
        $seen = [];
        foreach ($hubIds as $hubId) {
            $hubId = (int)$hubId;
            if ($hubId <= 0 || in_array($hubId, $seen, true)) continue;
            $seen[] = $hubId;
            Database::insert('employee_hubs', [
                'tenant_id'   => $tenantId,
                'employee_id' => $employeeId,
                'hub_id'      => $hubId,
            ]);
        }
    }

    /**
     * hub_ids off the request. NULL when the key is absent (older client — leave
     * the mapping untouched); an int[] of positive ids otherwise, deduped.
     */
    private function parseHubIds(array $body): ?array
    {
        if (!array_key_exists('hub_ids', $body)) return null;
        $raw = $body['hub_ids'];
        if (!is_array($raw)) return [];
        $ids = [];
        foreach ($raw as $value) {
            $id = (int)$value;
            if ($id > 0 && !in_array($id, $ids, true)) $ids[] = $id;
        }
        return $ids;
    }

    private function format(array $row): array
    {
        return [
            'id'          => (int)$row['id'],
            'name'        => $row['name'],
            'email'       => $row['email'],
            'phone'       => $row['phone'],
            'designation' => $row['designation'],
            'department'  => $row['department'],
            'staff_role'  => $row['staff_role'],
            // The role written out. A custom role has no entry in the frontend's
            // STAFF_ROLE_LABELS mirror, and slugging then un-slugging the key
            // does not round-trip ("QC Auditor" -> "Qc Auditor"), so the label
            // travels with the record rather than being rebuilt from the key.
            'role_label'  => Mptv::staffRoleLabel((string)$row['staff_role']),
            // Salary terms were removed with migration 149, along with Payroll
            // and the columns themselves.
            // ── KYC and bank (migration 145) ─────────────────────────────
            // Aadhaar comes back in full so the employee's own edit form can
            // show what it is about to save; masking is done where it is drawn.
            'date_of_birth'     => $row['date_of_birth'] ?? null,
            'date_of_joining'   => $row['date_of_joining'] ?? null,
            'pan_no'            => $row['pan_no']     ?? '',
            'aadhaar_no'        => $row['aadhaar_no'] ?? '',
            'epf_no'            => $row['epf_no']     ?? '',
            'bank_account_no'   => $row['bank_account_no']   ?? '',
            'bank_ifsc'         => $row['bank_ifsc']         ?? '',
            'bank_name'         => $row['bank_name']         ?? '',
            'bank_account_name' => $row['bank_account_name'] ?? '',
            // Address + blood group (migration 203). Address is the postal address
            // HR keeps on the staff sheet; both come back in full for the edit form.
            'address'           => $row['address'] ?? null,
            'blood_group'       => $row['blood_group'] ?? '',
            'hub_id'      => (int)$row['hub_id'],
            'hub_name'    => $row['hub_name'] ?? null,
            'status'      => $row['status'],
            'notes'       => $row['notes'],
            'user_id'     => $row['user_id'] !== null ? (int)$row['user_id'] : null,
            'created_at'  => $row['created_at'],
            'updated_at'  => $row['updated_at'] ?? null,
        ];
    }

    /**
     * The KYC and bank details of migration 145.
     *
     * Same `$requireAll` contract as the operator and hub controllers: on
     * update, a key the caller did not send is left alone rather than blanked.
     * These columns are sparse — a PAN arrives weeks after the phone number —
     * and a PUT changing a designation must not wipe an Aadhaar.
     *
     * Every identifier is allowed to be empty. They are recorded as they turn
     * up, and refusing to save an employee because their EPF number has not
     * been issued yet would just get them entered with a placeholder.
     */
    private function kycFields(array $body, bool $requireAll): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach (['epf_no', 'bank_name', 'bank_account_name'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }

        if ($take('aadhaar_no')) {
            // Digits only — whatever spacing the typist used is presentation.
            $aadhaar = preg_replace('/\D+/', '', (string)($body['aadhaar_no'] ?? ''));
            if ($aadhaar !== '' && strlen($aadhaar) !== 12) {
                Response::error('Aadhaar number must be 12 digits', 422);
            }
            $out['aadhaar_no'] = $aadhaar;
        }

        if ($take('pan_no')) {
            $pan = strtoupper(trim((string)($body['pan_no'] ?? '')));
            if ($pan !== '' && !preg_match('/^[A-Z]{5}[0-9]{4}[A-Z]$/', $pan)) {
                Response::error('PAN must look like ABCDE1234F', 422);
            }
            $out['pan_no'] = $pan;
        }

        if ($take('bank_account_no')) {
            $acc = preg_replace('/\s+/', '', (string)($body['bank_account_no'] ?? ''));
            // Indian account numbers run 9-18 characters and are not all
            // digits at every bank, so the check is length and charset only.
            if ($acc !== '' && !preg_match('/^[A-Za-z0-9]{9,18}$/', $acc)) {
                Response::error('Bank account number must be 9 to 18 letters or digits', 422);
            }
            $out['bank_account_no'] = $acc;
        }

        if ($take('bank_ifsc')) {
            $ifsc = strtoupper(trim((string)($body['bank_ifsc'] ?? '')));
            // Four letters, a zero, then six of anything — the RBI's own shape.
            if ($ifsc !== '' && !preg_match('/^[A-Z]{4}0[A-Z0-9]{6}$/', $ifsc)) {
                Response::error('IFSC must look like SBIN0001234', 422);
            }
            $out['bank_ifsc'] = $ifsc;
        }

        if ($take('date_of_birth')) {
            $dob = trim((string)($body['date_of_birth'] ?? ''));
            if ($dob === '') {
                $out['date_of_birth'] = null;
            } else {
                $d = DateTime::createFromFormat('Y-m-d', $dob);
                // createFromFormat accepts 2024-02-31 and rolls it into March,
                // so the round-trip comparison is the actual validation.
                if (!$d || $d->format('Y-m-d') !== $dob) {
                    Response::error('Date of birth must be a real date in YYYY-MM-DD form', 422);
                }
                if ($d > new DateTime('today')) {
                    Response::error('Date of birth cannot be in the future', 422);
                }
                $out['date_of_birth'] = $dob;
            }
        }

        if ($take('date_of_joining')) {
            $doj = trim((string)($body['date_of_joining'] ?? ''));
            if ($doj === '') {
                $out['date_of_joining'] = null;
            } else {
                $d = DateTime::createFromFormat('Y-m-d', $doj);
                // Same round-trip check as the birth date — createFromFormat rolls
                // an impossible day into the next month, so re-formatting is the
                // real validation. A joining date may be today or a planned future
                // start, so it is not capped at "today" the way a birth date is.
                if (!$d || $d->format('Y-m-d') !== $doj) {
                    Response::error('Date of joining must be a real date in YYYY-MM-DD form', 422);
                }
                $out['date_of_joining'] = $doj;
            }
        }

        // Address + blood group (migration 203). Free text — an address takes any
        // shape and blood-group notation is not standard on the staff sheet
        // ("B Positive", "O+", "AB Negative"), so both are trimmed and stored as
        // given. Blank clears them like every other KYC field.
        if ($take('address')) {
            $out['address'] = trim((string)($body['address'] ?? '')) ?: null;
        }
        if ($take('blood_group')) {
            $bg = trim((string)($body['blood_group'] ?? ''));
            if (strlen($bg) > 20) {
                Response::error('Blood group is too long', 422);
            }
            $out['blood_group'] = $bg ?: null;
        }

        return $out;
    }
}
