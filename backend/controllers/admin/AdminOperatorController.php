<?php
declare(strict_types=1);

/**
 * MP TV — Admin Operator Controller (req.md §1)
 *
 * An Operator is a Local Cable Operator: MP TV's client, who holds their own
 * customer list. They do not sign in — the Operator portal was withdrawn, and
 * `operators.user_id` with it (migration 114). MP TV staff maintain the record.
 *
 * An operator is not billed. Migration 128 removed operator recharge entirely —
 * MP TV collects from customers only — so an operator now references nothing
 * and is referenced by nothing.
 *
 * GET    /admin/operators                  — list (filters: status, hub_id, search)
 * GET    /admin/operators/{id}             — one operator + summary counts
 * POST   /admin/operators                  — create
 * PUT    /admin/operators/{id}             — update
 * DELETE /admin/operators/{id}             — delete
 */
class AdminOperatorController
{
    /**
     * The eight groups anyone can actually have. A closed set, so it is a
     * constant rather than a `settings` dropdown — nobody is going to invent a
     * ninth blood group and need it saved for reuse.
     */
    private const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

    /**
     * `draft` is a record somebody started and could not finish: the TCCL ID
     * has not come back yet, the coordinates need a site visit. It is a third
     * STATE, not a third kind of operator — a draft that gets its missing
     * fields is switched to active and is thereafter indistinguishable from one
     * that was complete on the first save.
     *
     * Every picker that offers an operator already asks for `status=active`,
     * so none of them can offer a draft. The COUNTS did not: hub operator
     * totals in AdminHubController and ReportCatalog counted whatever pointed
     * at the hub, so they exclude `draft` explicitly now. Anything keyed off a
     * ledger or a ticket cannot reach one, having nothing to join to.
     */
    public const DRAFT = 'draft';

    private const STATUSES = ['active', 'inactive', self::DRAFT];

    /**
     * Latitude/longitude for a draft: validated when present, absent when not.
     *
     * The columns are NOT NULL with a 0.0000000 default, so "no coordinates"
     * is stored as 0,0 — which is a real point in the Atlantic. Nothing plots a
     * draft, and finishing one requires real coordinates through the ordinary
     * path, so the pair never escapes this state.
     */
    private static function optionalLatLng(array $body, ?array $existing = null): array
    {
        $lat = array_key_exists('latitude', $body)  ? $body['latitude']  : ($existing['latitude']  ?? null);
        $lng = array_key_exists('longitude', $body) ? $body['longitude'] : ($existing['longitude'] ?? null);

        if ($lat === null || $lat === '' || $lng === null || $lng === '') return [0.0, 0.0];

        $lat = (float)$lat;
        $lng = (float)$lng;
        if ($lat < -90 || $lat > 90)   Response::error('Latitude must be between -90 and 90', 422);
        if ($lng < -180 || $lng > 180) Response::error('Longitude must be between -180 and 180', 422);

        return [$lat, $lng];
    }

    /**
     * Sortable columns, as a whitelist. The key is what the client sends; the
     * SQL expression is never taken from the request. See ListQuery.
     */
    private const SORTABLE = [
        'name'       => 'o.name',
        'code'       => 'o.operator_code',
        'tccl'       => 'o.code',
        'phone'      => 'o.phone',
        'area'       => 'o.area',
        'taluk'      => 'o.taluk',
        'hub'        => 'h.name',
        'incharge'   => 'e.name',
        'stb_count'  => 'o.stb_count',
        'internet'   => 'o.internet_count',
        'railwire'   => 'o.railwire_count',
        'provider'   => 'o.line_provider',
        'activated'  => 'o.activation_date',
        'service'    => 'o.service_date',
        'status'     => 'o.status',
        'created'    => 'o.created_at',
    ];

    /**
     * The values the Area and Taluk filters can offer.
     *
     * Both are free text on the operator record, so the only truthful list is
     * the one already in the column. Blank entries are dropped rather than
     * offered as an unnamed option.
     */
    public function facets(Request $request): void
    {
        $tenantId = Database::tenantId();
        $areas = Database::fetchAll(
            "SELECT DISTINCT area FROM operators
              WHERE tenant_id = ? AND area <> '' ORDER BY area",
            [$tenantId]
        );
        $taluks = Database::fetchAll(
            "SELECT DISTINCT taluk FROM operators
              WHERE tenant_id = ? AND taluk <> '' ORDER BY taluk",
            [$tenantId]
        );
        Response::success([
            'areas'  => array_column($areas, 'area'),
            'taluks' => array_column($taluks, 'taluk'),
        ]);
    }

    /**
     * What an operator HOLDS and what has been DONE for them, per row.
     *
     * The same four numbers the operator's own page opens with, and the same
     * SQL — see ReportCatalog::attachOperatorHoldings, which asks these
     * questions for the report engine. They are here so the list export can
     * carry them: a spreadsheet of operators that cannot say who is holding
     * boxes or who has open calls is the spreadsheet somebody then has to go
     * and fill in by hand, one operator page at a time.
     *
     * Correlated subqueries rather than joins, and they have to be. `machines`
     * has no operator column — the trail runs through the sale — and an
     * operator has many sales, many replacements and many tickets, so joining
     * any of them would multiply the operator row and wrong every other column
     * on it: stb_count would rise with the number of tickets raised.
     *
     * Measured over the full 551-operator list before being added
     * unconditionally: 57ms. A `with_activity` flag to keep them off the normal
     * page would have been complexity bought for nothing.
     */
    private const ACTIVITY_COLUMNS = "
        (SELECT COUNT(*)
           FROM mptv_sale_items li
           JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = o.tenant_id
           JOIN machines   m ON m.id = li.unit_id AND m.tenant_id = s.tenant_id
          WHERE s.operator_id = o.id
            AND s.status <> 'void'{ACTIVE_LI}
            AND li.unit_id IS NOT NULL
            AND m.status IN ('issued', 'active')
            AND s.id = (SELECT MAX(s2.id)
                          FROM mptv_sale_items li2
                          JOIN mptv_sales s2 ON s2.id = li2.sale_id
                         WHERE li2.unit_id = li.unit_id AND s2.status <> 'void'{ACTIVE_LI2})) AS boxes_held,
        (SELECT COUNT(*) FROM mptv_box_replacements r
          WHERE r.operator_id = o.id AND r.tenant_id = o.tenant_id) AS box_adjustments,
        (SELECT COUNT(*) FROM tickets t
          WHERE t.tenant_id = o.tenant_id AND t.operator_id = o.id) AS service_calls,
        (SELECT COUNT(*) FROM tickets t
          WHERE t.tenant_id = o.tenant_id AND t.operator_id = o.id
            AND t.status NOT IN ('resolved', 'closed')) AS service_calls_open,
        (SELECT MAX(t.created_at) FROM tickets t
          WHERE t.tenant_id = o.tenant_id AND t.operator_id = o.id) AS last_service_call";

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $from = 'FROM operators o
                  LEFT JOIN hubs h ON h.id = o.hub_id AND h.tenant_id = o.tenant_id
                  LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id
                 WHERE o.tenant_id = ?';
        $params = [$tenantId];

        if ($status = $request->query('status')) {
            $from .= ' AND o.status = ?';
            $params[] = (string)$status;
        }
        if ($hubId = $request->query('hub_id')) {
            $from .= ' AND o.hub_id = ?';
            $params[] = (int)$hubId;
        }
        if ($taluk = $request->query('taluk')) {
            $from .= ' AND o.taluk = ?';
            $params[] = (string)$taluk;
        }
        if ($area = $request->query('area')) {
            $from .= ' AND o.area = ?';
            $params[] = (string)$area;
        }
        // "Has a box out with them" is the question the desk actually asks, so
        // the filter is presence rather than a number to type.
        $stb = (string)($request->query('stb') ?? '');
        if ($stb === 'with')    { $from .= ' AND o.stb_count > 0'; }
        if ($stb === 'without') { $from .= ' AND o.stb_count = 0'; }
        if ($q = $request->query('search')) {
            // The four network IDs are in here because they are how the client
            // actually refers to an operator on the phone — "check RPT6197" —
            // and a search that cannot find them sends staff back to the sheet.
            $from .= ' AND (o.name LIKE ? OR o.operator_code LIKE ? OR o.code LIKE ? OR o.phone LIKE ?'
                   . ' OR o.area LIKE ? OR o.taluk LIKE ?'
                   . ' OR o.tcoa_id LIKE ? OR o.tic_id LIKE ? OR o.railwire_id LIKE ? OR o.bsnl_id LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 10; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            'o.*, h.name AS hub_name, h.district AS hub_district, e.name AS service_incharge_name, '
                // {ACTIVE_LI}: a line released by a return (migration 204) holds
                // nothing; a box in Old stock or in service is no longer theirs.
                . strtr(self::ACTIVITY_COLUMNS, [
                    '{ACTIVE_LI}'  => Mptv::activeSaleLine('li'),
                    '{ACTIVE_LI2}' => Mptv::activeSaleLine('li2'),
                ]),
            $from,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT o.*, h.name AS hub_name, h.district AS hub_district, e.name AS service_incharge_name
               FROM operators o
               LEFT JOIN hubs h ON h.id = o.hub_id AND h.tenant_id = o.tenant_id
               LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id
              WHERE o.id = ? AND o.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Operator not found', 404);

        /*
         * Customer and recharge rollups lived here until migrations 116 and 128
         * severed and de-billed them, and for a while the record was all there
         * was to return. Three things point back at an operator again, and each
         * of them is a question somebody opens this page to ask:
         *
         *   the boxes they hold      which numbered units are with them now
         *   what has been swapped    the adjustment register, their rows only
         *   how much service         how many jobs have been done for them
         *
         * Each is guarded on its own table, so a build that lands ahead of a
         * migration returns the record with that section missing rather than a
         * 500 on the whole page.
         */
        $detail = $this->format($row, $this->internetBreakdown($id, $tenantId));
        $detail['units']         = $this->unitsHeld($id, $tenantId);
        $detail['replacements']  = $this->replacementsFor($id, $tenantId);
        $detail['service_stats'] = $this->serviceStats($id, $tenantId);

        Response::success($detail);
    }

    // customers() served §1.14 — an operator's own customer list — at
    // GET /admin/operators/{id}/customers. Migration 116 severed operators from
    // customers, so there is no list to return and the route is gone with it.

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        // req.md §1.9 — all of these are mandatory when adding an Operator.
        // `code` carries the TCCL ID NO from the client's operator sheet: the
        // one column filled on every one of their 827 rows, and what they mean
        // when they say "the operator's ID".
        $name  = trim((string)($body['name']  ?? ''));
        $code  = trim((string)($body['code']  ?? ''));
        $area  = trim((string)($body['area']  ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $hubId = (int)($body['hub_id'] ?? 0);

        // A draft is an operator somebody has started and cannot finish yet —
        // the TCCL ID has not come back, the coordinates need a site visit. It
        // is held to the name alone, because a form that refuses to save what
        // has been typed sends the typist to a notepad, and the notepad is
        // where the record then lives until it is lost.
        //
        // Everything still gets VALIDATED if it was filled in; only the
        // requirement is lifted. A missing hub is stored as NULL rather than 0
        // (migration 169) — 0 is a hub id that does not exist, and the foreign
        // key rejected it — so a draft cannot be mistaken for an operator
        // assigned to some hub that is not there.
        $isDraft = ($body['status'] ?? '') === self::DRAFT;

        if ($name === '') Response::error('Operator name is required', 422);

        if ($isDraft) {
            $phone = $phone === '' ? '' : Phone::optional($phone);
            if ($hubId > 0) Mptv::requireHub($hubId, $tenantId);
            [$lat, $lng] = self::optionalLatLng($body);
        } else {
            if ($code === '') Response::error('TCCL ID is required', 422);
            if ($area === '') Response::error('Area is required', 422);
            $phone = Phone::required($phone);
            Mptv::requireHub($hubId, $tenantId);
            [$lat, $lng] = Mptv::requireLatLng($body);
        }

        $email = strtolower(trim((string)($body['email'] ?? '')));
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Email is not valid', 422);
        }

        // Skipped for a blank code, which only a draft can have: several drafts
        // waiting on their TCCL IDs are not duplicates of one another.
        $dup = $code === '' ? null : Database::fetch(
            'SELECT operator_code, name FROM operators WHERE code = ? AND tenant_id = ? LIMIT 1',
            [$code, $tenantId]
        );
        if ($dup) {
            Response::error(
                'TCCL ID ' . $code . ' already belongs to ' . $dup['name'] . ' (' . $dup['operator_code'] . ')',
                409
            );
        }

        [$id] = Mptv::insertWithCode('operators', 'operator_code', 'OPR', $tenantId, [
            'tenant_id'      => $tenantId,
            'name'           => $name,
            'contact_person' => trim((string)($body['contact_person'] ?? '')),
            'phone'          => $phone,
            'email'          => $email !== '' ? $email : null,
            'code'           => $code,
            'area'           => $area,
            'hub_id'         => $hubId > 0 ? $hubId : null,
            'latitude'       => $lat,
            'longitude'      => $lng,
            'address'        => trim((string)($body['address']  ?? '')),
            'city'           => trim((string)($body['city']     ?? '')),
            'district'       => trim((string)($body['district'] ?? '')),
            'state'          => trim((string)($body['state']    ?? '')),
            'pincode'        => trim((string)($body['pincode']  ?? '')),
            'status'         => in_array($body['status'] ?? '', self::STATUSES, true) ? $body['status'] : 'active',
            'notes'          => trim((string)($body['notes'] ?? '')),
        ] + $this->profileFields($body, true, $tenantId));

        // After the insert, because the rows are keyed on the operator id. It
        // rewrites internet_count and railwire_count, so it must come last.
        $breakdown = $this->breakdownFromBody($body);
        if ($breakdown !== null) $this->saveInternetBreakdown($id, $tenantId, $breakdown);

        $row = Database::fetch(
            'SELECT o.*, h.name AS hub_name, e.name AS service_incharge_name FROM operators o
               LEFT JOIN hubs h ON h.id = o.hub_id AND h.tenant_id = o.tenant_id
               LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id
              WHERE o.id = ? LIMIT 1',
            [$id]
        );
        Response::success($this->format($row, $this->internetBreakdown($id, $tenantId)), 'Operator created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $operator = Database::fetch('SELECT * FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$operator) Response::error('Operator not found', 404);

        $updates = [];
        foreach (['name', 'contact_person', 'phone', 'area', 'address', 'city', 'district', 'state', 'pincode', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        // Draft if this request says so, or if it is silent and the record is
        // already one — editing a draft's notes must not start demanding the
        // fields it is a draft for want of.
        $isDraft = isset($body['status'])
            ? $body['status'] === self::DRAFT
            : ($operator['status'] ?? '') === self::DRAFT;

        if (isset($updates['name']) && $updates['name'] === '')  Response::error('Operator name cannot be empty', 422);
        // Normalised, not just non-empty: a PUT is the other door into this
        // column and it has to hold the same ten digits a POST does.
        if (isset($updates['phone'])) {
            $updates['phone'] = $isDraft && $updates['phone'] === ''
                ? '' : Phone::required($updates['phone']);
        }
        if (!$isDraft && isset($updates['area']) && $updates['area'] === '') {
            Response::error('Area cannot be empty', 422);
        }

        if (isset($body['code'])) {
            $code = trim((string)$body['code']);
            if ($code === '' && !$isDraft) Response::error('TCCL ID cannot be empty', 422);
            $dup = $code === '' ? null : Database::fetch(
                'SELECT operator_code, name FROM operators WHERE code = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                [$code, $tenantId, $id]
            );
            if ($dup) {
                Response::error(
                    'TCCL ID ' . $code . ' already belongs to ' . $dup['name'] . ' (' . $dup['operator_code'] . ')',
                    409
                );
            }
            $updates['code'] = $code;
        }
        if (isset($body['email'])) {
            $email = strtolower(trim((string)$body['email']));
            if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Email is not valid', 422);
            }
            $updates['email'] = $email !== '' ? $email : null;
        }
        if (isset($body['hub_id'])) {
            $hubId = (int)$body['hub_id'];
            // A non-draft with no hub never gets past requireHub, so reaching
            // the assignment with 0 means this is a draft that has not been
            // given one. NULL is how the column spells that — migration 169.
            if ($hubId > 0 || !$isDraft) Mptv::requireHub($hubId, $tenantId);
            $updates['hub_id'] = $hubId > 0 ? $hubId : null;
        }
        if (array_key_exists('latitude', $body) || array_key_exists('longitude', $body)) {
            [$lat, $lng] = $isDraft
                ? self::optionalLatLng($body, $operator)
                : Mptv::requireLatLng($body, $operator);
            $updates['latitude']  = $lat;
            $updates['longitude'] = $lng;
        }
        if (isset($body['status']) && in_array($body['status'], self::STATUSES, true)) {
            // Promoting a draft is the moment its missing fields stop being
            // optional. Checked against the record AS IT WILL BE — the same
            // request may be supplying the very field that was missing — so
            // finishing a draft in one save works, and flipping a bare toggle
            // on an unfinished one is refused with the field named.
            if (($operator['status'] ?? '') === self::DRAFT && $body['status'] !== self::DRAFT) {
                $merged = array_merge($operator, $updates);
                $missing = [];
                if (trim((string)($merged['code']  ?? '')) === '') $missing[] = 'TCCL ID';
                if (trim((string)($merged['area']  ?? '')) === '') $missing[] = 'Area';
                if (trim((string)($merged['phone'] ?? '')) === '') $missing[] = 'Phone';
                if ((int)($merged['hub_id'] ?? 0) <= 0)            $missing[] = 'Hub';
                if ((float)($merged['latitude'] ?? 0) === 0.0 && (float)($merged['longitude'] ?? 0) === 0.0) {
                    $missing[] = 'Latitude and Longitude';
                }
                if ($missing) {
                    Response::error(
                        'This operator is still a draft. ' . implode(', ', $missing)
                        . ' must be filled in before it can be made ' . $body['status'] . '.',
                        422
                    );
                }
            }
            $updates['status'] = $body['status'];
        }
        $updates += $this->profileFields($body, false, $tenantId);
        // `user_id` is deliberately not accepted. Operators have no login, and
        // silently ignoring the field would be worse than dropping it: a caller
        // that still sends one is working from the old contract and should be
        // told so rather than left believing a portal account was linked.
        if (array_key_exists('user_id', $body)) {
            Response::error('Operators no longer have a portal login. Remove user_id from the request.', 422);
        }

        // Read before the write so a bad breakdown is a 422 with nothing saved.
        $breakdown = $this->breakdownFromBody($body);

        if (!empty($updates)) {
            Database::update('operators', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        // Last, because it settles internet_count and railwire_count from the
        // rows it writes — anything the caller sent for those is superseded.
        if ($breakdown !== null) $this->saveInternetBreakdown($id, $tenantId, $breakdown);

        $row = Database::fetch(
            'SELECT o.*, h.name AS hub_name, e.name AS service_incharge_name FROM operators o
               LEFT JOIN hubs h ON h.id = o.hub_id AND h.tenant_id = o.tenant_id
               LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id
              WHERE o.id = ? LIMIT 1',
            [$id]
        );
        Response::success($this->format($row, $this->internetBreakdown($id, $tenantId)), 'Operator updated');
    }

    /**
     * Unguarded, and deliberately so. R10's customer guard went with migration
     * 116, and the recharge guard with 128 — an operator is now a leaf record
     * with nothing depending on it, so there is no orphan to prevent. The
     * confirmation dialog in the UI is what stands between a click and a
     * deletion; setting the operator Out (inactive) remains the reversible
     * option and is what the dialog suggests.
     */
    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $operator = Database::fetch(
            'SELECT id, name, status FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$operator) Response::error('Operator not found', 404);

        /*
         * Refuse a delete that other records point at, and say what to do
         * instead.
         *
         * Migration 133 put ON DELETE RESTRICT on tickets.operator_id, so the
         * DELETE this used to run raw came back as a MySQL constraint failure —
         * which reached the desk as "internal server error" on every operator
         * that had ever had a ticket, i.e. every real one. The rest are not
         * constrained at all, so those deletes SUCCEEDED and left sales, ledger
         * rows and recharges pointing at an operator that no longer exists.
         *
         * Counted rather than caught: an error message has to name what is in
         * the way, and MySQL's does not.
         */
        $blockers = [];
        foreach ([
            ['tickets',               'ticket'],
            ['mptv_sales',            'sale'],
            ['mptv_operator_ledger',  'ledger entry'],
            ['mptv_box_replacements', 'box replacement'],
            ['recharges',             'recharge'],
        ] as [$table, $noun]) {
            // Every one of these tables may or may not exist yet depending on
            // which migrations a given database has had; a missing table must
            // not become a 500 of its own.
            try {
                $row = Database::fetch(
                    "SELECT COUNT(*) AS n FROM `{$table}` WHERE operator_id = ? AND tenant_id = ?",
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
                : implode(', ', array_slice($blockers, 0, -1)) . ' and ' . end($blockers);
            $verb = count($blockers) === 1 && str_starts_with($blockers[0], '1 ') ? 'references' : 'reference';
            Response::error(
                $what . ' ' . $verb . ' this operator, so deleting it would strand them. '
                . ($operator['status'] === 'inactive'
                    ? 'It is already inactive, which is how an operator is retired.'
                    : 'Set it to inactive instead — it then leaves the lists and the dropdowns, and its history stays readable.'),
                409
            );
        }

        // The breakdown rows belong to the operator and nothing else reads them,
        // so they go with it. No foreign key does this for us: the table is
        // added by migration 153 without one, in keeping with the rest of the
        // schema, which means the cleanup has to be written down.
        Database::execute('DELETE FROM operator_internet_counts WHERE operator_id = ? AND tenant_id = ?', [$id, $tenantId]);
        Database::execute('DELETE FROM operators WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Operator deleted');
    }

    /**
     * @param array|null $breakdown Per-provider internet counts, on single-record
     *        reads only. The list endpoint leaves it null rather than issuing a
     *        query per row for a figure the list already carries as a total.
     */
    private function format(array $row, ?array $breakdown = null): array
    {
        /*
         * Present on a LIST row and absent on a single record.
         *
         * `show()` answers these properly through unitsHeld() / serviceStats(),
         * which return the rows themselves and not just a count, so re-deriving
         * them here would be a second, weaker answer to a question already
         * answered. Null rather than 0 when they were not asked for, because
         * "not fetched" and "none" are different facts and an export should not
         * print a confident zero for the first.
         */
        $activity = [
            'boxes_held'         => isset($row['boxes_held'])         ? (int)$row['boxes_held']         : null,
            'box_adjustments'    => isset($row['box_adjustments'])    ? (int)$row['box_adjustments']    : null,
            'service_calls'      => isset($row['service_calls'])      ? (int)$row['service_calls']      : null,
            'service_calls_open' => isset($row['service_calls_open']) ? (int)$row['service_calls_open'] : null,
            'last_service_call'  => $row['last_service_call'] ?? null,
        ];

        return $activity + [
            'id'             => (int)$row['id'],
            'operator_code'  => $row['operator_code'],
            'name'           => $row['name'],
            'contact_person' => $row['contact_person'],
            'phone'          => $row['phone'],
            'email'          => $row['email'],
            'code'           => $row['code'],
            'area'           => $row['area'],
            'hub_id'         => (int)$row['hub_id'],
            'hub_name'       => $row['hub_name'] ?? null,
            'latitude'       => (float)$row['latitude'],
            'longitude'      => (float)$row['longitude'],
            'address'        => $row['address'],
            'gstin'          => (string)($row['gstin'] ?? ''),
            'city'           => $row['city']     ?? null,
            'district'       => $row['district'] ?? null,
            'state'          => $row['state']    ?? null,
            'pincode'        => $row['pincode']  ?? null,
            'status'         => $row['status'],
            'notes'          => $row['notes'],
            'created_at'     => $row['created_at'],
            'updated_at'     => $row['updated_at'] ?? null,

            // ── operator sheet fields (migration 125) ───────────────────────
            'tcoa_id'              => $row['tcoa_id']      ?? '',
            'tic_id'               => $row['tic_id']       ?? '',
            'railwire_id'          => $row['railwire_id']  ?? '',
            'bsnl_id'              => $row['bsnl_id']      ?? '',
            'network_name'         => $row['network_name'] ?? '',
            // Full value. It is masked for display, and masking it here instead
            // would make the operator's own edit form unable to show what it is
            // about to save back.
            'aadhaar_no'           => $row['aadhaar_no']    ?? '',
            'pan_no'               => $row['pan_no']        ?? '',
            'date_of_birth'        => $row['date_of_birth'] ?? null,
            'blood_group'          => $row['blood_group']   ?? '',
            'taluk'                => $row['taluk']         ?? '',
            'service_incharge_id'  => (int)($row['service_incharge_id'] ?? 0),
            'service_incharge_name'=> $row['service_incharge_name'] ?? null,
            'stb_count'            => (int)($row['stb_count'] ?? 0),
            'setup_box_count'      => (int)($row['setup_box_count'] ?? 0),
            // The sum of `internet_breakdown`, kept on the row so the reports
            // and the operator list can go on reading one column.
            'internet_count'       => (int)($row['internet_count'] ?? 0),
            // How many of those connections are running and how many have been
            // switched off (migration 162). Distinct from activation_date /
            // deactivation_date, which say WHEN this operator went on and off.
            'activated_count'      => (int)($row['activated_count'] ?? 0),
            'deactivated_count'    => (int)($row['deactivated_count'] ?? 0),
            // Null on list reads: absent, not empty. A page must not draw "no
            // lines on any provider" from a figure that was never fetched.
            'internet_breakdown'   => $breakdown,
            // pon_amount is deliberately NOT returned. The field was dropped
            // from the operator on request; the column survives so the figures
            // the client's sheet already carried are not destroyed to remove a
            // field from a screen.

            // ── line and service (migration 143) ────────────────────────────
            'line_provider'        => $row['line_provider']     ?? '',
            'activation_date'      => $row['activation_date']   ?? null,
            'deactivation_date'    => $row['deactivation_date'] ?? null,
            // Returned by the query and never formatted, so no screen or
            // export could reach them: the OLT count and PON amount are
            // plain columns on the operator, and the hub's district comes
            // from a join that was already in the statement.
            'olt_count'            => (int)($row['olt_count'] ?? 0),
            'pon_amount'           => (float)($row['pon_amount'] ?? 0),
            'hub_district'         => $row['hub_district'] ?? null,
            'railwire_count'       => (int)($row['railwire_count'] ?? 0),
            'service_date'         => $row['service_date']      ?? null,
        ];
    }

    /**
     * The operator-sheet fields of migration 125, validated once for both
     * create and update.
     *
     * On update `$requireAll` is false, so a key the caller did not send is
     * left alone rather than blanked. That matters here more than usual: these
     * columns are sparse by nature — barely one operator in a hundred has an
     * email — and a PUT that only changes a phone number must not wipe a PAN.
     */

    // ── What an operator is holding, and what has been done for them ────────

    /**
     * The numbered units currently with this operator.
     *
     * Reached through the sale, not through a column: `machines` has no
     * operator link — `customer_id` is a customer, and an operator is not one.
     * The trail is the sale that put the unit there, so a unit is "theirs" when
     * their most recent confirmed sale of it has not been voided and the unit
     * has not come back into stock or been scrapped since.
     *
     * A unit sold twice (sold, returned, sold again) is counted once, against
     * whoever bought it last — which is what MAX(sale) picks out.
     */
    private function unitsHeld(int $id, int $tenantId): array
    {
        if (!self::hasSales()) return [];

        return array_map(static fn (array $r): array => [
            'id'          => (int)$r['id'],
            'machine_id'  => $r['machine_id'],
            'name'        => $r['name'] ?? '',
            'make'        => $r['make'] ?? '',
            'item_type'   => $r['item_type'] ?? '',
            'model'       => $r['model'] ?? '',
            'serial_no'   => $r['serial_no'] ?? '',
            'mac_address' => (string)($r['mac_address'] ?? ''),
            'status'      => $r['status'],
            'warranty_expiry' => $r['warranty_expiry'] ?? null,
            'sale_code'   => $r['sale_code'] ?? null,
            'sold_on'     => $r['sold_on'] ?? null,
        ], Database::fetchAll(
            'SELECT m.id, m.machine_id, m.name, m.make, m.item_type, m.model, m.serial_no, m.status,'
                . (self::hasUnitCols() ? ' m.mac_address,' : " '' AS mac_address,") . '
                    m.warranty_expiry, s.sale_code, s.sold_on
               FROM mptv_sale_items li
               JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = ?
               JOIN machines   m ON m.id = li.unit_id AND m.tenant_id = s.tenant_id
              WHERE s.operator_id = ?
                AND s.status <> ?
                AND li.unit_id IS NOT NULL
                -- Back on our shelf or scrapped means it is no longer theirs,
                -- whatever the sale once said.
                AND m.status NOT IN (?, ?)
                -- Only the latest sale of this unit counts, so a box that was
                -- sold, returned and sold on to somebody else does not show
                -- against both operators.
                AND s.id = (SELECT MAX(s2.id)
                              FROM mptv_sale_items li2
                              JOIN mptv_sales s2 ON s2.id = li2.sale_id
                             WHERE li2.unit_id = li.unit_id AND s2.status <> ?)
              ORDER BY s.sold_on DESC, m.machine_id ASC',
            [$tenantId, $id, 'void', 'in_stock', 'scrapped', 'void']
        ));
    }

    /** This operator's rows out of the box-adjustment register. */
    private function replacementsFor(int $id, int $tenantId): array
    {
        if (!self::hasReplacements()) return [];

        return array_map(static fn (array $r): array => [
            'id'          => (int)$r['id'],
            'old_serial'  => (string)($r['old_serial'] ?? ''),
            'old_code'    => $r['old_code'] ?? null,
            'new_code'    => $r['new_code'] ?? null,
            'new_serial'  => $r['new_serial'] ?? null,
            'mode'        => (string)$r['mode'],
            'cash_amount' => (float)$r['cash_amount'],
            'replaced_on' => $r['replaced_on'],
            'notes'       => $r['notes'],
        ], Database::fetchAll(
            'SELECT r.*, oldm.machine_id AS old_code,
                    newm.machine_id AS new_code, newm.serial_no AS new_serial
               FROM mptv_box_replacements r
               LEFT JOIN machines oldm ON oldm.id = r.old_unit_id
               LEFT JOIN machines newm ON newm.id = r.new_unit_id
              WHERE r.operator_id = ? AND r.tenant_id = ?
              ORDER BY r.replaced_on DESC, r.id DESC
              LIMIT 50',
            [$id, $tenantId]
        ));
    }

    /**
     * How much service this operator has had.
     *
     * Counted in one pass rather than three, and open is derived as the
     * remainder so the parts can never fail to add up to the whole.
     */
    private function serviceStats(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS done,
                    MAX(t.created_at) AS last_raised
               FROM tickets t
              WHERE t.tenant_id = ? AND t.operator_id = ?",
            [$tenantId, $id]
        );

        $total = (int)($row['total'] ?? 0);
        $done  = (int)($row['done'] ?? 0);
        return [
            'total'       => $total,
            'resolved'    => $done,
            'open'        => max(0, $total - $done),
            'last_raised' => $row['last_raised'] ?? null,
        ];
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
            error_log('[Operator] table probe failed for ' . $table . ': ' . $e->getMessage());
            return $seen[$table] = false;
        }
    }

    private static function hasSales(): bool        { return self::tableExists('mptv_sales'); }
    private static function hasReplacements(): bool { return self::tableExists('mptv_box_replacements'); }

    /** Whether migration 146 gave `machines` its MAC column. */
    private static function hasUnitCols(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'mac_address']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    /** Whether migration 160 has run. Probed once per request. */
    private static function hasGstin(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['operators', 'gstin']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Operator] gstin probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private function profileFields(array $body, bool $requireAll, int $tenantId): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach (['tcoa_id', 'tic_id', 'railwire_id', 'bsnl_id', 'network_name', 'taluk'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }

        if ($take('aadhaar_no')) {
            // Digits only. Whatever spacing the typist used is presentation.
            $aadhaar = preg_replace('/\D+/', '', (string)($body['aadhaar_no'] ?? ''));
            if ($aadhaar !== '' && strlen($aadhaar) !== 12) {
                Response::error('Aadhaar number must be 12 digits', 422);
            }
            $out['aadhaar_no'] = $aadhaar;
        }

        // Migration 160 — the buyer's GSTIN on a tax invoice. Blank is valid
        // and means unregistered, which is a normal B2C sale; the document says
        // so rather than leaving the field empty.
        if (self::hasGstin() && $take('gstin')) {
            $gstin = strtoupper(preg_replace('/\s+/', '', (string)($body['gstin'] ?? '')));
            if ($gstin !== '' && !preg_match('/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z][Z][0-9A-Z]$/', $gstin)) {
                Response::error('GSTIN must look like 33ABCDE1234F1Z5', 422);
            }
            $out['gstin'] = $gstin;
        }

        if ($take('pan_no')) {
            $pan = strtoupper(trim((string)($body['pan_no'] ?? '')));
            if ($pan !== '' && !preg_match('/^[A-Z]{5}[0-9]{4}[A-Z]$/', $pan)) {
                Response::error('PAN must look like ABCDE1234F', 422);
            }
            $out['pan_no'] = $pan;
        }

        if ($take('date_of_birth')) {
            $dob = trim((string)($body['date_of_birth'] ?? ''));
            if ($dob === '') {
                $out['date_of_birth'] = null;
            } else {
                $d = DateTime::createFromFormat('Y-m-d', $dob);
                // createFromFormat accepts 2024-02-31 and rolls it forward, so
                // the round-trip comparison is the actual validation.
                if (!$d || $d->format('Y-m-d') !== $dob) {
                    Response::error('Date of birth must be a real date in YYYY-MM-DD form', 422);
                }
                if ($d > new DateTime('today')) {
                    Response::error('Date of birth cannot be in the future', 422);
                }
                $out['date_of_birth'] = $dob;
            }
        }

        if ($take('blood_group')) {
            $bg = strtoupper(trim((string)($body['blood_group'] ?? '')));
            if ($bg !== '' && !in_array($bg, self::BLOOD_GROUPS, true)) {
                Response::error('Blood group must be one of ' . implode(', ', self::BLOOD_GROUPS), 422);
            }
            $out['blood_group'] = $bg;
        }

        if ($take('service_incharge_id')) {
            $empId = (int)($body['service_incharge_id'] ?? 0);
            if ($empId > 0) {
                $emp = Database::fetch(
                    'SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$empId, $tenantId]
                );
                if (!$emp) Response::error('Service incharge is not a known employee', 422);
            }
            // 0 spells "unassigned", the same way hub_id already does.
            $out['service_incharge_id'] = max(0, $empId);
        }

        if ($take('line_provider')) {
            // Free text against a `dropdown_options` list rather than a checked
            // enum: the client adds providers themselves, and rejecting one they
            // just added from the form would make the Add option a lie.
            $out['line_provider'] = trim((string)($body['line_provider'] ?? ''));
        }

        foreach (['activation_date', 'deactivation_date', 'service_date'] as $f) {
            if ($take($f)) $out[$f] = $this->nullableDate($body[$f] ?? null, $f);
        }

        // An operator cannot be cut before they were connected. Only checked
        // when this request carries both: profileFields has no operator id, so
        // it cannot read the stored date back, and an update that sends only a
        // deactivation is not checked against the activation already on file.
        // The form always sends both, so the gap is reachable from the API but
        // not from the screen.
        $from = $out['activation_date']   ?? null;
        $to   = $out['deactivation_date'] ?? null;
        if ($from !== null && $to !== null && $to < $from) {
            Response::error('Deactivation date cannot be before the activation date', 422);
        }

        foreach ([
            'stb_count'         => 'STB count',
            'setup_box_count'   => 'Setup box count',
            'internet_count'    => 'Internet connections',
            'railwire_count'    => 'RailWire count',
            // Migration 162. Counts of connections, typed by the desk — NOT the
            // activation_date / deactivation_date above, which are days.
            'activated_count'   => 'Activated count',
            'deactivated_count' => 'Deactivated count',
        ] as $f => $label) {
            if ($take($f)) {
                if (filter_var($body[$f] ?? 0, FILTER_VALIDATE_INT) === false) Response::error($label . ' must be an integer', 422);
                $n = (int)($body[$f] ?? 0);
                if ($n < 0) Response::error($label . ' cannot be negative', 422);
                if ($n > 2_147_483_647) Response::error($label . ' exceeds the supported limit', 422);
                $out[$f] = $n;
            }
        }

        return $out;
    }

    /** This operator's internet lines, per provider. */
    private function internetBreakdown(int $operatorId, int $tenantId): array
    {
        $rows = Database::fetchAll(
            'SELECT provider, line_count FROM operator_internet_counts
              WHERE operator_id = ? AND tenant_id = ? ORDER BY provider ASC',
            [$operatorId, $tenantId]
        );
        return array_map(static fn(array $r): array => [
            'provider' => (string)$r['provider'],
            'count'    => (int)$r['line_count'],
        ], $rows);
    }

    /**
     * Write the per-provider internet counts, and settle the totals they imply.
     *
     * `internet_count` is the sum, and `railwire_count` is whatever sits against
     * RailWire. Both are derived here rather than accepted from the caller: they
     * are columns six report definitions and the operator list still read, and
     * two numbers that are supposed to agree will not stay in agreement if two
     * different requests can set them.
     *
     * Providers are free text on purpose — the list is `mptv_line_provider`,
     * which the client edits from the form, so checking against a fixed set here
     * would make the Add option a lie. What is rejected is a bad count.
     *
     * @param array<string,mixed> $breakdown provider => count
     */
    private function saveInternetBreakdown(int $operatorId, int $tenantId, array $breakdown): void
    {
        $clean = [];
        foreach ($breakdown as $provider => $value) {
            $name = trim((string)$provider);
            if ($name === '') continue;
            if (mb_strlen($name) > 60) Response::error('Internet provider names cannot exceed 60 characters', 422);
            if (filter_var($value, FILTER_VALIDATE_INT) === false) {
                Response::error('The count for ' . $name . ' must be an integer', 422);
            }
            $n = (int)$value;
            if ($n < 0) Response::error('The count for ' . $name . ' cannot be negative', 422);
            if ($n > 2_147_483_647) Response::error('The count for ' . $name . ' exceeds the supported limit', 422);
            $clean[$name] = $n;
        }
        if (count($clean) > 100) Response::error('internet_breakdown cannot carry more than 100 providers', 422);

        // A zero is not a row. Storing one would leave a provider this operator
        // does not carry looking like a deliberate "none", and the form seeds
        // every provider on the list with a blank.
        $kept = array_filter($clean, static fn(int $n): bool => $n > 0);

        Database::execute(
            'DELETE FROM operator_internet_counts WHERE operator_id = ? AND tenant_id = ?',
            [$operatorId, $tenantId]
        );
        foreach ($kept as $provider => $n) {
            Database::execute(
                'INSERT INTO operator_internet_counts (tenant_id, operator_id, provider, line_count)
                 VALUES (?, ?, ?, ?)',
                [$tenantId, $operatorId, $provider, $n]
            );
        }

        $railwire = 0;
        foreach ($kept as $provider => $n) {
            if (strcasecmp($provider, 'RailWire') === 0) $railwire = $n;
        }

        Database::update('operators', [
            'internet_count' => array_sum($kept),
            'railwire_count' => $railwire,
        ], ['id' => $operatorId, 'tenant_id' => $tenantId]);
    }

    /** The breakdown off a request body, or null when the caller did not send one. */
    private function breakdownFromBody(array $body): ?array
    {
        if (!array_key_exists('internet_breakdown', $body)) return null;
        $raw = $body['internet_breakdown'];
        if ($raw === null) return [];
        if (!is_array($raw)) Response::error('internet_breakdown must be an object of provider => count', 422);
        return $raw;
    }

    /**
     * A date column that is allowed to be empty.
     *
     * createFromFormat happily accepts 2024-02-31 and rolls it into March, so
     * the round-trip comparison is the actual validation — without it a typo
     * becomes a real but wrong date and nothing ever complains.
     */
    private function nullableDate(mixed $raw, string $label): ?string
    {
        $v = trim((string)($raw ?? ''));
        if ($v === '') return null;
        $d = DateTime::createFromFormat('Y-m-d', $v);
        if (!$d || $d->format('Y-m-d') !== $v) {
            Response::error(str_replace('_', ' ', $label) . ' must be a real date in YYYY-MM-DD form', 422);
        }
        return $v;
    }

    // ── v2 §1.8 — required documents ─────────────────────────────────────────

    /**
     * The three documents §1.8 requires before an operator is properly on the
     * books: TCL Licence, PAN Card, Aadhar Card.
     *
     * They are NOT enforced at create time. §1.8 says they are required to
     * create an operator, but in practice the record gets keyed from a phone
     * call and the scans arrive days later — blocking creation would push staff
     * into inventing an operator with placeholder files, which is worse than an
     * operator visibly missing two documents. So the record is created and this
     * endpoint reports what is still outstanding.
     */
    /**
     * The three documents §1.8 wants on file for every operator.
     *
     * The KEY is storage and must not change — `attachments` rows already carry
     * `tcl_licence`, and renaming the key would orphan every document already
     * uploaded. Only the label changed, to the name the client actually uses.
     */
    public const REQUIRED_DOCS = [
        'aadhar_card' => 'Aadhaar Card',
        'pan_card'    => 'PAN Card',
        'tcl_licence' => 'MIB Licence',
    ];

    /**
     * The operator's photograph. Optional, and deliberately NOT in REQUIRED_DOCS.
     *
     * §1.8 completeness is about the three ID scans; folding a portrait into
     * that list would mark every existing operator incomplete overnight for a
     * document the client never asked to be mandatory. It rides the same
     * attachments table and the same upload endpoint — only the storage
     * category differs, because a photo is an image and the documents are PDFs.
     */
    public const PHOTO_DOCS = [
        'operator_photo' => 'Operator Photo',
    ];

    /** Every category this operator endpoint accepts, required or not. */
    private static function allowedDocs(): array
    {
        return self::REQUIRED_DOCS + self::PHOTO_DOCS;
    }

    /** GET /admin/operators/{id}/documents */
    public function documents(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $operator = Database::fetch('SELECT id FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$operator) Response::error('Operator not found', 404);

        Response::success($this->documentStatus($id, $tenantId));
    }

    /** POST /admin/operators/{id}/documents  (multipart: category + file) */
    public function uploadDocument(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $operator = Database::fetch('SELECT id FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$operator) Response::error('Operator not found', 404);
        FileStore::assertUploadArrived();

        $allowed  = self::allowedDocs();
        $category = strtolower(trim((string)($_POST['category'] ?? '')));
        if (!isset($allowed[$category])) {
            Response::error('Document must be one of: ' . implode(', ', array_keys($allowed)), 422);
        }
        if (empty($_FILES['file'])) Response::error('No file was uploaded', 422);

        $isPhoto = isset(self::PHOTO_DOCS[$category]);

        try {
            if ($isPhoto) {
                // Already shrunk in the browser, and Ghostscript is a PDF tool —
                // running it over a JPEG would either no-op or corrupt it.
                $stored = FileStore::put('operator_photo', $_FILES['file'], 'mptv');
                FileStore::createAttachment(
                    'operator', $id, $category, $stored,
                    (int)($request->user['user_id'] ?? 0) ?: null
                );
                Response::success(
                    $this->documentStatus($id, $tenantId),
                    self::PHOTO_DOCS[$category] . ' uploaded',
                    201
                );
            }

            // Shrink before the size rule is applied, not after. A 300 dpi
            // Aadhaar scan arrives at 3-6 MB and comes out of gs around
            // 200-400 KB, so compressing first is also what lets a big scan
            // through the 5 MB cap instead of bouncing it back at the operator
            // desk. A failure here is not an upload failure: compress() leaves
            // the file untouched and the original is stored as it always was.
            // A scanned PDF or a photographed card (JPG / PNG). Checked here by
            // name AND by content, the same test FileStore applies, so a refusal
            // says what the desk can act on rather than FileStore's internal
            // "operator_document file MIME type is not allowed".
            $ext  = strtolower(pathinfo((string)($_FILES['file']['name'] ?? ''), PATHINFO_EXTENSION));
            $mime = '';
            if (class_exists('finfo') && is_file((string)($_FILES['file']['tmp_name'] ?? ''))) {
                $mime = (string)(new finfo(FILEINFO_MIME_TYPE))->file((string)$_FILES['file']['tmp_name']);
            }
            $isImage = in_array($ext, ['jpg', 'jpeg', 'png'], true);
            $okMime  = $isImage
                ? in_array($mime, ['image/jpeg', 'image/png'], true)
                : in_array($mime, ['application/pdf', 'application/x-pdf', 'application/octet-stream'], true);
            if (!($isImage || $ext === 'pdf') || ($mime !== '' && !$okMime)) {
                Response::error('That file is not a real PDF, JPG or PNG — scan or photograph the document again.', 422);
            }
            // A photographed card was shrunk in the browser, and Ghostscript is a
            // PDF tool — only a PDF goes through it.
            [$shrunk, $why] = $isImage ? [false, ''] : PdfCompressor::compress($_FILES['file']['tmp_name'] ?? '');
            if ($shrunk) {
                // FileStore reads the size from $_FILES, which PHP filled in
                // before the file was rewritten. Left stale, the attachment row
                // records the pre-compression size and every byte count in the
                // UI is wrong.
                $_FILES['file']['size'] = (int)filesize($_FILES['file']['tmp_name']);
                error_log('[Operator] document compressed: ' . $why);
            } elseif ($why !== '') {
                error_log('[Operator] document not compressed: ' . $why);
            }

            // 'operator_document', with an underscore. The old spelling used a
            // hyphen, which is not a key in CATEGORY_CONFIG, so every operator
            // document was silently governed by the permissive `default` rules
            // instead of the ones meant for it (PDF, JPG or PNG since 2026-11).
            $stored = FileStore::put('operator_document', $_FILES['file'], 'mptv');
            FileStore::createAttachment(
                'operator', $id, $category, $stored,
                (int)($request->user['user_id'] ?? 0) ?: null
            );
        } catch (\Throwable $e) {
            error_log('[Operator] document upload failed: ' . $e->getMessage());
            Response::error($e->getMessage() ?: 'Could not store that file', 422);
        }

        Response::success($this->documentStatus($id, $tenantId), $allowed[$category] . ' uploaded', 201);
    }

    /**
     * GET /admin/operators/{id}/documents/{attachment_id}/file
     *
     * Streams the PDF back. It has to live under /admin/operators rather than
     * reuse /admin/attachments/{id}/download, because that path is in no
     * module and so falls through to the route's own role list — which does not
     * include the §5.2 roles. An L1 Help Desk who had just uploaded an
     * operator's Aadhaar would have been refused when they tried to read it
     * back. Under this prefix the Operators checkbox governs it, which is the
     * same permission that allowed the upload.
     */
    public function documentFile(Request $request): void
    {
        $id       = (int)$request->param('id');
        $attId    = (int)$request->param('attachment_id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            "SELECT file_path, original_name, mime_type FROM attachments
              WHERE attachment_id = ? AND entity_type = 'operator' AND entity_id = ? AND tenant_id = ? LIMIT 1",
            [$attId, $id, $tenantId]
        );
        if (!$row) Response::error('Document not found', 404);

        FileStore::stream(
            (string)$row['file_path'],
            $row['original_name'] ?? null,
            $row['mime_type'] ?? null,
            $request->query('download') === '1'
        );
    }

    /** DELETE /admin/operators/{id}/documents/{attachment_id} */
    public function deleteDocument(Request $request): void
    {
        $id       = (int)$request->param('id');
        $attId    = (int)$request->param('attachment_id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            "SELECT attachment_id, file_path FROM attachments
              WHERE attachment_id = ? AND entity_type = 'operator' AND entity_id = ? AND tenant_id = ? LIMIT 1",
            [$attId, $id, $tenantId]
        );
        if (!$row) Response::error('Document not found', 404);

        Database::execute('DELETE FROM attachments WHERE attachment_id = ? AND tenant_id = ?', [$attId, $tenantId]);
        // Best-effort: the row is the record, the blob is a convenience. A failed
        // unlink must not leave a dangling row claiming the file is still there.
        try { FileStore::deleteLocal((string)$row['file_path']); } catch (\Throwable $e) {}

        Response::success($this->documentStatus($id, $tenantId), 'Document removed');
    }

    /** What is on file, and what §1.8 still wants. */
    private function documentStatus(int $operatorId, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT attachment_id, category, original_name, mime_type, size_bytes, created_at
               FROM attachments
              WHERE entity_type = 'operator' AND entity_id = ? AND tenant_id = ?
              ORDER BY created_at DESC",
            [$operatorId, $tenantId]
        );

        $have = [];
        foreach ($rows as $r) $have[(string)$r['category']] = true;

        $missing = [];
        foreach (self::REQUIRED_DOCS as $key => $label) {
            if (!isset($have[$key])) $missing[] = ['key' => $key, 'label' => $label];
        }

        return [
            // `on_file` was hardcoded false here, so this list claimed nothing
            // was ever uploaded no matter what `documents` held. $have is what
            // actually answers it.
            'required'  => array_map(
                static fn(string $k, string $l): array => [
                    'key'     => $k,
                    'label'   => $l,
                    'on_file' => isset($have[$k]),
                ],
                array_keys(self::REQUIRED_DOCS),
                array_values(self::REQUIRED_DOCS)
            ),
            // Optional slots ride alongside the required three. Kept in their
            // own list so `missing` and `complete` keep meaning exactly what
            // §1.8 says they mean.
            'optional'  => array_map(
                static fn(string $k, string $l): array => [
                    'key'     => $k,
                    'label'   => $l,
                    'on_file' => isset($have[$k]),
                ],
                array_keys(self::PHOTO_DOCS),
                array_values(self::PHOTO_DOCS)
            ),
            'documents' => array_map(static fn(array $r): array => [
                'attachment_id' => (int)$r['attachment_id'],
                'category'      => $r['category'],
                'label'         => self::allowedDocs()[$r['category']] ?? ucwords(str_replace('_', ' ', (string)$r['category'])),
                'original_name' => $r['original_name'],
                'mime_type'     => $r['mime_type'],
                'size_bytes'    => $r['size_bytes'] !== null ? (int)$r['size_bytes'] : null,
                'created_at'    => $r['created_at'],
            ], $rows),
            'missing'   => $missing,
            'complete'  => count($missing) === 0,
        ];
    }
}
