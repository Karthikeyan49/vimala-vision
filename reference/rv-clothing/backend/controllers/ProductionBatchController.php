<?php
declare(strict_types=1);

/**
 * PR-02 Production batches — one school's season of work, with a job card (work order) per garment
 * and unit. "For one school, shirts go to one unit, pants to another, chudidar tops to a third":
 * the wizard picks the school, adds the garments with their size mix, unit and what is issued, and
 * every card is made together, so a half-made batch never exists.
 */
class ProductionBatchController
{
    private const SORT = ['batch_no' => 'b.batch_no', 'school' => 's.name', 'created' => 'b.created_at', 'status' => 'b.status'];
    /** Batch-level values every card takes unless the card says its own. */
    private const SHARED = ['start_date', 'expected_return_date', 'receipt_location_id', 'fabric_source_location_id', 'status', 'priority', 'sales_order_id', 'buffer_days', 'instructions'];

    // GET /production-batches?school_id=&status=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND b.school_id = ?'; $params[] = $school; }
        $status = (string)$request->query('status', '');
        if (in_array($status, ['open', 'closed', 'cancelled'], true)) { $where .= ' AND b.status = ?'; $params[] = $status; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (b.batch_no LIKE ? OR s.name LIKE ? OR b.title LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        // A unit's people see the batches their unit has a card in.
        $sp = [];
        $visible = Scope::sqlEither($request->user, 'w.unit_location_id', 'w.receipt_location_id', $sp);
        if ($visible !== '') { $where .= ' AND EXISTS (SELECT 1 FROM work_orders w WHERE w.batch_id = b.id' . $visible . ')'; array_push($params, ...$sp); }
        [$rows, $pg] = ListQuery::run($request,
            "b.id, b.batch_no, b.school_id, s.name AS school_name, b.season, b.title, b.status, b.created_at,
             (SELECT COUNT(*) FROM work_orders w WHERE w.batch_id = b.id AND w.status <> 'cancelled') AS cards,
             (SELECT COUNT(*) FROM work_orders w WHERE w.batch_id = b.id AND w.status IN ('released','fabric_issued','in_progress','part_received')) AS open_cards,
             (SELECT COUNT(*) FROM work_orders w WHERE w.batch_id = b.id AND w.status IN ('released','fabric_issued','in_progress','part_received') AND w.expected_return_date < CURDATE()) AS overdue_cards,
             (SELECT COALESCE(SUM(w.planned_pcs), 0) FROM work_orders w WHERE w.batch_id = b.id AND w.status <> 'cancelled') AS planned_pcs,
             (SELECT COALESCE(SUM(wl.good_qty), 0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE w.batch_id = b.id AND w.status <> 'cancelled') AS good_pcs,
             (SELECT MAX(w.expected_return_date) FROM work_orders w WHERE w.batch_id = b.id AND w.status <> 'cancelled') AS expected_return_date",
            'FROM production_batches b JOIN schools s ON s.id = b.school_id' . $where,
            $params, self::SORT, 'created', 'desc');
        $cp = [];
        $cw = ' WHERE 1 = 1';
        if ($school) { $cw .= ' AND b.school_id = ?'; $cp[] = $school; }
        if ($search !== '') { $cw .= ' AND (b.batch_no LIKE ? OR s.name LIKE ? OR b.title LIKE ?)'; array_push($cp, "%$search%", "%$search%", "%$search%"); }
        $csp = [];
        $cVis = Scope::sqlEither($request->user, 'w.unit_location_id', 'w.receipt_location_id', $csp);
        if ($cVis !== '') { $cw .= ' AND EXISTS (SELECT 1 FROM work_orders w WHERE w.batch_id = b.id' . $cVis . ')'; array_push($cp, ...$csp); }
        $counts = Cast::counts('SELECT b.status AS k, COUNT(*) AS c FROM production_batches b JOIN schools s ON s.id = b.school_id' . $cw . ' GROUP BY b.status', $cp);
        Response::paginated(Cast::rows($rows, ['planned_pcs', 'good_pcs'], [], ['school_id', 'cards', 'open_cards', 'overdue_cards']), $pg, 200, [
            'summary' => ['counts' => ['open' => $counts['open'] ?? 0, 'closed' => $counts['closed'] ?? 0, 'cancelled' => $counts['cancelled'] ?? 0, 'all' => array_sum($counts)]],
        ]);
    }

    // GET /production-batches/{id}
    public function show(Request $request): void
    {
        $b = self::load($request, (int)$request->param('id'));
        Response::success($b);
    }

    /**
     * POST /production-batches  (Idempotency-Key required)
     * { school_id, season?, title?, sales_order_id?, agreement_id?, notes?, start_date, expected_return_days? | expected_return_date?,
     *   fabric_source_location_id, receipt_location_id, status? (draft|released), priority?,
     *   cards: [{ unit_location_id, output_item_id, issue_kind? (fabric|cut_pieces), lines:[{variant_id, planned_qty}],
     *             pattern_name?, fabric_variant_id?, metres_per_pc?, job_rate?, instructions?, receipt_location_id?,
     *             expected_return_date?, issue? (what is handed to the unit now, as POST /work-orders/{id}/issue) }] }
     * One job card is made per entry in cards; they all succeed or none is made.
     */
    public function store(Request $request): void
    {
        $body = $request->body();
        $in = new Input($body);
        $schoolId = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $season = $in->str('season', false, 20);
        $title = $in->str('title', false, 120);
        $soId = $in->int('sales_order_id', false, 1);
        $agreementId = $in->int('agreement_id', false, 1);
        $notes = $in->str('notes', false, 500);
        $days = $in->int('expected_return_days', false, 1, 730, 'Expected return (days)');
        $start = $in->date('start_date', false, 'Start date') ?? date('Y-m-d');
        $cards = $in->rows('cards', true, 40, 'work card');
        $shared = array_intersect_key($body, array_flip(self::SHARED)) + ['start_date' => $start, 'school_id' => $schoolId];
        if ($soId) $shared['sales_order_id'] = $soId;
        if ($days && empty($shared['expected_return_date'])) $shared['expected_return_date'] = date('Y-m-d', strtotime("$start +$days days"));
        $parsed = [];
        foreach ($cards as $i => $c) {
            $ci = new Input($c + $shared);
            $parsed[$i] = WorkOrderController::readCard($ci);
            $in->absorb($ci, "cards.$i");
        }
        $in->done();
        if (!Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) throw AppException::validation(['school_id' => 'School not found']);
        $plans = [];
        foreach ($parsed as $i => $card) {
            try {
                $plans[$i] = WorkOrderController::planCard($request, $card);
            } catch (AppException $e) {
                // Say which card, so the screen can point at it.
                throw new AppException('Work card ' . ($i + 1) . ': ' . $e->getMessage(), $e->getCode(), $e->errorCode, $e->errors ? self::prefix($e->errors, "cards.$i") : null);
            }
        }
        Idempotency::run($request, 'production_batches.create', function () use ($request, $schoolId, $season, $title, $soId, $agreementId, $notes, $plans) {
            $bid = Database::insert('production_batches', [
                'batch_no' => Sequence::next('production_batch'), 'school_id' => $schoolId, 'season' => $season, 'title' => $title,
                'sales_order_id' => $soId, 'agreement_id' => $agreementId, 'notes' => $notes, 'created_by' => (int)$request->user['user_id'],
            ]);
            foreach ($plans as $plan) WorkOrderController::createCard($request, $plan, $bid);
            $b = self::load($request, $bid, true);
            Audit::log($request, 'batch_created', 'production_batches', $bid, null, ['batch_no' => $b['batch_no'], 'cards' => count($plans)]);
            return [$b, 'Batch ' . $b['batch_no'] . ' created with ' . count($plans) . ' work card' . (count($plans) === 1 ? '' : 's'), 201];
        }, true);
    }

    // POST /production-batches/{id}/close — every card must be finished (completed, closed or cancelled).
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $b = Database::transaction(function () use ($request, $id) {
            $b = Database::fetch('SELECT * FROM production_batches WHERE id = ? FOR UPDATE', [$id]);
            if (!$b) throw AppException::notFound('Batch');
            if ($b['status'] !== 'open') throw AppException::invalidState('This batch is already ' . $b['status'] . '.');
            $open = (int)Database::value("SELECT COUNT(*) FROM work_orders WHERE batch_id = ? AND status IN ('draft','released','fabric_issued','in_progress','part_received')", [$id]);
            if ($open) throw AppException::businessRule("$open work card" . ($open === 1 ? ' is' : 's are') . ' still open. Receive or close them first.');
            Database::execute("UPDATE production_batches SET status = 'closed' WHERE id = ?", [$id]);
            Audit::log($request, 'batch_closed', 'production_batches', $id);
            return self::load($request, $id, true);
        });
        Response::success($b, 'Batch closed');
    }

    /** The batch with its job cards. $all skips the unit scope (the caller just made them). */
    public static function load(Request $request, int $id, bool $all = false): array
    {
        $b = Database::fetch(
            'SELECT b.*, s.name AS school_name, u.name AS created_by_name, so.so_no FROM production_batches b JOIN schools s ON s.id = b.school_id
               LEFT JOIN users u ON u.user_id = b.created_by LEFT JOIN sales_orders so ON so.id = b.sales_order_id WHERE b.id = ?', [$id]
        );
        if (!$b) throw AppException::notFound('Batch');
        $b = Cast::row($b, [], [], ['school_id', 'sales_order_id', 'agreement_id']);
        $params = [$id];
        $scope = $all ? '' : Scope::sqlEither($request->user, 'w.unit_location_id', 'w.receipt_location_id', $params);
        if (!$all && $scope !== '' && !Database::value('SELECT 1 FROM work_orders w WHERE w.batch_id = ?' . $scope, $params)) throw AppException::forbidden('You do not have access to this batch.');
        $cards = Database::fetchAll(
            "SELECT w.id, w.wo_no, w.status, w.issue_kind, w.current_stage, w.planned_pcs, w.start_date, w.first_issued_on, w.expected_return_date, w.pattern_name,
                    ul.name AS unit_name, i.name AS style_name,
                    (SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs,
                    (SELECT COALESCE(SUM(metres), 0) FROM wo_issues WHERE wo_id = w.id) AS issued_m,
                    (SELECT COALESCE(SUM(sets), 0) FROM wo_issues WHERE wo_id = w.id) AS issued_sets
               FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id
              WHERE w.batch_id = ?$scope ORDER BY w.id DESC", $params
        );
        $b['cards'] = array_map(fn($c) => WorkOrderController::withAge(Cast::row($c, ['planned_pcs', 'good_pcs', 'issued_m', 'issued_sets'])), $cards);
        $b['planned_pcs'] = array_sum(array_column($b['cards'], 'planned_pcs'));
        $b['good_pcs'] = array_sum(array_column($b['cards'], 'good_pcs'));
        return $b;
    }

    private static function prefix(array $errors, string $prefix): array
    {
        $out = [];
        foreach ($errors as $k => $v) $out["$prefix.$k"] = $v;
        return $out;
    }
}
