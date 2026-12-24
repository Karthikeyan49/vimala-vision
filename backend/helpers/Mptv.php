<?php
declare(strict_types=1);

/**
 * MP TV shared domain helpers.
 *
 * Everything in here is used by more than one controller. Keeping it in one
 * place is what stops the hub-distance maths and the belongs_to rule from
 * drifting apart between Customer, Ticket and the Operator portal.
 *
 * See client-briefs/DOMAIN-MPTV.md §3.4 for the distance formula and §5 for the
 * business rules referenced by number below.
 */
class Mptv
{
    /**
     * The §5.2/§5.3 roles (migration 129). L1/L2/L3 are stages of the ticket
     * flow rather than seniority tiers — see StaffAccess::TICKET_ACTIONS.
     * `field_technician` is a separate login on the /tech portal.
     */
    public const STAFF_ROLES = [
        'field_technician', 'l1_helpdesk', 'l2_technical', 'l3_lead', 'account_manager', 'admin',
    ];

    /** How a staff role is written wherever a person reads it. */
    public const STAFF_ROLE_LABELS = [
        'admin'            => 'Admin',
        'l1_helpdesk'      => 'L1 Help Desk',
        'l2_technical'     => 'L2 Technical',
        'l3_lead'          => 'L3 Lead',
        'account_manager'  => 'Account Manager',
        'field_technician' => 'Field Technician',
    ];

    /**
     * A built-in's label, a custom role's label as the owner typed it, or the
     * key made readable.
     *
     * The middle case is why this consults the model: a custom role's key is a
     * slug of what was typed, and slug-then-ucwords does not round-trip —
     * "QC Auditor" would come back as "Qc Auditor" on every screen that reads a
     * role. The stored label is the one the owner wrote.
     */
    public static function staffRoleLabel(?string $role): string
    {
        if (isset(self::STAFF_ROLE_LABELS[(string)$role])) {
            return self::STAFF_ROLE_LABELS[(string)$role];
        }
        if (class_exists('StaffRole') && ($custom = StaffRole::customLabel($role)) !== null) {
            return $custom;
        }
        return ucwords(str_replace('_', ' ', (string)$role));
    }

    /**
     * The ticket lifecycle — migration 135 added `accepted`.
     *
     *   open → assigned → accepted → in_progress → resolved → closed
     *
     * `assigned` now means "a technician has been named but has not agreed to
     * the job yet", and `accepted` is that agreement. The distinction is the
     * whole point of the §2.5 timers: escalation timer 1 measures how long a
     * named technician leaves a job unanswered, and a manager opening the page
     * from a desk must not be able to stop that clock on their behalf.
     */
    public const TICKET_STATUSES    = ['open', 'assigned', 'accepted', 'in_progress', 'resolved', 'closed'];
    public const TICKET_PRIORITIES  = ['low', 'medium', 'high', 'urgent'];
    public const RESOLUTION_TYPES   = ['remote', 'in_person'];
    /**
     * Who raised a ticket. INFERRED from the signed-in user, never sent by the
     * client — a "Raised by" dropdown let whoever was logged in claim to be
     * somebody else, which made the field worthless for exactly the question it
     * exists to answer.
     *
     * The staff roles are listed because they are the real answers now: the Help
     * Desk raises most tickets. 'operator' is kept only so historical rows still
     * read back — operators no longer raise tickets, the portal was withdrawn
     * and migration 116 severed them from customers.
     */
    public const RAISED_BY          = [
        'field_technician', 'operator', 'admin',
        'l1_helpdesk', 'l2_technical', 'l3_lead', 'account_manager',
    ];
    public const LINE_TYPES         = ['local_line', 'main_line', 'sub_line'];
    // `on_order` is a unit that has been bought and has not arrived (migration
    // 142). It is a real status rather than an absent receipt date because the
    // rules that must not let it move — issuing, taking out — already read this
    // column, and a NULL date would have had to be added to each of them.
    // `returned` is a box that came back on a swap and is held as OLD STOCK —
    // off the sellable shelf until someone scraps it or refurbishes it back to
    // in_stock. It is deliberately not in_stock so a used unit cannot go out on
    // the next sale by default (migration 148 swap flow, req.md box adjustments).
    public const MACHINE_STATUSES   = ['on_order', 'in_stock', 'issued', 'active', 'under_repair', 'returned', 'scrapped'];
    public const RECHARGE_METHODS   = ['cash', 'upi', 'bank', 'cheque', 'other'];
    public const RECHARGE_STATUSES  = ['pending', 'paid'];
    // `partially_received` sits between approved and purchased: some of the
    // goods have arrived and been booked in, and the request still owes the
    // rest. Recomputed from the goods receipts on every receive and every void
    // (migration 141), so it cannot drift away from what actually arrived.
    public const PR_STATUSES        = ['draft', 'submitted', 'approved', 'partially_received', 'rejected', 'purchased'];

    /**
     * How a direct customer is billed — migration 130.
     *
     *   monthly_date  a fixed day each month, e.g. always the 5th
     *   rolling_30    30 days from the last cycle, so the date drifts
     *
     * Only these two. "Quarterly" and the rest are not offered because MP TV
     * does not sell them, and an option nobody uses is an option somebody
     * eventually picks by accident.
     */
    public const BILLING_CYCLES = ['monthly_date', 'rolling_30'];

    /**
     * Who a ticket can be about — migration 131.
     *
     * The Help Desk fields calls from operators as well as direct customers.
     * Before this the only subject was a customer, so an operator's fault had
     * to be logged against somebody else's connection.
     */
    public const TICKET_SUBJECTS = ['customer', 'operator'];

    // ── v2 additions ─────────────────────────────────────────────────────────
    /** v2 §6.3 — how often a machine category is checked. */
    public const MAINTENANCE_FREQUENCIES = ['monthly', 'quarterly', 'half_yearly', 'yearly'];

    /** v2 §6.10 — Assets / Stocks / Spares. */
    public const INVENTORY_CLASSES = ['asset', 'stock', 'spare'];

    /**
     * Selling an ONT or a box to an operator.
     *
     * A 'cash' sale is settled at the counter and owes nothing afterwards. A
     * 'credit' sale posts a debit to the operator ledger and stays in their
     * outstanding balance until somebody settles it.
     */
    public const SALE_PAYMENT_MODES = ['cash', 'credit'];
    public const SALE_STATUSES      = ['confirmed', 'void'];

    /**
     * A box coming back is either swapped for another box or paid out in cash.
     */
    public const REPLACEMENT_MODES = ['swap', 'cash'];

    /**
     * Operator ledger entry kinds — migration 148.
     *
     * The sign of `amount` is the direction and must be obeyed everywhere:
     * positive means the operator owes MP TV more, negative means less. So a
     * credit sale is positive, and cash paid to them in lieu of a box is
     * negative. SUM(amount) is the outstanding balance; taking ABS() of it
     * turns money we owe into money we are owed.
     */
    public const LEDGER_KINDS = ['sale', 'cash_in_lieu', 'settlement', 'adjustment'];

    /** v2 §2.7 — which line the fault is on. Same vocabulary as LINE_TYPES. */
    public const LINE_CATEGORIES = ['main_line', 'sub_line', 'local_line', 'internet'];

    /**
     * The operator whose tickets ARE the line — MP TV's own line-work operator.
     *
     * Matched on its TCCL ID (operators.code) first, with the row id as a
     * fallback; the client named both ("operator number 129", TCCL VELMPM138)
     * and the TCCL code is the stable business key while the id is only where
     * the sheet's row happens to have landed. An earlier version matched the
     * NAME against 'MPTV', which matched nothing: the operator is called
     * MEN POWER, and "the MPTV operator 129" meant operator 129 inside MP TV,
     * not an operator named MP TV.
     *
     * Move both together if the client ever puts the line on another operator.
     */
    public const BACKBONE_OPERATOR_CODE = 'VELMPM138';
    public const BACKBONE_OPERATOR_ID   = 129;

    public static function isBackboneOperator(array $operator): bool
    {
        $code = trim((string)($operator['code'] ?? ''));
        if ($code !== '' && strcasecmp($code, self::BACKBONE_OPERATOR_CODE) === 0) return true;
        return (int)($operator['id'] ?? 0) === self::BACKBONE_OPERATOR_ID;
    }

    public const VEHICLE_TYPES    = ['bike', 'car', 'van', 'truck'];
    public const VEHICLE_STATUSES = ['on_order', 'active', 'in_service', 'retired'];
    public const PATROL_STATUSES  = ['planned', 'in_progress', 'completed', 'cancelled'];
    public const PATROL_CONDITIONS = ['ok', 'attention', 'critical'];

    /** The MySQL INTERVAL each §6.3 frequency means, in months. */
    public const MAINTENANCE_MONTHS = [
        'monthly'     => 1,
        'quarterly'   => 3,
        'half_yearly' => 6,
        'yearly'      => 12,
    ];

    /**
     * v2 §6.3 — the next due date for a machine, from its own frequency.
     *
     * Computed from `last_maintenance_date` every time rather than incremented,
     * so editing the frequency re-answers the question correctly instead of
     * leaving a date that was right under the old rule.
     */
    public static function nextMaintenanceDate(bool $required, ?string $lastDate, string $frequency = 'monthly'): ?string
    {
        if (!$required) return null;
        $months = self::MAINTENANCE_MONTHS[$frequency] ?? 1;
        $base   = $lastDate ?: date('Y-m-d');
        $ts     = strtotime($base . ' +' . $months . ' month');
        return $ts !== false ? date('Y-m-d', $ts) : null;
    }

    // ── v2 §2.6 — the ticket raising window ──────────────────────────────────

    /**
     * Is `now` inside the hours MP TV expects tickets to be raised in?
     *
     * §2.6 originally said a ticket outside the window was still ACCEPTED and
     * merely excluded from the KPI, and this helper was written to be a verdict
     * rather than a gate. The client has since decided the other way: raising
     * outside the hours is REFUSED, and AdminTicketController::store() turns a
     * false from here into a 422 before it does anything else.
     *
     * The verdict is still recorded on the row. Tickets raised before the rule
     * changed keep the flag they were given, and the response-time average goes
     * on excluding them — so the history stays readable rather than being
     * retro-judged by hours that were not in force at the time.
     */
    public static function withinTicketWindow(?string $at = null): bool
    {
        $start = self::settingInt('ticket_window_start_minutes', 480, 0, 1439);
        $end   = self::settingInt('ticket_window_end_minutes', 1200, 1, 1440);
        $ts      = $at !== null ? strtotime($at) : time();
        $minutes = (int)date('G', $ts) * 60 + (int)date('i', $ts);

        // A window that wraps midnight (end <= start) is legal — 20:00 to 08:00
        // would be read as "overnight" rather than as an empty window.
        return $end > $start
            ? ($minutes >= $start && $minutes < $end)
            : ($minutes >= $start || $minutes < $end);
    }

    /** "08:00 – 20:00", for telling somebody what the window actually is. */
    public static function ticketWindowLabel(): string
    {
        $fmt = static fn(int $m): string => sprintf('%02d:%02d', intdiv($m, 60), $m % 60);
        return $fmt(self::settingInt('ticket_window_start_minutes', 480, 0, 1439))
             . ' – ' . $fmt(self::settingInt('ticket_window_end_minutes', 1200, 1, 1440));
    }

    // ── v2 §3.3 / §3.4 — attendance geofencing ───────────────────────────────

    /**
     * Where may this employee mark attendance, and are they there?
     *
     * §3.4 puts a field technician inside THEIR OWN hubs; §3.3 puts everyone
     * else inside a boundary the Owner defines. Both are circles, so both are
     * the same distance test — only the set of circles is chosen by role.
     *
     * ## Hubs, plural
     *
     * This used to read `employees.hub_id` — the PRIMARY hub, one circle. But a
     * technician is mapped to as many hubs as they take jobs from (that is what
     * `employee_hubs` is for, and what the portal header means by "Walajah +2
     * more"), and they are expected at any of them. Judging all three against
     * the first one meant somebody who started their day at Arcot, 5 km from
     * the Walajah centre they were being measured against, was marked outside
     * their own assigned hub — for being exactly where the roster put them.
     *
     * Now every assigned hub is a circle and being inside ANY of them is
     * enough, which is the rule §3.3 has always applied to boundaries. The
     * primary hub is included in that set even when `employee_hubs` is empty,
     * so a technician mapped the old way is judged exactly as before.
     *
     * Returns [allowed, boundaryName, distanceMetres]. `allowed` is null when
     * there is nothing to check against: no boundary configured, or no
     * coordinates sent. Null is not "denied" — refusing every check-in because
     * an admin has not drawn a circle yet would lock the company out of its own
     * attendance register on the day this ships.
     */
    public static function attendanceGeofence(array $employee, ?float $lat, ?float $lng): array
    {
        if ($lat === null || $lng === null) return [null, null, null];
        $tenantId = Database::tenantId();

        // §3.4 — a field technician is judged against every hub they are
        // assigned to. UNION, not a join on one column: `employee_hubs` is the
        // real mapping, and `employees.hub_id` is the primary — which for an
        // older record may be the ONLY thing set. Taking both means nobody
        // loses the hub they already had.
        if (($employee['staff_role'] ?? '') === 'field_technician') {
            $hubs = Database::fetchAll(
                'SELECT h.id, h.name, h.latitude, h.longitude, h.radius_km
                   FROM hubs h
                  WHERE h.tenant_id = ?
                    AND (h.id = ?
                         OR h.id IN (SELECT eh.hub_id FROM employee_hubs eh
                                      WHERE eh.employee_id = ? AND eh.tenant_id = ?))',
                [$tenantId, (int)($employee['hub_id'] ?? 0), (int)($employee['id'] ?? 0), $tenantId]
            );

            /*
             * A hub must have real coordinates before it can judge anything.
             *
             * 21 of MP TV's 43 hubs have none. Without this guard the distance
             * is measured to (0, 0) — a point in the Atlantic, some 1,500 km
             * away — which is outside any radius, so the technician is told they
             * are not at their hub and LOCKED OUT OF ATTENDANCE ENTIRELY. So
             * unmapped hubs are skipped rather than failed, and if that leaves
             * nothing to measure against the answer is "unknown": the position
             * is still recorded, just not judged, which is the honest reply when
             * the boundary is not known.
             */
            /*
             * Nearest wins, whether inside or outside.
             *
             * Hub radii overlap — Walajah is 15 km, Ranipet 20 km, and their
             * centres are under 4 km apart, so standing at Walajah puts you
             * inside both. Returning the first match would have named whichever
             * hub the roster happened to list first, and a technician standing
             * in the Walajah office would read "Ranipet" on their own record.
             *
             * So both verdicts are decided the same way: measure every mapped
             * hub, prefer any that contains the position, and among equals name
             * the closest. That makes the name mean "the hub you are at" when
             * inside and "the hub you are nearest" when outside, which is the
             * only reading that is true in both cases.
             */
            $best = null;
            $unmapped = 0;
            foreach ($hubs as $hub) {
                $hubLat = (float)$hub['latitude'];
                $hubLng = (float)$hub['longitude'];
                if ($hubLat === 0.0 && $hubLng === 0.0) { $unmapped++; continue; }

                $d = self::distanceKm($lat, $lng, $hubLat, $hubLng) * 1000;
                $inside = $d <= (float)$hub['radius_km'] * 1000;

                // An inside hub always beats an outside one; between two of the
                // same kind, the nearer.
                if ($best === null
                    || ($inside && !$best[0])
                    || ($inside === $best[0] && $d < $best[2])) {
                    $best = [$inside, $hub['name'], round($d)];
                }
            }

            if ($best !== null) return $best;
            /*
             * A REASON, not a place.
             *
             * When the verdict is null the second slot stops being "where they
             * were measured against" — there was nowhere — and becomes why
             * nobody could say. The register draws it in place of a verdict, so
             * it has to be the sentence that tells somebody what to go and fix.
             * Half this tenant's hubs sit at 0,0, and until that is said out
             * loud every technician working out of one reads as "not checked"
             * with no hint that a hub is missing its pin.
             */
            if ($unmapped > 0) {
                return [null, $unmapped === 1
                    ? 'their hub has no location set'
                    : 'none of their hubs has a location set', null];
            }
            // No hubs at all — fall through to the §3.3 boundaries below, which
            // is the right answer for a technician nobody has posted anywhere.
        }

        // §3.3 — everyone else against the configured boundaries. Nearest first:
        // being inside ANY of them is enough, and the nearest is the one worth
        // naming when they are outside all of them.
        $rows = Database::fetchAll(
            "SELECT name, latitude, longitude, radius_m FROM attendance_boundaries
              WHERE tenant_id = ? AND status = 'active'",
            [$tenantId]
        );
        // Same again: no boundary configured is a setup gap, and saying so is
        // the difference between "we could not tell" and "nobody has told us
        // where the office is".
        if (!$rows) return [null, 'no office boundary set', null];

        $best = null;
        foreach ($rows as $r) {
            $d = self::distanceKm($lat, $lng, (float)$r['latitude'], (float)$r['longitude']) * 1000;
            if ($d <= (float)$r['radius_m']) return [true, $r['name'], round($d)];
            if ($best === null || $d < $best[2]) $best = [false, $r['name'], round($d)];
        }
        return $best;
    }


    /**
     * What is actually on the shelf for one product.
     *
     * The same arithmetic AdminInventoryDashboardController and the ticket
     * materials use, deliberately: `stock_qty` is everything ever received and
     * would overstate the shelf by everything in a van plus everything ever
     * used. `$excludeSaleId` leaves one sale's own lines out, for re-planning
     * an order that already holds stock.
     */
    public static function onHand(int $tenantId, int $productId, int $excludeSaleId = 0): float
    {
        $exclude = $excludeSaleId > 0 ? ' AND (si.sale_id IS NULL OR si.sale_id <> ?)' : '';
        $params = [$productId, $tenantId];
        if ($excludeSaleId > 0) array_unshift($params, $excludeSaleId);
        $row = Database::fetch(
            'SELECT p.stock_qty
                    - COALESCE((SELECT SUM(si.qty_consumed)
                                     + SUM(CASE WHEN si.closed_at IS NULL
                                                THEN si.qty_issued - si.qty_returned - si.qty_consumed
                                                ELSE 0 END)
                                  FROM stock_issues si
                                 WHERE si.tenant_id = p.tenant_id AND si.product_id = p.id' . $exclude . '), 0) AS on_hand
               FROM products p
              WHERE p.id = ? AND p.tenant_id = ? LIMIT 1',
            $params
        );
        return round((float)($row['on_hand'] ?? 0), 3);
    }

    // ── Document numbers ─────────────────────────────────────────────────────
    // Deliberately NOT NumberSequence::next(): that needs a per-prefix config in
    // `settings` plus the document_sequences table, and MP TV's codes are simple
    // per-tenant running numbers. Same approach the existing ticket numbering uses.

    /**
     * Inserts a row whose code column must be unique per tenant, allocating the
     * code and retrying if another request took the same number first.
     *
     * nextCode() reads MAX()+1 and is therefore racy: two admins creating a
     * customer in the same instant would both read the same number, and the
     * second INSERT would die on the UNIQUE key with a 500. Rather than widen
     * the window with a lock, we let the UNIQUE key be the arbiter and retry —
     * the loser simply reads a higher MAX on the next pass.
     *
     * Only a duplicate-key error is retried; anything else is re-thrown so real
     * failures are not silently swallowed.
     *
     * @param array $data Row WITHOUT the code column — it is filled in here.
     * @return array [insertedId, allocatedCode]
     */
    public static function insertWithCode(
        string $table,
        string $column,
        string $prefix,
        int $tenantId,
        array $data,
        int $pad = 4,
        int $attempts = 5
    ): array {
        $lastError = null;

        for ($try = 0; $try < $attempts; $try++) {
            $code = self::nextCode($table, $column, $prefix, $tenantId, $pad);
            try {
                $id = Database::insert($table, array_merge($data, [$column => $code]));
                return [$id, $code];
            } catch (\PDOException $e) {
                // 23000 = integrity constraint violation; 1062 = duplicate entry.
                $isDuplicate = $e->getCode() === '23000'
                    && str_contains(strtolower($e->getMessage()), 'duplicate');
                if (!$isDuplicate) throw $e;

                $lastError = $e;
                error_log("[Mptv] {$table}.{$column} code collision on '{$code}', retrying");
            }
        }

        error_log('[Mptv] gave up allocating a ' . $prefix . ' code after ' . $attempts . ' attempts');
        throw $lastError ?? new RuntimeException('Could not allocate a ' . $prefix . ' number');
    }

    /**
     * insertWithCode() for a whole batch — one lookup of the next number, then
     * the codes are handed out in sequence.
     *
     * insertWithCode() asks the table for its highest number before EVERY row,
     * and that is a scan of every code with the prefix. For one unit it costs
     * nothing; for a batch of thousands it is thousands of scans of a table that
     * is growing under them — 5,000 units took 23 seconds, against 0.6 for 600.
     * Here the highest number is read once and counted up from.
     *
     * Still safe against a concurrent insert: if a code is taken in the
     * meantime the unique key refuses it, the counter is re-read from the table
     * after a short random pause, and that row is tried again — the recovery
     * insertWithCode() has, with the pause added and more attempts, because a
     * batch can meet a rival writer many times over its length.
     *
     * @param  array<int,array<string,mixed>> $rows each row's columns, without the code
     * @return array<int,array{0:int,1:string}> [id, code] for every row, in order
     */
    public static function insertManyWithCodes(
        string $table,
        string $column,
        string $prefix,
        int $tenantId,
        array $rows,
        int $pad = 4,
        int $attempts = 30
    ): array {
        $out = [];
        if ($rows === []) return $out;

        $numberOf = static fn(string $code): int => (int)substr($code, strlen($prefix) + 1);
        $next = $numberOf(self::nextCode($table, $column, $prefix, $tenantId, $pad));

        foreach ($rows as $data) {
            $lastError = null;
            $stored = false;

            for ($try = 0; $try < $attempts && !$stored; $try++) {
                $code = $prefix . '-' . str_pad((string)$next, $pad, '0', STR_PAD_LEFT);
                try {
                    $id = Database::insert($table, array_merge($data, [$column => $code]));
                    $out[] = [$id, $code];
                    $next++;
                    $stored = true;
                } catch (\PDOException $e) {
                    $isDuplicate = $e->getCode() === '23000'
                        && str_contains(strtolower($e->getMessage()), 'duplicate');
                    if (!$isDuplicate) throw $e;

                    $lastError = $e;
                    error_log("[Mptv] {$table}.{$column} code collision on '{$code}', re-reading the sequence");
                    // A short, random pause before re-reading. Two writers that
                    // collide and re-read at the same instant read the same
                    // number and collide again; the jitter pulls them apart.
                    usleep(random_int(1000, 15000));
                    $next = $numberOf(self::nextCode($table, $column, $prefix, $tenantId, $pad));
                }
            }

            if (!$stored) {
                error_log('[Mptv] gave up allocating a ' . $prefix . ' code after ' . $attempts . ' attempts');
                throw $lastError ?? new RuntimeException('Could not allocate a ' . $prefix . ' number');
            }
        }

        return $out;
    }

    /**
     * Next running code for a table, e.g. nextCode('hubs','hub_code','HUB') → 'HUB-0007'.
     * Reads the highest existing numeric suffix rather than COUNT(*), so deleting a
     * row can never hand the same code out twice.
     *
     * Not race-safe on its own — use insertWithCode() for inserts.
     */
    public static function nextCode(string $table, string $column, string $prefix, int $tenantId, int $pad = 4): string
    {
        $allowedTables = [
            'hubs'              => 'hub_code',
            'operators'         => 'operator_code',
            'customers'         => 'customer_code',
            'tickets'           => 'ticket_number',
            // PR-0001 for the request, PO-0001 once it is confirmed as an order
            // (migration 207) — two sequences on the one record.
            'purchase_requests' => ['pr_number', 'po_number'],
            'orders'            => 'order_number',
            // Receiving a purchase inwards units in batches (§6.8); nobody is
            // going to hand-type MP-STB-0015 through MP-STB-0040.
            'machines'          => 'machine_id',
            // v2 §3.5 — VEH-0001. This whitelist is the reason the table name can
            // be interpolated safely, so a new sequence must be added here or
            // insertWithCode() rejects it.
            'vehicles'          => 'vehicle_code',
            // PM-0001 — the "precious materials" bill register.
            'asset_purchases'   => 'purchase_code',
            // GRN-0001 — one document per delivery against a purchase.
            'mptv_goods_receipts' => 'grn_number',
            // ITM-0001 — a sales item created from a description typed straight
            // onto a purchase line (§6.8). Hand-entered SKUs keep their own
            // shapes (STB-001 and the like); the LIKE 'ITM-%' filter in
            // nextCode() means the two sequences cannot collide.
            'products'          => 'sku',
            // SAL-0001 — one document per sale of an ONT or a box to an operator.
            'mptv_sales'        => 'sale_code',
            // VEN-0001 — a vendor is created from its master page or inline on
            // a purchase request. Keeping this whitelist entry is what makes
            // the generated identifier safe to allocate through insertWithCode.
            'mptv_vendors'      => 'vendor_code',
            // TRK-0001 — a named fibre run between two hubs (migration 166).
            // Registering it here is what lets insertWithCode() allocate the
            // code; the whitelist is also why the table name is safe to
            // interpolate into the SQL below.
            'mptv_trunk_links'  => 'link_code',
            // SRV-0001 — one Returns & Service case per returned unit (migration 204).
            'mptv_service_cases' => 'case_code',
        ];
        // Table/column are interpolated into SQL, so they must never come from input.
        if (!isset($allowedTables[$table]) || !in_array($column, (array)$allowedTables[$table], true)) {
            throw new InvalidArgumentException('Unknown code sequence: ' . $table . '.' . $column);
        }

        $row = Database::fetch(
            "SELECT MAX(CAST(SUBSTRING_INDEX(`$column`, '-', -1) AS UNSIGNED)) AS max_num
               FROM `$table`
              WHERE tenant_id = ? AND `$column` LIKE ?",
            [$tenantId, $prefix . '-%']
        );
        $next = ((int)($row['max_num'] ?? 0)) + 1;

        return $prefix . '-' . str_pad((string)$next, $pad, '0', STR_PAD_LEFT);
    }

    /**
     * The code prefix a machine of this category gets — MP-STB, MP-MDM and so on.
     *
     * Matches what is already in the table rather than inventing a scheme: the
     * sequence is per prefix, so set-top boxes and modems number independently
     * and a stock list stays readable.
     */
    public static function machinePrefix(?string $category): string
    {
        $c = strtolower(trim((string)$category));
        if (str_contains($c, 'set-top') || str_contains($c, 'set top') || str_contains($c, 'stb')) return 'MP-STB';
        if (str_contains($c, 'modem') || str_contains($c, 'router')) return 'MP-MDM';
        if (str_contains($c, 'node'))      return 'MP-NOD';
        if (str_contains($c, 'amplifier')) return 'MP-AMP';
        if (str_contains($c, 'cable'))     return 'MP-CBL';
        return 'MP-GEN';
    }

    /**
     * The code prefix a unit gets from WHICH POOL it belongs to, so its ID says
     * what the thing IS regardless of how it entered — an asset is `AST-`, held
     * stock `STK-`, a spare `SPR-`. Used by every path that creates a machine
     * (the Items page, a purchase line, goods-receipt) in place of the
     * category-based prefix, which gave an asset and a stock box the same
     * `MP-GEN` code and made the ID depend on the route it came in by. Vehicles
     * keep their own `VEH-` sequence.
     */
    /**
     * The next free ITM number, counted across every table that holds one.
     *
     * The Items page is ONE register of the three kinds MP TV buys, so ITM-0007
     * has to mean one item and not three. A per-table MAX (what nextCode does)
     * would hand the same number to a product, an asset and a vehicle, so this
     * reads the highest across products.sku, machines.item_code and
     * vehicles.item_code together.
     *
     * Racy in the same way nextCode is, and for the same reason: two people
     * adding an item in the same instant read the same MAX. There is no UNIQUE
     * key to arbitrate here — units of one item deliberately SHARE a code — so
     * a collision means two items briefly answer to one number rather than a
     * failed insert. Rare, harmless, and cheaper than locking the register.
     *
     * Returns '' when the column is not there yet, which is how a server that
     * has not run migration 183 keeps working: the callers below only write the
     * field when it comes back non-empty, and the Items page falls back to the
     * unit code it showed before.
     */
    public static function nextItemCode(int $tenantId, int $pad = 4): string
    {
        try {
            $row = Database::fetch(
                "SELECT COALESCE(MAX(n), 0) AS mx FROM (
                    SELECT CAST(SUBSTRING(`sku`, 5) AS UNSIGNED) AS n
                      FROM `products` WHERE `tenant_id` = ? AND `sku` LIKE 'ITM-%'
                    UNION ALL
                    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
                      FROM `machines` WHERE `tenant_id` = ? AND `item_code` LIKE 'ITM-%'
                    UNION ALL
                    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
                      FROM `vehicles` WHERE `tenant_id` = ? AND `item_code` LIKE 'ITM-%'
                 ) all_itm",
                [$tenantId, $tenantId, $tenantId]
            );
            return 'ITM-' . str_pad((string)((int)($row['mx'] ?? 0) + 1), $pad, '0', STR_PAD_LEFT);
        } catch (\Throwable $e) {
            error_log('[Mptv] nextItemCode unavailable: ' . $e->getMessage());
            return '';
        }
    }

    /**
     * Insert a stock product using the same ITM sequence as assets and vehicles.
     *
     * `insertWithCode('products', ...)` only inspects products.sku. Once an
     * asset owns ITM-0008, using that older helper for the next stock item could
     * allocate ITM-0008 again. This helper reads the unified register first and
     * retains the old allocator only as a compatibility fallback before
     * migration 183 has created the two item_code columns.
     *
     * @return array [insertedId, allocatedCode]
     */
    public static function insertProductWithItemCode(int $tenantId, array $data, int $attempts = 5): array
    {
        $lastError = null;

        for ($try = 0; $try < $attempts; $try++) {
            $code = self::nextItemCode($tenantId);
            if ($code === '') {
                return self::insertWithCode('products', 'sku', 'ITM', $tenantId, $data);
            }

            try {
                $id = Database::insert('products', array_merge($data, ['sku' => $code]));
                return [$id, $code];
            } catch (\PDOException $e) {
                $isDuplicate = $e->getCode() === '23000'
                    && str_contains(strtolower($e->getMessage()), 'duplicate');
                if (!$isDuplicate) throw $e;

                $lastError = $e;
                error_log("[Mptv] products.sku item-code collision on '{$code}', retrying");
            }
        }

        throw $lastError ?? new RuntimeException('Could not allocate an item number');
    }

    /**
     * The ITM code for an asset or spare called $name — the one its siblings
     * already carry, or a new one when this is the first of its kind.
     *
     * Grouped by the Items page's own rule so a unit lands on the row a person
     * sees. An unnamed unit gets a code of its own: with nothing to group on it
     * cannot be shown to be another of anything.
     */
    public static function assetItemCode(int $tenantId, string $name): string
    {
        $name = trim($name);
        if ($name === '') return self::nextItemCode($tenantId);
        try {
            $hit = Database::fetch(
                "SELECT `item_code` FROM `machines`
                  WHERE `tenant_id` = ? AND `inventory_class` <> 'stock' AND `item_code` <> ''
                    AND COALESCE(
                          NULLIF(TRIM(`name`), ''),
                          NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(`make`), ''), NULLIF(TRIM(`model`), ''))), '')
                        ) = ?
                  LIMIT 1",
                [$tenantId, $name]
            );
            if (!empty($hit['item_code'])) return (string)$hit['item_code'];
        } catch (\Throwable $e) {
            error_log('[Mptv] assetItemCode lookup failed: ' . $e->getMessage());
            return '';
        }
        return self::nextItemCode($tenantId);
    }

    /** The vehicle twin of assetItemCode, grouped by make and model. */
    public static function vehicleItemCode(int $tenantId, string $make, string $model): string
    {
        $name = trim(trim($make) . ' ' . trim($model));
        if ($name === '') return self::nextItemCode($tenantId);
        try {
            $hit = Database::fetch(
                "SELECT `item_code` FROM `vehicles`
                  WHERE `tenant_id` = ? AND `item_code` <> ''
                    AND TRIM(CONCAT_WS(' ', NULLIF(TRIM(`make`), ''), NULLIF(TRIM(`model`), ''))) = ?
                  LIMIT 1",
                [$tenantId, $name]
            );
            if (!empty($hit['item_code'])) return (string)$hit['item_code'];
        } catch (\Throwable $e) {
            error_log('[Mptv] vehicleItemCode lookup failed: ' . $e->getMessage());
            return '';
        }
        return self::nextItemCode($tenantId);
    }

    public static function inventoryCodePrefix(?string $inventoryClass): string
    {
        return match (strtolower(trim((string)$inventoryClass))) {
            'asset' => 'AST',
            'spare' => 'SPR',
            default => 'STK',
        };
    }

    // ── Geography ────────────────────────────────────────────────────────────

    /**
     * Haversine distance SQL fragment in kilometres against a table's lat/lng.
     * Bind order for the returned fragment is: lat, lng, lat.
     *
     * LEAST(1, …) is mandatory — float error can push the ACOS argument just
     * above 1 for a point sitting exactly on the hub, which returns NULL.
     */
    public static function distanceKmSql(string $latCol, string $lngCol): string
    {
        return "(6371 * ACOS(LEAST(1, "
             . "COS(RADIANS(?)) * COS(RADIANS($latCol)) * COS(RADIANS($lngCol) - RADIANS(?)) "
             . "+ SIN(RADIANS(?)) * SIN(RADIANS($latCol))"
             . ")))";
    }

    /** Straight-line distance in km between two points (PHP-side equivalent). */
    public static function distanceKm(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $r = 6371.0;
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a = sin($dLat / 2) ** 2
           + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;
        return $r * 2 * atan2(sqrt($a), sqrt(1 - $a));
    }

    /**
     * Hubs ordered by distance from a point, nearest first.
     * `covers` is 1 when the point falls inside that hub's radius (DOMAIN §3.4).
     */
    public static function hubsByDistance(int $tenantId, float $lat, float $lng, int $limit = 10): array
    {
        $dist = self::distanceKmSql('h.latitude', 'h.longitude');
        return Database::fetchAll(
            "SELECT h.id, h.hub_code, h.name, h.area, h.latitude, h.longitude, h.radius_km,
                    $dist AS distance_km
               FROM hubs h
              WHERE h.tenant_id = ? AND h.status = 'active'
              ORDER BY distance_km ASC
              LIMIT $limit",
            [$lat, $lng, $lat, $tenantId]
        );
    }

    /**
     * Suggest a technician for a customer location (req.md §9.3).
     * First choice: an active field technician mapped to the customer's own hub.
     * Fallback:     the technician whose hub is nearest by shortest path in km.
     * Returns null when the tenant has no active field technician at all.
     */
    public static function suggestTechnician(int $tenantId, int $hubId, ?float $lat, ?float $lng): ?array
    {
        if ($hubId > 0) {
            $inHub = Database::fetch(
                "SELECT e.id, e.name, e.phone, e.hub_id
                   FROM employees e
                  WHERE e.tenant_id = ? AND e.hub_id = ?
                    AND e.status = 'active' AND e.staff_role = 'field_technician'
                  ORDER BY e.name ASC LIMIT 1",
                [$tenantId, $hubId]
            );
            if ($inHub) {
                $inHub['match'] = 'same_hub';
                return $inHub;
            }
        }

        if ($lat === null || $lng === null) return null;

        $dist = self::distanceKmSql('h.latitude', 'h.longitude');
        $row = Database::fetch(
            "SELECT e.id, e.name, e.phone, e.hub_id, h.name AS hub_name, $dist AS distance_km
               FROM employees e
               JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.tenant_id = ? AND e.status = 'active' AND e.staff_role = 'field_technician'
              ORDER BY distance_km ASC LIMIT 1",
            [$lat, $lng, $lat, $tenantId]
        );
        if (!$row) return null;

        $row['match'] = 'nearest_hub';
        return $row;
    }

    // ── Business rules ───────────────────────────────────────────────────────

    // resolveBelongsTo() lived here and enforced §1.6 — a customer belongs to
    // exactly one Operator or to MP TV directly. Migration 116 severed the two,
    // so every customer is served by MP TV and there is no longer a pair of
    // states to keep apart.

    /** Loads a hub and 422s if it is missing — req.md §1.8, hub is mandatory. */
    public static function requireHub(int $hubId, int $tenantId, string $label = 'Hub'): array
    {
        if ($hubId <= 0) Response::error($label . ' is required', 422);
        $hub = Database::fetch(
            'SELECT * FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$hubId, $tenantId]
        );
        if (!$hub) Response::error($label . ' not found', 404);
        return $hub;
    }

    /** Validates a latitude/longitude pair — req.md §1.9 / §1.10 both mandatory. */
    public static function requireLatLng(array $body, ?array $existing = null): array
    {
        $lat = array_key_exists('latitude', $body)  ? $body['latitude']  : ($existing['latitude']  ?? null);
        $lng = array_key_exists('longitude', $body) ? $body['longitude'] : ($existing['longitude'] ?? null);

        if ($lat === null || $lat === '' || $lng === null || $lng === '') {
            Response::error('Latitude and Longitude are required', 422);
        }
        $lat = (float)$lat;
        $lng = (float)$lng;
        if ($lat < -90 || $lat > 90)   Response::error('Latitude must be between -90 and 90', 422);
        if ($lng < -180 || $lng > 180) Response::error('Longitude must be between -180 and 180', 422);

        return [$lat, $lng];
    }

    // ── Settings ─────────────────────────────────────────────────────────────

    // ── §2.5 escalation ──────────────────────────────────────────────────────

    /**
     * Which role an escalation LANDS ON at each level — migration 135.
     *
     * Level 1 is "the named technician never accepted", so it goes to L2
     * Technical, whose job is to make the work happen. Level 2 is "L2 did not
     * resolve it either", so it goes to the L3 Lead. One map rather than the
     * role names spelled out at each of the four places that need them: the
     * sweep, the queue endpoint, the trail rows and the timeline notes all read
     * from here, so changing who gets an escalation is one edit.
     */
    public const ESCALATION_ROLES = [
        1 => 'l2_technical',
        2 => 'l3_lead',
    ];

    /** Escalation timer 1, in minutes — how long a technician has to ACCEPT. */
    public static function acceptTimerMinutes(): int
    {
        return self::settingInt('escalation_timer_1_minutes', 30, 30, 60);
    }

    /** Escalation timer 2 — how long L2 then has to RESOLVE before L3 is pulled in. */
    public static function resolveTimerMinutes(): int
    {
        return self::settingInt('escalation_timer_2_minutes', 60, 30, 60);
    }

    /**
     * The deadline a technician has to accept a job, stamped when they are put
     * on it. Written to the row rather than computed at read time so that
     * changing the setting cannot retroactively move a deadline somebody was
     * already working to — and so the technician can be shown a real time.
     */
    public static function acceptDeadlineFrom(?string $assignedAt = null): string
    {
        $base = $assignedAt !== null ? strtotime($assignedAt) : time();
        if ($base === false) $base = time();
        return date('Y-m-d H:i:s', $base + self::acceptTimerMinutes() * 60);
    }

    /**
     * The deadline a technician has to RESOLVE a job, stamped when they accept
     * it. The counterpart to acceptDeadlineFrom(): once accepted, the accept
     * clock is done and this one runs. Frozen to the row for the same reason —
     * changing the timer must not move a deadline already in play.
     */
    public static function resolveDeadlineFrom(?string $acceptedAt = null): string
    {
        $base = $acceptedAt !== null ? strtotime($acceptedAt) : time();
        if ($base === false) $base = time();
        return date('Y-m-d H:i:s', $base + self::resolveTimerMinutes() * 60);
    }

    /** Reads a numeric setting, clamped to [$min,$max]. Used for escalation timers. */
    public static function settingInt(string $key, int $default, int $min, int $max): int
    {
        $row = Database::fetch(
            'SELECT setting_value FROM settings WHERE tenant_id = ? AND setting_key = ? LIMIT 1',
            [Database::tenantId(), $key]
        );
        $value = $row ? (int)$row['setting_value'] : $default;
        return max($min, min($max, $value));
    }

    // ── Audit trail ──────────────────────────────────────────────────────────

    /**
     * Appends a note to a ticket's timeline. This is the activity log for MP TV —
     * `ticket_notes` already exists and is rendered on the ticket detail page, so
     * cascades write here rather than to a second, invisible table.
     * Never throws: an audit failure must not roll back the business action.
     */
    public static function logTicketNote(int $ticketId, string $note, string $authorName = 'System', string $authorRole = 'admin'): void
    {
        try {
            Database::insert('ticket_notes', [
                'tenant_id'   => Database::tenantId(),
                'ticket_id'   => $ticketId,
                'author_name' => $authorName,
                'author_role' => in_array($authorRole, ['admin', 'customer', 'employee'], true) ? $authorRole : 'admin',
                'note'        => $note,
            ]);
        } catch (\Throwable $e) {
            error_log('[Mptv] ticket note failed for ticket ' . $ticketId . ': ' . $e->getMessage());
        }
    }

    /** Display name of the acting user, for audit notes. */
    public static function actorName(Request $request): string
    {
        return (string)($request->user['name'] ?? $request->user['email'] ?? 'System');
    }

    /**
     * The acting user's role, as AdminTicketController::assertMayResolve reads it.
     *
     * A staff login carries no `staff_role` on `users` — it lives on their employee
     * record — so returning the 'admin' default for them would make every Field
     * Technician look like an admin and walk straight through the §2.4 resolution
     * rules. Ask AdminMiddleware, which is the one place that knows how to resolve
     * a role for either kind of login.
     */
    public static function actorRole(Request $request): string
    {
        if (($request->user['user_type'] ?? '') === 'employee') {
            return AdminMiddleware::mptvRole($request) ?? 'none';
        }

        return (string)($request->user['staff_role'] ?? 'admin');
    }

    /**
     * Which employee is acting, whatever their role — or null if none.
     *
     * NOT a permission check, and not a substitute for scopeToOwnEmployee(),
     * which answers a different question. That one says "whose rows may this
     * actor see" and deliberately returns null for everybody except a Field
     * Technician. This one says "who is doing this", which is what a record
     * stamping an author needs.
     *
     * The case that made it necessary: a purchase request stores who raised it,
     * and the desk asked for that picker to come off the form — nobody should
     * have to choose themselves from a dropdown of the whole company. Deriving
     * it from the session is also the more honest answer, because the dropdown
     * could always be set to somebody else.
     *
     * Null for the owner account, which is a `users` row with no `employees`
     * row behind it. A caller that must store an employee has to handle that.
     */
    public static function actorEmployeeId(Request $request): ?int
    {
        static $cache = [];

        $userId = (int)($request->user['user_id'] ?? 0);
        if ($userId <= 0) return null;

        $key = $userId . ':' . Database::tenantId();
        if (array_key_exists($key, $cache)) return $cache[$key];

        $row = Database::fetch(
            'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? LIMIT 1',
            [$userId, Database::tenantId()]
        );

        return $cache[$key] = $row ? (int)$row['id'] : null;
    }

    /**
     * The employee id every row must belong to, or null when the actor sees all.
     *
     * Only a Field Technician is row-scoped: req.md §5 gives them "assigned
     * tickets" and their own GPS attendance, while an Executive Manager sees all
     * tickets and a Report Manager sees everything the reports cover. Route
     * guards decide which pages open; this decides which rows come back, and
     * without it a technician opening Tickets saw the whole company's board.
     *
     * Returns null for a technician with no linked employee record too — but
     * they cannot reach a guarded route at all in that state, so the caller
     * never sees that case.
     */
    public static function scopeToOwnEmployee(Request $request): ?int
    {
        static $cache = [];

        if (self::actorRole($request) !== 'field_technician') {
            return null;
        }
        $userId = (int)($request->user['user_id'] ?? 0);
        if (array_key_exists($userId, $cache)) {
            return $cache[$userId];
        }

        $row = Database::fetch(
            'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? LIMIT 1',
            [$userId, Database::tenantId()]
        );

        return $cache[$userId] = $row ? (int)$row['id'] : null;
    }

    /**
     * Run the two-stage escalation sweep for ONE tenant.
     *
     * Lifted out of AdminTicketController so it has two callers that cannot
     * drift apart: the "Check escalations" button, and the cron job. It lived
     * only in the controller, which meant a ticket escalated to L2 solely
     * because somebody happened to open the Tickets page and press a button —
     * an SLA measured in minutes cannot depend on that.
     *
     * Takes the tenant explicitly rather than reading Database::tenantId(),
     * because the CLI job walks every tenant and there is no request to infer
     * one from.
     *
     * @return array{level_1:int, level_2:int}
     */
    public static function escalationSweep(int $tenantId, string $now = ''): array
    {
        $timer1 = self::acceptTimerMinutes();
        $timer2 = self::resolveTimerMinutes();
        $now    = $now !== '' ? $now : date('Y-m-d H:i:s');


            
            $raised = ['level_1' => 0, 'level_2' => 0];

            /*
             * ── Level 1: not accepted, OR accepted but not resolved, in time ─────
             *
             * Two ways a job reaches L2 Technical, both here so a ticket can only
             * ever raise Level 1 once (escalation_level = 0):
             *
             *   a) never accepted — accept_due_at (or T1 from assign/create for the
             *      rows migration 135 predates) has passed and accepted_at is null.
             *   b) accepted but not resolved — resolve_due_at (accepted_at + T2, or
             *      that fallback for a pre-192 accepted row) has passed. Acceptance
             *      used to stop the clock entirely; this is the half that was
             *      missing, so a technician who accepts and then sits on a job is
             *      caught, not lost.
             */
            $level1 = Database::fetchAll(
                "SELECT id, ticket_number, assigned_employee_id, accepted_at FROM tickets
                  WHERE tenant_id = ?
                    AND status NOT IN ('resolved','closed')
                    AND escalation_level = 0
                    AND (
                          (accepted_at IS NULL
                           AND COALESCE(
                                 accept_due_at,
                                 DATE_ADD(COALESCE(assigned_at, created_at), INTERVAL ? MINUTE)
                               ) <= NOW())
                       OR (accepted_at IS NOT NULL
                           AND COALESCE(
                                 resolve_due_at,
                                 DATE_ADD(accepted_at, INTERVAL ? MINUTE)
                               ) <= NOW())
                    )",
                [$tenantId, $timer1, $timer2]
            );
            $role1 = self::ESCALATION_ROLES[1];
            foreach ($level1 as $t) {
                $accepted = !empty($t['accepted_at']);
                $message = 'Ticket ' . $t['ticket_number'] . ' — '
                    . ($accepted
                        ? 'the technician accepted it but did not resolve it within ' . $timer2 . ' minutes.'
                        : ((int)($t['assigned_employee_id'] ?? 0) > 0
                            ? 'the assigned technician did not accept it within ' . $timer1 . ' minutes.'
                            : 'nobody was put on it within ' . $timer1 . ' minutes.'));

                self::recordEscalation($tenantId, (int)$t['id'], 1, $role1, $message);
                Database::update(
                    'tickets',
                    ['escalation_level' => 1, 'escalated_at' => $now],
                    ['id' => (int)$t['id'], 'tenant_id' => $tenantId]
                );
                self::logTicketNote(
                    (int)$t['id'],
                    'ESCALATION 1 — ' . $message . ' Now with ' . self::staffRoleLabel($role1)
                    . ', who has ' . $timer2 . ' minutes to resolve it.'
                );
                self::pushEscalation(
                    $tenantId,
                    (int)($t['assigned_employee_id'] ?? 0),
                    (int)$t['id'],
                    (string)$t['ticket_number'],
                    1,
                    ($accepted
                        ? $t['ticket_number'] . ' was accepted but not resolved in time and is now with '
                        : $t['ticket_number'] . ' was not accepted in time and is now with ')
                    . self::staffRoleLabel($role1) . '.'
                );
                $raised['level_1']++;
            }

            /*
             * ── Level 2: L2 did not resolve it in time ───────────────────────────
             *
             * Counted from escalated_at — the moment it reached L2 — not from
             * created_at. COALESCE to created_at covers a level-1 row that predates
             * this column and whose trail row is missing; migration 135 backfills
             * the rest.
             */
            $level2 = Database::fetchAll(
                "SELECT id, ticket_number, assigned_employee_id FROM tickets
                  WHERE tenant_id = ?
                    AND status NOT IN ('resolved','closed')
                    AND escalation_level = 1
                    AND COALESCE(escalated_at, created_at) <= DATE_SUB(NOW(), INTERVAL ? MINUTE)",
                [$tenantId, $timer2]
            );
            $role2 = self::ESCALATION_ROLES[2];
            foreach ($level2 as $t) {
                $message = 'Ticket ' . $t['ticket_number'] . ' — still unresolved '
                    . $timer2 . ' minutes after reaching ' . self::staffRoleLabel($role1) . '.';

                self::recordEscalation($tenantId, (int)$t['id'], 2, $role2, $message);
                Database::update(
                    'tickets',
                    ['escalation_level' => 2, 'escalated_at' => $now],
                    ['id' => (int)$t['id'], 'tenant_id' => $tenantId]
                );
                self::logTicketNote(
                    (int)$t['id'],
                    'ESCALATION 2 — ' . $message . ' ' . self::staffRoleLabel($role2) . ' to take it over.'
                );
                self::pushEscalation(
                    $tenantId,
                    (int)($t['assigned_employee_id'] ?? 0),
                    (int)$t['id'],
                    (string)$t['ticket_number'],
                    2,
                    $t['ticket_number'] . ' is still unresolved and has gone to '
                    . self::staffRoleLabel($role2) . '.'
                );
                $raised['level_2']++;
            }


        return $raised;
    }

    /**
     * Tell the assigned technician, on their phone, that their job escalated.
     *
     * An escalation is raised by a sweep the technician is not present for — a
     * cron run, or somebody in the office pressing "Check escalations". Until
     * this existed, the ticket note and the dashboard panel told everybody
     * EXCEPT the person holding the job, who found out when they next happened
     * to open the portal. That is the same hole the assignment notification was
     * built to close, one step later in the ticket's life.
     *
     * WebPush is loaded lazily and relative to this file: escalationSweep() runs
     * from api/index.php, which requires the service, and ALSO from
     * api/cron/escalate_tickets.php, which requires a deliberately short list of
     * files and does not. Nothing here may throw — an escalation must be
     * recorded whether or not a notification can be delivered.
     */
    private static function pushEscalation(
        int $tenantId,
        int $employeeId,
        int $ticketId,
        string $ticketNumber,
        int $level,
        string $reason,
    ): void {
        if ($employeeId <= 0) return;   // office work — nobody in the field to tell
        try {
            if (!class_exists('WebPush', false)) {
                require_once __DIR__ . '/../services/WebPush.php';
            }
            WebPush::sendTicketEscalated($tenantId, $employeeId, $ticketId, $ticketNumber, $level, $reason);
        } catch (Throwable $e) {
            error_log('[Mptv] escalation notification failed: ' . $e->getMessage());
        }
    }


    /**
     * Record that an escalation reached a role — the trail the L2/L3 queue reads.
     *
     * Moved here with escalationSweep(); it was a controller instance method, so
     * the extracted static sweep called $this-> on nothing and died with "Using
     * $this when not in object context" the first time cron ran it.
     */
    private static function recordEscalation(int $tenantId, int $ticketId, int $level, string $role, string $message): void
    {
        try {
            Database::execute(
                'INSERT INTO ticket_escalations (tenant_id, ticket_id, level, notified_role, message)
                 VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE message = message',
                [$tenantId, $ticketId, $level, $role, $message]
            );
        } catch (\Throwable $e) {
            error_log('[Ticket] escalation insert failed for ticket ' . $ticketId . ': ' . $e->getMessage());
        }
    }

    // ── Returned units (migration 204) ───────────────────────────────────────

    /** Whether sale lines carry `released_at` yet. Probed once per request. */
    public static function hasSaleReleased(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sale_items'
                    AND COLUMN_NAME = 'released_at'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    /** Whether the Returns & Service tables exist yet. */
    public static function hasServiceCases(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_service_cases'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    // ── Ticket team (migration 207) ──────────────────────────────────────────

    /** Whether ticket_technicians exists yet. */
    public static function hasTicketTeam(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket_technicians'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    /**
     * The WHERE fragment for "this employee is on the ticket" — its lead, or one
     * of the team — for a ticket aliased `$alias`. Pair it with onTicketParams().
     *
     * Every place that compared assigned_employee_id with the signed-in
     * technician uses this instead, so a technician added to a job sees it in
     * the same lists, counts and alerts the lead does.
     */
    public static function onTicketSql(string $alias = 't'): string
    {
        if (!self::hasTicketTeam()) return "{$alias}.assigned_employee_id = ?";
        return "({$alias}.assigned_employee_id = ?
                 OR EXISTS (SELECT 1 FROM ticket_technicians tt
                             WHERE tt.ticket_id = {$alias}.id AND tt.tenant_id = {$alias}.tenant_id
                               AND tt.employee_id = ?))";
    }

    /** The parameters onTicketSql() expects, in order. */
    public static function onTicketParams(int $employeeId): array
    {
        return self::hasTicketTeam() ? [$employeeId, $employeeId] : [$employeeId];
    }

    /** Whether an employee is on this ticket (needs its `id` and `assigned_employee_id`). */
    public static function isOnTicket(array $ticket, int $employeeId): bool
    {
        if ($employeeId <= 0) return false;
        if ((int)($ticket['assigned_employee_id'] ?? 0) === $employeeId) return true;
        if (!self::hasTicketTeam() || empty($ticket['id'])) return false;
        return (bool)Database::fetch(
            'SELECT 1 AS hit FROM ticket_technicians WHERE ticket_id = ? AND employee_id = ? AND tenant_id = ? LIMIT 1',
            [(int)$ticket['id'], $employeeId, Database::tenantId()]
        );
    }

    /**
     * The rest of the team on each of these tickets — the lead is not in it.
     * One query for a whole page of tickets: ticket id => [['id' => .., 'name' => ..], ...].
     */
    public static function ticketCrews(array $ticketIds, int $tenantId): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if ($ticketIds === [] || !self::hasTicketTeam()) return [];
        $rows = Database::fetchAll(
            'SELECT tt.ticket_id, tt.employee_id, e.name
               FROM ticket_technicians tt
               LEFT JOIN employees e ON e.id = tt.employee_id AND e.tenant_id = tt.tenant_id
              WHERE tt.tenant_id = ? AND tt.ticket_id IN (' . implode(',', array_fill(0, count($ticketIds), '?')) . ')
              ORDER BY tt.id ASC',
            array_merge([$tenantId], $ticketIds)
        );
        $out = [];
        foreach ($rows as $r) {
            $out[(int)$r['ticket_id']][] = ['id' => (int)$r['employee_id'], 'name' => (string)($r['name'] ?? '')];
        }
        return $out;
    }

    /**
     * The condition that keeps a sale line claiming its unit, for a line aliased
     * `$alias`. Empty before migration 204, when every non-void line claimed.
     */
    public static function activeSaleLine(string $alias = 'li'): string
    {
        return self::hasSaleReleased() ? " AND {$alias}.released_at IS NULL" : '';
    }

    /**
     * Free a unit that has come back from the sale(s) it went out on.
     *
     * The sale stays exactly as it was — revenue, invoice and dues are real —
     * but its line stops claiming the unit, so the box can be sold again without
     * voiding a sale that happened. Returns the number of lines released.
     */
    public static function releaseUnitFromSales(int $unitId, int $tenantId): int
    {
        if ($unitId <= 0 || !self::hasSaleReleased()) return 0;
        return Database::execute(
            "UPDATE mptv_sale_items li
               JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = li.tenant_id
                SET li.released_at = NOW()
              WHERE li.unit_id = ? AND li.tenant_id = ?
                AND s.status <> 'void' AND li.released_at IS NULL",
            [$unitId, $tenantId]
        );
    }

    /**
     * Who has this unit now, or null when nobody outside MP TV does.
     *
     * The newest sale line that still claims it answers first — that is who
     * bought it. Otherwise the newest replacement that handed it out: a box
     * swapped to an operator on a Box Adjustment, or a unit given in place of
     * one in service. Either way the answer names the party the way a service
     * case stores it.
     *
     * @return array{party_type:string,customer_id:?int,operator_id:?int,party_name:?string,sale_id:?int,sale_code:?string,via:string}|null
     */
    public static function unitHolder(int $unitId, int $tenantId): ?array
    {
        try {
            $sale = Database::fetch(
                "SELECT s.id, s.sale_code, s.customer_id, s.operator_id,
                        c.name AS customer_name, o.name AS operator_name
                   FROM mptv_sale_items li
                   JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = li.tenant_id
              LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
              LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id
                  WHERE li.unit_id = ? AND li.tenant_id = ? AND s.status <> 'void'" . self::activeSaleLine('li') . "
                  ORDER BY s.id DESC LIMIT 1",
                [$unitId, $tenantId]
            );
        } catch (\Throwable $e) {
            $sale = null;
        }
        if ($sale) {
            $isCustomer = !empty($sale['customer_id']);
            return [
                'party_type'  => $isCustomer ? 'customer' : 'operator',
                'customer_id' => $isCustomer ? (int)$sale['customer_id'] : null,
                'operator_id' => $isCustomer ? null : ((int)$sale['operator_id'] ?: null),
                'party_name'  => $isCustomer ? ($sale['customer_name'] ?? null) : ($sale['operator_name'] ?? null),
                'sale_id'     => (int)$sale['id'],
                'sale_code'   => (string)$sale['sale_code'],
                'via'         => 'sale',
            ];
        }

        $candidates = [];
        try {
            $swap = Database::fetch(
                "SELECT r.created_at, r.operator_id, o.name AS operator_name
                   FROM mptv_box_replacements r
              LEFT JOIN operators o ON o.id = r.operator_id AND o.tenant_id = r.tenant_id
                  WHERE r.new_unit_id = ? AND r.tenant_id = ? AND r.mode = 'swap'
                  ORDER BY r.id DESC LIMIT 1",
                [$unitId, $tenantId]
            );
            if ($swap) {
                $candidates[] = [(string)$swap['created_at'], [
                    'party_type' => 'operator', 'customer_id' => null,
                    'operator_id' => (int)$swap['operator_id'], 'party_name' => $swap['operator_name'] ?? null,
                    'sale_id' => null, 'sale_code' => null, 'via' => 'box_adjustment',
                ]];
            }
        } catch (\Throwable $e) {
            // No register on this server — nothing to add.
        }
        if (self::hasServiceCases()) {
            $given = Database::fetch(
                "SELECT sc.created_at, sc.updated_at, sc.party_type, sc.customer_id, sc.operator_id, sc.sale_id,
                        c.name AS customer_name, o.name AS operator_name
                   FROM mptv_service_cases sc
              LEFT JOIN customers c ON c.id = sc.customer_id AND c.tenant_id = sc.tenant_id
              LEFT JOIN operators o ON o.id = sc.operator_id AND o.tenant_id = sc.tenant_id
                  WHERE sc.replacement_unit_id = ? AND sc.tenant_id = ?
                  ORDER BY sc.id DESC LIMIT 1",
                [$unitId, $tenantId]
            );
            if ($given && in_array((string)$given['party_type'], ['customer', 'operator'], true)) {
                $isCustomer = $given['party_type'] === 'customer';
                $candidates[] = [(string)$given['updated_at'], [
                    'party_type'  => (string)$given['party_type'],
                    'customer_id' => $isCustomer ? (int)$given['customer_id'] : null,
                    'operator_id' => $isCustomer ? null : (int)$given['operator_id'],
                    'party_name'  => $isCustomer ? ($given['customer_name'] ?? null) : ($given['operator_name'] ?? null),
                    'sale_id' => null, 'sale_code' => null, 'via' => 'service_replacement',
                ]];
            }
        }
        if (!$candidates) return null;
        usort($candidates, static fn (array $a, array $b): int => strcmp($b[0], $a[0]));
        return $candidates[0][1];
    }

}
