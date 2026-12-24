<?php
declare(strict_types=1);

/**
 * PR-02 Work Orders & Job Work — one screen for in-house and outsourced
 * production: job cards per school, issue fabric OR cut pieces, the unit's
 * process stages, partial receipts and actual yield.
 *
 * Flow 4.2: Job card (sizes + BOM) → Issue fabric / cut pieces (source −, unit +;
 * what is at a unit IS work-in-progress) → the unit moves the card through its
 * stages (cutting → stitching → finishing → QC → packed → done) → Receive finished
 * (unit material −, finished pieces + at the receiving location) → Close.
 *
 * Checks (blueprint PR-02, BR-06, FR-033..FR-039, UAT-05):
 *   • 100 planned / 110 good is accepted and counted (stock +110), but the
 *     work order then needs a yield-variance approval before it can close
 *   • fabric issued must reconcile: consumed + returned + recorded loss; cut
 *     sets issued must reconcile the same way
 *   • a part receipt never closes the full work order
 *   • consumption above what was issued is refused by the ledger (the unit
 *     simply does not hold that fabric) — issue more first
 *   • a unit's people move only their own unit's job cards (Scope)
 */
class WorkOrderController
{
    /** The processes a job card passes through, in order. The card is IN the stage it shows. */
    public const STAGES = ['cutting', 'stitching', 'finishing', 'qc', 'packed', 'done'];
    private const STAGE_LABEL = ['cutting' => 'Cutting', 'stitching' => 'Stitching', 'finishing' => 'Finishing', 'qc' => 'QC', 'packed' => 'Packed', 'done' => 'Done'];
    /** Jobs that still have work to do (a card not yet given fabric counts: the unit is waiting for it). */
    /** Released and not finished; a draft is not open work yet. The dashboard counts with it too. */
    public const OPEN = "('released','fabric_issued','in_progress','part_received')";
    private const SORT = [
        'wo_no' => 'w.wo_no',
        'due' => '(w.due_date IS NULL) ASC, w.due_date',
        'unit' => 'ul.name',
        'status' => 'w.status',
        'created' => 'w.created_at',
        'school' => 's.name',
        'stage' => 'w.current_stage',
        'expected' => '(w.expected_return_date IS NULL) ASC, w.expected_return_date',
        'age' => '(w.first_issued_on IS NULL) ASC, DATEDIFF(CURDATE(), w.first_issued_on)',
        'pending' => 'GREATEST(w.planned_pcs - COALESCE((SELECT SUM(good_qty) FROM work_order_lines WHERE wo_id = w.id), 0), 0)',
    ];
    private const STATUS_TABS = [
        'planned'       => "('draft','released')",
        'fabric_issued' => "('fabric_issued')",
        'in_progress'   => "('in_progress')",
        'part_received' => "('part_received')",
        'closed'        => "('completed','closed','cancelled')",
    ];

    // GET /work-orders?status=&location_id=&unit_id=&school_id=&stage=&overdue=1&open=1&batch_id=&sales_order_id=&search=
    public function index(Request $request): void
    {
        $scopeParams = [];
        $scope = self::scopeSql($request->user, $scopeParams);
        if ($location = (int)$request->query('location_id', 0)) {
            $scope .= ' AND (w.unit_location_id = ? OR w.receipt_location_id = ?)';
            array_push($scopeParams, $location, $location);
        }
        $params = $scopeParams;
        $where = ' WHERE 1 = 1' . $scope;
        $status = (string)$request->query('status', '');
        if (isset(self::STATUS_TABS[$status])) $where .= ' AND w.status IN ' . self::STATUS_TABS[$status];
        if ($request->query('open') !== null && $request->query('open') !== '') $where .= ' AND w.status IN ' . self::OPEN;
        if ($unit = (int)$request->query('unit_id', 0)) { $where .= ' AND w.unit_location_id = ?'; $params[] = $unit; }
        if ($so = (int)$request->query('sales_order_id', 0)) { $where .= ' AND w.sales_order_id = ?'; $params[] = $so; }
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND w.school_id = ?'; $params[] = $school; }
        if ($batch = (int)$request->query('batch_id', 0)) { $where .= ' AND w.batch_id = ?'; $params[] = $batch; }
        $stage = (string)$request->query('stage', '');
        if (in_array($stage, self::STAGES, true)) { $where .= ' AND w.current_stage = ?'; $params[] = $stage; }
        if ($request->query('overdue') !== null && $request->query('overdue') !== '') $where .= ' AND w.status IN ' . self::OPEN . ' AND w.expected_return_date < CURDATE()';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (w.wo_no LIKE ? OR i.name LIKE ? OR ul.name LIKE ? OR s.name LIKE ? OR pb.batch_no LIKE ? OR w.pattern_name LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request,
            "w.id, w.wo_no, w.work_type, w.issue_kind, w.status, w.priority, w.due_date, w.start_date, w.planned_pcs, w.planned_metres, w.variance_status,
             w.current_stage, w.expected_return_date, w.first_issued_on, w.pattern_name, w.school_id, s.name AS school_name, w.batch_id, pb.batch_no,
             w.unit_location_id, ul.name AS unit_name, i.name AS style_name, i.sku AS style_sku, so.so_no,
             (SELECT GROUP_CONCAT(CONCAT(COALESCE(v.size, '-'), ' × ', TRIM(TRAILING '.000' FROM wl.planned_qty)) ORDER BY v.sort_order SEPARATOR ', ')
                FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id WHERE wl.wo_id = w.id) AS size_mix,
             (SELECT COALESCE(SUM(metres),0) FROM wo_issues WHERE wo_id = w.id) AS issued_m,
             (SELECT COALESCE(SUM(sets),0) FROM wo_issues WHERE wo_id = w.id) AS issued_sets,
             (SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs,
             (w.status NOT IN ('completed','closed','cancelled') AND w.due_date < CURDATE()) AS late",
            'FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id LEFT JOIN sales_orders so ON so.id = w.sales_order_id
             LEFT JOIN schools s ON s.id = w.school_id LEFT JOIN production_batches pb ON pb.id = w.batch_id' . $where,
            $params, self::SORT, 'due', 'asc');
        $rows = array_map(fn($r) => self::withAge(Cast::row($r, ['planned_pcs', 'planned_metres', 'issued_m', 'issued_sets', 'good_pcs'], ['late'], ['unit_location_id', 'school_id', 'batch_id'])), $rows);
        foreach ($rows as &$r) $r['pending_pcs'] = in_array($r['status'], ['draft', 'cancelled', 'closed'], true) ? 0.0 : max(0.0, round($r['planned_pcs'] - $r['good_pcs'], 3));
        unset($r);
        self::attachStageProgress($rows);
        self::attachEditMeta($rows);
        $c = Cast::counts('SELECT w.status AS k, COUNT(*) AS c FROM work_orders w WHERE 1 = 1' . $scope . ' GROUP BY w.status', $scopeParams);
        $overdue = (int)Database::value('SELECT COUNT(*) FROM work_orders w WHERE w.status IN ' . self::OPEN . ' AND w.expected_return_date < CURDATE()' . $scope, $scopeParams);
        $stageCounts = array_fill_keys(self::STAGES, 0);
        foreach (Database::fetchAll('SELECT w.current_stage AS stage, COUNT(*) AS c FROM work_orders w WHERE w.status IN ' . self::OPEN . $scope . ' GROUP BY w.current_stage', $scopeParams) as $sr) {
            if (isset($stageCounts[$sr['stage']])) $stageCounts[$sr['stage']] = (int)$sr['c'];
        }
        Response::paginated($rows, $pg, 200, ['summary' => [
            'counts' => [
                'planned' => ($c['draft'] ?? 0) + ($c['released'] ?? 0), 'fabric_issued' => $c['fabric_issued'] ?? 0, 'in_progress' => $c['in_progress'] ?? 0,
                'part_received' => $c['part_received'] ?? 0, 'closed' => ($c['completed'] ?? 0) + ($c['closed'] ?? 0) + ($c['cancelled'] ?? 0),
                'overdue' => $overdue,
            ],
            'waiting_material' => $c['released'] ?? 0,
            'stage_counts' => $stageCounts,
        ]]);
    }

    /** Manufacturing's action queues; counts cover all matching records, samples are explicitly limited. */
    public function overview(Request $request): void
    {
        $school = (int)$request->query('school_id', 0);
        $location = (int)$request->query('location_id', 0);
        if ($location) Scope::assert($request, $location);
        $counts = array_fill_keys(['draft', 'to_issue', 'at_units', 'to_receive', 'overdue', 'yield_approvals', 'to_reconcile'], 0);
        $queues = array_fill_keys(array_keys($counts), []);
        $stages = array_fill_keys(self::STAGES, 0);
        if (Permission::can($request->user, 'production.view')) {
            $params = [];
            $where = " WHERE w.status NOT IN ('closed','cancelled')" . self::scopeSql($request->user, $params);
            if ($school) { $where .= ' AND w.school_id = ?'; $params[] = $school; }
            if ($location) { $where .= ' AND (w.unit_location_id = ? OR w.receipt_location_id = ? OR w.fabric_source_location_id = ?)'; array_push($params, $location, $location, $location); }
            $cards = Database::fetchAll("SELECT w.id, w.wo_no, w.status, w.current_stage, w.expected_return_date, w.variance_status, w.planned_pcs, w.planned_metres,
                ul.name AS unit_name, s.name AS school_name,
                (SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs,
                (SELECT COALESCE(SUM(metres), 0) FROM wo_issues WHERE wo_id = w.id) - (SELECT COALESCE(SUM(used_metres + returned_metres + scrap_metres), 0) FROM wo_receipts WHERE wo_id = w.id) AS remaining_m,
                (SELECT COALESCE(SUM(sets), 0) FROM wo_issues WHERE wo_id = w.id) - (SELECT COALESCE(SUM(used_sets + returned_sets), 0) FROM wo_receipts WHERE wo_id = w.id) AS remaining_sets,
                (SELECT COALESCE(SUM(issued_qty - returned_qty - consumed_qty), 0) FROM wo_trim_lines WHERE wo_id = w.id) AS remaining_trims
                FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id LEFT JOIN schools s ON s.id = w.school_id$where
                ORDER BY w.expected_return_date IS NULL, w.expected_return_date, w.id", $params);
            foreach (Cast::rows($cards, ['planned_pcs', 'planned_metres', 'good_pcs', 'remaining_m', 'remaining_sets', 'remaining_trims'], [], ['id']) as $card) {
                $atUnit = in_array($card['status'], ['fabric_issued', 'in_progress', 'part_received'], true);
                $flags = ['draft' => $card['status'] === 'draft', 'to_issue' => $card['status'] === 'released', 'at_units' => $atUnit,
                    'to_receive' => $atUnit && ($card['status'] === 'part_received' || in_array($card['current_stage'], ['qc', 'packed', 'done'], true)),
                    'overdue' => $atUnit && $card['expected_return_date'] && $card['expected_return_date'] < date('Y-m-d'),
                    'yield_approvals' => $card['variance_status'] === 'pending',
                    'to_reconcile' => $card['status'] === 'completed'];
                foreach ($flags as $key => $on) if ($on) { $counts[$key]++; if (count($queues[$key]) < 8) $queues[$key][] = $card; }
                if ($atUnit && isset($stages[$card['current_stage']])) $stages[$card['current_stage']]++;
            }
        }
        $planCounts = array_fill_keys(['prepare', 'approval', 'fabric', 'release', 'at_units'], 0);
        $planQueues = array_fill_keys(array_keys($planCounts), []);
        if (Permission::can($request->user, 'production.plan') || Permission::can($request->user, 'production.approve')) {
            $params = [];
            $where = " WHERE sp.status NOT IN ('closed','cancelled')";
            if ($school) { $where .= ' AND sp.school_id = ?'; $params[] = $school; }
            if ($location) {
                $warehouse = Stock::location($location)['type'] === 'warehouse';
                $where .= ' AND (FIND_IN_SET(?, sp.stock_location_ids)' . ($warehouse ? ' OR sp.stock_location_ids IS NULL' : '') . ' OR EXISTS (SELECT 1 FROM work_orders w WHERE w.plan_id = sp.id AND (w.unit_location_id = ? OR w.receipt_location_id = ? OR w.fabric_source_location_id = ?)))';
                array_push($params, $location, $location, $location, $location);
            }
            foreach (Database::fetchColumn('SELECT sp.id FROM school_production_plans sp' . $where . ' ORDER BY sp.created_at, sp.id', $params) as $id) {
                $p = ProductionPlanController::load((int)$id);
                $row = array_intersect_key($p, array_flip(['id', 'plan_no', 'school_name', 'season', 'status', 'totals', 'release_ready']));
                $flags = ['prepare' => $p['status'] === 'draft', 'approval' => $p['status'] === 'pending_approval',
                    'fabric' => $p['revision'] > 0 && $p['totals']['pending_release'] > 0 && $p['release_ready']['pieces'] <= 0,
                    'release' => $p['release_ready']['pieces'] > 0, 'at_units' => $p['totals']['in_production'] > 0];
                foreach ($flags as $key => $on) if ($on) { $planCounts[$key]++; if (count($planQueues[$key]) < 8) $planQueues[$key][] = $row; }
            }
        }
        $challans = ['pending' => 0, 'flagged' => 0];
        if (Permission::can($request->user, 'production.view')) {
            $params = [];
            $where = " WHERE c.status <> 'returned'" . Scope::sql($request->user, 'c.unit_location_id', $params);
            if ($school) { $where .= ' AND w.school_id = ?'; $params[] = $school; }
            if ($location) { $where .= ' AND (w.unit_location_id = ? OR w.fabric_source_location_id = ? OR w.receipt_location_id = ?)'; array_push($params, $location, $location, $location); }
            $c = Database::fetch('SELECT COUNT(*) AS pending, COALESCE(SUM(DATEDIFF(CURDATE(), c.issue_date) >= ' . JobworkChallan::WARN_DAYS . '), 0) AS flagged FROM jobwork_challans c JOIN work_orders w ON w.id = c.work_order_id' . $where, $params);
            $challans = ['pending' => (int)$c['pending'], 'flagged' => (int)$c['flagged']];
        }
        Response::success(['counts' => $counts, 'queues' => $queues, 'by_stage' => $stages, 'plans' => ['counts' => $planCounts, 'queues' => $planQueues], 'challans' => $challans, 'sample_limit' => 8]);
    }

    // GET /work-orders/options — what a job-card form needs that /reference does not carry.
    public function options(Request $request): void
    {
        Response::success(['return_days' => (int)Settings::num('job_card_return_days', 60), 'extra_days' => (int)Settings::num('unit_extra_days', 5), 'stages' => self::STAGES]);
    }

    /**
     * GET /work-orders/readiness?output_item_id=&school_id=&unit_location_id=&pattern_id=&work_type=&issue_kind=
     * Setup check for the single and batch work-card forms: active units, sizes, school pattern,
     * fabric standard (BOM or kit metres), trims list, and rate for the chosen place.
     */
    public function readiness(Request $request): void
    {
        $itemId = (int)$request->query('output_item_id', 0);
        $schoolId = (int)$request->query('school_id', 0) ?: null;
        $unitId = (int)$request->query('unit_location_id', 0) ?: null;
        $patternId = (int)$request->query('pattern_id', 0) ?: null;
        $workTypeIn = trim((string)$request->query('work_type', ''));
        $issueKind = trim((string)$request->query('issue_kind', 'fabric'));
        if (!in_array($issueKind, ['fabric', 'cut_pieces', 'goods'], true)) $issueKind = 'fabric';

        $scopeParams = [];
        $unitScope = Scope::sql($request->user, 'l.id', $scopeParams);
        $unitsCount = (int)Database::value("SELECT COUNT(*) FROM locations l WHERE l.type = 'unit' AND l.is_active = 1" . $unitScope, $scopeParams);

        $unit = null;
        $workType = in_array($workTypeIn, ['in_house', 'job_work'], true) ? $workTypeIn : null;
        if ($unitId) {
            $unit = Database::fetch('SELECT id, name, type, party_id, is_active FROM locations WHERE id = ?', [$unitId]);
            if ($unit) {
                $workType = !empty($unit['party_id']) ? 'job_work' : ($workType ?? 'in_house');
            }
        }

        $issues = [];
        if ($unitsCount === 0) {
            $issues[] = [
                'key' => 'no_units',
                'severity' => 'warn',
                'message' => 'No active production or job-work units exist yet.',
                'action_label' => 'Add a unit',
                'to' => '/inventory/locations?group=units',
            ];
        }

        if (!$itemId) {
            Response::success([
                'units_count' => $unitsCount,
                'output_item_id' => null,
                'item_type' => null,
                'item_name' => null,
                'school_id' => $schoolId,
                'unit_location_id' => $unitId,
                'work_type' => $workType,
                'issue_kind' => $issueKind,
                'active_sizes' => 0,
                'has_sizes' => false,
                'patterns_count' => 0,
                'has_pattern_for_school' => false,
                'has_bom' => false,
                'missing_bom_sizes' => [],
                'has_kit_metres' => false,
                'has_fabric_standard' => false,
                'trims_count' => 0,
                'has_trims' => false,
                'has_stage_wages' => false,
                'has_job_rate' => false,
                'has_rate_for_place' => true,
                'can_save' => false,
                'missing' => array_column($issues, 'message'),
                'issues' => $issues,
            ]);
            return;
        }

        $item = Database::fetch('SELECT id, name, item_type, kit_fabric_variant_id, kit_metres FROM items WHERE id = ?', [$itemId]);
        if (!$item) throw AppException::notFound('Item');

        $variants = Database::fetchAll('SELECT id, size FROM item_variants WHERE item_id = ? AND is_active = 1 ORDER BY sort_order, id', [$itemId]);
        $activeSizes = count($variants);
        $hasSizes = $activeSizes > 0;
        if (!$hasSizes) {
            $issues[] = [
                'key' => 'no_sizes',
                'severity' => 'error',
                'message' => 'This garment has no active sizes yet.',
                'action_label' => 'Add sizes',
                'to' => "/inventory/items/{$itemId}/edit",
            ];
        }

        $patternsCount = 0;
        $hasPatternForSchool = true;
        $chosenPattern = null;
        if ($patternId) {
            $chosenPattern = Database::fetch(
                'SELECT id, name, item_id, (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = patterns.id) AS sizes_count FROM patterns WHERE id = ?',
                [$patternId]
            );
            if ($chosenPattern && (int)$chosenPattern['item_id'] === $itemId && (int)$chosenPattern['sizes_count'] === 0) {
                $issues[] = [
                    'key' => 'pattern_no_sizes_' . $chosenPattern['id'],
                    'severity' => 'warn',
                    'message' => "Pattern '{$chosenPattern['name']}' has no sizes.",
                    'action_label' => 'Open pattern',
                    'to' => "/production/patterns/{$chosenPattern['id']}/edit",
                ];
            }
        }
        if ($schoolId) {
            $patterns = Database::fetchAll(
                'SELECT p.id, p.name, p.school_id, (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = p.id) AS sizes_count
                   FROM patterns p
                  WHERE p.item_id = ? AND p.is_active = 1 AND (p.school_id = ? OR p.school_id IS NULL)
                  ORDER BY (p.school_id IS NOT NULL) DESC, p.priority, p.id',
                [$itemId, $schoolId]
            );
            $patternsCount = count($patterns);
            $hasPatternForSchool = $patternsCount > 0;
            if (!$hasPatternForSchool) {
                $issues[] = [
                    'key' => 'no_pattern',
                    'severity' => 'warn',
                    'message' => 'No active pattern for this garment and school.',
                    'action_label' => 'Add patterns',
                    'to' => '/production/setup?section=patterns&school_id=' . $schoolId,
                ];
            } elseif (!$chosenPattern) {
                $withSizes = array_filter($patterns, fn($p) => (int)$p['sizes_count'] > 0);
                if (!$withSizes) {
                    $first = $patterns[0];
                    $issues[] = [
                        'key' => 'pattern_no_sizes_' . $first['id'],
                        'severity' => 'warn',
                        'message' => "Pattern '{$first['name']}' has no sizes.",
                        'action_label' => 'Open pattern',
                        'to' => "/production/patterns/{$first['id']}/edit",
                    ];
                }
            }
        }

        $missingBomSizes = [];
        if ($hasSizes) {
            foreach ($variants as $v) {
                $sz = $v['size'] !== null && $v['size'] !== '' ? (string)$v['size'] : null;
                if (!BomController::activeFor($itemId, $sz, $schoolId, $patternId, 1, strictPattern: true)) {
                    $missingBomSizes[] = $sz ?? 'all sizes';
                }
            }
        } else {
            if (!BomController::activeFor($itemId, null, $schoolId, $patternId, 1, strictPattern: true)) {
                $missingBomSizes[] = 'all sizes';
            }
        }
        $hasBom = count($missingBomSizes) === 0;
        $hasKitMetres = $item['item_type'] === 'cut_kit' && $item['kit_fabric_variant_id'] !== null && $item['kit_metres'] !== null && (float)$item['kit_metres'] > 0;
        $hasFabricStandard = $hasBom || $hasKitMetres;

        if ($issueKind === 'fabric' && !$hasFabricStandard) {
            $stdUrl = '/production/bom/standard?item=' . $itemId
                . ($schoolId ? '&school=' . $schoolId : '')
                . ($patternId ? '&pattern=' . $patternId : '');
            if ($item['item_type'] === 'cut_kit') {
                $issues[] = [
                    'key' => 'no_fabric_standard',
                    'severity' => 'warn',
                    'message' => 'No fabric standard (BOM or kit metres per piece) for this cut kit.',
                    'action_label' => 'Set cutting standard',
                    'to' => $stdUrl,
                ];
            } else {
                $sizeDesc = ($hasSizes && count($missingBomSizes) < $activeSizes)
                    ? 'size ' . implode(', ', $missingBomSizes)
                    : 'this garment';
                $issues[] = [
                    'key' => 'no_fabric_standard',
                    'severity' => 'warn',
                    'message' => "No cutting standard (BOM) for {$sizeDesc} — choose fabric and metres below or set one.",
                    'action_label' => 'Set cutting standard',
                    'to' => $stdUrl,
                ];
            }
        }

        $trimParams = [$itemId, $schoolId];
        $trimSql = 'SELECT COUNT(*) FROM bom_trims WHERE output_item_id = ? AND is_active = 1 AND (school_id IS NULL OR school_id <=> ?)';
        if ($patternId) {
            $trimSql .= ' AND (pattern_id = ? OR pattern_id IS NULL)';
            $trimParams[] = $patternId;
        } else {
            $trimSql .= ' AND pattern_id IS NULL';
        }
        $trimsCount = (int)Database::value($trimSql, $trimParams);
        $hasTrims = $trimsCount > 0;
        if (!$hasTrims) {
            $issues[] = [
                'key' => 'no_trims',
                'severity' => 'warn',
                'message' => 'No trims list (buttons, thread, labels) set for this garment.',
                'action_label' => 'Add trims',
                'to' => '/production/setup?section=standards&tab=trims&output_item_id=' . $itemId
                    . ($schoolId ? '&school_id=' . $schoolId : '')
                    . ($patternId ? '&pattern_id=' . $patternId : ''),
            ];
        }

        $hasStageWages = false;
        foreach (StageWageController::STAGES as $st) {
            if (StageWageController::rateFor($itemId, $st) !== null) {
                $hasStageWages = true;
                break;
            }
        }
        $hasJobRate = $unitId
            ? ((bool)Database::value(
                "SELECT 1 FROM work_orders WHERE output_item_id = ? AND unit_location_id = ? AND work_type = 'job_work' AND job_rate IS NOT NULL AND job_rate > 0 AND status <> 'cancelled' LIMIT 1",
                [$itemId, $unitId]
            ) || (bool)Database::value(
                "SELECT 1 FROM cost_sheets WHERE output_item_id = ? AND status = 'active' AND labour_mode = 'job_work' AND job_cost > 0 LIMIT 1",
                [$itemId]
            ))
            : (Costing::lastJobRate($itemId, $schoolId, $patternId) !== null);

        $hasRateForPlace = true;
        if ($unitId && $workType === 'in_house' && !$hasStageWages) {
            $hasRateForPlace = false;
            $issues[] = [
                'key' => 'no_stage_wages',
                'severity' => 'warn',
                'message' => 'No stage wage rates set for this garment at this in-house unit.',
                'action_label' => 'Set stage wages',
                'to' => '/production/setup?section=wages&wage_item=' . $itemId,
            ];
        } elseif ($unitId && $workType === 'job_work' && !$hasJobRate) {
            $hasRateForPlace = false;
            $placeName = $unit ? $unit['name'] : 'this unit';
            $issues[] = [
                'key' => 'no_job_rate',
                'severity' => 'warn',
                'message' => "No job rate on record for {$placeName} — enter a rate below or check Costing.",
                'action_label' => 'Garment costing',
                'to' => '/production/setup?section=costing&output_item_id=' . $itemId . ($schoolId ? '&school_id=' . $schoolId : ''),
            ];
        }

        Response::success([
            'units_count' => $unitsCount,
            'output_item_id' => $itemId,
            'item_type' => $item['item_type'],
            'item_name' => $item['name'],
            'school_id' => $schoolId,
            'unit_location_id' => $unitId,
            'work_type' => $workType,
            'issue_kind' => $issueKind,
            'active_sizes' => $activeSizes,
            'has_sizes' => $hasSizes,
            'patterns_count' => $patternsCount,
            'has_pattern_for_school' => $hasPatternForSchool,
            'has_bom' => $hasBom,
            'missing_bom_sizes' => $missingBomSizes,
            'has_kit_metres' => $hasKitMetres,
            'has_fabric_standard' => $hasFabricStandard,
            'trims_count' => $trimsCount,
            'has_trims' => $hasTrims,
            'has_stage_wages' => $hasStageWages,
            'has_job_rate' => $hasJobRate,
            'has_rate_for_place' => $hasRateForPlace,
            'can_save' => $hasSizes,
            'missing' => array_column($issues, 'message'),
            'issues' => $issues,
        ]);
    }

    /**
     * GET /work-orders/unit-summary — one row per unit this login can see: its open job cards, the pieces
     * still to come back, how many are overdue, and the fabric metres / cut sets it is holding.
     */
    public function unitSummary(Request $request): void
    {
        $params = [];
        $open = self::OPEN;
        $scope = Scope::sql($request->user, 'l.id', $params);
        $rows = Database::fetchAll(
            "SELECT l.id, l.code, l.name, l.party_id, jp.name AS worker_name, jp.mobile AS worker_mobile,
                    (SELECT COUNT(*) FROM work_orders w WHERE w.unit_location_id = l.id AND w.status IN $open) AS open_cards,
                    (SELECT COUNT(*) FROM work_orders w WHERE w.unit_location_id = l.id AND w.status IN $open AND w.expected_return_date < CURDATE()) AS overdue_cards,
                    (SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)), 0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                      WHERE w.unit_location_id = l.id AND w.status IN $open) AS pending_pcs,
                    (SELECT COALESCE(SUM(b.on_hand), 0) FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id
                      WHERE b.location_id = l.id AND it.uom = 'm') AS fabric_m,
                    (SELECT COALESCE(SUM(b.on_hand), 0) FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id
                      WHERE b.location_id = l.id AND it.uom = 'set') AS cut_sets
               FROM locations l LEFT JOIN parties jp ON jp.id = l.party_id
              WHERE l.type = 'unit' AND l.is_active = 1" . $scope . ' ORDER BY open_cards DESC, l.name', $params
        );
        Response::success(Cast::rows($rows, ['pending_pcs', 'fabric_m', 'cut_sets'], [], ['id', 'party_id', 'open_cards', 'overdue_cards']));
    }

    // GET /work-orders/{id}
    public function show(Request $request): void
    {
        $wo = self::load((int)$request->param('id'), $request->user);
        $this->assertScope($request, $wo);
        Response::success($wo);
    }

    /**
     * POST /work-orders  (Idempotency-Key required) — one job card.
     * { work_type?, unit_location_id, output_item_id, school_id?, issue_kind? (fabric|cut_pieces), lines:[{variant_id, planned_qty}],
     *   fabric_variant_id?, metres_per_pc?, fabric_source_location_id, receipt_location_id, start_date,
     *   expected_return_date? (default start + Settings job_card_return_days), due_date? (default = expected + buffer_days), buffer_days?, priority?,
     *   instructions?, pattern_name?, job_rate?, sales_order_id?, status? (draft|released), issue? }
     * work_type is taken from the unit when left out: a unit that belongs to a job worker is job work.
     */
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $card = self::readCard($in);
        $in->done();
        $plan = self::planCard($request, $card);
        Idempotency::run($request, 'work_orders.create', function () use ($request, $plan) {
            $id = self::createCard($request, $plan, null);
            $wo = self::load($id, $request->user);
            $msg = "Work card {$wo['wo_no']} created";
            if ($plan['issue_kind'] === 'fabric' && $plan['fabric_id']) {
                $free = Stock::available((int)$plan['fabric_id'], (int)$plan['h']['fabric_source_location_id']);
                if ($free < $plan['metres']) $msg .= ' — fabric short by ' . Stock::fmt($plan['metres'] - $free) . ' m at the source';
            }
            return [$wo, $msg, 201];
        }, true);
    }

    /** One job card's fields, read and checked for shape. Errors collect on $in (the caller calls done()). */
    public static function readCard(Input $in): array
    {
        $kind = $in->enum('issue_kind', ['fabric', 'cut_pieces', 'goods'], false, 'fabric');
        $h = [
            'work_type'           => $in->enum('work_type', ['in_house', 'job_work'], false, null, 'Work type'),
            'unit_location_id'    => $in->int('unit_location_id', true, 1, PHP_INT_MAX, 'Assigned unit'),
            'output_item_id'      => $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Output style'),
            'fabric_source_location_id' => $in->int('fabric_source_location_id', true, 1, PHP_INT_MAX, ['cut_pieces' => 'Cut pieces source', 'goods' => 'Goods source'][$kind] ?? 'Fabric source'),
            'receipt_location_id' => $in->int('receipt_location_id', true, 1, PHP_INT_MAX, 'Receipt location'),
            'start_date'          => $in->date('start_date', true, 'Start date'),
            'due_date'            => $in->date('due_date', false, 'Due date'),
            'expected_return_date' => $in->date('expected_return_date', false, 'Expected return date'),
            'buffer_days'         => $in->int('buffer_days', false, 0, 365) ?? (int)Settings::num('unit_extra_days', 5),
            'priority'            => $in->enum('priority', ['normal', 'high', 'urgent'], false, 'normal'),
            'instructions'        => $in->str('instructions', false, 2000),
            'job_rate'            => $in->money('job_rate', false, true),
            'sales_order_id'      => $in->int('sales_order_id', false, 1),
            'status'              => $in->enum('status', ['draft', 'released'], false, 'released'),
            // Who has the card (requiremt2.md 6.3 §5): a person (tailor, cutter) and / or a department.
            'assigned_staff_id'   => $in->int('assigned_staff_id', false, 1),
            'department'          => $in->str('department', false, 60, 'Department'),
        ];
        $card = [
            'h' => $h, 'issue_kind' => $kind, 'school_id' => $in->int('school_id', false, 1), 'fabric_override' => $in->int('fabric_variant_id', false, 1),
            'per_pc' => $in->num('metres_per_pc', false, 0.001), 'pattern_name' => $in->str('pattern_name', false, 80, 'Pattern'), 'batch_id' => null, 'issue' => null,
            'pattern_id' => $in->int('pattern_id', false, 1), 'reserve_on_release' => $in->bool('reserve_on_release'),
        ];
        $lines = [];
        foreach ($in->rows('lines', true, 60, 'size') as $i => $r) {
            $li = new Input($r);
            $l = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Size'), 'planned_qty' => $li->num('planned_qty', false, 0) ?? 0.0,
                'so_line_id' => $li->int('so_line_id', false, 1)];
            if ($l['planned_qty'] > 0) {
                $vid = (int)$l['variant_id'];
                if (isset($lines[$vid]) && $lines[$vid]['so_line_id'] !== $l['so_line_id']) $li->fail('so_line_id', 'Use separate work cards for different order lines of the same size');
                $l['planned_qty'] += $lines[$vid]['planned_qty'] ?? 0;
                $lines[$vid] = $l;
            }
            $in->absorb($li, "lines.$i");
        }
        if (!$lines && !$in->errors()) $in->fail('lines', 'Enter the planned pieces for at least one size');
        $card['lines'] = array_values($lines);
        // What is handed to the unit with the card (a batch issues as it creates). Read like POST /work-orders/{id}/issue.
        $issue = $in->raw('issue');
        if (is_array($issue)) {
            $ii = new Input($issue + ['kind' => $kind]);
            $card['issue'] = self::readIssue($ii);
            $in->absorb($ii, 'issue');
        }
        return $card;
    }

    /**
     * Check a card against the data (unit, item, BOM, scope) and work out its plan: pieces, metres, fabric.
     * Throws a 422 that names the problem; writes nothing.
     */
    public static function planCard(Request $request, array $card): array
    {
        $h = $card['h'];
        $kind = $card['issue_kind'];
        if ($h['due_date'] !== null && $h['due_date'] < $h['start_date']) throw AppException::validation(['due_date' => 'Due date is before the start date']);
        $expected = $h['expected_return_date'] ?? $h['due_date'] ?? date('Y-m-d', strtotime($h['start_date'] . ' +' . (int)Settings::num('job_card_return_days', 60) . ' days'));
        if ($expected < $h['start_date']) throw AppException::validation(['expected_return_date' => 'Expected return is before the start date']);
        $h['expected_return_date'] = $expected;
        // Units promise a day and are usually late: our own due date adds the extra days, so nobody plans on the promise alone.
        $h['due_date'] ??= date('Y-m-d', strtotime($expected . ' +' . (int)($h['buffer_days'] ?? 0) . ' days'));
        $unit = Stock::location($h['unit_location_id']);
        if ($unit['type'] !== 'unit' || !(int)$unit['is_active']) throw AppException::validation(['unit_location_id' => 'Choose an active production / job-work unit']);
        $external = !empty($unit['party_id']);
        if ($external && $h['work_type'] === 'in_house') throw AppException::validation(['work_type' => 'A unit linked to a job worker requires job work']);
        $h['work_type'] ??= $external ? 'job_work' : 'in_house';
        if (!Scope::allows($request->user, $h['unit_location_id']) && !Scope::allows($request->user, $h['receipt_location_id'])) throw AppException::forbidden();
        $item = Database::fetch('SELECT id, item_type, name FROM items WHERE id = ?', [$h['output_item_id']]);
        if (!$item || !in_array($item['item_type'], ['garment', 'cut_kit'], true)) throw AppException::validation(['output_item_id' => 'Choose a uniform or cut-kit item to make']);
        if ($kind === 'goods' && $item['item_type'] !== 'garment') throw AppException::validation(['output_item_id' => 'Bought goods are sent for work to make a garment']);
        if ($h['assigned_staff_id'] && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$h['assigned_staff_id']])) throw AppException::validation(['assigned_staff_id' => 'Choose an active staff member']);

        // BOM per size, snapshotted onto the work order (PR-01: old WOs keep their version).
        $sizes = [];
        $patternId = $card['pattern_id'] ?? null;
        foreach ($card['lines'] as &$l) {
            $v = Stock::variant($l['variant_id']);
            if ((int)$v['item_id'] !== (int)$item['id']) throw AppException::validation(['lines' => $v['label'] . ' is not a size of ' . $item['name']]);
            Stock::assertWholeUnits($v, $l['planned_qty']);
            $sizes[] = ['size' => (string)$v['size'], 'qty' => $l['planned_qty']];
            if (empty($l['so_line_id'])) continue;
            $source = Database::fetch('SELECT sl.fit_type, sl.pattern_id, sl.cloth_metres, so.fulfil_location_id FROM sales_order_lines sl
                JOIN sales_orders so ON so.id = sl.so_id WHERE sl.id = ? AND sl.so_id = ? AND sl.variant_id = ?',
                [$l['so_line_id'], $h['sales_order_id'], $l['variant_id']]);
            if (!$source) throw AppException::validation(['lines' => 'The source line must belong to this order and size']);
            Scope::assert($request, (int)$source['fulfil_location_id']);
            $l['fit_type'] = $source['fit_type'];
            if ($source['cloth_metres'] !== null) $l['_cloth'] = (float)$source['cloth_metres'];
            if ($source['pattern_id'] !== null) {
                if ($patternId && $patternId !== (int)$source['pattern_id']) throw AppException::validation(['pattern_id' => 'Use the pattern on the sales order line']);
                $patternId = (int)$source['pattern_id'];
            }
        }
        unset($l);
        $pcs = array_sum(array_column($card['lines'], 'planned_qty'));
        if ($patternId) {
            $pat = Database::fetch('SELECT item_id, name FROM patterns WHERE id = ?', [$patternId]);
            if (!$pat || (int)$pat['item_id'] !== (int)$item['id']) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            $card['pattern_name'] ??= $pat['name'];
        }
        $est = BomController::estimateFor((int)$item['id'], $card['school_id'], $sizes, $h['fabric_source_location_id'], $patternId);
        $bomId = $est['lines'][0]['bom_id'] ?? null;
        $fabricId = null;
        $metres = 0.0;
        $per = 0.0;
        $fabrics = [];
        if ($kind === 'fabric') {
            if (!$card['fabric_override'] && !empty($est['fabric_conflict'])) {
                throw AppException::validation(['lines' => 'These sizes use different fabrics. Make a separate work card for each fabric so its issues and consumption reconcile.']);
            }
            if ($est['missing'] && !$card['fabric_override']) {
                throw AppException::businessRule('No active BOM for size ' . implode(', ', $est['missing']) . '. Define it in Cutting Standards, or choose the fabric and metres per piece.');
            }
            $fabricId = $card['fabric_override'] ?? ($est['lines'][0]['fabric_variant_id'] ?? null);
            $metres = $est['missing'] || ($card['fabric_override'] && $card['per_pc'] !== null) ? null : array_sum(array_column($est['lines'], 'metres'));
            $per = $metres !== null && $pcs > 0 ? round($metres / $pcs, 3) : $card['per_pc'];
            if ($per === null) throw AppException::validation(['metres_per_pc' => 'Give the metres per piece when there is no BOM']);
            $metres ??= round($per * $pcs, 3);
            if (Stock::variant((int)$fabricId)['item_type'] !== 'fabric') throw AppException::validation(['fabric_variant_id' => 'Choose a fabric']);
            $fabrics = $card['fabric_override'] || $est['missing']
                ? [['variant_id' => (int)$fabricId, 'metres' => (float)$metres]]
                : array_values(array_map(fn($f) => ['variant_id' => (int)$f['variant_id'], 'metres' => (float)$f['metres']], $est['fabrics']));
        } elseif (!$bomId && $sizes && $kind === 'cut_pieces') {
            // Cut pieces carry the pattern with them; the cutting standard still names it for the card.
            $bomId = BomController::activeFor((int)$item['id'], $sizes[0]['size'] !== '' ? $sizes[0]['size'] : null, $card['school_id'], $patternId)['id'] ?? null;
        }
        $pattern = $card['pattern_name'] ?? ($bomId ? Database::value('SELECT COALESCE(NULLIF(pattern_name, \'\'), pattern_code) FROM boms WHERE id = ?', [$bomId]) : null);
        if ($card['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$card['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
        if ($card['issue'] && $h['status'] !== 'released') throw AppException::validation(['issue' => 'A draft cannot be issued material — release it first']);
        $lines = $card['lines'];
        if ($kind === 'fabric') {
            $sizeMetres = $est['missing'] || ($card['fabric_override'] && $card['per_pc'] !== null)
                ? [] : array_column($est['lines'], 'metres');
            foreach ($lines as $i => &$line) $line['planned_metres'] = $sizeMetres[$i] ?? $line['planned_qty'] * $per;
            unset($line);
            // Made to measure: this person's own cloth, not the size's usual.
            foreach ($lines as &$line) {
                if (!isset($line['_cloth'])) continue;
                $own = round($line['_cloth'] * $line['planned_qty'], 3);
                $more = $own - (float)$line['planned_metres'];
                $line['planned_metres'] = $own;
                $metres = round($metres + $more, 3);
                if ($fabrics) $fabrics[0]['metres'] = round($fabrics[0]['metres'] + $more, 3);
                unset($line['_cloth']);
            }
            unset($line);
            $per = $pcs > 0 ? round($metres / $pcs, 3) : $per;
        }
        foreach ($lines as &$line) unset($line['_cloth']);
        unset($line);
        return [
            'h' => $h, 'issue_kind' => $kind, 'school_id' => $card['school_id'], 'lines' => $lines, 'fabric_id' => $fabricId, 'fabrics' => $fabrics,
            'pcs' => $pcs, 'metres' => $metres, 'per' => $per,
            'bom_id' => $bomId, 'bom_version' => $kind === 'fabric' ? ($est['lines'][0]['version_no'] ?? null) : null, 'pattern' => $pattern ?: null, 'issue' => $card['issue'],
            'pattern_id' => $patternId ?: ($bomId ? (Database::value('SELECT pattern_id FROM boms WHERE id = ?', [$bomId]) ?: null) : null),
            'reserve_on_release' => $card['reserve_on_release'] ?? false,
        ];
    }

    private static function plannedHeader(array $plan): array
    {
        $h = $plan['h'];
        $h['issue_kind'] = $plan['issue_kind'];
        $h['school_id'] = $plan['school_id'];
        // Cut pieces are already cut: the card starts at stitching. Fabric starts with cutting.
        // Bought goods sent for work (embroidery, printing, alteration) start at stitching too: nothing is cut.
        $h['current_stage'] = in_array($plan['issue_kind'], ['cut_pieces', 'goods'], true) ? 'stitching' : 'cutting';
        $h['pattern_name'] = $plan['pattern'];
        $h['pattern_id'] = isset($plan['pattern_id']) && $plan['pattern_id'] ? (int)$plan['pattern_id'] : null;
        $h['fabric_variant_id'] = $plan['fabric_id'];
        $h['bom_id'] = $plan['bom_id'];
        $h['bom_version'] = $plan['bom_version'];
        $h['metres_per_pc'] = $plan['per'];
        $h['planned_pcs'] = $plan['pcs'];
        $h['planned_metres'] = $plan['metres'];
        return $h;
    }

    /** Round each size's share without losing or adding metres to the card total. */
    private static function distributeMetres(array $lines, float $metres): array
    {
        $weight = array_sum(array_column($lines, 'planned_metres'));
        $running = $assigned = 0.0;
        foreach ($lines as &$line) {
            $running += $weight > 0 ? (float)$line['planned_metres'] : 0.0;
            $through = $weight > 0 ? round($metres * $running / $weight, 3) : 0.0;
            $line['planned_metres'] = round($through - $assigned, 3);
            $assigned = $through;
        }
        return $lines;
    }

    public static function editMeta(array $wo): array
    {
        $status = (string)($wo['status'] ?? '');
        if ($status === 'draft') {
            return ['edit_mode' => 'full', 'edit_reason' => null];
        }
        if (in_array($status, ['completed', 'closed', 'cancelled'], true)) {
            $reasons = [
                'completed' => 'Completed work cards cannot be edited.',
                'closed'    => 'Closed work cards cannot be edited.',
                'cancelled' => 'Cancelled work cards cannot be edited.',
            ];
            return ['edit_mode' => 'none', 'edit_reason' => $reasons[$status]];
        }
        if ($status === 'released' && !self::hasActivity((int)$wo['id'])) {
            return ['edit_mode' => 'full', 'edit_reason' => null];
        }
        return [
            'edit_mode'   => 'details',
            'edit_reason' => 'Material is issued or work has started — garment, sizes, quantities and fabric cannot be changed.',
        ];
    }

    private static function hasActivity(int $id): bool
    {
        return (bool)Database::value(
            'SELECT EXISTS(SELECT 1 FROM wo_issues WHERE wo_id = ?)
                 OR EXISTS(SELECT 1 FROM wo_trim_lines WHERE wo_id = ? AND issued_qty > 0)
                 OR EXISTS(SELECT 1 FROM wo_stage_events WHERE wo_id = ?)
                 OR EXISTS(SELECT 1 FROM wo_receipts WHERE wo_id = ?)
                 OR EXISTS(SELECT 1 FROM jobwork_challans WHERE work_order_id = ?)',
            [$id, $id, $id, $id, $id]
        );
    }

    private static function attachEditMeta(array &$rows): void
    {
        $releasedIds = [];
        foreach ($rows as $row) {
            if (($row['status'] ?? '') === 'released') $releasedIds[] = (int)$row['id'];
        }
        $activeReleased = [];
        if ($releasedIds) {
            $ph = Database::placeholders($releasedIds);
            $sql = "SELECT DISTINCT wo_id FROM (
                        SELECT wo_id FROM wo_issues WHERE wo_id IN ($ph)
                        UNION ALL
                        SELECT wo_id FROM wo_trim_lines WHERE wo_id IN ($ph) AND issued_qty > 0
                        UNION ALL
                        SELECT wo_id FROM wo_stage_events WHERE wo_id IN ($ph)
                        UNION ALL
                        SELECT wo_id FROM wo_receipts WHERE wo_id IN ($ph)
                        UNION ALL
                        SELECT work_order_id AS wo_id FROM jobwork_challans WHERE work_order_id IN ($ph)
                    ) t";
            $params = array_merge($releasedIds, $releasedIds, $releasedIds, $releasedIds, $releasedIds);
            foreach (Database::fetchColumn($sql, $params) as $aid) {
                $activeReleased[(int)$aid] = true;
            }
        }
        foreach ($rows as &$row) {
            $status = (string)($row['status'] ?? '');
            if ($status === 'draft' || ($status === 'released' && empty($activeReleased[(int)$row['id']]))) {
                $row['edit_mode'] = 'full';
                $row['edit_reason'] = null;
            } elseif (in_array($status, ['completed', 'closed', 'cancelled'], true)) {
                $row['edit_mode'] = 'none';
                $row['edit_reason'] = ucfirst($status) . ' work cards cannot be edited.';
            } else {
                $row['edit_mode'] = 'details';
                $row['edit_reason'] = 'Material is issued or work has started — garment, sizes, quantities and fabric cannot be changed.';
            }
        }
        unset($row);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $body = $request->body();
        Idempotency::run($request, 'work_orders.update', function () use ($request, $id, $body) {
            $old = $this->lock($request, $id);
            $meta = self::editMeta($old);
            if ($meta['edit_mode'] === 'none') {
                throw AppException::invalidState((string)$meta['edit_reason']);
            }
            if ($meta['edit_mode'] === 'full') {
                UnitPurchaseReceipt::requireQcDone($id);
                return $this->updateFull($request, $old, $body);
            }
            return $this->updateDetails($request, $old, $body);
        }, true);
    }

    private function updateFull(Request $request, array $old, array $body): array
    {
        $id = (int)$old['id'];
        $in = new Input($body);
        $card = self::readCard($in);
        $in->done();
        if ($card['issue']) {
            throw AppException::invalidState('Save changes first, then issue material from the work card.');
        }
        if ($in->has('status') && $card['h']['status'] !== $old['status']) {
            throw AppException::invalidState('Change status using Release or Cancel on the work card, not Edit.');
        }
        $card['h']['status'] = $old['status'];
        if ((int)$card['h']['sales_order_id'] === (int)$old['sales_order_id']) {
            $sources = array_column(Database::fetchAll('SELECT variant_id, so_line_id FROM work_order_lines WHERE wo_id = ?', [$id]), 'so_line_id', 'variant_id');
            foreach ($card['lines'] as &$line) $line['so_line_id'] ??= $sources[$line['variant_id']] ?? null;
            unset($line);
        }
        $plan = self::planCard($request, $card);
        $header = self::plannedHeader($plan);
        $header['status'] = $old['status'];
        $hadReservation = $old['status'] === 'released'
            && (bool)Database::value('SELECT 1 FROM wo_reservations WHERE wo_id = ? AND open_qty > 0 LIMIT 1', [$id]);
        if ($hadReservation) {
            WoReservations::releaseAll($id);
            Database::execute('DELETE FROM wo_reservations WHERE wo_id = ? AND open_qty = 0', [$id]);
        }
        $planLinesByVar = array_column(
            Database::fetchAll('SELECT variant_id, plan_line_id FROM work_order_lines WHERE wo_id = ? AND plan_line_id IS NOT NULL', [$id]),
            'plan_line_id',
            'variant_id'
        );
        RecordEdit::save($request, 'work_orders', $old, $header, 'wo_updated');
        Database::execute('DELETE FROM work_order_lines WHERE wo_id = ?', [$id]);
        foreach (self::distributeMetres($plan['lines'], $plan['metres']) as $line) {
            $planLineId = (int)$plan['h']['output_item_id'] === (int)$old['output_item_id']
                ? ($planLinesByVar[$line['variant_id']] ?? null)
                : null;
            Database::insert('work_order_lines', ['wo_id' => $id, 'plan_line_id' => $planLineId] + $line);
        }
        WoTrims::snapshot($id, (int)$plan['h']['output_item_id']);
        if ($hadReservation) {
            self::reserveMaterials($request, ['id' => $id, 'plan_id' => $old['plan_id']] + $header);
        }
        if (!empty($old['plan_id'])) {
            ProductionPlans::refreshHolds((int)$old['plan_id']);
        }
        Audit::log(
            $request,
            'wo_lines_updated',
            'work_orders',
            $id,
            ['lines' => (float)$old['planned_pcs'], 'planned_metres' => (float)$old['planned_metres']],
            ['lines' => $plan['lines'], 'planned_pcs' => $plan['pcs'], 'planned_metres' => $plan['metres'], 'reservations_redone' => $hadReservation]
        );
        return [self::load($id, $request->user), 'Work card saved'];
    }

    private function updateDetails(Request $request, array $old, array $body): array
    {
        $id = (int)$old['id'];
        $in = new Input($body);
        $nullInt = static fn(mixed $v): ?int => ($v === null || $v === '') ? null : (int)$v;
        $nullMoney = static fn(mixed $v): ?float => ($v === null || $v === '') ? null : round((float)$v, 2);

        if ($in->has('issue') && $body['issue'] !== null) {
            $in->fail('issue', 'Issue material from the work card, not Edit.');
        }
        if ($in->has('status') && (string)$body['status'] !== (string)$old['status']) {
            $in->fail('status', 'Status cannot be changed while editing.');
        }
        if ($in->has('output_item_id') && (int)$body['output_item_id'] !== (int)$old['output_item_id']) {
            $in->fail('output_item_id', 'Garment cannot be changed after material is issued or work has started.');
        }
        if ($in->has('issue_kind') && (string)$body['issue_kind'] !== (string)$old['issue_kind']) {
            $in->fail('issue_kind', 'Material type cannot be changed after material is issued or work has started.');
        }
        if ($in->has('fabric_variant_id') && $nullInt($body['fabric_variant_id']) !== $nullInt($old['fabric_variant_id'])) {
            $in->fail('fabric_variant_id', 'Fabric cannot be changed after material is issued or work has started.');
        }
        if ($in->has('metres_per_pc') && $body['metres_per_pc'] !== '' && $body['metres_per_pc'] !== null
            && abs((float)$body['metres_per_pc'] - (float)$old['metres_per_pc']) > 0.0005) {
            $in->fail('metres_per_pc', 'Metres per piece cannot be changed after material is issued or work has started.');
        }
        if ($in->has('fabric_source_location_id') && (int)$body['fabric_source_location_id'] !== (int)$old['fabric_source_location_id']) {
            $in->fail('fabric_source_location_id', 'Material source cannot be changed after material is issued or work has started.');
        }
        if ($in->has('receipt_location_id') && (int)$body['receipt_location_id'] !== (int)$old['receipt_location_id']) {
            $in->fail('receipt_location_id', 'Receipt location cannot be changed after material is issued or work has started.');
        }
        if ($in->has('unit_location_id') && (int)$body['unit_location_id'] !== (int)$old['unit_location_id']) {
            $in->fail('unit_location_id', 'Unit cannot be changed after material is issued. Use Split / reassign unit after returning unused material.');
        }
        if ($in->has('work_type') && (string)$body['work_type'] !== (string)$old['work_type']) {
            $in->fail('work_type', 'Work type cannot be changed after material is issued or work has started.');
        }
        if ($in->has('school_id') && $nullInt($body['school_id']) !== $nullInt($old['school_id'])) {
            $in->fail('school_id', 'School cannot be changed after material is issued or work has started.');
        }
        if ($in->has('pattern_id') && $nullInt($body['pattern_id']) !== $nullInt($old['pattern_id'])) {
            $in->fail('pattern_id', 'Pattern cannot be changed after material is issued or work has started.');
        }
        if ($in->has('start_date') && (string)$body['start_date'] !== (string)$old['start_date']) {
            $in->fail('start_date', 'Start date cannot be changed after material is issued or work has started.');
        }
        if ($in->has('job_rate') && $nullMoney($body['job_rate']) !== $nullMoney($old['job_rate'])) {
            $in->fail('job_rate', 'Change job rate through Edit rate / terms on the work card.');
        }
        if ($in->has('lines')) {
            if (!is_array($body['lines'])) {
                $in->fail('lines', 'Sizes and planned quantities cannot be changed after material is issued or work has started.');
            } else {
                $existingLines = [];
                foreach (Database::fetchAll('SELECT variant_id, planned_qty FROM work_order_lines WHERE wo_id = ? AND planned_qty > 0', [$id]) as $rl) {
                    $existingLines[(int)$rl['variant_id']] = round((float)$rl['planned_qty'], 3);
                }
                $sentLines = [];
                foreach ($body['lines'] as $r) {
                    if (!is_array($r)) continue;
                    $vid = (int)($r['variant_id'] ?? 0);
                    $q = round((float)($r['planned_qty'] ?? 0), 3);
                    if ($vid > 0 && $q > 0) $sentLines[$vid] = round(($sentLines[$vid] ?? 0.0) + $q, 3);
                }
                ksort($existingLines);
                ksort($sentLines);
                if ($existingLines !== $sentLines) {
                    $in->fail('lines', 'Sizes and planned quantities cannot be changed after material is issued or work has started.');
                }
            }
        }

        $patch = [];
        if ($in->has('expected_return_date')) {
            $exp = $in->date('expected_return_date', true, 'Expected return date');
            if ($exp !== null && $exp < $old['start_date']) {
                $in->fail('expected_return_date', 'Expected return is before the start date');
            }
            $patch['expected_return_date'] = $exp;
        }
        if ($in->has('due_date')) {
            $due = $in->date('due_date', true, 'Due date');
            if ($due !== null && $due < $old['start_date']) {
                $in->fail('due_date', 'Due date is before the start date');
            }
            $patch['due_date'] = $due;
        }
        if ($in->has('priority')) {
            $patch['priority'] = $in->enum('priority', ['normal', 'high', 'urgent'], true, null, 'Priority');
        }
        if ($in->has('instructions')) {
            $patch['instructions'] = $in->str('instructions', false, 2000, 'Instructions');
        }
        if ($in->has('assigned_staff_id')) {
            $staff = $in->int('assigned_staff_id', false, 1);
            if ($staff && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staff])) {
                $in->fail('assigned_staff_id', 'Choose an active staff member');
            }
            $patch['assigned_staff_id'] = $staff;
        }
        if ($in->has('department')) {
            $patch['department'] = $in->str('department', false, 60, 'Department');
        }
        $in->done();

        RecordEdit::save($request, 'work_orders', $old, $patch, 'wo_updated');
        return [self::load($id, $request->user), 'Work card saved'];
    }

    // A released card's operation stays intact when its outside job rate or planning terms change.
    public function updateTerms(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rateGiven = $in->has('job_rate');
        $rate = $rateGiven ? $in->num('job_rate', false, 0.01, 99999999, 'Job rate') : null;
        $hasDue = $in->has('due_date');
        $due = $hasDue ? $in->date('due_date', true, 'Due date') : null;
        $hasExp = $in->has('expected_return_date');
        $exp = $hasExp ? $in->date('expected_return_date', true, 'Expected return date') : null;
        $hasPriority = $in->has('priority');
        $priority = $hasPriority ? $in->enum('priority', ['normal', 'high', 'urgent'], true, null, 'Priority') : null;
        $hasInstr = $in->has('instructions');
        $instr = $hasInstr ? $in->str('instructions', false, 2000, 'Instructions') : null;
        $reason = $in->str('reason', true, 255, 'Reason');
        if (!$rateGiven && !$hasDue && !$hasExp && !$hasPriority && !$hasInstr && !$in->errors()) {
            $in->fail('job_rate', 'Enter a job rate or updated terms');
        }
        if ($rateGiven && $rate === null && !$in->errors()) {
            $in->fail('job_rate', 'Job rate must be greater than zero');
        }
        $in->done();
        Idempotency::run($request, 'work_orders.terms', function () use ($request, $id, $rateGiven, $rate, $hasDue, $due, $hasExp, $exp, $hasPriority, $priority, $hasInstr, $instr, $reason) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['draft', 'closed', 'cancelled'], true)) {
                throw AppException::invalidState('Edit terms on a released Work Card that is still open.');
            }
            if ($hasDue && $due < $wo['start_date']) throw AppException::validation(['due_date' => 'Due date is before the start date']);
            if ($hasExp && $exp < $wo['start_date']) throw AppException::validation(['expected_return_date' => 'Expected return is before the start date']);
            $metaPatch = [];
            // The unit moved its promise: our own date moves with it, extra days included.
            if ($hasExp && !$hasDue) { $due = date('Y-m-d', strtotime($exp . ' +' . (int)($wo['buffer_days'] ?? 0) . ' days')); $hasDue = true; }
            if ($hasDue && $due !== $wo['due_date']) $metaPatch['due_date'] = $due;
            if ($hasExp && $exp !== $wo['expected_return_date']) $metaPatch['expected_return_date'] = $exp;
            if ($hasPriority && $priority !== $wo['priority']) $metaPatch['priority'] = $priority;
            if ($hasInstr && $instr !== $wo['instructions']) $metaPatch['instructions'] = $instr;
            if ($metaPatch) {
                $beforeMeta = array_intersect_key($wo, $metaPatch);
                Database::update('work_orders', $metaPatch, ['id' => $id]);
                Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$id]);
                Audit::log($request, 'wo_terms_updated', 'work_orders', $id, $beforeMeta, $metaPatch + ['reason' => $reason]);
                $wo = array_replace($wo, $metaPatch);
            }
            if ($rateGiven) {
                self::assertTermsEditable($wo);
                self::lockBillingParty($wo);
                $rate = round((float)$rate, 2);
                if ($wo['job_rate'] === null || $rate !== (float)$wo['job_rate']) {
                    self::assertPendingTermsSafe($wo);
                    if (self::hasBookedJobWork($id)) {
                        Approvals::request($request, 'wo_terms', 'work_order', $id, null, $reason,
                            ['previous_rate' => $wo['job_rate'] === null ? null : (float)$wo['job_rate'], 'job_rate' => $rate], (int)$wo['receipt_location_id']);
                        return [self::load($id, $request->user), 'Work card terms sent for owner approval'];
                    }
                    self::writeTerms($request, $wo, $rate, $reason, false);
                }
            }
            return [self::load($id, $request->user), 'Work card terms saved'];
        }, true);
    }

    private static function assertTermsEditable(array $wo): void
    {
        if ($wo['work_type'] !== 'job_work' || in_array($wo['status'], ['draft', 'closed', 'cancelled'], true)) {
            throw AppException::invalidState('Edit terms on a released outside Work Card that is still open.');
        }
    }

    private static function lockBillingParty(array $wo): void
    {
        Database::value('SELECT p.id FROM locations l JOIN parties p ON p.id = l.party_id WHERE l.id = ? FOR UPDATE', [(int)$wo['unit_location_id']]);
    }

    private static function hasBookedJobWork(int $id): bool
    {
        return (bool)Database::value('SELECT EXISTS(SELECT 1 FROM job_work_bill_items WHERE wo_id = ?)
            OR EXISTS(SELECT 1 FROM job_work_adjustments WHERE wo_id = ? AND (bill_id IS NOT NULL OR debit_note_id IS NOT NULL))', [$id, $id]);
    }

    private static function assertPendingTermsSafe(array $wo): void
    {
        if ($wo['job_rate'] === null || (float)$wo['job_rate'] <= 0 || !self::hasBookedJobWork((int)$wo['id'])) return;
        if (Database::value('SELECT 1 FROM wo_receipts r LEFT JOIN job_work_bill_items j ON j.receipt_id = r.id
            WHERE r.wo_id = ? AND r.good_pcs > 0 AND j.receipt_id IS NULL LIMIT 1', [(int)$wo['id']])) {
            throw AppException::businessRule('Bill the receipts already counted at the existing rate before applying a prospective rate change.');
        }
    }

    private static function writeTerms(Request $request, array $wo, float $rate, string $reason, bool $prospective): void
    {
        $id = (int)$wo['id'];
        Database::execute('UPDATE work_orders SET job_rate = ?, version = version + 1 WHERE id = ?', [$rate, $id]);
        Database::execute('UPDATE wo_receipts r LEFT JOIN job_work_bill_items j ON j.receipt_id = r.id
            SET r.job_rate_snapshot = ? WHERE r.wo_id = ? AND j.receipt_id IS NULL AND (? OR COALESCE(r.job_rate_snapshot, 0) = 0)',
            [$rate, $id, (int)!$prospective]);
        if (!$prospective) {
            Database::execute('UPDATE job_work_adjustments SET rate = ?, amount = ROUND(pcs * ?, 2)
                WHERE wo_id = ? AND bill_id IS NULL AND debit_note_id IS NULL', [$rate, $rate, $id]);
        }
        Audit::log($request, 'wo_terms_updated', 'work_orders', $id, ['job_rate' => $wo['job_rate']],
            ['job_rate' => $rate, 'reason' => $reason, 'prospective' => $prospective]);
    }

    public static function onTermsApproved(Request $request, array $approval): void
    {
        if (($request->user['role'] ?? '') !== 'owner') throw AppException::forbidden('Only the owner can approve prospective Work Card terms.');
        $wo = (new self())->lock($request, (int)$approval['ref_id']);
        self::assertTermsEditable($wo);
        self::lockBillingParty($wo);
        $previous = $wo['job_rate'] === null ? null : (float)$wo['job_rate'];
        if ($previous !== $approval['payload']['previous_rate'] && $previous !== (float)$approval['payload']['previous_rate']) {
            throw AppException::conflict('The Work Card rate changed after this request.');
        }
        self::assertPendingTermsSafe($wo);
        self::writeTerms($request, $wo, (float)$approval['payload']['job_rate'], (string)$approval['reason'], true);
    }

    public static function onTermsRejected(Request $request, array $approval): void
    {
        if (($request->user['role'] ?? '') !== 'owner') throw AppException::forbidden('Only the owner can decide prospective Work Card terms.');
        Audit::log($request, 'wo_terms_rejected', 'work_orders', (int)$approval['ref_id'], null, ['approval_id' => (int)$approval['id']]);
    }

    /** Write a planned card (and what is issued with it). @return int the work order id */
    public static function createCard(Request $request, array $plan, ?int $batchId): int
    {
        $h = self::plannedHeader($plan);
        $h['wo_no'] = Sequence::next('work_order');
        $h['batch_id'] = $batchId;
        $h['created_by'] = (int)$request->user['user_id'];
        $id = Database::insert('work_orders', $h);
        foreach (self::distributeMetres($plan['lines'], $plan['metres']) as $l) Database::insert('work_order_lines', ['wo_id' => $id] + $l);
        WoTrims::snapshot($id, (int)$h['output_item_id']);
        if ($h['status'] === 'released' && ($plan['reserve_on_release'] ?? false)) self::reserveMaterials($request, ['id' => $id] + $h);
        if ($h['sales_order_id']) Database::execute("UPDATE sales_orders SET status = 'to_produce' WHERE id = ? AND status = 'confirmed'", [$h['sales_order_id']]);
        Audit::log($request, 'wo_created', 'work_orders', $id, null, ['wo_no' => $h['wo_no'], 'pcs' => $plan['pcs'], 'metres' => $plan['metres'], 'kind' => $plan['issue_kind'], 'batch_id' => $batchId]);
        if ($plan['issue']) self::performIssue($request, Database::fetch('SELECT * FROM work_orders WHERE id = ? FOR UPDATE', [$id]), $plan['issue'] + ['date' => $plan['issue']['date'] ?? $h['start_date']]);
        return $id;
    }

    /** The shortest cut of a fabric the work card needs: a roll shorter than this cannot give even one piece. */
    private static function shortestPiece(int $woId, array $wo, int $fabricId): float
    {
        if ((int)$wo['fabric_variant_id'] !== $fabricId) return 0.0;
        $perLine = Database::value('SELECT MIN(planned_metres / planned_qty) FROM work_order_lines WHERE wo_id = ? AND planned_qty > 0 AND planned_metres > 0', [$woId]);
        $m = $perLine !== null ? (float)$perLine : (float)$wo['metres_per_pc'];
        $waste = (float)(Database::value('SELECT IF(wastage_included = 1, 0, wastage_pct) FROM boms WHERE id = ?', [(int)($wo['bom_id'] ?? 0)]) ?? 0);
        return round($m / (1 + $waste / 100), 3); // the garment itself, without the wastage allowance
    }

    /**
     * POST /work-orders/{id}/issue  (Idempotency-Key required)
     * kind "fabric" (default): { lot_no?, metres, issue_date, challan?, variant_id?, from_location_id? }
     * kind "cut_pieces":       { lines:[{variant_id, sets}], issue_date, challan?, from_location_id? }
     *   — cut-kit sets move from a stock location to the unit, the lot travelling with them.
     */
    public function issue(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $p = self::readIssue($in);
        $in->done();
        Idempotency::run($request, 'work_orders.issue', function () use ($request, $id, $p) {
            $wo = $this->lock($request, $id);
            $msg = self::performIssue($request, $wo, $p);
            return [self::load($id, $request->user), $msg, 201];
        }, true);
    }

    /**
     * Why an issue of this kind would be extra, or null when it is still due: a fabric card whose cutting stage is over,
     * or a card whose planned fabric / cut pieces / goods have all been issued already.
     */
    /**
     * Planned fabric metres per variant for a fabric-issued work card (supports multi-fabric cut_kit components).
     * @return array<int, float>
     */
    public static function plannedFabrics(array $wo): array
    {
        if (($wo['issue_kind'] ?? 'fabric') !== 'fabric') return [];
        $fid = !empty($wo['fabric_variant_id']) ? (int)$wo['fabric_variant_id'] : 0;
        $total = (float)($wo['planned_metres'] ?? 0);
        if (Database::value('SELECT item_type FROM items WHERE id = ?', [(int)$wo['output_item_id']]) === 'cut_kit') {
            $lines = Database::fetchAll(
                "SELECT l.variant_id, COALESCE(v.size, '') AS size, l.planned_qty AS qty
                   FROM work_order_lines l JOIN item_variants v ON v.id = l.variant_id WHERE l.wo_id = ?",
                [(int)$wo['id']]
            );
            if ($lines) {
                $est = BomController::estimateFor(
                    (int)$wo['output_item_id'],
                    !empty($wo['school_id']) ? (int)$wo['school_id'] : null,
                    $lines,
                    null,
                    !empty($wo['pattern_id']) ? (int)$wo['pattern_id'] : null
                );
                if (!$est['missing'] && count($est['fabrics']) > 1) {
                    $primIds = array_column($est['primary_fabrics'] ?? [], 'variant_id');
                    $estTotal = array_sum(array_column($est['fabrics'], 'metres'));
                    if ((!$fid || in_array($fid, $primIds, true)) && abs($estTotal - $total) <= 0.05) {
                        $out = [];
                        foreach ($est['fabrics'] as $f) $out[(int)$f['variant_id']] = (float)$f['metres'];
                        return $out;
                    }
                }
            }
        }
        return $fid ? [$fid => $total] : [];
    }

    private static function extraIssue(array $wo, string $kind, ?int $variantId = null, array $plannedFabrics = []): ?string
    {
        $id = (int)$wo['id'];
        if ($kind === 'fabric') {
            $stage = $wo['current_stage'] ?? 'cutting';
            if ($stage !== 'cutting' && $wo['issue_kind'] === 'fabric') return 'Cutting is already finished on ' . $wo['wo_no'] . '.';
            if ($variantId && count($plannedFabrics) > 1 && isset($plannedFabrics[$variantId])) {
                $planned = (float)$plannedFabrics[$variantId];
                $issued = (float)Database::value("SELECT COALESCE(SUM(metres), 0) FROM wo_issues WHERE wo_id = ? AND kind = 'fabric' AND variant_id = ?", [$id, $variantId]);
            } else {
                $planned = (float)$wo['planned_metres'];
                $issued = (float)Database::value("SELECT COALESCE(SUM(metres), 0) FROM wo_issues WHERE wo_id = ? AND kind = 'fabric'", [$id]);
            }
            return $planned > 0 && $issued >= $planned - 0.0005 ? sprintf('The planned %s m has already been issued to %s.', Stock::fmt($planned), $wo['wo_no']) : null;
        }
        $planned = (float)$wo['planned_pcs'];
        $issued = (float)Database::value('SELECT COALESCE(SUM(sets), 0) FROM wo_issues WHERE wo_id = ? AND kind = ?', [$id, $kind]);
        return $planned > 0 && $issued >= $planned - 0.0005 ? sprintf('All %s planned %s have already been issued to %s.', Stock::fmt($planned), $kind === 'goods' ? 'pieces' : 'sets', $wo['wo_no']) : null;
    }

    /** The issue payload of either kind. */
    private static function readIssue(Input $in): array
    {
        $kind = $in->enum('kind', ['fabric', 'cut_pieces', 'goods'], false, 'fabric');
        $p = ['kind' => $kind, 'date' => $in->date('issue_date', false, 'Issue date'), 'challan' => $in->str('challan', false, 120), 'from' => $in->int('from_location_id', false, 1),
              'trims' => $in->bool('with_trims', false), 'reason' => $in->str('reason', false, 200)];
        if ($kind === 'fabric') {
            $p['lot'] = (string)($in->str('lot_no', false, 40) ?? '');
            $p['rolls'] = [];
            if ($in->has('rolls')) {
                foreach ($in->rows('rolls', true, 50, 'roll') as $i => $line) {
                    $ri = new Input($line);
                    $roll = $ri->int('roll_id', false, 1);
                    $lot = $ri->str('lot_no', false, 40) ?? '';
                    $qty = $ri->qty('metres', true, false, 'Metres issued');
                    $in->absorb($ri, "rolls.$i");
                    $p['rolls'][] = ['roll_id' => $roll, 'lot' => $lot, 'metres' => $qty];
                }
            }
            $p['metres'] = $in->qty('metres', !$p['rolls'], false, 'Metres issued');
            if ($p['rolls']) {
                $sum = round(array_sum(array_column($p['rolls'], 'metres')), 3);
                if ($p['metres'] !== null && abs($p['metres'] - $sum) > 0.0004) $in->fail('metres', 'Metres must match the roll breakdown');
                $p['metres'] = $sum;
            }
            $p['variant'] = $in->int('variant_id', false, 1);
        } else {
            $p['lines'] = [];
            foreach ($in->rows('lines', true, 60, $kind === 'goods' ? 'goods line' : 'cut piece size') as $i => $r) {
                $li = new Input($r);
                // Goods are counted in pieces ("qty"); cut pieces in sets. Both are kept as wo_issues.sets.
                $l = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, $kind === 'goods' ? 'Goods' : 'Cut pieces'), 'sets' => $li->num($kind === 'goods' && $li->has('qty') ? 'qty' : 'sets', false, 0) ?? 0.0];
                $in->absorb($li, "lines.$i");
                if ($l['sets'] > 0) $p['lines'][] = $l;
            }
            if (!$p['lines'] && !$in->errors()) $in->fail('lines', $kind === 'goods' ? 'Enter the pieces issued for at least one size' : 'Enter the sets issued for at least one size');
        }
        return $p;
    }

    /**
     * Hand material to the unit. The source gives it up and the unit holds it as work-in-progress, lot
     * included; the job's age starts at its first issue. @return string the message to show
     */
    private static function performIssue(Request $request, array $wo, array $p): string
    {
        $id = (int)$wo['id'];
        if (!in_array($wo['status'], ['released', 'fabric_issued', 'in_progress', 'part_received'], true)) {
            throw AppException::invalidState('Material can be issued to a released, open work card (this one is ' . str_replace('_', ' ', $wo['status']) . ').');
        }
        if ($p['kind'] !== $wo['issue_kind']) throw AppException::validation(['kind' => 'Issue the material this work card was planned for. Use a separate work card for a different material kind.']);
        $plannedFabrics = $p['kind'] === 'fabric' ? self::plannedFabrics($wo) : [];
        $vid = $p['kind'] === 'fabric' ? ($p['variant'] ?? ($wo['fabric_variant_id'] !== null ? (int)$wo['fabric_variant_id'] : 0)) : 0;
        // After the cutting stage, or once the planned material is all out, more is an exception (a re-cut, a shortage): say why.
        $extra = self::extraIssue($wo, $p['kind'], $vid ?: null, $plannedFabrics);
        $reason = trim((string)($p['reason'] ?? ''));
        if ($extra !== null && $reason === '') {
            throw AppException::validation(['reason' => $extra . ' Say why more is needed (a re-cut, a shortage).']);
        }
        if ($extra !== null) $p['challan'] = trim(($p['challan'] ? $p['challan'] . ' · ' : '') . 'Extra: ' . $reason);
        $source = $p['from'] ?? (int)$wo['fabric_source_location_id'];
        $unit = (int)$wo['unit_location_id'];
        Scope::assert($request, $source, ['fabric' => 'the fabric source location', 'goods' => 'the goods source location'][$p['kind']] ?? 'the cut pieces source location');
        JobworkChallan::assertRoute($source, $unit);
        $uid = (int)$request->user['user_id'];
        $date = $p['date'] ?? date('Y-m-d');
        $challan = []; // what goes on the job-work challan when the unit belongs to an outside job worker
        if ($p['kind'] === 'fabric') {
            if (!$vid) throw AppException::validation(['variant_id' => 'Choose the fabric to issue']);
            if (Stock::variant($vid)['item_type'] !== 'fabric') throw AppException::validation(['variant_id' => 'Only fabric is issued this way — cut pieces are issued as cut pieces']);
            if ($plannedFabrics && !isset($plannedFabrics[$vid])) throw AppException::validation(['variant_id' => 'This work card uses another fabric. Its issues and consumption must use the planned fabric.']);
            $metres = (float)$p['metres'];
            WoReservations::lockStock($vid, $source);
            WoReservations::consume($id, $vid, $source, $metres);
            $free = ProductionPlans::freeForPlan((int)($wo['plan_id'] ?? 0), $vid, $source);
            if ($metres > $free + 0.0004) throw AppException::businessRule('Only ' . Stock::fmt($free) . ' m is free for this work card at the source. Fabric held for another school job card cannot be issued.');
            $skuRate = Valuation::bookUnitCost($vid) ?? Costing::unitCost($vid);
            $no = Sequence::next('wo_issue');
            $iid = Database::insert('wo_issues', [
                'issue_no' => $no, 'wo_id' => $id, 'variant_id' => $vid, 'kind' => 'fabric', 'lot_no' => $p['lot'], 'from_location_id' => $source,
                'metres' => $metres, 'issue_date' => $date, 'challan' => $p['challan'], 'created_by' => $uid,
            ]);
            // A named roll / lot is issued as is; otherwise the oldest rolls first. The lot travels
            // with the fabric so the unit's WIP still says which roll it came from.
            $lots = [];
            foreach ($p['rolls'] as $r) {
                $lot = $r['lot'];
                if ($r['roll_id']) {
                    $roll = Database::fetch('SELECT lot_no, variant_id, status FROM fabric_rolls WHERE id = ?', [$r['roll_id']]);
                    if (!$roll || (int)$roll['variant_id'] !== $vid || $roll['status'] === 'scrapped') throw AppException::validation(['rolls' => 'Choose available rolls of the Work Card fabric']);
                    $lot = $roll['lot_no'];
                }
                if (isset($lots[$lot])) throw AppException::validation(['rolls' => 'List each roll or lot once']);
                if ($r['metres'] > Stock::bucket($vid, $source, $lot, 'on_hand') + 0.0004) throw AppException::businessRule('The selected roll does not hold those metres at the issue location.');
                $lots[$lot] = [$lot, $r['metres']];
            }
            $onePiece = self::shortestPiece($id, $wo, $vid);
            if (!$lots && $p['lot'] !== '') $lots = [[$p['lot'], $metres]];
            if ($lots && $onePiece > 0 && $reason === '') {
                // The rolls chosen by hand: how many whole garments can they give?
                $whole = 0;
                foreach ($lots as [$l, $take]) $whole += $l === '' ? (int)floor(($take + 0.0005) / $onePiece) : (int)floor((min($take, Stock::bucket($vid, $source, $l, 'on_hand')) + 0.0005) / $onePiece);
                $want = (int)floor(($metres + 0.0005) / $onePiece);
                if ($whole < $want) throw AppException::validation(['reason' => "These rolls give only $whole whole pieces of " . Stock::fmt($onePiece) . ' m, not ' . $want . '. Choose longer rolls, or say why these can be used.']);
            }
            if (!$lots) {
                [$lots, $short] = Stock::pickWhole($vid, $source, $metres, $onePiece);
                if ($short > 0.0005 && $short + 0.0005 >= min($onePiece, $metres) && $onePiece > 0 && Stock::available($vid, $source) + 0.0005 >= $metres) {
                    throw AppException::businessRule('Only ' . Stock::fmt(round($metres - $short, 3)) . ' m is in rolls long enough for one piece (' . Stock::fmt($onePiece) . ' m). The rest is short ends: issue less, choose the rolls yourself, or use them for smaller garments.');
                }
                if ($short > 0.0004) $lots = Stock::pickLots($vid, $source, $metres);
            }
            $lots = array_values($lots);
            // Fabric reserved for this card at its release (a production plan) is used up first.
            foreach ($lots as [$l, $take]) {
                $lotRate = ($l !== '' ? Valuation::lotUnitCost($vid, $l) : null) ?? $skuRate;
                // Spare cloth already at this unit: it only changes from spare to this card's.
                Stock::move($vid, $source, $l, -$take, 'wo_issue', $source === $unit ? 'unit_spare' : 'wo_issue', $iid, $id, $uid, 'on_hand', 'To ' . $wo['wo_no'], $lotRate);
                Stock::move($vid, $unit, $l, $take, 'wo_issue', 'wo_issue', $iid, $id, $uid, 'on_hand', 'For ' . $wo['wo_no'], $lotRate);
            }
            if ($p['lot'] === '' && count($lots) === 1) Database::execute('UPDATE wo_issues SET lot_no = ? WHERE id = ?', [$lots[0][0], $iid]);
            $challan[] = ['variant_id' => $vid, 'qty' => $metres, 'wo_issue_id' => $iid];
            $msg = "Issued $metres m ($no)";
            // M8: one garment must be cut from one shade.
            $shades = Database::fetchColumn("SELECT DISTINCT r.shade FROM stock_movements m JOIN fabric_rolls r ON r.variant_id = m.variant_id AND r.lot_no = m.lot_no
                WHERE m.source_type = 'wo_issue' AND m.source_line_id = ? AND m.variant_id = ? AND m.location_id = ? AND r.shade IS NOT NULL AND r.shade <> ''", [$id, $vid, $unit]);
            if (count($shades) > 1) $msg .= '. This work card now has ' . count($shades) . ' shades (' . implode(', ', $shades) . '): cut every garment from one shade only.';
            // The standard is for the cloth's usual width; a narrow roll gives fewer pieces.
            $usual = (float)(Database::value('SELECT i.fabric_width FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$vid]) ?: 0);
            $narrow = $usual > 0 ? Database::fetchAll('SELECT roll_no, width_in FROM fabric_rolls WHERE variant_id = ? AND width_in > 0 AND width_in < ? AND lot_no IN (' . Database::placeholders($lots) . ')', array_merge([$vid, $usual - 1], array_column($lots, 0))) : [];
            if ($narrow) $msg .= '. ' . implode(', ', array_map(fn($r) => $r['roll_no'] . ' is ' . Stock::fmt((float)$r['width_in']) . ' inch', $narrow)) . ' wide, the standard is for ' . Stock::fmt($usual) . ' inch: it may need up to ' . (int)round(($usual / (float)min(array_column($narrow, 'width_in')) - 1) * 100) . ' % more cloth';
            // The standard already allows for the cloth's usual shrinkage; a roll that shrinks more needs more.
            $shrinks = (float)(Database::value('SELECT i.shrinkage_pct FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$vid]) ?: 0);
            foreach (Database::fetchAll('SELECT roll_no, shrinkage_pct FROM fabric_rolls WHERE variant_id = ? AND shrinkage_pct > ? AND shrinkage_pct < 100 AND lot_no IN (' . Database::placeholders($lots) . ')', array_merge([$vid, $shrinks + 0.004], array_column($lots, 0))) as $r) {
                $msg .= '. ' . $r['roll_no'] . ' shrinks ' . Stock::fmt((float)$r['shrinkage_pct']) . ' %, the usual is ' . Stock::fmt($shrinks) . ' %: it may need ' . round(((100 - $shrinks) / (100 - (float)$r['shrinkage_pct']) - 1) * 100, 1) . ' % more cloth';
            }
            Audit::log($request, 'wo_fabric_issued', 'work_orders', $id, null, ['issue_no' => $no, 'metres' => $metres, 'lot' => $p['lot'], 'rolls' => $lots]);
        } else {
            $woSchool = $wo['school_id'] !== null ? (int)$wo['school_id'] : null;
            $total = 0.0;
            $nos = [];
            $goods = $p['kind'] === 'goods';
            foreach ($p['lines'] as $l) {
                $v = Stock::variant($l['variant_id']);
                if ($goods) {
                    // Bought garments handed over for work: embroidery, printing, alteration. Whole pieces only.
                    if ($v['item_type'] !== 'garment') throw AppException::validation(['lines' => $v['label'] . ' is not a garment']);
                    Stock::assertWholeUnits($v, $l['sets']);
                } elseif ($v['item_type'] !== 'cut_kit' || $v['uom'] !== 'set') throw AppException::validation(['lines' => $v['label'] . ' is not a cut-piece set']);
                Stock::assertWholeUnits($v, $l['sets']);
                $sizes = Database::fetchColumn('SELECT v.size FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id WHERE wl.wo_id = ?', [$id]);
                if (!in_array($v['size'], $sizes, true)) throw AppException::validation(['lines' => $v['label'] . ' is not a size planned on this work card']);
                if ($goods && (int)$v['item_id'] !== (int)$wo['output_item_id']) throw AppException::validation(['lines' => 'Send the garment this work card will return, with its recorded sizes.']);
                if ($goods && $wo['sales_order_id']) {
                    SalesOrderService::releaseFitBase($id, (int)$wo['sales_order_id'], (int)$l['variant_id'], $source, $l['sets']);
                }
                $kitSchool = Database::value('SELECT school_id FROM items WHERE id = ?', [$v['item_id']]);
                if ($woSchool && $kitSchool && (int)$kitSchool !== $woSchool) throw AppException::businessRule($v['label'] . ' is cut for another school.');
                $no = Sequence::next('wo_issue');
                $iid = Database::insert('wo_issues', [
                    'issue_no' => $no, 'wo_id' => $id, 'variant_id' => $l['variant_id'], 'kind' => $goods ? 'goods' : 'cut_pieces', 'lot_no' => '', 'from_location_id' => $source,
                    'metres' => 0, 'sets' => $l['sets'], 'issue_date' => $date, 'challan' => $p['challan'], 'created_by' => $uid,
                ]);
                if ($goods) LogoStock::release((int)$l['variant_id'], $source, $l['sets']);
                $lots = Stock::pickLots($l['variant_id'], $source, $l['sets']);
                WoReservations::consume($id, (int)$l['variant_id'], $source, $l['sets']);
                $rate = Costing::unitCost((int)$l['variant_id']);
                foreach ($lots as [$lot, $take]) {
                    Stock::move($l['variant_id'], $source, $lot, -$take, 'wo_issue', $source === $unit ? 'unit_spare' : 'wo_issue', $iid, $id, $uid, 'on_hand', 'To ' . $wo['wo_no'], $rate);
                    Stock::move($l['variant_id'], $unit, $lot, $take, 'wo_issue', 'wo_issue', $iid, $id, $uid, 'on_hand', 'For ' . $wo['wo_no'], $rate);
                }
                if (count($lots) === 1) Database::execute('UPDATE wo_issues SET lot_no = ? WHERE id = ?', [$lots[0][0], $iid]);
                $challan[] = ['variant_id' => $l['variant_id'], 'qty' => $l['sets'], 'wo_issue_id' => $iid];
                $total += $l['sets'];
                $nos[] = $no;
            }
            $msg = 'Issued ' . Stock::many((float)$total, $goods ? 'piece' : 'set') . ($goods ? ' for work (' : ' of cut pieces (') . implode(', ', $nos) . ')';
            Audit::log($request, $goods ? 'wo_goods_issued' : 'wo_cut_pieces_issued', 'work_orders', $id, null, ['issues' => $nos, 'sets' => $total]);
        }
        if ($p['trims'] && WoTrims::status($wo)['outstanding'] > 0) {
            $trims = WoTrims::issue($request, $wo, null, $date, $source, $challan);
            $msg .= ' + ' . count($trims) . ' trim' . (count($trims) === 1 ? '' : 's');
        }
        if ($source === $unit) foreach ($challan as $c) if (!empty($c['wo_issue_id'])) JobworkChallan::settleSpare($unit, (int)$c['variant_id'], (float)$c['qty'], $date, $uid, 'Used for ' . $wo['wo_no'] . ' at the same unit');
        $cid = JobworkChallan::create($request, $wo, $challan, $date, 'job_work', $p['challan']);
        if ($cid) $msg .= ' — challan ' . Database::value('SELECT challan_no FROM jobwork_challans WHERE id = ?', [$cid]);
        Database::execute("UPDATE work_orders SET status = IF(status = 'released', 'fabric_issued', status), first_issued_on = COALESCE(first_issued_on, ?), version = version + 1 WHERE id = ?", [$date, $id]);
        if (!empty($wo['plan_id'])) ProductionPlans::refreshHolds((int)$wo['plan_id']);
        return $msg;
    }

    /**
     * Hand freshly cut cut-kit sets from a posted cut order directly to a cut-pieces work card.
     * Creates wo_issues (with cut_id), moves stock from cutting location to unit, creates GST delivery challan if outside job-worker, and marks the card issued.
     * @param array<int, array{variant_id:int, sets:float, rate:?float}> $cutLines
     */
    public static function issueCutSetsFromCut(Request $request, array $wo, int $cutId, string $cutNo, int $fromLoc, string $date, array $cutLines): string
    {
        $woId = (int)$wo['id'];
        $unit = (int)$wo['unit_location_id'];
        $uid = (int)$request->user['user_id'];
        $byVar = [];
        foreach ($cutLines as $l) {
            $vid = (int)$l['variant_id'];
            $sets = (float)$l['sets'];
            if ($sets <= 0) continue;
            $byVar[$vid] ??= ['sets' => 0.0, 'value' => 0.0, 'has_cost' => true];
            $byVar[$vid]['sets'] = round($byVar[$vid]['sets'] + $sets, 3);
            if ($l['rate'] === null) $byVar[$vid]['has_cost'] = false;
            else $byVar[$vid]['value'] += $sets * (float)$l['rate'];
        }
        if (!$byVar) return '';

        $challan = [];
        $nos = [];
        $total = 0.0;
        foreach ($byVar as $vid => $row) {
            $sets = $row['sets'];
            $rate = $row['has_cost'] ? round($row['value'] / $sets, 4) : (Valuation::bookUnitCost($vid, $date) ?? Costing::unitCost($vid));
            $no = Sequence::next('wo_issue');
            $iid = Database::insert('wo_issues', [
                'issue_no' => $no,
                'wo_id' => $woId,
                'variant_id' => $vid,
                'kind' => 'cut_pieces',
                'lot_no' => '',
                'from_location_id' => $fromLoc,
                'metres' => 0,
                'sets' => $sets,
                'issue_date' => $date,
                'challan' => $cutNo,
                'cut_id' => $cutId,
                'created_by' => $uid,
            ]);
            WoReservations::consume($woId, $vid, $fromLoc, $sets);
            if ($fromLoc !== $unit) {
                Stock::move($vid, $fromLoc, '', -$sets, 'wo_issue', 'wo_issue', $iid, $woId, $uid, 'on_hand', 'To ' . $wo['wo_no'] . " ($cutNo)", $rate);
                Stock::move($vid, $unit, '', $sets, 'wo_issue', 'wo_issue', $iid, $woId, $uid, 'on_hand', 'For ' . $wo['wo_no'] . " ($cutNo)", $rate);
                $challan[] = ['variant_id' => $vid, 'qty' => $sets, 'wo_issue_id' => $iid, 'rate' => $rate, 'from_location_id' => $fromLoc];
            }
            $total = round($total + $sets, 3);
            $nos[] = $no;
        }
        $cid = $challan ? JobworkChallan::create($request, $wo, $challan, $date, 'job_work', $cutNo) : null;
        Database::execute(
            "UPDATE work_orders SET status = IF(status = 'released', 'fabric_issued', status), first_issued_on = COALESCE(first_issued_on, ?), version = version + 1 WHERE id = ?",
            [$date, $woId]
        );
        if (!empty($wo['plan_id'])) ProductionPlans::refreshHolds((int)$wo['plan_id']);
        Audit::log($request, 'wo_cut_pieces_issued', 'work_orders', $woId, null, ['cut_id' => $cutId, 'cut_no' => $cutNo, 'issues' => $nos, 'sets' => $total, 'challan_id' => $cid]);
        $msg = 'issued to ' . $wo['wo_no'] . ' (' . implode(', ', $nos) . ')';
        if ($cid) $msg .= ' · challan ' . Database::value('SELECT challan_no FROM jobwork_challans WHERE id = ?', [$cid]);
        return $msg;
    }

    /** Undo cut-pieces issued from a cut order back to the cutting location so cancel() can safely reverse cut_output. */
    public static function reverseCutSetsFromCut(Request $request, array $wo, int $cutId, string $cutNo, string $note): void
    {
        $issues = Database::fetchAll('SELECT * FROM wo_issues WHERE cut_id = ? FOR UPDATE', [$cutId]);
        if (!$issues) return;
        $woId = (int)$wo['id'];
        if (in_array($wo['status'], ['completed', 'closed', 'cancelled'], true)) {
            throw AppException::invalidState("Cut sets from $cutNo cannot be undone because work card {$wo['wo_no']} is {$wo['status']}.");
        }
        $unit = (int)$wo['unit_location_id'];
        $uid = (int)$request->user['user_id'];
        $issueIds = array_map(fn($x) => (int)$x['id'], $issues);
        $ph = Database::placeholders($issueIds);
        if (Database::value("SELECT 1 FROM jobwork_challan_lines WHERE wo_issue_id IN ($ph) AND (consumed_qty + returned_qty + scrap_qty) > 0.0004 LIMIT 1", $issueIds)) {
            throw AppException::invalidState("Cut sets from $cutNo have already been settled against a challan on {$wo['wo_no']}.");
        }
        $challanIds = [];
        foreach ($issues as $iss) {
            $vid = (int)$iss['variant_id'];
            $sets = (float)$iss['sets'];
            $fromLoc = (int)$iss['from_location_id'];
            if (!empty($iss['challan_id'])) $challanIds[(int)$iss['challan_id']] = true;
            if ($fromLoc !== $unit && $sets > 0) {
                if (Stock::bucket($vid, $unit, '', 'on_hand') + 0.0004 < $sets || self::setsLeft($woId, $vid, $unit) + 0.0004 < $sets) {
                    throw AppException::invalidState("Cut sets from $cutNo are no longer available to return from " . Stock::location($unit)['name'] . '.');
                }
                $rate = Database::value("SELECT unit_cost FROM stock_movements WHERE source_type = 'wo_issue' AND source_id = ? AND qty > 0 ORDER BY id DESC LIMIT 1", [(int)$iss['id']]);
                $rate = $rate === null ? null : (float)$rate;
                Stock::move($vid, $unit, '', -$sets, 'wo_issue', 'wo_issue', (int)$iss['id'], $woId, $uid, 'on_hand', $note, $rate);
                Stock::move($vid, $fromLoc, '', $sets, 'wo_issue', 'wo_issue', (int)$iss['id'], $woId, $uid, 'on_hand', $note, $rate);
            }
        }
        foreach (array_keys($challanIds) as $cid) {
            if (Database::value("SELECT 1 FROM jobwork_challans WHERE id = ? AND status <> 'cancelled' LIMIT 1", [$cid])) {
                Database::execute(
                    "UPDATE jobwork_challans SET status = 'cancelled', voided_at = NOW(), voided_by = ?, void_reason = ?, wo_issue_id = NULL WHERE id = ?",
                    [$uid, $note, $cid]
                );
                Audit::log($request, 'jw_challan_voided', 'jobwork_challans', $cid, ['status' => 'issued'], ['status' => 'cancelled', 'reason' => $note]);
            }
        }
        Database::execute("UPDATE jobwork_challan_lines SET wo_issue_id = NULL WHERE wo_issue_id IN ($ph)", $issueIds);
        Database::execute("DELETE FROM wo_issues WHERE id IN ($ph)", $issueIds);
        if ($wo['status'] === 'fabric_issued'
            && !Database::value('SELECT 1 FROM wo_issues WHERE wo_id = ? LIMIT 1', [$woId])
            && !Database::value('SELECT 1 FROM wo_trim_lines WHERE wo_id = ? AND issued_qty > returned_qty LIMIT 1', [$woId])) {
            Database::execute("UPDATE work_orders SET status = 'released', first_issued_on = NULL, version = version + 1 WHERE id = ?", [$woId]);
        }
    }

    /**
     * POST /work-orders/{id}/stage { stage, lines?:[{variant_id,qty}], qty?, note? }.
     * Quantities describe the stage LEFT. Old total-only calls remain valid; never invent their size mix.
     * Stages only move forward; a unit's people can move only their own unit's cards (Scope). The first
     * stage update also marks the card in progress: the unit has the material and has started.
     */
    public function stage(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $stage = $in->enum('stage', self::STAGES, true, null, 'Stage');
        $qty = $in->num('qty', false, 0);
        $note = $in->str('note', false, 255);
        $batch = $in->bool('record_batch');
        $worker = $in->int('worker_id', false, 1) ?? $in->int('staff_id', false, 1);
        $warningReason = $in->str('warning_reason', false, 180);
        $lines = null;
        if ($in->has('lines')) {
            $lines = [];
            $seen = [];
            foreach ($in->rows('lines', true) as $i => $row) {
                $li = new Input($row);
                $vid = $li->int('variant_id', true, 1);
                $n = $li->num('qty', true, 0);
                if ($n !== null && $n !== floor($n)) $li->fail('qty', 'Record whole pieces at a process stage');
                if ($vid !== null && isset($seen[$vid])) $li->fail('variant_id', 'Record each size only once');
                if ($vid !== null) $seen[$vid] = true;
                $in->absorb($li, "lines.$i");
                $lines[] = ['variant_id' => $vid, 'qty' => $n];
            }
            $sum = array_sum(array_column($lines, 'qty'));
            if ($qty !== null && abs($qty - $sum) > 0.0001) $in->fail('qty', 'Pieces must equal the sum of the size lines');
            $qty = $sum;
        }
        if ($batch && ($qty === null || $qty <= 0 || !$lines)) $in->fail('lines', 'Enter finished pieces for at least one size');
        $in->done();
        Idempotency::run($request, 'work_orders.stage', function () use ($request, $id, $stage, $qty, $note, $lines, $batch, $worker, $warningReason) {
            $wo = $this->lock($request, $id);
            Scope::assert($request, (int)$wo['unit_location_id'], 'this work card');
            if (!in_array($wo['status'], ['fabric_issued', 'in_progress', 'part_received', 'completed'], true)) {
                throw AppException::invalidState('The stage can be updated once material is issued and until the job is closed (this card is ' . str_replace('_', ' ', $wo['status']) . ').');
            }
            $cur = $wo['current_stage'] ?? 'cutting';
            if ($qty !== null && abs($qty - round($qty)) > 0.0001) throw AppException::validation(['qty' => 'Record whole pieces at a process stage']);
            $target = array_search($stage, self::STAGES, true);
            $current = array_search($cur, self::STAGES, true);
            if (!$batch && $target <= $current) {
                throw AppException::businessRule('This work card is already at ' . self::STAGE_LABEL[$cur] . '. A stage can only move forward.');
            }
            $first = $wo['issue_kind'] === 'fabric' ? 0 : 1;
            if ($batch && ($target < $first || $target > $current || $stage === 'done')) {
                throw AppException::validation(['stage' => 'Record a batch at the current or an earlier production stage']);
            }
            if ($worker && ($wo['work_type'] !== 'in_house' || self::isUnitViewer($request->user) ||
                !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$worker]))) {
                throw AppException::validation(['worker_id' => 'Choose an active in-house worker']);
            }
            $station = $batch ? $stage : $cur;
            $warnings = [];
            if (!$batch && $target > $current + 1) {
                $skipped = array_slice(self::STAGES, $current + 1, $target - $current - 1);
                $msgSkip = 'Skipped ' . implode(', ', array_map(fn($s) => self::STAGE_LABEL[$s], $skipped));
                if ($wo['work_type'] === 'in_house') {
                    $paidSkipped = array_filter($skipped, fn($s) => StageWageController::rateFor((int)$wo['output_item_id'], $s) !== null
                        && !self::hasPaidStageBatch($id, $s, $lines, $qty ?? (float)$wo['planned_pcs']));
                    if ($paidSkipped) {
                        $labels = implode(', ', array_map(fn($s) => self::STAGE_LABEL[$s], $paidSkipped));
                        if (!$warningReason) throw AppException::validation(['warning_reason' => "Record wages for $labels or explain why they are skipped."]);
                        $msgSkip .= " (wages skipped for $labels)";
                    }
                }
                $warnings[] = $msgSkip;
            }
            $savedLines = [];
            if ($lines !== null) {
                $detail = self::load($id);
                $progress = array_column(self::stageProgress($detail, $station), null, 'stage')[$station];
                $expected = array_column($progress['lines'], null, 'variant_id');
                $given = [];
                foreach ($lines as $line) {
                    $vid = $line['variant_id'];
                    if (!isset($expected[$vid])) throw AppException::validation(['lines' => 'A size is not on this work card']);
                    $exp = $expected[$vid];
                    $done = ($exp['done'] ?? 0) + $line['qty'];
                    if ($line['qty'] > 0 && $done > $exp['expected']) {
                        $why = $exp['expected_from_stage'] !== null ? ' after ' . self::STAGE_LABEL[$exp['expected_from_stage']] . '; a size cannot finish ' . self::STAGE_LABEL[$station] . ' with more pieces than the earlier stage finished' : '';
                        $warning = 'Size ' . $exp['size'] . ': ' . $done . ' done, but only ' . $exp['expected'] . ' are expected' . $why;
                        if (!$warningReason) throw AppException::businessRule($warning);
                        $warnings[] = $warning;
                    }
                    $given[$vid] = (int)$line['qty'];
                }
                foreach ($progress['lines'] as $line) {
                    $n = $given[$line['variant_id']] ?? 0;
                    if (!$batch || $n > 0) $savedLines[] = ['variant_id' => $line['variant_id'], 'qty' => $n];
                }
            }
            Database::execute("UPDATE work_orders SET current_stage = ?, status = IF(status = 'fabric_issued', 'in_progress', status), version = version + 1 WHERE id = ?", [$batch ? $cur : $stage, $id]);
            $warningNote = $warnings ? mb_substr(implode(' | ', $warnings), 0, 255) : null;
            $eventId = Database::insert('wo_stage_events', ['wo_id' => $id, 'stage' => $stage, 'qty' => $qty, 'note' => $note,
                'updated_by' => (int)$request->user['user_id'], 'is_batch' => (int)$batch, 'worker_id' => $worker, 'staff_id' => $worker,
                'warning_note' => $warningNote, 'warning_reason' => $warningReason]);
            $wageRate = $savedLines && $wo['work_type'] === 'in_house' ? StageWageController::rateFor((int)$wo['output_item_id'], $station) : null;
            // The worker is frozen on every wage line (payroll pays piece-rate people from it): the one named, else the staff row of the login recording the stage.
            $wageWorker = $wageRate === null ? null : ($worker ?: (Database::value('SELECT id FROM staff WHERE user_id = ?', [(int)$request->user['user_id']]) ?: null));
            foreach ($savedLines as $line) Database::insert('wo_stage_lines', ['event_id' => $eventId, 'wo_id' => $id, 'stage' => $station, 'rate' => $wageRate, 'amount' => $wageRate === null ? 0 : round($line['qty'] * $wageRate, 2),
                'worker_staff_id' => $wageWorker] + $line);
            Audit::log($request, 'wo_stage', 'work_orders', $id, ['stage' => $cur], ['stage' => $stage, 'finished_stage' => $station,
                'qty' => $qty, 'lines' => $savedLines, 'batch' => $batch, 'worker_id' => $worker, 'warnings' => $warnings, 'warning_reason' => $warningReason]);
            return [self::load($id, $request->user), $batch ? self::STAGE_LABEL[$station] . ' batch recorded' : $wo['wo_no'] . ' is now at ' . self::STAGE_LABEL[$stage]];
        }, true);
    }

    private static function hasPaidStageBatch(int $id, string $stage, ?array $lines, float $qty): bool
    {
        $earned = array_column(Database::fetchAll("SELECT variant_id, SUM(qty) AS qty FROM wo_stage_lines
            WHERE wo_id = ? AND stage = ? AND rate IS NOT NULL AND qty > 0 GROUP BY variant_id", [$id, $stage]), 'qty', 'variant_id');
        if (!$earned || array_sum($earned) < $qty) return false;
        foreach ($lines ?? [] as $line) {
            if ($line['qty'] > ($earned[$line['variant_id']] ?? 0)) return false;
        }
        return true;
    }

    // POST /work-orders/{id}/start — the unit acknowledges the fabric and starts.
    public function start(Request $request): void
    {
        $id = (int)$request->param('id');
        $wo = Database::transaction(function () use ($request, $id) {
            $wo = $this->lock($request, $id);
            if ($wo['status'] !== 'fabric_issued') throw AppException::invalidState('Start after the fabric is issued.');
            Database::execute("UPDATE work_orders SET status = 'in_progress', version = version + 1 WHERE id = ?", [$id]);
            Audit::log($request, 'wo_started', 'work_orders', $id);
            return self::load($id, $request->user);
        });
        Response::success($wo, 'Marked in progress');
    }

    /**
     * POST /work-orders/{id}/receive  (Idempotency-Key required)
     * { received_date, location_id?, lines:[{variant_id, good_qty, rejected_qty?}], used_metres (when fabric was issued),
     *   returned_metres?, scrap_metres?, scrap_reason?, variance_reason?, used_sets?:[{variant_id, sets}], returned_sets?:[{variant_id, sets}] }
     * Cut pieces the unit was issued are used up one set per piece reported (good + rejected) of the same size, unless
     * used_sets says otherwise; sets it sends back go to the job's source location.
     */
    public function receive(Request $request): void
    {
        self::assertWarehouseActor($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $date = $in->date('received_date', true, 'Received date');
        $loc = $in->int('location_id', false, 1);
        $used = $in->num('used_metres', false, 0, 99999999, 'Actual used metres');
        $returned = $in->num('returned_metres', false, 0) ?? 0.0;
        $scrap = $in->num('scrap_metres', false, 0) ?? 0.0;
        $scrapReason = $in->str('scrap_reason', false, 120);
        $varReason = $in->str('variance_reason', false, 255);
        $returnChallan = $in->str('return_challan_no', false, 60, 'Worker return challan');
        $returnChallanDate = $in->date('return_challan_date', false, 'Worker return challan date');
        $noticeId = $in->int('dispatch_notice_id', false, 1);
        $rows = $in->rows('lines', false, 60, 'size');
        $lines = [];
        $seenSizes = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1);
            if ($vid && isset($seenSizes[$vid])) $in->fail("lines.$i.variant_id", 'Record each size once per receipt');
            $seenSizes[$vid] = true;
            $goodQty = $li->num('good_qty', false, 0) ?? 0.0;
            $rejQty = $li->num('rejected_qty', false, 0) ?? 0.0;
            $lines[] = ['variant_id' => $vid, 'good' => $goodQty, 'rejected' => $rejQty, 'disp' => WoRework::readLine($li, $rejQty)];
            $in->absorb($li, "lines.$i");
        }
        $usedSets = $in->has('used_sets') ? self::readSetRows($in, 'used_sets') : null;
        $returnedSets = self::readSetRows($in, 'returned_sets');
        $usedTrims = self::readQtyRows($in, 'used_trims', false);
        $in->done();
        $good = array_sum(array_column($lines, 'good'));
        $rej = array_sum(array_column($lines, 'rejected'));
        if ($good + $rej <= 0 && ($used ?? 0) + $returned + $scrap <= 0 && !$returnedSets && !$usedTrims) throw AppException::validation(['lines' => 'Enter the pieces received or the material accounted for']);
        if ($scrap > 0 && !$scrapReason) throw AppException::validation(['scrap_reason' => 'Say why fabric was scrapped']);

        Idempotency::run($request, 'work_orders.receive', function () use ($request, $id, $date, $loc, $used, $returned, $scrap, $scrapReason, $varReason, $lines, $good, $rej, $usedSets, $returnedSets, $usedTrims, $returnChallan, $returnChallanDate, $noticeId) {
            $wo = $this->lock($request, $id);
            if (!in_array($wo['status'], ['fabric_issued', 'in_progress', 'part_received', 'completed'], true) || ($wo['status'] === 'completed' && $good + $rej > 0)) {
                throw AppException::invalidState('Receive finished goods after material is issued (this work card is ' . str_replace('_', ' ', $wo['status']) . ').');
            }
            $fabricIssued = (float)Database::value('SELECT COALESCE(SUM(metres),0) FROM wo_issues WHERE wo_id = ?', [$id]);
            if ($used === null && $fabricIssued > 0) throw AppException::validation(['used_metres' => 'Actual used metres is required']);
            $used ??= 0.0;
            $dest = $loc ?? (int)$wo['receipt_location_id'];
            Scope::assert($request, $dest, 'the receiving location');
            if ($noticeId && ($good + $rej <= 0 || !Database::value(
                "SELECT id FROM wo_unit_notices WHERE id = ? AND wo_id = ? AND kind = 'dispatch' AND receipt_id IS NULL FOR UPDATE", [$noticeId, $id]
            ))) throw AppException::validation(['dispatch_notice_id' => 'Choose an open dispatch notice and enter its warehouse counts']);
            $uid = (int)$request->user['user_id'];
            $plannedTotal = (float)$wo['planned_pcs'];
            $goodSoFar = (float)Database::value('SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = ?', [$id]);
            $tol = Settings::num('overproduction_tolerance_pct', 0);
            $lineState = array_column(Database::fetchAll('SELECT variant_id, planned_qty, good_qty FROM work_order_lines WHERE wo_id = ?', [$id]), null, 'variant_id');
            $overSize = false;
            foreach ($lines as $line) {
                $before = $lineState[$line['variant_id']] ?? ['planned_qty' => 0, 'good_qty' => 0];
                if ($line['good'] > 0 && $before['good_qty'] + $line['good'] > $before['planned_qty'] * (1 + $tol / 100) + 0.0005) $overSize = true;
            }
            $overOutput = $good > 0 && ($overSize || $goodSoFar + $good > $plannedTotal * (1 + $tol / 100) + 0.0005);
            if ($overOutput && !$varReason) {
                throw AppException::validation(['variance_reason' => 'Output is above the planned ' . Stock::fmt($plannedTotal) . ' pieces or above the plan for a size — record the reason (fabric optimisation, extra sizes …)']);
            }
            $consumedBefore = (float)Database::value('SELECT COALESCE(SUM(used_metres + scrap_metres), 0) FROM wo_receipts WHERE wo_id = ?', [$id]);
            $overFabric = $used + $scrap > 0 && (float)$wo['planned_metres'] > 0 && $consumedBefore + $used + $scrap > (float)$wo['planned_metres'] + 0.0005;
            // Actual usage is still recorded: the material was used. Its overrun needs approval before close.
            // A material-only return after approval does not reopen the same variance.
            if ($overFabric && !$varReason) $varReason = 'Actual fabric use and scrap ' . Stock::fmt($consumedBefore + $used + $scrap) . ' m exceeds planned ' . Stock::fmt((float)$wo['planned_metres']) . ' m';
            $over = $overOutput || $overFabric;
            $unit = (int)$wo['unit_location_id'];
            foreach ($lines as $l) {
                $v = Stock::variant((int)$l['variant_id']);
                if ((int)$v['item_id'] !== (int)$wo['output_item_id']) throw AppException::validation(['lines' => $v['label'] . ' is not a size of this style']);
                foreach ([$l['good'], $l['rejected']] as $q) Stock::assertWholeUnits($v, $q);
            }
            // Cut pieces used: named by the unit, or one set per piece made of the matching size.
            $setUse = [];
            if ($usedSets !== null) {
                foreach ($usedSets as $r) $setUse[$r['variant_id']] = ($setUse[$r['variant_id']] ?? 0) + $r['sets'];
            } else {
                $kits = Database::fetchAll("SELECT DISTINCT x.variant_id, v.size FROM wo_issues x JOIN item_variants v ON v.id = x.variant_id WHERE x.wo_id = ? AND x.kind IN ('cut_pieces','goods')", [$id]);
                foreach ($lines as $l) {
                    $made = $l['good'] + $l['rejected'];
                    if ($made <= 0 || !$kits) continue;
                    $size = (string)Stock::variant($l['variant_id'])['size'];
                    foreach ($kits as $k) {
                        if ((string)$k['size'] !== $size) continue;
                        $take = min($made, self::setsLeft($id, (int)$k['variant_id'], $unit) - ($setUse[(int)$k['variant_id']] ?? 0));
                        if ($take > 0) {
                            $setUse[(int)$k['variant_id']] = ($setUse[(int)$k['variant_id']] ?? 0) + $take;
                            $made -= $take;
                        }
                        if ($made <= 0.0004) break;
                    }
                }
            }
            $setBack = [];
            foreach ($returnedSets as $r) $setBack[$r['variant_id']] = ($setBack[$r['variant_id']] ?? 0) + $r['sets'];
            foreach (array_unique(array_merge(array_keys($setUse), array_keys($setBack))) as $vid) {
                if (!Database::value("SELECT 1 FROM wo_issues WHERE wo_id = ? AND variant_id = ? AND kind IN ('cut_pieces','goods') LIMIT 1", [$id, $vid])) throw AppException::validation(['used_sets' => 'Only cut pieces or goods issued to this work card can be consumed or returned']);
                WoReservations::pickMaterial($wo, (int)$vid, ($setUse[$vid] ?? 0) + ($setBack[$vid] ?? 0));
            }
            if (in_array($wo['issue_kind'], ['cut_pieces', 'goods'], true)) {
                $madeBySize = [];
                foreach ($lines as $l) {
                    $size = (string)Stock::variant((int)$l['variant_id'])['size'];
                    $madeBySize[$size] = ($madeBySize[$size] ?? 0) + $l['good'] + $l['rejected'];
                }
                $usedBySize = [];
                foreach ($setUse as $vid => $q) {
                    $size = (string)Stock::variant((int)$vid)['size'];
                    $usedBySize[$size] = ($usedBySize[$size] ?? 0) + $q;
                }
                foreach ($madeBySize as $size => $q) if ($q > ($usedBySize[$size] ?? 0) + 0.0004) throw AppException::validation(['used_sets' => 'Size ' . ($size ?: '—') . ': record at least one issued set or bought piece used for every good or rejected piece. Issue the missing material first.']);
            }
            $no = Sequence::next('wo_receipt');
            $rid = Database::insert('wo_receipts', [
                'receipt_no' => $no, 'wo_id' => $id, 'received_date' => $date, 'location_id' => $dest, 'good_pcs' => $good, 'rejected_pcs' => $rej,
                'used_metres' => $used, 'returned_metres' => $returned, 'scrap_metres' => $scrap, 'scrap_reason' => $scrapReason,
                'used_sets' => array_sum($setUse), 'returned_sets' => array_sum($setBack), 'variance_reason' => $varReason, 'created_by' => $uid,
                'return_challan_no' => $returnChallan, 'return_challan_date' => $returnChallanDate,
                'job_rate_snapshot' => $wo['work_type'] === 'job_work' ? $wo['job_rate'] : null,
            ]);
            // Fabric at the unit: consumed, scrapped, or sent back to the source. The ledger refuses
            // more than the unit holds — "consumption exceeds issue" needs a further issue first.
            $fab = $wo['fabric_variant_id'] !== null ? (int)$wo['fabric_variant_id'] : 0;
            if (($used > 0 || $scrap > 0 || $returned > 0) && !$fab) throw AppException::businessRule('This work card has no fabric — it was issued cut pieces.');
            if ($fab) WoReservations::pickMaterial($wo, $fab, $used + $scrap + $returned);
            foreach ([[$used, 'wo_consume', 'Consumed'], [$scrap, 'wo_scrap', 'Scrap: ' . $scrapReason]] as [$q, $type, $why]) {
                foreach (WoReservations::pickMaterial($wo, $fab, $q) as [$lot, $take]) {
                    Stock::move($fab, $unit, $lot, -$take, $type, 'wo_receipt', $rid, $id, $uid, 'on_hand', $why . ' — ' . $wo['wo_no'], WoReservations::materialCost($wo, $fab, false, $lot));
                }
            }
            if ($returned > 0) {
                foreach (WoReservations::pickMaterial($wo, $fab, $returned) as [$lot, $take]) {
                    $fabricCost = WoReservations::materialCost($wo, $fab, false, $lot);
                    Stock::move($fab, $unit, $lot, -$take, 'wo_return', 'wo_receipt', $rid, $id, $uid, 'on_hand', 'Returned from ' . $wo['wo_no'], $fabricCost);
                    Stock::move($fab, (int)$wo['fabric_source_location_id'], $lot, $take, 'wo_return', 'wo_receipt', $rid, $id, $uid, 'on_hand', 'Returned from ' . $wo['wo_no'], $fabricCost);
                }
            }
            // Cut sets used up (consumed) and sent back (to the source), lot by lot like fabric.
            foreach ($setUse as $vid => $q) {
                foreach (WoReservations::pickMaterial($wo, (int)$vid, $q) as [$lot, $take]) {
                    Stock::move($vid, $unit, $lot, -$take, 'wo_consume', 'wo_receipt', $rid, $id, $uid, 'on_hand', 'Cut pieces used — ' . $wo['wo_no'], WoReservations::materialCost($wo, (int)$vid));
                }
            }
            foreach ($setBack as $vid => $q) {
                foreach (WoReservations::pickMaterial($wo, (int)$vid, $q) as [$lot, $take]) {
                    $rate = WoReservations::materialCost($wo, (int)$vid);
                    Stock::move($vid, $unit, $lot, -$take, 'wo_return', 'wo_receipt', $rid, $id, $uid, 'on_hand', 'Returned from ' . $wo['wo_no'], $rate);
                    Stock::move($vid, (int)$wo['fabric_source_location_id'], $lot, $take, 'wo_return', 'wo_receipt', $rid, $id, $uid, 'on_hand', 'Returned from ' . $wo['wo_no'], $rate);
                }
            }
            foreach ($lines as $l) {
                $wl = Database::fetch('SELECT * FROM work_order_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$id, $l['variant_id']]);
                $v = Stock::variant($l['variant_id']);
                if ((int)$v['item_id'] !== (int)$wo['output_item_id']) throw AppException::validation(['lines' => $v['label'] . ' is not a size of this style']);
                // An extra size the unit made from the same fabric is added to the work order (FR-035).
                if (!$wl) {
                    $planLine = !empty($wo['plan_id']) ? Database::value('SELECT l.id FROM plan_lines l WHERE l.plan_id = ? AND l.pattern_id = ? AND l.variant_id = ? AND l.fabric_variant_id = ? AND l.group_id IN (SELECT pl.group_id FROM plan_lines pl JOIN work_order_lines wl ON wl.plan_line_id = pl.id WHERE wl.wo_id = ?) ORDER BY l.id LIMIT 1', [(int)$wo['plan_id'], (int)$wo['pattern_id'], $l['variant_id'], (int)$wo['fabric_variant_id'], $id]) : null;
                    Database::insert('work_order_lines', ['wo_id' => $id, 'variant_id' => $l['variant_id'], 'planned_qty' => 0, 'planned_metres' => 0, 'plan_line_id' => $planLine ?: null]);
                }
                Database::execute('UPDATE work_order_lines SET good_qty = good_qty + ?, rejected_qty = rejected_qty + ? WHERE wo_id = ? AND variant_id = ?', [$l['good'], $l['rejected'], $id, $l['variant_id']]);
                Database::insert('wo_receipt_lines', ['receipt_id' => $rid, 'variant_id' => $l['variant_id'], 'good_qty' => $l['good'],
                    'rejected_qty' => $l['rejected'], 'rework_resolved_qty' => 0]);
                if (array_sum($l['disp']) > 0) WoRework::applyAtReceipt($request, $wo, $l['variant_id'], $l['disp'], $rid, $dest, $uid);
            }
            if ($usedTrims) WoTrims::consume($request, $wo, $usedTrims, $date);
            foreach ($lines as $l) {
                if ($l['good'] <= 0) continue;
                $vid = (int)$l['variant_id'];
                // Stitched, but the logo is still to come: on the shelf and held. Back from the logo unit: ready (or to label).
                $logo = $wo['issue_kind'] !== 'goods' && LogoStock::needed($vid);
                Stock::move($vid, $dest, '', $l['good'], 'wo_output', 'wo_receipt', $rid, $id, $uid, $logo ? 'on_hand' : PurchaseController::acceptBucket($vid), 'From ' . $wo['wo_no'], Valuation::outputUnitCost($vid, $id));
                if ($logo) LogoStock::hold($vid, $dest, (float)$l['good']);
            }
            if ($noticeId) {
                Database::update('wo_unit_notices', ['receipt_id' => $rid], ['id' => $noticeId]);
                // "They said 95; is it correct?"
                foreach (Database::fetchAll('SELECT n.variant_id, n.qty AS said, COALESCE(r.good_qty + r.rejected_qty, 0) AS came FROM wo_unit_notice_lines n LEFT JOIN wo_receipt_lines r ON r.receipt_id = ? AND r.variant_id = n.variant_id WHERE n.notice_id = ?', [$rid, $noticeId]) as $n) {
                    $d = round((float)$n['said'] - (float)$n['came'], 3);
                    if (abs($d) > 0.0005) $noticeSay[] = Stock::variant((int)$n['variant_id'])['label'] . ': the unit said ' . Stock::fmt((float)$n['said']) . ', ' . Stock::fmt((float)$n['came']) . ' came';
                }
                if (!empty($noticeSay)) Database::insert('sync_issues', ['source' => 'stock', 'issue_type' => 'transfer', 'ref_type' => 'work_order', 'ref_id' => $id, 'location_id' => $loc, 'status' => 'open', 'details' => $wo['wo_no'] . ' · ' . implode('; ', $noticeSay) . '. Ask the unit.']);
            }
            // What came back is set against the job-work challan(s) of an outside job worker, oldest first.
            if (Database::value('SELECT 1 FROM jobwork_challans WHERE work_order_id = ? LIMIT 1', [$id])) {
                $touched = [];
                $settle = function (int $vid, string $kind, float $q) use ($id, $date, $rid, $uid, &$touched): void {
                    foreach (JobworkChallan::settle($id, $vid, $kind, $q, $date, $rid, $uid) as $cid => $n) if ($kind === 'consumed') $touched[$cid] = ($touched[$cid] ?? 0) + $n;
                };
                if ($fab) { $settle($fab, 'consumed', $used); $settle($fab, 'returned', $returned); $settle($fab, 'scrap', $scrap); }
                foreach ($setUse as $vid => $q) $settle((int)$vid, 'consumed', (float)$q);
                foreach ($setBack as $vid => $q) $settle((int)$vid, 'returned', (float)$q);
                JobworkChallan::finished($id, $rid, array_map(fn($l) => ['variant_id' => $l['variant_id'], 'qty' => $l['good']], $lines), $date, $touched, $uid);
            }
            $sizesPending = (int)Database::value('SELECT COUNT(*) FROM work_order_lines WHERE wo_id = ? AND planned_qty > good_qty + 0.0005', [$id]);
            $status = $good + $rej <= 0 ? $wo['status'] : ($sizesPending === 0 ? 'completed' : 'part_received');
            Database::execute('UPDATE work_orders SET status = ?, variance_status = IF(?, \'pending\', variance_status), variance_note = COALESCE(?, variance_note), version = version + 1 WHERE id = ?',
                [$status, $over ? 1 : 0, $varReason, $id]);
            if ($over) self::requestVariance($request, $wo, $varReason, ['receipt_id' => $rid, 'over_output' => $overOutput, 'over_fabric' => $overFabric]);
            // A linked sales order may now reserve the new stock.
            if ($wo['sales_order_id'] && $good > 0) SalesOrderService::autoReserve((int)$wo['sales_order_id'], $request);
            // Good pieces of "barcode for every piece" items get their own codes now, as on a purchase receipt.
            $goods = [];
            foreach ($lines as $l) if ($l['good'] > 0) $goods[(int)$l['variant_id']] = ($goods[(int)$l['variant_id']] ?? 0) + $l['good'];
            PieceBarcodes::generateForJobWork($request, $id, $rid, $dest, $goods);
            if (!empty($wo['plan_id'])) ProductionPlans::refreshHolds((int)$wo['plan_id']);
            Audit::log($request, 'wo_received', 'work_orders', $id, null, ['receipt_no' => $no, 'good' => $good, 'rejected' => $rej, 'used_m' => $used, 'returned_m' => $returned, 'scrap_m' => $scrap, 'used_sets' => array_sum($setUse), 'over_plan' => $overOutput, 'fabric_over_plan' => $overFabric,
                'rework' => array_sum(array_map(fn($l) => $l['disp']['rework'], $lines)), 'seconds' => array_sum(array_map(fn($l) => $l['disp']['seconds'], $lines)), 'scrap_pcs' => array_sum(array_map(fn($l) => $l['disp']['scrap'], $lines))]);
            $msg = "Received $good good pieces ($no)";
            $rw = array_sum(array_map(fn($l) => $l['disp']['rework'], $lines));
            $sc = array_sum(array_map(fn($l) => $l['disp']['seconds'], $lines));
            if ($rw > 0) $msg .= ', ' . Stock::fmt($rw) . ' kept at the unit for rework';
            if ($sc > 0) $msg .= ', ' . Stock::fmt($sc) . ' received as seconds';
            if ($over) $msg .= ' — above plan, waiting for yield-variance approval';
            return [self::load($id, $request->user), $msg, 201];
        }, true);
    }

    // A unit reports what it sent. Warehouse receiving independently records what it counted.
    public function unitNotice(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $kind = $in->enum('kind', ['dispatch', 'material_request'], true);
        $date = $in->date('notice_date', true, 'Date');
        $note = $in->str('note', $kind === 'material_request', 1000, 'Request details');
        $lines = $kind === 'dispatch' ? self::readQtyRows($in, 'lines', true) : [];
        if ($kind === 'dispatch' && !$lines) $in->fail('lines', 'Enter pieces dispatched for at least one size');
        $in->done();
        Idempotency::run($request, 'work_orders.unit_notice', function () use ($request, $id, $kind, $date, $note, $lines) {
            $wo = $this->lock($request, $id);
            Scope::assert($request, (int)$wo['unit_location_id'], 'this work card');
            if (!in_array($wo['status'], ['released', 'fabric_issued', 'in_progress', 'part_received'], true) ||
                ($kind === 'dispatch' && $wo['status'] === 'released')) throw AppException::invalidState('This work card is not ready for this notice.');
            $counts = [];
            foreach ($lines as $line) {
                $vid = (int)$line['variant_id'];
                $variant = Stock::variant($vid);
                if ((int)$variant['item_id'] !== (int)$wo['output_item_id']) throw AppException::validation(['lines' => 'Choose sizes from this card’s style']);
                if ($line['qty'] !== floor($line['qty']) || isset($counts[$vid])) throw AppException::validation(['lines' => 'Enter whole pieces once per size']);
                $counts[$vid] = (int)$line['qty'];
            }
            $notice = Database::insert('wo_unit_notices', ['wo_id' => $id, 'kind' => $kind, 'notice_date' => $date, 'note' => $note, 'created_by' => (int)$request->user['user_id']]);
            foreach ($counts as $vid => $qty) Database::insert('wo_unit_notice_lines', ['notice_id' => $notice, 'variant_id' => $vid, 'qty' => $qty]);
            Audit::log($request, 'wo_unit_' . $kind, 'work_orders', $id, null, ['notice_id' => $notice, 'lines' => $counts, 'note' => $note]);
            return [self::load($id, $request->user), $kind === 'dispatch' ? 'Dispatch notice sent' : 'Material request sent', 201];
        }, true);
    }

    /** [{variant_id, sets}] rows of a request, positive quantities only. */
    private static function readSetRows(Input $in, string $key): array
    {
        $out = [];
        foreach ($in->rows($key, false, 60, 'cut piece line') as $i => $r) {
            $li = new Input($r);
            $l = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Cut pieces'), 'sets' => $li->num('sets', false, 0) ?? 0.0];
            $in->absorb($li, "$key.$i");
            if ($l['sets'] > 0) $out[] = $l;
        }
        return $out;
    }

    /** Sets of one cut-kit size this job card still holds at its unit: issued − used − sent back − written off. */
    private static function setsLeft(int $woId, int $variantId, int $unit): float
    {
        return round(array_sum(array_column(WoReservations::materialLots($woId, $variantId, $unit), 'qty')), 3);
    }

    // ── PR-a Trims on the job card ──────────────────────────────────────────

    /** [{variant_id, qty}] rows of a request. */
    private static function readQtyRows(Input $in, string $key, bool $required, bool $withCodes = false): array
    {
        $out = [];
        foreach ($in->rows($key, $required, 60, 'trim') as $i => $r) {
            $li = new Input($r);
            $l = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Trim'), 'qty' => $li->num('qty', false, 0) ?? 0.0];
            $in->absorb($li, "$key.$i");
            if ($withCodes) $l['piece_codes'] = PieceBarcodes::parseCodes($li->raw('piece_codes'));
            if ($l['qty'] > 0) $out[] = $l;
        }
        return $out;
    }

    /**
     * POST /work-orders/{id}/trims/issue  (Idempotency-Key required)
     * { lines?: [{variant_id, qty}] (default: everything the card still needs), issue_date?, from_location_id? }
     */
    public function issueTrims(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $lines = $in->has('lines') ? self::readQtyRows($in, 'lines', false) : null;
        $date = $in->date('issue_date', false, 'Issue date') ?? date('Y-m-d');
        $from = $in->int('from_location_id', false, 1);
        $in->done();
        Idempotency::run($request, 'work_orders.trims_issue', function () use ($request, $id, $lines, $date, $from) {
            $wo = $this->lock($request, $id);
            if (!in_array($wo['status'], ['released', 'fabric_issued', 'in_progress', 'part_received'], true)) {
                throw AppException::invalidState('Trims can be issued to a released, open work card (this one is ' . str_replace('_', ' ', $wo['status']) . ').');
            }
            $challan = [];
            $done = WoTrims::issue($request, $wo, $lines, $date, $from, $challan);
            $cid = JobworkChallan::create($request, $wo, $challan, $date, 'job_work', null);
            Database::execute('UPDATE work_orders SET first_issued_on = COALESCE(first_issued_on, ?), version = version + 1 WHERE id = ?', [$date, $id]);
            $msg = 'Issued ' . count($done) . ' trim' . (count($done) === 1 ? '' : 's');
            if ($cid) $msg .= ' — challan ' . Database::value('SELECT challan_no FROM jobwork_challans WHERE id = ?', [$cid]);
            return [self::load($id, $request->user), $msg, 201];
        }, true);
    }

    // POST /work-orders/{id}/trims/return { lines: [{variant_id, qty}], return_date?, to_location_id? } — unused trims come back from the unit.
    public function returnTrims(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $lines = self::readQtyRows($in, 'lines', true);
        $date = $in->date('return_date', false, 'Return date') ?? date('Y-m-d');
        $to = $in->int('to_location_id', false, 1);
        $in->done();
        Idempotency::run($request, 'work_orders.trims_return', function () use ($request, $id, $lines, $date, $to) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['draft', 'cancelled'], true)) throw AppException::invalidState('This work card has no trims at the unit.');
            $done = WoTrims::giveBack($request, $wo, $lines, $date, $to);
            Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$id]);
            return [self::load($id, $request->user), 'Returned ' . count($done) . ' trim' . (count($done) === 1 ? '' : 's') . ' from the unit', 201];
        }, true);
    }

    // ── PR-e Rework, seconds, scrap ─────────────────────────────────────────

    /** [{variant_id, good_qty, seconds_qty, scrap_qty}] */
    private static function readReworkRows(Input $in): array
    {
        $out = [];
        foreach ($in->rows('lines', true, 60, 'size') as $i => $r) {
            $li = new Input($r);
            $l = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Size'), 'good' => $li->num('good_qty', false, 0) ?? 0.0,
                  'seconds' => $li->num('seconds_qty', false, 0) ?? 0.0, 'scrap' => $li->num('scrap_qty', false, 0) ?? 0.0];
            $l['good_piece_codes'] = PieceBarcodes::parseCodes($li->raw('good_piece_codes'));
            $l['disposed_piece_codes'] = PieceBarcodes::parseCodes($li->raw('disposed_piece_codes'));
            $in->absorb($li, "lines.$i");
            if ($l['good'] + $l['seconds'] + $l['scrap'] > 0) $out[] = $l;
        }
        return $out;
    }

    /**
     * POST /work-orders/{id}/rework/receive  (Idempotency-Key required)
     * { received_date?, location_id?, note?, lines: [{variant_id, good_qty?, seconds_qty?, scrap_qty?}] }
     * Pieces the unit had kept for rework come back good, as seconds (quarantine) or are scrapped.
     */
    public function reworkReceive(Request $request): void
    {
        self::assertWarehouseActor($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $date = $in->date('received_date', false, 'Received date') ?? date('Y-m-d');
        $loc = $in->int('location_id', false, 1);
        $note = $in->str('note', false, 255);
        $lines = self::readReworkRows($in);
        $varianceReason = $in->str('variance_reason', false, 255);
        $in->done();
        Idempotency::run($request, 'work_orders.rework_receive', function () use ($request, $id, $date, $loc, $note, $lines, $varianceReason) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['draft', 'released', 'cancelled'], true)) throw AppException::invalidState('Nothing was sent for rework on this work card.');
            $dest = $loc ?? (int)$wo['receipt_location_id'];
            Scope::assert($request, $dest, 'the receiving location');
            $good = (float)Database::value('SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = ?', [$id]);
            $over = $good + array_sum(array_column($lines, 'good')) > (float)$wo['planned_pcs'] * (1 + Settings::num('overproduction_tolerance_pct', 0) / 100) + 0.0005;
            if ($over && !$varianceReason && !$note) throw AppException::validation(['variance_reason' => 'Output after rework is above plan — record the reason']);
            $sum = WoRework::receiveRework($request, $wo, $lines, $date, $dest, $note);
            if ($over) {
                $why = $varianceReason ?: $note;
                Database::execute("UPDATE work_orders SET variance_status = 'pending', variance_note = ? WHERE id = ?", [$why, $id]);
                self::requestVariance($request, $wo, $why, ['rework' => true]);
            } elseif ($wo['status'] === 'closed' && $wo['variance_status'] !== 'pending') {
                Valuation::finalizeWorkCard($id, (int)$request->user['user_id']);
            }
            if (!empty($wo['plan_id'])) {
                ProductionPlans::recountReleased((int)$wo['plan_id']);
                ProductionPlans::refreshHolds((int)$wo['plan_id']);
            }
            $msg = 'Rework received: ' . Stock::fmt($sum['good']) . ' good';
            if ($sum['seconds'] > 0) $msg .= ', ' . Stock::fmt($sum['seconds']) . ' seconds';
            if ($sum['scrap'] > 0) $msg .= ', ' . Stock::fmt($sum['scrap']) . ' scrapped';
            if ($wo['sales_order_id'] && $sum['good'] > 0) SalesOrderService::autoReserve((int)$wo['sales_order_id'], $request);
            return [self::load($id, $request->user), $msg, 201];
        }, true);
    }

    /** Classify previously reported rejects without adding good stock or consuming the material a second time. */
    public function resolveRejects(Request $request): void
    {
        self::assertWarehouseActor($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', true, 255, 'QC note');
        $rows = $in->rows('lines', true, 60, 'size');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1);
            $d = ['rework' => $li->num('rework_qty', false, 0) ?? 0.0, 'seconds' => $li->num('seconds_qty', false, 0) ?? 0.0, 'scrap' => $li->num('scrap_qty', false, 0) ?? 0.0];
            $in->absorb($li, "lines.$i");
            if (array_sum($d) > 0) $lines[] = ['variant_id' => $vid, 'disp' => $d];
        }
        $in->done();
        if (!$lines) throw AppException::validation(['lines' => 'Classify at least one rejected piece']);
        Idempotency::run($request, 'work_orders.rejects_resolve', function () use ($request, $id, $note, $lines) {
            $wo = $this->lock($request, $id);
            $uid = (int)$request->user['user_id'];
            foreach ($lines as $line) {
                $vid = (int)$line['variant_id'];
                $v = Stock::variant($vid);
                $left = $line['disp'];
                foreach ($left as $q) Stock::assertWholeUnits($v, $q);
                $receipts = Database::fetchAll('SELECT rl.*, r.location_id FROM wo_receipt_lines rl JOIN wo_receipts r ON r.id = rl.receipt_id
                    WHERE r.wo_id = ? AND rl.variant_id = ? AND rl.rejected_qty > rl.rework_qty + rl.seconds_qty + rl.scrap_pcs ORDER BY rl.id FOR UPDATE', [$id, $vid]);
                $pending = array_sum(array_map(fn($r) => (float)$r['rejected_qty'] - (float)$r['rework_qty'] - (float)$r['seconds_qty'] - (float)$r['scrap_pcs'], $receipts));
                if (array_sum($left) > $pending + 0.0004) throw AppException::businessRule('Only ' . Stock::fmt($pending) . ' unclassified rejected pieces remain for ' . $v['label']);
                foreach ($receipts as $r) {
                    $room = (float)$r['rejected_qty'] - (float)$r['rework_qty'] - (float)$r['seconds_qty'] - (float)$r['scrap_pcs'];
                    $take = [];
                    foreach ($left as $kind => $q) {
                        $take[$kind] = min($room, $q);
                        $left[$kind] -= $take[$kind];
                        $room -= $take[$kind];
                    }
                    if (array_sum($take) <= 0) continue;
                    Database::execute('UPDATE work_order_lines SET rework_qty = rework_qty + ?, seconds_qty = seconds_qty + ?, scrap_pcs = scrap_pcs + ? WHERE wo_id = ? AND variant_id = ?', [$take['rework'], $take['seconds'], $take['scrap'], $id, $vid]);
                    Database::execute('UPDATE wo_receipt_lines SET rework_qty = rework_qty + ?, seconds_qty = seconds_qty + ?, scrap_pcs = scrap_pcs + ? WHERE id = ?', [$take['rework'], $take['seconds'], $take['scrap'], $r['id']]);
                    if ($take['rework'] > 0) Stock::move($vid, (int)$wo['unit_location_id'], '', $take['rework'], 'wo_output', 'wo_rework_wip', $id, (int)$r['receipt_id'], $uid, 'on_hand', 'Rejected pieces kept for rework: ' . $note, Valuation::outputUnitCost($vid, $id));
                    if ($take['seconds'] > 0) Stock::move($vid, (int)$r['location_id'], '', $take['seconds'], 'wo_output', 'wo_receipt', (int)$r['receipt_id'], $id, $uid, 'quarantine', 'Rejected pieces classified as seconds: ' . $note);
                }
            }
            Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$id]);
            if (!empty($wo['plan_id'])) ProductionPlans::recountReleased((int)$wo['plan_id']);
            Audit::log($request, 'wo_rejects_classified', 'work_orders', $id, null, ['note' => $note, 'lines' => $lines]);
            return [self::load($id, $request->user), 'Rejected pieces classified', 201];
        }, true);
    }

    /**
     * POST /work-orders/{id}/seconds/resolve  (Idempotency-Key required)
     * { action: restock|write_off, location_id?, reason? (needed to write off), date?, lines: [{variant_id, qty}] }
     */
    public function secondsResolve(Request $request): void
    {
        self::assertWarehouseActor($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $action = $in->enum('action', ['restock', 'write_off'], true, null, 'Action');
        $loc = $in->int('location_id', false, 1);
        $reason = $in->str('reason', false, 255);
        $date = $in->date('date', false, 'Date') ?? date('Y-m-d');
        $lines = self::readQtyRows($in, 'lines', true);
        $in->done();
        if ($action === 'write_off' && !$reason) throw AppException::validation(['reason' => 'Say why the seconds are written off']);
        Idempotency::run($request, 'work_orders.seconds_resolve', function () use ($request, $id, $action, $loc, $reason, $date, $lines) {
            $wo = $this->lock($request, $id);
            $q = WoRework::resolveSeconds($request, $wo, $lines, $action, $loc ?? (int)$wo['receipt_location_id'], $date, $reason);
            Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$id]);
            return [self::load($id, $request->user), Stock::fmt($q) . ' seconds ' . ($action === 'restock' ? 'restocked' : 'written off'), 201];
        }, true);
    }

    /**
     * POST /work-orders/{id}/rework/send-back  (Idempotency-Key required)
     * { from_location_id, reason, date?, lines: [{variant_id, qty}] } — finished pieces found defective in stock go back to the unit.
     */
    public function reworkSendBack(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $from = $in->int('from_location_id', true, 1, PHP_INT_MAX, 'Where the pieces are');
        $reason = $in->str('reason', true, 200, 'Reason');
        $date = $in->date('date', false, 'Date') ?? date('Y-m-d');
        $lines = self::readQtyRows($in, 'lines', true, true);
        $in->done();
        Idempotency::run($request, 'work_orders.rework_send_back', function () use ($request, $id, $from, $reason, $date, $lines) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['draft', 'released', 'cancelled'], true)) throw AppException::invalidState('Nothing was received on this work card yet.');
            $r = WoRework::sendBack($request, $wo, $lines, $from, $date, $reason);
            if (!empty($wo['plan_id'])) ProductionPlans::recountReleased((int)$wo['plan_id']);
            return [self::load($id, $request->user), Stock::many((float)$r['qty'], 'piece') . ' sent back to ' . $wo['wo_no'] . ' for rework', 201];
        }, true);
    }

    private static function requestVariance(Request $request, array $wo, string $reason, array $evidence): void
    {
        $id = (int)$wo['id'];
        if ($wo['variance_status'] === 'pending' && !$wo['variance_recount']) {
            // A further above-plan result while one variance already waits: the same request covers it (its reason grows), so nothing is settled twice.
            $before = trim((string)($wo['variance_note'] ?? ''));
            $merged = mb_substr($before !== '' && !str_contains($before, $reason) ? $before . ' · ' . $reason : ($before !== '' ? $before : $reason), 0, 255);
            Database::execute('UPDATE work_orders SET variance_note = ? WHERE id = ?', [$merged, $id]);
            if ($wo['variance_approval_id']) Database::execute("UPDATE approval_requests SET reason = ? WHERE id = ? AND status = 'pending_approval'", [$merged, (int)$wo['variance_approval_id']]);
            return;
        }
        $approval = Approvals::request($request, 'wo_yield', 'work_order', $id, null, $reason, $evidence, (int)$wo['receipt_location_id']);
        Database::update('work_orders', ['variance_approval_id' => $approval, 'variance_recount' => 0, 'variance_approved_by' => null], ['id' => $id]);
    }

    // The established Work Card action also decides the request in the shared approval queue.
    public function approveVariance(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', true, 255, 'Approval note');
        $reject = $in->bool('reject');
        $charge = $in->bool('charge_unit', false);   // the unit pays for the cloth it used above the plan
        $chargeRate = $in->money('charge_rate', false, false, 999999.99, 'Charge per metre');
        $in->done();
        $wo = self::load($id, $request->user);
        $this->assertScope($request, $wo);
        $extraCloth = max(0.0, round((float)$wo['reconciliation']['used_metres'] + (float)$wo['reconciliation']['scrap_metres'] - (float)$wo['planned_metres'], 3));
        $unitParty = Database::value('SELECT party_id FROM locations WHERE id = ?', [(int)$wo['unit_location_id']]);
        if ($charge && $reject) throw AppException::validation(['charge_unit' => 'Approve it first; a result sent back for recount is not charged.']);
        if ($charge && !$unitParty) throw AppException::validation(['charge_unit' => 'This is our own unit: nobody to charge.']);
        if ($charge && $extraCloth <= 0.0005) throw AppException::validation(['charge_unit' => 'The unit used no more cloth than planned.']);
        $chargeRate ??= $charge && $wo['fabric_variant_id'] ? round(Costing::unitCost((int)$wo['fabric_variant_id']), 2) : null;
        if ($charge && (float)$chargeRate <= 0) throw AppException::validation(['charge_rate' => 'Enter the charge for one metre']);
        if ($wo['variance_status'] !== 'pending' || $wo['variance_recount']) throw AppException::invalidState('There is no yield variance waiting for approval.');
        $note1 = '';
        Database::transaction(function () use ($request, $id, $wo, $reject, $note, $charge, $chargeRate, $extraCloth, $unitParty, &$note1) {
        if ($wo['variance_approval_id']) {
            Approvals::decide($request, (int)$wo['variance_approval_id'], !$reject, $note);
        } else {
            Database::transaction(function () use ($request, $id, $reject, $note) {
                $wo = $this->lock($request, $id);
                if ($wo['variance_status'] !== 'pending' || $wo['variance_approval_id'] || $wo['variance_recount']) {
                    throw AppException::invalidState('There is no yield variance waiting for approval.');
                }
                $who = Database::value("SELECT user_id FROM audit_log WHERE entity = 'work_orders' AND entity_id = ? AND action = 'wo_received'
                    AND (JSON_EXTRACT(new_value, '$.over_plan') = TRUE OR JSON_EXTRACT(new_value, '$.fabric_over_plan') = TRUE) ORDER BY id DESC LIMIT 1", [$id]);
                if (!$who) $who = Database::value('SELECT created_by FROM wo_receipts WHERE wo_id = ? AND variance_reason IS NOT NULL ORDER BY id DESC LIMIT 1', [$id]);
                $isSelf = !$who || (int)$who === (int)$request->user['user_id'];
                if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                    throw AppException::forbidden('A different reviewer is required. Recount the result if its original recorder is unavailable.');
                }
                $selfApproved = $who && (int)$who === (int)$request->user['user_id'] && Approvals::ownerSelfApproves($request->user);
                self::settleVariance($request, $wo, !$reject, $note, $selfApproved);
            });
        }
        if ($charge) $note1 = '. ' . DebitNoteController::forUnit($request, (int)$unitParty, 'Extra cloth used on ' . $wo['wo_no'], $extraCloth, (float)$chargeRate) . ' charges ' . Stock::fmt($extraCloth) . ' m at ₹' . number_format((float)$chargeRate, 2);
        });
        Response::success(self::load($id, $request->user), ($reject ? 'Yield variance returned for recount' : 'Yield variance approved') . $note1);
    }

    public function recountVariance(Request $request): void
    {
        self::assertWarehouseActor($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', true, 255, 'Recount note');
        $in->done();
        Idempotency::run($request, 'work_orders.recount', function () use ($request, $id, $note) {
            $wo = $this->lock($request, $id);
            Scope::assert($request, (int)$wo['receipt_location_id'], 'the receiving location');
            if (!$wo['variance_recount']) throw AppException::invalidState('This variance is not waiting for a recount.');
            self::requestVariance($request, array_replace($wo, ['variance_status' => 'none']), $note, ['recount' => true]);
            Audit::log($request, 'wo_variance_recounted', 'work_orders', $id, null, ['note' => $note]);
            return [self::load($id, $request->user), 'Yield recount sent for approval'];
        }, true);
    }

    public static function onVarianceApproved(Request $request, array $approval): void
    {
        self::decideVariance($request, $approval, true);
    }

    public static function onVarianceRejected(Request $request, array $approval): void
    {
        self::decideVariance($request, $approval, false);
    }

    private static function decideVariance(Request $request, array $approval, bool $approve): void
    {
        $wo = (new self())->lock($request, (int)$approval['ref_id']);
        if ($wo['variance_status'] !== 'pending' || (int)$wo['variance_approval_id'] !== (int)$approval['id']) {
            throw AppException::invalidState('There is no yield variance waiting for approval.');
        }
        $note = trim((string)Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$approval['id']]));
        if ($note === '') throw AppException::validation(['note' => 'Enter the reason for this yield variance decision']);
        $selfApproved = (int)($approval['requested_by'] ?? 0) === (int)$request->user['user_id'] && Approvals::ownerSelfApproves($request->user);
        self::settleVariance($request, $wo, $approve, $note, $selfApproved);
    }

    private static function settleVariance(Request $request, array $wo, bool $approve, string $note, bool $selfApproved = false): void
    {
        $id = (int)$wo['id'];
        Database::execute("UPDATE work_orders SET variance_status = ?, variance_recount = ?, variance_approved_by = ?,
            variance_note = ?, version = version + 1 WHERE id = ?", [$approve ? 'approved' : 'pending', (int)!$approve,
            $approve ? (int)$request->user['user_id'] : null, mb_substr($note, 0, 255), $id]);
        $auditNew = ['note' => $note];
        if ($selfApproved) $auditNew['self_approved'] = true;
        Audit::log($request, $approve ? 'wo_variance_approved' : 'wo_variance_rejected', 'work_orders', $id, ['note' => $wo['variance_note']], $auditNew);
        if ($approve && $wo['status'] === 'closed') Valuation::finalizeWorkCard($id, (int)$request->user['user_id']);
    }

    /**
     * POST /work-orders/{id}/close { note?, write_off_remaining?: bool }
     * Reconciliation (FR-038): issued − consumed − returned − scrap must be 0.
     * Fabric still at the unit is either returned first, or written off as a
     * recorded loss with the note. A short work order needs a note to close.
     */
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $writeOff = $in->bool('write_off_remaining');
        $returnRemaining = $in->bool('return_remaining');
        $keep = $in->bool('keep_at_unit', false);
        $missingAction = $in->enum('missing_action', ['charge', 'forgive', 'not_made'], false, null, 'Missing pieces');
        $missingRate = $in->money('missing_rate', false, false, 999999.99, 'Charge per missing piece');
        $in->done();
        if ($keep && $writeOff) throw AppException::validation(['keep_at_unit' => 'Choose one: keep the spare material at the unit, return it or write it off']);
        if ($writeOff && $returnRemaining) throw AppException::validation(['return_remaining' => 'Choose either return unused material or write it off']);
        Idempotency::run($request, 'work_orders.close', function () use ($request, $id, $note, $writeOff, $returnRemaining, $keep, $missingAction, $missingRate) {
            $wo = $this->lock($request, $id);
            UnitPurchaseReceipt::requireQcDone($id);
            if (!in_array($wo['status'], ['completed', 'part_received', 'fabric_issued', 'in_progress'], true)) throw AppException::invalidState('This work card is ' . str_replace('_', ' ', $wo['status']) . '.');
            if ($wo['variance_status'] === 'pending') throw AppException::businessRule('Approve the yield variance before closing.');
            $rework = WoRework::reworkPending($id);
            if ($rework > 0.0004) throw AppException::businessRule(Stock::many((float)$rework, 'piece is', 'pieces are') . ' still with the unit for rework. Receive back or scrap first.');
            self::requireSecondsCleared($id);
            $rec = self::reconciliation($id);
            if ($rec['material_difference_m'] < -0.0005 || $rec['material_difference_sets'] < -0.0005) throw AppException::businessRule('This work card has more material accounted for than issued. Correct the material discrepancy before closing.');
            if ($returnRemaining || $keep) {
                self::returnUnused($request, $wo, $keep);
                $rec = self::reconciliation($id);
            }
            $uid = (int)$request->user['user_id'];
            $today = date('Y-m-d');
            if ($rec['remaining_metres'] > 0.0005) {
                if (!$writeOff) throw AppException::businessRule(Stock::fmt($rec['remaining_metres']) . ' m of fabric is still at the unit. Receive it back as returned fabric, or close with a recorded loss.');
                if (!$note) throw AppException::validation(['note' => 'Say why the remaining fabric is written off']);
                foreach (WoReservations::pickMaterial($wo, (int)$wo['fabric_variant_id'], $rec['remaining_metres']) as [$lot, $take]) {
                    Stock::move((int)$wo['fabric_variant_id'], (int)$wo['unit_location_id'], $lot, -$take, 'wo_scrap', 'work_order', $id, null, $uid, 'on_hand', 'Loss on close: ' . $note, WoReservations::materialCost($wo, (int)$wo['fabric_variant_id'], false, $lot));
                }
                JobworkChallan::settle($id, (int)$wo['fabric_variant_id'], 'scrap', $rec['remaining_metres'], $today, null, $uid, 'Loss on close: ' . $note);
            }
            if ($rec['remaining_sets'] > 0.0005) {
                if (!$writeOff) throw AppException::businessRule(Stock::many((float)$rec['remaining_sets'], 'set of cut pieces is', 'sets of cut pieces are') . ' still at the unit. Receive back, or close with a recorded loss.');
                if (!$note) throw AppException::validation(['note' => 'Say why the remaining cut pieces are written off']);
                $unit = (int)$wo['unit_location_id'];
                foreach (Database::fetchColumn("SELECT DISTINCT variant_id FROM wo_issues WHERE wo_id = ? AND kind IN ('cut_pieces','goods')", [$id]) as $kit) {
                    $left = self::setsLeft($id, (int)$kit, $unit);
                    foreach (WoReservations::pickMaterial($wo, (int)$kit, $left) as [$lot, $take]) {
                        Stock::move((int)$kit, $unit, $lot, -$take, 'wo_scrap', 'work_order', $id, null, $uid, 'on_hand', 'Loss on close: ' . $note, WoReservations::materialCost($wo, (int)$kit));
                    }
                    JobworkChallan::settle($id, (int)$kit, 'scrap', $left, $today, null, $uid, 'Loss on close: ' . $note);
                }
            }
            if ($rec['good_pcs'] + 0.0005 < (float)$wo['planned_pcs'] && !$note) {
                throw AppException::validation(['note' => 'Fewer pieces than planned were received — add a note to short-close']);
            }
            $say = 'Work card closed';
            if (!$returnRemaining && !$keep) {
                $spare = array_filter(WoTrims::status($wo)['lines'] ?? [], fn($t) => $rec['good_pcs'] + $rec['rejected_pcs'] < (float)$wo['planned_pcs'] && $t['at_unit'] > 0);
                WoTrims::consumeRemaining($request, $wo, $today);
                if ($spare) $say .= '. The buttons and other trims of the pieces not made were counted as used; next time choose "return" or "keep at the unit"';
            }
            // Pieces that are neither good nor rejected: did the unit lose them, or were they never cut?
            $missing = max(0.0, round((float)$wo['planned_pcs'] - $rec['good_pcs'] - (float)Database::value('SELECT COALESCE(SUM(rejected_qty), 0) FROM work_order_lines WHERE wo_id = ?', [$id]), 3));
            if ($missing > 0.0005 && $missingAction === null) $say .= '. ' . Stock::many((float)$missing, 'piece is', 'pieces are') . ' neither received nor rejected: ask the unit, and charge them with a debit note if they were lost';
            if ($missing > 0.0005 && in_array($missingAction, ['charge', 'forgive'], true)) {
                Database::execute('UPDATE work_orders SET missing_pcs = ?, missing_action = ? WHERE id = ?', [$missing, $missingAction, $id]);
                $party = Database::value('SELECT party_id FROM locations WHERE id = ?', [(int)$wo['unit_location_id']]);
                if ($missingAction === 'charge') {
                    if (!$party) throw AppException::validation(['missing_action' => 'This is our own unit: nobody to charge. Choose another answer.']);
                    $rate = $missingRate ?? round((float)(Costing::workOrderCost($id)['fabric_cost'] ?? 0) / max(1, $rec['good_pcs'] + $missing), 2);
                    if ($rate <= 0) throw AppException::validation(['missing_rate' => 'Enter the charge for one missing piece']);
                    $say .= '. ' . DebitNoteController::forUnit($request, (int)$party, 'Lost pieces on ' . $wo['wo_no'], $missing, $rate) . ' charges ' . Stock::fmt($missing) . ' missing pieces at ₹' . number_format($rate, 2);
                }
            }
            Database::execute("UPDATE work_orders SET status = 'closed', current_stage = 'done', close_note = ?, version = version + 1 WHERE id = ?", [$note, $id]);
            Valuation::finalizeWorkCard($id, $uid);
            ProductionPlans::onWoEnded($wo, 'closed', WoReservations::releaseAll($id));
            Audit::log($request, 'wo_closed', 'work_orders', $id, null, ['note' => $note] + $rec);
            return [self::load($id, $request->user), $say];
        }, true);
    }

    private static function requireSecondsCleared(int $id): void
    {
        $seconds = WoRework::secondsPending($id);
        if ($seconds > 0.0004) throw AppException::businessRule(Stock::fmt($seconds) . ' seconds are still in quarantine. Resolve them before closing.');
    }

    // PUT /work-orders/{id}/follow-up { delay_reason?, next_step?, expected_return_date? } — the coordinator phoned the unit.
    public function followUp(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $why = $in->str('delay_reason', false, 255, 'Why it is late');
        $next = $in->str('next_step', false, 255, 'Next step');
        $exp = $in->date('expected_return_date', false, 'New promise');
        $in->done();
        if ($why === null && $next === null && $exp === null) throw AppException::validation(['next_step' => 'Write what the unit said']);
        $wo = Database::transaction(function () use ($request, $id, $why, $next, $exp) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('This work card is ' . $wo['status'] . '.');
            $set = ['delay_reason' => $why, 'next_step' => $next, 'followed_up_at' => date('Y-m-d H:i:s'), 'version' => (int)$wo['version'] + 1];
            if ($exp !== null) $set += ['expected_return_date' => $exp, 'due_date' => date('Y-m-d', strtotime($exp . ' +' . (int)($wo['buffer_days'] ?? 0) . ' days'))];
            Database::update('work_orders', $set, ['id' => $id]);
            Audit::log($request, 'wo_followed_up', 'work_orders', $id, array_intersect_key($wo, $set), $set);
            return self::load($id, $request->user);
        });
        Response::success($wo, 'Follow-up saved');
    }

    // PUT /work-orders/{id}/assign { assigned_staff_id?, department? } — the person or department the card is with now.
    public function assign(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $staff = $in->int('assigned_staff_id', false, 1);
        $dept = $in->str('department', false, 60, 'Department');
        $in->done();
        if ($staff && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staff])) throw AppException::validation(['assigned_staff_id' => 'Choose an active staff member']);
        $wo = Database::transaction(function () use ($request, $id, $staff, $dept) {
            $wo = $this->lock($request, $id);
            if (in_array($wo['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('This work card is ' . $wo['status'] . '.');
            Database::execute('UPDATE work_orders SET assigned_staff_id = ?, department = ?, version = version + 1 WHERE id = ?', [$staff, $dept, $id]);
            Audit::log($request, 'wo_assigned', 'work_orders', $id, ['assigned_staff_id' => $wo['assigned_staff_id'], 'department' => $wo['department']], ['assigned_staff_id' => $staff, 'department' => $dept]);
            return self::load($id, $request->user);
        });
        Response::success($wo, 'Work card assigned');
    }

    /** Return unused fabric, kits/goods and trims, using only this card's lots; never undo actual output. */
    private static function returnUnused(Request $request, array $wo, bool $keepAtUnit = false, ?array $limit = null): array
    {
        $id = (int)$wo['id'];
        $unit = (int)$wo['unit_location_id'];
        $dest = $keepAtUnit ? $unit : (int)$wo['fabric_source_location_id'];   // kept: spare cloth lying at the unit for the next job
        $uid = (int)$request->user['user_id'];
        $date = date('Y-m-d');
        $freed = [];
        foreach (Database::fetchColumn('SELECT DISTINCT variant_id FROM wo_issues WHERE wo_id = ? ORDER BY variant_id', [$id]) as $vid) {
            $vid = (int)$vid;
            $qty = round(array_sum(array_column(WoReservations::materialLots($id, $vid, $unit), 'qty')), 3);
            if ($limit !== null) $qty = min($qty, (float)($limit[$vid] ?? 0));
            if ($qty <= 0) continue;
            $freed[$vid] = $qty;
            foreach (WoReservations::pickMaterial($wo, $vid, $qty) as [$lot, $take]) {
                $rate = WoReservations::materialCost($wo, $vid, false, $lot);
                Stock::move($vid, $unit, $lot, -$take, 'wo_return', 'work_order', $id, null, $uid, 'on_hand', 'Unused material from ' . $wo['wo_no'], $rate);
                Stock::move($vid, $dest, $lot, $take, 'wo_return', $dest === $unit ? 'unit_spare' : 'work_order', $id, null, $uid, 'on_hand', ($dest === $unit ? 'Spare, kept at the unit from ' : 'Unused material from ') . $wo['wo_no'], $rate);
            }
            // Shirts that come back without the logo are held again.
            if (!$keepAtUnit && $wo['issue_kind'] === 'goods' && LogoStock::needed($vid)) LogoStock::hold($vid, $dest, $qty);
            // Spare left with a job worker stays open on its challan until it is used or comes back.
            if (!$keepAtUnit) JobworkChallan::settle($id, $vid, 'returned', $qty, $date, null, $uid, 'Unused material returned on cancellation / close');
        }
        WoTrims::returnRemaining($request, $wo, $date, $keepAtUnit, $limit);
        return $freed;
    }

    // POST /work-orders/{id}/cancel { reason } — cancel unstarted work; close the remainder when output exists.
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        // Cancelling does not bring a lorry: is the cloth back, or still lying at the unit?
        $keep = $in->enum('material', ['came_back', 'at_unit'], false, 'came_back', 'Where the material is') === 'at_unit';
        $in->done();
        $wo = Database::transaction(function () use ($request, $id, $reason, $keep) {
            $wo = $this->lock($request, $id);
            UnitPurchaseReceipt::requireQcDone($id);
            if (in_array($wo['status'], ['closed', 'cancelled'], true)) throw AppException::invalidState('This work card is already ' . $wo['status'] . '.');
            if ($wo['variance_status'] === 'pending') throw AppException::businessRule('Approve the yield variance before closing.');
            if (WoRework::reworkPending($id) > 0.0004) throw AppException::businessRule('Receive or resolve the pieces still at the unit for rework before cancelling the remaining work.');
            self::requireSecondsCleared($id);
            $rec = self::reconciliation($id);
            if ($rec['material_difference_m'] < -0.0005 || $rec['material_difference_sets'] < -0.0005) throw AppException::businessRule('Correct the work card material discrepancy before cancelling.');
            self::returnUnused($request, $wo, $keep);
            $status = $rec['good_pcs'] + $rec['rejected_pcs'] > 0 ? 'closed' : 'cancelled';
            Database::execute('UPDATE work_orders SET status = ?, close_note = ?, version = version + 1 WHERE id = ?', [$status, $reason, $id]);
            if ($status === 'closed') Valuation::finalizeWorkCard($id, (int)$request->user['user_id']);
            ProductionPlans::onWoEnded($wo, $status, WoReservations::releaseAll($id));
            Audit::log($request, $status === 'closed' ? 'wo_remainder_cancelled' : 'wo_cancelled', 'work_orders', $id, null, ['reason' => $reason, 'status' => $status]);
            return self::load($id, $request->user);
        });
        Response::success($wo, ($wo['status'] === 'closed' ? 'Work card closed — remaining work cancelled and unused materials ' . ($keep ? 'kept at the unit as spare' : 'returned') : 'Work card cancelled'));
    }

    // POST /work-orders/{id}/release — a draft goes to the unit.
    public function release(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reserve = $in->bool('reserve_on_release');
        $in->done();
        $wo = Database::transaction(function () use ($request, $id, $reserve) {
            $wo = $this->lock($request, $id);
            if ($wo['status'] !== 'draft') throw AppException::invalidState('Only a draft can be released.');
            if ($reserve) self::reserveMaterials($request, $wo);
            Database::execute("UPDATE work_orders SET status = 'released', version = version + 1 WHERE id = ?", [$id]);
            Audit::log($request, 'wo_released', 'work_orders', $id, null, ['reserve_on_release' => $reserve]);
            return self::load($id, $request->user);
        });
        Response::success($wo, 'Released to the unit');
    }

    private static function reserveMaterials(Request $request, array $wo): void
    {
        $loc = (int)$wo['fabric_source_location_id'];
        Scope::assert($request, $loc, 'the material source');
        $planId = !empty($wo['plan_id']) ? (int)$wo['plan_id'] : null;
        $needs = WoTrims::required((int)$wo['id'], (int)$wo['output_item_id']);
        $fabricNeeds = self::plannedFabrics($wo);
        foreach ($fabricNeeds as $fvid => $fm) $needs[$fvid] = $fm;
        ksort($needs);
        foreach ($needs as $vid => $qty) {
            WoReservations::lockStock((int)$vid, $loc);
            $kind = isset($fabricNeeds[(int)$vid]) ? 'fabric' : 'trim';
            if ($kind === 'fabric' && $qty > ProductionPlans::freeForPlan($planId ?? 0, (int)$vid, $loc) + 0.0004) {
                throw AppException::businessRule('Available fabric is insufficient to reserve this Work Card after existing school holds.');
            }
            WoReservations::reserve((int)$wo['id'], (int)$vid, $loc, $kind, $qty, $planId);
        }
    }

    public function split(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $unit = $in->int('unit_location_id', true, 1, PHP_INT_MAX, 'New unit');
        $rate = $in->num('job_rate', false, 0.01, 99999999, 'Job rate');
        $reason = $in->str('reason', true, 255, 'Reason');
        $lines = self::readQtyRows($in, 'lines', true);
        if (!$lines) $in->fail('lines', 'Enter how many unproduced pieces to move');
        $in->done();
        Scope::assert($request, $unit, 'the new unit');
        Idempotency::run($request, 'work_orders.split', function () use ($request, $id, $unit, $reason, $lines, $rate) {
            $old = $this->lock($request, $id);
            UnitPurchaseReceipt::requireQcDone($id);
            if (!in_array($old['status'], ['released', 'fabric_issued', 'in_progress', 'part_received'], true) || $old['variance_status'] === 'pending') {
                throw AppException::invalidState('Split an open Work Card after resolving its yield variance.');
            }
            if ($unit === (int)$old['unit_location_id']) throw AppException::validation(['unit_location_id' => 'Choose a different unit']);
            $newUnit = Stock::location($unit);
            if ($newUnit['type'] !== 'unit' || !$newUnit['is_active']) throw AppException::validation(['unit_location_id' => 'Choose an active production / job-work unit']);
            $itemId = (int)$old['output_item_id'];
            $jobRate = null;
            if ($newUnit['party_id']) {
                $jobRate = $rate ?? Costing::lastJobRate($itemId, $old['school_id'] ? (int)$old['school_id'] : null, $old['pattern_id'] ? (int)$old['pattern_id'] : null, $unit);
                if ($jobRate === null) throw AppException::validation(['job_rate' => 'Enter the job rate agreed with the new unit.']);
            }
            $rec = self::reconciliation($id);
            $trimsThere = array_sum(array_column(WoTrims::status($old)['lines'], 'at_unit')) > 0.0004;
            $handOver = $rec['remaining_metres'] > 0.0004 || $trimsThere;
            // Our own unit hands its cloth straight on. An outside job worker's goes through the warehouse (decision D-05).
            if ($rec['remaining_sets'] > 0.0004 || WoRework::reworkPending($id) > 0.0004 || ($handOver && Stock::location((int)$old['unit_location_id'])['party_id'])) {
                throw AppException::businessRule('Return the unused material through the warehouse and resolve outstanding rework before changing units.');
            }
            if (Database::value('SELECT 1 FROM wo_stage_events e WHERE wo_id = ? AND (qty IS NULL OR qty > 0)
                AND NOT EXISTS (SELECT 1 FROM wo_stage_lines l WHERE l.event_id = e.id) LIMIT 1', [$id])) {
                throw AppException::businessRule('Earlier stage records have no size breakdown. Reconcile the quantities by size before splitting the card.');
            }
            if (Database::value("SELECT 1 FROM wo_unit_notices WHERE wo_id = ? AND kind = 'dispatch' AND receipt_id IS NULL LIMIT 1", [$id])) {
                throw AppException::businessRule('Receive the unit’s open dispatch notices before splitting this Work Card.');
            }
            $sizes = array_column(Database::fetchAll('SELECT * FROM work_order_lines WHERE wo_id = ? FOR UPDATE', [$id]), null, 'variant_id');
            if (in_array(null, array_column($sizes, 'planned_metres'), true)) {
                $sizes = self::splitLegacyMetres($old, $sizes);
            }
            $stageCounts = array_column(Database::fetchAll('SELECT t.variant_id, MAX(t.done) AS done FROM
                (SELECT variant_id, SUM(qty) AS done FROM wo_stage_lines WHERE wo_id = ? GROUP BY stage, variant_id) t GROUP BY t.variant_id', [$id]), 'done', 'variant_id');
            $childLines = [];
            $pieces = 0.0;
            foreach ($lines as $line) {
                $vid = $line['variant_id'];
                $q = $line['qty'];
                $size = $sizes[$vid] ?? null;
                if (!$size || $q !== floor($q) || isset($childLines[$vid])) throw AppException::validation(['lines' => 'Enter whole pieces once per size on this card']);
                $started = max((float)($stageCounts[$vid] ?? 0), (float)$size['good_qty'] + (float)$size['rejected_qty']);
                if ($q > (float)$size['planned_qty'] - $started + 0.0004) throw AppException::validation(['lines' => 'Only unproduced pieces can move to another unit']);
                $childLines[$vid] = ['variant_id' => $vid, 'planned_qty' => $q, 'plan_line_id' => $size['plan_line_id'],
                    'so_line_id' => $size['so_line_id'], 'fit_type' => $size['fit_type'],
                    'planned_metres' => round((float)$size['planned_metres'] * $q / (float)$size['planned_qty'], 3)];
                $pieces += $q;
            }
            $metres = round(array_sum(array_column($childLines, 'planned_metres')), 3);
            $header = array_intersect_key($old, array_flip(['issue_kind', 'output_item_id', 'fabric_variant_id', 'fabric_source_location_id',
                'receipt_location_id', 'bom_id', 'bom_version', 'sales_order_id', 'school_id', 'batch_id',
                'plan_id', 'pattern_id', 'pattern_name', 'start_date', 'due_date', 'expected_return_date', 'buffer_days', 'priority', 'instructions']));
            $newId = Database::insert('work_orders', $header + [
                'wo_no' => Sequence::next('work_order'), 'unit_location_id' => $unit, 'work_type' => $newUnit['party_id'] ? 'job_work' : 'in_house',
                'job_rate' => $jobRate, 'metres_per_pc' => round($metres / $pieces, 3),
                'split_from_id' => $id, 'planned_pcs' => $pieces, 'planned_metres' => $metres, 'status' => 'released',
                'current_stage' => $old['issue_kind'] === 'fabric' ? 'cutting' : 'stitching', 'created_by' => (int)$request->user['user_id'],
            ]);
            foreach ($sizes as $vid => $size) {
                $line = $childLines[$vid] ?? null;
                if ($line) Database::insert('work_order_lines', ['wo_id' => $newId] + $line);
                Database::execute('UPDATE work_order_lines SET planned_qty = planned_qty - ?, planned_metres = ? WHERE id = ?',
                    [$line['planned_qty'] ?? 0, (float)$size['planned_metres'] - ($line['planned_metres'] ?? 0), $size['id']]);
            }
            $parentTrims = WoTrims::refreshRequirement($id, $itemId);
            WoTrims::snapshot($newId, $itemId);
            $childNeeds = WoTrims::required($newId, $itemId);
            $left = (float)$old['planned_pcs'] - $pieces;
            $leftMetres = round((float)$old['planned_metres'] - $metres, 3);
            if ($old['fabric_variant_id']) {
                $parentTrims[(int)$old['fabric_variant_id']] = max(0, $leftMetres - $rec['used_metres'] - $rec['scrap_metres']);
                $childNeeds[(int)$old['fabric_variant_id']] = $metres;
            }
            if ($handOver) {
                $from = (int)$old['unit_location_id'];
                $trimsBefore = array_column(WoTrims::status($old)['lines'], 'at_unit', 'variant_id');
                $freed = self::returnUnused($request, $old, true, $childNeeds);
                foreach ($trimsBefore as $vid => $q) if ($q > 0) $freed[(int)$vid] = min((float)$q, (float)($childNeeds[(int)$vid] ?? 0));
                $fabric = (int)$old['fabric_variant_id'];
                foreach (array_filter($freed) as $vid => $q) {
                    WoReservations::reserve($newId, (int)$vid, $from, (int)$vid === $fabric ? 'fabric' : 'trim', $q, $old['plan_id'] ? (int)$old['plan_id'] : null);
                    $childNeeds[$vid] = max(0.0, round(($childNeeds[$vid] ?? 0) - $q, 3));
                }
                // All of its cloth is there: the new card is issued from that unit.
                if ($fabric && ($childNeeds[$fabric] ?? 0) <= 0.0004) Database::execute('UPDATE work_orders SET fabric_source_location_id = ? WHERE id = ?', [$from, $newId]);
            }
            WoReservations::split($id, $newId, $parentTrims, $childNeeds);
            $parentStatus = $old['status'];
            if ($left <= 0.0004) {
                $parentStatus = 'cancelled';
            } elseif ($old['status'] === 'part_received' && !Database::value('SELECT 1 FROM work_order_lines WHERE wo_id = ? AND planned_qty > good_qty + 0.0005 LIMIT 1', [$id])) {
                $parentStatus = 'completed';
            }
            Database::execute("UPDATE work_orders SET planned_pcs = ?, planned_metres = ?, metres_per_pc = ?,
                status = ?, close_note = IF(? <= 0.0004, ?, close_note), version = version + 1 WHERE id = ?",
                [$left, $leftMetres, $left > 0 ? round($leftMetres / $left, 3) : 0, $parentStatus, $left, $reason, $id]);
            if (!empty($old['plan_id'])) ProductionPlans::refreshHolds((int)$old['plan_id']);
            Audit::log($request, 'wo_split', 'work_orders', $id, null, ['new_wo_id' => $newId, 'lines' => $childLines, 'reason' => $reason]);
            Audit::log($request, 'wo_split_created', 'work_orders', $newId, null, ['source_wo_id' => $id, 'reason' => $reason]);
            return [self::load($newId, $request->user), 'Remaining work moved to a new Work Card', 201];
        }, true);
    }

    /** Older cards kept only a total. Recover the size mix when it agrees with that total. */
    private static function splitLegacyMetres(array $wo, array $lines): array
    {
        $parts = [];
        foreach ($lines as $vid => $line) {
            if ((float)$line['planned_qty'] > 0) $parts[] = ['size' => (string)Stock::variant($vid)['size'], 'qty' => (float)$line['planned_qty']];
        }
        $total = (float)$wo['planned_metres'];
        $bySize = [];
        if ($total > 0 && $wo['bom_id']) {
            $est = BomController::estimateFor((int)$wo['output_item_id'], $wo['school_id'] ? (int)$wo['school_id'] : null,
                $parts, null, $wo['pattern_id'] ? (int)$wo['pattern_id'] : null, $wo['created_at']);
            if (!$est['missing'] && abs($total - array_sum(array_column($est['lines'], 'metres'))) < 0.001) {
                $bySize = array_column($est['lines'], 'per_pc', 'size');
            }
        }
        foreach ($lines as $vid => &$line) {
            $line['planned_metres'] = (float)$line['planned_qty'] * ($bySize[Stock::variant($vid)['size'] ?? ''] ?? 1);
        }
        unset($line);
        return self::distributeMetres($lines, $total);
    }

    /** Issued, consumed, returned, scrap and what is still at the unit for one work order — fabric in metres, cut pieces in sets. */
    public static function reconciliation(int $id): array
    {
        $issued = (float)Database::value('SELECT COALESCE(SUM(metres),0) FROM wo_issues WHERE wo_id = ?', [$id]);
        $issuedSets = (float)Database::value('SELECT COALESCE(SUM(sets),0) FROM wo_issues WHERE wo_id = ?', [$id]);
        $r = Database::fetch('SELECT COALESCE(SUM(used_metres),0) AS used, COALESCE(SUM(returned_metres),0) AS ret, COALESCE(SUM(scrap_metres),0) AS scrap,
                                     COALESCE(SUM(used_sets),0) AS used_sets, COALESCE(SUM(returned_sets),0) AS ret_sets,
                                     COALESCE(SUM(good_pcs),0) AS good, COALESCE(SUM(rejected_pcs),0) AS rej FROM wo_receipts WHERE wo_id = ?', [$id]);
        $loss = Database::fetch("SELECT COALESCE(-SUM(IF(i.uom = 'm', m.qty, 0)),0) AS m,
                                        COALESCE(-SUM(IF(i.uom = 'set' OR v.id IN (SELECT g.variant_id FROM wo_issues g WHERE g.wo_id = m.source_id AND g.kind = 'goods'), m.qty, 0)),0) AS sets
                                   FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id
                                  WHERE m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id IS NULL AND m.bucket = 'on_hand' AND m.movement_type = 'wo_scrap'", [$id]);
        $terminalReturns = Database::fetch("SELECT COALESCE(-SUM(IF(i.uom = 'm', m.qty, 0)), 0) AS m, COALESCE(-SUM(IF(i.uom IN ('pc','set'), m.qty, 0)), 0) AS sets
            FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id
            WHERE m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id IS NULL AND m.movement_type = 'wo_return' AND m.qty < 0 AND m.bucket = 'on_hand'", [$id]);
        $r['ret'] = (float)$r['ret'] + (float)$terminalReturns['m'];
        $r['ret_sets'] = (float)$r['ret_sets'] + (float)$terminalReturns['sets'];
        $closeLoss = (float)$loss['m'];
        $closeLossSets = (float)$loss['sets'];
        $good = (float)Database::value('SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = ?', [$id]);
        $remaining = round($issued - (float)$r['used'] - (float)$r['ret'] - (float)$r['scrap'] - $closeLoss, 3);
        $remainingSets = round($issuedSets - (float)$r['used_sets'] - (float)$r['ret_sets'] - $closeLossSets, 3);
        return [
            'issued_metres' => $issued, 'used_metres' => (float)$r['used'], 'returned_metres' => (float)$r['ret'], 'scrap_metres' => (float)$r['scrap'] + $closeLoss,
            'remaining_metres' => max(0, $remaining), 'good_pcs' => $good, 'rejected_pcs' => (float)$r['rej'],
            'material_difference_m' => $remaining, 'material_difference_sets' => $remainingSets,
            'issued_sets' => $issuedSets, 'used_sets' => (float)$r['used_sets'], 'returned_sets' => (float)$r['ret_sets'], 'lost_sets' => $closeLossSets, 'remaining_sets' => max(0, $remainingSets),
            'actual_m_per_pc' => $good > 0 && $issued > 0 ? round((float)$r['used'] / $good, 3) : null,
        ];
    }

    /**
     * How old an open job card is. The age counts from the first issue; the expected time is from then to the
     * expected return date. At 75 % of it the tone turns amber, past the expected date it is red.
     */
    public static function withAge(array $r): array
    {
        $today = date('Y-m-d');
        $open = in_array($r['status'], ['released', 'fabric_issued', 'in_progress', 'part_received'], true);
        $days = fn(string $a, string $b): int => (int)(new DateTimeImmutable($a))->diff(new DateTimeImmutable($b))->format('%r%a');
        $first = $r['first_issued_on'] ?? null;
        $exp = $r['expected_return_date'] ?? null;
        $age = $first ? max(0, $days($first, $today)) : null;
        $span = $exp ? $days($first ?? $r['start_date'], $exp) : null;
        $r['age_days'] = $open ? $age : null;
        $r['expected_days'] = $span;
        $r['days_left'] = $open && $exp ? $days($today, $exp) : null;
        $r['age_pct'] = $open && $age !== null && $span > 0 ? (int)round($age / $span * 100) : null;
        $r['overdue'] = $open && $exp !== null && $today > $exp;
        $r['age_tone'] = !$open ? null : ($r['overdue'] ? 'late' : (($r['age_pct'] ?? 0) >= 75 ? 'warn' : 'ok'));
        return $r;
    }

    public static function load(int $id, ?array $viewer = null): array
    {
        $wo = Database::fetch(
            'SELECT w.*, ul.name AS unit_name, sl.name AS source_name, rl.name AS receipt_location_name, i.name AS style_name, i.sku AS style_sku, i.uom AS style_uom, i.needs_labelling, i.barcode_per_piece,
                    fv.variant_sku AS fabric_sku, fi.name AS fabric_name, so.so_no, u.name AS created_by_name, au.name AS variance_approved_by_name, jp.name AS job_worker_name,
                    sc.name AS school_name, pb.batch_no, pb.season AS batch_season, spp.plan_no, ast.name AS assigned_name, sfw.wo_no AS split_from_no
               FROM work_orders w LEFT JOIN staff ast ON ast.id = w.assigned_staff_id JOIN locations ul ON ul.id = w.unit_location_id JOIN locations sl ON sl.id = w.fabric_source_location_id
               JOIN locations rl ON rl.id = w.receipt_location_id JOIN items i ON i.id = w.output_item_id
               LEFT JOIN item_variants fv ON fv.id = w.fabric_variant_id LEFT JOIN items fi ON fi.id = fv.item_id
               LEFT JOIN parties jp ON jp.id = ul.party_id LEFT JOIN schools sc ON sc.id = w.school_id LEFT JOIN production_batches pb ON pb.id = w.batch_id
               LEFT JOIN school_production_plans spp ON spp.id = w.plan_id
               LEFT JOIN work_orders sfw ON sfw.id = w.split_from_id
               LEFT JOIN sales_orders so ON so.id = w.sales_order_id LEFT JOIN users u ON u.user_id = w.created_by LEFT JOIN users au ON au.user_id = w.variance_approved_by
              WHERE w.id = ?', [$id]
        );
        if (!$wo) throw AppException::notFound('Work card');
        $wo = Cast::row($wo, ['metres_per_pc', 'planned_pcs', 'planned_metres', 'job_rate'], ['variance_recount', 'needs_labelling', 'barcode_per_piece'], ['unit_location_id', 'output_item_id', 'fabric_variant_id', 'fabric_source_location_id', 'receipt_location_id', 'sales_order_id', 'bom_id', 'bom_version', 'buffer_days', 'version', 'school_id', 'batch_id', 'plan_id', 'pattern_id', 'assigned_staff_id', 'variance_approval_id', 'split_from_id']);
        $wo['split_children'] = Cast::rows(Database::fetchAll(
            'SELECT w.id, w.wo_no, w.status, w.planned_pcs, ul.name AS unit_name FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id WHERE w.split_from_id = ? ORDER BY w.id', [$id]
        ), ['planned_pcs'], [], ['id']);
        $varApp = !empty($wo['variance_approval_id']) ? Database::fetch(
            'SELECT a.requested_by, u.name AS requested_by_name FROM approval_requests a LEFT JOIN users u ON u.user_id = a.requested_by WHERE a.id = ?', [$wo['variance_approval_id']]
        ) : null;
        $wo['variance_requested_by'] = $varApp ? (int)$varApp['requested_by'] : null;
        $wo['variance_requested_by_name'] = $varApp['requested_by_name'] ?? null;
        $termsApp = Database::fetch(
            "SELECT a.id, a.request_no, a.reason, a.requested_by, a.payload, u.name AS requested_by_name
               FROM approval_requests a LEFT JOIN users u ON u.user_id = a.requested_by
              WHERE a.kind = 'wo_terms' AND a.ref_type = 'work_order' AND a.ref_id = ? AND a.status = 'pending_approval'
              ORDER BY a.id DESC LIMIT 1", [$id]
        );
        $wo['pending_terms_approval'] = $termsApp ? [
            'id' => (int)$termsApp['id'], 'request_no' => $termsApp['request_no'], 'reason' => $termsApp['reason'],
            'requested_by' => (int)$termsApp['requested_by'], 'requested_by_name' => $termsApp['requested_by_name'],
            'payload' => $termsApp['payload'] ? json_decode((string)$termsApp['payload'], true) : [],
        ] : null;
        $wo['reservations'] = WoReservations::forWo($id);
        $wo['lines'] = Cast::rows(Database::fetchAll(
            'SELECT wl.*, v.variant_sku, v.size FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id WHERE wl.wo_id = ? ORDER BY v.sort_order, v.id', [$id]
        ), ['planned_qty', 'good_qty', 'rejected_qty', 'rework_qty', 'rework_done', 'seconds_qty', 'seconds_cleared', 'scrap_pcs'], [], ['variant_id', 'so_line_id']);
        $wo['issues'] = Cast::rows(Database::fetchAll(
            'SELECT x.*, l.name AS from_name, u.name AS created_by_name, v.size AS variant_size, v.variant_sku, ' . Stock::LABEL_SQL . ' AS variant_label
               FROM wo_issues x JOIN locations l ON l.id = x.from_location_id LEFT JOIN users u ON u.user_id = x.created_by
               JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.wo_id = ? ORDER BY x.issue_date DESC, x.id DESC', [$id]
        ), ['metres', 'sets'], [], ['variant_id']);
        $issueLots = [];
        foreach (Cast::rows(Database::fetchAll(
            "SELECT m.source_id AS issue_id, m.lot_no, -m.qty AS qty, r.id AS roll_id, r.roll_no, r.width_in, r.shade, r.supplier_lot
               FROM stock_movements m JOIN wo_issues x ON x.id = m.source_id AND x.wo_id = ?
               LEFT JOIN fabric_rolls r ON r.variant_id = m.variant_id AND r.lot_no = m.lot_no
              WHERE m.source_type = 'wo_issue' AND m.qty < 0 ORDER BY m.id", [$id]
        ), ['qty', 'width_in'], [], ['issue_id', 'roll_id']) as $lot) $issueLots[$lot['issue_id']][] = $lot;
        foreach ($wo['issues'] as &$issue) $issue['lots'] = $issueLots[$issue['id']] ?? [];
        unset($issue);
        $cutParams = [$id];
        $cutScope = $viewer ? Scope::sql($viewer, 'c.location_id', $cutParams) : '';
        $wo['cuts'] = Cast::rows(Database::fetchAll(
            'SELECT c.id, c.cut_no, c.cut_date, c.status, c.pieces_sets, (c.metres_before - c.metres_remnant) AS metres_used, c.metres_wastage, i.name AS output_name
               FROM cut_orders c JOIN items i ON i.id = c.output_item_id WHERE c.wo_id = ?' . $cutScope . ' ORDER BY c.id DESC', $cutParams
        ), ['pieces_sets', 'metres_used', 'metres_wastage'], [], ['id']);
        $wo['receipts'] = Cast::rows(Database::fetchAll(
            'SELECT r.*, l.name AS location_name, u.name AS created_by_name FROM wo_receipts r JOIN locations l ON l.id = r.location_id LEFT JOIN users u ON u.user_id = r.created_by WHERE r.wo_id = ? ORDER BY r.received_date DESC, r.id DESC', [$id]
        ), ['good_pcs', 'rejected_pcs', 'used_metres', 'returned_metres', 'scrap_metres', 'used_sets', 'returned_sets', 'job_rate_snapshot']);
        $receiptLines = [];
        foreach (Cast::rows(Database::fetchAll(
            'SELECT rl.receipt_id, rl.variant_id, v.size, v.variant_sku, rl.good_qty, rl.rejected_qty, rl.rework_qty, rl.seconds_qty, rl.scrap_pcs
               FROM wo_receipt_lines rl JOIN wo_receipts r ON r.id = rl.receipt_id JOIN item_variants v ON v.id = rl.variant_id
              WHERE r.wo_id = ? ORDER BY rl.receipt_id, v.sort_order, v.id', [$id]
        ), ['good_qty', 'rejected_qty', 'rework_qty', 'seconds_qty', 'scrap_pcs'], [], ['receipt_id', 'variant_id']) as $line) {
            $receiptLines[$line['receipt_id']][] = $line;
        }
        foreach ($wo['receipts'] as &$receipt) $receipt['lines'] = $receiptLines[$receipt['id']] ?? [];
        unset($receipt);
        $wo['unit_notices'] = self::notices($id);
        $wo['remaining_variants'] = Cast::rows(Database::fetchAll(
            'SELECT v.id AS variant_id, v.size, v.variant_sku, COALESCE(wl.planned_qty, 0) AS planned_qty, COALESCE(wl.good_qty, 0) AS good_qty
               FROM item_variants v LEFT JOIN work_order_lines wl ON wl.variant_id = v.id AND wl.wo_id = ?
              WHERE v.item_id = ? AND v.is_active = 1 AND wl.id IS NULL ORDER BY v.sort_order, v.id',
            [$id, $wo['output_item_id']]
        ), ['planned_qty', 'good_qty'], [], ['variant_id']);
        $wo['stages'] = Cast::rows(Database::fetchAll(
            'SELECT e.id, e.stage, e.qty, e.note, e.created_at, e.is_batch, e.warning_note, e.warning_reason, e.worker_id,
                    s.name AS worker_name, u.name AS updated_by_name
               FROM wo_stage_events e LEFT JOIN users u ON u.user_id = e.updated_by LEFT JOIN staff s ON s.id = e.worker_id
              WHERE e.wo_id = ? ORDER BY e.id', [$id]
        ), ['qty'], ['is_batch'], ['worker_id']);
        $stageLines = Cast::rows(Database::fetchAll('SELECT sl.event_id, sl.stage, sl.variant_id, v.size, v.variant_sku, sl.qty FROM wo_stage_lines sl JOIN item_variants v ON v.id = sl.variant_id WHERE sl.wo_id = ? ORDER BY sl.event_id, v.sort_order, v.id', [$id]), ['qty'], [], ['event_id', 'variant_id']);
        $byEvent = [];
        foreach ($stageLines as $line) $byEvent[$line['event_id']][] = $line;
        $previous = $wo['issue_kind'] === 'fabric' ? 'cutting' : 'stitching';
        foreach ($wo['stages'] as &$event) {
            $event['lines'] = $byEvent[$event['id']] ?? [];
            $event['finished_stage'] = $event['lines'][0]['stage'] ?? $previous;
            if (!$event['is_batch']) $previous = $event['stage'];
        }
        unset($event);
        $wo['stage_progress'] = self::stageProgress($wo);
        $wo['paid_stages'] = $wo['work_type'] === 'in_house'
            ? array_values(array_filter(array_slice(self::STAGES, 0, -1), fn($stage) => StageWageController::rateFor((int)$wo['output_item_id'], $stage) !== null))
            : [];
        $staged = array_column($wo['stage_progress'], null, 'stage');
        foreach ($wo['lines'] as &$line) {
            $line['staged_qty'] = null;
            foreach (['packed', 'qc', 'finishing', 'stitching', 'cutting'] as $stage) {
                if (!($staged[$stage]['per_size'] ?? false)) continue;
                $line['staged_qty'] = array_column($staged[$stage]['lines'], 'done', 'variant_id')[$line['variant_id']] ?? 0.0;
                break;
            }
            $line['pending_qty'] = max(0.0, $line['planned_qty'] - $line['good_qty']);
        }
        unset($line);
        if (Permission::can($viewer, 'costing.view')) {
            $wages = $wo['work_type'] === 'in_house' ? array_column(Cast::rows(Database::fetchAll(
                'SELECT stage, SUM(qty) AS pieces, IF(COUNT(DISTINCT rate) = 1, MIN(rate), NULL) AS rate, SUM(amount) AS amount
                   FROM wo_stage_lines WHERE wo_id = ? GROUP BY stage', [$id]
            ), ['pieces', 'rate', 'amount']), null, 'stage') : [];
            $wageStages = [];
            if ($wo['work_type'] === 'in_house') foreach ($wo['stage_progress'] as $p) {
                if (!$p['finished'] && !$p['per_size']) continue;
                $wageStages[] = ['stage' => $p['stage'], 'label' => $p['label'], 'pieces' => $p['done_total'], 'rate' => $wages[$p['stage']]['rate'] ?? null, 'amount' => $wages[$p['stage']]['amount'] ?? 0.0];
            }
            $wageEvents = $wo['work_type'] === 'in_house' ? Cast::rows(Database::fetchAll(
                'SELECT e.id AS event_id, sl.stage, e.is_batch, COALESCE(e.worker_id, e.staff_id) AS worker_id, s.name AS worker_name, e.created_at,
                        SUM(sl.qty) AS pieces, IF(COUNT(DISTINCT sl.rate) = 1, MIN(sl.rate), NULL) AS rate, SUM(sl.amount) AS amount
                   FROM wo_stage_lines sl JOIN wo_stage_events e ON e.id = sl.event_id
                   LEFT JOIN staff s ON s.id = COALESCE(e.worker_id, e.staff_id)
                  WHERE sl.wo_id = ? GROUP BY e.id, sl.stage, e.is_batch, COALESCE(e.worker_id, e.staff_id), s.name, e.created_at ORDER BY e.id', [$id]
            ), ['pieces', 'rate', 'amount'], ['is_batch'], ['event_id', 'worker_id']) : [];
            foreach ($wageEvents as &$we) $we['label'] = self::STAGE_LABEL[$we['stage']] ?? $we['stage'];
            unset($we);
            $unrecordedWageStages = [];
            if ($wo['work_type'] === 'in_house') {
                $curIdx = array_search($wo['current_stage'] ?? 'cutting', self::STAGES, true);
                foreach (array_slice(self::STAGES, 0, -1) as $idx => $st) {
                    if ($wo['issue_kind'] !== 'fabric' && $st === 'cutting') continue;
                    $started = $curIdx !== false && ($idx < $curIdx || ($wo['current_stage'] === 'done'));
                    if (!$started && empty($wages[$st]['pieces'])) continue;
                    if (empty($wages[$st]['pieces']) && StageWageController::rateFor((int)$wo['output_item_id'], $st) !== null) {
                        $unrecordedWageStages[] = self::STAGE_LABEL[$st];
                    }
                }
            }
            $wo['wages'] = ['stages' => $wageStages, 'total' => round(array_sum(array_column($wageStages, 'amount')), 2)];
            if ($wageEvents) $wo['wage_events'] = $wageEvents;
            $wo['unrecorded_wage_stages'] = $unrecordedWageStages;
        }
        $wo['reconciliation'] = self::reconciliation($id);
        $wo['unclassified_rejects'] = Cast::rows(Database::fetchAll(
            'SELECT rl.variant_id, v.size, SUM(rl.rejected_qty - rl.rework_qty - rl.seconds_qty - rl.scrap_pcs) AS qty FROM wo_receipt_lines rl JOIN wo_receipts r ON r.id = rl.receipt_id JOIN item_variants v ON v.id = rl.variant_id
              WHERE r.wo_id = ? GROUP BY rl.variant_id, v.size HAVING SUM(rl.rejected_qty - rl.rework_qty - rl.seconds_qty - rl.scrap_pcs) > 0.0004', [$id]), ['qty'], [], ['variant_id']);
        // The people of the order whose sizes are on this card: their measurements and instructions (made to measure).
        $wo['measurements'] = [];
        if ($wo['sales_order_id']) {
            $sources = Database::fetchColumn("SELECT sl.id FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                JOIN sales_order_lines sl ON sl.so_id = w.sales_order_id AND sl.variant_id = wl.variant_id
                WHERE w.id = ? AND (" . SalesOrderService::MATCHED_WORK . " OR (
                    wl.so_line_id IS NULL AND (w.pattern_id IS NULL OR sl.pattern_id <=> w.pattern_id)
                    AND 1 = (SELECT COUNT(*) FROM sales_order_lines ol WHERE ol.so_id = sl.so_id
                        AND ol.variant_id = sl.variant_id AND (w.pattern_id IS NULL OR ol.pattern_id <=> w.pattern_id))))", [$id]);
            $wo['measurements'] = array_values(array_filter(MeasurementController::forOrder((int)$wo['sales_order_id'], $sources),
                fn($m) => $m['fit_type'] !== 'standard' || $m['instructions']));
        }
        $wo['trims'] = WoTrims::status($wo);
        $wo['trim_events'] = WoTrims::events($id);
        $wo['challans'] = Cast::rows(Database::fetchAll(
            "SELECT c.id, c.challan_no, c.issue_date, c.value, c.status, c.purpose, c.ewb_no,
                    c.source, c.grn_id, grn.grn_no, c.supplier_id, sup.name AS supplier_name, c.supplier_doc_no, c.supplier_doc_date,
                    (SELECT COALESCE(SUM(x.qty - x.consumed_qty - x.returned_qty - x.scrap_qty), 0) FROM jobwork_challan_lines x WHERE x.challan_id = c.id) AS pending_qty
               FROM jobwork_challans c
               LEFT JOIN goods_receipts grn ON grn.id = c.grn_id
               LEFT JOIN parties sup ON sup.id = c.supplier_id
              WHERE c.work_order_id = ? ORDER BY c.issue_date DESC, c.id DESC", [$id]
        ), ['value', 'pending_qty'], [], ['id', 'grn_id', 'supplier_id']);
        $wo['challans'] = array_map([JobworkChallan::class, 'decorate'], $wo['challans']);
        $wo['rework'] = ['lines' => WoRework::pending($id), 'pending' => WoRework::reworkPending($id), 'seconds_pending' => WoRework::secondsPending($id), 'events' => WoRework::events($id)];
        $billedRec = Database::fetch(
            "SELECT COALESCE(SUM(j.pcs), 0) AS pcs, COALESCE(SUM(j.amount), 0) AS amount
               FROM job_work_bill_items j JOIN supplier_bills b ON b.id = j.bill_id
              WHERE j.wo_id = ? AND b.status <> 'cancelled'", [$id]
        );
        $billedRecPcs = (float)($billedRec['pcs'] ?? 0);
        $billedRecAmt = (float)($billedRec['amount'] ?? 0);
        $wo['job_charge'] = $wo['job_rate'] !== null
            ? round($billedRecPcs > 0 ? $billedRecAmt + ($wo['reconciliation']['good_pcs'] - $billedRecPcs) * $wo['job_rate'] : $wo['job_rate'] * $wo['reconciliation']['good_pcs'], 2)
            : ($billedRecPcs > 0 ? round($billedRecAmt, 2) : null);
        $wo['job_worker_id'] = JobworkChallan::party((int)$wo['unit_location_id'])['id'] ?? null;
        $wo['job_adjustments'] = Cast::rows(Database::fetchAll(
            "SELECT a.id, a.wo_id, a.variant_id, v.size, v.variant_sku, a.rework_event_id, e.event, e.event_date, e.note,
                    a.pcs, COALESCE(a.rate, w.job_rate) AS rate,
                    IF(COALESCE(a.rate, w.job_rate) IS NULL, NULL, ROUND(a.pcs * COALESCE(a.rate, w.job_rate), 2)) AS amount,
                    a.bill_id, b.bill_no, b.bill_date
               FROM job_work_adjustments a
               JOIN work_orders w ON w.id = a.wo_id
               JOIN wo_rework_events e ON e.id = a.rework_event_id
               JOIN item_variants v ON v.id = a.variant_id
               LEFT JOIN supplier_bills b ON b.id = a.bill_id AND b.status <> 'cancelled'
              WHERE a.wo_id = ?
              ORDER BY e.event_date, a.id", [$id]
        ), ['pcs', 'rate', 'amount'], [], ['id', 'wo_id', 'variant_id', 'rework_event_id', 'bill_id']);
        $wo['job_bills'] = Cast::rows(Database::fetchAll(
            "SELECT b.id, b.bill_no, b.bill_date, b.status, SUM(x.amount) AS card_amount,
                    b.total, b.paid, GREATEST(b.total - b.paid, 0) AS bill_due
               FROM (
                 SELECT j.bill_id, j.amount FROM job_work_bill_items j WHERE j.wo_id = ?
                 UNION ALL
                 SELECT a.bill_id, COALESCE(a.amount, 0) AS amount FROM job_work_adjustments a WHERE a.wo_id = ? AND a.bill_id IS NOT NULL
               ) x
               JOIN supplier_bills b ON b.id = x.bill_id
              WHERE b.status <> 'cancelled'
              GROUP BY b.id, b.bill_no, b.bill_date, b.status, b.total, b.paid
              ORDER BY b.bill_date, b.id", [$id, $id]
        ), ['card_amount', 'total', 'paid', 'bill_due'], [], ['id']);
        $wo['billed_job_charge'] = round(array_sum(array_column($wo['job_bills'], 'card_amount')), 2);
        if ($wo['job_charge'] === null) {
            $wo['unbilled_job_charge'] = null;
            $wo['job_billing_difference'] = null;
        } else {
            $unbilledPcs = (float)Database::value(
                "SELECT COALESCE(SUM(r.good_pcs), 0) FROM wo_receipts r WHERE r.wo_id = ?
                    AND NOT EXISTS (SELECT 1 FROM job_work_bill_items j JOIN supplier_bills b ON b.id = j.bill_id WHERE j.receipt_id = r.id AND b.status <> 'cancelled')",
                [$id]
            );
            $unbilledReceipts = $wo['job_rate'] !== null ? $unbilledPcs * $wo['job_rate'] : 0.0;
            $unbilledAdj = array_sum(array_map(fn($a) => $a['bill_id'] === null && $a['amount'] !== null ? (float)$a['amount'] : 0.0, $wo['job_adjustments']));
            $wo['unbilled_job_charge'] = round($unbilledReceipts + $unbilledAdj, 2);
            if ($wo['work_type'] === 'job_work' && $wo['job_worker_id'] !== null && $wo['job_rate'] !== null) {
                $receiptCharge = $billedRecAmt + $unbilledReceipts;
                $adjCharge = array_sum(array_map(fn($a) => $a['amount'] !== null ? (float)$a['amount'] : 0.0, $wo['job_adjustments']));
                $sentPending = (float)Database::value('SELECT COALESCE(SUM(sent_back_pending), 0) FROM wo_rework_sent_pending WHERE wo_id = ?', [$id]);
                $diff = round(($wo['job_charge'] + $sentPending * $wo['job_rate']) - ($receiptCharge + $adjCharge), 2);
                $wo['job_billing_difference'] = abs($diff) < 0.005 ? 0.0 : $diff;
            } else {
                $wo['job_billing_difference'] = 0.0;
            }
        }
        $wo['acknowledgment'] = Database::fetch("SELECT a.created_at, u.name AS by_name FROM audit_log a LEFT JOIN users u ON u.user_id = a.user_id
            WHERE a.entity = 'work_orders' AND a.entity_id = ? AND a.action IN ('wo_started','wo_stage') ORDER BY a.id LIMIT 1", [$id]) ?: null;
        $transitions = array_values(array_filter($wo['stages'], fn($event) => !$event['is_batch']));
        $lastStage = $transitions ? $transitions[count($transitions) - 1] : null;
        $wo['stage_started_at'] = $lastStage['created_at'] ?? ($wo['acknowledgment']['created_at'] ?? $wo['first_issued_on']);
        $wo['stage_age_days'] = $wo['stage_started_at'] && !in_array($wo['status'], ['draft', 'released', 'cancelled', 'closed'], true)
            ? max(0, (int)(new DateTimeImmutable($wo['stage_started_at']))->diff(new DateTimeImmutable('now'))->format('%r%a')) : null;
        $wo['late'] = !in_array($wo['status'], ['completed', 'closed', 'cancelled'], true) && $wo['due_date'] < date('Y-m-d');
        $wo['pending_pcs'] = in_array($wo['status'], ['draft', 'cancelled', 'closed'], true) ? 0.0 : max(0.0, round($wo['planned_pcs'] - $wo['reconciliation']['good_pcs'], 3));
        $stage = $wo['current_stage'];
        $at = $stage !== null ? array_search($stage, self::STAGES, true) : false;
        $wo['next_stage'] = $at !== false && isset(self::STAGES[$at + 1]) ? self::STAGES[$at + 1] : null;
        $wo = self::withAge($wo);
        $wo += self::editMeta($wo);
        return self::isUnitViewer($viewer) ? self::unitFields($wo) : $wo;
    }

    private static function notices(int $id): array
    {
        $notices = Cast::rows(Database::fetchAll(
            'SELECT n.id, n.kind, n.notice_date, n.note, n.receipt_id, n.created_at, u.name AS created_by_name
               FROM wo_unit_notices n LEFT JOIN users u ON u.user_id = n.created_by WHERE n.wo_id = ? ORDER BY n.id DESC', [$id]
        ), [], [], ['id', 'receipt_id']);
        if (!$notices) return [];
        $lines = [];
        foreach (Cast::rows(Database::fetchAll(
            'SELECT nl.notice_id, nl.variant_id, nl.qty, v.size, v.variant_sku
               FROM wo_unit_notice_lines nl JOIN wo_unit_notices n ON n.id = nl.notice_id
               JOIN item_variants v ON v.id = nl.variant_id WHERE n.wo_id = ? ORDER BY v.sort_order, v.id', [$id]
        ), [], [], ['notice_id', 'variant_id', 'qty']) as $line) $lines[$line['notice_id']][] = $line;
        foreach ($notices as &$notice) $notice['lines'] = $lines[$notice['id']] ?? [];
        return $notices;
    }

    /** Unit responses explicitly select operational fields. New commercial fields require no redaction update. */
    private static function unitFields(array $wo): array
    {
        $keep = ['id', 'wo_no', 'status', 'work_type', 'issue_kind', 'unit_location_id', 'unit_name', 'school_id', 'school_name',
            'style_name', 'style_sku', 'style_uom', 'output_item_id', 'pattern_name', 'priority', 'start_date', 'due_date',
            'expected_return_date', 'first_issued_on', 'planned_pcs', 'planned_metres', 'metres_per_pc', 'fabric_name', 'fabric_sku',
            'instructions', 'current_stage', 'next_stage', 'stage_started_at', 'stage_age_days', 'late', 'overdue', 'days_out',
            'days_left', 'age_days', 'days_overdue', 'return_days_left', 'pending_pcs', 'variance_status', 'lines', 'stage_progress',
            'stages', 'reconciliation', 'issues', 'receipts', 'measurements', 'trims', 'trim_events', 'rework', 'unit_notices',
            'acknowledgment', 'assigned_name', 'department', 'batch_no', 'plan_no', 'split_from_id', 'split_from_no'];
        $wo = array_intersect_key($wo, array_flip($keep));
        $wo['receipts'] = array_map(fn($r) => array_intersect_key($r, array_flip(['id', 'receipt_no', 'received_date', 'location_name',
            'created_by_name', 'good_pcs', 'rejected_pcs', 'used_metres', 'returned_metres', 'scrap_metres', 'used_sets', 'returned_sets', 'lines'])), $wo['receipts']);
        $wo['trims']['lines'] = array_map(fn($line) => array_diff_key($line, array_flip(['rate', 'unit_cost', 'cost', 'amount'])), $wo['trims']['lines']);
        $wo['issues'] = array_map(fn($i) => array_intersect_key($i, array_flip(['id', 'issue_no', 'kind', 'lot_no', 'metres', 'sets',
            'issue_date', 'variant_label', 'variant_sku', 'variant_size', 'from_name', 'lots'])), $wo['issues']);
        return $wo;
    }

    /**
     * Batched stage progress for one page of the Work Cards list (one query over wo_stage_lines).
     * Mirrors stageProgress(): returns the done / expected summary of the latest stage with recorded sizes,
     * or null when the card has no per-size stage records yet.
     */
    private static function attachStageProgress(array &$rows): void
    {
        $ids = array_values(array_unique(array_map(fn($r) => (int)$r['id'], $rows)));
        $byWo = [];
        if ($ids) {
            $ph = Database::placeholders($ids);
            foreach (Database::fetchAll(
                "SELECT wo_id, stage, SUM(qty) AS done_total
                   FROM wo_stage_lines
                  WHERE wo_id IN ($ph)
                  GROUP BY wo_id, stage",
                $ids
            ) as $r) {
                $byWo[(int)$r['wo_id']][(string)$r['stage']] = (float)$r['done_total'];
            }
        }
        foreach ($rows as &$row) {
            $stages = $byWo[(int)$row['id']] ?? [];
            if (!$stages) {
                $row['stage_progress'] = null;
                continue;
            }
            $expected = (float)$row['planned_pcs'];
            $chosen = null;
            foreach (array_slice(self::STAGES, 0, -1) as $st) {
                if (!isset($stages[$st])) continue;
                $done = $stages[$st];
                $entry = ['stage' => $st, 'label' => self::STAGE_LABEL[$st], 'done' => $done, 'expected' => $expected, 'remaining' => max(0, $expected - $done)];
                $chosen = $entry;
                $expected = $done;
            }
            $row['stage_progress'] = $chosen;
        }
        unset($row);
    }

    /** Per-size expectations flow forward from recorded output; untracked/skipped stages never invent output. */
    private static function stageProgress(array $wo, ?string $include = null): array
    {
        $expected = [];
        foreach ($wo['lines'] as $line) $expected[$line['variant_id']] = [
            'variant_id' => $line['variant_id'], 'size' => $line['size'] ?? $line['variant_sku'],
            'expected' => $line['planned_qty'], 'expected_from_stage' => null,
        ];
        $events = [];
        foreach ($wo['stages'] as $event) $events[$event['finished_stage']][] = $event;
        $progress = [];
        foreach (array_slice(self::STAGES, 0, -1) as $stage) {
            $stationEvents = $events[$stage] ?? [];
            $current = $wo['current_stage'] === $stage;
            if (!$stationEvents && !$current && $include !== $stage) continue;
            $done = [];
            $known = false;
            $doneTotal = 0.0;
            $transition = null;
            foreach ($stationEvents as $event) {
                if (!$event['is_batch']) $transition = $event;
                if ($event['qty'] !== null) {
                    $known = true;
                    $doneTotal += $event['qty'];
                }
                foreach ($event['lines'] as $line) {
                    $vid = $line['variant_id'];
                    $done[$vid] = ($done[$vid] ?? 0) + $line['qty'];
                }
            }
            $lines = [];
            foreach ($expected as $vid => $line) {
                $completed = $done[$vid] ?? ($transition && !$done ? null : 0.0);
                $lines[] = $line + ['done' => $completed, 'remaining' => $completed === null ? null : max(0.0, $line['expected'] - $completed)];
            }
            $total = array_sum(array_column($lines, 'expected'));
            $doneTotal = $transition && !$known ? null : $doneTotal;
            $progress[] = [
                'stage' => $stage, 'label' => self::STAGE_LABEL[$stage], 'expected_total' => $total,
                'done_total' => $doneTotal, 'short' => $transition && $doneTotal !== null ? max(0, $total - $doneTotal) : ($transition ? null : 0.0),
                'remaining_total' => $doneTotal === null ? null : array_sum(array_column($lines, 'remaining')),
                'lines' => $lines, 'finished_at' => $transition['created_at'] ?? null, 'by_name' => $transition['updated_by_name'] ?? null,
                'finished' => $transition !== null, 'per_size' => count($done) > 0,
            ];
            if ($done) {
                foreach ($expected as $vid => &$next) {
                    $next['expected'] = (float)($done[$vid] ?? 0);
                    $next['expected_from_stage'] = $stage;
                }
                unset($next);
            }
        }
        return $progress;
    }

    private function lock(Request $request, int $id): array
    {
        $wo = Database::fetch('SELECT * FROM work_orders WHERE id = ? FOR UPDATE', [$id]);
        if (!$wo) throw AppException::notFound('Work card');
        $this->assertScope($request, $wo);
        return $wo;
    }

    private function assertScope(Request $request, array $wo): void
    {
        $u = (int)$wo['unit_location_id'];
        if (self::isUnitViewer($request->user)) {
            Scope::assert($request, $u, 'this work card');
            return;
        }
        $r = (int)$wo['receipt_location_id'];
        $s = (int)$wo['fabric_source_location_id'];
        if (!Scope::allows($request->user, $u) && !Scope::allows($request->user, $r) && !Scope::allows($request->user, $s)) {
            throw AppException::forbidden('You do not have access to this work card.');
        }
    }

    private static function isUnitViewer(?array $viewer): bool
    {
        return ($viewer['role'] ?? '') === 'job_worker';
    }

    private static function scopeSql(?array $viewer, array &$params): string
    {
        return self::isUnitViewer($viewer) ? Scope::sql($viewer, 'w.unit_location_id', $params)
            : Scope::sqlEither($viewer, 'w.unit_location_id', 'w.receipt_location_id', $params);
    }

    private static function assertWarehouseActor(Request $request): void
    {
        if (self::isUnitViewer($request->user)) throw AppException::forbidden('Only warehouse staff can post stock or decide quality disposition.');
    }
}
