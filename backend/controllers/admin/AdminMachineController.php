<?php
declare(strict_types=1);

/**
 * MP TV — Admin Machine Controller (req.md §6 Inventory)
 *
 * The table contains tracked assets and individually tracked stock. Asset-only
 * physical identity and lifecycle fields must not be imposed on stock.
 *
 * §6.7 — Make and Serial No are compulsory on inward entry.
 *
 * GET    /admin/machines            — list (customer_id, hub_id, status, category, search)
 * GET    /admin/machines/alerts     — expiring + overdue maintenance (§6.1 / §6.4)
 * GET    /admin/machines/{id}       — one machine + movement history + tickets
 * POST   /admin/machines            — inward entry
 * PUT    /admin/machines/{id}       — update
 * DELETE /admin/machines/{id}       — permanently delete only if never used
 */
class AdminMachineController
{
    /** Split so the list count can skip the select list — see ListQuery. */
    private const SELECT_COLUMNS = 'm.*, c.name AS customer_name, h.name AS hub_name';

    private const FROM_BASE = 'FROM machines m
                                   LEFT JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id
                                   LEFT JOIN hubs      h ON h.id = m.hub_id      AND h.tenant_id = m.tenant_id';

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /** Most units one manual addition takes for a serial-tracked item (one row + serial each). */
    private const MANUAL_STOCK_MAX_SERIALISED = 5000;
    /** Most one manual addition can add to measured stock (cable, connectors) — a typo guard, not a safety limit. */
    private const MANUAL_STOCK_MAX_MEASURED = 10_000_000;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'machine_id' => 'm.machine_id',
        'serial'     => 'm.serial_no',
        'make'       => 'm.make',
        'model'      => 'm.model',
        'category'   => 'm.category',
        'class'      => 'm.inventory_class',
        'item_type'  => 'm.item_type',
        'customer'   => 'c.name',
        'hub'        => 'h.name',
        'status'     => 'm.status',
        'expiry'     => 'm.expiry_date',
        'warranty'   => 'm.warranty_expiry',
        'next_maint' => 'm.next_maintenance_date',
        'created'    => 'm.created_at',
        // Drawn on the Assets list and previously unsortable. `on_date`
        // is when the unit came on, which is the column the page shows;
        // `brand` sits beside make in the same cell, so the heading over
        // that pair has to be able to order by it.
        'on_date'    => 'm.on_date',
        'brand'      => 'm.brand',
        'name'       => 'm.name',
        'employee'   => 'm.id',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $from     = self::FROM_BASE;
        $select   = self::SELECT_COLUMNS;
        $params   = [$tenantId];

        /*
         * Who bought each unit, for the callers that are asking about buyers
         * rather than about units — the item page's "with operators" and
         * "direct customers" cards, which need the buyer of every unit of one
         * item and would otherwise read the detail endpoint once per row.
         *
         * The join hangs off the newest surviving sale line for the unit, the
         * same rule saleForUnit() applies one unit at a time, so the list and
         * the detail page can never name two different buyers for one box.
         */
        $withSale = $request->query('with_sale') === '1' && self::hasSaleTables();
        if ($withSale) {
            /*
             * A derived table rather than a correlated subquery per row: this
             * is grouped once and joined, where `(SELECT ... LIMIT 1)` in the
             * ON clause would run for every unit in the list — and the item
             * page asks for the lot with per_page=all.
             *
             * MAX(s.id) is the newest surviving sale, which is what
             * saleForUnit()'s `ORDER BY s.id DESC LIMIT 1` picks: a unit can
             * come back and be sold again, and the buyer is whoever the LAST
             * sale sent it to.
             */
            $from .= " LEFT JOIN (
                           SELECT li.unit_id, MAX(s2.id) AS sale_id
                             FROM mptv_sale_items li
                             JOIN mptv_sales s2 ON s2.id = li.sale_id
                            WHERE li.unit_id IS NOT NULL AND s2.status <> 'void'" . Mptv::activeSaleLine('li') . "
                            GROUP BY li.unit_id
                       ) sli ON sli.unit_id = m.id
                       LEFT JOIN mptv_sales sale ON sale.id = sli.sale_id AND sale.tenant_id = m.tenant_id
                       LEFT JOIN operators  sop  ON sop.id = sale.operator_id AND sop.tenant_id = m.tenant_id
                       LEFT JOIN customers  scu  ON scu.id = sale.customer_id AND scu.tenant_id = m.tenant_id";
            $select .= ', sale.id AS sale_id, sale.sale_code AS sale_code, sale.sold_on AS sale_sold_on,
                          sale.payment_mode AS sale_payment_mode,
                          sale.operator_id AS sale_operator_id, sale.customer_id AS sale_customer_id,
                          sop.name AS sale_operator_name, scu.name AS sale_customer_name';
        }

        $sql = $from . ' WHERE m.tenant_id = ?';

        // §4 — "Inward Asset" picks from what has already been bought, so it
        // needs the units that exist and have never been placed.
        if ($request->query('awaiting') === '1' && self::hasInwardedColumn()) {
            $sql .= ' AND m.inwarded_at IS NULL';
        }
        if ($c = $request->query('customer_id')) { $sql .= ' AND m.customer_id = ?'; $params[] = (int)$c; }
        if ($h = $request->query('hub_id'))      { $sql .= ' AND m.hub_id = ?';      $params[] = (int)$h; }
        if ($s = $request->query('status'))      { $sql .= ' AND m.status = ?';      $params[] = (string)$s; }
        if ($k = $request->query('category'))    { $sql .= ' AND m.category = ?';    $params[] = (string)$k; }
        // A unit bought on a purchase is created `on_order` — it has not arrived
        // and is not inventory yet; it lives on its purchase request until it is
        // received. The purchase line-item picker passes this so an unreceived
        // placeholder is not offered as an asset to buy against.
        if ($request->query('exclude_on_order') === '1') { $sql .= " AND m.status <> 'on_order'"; }
        /*
         * What can still be put on a sales order.
         *
         * `status = in_stock` alone is not the answer: a unit stays in_stock
         * while it sits on somebody's DRAFT order, so the picker offered the
         * same box to a second order and the clash only surfaced at confirm,
         * when one of the two was told its unit was already issued. A unit
         * named by any sale line that has not been voided is spoken for.
         *
         * Voiding the order — or reverting it and dropping the line — releases
         * the unit again, because the row that claimed it is gone or its sale
         * reads 'void'.
         */
        /*
         * What a given operator is currently holding — the boxes whose NEWEST
         * non-void sale is to them and that have not come back. This is what the
         * box-replacement dialog offers as "the old box", so a swap can name one
         * of ours by picking it rather than typing a serial.
         *
         * Newest-sale-wins matters: a unit sold to A, returned, and sold to B is
         * B's now, and must not appear under A. `status IN (issued, active)`
         * drops anything already back on the shelf.
         */
        if (($heldBy = (int)$request->query('held_by_operator')) > 0 && self::hasSaleTables()) {
            // A released line (the unit came back, migration 204) holds nothing.
            $active1 = Mptv::activeSaleLine('hli');
            $active2 = Mptv::activeSaleLine('hli2');
            $sql .= " AND m.status IN ('issued', 'active')
                      AND (EXISTS (
                          SELECT 1 FROM mptv_sale_items hli
                            JOIN mptv_sales hs ON hs.id = hli.sale_id AND hs.tenant_id = m.tenant_id
                           WHERE hli.unit_id = m.id AND hs.status <> 'void'{$active1}
                             AND hs.operator_id = ?
                             AND hs.id = (SELECT MAX(hs2.id)
                                            FROM mptv_sale_items hli2
                                            JOIN mptv_sales hs2 ON hs2.id = hli2.sale_id AND hs2.tenant_id = m.tenant_id
                                           WHERE hli2.unit_id = m.id AND hs2.status <> 'void'{$active2}))
                      OR (NOT EXISTS (
                              SELECT 1 FROM mptv_sale_items hli3
                                JOIN mptv_sales hs3 ON hs3.id = hli3.sale_id AND hs3.tenant_id = m.tenant_id
                               WHERE hli3.unit_id = m.id AND hs3.status <> 'void'" . Mptv::activeSaleLine('hli3') . ")
                          AND EXISTS (
                              SELECT 1 FROM mptv_box_replacements hr
                               WHERE hr.new_unit_id = m.id AND hr.tenant_id = m.tenant_id
                                 AND hr.mode = 'swap' AND hr.operator_id = ?
                                 AND hr.id = (SELECT MAX(hr2.id) FROM mptv_box_replacements hr2
                                               WHERE hr2.new_unit_id = m.id AND hr2.tenant_id = m.tenant_id))))";
            // The second branch: a box that reached them as a swap replacement
            // (no sale behind it) is theirs too, so it can be named when it fails.
            $params[] = $heldBy;
            $params[] = $heldBy;
        }
        if ($request->query('sellable') === '1' && self::hasSaleTables()) {
            // A released line — the unit came back and is ours again — claims
            // nothing, so a returned box can be sold again (migration 204).
            $sql .= " AND NOT EXISTS (
                          SELECT 1 FROM mptv_sale_items cli
                            JOIN mptv_sales cs ON cs.id = cli.sale_id AND cs.tenant_id = m.tenant_id
                           WHERE cli.unit_id = m.id AND cs.status <> 'void'" . Mptv::activeSaleLine('cli') . ")";
        }
        // v2 §6.10 — the Assets / Stocks / Spares tabs are this filter.
        if ($c = $request->query('inventory_class')) { $sql .= ' AND m.inventory_class = ?'; $params[] = (string)$c; }
        if ($t = $request->query('item_type'))       { $sql .= ' AND m.item_type = ?';       $params[] = (string)$t; }
        if (self::hasUnitColumns() && ($st = $request->query('item_subtype'))) {
            $sql .= ' AND m.item_subtype = ?';
            $params[] = (string)$st;
        }
        if ($q = $request->query('search')) {
            // MAC is what support asks for first on an ONT, so it is searchable
            // wherever the column exists. Guarded because a build can land
            // before migration 146 and an unknown column is a 500, not a blank.
            $macClause = self::hasUnitColumns() ? ' OR m.mac_address LIKE ? OR m.brand LIKE ?' : '';
            $sql .= ' AND (m.machine_id LIKE ? OR m.serial_no LIKE ? OR m.make LIKE ? OR m.model LIKE ? OR c.name LIKE ?' . $macClause . ')';
            $like = '%' . $q . '%';
            // Count the placeholders rather than a literal: the clause grows by
            // two when migration 146 is present, and a hardcoded 5 would bind
            // the wrong number and throw on every search.
            for ($i = 0, $n = substr_count($macClause, '?') + 5; $i < $n; $i++) $params[] = $like;
        }

        /*
         * Summary figures for list pages that place KPI cards above the table.
         *
         * Counting `ListQuery`'s current page made those cards change from 25 to
         * 3 merely by moving to the last page. This aggregate uses the exact same
         * WHERE clause as the list, but no LIMIT, so search/status/hub filters are
         * reflected while paging and sorting cannot alter the result.
         *
         * The latest movement decides whether an asset is with a technician. The
         * movement ledger is grouped once and joined to the filtered machines;
         * it is not re-scanned once per asset and historical movements cannot
         * inflate the maintenance count.
         */
        $summary = null;
        if ($request->query('include_summary') === '1') {
            $summary = Database::fetch(
                "SELECT COUNT(*) AS total,
                        COALESCE(SUM(CASE WHEN filtered.maintenance_required = 1 THEN 1 ELSE 0 END), 0) AS maintenance,
                        COALESCE(SUM(CASE WHEN current_move.direction = 'out' THEN 1 ELSE 0 END), 0) AS with_technicians
                   FROM (
                         SELECT DISTINCT m.id, m.tenant_id, m.maintenance_required " . $sql . "
                   ) filtered
                   LEFT JOIN (
                         SELECT mm.tenant_id, mm.machine_id, mm.direction
                           FROM machine_movements mm
                           JOIN (
                                 SELECT tenant_id, machine_id, MAX(id) AS last_id
                                   FROM machine_movements
                                  WHERE tenant_id = ?
                                  GROUP BY tenant_id, machine_id
                           ) latest ON latest.last_id = mm.id
                          WHERE mm.tenant_id = ?
                   ) current_move ON current_move.tenant_id = filtered.tenant_id
                                 AND current_move.machine_id = filtered.id",
                [...$params, $tenantId, $tenantId]
            );
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            $select,
            $sql,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        if ($summary !== null) {
            $pagination['summary'] = [
                'total'            => (int)($summary['total'] ?? 0),
                'maintenance'      => (int)($summary['maintenance'] ?? 0),
                'with_technicians' => (int)($summary['with_technicians'] ?? 0),
            ];
        }

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /**
     * req.md §6.1 + §6.4 — what the dashboard flashes:
     * machines expiring soon (or already expired), and maintenance that is overdue.
     */
    public function alerts(Request $request): void
    {
        $tenantId = Database::tenantId();
        $withinDays = max(1, min(365, (int)($request->query('within_days', 30))));

        $expiring = Database::fetchAll(
            "SELECT m.id, m.machine_id, m.make, m.serial_no, m.model, m.category,
                    m.expiry_date, m.status, c.name AS customer_name,
                    DATEDIFF(m.expiry_date, CURDATE()) AS days_to_expiry
               FROM machines m
               LEFT JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id
              WHERE m.tenant_id = ? AND m.status <> 'scrapped'
                AND m.expiry_date IS NOT NULL
                AND m.expiry_date <= DATE_ADD(CURDATE(), INTERVAL ? DAY)
              ORDER BY m.expiry_date ASC",
            [$tenantId, $withinDays]
        );

        // v2 §6.4 draws a line the old query did not: "maintenance is due today"
        // and "maintenance was missed" are different messages, and only the
        // second is a failure. Both come back in one list with `is_overdue` so
        // the dashboard can flash one and merely show the other, but the counts
        // are separated because a manager reading "3 overdue" needs it to mean
        // three that were actually missed.
        $maintenanceDue = Database::fetchAll(
            "SELECT m.id, m.machine_id, m.make, m.serial_no, m.model, m.category,
                    m.maintenance_frequency,
                    m.last_maintenance_date, m.next_maintenance_date, m.status,
                    c.name AS customer_name,
                    DATEDIFF(CURDATE(), m.next_maintenance_date) AS days_overdue,
                    CASE WHEN m.next_maintenance_date IS NOT NULL
                          AND m.next_maintenance_date < CURDATE() THEN 1 ELSE 0 END AS is_overdue
               FROM machines m
               LEFT JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id
              WHERE m.tenant_id = ? AND m.status <> 'scrapped'
                AND m.maintenance_required = 1
                AND (m.next_maintenance_date IS NULL OR m.next_maintenance_date <= CURDATE())
              ORDER BY m.next_maintenance_date IS NULL DESC, m.next_maintenance_date ASC",
            [$tenantId]
        );
        $overdueCount = count(array_filter($maintenanceDue, static fn(array $r): bool => (int)$r['is_overdue'] === 1));

        Response::success([
            'within_days'     => $withinDays,
            'expiring'        => $expiring,
            'maintenance_due' => $maintenanceDue,
            'expiring_count'        => count($expiring),
            'maintenance_due_count' => count($maintenanceDue),
            // §6.4 — of those, the ones actually missed rather than due today.
            'maintenance_overdue_count' => $overdueCount,
        ]);
    }

    /**
     * Old stock — boxes handed back to MP TV and held off the sellable shelf.
     *
     * A box an operator returns on a Box Adjustment, or a serviced box kept
     * aside rather than restocked, is used and may still be faulty, so it does
     * not go back on the shelf. It waits here, with where it came from, until it
     * is sent to service, refurbished onto the shelf or scrapped.
     */
    public function oldStock(Request $request): void
    {
        $tenantId = Database::tenantId();
        $rows = Database::fetchAll(
            "SELECT m.id, m.machine_id, m.serial_no, m.mac_address, m.inventory_class, m.updated_at, m.notes,
                    COALESCE(NULLIF(m.name, ''), NULLIF(m.item_type, ''), m.model) AS item_name
               FROM machines m
              WHERE m.tenant_id = ? AND m.status = 'returned'
              ORDER BY m.updated_at DESC, m.id DESC",
            [$tenantId]
        );
        if (!$rows) Response::success([]);

        $ids   = array_map(static fn (array $r): int => (int)$r['id'], $rows);
        $marks = implode(',', array_fill(0, count($ids), '?'));

        // Where each one came from: the newest box adjustment that took it back,
        // or the newest service case that set it aside — whichever is later.
        $from = [];
        try {
            foreach (Database::fetchAll(
                "SELECT r.old_unit_id AS unit_id, r.replaced_on, r.created_at, r.mode, r.operator_id,
                        o.name AS operator_name, COALESCE(NULLIF(o.code, ''), o.operator_code) AS operator_tccl
                   FROM mptv_box_replacements r
              LEFT JOIN operators o ON o.id = r.operator_id AND o.tenant_id = r.tenant_id
                  WHERE r.tenant_id = ? AND r.old_unit_id IN ($marks)
                  ORDER BY r.id ASC",
                array_merge([$tenantId], $ids)
            ) as $r) {
                $from[(int)$r['unit_id']] = [
                    'at'               => (string)$r['created_at'],
                    'returned_on'      => $r['replaced_on'],
                    'returned_by_type' => 'operator',
                    'returned_by_id'   => (int)$r['operator_id'],
                    'returned_by'      => $r['operator_name'] ?? null,
                    'returned_by_code' => $r['operator_tccl'] ?? null,
                    'source'           => 'box_adjustment',
                    'reference'        => (string)$r['mode'] === 'swap' ? 'Box adjustment · swapped' : 'Box adjustment · cash instead',
                    'case_id'          => null,
                ];
            }
        } catch (\Throwable $e) {
            error_log('[Asset] oldStock replacements failed: ' . $e->getMessage());
        }
        if (Mptv::hasServiceCases()) {
            foreach (Database::fetchAll(
                "SELECT sc.id, sc.unit_id, sc.case_code, sc.closed_on, sc.updated_at, sc.party_type,
                        sc.customer_id, sc.operator_id, c.name AS customer_name, o.name AS operator_name
                   FROM mptv_service_cases sc
              LEFT JOIN customers c ON c.id = sc.customer_id AND c.tenant_id = sc.tenant_id
              LEFT JOIN operators o ON o.id = sc.operator_id AND o.tenant_id = sc.tenant_id
                  WHERE sc.tenant_id = ? AND sc.outcome = 'old_stock' AND sc.unit_id IN ($marks)
                  ORDER BY sc.id ASC",
                array_merge([$tenantId], $ids)
            ) as $c) {
                $unitId = (int)$c['unit_id'];
                if (isset($from[$unitId]) && strcmp($from[$unitId]['at'], (string)$c['updated_at']) > 0) continue;
                $isCustomer = $c['party_type'] === 'customer';
                $from[$unitId] = [
                    'at'               => (string)$c['updated_at'],
                    'returned_on'      => $c['closed_on'],
                    'returned_by_type' => $c['party_type'],
                    'returned_by_id'   => $isCustomer ? (int)$c['customer_id'] : ($c['operator_id'] !== null ? (int)$c['operator_id'] : null),
                    'returned_by'      => $isCustomer ? ($c['customer_name'] ?? null) : ($c['operator_name'] ?? null),
                    'returned_by_code' => null,
                    'source'           => 'service',
                    'reference'        => 'After service · ' . $c['case_code'],
                    'case_id'          => (int)$c['id'],
                ];
            }
        }

        Response::success(array_map(static function (array $r) use ($from): array {
            $f = $from[(int)$r['id']] ?? null;
            return [
                'id'               => (int)$r['id'],
                'machine_id'       => (string)$r['machine_id'],
                'item_name'        => (string)($r['item_name'] ?? ''),
                'serial_no'        => $r['serial_no'],
                'mac_address'      => (string)($r['mac_address'] ?? ''),
                'inventory_class'  => (string)$r['inventory_class'],
                'returned_on'      => $f['returned_on'] ?? substr((string)$r['updated_at'], 0, 10),
                'returned_by_type' => $f['returned_by_type'] ?? null,
                'returned_by_id'   => $f['returned_by_id'] ?? null,
                'returned_by'      => $f['returned_by'] ?? null,
                'returned_by_code' => $f['returned_by_code'] ?? null,
                'source'           => $f['source'] ?? 'other',
                'reference'        => $f['reference'] ?? null,
                'case_id'          => $f['case_id'] ?? null,
                'notes'            => $r['notes'],
            ];
        }, $rows));
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE m.id = ? AND m.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Asset not found', 404);

        $data = $this->format($row);
        $data['sold_to']   = $this->saleForUnit($id, $tenantId);
        $data['movements'] = Database::fetchAll(
            'SELECT mm.*, e.name AS employee_name, t.ticket_number
               FROM machine_movements mm
               LEFT JOIN employees e ON e.id = mm.employee_id AND e.tenant_id = mm.tenant_id
               LEFT JOIN tickets   t ON t.id = mm.ticket_id   AND t.tenant_id = mm.tenant_id
              WHERE mm.machine_id = ? AND mm.tenant_id = ?
              ORDER BY mm.moved_at DESC LIMIT 50',
            [$id, $tenantId]
        );
        $data['tickets'] = Database::fetchAll(
            'SELECT id, ticket_number, title, status, priority, created_at
               FROM tickets WHERE machine_id = ? AND tenant_id = ?
              ORDER BY created_at DESC LIMIT 10',
            [$id, $tenantId]
        );
        // §6 — the whole movement of one unit on a single timeline: received,
        // sold, swapped back into stock, re-issued as a replacement, taken out
        // on a job. Technician out/in trips stay in `movements` (their own richer
        // ledger); the detail page merges the two.
        $data['history'] = $this->unitHistory($id, $tenantId, $row);

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $machineCode = trim((string)($body['machine_id'] ?? ''));
        $make        = trim((string)($body['make'] ?? ''));
        $serialNo    = trim((string)($body['serial_no'] ?? ''));
        $model       = trim((string)($body['model'] ?? ''));
        $name        = trim((string)($body['name'] ?? ''));
        $invClass    = (string)($body['inventory_class'] ?? 'stock');
        if (!in_array($invClass, Mptv::INVENTORY_CLASSES, true)) $invClass = 'stock';

        // Two ways in: a physical record being booked in now, or a catalogue
        // placeholder that is still awaiting receipt. Make, model and serial
        // are asset identity only; stock needs its item name and sale fields.
        $awaiting = !empty($body['awaiting_receipt']);

        if ($awaiting) {
            if ($invClass === 'asset' && $model === '' && $name === '') {
                Response::error('Give the asset a Model or a Name', 422);
            }
            if ($invClass === 'stock' && $name === '') Response::error('Item name is required', 422);
        } else {
            if ($invClass === 'asset') {
                if ($model === '')    Response::error('Model is required', 422);
                // req.md §6.7 — physical identity is compulsory for assets.
                if ($make === '')     Response::error('Make is required on asset inward entry', 422);
                if ($serialNo === '') Response::error('Serial No is required on asset inward entry', 422);
            } elseif ($invClass === 'stock' && $name === '') {
                Response::error('Item name is required', 422);
            }
        }

        if ($machineCode !== '' && Database::fetch('SELECT id FROM machines WHERE machine_id = ? AND tenant_id = ? LIMIT 1', [$machineCode, $tenantId])) {
            Response::error($invClass === 'stock'
                ? 'Stock with this Stock ID already exists'
                : 'An asset with this Asset ID already exists', 409);
        }
        if ($serialNo !== '' && Database::fetch('SELECT id FROM machines WHERE serial_no = ? AND tenant_id = ? LIMIT 1', [$serialNo, $tenantId])) {
            Response::error('An asset with this Serial No already exists', 409);
        }

        $customerId = $this->nonNegativeInteger($body['customer_id'] ?? 0, 'customer_id');
        if ($customerId > 0 && !Database::fetch('SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$customerId, $tenantId])) {
            Response::error('Customer not found', 404);
        }
        // 0 means "no hub chosen". Stored as NULL rather than 0 so the foreign
        // key holds and nobody has to know that 0 is a magic value.
        $hubId = $this->nonNegativeInteger($body['hub_id'] ?? 0, 'hub_id') ?: null;
        if ($hubId !== null) Mptv::requireHub($hubId, $tenantId);

        $status = in_array($body['status'] ?? '', Mptv::MACHINE_STATUSES, true)
            ? (string)$body['status']
            : ($awaiting ? 'on_order' : ($customerId > 0 ? 'active' : 'in_stock'));

        $maintenanceRequired = !empty($body['maintenance_required']) ? 1 : 0;
        $lastMaintenance     = $this->nullableDate($body['last_maintenance_date'] ?? null);

        // v2 §6.3 / §6.6 / §6.10 — anything unrecognised falls back to the
        // default rather than 422ing, so an older client that does not send
        // these keeps working exactly as before.
        $frequency = (string)($body['maintenance_frequency'] ?? 'monthly');
        if (!in_array($frequency, Mptv::MAINTENANCE_FREQUENCIES, true)) $frequency = 'monthly';
        [$latitude, $longitude] = $this->coordinates($body);
        $geofenceRadius = $this->geofenceRadius($body['geofence_radius_m'] ?? 100);

        $category = trim((string)($body['category'] ?? '')) ?: null;
        $fields = [
            'tenant_id'             => $tenantId,
            'make'                  => $make,
            // NULL, not '': an ordered-but-unreceived unit has no serial yet, and
            // the unique index tolerates any number of NULLs but not two ''s.
            // Stock is identified by its Stock ID and item details. The old
            // shared machine form forced a serial onto stock; new stock rows
            // deliberately leave that asset-only identity field unset.
            'serial_no'             => ($awaiting || $invClass === 'stock') ? null : $serialNo,
            'model'                 => $model,
            'category'              => $category,
            'customer_id'           => $customerId > 0 ? $customerId : null,
            'hub_id'                => $hubId,
            'location_name'         => trim((string)($body['location_name'] ?? '')),
            'address'               => trim((string)($body['address'] ?? '')),
            'latitude'              => $latitude,
            'longitude'             => $longitude,
            'geofence_radius_m'     => $geofenceRadius,
            'installed_date'        => $this->nullableDate($body['installed_date'] ?? null),
            'warranty_expiry'       => $this->warrantyExpiry($body, null),
            'expiry_date'           => $this->nullableDate($body['expiry_date'] ?? null),
            'maintenance_required'  => $maintenanceRequired,
            'maintenance_frequency' => $frequency,
            'inventory_class'       => $invClass,
            'item_type'             => trim((string)($body['item_type'] ?? '')),
            'last_maintenance_date' => $lastMaintenance,
            // CASCADE C11 — v2 §6.3: the interval now comes from the machine's
            // own frequency rather than being hardcoded to one month.
            'next_maintenance_date' => Mptv::nextMaintenanceDate((bool)$maintenanceRequired, $lastMaintenance, $frequency),
            'purchase_request_id'   => isset($body['purchase_request_id']) && (int)$body['purchase_request_id'] > 0
                                        ? (int)$body['purchase_request_id'] : null,
            'status'                => $status,
            'notes'                 => trim((string)($body['notes'] ?? '')),
            // A machine created on this page was entered by somebody standing
            // over it, so the operational inward is complete the moment it is
            // saved. Units bought through a purchase arrive with this empty and
            // stay on the "waiting to be inwarded" list until this form is
            // filled in for them.
        ]
          // Inwarded only for the real inward. An awaiting-receipt unit is booked
          // in later, at receiving, which is what stamps this column. The "on
          // date" is the day it was received, so a unit created here (received
          // now) gets today unless the caller sent one — the `+` union keeps this
          // value over the null unitFields() would otherwise supply.
          + (!$awaiting && self::hasInwardedColumn()
                ? ['inwarded_at' => date('Y-m-d H:i:s')]
                  + (self::hasUnitColumns()
                        ? ['on_date' => $this->nullableDate($body['on_date'] ?? null) ?? date('Y-m-d')]
                        : [])
                : [])
          + (self::hasWarrantyMonths() ? ['warranty_months' => $this->warrantyMonths($body['warranty_months'] ?? null)] : [])
          + $this->unitFields($body, true);

        // A typed code is kept; a blank one is allocated from the pool the unit
        // belongs to — AST- for an asset, STK- for stock — the same template the
        // purchase and goods-receipt flows use, so a unit's ID says what it is
        // and does not depend on how it entered.
        // The ITEM this unit is one of. Siblings share it, so the Items page can
        // name every row with one ITM number whatever kind it is, while the
        // per-unit AST/STK/VEH code goes on identifying the thing itself.
        // Blank on a server that has not run migration 183 — see nextItemCode.
        if ($invClass !== 'stock') {
            $itemCode = Mptv::assetItemCode($tenantId, (string)($fields['name'] ?? ''));
            if ($itemCode !== '') $fields['item_code'] = $itemCode;
        }

        if ($machineCode !== '') {
            $fields['machine_id'] = $machineCode;
            $id = Database::insert('machines', $fields);
        } else {
            [$id] = Mptv::insertWithCode(
                'machines', 'machine_id', Mptv::inventoryCodePrefix($invClass), $tenantId, $fields
            );
        }

        Response::success(
            $this->fetchOne($id, $tenantId),
            $invClass === 'stock' ? 'Stock created' : 'Asset created',
            201
        );
    }

    /**
     * Which of these serial numbers are already on a unit.
     *
     * A read-only pre-check for a spreadsheet of serials. Receiving and manual
     * stock both refuse a serial that is already in stock, but they stop at the
     * first one — fine for a typed serial, useless for a file of a hundred, which
     * would be fixed and re-uploaded one clash at a time. This names every clash
     * at upload, before anything is pressed. The save paths still check for
     * themselves; this is advice, not the guard.
     */
    public function checkSerials(Request $request): void
    {
        $raw = $request->body()['serials'] ?? null;
        if (!is_array($raw)) Response::error('Send the serial numbers to check', 422);
        if (count($raw) > 5000) Response::error('Check at most 5000 serial numbers at once', 422);

        // Keyed lower-case: machines.serial_no is compared case-insensitively
        // everywhere a clash is refused, so the check has to agree.
        $serials = [];
        foreach ($raw as $value) {
            if (is_array($value) || is_object($value)) continue;
            $serial = trim((string)$value);
            if ($serial !== '') $serials[strtolower($serial)] = true;
        }

        $tenantId = Database::tenantId();
        $taken = [];
        foreach (array_chunk(array_keys($serials), 500) as $chunk) {
            $marks = implode(',', array_fill(0, count($chunk), '?'));
            $rows = Database::fetchAll(
                "SELECT serial_no, machine_id FROM machines
                  WHERE tenant_id = ? AND LOWER(serial_no) IN ({$marks})",
                array_merge([$tenantId], $chunk)
            );
            foreach ($rows as $row) {
                $taken[] = ['serial_no' => (string)$row['serial_no'], 'machine_id' => (string)$row['machine_id']];
            }
        }

        Response::success(['taken' => $taken]);
    }

    /**
     * Add stock that arrived outside the purchase workflow.
     *
     * The item must already exist in the product catalogue. This endpoint adds
     * quantity to that item; it never creates a second item definition. For a
     * serial-tracked item each quantity becomes one STK unit, while measured
     * stock (cable, connectors) increments the product's quantity balance.
     *
     * The whole addition is one transaction so a duplicate serial or failed
     * code allocation cannot leave a partially added batch behind.
     */
    public function storeManualStock(Request $request): void
    {
        $body      = $request->body();
        $tenantId  = Database::tenantId();
        $productId = $this->nonNegativeInteger($body['product_id'] ?? 0, 'Stock item');
        $quantity  = $this->nonNegativeInteger($body['quantity'] ?? 0, 'Quantity');

        if ($productId === 0) Response::error('Choose a stock item', 422);
        if ($quantity < 1) Response::error('Quantity must be at least 1', 422);

        $product = Database::fetch(
            'SELECT * FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        if (!$product || empty($product['is_active'])) Response::error('Stock item not found', 404);

        $serialised = !empty($product['is_serialised']);

        /*
         * The ceiling depends on WHAT is being added.
         *
         * One cap of 500 was applied to everything, and it is only meaningful
         * for one of the two kinds. A serial-tracked item becomes a row — and a
         * serial number — per unit, so a batch is bounded by what a sheet of
         * serials can carry: 5,000, the same limit the serial-sheet upload and
         * the serial pre-check already use. Measured stock (cable in metres,
         * connectors) is a single counter going up, so a few hundred was never a
         * safety limit there, just a wall: a 1,000 m drum could not be added in
         * one go. It is capped only to catch a mistyped extra zero.
         */
        $cap = $serialised ? self::MANUAL_STOCK_MAX_SERIALISED : self::MANUAL_STOCK_MAX_MEASURED;
        if ($quantity > $cap) {
            Response::error(
                $serialised
                    ? 'A serial-tracked item takes up to ' . number_format($cap) . ' units at a time - add the rest as another batch'
                    : 'Quantity cannot be more than ' . number_format($cap) . ' in one addition',
                422
            );
        }
        if (!$serialised && (int)($product['stock_qty'] ?? 0) + $quantity > 2147483647) {
            Response::error('That would take the stock quantity past the supported maximum', 422);
        }
        $serials = [];
        if ($serialised) {
            $rawSerials = $body['serial_numbers'] ?? null;
            if (!is_array($rawSerials)) {
                Response::error('Enter one serial number for every unit', 422);
            }

            foreach ($rawSerials as $raw) {
                if (is_array($raw) || is_object($raw)) Response::error('Serial numbers must be text', 422);
                $serials[] = trim((string)$raw);
            }
            if (count($serials) !== $quantity || in_array('', $serials, true)) {
                Response::error("Enter exactly {$quantity} non-blank serial number(s)", 422);
            }

            $normalised = array_map(static fn(string $serial): string => mb_strtolower($serial), $serials);
            if (count(array_unique($normalised)) !== count($normalised)) {
                Response::error('Serial numbers cannot be repeated in the same batch', 422);
            }

            $marks = implode(',', array_fill(0, count($serials), '?'));
            $duplicate = Database::fetch(
                "SELECT serial_no FROM machines
                  WHERE tenant_id = ? AND LOWER(serial_no) IN ({$marks})
                  LIMIT 1",
                array_merge([$tenantId], $normalised)
            );
            if ($duplicate) {
                Response::error('Serial number already exists: ' . (string)$duplicate['serial_no'], 409);
            }
        }

        $notes = trim((string)($body['notes'] ?? ''));
        $createdIds = [];
        $createdCodes = [];

        Database::beginTransaction();
        try {
            if ($serialised) {
                $batch = [];
                foreach ($serials as $serial) {
                    $fields = [
                        'tenant_id'         => $tenantId,
                        'make'              => '',
                        'serial_no'         => $serial,
                        'model'             => '',
                        'category'          => trim((string)($product['category'] ?? '')) ?: null,
                        'customer_id'       => null,
                        'hub_id'            => null,
                        'location_name'     => '',
                        'inventory_class'   => 'stock',
                        // Legacy storage key used by sales and item-detail
                        // joins. The visible UI calls this the item, not type.
                        'item_type'         => (string)$product['name'],
                        'status'            => 'in_stock',
                        'notes'             => $notes,
                    ]
                      + (self::hasInwardedColumn() ? ['inwarded_at' => date('Y-m-d H:i:s')] : [])
                      + $this->unitFields([
                          'brand'        => '',
                          'item_subtype' => '',
                          'on_date'      => null,
                          'mac_address'  => '',
                          'name'         => (string)$product['name'],
                          'unit'         => (string)($product['unit'] ?? ''),
                          'unit_price'   => $product['unit_price'] ?? 0,
                          'hsn_code'     => (string)($product['hsn_code'] ?? ''),
                          'gst_rate'     => $product['gst_rate'] ?? null,
                          'buy_price'    => $product['buy_price'] ?? 0,
                          'buy_gst_rate' => $product['buy_gst_rate'] ?? null,
                      ], true)
                      + (self::hasItemCodeColumn() ? ['item_code' => (string)$product['sku']] : []);

                    $batch[] = $fields;
                }

                // One lookup for the whole batch, not one per unit — see
                // Mptv::insertManyWithCodes for why that matters at 5,000.
                foreach (Mptv::insertManyWithCodes(
                    'machines', 'machine_id', Mptv::inventoryCodePrefix('stock'), $tenantId, $batch
                ) as [$id, $code]) {
                    $createdIds[] = $id;
                    $createdCodes[] = $code;
                }
            } else {
                Database::execute(
                    'UPDATE products SET stock_qty = stock_qty + ? WHERE id = ? AND tenant_id = ?',
                    [$quantity, $productId, $tenantId]
                );
            }

            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success([
            'product_id'     => $productId,
            'quantity_added' => $quantity,
            'serialised'     => $serialised,
            'unit_ids'       => $createdIds,
            'unit_codes'     => $createdCodes,
        ], 'Stock added', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $machine = Database::fetch('SELECT * FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$machine) Response::error('Inventory record not found', 404);
        $recordLabel = ($machine['inventory_class'] ?? 'stock') === 'stock' ? 'stock' : 'asset';
        $catalogueUpdate = null;
        if ($recordLabel === 'stock' && array_key_exists('catalogue_item', $body)) {
            $catalogueUpdate = $this->validatedStockCatalogueUpdate($body['catalogue_item'], $tenantId);
        }

        $updates = [];
        foreach (['model', 'location_name', 'address', 'notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (isset($updates['model']) && $updates['model'] === '') Response::error('Model cannot be empty', 422);

        if (isset($body['make'])) {
            $make = trim((string)$body['make']);
            if ($make === '') Response::error('Make cannot be empty', 422);
            $updates['make'] = $make;
        }
        if (isset($body['serial_no'])) {
            $serial = trim((string)$body['serial_no']);
            if ($serial === '') Response::error('Serial No cannot be empty', 422);
            $dup = Database::fetch(
                'SELECT id FROM machines WHERE serial_no = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                [$serial, $tenantId, $id]
            );
            if ($dup) Response::error('An asset with this Serial No already exists', 409);
            $updates['serial_no'] = $serial;
        }
        if (array_key_exists('category', $body)) {
            $updates['category'] = trim((string)$body['category']) ?: null;
        }
        foreach (['installed_date', 'expiry_date'] as $d) {
            if (array_key_exists($d, $body)) $updates[$d] = $this->nullableDate($body[$d]);
        }
        // Warranty is two fields that have to move together: sending only the
        // period must recompute the date, and sending only the date must not
        // silently keep a period that no longer matches it.
        if (array_key_exists('warranty_expiry', $body) || array_key_exists('warranty_months', $body)) {
            $updates['warranty_expiry'] = $this->warrantyExpiry($body, $machine);
            if (self::hasWarrantyMonths() && array_key_exists('warranty_months', $body)) {
                $updates['warranty_months'] = $this->warrantyMonths($body['warranty_months']);
            }
        }
        if (array_key_exists('latitude', $body) || array_key_exists('longitude', $body)) {
            [$latitude, $longitude] = $this->coordinates($body, $machine);
            $updates['latitude'] = $latitude;
            $updates['longitude'] = $longitude;
        }
        if (isset($body['geofence_radius_m'])) {
            $updates['geofence_radius_m'] = $this->geofenceRadius($body['geofence_radius_m']);
        }

        if (isset($body['hub_id'])) {
            // Clearing the hub sends 0 or ""; both land as NULL, which is what
            // "unassigned" means to the foreign key.
            $hubId = $this->nonNegativeInteger($body['hub_id'], 'hub_id') ?: null;
            if ($hubId !== null) Mptv::requireHub($hubId, $tenantId);
            $updates['hub_id'] = $hubId;
        }
        if (array_key_exists('customer_id', $body)) {
            $customerId = $this->nonNegativeInteger($body['customer_id'], 'customer_id');
            if ($customerId > 0) {
                if (!Database::fetch('SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$customerId, $tenantId])) {
                    Response::error('Customer not found', 404);
                }
                $updates['customer_id'] = $customerId;
            } else {
                $updates['customer_id'] = null;
            }
        }
        if (isset($body['status'])) {
            if (!in_array($body['status'], Mptv::MACHINE_STATUSES, true)) {
                Response::error('Status must be one of: ' . implode(', ', Mptv::MACHINE_STATUSES), 422);
            }
            // DOMAIN R12 — status is a cache of the movement ledger. A machine
            // currently checked out must be returned via a movement, not edited.
            if ($machine['status'] === 'issued' && $body['status'] !== 'issued') {
                Response::error(
                    $recordLabel === 'stock'
                        ? 'Sold stock status is controlled by its sale.'
                        : 'This asset is currently checked out. Record an "in" movement to bring it back before changing its status.',
                    409
                );
            }
            // A unit on an open service case moves through that case — every
            // turn there checks its serial, and a hand-edited status would skip
            // the check and leave the case describing a box that has left.
            if ($body['status'] !== $machine['status'] && Mptv::hasServiceCases()) {
                $open = Database::fetch(
                    "SELECT case_code FROM mptv_service_cases WHERE unit_id = ? AND tenant_id = ? AND status <> 'closed' LIMIT 1",
                    [$id, $tenantId]
                );
                if ($open) {
                    Response::error('This unit is on service case ' . $open['case_code'] . ' — move it through Returns & Service', 409);
                }
            }
            $updates['status'] = $body['status'];
        }

        // v2 §6.10 / §6.6 — the two classification axes, validated the same way
        // store() does so an unknown value falls back rather than 422ing.
        if (array_key_exists('inventory_class', $body)) {
            $c = (string)$body['inventory_class'];
            $updates['inventory_class'] = in_array($c, Mptv::INVENTORY_CLASSES, true) ? $c : 'stock';
        }
        $updates += $this->unitFields($body, false);
        if (array_key_exists('item_type', $body)) {
            $updates['item_type'] = trim((string)$body['item_type']);
        }

        // CASCADE C11 — recompute the due date whenever any of its three inputs
        // changes. v2 §6.3 added the frequency as a third input: changing it
        // alone has to move the date, or the machine keeps a due date computed
        // under a rule that no longer applies.
        $maintenanceTouched = array_key_exists('maintenance_required', $body)
                           || array_key_exists('last_maintenance_date', $body)
                           || array_key_exists('maintenance_frequency', $body);
        if ($maintenanceTouched) {
            $required = array_key_exists('maintenance_required', $body)
                ? (!empty($body['maintenance_required']) ? 1 : 0)
                : (int)$machine['maintenance_required'];
            $last = array_key_exists('last_maintenance_date', $body)
                ? $this->nullableDate($body['last_maintenance_date'])
                : $machine['last_maintenance_date'];
            $freq = array_key_exists('maintenance_frequency', $body)
                ? (string)$body['maintenance_frequency']
                : (string)($machine['maintenance_frequency'] ?? 'monthly');
            if (!in_array($freq, Mptv::MAINTENANCE_FREQUENCIES, true)) $freq = 'monthly';

            $updates['maintenance_required']  = $required;
            $updates['maintenance_frequency'] = $freq;
            $updates['last_maintenance_date'] = $last;
            $updates['next_maintenance_date'] = Mptv::nextMaintenanceDate((bool)$required, $last, $freq);
        }

        // §4 — Purchase creates the unit, this page places it. Whichever of the
        // operational fields gets filled in first is the moment it stops
        // waiting, so the list of units still to be inwarded empties as people
        // work through it rather than needing a separate "done" press.
        if (!empty($updates) && self::hasInwardedColumn() && ($machine['inwarded_at'] ?? null) === null) {
            $updates['inwarded_at'] = date('Y-m-d H:i:s');
            // The "on date" is no longer typed by hand — it is the day the unit
            // was received into inventory. A purchase created the row and this
            // receipt is the moment it physically arrived, so fill it now unless
            // the unit already carries one or this same save sets it.
            if (self::hasUnitColumns()
                && !array_key_exists('on_date', $updates)
                && ($machine['on_date'] ?? null) === null) {
                $updates['on_date'] = date('Y-m-d');
            }
            // A unit that was still on order has physically turned up if
            // somebody is standing here recording where it went.
            if (($machine['status'] ?? '') === 'on_order' && !isset($updates['status'])) {
                $updates['status'] = ((int)($updates['customer_id'] ?? $machine['customer_id'] ?? 0)) > 0
                    ? 'active' : 'in_stock';
            }
        }

        // The full Asset edit popup still exposes expiry and last maintenance
        // for corrections. If either date genuinely changes, preserve that
        // marking in the same ledger as the focused Record maintenance action.
        // Sending unchanged form values must not manufacture audit rows.
        $maintenanceHistory = null;
        if ($recordLabel === 'asset' && self::hasMaintenanceHistoryTable()) {
            $maintenanceRecorded = array_key_exists('last_maintenance_date', $updates)
                && $updates['last_maintenance_date'] !== null
                && (string)$updates['last_maintenance_date'] !== (string)($machine['last_maintenance_date'] ?? '');
            $expiryRecorded = array_key_exists('expiry_date', $updates)
                && (string)($updates['expiry_date'] ?? '') !== (string)($machine['expiry_date'] ?? '');
            if ($maintenanceRecorded || $expiryRecorded) {
                $maintenanceHistory = [
                    'tenant_id'             => $tenantId,
                    'machine_id'            => $id,
                    'maintenance_recorded'  => $maintenanceRecorded ? 1 : 0,
                    'expiry_recorded'       => $expiryRecorded ? 1 : 0,
                    'maintenance_date'      => $maintenanceRecorded ? $updates['last_maintenance_date'] : null,
                    'expiry_date'           => $expiryRecorded ? ($updates['expiry_date'] ?? null) : null,
                    'next_maintenance_date' => $updates['next_maintenance_date'] ?? ($machine['next_maintenance_date'] ?? null),
                    'maintenance_frequency' => (string)($updates['maintenance_frequency'] ?? $machine['maintenance_frequency'] ?? 'monthly'),
                    'notes'                 => null,
                    'created_by'            => (int)($request->user['user_id'] ?? 0) ?: null,
                ];
            }
        }

        if ($catalogueUpdate !== null) {
            // Shared item fields and this unit's status/serial are one save. A
            // duplicate serial or a failed item update cannot leave half of the
            // form saved and half of it old.
            Database::beginTransaction();
            try {
                Database::update(
                    'products',
                    $catalogueUpdate['product_fields'],
                    ['id' => $catalogueUpdate['product_id'], 'tenant_id' => $tenantId]
                );

                // Machines retain cached copies for reports and old databases,
                // but products is authoritative. Refresh every sibling already
                // linked by SKU, plus legacy blank-link rows matching the old
                // item name. The current id is included so choosing the correct
                // Item repairs a previously unlinked unit immediately.
                $cache = $catalogueUpdate['machine_fields'];
                $sets = [];
                $params = [];
                foreach ($cache as $column => $value) {
                    $sets[] = '`' . $column . '` = ?';
                    $params[] = $value;
                }

                $where = 'tenant_id = ? AND inventory_class = ? AND (id = ?';
                $params[] = $tenantId;
                $params[] = 'stock';
                $params[] = $id;
                if (self::hasItemCodeColumn()) {
                    $where .= ' OR item_code = ? OR ((item_code IS NULL OR item_code = ?)'
                            . ' AND (LOWER(TRIM(name)) = ? OR LOWER(TRIM(item_type)) = ?))';
                    $params[] = $catalogueUpdate['sku'];
                    $params[] = '';
                    $params[] = $catalogueUpdate['old_name_key'];
                    $params[] = $catalogueUpdate['old_name_key'];
                } else {
                    $where .= ' OR LOWER(TRIM(name)) = ? OR LOWER(TRIM(item_type)) = ?';
                    $params[] = $catalogueUpdate['old_name_key'];
                    $params[] = $catalogueUpdate['old_name_key'];
                }
                $where .= ')';
                Database::execute(
                    'UPDATE machines SET ' . implode(', ', $sets) . ' WHERE ' . $where,
                    $params
                );

                if (!empty($updates)) {
                    Database::update('machines', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
                }
                Database::commit();
            } catch (\Throwable $e) {
                Database::rollBack();
                throw $e;
            }
        } elseif ($maintenanceHistory !== null) {
            Database::beginTransaction();
            try {
                if (!empty($updates)) {
                    Database::update('machines', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
                }
                Database::insert('mptv_machine_maintenance', $maintenanceHistory);
                Database::commit();
            } catch (\Throwable $e) {
                Database::rollBack();
                throw $e;
            }
        } elseif (!empty($updates)) {
            Database::update('machines', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        // Old stock refurbished onto the shelf, or a unit that came back being
        // scrapped: it is ours again, so the sale that sold it stops claiming it
        // and it can be sold again without voiding that sale.
        if (isset($updates['status'])
            && in_array($updates['status'], ['in_stock', 'scrapped'], true)
            && in_array($machine['status'], ['returned', 'under_repair'], true)) {
            Mptv::releaseUnitFromSales($id, $tenantId);
        }

        Response::success(
            $this->fetchOne($id, $tenantId),
            $recordLabel === 'stock' ? 'Stock updated' : 'Asset updated'
        );
    }

    /**
     * Validate the catalogue half of a serialised stock-unit edit.
     *
     * The Items page and the specific-unit editor expose the same fields, but
     * they must still write one products row. Status and serial stay outside
     * this object because they belong only to the physical machine row.
     *
     * @return array{product_id:int,sku:string,old_name_key:string,product_fields:array<string,mixed>,machine_fields:array<string,mixed>}
     */
    private function validatedStockCatalogueUpdate(mixed $raw, int $tenantId): array
    {
        if (!is_array($raw)) Response::error('Stock Item details are not valid', 422);

        $productId = $this->nonNegativeInteger($raw['product_id'] ?? 0, 'Item');
        if ($productId === 0) Response::error('Choose the Item this stock unit belongs to', 422);
        $product = Database::fetch(
            'SELECT * FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        if (!$product) Response::error('Stock Item not found', 404);

        $name = trim((string)($raw['name'] ?? ''));
        if ($name === '') Response::error('Item name is required', 422);

        $priceRaw = $raw['unit_price'] ?? null;
        if (!is_numeric($priceRaw)) Response::error('Selling price must be numeric', 422);
        $price = (float)$priceRaw;
        if (!is_finite($price) || $price <= 0 || $price > 99_999_999.99) {
            Response::error('Selling price must be positive and within the supported limit', 422);
        }

        $buyRaw = $raw['buy_price'] ?? 0;
        if ($buyRaw === '' || $buyRaw === null) $buyRaw = 0;
        if (!is_numeric($buyRaw)) Response::error('Buying price must be numeric', 422);
        $buyPrice = (float)$buyRaw;
        if (!is_finite($buyPrice) || $buyPrice < 0 || $buyPrice > 99_999_999.99) {
            Response::error('Buying price must be non-negative and within the supported limit', 422);
        }

        $gst = $this->nullableRate($raw['gst_rate'] ?? null, 'Selling GST rate');
        $buyGst = $this->nullableRate($raw['buy_gst_rate'] ?? null, 'Buying GST rate');
        $hsn = strtoupper(trim((string)($raw['hsn_code'] ?? '')));
        if ($hsn !== '' && !preg_match('/^[0-9]{4,8}$/', $hsn)) {
            Response::error('An HSN code is 4 to 8 digits', 422);
        }

        $productFields = [
            'name'          => $name,
            'description'   => trim((string)($raw['description'] ?? '')),
            'unit'          => trim((string)($raw['unit'] ?? '')),
            'unit_price'    => round($price, 2),
            'is_serialised' => 1,
        ];
        $machineFields = [
            'name'       => $name,
            'item_type'  => $name,
            'unit'       => $productFields['unit'],
            'unit_price' => $productFields['unit_price'],
        ];

        if (self::hasTaxColumns()) {
            $productFields['hsn_code'] = $hsn;
            $productFields['gst_rate'] = $gst;
            $machineFields['hsn_code'] = $hsn;
            $machineFields['gst_rate'] = $gst;
        }
        if (self::hasBuyColumns()) {
            $productFields['buy_price'] = round($buyPrice, 2);
            $productFields['buy_gst_rate'] = $buyGst;
            $machineFields['buy_price'] = round($buyPrice, 2);
            $machineFields['buy_gst_rate'] = $buyGst;
        }
        if (self::hasItemCodeColumn()) {
            $machineFields['item_code'] = (string)$product['sku'];
        }

        return [
            'product_id'     => $productId,
            'sku'            => (string)$product['sku'],
            'old_name_key'   => mb_strtolower(trim((string)$product['name'])),
            'product_fields' => $productFields,
            'machine_fields' => $machineFields,
        ];
    }

    private function nullableRate(mixed $raw, string $label): ?float
    {
        if ($raw === null || $raw === '') return null;
        if (!is_numeric($raw)) Response::error($label . ' must be a number', 422);
        $rate = (float)$raw;
        if (!is_finite($rate) || $rate < 0 || $rate > 100) {
            Response::error($label . ' must be between 0 and 100', 422);
        }
        return round($rate, 2);
    }

    /** Every maintenance/expiry marking for one asset, newest first. */
    public function maintenanceHistory(Request $request): void
    {
        $id       = $this->nonNegativeInteger($request->param('id'), 'Asset ID');
        $tenantId = Database::tenantId();
        if ($id === 0) Response::error('Asset ID must be greater than zero', 422);

        $machine = Database::fetch(
            'SELECT id, inventory_class FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$machine || ($machine['inventory_class'] ?? '') !== 'asset') {
            Response::error('Asset not found', 404);
        }

        // A code deploy can briefly precede its migration. Keep the asset page
        // readable in that window; the write endpoint below still refuses to
        // pretend it recorded history when it could not.
        if (!self::hasMaintenanceHistoryTable()) {
            Response::success([]);
        }

        $rows = Database::fetchAll(
            'SELECT * FROM mptv_machine_maintenance
              WHERE machine_id = ? AND tenant_id = ?
              ORDER BY created_at DESC, id DESC',
            [$id, $tenantId]
        );
        Response::success(array_map([$this, 'formatMaintenanceHistory'], $rows));
    }

    /**
     * Record a maintenance/expiry action and move the current schedule in one
     * transaction. The history and the due-date alert therefore cannot disagree.
     */
    public function recordMaintenance(Request $request): void
    {
        $id       = $this->nonNegativeInteger($request->param('id'), 'Asset ID');
        $tenantId = Database::tenantId();
        $body     = $request->body();
        if ($id === 0) Response::error('Asset ID must be greater than zero', 422);

        $machine = Database::fetch('SELECT * FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$machine || ($machine['inventory_class'] ?? '') !== 'asset') {
            Response::error('Asset not found', 404);
        }
        if (!self::hasMaintenanceHistoryTable()) {
            Response::error('Asset maintenance history migration 188 has not been applied', 503);
        }

        $maintenanceSupplied = array_key_exists('maintenance_date', $body);
        $expirySupplied      = array_key_exists('expiry_date', $body);
        if (!$maintenanceSupplied && !$expirySupplied) {
            Response::error('Enter a maintenance date, an expiry date, or both', 422);
        }

        $maintenanceDate = $maintenanceSupplied ? $this->nullableDate($body['maintenance_date']) : null;
        $expiryDate      = $expirySupplied ? $this->nullableDate($body['expiry_date']) : null;
        $maintenanceRecorded = $maintenanceDate !== null;
        if ($maintenanceSupplied && !$maintenanceRecorded && !$expirySupplied) {
            Response::error('Maintenance date is required when recording maintenance', 422);
        }
        if ($maintenanceDate !== null && $maintenanceDate > date('Y-m-d')) {
            Response::error('Maintenance date cannot be in the future', 422);
        }

        $frequency = array_key_exists('maintenance_frequency', $body)
            ? trim((string)$body['maintenance_frequency'])
            : (string)($machine['maintenance_frequency'] ?? 'monthly');
        if (!in_array($frequency, Mptv::MAINTENANCE_FREQUENCIES, true)) {
            Response::error('Maintenance frequency must be monthly, quarterly, half yearly or yearly', 422);
        }

        $lastMaintenance = $maintenanceRecorded
            ? $maintenanceDate
            : ($machine['last_maintenance_date'] ?? null);
        $maintenanceRequired = $maintenanceRecorded
            ? true
            : !empty($machine['maintenance_required']);
        $nextMaintenance = Mptv::nextMaintenanceDate($maintenanceRequired, $lastMaintenance, $frequency);

        $updates = [];
        if ($expirySupplied) $updates['expiry_date'] = $expiryDate;
        if ($maintenanceRecorded) {
            $updates['maintenance_required']  = 1;
            $updates['maintenance_frequency'] = $frequency;
            $updates['last_maintenance_date'] = $maintenanceDate;
            $updates['next_maintenance_date'] = $nextMaintenance;
        }

        Database::beginTransaction();
        try {
            $historyId = Database::insert('mptv_machine_maintenance', [
                'tenant_id'             => $tenantId,
                'machine_id'            => $id,
                'maintenance_recorded'  => $maintenanceRecorded ? 1 : 0,
                'expiry_recorded'       => $expirySupplied ? 1 : 0,
                'maintenance_date'      => $maintenanceDate,
                'expiry_date'           => $expiryDate,
                'next_maintenance_date' => $nextMaintenance,
                'maintenance_frequency' => $frequency,
                'notes'                 => trim((string)($body['notes'] ?? '')) ?: null,
                'created_by'            => (int)($request->user['user_id'] ?? 0) ?: null,
            ]);
            if (!empty($updates)) {
                Database::update('machines', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
            }
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[Asset] maintenance history store failed: ' . $e->getMessage());
            Response::error('Failed to record asset maintenance', 500);
        }

        $row = Database::fetch(
            'SELECT * FROM mptv_machine_maintenance WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$historyId, $tenantId]
        );
        Response::success($row ? $this->formatMaintenanceHistory($row) : [], 'Asset maintenance recorded', 201);
    }

    private function formatMaintenanceHistory(array $row): array
    {
        return [
            'id'                    => (int)$row['id'],
            'machine_id'            => (int)$row['machine_id'],
            'maintenance_recorded'  => (bool)$row['maintenance_recorded'],
            'expiry_recorded'       => (bool)$row['expiry_recorded'],
            'maintenance_date'      => $row['maintenance_date'],
            'expiry_date'           => $row['expiry_date'],
            'next_maintenance_date' => $row['next_maintenance_date'],
            'maintenance_frequency' => (string)$row['maintenance_frequency'],
            'notes'                 => $row['notes'],
            'created_by'            => $row['created_by'] !== null ? (int)$row['created_by'] : null,
            'created_at'            => $row['created_at'],
        ];
    }

    /** Place an available asset at a hub without exposing the full edit form. */
    public function assignHub(Request $request): void
    {
        $id       = $this->nonNegativeInteger($request->param('id'), 'Asset ID');
        $tenantId = Database::tenantId();
        $body     = $request->body();
        $hubId    = $this->nonNegativeInteger($body['hub_id'] ?? null, 'Hub ID');

        if ($id === 0) Response::error('Asset ID must be greater than zero', 422);
        if ($hubId === 0) Response::error('Pick a hub', 422);

        $machine = Database::fetch(
            'SELECT id, inventory_class, status, hub_id FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$machine || ($machine['inventory_class'] ?? '') !== 'asset') {
            Response::error('Asset not found', 404);
        }
        if (($machine['status'] ?? '') === 'scrapped') {
            Response::error('A scrapped asset cannot be assigned to a hub', 409);
        }

        $lastMovement = Database::fetch(
            'SELECT direction FROM machine_movements WHERE machine_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 1',
            [$id, $tenantId]
        );
        if (($lastMovement['direction'] ?? '') === 'out') {
            Response::error('Log this asset back in before assigning it to a hub', 409);
        }
        // The Hub detail's Add action is not a hidden reassignment action. The
        // picker only offers unassigned assets, and this server-side check
        // closes the race where another user assigns the same unit after the
        // picker has loaded but before Save is pressed. The Assets page can
        // still perform an explicit reassignment by omitting this flag.
        if (!empty($body['only_if_unassigned']) && !empty($machine['hub_id'])) {
            Response::error('This asset is already assigned to another hub', 409);
        }
        if (!empty($body['only_if_unassigned']) && ($machine['status'] ?? '') !== 'in_stock') {
            Response::error('Only an in-stock asset can be added from this hub page', 409);
        }

        Mptv::requireHub($hubId, $tenantId);
        if (!empty($body['only_if_unassigned'])) {
            $changed = Database::execute(
                "UPDATE machines SET hub_id = ?
                   WHERE id = ? AND tenant_id = ? AND hub_id IS NULL AND status = 'in_stock'",
                [$hubId, $id, $tenantId]
            );
            if ($changed !== 1) {
                Response::error('This asset was assigned to another hub while the list was open', 409);
            }
        } else {
            Database::update('machines', ['hub_id' => $hubId], ['id' => $id, 'tenant_id' => $tenantId]);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Asset assigned to hub');
    }

    /** Hard delete is only for a mistaken, never-used row. Inactivation is status=scrapped. */
    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        try {
            InventoryDeletionGuard::assertMachineUnused($id, $tenantId);
            Database::execute('DELETE FROM machines WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        } catch (AppException $e) {
            Response::error($e->getMessage(), $e->getCode());
        } catch (Throwable $e) {
            error_log('[Machine delete] ' . $e->getMessage());
            Response::error('This inventory unit is linked to other data. Make it inactive instead.', 409);
        }

        Response::success(null, 'Unused inventory unit permanently deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /** req.md §6.3 — maintenance is monthly-once. Null when not required. */
    // nextMaintenanceDate() moved to Mptv so the interval is applied the same
    // way wherever a due date is recomputed — v2 §6.3 made it configurable.

    /**
     * The sale this unit went out on, or null while it is still ours.
     *
     * A sale names EITHER an operator OR a customer (migration 174), so the
     * buyer is whichever of the two is set — reported as one `party` rather
     * than two half-filled fields the page would have to choose between.
     *
     * Void sales do not count: a voided sale is one that did not happen, and a
     * unit whose only sale was voided is back on the shelf. The newest
     * surviving sale wins, because a unit can come back and be sold again, and
     * the current holder is the one the last sale sent it to. This mirrors the
     * join AdminCustomerController::soldToCustomer already reads the other way
     * round, so both ends of the same relationship agree.
     *
     * Swallowed like its neighbours: on a server where the sales tables have
     * not been migrated in, an asset page should still open.
     */
    private function saleForUnit(int $unitId, int $tenantId): ?array
    {
        try {
            $row = Database::fetch(
                "SELECT s.id AS sale_id, s.sale_code, s.sold_on, s.payment_mode,
                        s.customer_id, s.operator_id,
                        c.name AS customer_name, o.name AS operator_name
                   FROM mptv_sale_items li
                   JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = ?
              LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
              LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id
                  WHERE li.unit_id = ? AND s.status <> 'void'" . Mptv::activeSaleLine('li') . "
                  ORDER BY s.id DESC
                  LIMIT 1",
                [$tenantId, $unitId]
            );
            if (!$row) return null;

            $isCustomer = !empty($row['customer_id']);
            return [
                'sale_id'      => (int)$row['sale_id'],
                'sale_code'    => (string)$row['sale_code'],
                'sold_on'      => $row['sold_on'],
                'payment_mode' => (string)$row['payment_mode'],
                'party_type'   => $isCustomer ? 'customer' : 'operator',
                'party_id'     => (int)($isCustomer ? $row['customer_id'] : $row['operator_id']),
                'party_name'   => (string)($isCustomer ? ($row['customer_name'] ?? '') : ($row['operator_name'] ?? '')),
            ];
        } catch (\Throwable $e) {
            error_log('[Asset] saleForUnit failed: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * One unit's life on a single timeline, derived from the tables that already
     * own each event — nothing is written here.
     *
     *   received            it came into inventory
     *   sold                every non-void sale (a box can be sold, come back on
     *                       a replacement, and be sold again)
     *   issued_replacement  it went out as a replacement box
     *   returned            an operator's box swapped back onto the shelf
     *   returned_repair     taken back against cash-in-lieu (under repair)
     *   consumed            taken out of stock on a job (approved material)
     *
     * Every source is guarded on its own: a database missing the sale, box-
     * replacement or material tables still returns the events it can build,
     * rather than 500ing the whole detail page.
     */
    private function unitHistory(int $id, int $tenantId, array $row): array
    {
        $events = [];

        // 1 ─ received into inventory.
        $receivedAt = $row['inwarded_at'] ?? $row['created_at'] ?? null;
        if ($receivedAt) {
            $events[] = ['at' => (string)$receivedAt, 'kind' => 'received',
                         'sort_at' => (string)$receivedAt,
                         'title' => 'Received into inventory', 'detail' => null];
        }

        // 2 ─ every non-void sale of this unit, oldest first.
        if (self::hasSaleTables()) {
            try {
                foreach (Database::fetchAll(
                    "SELECT s.sale_code, s.sold_on, s.created_at, s.customer_id, s.operator_id,
                            c.name AS customer_name, o.name AS operator_name
                       FROM mptv_sale_items li
                       JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = ?
                  LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
                  LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id
                      WHERE li.unit_id = ? AND s.status <> 'void'
                      ORDER BY s.id ASC",
                    [$tenantId, $id]
                ) as $s) {
                    $isCustomer = !empty($s['customer_id']);
                    $who = $isCustomer ? ($s['customer_name'] ?? 'a customer') : ($s['operator_name'] ?? 'an operator');
                    $events[] = [
                        'at'     => (string)($s['sold_on'] ?? $s['created_at']),
                        // `sold_on` is a DATE. Keep it as the displayed business
                        // date, but use created_at to place two operations from
                        // the same day in the order they actually happened.
                        'sort_at' => (string)($s['created_at'] ?? $s['sold_on']),
                        'kind'   => 'sold',
                        'title'  => 'Sold to ' . $who,
                        'detail' => trim((string)$s['sale_code']) . ' · ' . ($isCustomer ? 'customer' : 'operator'),
                    ];
                }
            } catch (\Throwable $e) {
                error_log('[Asset] unitHistory sales failed: ' . $e->getMessage());
            }
        }

        // 3 ─ box replacements this unit was part of, either side of the swap.
        try {
            foreach (Database::fetchAll(
                "SELECT r.old_unit_id, r.new_unit_id, r.replaced_on, r.created_at, r.mode,
                        o.name AS operator_name
                   FROM mptv_box_replacements r
              LEFT JOIN operators o ON o.id = r.operator_id AND o.tenant_id = r.tenant_id
                  WHERE r.tenant_id = ? AND (r.old_unit_id = ? OR r.new_unit_id = ?)
                  ORDER BY r.id ASC",
                [$tenantId, $id, $id]
            ) as $r) {
                $who = $r['operator_name'] ?? 'the operator';
                $at  = (string)($r['replaced_on'] ?? $r['created_at']);
                $sortAt = (string)($r['created_at'] ?? $r['replaced_on']);
                if ((int)$r['new_unit_id'] === $id) {
                    $events[] = ['at' => $at, 'sort_at' => $sortAt, 'kind' => 'issued_replacement',
                                 'title' => 'Issued as a replacement to ' . $who, 'detail' => null];
                }
                if ((int)$r['old_unit_id'] === $id) {
                    $isSwap = (string)$r['mode'] === 'swap';
                    $events[] = [
                        'at'    => $at,
                        'sort_at' => $sortAt,
                        'kind'  => $isSwap ? 'returned' : 'returned_repair',
                        'title' => $isSwap
                            ? 'Returned to Old stock — swapped out from ' . $who
                            : 'Returned to Old stock — taken back from ' . $who . ' against cash',
                        'detail' => null,
                    ];
                }
            }
        } catch (\Throwable $e) {
            error_log('[Asset] unitHistory replacements failed: ' . $e->getMessage());
        }

        // 3b ─ Returns & Service: every turn of every case, with its serial check.
        if (Mptv::hasServiceCases()) {
            try {
                foreach (Database::fetchAll(
                    "SELECT e.step, e.event_date, e.created_at, e.expected_serial, e.serial_no, e.serial_matched,
                            e.service_centre, e.result, sc.case_code, sc.party_type,
                            c.name AS customer_name, o.name AS operator_name
                       FROM mptv_service_case_events e
                       JOIN mptv_service_cases sc ON sc.id = e.case_id AND sc.tenant_id = e.tenant_id
                  LEFT JOIN customers c ON c.id = sc.customer_id AND c.tenant_id = sc.tenant_id
                  LEFT JOIN operators o ON o.id = sc.operator_id AND o.tenant_id = sc.tenant_id
                      WHERE e.tenant_id = ? AND e.unit_id = ?
                      ORDER BY e.id ASC",
                    [$tenantId, $id]
                ) as $e) {
                    $who = $e['party_type'] === 'customer'
                        ? ($e['customer_name'] ?? 'the customer')
                        : ($e['operator_name'] ?? 'the operator');
                    $title = match ((string)$e['step']) {
                        'received'    => $e['party_type'] ? 'Returned by ' . $who . ' with a problem' : 'Taken from Old stock for service',
                        'sent'        => 'Sent to service — ' . ($e['service_centre'] ?: 'service centre'),
                        'back'        => 'Back from service — ' . str_replace('_', ' ', (string)($e['result'] ?? 'repaired')),
                        'replacement' => 'Given to ' . $who . ' as a replacement',
                        'delivered'   => 'Handed back to ' . $who . ' after service',
                        'restocked'   => 'Back in sellable stock after service',
                        'old_stock'   => 'Moved to Old stock after service',
                        'scrapped'    => 'Scrapped after service',
                        default       => ucfirst(str_replace('_', ' ', (string)$e['step'])),
                    };
                    $check = $e['serial_matched'] === null ? null
                        : ((int)$e['serial_matched'] === 1
                            ? 'Serial checked: same (' . $e['serial_no'] . ')'
                            : 'Serial differed: expected ' . ($e['expected_serial'] ?? '?') . ', noted ' . $e['serial_no']);
                    $events[] = [
                        'at'      => (string)$e['event_date'],
                        'sort_at' => (string)$e['created_at'],
                        'kind'    => 'service_' . $e['step'],
                        'title'   => $title,
                        'detail'  => trim($e['case_code'] . ($check ? ' · ' . $check : '')),
                    ];
                }
            } catch (\Throwable $e) {
                error_log('[Asset] unitHistory service failed: ' . $e->getMessage());
            }
        }

        // 4 ─ taken out of stock on a job (approved asset material, migration 175).
        try {
            foreach (Database::fetchAll(
                "SELECT tm.approved_at, tm.recorded_at, t.ticket_number
                   FROM ticket_materials tm
                   JOIN tickets t ON t.id = tm.ticket_id AND t.tenant_id = tm.tenant_id
                  WHERE tm.tenant_id = ? AND tm.status = 'approved'
                    AND tm.consumed_machine_ids IS NOT NULL
                    AND JSON_CONTAINS(tm.consumed_machine_ids, ?)
                  ORDER BY tm.id ASC",
                [$tenantId, (string)$id]
            ) as $tm) {
                $events[] = [
                    'at'     => (string)($tm['approved_at'] ?? $tm['recorded_at']),
                    'sort_at' => (string)($tm['approved_at'] ?? $tm['recorded_at']),
                    'kind'   => 'consumed',
                    'title'  => 'Removed from stock on a job',
                    'detail' => $tm['ticket_number'] ? ('Ticket ' . $tm['ticket_number']) : null,
                ];
            }
        } catch (\Throwable $e) {
            error_log('[Asset] unitHistory consumption failed: ' . $e->getMessage());
        }

        // Newest first, matching the movement ledger's own order.
        usort($events, static fn (array $a, array $b): int => strcmp(
            (string)($b['sort_at'] ?? $b['at']),
            (string)($a['sort_at'] ?? $a['at'])
        ));
        return $events;
    }

    private function nullableDate(mixed $value): ?string
    {
        $value = trim((string)($value ?? ''));
        if ($value === '') return null;
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
        if (!$date || $date->format('Y-m-d') !== $value) {
            Response::error('Dates must be valid and use YYYY-MM-DD format', 422);
        }
        return $value;
    }

    private function nonNegativeInteger(mixed $value, string $field): int
    {
        if (filter_var($value, FILTER_VALIDATE_INT) === false || (int)$value < 0 || (int)$value > 2147483647) {
            Response::error("$field must be an integer between 0 and 2147483647", 422);
        }
        return (int)$value;
    }

    /** @return array{0:?float,1:?float} */
    private function coordinates(array $body, ?array $existing = null): array
    {
        $lat = array_key_exists('latitude', $body) ? $body['latitude'] : ($existing['latitude'] ?? null);
        $lng = array_key_exists('longitude', $body) ? $body['longitude'] : ($existing['longitude'] ?? null);
        if (($lat === null || $lat === '') && ($lng === null || $lng === '')) return [null, null];
        if (!is_numeric($lat) || !is_numeric($lng)) Response::error('Latitude and longitude must be numeric', 422);
        $latitude = (float)$lat;
        $longitude = (float)$lng;
        if (!is_finite($latitude) || !is_finite($longitude)) Response::error('Latitude and longitude must be finite', 422);
        if ($latitude < -90 || $latitude > 90 || $longitude < -180 || $longitude > 180) {
            Response::error('Latitude or longitude is outside the possible range', 422);
        }
        return [$latitude, $longitude];
    }

    private function geofenceRadius(mixed $value): int
    {
        if (filter_var($value, FILTER_VALIDATE_INT) === false) {
            Response::error('geofence_radius_m must be a whole number', 422);
        }
        $radius = (int)$value;
        if ($radius < 1 || $radius > 5000) {
            Response::error('geofence_radius_m must be between 1 and 5000', 422);
        }
        return $radius;
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE m.id = ? AND m.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    /**
     * Has migration 142 run here?
     *
     * Machines is opened before every job, so a build that arrives ahead of its
     * migration should cost the "waiting to be inwarded" filter, not the page.
     */
    /**
     * The Asset/Stock unit fields of migration 146.
     *
     * Returns nothing at all when the migration has not run, so a build that
     * lands ahead of its schema degrades to the old behaviour instead of
     * writing to columns that do not exist.
     *
     * `$requireAll` follows the same contract as the other controllers: on
     * update, a key the caller did not send is left alone rather than blanked.
     */
    /**
     * The warranty period in months, or null.
     *
     * Zero and blank both mean "no warranty recorded" rather than "a warranty
     * of zero months", so both land as NULL — a stored 0 would read on screen
     * as a warranty that expired the day the box was installed.
     */
    private function warrantyMonths(mixed $raw): ?int
    {
        if ($raw === null || $raw === '' || $raw === false) return null;
        $months = (int)$raw;
        if ($months <= 0) return null;
        // 600 months is fifty years. The cap is not about believable warranties
        // — it is so a mistyped year (2027 in the months box) cannot push the
        // computed date past what DATE can hold.
        return min($months, 600);
    }

    /**
     * When the warranty runs out.
     *
     * An explicit date always wins: a vendor who counts from the invoice rather
     * than the install is common, and a period that cannot be overridden would
     * force the desk to leave the field blank instead.
     *
     * Otherwise it is derived from the period, counted from the day the unit
     * came on — `on_date` if we know it, the install date if not, today as the
     * last resort. Not from the purchase date: a unit bought in March and put
     * on in May is argued from May, and that is the case the field exists for.
     *
     * @param array<string,mixed>|null $existing the row being updated, if any
     */
    private function warrantyExpiry(array $body, ?array $existing): ?string
    {
        if (array_key_exists('warranty_expiry', $body)) {
            $explicit = $this->nullableDate($body['warranty_expiry']);
            if ($explicit !== null) return $explicit;
        }

        $months = array_key_exists('warranty_months', $body)
            ? $this->warrantyMonths($body['warranty_months'])
            : $this->warrantyMonths($existing['warranty_months'] ?? null);

        // No period and no date: keep whatever the row already had, so an
        // unrelated edit cannot quietly clear a warranty somebody entered.
        if ($months === null) {
            return array_key_exists('warranty_expiry', $body)
                ? null
                : ($existing['warranty_expiry'] ?? null);
        }

        $from = $this->nullableDate($body['on_date'] ?? null)
            ?? ($existing['on_date'] ?? null)
            ?? $this->nullableDate($body['installed_date'] ?? null)
            ?? ($existing['installed_date'] ?? null)
            ?? date('Y-m-d');

        try {
            $start = new \DateTimeImmutable($from);
            $end   = $start->add(new \DateInterval('P' . $months . 'M'));
            // Both PHP and JS roll 31 Jan + 1 month into 3 March. Left alone,
            // the browser (which clamps) and this method (which would not)
            // would disagree by three days on exactly the month-end dates a
            // warranty argument turns on. Clamp to the last day of the month
            // that was actually meant, so a warranty never gains days nobody
            // sold.
            if ((int)$end->format('j') !== (int)$start->format('j')) {
                $end = $end->modify('last day of previous month');
            }
            return $end->format('Y-m-d');
        } catch (\Throwable $e) {
            error_log('[Machine] warranty date derive failed: ' . $e->getMessage());
            return $existing['warranty_expiry'] ?? null;
        }
    }

    /** Whether migration 160 has been applied. Probed once per request. */
    private static function hasTaxColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'hsn_code']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] hsn_code probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 168 has been applied. Probed once per request. */
    private static function hasUnitPrice(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'unit_price']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] unit_price probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 187 has been applied. Probed once per request. */
    private static function hasBuyColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'buy_price']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] buy_price probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 170 has been applied. Probed once per request. */
    private static function hasNameUnit(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'name']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] name/unit probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 158 has been applied. Probed once per request. */
    private static function hasWarrantyMonths(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'warranty_months']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] warranty_months probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private function unitFields(array $body, bool $requireAll): array
    {
        if (!self::hasUnitColumns()) return [];

        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach (['brand', 'item_subtype'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }

        if ($take('on_date')) $out['on_date'] = $this->nullableDate($body['on_date'] ?? null);

        // Migration 160 — what a tax invoice needs when this unit is sold.
        // Guarded separately from the 146 columns because the two migrations
        // can land apart, and an unknown column is a 500 rather than a blank.
        if (self::hasTaxColumns()) {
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
                    // NULL, not 0 — "nobody has said" falls back to the tenant
                    // default at print time; a stored 0 would print no tax.
                    $out['gst_rate'] = null;
                } elseif (!is_numeric($raw)) {
                    Response::error('GST rate must be a number', 422);
                } else {
                    $rate = (float)$raw;
                    if ($rate < 0 || $rate > 100) Response::error('GST rate must be between 0 and 100', 422);
                    $out['gst_rate'] = round($rate, 2);
                }
            }
        }

        // Migration 170 — what the desk calls it, and the unit it is bought in.
        if (self::hasNameUnit()) {
            foreach (['name', 'unit'] as $f) {
                if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
            }
        }

        // Migration 168 — what one unit cost. Guarded on its own column for the
        // same reason the tax fields are: the migrations can land apart.
        if (self::hasUnitPrice() && $take('unit_price')) {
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

        // Migration 187 — the buying half: what the unit cost and the GST the
        // supplier charged, apart from the selling `unit_price`/`gst_rate` above.
        if (self::hasBuyColumns()) {
            if ($take('buy_price')) {
                $raw = $body['buy_price'] ?? null;
                if ($raw === null || $raw === '') {
                    $out['buy_price'] = 0;
                } elseif (!is_numeric($raw)) {
                    Response::error('Buying price must be a number', 422);
                } else {
                    $price = (float)$raw;
                    if ($price < 0) Response::error('Buying price cannot be negative', 422);
                    $out['buy_price'] = round($price, 2);
                }
            }
            if ($take('buy_gst_rate')) {
                $raw = $body['buy_gst_rate'] ?? null;
                if ($raw === null || $raw === '') {
                    // NULL, not 0 — same rule as the selling gst_rate.
                    $out['buy_gst_rate'] = null;
                } elseif (!is_numeric($raw)) {
                    Response::error('Buying GST rate must be a number', 422);
                } else {
                    $rate = (float)$raw;
                    if ($rate < 0 || $rate > 100) Response::error('Buying GST rate must be between 0 and 100', 422);
                    $out['buy_gst_rate'] = round($rate, 2);
                }
            }
        }

        if ($take('mac_address')) {
            // Normalised to upper-case colon-separated form so the same box
            // typed two ways is still found by one search. Any of the three
            // common separators in, one shape out.
            $raw = strtoupper(trim((string)($body['mac_address'] ?? '')));
            $hex = preg_replace('/[^0-9A-F]/', '', $raw);
            if ($hex === '') {
                $out['mac_address'] = '';
            } elseif (strlen($hex) !== 12) {
                Response::error('MAC address must be 12 hex digits, e.g. A4:B1:C2:D3:E4:F5', 422);
            } else {
                $out['mac_address'] = implode(':', str_split($hex, 2));
            }
        }

        return $out;
    }

    /** Whether migration 146 has been applied. Probed once per request. */
    /**
     * Whether the sales tables are in, and carry a customer party.
     *
     * `with_sale` and `sellable` both join through mptv_sale_items to
     * mptv_sales, and `customer_id` on that table is migration 174. A server
     * missing either simply gets a list without buyers rather than a 500 — the
     * same bargain every other probe in this controller strikes.
     */
    private static function hasSaleTables(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT
                   (SELECT COUNT(*) FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sale_items') AS items,
                   (SELECT COUNT(*) FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales'
                       AND COLUMN_NAME = 'customer_id') AS party"
            );
            return $present = ((int)($row['items'] ?? 0)) > 0 && ((int)($row['party'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] sale tables probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private static function hasUnitColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'on_date']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] on_date probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private static function hasInwardedColumn(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'inwarded_at']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] inwarded_at probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether stock units can carry their catalogue item's shared ITM code. */
    private static function hasItemCodeColumn(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'item_code']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Machine] item_code probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 188 has created the asset service event ledger. */
    private static function hasMaintenanceHistoryTable(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_machine_maintenance']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Asset] maintenance history table probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    private function format(array $row): array
    {
        $data = [
            'id'                    => (int)$row['id'],
            'machine_id'            => $row['machine_id'],
            // The item this unit belongs to. '' until migration 183 has run.
            'item_code'             => (string)($row['item_code'] ?? ''),
            'make'                  => $row['make'],
            'serial_no'             => $row['serial_no'],
            'model'                 => $row['model'],
            'category'              => $row['category'],
            'customer_id'           => $row['customer_id'] !== null ? (int)$row['customer_id'] : null,
            'customer_name'         => $row['customer_name'] ?? null,
            'hub_id'                => (int)$row['hub_id'],
            'hub_name'              => $row['hub_name'] ?? null,
            'location_name'         => $row['location_name'],
            'address'               => $row['address'],
            'latitude'              => $row['latitude']  !== null ? (float)$row['latitude']  : null,
            'longitude'             => $row['longitude'] !== null ? (float)$row['longitude'] : null,
            'geofence_radius_m'     => (int)$row['geofence_radius_m'],
            'installed_date'        => $row['installed_date'],
            'warranty_expiry'       => $row['warranty_expiry'],
            'warranty_months'       => isset($row['warranty_months']) && $row['warranty_months'] !== null
                                        ? (int)$row['warranty_months'] : null,
            'name'                  => (string)($row['name'] ?? ''),
            'unit'                  => (string)($row['unit'] ?? ''),
            'unit_price'            => isset($row['unit_price']) ? (float)$row['unit_price'] : 0.0,
            'hsn_code'              => (string)($row['hsn_code'] ?? ''),
            'gst_rate'              => isset($row['gst_rate']) && $row['gst_rate'] !== null
                                        ? (float)$row['gst_rate'] : null,
            // Migration 187 — the buying half, apart from the selling figures above.
            'buy_price'             => isset($row['buy_price']) ? (float)$row['buy_price'] : 0.0,
            'buy_gst_rate'          => isset($row['buy_gst_rate']) && $row['buy_gst_rate'] !== null
                                        ? (float)$row['buy_gst_rate'] : null,
            'expiry_date'           => $row['expiry_date'],
            'maintenance_required'  => (bool)$row['maintenance_required'],
            // v2 §6.3 / §6.10 / §6.6
            'maintenance_frequency' => $row['maintenance_frequency'] ?? 'monthly',
            'inventory_class'       => $row['inventory_class'] ?? 'stock',
            'item_type'             => $row['item_type'] ?? '',
            // Migration 146. Absent keys mean the migration has not run yet;
            // the page then shows blanks instead of the endpoint 500-ing.
            'brand'                 => $row['brand'] ?? '',
            'item_subtype'          => $row['item_subtype'] ?? '',
            'on_date'               => $row['on_date'] ?? null,
            'mac_address'           => $row['mac_address'] ?? '',
            'last_maintenance_date' => $row['last_maintenance_date'],
            'next_maintenance_date' => $row['next_maintenance_date'],
            'purchase_request_id'   => $row['purchase_request_id'] !== null ? (int)$row['purchase_request_id'] : null,
            // Migration 141/142. Guarded rather than cast: a server that has
            // not run them yet simply reports the unit as already inwarded,
            // which is what every machine created before today is.
            'goods_receipt_id'      => isset($row['goods_receipt_id']) && $row['goods_receipt_id'] !== null
                                        ? (int)$row['goods_receipt_id'] : null,
            'inwarded_at'           => $row['inwarded_at'] ?? null,
            'status'                => $row['status'],
            'notes'                 => $row['notes'],
            'created_at'            => $row['created_at'],
            'updated_at'            => $row['updated_at'] ?? null,
        ];

        /*
         * Only when the caller asked with `with_sale=1`, and shaped exactly as
         * the detail page's `sold_to`, so a list row and a detail row describe
         * a buyer identically. Absent — rather than null — on every other list,
         * so "this unit was never sold" and "nobody asked" stay distinguishable.
         */
        if (array_key_exists('sale_id', $row)) {
            $data['sold_to'] = $row['sale_id'] === null ? null : self::soldToOf($row);
        }

        return $data;
    }

    /** The `with_sale` columns, folded into one party — see saleForUnit(). */
    private static function soldToOf(array $row): array
    {
        $isCustomer = !empty($row['sale_customer_id']);
        return [
            'sale_id'      => (int)$row['sale_id'],
            'sale_code'    => (string)($row['sale_code'] ?? ''),
            'sold_on'      => $row['sale_sold_on'] ?? null,
            'payment_mode' => (string)($row['sale_payment_mode'] ?? ''),
            'party_type'   => $isCustomer ? 'customer' : 'operator',
            'party_id'     => (int)($isCustomer ? $row['sale_customer_id'] : ($row['sale_operator_id'] ?? 0)),
            'party_name'   => (string)($isCustomer
                                ? ($row['sale_customer_name'] ?? '')
                                : ($row['sale_operator_name'] ?? '')),
        ];
    }
}
