<?php
declare(strict_types=1);

/**
 * Settings → Planning formulas: the business's own formulas for a school's quota (docs/SCHOOL-PRODUCTION-PLAN.md §4.1).
 * A plan chooses one; its approved revision keeps the formula text it was worked out with, so changing a formula
 * here never changes an approved plan.
 *
 *   GET  /planning-formulas                 the formulas, the names a formula can use, sample figures
 *   POST /planning-formulas                 { name, expression, notes?, is_default? }
 *   PUT  /planning-formulas/{id}            { name, expression, notes?, is_default?, is_active?, version }
 *   POST /planning-formulas/test            { expression, values? } → the result for the figures given
 */
class PlanningFormulaController
{
    public function index(Request $request): void
    {
        Response::success([
            'formulas' => self::formulaRows(null),
            'variables' => array_map(fn($k, $v) => ['name' => $k, 'help' => $v, 'sample' => PlanFormula::SAMPLE[$k] ?? 0], array_keys(PlanFormula::VARIABLES), PlanFormula::VARIABLES),
            'functions' => ['max', 'min', 'ceil', 'floor', 'round', 'abs'],
        ]);
    }

    // GET /planning-formulas/{id} — one formula, as the list shows it (its edit page loads it).
    public function show(Request $request): void
    {
        $rows = self::formulaRows((int)$request->param('id'));
        if (!$rows) throw AppException::notFound('Formula');
        Response::success($rows[0]);
    }

    private static function formulaRows(?int $id): array
    {
        $rows = Database::fetchAll('SELECT f.*, u.name AS created_by_name,
                (SELECT COUNT(*) FROM school_production_plans sp WHERE sp.formula_id = f.id AND sp.status <> \'cancelled\') AS plans
              FROM planning_formulas f LEFT JOIN users u ON u.user_id = f.created_by ' . ($id !== null ? 'WHERE f.id = ? ' : '') . 'ORDER BY f.is_active DESC, f.is_default DESC, f.name', $id !== null ? [$id] : []);
        foreach ($rows as &$r) $r['uses'] = PlanFormula::variablesIn((string)$r['expression']);
        unset($r);
        return Cast::rows($rows, [], ['is_default', 'is_active'], ['plans']);
    }

    public function store(Request $request): void
    {
        $d = self::read($request->body());
        $row = Database::transaction(function () use ($request, $d) {
            if (Database::value('SELECT 1 FROM planning_formulas WHERE name = ?', [$d['name']])) throw AppException::conflict('A formula named "' . $d['name'] . '" already exists.');
            if ($d['is_default']) Database::execute('UPDATE planning_formulas SET is_default = 0, version = version + 1 WHERE is_default = 1');
            $id = Database::insert('planning_formulas', $d + ['created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'planning_formula_created', 'planning_formulas', $id, null, ['name' => $d['name'], 'expression' => $d['expression']]);
            return self::row($id);
        });
        Response::success($row, 'Formula saved', 201);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = self::read($request->body());
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $old = Database::fetch('SELECT * FROM planning_formulas WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Formula');
            EditVersion::assert($old, $loaded, 'The formula ' . $old['name']);
            if (Database::value('SELECT 1 FROM planning_formulas WHERE name = ? AND id <> ?', [$d['name'], $id])) throw AppException::conflict('A formula named "' . $d['name'] . '" already exists.');
            if (!$d['is_active'] && (int)$old['is_default']) throw AppException::businessRule('This is the default formula. Make another one the default before turning it off.');
            if ($d['is_default']) Database::execute('UPDATE planning_formulas SET is_default = 0, version = version + 1 WHERE is_default = 1 AND id <> ?', [$id]);
            if (!$d['is_default'] && (int)$old['is_default']) $d['is_default'] = 1; // there is always a default: choose another to move it
            EditVersion::update('planning_formulas', $d, $id, (int)$old['version'], 'The formula ' . $old['name']);
            Audit::log($request, 'planning_formula_changed', 'planning_formulas', $id, ['expression' => $old['expression'], 'active' => $old['is_active']], ['expression' => $d['expression'], 'active' => $d['is_active']]);
            return self::row($id);
        });
        Response::success($row, 'Formula saved');
    }

    // POST /planning-formulas/test { expression, values? }
    public function test(Request $request): void
    {
        $in = new Input($request->body());
        $expr = (string)$in->str('expression', true, 500, 'Formula');
        $values = $in->raw('values');
        $in->done();
        $vars = PlanFormula::SAMPLE;
        if (is_array($values)) foreach ($values as $k => $v) if (isset(PlanFormula::VARIABLES[$k]) && is_numeric($v)) $vars[$k] = (float)$v;
        try {
            $result = PlanFormula::evaluate($expr, $vars);
            Response::success(['ok' => true, 'error' => null, 'result' => round($result, 4), 'pieces' => (float)max(0, ceil(round($result, 6))), 'values' => $vars, 'uses' => PlanFormula::variablesIn($expr)]);
        } catch (InvalidArgumentException $e) {
            Response::success(['ok' => false, 'error' => $e->getMessage(), 'result' => null, 'pieces' => null, 'values' => $vars, 'uses' => []]);
        }
    }

    private static function read(array $body): array
    {
        $in = new Input($body);
        $d = [
            'name' => $in->str('name', true, 80, 'Name'),
            'expression' => $in->str('expression', true, 500, 'Formula'),
            'notes' => $in->str('notes', false, 255),
            'is_default' => $in->bool('is_default') ? 1 : 0,
            'is_active' => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        $d['name'] = trim((string)$d['name']);
        $d['expression'] = trim((string)$d['expression']);
        if ($err = PlanFormula::check($d['expression'])) throw AppException::validation(['expression' => $err]);
        if ($d['is_default']) $d['is_active'] = 1;
        return $d;
    }

    private static function row(int $id): array
    {
        $r = Database::fetch('SELECT * FROM planning_formulas WHERE id = ?', [$id]);
        $r['uses'] = PlanFormula::variablesIn((string)$r['expression']);
        return Cast::row($r, [], ['is_default', 'is_active']);
    }
}
