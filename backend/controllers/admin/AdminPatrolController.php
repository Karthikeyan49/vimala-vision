<?php
declare(strict_types=1);

/**
 * MP TV v2 §9.5 — Patrol Day.
 *
 * "A designated day on which the Admin, along with a few staff, patrols all hubs
 * to monitor what is currently happening."
 *
 * A patrol is created for a date, staffed, and given one visit row per hub on
 * the round. `hub_ids` chooses those hubs; omitting it keeps the original
 * behaviour of seeding every active hub, because §9.5 reads "ALL hubs" and a
 * patrol where a hub simply never got a row would silently look complete.
 *
 * Choosing hubs is what makes a half-day round expressible. It is still opt-in:
 * a caller that does not send `hub_ids` gets the whole district as before.
 *
 * GET    /admin/patrols              — list (status, from, to)
 * POST   /admin/patrols              — plan one (hub_ids, else every active hub)
 * GET    /admin/patrols/{id}         — one patrol + staff + per-hub visits
 * PUT    /admin/patrols/{id}         — date / title / status / lead / staff / hubs
 * DELETE /admin/patrols/{id}         — cancel and remove
 * PUT    /admin/patrols/{id}/visits/{visit_id} — record findings at one hub
 * POST   /admin/patrols/{id}/staff   — set the party (replaces the list)
 */
class AdminPatrolController
{
    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'patrol_date' => 'p.patrol_date',
        'title'       => 'p.title',
        'led_by'      => 'e.name',
        'status'      => 'p.status',
        'created'     => 'p.created_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        // Four correlated subqueries in the select list — the row count runs on
        // the FROM alone so it never evaluates them. See ListQuery.
        $columns = "p.*, e.name AS led_by_name,
                       (SELECT COUNT(*) FROM patrol_day_visits v
                         WHERE v.patrol_day_id = p.id AND v.tenant_id = p.tenant_id) AS hub_count,
                       (SELECT COUNT(*) FROM patrol_day_visits v
                         WHERE v.patrol_day_id = p.id AND v.tenant_id = p.tenant_id
                           AND v.visited_at IS NOT NULL) AS visited_count,
                       (SELECT COUNT(*) FROM patrol_day_visits v
                         WHERE v.patrol_day_id = p.id AND v.tenant_id = p.tenant_id
                           AND v.hub_condition <> 'ok') AS issue_count,
                       (SELECT COUNT(*) FROM patrol_day_staff s
                         WHERE s.patrol_day_id = p.id AND s.tenant_id = p.tenant_id) AS staff_count";

        $sql = "FROM patrol_days p
                  LEFT JOIN employees e ON e.id = p.led_by AND e.tenant_id = p.tenant_id
                 WHERE p.tenant_id = ?";
        $params = [$tenantId];

        if ($s = $request->query('status')) { $sql .= ' AND p.status = ?';      $params[] = (string)$s; }
        if ($f = $request->query('from'))   { $sql .= ' AND p.patrol_date >= ?'; $params[] = (string)$f; }
        if ($t = $request->query('to'))     { $sql .= ' AND p.patrol_date <= ?'; $params[] = (string)$t; }

        [$rows, $pagination] = ListQuery::run(
            $request, $columns, $sql, $params, self::SORTABLE, 'id', 'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT p.*, e.name AS led_by_name FROM patrol_days p
               LEFT JOIN employees e ON e.id = p.led_by AND e.tenant_id = p.tenant_id
              WHERE p.id = ? AND p.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Patrol not found', 404);

        $data = $this->format($row);
        $data['visits'] = Database::fetchAll(
            "SELECT v.*, h.name AS hub_name, h.area AS hub_area, h.hub_code
               FROM patrol_day_visits v
               JOIN hubs h ON h.id = v.hub_id AND h.tenant_id = v.tenant_id
              WHERE v.patrol_day_id = ? AND v.tenant_id = ?
              ORDER BY h.name ASC",
            [$id, $tenantId]
        );
        $data['staff'] = Database::fetchAll(
            "SELECT s.employee_id, e.name, e.staff_role, e.phone
               FROM patrol_day_staff s
               JOIN employees e ON e.id = s.employee_id AND e.tenant_id = s.tenant_id
              WHERE s.patrol_day_id = ? AND s.tenant_id = ?
              ORDER BY e.name ASC",
            [$id, $tenantId]
        );

        // §9.5 addendum — the fibre trunks between hubs are patrolled too. Every
        // ACTIVE trunk is offered, left-joined to any check already made on this
        // patrol, so a trunk with no row reads as still-to-check rather than as
        // absent. Rows are created lazily on the first mark (see updateTrunkVisit)
        // which also means an older patrol picks the trunks up with no backfill.
        $data['trunk_visits'] = self::hasTrunkChecks()
            ? Database::fetchAll(
                "SELECT l.id AS trunk_link_id, l.link_code, l.name AS trunk_name,
                        fh.name AS from_hub_name, th.name AS to_hub_name,
                        tv.id AS visit_id, tv.checked_at, tv.has_defect,
                        tv.defect_details, tv.work_done
                   FROM mptv_trunk_links l
                   LEFT JOIN patrol_day_trunk_visits tv
                          ON tv.trunk_link_id = l.id
                         AND tv.patrol_day_id = ?
                         AND tv.tenant_id     = l.tenant_id
                   LEFT JOIN hubs fh ON fh.id = l.from_hub_id AND fh.tenant_id = l.tenant_id
                   LEFT JOIN hubs th ON th.id = l.to_hub_id   AND th.tenant_id = l.tenant_id
                  WHERE l.tenant_id = ? AND l.status = 'active'
                  ORDER BY l.name ASC",
                [$id, $tenantId]
            )
            : [];

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $date = trim((string)($body['patrol_date'] ?? ''));
        if ($date === '') Response::error('Patrol date is required', 422);
        if (!strtotime($date)) Response::error('Patrol date is not a valid date', 422);

        $ledBy = $this->integer($body['led_by'] ?? 0, 'led_by', 0);
        if ($ledBy > 0) {
            $e = Database::fetch('SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$ledBy, $tenantId]);
            if (!$e) Response::error('The employee leading this patrol was not found', 404);
        }

        // Resolved before the transaction opens: hubIds() answers with a 422 on a
        // bad list, and doing that mid-transaction would leave it open.
        $chosenHubs = $this->hubIds($body, 'hub_ids');
        if ($chosenHubs !== null && $chosenHubs === []) {
            Response::error('Pick at least one hub for this patrol', 422);
        }

        Database::beginTransaction();
        try {
            $id = Database::insert('patrol_days', [
                'tenant_id'   => $tenantId,
                'patrol_date' => date('Y-m-d', strtotime($date)),
                'title'       => trim((string)($body['title'] ?? '')) ?: ('Patrol ' . date('d M Y', strtotime($date))),
                'led_by'      => $ledBy > 0 ? $ledBy : null,
                'status'      => 'planned',
                'notes'       => trim((string)($body['notes'] ?? '')),
            ] + (self::hasPatrolTime() ? ['patrol_time' => $this->patrolTime($body['patrol_time'] ?? null)] : []));

            // The round. A hub with no row reads as nothing-to-do rather than as
            // not-yet-visited, so the rows are seeded up front either way — the
            // only question is which hubs are on it.
            $hubIds = $chosenHubs;
            if ($hubIds === null) {
                // §9.5's default: every active hub.
                $hubs = Database::fetchAll(
                    "SELECT id FROM hubs WHERE tenant_id = ? AND status = 'active'",
                    [$tenantId]
                );
                $hubIds = array_map(static fn(array $h): int => (int)$h['id'], $hubs);
            }
            foreach ($hubIds as $hubId) {
                Database::insert('patrol_day_visits', [
                    'tenant_id'     => $tenantId,
                    'patrol_day_id' => $id,
                    'hub_id'        => $hubId,
                    'hub_condition' => 'ok',
                ]);
            }

            foreach ($this->staffIds($body) as $empId) {
                Database::execute(
                    'INSERT IGNORE INTO patrol_day_staff (tenant_id, patrol_day_id, employee_id) VALUES (?, ?, ?)',
                    [$tenantId, $id, $empId]
                );
            }

            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[Patrol] create failed: ' . $e->getMessage());
            Response::error('Could not create the patrol', 500);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Patrol day planned', 201);
    }

    public function update(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Patrol ID', 1);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $patrol = Database::fetch('SELECT * FROM patrol_days WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$patrol) Response::error('Patrol not found', 404);

        $updates = [];
        foreach (['title', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (isset($body['status'])) {
            if (!in_array($body['status'], Mptv::PATROL_STATUSES, true)) {
                Response::error('Status must be one of: ' . implode(', ', Mptv::PATROL_STATUSES), 422);
            }
            $updates['status'] = $body['status'];
        }
        if (array_key_exists('led_by', $body)) {
            $ledBy = $this->integer($body['led_by'], 'led_by', 0);
            $updates['led_by'] = $ledBy > 0 ? $ledBy : null;
        }
        if (isset($body['patrol_date'])) {
            $timestamp = strtotime((string)$body['patrol_date']);
            if ($timestamp === false) Response::error('Patrol date is not a valid date', 422);
            $updates['patrol_date'] = date('Y-m-d', $timestamp);
        }
        // Sent as "" to clear it — a round that no longer has a set time is a
        // real answer, and distinct from not mentioning the field at all.
        if (array_key_exists('patrol_time', $body) && self::hasPatrolTime()) {
            $updates['patrol_time'] = $this->patrolTime($body['patrol_time']);
        }

        $round = $this->hubIds($body, 'hub_ids');
        if ($round !== null) {
            if ($round === []) Response::error('A patrol needs at least one hub on the round', 422);
            // Vetted before a single column is written: refusing afterwards
            // would leave the date and title saved against a round that was not.
            $this->assertRoundKeepsFindings($id, $tenantId, $round);
        }

        /*
         * `updated_at` has to move for a change to the round or the team, not
         * only for a change to a column on this row.
         *
         * `Database::update` with nothing to set is not called at all, so
         * re-planning which hubs are walked — the commonest edit there is —
         * left the patrol reading as last touched when it was created. The
         * timestamp is the database's (`ON UPDATE CURRENT_TIMESTAMP`); this
         * only makes sure the row is written when something about the patrol
         * genuinely changed.
         */
        $touchesRound = $round !== null || array_key_exists('staff_ids', $body);
        if ($updates) {
            Database::update('patrol_days', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        } elseif ($touchesRound) {
            Database::execute(
                'UPDATE patrol_days SET updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                [$id, $tenantId]
            );
        }

        if (array_key_exists('staff_ids', $body)) {
            Database::execute('DELETE FROM patrol_day_staff WHERE patrol_day_id = ? AND tenant_id = ?', [$id, $tenantId]);
            foreach ($this->staffIds($body) as $empId) {
                Database::execute(
                    'INSERT IGNORE INTO patrol_day_staff (tenant_id, patrol_day_id, employee_id) VALUES (?, ?, ?)',
                    [$tenantId, $id, $empId]
                );
            }
        }

        if ($round !== null) {
            $this->setRound($id, $tenantId, $round);

            /*
             * Changing the round changes whether the patrol is finished.
             *
             * updateVisit() closes a patrol once nothing is left unvisited, but
             * adding a hub to a closed patrol leaves it reading "completed" with
             * work outstanding, and dropping the last unvisited hub leaves it
             * open with nothing left to do. Recomputed here for the same reason
             * it is computed there — nobody should have to remember to.
             *
             * Skipped when the same request set a status explicitly: an operator
             * saying "cancelled" outranks anything inferred from the rows.
             */
            if (!isset($body['status']) && ($patrol['status'] ?? '') !== 'cancelled') {
                $left = Database::count(
                    'SELECT COUNT(*) AS cnt FROM patrol_day_visits
                      WHERE patrol_day_id = ? AND tenant_id = ? AND visited_at IS NULL',
                    [$id, $tenantId]
                );
                $total = Database::count(
                    'SELECT COUNT(*) AS cnt FROM patrol_day_visits
                      WHERE patrol_day_id = ? AND tenant_id = ?',
                    [$id, $tenantId]
                );
                $settled = $total > 0 && $left === 0
                    ? 'completed'
                    : (($patrol['status'] ?? '') === 'completed' ? 'in_progress' : null);
                if ($settled !== null && $settled !== ($patrol['status'] ?? '')) {
                    Database::update('patrol_days', ['status' => $settled], ['id' => $id, 'tenant_id' => $tenantId]);
                }
            }
        }

        Response::success($this->fetchOne($id, $tenantId), 'Patrol updated');
    }

    /** Record what was found at one hub — the point of the whole module. */
    public function updateVisit(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Patrol ID', 1);
        $visitId  = $this->integer($request->param('visit_id'), 'Visit ID', 1);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $visit = Database::fetch(
            'SELECT * FROM patrol_day_visits WHERE id = ? AND patrol_day_id = ? AND tenant_id = ? LIMIT 1',
            [$visitId, $id, $tenantId]
        );
        if (!$visit) Response::error('That hub is not on this patrol', 404);

        $updates = [];
        if (array_key_exists('findings', $body)) $updates['findings'] = trim((string)$body['findings']);
        if (isset($body['condition'])) {
            if (!in_array($body['condition'], Mptv::PATROL_CONDITIONS, true)) {
                Response::error('Condition must be one of: ' . implode(', ', Mptv::PATROL_CONDITIONS), 422);
            }
            $updates['hub_condition'] = $body['condition'];
        }
        // Marking it visited is the common case, so it is implied by sending
        // findings rather than needing a second call.
        if (!empty($body['visited']) || array_key_exists('findings', $body)) {
            $updates['visited_at'] = $visit['visited_at'] ?: date('Y-m-d H:i:s');
        }

        if ($updates) {
            Database::update('patrol_day_visits', $updates, ['id' => $visitId, 'tenant_id' => $tenantId]);
            // Recording a hub is a change to the patrol, so the patrol's own
            // "last updated" moves with it. The visit rows carry their own
            // timestamps; this is the parent the detail page reads.
            Database::execute(
                'UPDATE patrol_days SET updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                [$id, $tenantId]
            );
        }

        // A patrol with every hub seen is finished; saying so here saves the
        // person on the road remembering to close it.
        $remaining = Database::count(
            'SELECT COUNT(*) AS cnt FROM patrol_day_visits WHERE patrol_day_id = ? AND tenant_id = ? AND visited_at IS NULL',
            [$id, $tenantId]
        );
        if ($remaining === 0) {
            Database::update('patrol_days', ['status' => 'completed'], ['id' => $id, 'tenant_id' => $tenantId]);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Hub updated');
    }

    /**
     * Record a trunk-line check on this patrol — the fibre run's own findings.
     *
     * Keyed on trunk_link_id, not a visit-row id, because the panel offers every
     * active trunk whether or not it has been touched yet. The row is created the
     * first time a trunk is marked and updated after that; the UNIQUE key on
     * (tenant, patrol, trunk) is what makes that an upsert.
     */
    public function updateTrunkVisit(Request $request): void
    {
        if (!self::hasTrunkChecks()) {
            Response::error('Trunk-line checks are not set up yet — run migration 195', 503);
        }
        $id       = $this->integer($request->param('id'), 'Patrol ID', 1);
        $trunkId  = $this->integer($request->param('trunk_link_id'), 'Trunk link ID', 1);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $patrol = Database::fetch('SELECT id FROM patrol_days WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$patrol) Response::error('Patrol not found', 404);

        $link = Database::fetch('SELECT id FROM mptv_trunk_links WHERE id = ? AND tenant_id = ? LIMIT 1', [$trunkId, $tenantId]);
        if (!$link) Response::error('That trunk link was not found', 404);

        $hasDefect     = !empty($body['has_defect']);
        $defectDetails = trim((string)($body['defect_details'] ?? ''));
        $workDone      = trim((string)($body['work_done'] ?? ''));
        // A defect that is only a checkbox says nothing anyone can act on later.
        if ($hasDefect && $defectDetails === '') {
            Response::error('Describe the defect you are marking on this trunk line', 422);
        }
        // Any input at all is a check, mirroring how a hub is marked seen. Clearing
        // everything and unticking "checked" is how a trunk is set back to pending.
        $checked = !empty($body['checked']) || $hasDefect || $defectDetails !== '' || $workDone !== '';

        $existing = Database::fetch(
            'SELECT id, checked_at FROM patrol_day_trunk_visits
              WHERE patrol_day_id = ? AND trunk_link_id = ? AND tenant_id = ? LIMIT 1',
            [$id, $trunkId, $tenantId]
        );
        // The first check stamps the time; later edits keep it so it reads as when
        // the trunk was walked, not when its note was last touched.
        $checkedAt = $checked ? ($existing['checked_at'] ?? date('Y-m-d H:i:s')) : null;

        $fields = [
            'checked_at'     => $checkedAt,
            'has_defect'     => $hasDefect ? 1 : 0,
            'defect_details' => $defectDetails !== '' ? $defectDetails : null,
            'work_done'      => $workDone !== '' ? $workDone : null,
        ];
        if ($existing) {
            Database::update('patrol_day_trunk_visits', $fields, ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]);
        } else {
            Database::insert('patrol_day_trunk_visits',
                ['tenant_id' => $tenantId, 'patrol_day_id' => $id, 'trunk_link_id' => $trunkId] + $fields);
        }

        Database::execute('UPDATE patrol_days SET updated_at = NOW() WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);

        Response::success($this->fetchOne($id, $tenantId), 'Trunk line updated');
    }

    public function destroy(Request $request): void
    {
        $id       = $this->integer($request->param('id'), 'Patrol ID', 1);
        $tenantId = Database::tenantId();

        $patrol = Database::fetch('SELECT id FROM patrol_days WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$patrol) Response::error('Patrol not found', 404);

        Database::beginTransaction();
        try {
            Database::execute('DELETE FROM patrol_day_visits WHERE patrol_day_id = ? AND tenant_id = ?', [$id, $tenantId]);
            Database::execute('DELETE FROM patrol_day_staff  WHERE patrol_day_id = ? AND tenant_id = ?', [$id, $tenantId]);
            Database::execute('DELETE FROM patrol_days        WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[Patrol] delete failed: ' . $e->getMessage());
            Response::error('Could not delete the patrol', 500);
        }

        Response::success(null, 'Patrol deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /** Employee ids from the body, filtered to ones that actually exist here. */
    private function staffIds(array $body): array
    {
        $raw = $body['staff_ids'] ?? [];
        if (!is_array($raw)) Response::error('staff_ids must be an array', 422);
        if (count($raw) > 500) Response::error('staff_ids cannot contain more than 500 employees', 422);
        $ids = [];
        foreach ($raw as $index => $value) {
            $ids[] = $this->integer($value, "staff_ids[$index]", 1);
        }
        $ids = array_values(array_unique($ids));
        if (!$ids) return [];

        $place = implode(',', array_fill(0, count($ids), '?'));
        $rows  = Database::fetchAll(
            "SELECT id FROM employees WHERE tenant_id = ? AND id IN ($place)",
            array_merge([Database::tenantId()], $ids)
        );
        return array_map(static fn(array $r): int => (int)$r['id'], $rows);
    }

    /**
     * Hub ids from the body, filtered to hubs that actually exist here.
     *
     * Returns null when the key is absent, which is how "leave the round alone"
     * is told apart from "the round is now these hubs" — an empty array is a
     * real answer and must not read as "no preference".
     */
    private function hubIds(array $body, string $field): ?array
    {
        if (!array_key_exists($field, $body)) return null;

        $raw = $body[$field];
        if (!is_array($raw)) Response::error("{$field} must be an array", 422);
        if (count($raw) > 500) Response::error("{$field} cannot contain more than 500 hubs", 422);

        $ids = [];
        foreach ($raw as $index => $value) {
            $ids[] = $this->integer($value, "{$field}[{$index}]", 1);
        }
        $ids = array_values(array_unique($ids));
        if (!$ids) return [];

        $place = implode(',', array_fill(0, count($ids), '?'));
        $rows  = Database::fetchAll(
            "SELECT id FROM hubs WHERE tenant_id = ? AND id IN ($place)",
            array_merge([Database::tenantId()], $ids)
        );
        return array_map(static fn(array $r): int => (int)$r['id'], $rows);
    }

    /** This patrol's visit rows. Keyed on patrol_day_id — the table is shared. */
    private function roundRows(int $patrolId, int $tenantId): array
    {
        return Database::fetchAll(
            'SELECT v.hub_id, v.visited_at, v.findings, v.hub_condition, h.name AS hub_name
               FROM patrol_day_visits v
               JOIN hubs h ON h.id = v.hub_id AND h.tenant_id = v.tenant_id
              WHERE v.patrol_day_id = ? AND v.tenant_id = ?',
            [$patrolId, $tenantId]
        );
    }

    /**
     * Refuse a round that would delete findings.
     *
     * A hub already walked is not dropped silently: its findings ARE the record
     * of what the round found, and a mis-click on a picker is not a reason to
     * delete them. The refusal names the hubs so it can be acted on.
     */
    private function assertRoundKeepsFindings(int $patrolId, int $tenantId, array $hubIds): void
    {
        $keep     = array_flip($hubIds);
        $recorded = [];
        foreach ($this->roundRows($patrolId, $tenantId) as $row) {
            if (isset($keep[(int)$row['hub_id']])) continue;
            if ($this->wasWalked($row)) $recorded[] = (string)$row['hub_name'];
        }
        if (!$recorded) return;

        sort($recorded);
        Response::error(
            'These hubs have already been recorded on this patrol and cannot be '
            . 'taken off it: ' . implode(', ', $recorded)
            . '. Clear their findings first, or leave them on the round.',
            409
        );
    }

    /** Anything recorded against a visit means somebody was there. */
    private function wasWalked(array $row): bool
    {
        return $row['visited_at'] !== null
            || trim((string)($row['findings'] ?? '')) !== ''
            || ($row['hub_condition'] ?? 'ok') !== 'ok';
    }

    /**
     * Make this patrol's round exactly $hubIds.
     *
     * Every query is keyed on `patrol_day_id` as well as the tenant, so editing
     * one patrol's round can never touch another's rows — the visit table is
     * shared and `hub_id` alone does not identify a row.
     *
     * Call assertRoundKeepsFindings() first; this drops what is no longer
     * wanted without asking again.
     */
    private function setRound(int $patrolId, int $tenantId, array $hubIds): void
    {
        $existing = $this->roundRows($patrolId, $tenantId);

        $keep = array_flip($hubIds);
        $drop = [];
        foreach ($existing as $row) {
            $hubId = (int)$row['hub_id'];
            if (isset($keep[$hubId]) || $this->wasWalked($row)) continue;
            $drop[] = $hubId;
        }

        if ($drop) {
            $place = implode(',', array_fill(0, count($drop), '?'));
            Database::execute(
                "DELETE FROM patrol_day_visits
                  WHERE patrol_day_id = ? AND tenant_id = ? AND hub_id IN ($place)",
                array_merge([$patrolId, $tenantId], $drop)
            );
        }

        $have = [];
        foreach ($existing as $row) $have[(int)$row['hub_id']] = true;
        foreach ($hubIds as $hubId) {
            if (isset($have[$hubId])) continue;
            Database::execute(
                'INSERT IGNORE INTO patrol_day_visits (tenant_id, patrol_day_id, hub_id, hub_condition)
                 VALUES (?, ?, ?, ?)',
                [$tenantId, $patrolId, $hubId, 'ok']
            );
        }
    }

    private function integer(mixed $value, string $field, int $minimum): int
    {
        if (filter_var($value, FILTER_VALIDATE_INT) === false) {
            Response::error("{$field} must be an integer", 422);
        }
        $number = (int)$value;
        if ($number < $minimum || $number > 2_147_483_647) {
            Response::error("{$field} must be between {$minimum} and 2147483647", 422);
        }
        return $number;
    }

    /**
     * "09:30" out of whatever the form sent, or null for no set time.
     *
     * Accepts the HH:MM an <input type="time"> produces and the HH:MM:SS a
     * round-trip through the database adds, and refuses anything else rather
     * than letting `strtotime` read "the round" as a time of day.
     */
    private function patrolTime($raw): ?string
    {
        $value = trim((string)($raw ?? ''));
        if ($value === '') return null;
        if (!preg_match('/^([01][0-9]|2[0-3]):([0-5][0-9])(:[0-5][0-9])?$/', $value)) {
            Response::error('Patrol time must be a time of day, like 09:30', 422);
        }
        return substr($value, 0, 5) . ':00';
    }

    /** False until migration 176 has run, so a build can land before it does. */
    private static function hasPatrolTime(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['patrol_days', 'patrol_time']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Patrol] patrol_time probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** False until migration 195 has run, so a build can land before it does. */
    private static function hasTrunkChecks(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'patrol_day_trunk_visits'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Patrol] trunk-check probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT p.*, e.name AS led_by_name FROM patrol_days p
               LEFT JOIN employees e ON e.id = p.led_by AND e.tenant_id = p.tenant_id
              WHERE p.id = ? AND p.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'            => (int)$row['id'],
            'patrol_date'   => $row['patrol_date'],
            'title'         => $row['title'],
            'led_by'        => $row['led_by'] !== null ? (int)$row['led_by'] : null,
            'led_by_name'   => $row['led_by_name'] ?? null,
            'status'        => $row['status'],
            'notes'         => $row['notes'],
            'hub_count'     => isset($row['hub_count'])     ? (int)$row['hub_count']     : null,
            'visited_count' => isset($row['visited_count']) ? (int)$row['visited_count'] : null,
            'issue_count'   => isset($row['issue_count'])   ? (int)$row['issue_count']   : null,
            'staff_count'   => isset($row['staff_count'])   ? (int)$row['staff_count']   : null,
            // HH:MM, or null for a round planned as a day's work with no set
            // time. Trimmed of the seconds MySQL stores but nobody plans in.
            'patrol_time'   => isset($row['patrol_time']) && $row['patrol_time'] !== null
                ? substr((string)$row['patrol_time'], 0, 5)
                : null,
            'created_at'    => $row['created_at'],
            // The detail page showed `created_at` under a "Last updated" label,
            // so it could never change. This is the column that does.
            'updated_at'    => $row['updated_at'] ?? $row['created_at'],
        ];
    }
}
