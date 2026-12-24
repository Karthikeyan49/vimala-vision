<?php
declare(strict_types=1);

/**
 * MP TV — Admin Customer Controller (req.md §1)
 *
 * A Customer is an end subscriber, served and billed by MP TV directly.
 * Operators were severed from customers by migration 116, so `belongs_to` and
 * `operator_id` are gone and there is no longer a second kind of customer.
 *
 * GET    /admin/customers          — list (filters: hub_id, customer_type,
 *                                     status, search)
 * GET    /admin/customers/{id}     — one customer + machines, tickets, recharges
 * POST   /admin/customers          — create
 * PUT    /admin/customers/{id}     — update
 * DELETE /admin/customers/{id}     — delete (409 if tickets, recharges or machines exist)
 */
class AdminCustomerController
{
    /**
     * `draft` is a customer somebody started and could not finish — the code has
     * not been allocated, the coordinates need somebody to stand at the door.
     *
     * A third STATE, not a third kind of customer: a draft that gets its missing
     * fields is switched to active and is thereafter indistinguishable from one
     * that was complete on the first save. Deliberately identical to the
     * operator's draft (AdminOperatorController::DRAFT) — the two forms sit side
     * by side and one of them behaving differently is the bug, not the feature.
     *
     * Every picker that offers a customer already asks for `status=active`, so
     * none of them can offer a draft, and a draft has no recharges or tickets to
     * be reached through.
     */
    public const DRAFT = 'draft';

    private const STATUSES = ['active', 'inactive', self::DRAFT];

    /**
     * Latitude/longitude for a draft: validated when present, absent when not.
     *
     * The columns are NOT NULL with a 0.0000000 default, so "no coordinates" is
     * stored as 0,0 — a real point in the Atlantic that nothing plots, because
     * a draft is off every map and promoting one requires real coordinates
     * through the ordinary path.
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

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'name'    => 'c.name',
        'code'    => 'c.customer_code',
        'phone'   => 'c.phone',
        'area'    => 'c.area',
        'city'    => 'c.city',
        'hub'     => 'h.name',
        'type'    => 'c.customer_type',
        'status'  => 'c.status',
        'created' => 'c.created_at',
    ];

    /**
     * The values the Area, Type and Sub type filters can offer.
     *
     * Taken from the column rather than a fixed list: all three are free text
     * on the customer record, and a filter offering a value nobody is on finds
     * nothing, which reads as a broken filter.
     */
    public function facets(Request $request): void
    {
        $tenantId = Database::tenantId();
        $pick = function (string $column) use ($tenantId): array {
            $rows = Database::fetchAll(
                "SELECT DISTINCT `$column` AS v FROM customers
                  WHERE tenant_id = ? AND `$column` IS NOT NULL AND `$column` <> ''
                  ORDER BY `$column`",
                [$tenantId]
            );
            return array_column($rows, 'v');
        };
        Response::success([
            'areas'     => $pick('area'),
            'types'     => $pick('customer_type'),
            'sub_types' => $pick('customer_sub_type'),
        ]);
    }

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $from = 'FROM customers c
                  LEFT JOIN hubs h ON h.id = c.hub_id AND h.tenant_id = c.tenant_id
                 WHERE c.tenant_id = ?';
        $params = [$tenantId];

        // §5 — a Field Technician sees the customers they have been sent to, and
        // no others. Without this the role could pull the whole customer master
        // — every name, phone and address MP TV holds — and the list page's CSV
        // export would hand it over as a file. Applied before the query filters
        // so no combination of parameters can widen it back out.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            // Sent to as the lead or as part of a team (migration 207).
            $from .= ' AND EXISTS (SELECT 1 FROM tickets t
                                   WHERE t.customer_id = c.id
                                     AND t.tenant_id = c.tenant_id
                                     AND ' . Mptv::onTicketSql('t') . ')';
            array_push($params, ...Mptv::onTicketParams($ownId));
        }

        if ($hubId = $request->query('hub_id')) {
            $from .= ' AND c.hub_id = ?';
            $params[] = (int)$hubId;
        }
        if ($type = $request->query('customer_type')) {
            $from .= ' AND c.customer_type = ?';
            $params[] = (string)$type;
        }
        if ($area = $request->query('area')) {
            $from .= ' AND c.area = ?';
            $params[] = (string)$area;
        }
        if ($subType = $request->query('customer_sub_type')) {
            $from .= ' AND c.customer_sub_type = ?';
            $params[] = (string)$subType;
        }
        if ($status = $request->query('status')) {
            $from .= ' AND c.status = ?';
            $params[] = (string)$status;
        }
        if ($q = $request->query('search')) {
            $from .= ' AND (c.name LIKE ? OR c.customer_code LIKE ? OR c.code LIKE ?
                           OR c.phone LIKE ? OR c.area LIKE ? OR c.city LIKE ? OR c.pincode LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 7; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            'c.*, h.name AS hub_name',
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

        $customer = Database::fetch(
            'SELECT c.*, h.name AS hub_name
               FROM customers c
               LEFT JOIN hubs h ON h.id = c.hub_id AND h.tenant_id = c.tenant_id
              WHERE c.id = ? AND c.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$customer) Response::error('Customer not found', 404);

        // §5 — same rule as index(), and 404 rather than 403: a 403 would confirm
        // the customer exists, which is the fact being withheld.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $assigned = Database::fetch(
                'SELECT 1 FROM tickets t
                  WHERE t.customer_id = ? AND t.tenant_id = ? AND ' . Mptv::onTicketSql('t') . ' LIMIT 1',
                array_merge([$id, $tenantId], Mptv::onTicketParams($ownId))
            );
            if (!$assigned) Response::error('Customer not found', 404);
        }

        $data = $this->format($customer);

        $data['machines'] = Database::fetchAll(
            'SELECT id, machine_id, make, serial_no, model, category, status, expiry_date
               FROM machines WHERE customer_id = ? AND tenant_id = ? ORDER BY id DESC',
            [$id, $tenantId]
        );

        // Stock SOLD to this customer, reached through the sale (migration 174) —
        // `machines` carries no sale link, the sale does — the same trail the
        // operator page walks. Guarded, so a schema without customer sales just
        // returns none.
        $data['sales_units'] = $this->soldToCustomer($id, $tenantId);
        $data['tickets'] = Database::fetchAll(
            'SELECT id, ticket_number, title, priority, status, resolution_type, created_at
               FROM tickets WHERE customer_id = ? AND tenant_id = ?
              ORDER BY created_at DESC LIMIT 10',
            [$id, $tenantId]
        );

        // Ordered by period_start, not period_month: a rolling-30 customer has
        // two cycles in some months and ordering by the month alone leaves their
        // relative order to chance.
        //
        // The cap was 12. The detail page's Recharge History tab lists exactly
        // what this returns, so a customer of three years showed twelve cycles
        // and silently dropped the rest — with nothing on the page saying so.
        // That tab is paginated now, and a pager over a truncated list is worse
        // than no pager: it looks complete. 500 is a bound rather than a limit —
        // monthly billing reaches it after forty years — kept only so a detail
        // page can never be made slow by one runaway record.
        $data['recharges'] = Database::fetchAll(
            "SELECT id, period_month, period_start, period_due, amount, status, paid_on, method
               FROM recharges
              WHERE customer_id = ? AND tenant_id = ?
              ORDER BY period_start DESC, id DESC LIMIT 500",
            [$id, $tenantId]
        );

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        // req.md §1.10 — mandatory when adding a Customer.
        $name  = trim((string)($body['name']  ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $code  = trim((string)($body['code']  ?? ''));
        $area  = trim((string)($body['area']  ?? ''));
        $type  = trim((string)($body['customer_type'] ?? ''));
        $hubId = (int)($body['hub_id'] ?? 0);

        // A draft is held to the name alone, because a form that refuses to save
        // what has been typed sends the typist to a notepad, and the notepad is
        // where the record then lives until it is lost. Everything is still
        // VALIDATED if it was filled in; only the requirement is lifted.
        $isDraft = ($body['status'] ?? '') === self::DRAFT;

        if ($name === '') Response::error('Customer name is required', 422);

        if ($isDraft) {
            $phone = $phone === '' ? '' : Phone::optional($phone);
            if ($hubId > 0) Mptv::requireHub($hubId, $tenantId);
            [$lat, $lng] = self::optionalLatLng($body);
        } else {
            $phone = Phone::required($phone);
            if ($code  === '') Response::error('Code is required', 422);
            if ($area  === '') Response::error('Area is required', 422);
            if ($type  === '') Response::error('Customer Type is required', 422);

            Mptv::requireHub($hubId, $tenantId);
            [$lat, $lng] = Mptv::requireLatLng($body);
        }

        // req.md §1.6 — direct XOR operator. Ends the request with 422 on breach.

        $email = strtolower(trim((string)($body['email'] ?? '')));
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Email is not valid', 422);
        }

        $lineType = trim((string)($body['line_type'] ?? ''));
        if ($lineType !== '' && !in_array($lineType, Mptv::LINE_TYPES, true)) {
            Response::error('Line Type must be one of: ' . implode(', ', Mptv::LINE_TYPES), 422);
        }

        // Skipped for a blank code, which only a draft can have: several drafts
        // waiting on their codes are not duplicates of one another.
        $dup = $code === '' ? null : Database::fetch(
            'SELECT id FROM customers WHERE code = ? AND tenant_id = ? LIMIT 1',
            [$code, $tenantId]
        );
        if ($dup) Response::error('A customer with this code already exists', 409);

        [$id] = Mptv::insertWithCode('customers', 'customer_code', 'CUS', $tenantId, [
            'tenant_id'         => $tenantId,
            'name'              => $name,
            'contact_person'    => trim((string)($body['contact_person'] ?? '')),
            'email'             => $email !== '' ? $email : null,
            'phone'             => $phone,
            'customer_type'     => $type,
            'customer_sub_type' => trim((string)($body['customer_sub_type'] ?? '')) ?: null,
            'line_type'         => $lineType !== '' ? $lineType : null,
            'is_cctv'           => !empty($body['is_cctv']) ? 1 : 0,
            'code'              => $code,
            'area'              => $area,
            // A non-draft with no hub never gets past requireHub, so reaching
            // here with 0 means this is a draft that has not been given one.
            // NULL is how the column spells that — migration 174. 0 is a hub id
            // that does not exist, and the foreign key rejects it.
            'hub_id'            => $hubId > 0 ? $hubId : null,
            'latitude'          => $lat,
            'longitude'         => $lng,
            'address'           => trim((string)($body['address'] ?? '')),
            'city'              => trim((string)($body['city']     ?? '')),
            'district'          => trim((string)($body['district'] ?? '')),
            'state'             => trim((string)($body['state']    ?? '')),
            'pincode'           => trim((string)($body['pincode']  ?? '')),
            'connection_date'   => $this->nullableDate($body['connection_date'] ?? null),
            'status'            => in_array($body['status'] ?? '', self::STATUSES, true) ? $body['status'] : 'active',
            'notes'             => trim((string)($body['notes'] ?? '')),
        ] + $this->billingFields($body));

        Response::success($this->fetchOne($id, $tenantId), 'Customer created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $customer = Database::fetch(
            'SELECT * FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$customer) Response::error('Customer not found', 404);

        $updates = [];
        foreach (['name', 'contact_person', 'phone', 'area', 'address', 'city', 'district', 'state', 'pincode', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        // Draft if this request says so, or if it is silent and the record is
        // already one — editing a draft's notes must not start demanding the
        // fields it is a draft for want of.
        $isDraft = isset($body['status'])
            ? $body['status'] === self::DRAFT
            : ($customer['status'] ?? '') === self::DRAFT;

        if (isset($updates['name']) && $updates['name'] === '')   Response::error('Customer name cannot be empty', 422);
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
            if ($code === '' && !$isDraft) Response::error('Code cannot be empty', 422);
            $dup = $code === '' ? null : Database::fetch(
                'SELECT id FROM customers WHERE code = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                [$code, $tenantId, $id]
            );
            if ($dup) Response::error('A customer with this code already exists', 409);
            $updates['code'] = $code;
        }
        if (isset($body['email'])) {
            $email = strtolower(trim((string)$body['email']));
            if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Email is not valid', 422);
            }
            $updates['email'] = $email !== '' ? $email : null;
        }
        if (isset($body['customer_type'])) {
            $type = trim((string)$body['customer_type']);
            if ($type === '' && !$isDraft) Response::error('Customer Type cannot be empty', 422);
            $updates['customer_type'] = $type;
        }
        if (array_key_exists('customer_sub_type', $body)) {
            $sub = trim((string)$body['customer_sub_type']);
            $updates['customer_sub_type'] = $sub !== '' ? $sub : null;
        }
        if (array_key_exists('line_type', $body)) {
            $lineType = trim((string)$body['line_type']);
            if ($lineType !== '' && !in_array($lineType, Mptv::LINE_TYPES, true)) {
                Response::error('Line Type must be one of: ' . implode(', ', Mptv::LINE_TYPES), 422);
            }
            $updates['line_type'] = $lineType !== '' ? $lineType : null;
        }
        if (array_key_exists('is_cctv', $body))          $updates['is_cctv']         = !empty($body['is_cctv']) ? 1 : 0;
        if (array_key_exists('connection_date', $body))  $updates['connection_date'] = $this->nullableDate($body['connection_date']);

        if (isset($body['hub_id'])) {
            $hubId = (int)$body['hub_id'];
            // A non-draft with no hub never gets past requireHub, so reaching
            // the assignment with 0 means this is a draft that has not been
            // given one. NULL is how the column spells that — migration 174.
            if ($hubId > 0 || !$isDraft) Mptv::requireHub($hubId, $tenantId);
            $updates['hub_id'] = $hubId > 0 ? $hubId : null;
        }
        if (array_key_exists('latitude', $body) || array_key_exists('longitude', $body)) {
            [$lat, $lng] = $isDraft
                ? self::optionalLatLng($body, $customer)
                : Mptv::requireLatLng($body, $customer);
            $updates['latitude']  = $lat;
            $updates['longitude'] = $lng;
        }
        if (isset($body['status']) && in_array($body['status'], self::STATUSES, true)) {
            // Promoting a draft is the moment its missing fields stop being
            // optional. Checked against the record AS IT WILL BE — the same
            // request may be supplying the very field that was missing — so
            // finishing a draft in one save works, and flipping a bare toggle
            // on an unfinished one is refused with the field named.
            if (($customer['status'] ?? '') === self::DRAFT && $body['status'] !== self::DRAFT) {
                $merged = array_merge($customer, $updates);
                $missing = [];
                if (trim((string)($merged['code']          ?? '')) === '') $missing[] = 'Code';
                if (trim((string)($merged['area']          ?? '')) === '') $missing[] = 'Area';
                if (trim((string)($merged['phone']         ?? '')) === '') $missing[] = 'Phone';
                if (trim((string)($merged['customer_type'] ?? '')) === '') $missing[] = 'Customer Type';
                if ((int)($merged['hub_id'] ?? 0) <= 0)                    $missing[] = 'Hub';
                if ((float)($merged['latitude'] ?? 0) === 0.0 && (float)($merged['longitude'] ?? 0) === 0.0) {
                    $missing[] = 'Latitude and Longitude';
                }
                if ($missing) {
                    Response::error(
                        'This customer is still a draft. ' . implode(', ', $missing)
                        . ' must be filled in before it can be made ' . $body['status'] . '.',
                        422
                    );
                }
            }
            $updates['status'] = $body['status'];
        }

        $updates += $this->billingFields($body, $customer);

        // The §1.6 belongs_to/operator_id pair was resolved here, along with a
        // guard that refused to move a customer holding recharges onto an
        // operator (§8.1). Migration 116 removed the relationship, so there is
        // nothing left to resolve and nothing to guard against.

        if (!empty($updates)) {
            Database::update('customers', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Customer updated');
    }

    /** Soft delete — DOMAIN R17: blocked while the customer has open tickets. */
    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $customer = Database::fetch('SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$customer) Response::error('Customer not found', 404);

        /*
         * DELETE now deletes.
         *
         * It used to set `status = 'inactive'` and answer "Customer
         * deactivated" — so the button said Delete, the dialog said Deactivate,
         * and the record stayed. Deactivating is a state the record can be put
         * into and taken out of again, and it is now reached by PUTting
         * `status`, which this controller has always accepted. The two are
         * different acts and they now have different buttons.
         *
         * What stands in the way is named rather than discovered. Three tables
         * point at a customer with ON DELETE RESTRICT — tickets, recharges and
         * machines — so a delete with history behind it fails inside MySQL and
         * surfaces as a bare 500. Counting first turns that into a sentence the
         * person can act on, and keeps the history: a customer with a service
         * record is not something to remove, it is something to deactivate.
         */
        $counts = [];
        foreach ([
            'tickets'   => 'ticket',
            'recharges' => 'recharge',
            'machines'  => 'machine',
        ] as $table => $noun) {
            $n = Database::count(
                "SELECT COUNT(*) AS cnt FROM `$table` WHERE customer_id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );
            if ($n > 0) $counts[] = $n . ' ' . $noun . ($n === 1 ? '' : 's');
        }

        if ($counts) {
            Response::error(
                'This customer cannot be deleted — there ' . (count($counts) === 1 ? 'is' : 'are') . ' '
                . implode(', ', $counts) . ' on the record. Set the customer inactive instead, '
                . 'which keeps the history.',
                409
            );
        }

        Database::execute('DELETE FROM customers WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Customer deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT c.*, h.name AS hub_name
               FROM customers c
               LEFT JOIN hubs h ON h.id = c.hub_id AND h.tenant_id = c.tenant_id
              WHERE c.id = ? AND c.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        return $row ? $this->format($row) : [];
    }

    /**
     * The numbered units sold to this customer, reached through the sale — the
     * mirror of the operator page's "units held", keyed on the customer party
     * (migration 174) instead of the operator. A unit sold, returned and sold on
     * to somebody else shows only against whoever bought it last.
     *
     * Guarded on the `mptv_sales.customer_id` column, so before migration 174 —
     * or on a build ahead of its schema — this simply returns nothing rather
     * than 500ing the whole customer page.
     */
    private function soldToCustomer(int $id, int $tenantId): array
    {
        try {
            $hasCol = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'customer_id'"
            );
            if ((int)($hasCol['c'] ?? 0) === 0) return [];

            return Database::fetchAll(
                "SELECT m.id, m.machine_id, m.item_type, m.model, m.serial_no, m.mac_address,
                        m.status, m.warranty_expiry, s.sale_code, s.sold_on
                   FROM mptv_sale_items li
                   JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = ?
                   JOIN machines   m ON m.id = li.unit_id AND m.tenant_id = s.tenant_id
                  WHERE s.customer_id = ?
                    AND s.status <> 'void'" . Mptv::activeSaleLine('li') . "
                    AND li.unit_id IS NOT NULL
                    AND m.status IN ('issued', 'active')
                    AND s.id = (SELECT MAX(s2.id)
                                  FROM mptv_sale_items li2
                                  JOIN mptv_sales s2 ON s2.id = li2.sale_id
                                 WHERE li2.unit_id = li.unit_id AND s2.status <> 'void'" . Mptv::activeSaleLine('li2') . ")
                  ORDER BY s.sold_on DESC, m.machine_id ASC",
                [$tenantId, $id]
            );
        } catch (\Throwable $e) {
            error_log('[AdminCustomer] soldToCustomer failed: ' . $e->getMessage());
            return [];
        }
    }

    private function nullableDate(mixed $value): ?string
    {
        $value = trim((string)($value ?? ''));
        return $value !== '' ? $value : null;
    }

    /** Whether a column exists on `customers` — for schema-ahead-of-migration safety. */
    private function hasCustomerColumn(string $column): bool
    {
        static $cache = [];
        if (isset($cache[$column])) return $cache[$column];
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND COLUMN_NAME = ?",
                [$column]
            );
            return $cache[$column] = (int)($row['c'] ?? 0) > 0;
        } catch (\Throwable $e) {
            return $cache[$column] = false;
        }
    }

    /**
     * Validate and normalise the four billing-cycle fields (migration 130).
     *
     * Returns only the keys actually present in the body, so it serves both
     * store() — where absent means "take the column default" — and update(),
     * where absent means "leave it alone".
     *
     * `billing_day` is capped at 28 rather than 31 on purpose: a customer set
     * to the 30th has no 30th in February, and every way of resolving that is a
     * business decision nobody has made. Refusing to record the question is
     * better than picking an answer silently.
     */
    private function billingFields(array $body, ?array $existing = null): array
    {
        $out = [];

        $cycle = $existing['billing_cycle'] ?? 'monthly_date';
        if (array_key_exists('billing_cycle', $body)) {
            $cycle = trim((string)$body['billing_cycle']);
            if (!in_array($cycle, Mptv::BILLING_CYCLES, true)) {
                Response::error('Billing cycle must be one of: ' . implode(', ', Mptv::BILLING_CYCLES), 422);
            }
            $out['billing_cycle'] = $cycle;
        }

        if (array_key_exists('billing_day', $body)) {
            if (filter_var($body['billing_day'], FILTER_VALIDATE_INT) === false) Response::error('Billing day must be an integer', 422);
            $day = (int)$body['billing_day'];
            if ($day < 1 || $day > 28) {
                Response::error('Billing day must be between 1 and 28 — every month has those days', 422);
            }
            $out['billing_day'] = $day;
        }

        if (array_key_exists('billing_anchor_date', $body)) {
            $anchor = $this->nullableDate($body['billing_anchor_date']);
            $out['billing_anchor_date'] = $anchor;
        }

        if (array_key_exists('recharge_amount', $body)) {
            if (!is_numeric($body['recharge_amount'])) Response::error('Recharge amount must be numeric', 422);
            $amount = (float)$body['recharge_amount'];
            if (!is_finite($amount) || $amount < 0 || $amount > 9_999_999_999.99) {
                Response::error('Recharge amount must be finite, non-negative, and within the supported limit', 422);
            }
            $out['recharge_amount'] = round($amount, 2);
        }

        // Migration 200 — the plan the customer is on. Choosing one copies its
        // amount onto recharge_amount (the standing monthly figure), so a plan
        // change reprices the customer while old recharges keep their history.
        // This runs AFTER recharge_amount so the plan wins when both are sent.
        if (array_key_exists('plan_id', $body) && $this->hasCustomerColumn('plan_id')) {
            $planId = (int)($body['plan_id'] ?? 0);
            if ($planId > 0) {
                $plan = Database::fetch(
                    'SELECT id, amount FROM mptv_recharge_plans WHERE id = ? AND tenant_id = ? AND is_active = 1 LIMIT 1',
                    [$planId, Database::tenantId()]
                );
                if (!$plan) Response::error('That recharge plan was not found or is inactive', 404);
                $out['plan_id'] = $planId;
                $out['recharge_amount'] = round((float)$plan['amount'], 2);
            } else {
                $out['plan_id'] = null;
            }
        }

        // A rolling cycle counts 30 days from somewhere; without an anchor there
        // is nothing to count from and every due date would be guesswork.
        if ($cycle === 'rolling_30') {
            $anchor = $out['billing_anchor_date']
                ?? ($existing['billing_anchor_date'] ?? null);
            if (!$anchor) {
                Response::error('A 30-day cycle needs a start date to count from', 422);
            }
        }

        return $out;
    }

    private function format(array $row): array
    {
        return [
            'id'                => (int)$row['id'],
            'customer_code'     => $row['customer_code'],
            'name'              => $row['name'],
            'contact_person'    => $row['contact_person'],
            'email'             => $row['email'],
            'phone'             => $row['phone'],
            'customer_type'     => $row['customer_type'],
            'customer_sub_type' => $row['customer_sub_type'],
            'line_type'         => $row['line_type'],
            'is_cctv'           => (bool)$row['is_cctv'],
            'code'              => $row['code'],
            'area'              => $row['area'],
            'hub_id'            => (int)$row['hub_id'],
            'hub_name'          => $row['hub_name'] ?? null,
            'latitude'          => (float)$row['latitude'],
            'longitude'         => (float)$row['longitude'],
            'address'           => $row['address'],
            'city'              => $row['city'],
            'district'          => $row['district'] ?? null,
            'state'             => $row['state'],
            'pincode'           => $row['pincode'] ?? null,
            'connection_date'   => $row['connection_date'],
            // Billing cycle (migration 130). Coalesced so a row read before the
            // migration ran still formats rather than warning on a missing key.
            'billing_cycle'       => $row['billing_cycle'] ?? 'monthly_date',
            'billing_day'         => (int)($row['billing_day'] ?? 1),
            'billing_anchor_date' => $row['billing_anchor_date'] ?? null,
            'recharge_amount'     => (float)($row['recharge_amount'] ?? 0),
            // Migration 200 — the subscribed plan. plan_name/plan_amount are
            // present only when the query joined the plan (show does; list maps
            // the id via its own plans fetch).
            'plan_id'             => isset($row['plan_id']) && $row['plan_id'] !== null ? (int)$row['plan_id'] : null,
            'plan_name'           => $row['plan_name'] ?? null,
            'plan_amount'         => isset($row['plan_amount']) && $row['plan_amount'] !== null ? (float)$row['plan_amount'] : null,
            'status'            => $row['status'],
            'notes'             => $row['notes'],
            'user_id'           => $row['user_id'] !== null ? (int)$row['user_id'] : null,
            'created_at'        => $row['created_at'],
            'updated_at'        => $row['updated_at'] ?? null,
        ];
    }
}
