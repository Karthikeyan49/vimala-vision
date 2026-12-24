<?php
declare(strict_types=1);

/**
 * PR-05 Material Planning — open orders, school agreement plans and reorder shortfalls → pieces to make →
 * fabric and trims needed against stock and open POs → what is short. The sums are in services/Mrp.php.
 * Job cards from the "pieces to make" rows go through POST /work-orders; the short materials become a purchase
 * requisition (the Purchase module's POST /requisitions, called by the screen).
 */
class MrpController
{
    private static function params(array $src): array
    {
        $in = new Input($src);
        $raw = $in->raw('sources');
        $list = is_array($raw) ? $raw : explode(',', (string)($raw ?? 'orders,agreements,reorder'));
        $sources = array_values(array_intersect(Mrp::SOURCES, array_map('trim', array_map('strval', $list))));
        if (!$sources) $in->fail('sources', 'Choose at least one source: orders, agreements or reorder levels');
        $until = $in->date('until', false, 'Until');
        $school = $in->int('school_id', false, 1);
        $agreement = $in->int('agreement_id', false, 1);
        $salesOrder = $in->int('sales_order_id', false, 1);
        $in->done();
        return ['sources' => $salesOrder ? ['orders'] : $sources, 'until' => $until, 'school_id' => $school, 'agreement_id' => $agreement, 'sales_order_id' => $salesOrder];
    }

    /** Production planners can choose an open order without needing access to Sales' editing endpoints. */
    public function orders(Request $request): void
    {
        $params = [];
        $where = " WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched')" . Scope::sql($request->user, 'so.fulfil_location_id', $params);
        if ($id = (int)$request->query('id', 0)) { $where .= ' AND so.id = ?'; $params[] = $id; }
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND so.school_id = ?'; $params[] = $school; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR s.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request, 'so.id, so.so_no, so.school_id, s.name AS school_name, p.name AS customer_name, so.required_date',
            'FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools s ON s.id = so.school_id' . $where,
            $params, ['order' => 'so.so_no'], 'order', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['school_id']), $pg);
    }

    private static function checkOrder(Request $request, array $params): void
    {
        if (!$params['sales_order_id']) return;
        $order = Database::fetch('SELECT fulfil_location_id FROM sales_orders WHERE id = ?', [$params['sales_order_id']]);
        if (!$order) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$order['fulfil_location_id'], 'the order location');
    }

    // GET /mrp/run?sources=orders,agreements,reorder&until=YYYY-MM-DD&school_id=&agreement_id=
    public function run(Request $request): void
    {
        $q = ['sources' => $request->query('sources', 'orders,agreements,reorder'), 'until' => $request->query('until'), 'school_id' => $request->query('school_id'), 'agreement_id' => $request->query('agreement_id'), 'sales_order_id' => $request->query('sales_order_id')];
        $params = self::params($q);
        self::checkOrder($request, $params);
        Response::success(Mrp::run($params));
    }

    /** Create selected demand in one transaction, rechecking demand and reserving every material first. */
    public function workOrders(Request $request): void
    {
        $body = $request->body();
        $params = self::params($body);
        self::checkOrder($request, $params);
        $in = new Input($body);
        $unitByItem = [];
        $rawUnits = $in->raw('unit_by_item');
        if ($rawUnits !== null) {
            if (!is_array($rawUnits)) {
                $in->fail('unit_by_item', 'Give unit_by_item as an object mapping item_id to unit_location_id');
            } else {
                foreach ($rawUnits as $iidKey => $uidVal) {
                    $iid = filter_var($iidKey, FILTER_VALIDATE_INT);
                    if ($iid === false || $iid < 1) { $in->fail("unit_by_item.$iidKey", 'Invalid item id'); continue; }
                    if ($uidVal === null || $uidVal === '') continue;
                    $uid = filter_var($uidVal, FILTER_VALIDATE_INT);
                    if ($uid === false || $uid < 1) { $in->fail("unit_by_item.$iidKey", 'Choose an active production / job-work unit'); continue; }
                    $unitByItem[(int)$iid] = (int)$uid;
                }
            }
        }
        $jobRateByItem = [];
        $rawRates = $in->raw('job_rate_by_item');
        if ($rawRates !== null) {
            if (!is_array($rawRates)) {
                $in->fail('job_rate_by_item', 'Give job_rate_by_item as an object mapping item_id to rate');
            } else {
                foreach ($rawRates as $iidKey => $rateVal) {
                    $iid = filter_var($iidKey, FILTER_VALIDATE_INT);
                    if ($iid === false || $iid < 1) { $in->fail("job_rate_by_item.$iidKey", 'Invalid item id'); continue; }
                    if ($rateVal === null || $rateVal === '') { $jobRateByItem[(int)$iid] = null; continue; }
                    if (!is_numeric($rateVal) || (float)$rateVal < 0 || (float)$rateVal > 10000000) { $in->fail("job_rate_by_item.$iidKey", 'Enter a valid job-work rate'); continue; }
                    $jobRateByItem[(int)$iid] = round((float)$rateVal, 2);
                }
            }
        }
        $h = ['unit_location_id' => $in->int('unit_location_id', !$unitByItem, 1), 'fabric_source_location_id' => $in->int('source_location_id', true, 1),
            'receipt_location_id' => $in->int('receipt_location_id', true, 1), 'start_date' => $in->date('start_date', false) ?? date('Y-m-d'),
            'expected_return_date' => $in->date('expected_return_date', false), 'job_rate' => $in->money('job_rate', false, true)];
        $want = [];
        foreach ($in->rows('lines', true, 500, 'size') as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1);
            $q = $li->qty('qty', true);
            $in->absorb($li, "lines.$i");
            if ($vid && $q) $want[$vid] = ($want[$vid] ?? 0) + $q;
        }
        $in->done();
        Idempotency::run($request, 'mrp.work_orders', function () use ($request, $params, $h, $want, $unitByItem, $jobRateByItem) {
            $source = (int)$h['fabric_source_location_id'];
            // Serialise competing MRP releases for these garments before reading their live open work cards.
            // The lock must be the FIRST read of the transaction: a plain SELECT before it would fix this
            // transaction's snapshot (REPEATABLE READ) and the "live" demand below would not see a card that a
            // concurrent release committed while we waited — both requests would then create the same pieces.
            $wantIds = array_map('intval', array_keys($want));
            $itemIds = array_map('intval', Database::fetchColumn('SELECT DISTINCT item_id FROM item_variants WHERE id IN (' . Database::placeholders($wantIds) . ') ORDER BY item_id LOCK IN SHARE MODE', $wantIds));
            if ($itemIds) Database::fetchAll('SELECT id FROM items WHERE id IN (' . Database::placeholders($itemIds) . ') ORDER BY id FOR UPDATE', $itemIds);
            Scope::assert($request, $source, 'the material source');
            foreach ($want as $vid => $q) Stock::assertWholeUnits(Stock::variant((int)$vid), $q);
            $live = array_column(Mrp::run($params)['make'], null, 'variant_id');
            $groups = [];
            foreach ($want as $vid => $q) {
                $r = $live[$vid] ?? null;
                if (!$r || $q > $r['to_make'] + 0.0004) throw AppException::businessRule('The demand changed. Run Material Planning again before creating work cards.');
                if ($q > $r['mrp_to_make'] + 0.0004) throw AppException::businessRule('Release the pieces covered by a School Job Card from that card. Run Material Planning again for the rest.');
                $allocations = $r['release_allocations'];
                foreach (SchoolHubController::apportion($q, array_column($allocations, 'qty'), true) as $i => $allocated) {
                    if ($allocated <= 0) continue;
                    $a = $allocations[$i];
                    $key = implode('|', [$r['item_id'], $a['school_id'], $a['pattern_id'], $a['fabric_variant_id']]);
                    $groups[$key]['item_id'] = $r['item_id'];
                    $groups[$key]['school_id'] = $a['school_id'];
                    $groups[$key]['pattern_id'] = $a['pattern_id'];
                    $groups[$key]['lines'][] = ['variant_id' => (int)$vid, 'planned_qty' => $allocated];
                }
            }
            $made = [];
            foreach ($groups as $group) {
                $iid = (int)$group['item_id'];
                $unitId = $unitByItem[$iid] ?? $h['unit_location_id'];
                if (!$unitId || $unitId < 1) {
                    throw AppException::validation(['unit_location_id' => 'Choose a stitching unit']);
                }
                $isOutside = (bool)Database::value('SELECT party_id FROM locations WHERE id = ?', [$unitId]);
                $school = $params['school_id'] ?? $group['school_id'] ?? Database::value('SELECT school_id FROM items WHERE id = ?', [$iid]);
                $defaultRate = $h['job_rate'];
                if ($defaultRate === null && isset($unitByItem[$iid]) && !array_key_exists($iid, $jobRateByItem)) {
                    $defaultRate = Costing::lastJobRate($iid, $school ? (int)$school : null, $group['pattern_id']);
                }
                $cardJobRate = $isOutside
                    ? (array_key_exists($iid, $jobRateByItem) ? $jobRateByItem[$iid] : $defaultRate)
                    : null;
                $input = new Input([
                    'unit_location_id' => $unitId,
                    'fabric_source_location_id' => $h['fabric_source_location_id'],
                    'receipt_location_id' => $h['receipt_location_id'],
                    'start_date' => $h['start_date'],
                    'expected_return_date' => $h['expected_return_date'],
                    'job_rate' => $cardJobRate,
                    'output_item_id' => $iid,
                    'pattern_id' => $group['pattern_id'],
                    'school_id' => $school ?: null,
                    'sales_order_id' => $params['sales_order_id'],
                    'lines' => $group['lines'],
                    'instructions' => 'Created from Material Planning (MRP)',
                ]);
                $card = WorkOrderController::readCard($input);
                $input->done();
                $plan = WorkOrderController::planCard($request, $card);
                $id = WorkOrderController::createCard($request, $plan, null);
                $fabrics = $plan['fabrics'] ?: ($plan['fabric_id'] ? [['variant_id' => (int)$plan['fabric_id'], 'metres' => (float)$plan['metres']]] : []);
                usort($fabrics, fn($a, $b) => $a['variant_id'] <=> $b['variant_id']);
                foreach ($fabrics as $f) {
                    $vid = (int)$f['variant_id'];
                    $fm = (float)$f['metres'];
                    WoReservations::lockStock($vid, $source);
                    if ($fm > ProductionPlans::freeForPlan(0, $vid, $source) + 0.0004) throw AppException::businessRule('There is not enough unallocated fabric at the source. Release fewer pieces or receive the missing fabric first.');
                    WoReservations::reserve($id, $vid, $source, 'fabric', $fm, null);
                }
                foreach (Database::fetchAll('SELECT variant_id, required_qty FROM wo_trim_lines WHERE wo_id = ? ORDER BY variant_id', [$id]) as $t) {
                    $tq = (float)$t['required_qty'];
                    if ($tq <= 0) continue;
                    $tv = (int)$t['variant_id'];
                    $freeTrim = Stock::available($tv, $source);
                    if ($tq > $freeTrim + 0.0004) {
                        throw AppException::businessRule(sprintf('There is not enough %s free at %s (need %s, free %s).', Stock::variant($tv)['label'], Stock::location($source)['name'], Stock::fmt($tq), Stock::fmt(max(0, $freeTrim))));
                    }
                    WoReservations::reserve($id, $tv, $source, 'trim', $tq, null);
                }
                $made[] = ['id' => $id, 'wo_no' => Database::value('SELECT wo_no FROM work_orders WHERE id = ?', [$id])];
            }
            Audit::log($request, 'mrp_work_cards_created', 'work_orders', $made[0]['id'] ?? null, null, ['cards' => $made, 'params' => $params]);
            return [['work_orders' => $made], count($made) . ' work card' . (count($made) === 1 ? '' : 's') . ' created with material reserved — issue it from the work card', 201];
        }, true);
    }

    // POST /mrp/runs { sources, until?, school_id?, agreement_id?, notes? }  (Idempotency-Key required) — run and keep a snapshot.
    public function save(Request $request): void
    {
        $body = $request->body();
        $p = self::params($body);
        self::checkOrder($request, $p);
        $notes = (new Input($body))->str('notes', false, 255);
        Idempotency::run($request, 'mrp.save', function () use ($request, $p, $notes) {
            $r = Mrp::run($p);
            $id = Database::insert('mrp_runs', [
                'run_no' => Sequence::next('mrp_run'), 'sources' => implode(',', $r['params']['sources']), 'until_date' => $p['until'], 'school_id' => $p['school_id'],
                'agreement_id' => $p['agreement_id'], 'to_make_pcs' => $r['totals']['to_make_pcs'], 'short_lines' => $r['totals']['short_lines'], 'notes' => $notes,
                'result' => json_encode($r, JSON_UNESCAPED_UNICODE), 'created_by' => (int)$request->user['user_id'],
            ]);
            Audit::log($request, 'mrp_run_saved', 'mrp_runs', $id, null, ['to_make_pcs' => $r['totals']['to_make_pcs'], 'short_lines' => $r['totals']['short_lines']]);
            return [self::load($id) + ['inputs_changed' => false], 'Plan ' . Database::value('SELECT run_no FROM mrp_runs WHERE id = ?', [$id]) . ' saved', 201];
        }, true);
    }

    // GET /mrp/runs
    public function runs(Request $request): void
    {
        [$rows, $pg] = ListQuery::run($request,
            'r.id, r.run_no, r.sources, r.until_date, r.school_id, s.name AS school_name, r.to_make_pcs, r.short_lines, r.notes, r.created_at, u.name AS created_by_name',
            'FROM mrp_runs r LEFT JOIN schools s ON s.id = r.school_id LEFT JOIN users u ON u.user_id = r.created_by',
            [], ['created' => 'r.created_at', 'run_no' => 'r.run_no', 'until' => '(r.until_date IS NULL) ASC, r.until_date'], 'created', 'desc');
        Response::paginated(Cast::rows($rows, ['to_make_pcs'], [], ['school_id', 'short_lines']), $pg);
    }

    // GET /mrp/runs/{id}
    public function show(Request $request): void
    {
        $run = self::load((int)$request->param('id'));
        $saved = $run['result'];
        $params = self::params($saved['params'] ?? ['sources' => $run['sources'], 'until' => $run['until_date'],
            'school_id' => $run['school_id'], 'agreement_id' => $run['agreement_id']]);
        self::checkOrder($request, $params);
        $live = Mrp::run($params);
        $run['inputs_changed'] = ($saved['make'] ?? []) != $live['make']
            || ($saved['materials'] ?? []) != $live['materials']
            || ($saved['warnings'] ?? []) != $live['warnings']
            || ($saved['units'] ?? []) != $live['units'];
        Response::success($run);
    }

    private static function load(int $id): array
    {
        $r = Database::fetch('SELECT r.*, s.name AS school_name, u.name AS created_by_name FROM mrp_runs r LEFT JOIN schools s ON s.id = r.school_id LEFT JOIN users u ON u.user_id = r.created_by WHERE r.id = ?', [$id]);
        if (!$r) throw AppException::notFound('Plan');
        $result = json_decode((string)$r['result'], true) ?: [];
        unset($r['result']);
        return Cast::row($r, ['to_make_pcs'], [], ['school_id', 'short_lines']) + ['result' => $result];
    }
}
