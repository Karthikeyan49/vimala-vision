<?php
declare(strict_types=1);

/**
 * PR-07 Costing — standard cost sheets per garment, school and size (fabric + trims + job work + wastage + overhead),
 * their margin against the price, and the actual cost of a job card against the standard. The sums are in
 * services/Costing.php.
 */
class CostingController
{
    private const SORT = ['item' => 'i.name', 'size' => 'cs.size', 'school' => 's.name', 'total' => 'cs.total_cost', 'margin' => 'cs.margin_pct', 'created' => 'cs.created_at', 'effective' => '(cs.effective_from IS NULL) ASC, cs.effective_from'];
    private const FLOATS = ['overhead_pct', 'wastage_pct', 'other_cost', 'fabric_cost', 'trim_cost', 'job_cost', 'wastage_cost', 'overhead_cost', 'total_cost', 'selling_price', 'margin_pct'];
    private const INTS = ['output_item_id', 'school_id', 'pattern_id', 'version', 'batch_qty', 'bom_id', 'bom_version'];

    // GET /cost-sheets?status=active|draft|superseded|all&output_item_id=&school_id=&pattern_id=&labour_mode=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', 'active');
        if (in_array($status, ['active', 'draft', 'superseded'], true)) { $where .= ' AND cs.status = ?'; $params[] = $status; }
        if ($v = (int)$request->query('output_item_id', 0)) { $where .= ' AND cs.output_item_id = ?'; $params[] = $v; }
        if ($v = (int)$request->query('school_id', 0)) { $where .= ' AND cs.school_id = ?'; $params[] = $v; }
        if ($v = (int)$request->query('pattern_id', 0)) { $where .= ' AND cs.pattern_id = ?'; $params[] = $v; }
        $lm = (string)$request->query('labour_mode', '');
        if (in_array($lm, ['job_work', 'in_house'], true)) { $where .= ' AND cs.labour_mode = ?'; $params[] = $lm; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR i.sku LIKE ? OR cs.sheet_no LIKE ? OR s.name LIKE ? OR pt.code LIKE ? OR pt.name LIKE ?)'; array_push($params, ...array_fill(0, 6, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            'cs.*, i.name AS item_name, i.sku AS item_sku, s.name AS school_name, pt.code AS pattern_code, pt.name AS pattern_name, u.name AS created_by_name',
            'FROM cost_sheets cs JOIN items i ON i.id = cs.output_item_id LEFT JOIN schools s ON s.id = cs.school_id LEFT JOIN patterns pt ON pt.id = cs.pattern_id LEFT JOIN users u ON u.user_id = cs.created_by' . $where,
            $params, self::SORT, 'item');
        $c = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM cost_sheets GROUP BY status', []);
        $rows = Cast::rows($rows, self::FLOATS, [], self::INTS);
        foreach ($rows as &$r) {
            $r['wage_cost'] = ($r['labour_mode'] ?? 'job_work') === 'in_house' ? $r['job_cost'] : 0.0;
        }
        unset($r);
        Response::paginated($rows, $pg, 200, ['summary' => ['counts' => [
            'active' => $c['active'] ?? 0, 'draft' => $c['draft'] ?? 0, 'superseded' => $c['superseded'] ?? 0, 'all' => array_sum($c),
        ]]]);
    }

    // GET /cost-sheets/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    public static function load(int $id): array
    {
        $s = Database::fetch(
            'SELECT cs.*, i.name AS item_name, i.sku AS item_sku, s.name AS school_name, pt.code AS pattern_code, pt.name AS pattern_name, u.name AS created_by_name, au.name AS activated_by_name
               FROM cost_sheets cs JOIN items i ON i.id = cs.output_item_id LEFT JOIN schools s ON s.id = cs.school_id
               LEFT JOIN patterns pt ON pt.id = cs.pattern_id LEFT JOIN users u ON u.user_id = cs.created_by LEFT JOIN users au ON au.user_id = cs.activated_by WHERE cs.id = ?', [$id]
        );
        if (!$s) throw AppException::notFound('Cost sheet');
        $s = Cast::row($s, self::FLOATS, ['component_wastage'], self::INTS);
        $s['lines'] = Cast::rows(Database::fetchAll('SELECT * FROM cost_sheet_lines WHERE sheet_id = ? ORDER BY FIELD(component, \'fabric\', \'trim\', \'job_work\', \'wages\', \'wastage\', \'overhead\', \'other\'), id', [$id]),
            ['qty', 'rate', 'amount'], [], ['variant_id']);
        $s['wage_cost'] = round(array_sum(array_map(fn($l) => $l['component'] === 'wages' ? (float)$l['amount'] : 0.0, $s['lines'])), 2);
        $s['job_work_cost'] = round(array_sum(array_map(fn($l) => $l['component'] === 'job_work' ? (float)$l['amount'] : 0.0, $s['lines'])), 2);
        $prev = Database::fetch(
            'SELECT id, sheet_no, version, status, total_cost, selling_price, margin_pct, effective_from
               FROM cost_sheets WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ? AND version < ?
              ORDER BY version DESC LIMIT 1',
            [$s['output_item_id'], $s['school_id'], $s['pattern_id'], $s['size'], $s['version']]
        );
        $s['previous'] = $prev ? Cast::row($prev, ['total_cost', 'selling_price', 'margin_pct'], [], ['id', 'version']) : null;
        $s['versions'] = Cast::rows(Database::fetchAll(
            'SELECT id, sheet_no, version, status, labour_mode, total_cost, selling_price, margin_pct, effective_from
               FROM cost_sheets WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ?
              ORDER BY version DESC',
            [$s['output_item_id'], $s['school_id'], $s['pattern_id'], $s['size']]
        ), ['total_cost', 'selling_price', 'margin_pct'], [], ['id', 'version']);
        $s['margin_amount'] = $s['selling_price'] !== null ? round($s['selling_price'] - $s['total_cost'], 2) : null;
        $s['inputs_changed'] = $s['status'] !== 'superseded' && Costing::inputsChanged($s);
        return $s;
    }

    /** The sizes a request asks for: the ones named, else every active size of the item. */
    private static function sizesOf(Input $in, int $itemId): array
    {
        $named = [];
        if ($in->has('sizes') && is_array($in->raw('sizes'))) {
            foreach ($in->raw('sizes') as $z) $named[] = $z === null || $z === '' ? null : (string)$z;
        } elseif ($in->has('size')) {
            $named[] = $in->str('size', false, 20, 'Size');
        }
        if ($named) return array_values(array_unique($named, SORT_REGULAR));
        $sizes = Database::fetchAll('SELECT size FROM item_variants WHERE item_id = ? AND is_active = 1 GROUP BY size ORDER BY MIN(sort_order)', [$itemId]);
        return array_map(fn($r) => $r['size'] !== null && $r['size'] !== '' ? (string)$r['size'] : null, $sizes);
    }

    private static function readCalc(Request $request): array
    {
        $in = new Input($request->body());
        $itemId = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Garment');
        $d = [
            'school_id' => $in->int('school_id', false, 1),
            'opts' => [
                'pattern_id' => $in->int('pattern_id', false, 1),
                'labour_mode' => $in->enum('labour_mode', ['job_work', 'in_house'], false),
                'batch_qty' => $in->int('batch_qty', false, 1, 1000000, 'Batch size'), 'overhead_pct' => $in->num('overhead_pct', false, 0, 500, 'Overhead %'),
                'wastage_pct' => $in->num('wastage_pct', false, 0, 100, 'Waste %'), 'other_cost' => $in->num('other_cost', false, 0, 1000000, 'Other cost'),
                'job_rate' => $in->num('job_rate', false, 0, 1000000, 'Job rate'), 'selling_price' => $in->num('selling_price', false, 0, 10000000, 'Selling price'),
            ],
            'effective_from' => $in->date('effective_from', false, 'Effective from') ?? date('Y-m-d'),
            'notes' => $in->str('notes', false, 255),
        ];
        $sizes = $itemId ? self::sizesOf($in, $itemId) : [];
        $in->done();
        if ($d['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$d['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
        if (!Database::value('SELECT 1 FROM items WHERE id = ?', [$itemId])) throw AppException::validation(['output_item_id' => 'Item not found']);
        return $d + ['item_id' => $itemId, 'sizes' => $sizes];
    }

    // POST /cost-sheets/calculate — the cost of each size, worked out from the standards. Writes nothing.
    public function calculate(Request $request): void
    {
        $d = self::readCalc($request);
        $sheets = array_map(fn($z) => Costing::calculate($d['item_id'], $d['school_id'], $z, $d['opts']), $d['sizes']);
        Response::success(['sheets' => $sheets]);
    }

    // POST /cost-sheets  (Idempotency-Key required) — calculate and save a draft for each size.
    public function store(Request $request): void
    {
        $d = self::readCalc($request);
        $calcs = array_map(fn($z) => Costing::calculate($d['item_id'], $d['school_id'], $z, $d['opts']), $d['sizes']);
        Idempotency::run($request, 'cost_sheets.create', function () use ($request, $d, $calcs) {
            $ids = [];
            foreach ($calcs as $c) $ids[] = Costing::saveDraft($request, $c, $d['effective_from'], $d['notes']);
            return [['sheets' => array_map([self::class, 'load'], $ids)], count($ids) . ' draft cost sheet' . (count($ids) === 1 ? '' : 's') . ' saved', 201];
        }, true);
    }

    /**
     * PUT /cost-sheets/{id} — change a draft: { overhead_pct?, wastage_pct?, other_cost?, selling_price?, effective_from?, notes?,
     * lines?: [{id, qty?, rate?}] (the fabric, trim and job-work lines), recalculate?: true (take today's costs and standards again) }
     */
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $oh = $in->num('overhead_pct', false, 0, 500, 'Overhead %');
        $wa = $in->num('wastage_pct', false, 0, 100, 'Waste %');
        $hasWa = $in->has('wastage_pct');
        $ot = $in->num('other_cost', false, 0, 1000000, 'Other cost');
        $price = $in->has('selling_price') ? $in->num('selling_price', false, 0, 10000000, 'Selling price') : false;
        $from = $in->date('effective_from', false, 'Effective from');
        $notes = $in->has('notes') ? ($in->str('notes', false, 255) ?? '') : false;
        $recalc = $in->bool('recalculate', false);
        $labourModeIn = $in->has('labour_mode') ? $in->enum('labour_mode', ['job_work', 'in_house'], false) : null;
        $over = [];
        foreach ($in->rows('lines', false, 100, 'line') as $i => $r) {
            $li = new Input($r);
            $over[$li->int('id', true, 1, PHP_INT_MAX, 'Line')] = ['qty' => $li->num('qty', false, 0, 100000), 'rate' => $li->num('rate', false, 0, 10000000)];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        $sheet = Database::transaction(function () use ($request, $id, $oh, $wa, $hasWa, $ot, $price, $from, $notes, $recalc, $labourModeIn, $over) {
            $s = Database::fetch('SELECT * FROM cost_sheets WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Cost sheet');
            if ($s['status'] !== 'draft') throw AppException::invalidState('Only a draft can be changed (this one is ' . $s['status'] . '). Make a new version instead.');
            $overhead = $oh ?? (float)$s['overhead_pct'];
            $wastage = $hasWa ? $wa : ($s['component_wastage'] ? null : (float)$s['wastage_pct']);
            $other = $ot ?? (float)$s['other_cost'];
            $sell = $price === false ? ($s['selling_price'] !== null ? (float)$s['selling_price'] : null) : $price;
            $labourMode = $labourModeIn ?? ($s['labour_mode'] ?? 'job_work');
            $inputSignature = $s['input_signature'];
            if ($recalc) {
                $c = Costing::calculate((int)$s['output_item_id'], $s['school_id'] !== null ? (int)$s['school_id'] : null, $s['size'], [
                    'pattern_id' => $s['pattern_id'] !== null ? (int)$s['pattern_id'] : null,
                    'labour_mode' => $labourMode,
                    'batch_qty' => $s['batch_qty'], 'overhead_pct' => $overhead, 'wastage_pct' => $wastage, 'other_cost' => $other,
                    'selling_price' => $price === false ? null : $price,
                ]);
                $base = $c['lines'];
                $sell = $c['selling_price'];
                $bomId = $c['bom_id'];
                $bomVersion = $c['bom_version'];
                $labourMode = $c['labour_mode'];
                $inputSignature = $c['input_signature'];
            } else {
                $base = Database::fetchAll("SELECT * FROM cost_sheet_lines WHERE sheet_id = ? AND component IN ('fabric','trim','job_work','wages') ORDER BY id", [$id]);
                foreach ($base as &$b) {
                    $o = $over[(int)$b['id']] ?? null;
                    if ($o) { if ($o['qty'] !== null) $b['qty'] = $o['qty']; if ($o['rate'] !== null) $b['rate'] = $o['rate']; }
                }
                unset($b);
                $bomId = $s['bom_id'];
                $bomVersion = $s['bom_version'];
            }
            $f = Costing::finish($base, $overhead, $wastage, $other, $sell);
            EditVersion::claim('cost_sheets', $id, EditVersion::from($request->body()), 'This cost sheet');
            Database::update('cost_sheets', [
                'labour_mode' => $labourMode, 'overhead_pct' => $overhead, 'wastage_pct' => $f['wastage_pct'], 'component_wastage' => (int)$f['component_wastage'],
                'input_signature' => $inputSignature, 'other_cost' => $f['other_cost'], 'fabric_cost' => $f['fabric_cost'], 'trim_cost' => $f['trim_cost'],
                'job_cost' => $f['job_cost'], 'wastage_cost' => $f['wastage_cost'], 'overhead_cost' => $f['overhead_cost'], 'total_cost' => $f['total_cost'],
                'selling_price' => $f['selling_price'], 'margin_pct' => $f['margin_pct'], 'effective_from' => $from ?? $s['effective_from'],
                'notes' => $notes === false ? $s['notes'] : ($notes === '' ? null : $notes), 'bom_id' => $bomId, 'bom_version' => $bomVersion,
            ], ['id' => $id]);
            Costing::writeLines($id, $f['lines']);
            Audit::log($request, 'cost_sheet_changed', 'cost_sheets', $id, ['total_cost' => $s['total_cost']], ['total_cost' => $f['total_cost'], 'recalculated' => $recalc, 'labour_mode' => $labourMode]);
            return self::load($id);
        });
        Response::success($sheet, 'Cost sheet saved');
    }

    // POST /cost-sheets/{id}/clone { effective_from?, notes?, recalculate?, labour_mode? } (Idempotency-Key)
    public function cloneSheet(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $from = $in->date('effective_from', false, 'Effective from');
        $hasNotes = $in->has('notes');
        $notes = $in->str('notes', false, 255);
        $recalc = $in->bool('recalculate', false);
        $labourModeIn = $in->has('labour_mode') ? $in->enum('labour_mode', ['job_work', 'in_house'], false) : null;
        $in->done();
        Idempotency::run($request, 'cost_sheets.clone', function () use ($request, $id, $from, $hasNotes, $notes, $recalc, $labourModeIn) {
            $s = Database::fetch('SELECT * FROM cost_sheets WHERE id = ?', [$id]);
            if (!$s) throw AppException::notFound('Cost sheet');
            $mode = $labourModeIn ?? ($s['labour_mode'] ?? 'job_work');
            if ($recalc || ($labourModeIn !== null && $labourModeIn !== ($s['labour_mode'] ?? 'job_work'))) {
                $calc = Costing::calculate(
                    (int)$s['output_item_id'],
                    $s['school_id'] !== null ? (int)$s['school_id'] : null,
                    $s['size'],
                    [
                        'pattern_id' => $s['pattern_id'] !== null ? (int)$s['pattern_id'] : null,
                        'labour_mode' => $mode,
                        'batch_qty' => $s['batch_qty'],
                        'overhead_pct' => (float)$s['overhead_pct'],
                        'wastage_pct' => $s['component_wastage'] ? null : (float)$s['wastage_pct'],
                        'other_cost' => (float)$s['other_cost'],
                        'selling_price' => $s['selling_price'] !== null ? (float)$s['selling_price'] : null,
                    ]
                );
            } else {
                $calc = $s;
                $calc['lines'] = Database::fetchAll('SELECT component, variant_id, description, qty, uom, rate, amount, fabric_wastage_pct FROM cost_sheet_lines WHERE sheet_id = ? ORDER BY id', [$id]);
            }
            $newId = Costing::saveDraft($request, $calc, $from ?? date('Y-m-d'), $hasNotes ? $notes : $s['notes']);
            return [self::load($newId), 'New draft version created from ' . $s['sheet_no'], 201];
        }, true);
    }

    // POST /cost-sheets/{id}/activate { effective_from? }  (Idempotency-Key required)
    public function activate(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $from = $in->date('effective_from', false, 'Effective from');
        $in->done();
        Idempotency::run($request, 'cost_sheets.activate', function () use ($request, $id, $from) {
            $r = Costing::activate($request, $id, $from);
            $msg = 'Cost sheet is now the standard';
            if ($r['standard_cost_written']) $msg .= ' — standard cost set on ' . $r['variants_updated'] . ' size' . ($r['variants_updated'] === 1 ? '' : 's');
            else $msg .= ' for its school or pattern';
            return [self::load($id) + ['activation' => $r], $msg, 200];
        }, true);
    }

    // DELETE /cost-sheets/{id} — drafts only.
    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $s = Database::fetch('SELECT * FROM cost_sheets WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Cost sheet');
            if ($s['status'] !== 'draft') throw AppException::invalidState('Only a draft can be deleted — a sheet that was used stays as history.');
            Database::execute('DELETE FROM cost_sheet_lines WHERE sheet_id = ?', [$id]);
            Database::execute('DELETE FROM cost_sheets WHERE id = ?', [$id]);
            Audit::log($request, 'cost_sheet_deleted', 'cost_sheets', $id, ['sheet_no' => $s['sheet_no']]);
        });
        Response::success(null, 'Draft deleted');
    }

    /** Record actual amounts, with a reason; standard sheets and accounting postings are untouched. */
    public function recordActual(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $overhead = $in->money('overhead_cost', true, true);
        $other = $in->money('other_cost', true, true);
        $note = $in->str('note', true, 500, 'Cost note');
        $in->done();
        Idempotency::run($request, 'work_orders.actual_cost', function () use ($request, $id, $overhead, $other, $note) {
            $wo = WorkOrderController::load($id);
            if (!Scope::allows($request->user, (int)$wo['unit_location_id']) && !Scope::allows($request->user, (int)$wo['receipt_location_id']) && !Scope::allows($request->user, (int)$wo['fabric_source_location_id'])) throw AppException::forbidden();
            $state = Database::fetch('SELECT status, variance_status FROM work_orders WHERE id = ? FOR UPDATE', [$id]);
            $before = Database::fetch('SELECT * FROM wo_actual_costs WHERE wo_id = ?', [$id]);
            Database::execute('INSERT INTO wo_actual_costs (wo_id, overhead_cost, other_cost, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, NOW())
                ON DUPLICATE KEY UPDATE overhead_cost = VALUES(overhead_cost), other_cost = VALUES(other_cost), note = VALUES(note), updated_by = VALUES(updated_by), updated_at = NOW()', [$id, $overhead, $other, $note, (int)$request->user['user_id']]);
            Audit::log($request, 'wo_actual_cost_recorded', 'work_orders', $id, $before, ['overhead_cost' => $overhead, 'other_cost' => $other, 'note' => $note]);
            $cost = Costing::workOrderCost($id);
            if ($state['status'] === 'closed' && $state['variance_status'] !== 'pending') {
                Valuation::finalizeWorkCard($id, (int)$request->user['user_id'], $cost);
            }
            return [$cost, 'Actual overhead and other cost recorded'];
        }, true);
    }

    // GET /work-orders/{id}/cost — what the job card actually cost per good piece, against the standard.
    public function workOrder(Request $request): void
    {
        $id = (int)$request->param('id');
        $wo = Database::fetch('SELECT unit_location_id, receipt_location_id, fabric_source_location_id FROM work_orders WHERE id = ?', [$id]);
        if (!$wo) throw AppException::notFound('Work card');
        if (!Scope::allows($request->user, (int)$wo['unit_location_id']) && !Scope::allows($request->user, (int)$wo['receipt_location_id']) && !Scope::allows($request->user, (int)$wo['fabric_source_location_id'])) {
            throw AppException::forbidden('You do not have access to this work card.');
        }
        Response::success(Costing::workOrderCost($id));
    }
}
