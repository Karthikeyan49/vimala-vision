<?php
declare(strict_types=1);

/**
 * IN-04 Fabric Rolls — every roll by its barcode (database/004_cutting.sql).
 *
 * A roll is one stock lot. Its metres left are read from the ledger (stock_balances for its
 * variant + lot, at whichever location it now sits — warehouse, a stall it was sent to, a unit it
 * was issued to), never kept as a second number. Rolls are made at goods receipt; fabric already
 * in stock without rolls is registered here (an existing lot) or split into rolls (loose metres).
 */
class RollController
{
    private const SORT = ['roll' => 'r.roll_no', 'fabric' => 'fi.name', 'left' => 'metres_left', 'received' => '(r.created_at IS NULL) ASC, r.created_at'];

    private const LEFT = '(SELECT COALESCE(SUM(b.on_hand),0) FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no)';
    /** Metres of the roll held in quarantine: received awaiting QC, or rejected at QC and waiting for a supplier return. */
    private const HELD = '(SELECT COALESCE(SUM(b.quarantine),0) FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no)';
    private const TRANSIT = '(SELECT COALESCE(SUM(b.in_transit),0) FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no)';
    private const QC = '(SELECT gl.qc_status FROM goods_receipt_lines gl WHERE gl.id = r.grn_line_id)';
    private const STATE = "(CASE WHEN r.status = 'scrapped' THEN 'scrapped'
        WHEN " . self::LEFT . " > 0 THEN 'in_stock' WHEN " . self::HELD . " > 0 THEN 'held'
        WHEN " . self::TRANSIT . " > 0 THEN 'in_transit'
        WHEN (SELECT m.movement_type FROM stock_movements m WHERE m.variant_id = r.variant_id AND m.lot_no = r.lot_no
              ORDER BY m.id DESC LIMIT 1) = 'supplier_return' THEN 'returned_to_supplier' ELSE 'consumed' END)";

    // GET /rolls?search=&location_id=&variant_id=&grn_id=&status=in_stock|held|consumed|scrapped|all
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', 'in_stock');
        $allowedStates = ['in_stock', 'held', 'in_transit', 'consumed', 'returned_to_supplier', 'scrapped'];
        $wantedStates = array_values(array_intersect(array_map('trim', explode(',', $status)), $allowedStates));
        if (count($wantedStates) === 1) {
            $where .= ' AND ' . self::STATE . ' = ?';
            $params[] = $wantedStates[0];
        } elseif (count($wantedStates) > 1) {
            $where .= ' AND ' . self::STATE . ' IN (' . Database::placeholders($wantedStates) . ')';
            array_push($params, ...$wantedStates);
        }
        if ($v = (int)$request->query('variant_id', 0)) { $where .= ' AND r.variant_id = ?'; $params[] = $v; }
        $grnNoFilter = null;
        if ($g = (int)$request->query('grn_id', 0)) {
            $where .= ' AND r.grn_id = ?';
            $params[] = $g;
            $grnNoFilter = Database::value('SELECT grn_no FROM goods_receipts WHERE id = ?', [$g]) ?: null;
        }
        if ($loc = (int)$request->query('location_id', 0)) {
            $where .= ' AND EXISTS (SELECT 1 FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND b.location_id = ? AND (b.on_hand > 0 OR b.quarantine > 0 OR b.in_transit > 0))';
            $params[] = $loc;
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (r.roll_no LIKE ? OR r.barcode = ? OR r.supplier_lot LIKE ? OR fi.name LIKE ? OR v.variant_sku LIKE ?)';
            array_push($params, "%$search%", $search, "%$search%", "%$search%", "%$search%");
        }
        $where .= self::scopeSql($request->user, $params);
        [$rows, $pg] = ListQuery::run($request,
            'r.*, gr.grn_no, fi.name AS fabric_name, v.variant_sku, v.colour, ' . self::LEFT . ' AS metres_left, ' . self::HELD . ' AS metres_held, '
              . self::TRANSIT . ' AS metres_in_transit, ' . self::STATE . ' AS ledger_state, ' . self::QC . ' AS qc_status,
             COALESCE((SELECT GROUP_CONCAT(l.name ORDER BY b.on_hand DESC SEPARATOR \', \') FROM stock_balances b JOIN locations l ON l.id = b.location_id
               WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND b.on_hand > 0),
               (SELECT GROUP_CONCAT(l.name SEPARATOR \', \') FROM stock_balances b JOIN locations l ON l.id = b.location_id
               WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND (b.quarantine > 0 OR b.in_transit > 0))) AS location_name,
             (SELECT b.location_id FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND b.on_hand > 0 ORDER BY b.on_hand DESC LIMIT 1) AS location_id,
             (SELECT COUNT(*) FROM cut_order_rolls cr WHERE cr.roll_id = r.id) AS cuts',
            'FROM fabric_rolls r LEFT JOIN goods_receipts gr ON gr.id = r.grn_id JOIN item_variants v ON v.id = r.variant_id JOIN items fi ON fi.id = v.item_id' . $where,
            $params, self::SORT, 'received', 'desc');
        $cp = [];
        $counts = array_fill_keys(['in_stock', 'held', 'in_transit', 'consumed', 'returned_to_supplier', 'scrapped'], 0);
        $metres = 0.0;
        foreach (Database::fetchAll('SELECT ' . self::STATE . ' AS state, COUNT(*) AS count, SUM(' . self::LEFT . ') AS metres
            FROM fabric_rolls r WHERE 1 = 1' . self::scopeSql($request->user, $cp) . ' GROUP BY state', $cp) as $count) {
            $counts[$count['state']] = (int)$count['count'];
            if ($count['state'] === 'in_stock') $metres = (float)$count['metres'];
        }
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => [
            'counts' => $counts + ['all' => array_sum($counts)],
            'metres_in_stock' => round($metres, 3),
            'grn_no' => $grnNoFilter,
        ]]);
    }

    // GET /rolls/lookup?code= — a scanned roll label (barcode or roll number).
    public function lookup(Request $request): void
    {
        $code = trim((string)$request->query('code', ''));
        if ($code === '') throw AppException::validation(['code' => 'Scan or type the roll number']);
        $res = BarcodeResolver::resolve($code, ['reject_closed_bundle_tag' => false]);
        if (($res['type'] ?? '') !== 'roll' || empty($res['roll_id'])) {
            throw AppException::notFound('Roll ' . $code);
        }
        Response::success(self::load((int)$res['roll_id'], $request));
    }

    /**
     * GET /rolls/unrolled?variant_id=&location_id=
     * Returns loose metres (`lot_no = ''`) plus on-hand lots for this fabric that do not yet have a `fabric_rolls` row,
     * so Measure into rolls can split either loose fabric or an unrolled mill lot cleanly.
     */
    public function unrolled(Request $request): void
    {
        $vid = (int)$request->query('variant_id', 0);
        $loc = (int)$request->query('location_id', 0);
        if ($vid <= 0) throw AppException::validation(['variant_id' => 'Choose a fabric']);
        if ($loc <= 0) throw AppException::validation(['location_id' => 'Choose a location']);
        Scope::assert($request, $loc);
        if (Stock::variant($vid)['item_type'] !== 'fabric') {
            throw AppException::validation(['variant_id' => 'Choose a fabric']);
        }
        $loose = round(Stock::bucket($vid, $loc, '', 'on_hand'), 3);
        $lots = Cast::rows(Database::fetchAll(
            "SELECT b.lot_no, b.on_hand AS metres
               FROM stock_balances b
              WHERE b.variant_id = ? AND b.location_id = ? AND b.lot_no <> '' AND b.on_hand > 0
                AND NOT EXISTS (
                    SELECT 1 FROM fabric_rolls fr WHERE fr.variant_id = b.variant_id AND fr.lot_no = b.lot_no
                )
              ORDER BY b.last_moved_at, b.lot_no",
            [$vid, $loc]
        ), ['metres']);
        Response::success(['loose' => $loose, 'lots' => $lots]);
    }

    // GET /rolls/{id}
    public function show(Request $request): void
    {
        $roll = self::load((int)$request->param('id'), $request);
        $roll['movements'] = Cast::rows(Database::fetchAll(
            'SELECT m.moved_at, m.qty, m.bucket, m.movement_type, m.source_type, m.source_id, m.reason, l.name AS location_name, u.name AS by_name
               FROM stock_movements m JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by
              WHERE m.variant_id = ? AND m.lot_no = ? ORDER BY m.moved_at DESC, m.id DESC', [$roll['variant_id'], $roll['lot_no']]), ['qty']);
        foreach ($roll['movements'] as &$m) $m['movement_label'] = Stock::MOVEMENT_TYPES[$m['movement_type']] ?? $m['movement_type'];
        unset($m);
        $roll['cuts'] = Cast::rows(Database::fetchAll(
            'SELECT c.id, c.cut_no, c.cut_date, cr.metres_before, cr.metres_pieces, cr.metres_wastage, cr.metres_left, cr.remnant_action, i.name AS output_name, s.name AS school_name
               FROM cut_order_rolls cr JOIN cut_orders c ON c.id = cr.cut_id JOIN items i ON i.id = c.output_item_id LEFT JOIN schools s ON s.id = c.school_id
              WHERE cr.roll_id = ? AND c.status = \'posted\' ORDER BY c.cut_date DESC, c.id DESC', [$roll['id']]), ['metres_before', 'metres_pieces', 'metres_wastage', 'metres_left']);
        Response::success($roll);
    }

    /**
     * POST /rolls/register { variant_id, location_id, lot_no, supplier_lot?, width_in?, shade? }
     * Give an existing lot of fabric (opening stock, an old receipt) a roll record and label.
     */
    public function register(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Fabric');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $lot = $in->str('lot_no', true, 40, 'Lot');
        $extra = self::extras($in);
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'rolls.register', function () use ($request, $vid, $loc, $lot, $extra) {
            if (Stock::variant($vid)['item_type'] !== 'fabric') throw AppException::validation(['variant_id' => 'Choose a fabric']);
            if (Database::value('SELECT 1 FROM fabric_rolls WHERE variant_id = ? AND lot_no = ?', [$vid, $lot])) throw AppException::conflict("Lot $lot already has a roll label.");
            $metres = Stock::bucket($vid, $loc, $lot, 'on_hand');
            if ($metres <= 0) throw AppException::businessRule("There is no fabric in lot $lot at this location.");
            $id = self::create($request, $vid, $lot, $loc, $metres, $extra, $lot);
            return [self::load($id, $request), 'Roll registered', 201];
        }, true);
    }

    /**
     * POST /rolls/split { variant_id, location_id, from_lot?, rolls: [{ metres, supplier_lot?, width_in?, shade? }] }
     * Loose metres (fabric without lots) measured into rolls: each roll gets its own lot, moved
     * out of the loose lot in the same transaction, so the location's total never changes.
     */
    public function split(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Fabric');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $from = (string)($in->str('from_lot', false, 40) ?? '');
        $rows = $in->rows('rolls', true, 300, 'roll');
        $rolls = [];
        foreach ($rows as $i => $r) {
            $ri = new Input($r);
            $m = $ri->num('metres', true, 0.01, 100000, 'Roll metres');
            $extra = self::extras($ri);
            $in->absorb($ri, "rolls.$i");
            if ($m) $rolls[] = ['metres' => $m] + $extra;
        }
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'rolls.split', function () use ($request, $vid, $loc, $from, $rolls) {
            if (Stock::variant($vid)['item_type'] !== 'fabric') throw AppException::validation(['variant_id' => 'Choose a fabric']);
            $total = round(array_sum(array_column($rolls, 'metres')), 3);
            $loose = Stock::bucket($vid, $loc, $from, 'on_hand');
            if ($total > $loose + 0.0005) throw AppException::businessRule(sprintf('Only %s m is loose here; the rolls add up to %s m.', Stock::fmt($loose), Stock::fmt($total)));
            $uid = (int)$request->user['user_id'];
            $ids = [];
            foreach ($rolls as $r) {
                $rollNo = Sequence::next('fabric_roll');
                if ($from !== '' && empty($r['supplier_lot'])) $r['supplier_lot'] = $from;
                $id = self::create($request, $vid, $rollNo, $loc, (float)$r['metres'], $r, null);
                Stock::move($vid, $loc, $from, -(float)$r['metres'], 'adjustment', 'fabric_roll', $id, null, $uid, 'on_hand', "Measured into roll $rollNo");
                Stock::move($vid, $loc, $rollNo, (float)$r['metres'], 'adjustment', 'fabric_roll', $id, null, $uid, 'on_hand', "Measured into roll $rollNo");
                $ids[] = $id;
            }
            return [array_map(fn($id) => self::load($id, $request), $ids), count($ids) . ' roll' . (count($ids) === 1 ? '' : 's') . ' made', 201];
        }, true);
    }

    /**
     * POST /rolls/{id}/waste { location_id, metres, reason } — waste found on a roll (a stained end, a fault), recorded on its
     * own and never mixed into a sale (brief v2 I2, FAB-03): the roll's metres go down by the waste, with who and why.
     */
    public function waste(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $metres = $in->num('metres', true, 0.01, 100000, 'Metres wasted');
        $reason = $in->str('reason', true, 200, 'Reason');
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'rolls.waste', function () use ($request, $id, $loc, $metres, $reason) {
            $roll = Database::fetch('SELECT * FROM fabric_rolls WHERE id = ? FOR UPDATE', [$id]);
            if (!$roll) throw AppException::notFound('Roll');
            if ($roll['status'] === 'scrapped') throw AppException::invalidState('Roll ' . $roll['roll_no'] . ' was scrapped.');
            WoReservations::lockStock((int)$roll['variant_id'], $loc);
            $here = Stock::bucket((int)$roll['variant_id'], $loc, $roll['lot_no'], 'on_hand');
            if ($metres > $here + 0.0005) throw AppException::businessRule(sprintf('Roll %s has %s m here; %s m of waste cannot be recorded.', $roll['roll_no'], Stock::fmt($here), Stock::fmt($metres)));
            if ($metres > ProductionPlans::freeForPlan(0, (int)$roll['variant_id'], $loc) + 0.0004) {
                throw AppException::businessRule('The waste exceeds metres free after existing material reservations.');
            }
            $rate = Valuation::bookUnitCost((int)$roll['variant_id']);
            Stock::assertLossAuthorized($request, $rate === null ? null : $rate * $metres);
            Stock::move((int)$roll['variant_id'], $loc, $roll['lot_no'], -$metres, 'fabric_waste', 'fabric_roll', $id, null, (int)$request->user['user_id'], 'on_hand',
                'Waste on ' . $roll['roll_no'] . ': ' . $reason, $rate);
            Audit::log($request, 'roll_waste', 'fabric_rolls', $id, null, ['metres' => $metres, 'reason' => $reason, 'location_id' => $loc]);
            return [self::load($id, $request), sprintf('%s m of waste recorded on %s', Stock::fmt($metres), $roll['roll_no']), 200];
        }, true);
    }

    private static function extras(Input $in): array
    {
        return [
            'supplier_lot' => $in->str('supplier_lot', false, 60, 'Mill lot'),
            'width_in'     => $in->num('width_in', false, 1, 400, 'Width'),
            'shade'        => $in->str('shade', false, 40, 'Shade'),
            'gsm'          => $in->num('gsm', false, 1, 9999, 'GSM'),
            'shrinkage_pct'=> $in->num('shrinkage_pct', false, 0, 100, 'Shrinkage'),
            'defect_notes' => $in->str('defect_notes', false, 255, 'Defect notes'),
        ];
    }

    public function updateSpecs(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $fields = array_filter(self::extras($in), fn($key) => $in->has($key), ARRAY_FILTER_USE_KEY);
        $in->done();
        $roll = Database::transaction(function () use ($request, $id, $fields) {
            $old = Database::fetch('SELECT * FROM fabric_rolls WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Roll');
            self::load($id, $request);
            if ($fields) {
                Database::update('fabric_rolls', $fields, ['id' => $id]);
                Audit::log($request, 'roll_specs_updated', 'fabric_rolls', $id, array_intersect_key($old, $fields), $fields);
            }
            return self::load($id, $request);
        });
        Response::success($roll, 'Roll specifications saved');
    }

    private static function create(Request $request, int $vid, string $lot, int $loc, float $metres, array $extra, ?string $rollNo): int
    {
        $rollNo ??= $lot;
        if ($rollNo === $lot && !str_starts_with($lot, 'RL-')) {
            // An existing lot keeps its own number as the lot; the roll gets a roll number of its own.
            $rollNo = Sequence::next('fabric_roll');
        }
        $id = Database::insert('fabric_rolls', [
            'roll_no' => $rollNo, 'barcode' => $rollNo, 'variant_id' => $vid, 'lot_no' => $lot, 'supplier_lot' => $extra['supplier_lot'] ?? null,
            'home_location_id' => $loc, 'metres_received' => round($metres, 3), 'width_in' => $extra['width_in'] ?? null, 'shade' => $extra['shade'] ?? null,
            'created_by' => (int)$request->user['user_id'],
        ] + array_intersect_key($extra, array_flip(['gsm', 'shrinkage_pct', 'defect_notes'])));
        Audit::log($request, 'roll_created', 'fabric_rolls', $id, null, ['roll_no' => $rollNo, 'lot_no' => $lot, 'metres' => $metres]);
        return $id;
    }

    /** One roll with its metres left and where it is. */
    public static function load(int $id, ?Request $request = null): array
    {
        $r = Database::fetch(
            'SELECT r.*, fi.name AS fabric_name, fi.id AS fabric_item_id, v.variant_sku, v.colour, ' . self::LEFT . ' AS metres_left,
                    ' . self::HELD . ' AS metres_held, ' . self::TRANSIT . ' AS metres_in_transit, '
                    . self::STATE . ' AS ledger_state, ' . self::QC . ' AS qc_status,
                    hl.name AS home_location_name, g.grn_no, sp.name AS supplier_name
               FROM fabric_rolls r JOIN item_variants v ON v.id = r.variant_id JOIN items fi ON fi.id = v.item_id
               JOIN locations hl ON hl.id = r.home_location_id LEFT JOIN goods_receipts g ON g.id = r.grn_id LEFT JOIN parties sp ON sp.id = g.supplier_id
              WHERE r.id = ?', [$id]);
        if (!$r) throw AppException::notFound('Roll');
        $r['places'] = Cast::rows(Database::fetchAll(
            'SELECT b.location_id, l.name AS location_name, l.type AS location_type, b.on_hand, b.quarantine, b.in_transit FROM stock_balances b JOIN locations l ON l.id = b.location_id
              WHERE b.variant_id = ? AND b.lot_no = ? AND (b.on_hand > 0 OR b.quarantine > 0 OR b.in_transit > 0)
              ORDER BY b.on_hand DESC, b.quarantine DESC, b.in_transit DESC', [$r['variant_id'], $r['lot_no']]), ['on_hand', 'quarantine', 'in_transit'], [], ['location_id']);
        if ($request && !self::visible($request->user, $r)) throw AppException::forbidden('This roll is at a location you do not have access to.');
        $r['location_id'] = $r['places'][0]['location_id'] ?? null;
        $r['location_name'] = $r['places'][0]['location_name'] ?? null;
        return self::cast([$r])[0];
    }

    private static function visible(?array $user, array $roll): bool
    {
        $ids = Scope::locations($user);
        if ($ids === null) return true;
        if (in_array((int)$roll['home_location_id'], $ids, true)) return true;
        foreach ($roll['places'] as $p) if (in_array((int)$p['location_id'], $ids, true)) return true;
        return false;
    }

    /** A roll is seen where it was received or where it now is. */
    private static function scopeSql(?array $user, array &$params): string
    {
        $ids = Scope::locations($user);
        if ($ids === null) return '';
        if (!$ids) return ' AND 1 = 0';
        $ph = Database::placeholders($ids);
        array_push($params, ...$ids, ...$ids);
        return " AND (r.home_location_id IN ($ph) OR EXISTS (SELECT 1 FROM stock_balances b WHERE b.variant_id = r.variant_id AND b.lot_no = r.lot_no
            AND (b.on_hand > 0 OR b.quarantine > 0 OR b.in_transit > 0) AND b.location_id IN ($ph)))";
    }

    private static function cast(array $rows): array
    {
        foreach ($rows as &$r) {
            $r['state'] = $r['ledger_state'] === 'held' ? (($r['qc_status'] ?? null) === 'pending' ? 'pending_qc' : 'rejected') : $r['ledger_state'];
            unset($r['ledger_state']);
        }
        unset($r);
        return Cast::rows($rows, ['metres_received', 'metres_left', 'metres_held', 'metres_in_transit', 'width_in', 'gsm', 'shrinkage_pct'], [], ['variant_id', 'grn_id', 'grn_line_id', 'home_location_id', 'location_id', 'cuts', 'fabric_item_id']);
    }
}
