<?php
declare(strict_types=1);

/**
 * School Production Plans (docs/SCHOOL-PRODUCTION-PLAN.md) — one plan per school and season carries the flow from
 * the quota to the last job card: inputs → quota → approval → finished stock → fabric → purchase → release → complete.
 * The calculation lives in services/ProductionPlans.php; this controller reads requests and guards states.
 *
 *   GET  /production-plans                         list (status, school, season, search)
 *   GET  /production-plans/{id}                    the plan page: lines, fabrics, job cards, POs, revisions, steps
 *   POST /production-plans                         create (Idempotency-Key) and work out the quota
 *   PUT  /production-plans/{id}                    parameters and patterns, while being prepared; works the quota out again
 *   PUT  /production-plans/{id}/lines              adjust quantities, each with a reason
 *   PUT  /production-plans/{id}/fabrics            supplier, rate, delivery for the purchase
 *   POST /production-plans/{id}/calculate          work the quota out again (strength or sales changed)
 *   POST /production-plans/{id}/submit             to a second person for approval (Approvals, kind production_plan)
 *   POST /production-plans/{id}/revise             { reason } an approved plan: prepare the next revision
 *   POST /production-plans/{id}/recheck            count stock and fabric again (approved plan)
 *   POST /production-plans/{id}/purchase           purchase orders for what is still to buy (purchase.manage)
 *   POST /production-plans/{id}/link-po            { po_line_id } count an open PO line of the same fabric for the plan
 *   GET  /production-plans/{id}/release-suggestion ?source_location_id=
 *   POST /production-plans/{id}/release            job cards for the pieces chosen (Idempotency-Key)
 *   POST /production-plans/{id}/close              { note }
 *   POST /production-plans/{id}/cancel             { reason } — before anything is released
 */
class ProductionPlanController
{
    private const SORT = ['plan_no' => 'sp.id', 'school' => 's.name', 'season' => 'sp.season', 'status' => 'sp.status', 'created' => 'sp.created_at'];
    private const PREPARING = ['draft'];

    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if ($status === 'open') $where .= " AND sp.status IN ('draft','pending_approval','approved')";
        elseif (in_array($status, ['draft', 'pending_approval', 'approved', 'closed', 'cancelled'], true)) { $where .= ' AND sp.status = ?'; $params[] = $status; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND sp.school_id = ?'; $params[] = $sid; }
        if (($season = trim((string)$request->query('season', ''))) !== '') { $where .= ' AND sp.season = ?'; $params[] = $season; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (sp.plan_no LIKE ? OR s.name LIKE ? OR sp.title LIKE ? OR sp.season LIKE ?)'; array_push($params, ...array_fill(0, 4, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            "sp.*, s.name AS school_name, f.name AS formula_name, u.name AS created_by_name,
             (SELECT COALESCE(SUM(IF(sp.revision > 0, l.approved_qty, COALESCE(l.adjusted_qty, l.proposed_qty))), 0) FROM plan_lines l WHERE l.plan_id = sp.id) AS quota,
             (SELECT COALESCE(SUM(l.stock_allocated), 0) FROM plan_lines l WHERE l.plan_id = sp.id) AS from_stock,
             (SELECT COALESCE(SUM(l.to_make), 0) FROM plan_lines l WHERE l.plan_id = sp.id) AS to_make,
             (SELECT COALESCE(SUM(l.released_qty), 0) FROM plan_lines l WHERE l.plan_id = sp.id) AS released,
             (SELECT COALESCE(SUM(wl.good_qty), 0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE w.plan_id = sp.id AND w.status <> 'cancelled') AS completed",
            'FROM school_production_plans sp JOIN schools s ON s.id = sp.school_id JOIN planning_formulas f ON f.id = sp.formula_id LEFT JOIN users u ON u.user_id = sp.created_by' . $where,
            $params, self::SORT, 'created', 'desc');
        $counts = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM school_production_plans GROUP BY status', []);
        Response::paginated(Cast::rows($rows, ['buffer_pct', 'growth_pct', 'extra_qty', 'quota', 'from_stock', 'to_make', 'released', 'completed'], [], ['school_id', 'formula_id', 'revision', 'agreement_id', 'batch_id']), $pg, 200,
            ['summary' => ['counts' => $counts]]);
    }

    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id'), $request->user));
    }

    /** GET /production-plans/readiness?school_id=&season=&plan_id= — check whether inputs exist before planning. */
    public function readiness(Request $request): void
    {
        $sid = (int)$request->query('school_id', 0);
        if (!$sid || !Database::value('SELECT 1 FROM schools WHERE id = ?', [$sid])) {
            throw AppException::validation(['school_id' => 'Choose a school']);
        }
        $season = (string)ProductionPlans::normaliseSeason((string)$request->query('season', ''));
        if ($season === '') {
            throw AppException::validation(['season' => 'Enter a season']);
        }
        $planId = (int)$request->query('plan_id', 0);
        $plan = $planId > 0 ? ProductionPlans::plan($planId) : null;
        Response::success(ProductionPlans::readiness($sid, $season, $plan));
    }

    /** GET /production-plans/agreements?school_id= — active/upcoming agreements selectable by planners without schools.view. */
    public function agreements(Request $request): void
    {
        $sid = (int)$request->query('school_id', 0);
        if (!$sid) {
            Response::success([]);
            return;
        }
        $rows = Database::fetchAll(
            "SELECT id, agreement_no, start_date, end_date, buffer_pct, sets_per_student, expected_strength,
                    CASE WHEN end_date < CURDATE() THEN 'expired' WHEN start_date > CURDATE() THEN 'upcoming' ELSE 'active' END AS state
               FROM school_agreements
              WHERE school_id = ? AND status = 'active' AND end_date >= CURDATE()
              ORDER BY start_date DESC, id DESC",
            [$sid]
        );
        Response::success(Cast::rows($rows, ['buffer_pct', 'sets_per_student'], [], ['id', 'expected_strength']));
    }

    /**
     * POST /production-plans/preview — read-only preview taking the same body as create.
     * Runs the exact calculate() and fabricStatus() code inside a rolled-back transaction so
     * numbers match "Make the plan" identically while saving nothing and consuming no plan number.
     */
    public function preview(Request $request): void
    {
        $d = self::read($request->body(), null, true);
        $pdo = Database::getInstance();
        if ($pdo->inTransaction()) {
            throw new AppException('Preview cannot run inside an active transaction', 500, 'server_error');
        }
        $pdo->beginTransaction();
        try {
            $h = $d['header'];
            $h['plan_no'] = 'PREVIEW-' . bin2hex(random_bytes(8));
            $h['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('school_production_plans', $h);
            self::writePatterns($id, $d['patterns'] ?? self::defaultPatterns($h));
            ProductionPlans::calculate($id);

            $rawLines = ProductionPlans::lines($id);
            $lineFabrics = ProductionPlans::lineFabrics($id, $rawLines);
            $previewLocs = ProductionPlans::stockLocations($h);
            $quarByVar = ProductionPlans::quarantineByVariant(array_column($rawLines, 'variant_id'), $previewLocs);
            $lines = array_map(static fn(array $l): array => [
                'pattern_id' => (int)$l['pattern_id'],
                'pattern_code' => (string)$l['pattern_code'],
                'pattern_name' => (string)$l['pattern_name'],
                'group_id' => (int)$l['group_id'],
                'group_label' => $l['group_label'],
                'gender' => (string)$l['gender'],
                'item_id' => (int)$l['item_id'],
                'variant_id' => (int)$l['variant_id'],
                'size' => $l['size'],
                'students' => (int)$l['students'],
                'last_year' => (float)$l['last_year'],
                'share' => (float)$l['share'],
                'proposed_qty' => (float)$l['proposed_qty'],
                'working_qty' => ProductionPlans::workingQty($l, false),
                'stock_available' => (float)$l['stock_available'],
                'stock_allocated' => (float)$l['stock_allocated'],
                'stock_served' => (float)$l['stock_served'],
                'stock_preparation' => (float)($l['stock_preparation'] ?? 0),
                'stock_quarantine' => $quarByVar[(int)$l['variant_id']] ?? 0.0,
                'surplus' => (float)$l['surplus'],
                'to_make' => (float)$l['to_make'],
                'fabric_variant_id' => $l['fabric_variant_id'] !== null ? (int)$l['fabric_variant_id'] : null,
                'metres_per_pc' => $l['metres_per_pc'] !== null ? (float)$l['metres_per_pc'] : null,
                'required_m' => (float)$l['required_m'],
                'fabrics' => $lineFabrics[(int)$l['id']] ?? [],
            ], $rawLines);

            $fabrics = ProductionPlans::fabricStatus($id);
            $rawPatterns = Cast::rows(Database::fetchAll(
                'SELECT pp.*, pt.code, pt.name, pt.item_id, i.name AS item_name,
                        (SELECT COUNT(*) FROM pattern_groups g WHERE g.pattern_id = pt.id) AS groups_count
                   FROM plan_patterns pp
                   JOIN patterns pt ON pt.id = pp.pattern_id
                   JOIN items i ON i.id = pt.item_id
                  WHERE pp.plan_id = ?
                  ORDER BY pp.priority, pp.id',
                [$id]
            ), ['sets', 'buffer_pct', 'growth_pct', 'extra_qty'], [], ['pattern_id', 'item_id', 'priority', 'groups_count']);

            $patterns = ProductionPlans::enrichPatterns($rawPatterns, $lines, $fabrics, (int)$h['school_id'], false, (string)$h['season']);
            $stockLocations = array_map(
                fn($locId) => ['id' => $locId, 'name' => Stock::location($locId)['name']],
                $previewLocs
            );

            $hasAnyStandard = false;
            $missingStandardsCount = 0;
            foreach ($patterns as $pt) {
                if ($pt['has_cutting_standard']) {
                    $hasAnyStandard = true;
                } else {
                    $missingStandardsCount++;
                    if ($pt['fabric_m'] !== null) $hasAnyStandard = true;
                }
            }
            $fabricTotal = $hasAnyStandard ? round(array_sum(array_column($fabrics, 'required_m')), 3) : null;

            $result = [
                'school_id' => (int)$h['school_id'],
                'season' => (string)$h['season'],
                'formula_id' => (int)$h['formula_id'],
                'agreement_id' => $h['agreement_id'] !== null ? (int)$h['agreement_id'] : null,
                'buffer_pct' => (float)$h['buffer_pct'],
                'growth_pct' => (float)$h['growth_pct'],
                'extra_qty' => (float)$h['extra_qty'],
                'stock_locations' => $stockLocations,
                'patterns' => $patterns,
                'lines' => $lines,
                'notes' => array_values(array_unique(array_merge([], ...array_map(static fn(array $l): array => json_decode((string)$l['calc'], true)['notes'] ?? [], $rawLines)))),
                'fabrics' => array_map(static fn(array $f): array => [
                    'fabric_variant_id' => (int)$f['fabric_variant_id'],
                    'label' => (string)$f['label'],
                    'sku' => (string)$f['sku'],
                    'required_m' => (float)$f['required_m'],
                ], $fabrics),
                'totals' => [
                    'garments' => round(array_sum(array_column($lines, 'working_qty')), 3),
                    'in_stock' => round(array_sum(array_column($lines, 'stock_allocated')), 3),
                    'in_stock_preparation' => round(array_sum(array_column($lines, 'stock_preparation')), 3),
                    'quarantine_total' => round(array_sum($quarByVar), 3),
                    'to_cut' => round(array_sum(array_column($lines, 'to_make')), 3),
                    'fabric_m' => $fabricTotal,
                    'missing_standards_count' => $missingStandardsCount,
                ],
            ];
        } finally {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
        }
        Response::success($result);
    }

    public function store(Request $request): void
    {
        $d = self::read($request->body(), null);
        Idempotency::run($request, 'production_plans.create', function () use ($request, $d) {
            $h = $d['header'];
            $h['plan_no'] = Sequence::next('production_plan');
            $h['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('school_production_plans', $h);
            self::writePatterns($id, $d['patterns'] ?? self::defaultPatterns($h));
            ProductionPlans::calculate($id);
            Audit::log($request, 'production_plan_created', 'school_production_plans', $id, null, ['plan_no' => $h['plan_no'], 'school_id' => $h['school_id'], 'season' => $h['season']]);
            return [self::load($id, $request->user), 'School job card ' . $h['plan_no'] . ' made. Check the quota, adjust it, then send it for approval', 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $loaded = EditVersion::from($request->body());
        Idempotency::run($request, 'production_plans.update', function () use ($request, $id, $loaded) {
            $old = $this->lockPreparing($id, $loaded);
            $d = self::read($request->body(), $old);
            EditVersion::update('school_production_plans', $d['header'], $id, (int)$old['version'], 'Plan ' . $old['plan_no']);
            if ($d['patterns'] !== null) self::writePatterns($id, $d['patterns']);
            ProductionPlans::calculate($id);
            [$before, $after] = Audit::diff($old, array_merge($old, $d['header']));
            Audit::log($request, 'production_plan_changed', 'school_production_plans', $id, $before, $after);
            return [self::load($id, $request->user), 'School job card saved and worked out again'];
        });
    }

    // POST /production-plans/{id}/calculate
    public function calculate(Request $request): void
    {
        $id = (int)$request->param('id');
        $plan = Database::transaction(function () use ($request, $id) {
            $this->lockPreparing($id, null);
            ProductionPlans::calculate($id);
            Database::execute('UPDATE school_production_plans SET version = version + 1 WHERE id = ?', [$id]);
            Audit::log($request, 'production_plan_calculated', 'school_production_plans', $id);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'Quota worked out again from the latest strength and sales');
    }

    // PUT /production-plans/{id}/lines { lines: [{ id, adjusted_qty | null, adjust_reason }], version? }
    public function adjust(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('lines', true, 1000, 'line');
        $in->done();
        $loaded = EditVersion::from($request->body());
        $plan = Database::transaction(function () use ($request, $id, $rows, $loaded) {
            $plan = $this->lockPreparing($id, $loaded);
            $changes = [];
            foreach ($rows as $i => $r) {
                $ri = new Input($r);
                $lid = $ri->int('id', true, 1);
                $raw = $r['adjusted_qty'] ?? null;
                $qty = $raw === null || $raw === '' ? null : $ri->num('adjusted_qty', false, 0, 1000000, 'Quantity');
                $reason = $ri->str('adjust_reason', false, 255, 'Reason');
                $ri->done();
                $l = Database::fetch('SELECT l.*, v.size, p.name AS pattern_name FROM plan_lines l JOIN item_variants v ON v.id = l.variant_id JOIN patterns p ON p.id = l.pattern_id WHERE l.id = ? AND l.plan_id = ? FOR UPDATE', [$lid, $id]);
                if (!$l) throw AppException::validation(["lines.$i" => 'A line is not part of this plan']);
                if ($qty !== null && abs($qty - round($qty)) > 0.0001) throw AppException::validation(["lines.$i.adjusted_qty" => 'Plan whole garments']);
                if ($qty !== null && abs($qty - (float)$l['proposed_qty']) < 0.0005) $qty = null; // back to the proposal
                if ($qty !== null && ($reason === null || trim($reason) === '')) throw AppException::validation(["lines.$i.adjust_reason" => 'Say why size ' . $l['size'] . ' of ' . $l['pattern_name'] . ' is changed']);
                if ($qty !== null && $qty + 0.0005 < (float)$l['released_qty']) throw AppException::validation(["lines.$i.adjusted_qty" => Stock::fmt((float)$l['released_qty']) . ' pieces of size ' . $l['size'] . ' are already on work cards']);
                Database::update('plan_lines', ['adjusted_qty' => $qty, 'adjusted_for' => $qty === null ? null : (float)$l['proposed_qty'], 'adjust_reason' => $qty === null ? null : trim((string)$reason)], ['id' => $lid]);
                $changes[] = ['line' => $lid, 'from' => $l['adjusted_qty'] ?? $l['proposed_qty'], 'to' => $qty ?? $l['proposed_qty'], 'reason' => $reason];
            }
            if ((int)$plan['revision'] === 0) { ProductionPlans::allocateStock($id, false); ProductionPlans::computeFabric($id); ProductionPlans::recordStockCount($id); }
            Database::execute('UPDATE school_production_plans SET version = version + 1 WHERE id = ?', [$id]);
            Audit::log($request, 'production_plan_adjusted', 'school_production_plans', $id, null, ['lines' => $changes]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'Quantities saved');
    }

    // PUT /production-plans/{id}/fabrics { fabrics: [{ id, supplier_id?, rate?, po_location_id?, expected_date? }] }
    public function fabrics(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('fabrics', true, 100, 'fabric');
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $rows) {
            $plan = ProductionPlans::plan($id, true);
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('The plan is ' . $plan['status'] . '.');
            foreach ($rows as $i => $r) {
                $ri = new Input($r);
                $d = ['supplier_id' => $ri->int('supplier_id', false, 1), 'rate' => $ri->money('rate', false, true), 'po_location_id' => $ri->int('po_location_id', false, 1), 'expected_date' => $ri->date('expected_date', false, 'Expected')];
                $fid = $ri->int('id', true, 1);
                $ri->done();
                if (!Database::value('SELECT 1 FROM plan_fabrics WHERE id = ? AND plan_id = ?', [$fid, $id])) throw AppException::validation(["fabrics.$i" => 'A fabric is not part of this plan']);
                if ($d['supplier_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ? AND is_supplier = 1 AND is_active = 1', [$d['supplier_id']])) throw AppException::validation(["fabrics.$i.supplier_id" => 'Choose an active supplier']);
                if ($d['po_location_id']) { $l = Stock::location($d['po_location_id']); if (!in_array($l['type'], ['warehouse', 'shop'], true)) throw AppException::validation(["fabrics.$i.po_location_id" => 'Deliver to a warehouse or shop']); }
                Database::update('plan_fabrics', $d, ['id' => $fid]);
            }
            Database::execute('UPDATE school_production_plans SET version = version + 1 WHERE id = ?', [$id]);
            Audit::log($request, 'production_plan_fabrics', 'school_production_plans', $id, null, ['fabrics' => count($rows)]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'Purchase details saved');
    }

    // POST /production-plans/{id}/submit { note? }
    public function submit(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $note) {
            $plan = $this->lockPreparing($id, EditVersion::from($request->body()));
            $lines = ProductionPlans::lines($id);
            $total = array_sum(array_map(fn($l) => ProductionPlans::workingQty($l, false), $lines));
            if (!$lines || $total <= 0) throw AppException::businessRule('The plan has no quantity to approve. Check the patterns, the student strength and the formula.');
            foreach ($lines as $l) {
                if ($l['adjusted_qty'] !== null && trim((string)$l['adjust_reason']) === '') throw AppException::businessRule('Size ' . $l['size'] . ' of ' . $l['pattern_name'] . ' was changed without a reason.');
            }
            $school = (string)Database::value('SELECT name FROM schools WHERE id = ?', [(int)$plan['school_id']]);
            $tooMany = ProductionPlans::tooManyInWork($lines, false);
            $rev = (int)$plan['revision'] + 1;
            $aid = Approvals::request($request, 'production_plan', 'school_production_plan', $id, null,
                "{$plan['plan_no']} · $school {$plan['season']}: " . Stock::many((float)$total, 'piece') . ($rev > 1 ? " (revision $rev" . ($plan['revision_reason'] ? ': ' . $plan['revision_reason'] : '') . ')' : '') . ($note ? " — $note" : '') . ($tooMany ? ' — ' . mb_substr(implode(' ', $tooMany), 0, 200) : ''),
                ['revision' => $rev, 'total' => $total]);
            Database::update('school_production_plans', ['status' => 'pending_approval', 'approval_id' => $aid, 'submitted_by' => (int)$request->user['user_id'], 'submitted_at' => date('Y-m-d H:i:s'),
                'reject_note' => null, 'version' => (int)$plan['version'] + 1], ['id' => $id]);
            Audit::log($request, 'production_plan_submitted', 'school_production_plans', $id, null, ['revision' => $rev, 'total' => $total]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'Sent for approval');
    }

    // POST /production-plans/{id}/revise { reason }
    public function revise(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $reason) {
            $plan = ProductionPlans::plan($id, true);
            if ($plan['status'] !== 'approved') throw AppException::invalidState('Only an approved plan is revised.');
            // The approved figures stay in force (stock, fabric, job cards) until the revision is approved.
            Database::execute('UPDATE plan_lines SET adjusted_for = IF(ABS(approved_qty - proposed_qty) < 0.0005, NULL, COALESCE(adjusted_for, proposed_qty)), adjusted_qty = IF(ABS(approved_qty - proposed_qty) < 0.0005, NULL, approved_qty),
                                      adjust_reason = IF(ABS(approved_qty - proposed_qty) < 0.0005, NULL, COALESCE(adjust_reason, \'As approved\')) WHERE plan_id = ?', [$id]);
            Database::update('school_production_plans', ['status' => 'draft', 'revision_reason' => $reason, 'approval_id' => null, 'version' => (int)$plan['version'] + 1], ['id' => $id]);
            Audit::log($request, 'production_plan_revision_started', 'school_production_plans', $id, null, ['reason' => $reason, 'revision' => (int)$plan['revision'] + 1]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'Revision ' . ((int)$plan['revision'] + 1) . ' started — revision ' . $plan['revision'] . ' stays in force until it is approved');
    }

    // POST /production-plans/{id}/recheck
    public function recheck(Request $request): void
    {
        $id = (int)$request->param('id');
        [$plan, $summary] = Database::transaction(function () use ($request, $id) {
            $plan = ProductionPlans::plan($id, true);
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('The plan is ' . $plan['status'] . '.');
            $beforeLines = ProductionPlans::lines($id, true);
            $beforeById = [];
            foreach ($beforeLines as $bl) {
                $beforeById[(int)$bl['id']] = ['size' => (string)($bl['size'] ?? ''), 'stock_allocated' => (float)$bl['stock_allocated']];
            }
            $beforeFabrics = ProductionPlans::fabricStatus($id);
            $beforeFabReq = round(array_sum(array_column($beforeFabrics, 'required_m')), 3);
            $beforeFabHeld = round(array_sum(array_column($beforeFabrics, 'held_m')), 3);

            if ((int)$plan['revision'] > 0) {
                ProductionPlans::allocateStock($id, true);
                ProductionPlans::computeFabric($id, false);
                ProductionPlans::refreshHolds($id);
                ProductionPlans::refreshTrimHolds($id);
            } else {
                ProductionPlans::allocateStock($id, false);
                ProductionPlans::computeFabric($id, true);
            }
            ProductionPlans::recordStockCount($id);
            Database::execute('UPDATE school_production_plans SET version = version + 1 WHERE id = ?', [$id]);
            Audit::log($request, 'production_plan_rechecked', 'school_production_plans', $id);

            $loaded = self::load($id, $request->user);
            $stockDelta = 0.0;
            $deltaBySize = [];
            foreach ($loaded['lines'] as $al) {
                $prev = $beforeById[(int)$al['id']]['stock_allocated'] ?? 0.0;
                $diff = round((float)$al['stock_allocated'] - $prev, 3);
                if (abs($diff) > 0.0005) {
                    $stockDelta = round($stockDelta + $diff, 3);
                    $sz = trim((string)($al['size'] ?? ''));
                    if ($sz !== '') $deltaBySize[$sz] = round(($deltaBySize[$sz] ?? 0.0) + $diff, 3);
                }
            }
            $afterFabReq = (float)$loaded['totals']['fabric_required'];
            $afterFabHeld = (float)$loaded['totals']['fabric_held'];
            $parts = [];
            if (abs($stockDelta) > 0.0005) {
                $sizes = array_keys(array_filter($deltaBySize, fn($d) => abs($d) > 0.0005));
                $sizeNote = $sizes ? ' (size ' . implode(', ', array_slice($sizes, 0, 4)) . (count($sizes) > 4 ? '…' : '') . ')' : '';
                $parts[] = ($stockDelta > 0 ? Stock::fmt($stockDelta) . ' more in stock' : Stock::fmt(-$stockDelta) . ' fewer in stock') . $sizeNote;
            }
            if (abs($afterFabReq - $beforeFabReq) > 0.0005) {
                $parts[] = 'Fabric needed ' . Stock::fmt($beforeFabReq) . ' → ' . Stock::fmt($afterFabReq) . ' m';
            }
            if (!$parts && abs($afterFabHeld - $beforeFabHeld) > 0.0005) {
                $parts[] = 'Held in hand ' . Stock::fmt($beforeFabHeld) . ' → ' . Stock::fmt($afterFabHeld) . ' m';
            }
            $summary = $parts ? 'Counted again: ' . implode('. ', $parts) . '.' : 'Stock and fabric counted again.';
            $loaded['recheck_summary'] = $summary;
            $loaded['recheck_changes'] = [
                'stock_delta' => $stockDelta,
                'fabric_before_m' => $beforeFabReq,
                'fabric_after_m' => $afterFabReq,
                'held_before_m' => $beforeFabHeld,
                'held_after_m' => $afterFabHeld,
            ];
            return [$loaded, $summary];
        });
        Response::success($plan, $summary);
    }

    // POST /production-plans/{id}/purchase — draft purchase orders for fabric still to buy (confirmed on the PO page).
    public function purchase(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'production_plans.purchase', function () use ($request, $id) {
            $plan = ProductionPlans::plan($id, true);
            if ((int)$plan['revision'] === 0 || in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('Purchase orders are made for an approved plan.');
            $pos = ProductionPlans::generatePurchase($request, $id, false);
            if (!$pos) throw AppException::businessRule('Nothing is left to purchase, or no supplier is chosen for the fabric still to buy.');
            Audit::log($request, 'production_plan_purchase', 'school_production_plans', $id, null, ['pos' => array_column($pos, 'po_no')]);
            return [self::load($id, $request->user) + ['pos' => $pos, 'po' => $pos[0] ?? null], self::draftPoMessage($pos), 201];
        }, true);
    }

    // POST /production-plans/{id}/purchase-trims { supplier_id, location_id, expected_date?, lines: [{ variant_id, qty, rate? }] }
    public function purchaseTrims(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $supplierId = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $locationId = $in->int('location_id', true, 1, PHP_INT_MAX, 'Deliver to');
        $expected = $in->date('expected_date', false, 'Expected date');
        $lines = [];
        foreach ($in->rows('lines', true, 100, 'trim line') as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1, PHP_INT_MAX, 'Trim');
            $qty = $li->num('qty', true, 0.001, 1000000, 'Quantity');
            $rate = $li->money('rate', false, true);
            $in->absorb($li, "lines.$i");
            if ($vid && $qty > 0) $lines[] = ['variant_id' => $vid, 'qty' => $qty, 'rate' => $rate];
        }
        if (!$lines && !$in->errors()) $in->fail('lines', 'Select at least one short trim to purchase');
        $in->done();
        Idempotency::run($request, 'production_plans.purchase_trims', function () use ($request, $id, $supplierId, $locationId, $expected, $lines) {
            $po = ProductionPlans::purchaseTrims($request, $id, $supplierId, $locationId, $expected, $lines);
            return [self::load($id, $request->user) + ['pos' => [$po], 'po' => $po], self::draftPoMessage([$po]), 201];
        }, true);
    }

    // POST /production-plans/{id}/purchase-items { supplier_id?, location_id?, expected_date?, lines: [{ variant_id, qty, rate?, supplier_id?, location_id?, expected_date? }] }
    public function purchaseItems(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $supplierId = $in->int('supplier_id', false, 1, PHP_INT_MAX, 'Supplier');
        $locationId = $in->int('location_id', false, 1, PHP_INT_MAX, 'Deliver to');
        $expected = $in->date('expected_date', false, 'Expected date');
        $lines = [];
        foreach ($in->rows('lines', true, 100, 'item') as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
            $qty = $li->num('qty', true, 0.001, 1000000, 'Quantity');
            $rate = $li->money('rate', false, true);
            $lineSup = $li->int('supplier_id', false, 1, PHP_INT_MAX, 'Supplier');
            $lineLoc = $li->int('location_id', false, 1, PHP_INT_MAX, 'Deliver to');
            $lineEta = $li->date('expected_date', false, 'Expected date');
            if ($supplierId === null && $lineSup === null) $li->fail('supplier_id', 'Choose a supplier');
            if ($locationId === null && $lineLoc === null) $li->fail('location_id', 'Choose a delivery location');
            $in->absorb($li, "lines.$i");
            if ($vid && $qty > 0) {
                $lines[] = [
                    'variant_id' => $vid,
                    'qty' => $qty,
                    'rate' => $rate,
                    'supplier_id' => $lineSup,
                    'location_id' => $lineLoc,
                    'expected_date' => $lineEta,
                ];
            }
        }
        if (!$lines && !$in->errors()) $in->fail('lines', 'Select at least one item to buy');
        $in->done();
        Idempotency::run($request, 'production_plans.purchase_items', function () use ($request, $id, $supplierId, $locationId, $expected, $lines) {
            $res = ProductionPlans::purchaseItems($request, $id, $supplierId, $locationId, $expected, $lines);
            return [self::load($id, $request->user) + $res, self::draftPoMessage($res['pos']), 201];
        }, true);
    }

    private static function draftPoMessage(array $pos): string
    {
        $nos = array_column($pos, 'po_no');
        if (count($nos) === 1) {
            return 'Draft ' . $nos[0] . ' made. Confirm it to place the order.';
        }
        return 'Draft ' . implode(', ', $nos) . ' made. Confirm them to place the orders.';
    }

    // POST /production-plans/{id}/link-po { po_line_id } — an open PO line of the same fabric now counts for the plan.
    public function linkPo(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $lineId = $in->int('po_line_id', true, 1, PHP_INT_MAX, 'PO line');
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $lineId) {
            $plan = ProductionPlans::plan($id, true);
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('The plan is ' . $plan['status'] . '.');
            $pl = Database::fetch("SELECT pl.*, p.po_no, p.status FROM purchase_order_lines pl JOIN purchase_orders p ON p.id = pl.po_id WHERE pl.id = ? FOR UPDATE", [$lineId]);
            if (!$pl) throw AppException::notFound('PO line');
            if ($pl['plan_fabric_id'] !== null) throw AppException::conflict($pl['po_no'] . ' is already counted for a school job card.');
            if (!in_array($pl['status'], ['ordered', 'part_received'], true)) throw AppException::invalidState($pl['po_no'] . ' is not open.');
            $f = Database::fetch('SELECT id FROM plan_fabrics WHERE plan_id = ? AND fabric_variant_id = ?', [$id, (int)$pl['variant_id']]);
            if (!$f) throw AppException::businessRule('The plan does not need that fabric.');
            Database::execute('UPDATE purchase_order_lines SET plan_fabric_id = ? WHERE id = ?', [(int)$f['id'], $lineId]);
            Audit::log($request, 'production_plan_po_linked', 'school_production_plans', $id, null, ['po' => $pl['po_no'], 'line' => $lineId]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'The PO now counts for the plan');
    }

    // GET /production-plans/{id}/release-suggestion?source_location_id=
    public function suggestion(Request $request): void
    {
        $id = (int)$request->param('id');
        ProductionPlans::plan($id);
        $src = (int)$request->query('source_location_id', 0) ?: (ProductionPlans::warehouses()[0] ?? 0);
        if (!$src) throw AppException::validation(['source_location_id' => 'Choose where the fabric is issued from']);
        Scope::assert($request, $src, 'the fabric source');
        Response::success([
            'source_location_id' => $src,
            'lines' => ProductionPlans::suggest($id, $src),
            'unit_by_pattern' => ProductionPlans::defaultUnits($id),
            'job_rate_by_pattern' => ProductionPlans::defaultJobRates($id),
            'units' => ProductionPlans::unitKinds(),
        ]);
    }

    // POST /production-plans/{id}/release (Idempotency-Key)
    public function release(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $unitByPattern = [];
        $rawUnits = $in->raw('unit_by_pattern');
        if ($rawUnits !== null) {
            if (!is_array($rawUnits)) {
                $in->fail('unit_by_pattern', 'Give unit_by_pattern as an object mapping pattern_id to unit_location_id');
            } else {
                foreach ($rawUnits as $pidKey => $uidVal) {
                    $pid = filter_var($pidKey, FILTER_VALIDATE_INT);
                    if ($pid === false || $pid < 1) {
                        $in->fail("unit_by_pattern.$pidKey", 'Invalid pattern id');
                        continue;
                    }
                    if ($uidVal === null || $uidVal === '') continue;
                    $uid = filter_var($uidVal, FILTER_VALIDATE_INT);
                    if ($uid === false || $uid < 1) {
                        $in->fail("unit_by_pattern.$pidKey", 'Choose an active production / job-work unit');
                        continue;
                    }
                    $unitByPattern[(int)$pid] = (int)$uid;
                }
            }
        }
        $rateByPattern = [];
        $rawRates = $in->raw('job_rate_by_pattern');
        if ($rawRates !== null) {
            if (!is_array($rawRates)) {
                $in->fail('job_rate_by_pattern', 'Give job_rate_by_pattern as an object mapping pattern_id to rate');
            } else {
                foreach ($rawRates as $pidKey => $rateVal) {
                    $pid = filter_var($pidKey, FILTER_VALIDATE_INT);
                    if ($pid === false || $pid < 1) {
                        $in->fail("job_rate_by_pattern.$pidKey", 'Invalid pattern id');
                        continue;
                    }
                    if ($rateVal === null || $rateVal === '') {
                        $rateByPattern[(int)$pid] = null;
                        continue;
                    }
                    if (!is_numeric($rateVal) || (float)$rateVal < 0 || (float)$rateVal > 10000000) {
                        $in->fail("job_rate_by_pattern.$pidKey", 'Enter a valid job-work rate');
                        continue;
                    }
                    $rateByPattern[(int)$pid] = round((float)$rateVal, 2);
                }
            }
        }
        $unitLocationId = $in->int('unit_location_id', !$unitByPattern, 1, PHP_INT_MAX, 'Unit');
        $h = [
            'unit_location_id' => $unitLocationId,
            'unit_by_pattern' => $unitByPattern,
            'job_rate_by_pattern' => $rateByPattern,
            'source_location_id' => $in->int('source_location_id', true, 1, PHP_INT_MAX, 'Fabric from'),
            'receipt_location_id' => $in->int('receipt_location_id', true, 1, PHP_INT_MAX, 'Finished goods to'),
            'start_date' => $in->date('start_date', false, 'Start date') ?? date('Y-m-d'),
            'due_date' => $in->date('due_date', false, 'Due date'),
            'expected_return_date' => $in->date('expected_return_date', false, 'Expected return'),
            'priority' => $in->enum('priority', ['normal', 'high', 'urgent'], false, 'normal'),
            'instructions' => $in->str('instructions', false, 1000),
            'job_rate' => $in->money('job_rate', false, true),
        ];
        $qty = [];
        foreach ($in->rows('lines', true, 1000, 'line') as $i => $r) {
            $ri = new Input($r);
            $lid = $ri->int('plan_line_id', true, 1, PHP_INT_MAX, 'Line');
            $q = $ri->num('qty', false, 0, 1000000, 'Pieces') ?? 0.0;
            $in->absorb($ri, "lines.$i");
            if ($lid && $q > 0) $qty[$lid] = ($qty[$lid] ?? 0) + $q;
        }
        $in->done();
        Idempotency::run($request, 'production_plans.release', function () use ($request, $id, $h, $qty) {
            $plan = ProductionPlans::plan($id, true);
            if ((int)$plan['revision'] === 0) throw AppException::invalidState('Work cards are released from an approved plan.');
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('The plan is ' . $plan['status'] . '.');
            $made = ProductionPlans::release($request, $plan, $h, $qty);
            Database::execute('UPDATE school_production_plans SET version = version + 1 WHERE id = ?', [$id]);
            $nos = array_map(fn($w) => (string)Database::value('SELECT wo_no FROM work_orders WHERE id = ?', [$w]), $made);
            return [self::load($id, $request->user), 'Released ' . Stock::many((float)array_sum($qty), 'piece') . ' on ' . implode(', ', $nos), 201];
        }, true);
    }

    // POST /production-plans/{id}/close { note }
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $note) {
            $plan = ProductionPlans::plan($id, true);
            if ($plan['status'] !== 'approved') throw AppException::invalidState('Only an approved plan is closed.');
            $completed = ProductionPlans::completedByLine($id);
            $pending = array_sum(array_map(fn($l) => ProductionPlans::pendingQty($l, $completed[(int)$l['id']] ?? 0), ProductionPlans::lines($id)));
            if ($pending > 0 && !$note) throw AppException::validation(['note' => Stock::many((float)$pending, 'piece was', 'pieces were') . ' never released. Say why the job card is closed.']);
            ProductionPlans::letGo($id);
            Database::update('school_production_plans', ['status' => 'closed', 'close_note' => $note, 'version' => (int)$plan['version'] + 1], ['id' => $id]);
            Audit::log($request, 'production_plan_closed', 'school_production_plans', $id, null, ['note' => $note, 'never_released' => $pending]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'School job card closed. The stock and fabric it held are free again. Its work cards carry on.');
    }

    // POST /production-plans/{id}/cancel { reason }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $plan = Database::transaction(function () use ($request, $id, $reason) {
            $plan = ProductionPlans::plan($id, true);
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('The plan is already ' . $plan['status'] . '.');
            if (Database::value("SELECT 1 FROM work_orders WHERE plan_id = ? AND status <> 'cancelled' LIMIT 1", [$id])) throw AppException::businessRule('Work cards are released from this plan. Close it instead.');
            if ($plan['status'] === 'pending_approval' && $plan['approval_id']) {
                Database::execute("UPDATE approval_requests SET status = 'cancelled', decided_at = NOW(), decision_note = ? WHERE id = ? AND status = 'pending_approval'", ['Plan cancelled: ' . $reason, (int)$plan['approval_id']]);
            }
            ProductionPlans::letGo($id);
            Database::update('school_production_plans', ['status' => 'cancelled', 'close_note' => $reason, 'version' => (int)$plan['version'] + 1], ['id' => $id]);
            Audit::log($request, 'production_plan_cancelled', 'school_production_plans', $id, null, ['reason' => $reason]);
            return self::load($id, $request->user);
        });
        Response::success($plan, 'School job card cancelled');
    }

    // ── Approval kind production_plan (services/Approvals.php) ──────────────

    public static function onApproved(Request $request, array $row): void
    {
        ProductionPlans::onApproved($request, $row);
    }

    public static function onRejected(Request $request, array $row): void
    {
        ProductionPlans::onRejected($request, $row);
    }

    // ── Reading ─────────────────────────────────────────────────────────────

    /** @return array{header: array, patterns: ?array} */
    private static function read(array $body, ?array $old, bool $forPreview = false): array
    {
        $in = new Input($body);
        $school = $old ? (int)$old['school_id'] : $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $season = $old ? (string)$old['season'] : $in->str('season', true, 20, 'Season');
        if ($old && ((isset($body['school_id']) && (int)$body['school_id'] !== $school) || (isset($body['season']) && (string)$body['season'] !== $season))) throw AppException::invalidState('School and season identify this plan. Create a new plan for a different school or season.');
        $h = [
            'title' => $in->has('title') ? $in->str('title', false, 120) : ($old['title'] ?? null),
            'agreement_id' => $in->has('agreement_id') ? $in->int('agreement_id', false, 1) : ($old['agreement_id'] ?? null),
            'formula_id' => $in->int('formula_id', false, 1) ?? ($old ? (int)$old['formula_id'] : (int)Database::value('SELECT id FROM planning_formulas WHERE is_default = 1 AND is_active = 1 ORDER BY id LIMIT 1')),
            'buffer_pct' => $in->num('buffer_pct', false, 0, 500, 'Buffer %') ?? ($old ? (float)$old['buffer_pct'] : null),
            'growth_pct' => $in->num('growth_pct', false, -100, 500, 'Growth %') ?? ($old ? (float)$old['growth_pct'] : 0.0),
            'extra_qty' => $in->num('extra_qty', false, 0, 100000, 'Extra pieces') ?? ($old ? (float)$old['extra_qty'] : 0.0),
            'extra_students' => $in->int('extra_students', false, 0, 100000, 'Extra students') ?? ($old ? (int)$old['extra_students'] : 0),
            'needed_by' => $in->has('needed_by') ? $in->date('needed_by', false, 'Needed by') : ($old['needed_by'] ?? null),
            'history_season' => $in->has('history_season') ? $in->str('history_season', false, 20) : ($old['history_season'] ?? null),
            'history_from' => $in->has('history_from') ? $in->date('history_from', false, 'Sales from') : ($old['history_from'] ?? null),
            'history_to' => $in->has('history_to') ? $in->date('history_to', false, 'Sales to') : ($old['history_to'] ?? null),
            'sales_from' => $in->has('sales_from') ? $in->date('sales_from', false, 'Sales to the school count from') : ($old['sales_from'] ?? null),
            'notes' => $in->has('notes') ? $in->str('notes', false, 500) : ($old['notes'] ?? null),
        ];
        $locs = $in->has('stock_location_ids') ? $in->ids('stock_location_ids', false, 50, 'Locations') : null;
        $patternRows = $in->has('patterns') ? $in->rows('patterns', false, 100, 'pattern') : null;
        $in->done();
        if (!$old) {
            $season = (string)ProductionPlans::normaliseSeason((string)$season);
            if (preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) {
                throw AppException::validation(['season' => 'Write the season as years, like 2027-28']);
            }
            if (!Database::value('SELECT 1 FROM schools WHERE id = ?', [$school])) throw AppException::validation(['school_id' => 'School not found']);
            $h['school_id'] = $school;
            $h['season'] = $season;
            if (!$forPreview) {
                $open = Database::value("SELECT plan_no FROM school_production_plans WHERE school_id = ? AND season = ? AND status NOT IN ('closed','cancelled') LIMIT 1", [$school, $season]);
                if ($open) throw AppException::conflict("School job card $open is already open for this school and season. Revise it instead of making another.");
            }
            if ($h['history_season'] !== null && $h['history_season'] !== '') {
                $h['history_season'] = ProductionPlans::normaliseSeason((string)$h['history_season']);
            }
            $h['history_season'] ??= ProductionPlans::previousSeason($season);
            [$from, $to] = ProductionPlans::historyWindow($season);
            $h['history_from'] ??= $from;
            $h['history_to'] ??= $to;
        } elseif ($h['history_season'] !== null && $h['history_season'] !== '') {
            $h['history_season'] = ProductionPlans::normaliseSeason((string)$h['history_season']);
        }
        if (!$h['formula_id'] || !Database::value('SELECT 1 FROM planning_formulas WHERE id = ? AND is_active = 1', [$h['formula_id']])) throw AppException::validation(['formula_id' => 'Choose an active planning formula']);
        if ($h['agreement_id']) {
            $a = Database::fetch('SELECT school_id, buffer_pct FROM school_agreements WHERE id = ?', [$h['agreement_id']]);
            if (!$a || (int)$a['school_id'] !== $school) throw AppException::validation(['agreement_id' => 'Choose an agreement of this school']);
            $h['buffer_pct'] ??= (float)$a['buffer_pct'];
        }
        $h['buffer_pct'] ??= 0.0;
        if ($h['history_from'] && $h['history_to'] && $h['history_to'] < $h['history_from']) throw AppException::validation(['history_to' => 'The sales window ends before it starts']);
        if ($locs !== null) {
            foreach ($locs as $l) if (!(int)Stock::location($l)['tracks_stock']) throw AppException::validation(['stock_location_ids' => Stock::location($l)['name'] . ' does not hold stock']);
            $h['stock_location_ids'] = $locs ? implode(',', $locs) : null;
        }
        $patterns = null;
        if ($patternRows !== null) {
            $patterns = [];
            foreach ($patternRows as $i => $r) {
                $ri = new Input($r);
                $p = ['pattern_id' => $ri->int('pattern_id', true, 1, PHP_INT_MAX, 'Pattern'), 'sets' => $ri->num('sets', false, 0, 20, 'Sets per student'),
                      'buffer_pct' => $ri->num('buffer_pct', false, 0, 500), 'growth_pct' => $ri->num('growth_pct', false, -100, 500), 'extra_qty' => $ri->num('extra_qty', false, 0, 100000),
                      'priority' => $ri->int('priority', false, 1, 999)];
                $ri->done();
                $pat = Database::fetch('SELECT id, school_id, sets_per_student, priority, is_active, code FROM patterns WHERE id = ?', [$p['pattern_id']]);
                if (!$pat) throw AppException::validation(["patterns.$i" => 'Pattern not found']);
                if ($pat['school_id'] !== null && (int)$pat['school_id'] !== $school) throw AppException::validation(["patterns.$i" => 'Pattern ' . $pat['code'] . ' belongs to another school']);
                $p['sets'] ??= (float)$pat['sets_per_student'];
                $p['priority'] ??= (int)$pat['priority'];
                $patterns[$p['pattern_id']] = $p;
            }
            $patterns = array_values($patterns);
        }
        return ['header' => $h, 'patterns' => $patterns];
    }

    /** The school's active patterns (including applicable generic ones) that say which classes wear them. */
    private static function defaultPatterns(array $h): array
    {
        return ProductionPlans::defaultPatterns((int)$h['school_id'], (string)($h['season'] ?? ''));
    }

    private static function writePatterns(int $planId, array $patterns): void
    {
        $keep = array_column($patterns, 'pattern_id');
        $used = array_map('intval', Database::fetchColumn('SELECT DISTINCT pattern_id FROM plan_lines WHERE plan_id = ? AND (approved_qty > 0 OR released_qty > 0)', [$planId]));
        foreach (array_diff($used, $keep) as $pid) throw AppException::businessRule('Pattern ' . Database::value('SELECT code FROM patterns WHERE id = ?', [$pid]) . ' is in the approved plan, so it stays. Set its quantities to the pieces already made instead.');
        Database::execute('DELETE FROM plan_patterns WHERE plan_id = ?' . ($keep ? ' AND pattern_id NOT IN (' . Database::placeholders($keep) . ')' : ''), array_merge([$planId], $keep));
        foreach ($patterns as $p) {
            Database::execute('INSERT INTO plan_patterns (plan_id, pattern_id, sets, buffer_pct, growth_pct, extra_qty, priority) VALUES (?, ?, ?, ?, ?, ?, ?)
                               ON DUPLICATE KEY UPDATE sets = VALUES(sets), buffer_pct = VALUES(buffer_pct), growth_pct = VALUES(growth_pct), extra_qty = VALUES(extra_qty), priority = VALUES(priority)',
                [$planId, $p['pattern_id'], $p['sets'], $p['buffer_pct'], $p['growth_pct'], $p['extra_qty'], $p['priority']]);
        }
    }

    /** The plan locked, and still being prepared (a draft, or a revision being prepared). */
    private function lockPreparing(int $id, ?int $loaded): array
    {
        $plan = ProductionPlans::plan($id, true);
        EditVersion::assert($plan, $loaded, 'Plan ' . $plan['plan_no']);
        if (!in_array($plan['status'], self::PREPARING, true)) {
            throw AppException::invalidState($plan['status'] === 'pending_approval' ? 'The plan is waiting for approval. Ask the approver to reject it to change it.' : 'An approved plan is changed by starting a revision.');
        }
        return $plan;
    }

    // ── The plan page ───────────────────────────────────────────────────────

    public static function load(int $id, ?array $user = null): array
    {
        $p = Database::fetch('SELECT sp.*, s.name AS school_name, s.code AS school_code, f.name AS formula_name, f.expression AS formula_expression,
                                     a.agreement_no, a.start_date AS agreement_start_date, a.end_date AS agreement_end_date,
                                     u.name AS created_by_name, su.name AS submitted_by_name, au.name AS approved_by_name, pb.batch_no
                                FROM school_production_plans sp JOIN schools s ON s.id = sp.school_id JOIN planning_formulas f ON f.id = sp.formula_id
                                LEFT JOIN school_agreements a ON a.id = sp.agreement_id LEFT JOIN users u ON u.user_id = sp.created_by
                                LEFT JOIN users su ON su.user_id = sp.submitted_by LEFT JOIN users au ON au.user_id = sp.approved_by
                                LEFT JOIN production_batches pb ON pb.id = sp.batch_id WHERE sp.id = ?', [$id]);
        if (!$p) throw AppException::notFound('School job card');
        $plan = Cast::row($p, ['buffer_pct', 'growth_pct', 'extra_qty'], [], ['school_id', 'formula_id', 'agreement_id', 'revision', 'approval_id', 'batch_id', 'submitted_by', 'approved_by', 'created_by']);
        $inForce = (int)$p['revision'] > 0;
        $plan['sales_from_used'] = ProductionPlans::salesFrom($p);
        $plan['stock_locations'] = array_map(fn($l) => ['id' => $l, 'name' => Stock::location($l)['name']], ProductionPlans::stockLocations($p));
        $plan['stock_location_ids'] = $p['stock_location_ids'] ? array_map('intval', explode(',', (string)$p['stock_location_ids'])) : [];
        $defaultUnits = ProductionPlans::defaultUnits($id);
        $plan['default_unit_by_pattern'] = $defaultUnits;
        $plan['patterns'] = array_map(fn($pt) => $pt + ['default_unit_location_id' => $defaultUnits[$pt['pattern_id']] ?? null], Cast::rows(Database::fetchAll(
            'SELECT pp.*, pt.code, pt.name, pt.item_id, i.name AS item_name, (SELECT COUNT(*) FROM pattern_groups g WHERE g.pattern_id = pt.id) AS groups_count
               FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id JOIN items i ON i.id = pt.item_id WHERE pp.plan_id = ? ORDER BY pp.priority, pp.id', [$id]),
            ['sets', 'buffer_pct', 'growth_pct', 'extra_qty'], [], ['pattern_id', 'item_id', 'priority', 'groups_count']));

        // GA1-20: per-plan-line stage progress, rejected, rework pending and scrap from linked work cards.
        $lineStats = [];
        foreach (Database::fetchAll(
            "SELECT wl.plan_line_id, COALESCE(SUM(wl.rejected_qty), 0) AS rejected_qty,
                    COALESCE(SUM(GREATEST(wl.rework_qty - wl.rework_done, 0)), 0) AS rework_pending_qty,
                    COALESCE(SUM(wl.scrap_pcs), 0) AS scrap_qty
               FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
              WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wl.plan_line_id IS NOT NULL
              GROUP BY wl.plan_line_id",
            [$id]
        ) as $ls) {
            $lineStats[(int)$ls['plan_line_id']] = [
                'rejected_qty' => round((float)$ls['rejected_qty'], 3),
                'rework_pending_qty' => round((float)$ls['rework_pending_qty'], 3),
                'scrap_qty' => round((float)$ls['scrap_qty'], 3),
            ];
        }
        $lineStages = [];
        foreach (Database::fetchAll(
            "SELECT wl.plan_line_id, sl.stage, COALESCE(SUM(sl.qty), 0) AS q
               FROM wo_stage_lines sl
               JOIN work_order_lines wl ON wl.wo_id = sl.wo_id AND wl.variant_id = sl.variant_id
               JOIN work_orders w ON w.id = wl.wo_id
              WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wl.plan_line_id IS NOT NULL
              GROUP BY wl.plan_line_id, sl.stage",
            [$id]
        ) as $st) {
            $lineStages[(int)$st['plan_line_id']][$st['stage']] = round((float)$st['q'], 3);
        }

        $completed = ProductionPlans::completedByLine($id);
        $rawLines = ProductionPlans::lines($id);
        $lineFabrics = ProductionPlans::lineFabrics($id, $rawLines);
        $stockLocs = ProductionPlans::stockLocations($p);
        $quarByVar = ProductionPlans::quarantineByVariant(array_column($rawLines, 'variant_id'), $stockLocs);
        $lines = [];
        foreach ($rawLines as $l) {
            $lid = (int)$l['id'];
            $calc = $l['calc'] ? json_decode((string)$l['calc'], true) : null;
            $done = round($completed[$lid] ?? 0, 3);
            $stMap = $lineStages[$lid] ?? [];
            $lines[] = [
                'id' => $lid, 'pattern_id' => (int)$l['pattern_id'], 'pattern_code' => $l['pattern_code'], 'pattern_name' => $l['pattern_name'], 'group_id' => (int)$l['group_id'],
                'group_label' => $l['group_label'], 'gender' => $l['gender'], 'item_id' => (int)$l['item_id'], 'variant_id' => (int)$l['variant_id'], 'size' => $l['size'],
                'students' => (int)$l['students'], 'last_year' => (float)$l['last_year'], 'share' => (float)$l['share'], 'calc' => $calc,
                'proposed_qty' => (float)$l['proposed_qty'], 'adjusted_qty' => $l['adjusted_qty'] !== null ? (float)$l['adjusted_qty'] : null, 'adjust_reason' => $l['adjust_reason'],
                'working_qty' => ProductionPlans::workingQty($l, false), 'approved_qty' => (float)$l['approved_qty'],
                'stock_available' => (float)$l['stock_available'], 'stock_allocated' => (float)$l['stock_allocated'], 'stock_served' => (float)$l['stock_served'],
                'stock_preparation' => (float)($l['stock_preparation'] ?? 0),
                'stock_quarantine' => $quarByVar[(int)$l['variant_id']] ?? 0.0,
                'surplus' => (float)$l['surplus'], 'to_make' => (float)$l['to_make'],
                'fabric_variant_id' => $l['fabric_variant_id'] !== null ? (int)$l['fabric_variant_id'] : null, 'metres_per_pc' => $l['metres_per_pc'] !== null ? (float)$l['metres_per_pc'] : null,
                'required_m' => (float)$l['required_m'], 'fabrics' => $lineFabrics[$lid] ?? [], 'released_qty' => (float)$l['released_qty'], 'completed_qty' => $done,
                'pending_release' => ProductionPlans::pendingQty($l, $done),
                'in_production' => round(max(0.0, (float)$l['released_qty'] - $done), 3),
                'rejected_qty' => $lineStats[$lid]['rejected_qty'] ?? 0.0,
                'rework_pending_qty' => $lineStats[$lid]['rework_pending_qty'] ?? 0.0,
                'scrap_qty' => $lineStats[$lid]['scrap_qty'] ?? 0.0,
                'stage_progress' => [
                    'cutting' => $stMap['cutting'] ?? 0.0,
                    'stitching' => $stMap['stitching'] ?? 0.0,
                    'finishing' => $stMap['finishing'] ?? 0.0,
                    'qc' => $stMap['qc'] ?? 0.0,
                    'packed' => $stMap['packed'] ?? 0.0,
                ],
            ];
        }
        $plan['lines'] = $lines;
        $planChecks = ProductionPlans::readiness((int)$p['school_id'], (string)$p['season'], $p);
        $plan['readiness'] = !$lines ? $planChecks : null;
        $plan['uniform_coverage'] = $planChecks['uniform_coverage'];
        $plan['wearer_mismatches'] = $planChecks['wearer_mismatches'];
        $plan['wearer_missing'] = $planChecks['wearer_missing'];
        $plan['class_range_warnings'] = $planChecks['class_range_warnings'];
        $plan['fabric_mismatches'] = $planChecks['fabric_mismatches'];
        $plan['wearer_quota_audit'] = ProductionPlans::wearerQuotaAudit($p, $rawLines);

        $storedFp = $p['stock_fingerprint'] !== null && $p['stock_fingerprint'] !== '' ? (string)$p['stock_fingerprint'] : null;
        $currentFp = (!in_array($p['status'], ['closed', 'cancelled'], true) && $rawLines)
            ? ProductionPlans::stockFingerprint($p, $rawLines)
            : $storedFp;
        $plan['stock_fingerprint'] = $storedFp;
        $plan['current_stock_fingerprint'] = $currentFp;
        $plan['stock_counted_at'] = $p['stock_counted_at'] ?? null;
        // A card counted before fingerprints existed has none stored: it counts as stale, so it is counted again once.
        $plan['stock_stale'] = !in_array($p['status'], ['closed', 'cancelled'], true) && $rawLines && $storedFp !== $currentFp;

        $plan['fabrics'] = ProductionPlans::fabricStatus($id);
        $plan['patterns'] = ProductionPlans::enrichPatterns($plan['patterns'], $lines, $plan['fabrics'], (int)$p['school_id'], $inForce, (string)$p['season']);
        $plan['trims'] = ProductionPlans::trimStatus($id);
        $plan['bought_items'] = in_array($p['status'], ['closed', 'cancelled'], true) ? [] : ProductionPlans::boughtItems($p);
        $plan['requisitions'] = Cast::rows(Database::fetchAll(
            "SELECT id, req_no, status, needed_by
               FROM purchase_requisitions
              WHERE plan_id = ? AND status <> 'cancelled'
              ORDER BY id DESC",
            [$id]
        ), [], [], ['id']);
        $poMap = [];
        $planNoRe = '/(?<![A-Za-z0-9-])' . preg_quote((string)$p['plan_no'], '/') . '(?![A-Za-z0-9-])/';
        foreach (Database::fetchAll(
            "SELECT DISTINCT po.id, po.po_no, po.status, po.expected_date, po.notes, s.name AS supplier_name,
                    (pf.plan_id = ? OR pl.plan_id = ? OR pr.plan_id = ?) AS direct_link
               FROM purchase_orders po
               JOIN parties s ON s.id = po.supplier_id
               LEFT JOIN purchase_order_lines pl ON pl.po_id = po.id
               LEFT JOIN plan_fabrics pf ON pf.id = pl.plan_fabric_id
               LEFT JOIN purchase_requisition_lines rl ON rl.id = pl.requisition_line_id
               LEFT JOIN purchase_requisitions pr ON pr.id = rl.requisition_id
              WHERE po.status <> 'cancelled'
                AND (pf.plan_id = ? OR pl.plan_id = ? OR pr.plan_id = ? OR po.notes LIKE ?)
              ORDER BY po.id DESC",
            [$id, $id, $id, $id, $id, $id, '%' . $p['plan_no'] . '%']
        ) as $poRow) {
            if (!(int)$poRow['direct_link'] && !preg_match($planNoRe, (string)($poRow['notes'] ?? ''))) {
                continue;
            }
            $poMap[(int)$poRow['id']] = [
                'id' => (int)$poRow['id'],
                'po_no' => $poRow['po_no'],
                'status' => $poRow['status'],
                'expected_date' => $poRow['expected_date'],
                'supplier_name' => $poRow['supplier_name'],
            ];
        }
        $plan['purchase_orders'] = array_values($poMap);

        // Stock counted at approval that is no longer there (sold or moved since): the planner rechecks.
        // A1-8: subtract this plan's own completed pieces at each receipt location so new output does not hide lost stock.
        $warnings = [];
        if ($inForce && !in_array($p['status'], ['closed', 'cancelled'], true)) {
            $alloc = [];
            foreach (Database::fetchAll('SELECT variant_id, SUM(qty) AS q FROM plan_stock_allocations WHERE plan_id = ? GROUP BY variant_id', [$id]) as $a) $alloc[(int)$a['variant_id']] = (float)$a['q'];
            $completedByLoc = ProductionPlans::completedByVariantLocation($id);
            foreach ($alloc as $vid => $q) {
                $freeByLoc = array_map(fn($b) => round($b['ready'] + $b['preparation'], 3), ProductionPlans::countedBuckets($p, $vid));
                $locs = array_keys($freeByLoc);
                $othersByLoc = ProductionPlans::otherAllocations($id, $vid);
                $usable = 0.0;
                foreach ($locs as $loc) {
                    $fLoc = $freeByLoc[$loc] ?? 0.0;
                    $oLoc = $othersByLoc[$loc] ?? 0.0;
                    $ownLoc = $completedByLoc[$vid][$loc] ?? 0.0;
                    $usable = round($usable + max(0.0, $fLoc - $oLoc - $ownLoc), 3);
                }
                $gone = round($q - $usable, 3);
                if ($gone > 0.0005) $warnings[] = Stock::variant($vid)['label'] . ': ' . Stock::fmt($gone) . ' of the ' . Stock::fmt($q) . ' pieces counted from stock are no longer free. Recheck stock to make them instead.';
            }
            $shortTrimsNow = array_values(array_filter($plan['trims'], fn($tr) => $tr['short_now_qty'] > 0));
            if ($shortTrimsNow) {
                $preview = implode(', ', array_map(fn($tr) => $tr['label'] . ' (' . Stock::fmt($tr['short_now_qty']) . ' ' . $tr['uom'] . ')', array_slice($shortTrimsNow, 0, 3)));
                if (count($shortTrimsNow) > 3) $preview .= ' +' . (count($shortTrimsNow) - 3) . ' more';
                $warnings[] = 'Trims short at warehouse for pending work cards: ' . $preview . '. Requisition or order trims before releasing.';
            }
        }
        foreach ($lines as $l) if ($l['fabric_variant_id'] === null && $l['to_make'] > 0) $warnings[] = $l['pattern_name'] . ' size ' . $l['size'] . ' has no cutting standard, so its fabric is not counted. Set it on the pattern.';
        if (!in_array($p['status'], ['closed', 'cancelled'], true)) {
            foreach ($planChecks['fabric_mismatches'] as $fm) $warnings[] = $fm['message'];
        }
        if (!Database::value('SELECT 1 FROM school_strength WHERE school_id = ? AND season = ? LIMIT 1', [(int)$p['school_id'], $p['season']])) $warnings[] = 'No student strength is entered for ' . $p['season'] . '. Enter it under Schools → Student strength.';
        foreach ($plan['patterns'] as $pt) if (!$pt['groups_count']) $warnings[] = 'Pattern ' . $pt['code'] . ' says no classes or sizes, so it makes no lines. Set its class groups.';
        foreach ($lines as $l) if (!empty($l['calc']['error'])) { $warnings[] = 'The formula could not be worked out: ' . $l['calc']['error']; break; }
        if (!in_array($p['status'], ['closed', 'cancelled'], true)) {
            foreach ($lines as $l) foreach ($l['calc']['notes'] ?? [] as $note) $warnings[] = $note;
            foreach (ProductionPlans::tooManyInWork($rawLines, $p['status'] === 'approved') as $c) $warnings[] = $c;
            foreach (ProductionPlans::stockElsewhere($p, $rawLines) as $c) $warnings[] = $c;
            foreach (ProductionPlans::aboutPieces($p, $rawLines) as $c) $warnings[] = $c;
            if (!$plan['wearer_quota_audit']) foreach (ProductionPlans::inputChanges($p, $rawLines) as $c) $warnings[] = $c;
        }
        $plan['warnings'] = array_values(array_unique($warnings));
        foreach ($plan['fabrics'] as $f) if ($f['held_recorded_m'] > $f['held_m'] + 0.0005) $plan['warnings'][] = $f['label'] . ': ' . Stock::fmt($f['held_recorded_m'] - $f['held_m']) . ' m of the recorded hold is no longer free. Held in hand and the shortage use current stock. Recheck stock to refresh the hold.';

        $plan['work_orders'] = Cast::rows(Database::fetchAll(
            "SELECT w.id, w.wo_no, w.status, w.work_type, w.job_rate, w.current_stage, w.planned_pcs, w.planned_metres, w.start_date, w.due_date, w.expected_return_date,
                    w.pattern_id, w.pattern_name, w.unit_location_id, ul.name AS unit_name,
                    (w.status NOT IN ('completed','closed','cancelled') AND w.due_date IS NOT NULL AND w.due_date < CURDATE()) AS is_overdue,
                    (SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs,
                    (SELECT COALESCE(SUM(rejected_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS rejected_pcs,
                    (SELECT COALESCE(SUM(GREATEST(rework_qty - rework_done, 0)), 0) FROM work_order_lines WHERE wo_id = w.id) AS rework_pending_pcs,
                    (SELECT COALESCE(SUM(rework_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS rework_total_pcs,
                    (SELECT COALESCE(SUM(seconds_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS seconds_pcs,
                    (SELECT COALESCE(SUM(scrap_pcs), 0) FROM work_order_lines WHERE wo_id = w.id) AS scrap_pcs,
                    (SELECT COALESCE(SUM(open_qty), 0) FROM wo_reservations WHERE wo_id = w.id AND kind = 'fabric') AS fabric_reserved
               FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id WHERE w.plan_id = ? ORDER BY w.id DESC", [$id]),
            ['planned_pcs', 'planned_metres', 'job_rate', 'good_pcs', 'rejected_pcs', 'rework_pending_pcs', 'rework_total_pcs', 'seconds_pcs', 'scrap_pcs', 'fabric_reserved'], ['is_overdue'], ['id', 'pattern_id', 'unit_location_id']);
        if ($plan['work_orders']) {
            $woIds = array_column($plan['work_orders'], 'id');
            $byWo = [];
            foreach (Cast::rows(Database::fetchAll(
                'SELECT wl.wo_id, wl.variant_id, v.size, wl.planned_qty, wl.good_qty, wl.plan_line_id, g.label AS group_label
                   FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id
                   LEFT JOIN plan_lines pl ON pl.id = wl.plan_line_id LEFT JOIN pattern_groups g ON g.id = pl.group_id
                  WHERE wl.wo_id IN (' . Database::placeholders($woIds) . ') ORDER BY v.sort_order, v.id',
                $woIds), ['planned_qty', 'good_qty'], [], ['wo_id', 'variant_id', 'plan_line_id']) as $wl) {
                $wid = $wl['wo_id'];
                unset($wl['wo_id']);
                $byWo[$wid][] = $wl;
            }
            $woStages = [];
            foreach (Database::fetchAll(
                'SELECT wo_id, stage, COALESCE(SUM(qty), 0) AS q FROM wo_stage_lines WHERE wo_id IN (' . Database::placeholders($woIds) . ') GROUP BY wo_id, stage',
                $woIds
            ) as $ws) {
                $woStages[(int)$ws['wo_id']][$ws['stage']] = round((float)$ws['q'], 3);
            }
            foreach ($plan['work_orders'] as &$wo) {
                $wo['sizes'] = $byWo[$wo['id']] ?? [];
                $ws = $woStages[$wo['id']] ?? [];
                $wo['stage_progress'] = [
                    'cutting' => $ws['cutting'] ?? 0.0,
                    'stitching' => $ws['stitching'] ?? 0.0,
                    'finishing' => $ws['finishing'] ?? 0.0,
                    'qc' => $ws['qc'] ?? 0.0,
                    'packed' => $ws['packed'] ?? 0.0,
                ];
            }
            unset($wo);
        }
        $plan['revisions'] = array_map(function ($r) {
            $r['lines'] = json_decode((string)$r['lines'], true) ?: [];
            $r['inputs'] = json_decode((string)$r['inputs'], true) ?: [];
            return Cast::row($r, ['total_qty'], [], ['id', 'revision', 'created_by', 'approved_by']);
        }, Database::fetchAll('SELECT r.*, u.name AS approved_by_name, cu.name AS created_by_name FROM plan_revisions r LEFT JOIN users u ON u.user_id = r.approved_by LEFT JOIN users cu ON cu.user_id = r.created_by WHERE r.plan_id = ? ORDER BY r.revision DESC', [$id]));
        $plan['approval'] = $p['approval_id'] ? Database::fetch('SELECT id, request_no, status, decided_at, decision_note FROM approval_requests WHERE id = ?', [(int)$p['approval_id']]) : null;
        $plan['strength'] = SchoolStrengthController::grid((int)$p['school_id'], (string)$p['season']);

        $sum = fn(string $k) => round(array_sum(array_column($lines, $k)), 3);
        $made = round(array_sum(array_map(fn($w) => $w['status'] !== 'cancelled' ? $w['good_pcs'] : 0, $plan['work_orders'])), 3);
        $plan['unallocated_completed'] = round(max(0.0, $made - $sum('completed_qty')), 3);
        $f = $plan['fabrics'];
        $fs = fn(string $k) => round(array_sum(array_column($f, $k)), 3);
        $plan['totals'] = [
            'students' => $plan['strength']['totals']['students'], 'last_year' => $sum('last_year'), 'proposed' => $sum('proposed_qty'), 'working' => $sum('working_qty'),
            'approved' => $sum('approved_qty'), 'from_stock' => $sum('stock_allocated'), 'served' => $sum('stock_served'), 'from_stock_preparation' => $sum('stock_preparation'), 'quarantine_total' => round(array_sum($quarByVar), 3), 'surplus' => $sum('surplus'), 'to_make' => $sum('to_make'),
            'released' => $sum('released_qty'), 'completed' => $made, 'pending_release' => $sum('pending_release'), 'in_production' => $sum('in_production'),
            'fabric_required' => $fs('required_m'), 'fabric_held' => $fs('held_m'), 'fabric_on_requisition' => $fs('on_requisition_m'), 'fabric_on_order' => $fs('on_order_m'), 'fabric_received' => $fs('received_m'),
            'fabric_to_purchase' => $fs('to_purchase_m'), 'fabric_reserved' => $fs('reserved_m'), 'fabric_issued' => $fs('issued_m'),
            'trims_short_count' => count(array_filter($plan['trims'], fn($tr) => $tr['short_qty'] > 0)),
            'overdue_work_orders' => count(array_filter($plan['work_orders'], fn($w) => !empty($w['is_overdue']))),
            'rejected_total' => $sum('rejected_qty'),
            'rework_pending_total' => $sum('rework_pending_qty'),
        ];
        $plan['cost_summary'] = ($user === null || Permission::can($user, 'costing.view'))
            ? ProductionPlans::costSummary($id, $user)
            : null;
        $plan['release_ready'] = ['pieces' => 0.0, 'source_location_id' => null, 'source_name' => null];
        if ($inForce && !in_array($p['status'], ['closed', 'cancelled'], true) && $plan['totals']['pending_release'] > 0) {
            foreach (ProductionPlans::fabricPlaces() as $loc) {
                $pcs = array_sum(array_column(ProductionPlans::suggest($id, $loc), 'suggested'));
                if ($pcs > $plan['release_ready']['pieces']) $plan['release_ready'] = ['pieces' => $pcs, 'source_location_id' => $loc, 'source_name' => Stock::location($loc)['name']];
            }
        }
        $plan['steps'] = self::steps($plan);
        return $plan;
    }

    /** The pipeline across the top of the plan page: each step done, current or still to come. */
    private static function steps(array $plan): array
    {
        $t = $plan['totals'];
        $inForce = $plan['revision'] > 0;
        $st = $plan['status'];
        $state = fn(bool $done, bool $current) => $done ? 'done' : ($current ? 'current' : 'todo');
        $inputs = $t['students'] > 0 && count($plan['lines']) > 0;
        $onReq = (float)($t['fabric_on_requisition'] ?? 0);
        $purchOpen = $t['fabric_to_purchase'] > 0.0005 || $t['fabric_on_order'] > 0.0005 || $onReq > 0.0005;
        $purchNotes = [];
        if ($onReq > 0.0005) $purchNotes[] = Stock::fmt($onReq) . ' m on req';
        if ($t['fabric_on_order'] > 0.0005) $purchNotes[] = Stock::fmt($t['fabric_on_order']) . ' m on order';
        $out = [
            ['key' => 'inputs', 'label' => 'Inputs', 'state' => $state($inputs, !$inputs), 'note' => Stock::many((float)$t['students'], 'student')],
            ['key' => 'quota', 'label' => 'Quota', 'state' => $state($inputs && $t['working'] > 0 && ($inForce || $st !== 'draft'), $inputs && $st === 'draft'), 'note' => Stock::fmt($t['working']) . ' pcs'],
            ['key' => 'approval', 'label' => 'Approval', 'state' => $state($inForce && $st === 'approved' || in_array($st, ['closed'], true), $st === 'pending_approval'), 'note' => $inForce ? 'Revision ' . $plan['revision'] : ($st === 'pending_approval' ? 'Waiting' : '')],
            ['key' => 'stock', 'label' => 'Finished stock', 'state' => $state($inForce, false), 'note' => Stock::fmt($t['from_stock']) . ' from stock'],
            ['key' => 'fabric', 'label' => 'Fabric', 'state' => $state($inForce && $t['fabric_required'] > 0 && $t['fabric_to_purchase'] <= 0.0005, $inForce && $t['fabric_to_purchase'] > 0.0005), 'note' => Stock::fmt($t['fabric_required']) . ' m'],
            ['key' => 'purchase', 'label' => 'Purchase', 'state' => $state($inForce && !$purchOpen, $inForce && $purchOpen), 'note' => implode(' · ', $purchNotes)],
            ['key' => 'release', 'label' => 'Release', 'state' => $state($inForce && $t['to_make'] > 0 && $t['pending_release'] <= 0.0005, $inForce && $t['pending_release'] > 0.0005), 'note' => Stock::fmt($t['released']) . ' of ' . Stock::fmt($t['to_make'])],
            ['key' => 'complete', 'label' => 'Complete', 'state' => $state($inForce && $t['to_make'] > 0 && $t['completed'] + 0.0005 >= $t['to_make'] || $st === 'closed', $inForce && $t['released'] > 0), 'note' => Stock::fmt($t['completed']) . ' made'],
        ];
        return $out;
    }
}
