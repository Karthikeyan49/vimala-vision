<?php
declare(strict_types=1);

/**
 * IN-01 Stock Overview — one live ledger for raw fabric, finished uniforms and
 * cut kits by location, with the movement drawer and the adjustment form.
 * Checks (blueprint IN-01):
 *   • Available = on hand − reserved (in-transit is never available)
 *   • stock is never edited directly — an adjustment posts an audited movement
 *   • metres and pieces are never added together (totals are per unit)
 */
class StockController
{
    /** The adjustment `reason` a reason code stands for when the caller names only the code. */
    private const REASON_OF_CODE = ['damage' => 'damage', 'theft_loss' => 'loss', 'found' => 'found', 'count_correction' => 'count', 'obsolete' => 'loss', 'quality_reject' => 'damage'];
    private const SORT = ['sku' => 'v.variant_sku', 'item' => 'i.name', 'location' => 'l.name', 'on_hand' => 'on_hand', 'available' => 'available'];
    private const BALANCE_SUMS = 'SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved, SUM(b.in_transit) AS in_transit, SUM(b.preparation) AS preparation, SUM(b.quarantine) AS quarantine';
    private const HAS_STOCK = 'SUM(b.on_hand) <> 0 OR SUM(b.reserved) <> 0 OR SUM(b.in_transit) <> 0 OR SUM(b.preparation) <> 0 OR SUM(b.quarantine) <> 0';

    // GET /stock?category=&location_id=&school_id=&search=&only=low|nonzero
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE i.stock_tracked = 1';
        $cat = (string)$request->query('category', '');
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND i.school_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (v.variant_sku LIKE ? OR i.name LIKE ? OR v.barcode = ? OR b.lot_no LIKE ? OR v.size = ? OR ib.bin_code LIKE ?)';
            array_push($params, "%$search%", "%$search%", $search, "%$search%", $search, "%$search%");
        }
        $where .= Scope::sql($request->user, 'b.location_id', $params);
        $only = (string)$request->query('only', 'nonzero');
        $lowPcs = Settings::num('default_low_stock_pcs', 20);
        $lowM = Settings::num('default_low_stock_m', 100);
        $minExpr = "COALESCE(rr.min_qty, IF(l.type IN ('unit'), NULL, IF(i.uom = 'm', $lowM, $lowPcs)))";
        // HAVING repeats the expressions (not the aliases): ListQuery counts the groups with SELECT 1.
        $having = $only === 'low'
            ? " HAVING SUM(b.on_hand) - SUM(b.reserved) <= MAX($minExpr)"
            : match ($only) {
                'all' => '',
                'preparation' => ' HAVING SUM(b.preparation) <> 0',
                'quarantine' => ' HAVING SUM(b.quarantine) <> 0',
                default => ' HAVING ' . self::HAS_STOCK,
            };
        $from = "FROM stock_balances b
                 JOIN item_variants v ON v.id = b.variant_id
                 JOIN items i ON i.id = v.item_id
                 JOIN locations l ON l.id = b.location_id
                 LEFT JOIN schools s ON s.id = i.school_id
                 LEFT JOIN item_bins ib ON ib.variant_id = b.variant_id AND ib.location_id = b.location_id
                 LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
                  AND (rr.season_from IS NULL OR rr.season_from <= CURDATE()) AND (rr.season_to IS NULL OR rr.season_to >= CURDATE())" . $where;
        $baseFrom = $from;
        $baseParams = $params;
        if (in_array($cat, Stock::ITEM_TYPES, true)) { $from .= ' AND i.item_type = ?'; $params[] = $cat; }
        [$rows, $pg] = ListQuery::run($request,
            "b.variant_id, b.location_id, v.variant_sku, v.size, v.colour, i.id AS item_id, i.name AS item_name, i.item_type, i.uom, s.name AS school_name,
             l.name AS location_name, l.type AS location_type,
             SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved, SUM(b.on_hand) - SUM(b.reserved) AS available,
             SUM(b.in_transit) AS in_transit, SUM(b.quarantine) AS quarantine, SUM(b.preparation) AS preparation,
             GROUP_CONCAT(IF(b.lot_no <> '' AND b.on_hand <> 0, CONCAT(b.lot_no, ': ', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM b.on_hand))), NULL) ORDER BY b.lot_no SEPARATOR ', ') AS lots,
             MAX($minExpr) AS min_qty, MAX(b.last_moved_at) AS last_moved_at, MAX(ib.bin_code) AS bin_code,
             CONCAT(b.variant_id, '-', b.location_id) AS id",
            $from, $params, self::SORT, 'item', 'asc', 'GROUP BY b.variant_id, b.location_id' . $having
        );

        // Totals per unit for the same filters (never mixing metres and pieces).
        $totals = array_map(
            fn($r) => ['uom' => $r['uom'], 'wip' => (float)$r['wip']] + Stock::bucketTotals($r),
            Database::fetchAll("SELECT uom, SUM(on_hand) AS on_hand, SUM(reserved) AS reserved, SUM(in_transit) AS in_transit,
                    SUM(quarantine) AS quarantine, SUM(preparation) AS preparation, SUM(IF(type = 'unit', on_hand, 0)) AS wip
                FROM (SELECT i.uom, l.type, " . self::BALANCE_SUMS . " $from GROUP BY b.variant_id, b.location_id$having) filtered GROUP BY uom", $params)
        );
        $counts = Cast::counts(
            "SELECT k, COUNT(*) AS c FROM (SELECT i.item_type AS k $baseFrom GROUP BY b.variant_id, b.location_id$having) filtered GROUP BY k", $baseParams
        );
        $rows = array_map(function ($r) {
            $r = Cast::row($r, ['on_hand', 'reserved', 'available', 'in_transit', 'quarantine', 'preparation', 'min_qty'], [], ['variant_id', 'location_id', 'item_id']);
            $r['owned'] = Stock::bucketTotals($r)['owned'];
            $r['low'] = $r['min_qty'] !== null && $r['available'] <= $r['min_qty'];
            return $r;
        }, $rows);
        Response::paginated($rows, $pg, 200, ['summary' => ['totals' => array_values($totals), 'counts' => $counts + ['all' => array_sum($counts)]]]);
    }

    /**
     * GET /stock/matrix?category=&school_id=&search=&only=nonzero|low — how much is where.
     * One row per size, one column per place (warehouse, both shops, the stalls, the units), each cell what is available there.
     * Units hold fabric as work in progress, so the Total leaves them out and shows them apart. The unit of a row is its own
     * (metres, pieces, sets): totals at the foot are per unit, never added across units.
     */
    public function matrix(Request $request): void
    {
        $params = [];
        $where = ' WHERE i.stock_tracked = 1 AND l.tracks_stock = 1';
        $cat = (string)$request->query('category', '');
        if (in_array($cat, Stock::ITEM_TYPES, true)) { $where .= ' AND i.item_type = ?'; $params[] = $cat; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND i.school_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (v.variant_sku LIKE ? OR i.name LIKE ? OR v.barcode = ? OR v.size = ?)';
            array_push($params, "%$search%", "%$search%", $search, $search);
        }
        $where .= Scope::sql($request->user, 'b.location_id', $params);
        $lowPcs = Settings::num('default_low_stock_pcs', 20);
        $lowM = Settings::num('default_low_stock_m', 100);
        $min = "COALESCE(MAX(rr.min_qty), IF(MAX(i.uom) = 'm', $lowM, $lowPcs))";
        $from = "FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
                 LEFT JOIN schools s ON s.id = i.school_id
                 LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
                    AND (rr.season_from IS NULL OR rr.season_from <= CURDATE()) AND (rr.season_to IS NULL OR rr.season_to >= CURDATE())" . $where;
        $low = [];
        foreach (Database::fetchColumn("SELECT b.variant_id $from AND (l.type NOT IN ('unit','samples') OR rr.min_qty IS NOT NULL)
              GROUP BY b.variant_id, b.location_id HAVING SUM(b.on_hand - b.reserved) <= $min", $params) as $vid) $low[(int)$vid] = true;
        if ((string)$request->query('only', 'nonzero') === 'low') {
            $from .= $low ? ' AND b.variant_id IN (' . Database::placeholders($low) . ')' : ' AND 1 = 0';
            array_push($params, ...array_keys($low));
        }
        $having = ' HAVING ' . self::HAS_STOCK;
        [$rows, $pg] = ListQuery::run($request,
            "b.variant_id AS id, b.variant_id, v.variant_sku, v.size, v.colour, i.id AS item_id, i.name AS item_name, i.item_type, i.uom, s.name AS school_name,
             SUM(IF(l.type <> 'unit', b.on_hand - b.reserved, 0)) AS total, SUM(IF(l.type = 'unit', b.on_hand - b.reserved, 0)) AS at_units, " . self::BALANCE_SUMS,
            $from, $params, ['item' => 'i.name', 'sku' => 'v.variant_sku', 'total' => 'total'], 'item', 'asc', 'GROUP BY b.variant_id' . $having);

        // The columns: every place that holds stock for these filters, in the order the owner thinks of them.
        $lp = [];
        $cols = Database::fetchAll(
            "SELECT DISTINCT l.id, l.name, l.type, l.is_active FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
              WHERE l.tracks_stock = 1 AND (l.is_active = 1 OR b.on_hand <> 0 OR b.reserved <> 0 OR b.in_transit <> 0 OR b.preparation <> 0 OR b.quarantine <> 0)" . Scope::sql($request->user, 'b.location_id', $lp), $lp);
        $lp2 = [];
        $activeCols = Database::fetchAll(
            "SELECT id, name, type, is_active FROM locations l WHERE tracks_stock = 1 AND is_active = 1" . Scope::sql($request->user, 'l.id', $lp2), $lp2);
        $seen = [];
        $columns = [];
        foreach (array_merge($activeCols, $cols) as $c) {
            if (isset($seen[$c['id']]) || !in_array($c['type'], Stock::HOLDING_LOCATION_TYPES, true)) continue;
            $seen[$c['id']] = true;
            $columns[] = ['id' => (int)$c['id'], 'name' => $c['name'], 'type' => $c['type'], 'is_active' => (bool)(int)$c['is_active']];
        }
        usort($columns, fn($a, $b) => [array_search($a['type'], Stock::HOLDING_LOCATION_TYPES), $a['name']] <=> [array_search($b['type'], Stock::HOLDING_LOCATION_TYPES), $b['name']]);

        // The cells of this page's rows.
        $ids = array_map(fn($r) => (int)$r['variant_id'], $rows);
        $cells = [];
        if ($ids) {
            foreach (Database::fetchAll(
                'SELECT b.variant_id, b.location_id, MAX(rr.min_qty) AS min_qty, ' . self::BALANCE_SUMS . " $from
                  AND b.variant_id IN (" . Database::placeholders($ids) . ') GROUP BY b.variant_id, b.location_id', array_merge($params, $ids)) as $c) {
                $cells[(int)$c['variant_id']][(int)$c['location_id']] = Stock::bucketTotals($c) + ['min_qty' => $c['min_qty'] === null ? null : (float)$c['min_qty']];
            }
        }
        $rows = array_map(function ($r) use ($cells, $low) {
            $r = Cast::row($r, ['total', 'at_units'], [], ['variant_id', 'item_id', 'id']);
            $r = array_replace($r, Stock::bucketTotals($r));
            $r['cells'] = (object)($cells[$r['variant_id']] ?? []);
            $r['low'] = isset($low[$r['variant_id']]);
            return $r;
        }, $rows);

        // Foot: totals per unit and place for the same filters.
        $tp = $params;
        $foot = [];
        foreach (Database::fetchAll(
            "SELECT i.uom, b.location_id, SUM(b.on_hand - b.reserved) AS available $from GROUP BY i.uom, b.location_id", $tp) as $t) {
            $f = &$foot[$t['uom']];
            $f ??= ['uom' => $t['uom'], 'by_location' => [], 'total' => 0.0];
            $f['by_location'][(int)$t['location_id']] = round((float)$t['available'], 3);
            unset($f);
        }
        $unitIds = array_column(array_filter($columns, fn($c) => $c['type'] === 'unit'), 'id');
        foreach ($foot as &$f) {
            $f['total'] = round(array_sum(array_map(fn($id, $v) => in_array($id, $unitIds, true) ? 0 : $v, array_keys($f['by_location']), $f['by_location'])), 3);
            $f['by_location'] = (object)$f['by_location'];
        }
        unset($f);
        Response::paginated($rows, $pg, 200, ['summary' => ['locations' => $columns, 'totals' => array_values($foot)]]);
    }

    // GET /stock/movements?variant_id=&location_id=&type=&from=&to=&source_type=&source_id=&search= — the movement history (IN-01 Movements tab, UAT-18)
    public function movements(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($vid = (int)$request->query('variant_id', 0)) { $where .= ' AND m.variant_id = ?'; $params[] = $vid; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND m.location_id = ?'; $params[] = $loc; }
        $type = (string)$request->query('type', '');
        if (isset(Stock::MOVEMENT_TYPES[$type])) { $where .= ' AND m.movement_type = ?'; $params[] = $type; }
        $bucket = (string)$request->query('bucket', '');
        if (in_array($bucket, Stock::BUCKETS, true)) { $where .= ' AND m.bucket = ?'; $params[] = $bucket; }
        if ($st = (string)$request->query('source_type', '')) { $where .= ' AND m.source_type = ?'; $params[] = $st; }
        if ($sid = (int)$request->query('source_id', 0)) { $where .= ' AND m.source_id = ?'; $params[] = $sid; }
        if ($f = (string)$request->query('from', '')) { $where .= ' AND m.moved_at >= ?'; $params[] = $f . ' 00:00:00'; }
        if ($t = (string)$request->query('to', '')) { $where .= ' AND m.moved_at <= ?'; $params[] = $t . ' 23:59:59'; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $like = "%$search%";
            $or = ['v.variant_sku LIKE ?', 'i.name LIKE ?', 'm.source_type LIKE ?', 'm.reason LIKE ?', 'm.lot_no LIKE ?'];
            array_push($params, $like, $like, $like, $like, $like);
            foreach (self::searchSourceHits($search) as $sourceType => $ids) {
                $or[] = '(m.source_type = ? AND m.source_id IN (' . Database::placeholders($ids) . '))';
                $params[] = $sourceType;
                array_push($params, ...$ids);
            }
            $where .= ' AND (' . implode(' OR ', $or) . ')';
        }
        $where .= Scope::sql($request->user, 'm.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'm.*, v.variant_sku, v.size, i.name AS item_name, i.uom, l.name AS location_name, u.name AS created_by_name',
            'FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id
             JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by' . $where,
            $params, ['date' => 'm.moved_at', 'qty' => 'm.qty'], 'date', 'desc'
        );
        $rows = array_map(function ($r) {
            $r = Cast::row($r, ['qty', 'unit_cost'], [], ['variant_id', 'location_id', 'source_id', 'source_line_id']);
            $r['movement_label'] = Stock::MOVEMENT_TYPES[$r['movement_type']] ?? $r['movement_type'];
            $r['source_no'] = self::sourceNo($r['source_type'], (int)$r['source_id']);
            $r['source_path'] = $r['source_no'] === null ? null : self::sourcePath($r['source_type'], (int)$r['source_id']);
            return $r;
        }, $rows);
        Response::paginated($rows, $pg, 200, ['summary' => ['movement_types' => Stock::MOVEMENT_TYPES]]);
    }

    // GET /stock/balance?variant_id=&location_id= — one variant's lots at one place (forms).
    public function balance(Request $request): void
    {
        $vid = (int)$request->query('variant_id', 0);
        $loc = (int)$request->query('location_id', 0);
        if (!$vid || !$loc) throw AppException::validation(['variant_id' => 'Item and location are required']);
        Scope::assert($request, $loc);
        $lots = Cast::rows(Database::fetchAll(
            'SELECT lot_no, on_hand, reserved, in_transit, quarantine, preparation FROM stock_balances WHERE variant_id = ? AND location_id = ? ORDER BY lot_no', [$vid, $loc]
        ), ['on_hand', 'reserved', 'in_transit', 'quarantine', 'preparation']);
        $lots = array_map(fn($r) => $r + Stock::bucketTotals($r), $lots);
        Response::success(['variant' => Stock::variant($vid), 'totals' => Stock::totals($vid, $loc), 'lots' => $lots]);
    }

    // GET /stock/adjustments?status=
    public function adjustments(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        if (in_array($status, ['pending', 'posted', 'rejected'], true)) { $where .= ' AND a.status = ?'; $params[] = $status; }
        $where .= Scope::sql($request->user, 'a.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'a.*, v.variant_sku, i.name AS item_name, i.uom, l.name AS location_name, cu.name AS created_by_name, au.name AS approved_by_name, rc.label AS reason_label',
            'FROM stock_adjustments a JOIN item_variants v ON v.id = a.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = a.location_id
             LEFT JOIN stock_reason_codes rc ON rc.code = a.reason_code
             LEFT JOIN users cu ON cu.user_id = a.created_by LEFT JOIN users au ON au.user_id = a.approved_by' . $where,
            $params, ['date' => 'a.created_at'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['book_qty', 'counted_qty', 'diff_qty'], [], ['variant_id', 'location_id']), $pg);
    }

    /**
     * POST /stock/adjustments  (Idempotency-Key required)
     * { location_id, variant_id, lot_no?, mode: delta|count, qty?, counted_qty?, reason, reference?, remarks? }
     * Above the approval threshold, a user without stock.approve leaves it pending (FR-027).
     */
    public function adjust(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item / SKU');
        $lot = (string)($in->str('lot_no', false, 40) ?? '');
        $mode = $in->enum('mode', ['delta', 'count'], false, 'delta');
        $qty = $mode === 'delta' ? $in->qty('qty', true, true, 'Adjustment (+/-)') : null;
        $counted = $mode === 'count' ? $in->num('counted_qty', true, 0, 99999999, 'Counted quantity') : null;
        $reasonCode = $in->str('reason_code', false, 30, 'Reason code');
        $reason = $in->enum('reason', ['count', 'damage', 'loss', 'found', 'opening', 'correction'], $reasonCode === null, null, 'Reason');
        if ($reasonCode !== null) {
            self::assertReasonCode($reasonCode);
            $reason ??= self::REASON_OF_CODE[$reasonCode] ?? 'correction';
        }
        $ref = $in->str('reference', false, 80);
        $remarks = $in->str('remarks', false, 2000);
        $unitCost = $in->num('unit_cost', false, 0, 99999999, 'Unit cost');
        $in->done();
        Scope::assert($request, $loc);

        Idempotency::run($request, 'stock.adjust', function () use ($request, $loc, $vid, $lot, $qty, $counted, $reason, $reasonCode, $ref, $remarks, $unitCost) {
            Database::fetchAll('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$vid, $loc]);
            $book = Stock::bucket($vid, $loc, $lot, 'on_hand');
            $diff = $counted !== null ? round($counted - $book, 3) : $qty;
            if ($diff == 0.0) throw AppException::businessRule('The count matches the book quantity — nothing to adjust.');
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $diff);
            if ($reasonCode !== null) self::assertReasonCode($reasonCode, $diff > 0 ? 'in' : 'out');
            $cost = $diff > 0 && $unitCost !== null ? $unitCost : Valuation::bookUnitCost($vid);
            $value = $cost === null ? null : round(abs($diff) * $cost, 2);
            $explicitLoss = in_array($reason, ['damage', 'loss'], true);
            $overQuantity = abs($diff) > Settings::num('adjustment_approval_qty', 50);
            $needsApproval = ($diff < 0 && $value !== null && Stock::lossNeedsApproval($value))
                || ($diff < 0 && $value === null && $explicitLoss && $overQuantity)
                || ($overQuantity && !Permission::can($request->user, 'stock.approve'));
            $uid = (int)$request->user['user_id'];
            $no = Sequence::next('stock_adjustment');
            $id = Database::insert('stock_adjustments', [
                'adj_no' => $no, 'location_id' => $loc, 'variant_id' => $vid, 'lot_no' => $lot, 'book_qty' => $book, 'counted_qty' => $counted,
                'diff_qty' => $diff, 'reason' => $reason, 'reason_code' => $reasonCode, 'reference' => $ref, 'remarks' => $remarks, 'unit_cost' => $cost,
                'status' => $needsApproval ? 'pending' : 'posted', 'created_by' => $uid,
                'approved_by' => $needsApproval ? null : $uid, 'approved_at' => $needsApproval ? null : date('Y-m-d H:i:s'),
            ]);
            if (!$needsApproval) {
                if ($diff < 0 && in_array($reason, ['damage', 'loss', 'count'], true)) OrderFlow::loseFrom($vid, $loc, -$diff, $reason === 'damage' ? 'damaged' : 'missing', $request);
                Stock::move($vid, $loc, $lot, $diff, $reason === 'opening' ? 'opening' : 'adjustment', 'stock_adjustment', $id, null, $uid, 'on_hand', ($reasonCode !== null ? self::reasonLabel($reasonCode) : $reason) . ($remarks ? ": $remarks" : ''), $cost);
            }
            Audit::log($request, 'stock_adjustment', 'stock_adjustments', $id, ['book' => $book], ['diff' => $diff, 'unit_cost' => $cost, 'value' => $value, 'reason' => $reason, 'reason_code' => $reasonCode, 'status' => $needsApproval ? 'pending' : 'posted']);
            return [['id' => $id, 'adj_no' => $no, 'status' => $needsApproval ? 'pending' : 'posted', 'diff_qty' => $diff],
                $needsApproval ? "Adjustment $no is waiting for approval" : "Adjustment $no posted", 201];
        }, true);
    }

    // POST /stock/adjustments/{id}/approve | /reject { reason? }
    public function decide(Request $request): void
    {
        $id = (int)$request->param('id');
        $approve = str_ends_with($request->path(), '/approve');
        Database::transaction(function () use ($request, $id, $approve) {
            $a = Database::fetch('SELECT * FROM stock_adjustments WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Adjustment');
            Scope::assert($request, (int)$a['location_id']);
            if ($a['status'] !== 'pending') throw AppException::invalidState('This adjustment is already ' . $a['status'] . '.');
            $uid = (int)$request->user['user_id'];
            $isSelf = (int)$a['created_by'] === $uid;
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::businessRule('Someone other than the person who entered it must approve an adjustment.');
            }
            if ($approve) {
                if ((float)$a['diff_qty'] < 0 && in_array($a['reason'], ['damage', 'loss', 'count'], true)) OrderFlow::loseFrom((int)$a['variant_id'], (int)$a['location_id'], -(float)$a['diff_qty'], $a['reason'] === 'damage' ? 'damaged' : 'missing', $request);
                Stock::move((int)$a['variant_id'], (int)$a['location_id'], $a['lot_no'], (float)$a['diff_qty'], $a['reason'] === 'opening' ? 'opening' : 'adjustment',
                    'stock_adjustment', $id, null, $uid, 'on_hand', ($a['reason_code'] ? self::reasonLabel($a['reason_code']) : $a['reason']) . ' (approved)',
                    $a['unit_cost'] === null ? null : (float)$a['unit_cost']);
            }
            Database::execute('UPDATE stock_adjustments SET status = ?, approved_by = ?, approved_at = NOW() WHERE id = ?', [$approve ? 'posted' : 'rejected', $uid, $id]);
            $auditNew = ($isSelf && Approvals::ownerSelfApproves($request->user)) ? ['self_approved' => true] : null;
            Audit::log($request, $approve ? 'stock_adjustment_approved' : 'stock_adjustment_rejected', 'stock_adjustments', $id, null, $auditNew);
        });
        Response::success(null, $approve ? 'Adjustment approved and posted' : 'Adjustment rejected');
    }

    // ── Stock card (IN-d) ───────────────────────────────────────────────────

    /**
     * GET /stock/card?variant_id=&location_id=&from=&to=
     * One SKU's ledger: opening quantity, every movement with a running balance of what is on hand, the buckets now,
     * what is on order and at units, and (with stock.valuation) the average and last cost.
     */
    public function card(Request $request): void
    {
        $vid = (int)$request->query('variant_id', 0);
        if (!$vid) throw AppException::validation(['variant_id' => 'Choose an item']);
        $v = Stock::variant($vid);
        $loc = (int)$request->query('location_id', 0);
        $valid = fn(string $d) => (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) && checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4));
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        if ($from !== '' && !$valid($from)) throw AppException::validation(['from' => 'Use a date like 2026-04-01']);
        if ($to !== '' && !$valid($to)) throw AppException::validation(['to' => 'Use a date like 2026-04-30']);
        $to = $to ?: date('Y-m-d');
        $from = $from ?: date('Y-m-d', strtotime($to . ' -90 days'));
        if ($from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);

        $locIds = Scope::locations($request->user);
        if ($loc) {
            Scope::assert($request, $loc);
            $locIds = [$loc];
        }
        if ($locIds !== null && !$locIds) $locIds = [0];
        $lw = '';
        $lp = [];
        if ($locIds !== null) { $lw = ' AND m.location_id IN (' . Database::placeholders($locIds) . ')'; $lp = $locIds; }

        $opening = (float)Database::value("SELECT COALESCE(SUM(m.qty),0) FROM stock_movements m WHERE m.variant_id = ? AND m.bucket = 'on_hand' AND m.moved_at < ?$lw", array_merge([$vid, $from . ' 00:00:00'], $lp));
        $moves = Database::fetchAll(
            "SELECT m.id, m.moved_at, m.location_id, l.name AS location_name, m.lot_no, m.bucket, m.qty, m.movement_type, m.source_type, m.source_id, m.unit_cost, m.reason, u.name AS created_by_name
               FROM stock_movements m JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by
              WHERE m.variant_id = ? AND m.moved_at BETWEEN ? AND ?$lw ORDER BY m.moved_at, m.id LIMIT 5001",
            array_merge([$vid, $from . ' 00:00:00', $to . ' 23:59:59'], $lp));
        $truncated = count($moves) > 5000;
        if ($truncated) $moves = array_slice($moves, 0, 5000);
        $run = round($opening, 3);
        $in = 0.0;
        $out = 0.0;
        $rows = [];
        foreach ($moves as $m) {
            $q = (float)$m['qty'];
            if ($m['bucket'] === 'on_hand') {
                $run = round($run + $q, 3);
                if ($q > 0) $in += $q; else $out += -$q;
            }
            $document = self::sourceNo((string)$m['source_type'], (int)$m['source_id']);
            $rows[] = [
                'id' => (int)$m['id'], 'moved_at' => $m['moved_at'], 'location_id' => (int)$m['location_id'], 'location_name' => $m['location_name'], 'lot_no' => $m['lot_no'], 'bucket' => $m['bucket'],
                'qty' => $q, 'movement_type' => $m['movement_type'], 'movement_label' => Stock::MOVEMENT_TYPES[$m['movement_type']] ?? $m['movement_type'],
                'document' => $document, 'source_type' => $m['source_type'], 'source_id' => (int)$m['source_id'],
                'source_path' => $document === null ? null : self::sourcePath((string)$m['source_type'], (int)$m['source_id']),
                'unit_cost' => $m['unit_cost'] === null ? null : (float)$m['unit_cost'], 'reason' => $m['reason'], 'created_by_name' => $m['created_by_name'],
                'balance' => $m['bucket'] === 'on_hand' ? $run : null,
            ];
        }

        // Where it is now.
        $bp = [$vid];
        $bw = '';
        if ($locIds !== null) { $bw = ' AND b.location_id IN (' . Database::placeholders($locIds) . ')'; array_push($bp, ...$locIds); }
        $byLoc = Database::fetchAll(
            "SELECT b.location_id, l.name AS location_name, l.type AS location_type, " . self::BALANCE_SUMS . ", MAX(ib.bin_code) AS bin_code
               FROM stock_balances b JOIN locations l ON l.id = b.location_id LEFT JOIN item_bins ib ON ib.variant_id = b.variant_id AND ib.location_id = b.location_id
              WHERE b.variant_id = ?$bw GROUP BY b.location_id, l.name, l.type
             HAVING " . self::HAS_STOCK . " ORDER BY l.name", $bp);
        $now = Stock::bucketTotals([]);
        $atUnits = 0.0;
        $places = [];
        foreach ($byLoc as $b) {
            $buckets = Stock::bucketTotals($b);
            foreach ($buckets as $key => $quantity) $now[$key] += $quantity;
            if ($b['location_type'] === 'unit') $atUnits += $buckets['on_hand'];
            $places[] = ['location_id' => (int)$b['location_id'], 'name' => $b['location_name'], 'type' => $b['location_type'], 'bin_code' => $b['bin_code']] + $buckets;
        }
        $now['available'] = round($now['on_hand'] - $now['reserved'], 3);

        $op = [$vid];
        $ow = '';
        if ($loc) { $ow = ' AND po.location_id = ?'; $op[] = $loc; }
        elseif ($locIds !== null) { $ow = ' AND po.location_id IN (' . Database::placeholders($locIds) . ')'; array_push($op, ...$locIds); }
        $onOrder = (float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(pl.qty - pl.received_qty - pl.rejected_qty, 0)),0) FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
              WHERE pl.variant_id = ? AND po.status IN ('ordered','part_received')$ow", $op);

        $card = [
            'variant' => ['id' => $vid, 'sku' => $v['variant_sku'], 'label' => $v['label'], 'uom' => $v['uom'], 'item_type' => $v['item_type']],
            'location_id' => $loc ?: null, 'location_name' => $loc ? Stock::location($loc)['name'] : null,
            'from' => $from, 'to' => $to, 'opening_qty' => round($opening, 3), 'in_qty' => round($in, 3), 'out_qty' => round($out, 3), 'closing_qty' => $run,
            'movements' => $rows, 'truncated' => $truncated,
            'now' => array_map(fn($x) => round($x, 3), $now), 'on_order' => round($onOrder, 3), 'at_units' => round($atUnits, 3), 'places' => $places,
            'bin_code' => $loc ? (Database::value('SELECT bin_code FROM item_bins WHERE variant_id = ? AND location_id = ?', [$vid, $loc]) ?: null) : null,
            'bin_version' => $loc ? ((int)Database::value('SELECT version FROM item_bins WHERE variant_id = ? AND location_id = ?', [$vid, $loc]) ?: null) : null,
            'avg_cost' => null, 'last_cost' => null, 'stock_value' => null,
        ];
        if (Permission::can($request->user, 'stock.valuation')) {
            $snapshot = Valuation::snapshot(null, $locIds, null, $vid);
            $totalVal = round(array_sum(array_column($snapshot, 'value')), 2);
            $totalUncosted = round(array_sum(array_column($snapshot, 'uncosted_qty')), 3);
            $costedQty = 0.0;
            foreach ($snapshot as $s) {
                if ($s['cost'] !== null) $costedQty += max(0.0, (float)$s['qty'] - (float)$s['uncosted_qty']);
            }
            if ($loc) {
                $avg = $snapshot ? $snapshot[0]['cost'] : null;
                $card['stock_value'] = $avg === null ? null : $totalVal;
            } else {
                $avg = $costedQty > 0.0005 ? round($totalVal / $costedQty, 4) : Valuation::avgCost($vid);
                $card['stock_value'] = $avg === null ? null : $totalVal;
            }
            $card['avg_cost'] = $avg;
            $card['uncosted_qty'] = $totalUncosted;
            $card['last_cost'] = ($lc = Database::value("SELECT unit_cost FROM stock_movements WHERE variant_id = ? AND bucket IN ('on_hand','preparation') AND qty > 0 AND unit_cost IS NOT NULL AND movement_type IN ('grn_receipt','opening') ORDER BY moved_at DESC, id DESC LIMIT 1", [$vid])) === null || $lc === false ? null : (float)$lc;
        }
        Response::success($card);
    }

    // ── Bins (IN-h) ─────────────────────────────────────────────────────────

    // GET /stock/bins?location_id=&variant_id=&search=
    public function bins(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        if ($vid = (int)$request->query('variant_id', 0)) { $where .= ' AND b.variant_id = ?'; $params[] = $vid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (b.bin_code LIKE ? OR v.variant_sku LIKE ? OR i.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'b.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'b.id, b.variant_id, b.location_id, b.bin_code, b.version, v.variant_sku, i.uom, l.name AS location_name, ' . Stock::LABEL_SQL . ' AS label',
            'FROM item_bins b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id' . $where,
            $params, ['bin' => 'b.bin_code', 'item' => 'i.name', 'location' => 'l.name'], 'bin');
        Response::paginated(Cast::rows($rows, [], [], ['variant_id', 'location_id']), $pg);
    }

    /**
     * PUT /stock/bins { location_id, variant_id, bin_code } or { location_id, items: [{ variant_id, bin_code }] }
     * A blank bin_code removes the bin. The bin is a hint for putaway, pick lists and count sheets; it is not a stock dimension.
     */
    public function saveBins(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $items = [];
        if ($in->has('items')) {
            foreach ($in->rows('items', true, 500, 'item') as $i => $r) {
                $li = new Input($r);
                $items[] = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item / SKU'), 'bin' => $li->str('bin_code', false, 30, 'Bin'), 'version' => $li->int('version', false, 1)];
                $in->absorb($li, "items.$i");
            }
        } else {
            $items[] = ['variant_id' => $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item / SKU'), 'bin' => $in->str('bin_code', false, 30, 'Bin'), 'version' => $in->int('version', false, 1)];
        }
        $in->done();
        Scope::assert($request, $loc);
        $location = Stock::location($loc);
        if (!(int)$location['tracks_stock']) throw AppException::validation(['location_id' => $location['name'] . ' does not hold stock']);
        foreach ($items as &$it) {
            if ($it['bin'] !== null) {
                $it['bin'] = strtoupper($it['bin']);
                if (!preg_match('~^[A-Z0-9][A-Z0-9 ._/-]*$~', $it['bin'])) throw AppException::validation(['bin_code' => 'A bin is letters, digits and - . / (like A-03-2)']);
            }
        }
        unset($it);
        $uid = (int)$request->user['user_id'];
        Database::transaction(function () use ($request, $loc, $items, $uid) {
            foreach ($items as $it) {
                Stock::variant($it['variant_id']);
                $key = ['variant_id' => $it['variant_id'], 'location_id' => $loc];
                if (Database::value('SELECT 1 FROM item_bins WHERE variant_id = ? AND location_id = ?', [$it['variant_id'], $loc])) EditVersion::claim('item_bins', $key, $it['version'], 'The bin of this SKU');
                if ($it['bin'] === null) {
                    Database::execute('DELETE FROM item_bins WHERE variant_id = ? AND location_id = ?', [$it['variant_id'], $loc]);
                } else {
                    Database::execute('INSERT INTO item_bins (variant_id, location_id, bin_code, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE bin_code = VALUES(bin_code), updated_by = VALUES(updated_by)',
                        [$it['variant_id'], $loc, $it['bin'], $uid]);
                }
            }
            Audit::log($request, 'item_bins_saved', 'item_bins', null, null, ['location_id' => $loc, 'items' => count($items)]);
        });
        Response::success(['saved' => count($items)], count($items) === 1 ? 'Bin saved' : count($items) . ' bins saved');
    }

    // ── Reason codes (IN-e) ──────────────────────────────────────────────────

    // GET /stock/reason-codes?direction=in|out&all=1
    public function reasonCodes(Request $request): void
    {
        $where = $request->query('all') === '1' ? '' : ' WHERE is_active = 1';
        $dir = (string)$request->query('direction', '');
        $p = [];
        if (in_array($dir, ['in', 'out'], true)) { $where .= ($where ? ' AND' : ' WHERE') . " direction IN (?, 'both')"; $p[] = $dir; }
        Response::success(Cast::rows(Database::fetchAll("SELECT id, code, label, direction, is_active, sort_order, version FROM stock_reason_codes$where ORDER BY sort_order, label", $p), [], ['is_active'], ['id', 'sort_order', 'version']));
    }

    // POST /stock/reason-codes { code, label, direction }   PUT /stock/reason-codes/{id} { label, direction, is_active }
    public function saveReasonCode(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $label = $in->str('label', true, 80, 'Name');
        $dir = $in->enum('direction', ['in', 'out', 'both'], true, null, 'Direction');
        if ($id) {
            $active = $in->bool('is_active', true);
            $in->done();
            $old = Database::fetch('SELECT * FROM stock_reason_codes WHERE id = ?', [$id]);
            if (!$old) throw AppException::notFound('Reason code');
            EditVersion::claim('stock_reason_codes', $id, EditVersion::from($request->body()), 'This reason code');
            Database::execute('UPDATE stock_reason_codes SET label = ?, direction = ?, is_active = ? WHERE id = ?', [$label, $dir, $active ? 1 : 0, $id]);
            Audit::log($request, 'stock_reason_code_updated', 'stock_reason_codes', $id, $old, ['label' => $label, 'direction' => $dir, 'is_active' => $active]);
            Response::success(['id' => $id], 'Reason code saved');
        }
        $code = strtolower((string)$in->str('code', true, 30, 'Code'));
        $in->done();
        if (!preg_match('/^[a-z][a-z0-9_]*$/', $code)) throw AppException::validation(['code' => 'A code is lower-case letters, digits and _ (like water_damage)']);
        if (Database::value('SELECT 1 FROM stock_reason_codes WHERE code = ?', [$code])) throw AppException::conflict("The code \"$code\" already exists.");
        $new = Database::insert('stock_reason_codes', ['code' => $code, 'label' => $label, 'direction' => $dir, 'sort_order' => (int)Database::value('SELECT COALESCE(MAX(sort_order),0) + 10 FROM stock_reason_codes')]);
        Audit::log($request, 'stock_reason_code_created', 'stock_reason_codes', $new, null, ['code' => $code, 'label' => $label, 'direction' => $dir]);
        Response::success(['id' => $new], 'Reason code added', 201);
    }

    /** The code must exist, be active, and fit the direction of the movement ('in', 'out'; null = either). */
    public static function assertReasonCode(string $code, ?string $direction = null): void
    {
        $r = Database::fetch('SELECT label, direction, is_active FROM stock_reason_codes WHERE code = ?', [$code]);
        if (!$r || !(int)$r['is_active']) throw AppException::validation(['reason_code' => 'Choose a reason from the list']);
        if ($direction !== null && $r['direction'] !== 'both' && $r['direction'] !== $direction) {
            throw AppException::validation(['reason_code' => '"' . $r['label'] . '" is for stock going ' . ($r['direction'] === 'in' ? 'in' : 'out') . ' — this movement goes ' . $direction . '.']);
        }
    }

    public static function reasonLabel(string $code): string
    {
        return (string)(Database::value('SELECT label FROM stock_reason_codes WHERE code = ?', [$code]) ?? $code);
    }

    /**
     * Indexed document-number pre-lookup for Stock Movements search: resolves bill, invoice, GRN, PO,
     * work card, transfer, POS bill and stock-document numbers into (source_type => source_id[]) pairs
     * so stock_movements uses idx_moves_source instead of scanning or joining every document table.
     *
     * @return array<string, int[]>
     */
    private static function searchSourceHits(string $search): array
    {
        $like = "%$search%";
        $hits = [];
        $add = static function (string $type, array $ids) use (&$hits): void {
            foreach ($ids as $id) {
                $n = (int)$id;
                if ($n > 0) $hits[$type][$n] = $n;
            }
        };

        // GRNs (by GRN no., supplier bill no. on receipt, or PO no.)
        $add('goods_receipt', Database::fetchColumn(
            'SELECT id FROM goods_receipts WHERE grn_no LIKE ? OR supplier_bill_no LIKE ? LIMIT 200', [$like, $like]
        ));
        $add('goods_receipt', Database::fetchColumn(
            'SELECT g.id FROM goods_receipts g JOIN purchase_orders p ON p.id = g.po_id WHERE p.po_no LIKE ? LIMIT 200', [$like]
        ));

        // Purchase / job-work supplier bills (supplier_bills.bill_no -> GRN, PO receipts, or work-card receipts)
        $bills = Database::fetchAll(
            'SELECT id, grn_id, po_id, source_type, source_id FROM supplier_bills WHERE bill_no LIKE ? LIMIT 200', [$like]
        );
        if ($bills) {
            $billIds = [];
            $poIds = [];
            foreach ($bills as $b) {
                $billIds[] = (int)$b['id'];
                if ($b['grn_id'] !== null) $add('goods_receipt', [(int)$b['grn_id']]);
                elseif ($b['po_id'] !== null) $poIds[] = (int)$b['po_id'];
                if ($b['source_type'] === 'work_order' && $b['source_id'] !== null) $add('work_order', [(int)$b['source_id']]);
            }
            if ($poIds) {
                $poIds = array_values(array_unique($poIds));
                $add('goods_receipt', Database::fetchColumn(
                    'SELECT id FROM goods_receipts WHERE po_id IN (' . Database::placeholders($poIds) . ') LIMIT 200', $poIds
                ));
            }
            $jwRows = Database::fetchAll(
                'SELECT receipt_id, wo_id FROM job_work_bill_items WHERE bill_id IN (' . Database::placeholders($billIds) . ') LIMIT 200', $billIds
            );
            foreach ($jwRows as $jw) {
                $add('wo_receipt', [(int)$jw['receipt_id']]);
                $add('work_order', [(int)$jw['wo_id']]);
            }
        }

        // Sales invoices / credit notes -> dispatch, POS bill, or sales return
        foreach (Database::fetchAll('SELECT source_type, source_id FROM invoices WHERE invoice_no LIKE ? LIMIT 200', [$like]) as $inv) {
            if (in_array($inv['source_type'], ['dispatch', 'pos_bill', 'sales_return'], true)) {
                $add((string)$inv['source_type'], [(int)$inv['source_id']]);
            }
        }

        // Dispatches (by dispatch no. or sales order no.)
        $add('dispatch', Database::fetchColumn(
            'SELECT d.id FROM dispatches d LEFT JOIN sales_orders so ON so.id = d.so_id WHERE d.dispatch_no LIKE ? OR so.so_no LIKE ? LIMIT 200', [$like, $like]
        ));

        // POS bills & Transfers
        $add('pos_bill', Database::fetchColumn('SELECT id FROM pos_bills WHERE bill_no LIKE ? LIMIT 200', [$like]));
        $add('stock_transfer', Database::fetchColumn('SELECT id FROM stock_transfers WHERE transfer_no LIKE ? LIMIT 200', [$like]));

        // Work cards -> work_order, wo_trim, wo_rework_wip, wo_issue, wo_receipt
        $woIds = array_values(array_unique(array_map('intval', Database::fetchColumn(
            'SELECT id FROM work_orders WHERE wo_no LIKE ? LIMIT 200', [$like]
        ))));
        if ($woIds) {
            $add('work_order', $woIds);
            $add('wo_trim', $woIds);
            $add('wo_rework_wip', $woIds);
            $ph = Database::placeholders($woIds);
            $add('wo_issue', Database::fetchColumn("SELECT id FROM wo_issues WHERE wo_id IN ($ph) LIMIT 200", $woIds));
            $add('wo_receipt', Database::fetchColumn("SELECT id FROM wo_receipts WHERE wo_id IN ($ph) LIMIT 200", $woIds));
        }
        $add('wo_issue', Database::fetchColumn('SELECT id FROM wo_issues WHERE issue_no LIKE ? LIMIT 200', [$like]));
        $add('wo_receipt', Database::fetchColumn('SELECT id FROM wo_receipts WHERE receipt_no LIKE ? LIMIT 200', [$like]));

        // Returns & inventory documents
        $add('supplier_return', Database::fetchColumn(
            'SELECT sr.id FROM supplier_returns sr LEFT JOIN purchase_returns pr ON pr.id = sr.purchase_return_id WHERE sr.return_no LIKE ? OR pr.return_no LIKE ? LIMIT 200', [$like, $like]
        ));
        $add('sales_return', Database::fetchColumn('SELECT id FROM sales_returns WHERE return_no LIKE ? LIMIT 200', [$like]));
        $add('stock_adjustment', Database::fetchColumn('SELECT id FROM stock_adjustments WHERE adj_no LIKE ? LIMIT 200', [$like]));
        $add('stock_count', Database::fetchColumn('SELECT id FROM stock_counts WHERE count_no LIKE ? LIMIT 200', [$like]));
        $add('material_issue', Database::fetchColumn('SELECT id FROM material_issues WHERE issue_no LIKE ? LIMIT 200', [$like]));
        $add('opening_stock', Database::fetchColumn('SELECT id FROM opening_stock_batches WHERE batch_no LIKE ? LIMIT 200', [$like]));
        $add('fabric_roll', Database::fetchColumn('SELECT id FROM fabric_rolls WHERE roll_no LIKE ? LIMIT 200', [$like]));
        foreach (['cut_order', 'stock_prep', 'package_build', 'purchase_return'] as $source) {
            [$table, $column] = self::SOURCE_DOCUMENTS[$source];
            $add($source, Database::fetchColumn("SELECT id FROM $table WHERE $column LIKE ? LIMIT 200", [$like]));
        }
        $add('sample_kit_move', Database::fetchColumn('SELECT m.id FROM sample_kit_moves m JOIN sample_kits k ON k.id = m.kit_id WHERE k.kit_no LIKE ? LIMIT 200', [$like]));

        $out = [];
        foreach ($hits as $type => $map) {
            if ($map) $out[$type] = array_values($map);
        }
        return $out;
    }

    private const SOURCE_DOCUMENTS = [
            'goods_receipt' => ['goods_receipts', 'grn_no'], 'supplier_return' => ['supplier_returns', 'return_no'],
            'stock_adjustment' => ['stock_adjustments', 'adj_no'], 'stock_transfer' => ['stock_transfers', 'transfer_no'],
            'wo_issue' => ['wo_issues', 'issue_no'], 'wo_receipt' => ['wo_receipts', 'receipt_no'], 'work_order' => ['work_orders', 'wo_no'],
            'wo_trim' => ['work_orders', 'wo_no'], 'wo_rework_wip' => ['work_orders', 'wo_no'],
            'pos_bill' => ['pos_bills', 'bill_no'], 'dispatch' => ['dispatches', 'dispatch_no'], 'sales_return' => ['sales_returns', 'return_no'],
            'stock_count' => ['stock_counts', 'count_no'], 'material_issue' => ['material_issues', 'issue_no'], 'opening_stock' => ['opening_stock_batches', 'batch_no'],
            'fabric_roll' => ['fabric_rolls', 'roll_no'],
            'cut_order' => ['cut_orders', 'cut_no'], 'stock_prep' => ['stock_preparations', 'prep_no'],
            'package_build' => ['package_builds', 'build_no'], 'purchase_return' => ['purchase_returns', 'return_no'],
    ];

    /** The document number a movement came from, for the ledger drawer. */
    public static function sourceNo(string $type, int $id): ?string
    {
        if ($type === 'sample_kit_move') {
            return Database::fetch('SELECT k.kit_no FROM sample_kit_moves m JOIN sample_kits k ON k.id = m.kit_id WHERE m.id = ?', [$id])['kit_no'] ?? null;
        }
        if (!isset(self::SOURCE_DOCUMENTS[$type])) return null;
        [$t, $c] = self::SOURCE_DOCUMENTS[$type];
        $v = Database::value("SELECT `$c` FROM `$t` WHERE id = ?", [$id]);
        return $v === null ? null : (string)$v;
    }

    public static function sourcePath(string $type, int $id): ?string
    {
        $prefix = match ($type) {
            'goods_receipt' => '/purchase/receipts/',
            'purchase_return' => '/purchase/returns/',
            'stock_transfer' => '/inventory/transfers/',
            'work_order', 'wo_trim', 'wo_rework_wip' => '/production/work-orders/',
            'cut_order' => '/production/cutting/',
            'fabric_roll' => '/inventory/rolls/',
            'dispatch' => '/sales/dispatch/',
            'pos_bill' => '/print/pos-bills/',
            'stock_count' => '/inventory/counts/',
            'material_issue' => '/inventory/stock/issues/',
            default => null,
        };
        if ($prefix !== null) return $prefix . $id;
        $target = match ($type) {
            'wo_receipt' => ['wo_receipts', 'wo_id', '/production/work-orders/'],
            'wo_issue' => ['wo_issues', 'wo_id', '/production/work-orders/'],
            'sample_kit_move' => ['sample_kit_moves', 'kit_id', '/teams/sample-kits/'],
            'supplier_return' => ['supplier_returns', 'purchase_return_id', '/purchase/returns/'],
            default => null,
        };
        if ($target === null) return null;
        [$table, $column, $prefix] = $target;
        $related = (int)Database::value("SELECT $column FROM $table WHERE id = ?", [$id]);
        return $related > 0 ? $prefix . $related : null;
    }
}
