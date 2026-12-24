<?php
declare(strict_types=1);

/** Manufacturing setup: rates for future in-house stage events. Saved work never changes with the rates. */
class StageWageController
{
    public const STAGES = ['cutting', 'stitching', 'finishing', 'qc', 'packed'];

    public function index(Request $request): void
    {
        $where = '';
        $params = [];
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where = ' WHERE (g.item_name LIKE ? OR g.item_sku LIKE ?)';
            $params = ["%$search%", "%$search%"];
        }
        if ($id = (int)$request->query('item_id', 0)) {
            $where .= $where === '' ? ' WHERE g.item_id = ?' : ' AND g.item_id = ?';
            $params[] = $id;
        }
        [$rows, $pg] = ListQuery::run($request, 'g.*', "FROM (
            SELECT 0 AS id, NULL AS item_id, 'All garments' AS item_name, '' AS item_sku
            UNION ALL SELECT i.id, i.id AS item_id, i.name AS item_name, i.sku AS item_sku FROM items i WHERE i.item_type = 'garment'
        ) g" . $where, $params, ['garment' => '(g.item_id IS NOT NULL), g.item_name', 'id' => 'g.id'], 'garment', 'asc', '', null, 'g.id');
        $ids = array_column($rows, 'item_id');
        $ids[] = null;
        $rates = self::ratesFor($ids);
        foreach ($rows as &$row) {
            $row = Cast::row($row, [], [], ['id', 'item_id']);
            $row['rates'] = (object)($rates[$row['item_id'] ?? 0] ?? []);
        }
        unset($row);
        Response::paginated($rows, $pg, 200, ['summary' => ['default_rates' => (object)($rates[0] ?? [])]]);
    }

    private static function ratesFor(array $itemIds): array
    {
        $ids = array_values(array_unique(array_map(fn($id) => (int)($id ?? 0), $itemIds)));
        $out = [];
        foreach (Database::fetchAll('SELECT id, item_id, stage, rate_per_pc, active FROM stage_wage_rates WHERE item_scope IN (' . implode(',', array_fill(0, count($ids), '?')) . ')', $ids) as $r) {
            $r = Cast::row($r, ['rate_per_pc'], ['active'], ['id', 'item_id']);
            $out[$r['item_id'] ?? 0][$r['stage']] = $r;
        }
        return $out;
    }

    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    private static function load(int $id): array
    {
        $r = Database::fetch('SELECT id, item_id, stage, rate_per_pc, active FROM stage_wage_rates WHERE id = ?', [$id]);
        if (!$r) throw AppException::notFound('Stage wage rate');
        return Cast::row($r, ['rate_per_pc'], ['active'], ['id', 'item_id']);
    }

    private static function item(Input $in): ?int
    {
        $id = $in->int('item_id', false, 1, PHP_INT_MAX, 'Garment');
        if ($id !== null && !Database::value("SELECT 1 FROM items WHERE id = ? AND item_type = 'garment'", [$id])) $in->fail('item_id', 'Choose a garment, or All garments');
        return $id;
    }

    private static function fields(Input $in): array
    {
        return [
            'stage' => $in->enum('stage', self::STAGES, true, null, 'Stage'),
            'rate_per_pc' => $in->money('rate_per_pc', true, true, 99999999.99, 'Wage per piece'),
            'active' => $in->bool('active', true) ? 1 : 0,
        ];
    }

    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $data = ['item_id' => self::item($in)] + self::fields($in);
        $in->done();
        Idempotency::run($request, 'stage_wage_rates.create', function () use ($request, $data) {
            $id = Database::insert('stage_wage_rates', $data);
            Audit::log($request, 'stage_wage_rate_created', 'stage_wage_rates', $id, null, $data);
            return [self::load($id), 'Stage wage rate saved', 201];
        });
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body() + self::load($id));
        $data = ['item_id' => self::item($in)] + self::fields($in);
        $in->done();
        Database::transaction(function () use ($request, $id, $data) {
            $before = Database::fetch('SELECT * FROM stage_wage_rates WHERE id = ? FOR UPDATE', [$id]);
            if (!$before) throw AppException::notFound('Stage wage rate');
            Database::execute('UPDATE stage_wage_rates SET item_id = ?, stage = ?, rate_per_pc = ?, active = ? WHERE id = ?', [$data['item_id'], $data['stage'], $data['rate_per_pc'], $data['active'], $id]);
            Audit::log($request, 'stage_wage_rate_updated', 'stage_wage_rates', $id, $before, $data);
        });
        Response::success(self::load($id), 'Stage wage rate saved');
    }

    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $before = Database::fetch('SELECT * FROM stage_wage_rates WHERE id = ? FOR UPDATE', [$id]);
            if (!$before) throw AppException::notFound('Stage wage rate');
            Database::execute('DELETE FROM stage_wage_rates WHERE id = ?', [$id]);
            Audit::log($request, 'stage_wage_rate_deleted', 'stage_wage_rates', $id, $before);
        });
        Response::success(null, 'Stage wage rate removed');
    }

    /** PUT /stage-wage-rates: save the garment's five-stage form atomically; a blank rate clears its override. */
    public function saveGarment(Request $request): void
    {
        $in = new Input($request->body());
        $itemId = self::item($in);
        $rows = [];
        $seen = [];
        foreach ($in->rows('rates', true, 5, 'stage wage rate') as $i => $row) {
            $li = new Input($row);
            $stage = $li->enum('stage', self::STAGES, true, null, 'Stage');
            if ($stage !== null && isset($seen[$stage])) $li->fail('stage', 'Record each stage only once');
            if ($stage !== null) $seen[$stage] = true;
            if (!$li->has('rate_per_pc')) $li->fail('rate_per_pc', 'Enter a rate or leave it blank to use the default');
            $rows[] = ['stage' => $stage, 'rate_per_pc' => $li->money('rate_per_pc', false, true, 99999999.99, 'Wage per piece'), 'active' => $li->bool('active', true) ? 1 : 0];
            $in->absorb($li, "rates.$i");
        }
        $in->done();
        Idempotency::run($request, 'stage_wage_rates.save_garment', function () use ($request, $itemId, $rows) {
            foreach ($rows as $data) {
                $before = Database::fetch('SELECT id, item_id, stage, rate_per_pc, active FROM stage_wage_rates WHERE item_id <=> ? AND stage = ? FOR UPDATE', [$itemId, $data['stage']]);
                if ($data['rate_per_pc'] === null) {
                    if ($before) {
                        Database::execute('DELETE FROM stage_wage_rates WHERE id = ?', [$before['id']]);
                        Audit::log($request, 'stage_wage_rate_deleted', 'stage_wage_rates', (int)$before['id'], $before);
                    }
                    continue;
                }
                Database::execute('INSERT INTO stage_wage_rates (item_id, stage, rate_per_pc, active) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rate_per_pc = VALUES(rate_per_pc), active = VALUES(active)', [$itemId, $data['stage'], $data['rate_per_pc'], $data['active']]);
                $after = Database::fetch('SELECT id, item_id, stage, rate_per_pc, active FROM stage_wage_rates WHERE item_id <=> ? AND stage = ?', [$itemId, $data['stage']]);
                Audit::log($request, $before ? 'stage_wage_rate_updated' : 'stage_wage_rate_created', 'stage_wage_rates', (int)$after['id'], $before, $after);
            }
            return [['item_id' => $itemId, 'rates' => (object)(self::ratesFor([$itemId])[$itemId ?? 0] ?? [])], 'Stage wages saved'];
        });
    }

    /** Resolve once per stage event: active garment override, then active default, else no wage. Zero is a rate too. */
    public static function rateFor(int $itemId, string $stage): ?float
    {
        $r = Database::fetch('SELECT rate_per_pc FROM stage_wage_rates WHERE active = 1 AND stage = ? AND (item_id = ? OR item_id IS NULL) ORDER BY (item_id IS NULL) ASC LIMIT 1', [$stage, $itemId]);
        return $r ? (float)$r['rate_per_pc'] : null;
    }
}
